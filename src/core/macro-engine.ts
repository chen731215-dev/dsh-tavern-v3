/**
 * Unified macro engine:
 *  - Balanced-brace sequential ST macros:
 *    {{// comment}}, {{persona}}, {{user}}, {{char}}, {{lastUserMessage}}, {{lastCharMessage}},
 *    {{newline}}, {{noop}}, {{trim}}, {{random::...}}, {{roll::...}},
 *    {{setvar::k::v}}, {{addvar::k::v}}, {{incvar::k}}, {{decvar::k}}, {{getvar::k}},
 *    {{setglobalvar::k::v}}, {{addglobalvar::k::v}}, {{incglobalvar::k}}, {{decglobalvar::k}}, {{getglobalvar::k}}
 *  - MUV interactive macros: {[random::a::b]}, {[pick::key::a::b]}, {[roll::2d6+3]}
 *  - Prompt safety: strips residual comments/directives and escapes surviving {{...}} so
 *    DSH systemPrompt never throws `unknown prompt variable`.
 */

export interface MacroContext {
  user?: string
  char?: string
  persona?: string
  lastUserMessage?: string
  lastCharMessage?: string
  /** Shared per-assembly ST macro variables ({{setvar}} / {{addvar}} / {{getvar}} / {{incvar}} / {{decvar}}) */
  vars?: Map<string, string>
  /** Shared global ST macro variables ({{setglobalvar}} / {{getglobalvar}}, falls back to `vars`) */
  globalVars?: Map<string, string>
  pickStore?: Map<string, string>
  rng?: () => number
}

export interface RollResult {
  expression: string
  total: number
  rolls: number[]
  modifier: number
}

const MAX_MACRO_DEPTH = 8
const TRIM_SENTINEL = '\uE000TV3_TRIM\uE000'
const NUMERIC_LITERAL_RE = /^-?\d+(?:\.\d+)?$/

interface NormalizedMacroState {
  user: string
  char: string
  persona: string
  lastUserMessage: string
  lastCharMessage: string
  vars: Map<string, string>
  globalVars: Map<string, string>
  pickStore?: Map<string, string>
  rng: () => number
}

/**
 * Evaluate dice notation like `2d6+3`, `d20`, `4d6-1` (bounded safely).
 */
export function evaluateDiceRoll(expr: string, rng: () => number = Math.random): RollResult | null {
  const cleaned = String(expr || '').trim().replace(/\s+/g, '')
  const m = /^(\d*)d(\d+)([+-]\d+)?$/i.exec(cleaned)
  if (!m) return null
  const count = Math.min(Math.max(m[1] ? Number(m[1]) : 1, 1), 100)
  const sides = Math.min(Math.max(Number(m[2]), 2), 10000)
  const modifier = m[3] ? Number(m[3]) : 0
  const rolls: number[] = []
  let sum = 0
  for (let i = 0; i < count; i++) {
    const val = Math.floor(rng() * sides) + 1
    rolls.push(val)
    sum += val
  }
  return {
    expression: cleaned,
    total: sum + modifier,
    rolls,
    modifier,
  }
}

function splitMacroOptions(raw: string): string[] {
  if (raw.includes('::')) {
    return raw.split('::').map((s) => s.trim()).filter(Boolean)
  }
  return raw.split(',').map((s) => s.trim()).filter(Boolean)
}

/**
 * Scan from `startIdx` (`{{`) tracking `{{` / `}}` nesting depth.
 * Returns the index of the matching closing `}}`, or `-1` if unclosed.
 * Single `{` / `}` characters do not alter nesting depth.
 */
export function findBalancedMacroEnd(src: string, startIdx: number): number {
  let depth = 0
  let i = startIdx
  while (i < src.length - 1) {
    if (src[i] === '{' && src[i + 1] === '{') {
      depth++
      i += 2
      continue
    }
    if (src[i] === '}' && src[i + 1] === '}') {
      depth--
      if (depth === 0) return i
      i += 2
      continue
    }
    i++
  }
  return -1
}

function findTopLevelDelimiter(src: string, delimiter: string, fromIndex = 0): number {
  let braceDepth = 0
  let muvDepth = 0
  let i = fromIndex
  while (i < src.length) {
    if (braceDepth === 0 && muvDepth === 0 && src.startsWith(delimiter, i)) {
      return i
    }
    if (src[i] === '{' && src[i + 1] === '{') {
      braceDepth++
      i += 2
      continue
    }
    if (src[i] === '}' && src[i + 1] === '}') {
      if (braceDepth > 0) braceDepth--
      i += 2
      continue
    }
    if (src[i] === '{' && src[i + 1] === '[') {
      muvDepth++
      i += 2
      continue
    }
    if (src[i] === ']' && src[i + 1] === '}') {
      if (muvDepth > 0) muvDepth--
      i += 2
      continue
    }
    i++
  }
  return -1
}

function splitTopLevel(src: string, delimiter: string): string[] {
  const parts: string[] = []
  let start = 0
  while (start <= src.length) {
    const idx = findTopLevelDelimiter(src, delimiter, start)
    if (idx === -1) {
      parts.push(src.slice(start))
      break
    }
    parts.push(src.slice(start, idx))
    start = idx + delimiter.length
  }
  return parts
}

function collapseTrim(text: string): string {
  if (!text.includes(TRIM_SENTINEL)) return text
  return text.replace(/[ \t\r\n]*\uE000TV3_TRIM\uE000[ \t\r\n]*/g, '')
}

function pickRandomItem(items: string[], rng: () => number): string {
  if (items.length === 0) return ''
  const idx = Math.min(Math.max(Math.floor(rng() * items.length), 0), items.length - 1)
  return items[idx] ?? ''
}

function evaluateStMacro(
  fullToken: string,
  inner: string,
  state: NormalizedMacroState,
  depth: number,
): string {
  if (inner.trimStart().startsWith('//')) {
    return ''
  }

  const m = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:(::|:)([\s\S]*))?$/.exec(inner)
  if (!m) return fullToken

  const directive = m[1]!.toLowerCase()
  const sep = m[2] || ''
  const rest = m[3] ?? ''

  switch (directive) {
    case 'persona':
      return !sep ? expandInternal(state.persona, state, depth + 1) : fullToken
    case 'user':
      return !sep ? state.user : fullToken
    case 'char':
      return !sep ? state.char : fullToken
    case 'lastusermessage':
      return !sep ? state.lastUserMessage : fullToken
    case 'lastcharmessage':
      return !sep ? state.lastCharMessage : fullToken
    case 'newline':
      return !sep ? '\n' : fullToken
    case 'noop':
      return !sep ? '' : fullToken
    case 'trim':
      return !sep ? TRIM_SENTINEL : fullToken

    case 'random': {
      if (sep !== '::' && sep !== ':') return fullToken
      const rawOpts =
        findTopLevelDelimiter(rest, '::') !== -1
          ? splitTopLevel(rest, '::')
          : splitTopLevel(rest, ',')
      const opts = rawOpts
        .map((opt) => collapseTrim(expandInternal(opt, state, depth + 1)).trim())
        .filter(Boolean)
      return pickRandomItem(opts, state.rng)
    }

    case 'roll': {
      if (sep !== '::' && sep !== ':') return fullToken
      const expr = collapseTrim(expandInternal(rest, state, depth + 1)).trim()
      const res = evaluateDiceRoll(expr, state.rng)
      return res ? String(res.total) : fullToken
    }

    case 'setvar':
    case 'setglobalvar': {
      if (sep !== '::') return fullToken
      const splitIdx = findTopLevelDelimiter(rest, '::')
      if (splitIdx === -1) return fullToken
      const rawName = rest.slice(0, splitIdx)
      const rawValue = rest.slice(splitIdx + 2)
      const key = collapseTrim(expandInternal(rawName, state, depth + 1)).trim()
      if (!key) return ''
      const val = collapseTrim(expandInternal(rawValue, state, depth + 1))
      const targetMap = directive === 'setglobalvar' ? state.globalVars : state.vars
      targetMap.set(key, val)
      return ''
    }

    case 'addvar':
    case 'addglobalvar': {
      if (sep !== '::') return fullToken
      const splitIdx = findTopLevelDelimiter(rest, '::')
      if (splitIdx === -1) return fullToken
      const rawName = rest.slice(0, splitIdx)
      const rawValue = rest.slice(splitIdx + 2)
      const key = collapseTrim(expandInternal(rawName, state, depth + 1)).trim()
      if (!key) return ''
      const val = collapseTrim(expandInternal(rawValue, state, depth + 1))
      const targetMap = directive === 'addglobalvar' ? state.globalVars : state.vars
      const cur = targetMap.get(key) ?? ''
      const curTrimmed = cur.trim()
      const valTrimmed = val.trim()
      if (
        curTrimmed !== '' &&
        valTrimmed !== '' &&
        NUMERIC_LITERAL_RE.test(curTrimmed) &&
        NUMERIC_LITERAL_RE.test(valTrimmed) &&
        Number.isFinite(Number(curTrimmed)) &&
        Number.isFinite(Number(valTrimmed))
      ) {
        targetMap.set(key, String(Number(curTrimmed) + Number(valTrimmed)))
      } else {
        targetMap.set(key, cur + val)
      }
      return ''
    }

    case 'incvar':
    case 'incglobalvar':
    case 'decvar':
    case 'decglobalvar': {
      if (sep !== '::') return fullToken
      const key = collapseTrim(expandInternal(rest, state, depth + 1)).trim()
      if (!key) return ''
      const isGlobal = directive === 'incglobalvar' || directive === 'decglobalvar'
      const targetMap = isGlobal ? state.globalVars : state.vars
      const cur = targetMap.get(key) ?? ''
      const delta = directive === 'incvar' || directive === 'incglobalvar' ? 1 : -1
      const nextStr = String((Number(cur) || 0) + delta)
      targetMap.set(key, nextStr)
      return nextStr
    }

    case 'getvar': {
      if (sep !== '::') return fullToken
      const key = collapseTrim(expandInternal(rest, state, depth + 1)).trim()
      if (!key) return ''
      return state.vars.get(key) ?? ''
    }

    case 'getglobalvar': {
      if (sep !== '::') return fullToken
      const key = collapseTrim(expandInternal(rest, state, depth + 1)).trim()
      if (!key) return ''
      if (state.globalVars.has(key)) return state.globalVars.get(key) ?? ''
      return state.vars.get(key) ?? ''
    }

    default:
      return fullToken
  }
}

function expandMuvMacros(text: string, state: NormalizedMacroState): string {
  if (!text.includes('{[')) return text
  let out = text

  // {[random::a::b]}
  out = out.replace(/\{\[\s*random::([^\]]+)\]\}/gi, (_m, body: string) => {
    const opts = splitMacroOptions(body)
    return pickRandomItem(opts, state.rng)
  })

  // {[pick::key::a::b]} (stable per pickStore key)
  out = out.replace(/\{\[\s*pick::([^:\]]+)::([^\]]+)\]\}/gi, (_m, key: string, body: string) => {
    const k = key.trim()
    const opts = splitMacroOptions(body)
    if (opts.length === 0) return ''
    if (state.pickStore && state.pickStore.has(k)) {
      return state.pickStore.get(k) ?? ''
    }
    const chosen = pickRandomItem(opts, state.rng)
    if (state.pickStore) state.pickStore.set(k, chosen)
    return chosen
  })

  // {[roll::2d6+3]}
  out = out.replace(/\{\[\s*roll::([^\]]+)\]\}/gi, (full, expr: string) => {
    const res = evaluateDiceRoll(expr, state.rng)
    return res ? String(res.total) : full
  })

  return out
}

function expandInternal(src: string, state: NormalizedMacroState, depth: number): string {
  if (!src || depth >= MAX_MACRO_DEPTH) return src

  let out = src
  if (src.includes('{{')) {
    let acc = ''
    let pos = 0
    while (pos < src.length) {
      const openIdx = src.indexOf('{{', pos)
      if (openIdx === -1) {
        acc += src.slice(pos)
        break
      }
      acc += src.slice(pos, openIdx)
      const endIdx = findBalancedMacroEnd(src, openIdx)
      if (endIdx === -1) {
        acc += '{{'
        pos = openIdx + 2
        continue
      }
      const fullToken = src.slice(openIdx, endIdx + 2)
      const inner = src.slice(openIdx + 2, endIdx)
      acc += evaluateStMacro(fullToken, inner, state, depth)
      pos = endIdx + 2
    }
    out = acc
  }

  out = expandMuvMacros(out, state)
  return depth === 0 ? collapseTrim(out) : out
}

/**
 * Expand ST & MUV macros sequentially left-to-right with balanced-brace support
 * (nested macros, multi-line setvar/addvar/comments, {{trim}} sentinel, and shared Map vars).
 */
export function expandMacros(text: string, ctx: MacroContext = {}): string {
  if (!text) return ''
  const vars = ctx.vars ?? new Map<string, string>()
  const globalVars = ctx.globalVars ?? vars
  const state: NormalizedMacroState = {
    user: (ctx.user || '').trim() || '用户',
    char: (ctx.char || '').trim() || '角色',
    persona: (ctx.persona || '').trim(),
    lastUserMessage: ctx.lastUserMessage ?? '',
    lastCharMessage: ctx.lastCharMessage ?? '',
    vars,
    globalVars,
    pickStore: ctx.pickStore,
    rng: ctx.rng || Math.random,
  }
  return expandInternal(String(text), state, 0)
}

function stripResidualDirectives(src: string): string {
  if (!src.includes('{{')) return src
  let acc = ''
  let pos = 0
  while (pos < src.length) {
    const openIdx = src.indexOf('{{', pos)
    if (openIdx === -1) {
      acc += src.slice(pos)
      break
    }
    if (openIdx > 0 && src[openIdx - 1] === '\\') {
      acc += src.slice(pos, openIdx + 2)
      pos = openIdx + 2
      continue
    }
    const endIdx = findBalancedMacroEnd(src, openIdx)
    if (endIdx === -1) {
      acc += src.slice(pos, openIdx + 2)
      pos = openIdx + 2
      continue
    }
    const inner = src.slice(openIdx + 2, endIdx)
    if (
      inner.trimStart().startsWith('//') ||
      /^\s*(?:setvar|addvar|setglobalvar|addglobalvar|incvar|decvar)::/i.test(inner)
    ) {
      acc += src.slice(pos, openIdx)
      pos = endIdx + 2
      continue
    }
    acc += src.slice(pos, openIdx + 2)
    pos = openIdx + 2
  }
  return acc
}

/**
 * Strip ST runtime macro directives ({{setvar::...}}, {{// comment}}) and
 * escape any surviving {{...}} runs to \{\{...\}\} so DSH systemPrompt never
 * throws `unknown prompt variable`.
 */
export function sanitizePromptText(text: string): string {
  if (!text) return ''
  let out = stripResidualDirectives(String(text))
  // Escape any remaining {{ or }} sequences (idempotent: already escaped \{\{ stays safe)
  out = out.replace(/(?<!\\)\{\{/g, '\\{\\{').replace(/(?<!\\)\}\}/g, '\\}\\}')
  return out
}

/**
 * Strip `<content>` and `<choice>` envelope tags before inserting a greeting
 * into chat message history, preserving prose, lists, and `<StatusPlaceHolderImpl/>`.
 */
export function stripGreetingEnvelopes(text: string): string {
  if (!text) return ''
  return String(text)
    .replace(/<\/?(?:content|choice|choices)\b[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Boundary sanitizer for model-generated summaries/memories prior to persistence
 * and prompt re-injection (blocks prompt injection tags & dangerous URI schemes).
 */
export function sanitizeModelOutput(text: string, maxLen = 12000): string {
  if (!text) return ''
  let out = String(text)
    // Strip control chars except tab/newline
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    // Strip zero-width & BiDi override chars
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    // Strip script/iframe/style HTML tags
    .replace(/<\s*\/?\s*(?:script|iframe|object|embed|style|link|meta)\b[^>]*>/gi, '')
    // Neutralize javascript: / vbscript: pseudo-protocols
    .replace(/\b(?:javascript|vbscript)\s*:/gi, 'blocked:')
    .trim()
  if (out.length > maxLen) {
    out = out.slice(0, maxLen) + '…'
  }
  return out
}
