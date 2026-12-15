/**
 * Layer 4 — Clean-Room SillyTavern & JS-Slash-Runner (TavernHelper) Client Runtime.
 *
 * Powers two user-installed compatibility paths with zero bundled third-party code:
 *  1. User-imported JS-Slash-Runner (`.json`) scripts via full `window.TavernHelper` runtime
 *  2. User-installed SillyTavern third-party extensions (e.g. JS-Slash-Runner, LittleWhiteBox,
 *     Random Event Director, independent mini-phones) via `/api/tavern/st-compat/*.js`
 *     virtual ESM shims + virtual ST DOM anchors (`#extensions_settings`, `#extensionsMenu`).
 *
 * Guarantees:
 *  - Zero intervention when no scripts/extensions are enabled or when in non-Tavern coding sessions
 *  - Non-destructive global installation (never overwrites existing host globals)
 *  - Isolated per-script/per-extension error capture & status reporting
 */

import { useSyncExternalStore } from 'react'
import type { ExtWorldbookFullView } from '../core/extension-contract'
import { TAVERN_EXT_EVENT_TYPES } from '../core/extension-contract'
import type { StExtensionPublicView, UserScriptRecord } from '../core/st-compat'
import type { WorldbookEntry } from '../core/types'
import { api } from './api'
import { clientExtensionRuntime } from './extension-bridge'
import { stChatDomBridge } from './st-dom-bridge'
import { tavernStore } from './store'

export type CompatRunState = 'idle' | 'loading' | 'running' | 'error'

export interface CompatItemRuntimeStatus {
  state: CompatRunState
  error?: string
  updatedAt: number
}

export interface ScriptQuickButton {
  scriptId: string
  scriptName: string
  name: string
  visible: boolean
}

export interface StCompatRuntimeSnapshot {
  revision: number
  drawerOpen: boolean
  booted: boolean
  userScripts: UserScriptRecord[]
  stExtensions: StExtensionPublicView[]
  scriptStatuses: Record<string, CompatItemRuntimeStatus>
  extensionStatuses: Record<string, CompatItemRuntimeStatus>
  scriptButtons: ScriptQuickButton[]
}

const ST_SETTINGS_NS = 'st_extension_settings'
const ST_METADATA_NS = 'st_chat_metadata'
const AUTO_CARD_SCRIPTS_KEY = 'tv3.stCompat.autoCardScripts'

function cloneJson<T>(v: T): T {
  try {
    return JSON.parse(JSON.stringify(v)) as T
  } catch {
    return v
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v))
}

function getByPath(root: unknown, pathExpr: string | string[], fallback?: unknown): unknown {
  const segs = Array.isArray(pathExpr)
    ? pathExpr
    : String(pathExpr || '')
        .replace(/\[(\d+)\]/g, '.$1')
        .split('.')
        .filter(Boolean)
  let cur: unknown = root
  for (const seg of segs) {
    if (cur == null || typeof cur !== 'object') return fallback
    if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') return fallback
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur === undefined ? fallback : cur
}

function setByPath(root: Record<string, unknown>, pathExpr: string | string[], value: unknown): Record<string, unknown> {
  const segs = Array.isArray(pathExpr)
    ? pathExpr
    : String(pathExpr || '')
        .replace(/\[(\d+)\]/g, '.$1')
        .split('.')
        .filter(Boolean)
  if (!segs.length) return root
  let cur: Record<string, unknown> = root
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]!
    if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') return root
    if (!isPlainObject(cur[seg])) cur[seg] = {}
    cur = cur[seg] as Record<string, unknown>
  }
  const last = segs[segs.length - 1]!
  if (last !== '__proto__' && last !== 'constructor' && last !== 'prototype') {
    cur[last] = value
  }
  return root
}

function deepMerge(target: Record<string, unknown>, ...sources: unknown[]): Record<string, unknown> {
  for (const src of sources) {
    if (!isPlainObject(src)) continue
    for (const [k, v] of Object.entries(src)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
      if (isPlainObject(v)) {
        if (!isPlainObject(target[k])) target[k] = {}
        deepMerge(target[k] as Record<string, unknown>, v)
      } else {
        target[k] = cloneJson(v)
      }
    }
  }
  return target
}

/** Resolve SillyTavern third-party URLs to our host static file proxy. */
function rewriteStAssetUrl(rawUrl: string, knownExtIds: string[]): string {
  const s = String(rawUrl || '')
  const m = /^\/?scripts\/extensions\/third-party\/([^/]+)\/(.+)$/i.exec(s)
  if (!m) return s
  const rawDir = decodeURIComponent(m[1]!)
  const rest = m[2]!
  const normDir = rawDir.toLowerCase().replace(/[^a-z0-9]/g, '')
  const matched =
    knownExtIds.find((id) => id.toLowerCase() === rawDir.toLowerCase()) ??
    knownExtIds.find((id) => id.toLowerCase().replace(/[^a-z0-9]/g, '') === normDir) ??
    rawDir
  return `/api/tavern/ext/st-extensions/${encodeURIComponent(matched)}/files/${rest}`
}

/** Clean-room minimal lodash facade for JS-Slash-Runner & ST scripts when `window._` is absent. */
function createMiniLodash(): Record<string, unknown> {
  return {
    get: getByPath,
    set: setByPath,
    has: (obj: unknown, p: string | string[]) => getByPath(obj, p, Symbol.for('missing')) !== Symbol.for('missing'),
    unset: (obj: Record<string, unknown>, p: string | string[]) => {
      const segs = Array.isArray(p) ? p : String(p || '').split('.').filter(Boolean)
      if (!segs.length) return false
      const parent = segs.length === 1 ? obj : getByPath(obj, segs.slice(0, -1))
      const last = segs[segs.length - 1]!
      if (isPlainObject(parent) && last in parent) {
        delete parent[last]
        return true
      }
      return false
    },
    cloneDeep: cloneJson,
    merge: (target: Record<string, unknown>, ...sources: unknown[]) => deepMerge(target || {}, ...sources),
    assign: Object.assign,
    isPlainObject,
    isObject: (v: unknown) => v !== null && (typeof v === 'object' || typeof v === 'function'),
    isArray: Array.isArray,
    isString: (v: unknown) => typeof v === 'string',
    isNumber: (v: unknown) => typeof v === 'number' && !Number.isNaN(v),
    isBoolean: (v: unknown) => typeof v === 'boolean',
    isNil: (v: unknown) => v === null || v === undefined,
    isEmpty: (v: unknown) => {
      if (v == null) return true
      if (typeof v === 'string' || Array.isArray(v)) return v.length === 0
      if (typeof v === 'object') return Object.keys(v as object).length === 0
      return false
    },
    isEqual: (a: unknown, b: unknown) => {
      try {
        return JSON.stringify(a) === JSON.stringify(b)
      } catch {
        return a === b
      }
    },
    debounce: <T extends (...args: unknown[]) => unknown>(fn: T, wait = 200) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      return (...args: Parameters<T>) => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => fn(...args), wait)
      }
    },
    throttle: <T extends (...args: unknown[]) => unknown>(fn: T, wait = 200) => {
      let last = 0
      return (...args: Parameters<T>) => {
        const now = Date.now()
        if (now - last >= wait) {
          last = now
          return fn(...args)
        }
        return undefined
      }
    },
    uniq: <T,>(arr: T[]) => (Array.isArray(arr) ? Array.from(new Set(arr)) : []),
    clamp: (n: number, min: number, max: number) => Math.min(max, Math.max(min, n)),
    random: (min = 0, max = 1, floating = false) => {
      const val = min + Math.random() * (max - min)
      return floating ? val : Math.floor(min + Math.random() * (max - min + 1))
    },
    sample: <T,>(arr: T[]) => (Array.isArray(arr) && arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined),
    pick: (obj: Record<string, unknown>, keys: string[]) => {
      const out: Record<string, unknown> = {}
      if (!isPlainObject(obj)) return out
      for (const k of keys) if (k in obj) out[k] = obj[k]
      return out
    },
    omit: (obj: Record<string, unknown>, keys: string[]) => {
      const out: Record<string, unknown> = isPlainObject(obj) ? { ...obj } : {}
      for (const k of keys) delete out[k]
      return out
    },
  }
}

/** Clean-room minimal jQuery-compatible facade for ST extensions when `window.$` is absent. */
function createMiniJQuery(getKnownExtIds: () => string[]) {
  const parseHtmlToNodes = (html: string): Element[] => {
    const tpl = document.createElement('template')
    tpl.innerHTML = html.trim()
    return Array.from(tpl.content.children)
  }

  class MiniJQ {
    [index: number]: Element
    length: number

    constructor(els: Element[]) {
      this.length = els.length
      for (let i = 0; i < els.length; i++) {
        this[i] = els[i]!
      }
    }

    private toArray(): Element[] {
      const arr: Element[] = []
      for (let i = 0; i < this.length; i++) {
        if (this[i]) arr.push(this[i]!)
      }
      return arr
    }

    forEach(fn: (el: Element, idx: number) => void): void {
      for (let i = 0; i < this.length; i++) {
        fn(this[i]!, i)
      }
    }

    map<T>(fn: (el: Element, idx: number) => T): T[] {
      const out: T[] = []
      for (let i = 0; i < this.length; i++) {
        out.push(fn(this[i]!, i))
      }
      return out
    }

    some(fn: (el: Element, idx: number) => boolean): boolean {
      for (let i = 0; i < this.length; i++) {
        if (fn(this[i]!, i)) return true
      }
      return false
    }

    [Symbol.iterator](): Iterator<Element> {
      return this.toArray()[Symbol.iterator]()
    }

    private toNodes(content: unknown): Node[] {
      if (content == null) return []
      if (content instanceof MiniJQ) return content.toArray()
      if (content instanceof Node) return [content]
      if (Array.isArray(content)) return content.flatMap((c) => this.toNodes(c))
      const str = String(content)
      if (str.trim().startsWith('<')) return parseHtmlToNodes(str)
      return [document.createTextNode(str)]
    }

    append(content: unknown) {
      this.forEach((el, idx) => {
        const nodes = this.toNodes(content)
        nodes.forEach((n) => el.appendChild(idx === 0 ? n : n.cloneNode(true)))
      })
      return this
    }
    prepend(content: unknown) {
      this.forEach((el, idx) => {
        const nodes = this.toNodes(content)
        nodes.reverse().forEach((n) => el.insertBefore(idx === 0 ? n : n.cloneNode(true), el.firstChild))
      })
      return this
    }
    appendTo(target: unknown) {
      const dest = $(target) as MiniJQ
      dest.append(this)
      return this
    }
    after(content: unknown) {
      this.forEach((el) => {
        const nodes = this.toNodes(content)
        nodes.forEach((n) => el.parentNode?.insertBefore(n, el.nextSibling))
      })
      return this
    }
    before(content: unknown) {
      this.forEach((el) => {
        const nodes = this.toNodes(content)
        nodes.forEach((n) => el.parentNode?.insertBefore(n, el))
      })
      return this
    }
    html(val?: string) {
      if (val === undefined) return this[0]?.innerHTML ?? ''
      this.forEach((el) => {
        el.innerHTML = String(val)
      })
      return this
    }
    text(val?: string) {
      if (val === undefined) return this.map((el) => el.textContent ?? '').join('')
      this.forEach((el) => {
        el.textContent = String(val)
      })
      return this
    }
    val(val?: unknown) {
      if (val === undefined) {
        const first = this[0] as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | undefined
        return first ? first.value : undefined
      }
      this.forEach((el) => {
        ;(el as HTMLInputElement).value = String(val ?? '')
      })
      return this
    }
    attr(name: string, val?: unknown) {
      if (val === undefined) return this[0]?.getAttribute(name) ?? undefined
      this.forEach((el) => {
        if (val === null) el.removeAttribute(name)
        else el.setAttribute(name, String(val))
      })
      return this
    }
    removeAttr(name: string) {
      this.forEach((el) => el.removeAttribute(name))
      return this
    }
    prop(name: string, val?: unknown) {
      if (val === undefined) return this[0] ? (this[0] as unknown as Record<string, unknown>)[name] : undefined
      this.forEach((el) => {
        ;(el as unknown as Record<string, unknown>)[name] = val
      })
      return this
    }
    data(key?: string, val?: unknown) {
      if (key === undefined) return (this[0] as HTMLElement | undefined)?.dataset ?? {}
      if (val === undefined) return (this[0] as HTMLElement | undefined)?.dataset?.[key]
      this.forEach((el) => {
        ;(el as HTMLElement).dataset[key] = String(val)
      })
      return this
    }
    css(prop: string | Record<string, string | number>, val?: string | number) {
      if (typeof prop === 'string' && val === undefined) {
        return this[0] ? getComputedStyle(this[0]).getPropertyValue(prop) : ''
      }
      this.forEach((el) => {
        const style = (el as HTMLElement).style
        if (typeof prop === 'string') {
          style.setProperty(prop, String(val ?? ''))
        } else if (prop && typeof prop === 'object') {
          for (const [k, v] of Object.entries(prop)) {
            if (k.includes('-')) style.setProperty(k, String(v))
            else (style as unknown as Record<string, string>)[k] = String(v)
          }
        }
      })
      return this
    }
    addClass(cls: string) {
      const parts = String(cls || '').split(/\s+/).filter(Boolean)
      this.forEach((el) => el.classList.add(...parts))
      return this
    }
    removeClass(cls?: string) {
      if (!cls) {
        this.forEach((el) => {
          el.className = ''
        })
        return this
      }
      const parts = String(cls).split(/\s+/).filter(Boolean)
      this.forEach((el) => el.classList.remove(...parts))
      return this
    }
    toggleClass(cls: string, force?: boolean) {
      const parts = String(cls || '').split(/\s+/).filter(Boolean)
      this.forEach((el) => parts.forEach((p) => el.classList.toggle(p, force)))
      return this
    }
    hasClass(cls: string) {
      return this.some((el) => el.classList.contains(cls))
    }
    show() {
      this.forEach((el) => {
        ;(el as HTMLElement).style.display = ''
      })
      return this
    }
    hide() {
      this.forEach((el) => {
        ;(el as HTMLElement).style.display = 'none'
      })
      return this
    }
    toggle(force?: boolean) {
      this.forEach((el) => {
        const h = el as HTMLElement
        const shouldShow = force !== undefined ? Boolean(force) : h.style.display === 'none'
        h.style.display = shouldShow ? '' : 'none'
      })
      return this
    }
    empty() {
      this.forEach((el) => {
        el.innerHTML = ''
      })
      return this
    }
    remove() {
      this.forEach((el) => el.remove())
      return this
    }
    find(sel: string) {
      const out: Element[] = []
      this.forEach((el) => {
        try {
          out.push(...Array.from(el.querySelectorAll(sel)))
        } catch {
          // ignore invalid selector
        }
      })
      return new MiniJQ(out)
    }
    children(sel?: string) {
      const out: Element[] = []
      this.forEach((el) => {
        for (const ch of Array.from(el.children)) {
          if (!sel || ch.matches(sel)) out.push(ch)
        }
      })
      return new MiniJQ(out)
    }
    parent() {
      const out = this.map((el) => el.parentElement).filter((x): x is HTMLElement => Boolean(x))
      return new MiniJQ(Array.from(new Set(out)))
    }
    closest(sel: string) {
      const out = this.map((el) => el.closest(sel)).filter((x): x is Element => Boolean(x))
      return new MiniJQ(Array.from(new Set(out)))
    }
    is(sel: string) {
      if (sel === ':checked') return this.some((el) => Boolean((el as HTMLInputElement).checked))
      if (sel === ':visible') return this.some((el) => (el as HTMLElement).style.display !== 'none')
      return this.some((el) => {
        try {
          return el.matches(sel)
        } catch {
          return false
        }
      })
    }
    each(fn: (idx: number, el: Element) => unknown) {
      for (let i = 0; i < this.length; i++) {
        if (fn.call(this[i], i, this[i]!) === false) break
      }
      return this
    }
    on(events: string, selectorOrFn: string | ((ev: Event) => void), maybeFn?: (ev: Event) => void) {
      const evNames = String(events || '')
        .split(/\s+/)
        .map((e) => e.split('.')[0]!)
        .filter(Boolean)
      const delegateSel = typeof selectorOrFn === 'string' ? selectorOrFn : null
      const handler = typeof selectorOrFn === 'function' ? selectorOrFn : maybeFn
      if (!handler) return this
      this.forEach((el) => {
        const listener = (ev: Event) => {
          if (delegateSel) {
            const target = (ev.target as Element | null)?.closest?.(delegateSel)
            if (target && el.contains(target)) handler.call(target, ev)
          } else {
            handler.call(el, ev)
          }
        }
        evNames.forEach((evName) => el.addEventListener(evName, listener))
      })
      return this
    }
    off() {
      return this
    }
    one(events: string, fn: (ev: Event) => void) {
      const evNames = String(events || '')
        .split(/\s+/)
        .map((e) => e.split('.')[0]!)
        .filter(Boolean)
      this.forEach((el) => {
        evNames.forEach((evName) => el.addEventListener(evName, fn, { once: true }))
      })
      return this
    }
    trigger(evName: string) {
      this.forEach((el) => {
        el.dispatchEvent(new Event(evName, { bubbles: true }))
      })
      return this
    }
    click(fn?: (ev: Event) => void) {
      if (!fn) {
        this.forEach((el) => (el as HTMLElement).click?.())
        return this
      }
      return this.on('click', fn)
    }
    change(fn?: (ev: Event) => void) {
      if (!fn) return this.trigger('change')
      return this.on('change', fn)
    }
    input(fn?: (ev: Event) => void) {
      if (!fn) return this.trigger('input')
      return this.on('input', fn)
    }
    get(idx?: number) {
      return idx === undefined ? this.toArray() : this[idx]
    }
    first() {
      return new MiniJQ(this[0] ? [this[0]] : [])
    }
    last() {
      return new MiniJQ(this.length ? [this[this.length - 1]!] : [])
    }
    eq(idx: number) {
      const i = idx < 0 ? this.length + idx : idx
      return new MiniJQ(this[i] ? [this[i]!] : [])
    }
  }

  const $ = ((selector?: unknown, context?: Element | Document): unknown => {
    if (typeof selector === 'function') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => (selector as () => void)(), { once: true })
      } else {
        queueMicrotask(() => {
          try {
            ;(selector as () => void)()
          } catch {
            // isolate extension ready callback errors
          }
        })
      }
      return new MiniJQ([document.documentElement])
    }
    if (!selector) return new MiniJQ([])
    if (selector instanceof MiniJQ) return selector
    if (selector instanceof Element) return new MiniJQ([selector])
    if (selector === document) return new MiniJQ([document.documentElement])
    if (selector === window) return new MiniJQ([document.documentElement])
    if (typeof selector === 'string') {
      const trimmed = selector.trim()
      if (trimmed.startsWith('<')) return new MiniJQ(parseHtmlToNodes(trimmed))
      try {
        const root = context && 'querySelectorAll' in context ? context : document
        return new MiniJQ(Array.from(root.querySelectorAll(trimmed)))
      } catch {
        return new MiniJQ([])
      }
    }
    return new MiniJQ([])
  }) as unknown as Record<string, unknown> & ((sel?: unknown, ctx?: Element | Document) => unknown)

  $.fn = MiniJQ.prototype
  $.extend = (deepOrTarget: unknown, ...rest: unknown[]) => {
    if (typeof deepOrTarget === 'boolean') {
      const target = (rest[0] && isPlainObject(rest[0]) ? rest[0] : {}) as Record<string, unknown>
      return deepOrTarget ? deepMerge(target, ...rest.slice(1)) : Object.assign(target, ...rest.slice(1))
    }
    const target = (isPlainObject(deepOrTarget) ? deepOrTarget : {}) as Record<string, unknown>
    return Object.assign(target, ...rest)
  }
  $.get = async (url: string, cb?: (data: string) => void) => {
    const resolved = rewriteStAssetUrl(url, getKnownExtIds())
    const res = await fetch(resolved)
    const text = await res.text()
    if (typeof cb === 'function') cb(text)
    return text
  }
  $.post = async (url: string, data?: unknown, cb?: (data: unknown) => void) => {
    const resolved = rewriteStAssetUrl(url, getKnownExtIds())
    const res = await fetch(resolved, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof data === 'string' ? data : JSON.stringify(data ?? {}),
    })
    const ct = res.headers.get('content-type') || ''
    const out = ct.includes('json') ? await res.json() : await res.text()
    if (typeof cb === 'function') cb(out)
    return out
  }
  $.ajax = async (opts: {
    url: string
    method?: string
    type?: string
    data?: unknown
    headers?: Record<string, string>
    dataType?: string
    success?: (data: unknown) => void
    error?: (err: unknown) => void
  }) => {
    try {
      const resolved = rewriteStAssetUrl(opts.url, getKnownExtIds())
      const method = (opts.method || opts.type || 'GET').toUpperCase()
      const init: RequestInit = { method, headers: opts.headers }
      if (method !== 'GET' && opts.data !== undefined) {
        init.body = typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data)
      }
      const res = await fetch(resolved, init)
      const data =
        opts.dataType === 'json' || (res.headers.get('content-type') || '').includes('json')
          ? await res.json()
          : await res.text()
      opts.success?.(data)
      return data
    } catch (err) {
      opts.error?.(err)
      throw err
    }
  }

  return $
}

function wbEntryToStEntry(e: WorldbookEntry, uid: number) {
  const secKeys = Array.isArray(e.secondaryKeys) ? e.secondaryKeys : []
  return {
    uid,
    id: e.id,
    key: e.keys,
    keysecondary: secKeys,
    comment: e.comment ?? e.name,
    content: e.content,
    constant: e.constant,
    selective: Boolean(e.selective ?? secKeys.length > 0),
    selectiveLogic: 0,
    order: e.order,
    position: e.position === 'before' ? 0 : 1,
    disable: !e.enabled,
  }
}

function stEntryToWbEntry(raw: Record<string, unknown>, idx: number): Partial<WorldbookEntry> {
  const posNum = Number(raw.position ?? 1)
  const pos: WorldbookEntry['position'] = posNum === 0 || raw.position === 'before' ? 'before' : 'after'
  const keysRaw = Array.isArray(raw.key)
    ? raw.key
    : Array.isArray(raw.keys)
      ? raw.keys
      : typeof raw.key === 'string'
        ? raw.key.split(',').map((s) => s.trim()).filter(Boolean)
        : []
  const secRaw = Array.isArray(raw.keysecondary)
    ? raw.keysecondary
    : Array.isArray(raw.secondaryKeys)
      ? raw.secondaryKeys
      : []

  return {
    id:
      typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim()
        : raw.uid !== undefined
          ? `st_${String(raw.uid)}`
          : `st_${Date.now()}_${idx}`,
    name: String(raw.comment ?? raw.name ?? `词条 #${idx + 1}`),
    comment: typeof raw.comment === 'string' ? raw.comment : undefined,
    keys: keysRaw.map(String),
    secondaryKeys: secRaw.map(String),
    content: String(raw.content ?? ''),
    constant: Boolean(raw.constant),
    selective: Boolean(raw.selective ?? secRaw.length > 0),
    enabled: raw.disable !== undefined ? !Boolean(raw.disable) : raw.enabled !== false,
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : 100,
    position: pos,
  }
}

class StCompatRuntime {
  private revision = 0
  private drawerOpen = false
  private booted = false
  private installed = false
  private userScripts: UserScriptRecord[] = []
  private stExtensions: StExtensionPublicView[] = []
  private scriptStatuses: Record<string, CompatItemRuntimeStatus> = {}
  private extensionStatuses: Record<string, CompatItemRuntimeStatus> = {}
  private scriptButtonsMap = new Map<string, ScriptQuickButton[]>()
  private runningScriptCleanups = new Map<string, Array<() => void>>()
  private loadedExtensionIds = new Set<string>()
  private extSettingsStore: Record<string, unknown> = {}
  private cachedWorldbooks: ExtWorldbookFullView[] = []
  private customMacros = new Map<string, string | (() => string)>()
  private settingsSaveTimer: ReturnType<typeof setTimeout> | null = null
  private metadataSaveTimer: ReturnType<typeof setTimeout> | null = null
  private listeners = new Set<() => void>()
  private snapshotCache: StCompatRuntimeSnapshot | null = null
  private unsubStore: (() => void) | null = null
  private ownGlobalsInstalled: string[] = []

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    this.revision++
    this.snapshotCache = null
    for (const fn of this.listeners) {
      try {
        fn()
      } catch {
        // ignore listener failure
      }
    }
  }

  getSnapshot = (): StCompatRuntimeSnapshot => {
    if (this.snapshotCache && this.snapshotCache.revision === this.revision) {
      return this.snapshotCache
    }
    const buttons: ScriptQuickButton[] = []
    for (const list of this.scriptButtonsMap.values()) {
      for (const b of list) {
        if (b.visible) buttons.push(b)
      }
    }
    this.snapshotCache = {
      revision: this.revision,
      drawerOpen: this.drawerOpen,
      booted: this.booted,
      userScripts: this.userScripts.slice(),
      stExtensions: this.stExtensions.slice(),
      scriptStatuses: { ...this.scriptStatuses },
      extensionStatuses: { ...this.extensionStatuses },
      scriptButtons: buttons,
    }
    return this.snapshotCache
  }

  getAutoRunCardScripts(): boolean {
    try {
      return window.localStorage.getItem(AUTO_CARD_SCRIPTS_KEY) !== '0'
    } catch {
      return true
    }
  }

  hasActiveCompat(): boolean {
    return this.stExtensions.some((e) => e.enabled) || this.userScripts.some((s) => s.enabled)
  }

  setAutoRunCardScripts(enabled: boolean): void {
    try {
      window.localStorage.setItem(AUTO_CARD_SCRIPTS_KEY, enabled ? '1' : '0')
    } catch {
      // ignore storage errors
    }
    this.emit()
  }

  openDrawer(): void {
    this.drawerOpen = true
    this.emit()
    void this.syncForCurrentState(true)
  }

  closeDrawer(): void {
    this.drawerOpen = false
    this.emit()
  }

  toggleDrawer(): void {
    if (this.drawerOpen) this.closeDrawer()
    else this.openDrawer()
  }

  async refreshCatalog(): Promise<void> {
    try {
      const [scriptsRes, extsRes] = await Promise.all([
        api.listUserScripts().catch(() => ({ scripts: [] })),
        api.listStExtensions().catch(() => ({ extensions: [] })),
      ])
      this.userScripts = scriptsRes.scripts
      this.stExtensions = extsRes.extensions
      this.emit()
      await this.syncForCurrentState(false)
    } catch {
      // Non-fatal on startup
    }
  }

  private async hydrateSupportData(): Promise<void> {
    try {
      const [settingsRes, wbRes] = await Promise.all([
        api.getExtGlobalSettings(ST_SETTINGS_NS).catch(() => ({ namespace: ST_SETTINGS_NS, data: null })),
        api.listExtWorldbooks({ includeDisabled: true }).catch(() => ({ worldbooks: [] })),
      ])
      if (isPlainObject(settingsRes.data)) {
        deepMerge(this.extSettingsStore, settingsRes.data)
      }
      this.cachedWorldbooks = wbRes.worldbooks
    } catch {
      // Non-fatal
    }
  }

  private scheduleSaveExtensionSettings(): void {
    if (this.settingsSaveTimer) clearTimeout(this.settingsSaveTimer)
    this.settingsSaveTimer = setTimeout(() => {
      this.settingsSaveTimer = null
      void api.setExtGlobalSettings(ST_SETTINGS_NS, cloneJson(this.extSettingsStore)).catch(() => {
        // ignore save error
      })
    }, 350)
  }

  private scheduleSaveChatMetadata(): void {
    if (this.metadataSaveTimer) clearTimeout(this.metadataSaveTimer)
    this.metadataSaveTimer = setTimeout(() => {
      this.metadataSaveTimer = null
      const sid = tavernStore.getSnapshot().activeSessionId
      if (!sid) return
      const stCtx = clientExtensionRuntime.publicApi.getContext()
      if (stCtx.chatMetadata && typeof stCtx.chatMetadata === 'object') {
        void api.setExtSessionData(sid, ST_METADATA_NS, cloneJson(stCtx.chatMetadata)).catch(() => {
          // ignore
        })
      }
    }, 400)
  }

  private substituteParams(raw: string, customUser?: string, customChar?: string): string {
    const detail = tavernStore.getActiveSessionDetail()
    const user = customUser ?? detail?.persona?.name ?? 'User'
    const char = customChar ?? detail?.card?.name ?? 'Character'
    let out = String(raw ?? '')
      .replace(/\{\{\s*user\s*\}\}/gi, user)
      .replace(/\{\{\s*char\s*\}\}/gi, char)
    for (const [key, val] of this.customMacros.entries()) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const resolved = typeof val === 'function' ? String(val() ?? '') : String(val ?? '')
      out = out.replace(new RegExp(`\\{\\{\\s*${escaped}\\s*\\}\\}`, 'gi'), resolved)
    }
    return out
  }

  private async renderExtensionTemplateAsync(
    extPath: string,
    templateName: string,
    templateData?: Record<string, unknown>,
  ): Promise<string> {
    const cleanPath = String(extPath || '').replace(/^\/+/, '').replace(/^third-party\//i, '')
    const dirName = cleanPath.split('/')[0] || cleanPath
    const norm = dirName.toLowerCase().replace(/[^a-z0-9]/g, '')
    const ext =
      this.stExtensions.find((e) => e.id.toLowerCase() === dirName.toLowerCase()) ??
      this.stExtensions.find((e) => e.id.toLowerCase().replace(/[^a-z0-9]/g, '') === norm)
    if (!ext) return ''

    const tplFile = templateName.endsWith('.html') ? templateName : `${templateName}.html`
    const subPrefix = cleanPath.includes('/') ? `${cleanPath.split('/').slice(1).join('/')}/` : ''
    const candidates = [
      `${subPrefix}${tplFile}`,
      `${subPrefix}templates/${tplFile}`,
      tplFile,
      `templates/${tplFile}`,
    ]
    for (const rel of candidates) {
      try {
        const res = await fetch(`/api/tavern/ext/st-extensions/${encodeURIComponent(ext.id)}/files/${rel}`)
        if (res.ok) {
          let html = await res.text()
          if (templateData && isPlainObject(templateData)) {
            for (const [k, v] of Object.entries(templateData)) {
              html = html.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'g'), String(v ?? ''))
            }
          }
          return html
        }
      } catch {
        // try next candidate
      }
    }
    return ''
  }

  private async loadWorldInfoByName(nameOrId: string): Promise<{ entries: Record<string, ReturnType<typeof wbEntryToStEntry>> }> {
    const res = await api.listExtWorldbooks({ includeDisabled: true })
    this.cachedWorldbooks = res.worldbooks
    const book = res.worldbooks.find((w) => w.name === nameOrId || w.id === nameOrId)
    if (!book) return { entries: {} }
    const entries: Record<string, ReturnType<typeof wbEntryToStEntry>> = {}
    book.entries.forEach((e, idx) => {
      entries[String(idx)] = wbEntryToStEntry(e, idx)
    })
    return { entries }
  }

  private async saveWorldInfoByName(nameOrId: string, data: { entries?: Record<string, Record<string, unknown>> }): Promise<boolean> {
    const res = await api.listExtWorldbooks({ includeDisabled: true })
    this.cachedWorldbooks = res.worldbooks
    let book = res.worldbooks.find((w) => w.name === nameOrId || w.id === nameOrId)
    const rawEntries = data && isPlainObject(data.entries) ? Object.values(data.entries) : []
    const converted = rawEntries.map((r, idx) => stEntryToWbEntry(r, idx))
    if (!book) {
      book = await api.createExtWorldbook({ name: nameOrId, entries: converted, enabled: true })
    } else {
      book = await api.upsertExtWorldbookEntries(book.id, converted, true)
    }
    const nextRes = await api.listExtWorldbooks({ includeDisabled: true }).catch(() => null)
    if (nextRes) this.cachedWorldbooks = nextRes.worldbooks
    clientExtensionRuntime.publicApi.eventSource.emit(TAVERN_EXT_EVENT_TYPES.WORLDINFO_UPDATED, {
      name: book.name,
      id: book.id,
    })
    return true
  }

  private async callGenericPopup(
    content: unknown,
    type = 1,
    inputValue = '',
  ): Promise<unknown> {
    if (typeof document === 'undefined') return 1
    return await new Promise((resolve) => {
      const backdrop = document.createElement('div')
      backdrop.className = 'tv3-modal-backdrop'
      backdrop.style.zIndex = '99999'

      const card = document.createElement('div')
      card.className = 'tv3-modal'
      card.style.maxWidth = '560px'
      card.style.padding = '16px'

      const body = document.createElement('div')
      body.style.maxHeight = '65vh'
      body.style.overflow = 'auto'
      body.style.fontSize = '13px'
      if (content instanceof Element) {
        body.appendChild(content)
      } else if (typeof content === 'string' && content.trim().startsWith('<')) {
        body.innerHTML = content
      } else {
        body.textContent = String(content ?? '')
      }
      card.appendChild(body)

      let inputEl: HTMLInputElement | null = null
      if (type === 3) {
        inputEl = document.createElement('input')
        inputEl.className = 'tv3-input'
        inputEl.value = String(inputValue ?? '')
        inputEl.style.marginTop = '12px'
        card.appendChild(inputEl)
      }

      const footer = document.createElement('div')
      footer.className = 'tv3-row'
      footer.style.justifyContent = 'flex-end'
      footer.style.gap = '8px'
      footer.style.marginTop = '14px'

      const close = (val: unknown) => {
        backdrop.remove()
        resolve(val)
      }

      if (type === 2 || type === 3) {
        const cancelBtn = document.createElement('button')
        cancelBtn.className = 'tv3-btn tv3-btn-ghost'
        cancelBtn.textContent = '取消'
        cancelBtn.onclick = () => close(type === 3 ? null : 0)
        footer.appendChild(cancelBtn)
      }

      const okBtn = document.createElement('button')
      okBtn.className = 'tv3-btn tv3-btn-primary'
      okBtn.textContent = '确定'
      okBtn.onclick = () => close(type === 3 ? (inputEl?.value ?? '') : 1)
      footer.appendChild(okBtn)

      card.appendChild(footer)
      backdrop.appendChild(card)
      document.body.appendChild(backdrop)
    })
  }

  private buildTavernHelperFacade(scriptCtx?: { id: string; name: string }) {
    const extApi = clientExtensionRuntime.publicApi
    const self = this
    const scriptId = scriptCtx?.id ?? 'global'
    const scriptName = scriptCtx?.name ?? 'dsh-tavern'

    const getButtonEvent = (name: string) => `tv3:script-btn:${scriptId}:${name}`

    const findWorldbook = async (nameOrId: string): Promise<ExtWorldbookFullView | null> => {
      const res = await api.listExtWorldbooks({ includeDisabled: true })
      self.cachedWorldbooks = res.worldbooks
      return res.worldbooks.find((w) => w.name === nameOrId || w.id === nameOrId) ?? null
    }

    return {
      tavern_events: extApi.event_types,
      iframe_events: {
        MESSAGE_IFRAME_RENDER_STARTED: 'message_iframe_render_started',
        MESSAGE_IFRAME_RENDER_ENDED: 'message_iframe_render_ended',
        GENERATION_STARTED: 'generation_started',
        GENERATION_ENDED: 'generation_ended',
        STREAM_TOKEN_RECEIVED_FULLY: 'stream_token_received_fully',
        STREAM_TOKEN_RECEIVED_INCREMENTALLY: 'stream_token_received_incrementally',
      },
      eventOn: (ev: string, fn: (...args: unknown[]) => void) => extApi.eventSource.on(ev, fn),
      eventOnce: (ev: string, fn: (...args: unknown[]) => void) => extApi.eventSource.once(ev, fn),
      eventOff: (ev: string, fn: (...args: unknown[]) => void) => extApi.eventSource.off(ev, fn),
      eventRemoveListener: (ev: string, fn: (...args: unknown[]) => void) => extApi.eventSource.off(ev, fn),
      eventMakeLast: (ev: string, fn: (...args: unknown[]) => void) => extApi.eventSource.on(ev, fn),
      eventMakeFirst: (ev: string, fn: (...args: unknown[]) => void) => extApi.eventSource.on(ev, fn),
      eventEmit: (ev: string, ...args: unknown[]) => extApi.eventSource.emit(ev, ...args),
      eventEmitAndWait: async (ev: string, ...args: unknown[]) => extApi.eventSource.emit(ev, ...args),

      triggerSlash: async (cmd: string) => {
        const res = await extApi.executeSlashCommand(String(cmd || ''))
        return res.output ?? ''
      },

      getVariables: (opts?: { type?: string }) => {
        if (opts?.type === 'global') {
          return cloneJson((self.extSettingsStore.__global_vars as Record<string, unknown>) ?? {})
        }
        return { stat_data: cloneJson(extApi.getVariables()) }
      },
      getAllVariables: () => ({ stat_data: cloneJson(extApi.getVariables()) }),
      replaceVariables: async (next: Record<string, unknown>, opts?: { type?: string }) => {
        if (opts?.type === 'global') {
          self.extSettingsStore.__global_vars = cloneJson(next)
          self.scheduleSaveExtensionSettings()
          return next
        }
        const inner = isPlainObject(next?.stat_data) ? (next.stat_data as Record<string, unknown>) : next
        await extApi.patchVariables(inner, { mode: 'replace', source: `script:${scriptId}` })
        return { stat_data: inner }
      },
      insertOrAssignVariables: async (patch: Record<string, unknown>, opts?: { type?: string }) => {
        if (opts?.type === 'global') {
          const cur = isPlainObject(self.extSettingsStore.__global_vars)
            ? (self.extSettingsStore.__global_vars as Record<string, unknown>)
            : {}
          deepMerge(cur, patch)
          self.extSettingsStore.__global_vars = cur
          self.scheduleSaveExtensionSettings()
          return cur
        }
        const inner = isPlainObject(patch?.stat_data) ? (patch.stat_data as Record<string, unknown>) : patch
        await extApi.patchVariables(inner, { mode: 'merge', source: `script:${scriptId}` })
        return { stat_data: extApi.getVariables() }
      },
      insertVariables: async (patch: Record<string, unknown>, opts?: { type?: string }) => {
        if (opts?.type === 'global') {
          const cur = isPlainObject(self.extSettingsStore.__global_vars)
            ? (self.extSettingsStore.__global_vars as Record<string, unknown>)
            : {}
          for (const [k, v] of Object.entries(patch || {})) {
            if (!(k in cur)) cur[k] = cloneJson(v)
          }
          self.extSettingsStore.__global_vars = cur
          self.scheduleSaveExtensionSettings()
          return cur
        }
        const cur = extApi.getVariables()
        const inner = isPlainObject(patch?.stat_data) ? (patch.stat_data as Record<string, unknown>) : patch
        const toAdd: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(inner || {})) {
          if (!(k in cur)) toAdd[k] = v
        }
        if (Object.keys(toAdd).length > 0) {
          await extApi.patchVariables(toAdd, { mode: 'merge', source: `script:${scriptId}` })
        }
        return { stat_data: extApi.getVariables() }
      },
      updateVariablesWith: async (
        updater: (vars: Record<string, unknown>) => Record<string, unknown> | void,
        opts?: { type?: string },
      ) => {
        const cur =
          opts?.type === 'global'
            ? cloneJson((self.extSettingsStore.__global_vars as Record<string, unknown>) ?? {})
            : { stat_data: cloneJson(extApi.getVariables()) }
        const res = updater(cur)
        const finalObj = isPlainObject(res) ? res : cur
        if (opts?.type === 'global') {
          self.extSettingsStore.__global_vars = finalObj
          self.scheduleSaveExtensionSettings()
          return finalObj
        }
        const inner = isPlainObject(finalObj.stat_data) ? (finalObj.stat_data as Record<string, unknown>) : finalObj
        await extApi.patchVariables(inner, { mode: 'replace', source: `script:${scriptId}` })
        return { stat_data: inner }
      },
      deleteVariable: async (varPath: string, opts?: { type?: string }) => {
        if (opts?.type === 'global') {
          const cur = isPlainObject(self.extSettingsStore.__global_vars)
            ? (self.extSettingsStore.__global_vars as Record<string, unknown>)
            : {}
          const segs = String(varPath || '').split('.').filter(Boolean)
          if (segs.length === 1) delete cur[segs[0]!]
          self.extSettingsStore.__global_vars = cur
          self.scheduleSaveExtensionSettings()
          return cur
        }
        const cur = cloneJson(extApi.getVariables())
        const cleaned = String(varPath || '').replace(/^stat_data\.?/i, '')
        const segs = cleaned.split('.').filter(Boolean)
        if (segs.length === 1) {
          delete cur[segs[0]!]
        } else if (segs.length > 1) {
          const parent = getByPath(cur, segs.slice(0, -1))
          if (isPlainObject(parent)) delete parent[segs[segs.length - 1]!]
        }
        await extApi.patchVariables(cur, { mode: 'replace', source: `script:${scriptId}` })
        return { stat_data: cur }
      },

      getChatMessages: async (range?: string | number) => {
        const ctx = await extApi.getSessionContext(undefined, 50)
        const msgs = ctx.recentMessages.map((m, idx) => ({
          message_id: idx,
          name: m.role === 'user' ? ctx.persona?.name ?? 'User' : ctx.card?.name ?? 'Assistant',
          role: m.role,
          is_user: m.role === 'user',
          is_hidden: false,
          message: m.text,
          mes: m.text,
        }))
        if (typeof range === 'number') {
          const idx = range < 0 ? msgs.length + range : range
          return msgs[idx] ? [msgs[idx]] : []
        }
        return msgs
      },
      getLastMessageId: () => 0,
      getCurrentMessageId: () => 0,

      getWorldbookNames: () => self.cachedWorldbooks.map((w) => w.name),
      getGlobalWorldbookNames: () => self.cachedWorldbooks.filter((w) => w.source === 'global').map((w) => w.name),
      getCharWorldbookNames: () => {
        const detail = tavernStore.getActiveSessionDetail()
        const primary = detail?.binding.worldbookIds?.[0]
        const primaryBook = primary ? self.cachedWorldbooks.find((w) => w.id === primary) : undefined
        return {
          primary: primaryBook?.name ?? null,
          additional: (detail?.binding.worldbookIds ?? [])
            .slice(1)
            .map((id) => self.cachedWorldbooks.find((w) => w.id === id)?.name)
            .filter((x): x is string => Boolean(x)),
        }
      },
      getWorldbook: async (nameOrId: string) => {
        const book = await findWorldbook(nameOrId)
        if (!book) return []
        return book.entries.map((e, idx) => wbEntryToStEntry(e, idx))
      },
      createWorldbookEntries: async (nameOrId: string, entries: Array<Record<string, unknown>>) => {
        let book = await findWorldbook(nameOrId)
        const converted = (entries || []).map((r, idx) => stEntryToWbEntry(r, idx))
        if (!book) {
          book = await api.createExtWorldbook({ name: nameOrId, entries: converted, enabled: true })
        } else {
          book = await api.upsertExtWorldbookEntries(book.id, converted, false)
        }
        await self.hydrateSupportData()
        return { worldbook: book.entries.map((e, idx) => wbEntryToStEntry(e, idx)) }
      },
      replaceWorldbook: async (nameOrId: string, entries: Array<Record<string, unknown>>) => {
        let book = await findWorldbook(nameOrId)
        const converted = (entries || []).map((r, idx) => stEntryToWbEntry(r, idx))
        if (!book) {
          book = await api.createExtWorldbook({ name: nameOrId, entries: converted, enabled: true })
        } else {
          book = await api.upsertExtWorldbookEntries(book.id, converted, true)
        }
        await self.hydrateSupportData()
        return book.entries.map((e, idx) => wbEntryToStEntry(e, idx))
      },
      updateWorldbookWith: async (
        nameOrId: string,
        updater: (entries: Array<Record<string, unknown>>) => Array<Record<string, unknown>> | void,
      ) => {
        const book = await findWorldbook(nameOrId)
        if (!book) return []
        const draft = book.entries.map((e, idx) => wbEntryToStEntry(e, idx)) as unknown as Array<Record<string, unknown>>
        const next = updater(draft)
        const finalList = Array.isArray(next) ? next : draft
        const updated = await api.upsertExtWorldbookEntries(
          book.id,
          finalList.map((r, idx) => stEntryToWbEntry(r, idx)),
          true,
        )
        await self.hydrateSupportData()
        return updated.entries.map((e, idx) => wbEntryToStEntry(e, idx))
      },
      deleteWorldbookEntries: async (
        nameOrId: string,
        predicate: (entry: Record<string, unknown>) => boolean,
      ) => {
        const book = await findWorldbook(nameOrId)
        if (!book) return { worldbook: [], deleted_entries: [] }
        const stEntries = book.entries.map((e, idx) => wbEntryToStEntry(e, idx)) as unknown as Array<Record<string, unknown>>
        const kept: Array<Record<string, unknown>> = []
        const deleted: Array<Record<string, unknown>> = []
        for (const entry of stEntries) {
          if (predicate(entry)) deleted.push(entry)
          else kept.push(entry)
        }
        const updated = await api.upsertExtWorldbookEntries(
          book.id,
          kept.map((r, idx) => stEntryToWbEntry(r, idx)),
          true,
        )
        await self.hydrateSupportData()
        return {
          worldbook: updated.entries.map((e, idx) => wbEntryToStEntry(e, idx)),
          deleted_entries: deleted,
        }
      },

      injectPrompts: async (
        prompts: Array<{
          id?: string
          position?: string
          depth?: number
          role?: string
          content: string
          should_scan?: boolean
        }>,
      ) => {
        for (let i = 0; i < (prompts || []).length; i++) {
          const p = prompts[i]!
          const key = p.id || `${scriptId}:inject:${i}`
          const pos =
            p.position === 'in_chat'
              ? 'in-chat'
              : p.position === 'before_prompt'
                ? 'before-prompt'
                : 'after-prompt'
          const role = p.role === 'user' || p.role === 'assistant' ? p.role : 'system'
          await extApi.setExtensionPrompt(key, String(p.content || ''), {
            namespace: scriptId,
            position: pos,
            depth: typeof p.depth === 'number' ? p.depth : 0,
            role,
            scan: Boolean(p.should_scan),
          })
        }
      },
      uninjectPrompts: async (ids: string[]) => {
        for (const key of ids || []) {
          await extApi.clearExtensionPrompt(key)
        }
      },

      generateRaw: async (opts: {
        user_input?: string
        prompt?: string
        ordered_prompts?: Array<string | { role?: string; content?: string }>
        max_chat_history?: number
        custom_api?: { model?: string; temperature?: number; max_tokens?: number }
      }) => {
        const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = []
        if (Array.isArray(opts?.ordered_prompts)) {
          for (const item of opts.ordered_prompts) {
            if (typeof item === 'object' && item && typeof item.content === 'string') {
              const r = item.role === 'system' || item.role === 'assistant' ? item.role : 'user'
              messages.push({ role: r, content: item.content })
            }
          }
        }
        const userText = String(opts?.user_input ?? opts?.prompt ?? '').trim()
        if (userText) messages.push({ role: 'user', content: userText })
        const res = await extApi.callAuxLlm({
          messages: messages.length ? messages : [{ role: 'user', content: '请继续。' }],
          model: opts?.custom_api?.model,
          temperature: opts?.custom_api?.temperature,
          maxTokens: opts?.custom_api?.max_tokens,
        })
        return res.text
      },
      generate: async (opts: { user_input?: string; injects?: Array<{ content: string }> }) => {
        const extra = Array.isArray(opts?.injects) ? opts.injects.map((i) => i.content).join('\n') : ''
        const prompt = [extra, opts?.user_input || ''].filter(Boolean).join('\n\n')
        return await extApi.generateQuietPrompt({ quietPrompt: prompt || '请继续剧情。' })
      },
      stopAllGeneration: () => false,

      substitudeMacros: (s: string) => self.substituteParams(s),
      substituteParams: (s: string) => self.substituteParams(s),
      registerMacroLike: (regexOrName: string | RegExp, fn: () => string) => {
        if (typeof regexOrName === 'string') {
          self.customMacros.set(regexOrName, fn)
        }
      },
      unregisterMacroLike: (name: string) => {
        self.customMacros.delete(name)
      },

      getScriptId: () => scriptId,
      getScriptName: () => scriptName,
      getIframeName: () => scriptId,
      getButtonEvent,
      getScriptButtons: () => (self.scriptButtonsMap.get(scriptId) ?? []).map((b) => ({ name: b.name, visible: b.visible })),
      replaceScriptButtons: (buttons: Array<{ name: string; visible?: boolean }>) => {
        const list: ScriptQuickButton[] = (buttons || [])
          .filter((b) => b && typeof b.name === 'string' && b.name.trim())
          .map((b) => ({
            scriptId,
            scriptName,
            name: b.name.trim(),
            visible: b.visible !== false,
          }))
        self.scriptButtonsMap.set(scriptId, list)
        self.emit()
      },
      appendInexistentScriptButtons: (buttons: Array<{ name: string; visible?: boolean }>) => {
        const cur = self.scriptButtonsMap.get(scriptId) ?? []
        const existingNames = new Set(cur.map((b) => b.name))
        const next = cur.slice()
        for (const b of buttons || []) {
          if (b && typeof b.name === 'string' && b.name.trim() && !existingNames.has(b.name.trim())) {
            next.push({
              scriptId,
              scriptName,
              name: b.name.trim(),
              visible: b.visible !== false,
            })
            existingNames.add(b.name.trim())
          }
        }
        self.scriptButtonsMap.set(scriptId, next)
        self.emit()
      },
    }
  }

  triggerScriptButton(scriptId: string, buttonName: string): void {
    const evName = `tv3:script-btn:${scriptId}:${buttonName}`
    clientExtensionRuntime.publicApi.eventSource.emit(evName, { scriptId, name: buttonName })
    clientExtensionRuntime.publicApi.eventSource.emit(buttonName, { scriptId, name: buttonName })
  }

  /** Install non-destructive ST & TavernHelper global shims. */
  install(): () => void {
    if (this.installed || typeof window === 'undefined') return () => {}
    this.installed = true
    const win = window as unknown as Record<string, unknown>

    // Always mount internal shim bridge consumed by `/api/tavern/st-compat/*.js`
    win.__DSH_TAVERN_ST_SHIM__ = {
      getExtensionSettingsStore: () => this.extSettingsStore,
      saveSettingsDebounced: () => this.scheduleSaveExtensionSettings(),
      saveMetadataDebounced: () => this.scheduleSaveChatMetadata(),
      renderExtensionTemplateAsync: (p: string, t: string, d?: Record<string, unknown>) =>
        this.renderExtensionTemplateAsync(p, t, d),
      loadWorldInfo: (name: string) => this.loadWorldInfoByName(name),
      saveWorldInfo: (name: string, data: { entries?: Record<string, Record<string, unknown>> }) =>
        this.saveWorldInfoByName(name, data),
      createNewWorldInfo: async (name: string) => {
        await api.createExtWorldbook({ name, entries: [], enabled: true })
        await this.hydrateSupportData()
        return true
      },
      createWorldInfoEntry: (_name: string, data?: { entries?: Record<string, unknown> }) => {
        const uid = Date.now()
        const entry = {
          uid,
          key: [],
          keysecondary: [],
          comment: '',
          content: '',
          constant: false,
          selective: false,
          order: 100,
          position: 1,
          disable: false,
        }
        if (data && isPlainObject(data.entries)) {
          data.entries[String(uid)] = entry
        }
        return entry
      },
      getCachedWorldbookNames: () => this.cachedWorldbooks.map((w) => w.name),
      refreshWorldbooksCache: () => this.hydrateSupportData(),
      generateRaw: (opts: Record<string, unknown>) => this.buildTavernHelperFacade().generateRaw(opts),
      generate: (opts: Record<string, unknown>) => this.buildTavernHelperFacade().generate(opts),
      substituteParams: (s: string, u?: string, c?: string) => this.substituteParams(s, u, c),
      registerMacro: (name: string, val: string | (() => string)) => this.customMacros.set(name, val),
      unregisterMacro: (name: string) => this.customMacros.delete(name),
      callGenericPopup: (content: unknown, type?: number, inputValue?: string) =>
        this.callGenericPopup(content, type, inputValue),
      setExtGlobalKey: (k: string, v: unknown) => {
        this.extSettingsStore[k] = v
        this.scheduleSaveExtensionSettings()
        return Promise.resolve()
      },
      getVariableByScope: (name: string, scope: 'global' | 'chat') => {
        if (scope === 'global') return getByPath(this.extSettingsStore.__global_vars, name)
        return getByPath(clientExtensionRuntime.publicApi.getVariables(), name)
      },
      setVariableByScope: (name: string, value: unknown, scope: 'global' | 'chat') => {
        if (scope === 'global') {
          if (!isPlainObject(this.extSettingsStore.__global_vars)) this.extSettingsStore.__global_vars = {}
          setByPath(this.extSettingsStore.__global_vars as Record<string, unknown>, name, value)
          this.scheduleSaveExtensionSettings()
        } else {
          void clientExtensionRuntime.publicApi.patchVariables({ [name]: value }, { mode: 'merge', source: 'st-compat' })
        }
      },
      reloadCurrentChat: async () => {
        const sid = tavernStore.getSnapshot().activeSessionId
        if (sid) {
          const detail = await api.getSessionDetail(sid).catch(() => null)
          if (detail) tavernStore.setSessionDetail(detail)
        }
      },
    }

    const installIfAbsent = (key: string, value: unknown) => {
      if (win[key] === undefined) {
        win[key] = value
        this.ownGlobalsInstalled.push(key)
      }
    }

    installIfAbsent('toastr', {
      success: (msg: string, title?: string) => tavernStore.toast(title ? `${title}: ${msg}` : String(msg), 'ok'),
      info: (msg: string, title?: string) => tavernStore.toast(title ? `${title}: ${msg}` : String(msg), 'info'),
      warning: (msg: string, title?: string) => tavernStore.toast(title ? `${title}: ${msg}` : String(msg), 'info'),
      error: (msg: string, title?: string) => tavernStore.toast(title ? `${title}: ${msg}` : String(msg), 'err'),
      clear: () => {},
      remove: () => {},
      options: {},
    })
    installIfAbsent('_', createMiniLodash())
    const miniJq = createMiniJQuery(() => this.stExtensions.map((e) => e.id))
    installIfAbsent('jQuery', miniJq)
    installIfAbsent('$', miniJq)
    installIfAbsent('TavernHelper', this.buildTavernHelperFacade())

    // Sync whenever Tavern active session changes
    this.unsubStore = tavernStore.subscribe(() => {
      const activeDetail = tavernStore.getActiveSessionDetail()
      if (activeDetail?.binding.enabled && (this.userScripts.some((s) => s.enabled) || this.stExtensions.some((e) => e.enabled))) {
        void this.syncForCurrentState(false)
      }
    })

    // Initial async catalog hydration (non-blocking; does not execute anything unless enabled + Tavern session)
    void this.hydrateSupportData().then(() => this.refreshCatalog())

    return () => this.dispose()
  }

  private stopUserScript(scriptId: string): void {
    const cleanups = this.runningScriptCleanups.get(scriptId)
    if (cleanups) {
      for (const fn of cleanups) {
        try {
          fn()
        } catch {
          // ignore
        }
      }
      this.runningScriptCleanups.delete(scriptId)
    }
    this.scriptButtonsMap.delete(scriptId)
    delete this.scriptStatuses[scriptId]
  }

  private runUserScript(script: UserScriptRecord): void {
    this.stopUserScript(script.id)
    const cleanups: Array<() => void> = []
    const extApi = clientExtensionRuntime.publicApi

    // Wrap eventOn so disabling the script cleanly removes its listeners
    const baseHelper = this.buildTavernHelperFacade({ id: script.id, name: script.name })
    const trackedEventOn = (ev: string, fn: (...args: unknown[]) => void) => {
      const off = extApi.eventSource.on(ev, fn)
      cleanups.push(off)
      return off
    }
    const trackedEventOnce = (ev: string, fn: (...args: unknown[]) => void) => {
      const off = extApi.eventSource.once(ev, fn)
      cleanups.push(off)
      return off
    }
    const helper = {
      ...baseHelper,
      eventOn: trackedEventOn,
      eventOnce: trackedEventOnce,
      eventMakeLast: trackedEventOn,
      eventMakeFirst: trackedEventOn,
    }

    // Seed script buttons defined in JSON metadata
    if (script.button?.enabled && Array.isArray(script.button.buttons) && script.button.buttons.length > 0) {
      helper.replaceScriptButtons(script.button.buttons)
    }

    this.runningScriptCleanups.set(script.id, cleanups)
    this.scriptStatuses[script.id] = { state: 'running', updatedAt: Date.now() }

    try {
      const win = window as unknown as Record<string, unknown>
      const argNames = [
        'TavernHelper',
        'SillyTavern',
        '$',
        'jQuery',
        '_',
        'toastr',
        'eventOn',
        'eventOnce',
        'eventOff',
        'eventRemoveListener',
        'eventEmit',
        'eventMakeLast',
        'eventMakeFirst',
        'tavern_events',
        'iframe_events',
        'triggerSlash',
        'getVariables',
        'getAllVariables',
        'replaceVariables',
        'insertOrAssignVariables',
        'insertVariables',
        'updateVariablesWith',
        'deleteVariable',
        'getChatMessages',
        'getLastMessageId',
        'getCurrentMessageId',
        'getWorldbookNames',
        'getWorldbook',
        'createWorldbookEntries',
        'replaceWorldbook',
        'updateWorldbookWith',
        'deleteWorldbookEntries',
        'getCharWorldbookNames',
        'getGlobalWorldbookNames',
        'generate',
        'generateRaw',
        'injectPrompts',
        'uninjectPrompts',
        'substitudeMacros',
        'substituteParams',
        'getScriptId',
        'getScriptName',
        'getButtonEvent',
        'getScriptButtons',
        'replaceScriptButtons',
        'appendInexistentScriptButtons',
      ]
      const argValues = [
        helper,
        win.SillyTavern,
        win.$,
        win.jQuery,
        win._,
        win.toastr,
        helper.eventOn,
        helper.eventOnce,
        helper.eventOff,
        helper.eventRemoveListener,
        helper.eventEmit,
        helper.eventMakeLast,
        helper.eventMakeFirst,
        helper.tavern_events,
        helper.iframe_events,
        helper.triggerSlash,
        helper.getVariables,
        helper.getAllVariables,
        helper.replaceVariables,
        helper.insertOrAssignVariables,
        helper.insertVariables,
        helper.updateVariablesWith,
        helper.deleteVariable,
        helper.getChatMessages,
        helper.getLastMessageId,
        helper.getCurrentMessageId,
        helper.getWorldbookNames,
        helper.getWorldbook,
        helper.createWorldbookEntries,
        helper.replaceWorldbook,
        helper.updateWorldbookWith,
        helper.deleteWorldbookEntries,
        helper.getCharWorldbookNames,
        helper.getGlobalWorldbookNames,
        helper.generate,
        helper.generateRaw,
        helper.injectPrompts,
        helper.uninjectPrompts,
        helper.substitudeMacros,
        helper.substituteParams,
        helper.getScriptId,
        helper.getScriptName,
        helper.getButtonEvent,
        helper.getScriptButtons,
        helper.replaceScriptButtons,
        helper.appendInexistentScriptButtons,
      ]

      // Execute inside an async IIFE so top-level `await` in JS-Slash-Runner scripts works seamlessly
      const AsyncFn = Object.getPrototypeOf(async function () {}).constructor as new (
        ...args: string[]
      ) => (...vals: unknown[]) => Promise<unknown>
      const runner = new AsyncFn(...argNames, `"use strict";\n${script.content}`)
      void Promise.resolve(runner(...argValues)).catch((err) => {
        this.scriptStatuses[script.id] = {
          state: 'error',
          error: err instanceof Error ? err.message : String(err),
          updatedAt: Date.now(),
        }
        this.emit()
      })
    } catch (err) {
      this.scriptStatuses[script.id] = {
        state: 'error',
        error: err instanceof Error ? err.message : String(err),
        updatedAt: Date.now(),
      }
    }
    this.emit()
  }

  private async loadStExtension(ext: StExtensionPublicView, forceReload = false): Promise<void> {
    if (!ext.enabled) return
    if (!forceReload && this.loadedExtensionIds.has(ext.id)) return
    this.loadedExtensionIds.add(ext.id)
    this.extensionStatuses[ext.id] = { state: 'loading', updatedAt: Date.now() }
    this.emit()

    try {
      // 1. Mount extension stylesheet if present
      if (ext.cssUrl && typeof document !== 'undefined') {
        const linkId = `tv3-st-ext-css-${ext.id}`
        let linkEl = document.getElementById(linkId) as HTMLLinkElement | null
        if (!linkEl) {
          linkEl = document.createElement('link')
          linkEl.id = linkId
          linkEl.rel = 'stylesheet'
          linkEl.dataset.tv3StExt = ext.id
          document.head.appendChild(linkEl)
        }
        linkEl.href = `${ext.cssUrl}?v=${ext.updatedAt}`
      }

      // 2. Dynamically import extension ES module (Host rewrites ST core imports in memory!)
      if (ext.jsUrl) {
        const importUrl = `${ext.jsUrl}?v=${ext.updatedAt}${forceReload ? `&r=${Date.now()}` : ''}`
        await import(/* @vite-ignore */ importUrl)
      }

      this.extensionStatuses[ext.id] = { state: 'running', updatedAt: Date.now() }
    } catch (err) {
      this.extensionStatuses[ext.id] = {
        state: 'error',
        error: err instanceof Error ? err.message : String(err),
        updatedAt: Date.now(),
      }
    }
    this.emit()
  }

  private unloadStExtensionCss(extId: string): void {
    if (typeof document === 'undefined') return
    const linkEl = document.getElementById(`tv3-st-ext-css-${extId}`)
    linkEl?.remove()
    this.loadedExtensionIds.delete(extId)
    delete this.extensionStatuses[extId]
  }

  /**
   * Boot enabled user scripts & installed ST extensions ONLY when appropriate:
   *  - Active session has `binding.enabled === true`, OR
   *  - User explicitly requested boot (e.g. opened ST Extension Drawer or clicked "立即加载").
   */
  async syncForCurrentState(forceBoot = false): Promise<void> {
    const activeDetail = tavernStore.getActiveSessionDetail()
    const shouldRun = forceBoot || this.drawerOpen || Boolean(activeDetail?.binding.enabled)
    if (!shouldRun) return

    if (!this.booted) {
      this.booted = true
      await this.hydrateSupportData()
    }

    // Seed live ST `chat[]` from backend session context if active Tavern session is present
    if (activeDetail?.binding.enabled && this.hasActiveCompat()) {
      void api
        .getExtSessionContext(activeDetail.sessionId, 100)
        .then((ctx) => {
          stChatDomBridge.seedFromBackendMessages(
            activeDetail.sessionId,
            ctx.recentMessages,
            ctx.persona?.name || 'User',
            ctx.card?.name || 'Character',
          )
        })
        .catch(() => {
          // Non-fatal; live DOM sweep still populates chat[]
        })
    }

    // 1. Reconcile User Scripts
    const enabledScriptIds = new Set(this.userScripts.filter((s) => s.enabled).map((s) => s.id))
    for (const runningId of Array.from(this.runningScriptCleanups.keys())) {
      if (!enabledScriptIds.has(runningId)) {
        this.stopUserScript(runningId)
      }
    }
    for (const script of this.userScripts) {
      if (script.enabled && !this.runningScriptCleanups.has(script.id)) {
        this.runUserScript(script)
      }
    }

    // 2. Reconcile Installed ST Extensions
    const enabledExtIds = new Set(this.stExtensions.filter((e) => e.enabled).map((e) => e.id))
    for (const loadedId of Array.from(this.loadedExtensionIds)) {
      if (!enabledExtIds.has(loadedId)) {
        this.unloadStExtensionCss(loadedId)
      }
    }
    for (const ext of this.stExtensions) {
      if (ext.enabled && !this.loadedExtensionIds.has(ext.id)) {
        await this.loadStExtension(ext)
      }
    }
    this.emit()
  }

  async reloadUserScript(id: string): Promise<void> {
    const script = this.userScripts.find((s) => s.id === id)
    if (!script) return
    if (!script.enabled) {
      this.stopUserScript(id)
      this.emit()
      return
    }
    this.runUserScript(script)
  }

  async reloadStExtension(id: string): Promise<void> {
    const ext = this.stExtensions.find((e) => e.id === id)
    if (!ext) return
    if (!ext.enabled) {
      this.unloadStExtensionCss(id)
      this.emit()
      return
    }
    await this.loadStExtension(ext, true)
  }

  dispose(): void {
    this.unsubStore?.()
    this.unsubStore = null
    if (this.settingsSaveTimer) clearTimeout(this.settingsSaveTimer)
    if (this.metadataSaveTimer) clearTimeout(this.metadataSaveTimer)
    for (const id of Array.from(this.runningScriptCleanups.keys())) {
      this.stopUserScript(id)
    }
    for (const id of Array.from(this.loadedExtensionIds)) {
      this.unloadStExtensionCss(id)
    }
    if (typeof window !== 'undefined') {
      const win = window as unknown as Record<string, unknown>
      delete win.__DSH_TAVERN_ST_SHIM__
      for (const key of this.ownGlobalsInstalled) {
        delete win[key]
      }
    }
    this.ownGlobalsInstalled = []
    this.installed = false
    this.booted = false
  }
}

export const stCompatRuntime = new StCompatRuntime()

export function useStCompatSnapshot(): StCompatRuntimeSnapshot {
  return useSyncExternalStore(stCompatRuntime.subscribe, stCompatRuntime.getSnapshot, stCompatRuntime.getSnapshot)
}
