/**
 * SPreset `ChatSquash` + Clewd `<regex order=N>` request squashing engine.
 * Used by presets such as Kemini Aether 3.72 and Clewd-style Claude/Gemini presets.
 */

import type { PromptRoleSegment, StPromptLayout } from '../types'
import { compileRegexPattern } from '../regex-engine'
import { applyStPromptLayout } from './history-layout'
import {
  extractMessageText,
  extractNonTextMediaBlocks,
  isPlainRecord,
  makeSyntheticMessage,
  type RewriteBlockLike,
  type RewriteMessageLike,
  type StLayoutApplyOptions,
} from './types'

export function applyClewdRegexRules(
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
 * Emulate SillyTavern's `SPreset.ChatSquash` + `parse_clewd` (`<regex order=N>`):
 *  1. Orders pre-history segments, chat history (with `user_prefix`/`char_prefix` and in-chat depth),
 *     and post-history segments.
 *  2. Squashes messages together, splitting into separate messages at `squashed_separator_string`
 *     (e.g. `<|no-trans|>`).
 *  3. Runs extracted `<regex order=N>` Clewd rules over each squashed chunk.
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
