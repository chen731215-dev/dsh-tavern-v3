/**
 * Card Compatibility Shim for Sandboxed HTML HUD Iframes.
 *
 * Pure document builder that injects an early compatibility runtime into
 * SillyTavern / TavernHelper / MVU / ERA card status bar HTML without breaking
 * `<!doctype html>` or corrupting inline `<script>` / `<!-- -->` blocks.
 */

import { toMvuCompatPayload } from '../../core/var-engine'

import { SHIM_LODASH_JQUERY } from './shim/lodash-jquery'
import { SHIM_ST_MVU_API } from './shim/st-mvu-api'
import { SHIM_EVENT_BUS, SHIM_STORAGE_SETUP } from './shim/storage-and-events'
import { SHIM_VIEWPORT_AND_HEIGHT } from './shim/viewport-and-height'

export interface CardSandboxOptions {
  uid: string
  charName: string
  userName: string
  sessionId: string
  initialVars?: Record<string, unknown> | null
  kvSeed?: Record<string, string>
  messageText?: string
  /** Whether `<audio>` autoplay is permitted (true for latest message, false for historical messages). */
  allowAutoplay?: boolean
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * Find the safe character index right after `<head...>` (or `<html...>` / `<!doctype...>`)
 * while skipping `<!-- ... -->` comments and `<script>` / `<style>` contents.
 */
function findSafeHeadInsertOffset(html: string): number {
  const len = html.length
  let i = 0
  let afterDoctype = -1
  let afterHtml = -1

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt < 0) break

    // Skip HTML comments <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      if (end < 0) break
      i = end + 3
      continue
    }

    // Parse tag end respecting quoted attributes
    let j = lt + 1
    let quote = ''
    while (j < len) {
      const ch = html[j]!
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      j++
    }
    if (j >= len) break

    const tagContent = html.slice(lt + 1, j).trim()
    const tagLower = tagContent.toLowerCase()
    const nextPos = j + 1

    // Skip raw text containers <script> and <style>
    if (/^script(?:\s|$|\/)/.test(tagLower)) {
      const closeIdx = html.toLowerCase().indexOf('</script', nextPos)
      if (closeIdx < 0) break
      const closeEnd = html.indexOf('>', closeIdx + 8)
      i = closeEnd < 0 ? len : closeEnd + 1
      continue
    }
    if (/^style(?:\s|$|\/)/.test(tagLower)) {
      const closeIdx = html.toLowerCase().indexOf('</style', nextPos)
      if (closeIdx < 0) break
      const closeEnd = html.indexOf('>', closeIdx + 7)
      i = closeEnd < 0 ? len : closeEnd + 1
      continue
    }

    if (/^!doctype\b/.test(tagLower) && afterDoctype < 0) {
      afterDoctype = nextPos
    } else if (/^html(?:\s|$)/.test(tagLower) && afterHtml < 0) {
      afterHtml = nextPos
    } else if (/^head(?:\s|$)/.test(tagLower)) {
      return nextPos
    } else if (/^body(?:\s|$)/.test(tagLower)) {
      return lt
    }

    i = nextPos
  }

  if (afterHtml >= 0) return afterHtml
  if (afterDoctype >= 0) return afterDoctype
  return 0
}

function normalizeToDocument(rawHtml: string): string {
  const trimmed = String(rawHtml || '').trim()
  if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed)) {
    return trimmed
  }
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<style>',
    'html,body{margin:0;padding:0;background:transparent;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;}',
    '</style>',
    '</head>',
    '<body>',
    trimmed,
    '</body>',
    '</html>',
  ].join('')
}

function buildShimScript(opts: CardSandboxOptions): string {
  const mvuInit = toMvuCompatPayload(opts.initialVars ?? {})
  const boot = {
    uid: opts.uid,
    charName: opts.charName || '角色',
    userName: opts.userName || '用户',
    sessionId: opts.sessionId || '',
    statData: mvuInit.stat_data,
    kvSeed: opts.kvSeed ?? {},
    messageText: (opts.messageText || '').slice(0, 20000),
    allowAutoplay: opts.allowAutoplay !== false,
  }

  return `<script>(function(){
"use strict";
if (window.__tv3CompatOn) return;
window.__tv3CompatOn = 1;
var BOOT = ${safeJsonForScript(boot)};
var REAL_PARENT = window.parent;
${SHIM_STORAGE_SETUP}
${SHIM_LODASH_JQUERY}
${SHIM_EVENT_BUS}
${SHIM_ST_MVU_API}
${SHIM_VIEWPORT_AND_HEIGHT}
})();</script>`
}

export interface ConvergentHeightState {
  isFloat: boolean
  curHeight: number
  lastSmallDelta: number
  steadyHits: number
  locked: boolean
  /** When the small-delta lock engaged; auto-expires so slow legitimate growth is not stuck. */
  lockedAt?: number
  /** Host-side transform scale applied when the card is wider than the iframe. */
  scale?: number
  frame: { style: { height: string; marginBottom?: string } }
}

/**
 * Convergent height update with (1, 40] repeating-delta lock (permanently fixes issue #18).
 * The lock auto-expires after 1.5 s: viewport feedback loops repeat within milliseconds,
 * while slow mobile WebViews grow content in small steps over seconds — those must not
 * be locked out (HUD "only a small segment" bug on phones).
 */
export function applyConvergentHeight(rec: ConvergentHeightState, rawH: number): void {
  if (rec.isFloat) return
  if (!Number.isFinite(rawH) || rawH <= 0) return
  const want = Math.max(48, Math.min(Math.ceil(rawH), 4000))
  const cur = rec.curHeight
  const delta = want - cur

  const applyHeight = (h: number): void => {
    rec.curHeight = h
    rec.frame.style.height = `${h}px`
    // When the frame is transform-scaled to fit a narrow iframe, its layout box
    // is still the natural height; collapse it to the visual height so the
    // surrounding card doesn't reserve empty space.
    const k = rec.scale
    if (typeof k === 'number' && k > 0 && k < 1) {
      rec.frame.style.marginBottom = `-${Math.round(h * (1 - k))}px`
    } else if (rec.frame.style.marginBottom) {
      rec.frame.style.marginBottom = ''
    }
  }

  if (Math.abs(delta) <= 1) return

  // Always allow shrinking and large structural jumps (> 40px), unlocking steady state
  if (delta < 0 || delta > 40) {
    rec.locked = false
    rec.steadyHits = 0
    rec.lastSmallDelta = 0
    applyHeight(want)
    return
  }

  // Small positive delta in (1, 40]: detect repeating scrollbar/padding offset feedback loop
  if (rec.locked) {
    if (typeof rec.lockedAt === 'number' && Date.now() - rec.lockedAt > 1500) {
      rec.locked = false
      rec.steadyHits = 0
      rec.lastSmallDelta = 0
    } else {
      return
    }
  }
  if (rec.lastSmallDelta > 0 && Math.abs(delta - rec.lastSmallDelta) <= 1) {
    rec.steadyHits += 1
    if (rec.steadyHits >= 2) {
      rec.locked = true
      rec.lockedAt = Date.now()
      return
    }
  } else {
    rec.lastSmallDelta = delta
    rec.steadyHits = 1
  }

  applyHeight(want)
}

/**
 * Build a complete, safe `srcdoc` HTML string with the SillyTavern/MVU/ERA compatibility shim injected.
 */
export function buildCardSandboxDocument(rawHtml: string, opts: CardSandboxOptions): string {
  const doc = normalizeToDocument(rawHtml)
  if (doc.includes('__tv3CompatOn')) return doc
  const shim = buildShimScript(opts)
  const idx = findSafeHeadInsertOffset(doc)
  return doc.slice(0, idx) + shim + doc.slice(idx)
}

