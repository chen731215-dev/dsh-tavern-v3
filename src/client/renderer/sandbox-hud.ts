/**
 * Secure Sandboxed HUD Manager (inline & floating).
 *
 * Hard security & stability invariants:
 *  - Iframe sandbox is strictly `allow-scripts allow-forms` (opaque origin).
 *  - Every postMessage verifies `e.source === record.frame.contentWindow`.
 *  - Convergent offset-delta height lock prevents endless 1..40px resize oscillation.
 *  - All host chrome is constructed strictly with createElement + textContent.
 */

import { toMvuCompatPayload } from '../../core/var-engine'
import { api } from '../api'
import { tavernStore } from '../store'
import { applyConvergentHeight, buildCardSandboxDocument } from './card-compat-shim'

export interface HudMountOptions {
  title?: string
  sessionId: string
  charName: string
  userName: string
  initialVars?: Record<string, unknown> | null
  messageText?: string
  collapsible?: boolean
  defaultOpen?: boolean
}

interface HudRecord {
  uid: string
  sessionId: string
  frame: HTMLIFrameElement
  curHeight: number
  naturalWidth: number
  lastSmallDelta: number
  steadyHits: number
  locked: boolean
  isFloat: boolean
  /** Host-side transform scale when the card's natural width exceeds the iframe. */
  scale?: number
  dispose: () => void
}

const registry = new Map<string, HudRecord>()
const wrapperRecords = new WeakMap<Element, HudRecord>()
let resizeObserver: ResizeObserver | null = null
let uidSeq = 0
let bridgeInstalled = false

function kvStorageKey(sessionId: string): string {
  return `tv3.cardkv.${sessionId || 'global'}`
}

function readKvSeed(sessionId: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(kvStorageKey(sessionId))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v
      }
      return out
    }
  } catch {
    // Ignore storage access errors
  }
  return {}
}

function writeKvAction(sessionId: string, action: string, key?: string, value?: string): void {
  try {
    const storageKey = kvStorageKey(sessionId)
    if (action === 'clear') {
      window.localStorage.removeItem(storageKey)
      return
    }
    const cur = readKvSeed(sessionId)
    if (action === 'remove' && typeof key === 'string') {
      delete cur[key]
    } else if (action === 'set' && typeof key === 'string' && typeof value === 'string') {
      // Bound per-session card KV store cleanly
      const keys = Object.keys(cur)
      if (keys.length >= 120 && !(key in cur)) return
      cur[key] = value.slice(0, 8192)
    }
    window.localStorage.setItem(storageKey, JSON.stringify(cur))
  } catch {
    // Ignore quota/security failures
  }
}

function pushVarsToFrame(rec: HudRecord, state: Record<string, unknown>): void {
  try {
    rec.frame.contentWindow?.postMessage(
      {
        __tvHudHost: rec.uid,
        op: 'vars',
        vars: toMvuCompatPayload(state),
      },
      '*',
    )
  } catch {
    // Ignore detached iframe
  }
}

/**
 * Broadcast updated session variables to all mounted HUD iframes for a session.
 */
export function pushVarsToSessionHuds(sessionId: string, state: Record<string, unknown>): void {
  for (const rec of registry.values()) {
    if (rec.sessionId === sessionId) {
      pushVarsToFrame(rec, state)
    }
  }
}

export { applyConvergentHeight }

export interface HudScaleLayout {
  scaled: boolean
  scale?: number
  widthCss: string
  transformCss: string
  marginBottomCss: string
}

/**
 * Pure helper computing host-side transform scaling when an embedded card's
 * natural layout width exceeds the available wrapper width.
 */
export function computeHudScaleLayout(
  naturalWidth: number,
  availWidth: number,
  curHeight: number,
): HudScaleLayout {
  if (
    Number.isFinite(naturalWidth) &&
    Number.isFinite(availWidth) &&
    naturalWidth > 0 &&
    availWidth > 0 &&
    naturalWidth > availWidth + 2
  ) {
    const k = availWidth / naturalWidth
    const safeH = Number.isFinite(curHeight) && curHeight > 0 ? curHeight : 0
    return {
      scaled: true,
      scale: k,
      widthCss: `${Math.ceil(naturalWidth)}px`,
      transformCss: `scale(${k})`,
      marginBottomCss: `-${Math.round(safeH * (1 - k))}px`,
    }
  }
  return {
    scaled: false,
    widthCss: '100%',
    transformCss: '',
    marginBottomCss: '',
  }
}

/**
 * Synchronize iframe width, transform scale, and visual bottom-margin collapse
 * using the latest `naturalWidth` and `curHeight`.
 */
function syncHudLayout(rec: HudRecord): void {
  if (rec.isFloat) return
  const frame = rec.frame
  if (frame.hidden || frame.style.display === 'none') return
  const avail = frame.parentElement?.clientWidth || frame.clientWidth
  if (!avail) return
  const layout = computeHudScaleLayout(rec.naturalWidth, avail, rec.curHeight)
  if (layout.scaled) {
    rec.scale = layout.scale
    frame.style.width = layout.widthCss
    frame.style.transformOrigin = 'top left'
    frame.style.transform = layout.transformCss
    frame.style.marginBottom = layout.marginBottomCss
  } else if (rec.scale) {
    rec.scale = undefined
    frame.style.width = layout.widthCss
    frame.style.transform = layout.transformCss
    frame.style.marginBottom = layout.marginBottomCss
  }
}

function getSharedResizeObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') return null
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const rec = wrapperRecords.get(entry.target)
        if (rec) syncHudLayout(rec)
      }
    })
  }
  return resizeObserver
}

function onWindowMessage(e: MessageEvent): void {
  const data = e.data as Record<string, unknown> | null
  if (!data || typeof data !== 'object') return
  const uid = typeof data.__tvHud === 'string' ? data.__tvHud : ''
  if (!uid) return

  const rec = registry.get(uid)
  if (!rec) return

  // Hard security invariant: verify message source matches exact iframe contentWindow
  if (!rec.frame.contentWindow || e.source !== rec.frame.contentWindow) return

  const op = String(data.op || '')
  if (op === 'ready') {
    const detail = tavernStore.getSnapshot().sessions.get(rec.sessionId)
    if (detail?.variables?.state) {
      pushVarsToFrame(rec, detail.variables.state)
    }
    return
  }

  if (op === 'height') {
    const rawW = Number(data.w)
    if (Number.isFinite(rawW) && rawW > 0) {
      rec.naturalWidth = rawW
    }
    applyConvergentHeight(rec, Number(data.h))
    syncHudLayout(rec)
    return
  }

  if (op === 'kv') {
    writeKvAction(
      rec.sessionId,
      String(data.action || ''),
      typeof data.key === 'string' ? data.key : undefined,
      typeof data.value === 'string' ? data.value : undefined,
    )
    return
  }

  if (op === 'send') {
    const text = typeof data.text === 'string' ? data.text.trim() : ''
    if (text) {
      // 卡内指令（sendMessageAsUser / triggerSlash）语义是「发送」，直接推进剧情；
      // 宿主不支持 submit 时退回填入输入框。
      const result = tavernStore.deliverTextAndSend(text, rec.sessionId)
      tavernStore.toast(
        result === 'sent'
          ? '已发送角色卡指令'
          : result === 'filled'
            ? '已将角色卡指令填入输入框，请点发送'
            : '未能写入输入框，请手动输入',
        result === 'failed' ? 'err' : result === 'sent' ? 'ok' : 'info',
      )
    }
    return
  }

  if (op === 'varWrite' && rec.sessionId) {
    const mode = data.mode === 'merge' ? 'merge' : 'replace'
    const patch =
      data.patch && typeof data.patch === 'object' && !Array.isArray(data.patch)
        ? (data.patch as Record<string, unknown>)
        : undefined
    const state =
      data.state && typeof data.state === 'object' && !Array.isArray(data.state)
        ? (data.state as Record<string, unknown>)
        : undefined

    void api
      .editSessionVariables(rec.sessionId, {
        mode,
        patch,
        state,
        source: 'card-write',
      })
      .then((res) => {
        void tavernStore.loadSession(rec.sessionId, true)
        pushVarsToSessionHuds(rec.sessionId, res.variables.state)
      })
      .catch(() => {
        // Ignore background write error
      })
  }
}

function ensureBridgeInstalled(): void {
  if (bridgeInstalled || typeof window === 'undefined') return
  window.addEventListener('message', onWindowMessage)
  bridgeInstalled = true
}

export function disposeAllHuds(): void {
  for (const rec of Array.from(registry.values())) {
    rec.dispose()
  }
  registry.clear()
  if (bridgeInstalled && typeof window !== 'undefined') {
    window.removeEventListener('message', onWindowMessage)
    bridgeInstalled = false
  }
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
}

function createSandboxedFrame(html: string, opts: HudMountOptions, isFloat: boolean): {
  uid: string
  frame: HTMLIFrameElement
  record: HudRecord
} {
  ensureBridgeInstalled()
  const uid = `tv3-hud-${++uidSeq}-${Math.random().toString(36).slice(2, 6)}`
  const frame = document.createElement('iframe')
  frame.className = 'tv3-hud-frame'
  frame.setAttribute('sandbox', 'allow-scripts allow-forms')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('loading', 'lazy')
  frame.title = opts.title || `${opts.charName || '角色'} 状态栏`
  if (!isFloat) {
    frame.style.height = '120px'
  }

  const srcdoc = buildCardSandboxDocument(html, {
    uid,
    charName: opts.charName,
    userName: opts.userName,
    sessionId: opts.sessionId,
    initialVars: opts.initialVars,
    kvSeed: readKvSeed(opts.sessionId),
    messageText: opts.messageText,
  })
  frame.srcdoc = srcdoc

  const record: HudRecord = {
    uid,
    sessionId: opts.sessionId,
    frame,
    curHeight: 120,
    naturalWidth: 0,
    lastSmallDelta: 0,
    steadyHits: 0,
    locked: false,
    isFloat,
    dispose: () => {
      registry.delete(uid)
      frame.remove()
    },
  }
  registry.set(uid, record)
  return { uid, frame, record }
}

/**
 * Open a draggable, resizable floating HUD window.
 */
export function openHudFloat(title: string, html: string, opts: HudMountOptions): () => void {
  const host = document.createElement('div')
  host.className = 'tv3-hud-float'
  host.style.width = '460px'
  host.style.height = '540px'
  host.style.right = '28px'
  host.style.bottom = '28px'

  const header = document.createElement('div')
  header.className = 'tv3-hud-float-hd'

  const label = document.createElement('span')
  label.textContent = title || `${opts.charName || '角色'} 状态浮窗`

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'tv3-btn tv3-btn-ghost tv3-btn-sm'
  closeBtn.textContent = '关闭'

  header.appendChild(label)
  header.appendChild(closeBtn)

  const body = document.createElement('div')
  body.className = 'tv3-hud-float-bd'
  const { frame, record } = createSandboxedFrame(html, { ...opts, title }, true)
  body.appendChild(frame)

  host.appendChild(header)
  host.appendChild(body)
  document.body.appendChild(host)

  // Dragging support on title bar
  let dragStartX = 0
  let dragStartY = 0
  let origLeft = 0
  let origTop = 0
  let dragging = false

  const onMove = (ev: PointerEvent) => {
    if (!dragging) return
    const nx = Math.max(8, Math.min(window.innerWidth - 120, origLeft + (ev.clientX - dragStartX)))
    const ny = Math.max(8, Math.min(window.innerHeight - 60, origTop + (ev.clientY - dragStartY)))
    host.style.left = `${nx}px`
    host.style.top = `${ny}px`
    host.style.right = 'auto'
    host.style.bottom = 'auto'
  }

  const onUp = () => {
    dragging = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
  }

  header.addEventListener('pointerdown', (ev) => {
    if ((ev.target as HTMLElement)?.closest('button')) return
    const rect = host.getBoundingClientRect()
    dragStartX = ev.clientX
    dragStartY = ev.clientY
    origLeft = rect.left
    origTop = rect.top
    dragging = true
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  })

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') cleanup()
  }
  window.addEventListener('keydown', onKeyDown)

  const baseDispose = record.dispose
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    dragging = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('keydown', onKeyDown)
    baseDispose()
    host.remove()
  }
  record.dispose = cleanup

  closeBtn.addEventListener('click', cleanup)
  return cleanup
}

/**
 * Mount a sandboxed HTML status card inline inside `container`, with a float-out control.
 */
export function mountHudInline(
  container: HTMLElement,
  html: string,
  opts: HudMountOptions,
): () => void {
  const wrapper = document.createElement('div')
  wrapper.className = 'tv3-hud-host'

  const bar = document.createElement('div')
  bar.className = 'tv3-hud-bar'

  const left = document.createElement('span')
  left.textContent = opts.title || `${opts.charName || '角色'} · 沙盒状态栏`

  const floatBtn = document.createElement('button')
  floatBtn.type = 'button'
  floatBtn.className = 'tv3-btn tv3-btn-ghost tv3-btn-sm'
  floatBtn.textContent = '浮窗打开'
  floatBtn.addEventListener('click', () => {
    openHudFloat(opts.title || `${opts.charName || '角色'} 状态栏`, html, opts)
  })

  const { frame, record } = createSandboxedFrame(html, opts, false)

  if (opts.collapsible) {
    // 折叠状态带记忆：同一会话同一标题的 HUD，用户展开过就记住展开；
    // 没有记忆时按 defaultOpen（管线统一传 false，默认收起不挡其他插件）。
    const memoryKey = `tv3.hudopen.${opts.sessionId || 'global'}.${opts.title || 'hud'}`
    let remembered: boolean | null = null
    try {
      const raw = window.localStorage.getItem(memoryKey)
      if (raw === '1') remembered = true
      else if (raw === '0') remembered = false
    } catch {
      // Ignore storage access errors
    }
    let open = remembered ?? opts.defaultOpen === true
    frame.hidden = !open
    const toggleBtn = document.createElement('button')
    toggleBtn.type = 'button'
    toggleBtn.className = 'tv3-btn tv3-btn-ghost tv3-btn-sm'
    const syncToggle = () => {
      toggleBtn.textContent = open ? '收起' : '展开'
      toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false')
      frame.hidden = !open
      // hidden 属性的 display:none 会被 .tv3-hud-frame{display:block} 覆盖，
      // 显式内联 display 保证折叠真正生效。
      frame.style.display = open ? '' : 'none'
    }
    syncToggle()
    toggleBtn.addEventListener('click', () => {
      open = !open
      syncToggle()
      if (open) {
        record.locked = false
        record.steadyHits = 0
        record.lastSmallDelta = 0
        syncHudLayout(record)
        window.requestAnimationFrame(() => {
          try {
            frame.contentWindow?.postMessage({ __tvHudHost: record.uid, op: 'measure' }, '*')
          } catch {
            // Ignore detached iframe
          }
        })
      }
      try {
        window.localStorage.setItem(memoryKey, open ? '1' : '0')
      } catch {
        // Ignore quota/security failures
      }
    })
    const btnGroup = document.createElement('div')
    btnGroup.className = 'tv3-row'
    btnGroup.appendChild(toggleBtn)
    btnGroup.appendChild(floatBtn)
    bar.appendChild(left)
    bar.appendChild(btnGroup)
  } else {
    bar.appendChild(left)
    bar.appendChild(floatBtn)
  }

  wrapper.appendChild(bar)
  wrapper.appendChild(frame)
  container.appendChild(wrapper)

  wrapperRecords.set(wrapper, record)
  const ro = getSharedResizeObserver()
  ro?.observe(wrapper)

  const baseDispose = record.dispose
  let cleaned = false
  const disposeInline = () => {
    if (cleaned) return
    cleaned = true
    ro?.unobserve(wrapper)
    wrapperRecords.delete(wrapper)
    baseDispose()
    wrapper.remove()
  }
  record.dispose = disposeInline
  return disposeInline
}
