/**
 * Pseudo-tool output formatter & async stream converter.
 * Folds `soliumbra_reply` / custom reply tool calls into plain text blocks and recovers
 * partial JSON arguments on `max-tokens` truncation.
 */

import { isPlainRecord, type StreamChunkLike } from './types'

function unescapeJsonString(raw: string): string {
  return raw.replace(
    /\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g,
    (match, hex: string | undefined, esc: string | undefined) => {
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
    },
  )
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

interface ToolBlockBuffer {
  start?: StreamChunkLike
  deltas: StreamChunkLike[]
  args: string
  name: string
}

/**
 * Convert a stream that (maybe) calls `toolName` into a plain-text stream.
 *
 * - Tool-call blocks for `toolName` are folded cleanly into `text` blocks.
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
