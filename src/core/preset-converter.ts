/**
 * SillyTavern Chat Completion Preset -> v3 WritingPreset converter.
 *
 * Clear concept: WritingPreset holds prompt modules (style, rules, formatting),
 * completely separate from DSH Agent Presets.
 *
 * Fidelity rules (v3.3.1):
 *  - NEVER drop a prompt that carries real text. `jailbreak` / `enhanceDefinitions`
 *    are NOT structural placeholders — they are ordinary injectable prompts in ST
 *    (e.g. 小猫之神's `（不要关）召唤术` and `继续游戏`).
 *  - Separator skipping is content-aware: only pure decoration (`-----`, `=====`,
 *    `----角色控制----` with nothing else) is skipped, never a divider-named module
 *    that actually contains 衔接台词 / 规则文本.
 *  - ST `injection_depth` / `injection_position` survive the import so the builder
 *    can place "recent turn" instructions at the tail instead of the top.
 *  - ST sampling scalars (temperature / max_tokens / stop) survive as `sampling`.
 *  - Unsupported ST extensions (`SPreset`, `tavern_helper`) are recorded so the UI can
 *    tell the user why a preset will behave differently than in SillyTavern.
 */

import type {
  RegexRule,
  WritingModule,
  WritingPreset,
  WritingPresetChatSquash,
  WritingPresetSampling,
  WritingPresetSpresetMeta,
} from './types'
import { parseStRegexScripts } from './card-parser'

const PRESERVED_SLOTS = new Set([
  'worldInfoBefore',
  'worldInfoAfter',
  'personaDescription',
  'charDescription',
  'charPersonality',
  'scenario',
  'chatHistory',
])

/**
 * ST marker identifiers that are pure structural placeholders AND carry no text of
 * their own. Anything else (notably `jailbreak` / `enhanceDefinitions`) is a real
 * prompt and must be kept.
 */
const STRUCTURAL_PLACEHOLDERS = new Set([
  ...PRESERVED_SLOTS,
  'dialogueExamples',
])

/** ST extensions this plugin executes natively. Everything else is inert. */
const SUPPORTED_EXTENSIONS = new Set([
  'regex_scripts',
  'regexScripts',
  'world',
  'depth_prompt',
  'character_book',
])

/** ST extensions that actively rewrite the outgoing request and cannot run here. */
const REQUEST_REWRITING_EXTENSIONS = new Set(['SPreset', 'tavern_helper', 'quick_replies'])

/** True when a string holds nothing but decoration / whitespace. */
function isPureDecoration(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return true
  // Strip decoration characters; whatever remains must be empty for this to be a divider.
  return trimmed.replace(/[-=_*~─═·•#|<>/\\[\]()（）【】\s]/g, '').length === 0
}

/**
 * A module name is a real separator only when the name itself is decoration AND the
 * body is decoration too. `----角色控制----` with 300 chars of rules under it keeps it.
 */
function isSeparatorItem(name: string, content: string): boolean {
  return isPureDecoration(name) && isPureDecoration(content)
}

interface StPromptItem {
  identifier?: string
  name?: string
  content?: string
  role?: string
  enabled?: boolean
  marker?: boolean
  system_prompt?: boolean
  injection_position?: number
  injection_depth?: number
  injection_order?: number
}

interface StOrderBlock {
  character_id?: number
  order?: Array<{ identifier?: string; enabled?: boolean }>
}

function extractPresetRegexScripts(obj: Record<string, unknown>): RegexRule[] {
  const ext =
    obj.extensions && typeof obj.extensions === 'object' && !Array.isArray(obj.extensions)
      ? (obj.extensions as Record<string, unknown>)
      : null
  const spreset =
    ext?.SPreset && typeof ext.SPreset === 'object' && !Array.isArray(ext.SPreset)
      ? (ext.SPreset as Record<string, unknown>)
      : null
  const spRegexBinding =
    spreset?.RegexBinding && typeof spreset.RegexBinding === 'object'
      ? (spreset.RegexBinding as Record<string, unknown>)
      : null
  const raw =
    ext?.regex_scripts ??
    ext?.regexScripts ??
    spRegexBinding?.regexes ??
    obj.regex_scripts ??
    obj.regexScripts
  return parseStRegexScripts(raw, 'preset', 'preset-rx')
}

function extractSampling(obj: Record<string, unknown>): WritingPresetSampling | undefined {
  const num = (value: unknown): number | undefined => {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  const temperature = num(obj.temperature)
  const maxTokensRaw = num(obj.openai_max_tokens) ?? num(obj.max_tokens)
  const stop = Array.isArray(obj.stop)
    ? obj.stop.map((s) => String(s ?? '')).filter((s) => s.length > 0).slice(0, 4)
    : Array.isArray(obj.stop_sequence)
      ? obj.stop_sequence.map((s) => String(s ?? '')).filter((s) => s.length > 0).slice(0, 4)
      : []
  const sampling: WritingPresetSampling = {
    ...(temperature !== undefined ? { temperature } : {}),
    // ST writes 65535 for "no limit"; forwarding that as a real cap is meaningless.
    ...(maxTokensRaw !== undefined && maxTokensRaw > 0 && maxTokensRaw < 60000
      ? { maxTokens: Math.round(maxTokensRaw) }
      : {}),
    ...(stop.length > 0 ? { stop } : {}),
    ...(num(obj.top_p) !== undefined ? { topP: num(obj.top_p) } : {}),
    ...(num(obj.top_k) !== undefined ? { topK: num(obj.top_k) } : {}),
  }
  return Object.keys(sampling).length > 0 ? sampling : undefined
}

function extractUnsupportedExtensions(obj: Record<string, unknown>): string[] {
  const ext = obj.extensions
  if (!ext || typeof ext !== 'object' || Array.isArray(ext)) return []
  const record = ext as Record<string, unknown>
  const out: string[] = []
  for (const key of Object.keys(record)) {
    if (SUPPORTED_EXTENSIONS.has(key)) continue
    if (!REQUEST_REWRITING_EXTENSIONS.has(key)) continue
    const value = record[key]
    const size = value === undefined ? 0 : (JSON.stringify(value) ?? '').length
    // Only worth warning about when the payload really carries logic.
    if (size > 500) out.push(key)
  }
  return out
}

function extractSpresetMeta(obj: Record<string, unknown>): WritingPresetSpresetMeta | undefined {
  const ext = obj.extensions
  if (!ext || typeof ext !== 'object' || Array.isArray(ext)) return undefined
  const spreset = (ext as Record<string, unknown>).SPreset
  if (!spreset || typeof spreset !== 'object' || Array.isArray(spreset)) return undefined
  const sp = spreset as Record<string, unknown>

  const frp =
    sp.FinalRequestProcessing && typeof sp.FinalRequestProcessing === 'object'
      ? (sp.FinalRequestProcessing as Record<string, unknown>)
      : null
  const frpScript = typeof frp?.script === 'string' ? frp.script : ''
  const hasFinalRequestProcessing = frp?.enabled === true && frpScript.length > 0

  let replyToolName: string | undefined
  const toolBindings =
    sp.ToolBindings && typeof sp.ToolBindings === 'object' && !Array.isArray(sp.ToolBindings)
      ? (sp.ToolBindings as Record<string, unknown>)
      : null
  if (toolBindings) {
    for (const entry of Object.values(toolBindings)) {
      if (!entry || typeof entry !== 'object') continue
      const rec = entry as Record<string, unknown>
      if (rec.enabled === false) continue
      const resolved = typeof rec.resolvedName === 'string' ? rec.resolvedName.trim() : ''
      const formName =
        rec.form && typeof rec.form === 'object' && typeof (rec.form as Record<string, unknown>).name === 'string'
          ? String((rec.form as Record<string, unknown>).name).trim()
          : ''
      const candidate = resolved || formName
      if (candidate && /^[A-Za-z0-9_-]{1,64}$/.test(candidate)) {
        replyToolName = candidate
        break
      }
    }
  }
  if (!replyToolName && frpScript) {
    const m = /name\s*:\s*['"]([A-Za-z0-9_-]*reply[A-Za-z0-9_-]*)['"]/i.exec(frpScript)
    if (m?.[1]) replyToolName = m[1]
  }

  const suppressNativeReasoning =
    /EFFORT LEVEL:\s*0/i.test(frpScript) || /delete\s+request\.reasoning_effort/.test(frpScript)

  let chatSquash: WritingPresetChatSquash | undefined
  const cs =
    sp.ChatSquash && typeof sp.ChatSquash === 'object' && !Array.isArray(sp.ChatSquash)
      ? (sp.ChatSquash as Record<string, unknown>)
      : null
  if (cs && cs.enabled === true) {
    const roleRaw = typeof cs.role === 'string' ? cs.role : 'follow'
    chatSquash = {
      enabled: true,
      parseClewd: cs.parse_clewd === true,
      role: roleRaw === 'user' || roleRaw === 'system' ? roleRaw : 'follow',
      userPrefix: typeof cs.user_prefix === 'string' ? cs.user_prefix : '\n\nHuman: ',
      userSuffix: typeof cs.user_suffix === 'string' ? cs.user_suffix : '',
      charPrefix: typeof cs.char_prefix === 'string' ? cs.char_prefix : '\n\nAssistant: ',
      charSuffix: typeof cs.char_suffix === 'string' ? cs.char_suffix : '',
      prefixSystem: typeof cs.prefix_system === 'string' ? cs.prefix_system : '',
      suffixSystem: typeof cs.suffix_system === 'string' ? cs.suffix_system : '',
      enableSquashedSeparator: cs.enable_squashed_separator === true,
      squashedSeparatorRegex: cs.squashed_separator_regex === true,
      squashedSeparatorString:
        typeof cs.squashed_separator_string === 'string' ? cs.squashed_separator_string : '',
      ...(typeof cs.squashed_post_history === 'string' && cs.squashed_post_history.trim()
        ? { squashedPostHistory: cs.squashed_post_history }
        : {}),
    }
  }

  if (!hasFinalRequestProcessing && !replyToolName && !chatSquash) return undefined
  return {
    hasFinalRequestProcessing,
    ...(replyToolName ? { replyToolName } : {}),
    ...(suppressNativeReasoning ? { suppressNativeReasoning: true } : {}),
    ...(chatSquash ? { chatSquash } : {}),
  }
}

export function isStChatPreset(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  const obj = raw as Record<string, unknown>
  return Array.isArray(obj.prompts) && obj.prompts.length > 0
}

/**
 * Convert an ST Chat Completion Preset JSON (or tavern-v2 preset pack JSON)
 * into a clean WritingPreset.
 */
export function convertStPreset(raw: unknown, fallbackName = '导入写作预设'): WritingPreset {
  const now = Date.now()
  const id = `wp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`

  if (!raw || typeof raw !== 'object') {
    return { id, name: fallbackName, modules: [], updatedAt: now }
  }

  // Unwrap single-item array or `{ preset: ... }` / `{ data: ... }` envelopes
  let root: unknown = raw
  if (Array.isArray(root) && root.length > 0 && root[0] && typeof root[0] === 'object') {
    root = root[0]
  }
  let obj = root as Record<string, unknown>
  if (!obj.prompts && !obj.modules) {
    if (obj.preset && typeof obj.preset === 'object' && !Array.isArray(obj.preset)) {
      obj = obj.preset as Record<string, unknown>
    } else if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
      obj = obj.data as Record<string, unknown>
    }
  }
  const presetName = String(obj.name || fallbackName).trim() || fallbackName
  const regexScripts = extractPresetRegexScripts(obj)
  const sampling = extractSampling(obj)
  const unsupportedExtensions = extractUnsupportedExtensions(obj)
  const spresetMeta = extractSpresetMeta(obj)

  // Native v3 / tavern-v2 pack shape: { name, modules: [...] }
  if (Array.isArray(obj.modules)) {
    const modules: WritingModule[] = obj.modules
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m, idx) => ({
        id: String(m.id || `mod-${idx + 1}`),
        name: String(m.name || `模块 ${idx + 1}`).trim(),
        content: String(m.content || ''),
        enabled: m.enabled !== false,
        role: (m.role === 'user' || m.role === 'assistant' ? m.role : 'system') as WritingModule['role'],
        order: typeof m.order === 'number' ? m.order : idx,
        ...(typeof m.injectionDepth === 'number' ? { injectionDepth: m.injectionDepth } : {}),
      }))
      .filter((m) => m.content.trim().length > 0)
    const slotOrder = Array.isArray(obj.slotOrder)
      ? obj.slotOrder.map((s) => String(s || '').trim()).filter(Boolean)
      : undefined
    return {
      id,
      name: presetName,
      modules,
      ...(slotOrder && slotOrder.length > 0 ? { slotOrder } : {}),
      ...(regexScripts.length > 0 ? { regexScripts } : {}),
      ...(sampling ? { sampling } : {}),
      ...(unsupportedExtensions.length > 0 ? { unsupportedExtensions } : {}),
      ...(spresetMeta ? { spresetMeta } : {}),
      updatedAt: now,
    }
  }

  // SillyTavern Chat Completion Preset shape: { prompts: [...] | {...}, prompt_order?: [...] }
  const prompts: StPromptItem[] = Array.isArray(obj.prompts)
    ? (obj.prompts as StPromptItem[])
    : obj.prompts && typeof obj.prompts === 'object'
      ? (Object.values(obj.prompts as Record<string, unknown>).filter(
          (v): v is StPromptItem => Boolean(v && typeof v === 'object'),
        ) as StPromptItem[])
      : []
  const byId = new Map<string, StPromptItem>()
  for (const p of prompts) {
    if (p && typeof p.identifier === 'string') {
      byId.set(p.identifier, p)
    }
  }

  // Pick the prompt_order block with the most entries (matches ST & tavern-v2 convention)
  let chosenOrder: Array<{ identifier?: string; enabled?: boolean }> | null = null
  if (Array.isArray(obj.prompt_order)) {
    for (const block of obj.prompt_order as StOrderBlock[]) {
      if (block && Array.isArray(block.order)) {
        if (!chosenOrder || block.order.length > chosenOrder.length) {
          chosenOrder = block.order
        }
      }
    }
  }

  const modules: WritingModule[] = []
  const slotOrder: string[] = []
  const seenSlots = new Set<string>()
  const seen = new Set<string>()
  const maxModules = 1000

  const recordSlot = (ident: string) => {
    if (!PRESERVED_SLOTS.has(ident)) return
    const token = `@slot:${ident}`
    if (seenSlots.has(token)) return
    seenSlots.add(token)
    slotOrder.push(token)
  }

  const addPrompt = (item: StPromptItem | undefined, enabledOverride?: boolean, orderIdent?: string) => {
    const ident = String(item?.identifier || orderIdent || '')
    if (ident && PRESERVED_SLOTS.has(ident)) {
      recordSlot(ident)
      return
    }
    if (!item || modules.length >= maxModules) return
    if (item.marker === true) return
    if (ident && STRUCTURAL_PLACEHOLDERS.has(ident)) return

    const content = String(item.content || '').trim()
    // Real prompts sometimes import with empty text — nothing to inject, so skip silently.
    if (!content) return

    const name = String(item.name || ident || `模块 ${modules.length + 1}`).trim()
    if (isSeparatorItem(name, content)) return
    const dedupeKey = `${name}::${content}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)

    const role = item.role === 'user' || item.role === 'assistant' ? item.role : 'system'
    const enabled = enabledOverride !== undefined ? enabledOverride : item.enabled !== false
    const modId = ident || `mod-${modules.length + 1}`
    const injectionDepthRaw = Number(item.injection_depth)
    const injectionDepth =
      Number.isFinite(injectionDepthRaw) && injectionDepthRaw > 0 ? Math.round(injectionDepthRaw) : undefined
    const injectionPositionRaw = Number(item.injection_position)

    modules.push({
      id: modId,
      name,
      content,
      enabled,
      role,
      order: modules.length,
      ...(injectionDepth !== undefined ? { injectionDepth } : {}),
      ...(Number.isFinite(injectionPositionRaw) ? { injectionPosition: Math.round(injectionPositionRaw) } : {}),
    })
    slotOrder.push(modId)
  }

  if (chosenOrder && chosenOrder.length > 0) {
    for (const row of chosenOrder) {
      if (!row || !row.identifier) continue
      const item = byId.get(row.identifier)
      addPrompt(item, row.enabled, row.identifier)
    }
    // If prompt_order referenced only empty/missing identifiers, fall back to raw prompts array
    if (modules.length === 0 && prompts.length > 0) {
      for (const p of prompts) {
        addPrompt(p, p.enabled, p.identifier)
      }
    }
  } else {
    for (const p of prompts) {
      addPrompt(p, p.enabled, p.identifier)
    }
  }

  // Fallback for legacy OpenAI / Instruct / System Prompt presets without `prompts[]`
  if (modules.length === 0) {
    const legacyFields: Array<{ key: string; label: string; role: WritingModule['role'] }> = [
      { key: 'main_prompt', label: '主提示词 (Main Prompt)', role: 'system' },
      { key: 'system_prompt', label: '系统提示词 (System Prompt)', role: 'system' },
      { key: 'content', label: '预设正文', role: 'system' },
      { key: 'enhance_definitions', label: '角色设定强化', role: 'system' },
      { key: 'jailbreak_prompt', label: '后置指令 (Post-History)', role: 'system' },
      { key: 'post_history_instructions', label: '后置指令 (Post-History)', role: 'system' },
      { key: 'impersonation_prompt', label: '续写/扮演提示', role: 'system' },
    ]
    for (const field of legacyFields) {
      const val = obj[field.key]
      if (typeof val === 'string' && val.trim().length > 0) {
        const text = val.trim()
        const dedupeKey = `${field.label}::${text}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        modules.push({
          id: `legacy-${field.key}`,
          name: field.label,
          content: text,
          enabled: true,
          role: field.role,
          order: modules.length,
        })
      }
    }
  }

  const rxNote = regexScripts.length > 0 ? `，正则 ${regexScripts.length} 条` : ''
  const extNote =
    unsupportedExtensions.length > 0
      ? spresetMeta?.hasFinalRequestProcessing
        ? `；含 ST 扩展：${unsupportedExtensions.join('、')}（已识别${spresetMeta.replyToolName ? ` ${spresetMeta.replyToolName} ` : ' '}工具通道，开启「请求期改写」后可自动兼容）`
        : spresetMeta?.chatSquash?.enabled
          ? `；含 ST 扩展：${unsupportedExtensions.join('、')}（已识别 ChatSquash${spresetMeta.chatSquash.parseClewd ? ' + Clewd 正则' : ''}，开启「请求期改写」后可自动兼容）`
          : `；含无法原生执行的 ST 扩展：${unsupportedExtensions.join('、')}`
      : ''
  return {
    id,
    name: presetName,
    description: `导入自 ST 预设（共 ${modules.length} 条模块，${modules.filter((m) => m.enabled).length} 条启用${rxNote}${extNote}）`,
    modules,
    ...(seenSlots.size > 0 ? { slotOrder } : {}),
    ...(regexScripts.length > 0 ? { regexScripts } : {}),
    ...(sampling ? { sampling } : {}),
    ...(unsupportedExtensions.length > 0 ? { unsupportedExtensions } : {}),
    ...(spresetMeta ? { spresetMeta } : {}),
    updatedAt: now,
  }
}
