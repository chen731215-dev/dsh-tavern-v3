/**
 * Unified Variable & Table Engine.
 *
 * Absorbs and unifies:
 *  - dsh-muv-table: initvar-parser, muv-parser (5-tier card extraction), block-generator
 *  - dsh-tavern:    era.js (zero-width strip + strict Insert/Edit/Delete semantics)
 *  - dsh-muv-engine: var-tracker.js (_.set / _.add with [0] & 3-arg old/new + RFC-6902 JSONPatch + diffs)
 *
 * All functions are pure and deterministic (no FS, no DOM).
 */

import type { VariableDiff } from './types'

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isSafeKey(k: string | number): boolean {
  return typeof k === 'number' || !FORBIDDEN_KEYS.has(k)
}

export function deepClone<T>(val: T): T {
  if (val === null || typeof val !== 'object') return val
  try {
    return structuredClone(val)
  } catch {
    return JSON.parse(JSON.stringify(val)) as T
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function sanitizeClone<T>(val: T): T {
  const cloned = deepClone(val)
  const strip = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) strip(item)
      return
    }
    if (isPlainObject(node)) {
      for (const k of Object.keys(node)) {
        if (!isSafeKey(k)) {
          delete node[k]
        } else {
          strip(node[k])
        }
      }
    }
  }
  strip(cloned)
  return cloned
}

function stripZeroWidth(s: string): string {
  return String(s || '').replace(ZERO_WIDTH_RE, '')
}

// ── 1. Indentation-based <initvar> YAML-ish parser & serializer ──────────────

function parseScalar(raw: string): unknown {
  const s = raw.trim()
  if (s === '' || s === 'null' || s === '~') return ''
  if (s === 'true') return true
  if (s === 'false') return false
  if (s === '[]') return []
  if (s === '{}') return {}
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s)
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1)
  }
  if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('{') && s.endsWith('}'))) {
    try {
      return JSON.parse(s)
    } catch {
      return s
    }
  }
  return s
}

/**
 * Parse an `<initvar>` YAML-like block (or bare JSON object) into a plain JS object.
 */
export function parseInitvar(raw: string): Record<string, unknown> {
  const cleaned = stripZeroWidth(raw).trim()
  if (!cleaned) return {}

  if (cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned)
      if (isPlainObject(parsed)) return sanitizeClone(parsed)
    } catch {
      // Fall through to line parser
    }
  }

  const lines = cleaned.replace(/\r\n/g, '\n').split('\n')
  const root: Record<string, unknown> = {}
  const stack: Array<{ indent: number; container: Record<string, unknown> | unknown[]; lastKey?: string }> = [
    { indent: -1, container: root },
  ]

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    const line = rawLine.trim()

    while (stack.length > 1 && indent <= stack[stack.length - 1]!.indent) {
      stack.pop()
    }
    const top = stack[stack.length - 1]!

    // List item: `- value`
    if (line.startsWith('- ')) {
      const itemText = line.slice(2).trim()
      if (Array.isArray(top.container)) {
        top.container.push(parseScalar(itemText))
      } else if (top.lastKey && isPlainObject(top.container)) {
        const cur = top.container[top.lastKey]
        if (!Array.isArray(cur)) {
          const arr: unknown[] = []
          top.container[top.lastKey] = arr
          stack.push({ indent: indent - 1, container: arr })
          arr.push(parseScalar(itemText))
        } else {
          cur.push(parseScalar(itemText))
        }
      }
      continue
    }

    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue

    const key = line.slice(0, colonIdx).trim().replace(/^['"]|['"]$/g, '')
    const valPart = line.slice(colonIdx + 1).trim()
    if (!key) continue
    if (!isSafeKey(key)) {
      if (valPart === '') {
        stack.push({ indent, container: {} })
      }
      continue
    }

    if (!isPlainObject(top.container)) continue

    if (valPart === '') {
      const child: Record<string, unknown> = {}
      top.container[key] = child
      top.lastKey = key
      stack.push({ indent, container: child })
    } else {
      top.container[key] = sanitizeClone(parseScalar(valPart))
      top.lastKey = key
    }
  }

  return root
}

/**
 * Round-trip serializer from a plain JS object back to `<initvar>` YAML-ish text.
 */
export function serializeInitvar(data: Record<string, unknown>, indent = 0): string {
  const pad = '  '.repeat(indent)
  const lines: string[] = []
  for (const [key, val] of Object.entries(data)) {
    if (!isSafeKey(key) || (key.startsWith('$') && key === '$meta')) continue
    if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${pad}${key}: []`)
      } else {
        lines.push(`${pad}${key}:`)
        for (const item of val) {
          if (isPlainObject(item)) {
            lines.push(`${pad}  - ${JSON.stringify(item)}`)
          } else {
            lines.push(`${pad}  - ${String(item ?? '')}`)
          }
        }
      }
    } else if (isPlainObject(val)) {
      const entries = Object.keys(val)
      if (entries.length === 0) {
        lines.push(`${pad}${key}: {}`)
      } else {
        lines.push(`${pad}${key}:`)
        lines.push(serializeInitvar(val, indent + 1))
      }
    } else if (typeof val === 'string') {
      const needsQuote = val === '' || /[:#\n]/.test(val)
      lines.push(`${pad}${key}: ${needsQuote ? JSON.stringify(val) : val}`)
    } else {
      lines.push(`${pad}${key}: ${String(val ?? '')}`)
    }
  }
  return lines.join('\n')
}

// ── 2. Path Utilities (dot + bracket `[0]` + JSON Pointer) ───────────────────

export function parsePathSegments(pathStr: string): Array<string | number> {
  const out: Array<string | number> = []
  const cleaned = String(pathStr || '').trim().replace(/^stat_data\.?/i, '')
  if (!cleaned) return out

  const re = /[^.[\]]+|\[(\d+|"[^"]*"|'[^']*')\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(cleaned)) !== null) {
    if (m[1] !== undefined) {
      const inner = m[1]
      if (/^\d+$/.test(inner)) {
        out.push(Number(inner))
      } else {
        out.push(inner.slice(1, -1))
      }
    } else if (m[0]) {
      out.push(m[0])
    }
  }
  if (out.some((seg) => !isSafeKey(seg))) return []
  return out
}

export function parseJsonPointer(pointer: string): Array<string | number> {
  const s = String(pointer || '').trim()
  if (!s || s === '/') return []
  const parts = s.replace(/^\//, '').split('/')
  const segs = parts
    .filter((p, i) => !(i === 0 && p === 'stat_data'))
    .map((p) => {
      const decoded = p.replace(/~1/g, '/').replace(/~0/g, '~')
      return /^\d+$/.test(decoded) ? Number(decoded) : decoded
    })
  if (segs.some((seg) => !isSafeKey(seg))) return []
  return segs
}

export function formatPath(segments: Array<string | number>): string {
  return segments
    .map((seg, i) => (typeof seg === 'number' ? `[${seg}]` : i === 0 ? seg : `.${seg}`))
    .join('')
}

export function getAtPath(root: Record<string, unknown>, segments: Array<string | number>): unknown {
  if (segments.some((seg) => !isSafeKey(seg))) return undefined
  let cur: unknown = root
  for (const seg of segments) {
    if (cur === null || typeof cur !== 'object') return undefined
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined
    cur = (cur as Record<string | number, unknown>)[seg]
  }
  return cur
}

export function setAtPath(
  root: Record<string, unknown>,
  segments: Array<string | number>,
  value: unknown,
  diffs?: VariableDiff[],
): boolean {
  if (segments.length === 0 || segments.some((seg) => !isSafeKey(seg))) return false
  let cur: unknown = root
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!
    const nextSeg = segments[i + 1]!
    if (cur === null || typeof cur !== 'object') return false
    const container = cur as Record<string | number, unknown>
    const hasOwn = Object.prototype.hasOwnProperty.call(container, seg)
    if (!hasOwn || container[seg] === undefined || container[seg] === null || typeof container[seg] !== 'object') {
      container[seg] = typeof nextSeg === 'number' ? [] : {}
    }
    cur = container[seg]
  }
  if (cur === null || typeof cur !== 'object') return false
  const last = segments[segments.length - 1]!
  const container = cur as Record<string | number, unknown>
  const existed = Object.prototype.hasOwnProperty.call(container, last)
  const before = existed ? container[last] : undefined
  const safeVal = sanitizeClone(value)
  if (existed && JSON.stringify(before) === JSON.stringify(safeVal)) return false
  container[last] = safeVal
  if (diffs) {
    diffs.push({
      path: formatPath(segments),
      op: existed ? 'replace' : 'add',
      before: existed ? deepClone(before) : undefined,
      after: deepClone(safeVal),
    })
  }
  return true
}

export function deleteAtPath(
  root: Record<string, unknown>,
  segments: Array<string | number>,
  diffs?: VariableDiff[],
): boolean {
  if (segments.length === 0 || segments.some((seg) => !isSafeKey(seg))) return false
  let cur: unknown = root
  for (let i = 0; i < segments.length - 1; i++) {
    if (cur === null || typeof cur !== 'object') return false
    const seg = segments[i]!
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return false
    cur = (cur as Record<string | number, unknown>)[seg]
  }
  if (cur === null || typeof cur !== 'object') return false
  const last = segments[segments.length - 1]!
  if (Array.isArray(cur) && typeof last === 'number') {
    if (last < 0 || last >= cur.length) return false
    const before = cur[last]
    cur.splice(last, 1)
    diffs?.push({ path: formatPath(segments), op: 'remove', before: deepClone(before), after: undefined })
    return true
  }
  const obj = cur as Record<string, unknown>
  const key = String(last)
  if (!isSafeKey(key)) return false
  if (!Object.prototype.hasOwnProperty.call(obj, key)) return false
  const before = obj[key]
  delete obj[key]
  diffs?.push({ path: formatPath(segments), op: 'remove', before: deepClone(before), after: undefined })
  return true
}

// ── 3. Strict ERA Patch Semantics (Insert-only / Edit-only / Delete) ─────────

function applyEraInsert(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
  prefix: Array<string | number>,
  diffs: VariableDiff[],
): boolean {
  let changed = false
  for (const [k, v] of Object.entries(patch)) {
    if (!isSafeKey(k) || k === '$template' || k === '$meta') continue
    const path = [...prefix, k]
    if (!Object.prototype.hasOwnProperty.call(target, k)) {
      const safeVal = sanitizeClone(v)
      target[k] = safeVal
      diffs.push({ path: formatPath(path), op: 'add', before: undefined, after: deepClone(safeVal) })
      changed = true
    } else if (isPlainObject(target[k]) && isPlainObject(v)) {
      if (applyEraInsert(target[k] as Record<string, unknown>, v, path, diffs)) {
        changed = true
      }
    }
    // ERA rule: existing leaf values are NEVER overwritten by VariableInsert
  }
  return changed
}

function applyEraEdit(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
  prefix: Array<string | number>,
  diffs: VariableDiff[],
): boolean {
  let changed = false
  for (const [k, v] of Object.entries(patch)) {
    if (!isSafeKey(k)) continue
    const path = [...prefix, k]
    if (!Object.prototype.hasOwnProperty.call(target, k)) {
      // ERA rule: VariableEdit only modifies existing keys
      continue
    }
    if (isPlainObject(target[k]) && isPlainObject(v)) {
      if (applyEraEdit(target[k] as Record<string, unknown>, v, path, diffs)) {
        changed = true
      }
    } else {
      const safeVal = sanitizeClone(v)
      if (JSON.stringify(target[k]) !== JSON.stringify(safeVal)) {
        const before = deepClone(target[k])
        target[k] = safeVal
        diffs.push({ path: formatPath(path), op: 'replace', before, after: deepClone(safeVal) })
        changed = true
      }
    }
  }
  return changed
}

function applyEraDelete(
  target: Record<string, unknown>,
  patch: Record<string, unknown>,
  prefix: Array<string | number>,
  diffs: VariableDiff[],
): boolean {
  let changed = false
  for (const [k, v] of Object.entries(patch)) {
    if (!isSafeKey(k)) continue
    const path = [...prefix, k]
    if (!Object.prototype.hasOwnProperty.call(target, k)) continue
    if (isPlainObject(v) && Object.keys(v).length > 0 && isPlainObject(target[k])) {
      if (applyEraDelete(target[k] as Record<string, unknown>, v, path, diffs)) {
        changed = true
      }
    } else {
      // Empty object {} or primitive marks key for deletion
      const before = deepClone(target[k])
      delete target[k]
      diffs.push({ path: formatPath(path), op: 'remove', before, after: undefined })
      changed = true
    }
  }
  return changed
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = stripZeroWidth(raw)
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim()
  if (!cleaned) return null
  try {
    const parsed = JSON.parse(cleaned)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

// ── 4. Imperative _.set / _.add & RFC-6902 <JSONPatch> ───────────────────────

function parseJsLiteralArg(raw: string): unknown {
  const s = raw.trim()
  if (!s) return ''
  if (s === 'true') return true
  if (s === 'false') return false
  if (s === 'null') return null
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s)
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\(["'\\])/g, '$1')
  }
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}

function splitTopLevelArgs(argStr: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  let depth = 0
  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i]!
    if (quote) {
      cur += ch
      if (ch === '\\' && i + 1 < argStr.length) {
        cur += argStr[++i]!
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
    } else if (ch === '{' || ch === '[' || ch === '(') {
      depth++
      cur += ch
    } else if (ch === '}' || ch === ']' || ch === ')') {
      depth = Math.max(0, depth - 1)
      cur += ch
    } else if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

function applyJsonPatch(
  root: Record<string, unknown>,
  rawJson: string,
  diffs: VariableDiff[],
): boolean {
  const cleaned = stripZeroWidth(rawJson)
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim()
  let ops: unknown
  try {
    ops = JSON.parse(cleaned)
  } catch {
    return false
  }
  if (!Array.isArray(ops)) return false

  let changed = false
  for (const item of ops) {
    if (!isPlainObject(item)) continue
    const op = String(item.op || '').toLowerCase()
    const segs = parseJsonPointer(String(item.path || ''))
    if (segs.length === 0) continue

    if (op === 'add' || op === 'insert' || op === 'replace') {
      if (setAtPath(root, segs, item.value, diffs)) changed = true
    } else if (op === 'remove') {
      if (deleteAtPath(root, segs, diffs)) changed = true
    } else if (op === 'delta') {
      const cur = Number(getAtPath(root, segs) ?? 0)
      const delta = Number(item.value ?? 0)
      if (Number.isFinite(cur) && Number.isFinite(delta)) {
        if (setAtPath(root, segs, cur + delta, diffs)) changed = true
      }
    } else if (op === 'move' && typeof item.from === 'string') {
      const fromSegs = parseJsonPointer(item.from)
      if (fromSegs.length === 0) continue
      const val = getAtPath(root, fromSegs)
      if (val !== undefined) {
        const deleted = deleteAtPath(root, fromSegs, diffs)
        const placed = setAtPath(root, segs, val, diffs)
        if (deleted || placed) changed = true
      }
    }
  }
  return changed
}

// ── 5. Master Message Replay Function ────────────────────────────────────────

export interface VariableApplyResult {
  state: Record<string, unknown>
  diffs: VariableDiff[]
  changed: boolean
}

/**
 * Extract and apply ALL supported variable instructions in a single message text
 * in chronological order:
 *  1) <initvar>...</initvar>
 *  2) <VariableInsert> / <VariableEdit> / <VariableDelete> (ERA)
 *  3) _.set('path', [old,] new) and _.add('path', delta)
 *  4) <JSONPatch>...</JSONPatch> (RFC-6902, including inside <UpdateVariable>)
 */
export function applyMessageVariables(
  prevState: Record<string, unknown>,
  messageText: string,
): VariableApplyResult {
  const next = deepClone(prevState || {})
  const diffs: VariableDiff[] = []
  let changed = false

  const text = stripZeroWidth(messageText)
  if (!text) return { state: next, diffs, changed: false }

  // Collect all directives with their character offset to preserve chronological order
  type Op =
    | { index: number; kind: 'initvar'; body: string }
    | { index: number; kind: 'era-insert' | 'era-edit' | 'era-delete'; body: string }
    | { index: number; kind: 'jsonpatch'; body: string }
    | { index: number; kind: 'lodash-set' | 'lodash-add'; args: string }

  const ops: Op[] = []

  const pushTagMatches = (re: RegExp, kind: 'initvar' | 'era-insert' | 'era-edit' | 'era-delete' | 'jsonpatch') => {
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      ops.push({ index: m.index, kind, body: m[1] ?? '' })
    }
  }

  pushTagMatches(/<initvar\b[^>]*>([\s\S]*?)<\/initvar>/gi, 'initvar')
  pushTagMatches(/<VariableInsert\b[^>]*>([\s\S]*?)<\/VariableInsert>/gi, 'era-insert')
  pushTagMatches(/<VariableEdit\b[^>]*>([\s\S]*?)<\/VariableEdit>/gi, 'era-edit')
  pushTagMatches(/<VariableDelete\b[^>]*>([\s\S]*?)<\/VariableDelete>/gi, 'era-delete')
  pushTagMatches(/<JSONPatch\b[^>]*>([\s\S]*?)<\/JSONPatch>/gi, 'jsonpatch')

  const lodashRe = /_\.(set|add)\(\s*([\s\S]*?)\s*\)/g
  let lm: RegExpExecArray | null
  while ((lm = lodashRe.exec(text)) !== null) {
    ops.push({
      index: lm.index,
      kind: lm[1] === 'add' ? 'lodash-add' : 'lodash-set',
      args: lm[2] ?? '',
    })
  }

  ops.sort((a, b) => a.index - b.index)

  for (const op of ops) {
    if (op.kind === 'initvar') {
      const parsed = parseInitvar(op.body)
      if (applyEraInsert(next, parsed, [], diffs)) changed = true
    } else if (op.kind === 'era-insert') {
      const obj = tryParseJsonObject(op.body)
      if (obj && applyEraInsert(next, obj, [], diffs)) changed = true
    } else if (op.kind === 'era-edit') {
      const obj = tryParseJsonObject(op.body)
      if (obj && applyEraEdit(next, obj, [], diffs)) changed = true
    } else if (op.kind === 'era-delete') {
      const obj = tryParseJsonObject(op.body)
      if (obj && applyEraDelete(next, obj, [], diffs)) changed = true
    } else if (op.kind === 'jsonpatch') {
      if (applyJsonPatch(next, op.body, diffs)) changed = true
    } else if (op.kind === 'lodash-set') {
      const args = splitTopLevelArgs(op.args)
      if (args.length >= 2) {
        const pathRaw = String(parseJsLiteralArg(args[0]!))
        // MUV 3-arg convention: _.set('path', oldVal, newVal) -> read 3rd arg!
        const valueRaw = args.length >= 3 ? args[2]! : args[1]!
        const segs = parsePathSegments(pathRaw)
        if (setAtPath(next, segs, parseJsLiteralArg(valueRaw), diffs)) changed = true
      }
    } else if (op.kind === 'lodash-add') {
      const args = splitTopLevelArgs(op.args)
      if (args.length >= 2) {
        const pathRaw = String(parseJsLiteralArg(args[0]!))
        const delta = Number(parseJsLiteralArg(args[1]!))
        const segs = parsePathSegments(pathRaw)
        if (segs.length === 0) continue
        const cur = Number(getAtPath(next, segs) ?? 0)
        if (Number.isFinite(cur) && Number.isFinite(delta)) {
          if (setAtPath(next, segs, cur + delta, diffs)) changed = true
        }
      }
    }
  }

  return { state: next, diffs, changed }
}

/**
 * Extract initial variable tree from a raw ST Character Card across 5 fallback tiers.
 */
export function extractCardInitvar(rawCard: Record<string, unknown>): Record<string, unknown> | null {
  const data = isPlainObject(rawCard.data) ? rawCard.data : rawCard
  const texts: string[] = []

  // Tier 1: alternate_greetings
  const alts = Array.isArray(data.alternate_greetings) ? data.alternate_greetings : []
  for (const g of alts) {
    if (typeof g === 'string' && g.trim()) texts.push(g)
  }
  // Tier 2: first_mes / description / scenario
  for (const field of ['first_mes', 'description', 'scenario']) {
    if (typeof data[field] === 'string' && (data[field] as string).trim()) {
      texts.push(data[field] as string)
    }
  }

  // Search <initvar> or <VariableInsert> in tiers 1-2
  for (const t of texts) {
    const clean = stripZeroWidth(t)
    const initMatch = /<initvar\b[^>]*>([\s\S]*?)<\/initvar>/i.exec(clean)
    if (initMatch?.[1]) {
      const parsed = parseInitvar(initMatch[1])
      if (Object.keys(parsed).length > 0) return parsed
    }
    const eraMatch = /<VariableInsert\b[^>]*>([\s\S]*?)<\/VariableInsert>/i.exec(clean)
    if (eraMatch?.[1]) {
      const parsed = tryParseJsonObject(eraMatch[1])
      if (parsed && Object.keys(parsed).length > 0) return parsed
    }
  }

  // Tier 3-5: worldbook / character_book entries (including disabled `[initvar]` entries!)
  const book = isPlainObject(data.character_book) ? data.character_book : null
  const rawEntries = book
    ? Array.isArray(book.entries)
      ? book.entries
      : isPlainObject(book.entries)
        ? Object.values(book.entries)
        : []
    : []

  for (const entry of rawEntries) {
    if (!isPlainObject(entry)) continue
    const name = String(entry.comment || entry.name || '')
    const content = stripZeroWidth(String(entry.content || ''))
    if (!content.trim()) continue

    const initMatch = /<initvar\b[^>]*>([\s\S]*?)<\/initvar>/i.exec(content)
    if (initMatch?.[1]) {
      const parsed = parseInitvar(initMatch[1])
      if (Object.keys(parsed).length > 0) return parsed
    }
    if (/\[initvar\]/i.test(name)) {
      const parsed = parseInitvar(content)
      if (Object.keys(parsed).length > 0) return parsed
    }
  }

  return null
}

/**
 * Generate an `<UpdateVariable><initvar>…</initvar></UpdateVariable>` block from
 * a base state plus optional dot-path edits.
 */
export function generateUpdateBlock(
  baseState: Record<string, unknown>,
  edits: Record<string, unknown> = {},
): { block: string; state: Record<string, unknown>; diffs: VariableDiff[] } {
  const next = sanitizeClone(baseState || {})
  const diffs: VariableDiff[] = []
  for (const [pathStr, val] of Object.entries(edits)) {
    const segs = parsePathSegments(pathStr)
    setAtPath(next, segs, val, diffs)
  }
  const yaml = serializeInitvar(next)
  const block = `<UpdateVariable>\n<initvar>\n${yaml}\n</initvar>\n</UpdateVariable>`
  return { block, state: next, diffs }
}

/**
 * Merge partial patch object into existing state (recording diffs).
 */
export function mergeVariableState(
  baseState: Record<string, unknown>,
  patch: Record<string, unknown>,
): VariableApplyResult {
  const next = deepClone(baseState || {})
  const diffs: VariableDiff[] = []
  let changed = false

  const walk = (target: Record<string, unknown>, src: Record<string, unknown>, prefix: Array<string | number>) => {
    for (const [k, v] of Object.entries(src)) {
      if (!isSafeKey(k)) continue
      const path = [...prefix, k]
      const existed = Object.prototype.hasOwnProperty.call(target, k)
      if (existed && isPlainObject(v) && isPlainObject(target[k])) {
        walk(target[k] as Record<string, unknown>, v, path)
      } else {
        const safeVal = sanitizeClone(v)
        if (!existed || JSON.stringify(target[k]) !== JSON.stringify(safeVal)) {
          const before = existed ? deepClone(target[k]) : undefined
          target[k] = safeVal
          diffs.push({ path: formatPath(path), op: existed ? 'replace' : 'add', before, after: deepClone(safeVal) })
          changed = true
        }
      }
    }
  }

  walk(next, patch, [])
  return { state: next, diffs, changed }
}

/**
 * Format variable tree into a compact, token-efficient summary for system prompt injection.
 */
export function formatVariablesCompact(state: Record<string, unknown>, maxChars = 4000): string {
  if (!state || Object.keys(state).length === 0) return ''
  const yaml = serializeInitvar(state)
  if (yaml.length <= maxChars) return yaml
  return yaml.slice(0, maxChars) + '\n# ...(truncated)'
}

/**
 * Normalize to the `{ stat_data }` shape expected by ST/MVU/ERA card iframes.
 */
export function toMvuCompatPayload(state: Record<string, unknown>): { stat_data: Record<string, unknown> } {
  if (isPlainObject(state.stat_data)) {
    return { stat_data: state.stat_data }
  }
  return { stat_data: state }
}
