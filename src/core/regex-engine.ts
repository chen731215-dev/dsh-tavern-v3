/**
 * Unified ST Regex & Display Rule Engine.
 *
 * Replaces 4 competing regex engines from v2 / muv-engine:
 *  - Uses function-based String.prototype.replace (NEVER corrupts $' / $& in embedded JS)
 *  - NO arbitrary 64 KB cap (supports full 200 KB+ HTML card status skins)
 *  - Supports placement (1=user, 2=AI), markdownOnly, promptOnly, minDepth/maxDepth, trimStrings
 *  - Classifies rendered fragments into safe rendering dialects (document | fragment | media | details | text)
 */

import type { RegexRule } from './types'
import { expandMacros, type MacroContext } from './macro-engine'

export interface RegexApplyOptions {
  placement: 1 | 2
  mode: 'display' | 'prompt'
  depth?: number
  macros?: MacroContext
}

export type HtmlDialect = 'document' | 'fragment' | 'media' | 'details' | 'text'

export interface RenderedRegexArtifact {
  ruleId: string
  ruleName: string
  dialect: Exclude<HtmlDialect, 'text'>
  html: string
  matchedText: string
  position: 'top' | 'bottom'
}

export interface HiddenRegexMatch {
  ruleId: string
  matchedText: string
}

export interface RegexApplyResult {
  text: string
  appliedCount: number
  appliedIds: string[]
  statusBarHtml: string | null
  renderedArtifacts: RenderedRegexArtifact[]
  hiddenMatches: HiddenRegexMatch[]
}

/** Built-in default display rule: decode literal \uXXXX escapes in display text. */
export const DEFAULT_DISPLAY_RULES: RegexRule[] = [
  {
    id: 'builtin-unicode-unescape',
    name: '反解 \\uXXXX 转义字符',
    findRegex: '/\\\\u([0-9a-fA-F]{4})/g',
    replaceString: '__UNICODE_UNESCAPE__',
    placement: [2],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    scope: 'display',
  },
]

function sanitizeRegexMacro(value: string): string {
  return String(value || '').replace(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/g, (s) => {
    switch (s) {
      case '\n':
        return '\\n'
      case '\r':
        return '\\r'
      case '\t':
        return '\\t'
      case '\v':
        return '\\v'
      case '\f':
        return '\\f'
      case '\0':
        return '\\0'
      default:
        return '\\' + s
    }
  })
}

function buildFindMacros(macros: MacroContext, escaped: boolean): MacroContext {
  if (!escaped) return macros
  return {
    ...macros,
    user: macros.user !== undefined ? sanitizeRegexMacro(macros.user) : undefined,
    char: macros.char !== undefined ? sanitizeRegexMacro(macros.char) : undefined,
    persona: macros.persona !== undefined ? sanitizeRegexMacro(macros.persona) : undefined,
    lastUserMessage:
      macros.lastUserMessage !== undefined ? sanitizeRegexMacro(macros.lastUserMessage) : undefined,
    lastCharMessage:
      macros.lastCharMessage !== undefined ? sanitizeRegexMacro(macros.lastCharMessage) : undefined,
  }
}

/**
 * Parse a regex pattern written either as `/pattern/flags` or bare `pattern`.
 * Supports ST `substituteRegex` (1=RAW, 2=ESCAPED), honors explicit flags on `/pattern/flags`
 * literals (critical: forcing `g` on `/(.*)/s` causes JS double-match corruption!),
 * defaults bare patterns to `g`, and drops invalid patterns safely.
 */
export function compileRegexPattern(
  raw: string,
  substituteRegex?: number,
  macros?: MacroContext,
): RegExp | null {
  const s = String(raw || '').trim()
  if (!s) return null
  try {
    const slashMatch = /^\/([\s\S]*)\/([dgimsuvy]*)$/.exec(s)
    let pattern = slashMatch ? (slashMatch[1] ?? '') : s
    let flags = slashMatch ? (slashMatch[2] ?? '') : 'g'
    if ((substituteRegex === 1 || substituteRegex === 2) && macros) {
      pattern = expandMacros(pattern, buildFindMacros(macros, substituteRegex === 2))
    }
    return new RegExp(pattern, flags)
  } catch {
    return null
  }
}

function shouldRunRule(rule: RegexRule, opts: RegexApplyOptions): boolean {
  if (!rule || rule.disabled) return false
  if (!rule.findRegex || !String(rule.findRegex).trim()) return false

  // Placement check (default to [2] AI output if omitted)
  const placements = Array.isArray(rule.placement) && rule.placement.length > 0 ? rule.placement : [2]
  if (!placements.includes(opts.placement)) return false

  // Mode check
  if (opts.mode === 'display') {
    if (rule.promptOnly && !rule.markdownOnly) return false
  } else {
    if (rule.markdownOnly && !rule.promptOnly) return false
    if (!rule.promptOnly) return false
  }

  // Depth check
  if (typeof opts.depth === 'number') {
    if (typeof rule.minDepth === 'number' && opts.depth < rule.minDepth) return false
    if (typeof rule.maxDepth === 'number' && opts.depth > rule.maxDepth) return false
  }

  return true
}

function applyTrimStrings(value: string, trimStrings?: string[]): string {
  if (!Array.isArray(trimStrings) || trimStrings.length === 0) return value
  let out = value
  for (const t of trimStrings) {
    if (typeof t === 'string' && t.length > 0) {
      out = out.split(t).join('')
    }
  }
  return out
}

/**
 * Substitute `$&`, `$1..$99`, `$<name>`, `{{match}}` inside `replaceString`
 * WITHOUT interpreting special JS replacement sequences (`$'`, `` $` ``) inside
 * captured groups or embedded JS scripts!
 */
function buildReplacement(
  template: string,
  fullMatch: string,
  captures: (string | undefined)[],
  namedGroups: Record<string, string | undefined> | undefined,
  trimStrings: string[] | undefined,
  macros?: MacroContext,
): string {
  if (template === '__UNICODE_UNESCAPE__') {
    const hex = captures[0]
    if (hex && /^[0-9a-fA-F]{4}$/.test(hex)) {
      return String.fromCharCode(parseInt(hex, 16))
    }
    return fullMatch
  }

  const trimmedFull = applyTrimStrings(fullMatch, trimStrings)
  const trimmedCaptures = captures.map((c) => (typeof c === 'string' ? applyTrimStrings(c, trimStrings) : ''))

  // Expand {{match}} and optional macros inside template
  let tpl = template.replace(/\{\{\s*match\s*\}\}/gi, () => trimmedFull)
  if (macros) {
    tpl = expandMacros(tpl, macros)
  }

  // Replace $&, $1..$99, $<name> in a single left-to-right pass so values containing `$` are never re-expanded
  return tpl.replace(/\$(?:\$|&|<([^>]+)>|(\d{1,2}))/g, (token, groupName: string | undefined, digitStr: string | undefined) => {
    if (token === '$$') return '$'
    if (token === '$&') return trimmedFull
    if (groupName !== undefined) {
      const val = namedGroups ? namedGroups[groupName] : undefined
      return typeof val === 'string' ? applyTrimStrings(val, trimStrings) : ''
    }
    if (digitStr !== undefined) {
      const idx = Number(digitStr)
      if (idx >= 1 && idx <= trimmedCaptures.length) {
        return trimmedCaptures[idx - 1] ?? ''
      }
      return ''
    }
    return token
  })
}

const FENCE_UNWRAP_RE = /^(`{3,})(?:html)?(?:\s*\n|\s+)(?=<|<!)([\s\S]*?)\1$/i

export function unwrapHtmlFence(raw: string): string {
  const s = String(raw || '').trim()
  const m = FENCE_UNWRAP_RE.exec(s)
  return m?.[2] ? m[2].trim() : s
}

/**
 * Detect whether a string contains a complete HTML document (including fenced ```html,
 * 4-backtick ````html, or bare ``` HTML blocks) suitable for sandboxed HUD rendering.
 */
export function extractHtmlDocument(text: string): string | null {
  if (!text) return null
  const fenceRe = /(`{3,})(?:html)?(?:\s*\n|\s+)(?=<|<!)([\s\S]*?)\1/gi
  let fence: RegExpExecArray | null
  while ((fence = fenceRe.exec(text)) !== null) {
    if (fence[2]) {
      const inner = fence[2].trim()
      if (/<!doctype\s+html|<html\b|<style\b|<script\b/i.test(inner)) {
        return inner
      }
    }
  }
  const trimmed = text.trim()
  if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed)) {
    return trimmed
  }
  return null
}

function classifyArtifactPosition(rule: RegexRule, matchedText: string): 'top' | 'bottom' {
  const sig = `${rule.name || ''}\n${rule.findRegex || ''}\n${matchedText.slice(0, 120)}`
  if (/(?:think_nya|thinking|<\/?think(?=[\s/>])|思维链|思考|draft_notes|\bcot\b)/i.test(sig)) {
    return 'top'
  }
  return 'bottom'
}

/**
 * Apply an ordered list of RegexRules (typically global rules followed by active preset/card scripts).
 */
export function applyRegexRules(
  input: string,
  rules: RegexRule[],
  opts: RegexApplyOptions,
): RegexApplyResult {
  let text = String(input ?? '')
  let appliedCount = 0
  const appliedIds: string[] = []
  let statusBarHtml: string | null = null
  const renderedArtifacts: RenderedRegexArtifact[] = []
  const seenArtifactHtml = new Set<string>()
  const hiddenMatches: HiddenRegexMatch[] = []

  if (!text || !Array.isArray(rules) || rules.length === 0) {
    return { text, appliedCount, appliedIds, statusBarHtml, renderedArtifacts, hiddenMatches }
  }

  for (const rule of rules) {
    if (!shouldRunRule(rule, opts)) continue
    const re = compileRegexPattern(rule.findRegex, rule.substituteRegex, opts.macros)
    if (!re) continue

    let matched = false
    const ruleArtifacts: RenderedRegexArtifact[] = []
    const ruleHidden: HiddenRegexMatch[] = []
    const cascadedInsideDocMatches = new Set<string>()

    const runReplace = (
      source: string,
      onMatch?: (fullMatch: string, rep: string) => void,
    ): string => {
      re.lastIndex = 0
      return source.replace(re, (...args: unknown[]) => {
        const fullMatch = String(args[0] ?? '')
        const lastArg = args[args.length - 1]
        const hasNamed = lastArg !== null && typeof lastArg === 'object'
        const captureEnd = hasNamed ? args.length - 3 : args.length - 2
        const captures: (string | undefined)[] = []
        for (let i = 1; i < captureEnd; i++) {
          const cap = args[i]
          captures.push(typeof cap === 'string' ? cap : undefined)
        }
        const named = hasNamed ? (lastArg as Record<string, string | undefined>) : undefined
        const rep = buildReplacement(
          String(rule.replaceString ?? ''),
          fullMatch,
          captures,
          named,
          rule.trimStrings,
          opts.macros,
        )
        onMatch?.(fullMatch, rep)
        return rep
      })
    }

    // Cascade subsequent display rules (e.g. <video> / <img> CG replacers) into previously
    // captured document/fragment HTML artifacts (e.g. story-wrapper reader templates) so embedded
    // media tags inside the rendered document get transformed identically to SillyTavern!
    let updatedExistingArtifact = false
    if (opts.mode === 'display' && renderedArtifacts.length > 0) {
      for (const existingArt of renderedArtifacts) {
        if (existingArt.dialect !== 'document' && existingArt.dialect !== 'fragment') continue
        const prevHtml = existingArt.html
        const nextHtml = runReplace(prevHtml, (fullMatch, rep) => {
          if (rep !== fullMatch) {
            cascadedInsideDocMatches.add(fullMatch)
          }
        })
        if (nextHtml !== prevHtml) {
          existingArt.html = nextHtml
          seenArtifactHtml.delete(prevHtml)
          seenArtifactHtml.add(nextHtml)
          if (statusBarHtml === prevHtml) {
            statusBarHtml = nextHtml
          }
          matched = true
          updatedExistingArtifact = true
        }
      }
    }

    const next = runReplace(text, (fullMatch, rep) => {
      matched = true
      if (fullMatch.trim().length > 0 && rep !== fullMatch) {
        if (cascadedInsideDocMatches.has(fullMatch)) {
          // Already transformed inside an earlier document/fragment artifact; avoid emitting
          // a duplicate detached media/fragment block at the bottom of the message.
          return
        }
        const dialect = detectHtmlDialect(rep)
        if (dialect !== 'text') {
          const unwrapped = unwrapHtmlFence(rep)
          ruleArtifacts.push({
            ruleId: rule.id,
            ruleName: rule.name,
            dialect,
            html: unwrapped,
            matchedText: fullMatch,
            position: classifyArtifactPosition(rule, fullMatch),
          })
          ruleHidden.push({ ruleId: rule.id, matchedText: fullMatch })
        } else if (rep.trim() === '') {
          ruleHidden.push({ ruleId: rule.id, matchedText: fullMatch })
        }
      }
    })

    if (matched && (next !== text || updatedExistingArtifact)) {
      text = next
      appliedCount++
      appliedIds.push(rule.id)
      for (const art of ruleArtifacts) {
        if (!seenArtifactHtml.has(art.html)) {
          seenArtifactHtml.add(art.html)
          renderedArtifacts.push(art)
        }
        if (art.dialect === 'document' || /StatusPlaceHolderImpl/i.test(rule.findRegex)) {
          statusBarHtml = art.html
        }
      }
      for (const h of ruleHidden) {
        hiddenMatches.push(h)
      }
      if (!statusBarHtml) {
        const doc = extractHtmlDocument(text)
        if (doc) statusBarHtml = doc
      }
    }
  }

  return { text, appliedCount, appliedIds, statusBarHtml, renderedArtifacts, hiddenMatches }
}

// ── Rendering Dialect Classification ─────────────────────────────────────────

export const MEDIA_MAX_CHARS = 2400

/**
 * Classify rendered output cleanly so the client routes it to the right surface:
 *  - 'document': full HTML document -> HUD sandbox iframe
 *  - 'media':    short pure media snippet (<video>/<audio>/<img>, no script/style) -> native DOM nodes
 *  - 'details':  simple collapsible <details><summary> block (no script/style) -> native collapsible card
 *  - 'fragment': rich HTML/CSS/JS fragment -> wrapped into HUD sandbox iframe
 *  - 'text':     plain text / Markdown
 */
export function detectHtmlDialect(raw: string): HtmlDialect {
  const s = String(raw || '').trim()
  if (!s) return 'text'

  // Unwrap optional ```html or bare ``` HTML fence for detection
  const unwrapped = unwrapHtmlFence(s)

  if (/^(?:<!doctype\s+html|<html\b)/i.test(unwrapped)) {
    return 'document'
  }

  const hasScriptOrStyle = /<(?:script|style|link|iframe)\b/i.test(unwrapped)
  if (!hasScriptOrStyle && unwrapped.length <= MEDIA_MAX_CHARS && /<(?:video|audio|img)\b/i.test(unwrapped)) {
    return 'media'
  }

  const hasRichInlineLayout =
    /\bstyle\s*=/i.test(unwrapped) || /<(?:div|section|article|table|header|main|nav|form|svg)\b/i.test(unwrapped)

  if (!hasScriptOrStyle && !hasRichInlineLayout && /^<details\b[\s\S]*<\/details>$/i.test(unwrapped)) {
    return 'details'
  }

  if (hasScriptOrStyle || hasRichInlineLayout) {
    return 'fragment'
  }

  return 'text'
}

export interface SafeMediaElement {
  tag: 'video' | 'audio' | 'img'
  src: string
  attrs: Record<string, string | boolean>
}

const ALLOWED_MEDIA_PROTOCOLS = /^https?:\/\//i
const ALLOWED_MEDIA_BOOL_ATTRS = new Set(['autoplay', 'controls', 'loop', 'muted', 'playsinline'])
const ALLOWED_MEDIA_VAL_ATTRS = new Set(['alt', 'poster', 'preload', 'title', 'width', 'height'])

/**
 * Safely parse short card media snippets into whitelisted descriptors (blocks javascript:/data:).
 */
export function parseSafeMediaElements(html: string): SafeMediaElement[] {
  const out: SafeMediaElement[] = []
  const tagRe = /<(video|audio|img)\b([^>]*)>/gi
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(html)) !== null) {
    const tag = (m[1] || '').toLowerCase() as 'video' | 'audio' | 'img'
    const rawAttrs = m[2] || ''
    let src = ''
    const attrs: Record<string, string | boolean> = {}

    // Key="value" or key='value' attributes
    const kvRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
    let am: RegExpExecArray | null
    while ((am = kvRe.exec(rawAttrs)) !== null) {
      const k = (am[1] || '').toLowerCase()
      const v = (am[2] ?? am[3] ?? am[4] ?? '').trim()
      if (k === 'src') {
        src = v
      } else if (k === 'poster') {
        if (ALLOWED_MEDIA_PROTOCOLS.test(v)) attrs[k] = v
      } else if (ALLOWED_MEDIA_VAL_ATTRS.has(k)) {
        attrs[k] = v
      } else if (ALLOWED_MEDIA_BOOL_ATTRS.has(k)) {
        attrs[k] = v !== 'false'
      }
    }

    // Bare boolean attributes (autoplay muted loop controls playsinline)
    const stripped = rawAttrs.replace(kvRe, ' ')
    for (const token of stripped.split(/\s+/)) {
      const k = token.trim().toLowerCase()
      if (ALLOWED_MEDIA_BOOL_ATTRS.has(k) && !(k in attrs)) {
        attrs[k] = true
      }
    }

    // Fallback: extract `<source src="https://...">` inside `<video>...</video>` / `<audio>...</audio>`
    if (!src && (tag === 'video' || tag === 'audio')) {
      const afterOpen = html.slice(m.index + m[0].length)
      const closeRe = new RegExp(`<\\/${tag}\\s*>`, 'i')
      const closeMatch = closeRe.exec(afterOpen)
      const inner = closeMatch ? afterOpen.slice(0, closeMatch.index) : afterOpen.slice(0, 600)
      const srcMatch = /<source\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(inner)
      if (srcMatch) {
        src = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim()
      }
    }

    if (src && ALLOWED_MEDIA_PROTOCOLS.test(src)) {
      out.push({ tag, src, attrs })
    }
  }
  return out
}

export interface InteractiveGreetingResult {
  html: string
  title: string
  ruleName?: string
}

/**
 * Detect whether a card's greeting (`firstMessage` / `alternateGreetings[i]`) expands
 * into an interactive HTML startup homepage / character-creation form (e.g. `【主页】`
 * or direct `<!doctype html>` cards).
 */
export function resolveInteractiveGreeting(
  rawGreeting: string,
  rules: RegexRule[],
  macros?: MacroContext,
): InteractiveGreetingResult | null {
  const raw = String(rawGreeting || '').trim()
  if (!raw) return null

  const tryRules = (placement: 1 | 2): InteractiveGreetingResult | null => {
    if (!Array.isArray(rules) || rules.length === 0) return null
    const res = applyRegexRules(raw, rules, { placement, mode: 'display', depth: 0, macros })
    const docArt = res.renderedArtifacts.find((a) => a.dialect === 'document' || a.dialect === 'fragment')
    if (docArt) {
      return {
        html: docArt.html,
        title: docArt.ruleName || '开局交互主页',
        ruleName: docArt.ruleName,
      }
    }
    return null
  }

  const fromAiRule = tryRules(2)
  if (fromAiRule) return fromAiRule

  const fromUserRule = tryRules(1)
  if (fromUserRule) return fromUserRule

  const directDoc = extractHtmlDocument(raw)
  if (directDoc) {
    const dialect = detectHtmlDialect(directDoc)
    if (dialect === 'document' || dialect === 'fragment') {
      return { html: directDoc, title: '开局交互主页' }
    }
  }

  return null
}
