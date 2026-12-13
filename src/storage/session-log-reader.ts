/**
 * Layer 2 — Read-only DSH Session Log Reader.
 *
 * INVARIANT: This module NEVER writes or rewrites DSH session log files.
 *
 * Fixes historical bugs:
 *  - Supports multi-frame zstd (`session[.vN].jsonl.zstd`) AND plain JSONL (`session[.vN].jsonl`)
 *  - Selects the highest generation `vN` first
 *  - Matches BOTH `session-<uuid>` AND bare `<uuid>` session directories (fixing the 73% mismatch bug)
 *  - Extracts text blocks ONLY (excludes tool-call / thinking / reasoning blocks)
 */

import fs from 'node:fs'
import path from 'node:path'
import * as zlib from 'node:zlib'

const ZSTD_MAGIC_BYTES = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const ZSTD_MAGIC_LE = 0xfd2fb528
const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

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

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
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
 * falling back to its read-only on-disk `session.vN.jsonl[.zstd]` log.
 */
export function readSessionForkProfile(
  sessionsRoot: string,
  sessionId: string,
  liveSession?: Record<string, unknown> | null,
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
  const events = readSessionEvents(filePath)
  return buildForkProfileFromEvents(events)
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

  // 1. Direct `<sessionsRoot>/<candidate>` match (also convenient for test fixtures)
  for (const cand of candidates) {
    const direct = findBestLogInDir(path.join(sessionsRoot, cand))
    if (direct) return direct
  }

  // 2. Standard DSH layout: `<sessionsRoot>/<project>/<sidDir>/`
  let projectDirs: fs.Dirent[]
  try {
    projectDirs = fs.readdirSync(sessionsRoot, { withFileTypes: true })
  } catch {
    return null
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
      if (hit) return hit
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

  return fallbackMatch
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

/** Decompress a plain or multi-frame zstd session log file into UTF-8 text. */
function readLogText(filePath: string): string {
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

  const offsets = scanZstdFrameOffsets(buf)
  if (offsets.length === 0) {
    try {
      return nativeZstdDecompress(buf).toString('utf8')
    } catch {
      return ''
    }
  }

  let out = ''
  let i = 0
  while (i < offsets.length) {
    const start = offsets[i]!
    let decompressed: Buffer | null = null
    let nextIdx = i + 1

    // Try shortest slice first; if a compressed payload happened to contain the magic bytes,
    // advance the end boundary to the subsequent candidate offset.
    while (nextIdx <= offsets.length) {
      const end = nextIdx < offsets.length ? offsets[nextIdx]! : buf.length
      try {
        decompressed = nativeZstdDecompress(buf.subarray(start, end))
        break
      } catch {
        nextIdx++
      }
    }

    if (decompressed) {
      out += decompressed.toString('utf8')
      if (!out.endsWith('\n')) out += '\n'
      i = nextIdx
    } else {
      i++
    }
  }

  return out
}

/**
 * Parse all JSONL events from a DSH session log file (plain or multi-frame zstd).
 * Malformed lines or unavailable zstd decompression degrade gracefully to skipped lines / `[]`.
 */
export function readSessionEvents(filePath: string): Array<Record<string, unknown>> {
  if (!filePath) return []
  let text: string
  try {
    text = readLogText(filePath)
  } catch {
    return []
  }

  const events: Array<Record<string, unknown>> = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        events.push(parsed as Record<string, unknown>)
      }
    } catch {
      // Skip partial/corrupted JSONL lines safely
    }
  }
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
 * Excludes tool-call and thinking blocks.
 */
export function readSessionTextMessages(
  sessionsRoot: string,
  sessionId: string,
): SessionTextMessage[] {
  const filePath = findSessionLogFile(sessionsRoot, sessionId)
  if (!filePath) return []

  const events = readSessionEvents(filePath)
  const messages: SessionTextMessage[] = []
  let floor = 0

  for (const ev of events) {
    const type = ev.type
    const data = ev.data && typeof ev.data === 'object' ? (ev.data as Record<string, unknown>) : null
    if (!data) continue

    if (type === 'user/message') {
      const nestedMsg =
        data.message && typeof data.message === 'object'
          ? (data.message as Record<string, unknown>)
          : null
      const source =
        data.source && typeof data.source === 'object'
          ? (data.source as Record<string, unknown>)
          : nestedMsg && nestedMsg.source && typeof nestedMsg.source === 'object'
            ? (nestedMsg.source as Record<string, unknown>)
            : null
      const sourceKind = typeof source?.kind === 'string' ? source.kind : ''
      if (SKIPPED_USER_SOURCE_KINDS.has(sourceKind)) {
        continue
      }
      const text = extractTextBlocks(data.content ?? nestedMsg?.content)
      if (text) {
        floor++
        messages.push({ role: 'user', text, floor })
      }
    } else if (type === 'assistant/message') {
      const nestedMsg =
        data.message && typeof data.message === 'object'
          ? (data.message as Record<string, unknown>)
          : null
      const text = extractTextBlocks(nestedMsg?.content ?? data.content)
      if (text) {
        floor++
        messages.push({ role: 'assistant', text, floor })
      }
    }
  }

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
 */
export function readSessionAgentPresetId(sessionsRoot: string, sessionId: string): string | null {
  const filePath = findSessionLogFile(sessionsRoot, sessionId)
  if (!filePath) return null

  const events = readSessionEvents(filePath)
  let explicit: string | null = null
  let headerPreset: string | null = null

  for (const ev of events) {
    const type = typeof ev.type === 'string' ? ev.type : ''
    const data = ev.data && typeof ev.data === 'object' ? (ev.data as Record<string, unknown>) : null

    if (type === 'agent-preset/selected') {
      const picked =
        pickPresetIdFromRecord(data, SELECTED_PRESET_KEYS) ??
        pickPresetIdFromRecord(ev, HEADER_PRESET_KEYS)
      if (picked) explicit = picked
    } else if (
      headerPreset === null &&
      (type === 'session/header' || type === 'header' || 'agentPreset' in ev || 'presetId' in ev)
    ) {
      const headerObj =
        ev.header && typeof ev.header === 'object'
          ? (ev.header as Record<string, unknown>)
          : data ?? ev
      const picked =
        pickPresetIdFromRecord(headerObj, HEADER_PRESET_KEYS) ??
        (headerObj !== ev ? pickPresetIdFromRecord(ev, HEADER_PRESET_KEYS) : null)
      if (picked) headerPreset = picked
    }
  }

  return explicit ?? headerPreset
}
