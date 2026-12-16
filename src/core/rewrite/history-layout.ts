/**
 * History cleaning (DSH context strip, CoT strip, ST chat-only depth promptOnly regexes)
 * and true SillyTavern pre/post-history + in-chat depth prompt splitting.
 */

import type { StPromptLayout } from '../types'
import { applyRegexRules } from '../regex-engine'
import { stripScanNoise } from '../worldbook'
import {
  isPlainRecord,
  makeSyntheticMessage,
  toBlocks,
  type RewriteBlockLike,
  type RewriteMessageLike,
  type RewriteOptions,
  type RewriteResult,
  type StLayoutApplyOptions,
} from './types'

/** DSH coding/harness context message sources (0.2.2 & 0.3.0-rc.3) that should never pollute RP history. */
export const DROPPED_HISTORY_CONTEXT_KINDS = new Set([
  'agent-instructions',
  'skill-catalog',
  'runtime-context',
  'time-context',
  'working-directory',
  'plan-mode',
  'ptc-mode',
  'action-cards',
  'goal',
  'schedule',
  'session-auto-resume',
  'subagent-settled',
  'timeline-priority',
  'model-selection',
])

function getSourceKind(message: RewriteMessageLike): string {
  return isPlainRecord(message.source) && typeof message.source.kind === 'string'
    ? message.source.kind
    : ''
}

function isDroppedDshContextMessage(message: RewriteMessageLike): boolean {
  if (message.role !== 'user') return false
  return DROPPED_HISTORY_CONTEXT_KINDS.has(getSourceKind(message))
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
