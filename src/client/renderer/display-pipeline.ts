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
 *  - Non-destructive raw directive folding via `data-tv3-folded="1"` + collapsible trailer toggle pill.
 *  - Routes HTML dialects safely: document/fragment -> sandbox HUD, media -> safe DOM,
 *    details -> native collapsible, options -> native buttons, fallback -> native status card.
 *  - All host DOM nodes are constructed strictly with createElement + textContent.
 */

import type { SessionDetailResponse } from '../../core/api-contract'
import type { MacroContext } from '../../core/macro-engine'
import type { ParsedStatusFallback, RegexRule } from '../../core/types'
import {
  applyRegexRules,
  detectHtmlDialect,
  extractHtmlDocument,
  parseSafeMediaElements,
} from '../../core/regex-engine'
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
  /<(?:VariableInsert|VariableEdit|VariableDelete|initvar|JSONPatch)\b|_\.(?:set|add)\s*\(/i

const UNCLOSED_TAG_RE =
  /<(?:UpdateVariable|VariableInsert|VariableEdit|VariableDelete|initvar|JSONPatch|Status_block|状况|StatusBar|options|choices|details)\b[^>]*$/i

const RAW_DIRECTIVE_BLOCK_RE = new RegExp(
  [
    '<UpdateVariable\\b[^>]*>[\\s\\S]*?<\\/UpdateVariable>',
    '<VariableInsert\\b[^>]*>[\\s\\S]*?<\\/VariableInsert>',
    '<VariableEdit\\b[^>]*>[\\s\\S]*?<\\/VariableEdit>',
    '<VariableDelete\\b[^>]*>[\\s\\S]*?<\\/VariableDelete>',
    '<initvar\\b[^>]*>[\\s\\S]*?<\\/initvar>',
    '<JSONPatch\\b[^>]*>[\\s\\S]*?<\\/JSONPatch>',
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
  // Check self & ancestors for boolean [data-streaming] (unless "false") and CSS-module *_running class
  let cur: HTMLElement | null = el
  while (cur) {
    if (hasActiveStreamingAttr(cur)) return true
    const cls = getElementClassText(cur)
    if (cls && RUNNING_CLASS_RE.test(cls)) return true
    cur = cur.parentElement
  }
  // Check descendants for active [data-streaming] (not "false")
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
  // Unclosed ```html fence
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
    el.classList?.contains('tv3-fold-pill')
  ) {
    return true
  }
  return false
}

/**
 * Extract original message text excluding any injected `.tv3-*` trailers,
 * `[data-variant="think"]`, and `[data-chat-group-part="reasoning"]` blocks.
 * Reads recorded original text for any Text nodes modified by `applyTextDisplayPass`
 * so `data-tv3-sig` stays 100% idempotent.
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
    for (let i = 0; i < el.childNodes.length; i++) {
      walk(el.childNodes[i]!)
    }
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
  return rep === '__UNICODE_UNESCAPE__' || detectHtmlDialect(rep) === 'text'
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
    // If one child already contains both banner and content, let recursion match that tighter wrapper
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

  // 1. Scan DSH FenceCodeBlock containers (.md-code-block and [data-code-block-content])
  const dshBlocks = root.querySelectorAll<HTMLElement>('.md-code-block, [data-code-block-content]')
  for (let i = 0; i < dshBlocks.length; i++) {
    const node = dshBlocks[i]!
    if (skipNode(node)) continue

    let target: HTMLElement = node
    if (!hasClassToken(node, 'md-code-block')) {
      const parentMd = closestSelector(node, '.md-code-block')
      if (parentMd && root.contains(parentMd)) continue
      // Check if an ancestor within root is a banner+content wrapper so we read its banner language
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

  // 2. Scan bare <pre> blocks not already inspected inside DSH code blocks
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

  // Markdown-rendered bare <pre> containing a fenced ```html status document or directive
  if (blockEl.tagName.toUpperCase() === 'PRE') {
    const lang = getPreElementLang(blockEl)
    if (isHtmlHudCodeBlock(trimmed, lang) || extractHtmlDocument(trimmed)) return true
  }

  return isPureRawDirectiveText(trimmed)
}

function hasProtectedDescendant(el: HTMLElement): boolean {
  return typeof el.querySelector === 'function' && Boolean(el.querySelector(PROTECTED_DESCENDANT_SELECTOR))
}

function runTextDisplayPass(
  root: HTMLElement,
  rules: RegexRule[],
  macros: MacroContext,
  foldTags: boolean,
): { foldedCount: number; dispose: () => void } {
  if (!root || isReasoningElement(root)) {
    return { foldedCount: 0, dispose: () => {} }
  }

  const textRules = Array.isArray(rules) ? rules.filter(isPlainTextDisplayRule) : []
  const originals = new Map<Text, string>()
  const appliedRecords = new Map<Text, TrackedTextRecord>()
  const foldedBlocks: HTMLElement[] = []

  // 1. Non-destructive raw directive folding FIRST (bottom-up O(N) post-order, dataset-only, zero classList mutation)
  if (foldTags) {
    const foldElement = (el: HTMLElement) => {
      el.dataset.tv3Folded = '1'
      foldedBlocks.push(el)
    }

    const walkFold = (el: HTMLElement): { folded: boolean; hasProtected: boolean } => {
      if (matchesSelector(el, REASONING_SELECTOR) || isOwnOverlayElement(el)) {
        return { folded: false, hasProtected: true }
      }

      // Atomic DSH FenceCodeBlock (.md-code-block / banner+content wrapper / [data-code-block-content])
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

      // Atomic leaf block tags (<pre>, <p>, <blockquote>): check & fold directly without descending
      if (ATOMIC_FOLD_TAGS.has(tag)) {
        if (!hasProtectedDescendant(el) && isPureRawDirectiveBlock(el)) {
          foldElement(el)
          return { folded: true, hasProtected: false }
        }
        return { folded: false, hasProtected: false }
      }

      // Generic container (e.g. <div>): post-order recursion into children first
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
  }

  // 2. Safe pure-text regex pass on descendant Text nodes (skips folded subtrees, code blocks & reasoning)
  if (textRules.length > 0) {
    const walkText = (node: Node) => {
      if (node.nodeType === TEXT_NODE) {
        const textNode = node as Text
        const current = textNode.nodeValue ?? ''
        const prevTracked = trackedTextOriginals.get(textNode)
        const original =
          originals.get(textNode) ??
          (prevTracked && prevTracked.applied === current ? prevTracked.original : current)
        if (!original) return
        if (!originals.has(textNode)) originals.set(textNode, original)

        const res = applyRegexRules(original, textRules, {
          placement: 2,
          mode: 'display',
          macros,
        })
        if (res.appliedCount > 0 && res.text !== original) {
          const rec: TrackedTextRecord = { original, applied: res.text }
          appliedRecords.set(textNode, rec)
          trackedTextOriginals.set(textNode, rec)
          textNode.nodeValue = res.text
        }
        return
      }
      if (node.nodeType !== ELEMENT_NODE) return
      const el = node as HTMLElement
      if (SKIP_TEXT_TAGS.has(el.tagName.toUpperCase())) return
      if (el.dataset?.tv3Folded === '1' || el.getAttribute?.('data-tv3-folded') === '1') return
      if (
        hasClassToken(el, 'md-code-block') ||
        matchesSelector(el, '[data-code-block-banner], [data-code-block-content]')
      ) {
        return
      }
      if (matchesSelector(el, REASONING_SELECTOR)) return
      if (isOwnOverlayElement(el)) return
      for (let i = 0; i < el.childNodes.length; i++) {
        walkText(el.childNodes[i]!)
      }
    }

    for (let i = 0; i < root.childNodes.length; i++) {
      walkText(root.childNodes[i]!)
    }
  }

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const [textNode, rec] of appliedRecords.entries()) {
      if (textNode.nodeValue === rec.applied) {
        textNode.nodeValue = rec.original
      }
      if (trackedTextOriginals.get(textNode) === rec) {
        trackedTextOriginals.delete(textNode)
      }
    }
    appliedRecords.clear()
    originals.clear()

    for (const block of foldedBlocks) {
      delete block.dataset.tv3Folded
    }
    foldedBlocks.length = 0
    delete root.dataset.tv3ShowRaw
  }

  return { foldedCount: foldedBlocks.length, dispose }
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
): () => void {
  return runTextDisplayPass(root, rules, macros, foldTags).dispose
}

function renderFoldTogglePill(container: HTMLElement, root: HTMLElement, foldedCount: number): void {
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
    if (root.dataset.tv3ShowRaw === '1') {
      delete root.dataset.tv3ShowRaw
    } else {
      root.dataset.tv3ShowRaw = '1'
    }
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

function renderSafeDetails(container: HTMLElement, html: string): boolean {
  const summaryMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(html)
  const summaryText = (summaryMatch?.[1] || '展开详情').replace(/<[^>]+>/g, '').trim() || '展开详情'
  const bodyText = html
    .replace(/<details\b[^>]*>/gi, '')
    .replace(/<\/details>/gi, '')
    .replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  if (!bodyText) return false
  const details = document.createElement('details')
  details.className = 'tv3-details-native'
  const summary = document.createElement('summary')
  summary.textContent = summaryText
  const body = document.createElement('div')
  body.className = 'tv3-details-body'
  body.textContent = bodyText
  details.appendChild(summary)
  details.appendChild(body)
  container.appendChild(details)
  return true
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
      const ok = tavernStore.deliverTextToComposer(opt, sessionId)
      if (ok) {
        tavernStore.toast('已将选项填入输入框', 'ok')
      }
    })
    box.appendChild(btn)
  }

  container.appendChild(box)
}

/**
 * Decorate a single assistant message element deterministically and idempotently.
 */
export function decorateMessageElement(el: HTMLElement, detail: SessionDetailResponse): void {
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

  const rulesSig = enableRegex
    ? fnv1a(
        detail.activeRegexRules
          .filter((r) => !r.disabled)
          .map(
            (r) =>
              `${r.id}:${r.findRegex}:${r.replaceString}:${(r.placement || []).join(',')}:${r.markdownOnly ? 1 : 0}:${r.promptOnly ? 1 : 0}`,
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
    rulesSig,
    String(rawText.length),
    fnv1a(rawText),
  ].join(':')

  if (el.dataset.tv3Sig === sig) return

  // Clean previous decoration (restores text nodes, removes folded attrs & old trailer)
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

  const trailer = document.createElement('div')
  trailer.dataset.tv3Trailer = '1'
  const disposers: Array<() => void> = []

  const charName = detail.card?.name || '角色'
  const userName = detail.persona?.name || '用户'
  const macros: MacroContext = {
    char: charName,
    user: userName,
    persona: detail.persona?.description || '',
  }

  // 2. Unified regex pass (display mode, placement 2)
  let renderedHud = false
  let candidateHtml: string | null = null

  if (enableRegex && detail.activeRegexRules.length > 0) {
    const applied = applyRegexRules(rawText, detail.activeRegexRules, {
      placement: 2,
      mode: 'display',
      macros,
    })
    if (applied.statusBarHtml) {
      candidateHtml = applied.statusBarHtml
    } else if (applied.appliedCount > 0) {
      const dialect = detectHtmlDialect(applied.text)
      if (dialect !== 'text') {
        candidateHtml = applied.text
      }
    }
  }

  // Also detect direct fenced ```html document emitted in message
  if (!candidateHtml) {
    const directDoc = extractHtmlDocument(rawText)
    if (directDoc) candidateHtml = directDoc
  }

  // Also scan rendered DSH FenceCodeBlock (.md-code-block / [data-code-block-content]) & bare <pre> blocks
  if (!candidateHtml) {
    const blockHtml = extractHtmlFromCodeBlocks(el)
    if (blockHtml) candidateHtml = blockHtml
  }

  if (candidateHtml) {
    const dialect = detectHtmlDialect(candidateHtml)
    if ((dialect === 'document' || dialect === 'fragment') && enableSandbox) {
      const disposeHud = mountHudInline(trailer, candidateHtml, {
        title: `${charName} · 状态栏`,
        sessionId: detail.sessionId,
        charName,
        userName,
        initialVars: detail.variables?.state ?? null,
        messageText: rawText,
      })
      disposers.push(disposeHud)
      renderedHud = true
    } else if (dialect === 'media') {
      renderedHud = renderSafeMedia(trailer, candidateHtml)
    } else if (dialect === 'details') {
      renderedHud = renderSafeDetails(trailer, candidateHtml)
    }
  }

  // 3. Interactive <options> / <choices>
  const options = extractInteractiveOptions(rawText)
  const renderedOptions = options.length > 0
  if (renderedOptions) {
    renderInteractiveOptions(trailer, options, detail.sessionId)
  }

  // 4. Native fallback status card (when card has no HTML skin)
  let renderedFallback = false
  if (!renderedHud && enableFallback) {
    const hasStatusHint =
      /<(?:Status_block|状况|StatusBar|status)\b/i.test(rawText) ||
      /[⏰🕒📍🗺️👤❤️💖💰🎒⚡🔥🌤️📅]\s*[^:：\n]{1,20}[:：]/.test(rawText) ||
      /(?:【|\[)(?:角色状态|状态栏|当前状态)(?:】|\])/.test(rawText) ||
      hasVarDirectives

    if (hasStatusHint) {
      const fallback = parseStatusFallback(rawText, detail.variables?.state ?? null)
      if (fallback && fallback.fields.length > 0) {
        renderFallbackStatusCard(trailer, fallback)
        renderedFallback = true
      }
    }
  }

  // 5. Safe non-destructive pure-text display regex pass + raw directive folding
  const shouldFold = hasVarDirectives || renderedHud || renderedOptions || renderedFallback
  const textPass = runTextDisplayPass(
    el,
    enableRegex ? detail.activeRegexRules : [],
    macros,
    shouldFold,
  )
  disposers.push(textPass.dispose)

  if (textPass.foldedCount > 0) {
    renderFoldTogglePill(trailer, el, textPass.foldedCount)
  }

  const hasTrailer = trailer.childElementCount > 0
  if (hasTrailer) {
    el.appendChild(trailer)
  }

  decoratedElements.add(el)
  elementDisposers.set(el, () => {
    for (const fn of disposers) fn()
    if (hasTrailer) trailer.remove()
  })
}
