/**
 * Shared HTTP API contract between src/host/routes.ts and src/client/api.ts.
 *
 * Every endpoint sits under `/api/tavern/` (single Cordis prefix registration).
 */

import type {
  AssembledPrompt,
  AuthorNotePosition,
  AuthorNoteRole,
  BootstrapPayload,
  BundleCategoryCounts,
  BundleConflictStrategy,
  CardImportInspection,
  CharacterCard,
  ComfyUiConfig,
  ComfyUiWorkflowMode,
  DshSessionSummary,
  GalleryImageRecord,
  LibraryBundlePayload,
  MemoryItem,
  ParsedStatusFallback,
  PlayerPersona,
  PromptSectionStats,
  RegexRule,
  RegexTraceStep,
  RequestTraceEntry,
  SessionArchivePayload,
  SessionBinding,
  SessionMemory,
  SessionVariables,
  StreamDiagnostic,
  StreamOutcomeKind,
  TavernConfig,
  Worldbook,
  WorldbookEntry,
  WorldbookTraceReport,
  WorldbookTraceStatus,
  WorldbookTriggerMode,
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
  lastStreamDiagnostic?: StreamDiagnostic | null
}

export interface CardImportRequest {
  /** Base64 encoded PNG or raw JSON string */
  fileName: string
  fileBase64?: string
  jsonText?: string
  /** Optional pre-extracted compact portrait thumbnail (`data:image/(png|jpeg|webp);base64,...`) */
  avatarDataUrl?: string
  /** When true, only inspect and return preview without persisting */
  dryRun?: boolean
  importEmbeddedWorldbook?: boolean
}

export interface CardImportUrlRequest {
  /** Direct HTTPS URL to a SillyTavern PNG or JSON character card (e.g. Discord attachment URL) */
  url: string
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
  mode: 'merge' | 'replace' | 'reset' | 'extract' | 'generate' | 'rollback'
  patch?: Record<string, unknown>
  state?: Record<string, unknown>
  messageText?: string
  floor?: number
  source?: 'manual' | 'message' | 'card-write' | 'rollback'
  /** Target snapshot ID when mode === 'rollback' */
  snapshotId?: string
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

export interface SessionInspectorResponse {
  sessionId: string
  traces: RequestTraceEntry[]
  diagnostics?: StreamDiagnostic[]
  worldbookTrace: WorldbookTraceReport
  promptStats: PromptSectionStats
}

export interface InspectorLabRequest {
  sessionId?: string
  sampleText: string
  mode?: 'display' | 'prompt'
  placement?: 1 | 2
  depth?: number
  testEjs?: string
  testWorldbookInput?: string
}

export interface InspectorLabArtifact {
  ruleId: string
  ruleName: string
  dialect: string
  position: 'top' | 'bottom'
  chars: number
  html: string
}

export interface InspectorLabSemanticSummary {
  thinkingCount: number
  summaryCount: number
  commentCount: number
  optionCount: number
  options: string[]
  cleanedStoryChars: number
}

export interface InspectorLabResponse {
  regexSteps: RegexTraceStep[]
  appliedCount: number
  finalText: string
  statusBarHtml: string | null
  renderedArtifacts: InspectorLabArtifact[]
  fallback: ParsedStatusFallback | null
  semanticSummary: InspectorLabSemanticSummary
  ejsOutput?: string
  worldbookTrace?: WorldbookTraceReport
}

export interface LibraryBundleImportRequest {
  bundle: unknown
  strategy?: BundleConflictStrategy
  includeConfig?: boolean
  dryRun?: boolean
}

export interface LibraryBundleImportReport {
  dryRun: boolean
  strategy: BundleConflictStrategy
  counts: {
    cards: BundleCategoryCounts
    worldbooks: BundleCategoryCounts
    presets: BundleCategoryCounts
    personas: BundleCategoryCounts
    regexRules: BundleCategoryCounts
  }
  configUpdated: boolean
  warnings: string[]
}

export interface SessionArchiveImportRequest {
  archive: unknown
  includeBinding?: boolean
  includeVariables?: boolean
  includeMemory?: boolean
}

export interface SessionArchiveImportResponse {
  sessionId: string
  bindingRestored: boolean
  variablesRestored: boolean
  memoryRestored: boolean
  warnings: string[]
  detail: SessionDetailResponse
}

export interface CompactMemoryRequest {
  keepLatest?: number
}

export interface CompactMemoryResponse {
  compactedCount: number
  added: MemoryItem
  memory: SessionMemory
}

export interface WorldbookMetaPatch {
  name?: string
  description?: string
  enabled?: boolean
  triggerMode?: WorldbookTriggerMode
}

export interface WorldbookMetaResponse {
  id: string
  name: string
  description?: string
  enabled: boolean
  triggerMode: WorldbookTriggerMode
  updatedAt: number
}

export interface WorldbookEntryPatchResponse {
  worldbookId: string
  entry: WorldbookEntry
  updatedAt: number
}

export interface ComfyUiDeviceInfo {
  name: string
  type: string
  vramTotalMb: number
  vramFreeMb: number
}

export interface ComfyUiStatusResponse {
  connected: boolean
  baseUrl: string
  comfyuiVersion?: string
  pytorchVersion?: string
  devices: ComfyUiDeviceInfo[]
  queueRunning?: number
  queuePending?: number
  error?: string
}

export interface ComfyUiGenerateRequest {
  /** Session ID (or '__test__' for workspace test renders) */
  sessionId?: string
  /** Explicit visual prompt override (optional when messageText is given) */
  prompt?: string
  /** Raw assistant story text to distill into an illustration prompt */
  messageText?: string
  /** Optional FNV-1a message signature to bind image to a specific chat message */
  messageSig?: string
  /** Optional negative prompt override */
  negativePrompt?: string
  /** Optional workflow mode override ('qwen-image-2.1-turbo' | 'qwen-image-2.1-standard' | 'custom') */
  workflowMode?: ComfyUiWorkflowMode
  /** Optional sampling steps override (used by qwen-image-2.1-standard) */
  steps?: number
  /** Optional dimensions override */
  width?: number
  height?: number
  /** Optional seed override (random if omitted) */
  seed?: number
  /** Override whether to refine prompt with Summary LLM */
  useLlmRefine?: boolean
}

export interface ComfyUiGenerateResponse {
  image: GalleryImageRecord
  elapsedMs: number
  refinedByLlm: boolean
}

export interface ComfyUiEditRequest {
  sessionId: string
  /** Existing gallery image ID in this session to edit */
  sourceImageId: string
  /** Natural-language Chinese/English edit instruction */
  prompt: string
  negativePrompt?: string
  /** Reference image encoding resolution (0 = original size, default 768) */
  resolution?: number
  seed?: number
}

export interface ComfyUiEditResponse {
  image: GalleryImageRecord
  elapsedMs: number
}

export interface ComfyUiVideoRequest {
  sessionId: string
  /** Optional existing gallery image ID for Image-to-Video (omit for Text-to-Video) */
  sourceImageId?: string
  /** Motion / scene prompt (optional when messageText or source image is provided) */
  prompt?: string
  messageText?: string
  messageSig?: string
  negativePrompt?: string
  width?: number
  height?: number
  frames?: number
  steps?: number
  fps?: number
  seed?: number
}

export interface ComfyUiVideoResponse {
  video: GalleryImageRecord
  elapsedMs: number
}

export interface ComfyUiStoryboardRequest {
  sessionId?: string
  text: string
  panelCount: 4 | 9
  useLlm?: boolean
}

export interface ComfyUiStoryboardPanel {
  index: number
  prompt: string
  caption: string
}

export interface ComfyUiStoryboardResponse {
  panels: ComfyUiStoryboardPanel[]
  refinedByLlm: boolean
}

export interface ComfyUiSaveCompositeRequest {
  sessionId: string
  fileBase64: string
  prompt: string
  negativePrompt?: string
  width: number
  height: number
  seed?: number
  messageSig?: string
  messageSnippet?: string
}

export interface SessionGalleryResponse {
  sessionId: string
  images: GalleryImageRecord[]
}

export interface SessionLatestParagraphsResponse {
  sessionId: string
  rawText: string
  paragraphs: string[]
}

export interface SessionStreamStatusResponse {
  sessionId: string
  diagnostic: StreamDiagnostic | null
  lastUserMessage: string
}

export type {
  AuthorNotePosition,
  AuthorNoteRole,
  BootstrapPayload,
  BundleCategoryCounts,
  BundleConflictStrategy,
  ComfyUiConfig,
  ComfyUiWorkflowMode,
  DshSessionSummary,
  CharacterCard,
  GalleryImageRecord,
  StreamDiagnostic,
  StreamOutcomeKind,
  Worldbook,
  WorldbookEntry,
  WorldbookTriggerMode,
  WritingPreset,
  PlayerPersona,
  RegexRule,
  TavernConfig,
  SessionBinding,
  SessionVariables,
  SessionMemory,
  RequestTraceEntry,
  WorldbookTraceReport,
  WorldbookTraceStatus,
  RegexTraceStep,
  LibraryBundlePayload,
  SessionArchivePayload,
}
