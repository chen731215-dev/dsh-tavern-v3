/**
 * Layer 4 — Client Extension SDK (`window.__DSH_TAVERN__`) & SillyTavern Compat Facade.
 *
 * Designed so community reading themes, random event directors, RPG dice engines,
 * and companion DSH client plugins can integrate cleanly without modifying `dsh-tavern` core.
 *
 * Guarantees:
 *  - Zero intervention when active session has `binding.enabled === false`
 *  - Scoped theme `<style>` tags auto-unmount outside Tavern sessions
 *  - All extension callbacks are wrapped in `try/catch`
 *  - Optional `window.SillyTavern` facade is installed non-destructively only when absent
 */

import { useSyncExternalStore } from 'react'
import type { SessionDetailResponse } from '../core/api-contract'
import {
  ST_EXTENSION_PROMPT_ROLES,
  ST_EXTENSION_PROMPT_TYPES,
  TAVERN_EXT_API_VERSION,
  TAVERN_EXT_EVENT_TYPES,
  mapStPositionToTavern,
  mapStRoleToTavern,
  type ExtAuxLlmRequest,
  type ExtAuxLlmResponse,
  type ExtPromptInjectionUpsertRequest,
  type ExtSessionContextResponse,
  type ExtTableRecord,
  type ExtTableRow,
  type ExtTableSummary,
  type ExtVariablesPatchResponse,
  type ExtWorldbookFullView,
  type PromptInjectionEntry,
  type TavernExtEventName,
} from '../core/extension-contract'
import { api } from './api'
import { stChatDomBridge } from './st-dom-bridge'
import { tavernStore } from './store'

export interface ClientThemeStyleEntry {
  id: string
  title: string
  author?: string
  css: string
  enabled: boolean
  scope: 'tavern-only' | 'always'
}

export interface ClientMessageActionContext {
  sessionId: string
  messageText: string
  messageSig: string
  element: HTMLElement
  detail: SessionDetailResponse
}

export interface ClientMessageActionDef {
  id: string
  label: string
  title?: string
  order?: number
  onClick: (ctx: ClientMessageActionContext) => void | Promise<void>
}

export type ClientMessageDecoratorFn = (
  el: HTMLElement,
  ctx: ClientMessageActionContext,
) => (() => void) | void

export interface ClientSidebarSectionContext {
  sessionId: string
  detail: SessionDetailResponse
}

export interface ClientSidebarSectionDef {
  id: string
  title: string
  order?: number
  render: (container: HTMLElement, ctx: ClientSidebarSectionContext) => (() => void) | void
}

export interface ClientOverlayWidgetDef {
  id: string
  title?: string
  scope?: 'tavern-only' | 'always'
  order?: number
  render: (
    container: HTMLElement,
    ctx: { sessionId: string | null; detail: SessionDetailResponse | null },
  ) => (() => void) | void
}

export interface ClientSlashCommandContext {
  command: string
  rawArgs: string
  namedArgs: Record<string, string>
  sessionId: string | null
  detail: SessionDetailResponse | null
}

export type ClientSlashCommandHandler = (
  ctx: ClientSlashCommandContext,
) => unknown | Promise<unknown>

export interface ClientSlashCommandDef {
  name: string
  aliases?: string[]
  description?: string
  handler: ClientSlashCommandHandler
}

export interface ClientExtensionSnapshot {
  revision: number
  themes: Array<Omit<ClientThemeStyleEntry, 'css'> & { cssLength: number }>
  messageActions: Array<{ id: string; label: string; order: number }>
  decorators: string[]
  sidebarSections: Array<{ id: string; title: string; order: number }>
  overlayWidgets: Array<{ id: string; title: string; scope: 'tavern-only' | 'always'; order: number }>
  slashCommands: Array<{ name: string; description?: string; aliases?: string[] }>
}

export interface TavernEventSourceLike {
  on: (event: TavernExtEventName, listener: (...args: unknown[]) => void) => () => void
  once: (event: TavernExtEventName, listener: (...args: unknown[]) => void) => () => void
  off: (event: TavernExtEventName, listener: (...args: unknown[]) => void) => void
  emit: (event: TavernExtEventName, ...args: unknown[]) => void
}

export interface SetExtensionPromptOptions {
  sessionId?: string
  namespace?: string
  position?: ExtPromptInjectionUpsertRequest['position']
  depth?: number
  role?: ExtPromptInjectionUpsertRequest['role']
  order?: number
  scan?: boolean
  ttlTurns?: number | null
  enabled?: boolean
}

export interface GenerateQuietPromptOptions {
  quietPrompt?: string
  prompt?: string
  systemPrompt?: string
  maxTokens?: number
  temperature?: number
  model?: string
}

export interface TavernClientExtensionApi {
  readonly apiVersion: number
  readonly event_types: typeof TAVERN_EXT_EVENT_TYPES
  readonly extension_prompt_types: typeof ST_EXTENSION_PROMPT_TYPES
  readonly extension_prompt_roles: typeof ST_EXTENSION_PROMPT_ROLES
  readonly eventSource: TavernEventSourceLike

  getActiveSession(): SessionDetailResponse | null
  subscribe(listener: () => void): () => void

  getSessionContext(sessionId?: string, maxMessages?: number): Promise<ExtSessionContextResponse>
  getWorldbooks(opts?: { sessionId?: string; includeDisabled?: boolean }): Promise<ExtWorldbookFullView[]>
  getWorldbookEntries(bookId: string, includeDisabled?: boolean): Promise<ExtWorldbookFullView>
  listExtensionPrompts(sessionId?: string): Promise<PromptInjectionEntry[]>
  setExtensionPrompt(
    key: string,
    value: string,
    positionOrOpts?: SetExtensionPromptOptions | ExtPromptInjectionUpsertRequest['position'],
    depth?: number,
    scan?: boolean,
    role?: ExtPromptInjectionUpsertRequest['role'],
  ): Promise<PromptInjectionEntry[]>
  clearExtensionPrompt(key: string, sessionId?: string): Promise<PromptInjectionEntry[]>

  getVariables(sessionId?: string): Record<string, unknown>
  patchVariables(
    patch: Record<string, unknown>,
    opts?: { sessionId?: string; mode?: 'merge' | 'replace'; source?: string },
  ): Promise<ExtVariablesPatchResponse>

  getExtData(namespace: string, sessionId?: string): Promise<unknown>
  setExtData(namespace: string, data: unknown, sessionId?: string): Promise<unknown>
  deleteExtData(namespace: string, sessionId?: string): Promise<void>
  getGlobalSettings(namespace: string): Promise<unknown>
  setGlobalSettings(namespace: string, data: unknown): Promise<unknown>

  readonly tables: {
    list(sessionId?: string): Promise<ExtTableSummary[]>
    get(tableId: string, sessionId?: string): Promise<ExtTableRecord>
    upsertMeta(tableId: string, meta: { title?: string; columns?: string[] }, sessionId?: string): Promise<ExtTableRecord>
    insertRow(
      tableId: string,
      data: Record<string, unknown>,
      opts?: { rowId?: string; title?: string; columns?: string[]; sessionId?: string },
    ): Promise<{ table: ExtTableRecord; row: ExtTableRow }>
    updateRow(
      tableId: string,
      rowId: string,
      patch: Record<string, unknown>,
      opts?: { replace?: boolean; sessionId?: string },
    ): Promise<{ table: ExtTableRecord; row: ExtTableRow }>
    deleteRow(tableId: string, rowId: string, sessionId?: string): Promise<{ table: ExtTableRecord; deleted: boolean }>
    deleteTable(tableId: string, sessionId?: string): Promise<{ deleted: boolean }>
  }

  registerSlashCommand(
    name: string,
    handler: ClientSlashCommandHandler,
    meta?: { aliases?: string[]; description?: string },
  ): () => void
  executeSlashCommand(input: string): Promise<{ ok: boolean; command: string; output?: unknown; error?: string }>
  listSlashCommands(): ClientExtensionSnapshot['slashCommands']
  readonly SlashCommandParser: {
    addCommandObject: (def: {
      name: string
      aliases?: string[]
      helpString?: string
      callback?: (namedArgs: Record<string, string>, unnamedArgs: string) => unknown
    }) => () => void
  }

  registerOverlayWidget(def: ClientOverlayWidgetDef): () => void

  callAuxLlm(req: ExtAuxLlmRequest): Promise<ExtAuxLlmResponse>
  generateQuietPrompt(opts: string | GenerateQuietPromptOptions): Promise<string>

  deliverTextToComposer(text: string, sessionId?: string): boolean
  toast(message: string, tone?: 'info' | 'ok' | 'err'): void

  registerThemeStyle(
    id: string,
    css: string,
    opts?: { title?: string; author?: string; enabled?: boolean; scope?: 'tavern-only' | 'always' },
  ): () => void
  setThemeStyleEnabled(id: string, enabled: boolean): void
  listThemeStyles(): ClientExtensionSnapshot['themes']

  registerMessageAction(def: ClientMessageActionDef): () => void
  registerMessageDecorator(id: string, fn: ClientMessageDecoratorFn, order?: number): () => void
  registerSidebarSection(def: ClientSidebarSectionDef): () => void

  /** SillyTavern-familiar context snapshot for lightweight adapter scripts. */
  getContext(): Record<string, unknown>
}

class ClientExtensionRuntime {
  private readonly eventListeners = new Map<string, Set<(...args: unknown[]) => void>>()
  private readonly themes = new Map<string, ClientThemeStyleEntry>()
  private readonly themeStyleEls = new Map<string, HTMLStyleElement>()
  private readonly messageActions = new Map<string, ClientMessageActionDef>()
  private readonly decorators = new Map<string, { id: string; order: number; fn: ClientMessageDecoratorFn }>()
  private readonly sidebarSections = new Map<string, ClientSidebarSectionDef>()
  private readonly overlayWidgets = new Map<string, ClientOverlayWidgetDef>()
  private readonly slashCommands = new Map<string, ClientSlashCommandDef>()
  private readonly uiListeners = new Set<() => void>()
  private readonly extensionSettingsCache: Record<string, unknown> = {}
  private revision = 0
  private snapshotCache: ClientExtensionSnapshot | null = null
  private lastSessionKey = ''
  private lastVarRev = -1

  readonly eventSource: TavernEventSourceLike = {
    on: (event, listener) => {
      let set = this.eventListeners.get(event)
      if (!set) {
        set = new Set()
        this.eventListeners.set(event, set)
      }
      set.add(listener)
      return () => {
        set?.delete(listener)
      }
    },
    once: (event, listener) => {
      const wrapped = (...args: unknown[]) => {
        off()
        listener(...args)
      }
      const off = this.eventSource.on(event, wrapped)
      return off
    },
    off: (event, listener) => {
      this.eventListeners.get(event)?.delete(listener)
    },
    emit: (event, ...args) => {
      const set = this.eventListeners.get(event)
      if (!set || set.size === 0) return
      for (const fn of Array.from(set)) {
        try {
          fn(...args)
        } catch {
          // Isolate extension listener errors
        }
      }
    },
  }

  private bump(): void {
    this.revision += 1
    this.snapshotCache = null
    for (const fn of Array.from(this.uiListeners)) {
      try {
        fn()
      } catch {
        // ignore subscriber errors
      }
    }
  }

  subscribeUi = (fn: () => void): (() => void) => {
    this.uiListeners.add(fn)
    return () => {
      this.uiListeners.delete(fn)
    }
  }

  getUiSnapshot = (): ClientExtensionSnapshot => {
    if (this.snapshotCache) return this.snapshotCache
    this.snapshotCache = {
      revision: this.revision,
      themes: Array.from(this.themes.values()).map((t) => ({
        id: t.id,
        title: t.title,
        author: t.author,
        enabled: t.enabled,
        scope: t.scope,
        cssLength: t.css.length,
      })),
      messageActions: Array.from(this.messageActions.values())
        .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
        .map((a) => ({ id: a.id, label: a.label, order: a.order ?? 100 })),
      decorators: Array.from(this.decorators.values())
        .sort((a, b) => a.order - b.order)
        .map((d) => d.id),
      sidebarSections: Array.from(this.sidebarSections.values())
        .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
        .map((s) => ({ id: s.id, title: s.title, order: s.order ?? 100 })),
      overlayWidgets: Array.from(this.overlayWidgets.values())
        .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
        .map((w) => ({
          id: w.id,
          title: w.title || w.id,
          scope: w.scope === 'always' ? 'always' : 'tavern-only',
          order: w.order ?? 100,
        })),
      slashCommands: Array.from(this.slashCommands.values())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => ({ name: c.name, description: c.description, aliases: c.aliases })),
    }
    return this.snapshotCache
  }

  syncThemeStyles(): void {
    if (typeof document === 'undefined' || !document.head) return
    const active = tavernStore.getActiveSessionDetail()
    const isTavernActive = Boolean(active?.binding.enabled)

    for (const [id, entry] of this.themes.entries()) {
      const shouldMount = entry.enabled && (entry.scope === 'always' || isTavernActive)
      let el = this.themeStyleEls.get(id) ?? null
      if (shouldMount) {
        if (!el) {
          el = document.createElement('style')
          el.dataset.tv3ExtTheme = id
          document.head.appendChild(el)
          this.themeStyleEls.set(id, el)
        }
        if (el.textContent !== entry.css) {
          el.textContent = entry.css
        }
      } else if (el) {
        el.remove()
        this.themeStyleEls.delete(id)
      }
    }

    for (const [id, el] of Array.from(this.themeStyleEls.entries())) {
      if (!this.themes.has(id)) {
        el.remove()
        this.themeStyleEls.delete(id)
      }
    }
  }

  onStoreChange(): void {
    this.syncThemeStyles()
    const active = tavernStore.getActiveSessionDetail()
    const nextKey = active ? `${active.sessionId}:${active.binding.enabled ? '1' : '0'}:${active.card?.id ?? ''}` : ''
    if (nextKey !== this.lastSessionKey) {
      this.lastSessionKey = nextKey
      this.lastVarRev = active?.variables?.revision ?? -1
      this.eventSource.emit(TAVERN_EXT_EVENT_TYPES.CHAT_CHANGED, active?.sessionId ?? null, active)
      return
    }
    const varRev = active?.variables?.revision ?? -1
    if (active && varRev !== this.lastVarRev) {
      this.lastVarRev = varRev
      this.eventSource.emit(TAVERN_EXT_EVENT_TYPES.VARIABLES_UPDATED, active.variables.state, active.sessionId)
    }
  }

  private resolveSessionId(explicit?: string): string {
    const sid = (explicit || tavernStore.getSnapshot().activeSessionId || '').trim()
    if (!sid) throw new Error('当前没有活跃的酒馆会话（请传入 sessionId 或先打开会话）')
    return sid
  }

  registerThemeStyle(
    id: string,
    css: string,
    opts?: { title?: string; author?: string; enabled?: boolean; scope?: 'tavern-only' | 'always' },
  ): () => void {
    const cleanedId = String(id || '').trim()
    if (!cleanedId) throw new Error('registerThemeStyle 需要非空 id')
    const entry: ClientThemeStyleEntry = {
      id: cleanedId,
      title: String(opts?.title || cleanedId).trim(),
      author: opts?.author,
      css: String(css || ''),
      enabled: opts?.enabled !== false,
      scope: opts?.scope === 'always' ? 'always' : 'tavern-only',
    }
    this.themes.set(cleanedId, entry)
    this.syncThemeStyles()
    this.bump()
    return () => {
      if (this.themes.get(cleanedId) === entry) {
        this.themes.delete(cleanedId)
        this.syncThemeStyles()
        this.bump()
      }
    }
  }

  setThemeStyleEnabled(id: string, enabled: boolean): void {
    const entry = this.themes.get(id)
    if (!entry) return
    entry.enabled = Boolean(enabled)
    this.syncThemeStyles()
    this.bump()
  }

  registerMessageAction(def: ClientMessageActionDef): () => void {
    const cleanedId = String(def?.id || '').trim()
    if (!cleanedId || typeof def.onClick !== 'function') {
      throw new Error('registerMessageAction 需要非空 id 与 onClick 回调')
    }
    const clean: ClientMessageActionDef = {
      id: cleanedId,
      label: String(def.label || cleanedId),
      title: def.title,
      order: Number.isFinite(def.order) ? Math.round(def.order!) : 100,
      onClick: def.onClick,
    }
    this.messageActions.set(cleanedId, clean)
    this.bump()
    return () => {
      if (this.messageActions.get(cleanedId) === clean) {
        this.messageActions.delete(cleanedId)
        this.bump()
      }
    }
  }

  registerMessageDecorator(id: string, fn: ClientMessageDecoratorFn, order = 100): () => void {
    const cleanedId = String(id || '').trim()
    if (!cleanedId || typeof fn !== 'function') {
      throw new Error('registerMessageDecorator 需要非空 id 与回调函数')
    }
    const clean = { id: cleanedId, order: Number.isFinite(order) ? Math.round(order) : 100, fn }
    this.decorators.set(cleanedId, clean)
    this.bump()
    return () => {
      if (this.decorators.get(cleanedId) === clean) {
        this.decorators.delete(cleanedId)
        this.bump()
      }
    }
  }

  registerSidebarSection(def: ClientSidebarSectionDef): () => void {
    const cleanedId = String(def?.id || '').trim()
    if (!cleanedId || typeof def.render !== 'function') {
      throw new Error('registerSidebarSection 需要非空 id 与 render(container, ctx)')
    }
    const clean: ClientSidebarSectionDef = {
      id: cleanedId,
      title: String(def.title || cleanedId),
      order: Number.isFinite(def.order) ? Math.round(def.order!) : 100,
      render: def.render,
    }
    this.sidebarSections.set(cleanedId, clean)
    this.bump()
    return () => {
      if (this.sidebarSections.get(cleanedId) === clean) {
        this.sidebarSections.delete(cleanedId)
        this.bump()
      }
    }
  }

  getOrderedMessageActions(): ClientMessageActionDef[] {
    return Array.from(this.messageActions.values()).sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
  }

  getOrderedDecorators(): Array<{ id: string; order: number; fn: ClientMessageDecoratorFn }> {
    return Array.from(this.decorators.values()).sort((a, b) => a.order - b.order)
  }

  getOrderedSidebarSections(): ClientSidebarSectionDef[] {
    return Array.from(this.sidebarSections.values()).sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
  }

  registerOverlayWidget(def: ClientOverlayWidgetDef): () => void {
    const cleanedId = String(def?.id || '').trim()
    if (!cleanedId || typeof def.render !== 'function') {
      throw new Error('registerOverlayWidget 需要非空 id 与 render(container, ctx)')
    }
    const clean: ClientOverlayWidgetDef = {
      id: cleanedId,
      title: def.title ? String(def.title) : cleanedId,
      scope: def.scope === 'always' ? 'always' : 'tavern-only',
      order: Number.isFinite(def.order) ? Math.round(def.order!) : 100,
      render: def.render,
    }
    this.overlayWidgets.set(cleanedId, clean)
    this.bump()
    return () => {
      if (this.overlayWidgets.get(cleanedId) === clean) {
        this.overlayWidgets.delete(cleanedId)
        this.bump()
      }
    }
  }

  getOrderedOverlayWidgets(): ClientOverlayWidgetDef[] {
    return Array.from(this.overlayWidgets.values()).sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
  }

  registerSlashCommand(
    name: string,
    handler: ClientSlashCommandHandler,
    meta?: { aliases?: string[]; description?: string },
  ): () => void {
    const cleanName = String(name || '').trim().replace(/^\/+/, '').toLowerCase()
    if (!cleanName || typeof handler !== 'function') {
      throw new Error('registerSlashCommand 需要非空命令名与处理函数')
    }
    const aliases = Array.isArray(meta?.aliases)
      ? meta!.aliases.map((a) => String(a || '').trim().replace(/^\/+/, '').toLowerCase()).filter(Boolean)
      : undefined
    const def: ClientSlashCommandDef = {
      name: cleanName,
      aliases,
      description: meta?.description,
      handler,
    }
    this.slashCommands.set(cleanName, def)
    this.bump()
    return () => {
      if (this.slashCommands.get(cleanName) === def) {
        this.slashCommands.delete(cleanName)
        this.bump()
      }
    }
  }

  async executeSlashCommand(input: string): Promise<{ ok: boolean; command: string; output?: unknown; error?: string }> {
    const trimmed = String(input || '').trim()
    const withoutSlash = trimmed.startsWith('/') ? trimmed.slice(1).trim() : trimmed
    if (!withoutSlash) return { ok: false, command: '', error: '空命令' }
    const spIdx = withoutSlash.search(/\s/)
    const cmdName = (spIdx >= 0 ? withoutSlash.slice(0, spIdx) : withoutSlash).toLowerCase()
    const rawArgs = spIdx >= 0 ? withoutSlash.slice(spIdx + 1).trim() : ''

    let target: ClientSlashCommandDef | undefined = this.slashCommands.get(cmdName)
    if (!target) {
      for (const item of this.slashCommands.values()) {
        if (item.aliases?.includes(cmdName)) {
          target = item
          break
        }
      }
    }
    if (!target) {
      return { ok: false, command: cmdName, error: `未注册的斜杠命令：/${cmdName}` }
    }

    const namedArgs: Record<string, string> = {}
    const argParts = rawArgs ? rawArgs.split(/\s+/) : []
    const unnamedParts: string[] = []
    for (const part of argParts) {
      const eq = part.indexOf('=')
      if (eq > 0) {
        namedArgs[part.slice(0, eq)] = part.slice(eq + 1)
      } else {
        unnamedParts.push(part)
      }
    }

    const detail = tavernStore.getActiveSessionDetail()
    try {
      const output = await target.handler({
        command: target.name,
        rawArgs: unnamedParts.join(' '),
        namedArgs,
        sessionId: detail?.sessionId ?? tavernStore.getSnapshot().activeSessionId ?? null,
        detail,
      })
      return { ok: true, command: target.name, output }
    } catch (err) {
      return { ok: false, command: target.name, error: err instanceof Error ? err.message : String(err) }
    }
  }

  getExtensionSignaturePart(): string {
    return `ext:${this.revision}`
  }

  readonly publicApi: TavernClientExtensionApi = {
    apiVersion: TAVERN_EXT_API_VERSION,
    event_types: TAVERN_EXT_EVENT_TYPES,
    extension_prompt_types: ST_EXTENSION_PROMPT_TYPES,
    extension_prompt_roles: ST_EXTENSION_PROMPT_ROLES,
    eventSource: this.eventSource,

    getActiveSession: () => tavernStore.getActiveSessionDetail(),
    subscribe: (listener) => tavernStore.subscribe(listener),

    getSessionContext: (sessionId, maxMessages) => {
      const sid = this.resolveSessionId(sessionId)
      return api.getExtSessionContext(sid, maxMessages)
    },

    getWorldbooks: async (opts) => {
      const sid = opts?.sessionId ?? tavernStore.getSnapshot().activeSessionId ?? undefined
      const res = await api.listExtWorldbooks({ sessionId: sid, includeDisabled: opts?.includeDisabled })
      return res.worldbooks
    },

    getWorldbookEntries: (bookId, includeDisabled) => api.getExtWorldbookEntries(bookId, includeDisabled),

    listExtensionPrompts: async (sessionId) => {
      const sid = this.resolveSessionId(sessionId)
      const res = await api.listExtPrompts(sid)
      return res.injections
    },

    setExtensionPrompt: async (key, value, positionOrOpts, depth, scan, role) => {
      let opts: SetExtensionPromptOptions
      if (positionOrOpts && typeof positionOrOpts === 'object') {
        opts = positionOrOpts
      } else {
        opts = {
          position: positionOrOpts !== undefined ? mapStPositionToTavern(positionOrOpts) : 'after-prompt',
          depth,
          scan,
          role: role !== undefined ? mapStRoleToTavern(role) : 'system',
        }
      }
      const sid = this.resolveSessionId(opts.sessionId)
      const res = await api.upsertExtPrompt(sid, {
        key,
        text: value,
        namespace: opts.namespace,
        position: opts.position,
        depth: opts.depth,
        role: opts.role,
        order: opts.order,
        scan: opts.scan,
        ttlTurns: opts.ttlTurns,
        enabled: opts.enabled,
      })
      this.eventSource.emit(TAVERN_EXT_EVENT_TYPES.PROMPT_INJECTIONS_CHANGED, res.injections, sid)
      return res.injections
    },

    clearExtensionPrompt: async (key, sessionId) => {
      const sid = this.resolveSessionId(sessionId)
      const res = await api.deleteExtPrompt(sid, key)
      this.eventSource.emit(TAVERN_EXT_EVENT_TYPES.PROMPT_INJECTIONS_CHANGED, res.injections, sid)
      return res.injections
    },

    getVariables: (sessionId) => {
      const snap = tavernStore.getSnapshot()
      const sid = sessionId || snap.activeSessionId || ''
      const detail = sid ? snap.sessions.get(sid) : tavernStore.getActiveSessionDetail()
      return detail?.variables?.state ? { ...detail.variables.state } : {}
    },

    patchVariables: async (patch, opts) => {
      const sid = this.resolveSessionId(opts?.sessionId)
      const res = await api.patchExtVariables(sid, {
        patch,
        mode: opts?.mode,
        source: opts?.source,
      })
      void tavernStore.loadSession(sid, true)
      return res
    },

    getExtData: async (namespace, sessionId) => {
      const sid = this.resolveSessionId(sessionId)
      const res = await api.getExtSessionData(sid, namespace)
      return res.data
    },

    setExtData: async (namespace, data, sessionId) => {
      const sid = this.resolveSessionId(sessionId)
      const res = await api.setExtSessionData(sid, namespace, data)
      return res.data
    },

    deleteExtData: async (namespace, sessionId) => {
      const sid = this.resolveSessionId(sessionId)
      await api.deleteExtSessionData(sid, namespace)
    },

    getGlobalSettings: async (namespace) => {
      const res = await api.getExtGlobalSettings(namespace)
      this.extensionSettingsCache[namespace] = res.data
      return res.data
    },

    setGlobalSettings: async (namespace, data) => {
      const res = await api.setExtGlobalSettings(namespace, data)
      this.extensionSettingsCache[namespace] = res.data
      return res.data
    },

    tables: {
      list: async (sessionId) => {
        const sid = this.resolveSessionId(sessionId)
        const res = await api.listExtTables(sid)
        return res.tables
      },
      get: (tableId, sessionId) => api.getExtTable(this.resolveSessionId(sessionId), tableId),
      upsertMeta: (tableId, meta, sessionId) =>
        api.upsertExtTableMeta(this.resolveSessionId(sessionId), tableId, meta),
      insertRow: (tableId, data, opts) =>
        api.insertExtTableRow(this.resolveSessionId(opts?.sessionId), tableId, data, {
          rowId: opts?.rowId,
          title: opts?.title,
          columns: opts?.columns,
        }),
      updateRow: (tableId, rowId, patch, opts) =>
        api.updateExtTableRow(this.resolveSessionId(opts?.sessionId), tableId, rowId, patch, opts?.replace === true),
      deleteRow: (tableId, rowId, sessionId) =>
        api.deleteExtTableRow(this.resolveSessionId(sessionId), tableId, rowId),
      deleteTable: async (tableId, sessionId) => {
        const res = await api.deleteExtTable(this.resolveSessionId(sessionId), tableId)
        return { deleted: res.deleted }
      },
    },

    registerSlashCommand: (name, handler, meta) => this.registerSlashCommand(name, handler, meta),
    executeSlashCommand: (input) => this.executeSlashCommand(input),
    listSlashCommands: () => this.getUiSnapshot().slashCommands,
    SlashCommandParser: {
      addCommandObject: (def) =>
        this.registerSlashCommand(
          def.name,
          (ctx) => (typeof def.callback === 'function' ? def.callback(ctx.namedArgs, ctx.rawArgs) : undefined),
          { aliases: def.aliases, description: def.helpString },
        ),
    },

    registerOverlayWidget: (def) => this.registerOverlayWidget(def),

    callAuxLlm: (req) => api.callExtAuxLlm(req),

    generateQuietPrompt: async (opts) => {
      const req: ExtAuxLlmRequest =
        typeof opts === 'string'
          ? { userPrompt: opts }
          : {
              userPrompt: opts.quietPrompt ?? opts.prompt ?? '',
              systemPrompt: opts.systemPrompt,
              maxTokens: opts.maxTokens,
              temperature: opts.temperature,
              model: opts.model,
            }
      const res = await api.callExtAuxLlm(req)
      return res.text
    },

    deliverTextToComposer: (text, sessionId) => tavernStore.deliverTextToComposer(text, sessionId),
    toast: (message, tone) => tavernStore.toast(message, tone),

    registerThemeStyle: (id, css, opts) => this.registerThemeStyle(id, css, opts),
    setThemeStyleEnabled: (id, enabled) => this.setThemeStyleEnabled(id, enabled),
    listThemeStyles: () => this.getUiSnapshot().themes,

    registerMessageAction: (def) => this.registerMessageAction(def),
    registerMessageDecorator: (id, fn, order) => this.registerMessageDecorator(id, fn, order),
    registerSidebarSection: (def) => this.registerSidebarSection(def),

    getContext: () => {
      const active = tavernStore.getActiveSessionDetail()
      const cards = tavernStore.getSnapshot().bootstrap?.cards ?? []
      const shim =
        typeof window !== 'undefined'
          ? ((window as unknown as Record<string, unknown>).__DSH_TAVERN_ST_SHIM__ as Record<string, unknown> | undefined)
          : undefined
      const extSettings =
        typeof shim?.getExtensionSettingsStore === 'function'
          ? ((shim.getExtensionSettingsStore as () => Record<string, unknown>)() ?? this.extensionSettingsCache)
          : this.extensionSettingsCache
      const activeCardIdx = active?.card?.id ? cards.findIndex((c) => c.id === active.card!.id) : -1
      const chatMetadata = {
        variables: { stat_data: active?.variables?.state ?? {} },
      }
      return {
        chat: stChatDomBridge.getLiveChat(),
        chatId: active?.sessionId ?? null,
        characterId: activeCardIdx >= 0 ? activeCardIdx : 0,
        characterUid: active?.card?.id ?? null,
        groupId: null,
        name1: active?.persona?.name || '用户',
        name2: active?.card?.name || '角色',
        onlineStatus: 'connected',
        mainApi: 'openai',
        chatMetadata,
        chat_metadata: chatMetadata,
        characters: cards.map((c) => ({
          id: c.id,
          name: c.name,
          avatar: c.avatar || '',
          description: c.description,
          personality: c.personality,
          scenario: c.scenario,
          first_mes: c.firstMessage,
          alternate_greetings: c.alternateGreetings,
          tags: c.tags,
          data: {
            name: c.name,
            description: c.description,
            personality: c.personality,
            scenario: c.scenario,
            first_mes: c.firstMessage,
            alternate_greetings: c.alternateGreetings,
            tags: c.tags,
          },
        })),
        extensionSettings: extSettings,
        eventSource: this.eventSource,
        eventTypes: TAVERN_EXT_EVENT_TYPES,
        event_types: TAVERN_EXT_EVENT_TYPES,
        extension_prompt_types: ST_EXTENSION_PROMPT_TYPES,
        extension_prompt_roles: ST_EXTENSION_PROMPT_ROLES,
        setExtensionPrompt: this.publicApi.setExtensionPrompt,
        clearExtensionPrompt: this.publicApi.clearExtensionPrompt,
        generateQuietPrompt: this.publicApi.generateQuietPrompt,
        generateRaw: shim?.generateRaw,
        callAuxLlm: this.publicApi.callAuxLlm,
        saveSettingsDebounced: shim?.saveSettingsDebounced ?? (() => {}),
        saveMetadataDebounced: shim?.saveMetadataDebounced ?? (() => {}),
        saveChat: () => Promise.resolve(),
        reloadCurrentChat: shim?.reloadCurrentChat ?? (() => Promise.resolve()),
        substituteParams: shim?.substituteParams ?? ((s: string) => String(s ?? '')),
        sendMessageAsUser: (text: string) => this.publicApi.deliverTextToComposer(text),
        callGenericPopup: shim?.callGenericPopup,
        loadWorldInfo: shim?.loadWorldInfo,
        saveWorldInfo: shim?.saveWorldInfo,
        registerMacro: shim?.registerMacro,
        unregisterMacro: shim?.unregisterMacro,
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        getVariables: this.publicApi.getVariables,
        patchVariables: this.publicApi.patchVariables,
        getWorldbooks: this.publicApi.getWorldbooks,
        getWorldbookEntries: this.publicApi.getWorldbookEntries,
        tables: this.publicApi.tables,
        SlashCommandParser: this.publicApi.SlashCommandParser,
        executeSlashCommands: this.publicApi.executeSlashCommand,
        registerOverlayWidget: this.publicApi.registerOverlayWidget,
        dshTavern: this.publicApi,
      }
    },
  }

  disposeAll(): void {
    for (const el of this.themeStyleEls.values()) {
      el.remove()
    }
    this.themeStyleEls.clear()
    this.themes.clear()
    this.messageActions.clear()
    this.decorators.clear()
    this.sidebarSections.clear()
    this.overlayWidgets.clear()
    this.slashCommands.clear()
    this.eventListeners.clear()
    this.bump()
  }
}

export const clientExtensionRuntime = new ClientExtensionRuntime()

export function useClientExtensionsSnapshot(): ClientExtensionSnapshot {
  return useSyncExternalStore(
    clientExtensionRuntime.subscribeUi,
    clientExtensionRuntime.getUiSnapshot,
    clientExtensionRuntime.getUiSnapshot,
  )
}

/**
 * Mount extension message actions & run extension message decorators on a decorated message element.
 * Returns a single cleanup disposer.
 */
export function runExtensionMessageHooks(
  el: HTMLElement,
  bottomSlot: HTMLElement,
  ctx: ClientMessageActionContext,
): () => void {
  const disposers: Array<() => void> = []

  // 1. Custom message action buttons (rendered in a dedicated scoped `.tv3-ext-actions` bar)
  const actions = clientExtensionRuntime.getOrderedMessageActions()
  if (actions.length > 0 && typeof document !== 'undefined') {
    const bar = document.createElement('div')
    bar.className = 'tv3-illus-bar tv3-ext-actions'
    bar.dataset.tv3Trailer = '1'
    for (const action of actions) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'tv3-illus-btn'
      btn.textContent = action.label
      if (action.title) btn.title = action.title
      btn.addEventListener('click', (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        try {
          void Promise.resolve(action.onClick(ctx)).catch((err) => {
            tavernStore.toast(err instanceof Error ? err.message : `扩展动作执行失败（${action.id}）`, 'err')
          })
        } catch (err) {
          tavernStore.toast(err instanceof Error ? err.message : `扩展动作执行失败（${action.id}）`, 'err')
        }
      })
      bar.appendChild(btn)
    }
    bottomSlot.appendChild(bar)
    disposers.push(() => bar.remove())
  }

  // 2. Custom message DOM decorators
  for (const dec of clientExtensionRuntime.getOrderedDecorators()) {
    try {
      const off = dec.fn(el, ctx)
      if (typeof off === 'function') disposers.push(off)
    } catch {
      // Never let third-party decorator break message rendering
    }
  }

  // 3. Emit MESSAGE_RENDERED event
  clientExtensionRuntime.eventSource.emit(TAVERN_EXT_EVENT_TYPES.MESSAGE_RENDERED, {
    sessionId: ctx.sessionId,
    messageSig: ctx.messageSig,
    messageText: ctx.messageText,
    element: el,
  })

  return () => {
    while (disposers.length > 0) {
      const fn = disposers.pop()
      try {
        fn?.()
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Install `window.__DSH_TAVERN__` and non-destructive `window.SillyTavern` facade.
 * Returns a disposer for `ctx.effect`.
 */
export function installClientExtensionBridge(): () => void {
  const unsubStore = tavernStore.subscribe(() => clientExtensionRuntime.onStoreChange())
  clientExtensionRuntime.onStoreChange()

  let installedGlobal = false
  let installedStCompat = false
  const win = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null

  if (win) {
    win.__DSH_TAVERN__ = clientExtensionRuntime.publicApi
    installedGlobal = true
    if (win.SillyTavern === undefined) {
      win.SillyTavern = {
        getContext: () => clientExtensionRuntime.publicApi.getContext(),
        __dshTavernCompat: true,
      }
      installedStCompat = true
    }
  }

  clientExtensionRuntime.eventSource.emit(TAVERN_EXT_EVENT_TYPES.TAVERN_READY, clientExtensionRuntime.publicApi)

  return () => {
    unsubStore()
    clientExtensionRuntime.disposeAll()
    if (win) {
      if (installedGlobal && win.__DSH_TAVERN__ === clientExtensionRuntime.publicApi) {
        delete win.__DSH_TAVERN__
      }
      if (
        installedStCompat &&
        win.SillyTavern &&
        typeof win.SillyTavern === 'object' &&
        (win.SillyTavern as Record<string, unknown>).__dshTavernCompat === true
      ) {
        delete win.SillyTavern
      }
    }
  }
}
