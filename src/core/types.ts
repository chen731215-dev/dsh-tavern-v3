/**
 * Shared domain & API types for dsh-tavern v3.0.0 (All-in-One).
 *
 * Scope discipline (eliminates historical "preset" ambiguity):
 *   - Library assets: CharacterCard, Worldbook, WritingPreset, PlayerPersona, RegexRule
 *   - Session state:  SessionBinding, SessionVariables, SessionMemory
 *   - Global config:  TavernConfig
 */

// ── Regex & Scripts ──────────────────────────────────────────────────────────

export type RegexScope = 'global' | 'display' | 'preset' | 'card'

export interface RegexRule {
  id: string
  name: string
  findRegex: string
  replaceString: string
  trimStrings?: string[]
  /** 1 = user input, 2 = AI output */
  placement: number[]
  disabled?: boolean
  markdownOnly?: boolean
  promptOnly?: boolean
  minDepth?: number | null
  maxDepth?: number | null
  /** 0 = NONE, 1 = RAW macro sub in findRegex, 2 = ESCAPED macro sub in findRegex */
  substituteRegex?: number
  scope?: RegexScope
}

export interface HelperScriptMeta {
  id: string
  name: string
  enabled: boolean
  /** Static framework classification: mvu | era | schema | custom */
  framework: 'mvu' | 'era' | 'schema' | 'custom'
  /** Optional inline module code (only stored if compact; external CDN imports noted) */
  content?: string
  data?: Record<string, unknown>
}

// ── Worldbooks ───────────────────────────────────────────────────────────────

export type WorldbookTriggerMode = 'keyword' | 'full'

export interface WorldbookEntry {
  id: string
  name: string
  keys: string[]
  secondaryKeys?: string[]
  content: string
  enabled: boolean
  constant: boolean
  selective?: boolean
  order: number
  position?: 'before' | 'after'
  comment?: string
}

export interface Worldbook {
  id: string
  name: string
  description?: string
  enabled: boolean
  triggerMode: WorldbookTriggerMode
  /** 'global' = standalone library book; 'embedded' = imported alongside a character card */
  source: 'global' | 'embedded'
  sourceCardId?: string
  entries: WorldbookEntry[]
  updatedAt: number
}

// ── Character Cards ──────────────────────────────────────────────────────────

export interface CharacterCard {
  id: string
  name: string
  creator?: string
  tags: string[]
  description: string
  personality: string
  scenario: string
  firstMessage: string
  alternateGreetings: string[]
  systemPrompt?: string
  postHistoryInstructions?: string
  /** Optional compact data URL avatar (PNG/JPEG/WebP) */
  avatar?: string
  /** Preserved verbatim from card extensions.regex_scripts */
  regexScripts: RegexRule[]
  /** Metadata & optional source from extensions.tavern_helper.scripts */
  helperScripts: HelperScriptMeta[]
  /** Initial MVU/ERA variable data extracted at import time */
  initvarData: Record<string, unknown> | null
  /** ID of auto-extracted embedded worldbook if present */
  embeddedWorldbookId?: string
  /** Optional raw card metadata summary for compatibility badge */
  compatSummary: {
    hasHtmlStatusBar: boolean
    hasVariables: boolean
    regexCount: number
    worldbookEntries: number
    greetingCount: number
    helperScriptCount: number
  }
  updatedAt: number
}

// ── Writing Presets (Prompt Modules — NEVER confused with DSH Agent Presets) ─

export interface WritingModule {
  id: string
  name: string
  content: string
  enabled: boolean
  role: 'system' | 'user' | 'assistant'
  order: number
}

export interface WritingPreset {
  id: string
  name: string
  description?: string
  modules: WritingModule[]
  /** Optional ST structural slot order (module IDs interleaved with `@slot:charDescription`, `@slot:worldInfoBefore`, etc.) */
  slotOrder?: string[]
  /** Preserved SillyTavern preset `extensions.regex_scripts` */
  regexScripts?: RegexRule[]
  updatedAt: number
}

// ── Player Personas ──────────────────────────────────────────────────────────

export type PersonaPosition = 'none' | 'before' | 'after' | 'depth'

export interface PlayerPersona {
  id: string
  name: string
  title?: string
  description: string
  position: PersonaPosition
  /** 0..4 when position === 'depth' */
  depth: number
  role: 'system' | 'user' | 'assistant'
  updatedAt: number
}

// ── Variables (Unified MVU + ERA + initvar + JSONPatch) ──────────────────────

export interface VariableDiff {
  path: string
  op: 'add' | 'replace' | 'remove'
  before: unknown
  after: unknown
}

export interface VariableSnapshot {
  id: string
  floor: number
  timestamp: number
  source: 'initvar' | 'message' | 'manual' | 'card-write'
  diffs: VariableDiff[]
  state: Record<string, unknown>
}

export interface SessionVariables {
  sessionId: string
  /** Current live variable tree (always plain JSON object) */
  state: Record<string, unknown>
  /** Last turn's diffs for quick UI display */
  lastDiffs: VariableDiff[]
  /** Chronological snapshots (capped at 100 per session) */
  snapshots: VariableSnapshot[]
  /** Revision incremented on every state change */
  revision: number
  updatedAt: number
}

// ── Session Memory & Binding ─────────────────────────────────────────────────

export interface MemoryItem {
  id: string
  content: string
  source: 'manual' | 'summary'
  createdAt: number
}

export interface SessionMemory {
  sessionId: string
  items: MemoryItem[]
  lastSummarizedFloor: number
  updatedAt: number
}

export interface SessionBinding {
  sessionId: string
  /** Explicit toggle: when false, ZERO prompt injection and ZERO DOM decoration */
  enabled: boolean
  cardId: string | null
  writingPresetId: string | null
  /** Per-session disabled writing module IDs (overrides library without mutating it) */
  disabledWritingModuleIds?: string[]
  personaId: string | null
  /** Exact worldbook IDs enabled for THIS session (decoupled from global library!) */
  worldbookIds: string[]
  /** True once user has explicitly configured worldbook selection for this session */
  worldbookSelectionExplicit?: boolean
  /** Per-session disabled worldbook entry IDs (overrides library without mutating it) */
  disabledWorldbookEntryIds?: string[]
  /** Override worldbook trigger mode for this session ('inherit' follows book setting) */
  worldbookMode: 'inherit' | WorldbookTriggerMode
  /** Active greeting index for this session */
  greetingIndex: number
  /** Per-session author's note / extra scene instruction */
  authorNote: string
  updatedAt: number
}

// ── Global Config ────────────────────────────────────────────────────────────

export interface SummaryLlmConfig {
  mode: 'dsh' | 'custom'
  providerId: string
  baseUrl: string
  apiKey: string
  model: string
  autoSummary: boolean
  autoSummaryInterval: number
}

export interface TavernConfig {
  /** Defaults pre-selected when starting a new Tavern session */
  defaultCardId: string | null
  defaultWritingPresetId: string | null
  defaultPersonaId: string | null
  defaultWorldbookMode: WorldbookTriggerMode
  /** Writing style & model behavior */
  extraPrompt: string
  antiClicheEnabled: boolean
  bannedWords: string[]
  restrictCodingTools: boolean
  allowWebSearchHint: boolean
  injectVariablesToPrompt: boolean
  /** User-owned NSFW prompt slot (always OFF and empty by default) */
  nsfwEnabled: boolean
  nsfwPrompt: string
  /** Rendering & HUD preferences */
  enableCardHtmlSandbox: boolean
  enableStatusFallback: boolean
  enableDisplayRegex: boolean
  /** Greeting auto-rotation cursor */
  greetingRotation: number
  /** Summary LLM settings */
  summaryLlm: SummaryLlmConfig
  /** Whether legacy v2 data has been imported */
  legacyImportedAt?: number
}

// ── Prompt Assembly & Stats ──────────────────────────────────────────────────

export interface PromptSectionStats {
  card: number
  persona: number
  worldbook: number
  writingPreset: number
  memory: number
  variables: number
  style: number
  authorNote: number
  nsfw: number
  totalChars: number
  estimatedTokens: number
  matchedWorldbookEntries: string[]
}

export interface AssembledPrompt {
  cardSection: string
  nsfwSection: string
  stats: PromptSectionStats
}

// ── Status Fallback Data ─────────────────────────────────────────────────────

export interface StatusField {
  key: string
  value: string
  group?: string
}

export interface ParsedStatusFallback {
  source: 'yaml' | 'free' | 'loose' | 'variables'
  title: string
  fields: StatusField[]
  options: string[]
}

// ── API Payloads ─────────────────────────────────────────────────────────────

export interface DshSessionSummary {
  id: string
  title: string
  cwd?: string
  updatedAt?: number
  agentPresetId?: string | null
  tavernEnabled: boolean
  cardName?: string | null
}

export interface BootstrapPayload {
  version: string
  cards: CharacterCard[]
  worldbooks: Worldbook[]
  presets: WritingPreset[]
  personas: PlayerPersona[]
  regexRules: RegexRule[]
  config: TavernConfig
  /** True: the single Tavern DSH Agent Preset ships inside this plugin's own cordis.patch.yml (cleanly removed on uninstall) */
  dshPresetDeclared: boolean
  /** Number of residual legacy v2/v3 managed blocks found in user's profile cordis.patch.yml */
  legacyDshPresetCount: number
  /** Legacy v2-generated tavern-* skill directories found in `<DSH_HOME>/skills/` */
  legacySkillNames: string[]
  legacyDetected: boolean
}

export interface CardImportInspection {
  card: CharacterCard
  embeddedWorldbook: Worldbook | null
  warnings: string[]
  summary: CharacterCard['compatSummary']
}
