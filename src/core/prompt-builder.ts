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
  /** True when the active DSH Agent Preset is already a zero-tool Tavern preset (omits redundant coding-tool restraint note) */
  isZeroToolPreset?: boolean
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

interface EvaluatedModule {
  id: string
  name: string
  body: string
}

function evaluateWritingModules(preset: WritingPreset | null, macros: MacroContext): EvaluatedModule[] {
  if (!preset) return []
  const out: EvaluatedModule[] = []
  for (const mod of preset.modules) {
    if (!mod.enabled || !mod.content.trim()) continue
    const body = expandMacros(mod.content, macros).trim()
    if (!body) continue
    out.push({ id: mod.id, name: mod.name, body })
  }
  return out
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

function buildStyleBlock(config: TavernConfig, macros: MacroContext, isZeroToolPreset?: boolean): string {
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
  if (config.restrictCodingTools && !isZeroToolPreset) {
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
  const evaluatedModules = evaluateWritingModules(input.writingPreset, macros)
  const writingPresetChars = evaluatedModules.reduce((sum, m) => sum + m.body.length, 0)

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
  const cardDescText = input.card?.description.trim()
    ? expandMacros(input.card.description, macros).trim()
    : ''
  const cardPersonalityText = input.card?.personality.trim()
    ? expandMacros(input.card.personality, macros).trim()
    : ''
  const cardScenarioText = input.card?.scenario.trim()
    ? expandMacros(input.card.scenario, macros).trim()
    : ''
  const personaText = buildPersonaBlock(input.persona, macros)
  const styleText = buildStyleBlock(input.config, macros, input.isZeroToolPreset)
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

  // 4. Assemble segments using ST-native slotOrder (if present), implicit char//char wrapper, or clean fallback
  const segments: string[] = []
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

    const appendCardBundle = () => {
      if (placedCard || !cardText) return
      placedCard = true
      segments.push(cardText)
    }

    for (const token of slotOrder) {
      if (token === '@slot:worldInfoBefore') {
        if (wbBeforeText && !placedWbBefore) {
          placedWbBefore = true
          segments.push(wbBeforeText)
        }
      } else if (token === '@slot:worldInfoAfter') {
        if (wbAfterText && !placedWbAfter) {
          placedWbAfter = true
          segments.push(wbAfterText)
        }
      } else if (token === '@slot:personaDescription') {
        if (personaText && input.persona?.position !== 'depth' && !placedPersona) {
          placedPersona = true
          segments.push(personaText)
        }
      } else if (token === '@slot:charDescription') {
        if (hasSplitCardSlots) {
          placedCard = true
          if (cardDescText) segments.push(cardDescText)
          if (input.card?.systemPrompt?.trim()) {
            segments.push(expandMacros(input.card.systemPrompt, macros).trim())
          }
        } else {
          appendCardBundle()
        }
      } else if (token === '@slot:charPersonality') {
        if (cardPersonalityText) segments.push(cardPersonalityText)
      } else if (token === '@slot:scenario') {
        if (cardScenarioText) segments.push(cardScenarioText)
      } else if (token === '@slot:chatHistory') {
        // Place session memory & variables right at the chat-history boundary
        if (memoryText) segments.push(memoryText)
        if (variablesText) segments.push(variablesText)
      } else {
        const mod = modById.get(token)
        if (mod && !placedModIds.has(mod.id)) {
          placedModIds.add(mod.id)
          segments.push(mod.body)
        }
      }
    }

    // Append any unplaced resources cleanly so nothing configured by user is ever silently dropped
    if (wbBeforeText && !placedWbBefore) segments.unshift(wbBeforeText)
    if (personaText && !placedPersona && input.persona?.position !== 'depth') segments.push(personaText)
    if (cardText && !placedCard) segments.push(cardText)
    if (wbAfterText && !placedWbAfter) segments.push(wbAfterText)
    for (const mod of evaluatedModules) {
      if (!placedModIds.has(mod.id)) segments.push(mod.body)
    }
    if (!slotOrder.includes('@slot:chatHistory')) {
      if (memoryText) segments.push(memoryText)
      if (variablesText) segments.push(variablesText)
    }
    if (styleText) segments.push(styleText)
    if (authorNoteText) segments.push(authorNoteText)
    if (postHistoryText) segments.push(postHistoryText)
  } else {
    const charPair = findImplicitCharWrapperPair(evaluatedModules)
    if (charPair) {
      // Already-imported ST preset with explicit <char> / </char> wrapper modules (e.g. Meowssiah):
      // wrap worldbooks + card cleanly between the opener and closer in ST order!
      for (let i = 0; i <= charPair.openIdx; i++) {
        segments.push(evaluatedModules[i]!.body)
      }
      if (wbBeforeText) segments.push(wbBeforeText)
      if (personaText && input.persona?.position === 'before') segments.push(personaText)
      if (cardText) segments.push(cardText)
      if (personaText && (!input.persona || input.persona.position === 'after')) segments.push(personaText)
      if (wbAfterText) segments.push(wbAfterText)
      for (let i = charPair.openIdx + 1; i < evaluatedModules.length; i++) {
        segments.push(evaluatedModules[i]!.body)
      }
      if (memoryText) segments.push(memoryText)
      if (variablesText) segments.push(variablesText)
      if (styleText) segments.push(styleText)
      if (authorNoteText) segments.push(authorNoteText)
      if (postHistoryText) segments.push(postHistoryText)
    } else {
      // Standard fallback assembly (pure writing-preset content without UI headings)
      const writingPresetText = evaluatedModules.map((m) => m.body).join('\n\n')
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
    }
  }

  if (personaText && input.persona?.position === 'depth') {
    const depth = clampPersonaDepth(input.persona.depth)
    // depth 0 = closest to top, depth 4 = closest to end
    const insertIdx = Math.min(Math.round((depth / 4) * segments.length), segments.length)
    segments.splice(insertIdx, 0, personaText)
  }

  const rawCardSection = segments.filter(Boolean).join('\n\n')
  const cardSection = sanitizePromptText(rawCardSection)

  // 5. User-owned NSFW slot (strictly OFF by default)
  const rawNsfw =
    input.config.nsfwEnabled && input.config.nsfwPrompt.trim()
      ? expandMacros(input.config.nsfwPrompt, macros).trim()
      : ''
  const nsfwSection = sanitizePromptText(rawNsfw)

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

  return { cardSection, nsfwSection, stats }
}
