/**
 * Unified Per-Message Display Pipeline.
 *
 * Guarantees:
 *  - NEVER touches `[data-variant="think"]` or `[data-chat-group-part="reasoning"]` blocks.
 *  - Skips while streaming (boolean `[data-streaming]` unless `"false"`, or ancestor `/_running\b/` class)
 *    or when output ends mid-tag / mid-fence.
 *  - Idempotent via FNV-1a signature (`data-tv3-sig`) computed over original unmodified text.
 *  - Silently extracts MVU/ERA/JSONPatch variable directives once per message signature.
 *  - Safe non-destructive pure-text display regex pass on Text nodes (zero raw HTML injection).
 *  - Non-destructive multi-node span & block folding via `data-tv3-folded="1"` + tracked Text node slices.
 *  - Routes ST regex HTML artifacts & built-in semantic tags (`<think_nya>`, `<game>`, `<options>`,
 *    `<summary>`, `<recap>`, `<theater>`, `<comment>`) safely into top/bottom native cards & sandbox HUDs.
 */

import type { SessionDetailResponse } from '../../core/api-contract'
import type { MacroContext } from '../../core/macro-engine'
import type { ParsedStatusFallback, RegexRule } from '../../core/types'
import {
  applyRegexRules,
  detectHtmlDialect,
  extractHtmlDocument,
  parseSafeMediaElements,
  type RenderedRegexArtifact,
} from '../../core/regex-engine'
import { extractSemanticTags, type SemanticTagExtraction } from '../../core/semantic-tags'
import { extractInteractiveOptions, parseStatusFallback } from '../../core/status-fallback'
import { api } from '../api'
import { tavernStore } from '../store'
import { mountHudInline, pushVarsToSessionHuds } from './sandbox-hud'

const ELEMENT_NODE = 1
const TEXT_NODE = 3

const REASONING_SELECTOR = '[data-variant="think"], [data-chat-group-part="reasoning"]'
const NON_REPLY_SELECTOR = [
  '[data-variant="think"]',
  '[data-chat-group-part="reasoning"]',
  '[data-chat-flow-kind="turn-process"]',
  '[data-chat-flow-kind="user"]',
  '[data-chat-steering-batch]',
  '[hidden]',
  '[data-role="user"]',
  '[data-message-role="user"]',
  '[data-variant="user"]',
].join(', ')

const RUNNING_CLASS_RE = /_running\b/

const SKIP_TEXT_TAGS = new Set(['PRE', 'CODE', 'SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT'])
const ATOMIC_FOLD_TAGS = new Set(['PRE', 'P', 'BLOCKQUOTE'])
const BLOCK_FOLD_TAGS = new Set([
  'P',
  'DIV',
  'UL',
  'OL',
  'PRE',
  'BLOCKQUOTE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'TABLE',
  'HR',
])
const PROTECTED_MEDIA_TAGS = new Set(['IMG', 'VIDEO', 'AUDIO', 'IFRAME', 'BUTTON', 'DETAILS', 'SVG'])
const PROTECTED_DESCENDANT_SELECTOR =
  '[data-variant="think"], [data-chat-group-part="reasoning"], [data-tv3-trailer="1"], .tv3-hud-host'
const BANNER_STOP_TOKENS = new Set([
  'copy',
  'copied',
  'wrap',
  'unwrap',
  '复制',
  '已复制',
  '换行',
  '折叠',
  '展开',
])

const VAR_DIRECTIVE_RE =
  /<(?:VariableInsert|VariableEdit|VariableDelete|initvar|JSONPatch|UpdateVariable(?:variable)?)\b|_\.(?:set|add)\s*\(/i

const UNCLOSED_TAG_RE =
  /<(?:think_nya~?|thinking|think|draft_notes|UpdateVariable(?:variable)?|VariableInsert|VariableEdit|VariableDelete|initvar|JSONPatch|tableEdit|Status_block|状况|StatusBar|options|choices|choice|SUOT|行动选项|summary|recap|theater|comment|details)\b[^>]*$/i

const RAW_DIRECTIVE_BLOCK_RE = new RegExp(
  [
    '<UpdateVariable(?:variable)?\\b[^>]*>[\\s\\S]*?<\\/UpdateVariable(?:variable)?>',
    '<VariableInsert\\b[^>]*>[\\s\\S]*?<\\/VariableInsert>',
    '<VariableEdit\\b[^>]*>[\\s\\S]*?<\\/VariableEdit>',
    '<VariableDelete\\b[^>]*>[\\s\\S]*?<\\/VariableDelete>',
    '<initvar\\b[^>]*>[\\s\\S]*?<\\/initvar>',
    '<JSONPatch\\b[^>]*>[\\s\\S]*?<\\/JSONPatch>',
    '<tableEdit\\b[^>]*>[\\s\\S]*?<\\/tableEdit>',
    '<Status_block\\b[^>]*>[\\s\\S]*?<\\/Status_block>',
    '<状况\\b[^>]*>[\\s\\S]*?<\\/状况>',
    '<StatusBar\\b[^>]*>[\\s\\S]*?<\\/StatusBar>',
    '<status\\b[^>]*>[\\s\\S]*?<\\/status>',
    '<options\\b[^>]*>[\\s\\S]*?<\\/options>',
    '<choices\\b[^>]*>[\\s\\S]*?<\\/choices>',
    '```html\\s+[\\s\\S]*?```',
  ].join('|'),
  'gi',
)

interface TrackedTextRecord {
  original: string
  applied: string
}

export interface TextDisplayPassOptions {
  /** Whole semantic/regex block strings to fold cleanly from DOM */
  foldTargets?: string[]
  /** Outer wrapper tag tokens (`<game>`, `</game>`, etc.) to strip without adding fold pill counts */
  stripTagTokens?: string[]
}

const extractedVarSigs = new Set<string>()
const elementDisposers = new WeakMap<HTMLElement, () => void>()
const decoratedElements = new Set<HTMLElement>()
const trackedTextOriginals = new WeakMap<Text, TrackedTextRecord>()

function fnv1a(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

function matchesSelector(el: Element, selector: string): boolean {
  return typeof el.matches === 'function' ? el.matches(selector) : false
}

function closestSelector(el: Element, selector: string): Element | null {
  return typeof el.closest === 'function' ? el.closest(selector) : null
}

function isReasoningElement(el: Element): boolean {
  return matchesSelector(el, REASONING_SELECTOR) || Boolean(closestSelector(el, REASONING_SELECTOR))
}

function hasActiveStreamingAttr(node: Element | null): boolean {
  if (!node || typeof node.getAttribute !== 'function') return false
  const val = node.getAttribute('data-streaming')
  return val !== null && val.trim().toLowerCase() !== 'false'
}

function getElementClassText(el: Element): string {
  if (typeof el.getAttribute === 'function') {
    const attr = el.getAttribute('class')
    if (attr) return attr
  }
  const cls = (el as HTMLElement).className
  return typeof cls === 'string' ? cls : ''
}

function isElementStreaming(el: HTMLElement): boolean {
  let cur: HTMLElement | null = el
  while (cur) {
    if (hasActiveStreamingAttr(cur)) return true
    const cls = getElementClassText(cur)
    if (cls && RUNNING_CLASS_RE.test(cls)) return true
    cur = cur.parentElement
  }
  if (typeof el.querySelectorAll === 'function') {
    const streamingNodes = el.querySelectorAll('[data-streaming]')
    for (let i = 0; i < streamingNodes.length; i++) {
      if (hasActiveStreamingAttr(streamingNodes[i]!)) return true
    }
  } else if (typeof el.querySelector === 'function') {
    if (hasActiveStreamingAttr(el.querySelector('[data-streaming]'))) return true
  }
  return false
}

export function isStreamingOrIncomplete(el: HTMLElement, rawText: string): boolean {
  if (isElementStreaming(el)) return true
  const trimmed = rawText.trimEnd()
  if (!trimmed) return true
  if (UNCLOSED_TAG_RE.test(trimmed)) return true
  const htmlFences = trimmed.match(/```html\b/gi)?.length ?? 0
  const allFences = trimmed.match(/```/g)?.length ?? 0
  if (htmlFences > 0 && allFences % 2 === 1) return true
  return false
}

function isOwnOverlayElement(el: HTMLElement): boolean {
  if (el.dataset?.tv3Trailer === '1' || el.getAttribute?.('data-tv3-trailer') === '1') return true
  if (
    el.classList?.contains('tv3-hud-host') ||
    el.classList?.contains('tv3-status-card') ||
    el.classList?.contains('tv3-options-box') ||
    el.classList?.contains('tv3-media-box') ||
    el.classList?.contains('tv3-details-native') ||
    el.classList?.contains('tv3-cot-card') ||
    el.classList?.contains('tv3-comment-card') ||
    el.classList?.contains('tv3-fold-pill')
  ) {
    return true
  }
  return false
}

function isInlineCodeElement(el: HTMLElement): boolean {
  if (el.tagName.toUpperCase() !== 'CODE') return false
  if (el.parentElement?.tagName.toUpperCase() === 'PRE') return false
  return !closestSelector(el, 'pre, .md-code-block, [data-code-block-content]')
}

/**
 * Extract original message text excluding any injected `.tv3-*` trailers,
 * `[data-variant="think"]`, and `[data-chat-group-part="reasoning"]` blocks.
 * Preserves inline `<code>` delimiters as markdown backticks so semantic tag
 * extraction can ignore inline-code tag mentions, and reads recorded original
 * text for any Text nodes modified by `applyTextDisplayPass`.
 */
function extractCleanMessageText(root: HTMLElement): string {
  if (isReasoningElement(root)) return ''
  const parts: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === TEXT_NODE) {
      const textNode = node as Text
      const current = textNode.nodeValue || ''
      const tracked = trackedTextOriginals.get(textNode)
      parts.push(tracked && tracked.applied === current ? tracked.original : current)
      return
    }
    if (node.nodeType !== ELEMENT_NODE) return
    const el = node as HTMLElement
    if (matchesSelector(el, REASONING_SELECTOR)) return
    if (matchesSelector(el, '[data-code-block-banner]')) return
    if (isOwnOverlayElement(el)) return
    const inlineCode = isInlineCodeElement(el)
    const fence = inlineCode ? ((el.textContent || '').includes('`') ? '``' : '`') : ''
    if (fence) parts.push(fence)
    for (let i = 0; i < el.childNodes.length; i++) {
      walk(el.childNodes[i]!)
    }
    if (fence) parts.push(fence)
    const tag = el.tagName.toUpperCase()
    if (tag === 'BR' || tag === 'P' || tag === 'DIV' || tag === 'LI') {
      parts.push('\n')
    }
  }
  walk(root)
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim()
}

function isPlainTextDisplayRule(r: RegexRule): boolean {
  if (!r || r.disabled) return false
  if (!r.findRegex || !String(r.findRegex).trim()) return false
  if (r.promptOnly && !r.markdownOnly) return false
  if (Array.isArray(r.placement) && r.placement.length > 0 && !r.placement.includes(2)) return false
  const rep = String(r.replaceString ?? '')
  return rep === '__UNICODE_UNESCAPE__' || (rep.trim().length > 0 && detectHtmlDialect(rep) === 'text')
}

function hasClassToken(el: Element, token: string): boolean {
  if (el.classList && typeof el.classList.contains === 'function') {
    if (el.classList.contains(token)) return true
  }
  const cls = getElementClassText(el)
  if (!cls) return false
  return cls.split(/\s+/).includes(token)
}

function collectBannerText(el: Element): string {
  if (el.childNodes && el.childNodes.length > 0) {
    const chunks: string[] = []
    const walk = (node: Node) => {
      if (node.nodeType === TEXT_NODE) {
        const v = (node.nodeValue || '').trim()
        if (v) chunks.push(v)
        return
      }
      if (node.nodeType !== ELEMENT_NODE) return
      const child = node as Element
      const tag = child.tagName?.toUpperCase?.() || ''
      if (tag === 'BUTTON' || tag === 'SVG' || child.getAttribute?.('role') === 'button') return
      for (let i = 0; i < child.childNodes.length; i++) {
        walk(child.childNodes[i]!)
      }
    }
    walk(el)
    if (chunks.length > 0) return chunks.join(' ')
  }
  return el.textContent || ''
}

function parseBannerLang(bannerEl: Element | null): string {
  if (!bannerEl) return ''
  const raw = collectBannerText(bannerEl).trim()
  if (!raw) return ''
  const cleaned = raw.replace(/(?:copied|copy|unwrap|wrap|已复制|复制|换行)/gi, ' ').trim()
  if (!cleaned) return ''
  const token = cleaned.split(/[\s|·,:：]+/)[0]?.toLowerCase() ?? ''
  if (!token || BANNER_STOP_TOKENS.has(token)) return ''
  return token
}

function getPreElementLang(preEl: Element): string {
  const codeEl = typeof preEl.querySelector === 'function' ? preEl.querySelector('code') : null
  const cls = `${getElementClassText(preEl)} ${codeEl ? getElementClassText(codeEl) : ''}`
  const m = /\blang(?:uage)?-([a-z0-9_+-]+)\b/i.exec(cls)
  if (m?.[1]) return m[1].toLowerCase()
  return (preEl.getAttribute?.('data-language') || codeEl?.getAttribute?.('data-language') || '')
    .trim()
    .toLowerCase()
}

function isDshCodeBlockWrapper(el: HTMLElement): boolean {
  if (typeof el.querySelector !== 'function') return false
  if (el.querySelector('.md-code-block')) return false
  const hasContent = Boolean(el.querySelector('[data-code-block-content]'))
  const hasBanner = Boolean(el.querySelector('[data-code-block-banner]'))
  if (!hasContent || !hasBanner) return false
  if (
    typeof el.querySelectorAll === 'function' &&
    el.querySelectorAll('[data-code-block-content]').length > 1
  ) {
    return false
  }
  for (let i = 0; i < el.children.length; i++) {
    const child = el.children[i] as HTMLElement | undefined
    if (!child) continue
    const isContentBranch =
      matchesSelector(child, '[data-code-block-content]') ||
      (typeof child.querySelector === 'function' && Boolean(child.querySelector('[data-code-block-content]')))
    const isBannerBranch =
      matchesSelector(child, '[data-code-block-banner]') ||
      (typeof child.querySelector === 'function' && Boolean(child.querySelector('[data-code-block-banner]')))
    if (isContentBranch && isBannerBranch) return false
    if (!isContentBranch && !isBannerBranch && (child.textContent || '').trim().length > 0) {
      return false
    }
  }
  if (el.childNodes) {
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i]!
      if (n.nodeType === TEXT_NODE && (n.nodeValue || '').trim().length > 0) {
        return false
      }
    }
  }
  return true
}

/**
 * Inspect a DSH 0.2.2-rc.5 `FenceCodeBlock` container (`.md-code-block`, banner+content wrapper,
 * or standalone `[data-code-block-content]`) and extract its normalized banner language & code text.
 */
export function inspectDshCodeBlock(el: HTMLElement): { lang: string; code: string } | null {
  if (!el || el.nodeType !== ELEMENT_NODE) return null
  if (matchesSelector(el, REASONING_SELECTOR) || isOwnOverlayElement(el)) return null

  const isMdCodeBlock = hasClassToken(el, 'md-code-block')
  const isSelfContent = matchesSelector(el, '[data-code-block-content]')
  const isWrapper = !isMdCodeBlock && !isSelfContent && isDshCodeBlockWrapper(el)

  if (!isMdCodeBlock && !isSelfContent && !isWrapper) {
    return null
  }

  let contentEl: Element | null = null
  if (isSelfContent) {
    contentEl = el
  } else if (typeof el.querySelector === 'function') {
    contentEl = el.querySelector('[data-code-block-content]')
  }

  let preEl: Element | null = null
  if (contentEl && typeof contentEl.querySelector === 'function') {
    preEl = contentEl.querySelector('pre')
  } else if (isMdCodeBlock && typeof el.querySelector === 'function') {
    preEl = el.querySelector('pre')
  }

  const code = (preEl?.textContent ?? contentEl?.textContent ?? '').trim()
  if (!code) return null

  let bannerEl: Element | null = null
  if (!isSelfContent && typeof el.querySelector === 'function') {
    bannerEl = el.querySelector('[data-code-block-banner]')
  }

  let lang = parseBannerLang(bannerEl)
  if (!lang && preEl) {
    lang = getPreElementLang(preEl)
  }
  if (!lang) {
    lang = (contentEl?.getAttribute?.('data-language') || el.getAttribute?.('data-language') || '')
      .trim()
      .toLowerCase()
  }

  return { lang, code }
}

function isHtmlHudCodeBlock(code: string, lang: string): boolean {
  const trimmed = code.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  if (!trimmed) return false
  if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed)) return true
  if (lang === 'html') {
    const dialect = detectHtmlDialect(trimmed)
    if (dialect === 'document' || dialect === 'fragment') return true
  }
  return false
}

function extractHtmlFromCodeBlocks(root: HTMLElement): string | null {
  if (!root || typeof root.querySelectorAll !== 'function') return null

  const seenPres = new Set<Element>()
  const skipNode = (node: Element): boolean =>
    isReasoningElement(node) ||
    Boolean(closestSelector(node, '[data-tv3-trailer="1"], .tv3-hud-host, .tv3-status-card'))

  const dshBlocks = root.querySelectorAll<HTMLElement>('.md-code-block, [data-code-block-content]')
  for (let i = 0; i < dshBlocks.length; i++) {
    const node = dshBlocks[i]!
    if (skipNode(node)) continue

    let target: HTMLElement = node
    if (!hasClassToken(node, 'md-code-block')) {
      const parentMd = closestSelector(node, '.md-code-block')
      if (parentMd && root.contains(parentMd)) continue
      let anc = node.parentElement
      while (anc && anc !== root && root.contains(anc)) {
        if (isDshCodeBlockWrapper(anc)) {
          target = anc
          break
        }
        anc = anc.parentElement
      }
    }

    const info = inspectDshCodeBlock(target)
    if (!info) continue
    const innerPre = target.querySelector('pre')
    if (innerPre) seenPres.add(innerPre)
    if (isHtmlHudCodeBlock(info.code, info.lang)) {
      return info.code
    }
  }

  const pres = root.querySelectorAll<HTMLElement>('pre')
  for (let i = 0; i < pres.length; i++) {
    const pre = pres[i]!
    if (seenPres.has(pre) || skipNode(pre)) continue
    const code = (pre.textContent || '').trim()
    if (!code) continue
    const lang = getPreElementLang(pre)
    if (isHtmlHudCodeBlock(code, lang)) {
      return code
    }
  }

  return null
}

function isPureRawDirectiveText(rawText: string): boolean {
  const trimmed = rawText.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  if (!trimmed) return false

  let matchedAny = false
  RAW_DIRECTIVE_BLOCK_RE.lastIndex = 0
  const remainder = trimmed.replace(RAW_DIRECTIVE_BLOCK_RE, (full) => {
    if (/^```html/i.test(full)) {
      const inner = full.replace(/^```html\s+/i, '').replace(/```$/, '').trim()
      const dialect = detectHtmlDialect(inner)
      if (dialect === 'document' || dialect === 'fragment') {
        matchedAny = true
        return ''
      }
      return full
    }
    matchedAny = true
    return ''
  })

  return matchedAny && remainder.trim().length === 0
}

function isPureRawDirectiveBlock(blockEl: HTMLElement, rawText?: string): boolean {
  const dshCode = inspectDshCodeBlock(blockEl)
  if (dshCode) {
    return isHtmlHudCodeBlock(dshCode.code, dshCode.lang) || isPureRawDirectiveText(dshCode.code)
  }

  const text = rawText ?? blockEl.textContent ?? ''
  const trimmed = text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  if (!trimmed) return false

  if (blockEl.tagName.toUpperCase() === 'PRE') {
    const lang = getPreElementLang(blockEl)
    if (isHtmlHudCodeBlock(trimmed, lang) || extractHtmlDocument(trimmed)) return true
  }

  return isPureRawDirectiveText(trimmed)
}

function hasProtectedDescendant(el: HTMLElement): boolean {
  return typeof el.querySelector === 'function' && Boolean(el.querySelector(PROTECTED_DESCENDANT_SELECTOR))
}

interface DomTextEntry {
  node: Text
  original: string
  hideRanges: Array<[number, number]>
  isCodeContent: boolean
}

interface TextSliceEdit {
  node: Text
  original: string
  hiddenVal: string
  appliedVal: string
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  if (ranges.length <= 1) return ranges
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out: Array<[number, number]> = [sorted[0]!]
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!
    const prev = out[out.length - 1]!
    if (cur[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], cur[1])
    } else {
      out.push([cur[0], cur[1]])
    }
  }
  return out
}

function applyHideRanges(original: string, ranges: Array<[number, number]>): string {
  const merged = mergeRanges(ranges)
  if (merged.length === 0) return original
  let out = ''
  let cursor = 0
  for (const [s, e] of merged) {
    if (s > cursor) out += original.slice(cursor, s)
    cursor = Math.max(cursor, e)
  }
  if (cursor < original.length) out += original.slice(cursor)
  return out
}

function isAllNonWhitespaceHidden(original: string, ranges: Array<[number, number]>): boolean {
  return applyHideRanges(original, ranges).trim().length === 0
}

function shouldSkipTextSubtree(el: HTMLElement): boolean {
  const tag = el.tagName.toUpperCase()
  if (SKIP_TEXT_TAGS.has(tag)) return true
  if (el.dataset?.tv3Folded === '1' || el.getAttribute?.('data-tv3-folded') === '1') return true
  if (
    hasClassToken(el, 'md-code-block') ||
    matchesSelector(el, '[data-code-block-banner], [data-code-block-content]')
  ) {
    return true
  }
  if (matchesSelector(el, REASONING_SELECTOR)) return true
  if (isOwnOverlayElement(el)) return true
  return false
}

function isCodeContainerElement(el: HTMLElement): boolean {
  const tag = el.tagName.toUpperCase()
  if (tag === 'CODE' || tag === 'PRE') return true
  return hasClassToken(el, 'md-code-block') || matchesSelector(el, '[data-code-block-content]')
}

function shouldSkipFoldSubtree(el: HTMLElement): boolean {
  const tag = el.tagName.toUpperCase()
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'INPUT') {
    return true
  }
  if (el.dataset?.tv3Folded === '1' || el.getAttribute?.('data-tv3-folded') === '1') return true
  if (matchesSelector(el, '[data-code-block-banner]')) return true
  if (matchesSelector(el, REASONING_SELECTOR)) return true
  if (isOwnOverlayElement(el)) return true
  return false
}

function runTextDisplayPass(
  root: HTMLElement,
  rules: RegexRule[],
  macros: MacroContext,
  foldTags: boolean,
  passOpts?: TextDisplayPassOptions,
): { foldedCount: number; setShowRaw: (show: boolean) => void; dispose: () => void } {
  if (!root || isReasoningElement(root)) {
    return { foldedCount: 0, setShowRaw: () => {}, dispose: () => {} }
  }

  const textRules = Array.isArray(rules) ? rules.filter(isPlainTextDisplayRule) : []
  const originals = new Map<Text, string>()
  const appliedRecords = new Map<Text, TrackedTextRecord>()
  const textSliceEdits: TextSliceEdit[] = []
  const foldedBlocks: HTMLElement[] = []
  let foldedBlockUnits = 0

  const foldElement = (el: HTMLElement) => {
    if (el.dataset.tv3Folded !== '1') {
      el.dataset.tv3Folded = '1'
      foldedBlocks.push(el)
    }
  }

  // 1. Atomic DSH FenceCodeBlock & pure single-block folding first
  if (foldTags) {
    const walkFold = (el: HTMLElement): { folded: boolean; hasProtected: boolean } => {
      if (matchesSelector(el, REASONING_SELECTOR) || isOwnOverlayElement(el)) {
        return { folded: false, hasProtected: true }
      }

      const dshCode = inspectDshCodeBlock(el)
      if (dshCode) {
        if (
          !hasProtectedDescendant(el) &&
          (isHtmlHudCodeBlock(dshCode.code, dshCode.lang) || isPureRawDirectiveText(dshCode.code))
        ) {
          foldElement(el)
          return { folded: true, hasProtected: false }
        }
        return { folded: false, hasProtected: false }
      }

      const tag = el.tagName.toUpperCase()
      if (ATOMIC_FOLD_TAGS.has(tag)) {
        if (!hasProtectedDescendant(el) && isPureRawDirectiveBlock(el)) {
          foldElement(el)
          return { folded: true, hasProtected: false }
        }
        return { folded: false, hasProtected: false }
      }

      let anyChildFolded = false
      let hasProtected = false
      for (let i = 0; i < el.children.length; i++) {
        const child = el.children[i] as HTMLElement | undefined
        if (!child) continue
        const childRes = walkFold(child)
        if (childRes.folded) anyChildFolded = true
        if (childRes.hasProtected) hasProtected = true
      }

      if (anyChildFolded) {
        return { folded: true, hasProtected }
      }

      if (tag === 'DIV' && !hasProtected && isPureRawDirectiveBlock(el)) {
        foldElement(el)
        return { folded: true, hasProtected: false }
      }

      return { folded: false, hasProtected }
    }

    for (let i = 0; i < root.children.length; i++) {
      const child = root.children[i] as HTMLElement | undefined
      if (child) walkFold(child)
    }
    foldedBlockUnits += foldedBlocks.length
  }

  // 2. Multi-node span folding (handles DSH Markdown bare Text nodes & split <p>/<ul> blocks)
  const foldTargets = foldTags ? (passOpts?.foldTargets ?? []).filter((s) => s.trim().length > 0) : []
  const stripTokens = foldTags ? (passOpts?.stripTagTokens ?? []).filter((s) => s.trim().length > 0) : []

  if (foldTags && (foldTargets.length > 0 || stripTokens.length > 0)) {
    const entries: DomTextEntry[] = []
    const entryByNode = new Map<Text, DomTextEntry>()
    const hrMarkers: Array<{ el: HTMLElement; prevEntryIdx: number }> = []

    const collectEntries = (node: Node, inCodeContent = false) => {
      if (node.nodeType === TEXT_NODE) {
        const textNode = node as Text
        const current = textNode.nodeValue ?? ''
        const prevTracked = trackedTextOriginals.get(textNode)
        const original =
          originals.get(textNode) ??
          (prevTracked && prevTracked.applied === current ? prevTracked.original : current)
        if (!originals.has(textNode)) originals.set(textNode, original)
        const rec: DomTextEntry = {
          node: textNode,
          original,
          hideRanges: [],
          isCodeContent: inCodeContent,
        }
        entries.push(rec)
        entryByNode.set(textNode, rec)
        return
      }
      if (node.nodeType !== ELEMENT_NODE) return
      const el = node as HTMLElement
      if (shouldSkipFoldSubtree(el)) return
      if (el.tagName.toUpperCase() === 'HR') {
        hrMarkers.push({ el, prevEntryIdx: entries.length - 1 })
      }
      const nextInCodeContent = inCodeContent || isCodeContainerElement(el)
      for (let i = 0; i < el.childNodes.length; i++) {
        collectEntries(el.childNodes[i]!, nextInCodeContent)
      }
    }

    for (let i = 0; i < root.childNodes.length; i++) {
      collectEntries(root.childNodes[i]!, false)
    }

    // Build whitespace-and-backtick-stripped compact projection mapped back to exact DOM Text offsets
    const compactChars: string[] = []
    const compactMap: Array<{ entryIdx: number; offset: number; isCodeContent: boolean }> = []
    for (let ei = 0; ei < entries.length; ei++) {
      const entry = entries[ei]!
      const orig = entry.original
      for (let off = 0; off < orig.length; off++) {
        const ch = orig[off]!
        if (!/\s/.test(ch) && ch !== '`') {
          compactChars.push(ch)
          compactMap.push({ entryIdx: ei, offset: off, isCodeContent: entry.isCodeContent })
        }
      }
    }
    const compactText = compactChars.join('')
    const claimedCompact = new Uint8Array(compactText.length)
    const hiddenSpanEntryRanges: Array<[number, number]> = []

    const isRangeClaimed = (start: number, end: number): boolean => {
      for (let k = start; k < end; k++) {
        if (claimedCompact[k]) return true
      }
      return false
    }

    const markHiddenSpan = (rawSpan: string, countTowardPill: boolean): boolean => {
      const compactTarget = rawSpan.replace(/[\s`]+/g, '')
      if (!compactTarget) return false
      let searchFrom = 0
      while (searchFrom <= compactText.length - compactTarget.length) {
        const pos = compactText.indexOf(compactTarget, searchFrom)
        if (pos < 0) return false
        const end = pos + compactTarget.length
        if (isRangeClaimed(pos, end)) {
          searchFrom = pos + 1
          continue
        }
        // Boundary safety: never start or end a fold/strip match inside inline <code> or <pre> code blocks
        if (compactMap[pos]!.isCodeContent || compactMap[end - 1]!.isCodeContent) {
          searchFrom = pos + 1
          continue
        }
        for (let k = pos; k < end; k++) claimedCompact[k] = 1
        const startLoc = compactMap[pos]!
        const endLoc = compactMap[end - 1]!
        if (startLoc.entryIdx === endLoc.entryIdx) {
          let sliceStart = startLoc.offset
          let sliceEnd = endLoc.offset + 1
          if (!countTowardPill) {
            const origText = entries[startLoc.entryIdx]!.original
            if (sliceStart === 0) {
              if (origText.startsWith('\r\n', sliceEnd)) sliceEnd += 2
              else if (origText.charAt(sliceEnd) === '\n') sliceEnd += 1
            } else if (origText.slice(sliceEnd).trim().length === 0) {
              if (sliceStart >= 2 && origText.slice(sliceStart - 2, sliceStart) === '\r\n') sliceStart -= 2
              else if (sliceStart >= 1 && origText.charAt(sliceStart - 1) === '\n') sliceStart -= 1
            }
          }
          entries[startLoc.entryIdx]!.hideRanges.push([sliceStart, sliceEnd])
        } else {
          const first = entries[startLoc.entryIdx]!
          first.hideRanges.push([startLoc.offset, first.original.length])
          for (let ei = startLoc.entryIdx + 1; ei < endLoc.entryIdx; ei++) {
            const mid = entries[ei]!
            if (mid.original.length > 0) mid.hideRanges.push([0, mid.original.length])
          }
          const last = entries[endLoc.entryIdx]!
          last.hideRanges.push([0, endLoc.offset + 1])
        }
        if (countTowardPill) {
          hiddenSpanEntryRanges.push([startLoc.entryIdx, endLoc.entryIdx])
          foldedBlockUnits++
        }
        return true
      }
      return false
    }

    // Match longest semantic/regex fold targets first so inner tokens never pre-claim outer spans
    const sortedTargets = [...foldTargets].sort((a, b) => b.length - a.length)
    for (const target of sortedTargets) {
      markHiddenSpan(target, true)
    }
    for (const tok of stripTokens) {
      markHiddenSpan(tok, false)
    }

    // Bottom-up element folding: fold any block element whose non-whitespace content is 100% hidden
    const evaluateBlockFold = (el: HTMLElement): { hasNonEmpty: boolean; allHidden: boolean; hasProtected: boolean } => {
      if (matchesSelector(el, '[data-code-block-banner]')) {
        return { hasNonEmpty: false, allHidden: true, hasProtected: false }
      }
      if (shouldSkipFoldSubtree(el)) {
        return { hasNonEmpty: true, allHidden: false, hasProtected: true }
      }
      const tag = el.tagName.toUpperCase()
      if (PROTECTED_MEDIA_TAGS.has(tag)) {
        return { hasNonEmpty: true, allHidden: false, hasProtected: true }
      }

      let hasNonEmpty = false
      let allHidden = true
      let hasProtected = false

      for (let i = 0; i < el.childNodes.length; i++) {
        const ch = el.childNodes[i]!
        if (ch.nodeType === TEXT_NODE) {
          const rec = entryByNode.get(ch as Text)
          if (!rec || rec.original.trim().length === 0) continue
          hasNonEmpty = true
          if (!isAllNonWhitespaceHidden(rec.original, rec.hideRanges)) {
            allHidden = false
          }
        } else if (ch.nodeType === ELEMENT_NODE) {
          const sub = evaluateBlockFold(ch as HTMLElement)
          if (sub.hasProtected) hasProtected = true
          if (sub.hasNonEmpty) {
            hasNonEmpty = true
            if (!sub.allHidden) allHidden = false
          }
        }
      }

      if (BLOCK_FOLD_TAGS.has(tag) && hasNonEmpty && allHidden && !hasProtected) {
        foldElement(el)
      }

      return { hasNonEmpty, allHidden, hasProtected }
    }

    for (let i = 0; i < root.children.length; i++) {
      const child = root.children[i] as HTMLElement | undefined
      if (child) evaluateBlockFold(child)
    }

    // Fold orphan <hr> elements lying strictly inside a folded multi-entry span
    for (const hr of hrMarkers) {
      if (hr.el.dataset.tv3Folded === '1') continue
      const insideFoldedSpan = hiddenSpanEntryRanges.some(
        ([sIdx, eIdx]) => sIdx <= hr.prevEntryIdx && hr.prevEntryIdx + 1 <= eIdx,
      )
      if (insideFoldedSpan) {
        foldElement(hr.el)
      }
    }

    // For Text nodes NOT inside an already-folded element, apply slice removal non-destructively
    for (const entry of entries) {
      if (entry.hideRanges.length === 0) continue
      let insideFolded = false
      let anc = entry.node.parentElement
      while (anc && anc !== root) {
        if (anc.dataset?.tv3Folded === '1' || anc.getAttribute?.('data-tv3-folded') === '1') {
          insideFolded = true
          break
        }
        anc = anc.parentElement
      }
      if (insideFolded) continue

      const nextVal = applyHideRanges(entry.original, entry.hideRanges)
      if (nextVal !== entry.original) {
        const sliceEdit: TextSliceEdit = {
          node: entry.node,
          original: entry.original,
          hiddenVal: nextVal,
          appliedVal: nextVal,
        }
        textSliceEdits.push(sliceEdit)
        const tracked: TrackedTextRecord = { original: entry.original, applied: nextVal }
        appliedRecords.set(entry.node, tracked)
        trackedTextOriginals.set(entry.node, tracked)
        entry.node.nodeValue = nextVal
      }
    }
  }

  // 3. Safe pure-text regex pass on remaining visible Text nodes
  if (textRules.length > 0) {
    const sliceEditByNode = new Map<Text, TextSliceEdit>()
    for (const se of textSliceEdits) sliceEditByNode.set(se.node, se)

    const walkText = (node: Node) => {
      if (node.nodeType === TEXT_NODE) {
        const textNode = node as Text
        const sliceEdit = sliceEditByNode.get(textNode)
        const current = textNode.nodeValue ?? ''
        const prevTracked = trackedTextOriginals.get(textNode)
        const original =
          originals.get(textNode) ??
          (prevTracked && prevTracked.applied === current ? prevTracked.original : current)
        const sourceForRules = sliceEdit ? sliceEdit.hiddenVal : original
        if (!sourceForRules) return
        if (!originals.has(textNode)) originals.set(textNode, original)

        const res = applyRegexRules(sourceForRules, textRules, {
          placement: 2,
          mode: 'display',
          macros,
        })
        if (res.appliedCount > 0 && res.text !== sourceForRules) {
          if (sliceEdit) sliceEdit.appliedVal = res.text
          const rec: TrackedTextRecord = { original, applied: res.text }
          appliedRecords.set(textNode, rec)
          trackedTextOriginals.set(textNode, rec)
          textNode.nodeValue = res.text
        }
        return
      }
      if (node.nodeType !== ELEMENT_NODE) return
      const el = node as HTMLElement
      if (shouldSkipTextSubtree(el)) return
      for (let i = 0; i < el.childNodes.length; i++) {
        walkText(el.childNodes[i]!)
      }
    }

    for (let i = 0; i < root.childNodes.length; i++) {
      walkText(root.childNodes[i]!)
    }
  }

  const setShowRaw = (show: boolean) => {
    for (const se of textSliceEdits) {
      se.node.nodeValue = show ? se.original : se.appliedVal
    }
  }

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const [textNode, rec] of appliedRecords.entries()) {
      if (
        textNode.nodeValue === rec.applied ||
        textSliceEdits.some((se) => se.node === textNode && textNode.nodeValue === se.original)
      ) {
        textNode.nodeValue = rec.original
      }
      if (trackedTextOriginals.get(textNode) === rec) {
        trackedTextOriginals.delete(textNode)
      }
    }
    appliedRecords.clear()
    originals.clear()
    textSliceEdits.length = 0

    for (const block of foldedBlocks) {
      delete block.dataset.tv3Folded
    }
    foldedBlocks.length = 0
    delete root.dataset.tv3ShowRaw
  }

  return { foldedCount: foldedBlockUnits, setShowRaw, dispose }
}

/**
 * Pure, testable helper for safe non-destructive text-node display regex and
 * raw directive folding. Returns a full restore disposer that reverts every
 * modified `Text.nodeValue` and removes `data-tv3-folded` / `data-tv3-show-raw`.
 */
export function applyTextDisplayPass(
  root: HTMLElement,
  rules: RegexRule[],
  macros: MacroContext,
  foldTags: boolean,
  options?: TextDisplayPassOptions,
): () => void {
  return runTextDisplayPass(root, rules, macros, foldTags, options).dispose
}

function renderFoldTogglePill(
  container: HTMLElement,
  root: HTMLElement,
  foldedCount: number,
  onToggleRaw?: (show: boolean) => void,
): void {
  if (foldedCount <= 0) return
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'tv3-fold-pill'
  const syncLabel = () => {
    const shown = root.dataset.tv3ShowRaw === '1'
    btn.setAttribute('aria-expanded', shown ? 'true' : 'false')
    btn.textContent = shown
      ? `已展开 ${foldedCount} 处原始指令块 · 隐藏原文`
      : `已折叠 ${foldedCount} 处原始指令块 · 显示原文`
  }
  syncLabel()
  btn.addEventListener('click', () => {
    const nextShow = root.dataset.tv3ShowRaw !== '1'
    if (nextShow) {
      root.dataset.tv3ShowRaw = '1'
    } else {
      delete root.dataset.tv3ShowRaw
    }
    onToggleRaw?.(nextShow)
    syncLabel()
  })
  container.appendChild(btn)
}

export function disposeMessageDecoration(el: HTMLElement): void {
  const prev = elementDisposers.get(el)
  if (prev) {
    elementDisposers.delete(el)
    prev()
  }
  decoratedElements.delete(el)
  delete el.dataset.tv3ShowRaw
  delete el.dataset.tv3Sig
}

export function disposeAllMessageDecorations(): void {
  for (const el of Array.from(decoratedElements)) {
    disposeMessageDecoration(el)
  }
  decoratedElements.clear()
}

export function pruneDisconnectedDecorations(): void {
  for (const el of Array.from(decoratedElements)) {
    if (!el.isConnected) {
      disposeMessageDecoration(el)
    }
  }
}

function renderSafeMedia(container: HTMLElement, html: string): boolean {
  const items = parseSafeMediaElements(html)
  if (items.length === 0) return false
  const box = document.createElement('div')
  box.className = 'tv3-media-box'
  for (const item of items) {
    const el = document.createElement(item.tag)
    el.className = 'tv3-media-el'
    el.src = item.src
    if (item.tag === 'video' || item.tag === 'audio') {
      ;(el as HTMLMediaElement).controls = true
    }
    for (const [k, v] of Object.entries(item.attrs)) {
      if (typeof v === 'boolean') {
        if (v) el.setAttribute(k, '')
      } else {
        el.setAttribute(k, v)
      }
    }
    box.appendChild(el)
  }
  container.appendChild(box)
  return true
}

function stripHtmlSummaryBody(html: string): { title: string; body: string } {
  const summaryMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(html)
  const title = (summaryMatch?.[1] || '展开详情').replace(/<[^>]+>/g, '').trim() || '展开详情'
  const body = html
    .replace(/<details\b[^>]*>/gi, '')
    .replace(/<\/details>/gi, '')
    .replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { title, body }
}

function renderSafeDetails(container: HTMLElement, html: string, customTitle?: string): boolean {
  const parsed = stripHtmlSummaryBody(html)
  if (!parsed.body) return false
  const details = document.createElement('details')
  details.className = 'tv3-details-native'
  const summary = document.createElement('summary')
  summary.textContent = customTitle || parsed.title
  const body = document.createElement('div')
  body.className = 'tv3-details-body'
  body.textContent = parsed.body
  details.appendChild(summary)
  details.appendChild(body)
  container.appendChild(details)
  return true
}

function renderNativeDetailsCard(container: HTMLElement, title: string, rawBody: string): boolean {
  const bodyText = rawBody
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!bodyText) return false
  const details = document.createElement('details')
  details.className = 'tv3-details-native'
  const summary = document.createElement('summary')
  summary.textContent = title || '展开详情'
  const body = document.createElement('div')
  body.className = 'tv3-details-body'
  body.textContent = bodyText
  details.appendChild(summary)
  details.appendChild(body)
  container.appendChild(details)
  return true
}

function renderNativeCotCard(container: HTMLElement, title: string, bodyText: string): void {
  const details = document.createElement('details')
  details.className = 'tv3-cot-card'
  const summary = document.createElement('summary')
  summary.textContent = `${title}（${bodyText.length} 字）`
  const body = document.createElement('div')
  body.className = 'tv3-cot-body'
  body.textContent = bodyText
  details.appendChild(summary)
  details.appendChild(body)
  container.appendChild(details)
}

function renderNativeCommentCard(container: HTMLElement, title: string, bodyText: string): void {
  const card = document.createElement('div')
  card.className = 'tv3-comment-card'
  const hd = document.createElement('div')
  hd.className = 'tv3-comment-title'
  hd.textContent = title
  const bd = document.createElement('div')
  bd.className = 'tv3-comment-body'
  bd.textContent = bodyText
  card.appendChild(hd)
  card.appendChild(bd)
  container.appendChild(card)
}

function renderFallbackStatusCard(container: HTMLElement, fallback: ParsedStatusFallback): void {
  const details = document.createElement('details')
  details.className = 'tv3-status-card'
  details.open = fallback.source !== 'variables'

  const summary = document.createElement('summary')
  summary.textContent = `${fallback.title}（${fallback.fields.length} 项）`
  details.appendChild(summary)

  const body = document.createElement('div')
  body.className = 'tv3-status-body'

  let lastGroup: string | undefined
  for (const field of fallback.fields) {
    if (field.group && field.group !== lastGroup) {
      lastGroup = field.group
      const grp = document.createElement('div')
      grp.className = 'tv3-status-group'
      grp.textContent = field.group
      body.appendChild(grp)
    }
    const line = document.createElement('div')
    line.className = 'tv3-status-line'
    const k = document.createElement('span')
    k.className = 'tv3-status-k'
    k.textContent = `${field.key}：`
    const v = document.createElement('span')
    v.className = 'tv3-status-v'
    v.textContent = field.value
    line.appendChild(k)
    line.appendChild(v)
    body.appendChild(line)
  }

  details.appendChild(body)
  container.appendChild(details)
}

function renderInteractiveOptions(container: HTMLElement, options: string[], sessionId: string): void {
  if (options.length === 0) return
  const box = document.createElement('div')
  box.className = 'tv3-options-box'

  const title = document.createElement('div')
  title.className = 'tv3-options-title'
  title.textContent = '快捷行动选项'
  box.appendChild(title)

  for (const opt of options) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'tv3-option-btn'
    btn.textContent = opt
    btn.addEventListener('click', () => {
      const result = tavernStore.deliverTextAndSend(opt, sessionId)
      if (result === 'sent') {
        tavernStore.toast('已发送选项，剧情继续', 'ok')
      } else if (result === 'filled') {
        tavernStore.toast('已将选项填入输入框，请点发送', 'info')
      } else {
        tavernStore.toast('未能写入输入框，请手动输入', 'err')
      }
    })
    box.appendChild(btn)
  }

  container.appendChild(box)
}

function isSpanClaimedByMatches(rawSpan: string, claimedNorms: string[]): boolean {
  if (claimedNorms.length === 0) return false
  const norm = rawSpan.replace(/\s+/g, '')
  if (!norm) return false
  for (const c of claimedNorms) {
    if (c === norm || c.includes(norm) || norm.includes(c)) return true
  }
  return false
}

function hasNonMetaVariables(state: Record<string, unknown> | null | undefined): boolean {
  if (!state) return false
  return Object.keys(state).some((k) => !k.startsWith('$') && !k.startsWith('_'))
}

/**
 * Decorate a single assistant message element deterministically and idempotently.
 */
export function decorateMessageElement(
  el: HTMLElement,
  detail: SessionDetailResponse,
  depth = 0,
): void {
  if (!detail.binding.enabled) return

  // Hard invariant: NEVER touch reasoning / thinking or non-reply blocks
  if (matchesSelector(el, NON_REPLY_SELECTOR) || closestSelector(el, NON_REPLY_SELECTOR)) return

  const rawText = extractCleanMessageText(el)
  if (!rawText || rawText.length < 4) return
  if (isStreamingOrIncomplete(el, rawText)) return

  const config = tavernStore.getSnapshot().bootstrap?.config
  const enableSandbox = config ? config.enableCardHtmlSandbox : true
  const enableFallback = config ? config.enableStatusFallback : true
  const enableRegex = config ? config.enableDisplayRegex : true

  const hasDepthRules =
    enableRegex &&
    detail.activeRegexRules.some(
      (r) => !r.disabled && (typeof r.minDepth === 'number' || typeof r.maxDepth === 'number'),
    )
  const depthKey = hasDepthRules ? String(depth) : depth === 0 ? 'latest' : 'hist'

  const rulesSig = enableRegex
    ? fnv1a(
        detail.activeRegexRules
          .filter((r) => !r.disabled)
          .map(
            (r) =>
              `${r.id}:${r.findRegex}:${r.replaceString}:${(r.placement || []).join(',')}:${r.markdownOnly ? 1 : 0}:${r.promptOnly ? 1 : 0}:${r.minDepth ?? ''}:${r.maxDepth ?? ''}`,
          )
          .join('|'),
      )
    : 'off'

  const sig = [
    detail.sessionId,
    detail.card?.id ?? 'none',
    String(detail.variables?.revision ?? 0),
    enableSandbox ? '1' : '0',
    enableFallback ? '1' : '0',
    enableRegex ? '1' : '0',
    depthKey,
    rulesSig,
    String(rawText.length),
    fnv1a(rawText),
  ].join(':')

  if (el.dataset.tv3Sig === sig) return

  disposeMessageDecoration(el)
  el.dataset.tv3Sig = sig

  // 1. Silent one-shot variable extraction when message carries MVU/ERA/JSONPatch directives
  const hasVarDirectives = VAR_DIRECTIVE_RE.test(rawText)
  if (hasVarDirectives) {
    const varSig = `${detail.sessionId}:${fnv1a(rawText)}`
    if (!extractedVarSigs.has(varSig)) {
      if (extractedVarSigs.size > 400) extractedVarSigs.clear()
      extractedVarSigs.add(varSig)
      void api
        .editSessionVariables(detail.sessionId, {
          mode: 'extract',
          messageText: rawText,
          source: 'message',
        })
        .then((res) => {
          void tavernStore.loadSession(detail.sessionId, true)
          pushVarsToSessionHuds(detail.sessionId, res.variables.state)
        })
        .catch(() => {
          // Non-fatal
        })
    }
  }

  const topSlot = document.createElement('div')
  topSlot.dataset.tv3Trailer = '1'
  topSlot.dataset.tv3Slot = 'top'
  topSlot.className = 'tv3-slot-top'

  const bottomSlot = document.createElement('div')
  bottomSlot.dataset.tv3Trailer = '1'
  bottomSlot.dataset.tv3Slot = 'bottom'
  bottomSlot.className = 'tv3-slot-bottom'

  const disposers: Array<() => void> = []

  const charName = detail.card?.name || '角色'
  const userName = detail.persona?.name || '用户'
  const macros: MacroContext = {
    char: charName,
    user: userName,
    persona: detail.persona?.description || '',
  }

  // 2. Unified ST regex pass (display mode, placement 2, depth-aware)
  const applied =
    enableRegex && detail.activeRegexRules.length > 0
      ? applyRegexRules(rawText, detail.activeRegexRules, {
          placement: 2,
          mode: 'display',
          depth,
          macros,
        })
      : { text: rawText, appliedCount: 0, appliedIds: [], statusBarHtml: null, renderedArtifacts: [], hiddenMatches: [] }

  const claimedArtifactNorms: string[] = []
  let renderedAnyHud = false
  let renderedStatusHud = false

  const renderArtifact = (art: RenderedRegexArtifact): boolean => {
    const targetSlot = art.position === 'top' ? topSlot : bottomSlot
    if ((art.dialect === 'document' || art.dialect === 'fragment') && enableSandbox) {
      // 所有内嵌 HUD 一律可折叠、默认收起（带记忆），避免挡住其他插件内容；
      // 用户展开过一次后，同一会话同一标题的 HUD 记住展开状态。
      const disposeHud = mountHudInline(targetSlot, art.html, {
        title: `${charName} · ${art.ruleName || '界面'}`,
        sessionId: detail.sessionId,
        charName,
        userName,
        initialVars: detail.variables?.state ?? null,
        messageText: rawText,
        collapsible: true,
        defaultOpen: false,
      })
      disposers.push(disposeHud)
      renderedAnyHud = true
      if (/StatusPlaceHolderImpl/i.test(art.matchedText) || /状态栏/i.test(art.ruleName)) {
        renderedStatusHud = true
      }
      return true
    }
    if (art.dialect === 'media') {
      return renderSafeMedia(targetSlot, art.html)
    }
    if (art.dialect === 'details') {
      return renderSafeDetails(targetSlot, art.html)
    }
    return false
  }

  for (const art of applied.renderedArtifacts) {
    if (renderArtifact(art)) {
      claimedArtifactNorms.push(art.matchedText.replace(/\s+/g, ''))
    }
  }

  // Also detect direct fenced ```html / ```<!doctype document emitted in message or DOM code block
  if (!renderedAnyHud && enableSandbox) {
    const directDoc = extractHtmlDocument(rawText) ?? extractHtmlFromCodeBlocks(el)
    if (directDoc) {
      const dialect = detectHtmlDialect(directDoc)
      if (dialect === 'document' || dialect === 'fragment') {
        const disposeHud = mountHudInline(bottomSlot, directDoc, {
          title: `${charName} · 状态栏`,
          sessionId: detail.sessionId,
          charName,
          userName,
          initialVars: detail.variables?.state ?? null,
          messageText: rawText,
          collapsible: true,
          defaultOpen: false,
        })
        disposers.push(disposeHud)
        renderedAnyHud = true
        renderedStatusHud = true
      } else if (dialect === 'media') {
        renderedAnyHud = renderSafeMedia(bottomSlot, directDoc)
      } else if (dialect === 'details') {
        renderedAnyHud = renderSafeDetails(bottomSlot, directDoc)
      }
    }
  }

  // 3. Built-in semantic tag beautification (CoT, recap/theater/summary/details, comments)
  const semantic: SemanticTagExtraction = extractSemanticTags(rawText)

  for (const cot of semantic.cotBlocks) {
    if (!isSpanClaimedByMatches(cot.rawMatch, claimedArtifactNorms)) {
      renderNativeCotCard(topSlot, cot.title, cot.body)
    }
  }

  for (const det of semantic.detailsBlocks) {
    if (!isSpanClaimedByMatches(det.rawMatch, claimedArtifactNorms)) {
      renderNativeDetailsCard(bottomSlot, det.title, det.body)
    }
  }

  for (const cmt of semantic.commentBlocks) {
    if (!isSpanClaimedByMatches(cmt.rawMatch, claimedArtifactNorms)) {
      renderNativeCommentCard(bottomSlot, cmt.title, cmt.body)
    }
  }

  // 4. Interactive <options> / <choices> / <choice> / <SUOT>
  const options = extractInteractiveOptions(rawText)
  const optionsClaimedByHtml = claimedArtifactNorms.some((norm) =>
    /<(?:options|choices|choice|SUOT|行动选项)\b/i.test(norm),
  )
  const renderedOptions = options.length > 0 && !optionsClaimedByHtml
  if (renderedOptions) {
    renderInteractiveOptions(bottomSlot, options, detail.sessionId)
  }

  // 5. Latest-turn auto StatusBar HUD when card provides <StatusPlaceHolderImpl/> script & live variables exist
  if (
    depth === 0 &&
    enableSandbox &&
    !renderedStatusHud &&
    !/StatusPlaceHolderImpl/i.test(rawText) &&
    hasNonMetaVariables(detail.variables?.state)
  ) {
    const statusRules = detail.activeRegexRules.filter(
      (r) =>
        !r.disabled &&
        !r.promptOnly &&
        /StatusPlaceHolderImpl/i.test(r.findRegex) &&
        detectHtmlDialect(r.replaceString) !== 'text',
    )
    if (statusRules.length > 0) {
      const synth = applyRegexRules('<StatusPlaceHolderImpl/>', statusRules, {
        placement: 2,
        mode: 'display',
        depth: 0,
        macros,
      })
      for (const art of synth.renderedArtifacts) {
        if (art.dialect === 'document' || art.dialect === 'fragment') {
          const disposeHud = mountHudInline(bottomSlot, art.html, {
            title: `${charName} · ${art.ruleName || '状态栏'}`,
            sessionId: detail.sessionId,
            charName,
            userName,
            initialVars: detail.variables?.state ?? null,
            messageText: rawText,
            collapsible: true,
            defaultOpen: false,
          })
          disposers.push(disposeHud)
          renderedAnyHud = true
          renderedStatusHud = true
        }
      }
    }
  }

  // 6. Native fallback status card (when card has no HTML status skin)
  let renderedFallback = false
  if (!renderedStatusHud && enableFallback) {
    const hasStatusHint =
      /<(?:Status_block|状况|StatusBar|status)\b/i.test(rawText) ||
      /[⏰🕒📍🗺️👤❤️💖💰🎒⚡🔥🌤️📅]\s*[^:：\n]{1,20}[:：]/.test(rawText) ||
      /(?:【|\[)(?:角色状态|状态栏|当前状态)(?:】|\])/.test(rawText) ||
      hasVarDirectives

    if (hasStatusHint) {
      const fallback = parseStatusFallback(rawText, detail.variables?.state ?? null)
      if (fallback && fallback.fields.length > 0) {
        renderFallbackStatusCard(bottomSlot, fallback)
        renderedFallback = true
      }
    }
  }

  // 7. Non-destructive multi-node DOM span folding + plain-text regex pass
  const foldTargets: string[] = [
    ...applied.renderedArtifacts.map((a) => a.matchedText),
    ...applied.hiddenMatches.map((m) => m.matchedText),
    ...semantic.cotBlocks.map((b) => b.rawMatch),
    ...semantic.detailsBlocks.map((b) => b.rawMatch),
    ...semantic.commentBlocks.map((b) => b.rawMatch),
    ...semantic.silentDirectiveBlocks,
  ]
  const stripTagTokens: string[] = [...semantic.wrapperTags]

  const hasSemanticBlocks =
    foldTargets.length > 0 ||
    stripTagTokens.length > 0 ||
    hasVarDirectives ||
    renderedAnyHud ||
    renderedOptions ||
    renderedFallback

  const textPass = runTextDisplayPass(
    el,
    enableRegex ? detail.activeRegexRules : [],
    macros,
    hasSemanticBlocks,
    { foldTargets, stripTagTokens },
  )
  disposers.push(textPass.dispose)

  if (textPass.foldedCount > 0) {
    renderFoldTogglePill(bottomSlot, el, textPass.foldedCount, textPass.setShowRaw)
  }

  const hasTop = topSlot.childElementCount > 0
  const hasBottom = bottomSlot.childElementCount > 0
  if (hasTop) {
    el.insertBefore(topSlot, el.firstChild)
  }
  if (hasBottom) {
    el.appendChild(bottomSlot)
  }

  decoratedElements.add(el)
  elementDisposers.set(el, () => {
    for (const fn of disposers) fn()
    if (hasTop) topSlot.remove()
    if (hasBottom) bottomSlot.remove()
  })
}
