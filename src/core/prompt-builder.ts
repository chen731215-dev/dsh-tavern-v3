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
  PromptSectionStats,
  SessionBinding,
  SessionMemory,
  TavernConfig,
  Worldbook,
  WritingPreset,
} from './types'
import { expandMacros, sanitizeModelOutput, sanitizePromptText, type MacroContext } from './macro-engine'
import { selectWorldbookEntries } from './worldbook'
import { formatVariablesCompact } from './var-engine'

const ANTI_CLICHE_RULES = [
  '写作风格约束：',
  '- 避免陈词滥调与套话（如“嘴角勾起一抹不易察觉的弧度”“空气仿佛凝固了”“眼中闪过一丝复杂的情绪”等）。',
  '- 用具体动作、感官细节与自然对话推进情节，不要替玩家决定心理活动或代写玩家发言。',
  '- 保持叙事节奏流畅，人物语言贴合各自性格与当下处境。',
].join('\n')

const RESTRICT_TOOLS_NOTE =
  '【扮演模式说明】当前为纯角色扮演/小说互动会话，除非用户明确提出技术或文件操作请求，否则不要主动调用代码、终端或文件工具，专注剧情演绎。'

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
  recentText: string
  lastUserMessage?: string
  lastCharMessage?: string
}

function createMacroContext(input: PromptBuildInput): MacroContext {
  return {
    user: input.persona?.name || '用户',
    char: input.card?.name || '角色',
    persona: input.persona?.description || '',
    lastUserMessage: input.lastUserMessage,
    lastCharMessage: input.lastCharMessage,
    vars: new Map<string, string>(),
    globalVars: new Map<string, string>(),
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

function buildCardBlock(card: CharacterCard | null, macros: MacroContext): string {
  if (!card) return ''
  const parts: string[] = [`# 角色卡：${card.name}`]
  if (card.description.trim()) {
    parts.push(`## 角色设定\n${expandMacros(card.description, macros).trim()}`)
  }
  if (card.personality.trim()) {
    parts.push(`## 性格特征\n${expandMacros(card.personality, macros).trim()}`)
  }
  if (card.scenario.trim()) {
    parts.push(`## 场景背景\n${expandMacros(card.scenario, macros).trim()}`)
  }
  if (card.systemPrompt?.trim()) {
    parts.push(`## 卡自带系统说明\n${expandMacros(card.systemPrompt, macros).trim()}`)
  }
  if (card.firstMessage.trim()) {
    const sample = expandMacros(card.firstMessage, macros).trim().slice(0, 1200)
    parts.push(`## 语气与文风参考（勿直接复述）\n${sample}`)
  }
  return parts.join('\n\n')
}

function buildWritingPresetBlock(preset: WritingPreset | null, macros: MacroContext): string {
  if (!preset) return ''
  const enabled = preset.modules.filter((m) => m.enabled && m.content.trim())
  if (enabled.length === 0) return ''
  const lines: string[] = []
  for (const mod of enabled) {
    const body = expandMacros(mod.content, macros).trim()
    if (!body) continue
    if (mod.role === 'user') {
      lines.push(`## [用户侧指令] ${mod.name}\n${body}`)
    } else if (mod.role === 'assistant') {
      lines.push(`## [助手侧约定] ${mod.name}\n${body}`)
    } else {
      lines.push(`## ${mod.name}\n${body}`)
    }
  }
  if (lines.length === 0) return ''
  return [`# 写作预设（${preset.name}）`, ...lines].join('\n\n')
}

function buildStyleBlock(config: TavernConfig, macros: MacroContext): string {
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
  if (config.restrictCodingTools) {
    parts.push(RESTRICT_TOOLS_NOTE)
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
 * Assemble the complete system prompt sections + stats for a Tavern session.
 */
export function buildSystemPrompt(input: PromptBuildInput): AssembledPrompt {
  const macros = createMacroContext(input)

  // 1. Evaluate writingPreset FIRST in exact module order so {{setvar}} / {{setglobalvar}}
  //    switch modules populate shared macroVars before card, worldbooks, style, authorNote, and nsfwPrompt.
  const writingPresetText = buildWritingPresetBlock(input.writingPreset, macros)

  // 2. Worldbook selection
  const wbResult = selectWorldbookEntries(
    input.worldbooks,
    input.recentText,
    input.binding.worldbookMode,
  )
  const wbBeforeText = wbResult.beforeEntries
    .map((e) => `### ${e.name}\n${expandMacros(e.content, macros).trim()}`)
    .join('\n\n')
  const wbAfterText = wbResult.afterEntries
    .map((e) => `### ${e.name}\n${expandMacros(e.content, macros).trim()}`)
    .join('\n\n')
  const wbCombinedChars = wbBeforeText.length + wbAfterText.length

  // 3. Remaining blocks (single deterministic system-prompt assembly)
  const cardText = buildCardBlock(input.card, macros)
  const personaText = buildPersonaBlock(input.persona, macros)
  const styleText = buildStyleBlock(input.config, macros)
  const memoryText = buildMemoryBlock(input.memory)
  const variablesText =
    input.config.injectVariablesToPrompt && input.variables && Object.keys(input.variables).length > 0
      ? `# 当前会话变量状态（请保持数值与设定一致）\n\`\`\`yaml\n${formatVariablesCompact(input.variables)}\n\`\`\``
      : ''
  const authorNoteText = input.binding.authorNote.trim()
    ? `# 当前场景作者注释\n${expandMacros(input.binding.authorNote, macros).trim()}`
    : ''
  const postHistoryText = input.card?.postHistoryInstructions?.trim()
    ? expandMacros(input.card.postHistoryInstructions, macros).trim()
    : ''

  // 3. Ordered segments with persona position / depth splicing (0 = top, 4 = end)
  const segments: string[] = []
  if (wbBeforeText) segments.push(`# 世界书设定（前置）\n${wbBeforeText}`)
  if (personaText && input.persona?.position === 'before') segments.push(personaText)
  if (cardText) segments.push(cardText)
  if (personaText && (!input.persona || input.persona.position === 'after')) segments.push(personaText)
  if (wbAfterText) segments.push(`# 世界书设定\n${wbAfterText}`)
  if (writingPresetText) segments.push(writingPresetText)
  if (styleText) segments.push(styleText)
  if (memoryText) segments.push(memoryText)
  if (variablesText) segments.push(variablesText)
  if (authorNoteText) segments.push(authorNoteText)
  if (postHistoryText) segments.push(postHistoryText)

  if (personaText && input.persona?.position === 'depth') {
    const depth = clampPersonaDepth(input.persona.depth)
    // depth 0 = closest to top, depth 4 = closest to end
    const insertIdx = Math.min(Math.round((depth / 4) * segments.length), segments.length)
    segments.splice(insertIdx, 0, personaText)
  }

  const rawCardSection = segments.filter(Boolean).join('\n\n---\n\n')
  const cardSection = sanitizePromptText(rawCardSection)

  // 4. User-owned NSFW slot (strictly OFF by default)
  const rawNsfw =
    input.config.nsfwEnabled && input.config.nsfwPrompt.trim()
      ? expandMacros(input.config.nsfwPrompt, macros).trim()
      : ''
  const nsfwSection = sanitizePromptText(rawNsfw)

  // 5. Truthful section stats matching promptPreview 1:1
  const totalChars = cardSection.length + nsfwSection.length
  const stats: PromptSectionStats = {
    card: cardText.length,
    persona: personaText.length,
    worldbook: wbCombinedChars,
    writingPreset: writingPresetText.length,
    memory: memoryText.length,
    variables: variablesText.length,
    style: styleText.length,
    authorNote: authorNoteText.length,
    nsfw: nsfwSection.length,
    totalChars,
    estimatedTokens: estimateTokens(cardSection) + estimateTokens(nsfwSection),
    matchedWorldbookEntries: wbResult.matchedNames,
  }

  return { cardSection, nsfwSection, stats }
}
