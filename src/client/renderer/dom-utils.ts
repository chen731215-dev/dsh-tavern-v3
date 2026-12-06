/**
 * Leaf DOM inspection & predicate helpers for the per-message display pipeline.
 * Pure client DOM + core types only (no host/storage imports, no sibling circular deps).
 */

import { detectHtmlDialect, extractHtmlDocument } from '../../core/regex-engine'
import type { RegexRule } from '../../core/types'

export const ELEMENT_NODE = 1
export const TEXT_NODE = 3

export const REASONING_SELECTOR = '[data-variant="think"], [data-chat-group-part="reasoning"]'
export const NON_REPLY_SELECTOR = [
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

const PROTECTED_DESCENDANT_SELECTOR =
  '[data-variant="think"], [data-chat-group-part="reasoning"], [data-tv3-trailer="1"], .tv3-hud-host'

export interface TrackedTextRecord {
  original: string
  applied: string
}

export const trackedTextOriginals = new WeakMap<Text, TrackedTextRecord>()

export function fnv1a(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

export function matchesSelector(el: Element, selector: string): boolean {
  return typeof el.matches === 'function' ? el.matches(selector) : false
}

export function closestSelector(el: Element, selector: string): Element | null {
  return typeof el.closest === 'function' ? el.closest(selector) : null
}

export function isReasoningElement(el: Element): boolean {
  return matchesSelector(el, REASONING_SELECTOR) || Boolean(closestSelector(el, REASONING_SELECTOR))
}

function hasActiveStreamingAttr(node: Element | null): boolean {
  if (!node || typeof node.getAttribute !== 'function') return false
  const val = node.getAttribute('data-streaming')
  return val !== null && val.trim().toLowerCase() !== 'false'
}

export function getElementClassText(el: Element): string {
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

export function isOwnOverlayElement(el: HTMLElement): boolean {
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

export function isInlineCodeElement(el: HTMLElement): boolean {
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
export function extractCleanMessageText(root: HTMLElement): string {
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

export function isPlainTextDisplayRule(r: RegexRule): boolean {
  if (!r || r.disabled) return false
  if (!r.findRegex || !String(r.findRegex).trim()) return false
  if (r.promptOnly && !r.markdownOnly) return false
  if (Array.isArray(r.placement) && r.placement.length > 0 && !r.placement.includes(2)) return false
  const rep = String(r.replaceString ?? '')
  return rep === '__UNICODE_UNESCAPE__' || (rep.trim().length > 0 && detectHtmlDialect(rep) === 'text')
}

export function hasClassToken(el: Element, token: string): boolean {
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

export function isHtmlHudCodeBlock(code: string, lang: string): boolean {
  const trimmed = code.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  if (!trimmed) return false
  if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed)) return true
  if (lang === 'html') {
    const dialect = detectHtmlDialect(trimmed)
    if (dialect === 'document' || dialect === 'fragment') return true
  }
  return false
}

export function extractHtmlFromCodeBlocks(root: HTMLElement): string | null {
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

export function isPureRawDirectiveText(rawText: string): boolean {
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

export function isPureRawDirectiveBlock(blockEl: HTMLElement, rawText?: string): boolean {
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

export function hasProtectedDescendant(el: HTMLElement): boolean {
  return typeof el.querySelector === 'function' && Boolean(el.querySelector(PROTECTED_DESCENDANT_SELECTOR))
}
