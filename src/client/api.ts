/**
 * Typed HTTP API client over `/api/tavern/...` aligned 100% with `src/host/routes.ts`
 * and `src/core/api-contract.ts`.
 */

import type {
  ApiResponse,
  BootstrapPayload,
  CardImportRequest,
  CardImportResponse,
  CardImportUrlRequest,
  CharacterCard,
  ComfyUiEditRequest,
  ComfyUiEditResponse,
  ComfyUiGenerateRequest,
  ComfyUiGenerateResponse,
  ComfyUiSaveCompositeRequest,
  ComfyUiStatusResponse,
  ComfyUiStoryboardRequest,
  ComfyUiStoryboardResponse,
  ComfyUiVideoRequest,
  ComfyUiVideoResponse,
  CompactMemoryRequest,
  CompactMemoryResponse,
  DshProviderInfo,
  DshPresetSyncResponse,
  DshSessionSummary,
  GreetingInsertRequest,
  GreetingInsertResponse,
  InspectorLabRequest,
  InspectorLabResponse,
  LegacyMigrateResponse,
  LibraryBundleImportReport,
  LibraryBundleImportRequest,
  LibraryBundlePayload,
  MacroEvalRequest,
  MacroEvalResponse,
  PlayerPersona,
  RegexRule,
  RenderPreviewRequest,
  RenderPreviewResponse,
  SessionArchiveImportRequest,
  SessionArchiveImportResponse,
  SessionArchivePayload,
  SessionBinding,
  SessionDetailResponse,
  SessionGalleryResponse,
  SessionInspectorResponse,
  SessionLatestParagraphsResponse,
  SessionMemory,
  SessionStreamStatusResponse,
  SummarizeMemoryResponse,
  TavernConfig,
  VariableEditRequest,
  VariableEditResponse,
  Worldbook,
  WorldbookEntry,
  WorldbookEntryPatchResponse,
  WorldbookMetaPatch,
  WorldbookMetaResponse,
  WritingPreset,
} from '../core/api-contract'
import type {
  ExtAuxLlmRequest,
  ExtAuxLlmResponse,
  ExtCapabilitiesResponse,
  ExtPromptInjectionUpsertRequest,
  ExtSessionContextResponse,
  ExtTableRecord,
  ExtTableRow,
  ExtTableSummary,
  ExtVariablesPatchRequest,
  ExtVariablesPatchResponse,
  ExtWorldbookFullView,
  PromptInjectionEntry,
} from '../core/extension-contract'
import type { StExtensionPublicView, UserScriptRecord } from '../core/st-compat'
import type { MemoryItem } from '../core/types'

const API_BASE = '/api/tavern'

function formatHttpError(status: number, serverMsg?: string): string {
  if (serverMsg && serverMsg.trim()) return serverMsg.trim()
  if (status === 408) return '保存请求超时，请重试'
  if (status === 413) return '上传文件体积超出上限，建议压缩图片或分批导入'
  if (status === 404) return '未找到对应资源（可能已被删除），请刷新后重试'
  if (status === 502 || status === 504) return '上游模型服务响应异常或超时，请检查 API 地址、密钥与网络'
  if (status >= 500) return `酒馆本地服务内部错误 (${status})，请查看 plugin.log`
  return `请求失败 (HTTP ${status})`
}

const DEFAULT_TIMEOUT_MS = 18_000
const LONG_TIMEOUT_MS = 90_000
const IMAGE_GEN_TIMEOUT_MS = 300_000
const VIDEO_GEN_TIMEOUT_MS = 600_000

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const isVideoGen = /\/comfyui\/video\b/i.test(path)
  const isImageGen = /\/comfyui\/(?:generate|edit)\b/i.test(path)
  const isLongOp =
    /\/(?:summarize|compact|import|migrate-legacy|aux-llm|st-extensions\/(?:install\/|[^/]+\/update)|comfyui\/(?:storyboard|save-composite))\b/i.test(
      path,
    )
  const timeoutMs = isVideoGen
    ? VIDEO_GEN_TIMEOUT_MS
    : isImageGen
      ? IMAGE_GEN_TIMEOUT_MS
      : isLongOp
        ? LONG_TIMEOUT_MS
        : DEFAULT_TIMEOUT_MS
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer =
    controller && !init?.signal
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : undefined

  let res: Response
  try {
    res = await fetch(`${API_BASE}${path}`, {
      credentials: 'same-origin',
      ...init,
      ...(controller && !init?.signal ? { signal: controller.signal } : {}),
      headers: {
        ...headers,
        ...(init?.headers as Record<string, string> | undefined),
      },
    })
  } catch (err) {
    if (timer !== undefined) window.clearTimeout(timer)
    const raw = err instanceof Error ? err.message : String(err)
    if (/abort/i.test(raw) || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new Error('请求超时，请重试（若持续超时请重启 DSH 或查看 plugin.log）')
    }
    throw new Error('无法连接到 DSH 本地酒馆服务，请确认 DSH 正在运行或刷新页面')
  }

  let text: string
  try {
    text = await res.text()
  } catch (err) {
    if (timer !== undefined) window.clearTimeout(timer)
    const raw = err instanceof Error ? err.message : String(err)
    if (/abort/i.test(raw)) {
      throw new Error('读取服务响应超时，请重试')
    }
    throw new Error('读取酒馆服务响应失败，请重试')
  } finally {
    if (timer !== undefined) window.clearTimeout(timer)
  }

  let parsed: ApiResponse<T> | null = null
  try {
    parsed = text ? (JSON.parse(text) as ApiResponse<T>) : null
  } catch {
    throw new Error(formatHttpError(res.status, `接口返回非 JSON 响应 (${res.status})`))
  }

  if (!res.ok || !parsed || !parsed.ok) {
    const serverMsg = parsed && !parsed.ok && parsed.error ? parsed.error : undefined
    throw new Error(formatHttpError(res.status, serverMsg))
  }
  return parsed.data
}

function enc(id: string): string {
  return encodeURIComponent(id)
}

export interface RegexTestResponse {
  text: string
  appliedCount: number
  appliedIds: string[]
  statusBarHtml: string | null
}

export const api = {
  // Bootstrap & Environment
  bootstrap(lite = true): Promise<BootstrapPayload> {
    return request<BootstrapPayload>(lite ? '/bootstrap?lite=1' : '/bootstrap')
  },
  listProviders(): Promise<DshProviderInfo[]> {
    return request<DshProviderInfo[]>('/providers')
  },
  listSessions(): Promise<DshSessionSummary[]> {
    return request<DshSessionSummary[]>('/sessions')
  },
  getSessionDetail(sid: string): Promise<SessionDetailResponse> {
    return request<SessionDetailResponse>(`/sessions/${enc(sid)}`)
  },
  updateSessionBinding(sid: string, patch: Partial<SessionBinding>): Promise<SessionDetailResponse> {
    return request<SessionDetailResponse>(`/sessions/${enc(sid)}/binding`, {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },

  // Character Cards
  getCard(id: string): Promise<CharacterCard> {
    return request<CharacterCard>(`/cards/${enc(id)}`)
  },
  createCard(card: Partial<CharacterCard> & { name: string }): Promise<CharacterCard> {
    return request<CharacterCard>('/cards', {
      method: 'POST',
      body: JSON.stringify(card),
    })
  },
  updateCard(id: string, patch: Partial<CharacterCard>): Promise<CharacterCard> {
    return request<CharacterCard>(`/cards/${enc(id)}`, {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  deleteCard(id: string): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(`/cards/${enc(id)}`, {
      method: 'DELETE',
    })
  },
  importCard(req: CardImportRequest): Promise<CardImportResponse> {
    return request<CardImportResponse>('/cards/import', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  importCardFromUrl(req: CardImportUrlRequest): Promise<CardImportResponse> {
    return request<CardImportResponse>('/cards/import-url', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  exportCardUrl(id: string): string {
    return `${API_BASE}/cards/${enc(id)}/export?raw=1`
  },

  // Worldbooks
  getWorldbook(id: string): Promise<Worldbook> {
    return request<Worldbook>(`/worldbooks/${enc(id)}`)
  },
  createWorldbook(book: Partial<Worldbook> & { name: string }): Promise<Worldbook> {
    return request<Worldbook>('/worldbooks', {
      method: 'POST',
      body: JSON.stringify(book),
    })
  },
  updateWorldbook(id: string, patch: Partial<Worldbook>): Promise<Worldbook> {
    return request<Worldbook>(`/worldbooks/${enc(id)}`, {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  updateWorldbookMeta(id: string, patch: WorldbookMetaPatch): Promise<WorldbookMetaResponse> {
    return request<WorldbookMetaResponse>(`/worldbooks/${enc(id)}/meta`, {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  updateWorldbookEntry(
    bookId: string,
    entryId: string,
    patch: Partial<WorldbookEntry>,
  ): Promise<WorldbookEntryPatchResponse> {
    return request<WorldbookEntryPatchResponse>(`/worldbooks/${enc(bookId)}/entries/${enc(entryId)}`, {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  deleteWorldbook(id: string): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(`/worldbooks/${enc(id)}`, {
      method: 'DELETE',
    })
  },
  importWorldbook(json: unknown, name?: string): Promise<Worldbook[]> {
    let body: { data?: unknown; jsonText?: string; name?: string }
    if (typeof json === 'string') {
      try {
        body = { data: JSON.parse(json.replace(/^\uFEFF/, '')), name }
      } catch {
        body = { jsonText: json, name }
      }
    } else {
      body = { data: json, name }
    }
    return request<Worldbook[]>('/worldbooks/import', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  exportWorldbookUrl(id: string): string {
    return `${API_BASE}/worldbooks/${enc(id)}/export?raw=1`
  },

  // Writing Presets
  getPreset(id: string): Promise<WritingPreset> {
    return request<WritingPreset>(`/presets/${enc(id)}`)
  },
  createPreset(preset: Partial<WritingPreset> & { name: string }): Promise<WritingPreset> {
    return request<WritingPreset>('/presets', {
      method: 'POST',
      body: JSON.stringify(preset),
    })
  },
  updatePreset(id: string, patch: Partial<WritingPreset>): Promise<WritingPreset> {
    return request<WritingPreset>(`/presets/${enc(id)}`, {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  deletePreset(id: string): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(`/presets/${enc(id)}`, {
      method: 'DELETE',
    })
  },
  importPreset(json: unknown, name?: string): Promise<WritingPreset> {
    let body: { data?: unknown; jsonText?: string; name?: string }
    if (typeof json === 'string') {
      try {
        body = { data: JSON.parse(json.replace(/^\uFEFF/, '')), name }
      } catch {
        body = { jsonText: json, name }
      }
    } else {
      body = { data: json, name }
    }
    return request<WritingPreset>('/presets/import', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  // Player Personas
  createPersona(persona: Partial<PlayerPersona> & { name: string }): Promise<PlayerPersona> {
    return request<PlayerPersona>('/personas', {
      method: 'POST',
      body: JSON.stringify(persona),
    })
  },
  updatePersona(id: string, patch: Partial<PlayerPersona>): Promise<PlayerPersona> {
    return request<PlayerPersona>(`/personas/${enc(id)}`, {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  deletePersona(id: string): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(`/personas/${enc(id)}`, {
      method: 'DELETE',
    })
  },

  // Regex Rules
  createRegex(rule: Partial<RegexRule> & { findRegex: string }): Promise<RegexRule> {
    return request<RegexRule>('/regex', {
      method: 'POST',
      body: JSON.stringify(rule),
    })
  },
  updateRegex(id: string, patch: Partial<RegexRule>): Promise<RegexRule> {
    return request<RegexRule>(`/regex/${enc(id)}`, {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  deleteRegex(id: string): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(`/regex/${enc(id)}`, {
      method: 'DELETE',
    })
  },
  testRegex(rule: RegexRule, sample: string): Promise<RegexTestResponse> {
    const mode = rule.promptOnly && !rule.markdownOnly ? 'prompt' : 'display'
    const placement = Array.isArray(rule.placement) && rule.placement.length > 0 ? rule.placement[0]! : 2
    return request<RegexTestResponse>('/regex/test', {
      method: 'POST',
      body: JSON.stringify({
        rule: { ...rule, disabled: false },
        text: sample,
        mode,
        placement,
      }),
    })
  },

  // Global Config, DSH Preset Sync, Migration & Backup
  updateConfig(patch: Partial<TavernConfig>): Promise<TavernConfig> {
    return request<TavernConfig>('/config', {
      method: 'POST',
      body: JSON.stringify(patch),
    })
  },
  syncDshPreset(enabled: boolean): Promise<DshPresetSyncResponse> {
    return request<DshPresetSyncResponse>('/dsh-preset/sync', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    })
  },
  cleanLegacyDshPresets(): Promise<DshPresetSyncResponse> {
    return request<DshPresetSyncResponse>('/dsh-preset/clean-legacy', {
      method: 'POST',
      body: JSON.stringify({}),
    })
  },
  migrateLegacy(): Promise<LegacyMigrateResponse> {
    return request<LegacyMigrateResponse>('/migrate-legacy', {
      method: 'POST',
      body: JSON.stringify({}),
    })
  },
  backupUrl(): string {
    return `${API_BASE}/backup`
  },
  getBackup(): Promise<Record<string, unknown>> {
    return request<Record<string, unknown>>('/backup')
  },
  exportLibraryBundle(): Promise<LibraryBundlePayload> {
    return request<LibraryBundlePayload>('/bundle/export')
  },
  importLibraryBundle(req: LibraryBundleImportRequest): Promise<LibraryBundleImportReport> {
    return request<LibraryBundleImportReport>('/bundle/import', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  exportSessionArchive(sid: string): Promise<SessionArchivePayload> {
    return request<SessionArchivePayload>(`/sessions/${enc(sid)}/archive`)
  },
  importSessionArchive(
    sid: string,
    req: SessionArchiveImportRequest,
  ): Promise<SessionArchiveImportResponse> {
    return request<SessionArchiveImportResponse>(`/sessions/${enc(sid)}/archive`, {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },

  // Session Variables, Memory & Greetings
  editSessionVariables(sid: string, req: VariableEditRequest): Promise<VariableEditResponse> {
    return request<VariableEditResponse>(`/sessions/${enc(sid)}/variables`, {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  addMemory(sid: string, content: string): Promise<{ added: MemoryItem; memory: SessionMemory }> {
    return request<{ added: MemoryItem; memory: SessionMemory }>(`/sessions/${enc(sid)}/memory`, {
      method: 'POST',
      body: JSON.stringify({ content, source: 'manual' }),
    })
  },
  deleteMemory(sid: string, itemId: string): Promise<{ deleted: boolean; memory: SessionMemory }> {
    return request<{ deleted: boolean; memory: SessionMemory }>(
      `/sessions/${enc(sid)}/memory/${enc(itemId)}`,
      {
        method: 'DELETE',
      },
    )
  },
  summarizeMemory(sid: string): Promise<SummarizeMemoryResponse> {
    return request<SummarizeMemoryResponse>(`/sessions/${enc(sid)}/memory/summarize`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
  },
  compactMemory(sid: string, req: CompactMemoryRequest = {}): Promise<CompactMemoryResponse> {
    return request<CompactMemoryResponse>(`/sessions/${enc(sid)}/memory/compact`, {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  getSessionInspector(sid: string): Promise<SessionInspectorResponse> {
    return request<SessionInspectorResponse>(`/sessions/${enc(sid)}/inspector`)
  },
  getSessionStreamStatus(sid: string): Promise<SessionStreamStatusResponse> {
    return request<SessionStreamStatusResponse>(`/sessions/${enc(sid)}/stream-status`)
  },
  dismissSessionStreamStatus(
    sid: string,
    diagId?: string,
  ): Promise<{ dismissed: boolean; sessionId: string }> {
    const qs = diagId ? `?id=${encodeURIComponent(diagId)}` : ''
    return request<{ dismissed: boolean; sessionId: string }>(
      `/sessions/${enc(sid)}/stream-status${qs}`,
      { method: 'DELETE' },
    )
  },
  clearSessionInspector(sid: string): Promise<{ cleared: boolean; sessionId: string }> {
    return request<{ cleared: boolean; sessionId: string }>(`/sessions/${enc(sid)}/inspector`, {
      method: 'DELETE',
    })
  },
  runInspectorLab(req: InspectorLabRequest): Promise<InspectorLabResponse> {
    return request<InspectorLabResponse>('/inspector/lab', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },

  // Local ComfyUI Illustration & Session Gallery
  getComfyUiStatus(baseUrl?: string): Promise<ComfyUiStatusResponse> {
    const qs = baseUrl ? `?baseUrl=${encodeURIComponent(baseUrl)}` : ''
    return request<ComfyUiStatusResponse>(`/comfyui/status${qs}`)
  },
  generateComfyUiImage(req: ComfyUiGenerateRequest): Promise<ComfyUiGenerateResponse> {
    return request<ComfyUiGenerateResponse>('/comfyui/generate', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  editComfyUiImage(req: ComfyUiEditRequest): Promise<ComfyUiEditResponse> {
    return request<ComfyUiEditResponse>('/comfyui/edit', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  generateComfyUiVideo(req: ComfyUiVideoRequest): Promise<ComfyUiVideoResponse> {
    return request<ComfyUiVideoResponse>('/comfyui/video', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  buildComfyUiStoryboard(req: ComfyUiStoryboardRequest): Promise<ComfyUiStoryboardResponse> {
    return request<ComfyUiStoryboardResponse>('/comfyui/storyboard', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  saveComfyUiComposite(req: ComfyUiSaveCompositeRequest): Promise<{ image: ComfyUiGenerateResponse['image'] }> {
    return request<{ image: ComfyUiGenerateResponse['image'] }>('/comfyui/save-composite', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  getSessionLatestParagraphs(sid: string): Promise<SessionLatestParagraphsResponse> {
    return request<SessionLatestParagraphsResponse>(`/sessions/${enc(sid)}/latest-paragraphs`)
  },
  getSessionGallery(sid: string): Promise<SessionGalleryResponse> {
    return request<SessionGalleryResponse>(`/sessions/${enc(sid)}/gallery`)
  },
  deleteSessionGalleryImage(
    sid: string,
    imageId: string,
  ): Promise<{ deleted: boolean; sessionId: string; images: SessionGalleryResponse['images'] }> {
    return request<{ deleted: boolean; sessionId: string; images: SessionGalleryResponse['images'] }>(
      `/sessions/${enc(sid)}/gallery/${enc(imageId)}`,
      { method: 'DELETE' },
    )
  },
  prepareGreeting(sid: string, req: GreetingInsertRequest): Promise<GreetingInsertResponse> {
    return request<GreetingInsertResponse>(`/sessions/${enc(sid)}/greeting`, {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },

  // Macros & Render Preview
  evalMacros(req: MacroEvalRequest): Promise<MacroEvalResponse> {
    return request<MacroEvalResponse>('/macros/eval', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  renderPreview(req: RenderPreviewRequest): Promise<RenderPreviewResponse> {
    return request<RenderPreviewResponse>('/render', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },

  // Extension Compatibility API (`/api/tavern/ext/*`)
  getExtCapabilities(): Promise<ExtCapabilitiesResponse> {
    return request<ExtCapabilitiesResponse>('/ext/capabilities')
  },
  getExtSessionContext(sid: string, maxMessages = 20): Promise<ExtSessionContextResponse> {
    return request<ExtSessionContextResponse>(
      `/ext/sessions/${enc(sid)}/context?maxMessages=${encodeURIComponent(String(maxMessages))}`,
    )
  },
  listExtPrompts(sid: string): Promise<{ sessionId: string; injections: PromptInjectionEntry[] }> {
    return request<{ sessionId: string; injections: PromptInjectionEntry[] }>(
      `/ext/sessions/${enc(sid)}/prompts`,
    )
  },
  upsertExtPrompt(
    sid: string,
    req: ExtPromptInjectionUpsertRequest,
  ): Promise<{ sessionId: string; injections: PromptInjectionEntry[] }> {
    return request<{ sessionId: string; injections: PromptInjectionEntry[] }>(
      `/ext/sessions/${enc(sid)}/prompts`,
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
    )
  },
  deleteExtPrompt(
    sid: string,
    key: string,
  ): Promise<{ sessionId: string; injections: PromptInjectionEntry[] }> {
    return request<{ sessionId: string; injections: PromptInjectionEntry[] }>(
      `/ext/sessions/${enc(sid)}/prompts/${enc(key)}`,
      { method: 'DELETE' },
    )
  },
  clearExtPrompts(
    sid: string,
    namespace?: string,
  ): Promise<{ sessionId: string; injections: PromptInjectionEntry[] }> {
    const qs = namespace ? `?namespace=${enc(namespace)}` : ''
    return request<{ sessionId: string; injections: PromptInjectionEntry[] }>(
      `/ext/sessions/${enc(sid)}/prompts${qs}`,
      { method: 'DELETE' },
    )
  },
  patchExtVariables(sid: string, req: ExtVariablesPatchRequest): Promise<ExtVariablesPatchResponse> {
    return request<ExtVariablesPatchResponse>(`/ext/sessions/${enc(sid)}/variables/patch`, {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  getExtSessionData(sid: string, namespace: string): Promise<{ sessionId: string; namespace: string; data: unknown }> {
    return request<{ sessionId: string; namespace: string; data: unknown }>(
      `/ext/sessions/${enc(sid)}/data/${enc(namespace)}`,
    )
  },
  setExtSessionData(
    sid: string,
    namespace: string,
    data: unknown,
  ): Promise<{ sessionId: string; namespace: string; data: unknown }> {
    return request<{ sessionId: string; namespace: string; data: unknown }>(
      `/ext/sessions/${enc(sid)}/data/${enc(namespace)}`,
      {
        method: 'POST',
        body: JSON.stringify({ data }),
      },
    )
  },
  deleteExtSessionData(sid: string, namespace: string): Promise<{ sessionId: string; namespace: string; deleted: boolean }> {
    return request<{ sessionId: string; namespace: string; deleted: boolean }>(
      `/ext/sessions/${enc(sid)}/data/${enc(namespace)}`,
      { method: 'DELETE' },
    )
  },
  listExtGlobalNamespaces(): Promise<{ namespaces: string[] }> {
    return request<{ namespaces: string[] }>('/ext/settings')
  },
  getExtGlobalSettings(namespace: string): Promise<{ namespace: string; data: unknown }> {
    return request<{ namespace: string; data: unknown }>(`/ext/settings/${enc(namespace)}`)
  },
  setExtGlobalSettings(namespace: string, data: unknown): Promise<{ namespace: string; data: unknown }> {
    return request<{ namespace: string; data: unknown }>(`/ext/settings/${enc(namespace)}`, {
      method: 'POST',
      body: JSON.stringify({ data }),
    })
  },
  deleteExtGlobalSettings(namespace: string): Promise<{ namespace: string; deleted: boolean }> {
    return request<{ namespace: string; deleted: boolean }>(`/ext/settings/${enc(namespace)}`, {
      method: 'DELETE',
    })
  },
  callExtAuxLlm(req: ExtAuxLlmRequest): Promise<ExtAuxLlmResponse> {
    return request<ExtAuxLlmResponse>('/ext/aux-llm', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  listExtWorldbooks(opts?: { sessionId?: string; includeDisabled?: boolean }): Promise<{ worldbooks: ExtWorldbookFullView[] }> {
    const params = new URLSearchParams()
    if (opts?.sessionId) params.set('sessionId', opts.sessionId)
    if (opts?.includeDisabled) params.set('includeDisabled', '1')
    const qs = params.toString() ? `?${params.toString()}` : ''
    return request<{ worldbooks: ExtWorldbookFullView[] }>(`/ext/worldbooks${qs}`)
  },
  getExtWorldbookEntries(bookId: string, includeDisabled = false): Promise<ExtWorldbookFullView> {
    const qs = includeDisabled ? '?includeDisabled=1' : ''
    return request<ExtWorldbookFullView>(`/ext/worldbooks/${enc(bookId)}/entries${qs}`)
  },
  listExtTables(sid: string): Promise<{ sessionId: string; tables: ExtTableSummary[] }> {
    return request<{ sessionId: string; tables: ExtTableSummary[] }>(`/ext/sessions/${enc(sid)}/tables`)
  },
  getExtTable(sid: string, tableId: string): Promise<ExtTableRecord> {
    return request<ExtTableRecord>(`/ext/sessions/${enc(sid)}/tables/${enc(tableId)}`)
  },
  upsertExtTableMeta(
    sid: string,
    tableId: string,
    meta: { title?: string; columns?: string[] },
  ): Promise<ExtTableRecord> {
    return request<ExtTableRecord>(`/ext/sessions/${enc(sid)}/tables/${enc(tableId)}`, {
      method: 'POST',
      body: JSON.stringify(meta),
    })
  },
  insertExtTableRow(
    sid: string,
    tableId: string,
    data: Record<string, unknown>,
    opts?: { rowId?: string; title?: string; columns?: string[] },
  ): Promise<{ table: ExtTableRecord; row: ExtTableRow }> {
    return request<{ table: ExtTableRecord; row: ExtTableRow }>(
      `/ext/sessions/${enc(sid)}/tables/${enc(tableId)}/rows`,
      {
        method: 'POST',
        body: JSON.stringify({ data, ...opts }),
      },
    )
  },
  updateExtTableRow(
    sid: string,
    tableId: string,
    rowId: string,
    patch: Record<string, unknown>,
    replace = false,
  ): Promise<{ table: ExtTableRecord; row: ExtTableRow }> {
    return request<{ table: ExtTableRecord; row: ExtTableRow }>(
      `/ext/sessions/${enc(sid)}/tables/${enc(tableId)}/rows/${enc(rowId)}`,
      {
        method: 'POST',
        body: JSON.stringify({ patch, replace }),
      },
    )
  },
  deleteExtTableRow(
    sid: string,
    tableId: string,
    rowId: string,
  ): Promise<{ table: ExtTableRecord; deleted: boolean }> {
    return request<{ table: ExtTableRecord; deleted: boolean }>(
      `/ext/sessions/${enc(sid)}/tables/${enc(tableId)}/rows/${enc(rowId)}`,
      { method: 'DELETE' },
    )
  },
  deleteExtTable(sid: string, tableId: string): Promise<{ sessionId: string; tableId: string; deleted: boolean }> {
    return request<{ sessionId: string; tableId: string; deleted: boolean }>(
      `/ext/sessions/${enc(sid)}/tables/${enc(tableId)}`,
      { method: 'DELETE' },
    )
  },

  // Extension Worldbook Write APIs
  createExtWorldbook(req: { name: string; entries?: Partial<WorldbookEntry>[]; enabled?: boolean }): Promise<ExtWorldbookFullView> {
    return request<ExtWorldbookFullView>('/ext/worldbooks', {
      method: 'POST',
      body: JSON.stringify(req),
    })
  },
  upsertExtWorldbookEntries(
    bookId: string,
    entries: Partial<WorldbookEntry>[],
    replaceAll = false,
  ): Promise<ExtWorldbookFullView> {
    return request<ExtWorldbookFullView>(`/ext/worldbooks/${enc(bookId)}/entries`, {
      method: 'POST',
      body: JSON.stringify({ entries, replaceAll }),
    })
  },
  updateExtWorldbookEntry(
    bookId: string,
    entryId: string,
    patch: Partial<WorldbookEntry>,
  ): Promise<ExtWorldbookFullView> {
    return request<ExtWorldbookFullView>(`/ext/worldbooks/${enc(bookId)}/entries/${enc(entryId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    })
  },
  deleteExtWorldbookEntry(bookId: string, entryId: string): Promise<ExtWorldbookFullView> {
    return request<ExtWorldbookFullView>(`/ext/worldbooks/${enc(bookId)}/entries/${enc(entryId)}`, {
      method: 'DELETE',
    })
  },

  // User-Imported JS-Slash-Runner Scripts
  listUserScripts(): Promise<{ scripts: UserScriptRecord[] }> {
    return request<{ scripts: UserScriptRecord[] }>('/ext/user-scripts')
  },
  importUserScripts(payload: unknown): Promise<{ imported: UserScriptRecord[]; scripts: UserScriptRecord[] }> {
    return request<{ imported: UserScriptRecord[]; scripts: UserScriptRecord[] }>('/ext/user-scripts/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },
  updateUserScript(
    id: string,
    patch: { enabled?: boolean; name?: string; data?: Record<string, unknown> },
  ): Promise<{ script: UserScriptRecord; scripts: UserScriptRecord[] }> {
    return request<{ script: UserScriptRecord; scripts: UserScriptRecord[] }>(`/ext/user-scripts/${enc(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },
  deleteUserScript(id: string): Promise<{ id: string; deleted: boolean; scripts: UserScriptRecord[] }> {
    return request<{ id: string; deleted: boolean; scripts: UserScriptRecord[] }>(`/ext/user-scripts/${enc(id)}`, {
      method: 'DELETE',
    })
  },

  // User-Installed SillyTavern Third-Party Extensions
  listStExtensions(): Promise<{ extensions: StExtensionPublicView[] }> {
    return request<{ extensions: StExtensionPublicView[] }>('/ext/st-extensions')
  },
  installStExtensionGit(
    url: string,
    branch?: string,
  ): Promise<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }> {
    return request<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }>(
      '/ext/st-extensions/install/git',
      {
        method: 'POST',
        body: JSON.stringify({ url, branch }),
      },
    )
  },
  installStExtensionLocal(
    localPath: string,
  ): Promise<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }> {
    return request<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }>(
      '/ext/st-extensions/install/local',
      {
        method: 'POST',
        body: JSON.stringify({ path: localPath }),
      },
    )
  },
  installStExtensionZip(
    filename: string,
    base64: string,
  ): Promise<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }> {
    return request<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }>(
      '/ext/st-extensions/install/zip',
      {
        method: 'POST',
        body: JSON.stringify({ filename, base64 }),
      },
    )
  },
  updateStExtensionGit(
    id: string,
  ): Promise<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }> {
    return request<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }>(
      `/ext/st-extensions/${enc(id)}/update`,
      { method: 'POST' },
    )
  },
  setStExtensionEnabled(
    id: string,
    enabled: boolean,
  ): Promise<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }> {
    return request<{ extension: StExtensionPublicView; extensions: StExtensionPublicView[] }>(
      `/ext/st-extensions/${enc(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      },
    )
  },
  uninstallStExtension(
    id: string,
  ): Promise<{ id: string; deleted: boolean; extensions: StExtensionPublicView[] }> {
    return request<{ id: string; deleted: boolean; extensions: StExtensionPublicView[] }>(
      `/ext/st-extensions/${enc(id)}`,
      { method: 'DELETE' },
    )
  },
}
