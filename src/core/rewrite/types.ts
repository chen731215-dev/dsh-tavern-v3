/**
 * Shared structural types and pure helpers for request-time history rewriting.
 * Zero Node FS / DOM imports; mirrors DSH's RequestMessage shape structurally.
 */

import type { RegexRule } from '../types'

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

export interface StLayoutApplyOptions {
  provider?: string
  model?: string
  /** Keep a trailing synthetic `role: 'assistant'` prefill (only safe on Claude / prefill-capable proxies; default false). */
  allowAssistantPrefill?: boolean
}

export interface PseudoReplyToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface SpresetBuildOptions {
  provider: string
  model: string
  toolName?: string
  /** Optional explicit pi-ai `api` string (e.g. `google-generative-ai`) detected from prior replayState. */
  piReplayApi?: string
  /** Original unstripped messages (used to auto-detect exact pi-ai `api` from prior assistant replayState). */
  originalMessages?: RewriteMessageLike[]
}

export interface SpresetRequestResult {
  messages: RewriteMessageLike[]
  tools: PseudoReplyToolSchema[]
  toolName: string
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

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function toBlocks(content: unknown): RewriteBlockLike[] | null {
  if (!Array.isArray(content)) return null
  const blocks: RewriteBlockLike[] = []
  for (const item of content) {
    if (!isPlainRecord(item)) return null
    blocks.push(item as RewriteBlockLike)
  }
  return blocks
}

export function extractMessageText(message: RewriteMessageLike): string {
  if (typeof message.content === 'string') return message.content
  const blocks = toBlocks(message.content)
  if (!blocks) return ''
  return blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string' && b.text.length > 0)
    .map((b) => b.text as string)
    .join('\n')
}

export function extractNonTextMediaBlocks(message: RewriteMessageLike): RewriteBlockLike[] {
  const blocks = toBlocks(message.content)
  if (!blocks) return []
  return blocks.filter((b) => b.type === 'image')
}

export function makeSyntheticMessage(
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
