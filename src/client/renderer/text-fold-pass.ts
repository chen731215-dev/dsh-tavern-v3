/**
 * Safe non-destructive DOM Text-node display regex pass & multi-node directive folding.
 */

import type { MacroContext } from '../../core/macro-engine'
import { applyRegexRules } from '../../core/regex-engine'
import type { RegexRule } from '../../core/types'
import {
  ELEMENT_NODE,
  TEXT_NODE,
  REASONING_SELECTOR,
  hasClassToken,
  hasProtectedDescendant,
  inspectDshCodeBlock,
  isHtmlHudCodeBlock,
  isOwnOverlayElement,
  isPlainTextDisplayRule,
  isPureRawDirectiveBlock,
  isPureRawDirectiveText,
  isReasoningElement,
  matchesSelector,
  trackedTextOriginals,
  type TrackedTextRecord,
} from './dom-utils'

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

export interface TextDisplayPassOptions {
  /** Whole semantic/regex block strings to fold cleanly from DOM */
  foldTargets?: string[]
  /** Outer wrapper tag tokens (`<game>`, `</game>`, etc.) to strip without adding fold pill counts */
  stripTagTokens?: string[]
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

export function runTextDisplayPass(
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

export function renderFoldTogglePill(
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
