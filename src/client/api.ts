/**
 * Typed HTTP API client over `/api/tavern/...` aligned 100% with `src/host/routes.ts`
 * and `src/core/api-contract.ts`.
 */

import type {
  ApiResponse,
  BootstrapPayload,
  CardImportRequest,
  CardImportResponse,
  CharacterCard,
  DshProviderInfo,
  DshPresetSyncResponse,
  DshSessionSummary,
  GreetingInsertRequest,
  GreetingInsertResponse,
  LegacyMigrateResponse,
  MacroEvalRequest,
  MacroEvalResponse,
  PlayerPersona,
  RegexRule,
  RenderPreviewRequest,
  RenderPreviewResponse,
  SessionBinding,
  SessionDetailResponse,
  SessionMemory,
  SummarizeMemoryResponse,
  TavernConfig,
  VariableEditRequest,
  VariableEditResponse,
  Worldbook,
  WritingPreset,
} from '../core/api-contract'
import type { MemoryItem } from '../core/types'

const API_BASE = '/api/tavern'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...headers,
      ...(init?.headers as Record<string, string> | undefined),
    },
  })

  const text = await res.text()
  let parsed: ApiResponse<T> | null = null
  try {
    parsed = text ? (JSON.parse(text) as ApiResponse<T>) : null
  } catch {
    throw new Error(`接口返回非 JSON 响应 (${res.status})`)
  }

  if (!res.ok || !parsed || !parsed.ok) {
    const msg = parsed && !parsed.ok && parsed.error ? parsed.error : `请求失败 (${res.status})`
    throw new Error(msg)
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
  bootstrap(): Promise<BootstrapPayload> {
    return request<BootstrapPayload>('/bootstrap')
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
      method: 'PUT',
      body: JSON.stringify(patch),
    })
  },

  // Character Cards
  createCard(card: Partial<CharacterCard> & { name: string }): Promise<CharacterCard> {
    return request<CharacterCard>('/cards', {
      method: 'POST',
      body: JSON.stringify(card),
    })
  },
  updateCard(id: string, patch: Partial<CharacterCard>): Promise<CharacterCard> {
    return request<CharacterCard>(`/cards/${enc(id)}`, {
      method: 'PUT',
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
  exportCardUrl(id: string): string {
    return `${API_BASE}/cards/${enc(id)}/export?raw=1`
  },

  // Worldbooks
  createWorldbook(book: Partial<Worldbook> & { name: string }): Promise<Worldbook> {
    return request<Worldbook>('/worldbooks', {
      method: 'POST',
      body: JSON.stringify(book),
    })
  },
  updateWorldbook(id: string, patch: Partial<Worldbook>): Promise<Worldbook> {
    return request<Worldbook>(`/worldbooks/${enc(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    })
  },
  deleteWorldbook(id: string): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(`/worldbooks/${enc(id)}`, {
      method: 'DELETE',
    })
  },
  importWorldbook(json: unknown, name?: string): Promise<Worldbook[]> {
    const body = typeof json === 'string' ? { jsonText: json, name } : { data: json, name }
    return request<Worldbook[]>('/worldbooks/import', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
  exportWorldbookUrl(id: string): string {
    return `${API_BASE}/worldbooks/${enc(id)}/export?raw=1`
  },

  // Writing Presets
  createPreset(preset: Partial<WritingPreset> & { name: string }): Promise<WritingPreset> {
    return request<WritingPreset>('/presets', {
      method: 'POST',
      body: JSON.stringify(preset),
    })
  },
  updatePreset(id: string, patch: Partial<WritingPreset>): Promise<WritingPreset> {
    return request<WritingPreset>(`/presets/${enc(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    })
  },
  deletePreset(id: string): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(`/presets/${enc(id)}`, {
      method: 'DELETE',
    })
  },
  importPreset(json: unknown, name?: string): Promise<WritingPreset> {
    const body = typeof json === 'string' ? { jsonText: json, name } : { data: json, name }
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
      method: 'PUT',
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
      method: 'PUT',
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
      method: 'PUT',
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
}
