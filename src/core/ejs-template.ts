/**
 * Safe Zero-Eval ST-Prompt-Template / TavernHelper EJS Evaluator.
 *
 * Evaluates `<%_ ... _%>`, `<% ... %>`, `<%= ... %>`, `<%- ... %>`, and `<%# ... %>`
 * blocks commonly embedded inside Chinese ST MVU character cards & worldbook entries
 * (such as `*_分阶段人设` using `getvar(...)`, `getwi(...)`, and `if / else if / else`).
 *
 * Hard security guarantee:
 *  - ZERO `eval`, ZERO `new Function`, ZERO `node:vm` — runs safely in both Node & Browser
 *    and passes every static security audit.
 *  - Bounded recursion (`MAX_INCLUDE_DEPTH = 5`) prevents circular `getwi()` loops.
 */

import type { Worldbook } from './types'

export interface EjsEvalContext {
  /** Current session MVU/ERA variable tree (e.g. `{ 昔涟: { 好感度: 45 } }` or `{ stat_data: ... }`). */
  variables?: Record<string, unknown> | null
  /** Macro variable store (`{{setvar}}` / `{{getvar}}`). */
  macroVars?: Map<string, string>
  /** All loaded worldbooks available to `getwi(bookName, entryName)`. */
  worldbooks?: Worldbook[]
  /** Optional char/user names exposed if referenced. */
  charName?: string
  userName?: string
}

const MAX_INCLUDE_DEPTH = 5
const MAX_TOKENS = 4096

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function getByPath(root: unknown, rawPath: string): unknown {
  if (!isPlainObj(root) || !rawPath) return undefined
  // Support `a.b.c`, `a['b'][0].c`, `a["b"]`
  const parts: string[] = []
  let i = 0
  while (i < rawPath.length) {
    if (rawPath[i] === '.') {
      i++
      continue
    }
    if (rawPath[i] === '[') {
      const close = rawPath.indexOf(']', i + 1)
      if (close < 0) break
      let key = rawPath.slice(i + 1, close).trim()
      if ((key.startsWith("'") && key.endsWith("'")) || (key.startsWith('"') && key.endsWith('"'))) {
        key = key.slice(1, -1)
      }
      if (key) parts.push(key)
      i = close + 1
      continue
    }
    let j = i
    while (j < rawPath.length && rawPath[j] !== '.' && rawPath[j] !== '[') j++
    const seg = rawPath.slice(i, j).trim()
    if (seg) parts.push(seg)
    i = j
  }

  let cur: unknown = root
  for (const seg of parts) {
    if (cur === null || cur === undefined) return undefined
    if (Array.isArray(cur)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined
      cur = cur[idx]
    } else if (typeof cur === 'object') {
      if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') return undefined
      cur = (cur as Record<string, unknown>)[seg]
    } else {
      return undefined
    }
  }
  return cur
}

function resolveGetVar(
  rawPath: unknown,
  defaultVal: unknown,
  localScope: Record<string, unknown>,
  ctx: EjsEvalContext,
): unknown {
  const path = String(rawPath ?? '').trim()
  if (!path) return defaultVal

  // 1. Local EJS scope
  if (Object.prototype.hasOwnProperty.call(localScope, path)) {
    return localScope[path]
  }
  const fromLocal = getByPath(localScope, path)
  if (fromLocal !== undefined) return fromLocal

  // 2. Session variables (try exact path, stripped `stat_data.` prefix, and added `stat_data.` prefix)
  const vars = ctx.variables
  if (vars) {
    const direct = getByPath(vars, path)
    if (direct !== undefined) return direct
    if (path.startsWith('stat_data.')) {
      const stripped = getByPath(vars, path.slice('stat_data.'.length))
      if (stripped !== undefined) return stripped
    } else if (path === 'stat_data') {
      return isPlainObj(vars.stat_data) ? vars.stat_data : vars
    } else {
      const nested = getByPath(vars, `stat_data.${path}`)
      if (nested !== undefined) return nested
    }
  }

  // 3. Macro variables (`{{setvar}}`)
  if (ctx.macroVars) {
    const mv = ctx.macroVars.get(path)
    if (mv !== undefined) return mv
  }

  return defaultVal
}

function resolveGetWi(
  bookArg: unknown,
  entryArg: unknown,
  ctx: EjsEvalContext,
  depth: number,
): string {
  if (depth >= MAX_INCLUDE_DEPTH) return ''
  const books = ctx.worldbooks
  if (!books || books.length === 0) return ''

  // Support both `getwi(bookName, entryName)` and single-arg `getwi(entryName)`
  let bookFilter = ''
  let entryName = ''
  if (entryArg === undefined) {
    entryName = String(bookArg ?? '').trim()
  } else {
    bookFilter = bookArg === null || bookArg === undefined ? '' : String(bookArg).trim()
    entryName = String(entryArg ?? '').trim()
  }
  if (!entryName) return ''

  const findIn = (candidates: Worldbook[]): string | null => {
    const lowerTarget = entryName.toLowerCase()
    for (const b of candidates) {
      for (const e of b.entries) {
        if (e.name.trim() === entryName || e.name.trim().toLowerCase() === lowerTarget) {
          return evaluateEjsTemplateInternal(e.content, ctx, depth + 1)
        }
      }
    }
    return null
  }

  if (bookFilter) {
    const lowerBook = bookFilter.toLowerCase()
    const matchingBooks = books.filter(
      (b) => b.name.trim().toLowerCase() === lowerBook || b.name.toLowerCase().includes(lowerBook),
    )
    const hit = findIn(matchingBooks)
    if (hit !== null) return hit
  }

  return findIn(books) ?? ''
}

// ── Safe Expression Lexer & Recursive-Descent Evaluator ──────────────────────

type TokKind = 'num' | 'str' | 'id' | 'op' | 'punc' | 'eof'

interface Tok {
  kind: TokKind
  val: string
}

const MULTI_OPS = ['===', '!==', '==', '!=', '>=', '<=', '&&', '||', '??', '?.']

function tokenizeExpr(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length && out.length < MAX_TOKENS) {
    const ch = src[i]!
    if (/\s/.test(ch)) {
      i++
      continue
    }
    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2)
      i = nl < 0 ? src.length : nl + 1
      continue
    }
    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end < 0 ? src.length : end + 2
      continue
    }
    // String literal ('...', "...", `...`)
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      let j = i + 1
      let buf = ''
      while (j < src.length) {
        const c = src[j]!
        if (c === '\\' && j + 1 < src.length) {
          const nx = src[j + 1]!
          if (nx === 'n') buf += '\n'
          else if (nx === 'r') buf += '\r'
          else if (nx === 't') buf += '\t'
          else buf += nx
          j += 2
          continue
        }
        if (c === quote) {
          j++
          break
        }
        buf += c
        j++
      }
      out.push({ kind: 'str', val: buf })
      i = j
      continue
    }
    // Number literal
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(src[i + 1] || ''))) {
      let j = i
      while (j < src.length && /[\d.]/.test(src[j]!)) j++
      out.push({ kind: 'num', val: src.slice(i, j) })
      i = j
      continue
    }
    // Multi-char operators
    let matchedMulti = ''
    for (const op of MULTI_OPS) {
      if (src.startsWith(op, i)) {
        matchedMulti = op
        break
      }
    }
    if (matchedMulti) {
      out.push({ kind: 'op', val: matchedMulti })
      i += matchedMulti.length
      continue
    }
    // Single-char operators & punctuation
    if ('+-*/%><!?:='.includes(ch)) {
      out.push({ kind: 'op', val: ch })
      i++
      continue
    }
    if ('()[]{},.;'.includes(ch)) {
      out.push({ kind: 'punc', val: ch })
      i++
      continue
    }
    // Identifier (supports ASCII + CJK + `_` + `$`)
    let j = i
    while (
      j < src.length &&
      !/[\s+\-*/%><!?:=()[\]{},.;'"`&|]/.test(src[j]!)
    ) {
      j++
    }
    if (j > i) {
      out.push({ kind: 'id', val: src.slice(i, j) })
      i = j
    } else {
      i++
    }
  }
  out.push({ kind: 'eof', val: '' })
  return out
}

interface EvalRuntime {
  localScope: Record<string, unknown>
  ctx: EjsEvalContext
  depth: number
}

function evalExpression(src: string, rt: EvalRuntime): unknown {
  const toks = tokenizeExpr(src)
  let pos = 0
  const peek = (): Tok => toks[pos] ?? { kind: 'eof', val: '' }
  const next = (): Tok => toks[pos++] ?? { kind: 'eof', val: '' }
  const match = (kind: TokKind, val?: string): boolean => {
    const t = peek()
    if (t.kind === kind && (val === undefined || t.val === val)) {
      pos++
      return true
    }
    return false
  }

  const parseTernary = (): unknown => {
    const cond = parseNullish()
    if (match('op', '?')) {
      const whenTrue = parseTernary()
      match('op', ':')
      const whenFalse = parseTernary()
      return cond ? whenTrue : whenFalse
    }
    return cond
  }

  const parseNullish = (): unknown => {
    let left = parseOr()
    while (match('op', '??')) {
      const right = parseOr()
      left = left !== null && left !== undefined ? left : right
    }
    return left
  }

  const parseOr = (): unknown => {
    let left = parseAnd()
    while (match('op', '||')) {
      const right = parseAnd()
      left = left || right
    }
    return left
  }

  const parseAnd = (): unknown => {
    let left = parseEq()
    while (match('op', '&&')) {
      const right = parseEq()
      left = left && right
    }
    return left
  }

  const parseEq = (): unknown => {
    let left = parseRel()
    while (peek().kind === 'op' && ['===', '!==', '==', '!='].includes(peek().val)) {
      const op = next().val
      const right = parseRel()
      if (op === '===') left = left === right
      else if (op === '!==') left = left !== right
      // eslint-disable-next-line eqeqeq
      else if (op === '==') left = left == right
      // eslint-disable-next-line eqeqeq
      else left = left != right
    }
    return left
  }

  const parseRel = (): unknown => {
    let left = parseAdd()
    while (peek().kind === 'op' && ['>=', '<=', '>', '<'].includes(peek().val)) {
      const op = next().val
      const right = parseAdd()
      const l = Number(left)
      const r = Number(right)
      if (op === '>=') left = l >= r
      else if (op === '<=') left = l <= r
      else if (op === '>') left = l > r
      else left = l < r
    }
    return left
  }

  const parseAdd = (): unknown => {
    let left = parseMul()
    while (peek().kind === 'op' && (peek().val === '+' || peek().val === '-')) {
      const op = next().val
      const right = parseMul()
      if (op === '+') {
        left = typeof left === 'string' || typeof right === 'string'
          ? `${String(left ?? '')}${String(right ?? '')}`
          : Number(left) + Number(right)
      } else {
        left = Number(left) - Number(right)
      }
    }
    return left
  }

  const parseMul = (): unknown => {
    let left = parseUnary()
    while (peek().kind === 'op' && (peek().val === '*' || peek().val === '/' || peek().val === '%')) {
      const op = next().val
      const right = parseUnary()
      if (op === '*') left = Number(left) * Number(right)
      else if (op === '/') left = Number(right) === 0 ? 0 : Number(left) / Number(right)
      else left = Number(right) === 0 ? 0 : Number(left) % Number(right)
    }
    return left
  }

  const parseUnary = (): unknown => {
    if (match('op', '!')) return !parseUnary()
    if (match('op', '-')) return -Number(parseUnary())
    if (match('op', '+')) return Number(parseUnary())
    if (match('id', 'typeof')) return typeof parseUnary()
    return parsePostfix()
  }

  const callSafeMethod = (recv: unknown, method: string, args: unknown[]): unknown => {
    if (typeof recv === 'string') {
      if (method === 'includes') return recv.includes(String(args[0] ?? ''))
      if (method === 'startsWith') return recv.startsWith(String(args[0] ?? ''))
      if (method === 'endsWith') return recv.endsWith(String(args[0] ?? ''))
      if (method === 'trim') return recv.trim()
      if (method === 'toLowerCase') return recv.toLowerCase()
      if (method === 'toUpperCase') return recv.toUpperCase()
      if (method === 'indexOf') return recv.indexOf(String(args[0] ?? ''))
      if (method === 'slice') return recv.slice(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1]))
      if (method === 'split') return recv.split(String(args[0] ?? ''))
    }
    if (Array.isArray(recv)) {
      if (method === 'includes') return recv.includes(args[0])
      if (method === 'join') return recv.join(args[0] === undefined ? ',' : String(args[0]))
      if (method === 'slice') return recv.slice(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1]))
      if (method === 'indexOf') return recv.indexOf(args[0])
    }
    if (recv === Math) {
      const nums = args.map(Number)
      if (method === 'floor') return Math.floor(nums[0] ?? 0)
      if (method === 'ceil') return Math.ceil(nums[0] ?? 0)
      if (method === 'round') return Math.round(nums[0] ?? 0)
      if (method === 'abs') return Math.abs(nums[0] ?? 0)
      if (method === 'min') return Math.min(...nums)
      if (method === 'max') return Math.max(...nums)
    }
    return undefined
  }

  const parseArgs = (): unknown[] => {
    const args: unknown[] = []
    if (!match('punc', ')')) {
      while (peek().kind !== 'eof') {
        args.push(parseTernary())
        if (!match('punc', ',')) break
      }
      match('punc', ')')
    }
    return args
  }

  const parsePostfix = (): unknown => {
    let val = parsePrimary()
    let parent: unknown = undefined
    let lastProp = ''

    while (true) {
      if (match('punc', '.') || match('op', '?.')) {
        const propTok = next()
        const prop = propTok.val
        if (prop === '__proto__' || prop === 'constructor' || prop === 'prototype') {
          val = undefined
          parent = undefined
          lastProp = ''
          continue
        }
        parent = val
        lastProp = prop
        if (val === null || val === undefined) {
          val = undefined
        } else if (typeof val === 'string' && prop === 'length') {
          val = val.length
        } else if (Array.isArray(val) && prop === 'length') {
          val = val.length
        } else if (typeof val === 'object') {
          val = (val as Record<string, unknown>)[prop]
        } else {
          val = undefined
        }
        continue
      }
      if (match('punc', '[')) {
        const key = parseTernary()
        match('punc', ']')
        parent = val
        lastProp = String(key ?? '')
        if (lastProp === '__proto__' || lastProp === 'constructor' || lastProp === 'prototype') {
          val = undefined
        } else if (Array.isArray(val)) {
          val = val[Number(key)]
        } else if (isPlainObj(val)) {
          val = val[lastProp]
        } else {
          val = undefined
        }
        continue
      }
      if (match('punc', '(')) {
        const args = parseArgs()
        if (typeof val === 'function') {
          val = (val as (...a: unknown[]) => unknown)(...args)
        } else if (parent !== undefined && lastProp) {
          val = callSafeMethod(parent, lastProp, args)
        } else {
          val = undefined
        }
        parent = undefined
        lastProp = ''
        continue
      }
      break
    }
    return val
  }

  const parsePrimary = (): unknown => {
    const t = peek()
    if (t.kind === 'num') {
      next()
      return Number(t.val)
    }
    if (t.kind === 'str') {
      next()
      return t.val
    }
    if (t.kind === 'id') {
      next()
      if (t.val === 'true') return true
      if (t.val === 'false') return false
      if (t.val === 'null') return null
      if (t.val === 'undefined') return undefined
      if (t.val === 'Math') return Math
      if (t.val === 'Number') return (x: unknown) => Number(x)
      if (t.val === 'String') return (x: unknown) => String(x ?? '')
      if (t.val === 'Boolean') return (x: unknown) => Boolean(x)
      if (t.val === 'parseInt') return (x: unknown, r?: unknown) => parseInt(String(x ?? ''), r === undefined ? 10 : Number(r))
      if (t.val === 'parseFloat') return (x: unknown) => parseFloat(String(x ?? ''))
      if (t.val === 'getvar' || t.val === 'getVar') {
        return (p: unknown, def?: unknown) => resolveGetVar(p, def, rt.localScope, rt.ctx)
      }
      if (t.val === 'hasvar' || t.val === 'hasVar') {
        return (p: unknown) => resolveGetVar(p, undefined, rt.localScope, rt.ctx) !== undefined
      }
      if (t.val === 'setvar' || t.val === 'setVar') {
        return (k: unknown, v: unknown) => {
          const key = String(k ?? '').trim()
          if (key) {
            rt.localScope[key] = v
            if (rt.ctx.macroVars && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
              rt.ctx.macroVars.set(key, String(v))
            }
          }
          return ''
        }
      }
      if (t.val === 'getwi' || t.val === 'getWi') {
        return (book: unknown, entry?: unknown) => resolveGetWi(book, entry, rt.ctx, rt.depth)
      }
      if (Object.prototype.hasOwnProperty.call(rt.localScope, t.val)) {
        return rt.localScope[t.val]
      }
      if (t.val === 'stat_data') {
        return resolveGetVar('stat_data', {}, rt.localScope, rt.ctx)
      }
      if (t.val === 'char') return rt.ctx.charName ?? ''
      if (t.val === 'user') return rt.ctx.userName ?? ''
      return resolveGetVar(t.val, undefined, rt.localScope, rt.ctx)
    }
    if (match('punc', '(')) {
      const inner = parseTernary()
      match('punc', ')')
      return inner
    }
    if (match('punc', '[')) {
      const arr: unknown[] = []
      if (!match('punc', ']')) {
        while (peek().kind !== 'eof') {
          arr.push(parseTernary())
          if (!match('punc', ',')) break
        }
        match('punc', ']')
      }
      return arr
    }
    next()
    return undefined
  }

  return parseTernary()
}

// ── EJS Tag Parser & Branch Execution ────────────────────────────────────────

interface BranchFrame {
  parentActive: boolean
  branchMatched: boolean
  currentActive: boolean
}

function stripJsComments(code: string): string {
  let out = ''
  let i = 0
  let quote = ''
  while (i < code.length) {
    const ch = code[i]!
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < code.length) {
        out += code[i + 1]!
        i += 2
        continue
      }
      if (ch === quote) quote = ''
      i++
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      out += ch
      i++
      continue
    }
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2)
      i = nl < 0 ? code.length : nl
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2)
      i = end < 0 ? code.length : end + 2
      continue
    }
    out += ch
    i++
  }
  return out
}

function extractParenExpr(s: string, openIdx: number): { expr: string; endIdx: number } | null {
  if (s[openIdx] !== '(') return null
  let depth = 0
  let quote = ''
  for (let i = openIdx; i < s.length; i++) {
    const ch = s[i]!
    if (quote) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) {
        return { expr: s.slice(openIdx + 1, i), endIdx: i }
      }
    }
  }
  return null
}

function isActive(stack: BranchFrame[]): boolean {
  return stack.length === 0 ? true : stack[stack.length - 1]!.currentActive
}

function execCodeBlock(rawCode: string, stack: BranchFrame[], rt: EvalRuntime, output: string[]): void {
  const code = stripJsComments(rawCode).trim()
  if (!code) return

  let i = 0
  while (i < code.length) {
    while (i < code.length && /[\s;]/.test(code[i]!)) i++
    if (i >= code.length) break

    const rest = code.slice(i)

    // 1. `} else if (...) {`
    const elseIfLead = /^\}\s*else\s+if\s*\(/.exec(rest)
    if (elseIfLead) {
      const openIdx = i + elseIfLead[0].length - 1
      const paren = extractParenExpr(code, openIdx)
      if (paren) {
        const frame = stack[stack.length - 1]
        if (frame) {
          if (frame.parentActive && !frame.branchMatched) {
            const cond = Boolean(evalExpression(paren.expr, rt))
            frame.currentActive = cond
            if (cond) frame.branchMatched = true
          } else {
            frame.currentActive = false
          }
        }
        i = paren.endIdx + 1
        while (i < code.length && /\s/.test(code[i]!)) i++
        if (code[i] === '{') i++
        continue
      }
    }

    // 2. `} else {`
    const elseLead = /^\}\s*else\s*\{/.exec(rest)
    if (elseLead) {
      const frame = stack[stack.length - 1]
      if (frame) {
        frame.currentActive = frame.parentActive && !frame.branchMatched
        frame.branchMatched = true
      }
      i += elseLead[0].length
      continue
    }

    // 3. Closing `}`
    if (rest[0] === '}') {
      if (stack.length > 0) stack.pop()
      i++
      continue
    }

    // 4. `if (...) {`
    const ifLead = /^if\s*\(/.exec(rest)
    if (ifLead) {
      const openIdx = i + ifLead[0].length - 1
      const paren = extractParenExpr(code, openIdx)
      if (paren) {
        const parentActive = isActive(stack)
        const cond = parentActive ? Boolean(evalExpression(paren.expr, rt)) : false
        stack.push({
          parentActive,
          branchMatched: cond,
          currentActive: cond,
        })
        i = paren.endIdx + 1
        while (i < code.length && /\s/.test(code[i]!)) i++
        if (code[i] === '{') i++
        continue
      }
    }

    // 5. Regular statement up to `;`, newline, or `}`
    let j = i
    let quote = ''
    let pDepth = 0
    let bDepth = 0
    while (j < code.length) {
      const ch = code[j]!
      if (quote) {
        if (ch === '\\') {
          j += 2
          continue
        }
        if (ch === quote) quote = ''
        j++
        continue
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch
        j++
        continue
      }
      if (ch === '(') pDepth++
      else if (ch === ')') pDepth = Math.max(0, pDepth - 1)
      else if (ch === '[') bDepth++
      else if (ch === ']') bDepth = Math.max(0, bDepth - 1)
      else if (pDepth === 0 && bDepth === 0 && (ch === ';' || ch === '\n' || ch === '}')) {
        break
      }
      j++
    }

    const stmt = code.slice(i, j).trim()
    i = code[j] === '}' ? j : j + 1
    if (!stmt || !isActive(stack)) continue

    // Variable declaration: `const/let/var name = expr`
    const decl = /^(?:const|let|var)\s+([A-Za-z_$\u4e00-\u9fff][A-Za-z0-9_$\u4e00-\u9fff]*)\s*=\s*([\s\S]+)$/.exec(stmt)
    if (decl?.[1] && decl[2]) {
      rt.localScope[decl[1]] = evalExpression(decl[2], rt)
      continue
    }

    // Assignment: `name = expr` (exclude `==`, `!=`, `<=`, `>=`)
    const assign = /^([A-Za-z_$\u4e00-\u9fff][A-Za-z0-9_$\u4e00-\u9fff]*)\s*=(?!=)\s*([\s\S]+)$/.exec(stmt)
    if (assign?.[1] && assign[2]) {
      rt.localScope[assign[1]] = evalExpression(assign[2], rt)
      continue
    }

    // `print(...)` / `echo(...)` / `setvar(...)` / `getwi(...)` expression statement
    const printCall = /^(?:print|echo)\s*\(([\s\S]+)\)$/.exec(stmt)
    if (printCall?.[1]) {
      const val = evalExpression(printCall[1], rt)
      if (val !== null && val !== undefined) output.push(String(val))
      continue
    }

    // Evaluate standalone expression for side effects (e.g. `setvar(...)`)
    evalExpression(stmt, rt)
  }
}

const EJS_TAG_RE = /<%([_=\-#]?)\s*([\s\S]*?)([_-]?)%>/g

function evaluateEjsTemplateInternal(text: string, ctx: EjsEvalContext, depth: number): string {
  const src = String(text ?? '')
  if (!src.includes('<%')) return src

  const rt: EvalRuntime = {
    localScope: {},
    ctx,
    depth,
  }
  const stack: BranchFrame[] = []
  const output: string[] = []

  EJS_TAG_RE.lastIndex = 0
  let cursor = 0
  let trimNextLeadingNewline = false
  let m: RegExpExecArray | null

  while ((m = EJS_TAG_RE.exec(src)) !== null) {
    let literal = src.slice(cursor, m.index)
    const openFlag = m[1] ?? ''
    const inner = m[2] ?? ''
    const closeFlag = m[3] ?? ''

    if (trimNextLeadingNewline) {
      literal = literal.replace(/^[ \t]*\r?\n/, '')
      trimNextLeadingNewline = false
    }
    if (openFlag === '_') {
      literal = literal.replace(/[ \t]+$/, '')
    }
    if (literal && isActive(stack)) {
      output.push(literal)
    }

    if (openFlag === '#') {
      // Comment tag: emit nothing
    } else if (openFlag === '=' || openFlag === '-') {
      if (isActive(stack)) {
        const val = evalExpression(inner.trim(), rt)
        if (val !== null && val !== undefined) {
          output.push(String(val))
        }
      }
    } else {
      // Code block (`<%` or `<%_`): also handle `<%_= expr _%>` / `<%_- expr _%>`
      const exprPrefix = /^([=-])\s*([\s\S]+)$/.exec(inner.trim())
      if (exprPrefix?.[2]) {
        if (isActive(stack)) {
          const val = evalExpression(exprPrefix[2].trim(), rt)
          if (val !== null && val !== undefined) {
            output.push(String(val))
          }
        }
      } else {
        execCodeBlock(inner, stack, rt, output)
      }
    }

    if (closeFlag === '_' || closeFlag === '-') {
      trimNextLeadingNewline = true
    }
    cursor = m.index + m[0].length
  }

  let tail = src.slice(cursor)
  if (trimNextLeadingNewline) {
    tail = tail.replace(/^[ \t]*\r?\n/, '')
  }
  if (tail && isActive(stack)) {
    output.push(tail)
  }

  return output.join('').replace(/\n{3,}/g, '\n\n')
}

/**
 * Evaluate SillyTavern Prompt-Template / TavernHelper EJS blocks (`<%_ ... _%>`,
 * `<%= ... %>`, `<%- ... %>`, `<% ... %>`) safely with zero `eval`.
 * Returns the original string untouched if no `<%` tags exist.
 */
export function evaluateEjsTemplate(text: string, ctx: EjsEvalContext = {}): string {
  return evaluateEjsTemplateInternal(text, ctx, 0)
}
