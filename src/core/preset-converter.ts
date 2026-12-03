/**
 * SillyTavern Chat Completion Preset -> v3 WritingPreset converter.
 *
 * Clear concept: WritingPreset holds prompt modules (style, rules, formatting),
 * completely separate from DSH Agent Presets.
 */

import type { RegexRule, WritingModule, WritingPreset } from './types'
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

const STRUCTURAL_PLACEHOLDERS = new Set([
  ...PRESERVED_SLOTS,
  'dialogueExamples',
  'jailbreak',
  'enhanceDefinitions',
])

const SEPARATOR_NAME_RE = /^(?:[-=_*~─═·•\s]{3,}|废稿|SPreset|===|---)/i

interface StPromptItem {
  identifier?: string
  name?: string
  content?: string
  role?: string
  enabled?: boolean
  marker?: boolean
  system_prompt?: boolean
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
  const raw =
    ext?.regex_scripts ??
    ext?.regexScripts ??
    obj.regex_scripts ??
    obj.regexScripts
  return parseStRegexScripts(raw, 'preset', 'preset-rx')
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

  const obj = raw as Record<string, unknown>
  const presetName = String(obj.name || fallbackName).trim() || fallbackName
  const regexScripts = extractPresetRegexScripts(obj)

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
      updatedAt: now,
    }
  }

  // SillyTavern Chat Completion Preset shape: { prompts: [...], prompt_order?: [...] }
  const prompts = (Array.isArray(obj.prompts) ? obj.prompts : []) as StPromptItem[]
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
    if (!content) return
    const name = String(item.name || ident || `模块 ${modules.length + 1}`).trim()
    if (SEPARATOR_NAME_RE.test(name)) return
    const dedupeKey = `${name}::${content}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)

    const role = item.role === 'user' || item.role === 'assistant' ? item.role : 'system'
    const enabled = enabledOverride !== undefined ? enabledOverride : item.enabled !== false
    const modId = ident || `mod-${modules.length + 1}`

    modules.push({
      id: modId,
      name,
      content,
      enabled,
      role,
      order: modules.length,
    })
    slotOrder.push(modId)
  }

  if (chosenOrder && chosenOrder.length > 0) {
    for (const row of chosenOrder) {
      if (!row || !row.identifier) continue
      const item = byId.get(row.identifier)
      addPrompt(item, row.enabled, row.identifier)
    }
  } else {
    for (const p of prompts) {
      addPrompt(p, p.enabled, p.identifier)
    }
  }

  const rxNote = regexScripts.length > 0 ? `，正则 ${regexScripts.length} 条` : ''
  return {
    id,
    name: presetName,
    description: `导入自 ST 预设（共 ${modules.length} 条模块，${modules.filter((m) => m.enabled).length} 条启用${rxNote}）`,
    modules,
    ...(seenSlots.size > 0 ? { slotOrder } : {}),
    ...(regexScripts.length > 0 ? { regexScripts } : {}),
    updatedAt: now,
  }
}
