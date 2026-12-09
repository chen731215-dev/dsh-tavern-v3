/**
 * Request-time history rewriting & SillyTavern / SPreset wire-format emulation.
 *
 * Why this exists:
 *  - DSH derives every request from the session log and freezes loop-built `llm/stream`
 *    requests ("listeners read it, never rewrite it"). SillyTavern presets (especially
 *    SPreset-powered ones like 小猫之神 / Meowssiah 2.1.7) rely on:
 *      1) stripping hidden CoT (`<think_nya>`) and applying `promptOnly` regexes by chat depth,
 *      2) splitting pre-history vs post-history (`@slot:chatHistory`) and in-chat depth modules,
 *      3) wrapping worldbook/rules/history into a `context` + `soliumbra_reply` tool-call channel
 *         with a minimal system prompt (`EFFORT LEVEL: 0.`) and lowered native reasoning.
 *
 * Everything here is 100% pure and side-effect free so it can be thoroughly unit tested
 * without a running DSH host.
 */

import type { PromptRoleSegment, RegexRule, StPromptLayout } from './types'
import { applyRegexRules, compileRegexPattern } from './regex-engine'
import { stripScanNoise } from './worldbook'

// ── Minimal structural types (mirror DSH's RequestMessage without importing it) ──

export interface RewriteBlockLike {
  type?: string
  text?: string
  id?: string
  name?: string
  arguments?: string
  [key: string]: unknown
}

export interface RewriteMessageLike {
  role?: string
  content?: unknown
  source?: Record<string, unknown>
  toolCallId?: string
  isError?: boolean
  [key: string]: unknown
}

export interface RewriteOptions {
  /** Strip `<think…>` / `<analysis>` style hidden reasoning from every text block. */
  stripCot?: boolean
  /** Drop historical `reasoning` content blocks entirely (they are never re-read usefully). */
  dropReasoningBlocks?: boolean
  /** Drop DSH coding/agent context messages (`agent-instructions`, `skill-catalog`, `runtime-context`, `time-context`). */
  stripDshContext?: boolean
  /** ST regex rules; only `promptOnly` rules are applied, filtered by placement + chat depth. */
  rules?: RegexRule[]
  /** Text blocks shorter than this are left untouched (default 0 = no floor). */
  minBlockChars?: number
}

export interface RewriteResult {
  messages: RewriteMessageLike[]
  changed: boolean
  strippedBlocks: number
  droppedContextCount: number
  appliedRuleIds: string[]
}

/** DSH coding/harness context message sources that should never pollute RP history. */
export const DROPPED_HISTORY_CONTEXT_KINDS = new Set([
  'agent-instructions',
  'skill-catalog',
  'runtime-context',
  'time-context',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function toBlocks(content: unknown): RewriteBlockLike[] | null {
  if (!Array.isArray(content)) return null
  const blocks: RewriteBlockLike[] = []
  for (const item of content) {
    if (!isPlainRecord(item)) return null
    blocks.push(item as RewriteBlockLike)
  }
  return blocks
}

function getSourceKind(message: RewriteMessageLike): string {
  return isPlainRecord(message.source) && typeof message.source.kind === 'string'
    ? message.source.kind
    : ''
}

function isDroppedDshContextMessage(message: RewriteMessageLike): boolean {
  if (message.role !== 'user') return false
  return DROPPED_HISTORY_CONTEXT_KINDS.has(getSourceKind(message))
}

function extractMessageText(message: RewriteMessageLike): string {
  if (typeof message.content === 'string') return message.content
  const blocks = toBlocks(message.content)
  if (!blocks) return ''
  return blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string' && b.text.length > 0)
    .map((b) => b.text as string)
    .join('\n')
}

function extractNonTextMediaBlocks(message: RewriteMessageLike): RewriteBlockLike[] {
  const blocks = toBlocks(message.content)
  if (!blocks) return []
  return blocks.filter((b) => b.type === 'image')
}

/**
 * Rewrite one request's message array for model consumption.
 *
 * Depth semantics match SillyTavern: depth 0 is the newest *chat* message (`user` / `assistant`,
 * ignoring `system` / `developer` / `tool` and dropped DSH context messages), so `minDepth: 1`
 * means "everything except the newest chat message".
 */
export function rewriteRequestHistory(
  messages: RewriteMessageLike[],
  options: RewriteOptions = {},
): RewriteResult {
  const stripCot = options.stripCot !== false
  const dropReasoning = options.dropReasoningBlocks !== false
  const stripDshContext = options.stripDshContext !== false
  const rules = Array.isArray(options.rules) ? options.rules : []
  const minBlockChars = Number.isFinite(options.minBlockChars) ? Number(options.minBlockChars) : 0

  const appliedRuleIds = new Set<string>()
  let strippedBlocks = 0
  let droppedContextCount = 0
  let changed = false

  // Pass 1: filter out DSH coding/runtime context messages before computing ST chat depth.
  const surviving: RewriteMessageLike[] = []
  for (const message of messages) {
    if (stripDshContext && isDroppedDshContextMessage(message)) {
      droppedContextCount++
      changed = true
      continue
    }
    surviving.push(message)
  }

  // Pass 2: compute exact ST chat depth over `user` / `assistant` messages only (0 = newest).
  const chatDepthByIndex = new Map<number, number>()
  let chatDepth = 0
  for (let i = surviving.length - 1; i >= 0; i--) {
    const role = surviving[i]?.role
    if (role === 'user' || role === 'assistant') {
      chatDepthByIndex.set(i, chatDepth++)
    }
  }

  // Pass 3: clean blocks per chat message.
  const out: RewriteMessageLike[] = []
  for (let i = 0; i < surviving.length; i++) {
    const message = surviving[i]!
    const blocks = toBlocks(message.content)
    const role = typeof message.role === 'string' ? message.role : ''
    const placement: 1 | 2 | null = role === 'user' ? 1 : role === 'assistant' ? 2 : null

    if (!blocks || placement === null) {
      out.push(message)
      continue
    }

    const depth = chatDepthByIndex.get(i) ?? 0
    let messageChanged = false
    const nextBlocks: RewriteBlockLike[] = []

    for (const block of blocks) {
      if (block.type === 'reasoning') {
        if (dropReasoning) {
          messageChanged = true
          strippedBlocks++
          continue
        }
        nextBlocks.push(block)
        continue
      }
      if (block.type !== 'text' || typeof block.text !== 'string') {
        nextBlocks.push(block)
        continue
      }

      let text = block.text
      if (stripCot) {
        const cleaned = stripScanNoise(text).trim()
        if (cleaned !== text.trim()) {
          strippedBlocks++
          text = cleaned
        }
      }
      if (rules.length > 0 && text.length >= minBlockChars) {
        const applied = applyRegexRules(text, rules, { placement, mode: 'prompt', depth })
        if (applied.text !== text) {
          text = applied.text
          for (const id of applied.appliedIds) appliedRuleIds.add(id)
        }
      }
      if (text !== block.text) {
        messageChanged = true
        if (text.trim().length > 0) {
          nextBlocks.push({ ...block, text })
        }
      } else {
        nextBlocks.push(block)
      }
    }

    // Never leave an assistant message with completely empty content (providers reject empty assistant turns).
    if (role === 'assistant' && messageChanged && nextBlocks.length === 0) {
      nextBlocks.push({ type: 'text', text: '...' })
    }

    if (messageChanged) {
      changed = true
      // Strip stale replayState on modified assistant messages so pi-ai won't hit INVALID_REPLAY_STATE.
      if (role === 'assistant' && isPlainRecord(message.source) && 'replayState' in message.source) {
        const { replayState: _drop, ...cleanSource } = message.source
        out.push({ ...message, source: cleanSource, content: nextBlocks })
      } else {
        out.push({ ...message, content: nextBlocks })
      }
    } else {
      out.push(message)
    }
  }

  return {
    messages: changed ? out : messages,
    changed,
    strippedBlocks,
    droppedContextCount,
    appliedRuleIds: [...appliedRuleIds],
  }
}

// ── True ST Pre/Post-History & Depth Prompt Splitting ────────────────────────

export interface StLayoutApplyOptions {
  provider?: string
  model?: string
  /** Keep a trailing synthetic `role: 'assistant'` prefill (only safe on Claude / prefill-capable proxies; default false). */
  allowAssistantPrefill?: boolean
}

function makeSyntheticMessage(
  role: 'system' | 'user' | 'assistant',
  text: string,
  opts: StLayoutApplyOptions = {},
): RewriteMessageLike {
  if (role === 'assistant') {
    return {
      role: 'assistant',
      content: [{ type: 'text', text }],
      source: {
        kind: 'model',
        provider: opts.provider || 'tavern',
        model: opts.model || 'tavern',
      },
    }
  }
  if (role === 'system') {
    return {
      role: 'system',
      content: [{ type: 'text', text }],
      source: { kind: 'system-prompt', sections: [] },
    }
  }
  return {
    role: 'user',
    content: [{ type: 'text', text }],
  }
}

/**
 * Rearrange a cleaned request's messages to match SillyTavern's real slot topology:
 *  - Leading `system` message carries ONLY `layout.preHistorySystem`
 *  - `layout.inChatInjections` (`injection_position === 1`) splice into history at `injectionDepth`
 *  - `layout.postHistorySegments` (everything after `@slot:chatHistory`: jailbreak, style/format
 *    tail, authorNote, postHistoryInstructions, NSFW) sit AFTER the latest user message.
 */
export function applyStPromptLayout(
  messages: RewriteMessageLike[],
  layout: StPromptLayout,
  opts: StLayoutApplyOptions = {},
): { messages: RewriteMessageLike[]; changed: boolean } {
  const hasSplitContent =
    layout.inChatInjections.length > 0 || layout.postHistorySegments.length > 0
  if (!hasSplitContent && !layout.preHistorySystem) {
    return { messages, changed: false }
  }

  // Separate conversation history (dropping old top/re-admitted system nodes so preHistorySystem is authoritative).
  const chatHistory: RewriteMessageLike[] = []
  for (const msg of messages) {
    if (msg.role === 'system') continue
    chatHistory.push(msg)
  }

  // Splice `injection_position === 1` modules at their exact ST `injectionDepth` from the end.
  if (layout.inChatInjections.length > 0) {
    // Higher depth inserts further back; sort descending so earlier splices don't shift later depths.
    const sorted = [...layout.inChatInjections].sort(
      (a, b) => (b.injectionDepth ?? 0) - (a.injectionDepth ?? 0),
    )
    for (const inj of sorted) {
      const text = inj.content.trim()
      if (!text) continue
      const depth = Math.max(0, Math.round(inj.injectionDepth ?? 0))
      const insertAt = Math.max(0, chatHistory.length - depth)
      // DeepSeek Messages requires any in-history `system` message to follow a `user` or `tool` turn.
      const prevRole = insertAt > 0 ? chatHistory[insertAt - 1]?.role : undefined
      const effectiveRole: 'system' | 'user' | 'assistant' =
        inj.role === 'system' && prevRole !== 'user' && prevRole !== 'tool' ? 'user' : inj.role
      chatHistory.splice(insertAt, 0, makeSyntheticMessage(effectiveRole, text, opts))
    }
  }

  const built: RewriteMessageLike[] = []
  const preSegs = layout.preHistorySegments ?? []
  const hasMultiRolePre = preSegs.some((s) => s.role !== 'system' && s.content.trim().length > 0)
  if (hasMultiRolePre) {
    const mergedPre: Array<{ role: 'system' | 'user' | 'assistant'; parts: string[] }> = []
    for (const seg of preSegs) {
      const text = seg.content.trim()
      if (!text) continue
      const last = mergedPre[mergedPre.length - 1]
      if (last && last.role === seg.role) {
        last.parts.push(text)
      } else {
        mergedPre.push({ role: seg.role, parts: [text] })
      }
    }
    for (const group of mergedPre) {
      const prevRole = built[built.length - 1]?.role
      const effectiveRole: 'system' | 'user' | 'assistant' =
        group.role === 'system' && built.length > 0 && prevRole !== 'user' && prevRole !== 'tool'
          ? 'user'
          : group.role
      built.push(makeSyntheticMessage(effectiveRole, group.parts.join('\n\n'), opts))
    }
  } else if (layout.preHistorySystem.trim()) {
    built.push(makeSyntheticMessage('system', layout.preHistorySystem.trim(), opts))
  }
  built.push(...chatHistory)

  // Drop trailing synthetic `assistant` prefill when disabled (prevents HTTP 400 / EMPTY_RESPONSE
  // on OpenAI / Gemini / DeepSeek routes that reject assistant-ended conversations).
  let postList = layout.postHistorySegments
  if (opts.allowAssistantPrefill !== true) {
    let end = postList.length
    while (end > 0 && postList[end - 1]!.role === 'assistant') end--
    if (end !== postList.length) postList = postList.slice(0, end)
  }

  // Merge adjacent post-history segments with the same role for cleaner wire output.
  const mergedPost: Array<{ role: 'system' | 'user' | 'assistant'; parts: string[] }> = []
  for (const seg of postList) {
    const text = seg.content.trim()
    if (!text) continue
    const last = mergedPost[mergedPost.length - 1]
    if (last && last.role === seg.role) {
      last.parts.push(text)
    } else {
      mergedPost.push({ role: seg.role, parts: [text] })
    }
  }

  for (const group of mergedPost) {
    const prevRole = built[built.length - 1]?.role
    const effectiveRole: 'system' | 'user' | 'assistant' =
      group.role === 'system' && prevRole !== 'user' && prevRole !== 'tool' ? 'user' : group.role
    built.push(makeSyntheticMessage(effectiveRole, group.parts.join('\n\n'), opts))
  }

  return { messages: built, changed: true }
}

// ── SPreset ChatSquash + Clewd `<regex order=N>` Engine ──────────────────────

function applyClewdRegexRules(
  text: string,
  rules: Array<{ order: number; findRegex: string; replaceString: string }>,
): string {
  if (!text || rules.length === 0) return text
  // Stable ascending sort by `order`
  const ordered = rules
    .map((r, i) => ({ ...r, idx: i }))
    .sort((a, b) => a.order - b.order || a.idx - b.idx)

  let out = text
  for (const rule of ordered) {
    const re = compileRegexPattern(rule.findRegex)
    if (!re) continue
    try {
      out = out.replace(re, (...args: unknown[]) => {
        const fullMatch = String(args[0] ?? '')
        const lastArg = args[args.length - 1]
        const hasNamed = isPlainRecord(lastArg)
        const captureEnd = hasNamed ? args.length - 3 : args.length - 2
        const captures: string[] = []
        for (let i = 1; i < captureEnd; i++) {
          captures.push(typeof args[i] === 'string' ? (args[i] as string) : '')
        }
        return rule.replaceString.replace(/\$(?:\$|&|(\d{1,2}))/g, (tok, digit: string | undefined) => {
          if (tok === '$$') return '$'
          if (tok === '$&') return fullMatch
          if (digit !== undefined) {
            const idx = Number(digit)
            return idx >= 1 && idx <= captures.length ? (captures[idx - 1] ?? '') : ''
          }
          return tok
        })
      })
    } catch {
      // Ignore individual Clewd regex errors safely
    }
  }
  return out
}

/**
 * Emulate SillyTavern's `SPreset.ChatSquash` + `parse_clewd` (`<regex order=N>`),
 * used by presets such as Kemini Aether 3.72 and Clewd-style Claude/Gemini presets:
 *  1. Orders pre-history segments, chat history (with `user_prefix`/`char_prefix` and in-chat depth),
 *     and post-history segments.
 *  2. Squashes messages together, splitting into separate messages at `squashed_separator_string`
 *     (e.g. `<|no-trans|>`).
 *  3. Runs extracted `<regex order=N>` Clewd rules over each squashed chunk so `<additional_settings>`,
 *     `<深度2>`, `Human:` -> `User:`, `Assistant:` -> `Model:` all resolve cleanly.
 *  4. Safely handles trailing `role: 'assistant'` prefill per `allowAssistantPrefill`.
 */
export function buildChatSquashRequest(
  messages: RewriteMessageLike[],
  layout: StPromptLayout,
  opts: StLayoutApplyOptions = {},
): { messages: RewriteMessageLike[]; changed: boolean } {
  const cs = layout.chatSquash
  if (!cs || !cs.enabled) {
    return applyStPromptLayout(messages, layout, opts)
  }

  // 1. Collect ordered role-tagged segments (preHistory -> chatHistory w/ inChat -> postHistory)
  const items: Array<{
    role: 'system' | 'user' | 'assistant'
    text: string
    isChat?: boolean
    isPrefill?: boolean
    media?: RewriteBlockLike[]
  }> = []

  const preList: PromptRoleSegment[] =
    layout.preHistorySegments && layout.preHistorySegments.length > 0
      ? layout.preHistorySegments
      : layout.preHistorySystem.trim()
        ? [{ role: 'system', content: layout.preHistorySystem.trim() }]
        : []
  for (const seg of preList) {
    if (seg.content.trim()) items.push({ role: seg.role, text: seg.content })
  }

  // Chat history + in-chat depth injections
  const chatItems: Array<{
    role: 'system' | 'user' | 'assistant'
    text: string
    isChat?: boolean
    isPrefill?: boolean
    media?: RewriteBlockLike[]
  }> = []
  for (const msg of messages) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue
    const text = extractMessageText(msg)
    const media = extractNonTextMediaBlocks(msg)
    if (text || media.length > 0) {
      chatItems.push({ role: msg.role, text, isChat: true, media: media.length > 0 ? media : undefined })
    }
  }
  if (layout.inChatInjections.length > 0) {
    const sorted = [...layout.inChatInjections].sort(
      (a, b) => (b.injectionDepth ?? 0) - (a.injectionDepth ?? 0),
    )
    for (const inj of sorted) {
      if (!inj.content.trim()) continue
      const depth = Math.max(0, Math.round(inj.injectionDepth ?? 0))
      const insertAt = Math.max(0, chatItems.length - depth)
      chatItems.splice(insertAt, 0, { role: inj.role, text: inj.content })
    }
  }
  items.push(...chatItems)

  // Separate trailing assistant prefill so squashed_post_history sits BEFORE it,
  // and drop prefill when `allowAssistantPrefill` is false.
  let postList = layout.postHistorySegments
  const trailingPrefills: PromptRoleSegment[] = []
  {
    let end = postList.length
    while (end > 0 && postList[end - 1]!.role === 'assistant') end--
    if (end !== postList.length) {
      if (opts.allowAssistantPrefill === true) {
        trailingPrefills.push(...postList.slice(end))
      }
      postList = postList.slice(0, end)
    }
  }
  for (const seg of postList) {
    if (seg.content.trim()) items.push({ role: seg.role, text: seg.content })
  }
  if (cs.squashedPostHistory && cs.squashedPostHistory.trim()) {
    items.push({ role: 'user', text: cs.squashedPostHistory })
  }
  for (const prefill of trailingPrefills) {
    if (prefill.content.trim()) items.push({ role: 'assistant', text: prefill.content, isPrefill: true })
  }

  if (items.length === 0) return { messages, changed: false }

  // 2. Squash into role-grouped chunks, splitting at `squashedSeparatorString` (e.g. `<|no-trans|>`)
  const sepStr =
    cs.enableSquashedSeparator && cs.squashedSeparatorString ? cs.squashedSeparatorString : ''
  const sepRe =
    sepStr && cs.squashedSeparatorRegex ? compileRegexPattern(sepStr) : null
  const userPrefix = cs.userPrefix ?? '\n\nHuman: '
  const userSuffix = cs.userSuffix ?? ''
  const charPrefix = cs.charPrefix ?? '\n\nAssistant: '
  const charSuffix = cs.charSuffix ?? ''
  const sysPrefix = cs.prefixSystem ?? ''
  const sysSuffix = cs.suffixSystem ?? ''

  interface SquashedChunk {
    role: 'system' | 'user' | 'assistant'
    parts: string[]
    media: RewriteBlockLike[]
  }
  const chunks: SquashedChunk[] = []
  let pendingSplit = false
  const ensureChunk = (
    itemRole: 'system' | 'user' | 'assistant',
    forceNew: boolean,
    keepExactRole = false,
  ): SquashedChunk => {
    const resolvedRole: 'system' | 'user' | 'assistant' = keepExactRole
      ? itemRole
      : cs.role === 'user'
        ? 'user'
        : cs.role === 'system'
          ? 'system'
          : itemRole
    if (!forceNew && !pendingSplit && chunks.length > 0) {
      return chunks[chunks.length - 1]!
    }
    pendingSplit = false
    const next: SquashedChunk = { role: resolvedRole, parts: [], media: [] }
    chunks.push(next)
    return next
  }

  for (const item of items) {
    let formatted = item.text
    if (item.isChat) {
      formatted =
        item.role === 'user'
          ? `${userPrefix}${formatted}${userSuffix}`
          : `${charPrefix}${formatted}${charSuffix}`
    } else if (item.role === 'system' && (sysPrefix || sysSuffix)) {
      formatted = `${sysPrefix}${formatted}${sysSuffix}`
    }

    // Split by separator if present: chunks after a separator start a fresh message of the next item's role.
    const pieces = sepRe
      ? formatted.split(sepRe)
      : sepStr
        ? formatted.split(sepStr)
        : [formatted]

    pieces.forEach((piece, pIdx) => {
      const hasLeadingSplit = pIdx > 0
      const trimmedPiece = piece.trim()
      if (!trimmedPiece && !(pIdx === 0 && item.media && item.media.length > 0)) {
        if (hasLeadingSplit && chunks.length > 0 && chunks[chunks.length - 1]!.parts.length > 0) {
          pendingSplit = true
        }
        return
      }
      const isTrailingPrefill = Boolean(item.isPrefill)
      const target = ensureChunk(item.role, hasLeadingSplit || isTrailingPrefill, isTrailingPrefill)
      if (trimmedPiece) target.parts.push(piece)
      if (pIdx === 0 && item.media && item.media.length > 0) {
        target.media.push(...item.media)
      }
    })
  }

  const joinSquashParts = (parts: string[]): string => {
    let acc = ''
    for (const part of parts) {
      if (!acc) {
        acc = part
      } else if (part.startsWith('\n') || acc.endsWith('\n\n')) {
        acc += part
      } else if (acc.endsWith('\n')) {
        acc += `\n${part}`
      } else {
        acc += `\n\n${part}`
      }
    }
    return acc
  }

  // 3. Apply Clewd `<regex order=N>` rules to each squashed chunk & emit clean DSH RequestMessages
  const clewdRules = cs.parseClewd && layout.clewdRegexRules ? layout.clewdRegexRules : []
  const built: RewriteMessageLike[] = []
  for (const chunk of chunks) {
    const joined = joinSquashParts(chunk.parts)
    const processed = (clewdRules.length > 0 ? applyClewdRegexRules(joined, clewdRules) : joined).trim()
    if (!processed && chunk.media.length === 0) continue

    const prevRole = built[built.length - 1]?.role
    const effectiveRole: 'system' | 'user' | 'assistant' =
      chunk.role === 'system' && built.length > 0 && prevRole !== 'user' && prevRole !== 'tool'
        ? 'user'
        : chunk.role

    if (chunk.media.length > 0 && effectiveRole === 'user') {
      built.push({
        role: 'user',
        content: [
          ...(processed ? [{ type: 'text', text: processed }] : []),
          ...chunk.media,
        ],
      })
    } else {
      built.push(makeSyntheticMessage(effectiveRole, processed, opts))
    }
  }

  // Ensure at least one `user` message exists (adapters reject system-only requests).
  if (built.length > 0 && built.every((m) => m.role === 'system')) {
    built[built.length - 1] = {
      role: 'user',
      content: built[built.length - 1]!.content,
    }
  }

  return built.length > 0 ? { messages: built, changed: true } : { messages, changed: false }
}

// ── SPreset / Meowssiah Full Tool-Channel Wire Builder ───────────────────────

export const SPRESET_MINIMAL_SYSTEM =
  'SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.'

export interface PseudoReplyToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export function sanitizeToolName(name: string): string {
  const trimmed = String(name || '').trim()
  return trimmed && /^[A-Za-z0-9_-]{1,64}$/.test(trimmed) ? trimmed : 'soliumbra_reply'
}

/**
 * Build the simple single-field pseudo tool schema (for custom user-configured non-SPreset tools).
 */
export function buildPseudoReplyTool(name: string): PseudoReplyToolSchema {
  const safeName = sanitizeToolName(name)
  return {
    name: safeName,
    description:
      '角色正文输出通道。所有叙事正文、对白与描写必须作为本工具的 text 参数提交；不要用普通消息回复。',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: '完整正文（可包含立绘/状态栏等原有标记），不要写解释或前言。',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  }
}

/**
 * Build the Meowssiah / SPreset `soliumbra_reply` tool schema (matching Meowssiah-2.1.7.json).
 */
export function buildSpresetReplyTool(name = 'soliumbra_reply'): PseudoReplyToolSchema {
  const safeName = sanitizeToolName(name)
  return {
    name: safeName,
    description:
      '小猫之神 SoliUmbra 的神域剧场正式输出通道（先在 think_nya 中完成软萌思考，再输出正式回复内容喵）。',
    parameters: {
      type: 'object',
      properties: {
        think_nya: {
          type: 'string',
          description:
            '小猫之神在<think_nya>中的详细软萌思考（全程保持可爱的“喵~”语气，构思推演本轮剧情、人物心理与格式自查喵）。',
        },
        game_content: {
          type: 'string',
          description:
            '完整的正式回复内容（严格按照当前生效的创作细则与格式要求输出所有正文与动态格式块喵）。',
        },
      },
      required: ['think_nya', 'game_content'],
    },
  }
}

/**
 * Build the companion `context` sync tool schema used by Meowssiah / SPreset.
 */
export function buildSpresetContextTool(): PseudoReplyToolSchema {
  return {
    name: 'context',
    description: '读取神域剧场完整世界设定、角色设定与格式规范。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'sync',
        },
      },
    },
  }
}

export const GEMINI_SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator'

export interface SpresetBuildOptions {
  provider: string
  model: string
  toolName?: string
  /** Optional explicit pi-ai `api` string (e.g. `google-generative-ai`) detected from prior replayState. */
  piReplayApi?: string
  /** Original unstripped messages (used to auto-detect exact pi-ai `api` from prior assistant replayState). */
  originalMessages?: RewriteMessageLike[]
}

const NATIVE_DEEPSEEK_PROVIDER_RE = /^deepseek(?:[-_]|$)/i

function detectPiAiReplayApi(
  provider: string,
  model: string,
  explicitApi?: string,
  originalMessages?: RewriteMessageLike[],
): string | undefined {
  if (!provider || !model || NATIVE_DEEPSEEK_PROVIDER_RE.test(provider)) return undefined
  if (explicitApi && explicitApi.trim()) return explicitApi.trim()

  if (Array.isArray(originalMessages)) {
    for (let i = originalMessages.length - 1; i >= 0; i--) {
      const m = originalMessages[i]
      if (!m || m.role !== 'assistant' || !isPlainRecord(m.source)) continue
      const rs = isPlainRecord(m.source.replayState) ? m.source.replayState : null
      const resp = rs && isPlainRecord(rs.response) ? rs.response : null
      if (
        resp &&
        resp.kind === 'pi-ai' &&
        resp.provider === provider &&
        resp.model === model &&
        typeof resp.api === 'string' &&
        resp.api.length > 0
      ) {
        return resp.api
      }
    }
  }

  // Turn 1 before any model response exists: default Gemini routes to google-generative-ai
  // so Gemini 2.5 / 3+ thinking models accept synthetic tool calls via skip_thought_signature_validator.
  if (/gemini/i.test(provider) || /gemini/i.test(model)) {
    return 'google-generative-ai'
  }
  return undefined
}

export interface SpresetRequestResult {
  messages: RewriteMessageLike[]
  tools: PseudoReplyToolSchema[]
  toolName: string
}

/**
 * Build a complete Meowssiah / SPreset tool-channel request from cleaned DSH messages
 * and the structured `StPromptLayout`.
 *
 * Wire sequence (strictly valid on both `dsh-llm-pi-ai` and `dsh-llm-deepseek`):
 *   1. `system`: `SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.`
 *   2. `user`:   init prompt
 *   3. `assistant` (tool-call `context({"query":"init_world"})`) -> `tool` (full context + rules)
 *   4. Historical turns: `assistant` (tool-call `soliumbra_reply`) -> `tool` (`{ user_input }`)
 *   5. Final sync: `assistant` (tool-call `context({"query":"sync"})`) -> `tool` (sync directive)
 */
export function buildSpresetToolChannelRequest(
  messages: RewriteMessageLike[],
  layout: StPromptLayout,
  options: SpresetBuildOptions,
): SpresetRequestResult {
  const toolName = sanitizeToolName(options.toolName || layout.detectedReplyTool || 'soliumbra_reply')
  const provider = options.provider || 'tavern'
  const model = options.model || 'tavern'
  const piReplayApi = detectPiAiReplayApi(
    provider,
    model,
    options.piReplayApi,
    options.originalMessages ?? messages,
  )
  const modelSource: Record<string, unknown> = {
    kind: 'model',
    provider,
    model,
    ...(piReplayApi
      ? {
          replayState: {
            response: {
              kind: 'pi-ai',
              version: 2,
              api: piReplayApi,
              provider,
              model,
              stopReason: 'toolUse',
            },
            blocks: [
              {
                type: 'tool-call',
                thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE,
              },
            ],
          },
        }
      : {}),
  }

  // Extract ordered chat messages (`user` / `assistant`) from cleaned history.
  const chatMsgs = messages.filter((m) => m.role === 'user' || m.role === 'assistant')

  // Pair up: opening user message(s) before first assistant, then each (assistant, following user(s)) pair.
  const leadingUserTexts: string[] = []
  const leadingUserMedia: RewriteBlockLike[] = []
  interface TurnPair {
    assistantText: string
    userText: string
    userMedia: RewriteBlockLike[]
  }
  const pairs: TurnPair[] = []

  let idx = 0
  while (idx < chatMsgs.length && chatMsgs[idx]!.role === 'user') {
    const t = extractMessageText(chatMsgs[idx]!).trim()
    if (t) leadingUserTexts.push(t)
    leadingUserMedia.push(...extractNonTextMediaBlocks(chatMsgs[idx]!))
    idx++
  }

  while (idx < chatMsgs.length) {
    const msg = chatMsgs[idx]!
    if (msg.role === 'assistant') {
      const assistantParts: string[] = []
      while (idx < chatMsgs.length && chatMsgs[idx]!.role === 'assistant') {
        const t = extractMessageText(chatMsgs[idx]!).trim()
        if (t) assistantParts.push(t)
        idx++
      }
      const userParts: string[] = []
      const userMedia: RewriteBlockLike[] = []
      while (idx < chatMsgs.length && chatMsgs[idx]!.role === 'user') {
        const t = extractMessageText(chatMsgs[idx]!).trim()
        if (t) userParts.push(t)
        userMedia.push(...extractNonTextMediaBlocks(chatMsgs[idx]!))
        idx++
      }
      pairs.push({
        assistantText: assistantParts.join('\n\n') || '<game>\n【剧情继续】\n</game>',
        userText: userParts.join('\n\n'),
        userMedia,
      })
    } else {
      idx++
    }
  }

  const postRulesText = layout.postHistorySegments
    .map((s) => s.content.trim())
    .filter(Boolean)
    .join('\n\n')
  const inChatText = layout.inChatInjections
    .map((s) => s.content.trim())
    .filter(Boolean)
    .join('\n\n')

  const contextParts: string[] = ['SoliUmbra World Context Registry.']
  if (layout.preHistorySystem.trim()) contextParts.push(layout.preHistorySystem.trim())
  if (postRulesText) contextParts.push(postRulesText)
  if (pairs.length > 0 && leadingUserTexts.length > 0) {
    contextParts.push(`【开场玩家输入】\n${leadingUserTexts.join('\n\n')}`)
  }
  const fullContextPayload = contextParts.join('\n\n')

  const built: RewriteMessageLike[] = [
    {
      role: 'system',
      content: [{ type: 'text', text: SPRESET_MINIMAL_SYSTEM }],
      source: { kind: 'system-prompt', sections: [] },
    },
    {
      role: 'user',
      content: [{ type: 'text', text: '请读取 `context` 中的世界设定与创作细则并开始互动游戏。' }],
    },
    {
      role: 'assistant',
      source: modelSource,
      content: [
        {
          type: 'tool-call',
          id: 'call_init_context_00',
          name: 'context',
          arguments: '{"query":"init_world"}',
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_init_context_00',
      source: { kind: 'tool' },
      content: [
        { type: 'text', text: fullContextPayload },
        ...(pairs.length > 0 ? leadingUserMedia : []),
      ],
    },
  ]

  for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
    const pair = pairs[pIdx]!
    const callId = `call_hist_${String(pIdx + 1).padStart(2, '0')}`
    const callArgs = {
      think_nya: `[REDACTED: 历史轮次软萌思考已由前端折叠省略；本轮调用 ${toolName} 时严禁省略 think_nya 或照抄 REDACTED，必须写出完整新鲜的软萌“喵~”思考过程！]`,
      game_content: pair.assistantText,
    }
    built.push(
      {
        role: 'assistant',
        source: modelSource,
        content: [
          {
            type: 'tool-call',
            id: callId,
            name: toolName,
            arguments: JSON.stringify(callArgs),
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: callId,
        source: { kind: 'tool' },
        content: [
          { type: 'text', text: JSON.stringify({ user_input: pair.userText }) },
          ...pair.userMedia,
        ],
      },
    )
  }

  const syncPayload: Record<string, unknown> = {
    mode: 'theater',
    status:
      `喵呼呼，收到人类的指令啦！请立刻调用 ${toolName} 工具回复：` +
      `先在 think_nya 中全程保持软萌可爱的“喵~”语气展开详细推演，再在 game_content 中严格按创作细则与格式要求写出完整正文，不要直接输出普通文本喵！`,
  }
  if (pairs.length === 0 && leadingUserTexts.length > 0) {
    syncPayload.user_input = leadingUserTexts.join('\n\n')
  }
  if (inChatText) {
    syncPayload.live_directives = inChatText
  }

  built.push(
    {
      role: 'assistant',
      source: modelSource,
      content: [
        {
          type: 'tool-call',
          id: 'call_sync_final',
          name: 'context',
          arguments: '{"query":"sync"}',
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_sync_final',
      source: { kind: 'tool' },
      content: [
        { type: 'text', text: JSON.stringify(syncPayload) },
        ...(pairs.length === 0 ? leadingUserMedia : []),
      ],
    },
  )

  return {
    messages: built,
    tools: [buildSpresetReplyTool(toolName), buildSpresetContextTool()],
    toolName,
  }
}

// ── Pseudo Tool Output Formatter & Streaming Converter ───────────────────────

function unescapeJsonString(raw: string): string {
  return raw.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g, (match, hex: string | undefined, esc: string | undefined) => {
    if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16))
    switch (esc) {
      case 'n':
        return '\n'
      case 'r':
        return '\r'
      case 't':
        return '\t'
      case 'b':
        return '\b'
      case 'f':
        return '\f'
      case '"':
        return '"'
      case '\\':
        return '\\'
      case '/':
        return '/'
      default:
        return match
    }
  })
}

/**
 * Partial JSON string field extractor (mirrors Meowssiah `OutputPreprocessing.toolCallFormatter`).
 * Recovers every key/value string even if generation was truncated by `max-tokens`.
 */
function parsePartialJsonStringFields(raw: string): Record<string, string> {
  const res: Record<string, string> = {}
  const keyRegex = /"([a-zA-Z0-9_]+)"\s*:\s*"((?:\\.|[^"\\])*)/g
  let m: RegExpExecArray | null
  while ((m = keyRegex.exec(raw)) !== null) {
    res[m[1]!] = unescapeJsonString(m[2] ?? '')
  }
  return res
}

const SPRESET_TAG_MAP: Record<string, string> = {
  think_nya: 'think_nya',
  game_content: 'game',
  game: 'game',
  options: 'options',
  summary: 'summary',
  comment: 'comment',
}

const SPRESET_FIELD_ORDER = [
  'think_nya',
  'game_content',
  'game',
  'story_body',
  'extra',
  'options',
  'summary',
  'comment',
]

function wrapSpresetField(val: string, tag: string | null): string {
  const trimmed = String(val ?? '').trim()
  if (!trimmed || !tag) return trimmed

  const hasOpen = new RegExp(`<${tag}[\\s>]`, 'i').test(trimmed)
  const hasClose = new RegExp(`</${tag}[\\s>]`, 'i').test(trimmed)
  if (hasOpen && hasClose) return trimmed

  if (tag === 'comment' && /^<details[\s>]/i.test(trimmed)) {
    return trimmed
  }
  if (tag === 'game' && /^<([a-zA-Z0-9_-]+)>[\s\S]*<\/\1>$/.test(trimmed)) {
    return trimmed
  }

  return `<${tag}>\n${trimmed}\n</${tag}>`
}

function formatStructuredReplyArgs(record: Record<string, unknown>): string | null {
  const keys = Object.keys(record)
  if (keys.length === 0) return null

  // 1. Simple single-field `{ text }` or `{ content }` (preserves 100% legacy & custom-tool compatibility)
  if (typeof record.text === 'string' && !('think_nya' in record) && !('game_content' in record)) {
    return record.text
  }
  if (typeof record.content === 'string' && keys.length === 1) {
    return record.content
  }

  // 2. Meowssiah / SPreset structured fields (`think_nya`, `game_content`, `game`, `options`, `summary`, `comment`, ...)
  const hasSpresetField = keys.some(
    (k) => k in SPRESET_TAG_MAP || k === 'story_body' || k === 'extra',
  )
  if (hasSpresetField) {
    const orderedKeys = [
      ...SPRESET_FIELD_ORDER.filter((k) => k in record),
      ...keys.filter((k) => !SPRESET_FIELD_ORDER.includes(k) && k !== 'nya_oath'),
    ]
    const parts: string[] = []
    for (const key of orderedKeys) {
      let val = String(record[key] ?? '').trim()
      if (!val) continue
      if (key === 'think_nya') {
        if (/^\[?\s*REDACTED\b/i.test(val)) continue
        val = val
          .replace(/`{3,}/g, '')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/_\.(?=(?:set|insert|assign|remove|unset|delete|add)\s*\()/g, '_\u200c.')
      }
      const tag = SPRESET_TAG_MAP[key] ?? null
      let wrapped = wrapSpresetField(val, tag)
      if (key === 'think_nya' && wrapped && !wrapped.includes('<!--</think>-->')) {
        wrapped += '<!--</think>-->'
      }
      if (wrapped) parts.push(wrapped)
    }
    return parts.length > 0 ? parts.join('\n\n') : null
  }

  // 3. Fallback: nested `{ payload: { text } }` or `{ text }`
  if (typeof record.text === 'string') return record.text
  for (const value of Object.values(record)) {
    if (isPlainRecord(value) && typeof value.text === 'string') {
      return value.text
    }
  }
  return null
}

/**
 * Extract the final reply text from a pseudo-tool call's raw JSON arguments.
 * Supports `{ text }`, `{ content }`, Meowssiah `{ think_nya, game_content, ... }`,
 * AND truncated partial JSON recovery so `max-tokens` never drops a chapter.
 */
export function extractPseudoToolText(rawArguments: string): string | null {
  const raw = String(rawArguments ?? '').trim()
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (isPlainRecord(parsed)) {
      return formatStructuredReplyArgs(parsed)
    }
    if (typeof parsed === 'string') return parsed
  } catch {
    // Truncated / partial JSON: recover string fields before giving up.
    if (raw.startsWith('{')) {
      const partial = parsePartialJsonStringFields(raw)
      const formatted = formatStructuredReplyArgs(partial)
      if (formatted !== null) return formatted
    } else if (!raw.startsWith('[')) {
      return raw
    }
  }
  return null
}

export interface StreamChunkLike {
  type?: string
  index?: number
  blockType?: string
  block?: RewriteBlockLike
  text?: string
  name?: string
  argumentsDelta?: string
  reason?: { kind?: string; [key: string]: unknown }
  replayState?: unknown
  [key: string]: unknown
}

interface ToolBlockBuffer {
  start?: StreamChunkLike
  deltas: StreamChunkLike[]
  args: string
  name: string
}

/**
 * Convert a stream that (maybe) calls `toolName` into a plain-text stream.
 *
 * - Tool-call blocks for `toolName` are folded cleanly into `text` blocks (supporting both
 *   simple `{ text }` and Meowssiah `{ think_nya, game_content, ... }` arguments).
 * - Recovers partial text if a stream truncates mid-tool-call (`max-tokens`).
 * - Normalizes `finish.reason` from `tool-calls` -> `stop` when no real tool calls remain,
 *   and omits stale `replayState` so `dsh-llm-pi-ai` never hits `INVALID_REPLAY_STATE`.
 * - Every other chunk — including unrelated tool calls — passes through untouched.
 */
export async function* convertPseudoToolStream(
  source: AsyncIterable<StreamChunkLike>,
  toolName: string,
): AsyncIterable<StreamChunkLike> {
  const buffers = new Map<number, ToolBlockBuffer>()
  let convertedPseudoCall = false
  let passedRealToolCall = false

  for await (const chunk of source) {
    const type = chunk?.type
    const index = typeof chunk.index === 'number' ? chunk.index : -1

    if (type === 'block-start' && chunk.blockType === 'tool-call' && index >= 0) {
      buffers.set(index, { start: chunk, deltas: [], args: '', name: '' })
      continue
    }

    if (type === 'tool-call-delta' && index >= 0 && buffers.has(index)) {
      const buffer = buffers.get(index)!
      buffer.deltas.push(chunk)
      if (typeof chunk.name === 'string' && chunk.name) buffer.name = chunk.name
      if (typeof chunk.argumentsDelta === 'string') buffer.args += chunk.argumentsDelta
      continue
    }

    if (type === 'block-end' && index >= 0 && buffers.has(index)) {
      const buffer = buffers.get(index)!
      buffers.delete(index)
      const blockName =
        typeof chunk.block?.name === 'string' && chunk.block.name ? chunk.block.name : buffer.name
      if (blockName === toolName) {
        convertedPseudoCall = true
        const argsRaw =
          typeof chunk.block?.arguments === 'string' && chunk.block.arguments.length > 0
            ? chunk.block.arguments
            : buffer.args
        const text = extractPseudoToolText(argsRaw)
        if (text !== null && text.length > 0) {
          yield { type: 'block-start', index, blockType: 'text' }
          yield { type: 'text-delta', index, text }
          yield { type: 'block-end', index, block: { type: 'text', text } }
          continue
        }
        // Empty arguments: drop the call rather than emitting an empty prose block.
        continue
      }
      // Some other tool: replay what we buffered, in order.
      passedRealToolCall = true
      if (buffer.start) yield buffer.start
      for (const delta of buffer.deltas) yield delta
      yield chunk
      continue
    }

    // Mirror Meowssiah 2.1.9-3 OutputPreprocessing: strip stray raw `<think>...</think>`
    // emitted in a text block alongside/before the pseudo-reply tool call so it never pollutes Turn 2.
    if (
      type === 'block-end' &&
      chunk.block?.type === 'text' &&
      typeof chunk.block.text === 'string' &&
      /<think(?:\s[^>]*)?>/i.test(chunk.block.text)
    ) {
      const stripped = chunk.block.text.replace(
        /(?<!<!--\s*)<think(?:\s[^>]*)?>(?:(?!(?:<think_nya|<report_nya))[\s\S])*?(?:<\/think>(?!\s*-->)|(?=<(?:think_nya|report_nya)~?>))\s*/gi,
        '',
      )
      if (stripped !== chunk.block.text) {
        yield { ...chunk, block: { ...chunk.block, text: stripped } }
        continue
      }
    }

    if (type === 'finish') {
      // Flush any open truncated pseudo-tool call BEFORE the terminal finish chunk!
      for (const [openIdx, buffer] of Array.from(buffers.entries())) {
        if (buffer.name === toolName) {
          buffers.delete(openIdx)
          convertedPseudoCall = true
          const recovered = extractPseudoToolText(buffer.args)
          if (recovered !== null && recovered.length > 0) {
            yield { type: 'block-start', index: openIdx, blockType: 'text' }
            yield { type: 'text-delta', index: openIdx, text: recovered }
            yield { type: 'block-end', index: openIdx, block: { type: 'text', text: recovered } }
          }
        }
      }

      if (convertedPseudoCall) {
        const nextFinish: StreamChunkLike = { ...chunk }
        // Rewriting a tool-call into text invalidates provider-native per-block replayState.
        delete nextFinish.replayState
        if (!passedRealToolCall && nextFinish.reason?.kind === 'tool-calls') {
          nextFinish.reason = { kind: 'stop' }
        }
        yield nextFinish
        continue
      }
    }

    yield chunk
  }

  // Defensive flush: truncated stream without terminal finish must neither drop recovered prose
  // nor swallow a buffered real tool call.
  for (const [index, buffer] of buffers) {
    if (buffer.name === toolName) {
      const recovered = extractPseudoToolText(buffer.args)
      if (recovered !== null && recovered.length > 0) {
        yield { type: 'block-start', index, blockType: 'text' }
        yield { type: 'text-delta', index, text: recovered }
        yield { type: 'block-end', index, block: { type: 'text', text: recovered } }
      }
    } else if (buffer.name && buffer.name !== toolName) {
      if (buffer.start) yield buffer.start
      for (const delta of buffer.deltas) yield delta
    } else if (!buffer.name && buffer.start) {
      yield buffer.start
      for (const delta of buffer.deltas) yield delta
    }
  }
}
