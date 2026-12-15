/**
 * Layer 2 — Read-only DSH Session Log Reader.
 *
 * INVARIANT: This module NEVER writes or rewrites DSH session log files.
 *
 * Performance & Reliability Guarantees (fixes GitHub #1 & #2):
 *  - Single-shot `zlib.zstdDecompressSync(buf)` fast path (Node zstd natively
 *    decompresses concatenated multi-frame files ~200x faster than frame-by-frame)
 *  - O(n) `parts.push()` + `join()` fallback when a trailing frame is truncated
 *  - Strict raw-file size caps on heuristic auto-detection (`8 MiB`) and full reads (`48 MiB`)
 *  - Zero-split line scanning + substring pre-filter before `JSON.parse` (skips multi-MB
 *    inline image / tool-result lines completely)
 *  - Bounded `(filePath, size, mtimeMs)` LRU caches for path lookup, preset, fork profile & messages
 */

import fs from 'node:fs'
import path from 'node:path'
import * as zlib from 'node:zlib'

const ZSTD_MAGIC_BYTES = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const ZSTD_MAGIC_LE = 0xfd2fb528
const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

/** Heuristic auto-detection (preset sniff / fork parent scan) skips oversized logs (> 8 MiB). */
export const HEURISTIC_LOG_MAX_BYTES = 8 * 1024 * 1024
/** Full text-message log read hard safety cap (48 MiB compressed / raw). */
export const FULL_LOG_MAX_BYTES = 48 * 1024 * 1024

type ZstdDecompressFn = (input: Uint8Array) => Buffer

const nativeZstdDecompress: ZstdDecompressFn | null = (() => {
  try {
    const fn = (zlib as unknown as { zstdDecompressSync?: unknown }).zstdDecompressSync
    return typeof fn === 'function' ? (fn as ZstdDecompressFn) : null
  } catch {
    return null
  }
})()

export interface SessionTextMessage {
  role: 'user' | 'assistant'
  text: string
  floor: number
}

export interface SessionForkProfile {
  isSeeded: boolean
  inheritedCount: number
  anchorSignature: string
  eventKeys: string[]
}

interface FileStatSig {
  size: number
  mtimeMs: number
}

function statLogFile(filePath: string): FileStatSig | null {
  try {
    const st = fs.statSync(filePath)
    return { size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return null
  }
}

class BoundedFileCache<T> {
  private readonly map = new Map<string, { size: number; mtimeMs: number; value: T }>()

  constructor(private readonly maxEntries: number) {}

  get(filePath: string, stat: FileStatSig): T | undefined {
    const hit = this.map.get(filePath)
    if (!hit) return undefined
    if (hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
      return hit.value
    }
    this.map.delete(filePath)
    return undefined
  }

  set(filePath: string, stat: FileStatSig, value: T): void {
    if (this.map.size >= this.maxEntries && !this.map.has(filePath)) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey !== undefined) this.map.delete(oldestKey)
    }
    this.map.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, value })
  }
}

const logPathCache = new Map<string, { filePath: string | null; checkedAt: number }>()
const LOG_PATH_CACHE_TTL_MS = 10_000
const presetIdCache = new BoundedFileCache<string | null>(256)
const forkProfileFileCache = new BoundedFileCache<SessionForkProfile | null>(256)
const messagesFileCache = new BoundedFileCache<SessionTextMessage[]>(32)

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** Iterate over lines of a potentially huge UTF-8 string without allocating a `split()` array. */
function forEachLine(text: string, visitor: (line: string) => boolean | void): void {
  const len = text.length
  let start = 0
  while (start < len) {
    let end = text.indexOf('\n', start)
    if (end < 0) end = len
    let lineEnd = end
    if (lineEnd > start && text.charCodeAt(lineEnd - 1) === 13) {
      lineEnd--
    }
    if (lineEnd > start) {
      const line = text.slice(start, lineEnd).trim()
      if (line) {
        if (visitor(line) === false) return
      }
    }
    start = end + 1
  }
}

/**
 * Build a deterministic prefix fingerprint from DSH session events so forked sessions
 * (which copy the parent prefix and mark `session/end-seed { inherited: true }`)
 * can reliably locate their parent session even when `parentSessionId` is absent.
 */
export function buildForkProfileFromEvents(
  events: readonly Record<string, unknown>[],
  headerIsSeeded = false,
  inheritedEventCountHint?: number,
): SessionForkProfile | null {
  let isSeeded = Boolean(headerIsSeeded)
  let inheritedEndKeyCount = -1
  const eventKeys: string[] = []

  for (const ev of events) {
    if (!isPlainRecord(ev)) continue
    const type = typeof ev.type === 'string' ? ev.type : ''
    if (type === 'session' || type === 'session/header') {
      if (ev.isSeeded === true || (isPlainRecord(ev.header) && ev.header.isSeeded === true)) {
        isSeeded = true
      }
      continue
    }

    if (type === 'session/end-seed') {
      const data = isPlainRecord(ev.data) ? ev.data : null
      if (data?.inherited === true) {
        isSeeded = true
        inheritedEndKeyCount = eventKeys.length
      }
      continue
    }

    if (typeof ev.seq === 'number' && Number.isFinite(ev.seq)) {
      const timePart = typeof ev.time === 'number' && Number.isFinite(ev.time) ? String(ev.time) : ''
      eventKeys.push(`${ev.seq}:${type}:${timePart}`)
    }
  }

  if (eventKeys.length === 0) return null

  const hint =
    typeof inheritedEventCountHint === 'number' &&
    Number.isFinite(inheritedEventCountHint) &&
    inheritedEventCountHint > 0
      ? Math.floor(inheritedEventCountHint)
      : 0
  const effectiveInherited = Math.max(inheritedEndKeyCount > 0 ? inheritedEndKeyCount : 0, hint)
  const inheritedCount =
    isSeeded && effectiveInherited > 0 ? Math.min(effectiveInherited, eventKeys.length) : eventKeys.length

  return {
    isSeeded,
    inheritedCount,
    anchorSignature: eventKeys.slice(0, 3).join('|'),
    eventKeys,
  }
}

/**
 * Read a session's fork prefix profile from a live DSH Session object if available,
 * falling back to its read-only on-disk `session.vN.jsonl[.zstd]` log (bounded & cached).
 */
export function readSessionForkProfile(
  sessionsRoot: string,
  sessionId: string,
  liveSession?: Record<string, unknown> | null,
  maxBytes = HEURISTIC_LOG_MAX_BYTES,
): SessionForkProfile | null {
  if (liveSession && typeof liveSession.snapshotEvents === 'function') {
    try {
      const raw = (liveSession.snapshotEvents as () => unknown)()
      if (Array.isArray(raw)) {
        const header = isPlainRecord(liveSession.header) ? liveSession.header : null
        const headerIsSeeded = header?.isSeeded === true
        const inheritedHint =
          typeof liveSession.inheritedEventCount === 'number'
            ? liveSession.inheritedEventCount
            : undefined
        const profile = buildForkProfileFromEvents(
          raw as Record<string, unknown>[],
          headerIsSeeded,
          inheritedHint,
        )
        if (profile) return profile
      }
    } catch {
      // Fall back to on-disk session log
    }
  }

  const filePath = findSessionLogFile(sessionsRoot, sessionId)
  if (!filePath) return null
  const stat = statLogFile(filePath)
  if (!stat) return null
  if (maxBytes > 0 && stat.size > maxBytes) {
    return null
  }

  const cached = forkProfileFileCache.get(filePath, stat)
  if (cached !== undefined) return cached

  let text: string
  try {
    text = readLogText(filePath, maxBytes)
  } catch {
    return null
  }
  if (!text) {
    forkProfileFileCache.set(filePath, stat, null)
    return null
  }

  // Fast-path: extract minimal `{ type, seq, time, isSeeded, data.inherited }` without full parse
  // of huge base64/tool lines when line > 256 KB.
  const events: Array<Record<string, unknown>> = []
  forEachLine(text, (line) => {
    if (line.length > 256 * 1024) {
      // Lightweight regex extraction for giant payload lines (e.g. inline images / huge tool output)
      const typeMatch = /"type"\s*:\s*"([^"]+)"/.exec(line.slice(0, 512))
      const seqMatch = /"seq"\s*:\s*(\d+)/.exec(line.slice(0, 512))
      const timeMatch = /"time"\s*:\s*(\d+)/.exec(line.slice(0, 512))
      if (typeMatch && seqMatch) {
        events.push({
          type: typeMatch[1],
          seq: Number(seqMatch[1]),
          ...(timeMatch ? { time: Number(timeMatch[1]) } : {}),
        })
      }
      return
    }
    try {
      const parsed: unknown = JSON.parse(line)
      if (isPlainRecord(parsed)) {
        events.push(parsed)
      }
    } catch {
      // Skip malformed JSONL line
    }
  })

  const profile = buildForkProfileFromEvents(events)
  forkProfileFileCache.set(filePath, stat, profile)
  return profile
}

/** Return candidate directory names for a session ID (both `session-<id>` and bare `<id>`). */
export function sessionIdCandidates(sessionId: string): string[] {
  const sid = String(sessionId || '').trim()
  if (!sid) return []
  const bare = sid.replace(/^session-/i, '')
  if (!bare) return [sid]
  const prefixed = `session-${bare}`
  return sid === prefixed ? [prefixed, bare] : [sid, prefixed, bare].filter((v, i, arr) => arr.indexOf(v) === i)
}

/** Choose the highest-generation `session[.vN].jsonl[.zstd]` log inside one directory. */
function findBestLogInDir(dir: string): string | null {
  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return null
  }

  let bestPath: string | null = null
  let bestGen = -1
  let bestMtime = -1

  for (const name of entries) {
    const m = SESSION_LOG_RE.exec(name)
    if (!m) continue
    const gen = m[1] ? Number(m[1]) : 0
    const full = path.join(dir, name)
    let mtime = 0
    try {
      mtime = fs.statSync(full).mtimeMs
    } catch {
      // ignore stat failure
    }
    if (gen > bestGen || (gen === bestGen && mtime > bestMtime)) {
      bestGen = gen
      bestMtime = mtime
      bestPath = full
    }
  }

  return bestPath
}

/**
 * Locate the highest-generation DSH session log file for `sessionId` under `sessionsRoot`.
 * Searches `<sessionsRoot>/<project>/<sid>/` as well as direct `<sessionsRoot>/<sid>/`,
 * matching both `session-<uuid>` and bare `<uuid>` directory names.
 */
export function findSessionLogFile(sessionsRoot: string, sessionId: string): string | null {
  const candidates = sessionIdCandidates(sessionId)
  if (candidates.length === 0 || !sessionsRoot) return null

  const cacheKey = `${sessionsRoot}\0${sessionId}`
  const now = Date.now()
  const cached = logPathCache.get(cacheKey)
  if (cached && now - cached.checkedAt < LOG_PATH_CACHE_TTL_MS) {
    if (cached.filePath === null || fs.existsSync(cached.filePath)) {
      return cached.filePath
    }
  }

  const remember = (result: string | null): string | null => {
    if (logPathCache.size >= 512) logPathCache.clear()
    logPathCache.set(cacheKey, { filePath: result, checkedAt: now })
    return result
  }

  // 1. Direct `<sessionsRoot>/<candidate>` match (also convenient for test fixtures)
  for (const cand of candidates) {
    const direct = findBestLogInDir(path.join(sessionsRoot, cand))
    if (direct) return remember(direct)
  }

  // 2. Standard DSH layout: `<sessionsRoot>/<project>/<sidDir>/`
  let projectDirs: fs.Dirent[]
  try {
    projectDirs = fs.readdirSync(sessionsRoot, { withFileTypes: true })
  } catch {
    return remember(null)
  }

  const candidateSet = new Set(candidates)
  const bare = candidates[candidates.length - 1] ?? ''
  let fallbackMatch: string | null = null

  for (const proj of projectDirs) {
    if (!proj.isDirectory()) continue
    const projPath = path.join(sessionsRoot, proj.name)

    // Fast exact directory probes first
    for (const cand of candidates) {
      const hit = findBestLogInDir(path.join(projPath, cand))
      if (hit) return remember(hit)
    }

    // Fallback scan for prefixed/suffixed directory names when bare ID is sufficiently specific
    if (!fallbackMatch && bare.length >= 8) {
      let subDirs: fs.Dirent[]
      try {
        subDirs = fs.readdirSync(projPath, { withFileTypes: true })
      } catch {
        continue
      }
      for (const sub of subDirs) {
        if (!sub.isDirectory()) continue
        if (candidateSet.has(sub.name) || sub.name.includes(bare)) {
          const hit = findBestLogInDir(path.join(projPath, sub.name))
          if (hit) {
            fallbackMatch = hit
            break
          }
        }
      }
    }
  }

  return remember(fallbackMatch)
}

/** Locate valid zstd frame boundary offsets within a multi-frame zstd buffer. */
function scanZstdFrameOffsets(buf: Buffer): number[] {
  const starts: number[] = []
  let pos = 0
  while (pos + 5 <= buf.length) {
    const idx = buf.indexOf(ZSTD_MAGIC_BYTES, pos)
    if (idx < 0 || idx + 5 > buf.length) break
    const descriptor = buf.readUInt8(idx + 4)
    // Reserved/unused bits in zstd Frame_Header_Descriptor (bits 3..4 must be 0 for standard frames)
    if ((descriptor & 0x18) === 0) {
      starts.push(idx)
    }
    pos = idx + 4
  }
  return starts
}

/**
 * Decompress a plain or multi-frame zstd session log file into UTF-8 text.
 *
 * Fast path: Node's `zlib.zstdDecompressSync(buf)` natively supports concatenated
 * multi-frame zstd streams in a single C++ call (~200x faster than JS frame loops).
 * Fallback path: frame-by-frame recovery using `parts.push()` + `join()` (O(n))
 * only if the file contains a partially written/corrupt trailing frame.
 */
function readLogText(filePath: string, maxBytes = FULL_LOG_MAX_BYTES): string {
  if (maxBytes > 0) {
    const stat = statLogFile(filePath)
    if (!stat || stat.size === 0 || stat.size > maxBytes) return ''
  }

  const buf = fs.readFileSync(filePath)
  if (buf.length === 0) return ''

  const looksZstd =
    (buf.length >= 4 && buf.readUInt32LE(0) === ZSTD_MAGIC_LE) || filePath.endsWith('.zstd')

  if (!looksZstd) {
    return buf.toString('utf8')
  }

  if (!nativeZstdDecompress) {
    return ''
  }

  // 1. Single-shot native decompression (handles concatenated multi-frame zstd in O(n) C++)
  try {
    return nativeZstdDecompress(buf).toString('utf8')
  } catch {
    // Fall through to frame-by-frame recovery for partially flushed/truncated multi-frame logs
  }

  const offsets = scanZstdFrameOffsets(buf)
  if (offsets.length === 0) {
    return ''
  }

  const parts: string[] = []
  let i = 0
  while (i < offsets.length) {
    const start = offsets[i]!
    let decompressed: Buffer | null = null
    let nextIdx = i + 1

    // Try shortest slice first; if a compressed payload happened to contain the magic bytes,
    // advance the end boundary to the subsequent candidate offset (bounded to avoid O(n^2) on corrupt tail).
    const maxLookahead = Math.min(offsets.length, i + 8)
    while (nextIdx <= maxLookahead) {
      const end = nextIdx < offsets.length ? offsets[nextIdx]! : buf.length
      try {
        decompressed = nativeZstdDecompress(buf.subarray(start, end))
        break
      } catch {
        nextIdx++
      }
    }

    if (decompressed) {
      const chunk = decompressed.toString('utf8')
      if (chunk.length > 0) {
        parts.push(chunk.endsWith('\n') ? chunk : `${chunk}\n`)
      }
      i = nextIdx
    } else {
      i++
    }
  }

  return parts.join('')
}

/**
 * Parse all JSONL events from a DSH session log file (plain or multi-frame zstd).
 * Malformed lines or unavailable zstd decompression degrade gracefully to skipped lines / `[]`.
 */
export function readSessionEvents(
  filePath: string,
  maxBytes = FULL_LOG_MAX_BYTES,
): Array<Record<string, unknown>> {
  if (!filePath) return []
  let text: string
  try {
    text = readLogText(filePath, maxBytes)
  } catch {
    return []
  }

  const events: Array<Record<string, unknown>> = []
  forEachLine(text, (line) => {
    try {
      const parsed: unknown = JSON.parse(line)
      if (isPlainRecord(parsed)) {
        events.push(parsed)
      }
    } catch {
      // Skip partial/corrupted JSONL lines safely
    }
  })
  return events
}

/**
 * Extract ONLY visible `text` content blocks from a DSH message payload.
 * Explicitly excludes tool-call, tool-result, thinking, and reasoning blocks.
 */
export function extractTextBlocks(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''

  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const rec = block as Record<string, unknown>
    if (rec.type === 'text' && typeof rec.text === 'string') {
      const trimmed = rec.text.trim()
      if (trimmed) parts.push(trimmed)
    }
  }
  return parts.join('\n')
}

/** DSH-injected user-role context sources that are not player chat turns. */
const SKIPPED_USER_SOURCE_KINDS = new Set([
  'runtime-context',
  'time-context',
  'skill-catalog',
  'agent-instructions',
])

/**
 * Read chronological user & assistant text messages from a DSH session log.
 * Excludes tool-call and thinking blocks, pre-filters non-message lines before `JSON.parse`,
 * and caches results by `(filePath, size, mtimeMs)`.
 */
export function readSessionTextMessages(
  sessionsRoot: string,
  sessionId: string,
  maxBytes = FULL_LOG_MAX_BYTES,
): SessionTextMessage[] {
  const filePath = findSessionLogFile(sessionsRoot, sessionId)
  if (!filePath) return []

  const stat = statLogFile(filePath)
  if (!stat) return []
  if (maxBytes > 0 && stat.size > maxBytes) return []

  const cached = messagesFileCache.get(filePath, stat)
  if (cached !== undefined) return cached

  let text: string
  try {
    text = readLogText(filePath, maxBytes)
  } catch {
    return []
  }

  const messages: SessionTextMessage[] = []
  let floor = 0

  forEachLine(text, (line) => {
    // Fast pre-filter: skip tool calls, tool results, deltas, system nodes, etc. before JSON.parse
    if (!line.includes('"user/message"') && !line.includes('"assistant/message"')) {
      return
    }
    let ev: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!isPlainRecord(parsed)) return
      ev = parsed
    } catch {
      return
    }

    const type = ev.type
    const data = isPlainRecord(ev.data) ? ev.data : null
    if (!data) return

    if (type === 'user/message') {
      const nestedMsg = isPlainRecord(data.message) ? data.message : null
      const source = isPlainRecord(data.source)
        ? data.source
        : nestedMsg && isPlainRecord(nestedMsg.source)
          ? nestedMsg.source
          : null
      const sourceKind = typeof source?.kind === 'string' ? source.kind : ''
      if (SKIPPED_USER_SOURCE_KINDS.has(sourceKind)) {
        return
      }
      const msgText = extractTextBlocks(data.content ?? nestedMsg?.content)
      if (msgText) {
        floor++
        messages.push({ role: 'user', text: msgText, floor })
      }
    } else if (type === 'assistant/message') {
      const nestedMsg = isPlainRecord(data.message) ? data.message : null
      const msgText = extractTextBlocks(nestedMsg?.content ?? data.content)
      if (msgText) {
        floor++
        messages.push({ role: 'assistant', text: msgText, floor })
      }
    }
  })

  messagesFileCache.set(filePath, stat, messages)
  return messages
}

const HEADER_PRESET_KEYS = ['agentPreset', 'agentPresetId', 'presetId', 'preset'] as const
const SELECTED_PRESET_KEYS = ['presetId', 'agentPreset', 'agentPresetId', 'preset', 'id'] as const

function pickPresetIdFromRecord(
  rec: Record<string, unknown> | null,
  keys: readonly string[],
): string | null {
  if (!rec) return null
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

/**
 * Read the latest selected DSH Agent Preset ID for a session from its session log.
 * Prefers the latest `agent-preset/selected` event; falls back to session creation header.
 * Cached by `(filePath, size, mtimeMs)` and bounded to `HEURISTIC_LOG_MAX_BYTES` (8 MiB).
 */
export function readSessionAgentPresetId(
  sessionsRoot: string,
  sessionId: string,
  maxBytes = HEURISTIC_LOG_MAX_BYTES,
): string | null {
  const filePath = findSessionLogFile(sessionsRoot, sessionId)
  if (!filePath) return null

  const stat = statLogFile(filePath)
  if (!stat) return null
  if (maxBytes > 0 && stat.size > maxBytes) {
    return null
  }

  const cached = presetIdCache.get(filePath, stat)
  if (cached !== undefined) return cached

  let text: string
  try {
    text = readLogText(filePath, maxBytes)
  } catch {
    return null
  }

  let explicit: string | null = null
  let headerPreset: string | null = null

  forEachLine(text, (line) => {
    // Fast pre-filter: skip 99.9% of log lines without JSON.parse
    if (
      !line.includes('agent-preset/selected') &&
      !line.includes('agentPreset') &&
      !line.includes('presetId') &&
      !line.includes('"session/header"') &&
      !line.includes('"header"')
    ) {
      return
    }

    let ev: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!isPlainRecord(parsed)) return
      ev = parsed
    } catch {
      return
    }

    const type = typeof ev.type === 'string' ? ev.type : ''
    const data = isPlainRecord(ev.data) ? ev.data : null

    if (type === 'agent-preset/selected') {
      const picked =
        pickPresetIdFromRecord(data, SELECTED_PRESET_KEYS) ??
        pickPresetIdFromRecord(ev, HEADER_PRESET_KEYS)
      if (picked) explicit = picked
    } else if (
      headerPreset === null &&
      (type === 'session/header' || type === 'header' || 'agentPreset' in ev || 'presetId' in ev)
    ) {
      const headerObj = isPlainRecord(ev.header) ? ev.header : data ?? ev
      const picked =
        pickPresetIdFromRecord(headerObj, HEADER_PRESET_KEYS) ??
        (headerObj !== ev ? pickPresetIdFromRecord(ev, HEADER_PRESET_KEYS) : null)
      if (picked) headerPreset = picked
    }
  })

  const result = explicit ?? headerPreset
  presetIdCache.set(filePath, stat, result)
  return result
}
