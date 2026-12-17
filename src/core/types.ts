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
  /** Original character count populated in lite bootstrap responses when `content` is omitted */
  contentLength?: number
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
  /** True when returned from `GET /bootstrap?lite=1` without entry bodies (hydrate via `GET /worldbooks/:id`) */
  lite?: boolean
  /** Precomputed total character count across all entries (populated in lite mode) */
  totalChars?: number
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
  /** Optional character visual appearance prompt anchor for ComfyUI illustration consistency */
  appearancePrompt?: string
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
  /** True when returned from `GET /bootstrap?lite=1` without heavy bodies/scripts (hydrate via `GET /cards/:id`) */
  lite?: boolean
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
  /**
   * ST `injection_depth`. 0 = closest to the latest turn (ST default, bottom of context),
   * >0 = pushed further up the history. Modules with depth > 0 are emitted at the tail of
   * our system section (they are "recent turn" instructions, never top-of-prompt rules).
   */
  injectionDepth?: number
  /** ST `injection_position`: 0 = relative to depth, 1 = after the whole chat history */
  injectionPosition?: number
  /** Original character count populated in lite bootstrap responses when `content` is omitted */
  contentLength?: number
}

/** ST sampling scalars we can actually forward to DSH (`top_p` / `top_k` have no host equivalent). */
export interface WritingPresetSampling {
  temperature?: number
  maxTokens?: number
  stop?: string[]
  /** Preserved for diagnostics only — DSH exposes no per-request top_p/top_k override. */
  topP?: number
  topK?: number
}

/** SPreset `ChatSquash` configuration imported from ST presets (e.g. Kemini Aether / Clewd). */
export interface WritingPresetChatSquash {
  enabled: boolean
  parseClewd?: boolean
  role?: 'follow' | 'user' | 'system'
  userPrefix?: string
  userSuffix?: string
  charPrefix?: string
  charSuffix?: string
  prefixSystem?: string
  suffixSystem?: string
  enableSquashedSeparator?: boolean
  squashedSeparatorRegex?: boolean
  squashedSeparatorString?: string
  squashedPostHistory?: string
}

/** Metadata extracted from ST `extensions.SPreset` so request rewrite can auto-emulate it. */
export interface WritingPresetSpresetMeta {
  hasFinalRequestProcessing: boolean
  /** Detected reply tool name (e.g. `soliumbra_reply`) from ToolBindings / FinalRequestProcessing */
  replyToolName?: string
  /** True when SPreset explicitly suppresses native reasoning (`EFFORT LEVEL: 0.` / removes `reasoning_effort`) */
  suppressNativeReasoning?: boolean
  /** Imported `SPreset.ChatSquash` configuration (for Clewd / squashed-history presets) */
  chatSquash?: WritingPresetChatSquash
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
  /** Sampling scalars imported from the ST preset (applied through `agent/request`) */
  sampling?: WritingPresetSampling
  /** ST extensions present in the source file that this plugin cannot natively run in browser (`SPreset`, `tavern_helper`) */
  unsupportedExtensions?: string[]
  /** Detected SPreset request-rewriting capabilities for automatic request-layer compatibility */
  spresetMeta?: WritingPresetSpresetMeta
  /** True when returned from `GET /bootstrap?lite=1` without module bodies (hydrate via `GET /presets/:id`) */
  lite?: boolean
  /** Precomputed total character count across all modules (populated in lite mode) */
  totalChars?: number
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
  source: 'initvar' | 'message' | 'manual' | 'card-write' | 'rollback'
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

export type AuthorNotePosition = 'post-history' | 'in-chat' | 'before-prompt'
export type AuthorNoteRole = 'system' | 'user' | 'assistant'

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
  /** Whether the session author's note is actively injected (default true when omitted) */
  authorNoteEnabled?: boolean
  /** Where to inject author's note: 'post-history' (default) | 'in-chat' (at depth) | 'before-prompt' */
  authorNotePosition?: AuthorNotePosition
  /** Injection depth from bottom of chat history (0..20, default 2) when position === 'in-chat' */
  authorNoteDepth?: number
  /** Role used for author's note injection ('system' | 'user' | 'assistant', default 'system') */
  authorNoteRole?: AuthorNoteRole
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
  /** Optional custom system prompt for plot memory summarization (empty = built-in default) */
  customPrompt?: string
}

export type ComfyUiWorkflowMode = 'qwen-image-2.1-turbo' | 'qwen-image-2.1-standard' | 'custom'

export interface ComfyUiConfig {
  enabled: boolean
  baseUrl: string
  workflowMode: ComfyUiWorkflowMode
  /** Custom ComfyUI API workflow JSON supporting {{prompt}}, {{negative_prompt}}, {{width}}, {{height}}, {{seed}} */
  customWorkflowJson: string
  unetName: string
  /** High-precision non-distilled Qwen-Image 2.1 UNET filename (e.g. 25 steps) */
  standardUnetName: string
  /** Sampling steps for Qwen-Image 2.1 Standard mode (8..50, default 25) */
  standardSteps: number
  /** Reference image encoding resolution for Qwen-Image 2.1 Turbo Image Edit (512..1536, default 768) */
  editResolution: number
  clipName: string
  vaeName: string
  width: number
  height: number
  stylePrefix: string
  negativePrompt: string
  includeCardAppearance: boolean
  useLlmPromptRefine: boolean
  showMessageButton: boolean
  timeoutSec: number
  /** Local Wan 2.2 TI2V-5B video generation settings */
  videoUnetName: string
  videoClipName: string
  videoVaeName: string
  videoWeightDtype: 'fp8_e4m3fn' | 'default'
  videoWidth: number
  videoHeight: number
  videoFrames: number
  videoSteps: number
  videoFps: number
}

export interface GalleryImageRecord {
  id: string
  sessionId: string
  fileName: string
  url: string
  mediaKind?: 'image' | 'video'
  workflowMode?: string
  sourceImageId?: string
  durationSec?: number
  prompt: string
  negativePrompt: string
  seed: number
  width: number
  height: number
  messageSig?: string
  messageSnippet?: string
  createdAt: number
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
  /** Local ComfyUI illustration settings */
  comfyui: ComfyUiConfig
  /** 世界书触发扫描 */
  /** 只扫描最近 N 条消息（0 = 全部），默认 2，避免上一轮长文反触发整个世界书 */
  worldbookScanDepth: number
  /** 仅用用户输入触发关键词（完全不扫描历史 AI 输出） */
  worldbookScanUserOnly: boolean
  /** 每条历史 AI 消息参与扫描的最大字符数（0 = 不限），默认 400 */
  worldbookScanAssistantChars: number
  /** 单次请求最多注入的世界书条目数（0 = 不限），默认 12 */
  worldbookMaxEntries: number
  /** 应用预设导入的 sampling（temperature / stop）到酒馆会话请求 */
  presetSamplingEnabled: boolean
  /** 酒馆会话拦截 DSH 编程/智能体系统段与 AGENTS.md、技能目录（纯净扮演提示词） */
  tavernPromptIsolation: boolean
  /**
   * 实验性：请求期改写历史 messages（ST SPreset / promptOnly 的等价实现）。
   * 开启后请求不再等于会话日志，属于越权拦截，默认关闭。
   */
  experimentalRequestRewrite: boolean
  /** 请求期剥离历史里的 think/analysis 等隐藏思考块 */
  requestRewriteStripCot: boolean
  /** 请求期应用写作预设里 promptOnly 的正则（按 placement / depth） */
  requestRewritePromptOnly: boolean
  /** 请求期按 ST `@slot:chatHistory` / `injection_position=1` 将历史前后规则拆回真实位置 */
  requestRewriteSplitHistory: boolean
  /** 请求期自动压低模型原生思考强度（优先 off，否则选最低档），避免原生 CoT 触发拒答 */
  requestRewriteSuppressReasoning: boolean
  /** 检测到 SPreset（如小猫之神工具流 / Kemini Aether ChatSquash）时自动启用对应请求兼容通道 */
  spresetAutoCompat: boolean
  /** 允许在消息末尾保留预设的 `role: assistant` 预填（如 `<think>`）；仅 Claude/支持 prefill 的接口建议开启，默认关闭以防 OpenAI/Gemini/DeepSeek 报 400 或空回 */
  requestRewriteAllowPrefill: boolean
  /**
   * 伪回复工具名（对应 ST 的 soliumbra_reply）。空 = 关闭（或由 SPreset 自动检测接管）。
   * DSH 无 tool_choice，通过系统提示与工具流上下文引导模型调用；模型不调用时正文照常走普通消息。
   */
  pseudoReplyTool: string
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

export interface PromptRoleSegment {
  role: 'system' | 'user' | 'assistant'
  content: string
  /** Present for `injection_position === 1` (in-chat depth injection: 0 = after latest message) */
  injectionDepth?: number
}

export interface StPromptLayout {
  /** Pre-history framing (persona, worldInfoBefore, card, worldInfoAfter, memory, variables) */
  preHistorySystem: string
  /** Ordered pre-history segments preserving original ST roles (used by ChatSquash & role-aware splits) */
  preHistorySegments?: PromptRoleSegment[]
  /** Modules with ST `injection_position === 1` (injected into chat history at `injectionDepth`) */
  inChatInjections: PromptRoleSegment[]
  /** Post-history framing (modules after `@slot:chatHistory`, style, authorNote, postHistory, nsfw) */
  postHistorySegments: PromptRoleSegment[]
  /** True when preset carries SPreset/Meowssiah control markers (`<run_tool_replacement>` / `catgodml` / `spresetMeta`) */
  isSpresetMeowssiah: boolean
  /** Auto-detected reply tool name (e.g. `soliumbra_reply`) */
  detectedReplyTool?: string
  /** Active `SPreset.ChatSquash` config when the preset uses squashed history + Clewd regexes */
  chatSquash?: WritingPresetChatSquash
  /** Raw Clewd `<regex order=N>"/...":"..."</regex>` rules extracted from enabled preset modules */
  clewdRegexRules?: Array<{ order: number; findRegex: string; replaceString: string }>
}

export interface AssembledPrompt {
  cardSection: string
  nsfwSection: string
  stats: PromptSectionStats
  stLayout?: StPromptLayout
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
  /** True when requested with `?lite=1` (heavy bodies omitted; hydrate individual items on demand) */
  lite?: boolean
}

export interface CardImportInspection {
  card: CharacterCard
  embeddedWorldbook: Worldbook | null
  warnings: string[]
  summary: CharacterCard['compatSummary']
}

// ── Inspector & Diagnostics (v3.4.0) ─────────────────────────────────────────

export interface RequestTraceMessage {
  index: number
  role: string
  chars: number
  estimatedTokens: number
  blockTypes: string[]
  toolCalls?: string[]
  toolCallId?: string
  preview: string
  content: string
}

export interface RequestTraceEntry {
  id: string
  timestamp: number
  sessionId: string
  provider: string
  model: string
  mode: string
  rewriteActive: boolean
  suppressedReasoning: boolean
  clampedMaxTokens?: number
  originalMessageCount: number
  finalMessageCount: number
  droppedContextCount: number
  strippedBlocks: number
  appliedPromptRuleIds: string[]
  toolNames: string[]
  totalChars: number
  estimatedTokens: number
  messages: RequestTraceMessage[]
}

export type WorldbookTraceStatus =
  | 'constant'
  | 'keyword'
  | 'full'
  | 'evicted-max'
  | 'evicted-chars'
  | 'missed'
  | 'disabled'
  | 'skipped-initvar'

export interface WorldbookTraceItem {
  bookId: string
  bookName: string
  entryId: string
  entryName: string
  order: number
  position: 'before' | 'after'
  constant: boolean
  status: WorldbookTraceStatus
  matchedKeys: string[]
  chars: number
  hasEjs: boolean
  ejsChanged: boolean
  preview: string
}

export interface WorldbookTraceReport {
  haystackChars: number
  haystackPreview: string
  scanDepth: number
  userOnly: boolean
  maxEntries: number
  includedCount: number
  totalEntries: number
  items: WorldbookTraceItem[]
}

export interface RegexTraceStep {
  ruleId: string
  ruleName: string
  scope: RegexScope
  placement: number[]
  mode: 'display' | 'prompt'
  matched: boolean
  skippedReason?: string
  beforeChars: number
  afterChars: number
  matchPreview?: string
  replacePreview?: string
  artifactDialects: string[]
}

// ── Portable Library Bundle & Session Archive (v3.4.0) ───────────────────────

export type BundleConflictStrategy = 'skip' | 'overwrite' | 'rename'

export interface BundleCategoryCounts {
  added: number
  overwritten: number
  renamed: number
  skipped: number
}

export interface LibraryBundlePayload {
  format: 'dsh-tavern-library-bundle'
  version: 1
  exportedAt: number
  appVersion: string
  cards: CharacterCard[]
  worldbooks: Worldbook[]
  presets: WritingPreset[]
  personas: PlayerPersona[]
  regexRules: RegexRule[]
  config?: Partial<TavernConfig>
}

export interface SessionArchivePayload {
  format: 'dsh-tavern-session-archive'
  version: 1
  exportedAt: number
  appVersion: string
  sourceSessionId: string
  binding: SessionBinding
  variables: SessionVariables
  memory: SessionMemory
  referencedNames: {
    card?: string
    preset?: string
    persona?: string
    worldbooks: string[]
  }
}

// ── Stream Truncation & Anomaly Diagnostics ──────────────────────────────────

export type StreamOutcomeKind =
  | 'ok'
  | 'max-tokens'
  | 'content-filter'
  | 'timeout'
  | 'rate-limit'
  | 'context-overflow'
  | 'auth-error'
  | 'network-error'
  | 'empty-output'
  | 'aborted'
  | 'user-aborted'
  | 'upstream-error'
  | 'incomplete-stream'

export interface StreamDiagnostic {
  id: string
  sessionId: string
  timestamp: number
  kind: StreamOutcomeKind
  /** True when the turn ended abnormally or was truncated and deserves a UI alert */
  isAbnormal: boolean
  /** Short Chinese diagnostic title */
  title: string
  /** Human-readable explanation of what happened */
  detail: string
  /** Concrete next-step suggestion */
  suggestion: string
  /** Raw finish reason from provider/DSH when available */
  rawReason?: string
  /** Raw provider/DSH error code when available */
  rawCode?: string
  /** Raw error message snippet (redacted/clamped) */
  rawMessage?: string
  provider?: string
  model?: string
  emittedChars: number
  durationMs: number
  maxTokens?: number
  clampedMaxTokens?: number
  recoveredPartial?: boolean
  canContinue: boolean
  canRegenerate: boolean
  source: 'llm-stream' | 'turn-end'
}
