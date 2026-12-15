/**
 * Layer 3 — Host Extension Registry & Cordis `tavern` Service (`Tavern Extension API v1`).
 *
 * Allows sibling DSH plugins (via `ctx.inject(['tavern'], ...)`), local scripts, and
 * HTTP companions (`/api/tavern/ext/*`) to integrate with `dsh-tavern` cleanly:
 *  - Dynamic prompt providers & persistent/TTL prompt injections (ST `setExtensionPrompt` model)
 *  - Safe request & stream middleware hooks (active ONLY when `binding.enabled === true`)
 *  - Host lifecycle events (`turn:before`, `turn:after`, `session:created`, `prompt:injections-changed`)
 *  - Session context inspection, variable patching, namespaced KV storage, and Aux LLM proxy
 */

import pkg from '../../package.json'
import {
  TAVERN_EXT_API_VERSION,
  TAVERN_EXT_EVENT_TYPES,
  normalizePromptInjection,
  sortPromptInjections,
  type ExtAuxLlmRequest,
  type ExtAuxLlmResponse,
  type ExtCapabilitiesResponse,
  type ExtHostManifest,
  type ExtPromptInjectionUpsertRequest,
  type ExtSessionContextResponse,
  type ExtTableRecord,
  type ExtTableRow,
  type ExtTableSummary,
  type ExtVariablesPatchRequest,
  type ExtVariablesPatchResponse,
  type ExtWorldbookFullView,
  type PromptInjectionEntry,
  type StreamChunkLike,
} from '../core/index'
import {
  appendPluginLog,
  type ExtStore,
  type LibraryStore,
  type SessionStore,
  type TavernPaths,
} from '../storage/index'
import { callAuxLlm, type CallAuxLlmOptions } from './aux-llm-service'
import {
  readSessionMessagesFast,
  resolveEffectiveBinding,
  resolveSessionResources,
} from './session-resolver'

export type TavernHostExtEvent =
  | 'turn:before'
  | 'turn:after'
  | 'session:created'
  | 'prompt:injections-changed'

export interface TavernPromptProviderContext {
  sessionId: string
  cardId: string | null
  writingPresetId: string | null
  variables: Record<string, unknown> | null
  recentMessages: Array<{ role: 'user' | 'assistant'; text: string; floor: number }>
}

export type TavernPromptProviderFn = (
  ctx: TavernPromptProviderContext,
) => PromptInjectionEntry | PromptInjectionEntry[] | ExtPromptInjectionUpsertRequest | ExtPromptInjectionUpsertRequest[] | null | undefined

export interface TavernRequestTransformMeta {
  sessionId: string
  provider: string
  model: string
  modeLabel: string
}

export type TavernRequestTransformerFn = (
  request: Record<string, unknown>,
  meta: TavernRequestTransformMeta,
) => Record<string, unknown> | void | Promise<Record<string, unknown> | void>

export interface TavernStreamTransformMeta {
  sessionId: string
  provider?: string
  model?: string
}

export type TavernStreamTransformerFn = (
  stream: AsyncIterable<StreamChunkLike>,
  meta: TavernStreamTransformMeta,
) => AsyncIterable<StreamChunkLike>

interface RegisteredMiddleware<T> {
  id: string
  order: number
  fn: T
}

export interface TavernExtensionRegistryDeps {
  ctx: unknown
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
  extStore: ExtStore
}

export interface TavernHostExtensionApi {
  readonly apiVersion: number
  readonly pluginVersion: string
  getCapabilities(): ExtCapabilitiesResponse
  registerExtension(manifest: ExtHostManifest): () => void
  registerPromptProvider(id: string, fn: TavernPromptProviderFn, order?: number): () => void
  registerRequestTransformer(id: string, fn: TavernRequestTransformerFn, order?: number): () => void
  registerStreamTransformer(id: string, fn: TavernStreamTransformerFn, order?: number): () => void
  on(event: TavernHostExtEvent, listener: (payload: Record<string, unknown>) => void): () => void
  getSessionContext(sessionId: string, maxMessages?: number): ExtSessionContextResponse
  listWorldbooksWithEntries(opts?: { sessionId?: string; includeDisabled?: boolean }): ExtWorldbookFullView[]
  getWorldbookWithEntries(bookId: string, includeDisabled?: boolean): ExtWorldbookFullView | null
  listPromptInjections(sessionId: string): PromptInjectionEntry[]
  setPromptInjection(sessionId: string, req: ExtPromptInjectionUpsertRequest): PromptInjectionEntry[]
  clearPromptInjection(sessionId: string, key: string): PromptInjectionEntry[]
  clearAllPromptInjections(sessionId: string, namespace?: string): PromptInjectionEntry[]
  patchVariables(sessionId: string, req: ExtVariablesPatchRequest): ExtVariablesPatchResponse
  getExtData(sessionId: string, namespace: string): unknown
  setExtData(sessionId: string, namespace: string, data: unknown): unknown
  deleteExtData(sessionId: string, namespace: string): void
  listTables(sessionId: string): ExtTableSummary[]
  getTable(sessionId: string, tableId: string): ExtTableRecord
  upsertTableMeta(sessionId: string, tableId: string, meta: { title?: string; columns?: string[] }): ExtTableRecord
  insertTableRow(
    sessionId: string,
    tableId: string,
    data: Record<string, unknown>,
    opts?: { rowId?: string; title?: string; columns?: string[] },
  ): { table: ExtTableRecord; row: ExtTableRow }
  updateTableRow(
    sessionId: string,
    tableId: string,
    rowId: string,
    patch: Record<string, unknown>,
    replace?: boolean,
  ): { table: ExtTableRecord; row: ExtTableRow }
  deleteTableRow(sessionId: string, tableId: string, rowId: string): { table: ExtTableRecord; deleted: boolean }
  deleteTable(sessionId: string, tableId: string): boolean
  listGlobalNamespaces(): string[]
  getGlobalSettings(namespace: string): unknown
  setGlobalSettings(namespace: string, data: unknown): unknown
  deleteGlobalSettings(namespace: string): void
  callAuxLlm(req: ExtAuxLlmRequest, opts?: CallAuxLlmOptions): Promise<ExtAuxLlmResponse>
}

export class TavernExtensionRegistry {
  private readonly deps: TavernExtensionRegistryDeps
  private readonly extensions = new Map<string, ExtHostManifest>()
  private readonly promptProviders: Array<RegisteredMiddleware<TavernPromptProviderFn>> = []
  private readonly requestTransformers: Array<RegisteredMiddleware<TavernRequestTransformerFn>> = []
  private readonly streamTransformers: Array<RegisteredMiddleware<TavernStreamTransformerFn>> = []
  private readonly listeners = new Map<TavernHostExtEvent, Set<(payload: Record<string, unknown>) => void>>()
  readonly publicApi: TavernHostExtensionApi

  constructor(deps: TavernExtensionRegistryDeps) {
    this.deps = deps
    this.publicApi = {
      apiVersion: TAVERN_EXT_API_VERSION,
      pluginVersion: pkg.version,
      getCapabilities: () => this.getCapabilities(),
      registerExtension: (manifest) => this.registerExtension(manifest),
      registerPromptProvider: (id, fn, order) => this.registerPromptProvider(id, fn, order),
      registerRequestTransformer: (id, fn, order) => this.registerRequestTransformer(id, fn, order),
      registerStreamTransformer: (id, fn, order) => this.registerStreamTransformer(id, fn, order),
      on: (event, listener) => this.on(event, listener),
      getSessionContext: (sid, maxMessages) => this.getSessionContext(sid, maxMessages),
      listWorldbooksWithEntries: (opts) => this.listWorldbooksWithEntries(opts),
      getWorldbookWithEntries: (bookId, includeDisabled) => this.getWorldbookWithEntries(bookId, includeDisabled),
      listPromptInjections: (sid) => this.deps.extStore.listPromptInjections(sid),
      setPromptInjection: (sid, req) => this.setPromptInjection(sid, req),
      clearPromptInjection: (sid, key) => this.clearPromptInjection(sid, key),
      clearAllPromptInjections: (sid, ns) => this.clearAllPromptInjections(sid, ns),
      patchVariables: (sid, req) => this.patchVariables(sid, req),
      getExtData: (sid, ns) => this.deps.extStore.getSessionData(sid, ns),
      setExtData: (sid, ns, data) => this.deps.extStore.setSessionData(sid, ns, data),
      deleteExtData: (sid, ns) => this.deps.extStore.deleteSessionData(sid, ns),
      listTables: (sid) => this.deps.extStore.listTables(sid),
      getTable: (sid, tableId) => this.deps.extStore.getTable(sid, tableId),
      upsertTableMeta: (sid, tableId, meta) => this.deps.extStore.upsertTableMeta(sid, tableId, meta),
      insertTableRow: (sid, tableId, data, opts) => this.deps.extStore.insertTableRow(sid, tableId, data, opts),
      updateTableRow: (sid, tableId, rowId, patch, replace) =>
        this.deps.extStore.updateTableRow(sid, tableId, rowId, patch, replace),
      deleteTableRow: (sid, tableId, rowId) => this.deps.extStore.deleteTableRow(sid, tableId, rowId),
      deleteTable: (sid, tableId) => this.deps.extStore.deleteTable(sid, tableId),
      listGlobalNamespaces: () => this.deps.extStore.listGlobalNamespaces(),
      getGlobalSettings: (ns) => this.deps.extStore.getGlobalSettings(ns),
      setGlobalSettings: (ns, data) => this.deps.extStore.setGlobalSettings(ns, data),
      deleteGlobalSettings: (ns) => this.deps.extStore.deleteGlobalSettings(ns),
      callAuxLlm: (req, opts) => callAuxLlm(this.deps.paths, this.deps.libraryStore, req, opts),
    }
  }

  getCapabilities(): ExtCapabilitiesResponse {
    return {
      apiVersion: TAVERN_EXT_API_VERSION,
      pluginVersion: pkg.version,
      hostExtensions: Array.from(this.extensions.values()),
      middlewareCounts: {
        promptProviders: this.promptProviders.length,
        requestTransformers: this.requestTransformers.length,
        streamTransformers: this.streamTransformers.length,
      },
      supportedEvents: Object.values(TAVERN_EXT_EVENT_TYPES),
      endpoints: [
        'GET /api/tavern/ext/capabilities',
        'GET|POST /api/tavern/ext/worldbooks',
        'GET|POST|PUT /api/tavern/ext/worldbooks/:id/entries',
        'PUT|PATCH|DELETE /api/tavern/ext/worldbooks/:id/entries/:entryId',
        'GET /api/tavern/ext/user-scripts',
        'POST /api/tavern/ext/user-scripts/import',
        'PATCH|DELETE /api/tavern/ext/user-scripts/:id',
        'GET /api/tavern/ext/st-extensions',
        'POST /api/tavern/ext/st-extensions/install/git',
        'POST /api/tavern/ext/st-extensions/install/zip',
        'POST /api/tavern/ext/st-extensions/install/local',
        'GET /api/tavern/st-compat/:module.js',
        'GET /api/tavern/ext/sessions/:sid/context',
        'GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/prompts',
        'DELETE /api/tavern/ext/sessions/:sid/prompts/:key',
        'POST /api/tavern/ext/sessions/:sid/variables/patch',
        'GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/data/:namespace',
        'GET /api/tavern/ext/sessions/:sid/tables',
        'GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId',
        'POST /api/tavern/ext/sessions/:sid/tables/:tableId/rows',
        'PUT|POST|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId/rows/:rowId',
        'GET /api/tavern/ext/settings',
        'GET|POST|PUT|DELETE /api/tavern/ext/settings/:namespace',
        'POST /api/tavern/ext/aux-llm',
      ],
    }
  }

  registerExtension(manifest: ExtHostManifest): () => void {
    const id = String(manifest?.id || '').trim()
    if (!id) throw new Error('registerExtension 需要非空 id')
    const clean: ExtHostManifest = {
      id,
      name: String(manifest.name || id).trim(),
      ...(manifest.version ? { version: String(manifest.version) } : {}),
      ...(manifest.description ? { description: String(manifest.description) } : {}),
      ...(manifest.author ? { author: String(manifest.author) } : {}),
      ...(Array.isArray(manifest.capabilities) ? { capabilities: manifest.capabilities.map(String) } : {}),
    }
    this.extensions.set(id, clean)
    return () => {
      if (this.extensions.get(id) === clean) {
        this.extensions.delete(id)
      }
    }
  }

  private addMiddleware<T>(list: Array<RegisteredMiddleware<T>>, id: string, fn: T, order = 100): () => void {
    const cleanedId = String(id || '').trim()
    if (!cleanedId) throw new Error('middleware id 不能为空')
    const entry: RegisteredMiddleware<T> = {
      id: cleanedId,
      order: Number.isFinite(order) ? Math.round(order) : 100,
      fn,
    }
    const existingIdx = list.findIndex((item) => item.id === cleanedId)
    if (existingIdx >= 0) list.splice(existingIdx, 1)
    list.push(entry)
    list.sort((a, b) => a.order - b.order)
    return () => {
      const idx = list.indexOf(entry)
      if (idx >= 0) list.splice(idx, 1)
    }
  }

  registerPromptProvider(id: string, fn: TavernPromptProviderFn, order = 100): () => void {
    return this.addMiddleware(this.promptProviders, id, fn, order)
  }

  registerRequestTransformer(id: string, fn: TavernRequestTransformerFn, order = 100): () => void {
    return this.addMiddleware(this.requestTransformers, id, fn, order)
  }

  registerStreamTransformer(id: string, fn: TavernStreamTransformerFn, order = 100): () => void {
    return this.addMiddleware(this.streamTransformers, id, fn, order)
  }

  on(event: TavernHostExtEvent, listener: (payload: Record<string, unknown>) => void): () => void {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
    }
  }

  emit(event: TavernHostExtEvent, payload: Record<string, unknown>): void {
    const set = this.listeners.get(event)
    if (!set || set.size === 0) return
    for (const fn of Array.from(set)) {
      try {
        fn(payload)
      } catch (err) {
        appendPluginLog(this.deps.paths, 'WARN', `Extension listener error (${event})`, err)
      }
    }
  }

  setPromptInjection(sessionId: string, req: ExtPromptInjectionUpsertRequest): PromptInjectionEntry[] {
    const list = this.deps.extStore.upsertPromptInjection(sessionId, req)
    this.emit('prompt:injections-changed', { sessionId, injections: list })
    return list
  }

  clearPromptInjection(sessionId: string, key: string): PromptInjectionEntry[] {
    const list = this.deps.extStore.deletePromptInjection(sessionId, key)
    this.emit('prompt:injections-changed', { sessionId, injections: list })
    return list
  }

  clearAllPromptInjections(sessionId: string, namespace?: string): PromptInjectionEntry[] {
    const list = this.deps.extStore.clearPromptInjections(sessionId, namespace)
    this.emit('prompt:injections-changed', { sessionId, injections: list })
    return list
  }

  getSessionContext(sessionId: string, maxMessages = 20): ExtSessionContextResponse {
    const { ctx, paths, libraryStore, sessionStore, extStore } = this.deps
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, null)
    const resources = resolveSessionResources(binding, libraryStore)
    const vars = sessionStore.getVariables(sessionId, resources.card?.initvarData ?? null)
    const memory = sessionStore.getMemory(sessionId)
    const limit = Math.min(Math.max(Math.round(Number(maxMessages) || 20), 1), 100)
    const allMsgs = binding.enabled ? readSessionMessagesFast(ctx, paths, sessionId) : []
    const recentMessages = allMsgs.slice(-limit)

    return {
      sessionId,
      enabled: binding.enabled,
      binding,
      card: resources.card
        ? {
            id: resources.card.id,
            name: resources.card.name,
            description: resources.card.description,
            personality: resources.card.personality,
            scenario: resources.card.scenario,
            firstMessage: resources.card.firstMessage,
            alternateGreetings: resources.card.alternateGreetings,
            tags: resources.card.tags,
            appearancePrompt: resources.card.appearancePrompt,
          }
        : null,
      persona: resources.persona
        ? {
            id: resources.persona.id,
            name: resources.persona.name,
            title: resources.persona.title,
            description: resources.persona.description,
            position: resources.persona.position,
            depth: resources.persona.depth,
          }
        : null,
      writingPreset: resources.writingPreset
        ? {
            id: resources.writingPreset.id,
            name: resources.writingPreset.name,
            moduleCount: resources.writingPreset.modules.length,
          }
        : null,
      worldbooks: resources.worldbooks.map((wb) => ({
        id: wb.id,
        name: wb.name,
        enabled: wb.enabled,
        triggerMode: wb.triggerMode,
        source: wb.source,
        entryCount: wb.entries.length,
      })),
      variables: vars.state,
      variableRevision: vars.revision,
      memories: memory.items,
      recentMessages,
      promptInjections: extStore.listPromptInjections(sessionId),
    }
  }

  listWorldbooksWithEntries(opts?: {
    sessionId?: string
    includeDisabled?: boolean
  }): ExtWorldbookFullView[] {
    const includeDisabled = opts?.includeDisabled === true
    const { ctx, paths, libraryStore, sessionStore } = this.deps
    let books = libraryStore.listWorldbooks()
    if (opts?.sessionId) {
      const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, opts.sessionId, null)
      const resources = resolveSessionResources(binding, libraryStore)
      books = resources.worldbooks
    }
    return books
      .filter((wb) => includeDisabled || wb.enabled)
      .map((wb) => ({
        id: wb.id,
        name: wb.name,
        enabled: wb.enabled,
        triggerMode: wb.triggerMode,
        source: wb.source,
        ...(wb.sourceCardId ? { sourceCardId: wb.sourceCardId } : {}),
        entries: wb.entries
          .filter((e) => includeDisabled || e.enabled)
          .map((e) => ({
            id: e.id,
            name: e.name,
            keys: e.keys,
            ...(e.secondaryKeys ? { secondaryKeys: e.secondaryKeys } : {}),
            content: e.content,
            enabled: e.enabled,
            constant: e.constant,
            order: e.order,
            ...(e.position ? { position: e.position } : {}),
            ...(e.comment ? { comment: e.comment } : {}),
          })),
      }))
  }

  getWorldbookWithEntries(bookId: string, includeDisabled = false): ExtWorldbookFullView | null {
    const wb = this.deps.libraryStore.getWorldbook(bookId)
    if (!wb) return null
    return {
      id: wb.id,
      name: wb.name,
      enabled: wb.enabled,
      triggerMode: wb.triggerMode,
      source: wb.source,
      ...(wb.sourceCardId ? { sourceCardId: wb.sourceCardId } : {}),
      entries: wb.entries
        .filter((e) => includeDisabled || e.enabled)
        .map((e) => ({
          id: e.id,
          name: e.name,
          keys: e.keys,
          ...(e.secondaryKeys ? { secondaryKeys: e.secondaryKeys } : {}),
          content: e.content,
          enabled: e.enabled,
          constant: e.constant,
          order: e.order,
          ...(e.position ? { position: e.position } : {}),
          ...(e.comment ? { comment: e.comment } : {}),
        })),
    }
  }

  patchVariables(sessionId: string, req: ExtVariablesPatchRequest): ExtVariablesPatchResponse {
    if (!req || !req.patch || typeof req.patch !== 'object' || Array.isArray(req.patch)) {
      throw new Error('变量补丁必须是对象')
    }
    const { ctx, paths, libraryStore, sessionStore } = this.deps
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, null)
    const resources = resolveSessionResources(binding, libraryStore)
    sessionStore.getVariables(sessionId, resources.card?.initvarData ?? null)
    const updated =
      req.mode === 'replace'
        ? sessionStore.replaceState(sessionId, req.patch, 'manual')
        : sessionStore.mergePatch(sessionId, req.patch, 'manual')
    return {
      state: updated.state,
      revision: updated.revision,
      diffs: updated.lastDiffs,
    }
  }

  /**
   * Collect all effective prompt injections (persisted + dynamic Host providers)
   * for an enabled Tavern session. Never throws on faulty third-party providers.
   */
  collectEffectiveInjections(
    sessionId: string,
    providerCtx: TavernPromptProviderContext,
  ): PromptInjectionEntry[] {
    const persisted = this.deps.extStore.listPromptInjections(sessionId)
    if (this.promptProviders.length === 0) return persisted

    const merged = new Map<string, PromptInjectionEntry>()
    for (const item of persisted) merged.set(item.key, item)

    for (const provider of this.promptProviders) {
      try {
        const res = provider.fn(providerCtx)
        if (!res) continue
        const items = Array.isArray(res) ? res : [res]
        for (const raw of items) {
          if (!raw || typeof raw !== 'object') continue
          const norm = normalizePromptInjection(raw as ExtPromptInjectionUpsertRequest)
          if (norm.enabled && norm.text.trim()) {
            merged.set(norm.key, norm)
          }
        }
      } catch (err) {
        appendPluginLog(this.deps.paths, 'WARN', `Extension prompt provider failed (${provider.id})`, err)
      }
    }

    return sortPromptInjections(Array.from(merged.values()))
  }

  hasRequestTransformers(): boolean {
    return this.requestTransformers.length > 0
  }

  hasStreamTransformers(): boolean {
    return this.streamTransformers.length > 0
  }

  async applyRequestTransformers(
    request: Record<string, unknown>,
    meta: TavernRequestTransformMeta,
  ): Promise<Record<string, unknown>> {
    if (this.requestTransformers.length === 0) return request
    let current = request
    for (const mw of this.requestTransformers) {
      try {
        const out = await mw.fn(current, meta)
        if (out && typeof out === 'object' && !Array.isArray(out)) {
          current = out
        }
      } catch (err) {
        appendPluginLog(this.deps.paths, 'WARN', `Extension request transformer failed (${mw.id})`, err)
      }
    }
    return current
  }

  wrapStreamTransformers(
    source: AsyncIterable<StreamChunkLike>,
    meta: TavernStreamTransformMeta,
  ): AsyncIterable<StreamChunkLike> {
    if (this.streamTransformers.length === 0) return source
    let stream = source
    for (const mw of this.streamTransformers) {
      try {
        const wrapped = mw.fn(stream, meta)
        if (wrapped && typeof (wrapped as AsyncIterable<StreamChunkLike>)[Symbol.asyncIterator] === 'function') {
          stream = wrapped
        }
      } catch (err) {
        appendPluginLog(this.deps.paths, 'WARN', `Extension stream transformer failed (${mw.id})`, err)
      }
    }
    return stream
  }

  dispose(): void {
    this.extensions.clear()
    this.promptProviders.length = 0
    this.requestTransformers.length = 0
    this.streamTransformers.length = 0
    this.listeners.clear()
  }
}
