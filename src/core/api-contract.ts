/**
 * Shared HTTP API contract between src/host/routes.ts and src/client/api.ts.
 *
 * Every endpoint sits under `/api/tavern/` (single Cordis prefix registration).
 */

import type {
  AssembledPrompt,
  BootstrapPayload,
  CardImportInspection,
  CharacterCard,
  DshSessionSummary,
  MemoryItem,
  ParsedStatusFallback,
  PlayerPersona,
  RegexRule,
  SessionBinding,
  SessionMemory,
  SessionVariables,
  TavernConfig,
  Worldbook,
  WritingPreset,
} from './types'

export interface ApiOk<T> {
  ok: true
  data: T
}

export interface ApiErr {
  ok: false
  error: string
}

export type ApiResponse<T> = ApiOk<T> | ApiErr

export interface DshProviderInfo {
  id: string
  name: string
  baseUrl: string
  models: string[]
  hasKey: boolean
}

export interface SessionDetailResponse {
  sessionId: string
  binding: SessionBinding
  card: CharacterCard | null
  writingPreset: WritingPreset | null
  persona: PlayerPersona | null
  worldbooks: Worldbook[]
  variables: SessionVariables
  memory: SessionMemory
  greetings: string[]
  defaultGreetingIndex: number
  promptPreview: AssembledPrompt
  activeRegexRules: RegexRule[]
}

export interface CardImportRequest {
  /** Base64 encoded PNG or raw JSON string */
  fileName: string
  fileBase64?: string
  jsonText?: string
  /** When true, only inspect and return preview without persisting */
  dryRun?: boolean
  importEmbeddedWorldbook?: boolean
}

export interface CardImportResponse {
  inspection: CardImportInspection
  saved?: boolean
  card?: CharacterCard
  embeddedWorldbook?: Worldbook | null
}

export interface VariableEditRequest {
  mode: 'merge' | 'replace' | 'reset' | 'extract' | 'generate'
  patch?: Record<string, unknown>
  state?: Record<string, unknown>
  messageText?: string
  floor?: number
  source?: 'manual' | 'message' | 'card-write'
}

export interface VariableEditResponse {
  variables: SessionVariables
  generatedBlock?: string
}

export interface GreetingInsertRequest {
  index?: number
  replace?: boolean
}

export interface GreetingInsertResponse {
  inserted: boolean
  replaced: boolean
  index: number
  text: string
  note?: string
}

export interface SummarizeMemoryResponse {
  added: MemoryItem
  memory: SessionMemory
}

export interface LegacyMigrateResponse {
  cardsImported: number
  worldbooksImported: number
  presetsImported: number
  personasImported: number
  regexImported: number
  notes: string[]
}

export interface DshPresetSyncResponse {
  declared: boolean
  profileDir: string | null
  cleanedBlocks?: number
  cleanedSkills?: string[]
  legacyRemaining?: number
  note: string
}

export interface RenderPreviewRequest {
  sessionId: string
  text: string
  depth?: number
}

export interface RenderPreviewResponse {
  text: string
  appliedCount: number
  statusBarHtml: string | null
  fallback: ParsedStatusFallback | null
}

export interface MacroEvalRequest {
  text: string
  user?: string
  char?: string
  persona?: string
}

export interface MacroEvalResponse {
  output: string
}

export type {
  BootstrapPayload,
  DshSessionSummary,
  CharacterCard,
  Worldbook,
  WritingPreset,
  PlayerPersona,
  RegexRule,
  TavernConfig,
  SessionBinding,
  SessionVariables,
  SessionMemory,
}
