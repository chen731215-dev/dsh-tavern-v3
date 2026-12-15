/**
 * Unified System Prompt Builder.
 *
 * Single deterministic assembly point for `tavern:core` and `tavern:nsfw`.
 * Guarantees:
 *  - Every output string passes through `sanitizePromptText` (zero bare `{{user}}` crashes)
 *  - Clear section separation and exact character + token breakdown for UI diagnostics
 *  - NSFW prompt slot is strictly OFF unless user explicitly enables AND supplies text
 *  - Persona splicing respects `none` | `before` | `after` | `depth` (0..4)
 */

import type {
  AssembledPrompt,
  CharacterCard,
  PlayerPersona,
  PromptRoleSegment,
  PromptSectionStats,
  SessionBinding,
  SessionMemory,
  StPromptLayout,
  TavernConfig,
  Worldbook,
  WritingPreset,
} from './types'
import { sortPromptInjections, type PromptInjectionEntry } from './extension-contract'
import { expandMacros, sanitizeModelOutput, sanitizePromptText, type MacroContext } from './macro-engine'
import { evaluateEjsTemplate, type EjsEvalContext } from './ejs-template'
import {
  buildWorldbookHaystack,
  extractClewdRegexRules,
  hasSpresetControlMarkup,
  selectWorldbookEntries,
  stripPresetControlMarkup,
  type ClewdRegexRule,
  type ScanMessage,
  type WorldbookScanOptions,
} from './worldbook'
import { formatVariablesCompact } from './var-engine'

const ANTI_CLICHE_RULES = [
  '写作风格约束：',
  '- 避免陈词滥调与套话（如“嘴角勾起一抹不易察觉的弧度”“空气仿佛凝固了”“眼中闪过一丝复杂的情绪”等）。',
  '- 用具体动作、感官细节与自然对话推进情节，不要替玩家决定心理活动或代写玩家发言。',
  '- 保持叙事节奏流畅，人物语言贴合各自性格与当下处境。',
].join('\n')

const RESTRICT_TOOLS_NOTE =
  '【扮演模式说明】当前为纯角色扮演/小说互动会话，除非用户明确提出技术或文件操作请求，否则不要主动调用代码、终端或文件工具，专注剧情演绎。'

const pseudoToolNote = (name: string, useSpresetSchema: boolean): string =>
  useSpresetSchema
    ? `【输出通道】本次会话请通过工具 \`${name}\` 回复：先在参数 \`think_nya\` 中写出详细软萌思考，再在参数 \`game_content\` 中写出完整正式回复（含要求标签），不要直接输出普通消息。`
    : `【输出通道】本次会话请通过工具 \`${name}\` 回复：把完整正文（含原有标记）放进参数 text，不要直接输出普通消息，也不要加解释或前言。`

const WEB_SEARCH_HINT =
  '【联网提示】若剧情涉及现实世界最新资料且确有必要，可适度使用搜索工具核实信息。'

export interface PromptBuildInput {
  card: CharacterCard | null
  persona: PlayerPersona | null
  worldbooks: Worldbook[]
  writingPreset: WritingPreset | null
  binding: SessionBinding
  config: TavernConfig
  memory: SessionMemory | null
  variables: Record<string, unknown> | null
  /** Plain-text recent window (legacy fallback; prefer `recentMessages`) */
  recentText: string
  /** Role-aware recent window so assistant prose can be clipped separately */
  recentMessages?: ScanMessage[]
  lastUserMessage?: string
  lastCharMessage?: string
  /** True when the active DSH Agent Preset is already a zero-tool Tavern preset (omits redundant coding-tool restraint note) */
  isZeroToolPreset?: boolean
  /** Optional dynamic prompt injections registered by extensions (e.g. event director, dice, RPG state) */
  extensionInjections?: readonly PromptInjectionEntry[]
}

function createSeededRng(seedStr: string): () => number {
  let h = 0x811c9dc5
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  let state = (h >>> 0) || 0x9e3779b9
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function createMacroContext(input: PromptBuildInput): MacroContext {
  const seed = [
    input.binding.sessionId || 'preview',
    String(input.binding.updatedAt || 0),
    input.binding.cardId ?? '',
    input.binding.writingPresetId ?? '',
  ].join(':')
  return {
    user: input.persona?.name || '用户',
    char: input.card?.name || '角色',
    persona: input.persona?.description || '',
    lastUserMessage: input.lastUserMessage,
    lastCharMessage: input.lastCharMessage,
    vars: new Map<string, string>(),
    globalVars: new Map<string, string>(),
    rng: createSeededRng(seed),
  }
}

function clampPersonaDepth(depth: number | undefined): number {
  const num = Number(depth)
  if (!Number.isFinite(num)) return 0
  return Math.min(Math.max(Math.round(num), 0), 4)
}

/** Rough mixed CJK/Latin token estimate (~1.8 chars/token for Chinese-heavy RP). */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) cjk++
  }
  const other = text.length - cjk
  return Math.ceil(cjk * 0.65 + other * 0.28)
}

function buildPersonaBlock(persona: PlayerPersona | null, macros: MacroContext): string {
  if (!persona || persona.position === 'none') return ''
  const desc = expandMacros(persona.description, macros).trim()
  const header = persona.title
    ? `玩家人设：${persona.name}（${persona.title}）`
    : `玩家人设：${persona.name}`
  return desc ? `# ${header}\n${desc}` : `# ${header}`
}

function buildCardBlock(
  card: CharacterCard | null,
  macros: MacroContext,
  ejsCtx: EjsEvalContext,
): string {
  if (!card) return ''
  const render = (raw: string) => expandMacros(evaluateEjsTemplate(raw, ejsCtx), macros).trim()
  const parts: string[] = [`# 角色卡：${card.name}`]
  if (card.description.trim()) {
    const t = render(card.description)
    if (t) parts.push(`## 角色设定\n${t}`)
  }
  if (card.personality.trim()) {
    const t = render(card.personality)
    if (t) parts.push(`## 性格特征\n${t}`)
  }
  if (card.scenario.trim()) {
    const t = render(card.scenario)
    if (t) parts.push(`## 场景背景\n${t}`)
  }
  if (card.systemPrompt?.trim()) {
    const t = render(card.systemPrompt)
    if (t) parts.push(`## 卡自带系统说明\n${t}`)
  }
  if (card.firstMessage.trim()) {
    const sample = render(card.firstMessage).slice(0, 1200)
    if (sample) parts.push(`## 语气与文风参考（勿直接复述）\n${sample}`)
  }
  return parts.join('\n\n')
}

interface EvaluatedModule {
  id: string
  name: string
  role: 'system' | 'user' | 'assistant'
  body: string
  /** Body preserving ChatSquash separator (e.g. `<|no-trans|>`) when ChatSquash is enabled */
  layoutBody: string
  /** ST injection_position === 1: in-chat injection at `injectionDepth` */
  isTail: boolean
  injectionDepth: number
  /** True when the raw module contained `<<<|catgodml|historyEnd>>>` (implicit post-history split) */
  startsPostHistory: boolean
}

interface WritingPresetEvaluation {
  modules: EvaluatedModule[]
  isSpresetMeowssiah: boolean
  detectedReplyTool?: string
  clewdRegexRules: ClewdRegexRule[]
}

function evaluateWritingModules(preset: WritingPreset | null, macros: MacroContext): WritingPresetEvaluation {
  if (!preset) return { modules: [], isSpresetMeowssiah: false, clewdRegexRules: [] }
  const out: EvaluatedModule[] = []
  const clewdRegexRules: ClewdRegexRule[] = []
  let hasMarkup = preset.spresetMeta?.hasFinalRequestProcessing === true
  let detectedReplyTool = preset.spresetMeta?.replyToolName
  const cs = preset.spresetMeta?.chatSquash
  const preserveSep =
    cs?.enabled && cs.enableSquashedSeparator && cs.squashedSeparatorString
      ? cs.squashedSeparatorString
      : undefined

  for (const mod of preset.modules) {
    if (!mod.enabled || !mod.content.trim()) continue
    if (!hasMarkup && hasSpresetControlMarkup(mod.content)) {
      hasMarkup = true
    }
    if (!detectedReplyTool && /\bsoliumbra_reply\b/i.test(mod.content)) {
      detectedReplyTool = 'soliumbra_reply'
    }
    const expanded = expandMacros(mod.content, macros)
    // Extract Clewd `<regex order=N>"/...":"..."</regex>` rules before stripping them from prose.
    if (expanded.includes('<regex')) {
      clewdRegexRules.push(...extractClewdRegexRules(expanded))
    }
    const startsPostHistory =
      /<<<\|catgodml\|historyEnd>>>/i.test(expanded) || mod.id === 'jailbreak'
    // Strip inert SPreset/CatGodML/Clewd directives so raw extension syntax never pollutes plain prompts.
    const body = stripPresetControlMarkup(expanded)
    const layoutBody = preserveSep
      ? stripPresetControlMarkup(expanded, { preserveSeparator: preserveSep })
      : body
    if (!body && !layoutBody) continue
    // ST only injects "in chat" when `injection_position === 1` (at depth). With the default
    // position 0, `injection_depth: 4` is inert metadata — importing presets set it on almost
    // every prompt, so treating depth alone as "tail" would reorder the whole preset.
    const isTail =
      mod.injectionPosition !== undefined && Math.round(Number(mod.injectionPosition)) === 1
    const depthNum = Number(mod.injectionDepth)
    const injectionDepth = Number.isFinite(depthNum) && depthNum >= 0 ? Math.round(depthNum) : 0
    out.push({
      id: mod.id,
      name: mod.name,
      role: mod.role === 'user' || mod.role === 'assistant' ? mod.role : 'system',
      body: body || layoutBody,
      layoutBody: layoutBody || body,
      isTail,
      injectionDepth,
      startsPostHistory,
    })
  }
  if (hasMarkup && !detectedReplyTool) {
    detectedReplyTool = 'soliumbra_reply'
  }
  return {
    modules: out,
    isSpresetMeowssiah: hasMarkup,
    detectedReplyTool,
    clewdRegexRules,
  }
}

function findImplicitCharWrapperPair(mods: EvaluatedModule[]): { openIdx: number; closeIdx: number } | null {
  for (let i = 0; i < mods.length - 1; i++) {
    const open = mods[i]!
    const openName = open.name.trim().toLowerCase()
    const isCharOpen =
      openName === 'char' ||
      /^<char(?:acter)?\b[^>]*>$/i.test(open.body.trim()) ||
      /<char(?:acter)?\b[^>]*>\s*$/i.test(open.body)
    if (!isCharOpen) continue
    for (let j = i + 1; j < mods.length; j++) {
      const close = mods[j]!
      const closeName = close.name.trim().toLowerCase()
      const isCharClose =
        closeName === '/char' ||
        /^<\/char(?:acter)?>$/i.test(close.body.trim()) ||
        /^\s*<\/char(?:acter)?>/i.test(close.body)
      if (isCharClose) return { openIdx: i, closeIdx: j }
    }
  }
  return null
}

function buildStyleBlock(
  config: TavernConfig,
  macros: MacroContext,
  isZeroToolPreset?: boolean,
  spresetActive?: boolean,
): string {
  const parts: string[] = []
  if (config.extraPrompt.trim()) {
    parts.push(`# 全局附加要求\n${expandMacros(config.extraPrompt, macros).trim()}`)
  }
  if (config.antiClicheEnabled) {
    parts.push(ANTI_CLICHE_RULES)
  }
  const banned = (config.bannedWords || []).map((w) => w.trim()).filter(Boolean)
  if (banned.length > 0) {
    parts.push(`禁用词/避免表达：${banned.join('、')}`)
  }
  // When request rewrite + isolation is ALREADY stripping coding tools at the request layer
  // (or SPreset / zero-tool preset is active), omit the coding-tool restraint note so it never
  // pollutes RP prompts or gets appended behind a trailing assistant prefill.
  const toolsStrippedAtRequest =
    config.experimentalRequestRewrite === true &&
    config.tavernPromptIsolation === true &&
    config.restrictCodingTools === true
  if (config.restrictCodingTools && !isZeroToolPreset && !spresetActive && !toolsStrippedAtRequest) {
    parts.push(RESTRICT_TOOLS_NOTE)
  }
  // Only advertise the pseudo reply tool when the request layer actually injects it;
  // when full SPreset auto-compat is active, the SPreset sync channel owns its instructions.
  if (config.experimentalRequestRewrite && !spresetActive && config.pseudoReplyTool && config.pseudoReplyTool.trim()) {
    const toolName = config.pseudoReplyTool.trim()
    parts.push(pseudoToolNote(toolName, false))
  }
  if (config.allowWebSearchHint) {
    parts.push(WEB_SEARCH_HINT)
  }
  return parts.join('\n\n')
}

function buildMemoryBlock(memory: SessionMemory | null): string {
  if (!memory || memory.items.length === 0) return ''
  const cleaned = memory.items
    .map((item) => sanitizeModelOutput(item.content, 4000))
    .filter(Boolean)
  if (cleaned.length === 0) return ''
  return `# 本会话记忆与前情提要\n${cleaned.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
}

/**
 * Automatically resolves tag/format clashes when a user pairs an opinionated writing preset
 * (e.g. Meowssiah `<game>...</game>`) with a multimedia/ERA character card whose worldbook
 * instructs the model to insert `<img>` / `<video>` / `<audio>` tags inside `<now_plot>`.
 *
 * Returns an empty string when there is no conflict (zero overhead on normal cards/presets).
 */
function buildPresetCardHarmonyNote(
  presetModules: EvaluatedModule[],
  cardAndLoreText: string,
  card: CharacterCard | null,
): string {
  if (presetModules.length === 0 || !cardAndLoreText.trim()) return ''

  const presetText = presetModules.map((m) => m.body).join('\n')
  const presetTagMatch = /<(game|story|content|maintext|txt|body)>(?:[\s\S]{0,16})<\/\1>/i.exec(presetText)
  const cardPlotTagMatch = /<(now_plot|response)\b/i.exec(cardAndLoreText)

  const regexList = card?.regexScripts ?? []
  const hasActiveMediaRegex = (tag: string) =>
    regexList.some((r) => !r.disabled && !r.promptOnly && new RegExp(`<${tag}\\b`, 'i').test(r.findRegex || ''))

  const wantsVideo = /<video>[\s\S]{0,120}<\/video>|视频mp4输出规则/i.test(cardAndLoreText)
  const wantsImg = /<img>[\s\S]{0,120}<\/img>|插图插入任务规则/i.test(cardAndLoreText)
  const wantsAudio = /<audio>[\s\S]{0,120}<\/audio>|音频输出规则/i.test(cardAndLoreText)

  // Only emit when the card/worldbook actually has media tags AND there is a preset envelope or plot-tag clash
  if (!wantsVideo && !wantsImg && !wantsAudio) return ''
  if (!presetTagMatch && !cardPlotTagMatch) return ''

  const mediaTags: string[] = []
  if (wantsImg) mediaTags.push('<img>...</img>')
  if (wantsVideo) mediaTags.push('<video>...</video>')
  // Only push <audio> when card has a standalone <audio> regex OR no preset envelope overrides <now_plot>
  if (wantsAudio && (hasActiveMediaRegex('audio') || !presetTagMatch)) {
    mediaTags.push('<audio>...</audio>')
  }
  if (mediaTags.length === 0) return ''

  const presetTag = presetTagMatch?.[1]
  const cardPlotTag = cardPlotTagMatch?.[1]
  const lines = [
    '【角色卡与写作预设协同规则（兼容共存）】',
    '当前同时启用了写作预设与角色卡内置媒体/变量规则，二者必须同时满足，不得因正文标签名不同而省略角色卡规则：',
  ]
  if (presetTag) {
    lines.push(
      `- 正文继续按写作预设要求包裹在 <${presetTag}>...</${presetTag}> 中，同时将 <${presetTag}> 视同角色卡要求的正文区${cardPlotTag ? `（替代 <${cardPlotTag}>）` : ''}；`,
    )
  }
  lines.push(
    `- 严格遵守角色卡世界书中的媒体规则与路径池，将 ${mediaTags.join('、')} 直接插入正文段落之间（不可编造路径，不可因为正文外壳标签改变而跳过）；`,
  )
  if (/<Variable(?:Edit|Insert|Delete|Think)\b|<UpdateVariable\b/i.test(cardAndLoreText)) {
    lines.push('- 若角色卡要求输出变量更新块（如 <VariableEdit> / <UpdateVariable>），照常保留在回复末尾。')
  }
  return lines.join('\n')
}

/**
 * Assemble the complete system prompt sections + stats for a Tavern session.
 *
 * Aligns cleanly with SillyTavern prompt structure:
 *  - Emits ONLY pure writing-module `content` (never leaks UI module names like `## （不要关）...`)
 *  - Evaluates all enabled modules in exact array order first so `{{setvar}}` / `{{setglobalvar}}`
 *    populate shared `macroVars` before card, worldbooks, style, authorNote, and nsfwPrompt
 *  - Respects explicit ST `slotOrder` (or implicit `char`/`/char` wrapper pairs) so presets wrap
 *    character card & worldbooks in the exact ST order
 */
export function buildSystemPrompt(input: PromptBuildInput): AssembledPrompt {
  const macros = createMacroContext(input)

  // 1. Evaluate writingPreset FIRST in exact module order so {{setvar}} / {{setglobalvar}}
  //    switch modules populate shared macroVars before card, worldbooks, style, authorNote, and nsfwPrompt.
  const evaluated = evaluateWritingModules(input.writingPreset, macros)
  const allEvaluated = evaluated.modules
  const writingPresetChars = allEvaluated.reduce((sum, m) => sum + m.body.length, 0)
  // ST `injection_position === 1` modules are "in-chat at depth" injections:
  // they belong inside/near recent turns (never at the top of the system rules).
  const tailModules = allEvaluated.filter((m) => m.isTail)
  const tailModuleText = tailModules.map((m) => m.body).join('\n\n')
  const evaluatedModules = allEvaluated.filter((m) => !m.isTail)
  const spresetAutoActive =
    input.config.experimentalRequestRewrite === true &&
    input.config.spresetAutoCompat !== false &&
    evaluated.isSpresetMeowssiah

  // 2. Worldbook selection — scanned over a bounded, role-aware window so the previous
  //    assistant reply cannot re-trigger the whole lorebook on the next turn.
  const scanOptions: WorldbookScanOptions = {
    depth: input.config.worldbookScanDepth,
    userOnly: input.config.worldbookScanUserOnly,
    assistantChars: input.config.worldbookScanAssistantChars,
    maxEntries: input.config.worldbookMaxEntries,
  }
  const activeExtInjections = Array.isArray(input.extensionInjections)
    ? sortPromptInjections(
        input.extensionInjections.filter((e) => e && e.enabled !== false && typeof e.text === 'string' && e.text.trim().length > 0),
      )
    : []
  const extScanExtras = activeExtInjections
    .filter((e) => e.scan)
    .map((e) => e.text.trim())
    .filter(Boolean)
    .join('\n\n')
  const baseScanText =
    input.recentMessages && input.recentMessages.length > 0
      ? buildWorldbookHaystack(input.recentMessages, scanOptions)
      : buildWorldbookHaystack([{ role: 'user', text: input.recentText }], {
          depth: 0,
          userOnly: false,
          assistantChars: 0,
        })
  const scanText = extScanExtras ? `${baseScanText}\n\n${extScanExtras}` : baseScanText
  const wbResult = selectWorldbookEntries(
    input.worldbooks,
    scanText,
    input.binding.worldbookMode,
    96000,
    scanOptions,
  )
  const ejsCtx: EjsEvalContext = {
    variables: input.variables,
    macroVars: macros.vars,
    worldbooks: input.worldbooks,
    charName: macros.char,
    userName: macros.user,
  }
  const renderCardOrLore = (raw: string): string =>
    expandMacros(evaluateEjsTemplate(raw, ejsCtx), macros).trim()

  const wbBeforeText = wbResult.beforeEntries
    .map((e) => {
      const body = renderCardOrLore(e.content)
      return body ? `### ${e.name}\n${body}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
  const wbAfterText = wbResult.afterEntries
    .map((e) => {
      const body = renderCardOrLore(e.content)
      return body ? `### ${e.name}\n${body}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
  const wbCombinedChars = wbBeforeText.length + wbAfterText.length

  // 3. Remaining blocks (single deterministic system-prompt assembly)
  const cardText = buildCardBlock(input.card, macros, ejsCtx)
  const cardDescText = input.card?.description.trim()
    ? renderCardOrLore(input.card.description)
    : ''
  const cardPersonalityText = input.card?.personality.trim()
    ? renderCardOrLore(input.card.personality)
    : ''
  const cardScenarioText = input.card?.scenario.trim()
    ? renderCardOrLore(input.card.scenario)
    : ''
  const personaText = buildPersonaBlock(input.persona, macros)
  const styleText = buildStyleBlock(input.config, macros, input.isZeroToolPreset, spresetAutoActive)
  const memoryText = buildMemoryBlock(input.memory)
  const variablesText =
    input.config.injectVariablesToPrompt && input.variables && Object.keys(input.variables).length > 0
      ? `# 当前会话变量状态（请保持数值与设定一致）\n\`\`\`yaml\n${formatVariablesCompact(input.variables)}\n\`\`\``
      : ''
  const authorNoteEnabled = input.binding.authorNoteEnabled !== false
  const authorNotePosition =
    input.binding.authorNotePosition === 'in-chat' ||
    input.binding.authorNotePosition === 'before-prompt'
      ? input.binding.authorNotePosition
      : 'post-history'
  const authorNoteDepthRaw = Number(input.binding.authorNoteDepth)
  const authorNoteDepth = Number.isFinite(authorNoteDepthRaw)
    ? Math.min(Math.max(Math.round(authorNoteDepthRaw), 0), 20)
    : 2
  const authorNoteRole: PromptRoleSegment['role'] =
    input.binding.authorNoteRole === 'user' || input.binding.authorNoteRole === 'assistant'
      ? input.binding.authorNoteRole
      : 'system'
  const renderedAuthorNote =
    authorNoteEnabled && input.binding.authorNote.trim()
      ? renderCardOrLore(input.binding.authorNote)
      : ''
  const authorNoteText = renderedAuthorNote ? `# 当前场景作者注释\n${renderedAuthorNote}` : ''
  const postHistoryText = input.card?.postHistoryInstructions?.trim()
    ? renderCardOrLore(input.card.postHistoryInstructions)
    : ''

  // 4. Assemble segments using ST-native slotOrder (if present), implicit char//char wrapper, or clean fallback
  //    Track BOTH the flat `segments` (for DSH systemPrompt) AND true pre/post-history split (`stLayout`)
  //    so request-layer rewriting can place post-history modules after the actual conversation turns.
  const segments: string[] = []
  const preSegments: string[] = []
  const preRoleSegments: PromptRoleSegment[] = []
  const postSegments: PromptRoleSegment[] = []
  const inChatInjections: PromptRoleSegment[] = tailModules.map((m) => ({
    role: m.role,
    content: sanitizePromptText(m.layoutBody),
    injectionDepth: m.injectionDepth,
  }))
  if (authorNoteText && authorNotePosition === 'in-chat') {
    inChatInjections.push({
      role: authorNoteRole,
      content: sanitizePromptText(authorNoteText),
      injectionDepth: authorNoteDepth,
    })
  }
  const extBeforeBlocks: Array<{ role: PromptRoleSegment['role']; text: string }> = []
  const extAfterBlocks: Array<{ role: PromptRoleSegment['role']; text: string }> = []
  const extInChatFlatTexts: string[] = []
  for (const ext of activeExtInjections) {
    const rendered = renderCardOrLore(ext.text)
    if (!rendered) continue
    if (ext.position === 'before-prompt') {
      extBeforeBlocks.push({ role: ext.role, text: rendered })
    } else if (ext.position === 'in-chat') {
      inChatInjections.push({
        role: ext.role,
        content: sanitizePromptText(rendered),
        injectionDepth: ext.depth,
      })
      extInChatFlatTexts.push(rendered)
    } else {
      extAfterBlocks.push({ role: ext.role, text: rendered })
    }
  }
  const pushPre = (text: string, role: PromptRoleSegment['role'] = 'system', layoutText?: string) => {
    if (!text) return
    segments.push(text)
    preSegments.push(text)
    preRoleSegments.push({ role, content: layoutText || text })
  }
  const pushPost = (content: string, role: PromptRoleSegment['role'] = 'system', layoutText?: string) => {
    if (!content) return
    segments.push(content)
    postSegments.push({ role, content: layoutText || content })
  }
  /** Insert plugin-owned post-history guidance BEFORE any trailing `assistant` prefill module. */
  const pushPostBeforeAssistantPrefill = (
    content: string,
    role: PromptRoleSegment['role'] = 'system',
  ) => {
    if (!content) return
    segments.push(content)
    let insertAt = postSegments.length
    while (insertAt > 0 && postSegments[insertAt - 1]!.role === 'assistant') {
      insertAt--
    }
    postSegments.splice(insertAt, 0, { role, content })
  }
  const placeAuthorNoteTail = () => {
    if (!authorNoteText) return
    if (authorNotePosition === 'in-chat') {
      // In non-rewrite DSH mode, still surface in-chat author's note at tail of system prompt.
      segments.push(authorNoteText)
    } else if (authorNotePosition === 'post-history') {
      pushPostBeforeAssistantPrefill(authorNoteText, authorNoteRole)
    }
  }
  const slotOrder = input.writingPreset?.slotOrder
  const hasExplicitSlots =
    Array.isArray(slotOrder) && slotOrder.some((token) => token.startsWith('@slot:'))

  if (hasExplicitSlots && slotOrder) {
    const modById = new Map(evaluatedModules.map((m) => [m.id, m]))
    const placedModIds = new Set<string>()
    const hasSplitCardSlots =
      slotOrder.includes('@slot:charPersonality') || slotOrder.includes('@slot:scenario')
    let placedWbBefore = false
    let placedWbAfter = false
    let placedCard = false
    let placedPersona = false
    let passedChatHistory = false

    const appendCardBundle = () => {
      if (placedCard || !cardText) return
      placedCard = true
      pushPre(cardText)
    }

    for (const token of slotOrder) {
      if (token === '@slot:worldInfoBefore') {
        if (wbBeforeText && !placedWbBefore) {
          placedWbBefore = true
          pushPre(wbBeforeText)
        }
      } else if (token === '@slot:worldInfoAfter') {
        if (wbAfterText && !placedWbAfter) {
          placedWbAfter = true
          pushPre(wbAfterText)
        }
      } else if (token === '@slot:personaDescription') {
        if (personaText && input.persona?.position !== 'depth' && !placedPersona) {
          placedPersona = true
          pushPre(personaText)
        }
      } else if (token === '@slot:charDescription') {
        if (hasSplitCardSlots) {
          placedCard = true
          if (cardDescText) pushPre(cardDescText)
          if (input.card?.systemPrompt?.trim()) {
            pushPre(expandMacros(input.card.systemPrompt, macros).trim())
          }
        } else {
          appendCardBundle()
        }
      } else if (token === '@slot:charPersonality') {
        if (cardPersonalityText) pushPre(cardPersonalityText)
      } else if (token === '@slot:scenario') {
        if (cardScenarioText) pushPre(cardScenarioText)
      } else if (token === '@slot:chatHistory') {
        // Place session memory & variables right at the chat-history boundary,
        // and route everything after `@slot:chatHistory` into `postSegments`.
        if (memoryText) pushPre(memoryText)
        if (variablesText) pushPre(variablesText)
        passedChatHistory = true
      } else {
        const mod = modById.get(token)
        if (mod && !placedModIds.has(mod.id)) {
          placedModIds.add(mod.id)
          if (passedChatHistory) {
            pushPost(mod.body, mod.role, mod.layoutBody)
          } else {
            pushPre(mod.body, mod.role, mod.layoutBody)
          }
        }
      }
    }

    // Append any unplaced resources cleanly so nothing configured by user is ever silently dropped
    if (wbBeforeText && !placedWbBefore) {
      segments.unshift(wbBeforeText)
      preSegments.unshift(wbBeforeText)
      preRoleSegments.unshift({ role: 'system', content: wbBeforeText })
    }
    if (personaText && !placedPersona && input.persona?.position !== 'depth') pushPre(personaText)
    if (cardText && !placedCard) pushPre(cardText)
    if (wbAfterText && !placedWbAfter) pushPre(wbAfterText)
    for (const mod of evaluatedModules) {
      if (!placedModIds.has(mod.id)) {
        if (passedChatHistory) pushPost(mod.body, mod.role, mod.layoutBody)
        else pushPre(mod.body, mod.role, mod.layoutBody)
      }
    }
    if (!slotOrder.includes('@slot:chatHistory')) {
      if (memoryText) pushPre(memoryText)
      if (variablesText) pushPre(variablesText)
    }
    if (tailModuleText) segments.push(tailModuleText)
    if (styleText) pushPostBeforeAssistantPrefill(styleText)
    placeAuthorNoteTail()
    if (postHistoryText) pushPostBeforeAssistantPrefill(postHistoryText)
  } else {
    const charPair = findImplicitCharWrapperPair(evaluatedModules)
    if (charPair) {
      // Already-imported ST preset with explicit <char> / </char> wrapper modules (e.g. Meowssiah):
      // wrap worldbooks + card cleanly between the opener and closer in ST order!
      for (let i = 0; i <= charPair.openIdx; i++) {
        const mod = evaluatedModules[i]!
        pushPre(mod.body, mod.role, mod.layoutBody)
      }
      if (wbBeforeText) pushPre(wbBeforeText)
      if (personaText && input.persona?.position === 'before') pushPre(personaText)
      if (cardText) pushPre(cardText)
      if (personaText && (!input.persona || input.persona.position === 'after')) pushPre(personaText)
      if (wbAfterText) pushPre(wbAfterText)
      let inPost = false
      for (let i = charPair.openIdx + 1; i < evaluatedModules.length; i++) {
        const mod = evaluatedModules[i]!
        if (mod.startsPostHistory) inPost = true
        if (inPost) pushPost(mod.body, mod.role, mod.layoutBody)
        else pushPre(mod.body, mod.role, mod.layoutBody)
      }
      if (memoryText) pushPre(memoryText)
      if (variablesText) pushPre(variablesText)
      if (tailModuleText) segments.push(tailModuleText)
      if (styleText) pushPostBeforeAssistantPrefill(styleText)
      placeAuthorNoteTail()
      if (postHistoryText) pushPostBeforeAssistantPrefill(postHistoryText)
    } else {
      // Standard fallback assembly (pure writing-preset content without UI headings)
      const writingPresetText = evaluatedModules.map((m) => m.body).join('\n\n')
      if (wbBeforeText) pushPre(`# 世界书设定（前置）\n${wbBeforeText}`)
      if (personaText && input.persona?.position === 'before') pushPre(personaText)
      if (cardText) pushPre(cardText)
      if (personaText && (!input.persona || input.persona.position === 'after')) pushPre(personaText)
      if (wbAfterText) pushPre(`# 世界书设定\n${wbAfterText}`)
      if (writingPresetText) pushPre(writingPresetText)
      if (styleText) pushPostBeforeAssistantPrefill(styleText)
      if (memoryText) pushPre(memoryText)
      if (variablesText) pushPre(variablesText)
      if (tailModuleText) segments.push(tailModuleText)
      placeAuthorNoteTail()
      if (postHistoryText) pushPostBeforeAssistantPrefill(postHistoryText)
    }
  }

  if (authorNoteText && authorNotePosition === 'before-prompt') {
    segments.unshift(authorNoteText)
    preSegments.unshift(authorNoteText)
    preRoleSegments.unshift({ role: authorNoteRole, content: authorNoteText })
  }
  if (extBeforeBlocks.length > 0) {
    for (let i = extBeforeBlocks.length - 1; i >= 0; i--) {
      const blk = extBeforeBlocks[i]!
      segments.unshift(blk.text)
      preSegments.unshift(blk.text)
      preRoleSegments.unshift({ role: blk.role, content: blk.text })
    }
  }
  for (const blk of extAfterBlocks) {
    pushPostBeforeAssistantPrefill(blk.text, blk.role)
  }
  for (const flatTxt of extInChatFlatTexts) {
    // In non-rewrite DSH mode, still surface in-chat extension injections at tail of system prompt.
    segments.push(flatTxt)
  }

  // Harmonize writing-preset story envelope (e.g. <game>) with card media rules (<img>/<video>/<audio>)
  const harmonyNote = buildPresetCardHarmonyNote(
    allEvaluated,
    [cardText, wbBeforeText, wbAfterText].filter(Boolean).join('\n'),
    input.card,
  )
  if (harmonyNote) {
    pushPostBeforeAssistantPrefill(harmonyNote, 'system')
  }

  if (personaText && input.persona?.position === 'depth') {
    const depth = clampPersonaDepth(input.persona.depth)
    // depth 0 = closest to top, depth 4 = closest to end
    const insertIdx = Math.min(Math.round((depth / 4) * segments.length), segments.length)
    segments.splice(insertIdx, 0, personaText)
    const preInsertIdx = Math.min(Math.round((depth / 4) * preSegments.length), preSegments.length)
    preSegments.splice(preInsertIdx, 0, personaText)
    preRoleSegments.splice(preInsertIdx, 0, { role: input.persona.role || 'system', content: personaText })
  }

  const rawCardSection = segments.filter(Boolean).join('\n\n')
  const cardSection = sanitizePromptText(rawCardSection)

  // 5. User-owned NSFW slot (strictly OFF by default)
  const rawNsfw =
    input.config.nsfwEnabled && input.config.nsfwPrompt.trim()
      ? expandMacros(input.config.nsfwPrompt, macros).trim()
      : ''
  const nsfwSection = sanitizePromptText(rawNsfw)
  if (nsfwSection) {
    let insertAt = postSegments.length
    while (insertAt > 0 && postSegments[insertAt - 1]!.role === 'assistant') {
      insertAt--
    }
    postSegments.splice(insertAt, 0, { role: 'system', content: nsfwSection })
  }

  const chatSquash = input.writingPreset?.spresetMeta?.chatSquash
  const stLayout: StPromptLayout = {
    preHistorySystem: sanitizePromptText(preSegments.filter(Boolean).join('\n\n')),
    preHistorySegments: preRoleSegments
      .map((seg) => ({ ...seg, content: sanitizePromptText(seg.content) }))
      .filter((seg) => seg.content.trim().length > 0),
    inChatInjections: inChatInjections.filter((seg) => seg.content.trim().length > 0),
    postHistorySegments: postSegments
      .map((seg) => ({ ...seg, content: sanitizePromptText(seg.content) }))
      .filter((seg) => seg.content.trim().length > 0),
    isSpresetMeowssiah: evaluated.isSpresetMeowssiah,
    ...(evaluated.detectedReplyTool ? { detectedReplyTool: evaluated.detectedReplyTool } : {}),
    ...(chatSquash?.enabled ? { chatSquash } : {}),
    ...(evaluated.clewdRegexRules.length > 0 ? { clewdRegexRules: evaluated.clewdRegexRules } : {}),
  }

  // 6. Truthful section stats matching promptPreview 1:1
  const totalChars = cardSection.length + nsfwSection.length
  const stats: PromptSectionStats = {
    card: cardText.length,
    persona: personaText.length,
    worldbook: wbCombinedChars,
    writingPreset: writingPresetChars,
    memory: memoryText.length,
    variables: variablesText.length,
    style: styleText.length,
    authorNote: authorNoteText.length,
    nsfw: nsfwSection.length,
    totalChars,
    estimatedTokens: estimateTokens(cardSection) + estimateTokens(nsfwSection),
    matchedWorldbookEntries: wbResult.matchedNames,
  }

  return { cardSection, nsfwSection, stats, stLayout }
}
