/**
 * Layer 2 — Portable Library Bundle & Session Archive Sync (v3.4.0).
 *
 * Enables one-click backup and cross-device migration (PC <-> mobile `dsh-go` <-> new PC):
 *  - `exportLibraryBundle` / `importLibraryBundle`: full library export & conflict-aware merge
 *    (`skip` | `overwrite` | `rename`), dry-run preview, embedded-worldbook ID remapping,
 *    and strict API-key redaction (never exports or clobbers secrets).
 *  - `exportSessionArchive` / `importSessionArchive`: portable session snapshot (binding +
 *    variables + memory) with name-based fallback resolution when IDs differ across devices.
 */

import type {
  BundleCategoryCounts,
  BundleConflictStrategy,
  CharacterCard,
  LibraryBundleImportReport,
  LibraryBundlePayload,
  PlayerPersona,
  RegexRule,
  SessionArchivePayload,
  SessionBinding,
  TavernConfig,
  Worldbook,
  WritingPreset,
} from '../core/index'
import { deepClone, sanitizeModelOutput } from '../core/index'
import type { LibraryStore } from './library-store'
import type { SessionStore } from './session-store'

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function normKey(name: string): string {
  return String(name || '').trim().toLowerCase()
}

function makeFreshId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function emptyCounts(): BundleCategoryCounts {
  return { added: 0, overwritten: 0, renamed: 0, skipped: 0 }
}

function uniqueImportedName(baseName: string, existingNames: Set<string>): string {
  const clean = String(baseName || '未命名').trim() || '未命名'
  let candidate = `${clean} (导入)`
  let n = 2
  while (existingNames.has(normKey(candidate))) {
    candidate = `${clean} (导入 ${n++})`
  }
  existingNames.add(normKey(candidate))
  return candidate
}

/**
 * Export the full Tavern library as a portable v1 bundle.
 * Always strips `summaryLlm.apiKey` so credentials never leak into shared backup files.
 */
export function exportLibraryBundle(
  libraryStore: LibraryStore,
  appVersion: string,
): LibraryBundlePayload {
  const cfg = deepClone(libraryStore.getConfig())
  cfg.summaryLlm.apiKey = ''
  return {
    format: 'dsh-tavern-library-bundle',
    version: 1,
    exportedAt: Date.now(),
    appVersion,
    cards: libraryStore.listCards(),
    worldbooks: libraryStore.listWorldbooks(),
    presets: libraryStore.listPresets(),
    personas: libraryStore.listPersonas(),
    regexRules: libraryStore.listRegexRules(),
    config: cfg,
  }
}

export interface BundleImportOptions {
  strategy?: BundleConflictStrategy
  includeConfig?: boolean
  dryRun?: boolean
}

function parseRawBundle(raw: unknown): {
  cards: CharacterCard[]
  worldbooks: Worldbook[]
  presets: WritingPreset[]
  personas: PlayerPersona[]
  regexRules: RegexRule[]
  config?: Partial<TavernConfig>
} {
  if (!isPlainRecord(raw)) {
    throw new Error('导入包格式无效：根节点必须是 JSON 对象')
  }
  const hasAnyAssetArray =
    Array.isArray(raw.cards) ||
    Array.isArray(raw.worldbooks) ||
    Array.isArray(raw.presets) ||
    Array.isArray(raw.personas) ||
    Array.isArray(raw.regexRules)
  if (raw.format !== 'dsh-tavern-library-bundle' && !hasAnyAssetArray) {
    throw new Error('不是有效的 dsh-tavern 素材库备份包')
  }
  return {
    cards: Array.isArray(raw.cards) ? (raw.cards.filter(isPlainRecord) as unknown as CharacterCard[]) : [],
    worldbooks: Array.isArray(raw.worldbooks)
      ? (raw.worldbooks.filter(isPlainRecord) as unknown as Worldbook[])
      : [],
    presets: Array.isArray(raw.presets)
      ? (raw.presets.filter(isPlainRecord) as unknown as WritingPreset[])
      : [],
    personas: Array.isArray(raw.personas)
      ? (raw.personas.filter(isPlainRecord) as unknown as PlayerPersona[])
      : [],
    regexRules: Array.isArray(raw.regexRules)
      ? (raw.regexRules.filter(isPlainRecord) as unknown as RegexRule[])
      : [],
    config: isPlainRecord(raw.config) ? (raw.config as Partial<TavernConfig>) : undefined,
  }
}

/**
 * Import a portable library bundle (or legacy `exportBackup()` JSON) into `LibraryStore`.
 * Supports `dryRun` preview and `skip` / `overwrite` / `rename` conflict handling.
 */
export function importLibraryBundle(
  libraryStore: LibraryStore,
  rawBundle: unknown,
  opts: BundleImportOptions = {},
): LibraryBundleImportReport {
  const parsed = parseRawBundle(rawBundle)
  const strategy: BundleConflictStrategy =
    opts.strategy === 'overwrite' || opts.strategy === 'rename' ? opts.strategy : 'skip'
  const dryRun = opts.dryRun === true
  const warnings: string[] = []

  const counts = {
    cards: emptyCounts(),
    worldbooks: emptyCounts(),
    presets: emptyCounts(),
    personas: emptyCounts(),
    regexRules: emptyCounts(),
  }

  // 1. Worldbooks first so we can remap card.embeddedWorldbookId when renaming
  const existingWbs = libraryStore.listWorldbooks()
  const wbById = new Map(existingWbs.map((w) => [w.id, w]))
  const wbByName = new Map(existingWbs.map((w) => [normKey(w.name), w]))
  const wbNames = new Set(existingWbs.map((w) => normKey(w.name)))
  const wbIdRemap = new Map<string, string>()

  for (const incoming of parsed.worldbooks) {
    if (typeof incoming.name !== 'string' || !Array.isArray(incoming.entries)) {
      warnings.push('跳过了一条结构不完整的世界书记录')
      continue
    }
    const match = wbById.get(incoming.id) ?? wbByName.get(normKey(incoming.name))
    if (!match) {
      counts.worldbooks.added++
      wbNames.add(normKey(incoming.name))
      if (!dryRun) {
        const saved = libraryStore.saveWorldbook(deepClone(incoming))
        wbIdRemap.set(incoming.id, saved.id)
      }
    } else if (strategy === 'skip') {
      counts.worldbooks.skipped++
      wbIdRemap.set(incoming.id, match.id)
    } else if (strategy === 'overwrite') {
      counts.worldbooks.overwritten++
      wbIdRemap.set(incoming.id, match.id)
      if (!dryRun) {
        libraryStore.saveWorldbook({ ...deepClone(incoming), id: match.id })
      }
    } else {
      counts.worldbooks.renamed++
      const nextId = makeFreshId('wb')
      const nextName = uniqueImportedName(incoming.name, wbNames)
      wbIdRemap.set(incoming.id, nextId)
      if (!dryRun) {
        libraryStore.saveWorldbook({ ...deepClone(incoming), id: nextId, name: nextName })
      }
    }
  }

  // 2. Character Cards (with embeddedWorldbookId remapping)
  const existingCards = libraryStore.listCards()
  const cardById = new Map(existingCards.map((c) => [c.id, c]))
  const cardByName = new Map(existingCards.map((c) => [normKey(c.name), c]))
  const cardNames = new Set(existingCards.map((c) => normKey(c.name)))

  for (const incoming of parsed.cards) {
    if (typeof incoming.name !== 'string') {
      warnings.push('跳过了一条缺少名称的角色卡记录')
      continue
    }
    const clone = deepClone(incoming)
    if (clone.embeddedWorldbookId && wbIdRemap.has(clone.embeddedWorldbookId)) {
      clone.embeddedWorldbookId = wbIdRemap.get(clone.embeddedWorldbookId)
    }
    const match = cardById.get(clone.id) ?? cardByName.get(normKey(clone.name))
    if (!match) {
      counts.cards.added++
      cardNames.add(normKey(clone.name))
      if (!dryRun) libraryStore.saveCard(clone)
    } else if (strategy === 'skip') {
      counts.cards.skipped++
    } else if (strategy === 'overwrite') {
      counts.cards.overwritten++
      if (!dryRun) libraryStore.saveCard({ ...clone, id: match.id })
    } else {
      counts.cards.renamed++
      const nextName = uniqueImportedName(clone.name, cardNames)
      if (!dryRun) libraryStore.saveCard({ ...clone, id: makeFreshId('card'), name: nextName })
    }
  }

  // 3. Writing Presets
  const existingPresets = libraryStore.listPresets()
  const presetById = new Map(existingPresets.map((p) => [p.id, p]))
  const presetByName = new Map(existingPresets.map((p) => [normKey(p.name), p]))
  const presetNames = new Set(existingPresets.map((p) => normKey(p.name)))

  for (const incoming of parsed.presets) {
    if (typeof incoming.name !== 'string' || !Array.isArray(incoming.modules)) {
      warnings.push('跳过了一条结构不完整的写作预设记录')
      continue
    }
    const match = presetById.get(incoming.id) ?? presetByName.get(normKey(incoming.name))
    if (!match) {
      counts.presets.added++
      presetNames.add(normKey(incoming.name))
      if (!dryRun) libraryStore.savePreset(deepClone(incoming))
    } else if (strategy === 'skip') {
      counts.presets.skipped++
    } else if (strategy === 'overwrite') {
      counts.presets.overwritten++
      if (!dryRun) libraryStore.savePreset({ ...deepClone(incoming), id: match.id })
    } else {
      counts.presets.renamed++
      const nextName = uniqueImportedName(incoming.name, presetNames)
      if (!dryRun) {
        libraryStore.savePreset({ ...deepClone(incoming), id: makeFreshId('wp'), name: nextName })
      }
    }
  }

  // 4. Player Personas
  const existingPersonas = libraryStore.listPersonas()
  const personaById = new Map(existingPersonas.map((p) => [p.id, p]))
  const personaByName = new Map(existingPersonas.map((p) => [normKey(p.name), p]))
  const personaNames = new Set(existingPersonas.map((p) => normKey(p.name)))

  for (const incoming of parsed.personas) {
    if (typeof incoming.name !== 'string') continue
    const match = personaById.get(incoming.id) ?? personaByName.get(normKey(incoming.name))
    if (!match) {
      counts.personas.added++
      personaNames.add(normKey(incoming.name))
      if (!dryRun) libraryStore.savePersona(deepClone(incoming))
    } else if (strategy === 'skip') {
      counts.personas.skipped++
    } else if (strategy === 'overwrite') {
      counts.personas.overwritten++
      if (!dryRun) libraryStore.savePersona({ ...deepClone(incoming), id: match.id })
    } else {
      counts.personas.renamed++
      const nextName = uniqueImportedName(incoming.name, personaNames)
      if (!dryRun) {
        libraryStore.savePersona({ ...deepClone(incoming), id: makeFreshId('persona'), name: nextName })
      }
    }
  }

  // 5. Global Regex Rules
  const existingRx = libraryStore.listRegexRules()
  const rxById = new Map(existingRx.map((r) => [r.id, r]))
  const rxBySig = new Map(existingRx.map((r) => [`${normKey(r.name)}::${r.findRegex}`, r]))
  const rxNames = new Set(existingRx.map((r) => normKey(r.name)))

  for (const incoming of parsed.regexRules) {
    if (typeof incoming.findRegex !== 'string') continue
    const sig = `${normKey(incoming.name)}::${incoming.findRegex}`
    const match = rxById.get(incoming.id) ?? rxBySig.get(sig)
    if (!match) {
      counts.regexRules.added++
      rxNames.add(normKey(incoming.name))
      if (!dryRun) libraryStore.saveRegexRule(deepClone(incoming))
    } else if (strategy === 'skip') {
      counts.regexRules.skipped++
    } else if (strategy === 'overwrite') {
      counts.regexRules.overwritten++
      if (!dryRun) libraryStore.saveRegexRule({ ...deepClone(incoming), id: match.id })
    } else {
      counts.regexRules.renamed++
      const nextName = uniqueImportedName(incoming.name, rxNames)
      if (!dryRun) {
        libraryStore.saveRegexRule({ ...deepClone(incoming), id: makeFreshId('rx'), name: nextName })
      }
    }
  }

  // 6. Optional non-secret global config merge
  let configUpdated = false
  if (opts.includeConfig === true && parsed.config) {
    const safeConfig: Partial<TavernConfig> = deepClone(parsed.config)
    if (safeConfig.summaryLlm) {
      // Never overwrite local API key with blank or redacted value from a portable bundle
      const { apiKey: _drop, ...safeSummary } = safeConfig.summaryLlm
      safeConfig.summaryLlm = safeSummary as TavernConfig['summaryLlm']
    }
    configUpdated = true
    if (!dryRun) {
      libraryStore.updateConfig(safeConfig)
    }
  }

  return {
    dryRun,
    strategy,
    counts,
    configUpdated,
    warnings,
  }
}

/**
 * Export a single session's Tavern state (binding + variables + memory + asset name hints)
 * for portable transfer between devices (e.g. desktop DSH <-> mobile `dsh-go`).
 */
export function exportSessionArchive(
  libraryStore: LibraryStore,
  sessionStore: SessionStore,
  sessionId: string,
  appVersion: string,
): SessionArchivePayload {
  const binding = sessionStore.getBinding(sessionId)
  const card = libraryStore.getCard(binding.cardId)
  const preset = libraryStore.getPreset(binding.writingPresetId)
  const persona = libraryStore.getPersona(binding.personaId)
  const wbNames = binding.worldbookIds
    .map((id) => libraryStore.getWorldbook(id)?.name)
    .filter((n): n is string => Boolean(n))

  return {
    format: 'dsh-tavern-session-archive',
    version: 1,
    exportedAt: Date.now(),
    appVersion,
    sourceSessionId: sessionId,
    binding,
    variables: sessionStore.getVariables(sessionId, card?.initvarData ?? null),
    memory: sessionStore.getMemory(sessionId),
    referencedNames: {
      ...(card ? { card: card.name } : {}),
      ...(preset ? { preset: preset.name } : {}),
      ...(persona ? { persona: persona.name } : {}),
      worldbooks: wbNames,
    },
  }
}

export interface SessionArchiveRestoreResult {
  bindingRestored: boolean
  variablesRestored: boolean
  memoryRestored: boolean
  warnings: string[]
}

/**
 * Restore a portable session archive into `targetSessionId`.
 * Matches referenced cards/presets/personas/worldbooks by ID first, falling back to name lookup
 * so archives survive cross-device ID differences.
 */
export function importSessionArchive(
  libraryStore: LibraryStore,
  sessionStore: SessionStore,
  targetSessionId: string,
  rawArchive: unknown,
  opts: { includeBinding?: boolean; includeVariables?: boolean; includeMemory?: boolean } = {},
): SessionArchiveRestoreResult {
  if (!isPlainRecord(rawArchive) || rawArchive.format !== 'dsh-tavern-session-archive') {
    throw new Error('不是有效的酒馆会话存档文件（dsh-tavern-session-archive）')
  }

  const warnings: string[] = []
  let bindingRestored = false
  let variablesRestored = false
  let memoryRestored = false

  const refs = isPlainRecord(rawArchive.referencedNames) ? rawArchive.referencedNames : {}

  if (opts.includeBinding !== false && isPlainRecord(rawArchive.binding)) {
    const b = rawArchive.binding as unknown as Partial<SessionBinding>
    const cards = libraryStore.listCards()
    const presets = libraryStore.listPresets()
    const personas = libraryStore.listPersonas()
    const books = libraryStore.listWorldbooks()

    const resolveCardId = (): string | null => {
      if (b.cardId && cards.some((c) => c.id === b.cardId)) return b.cardId
      if (typeof refs.card === 'string') {
        const byName = cards.find((c) => normKey(c.name) === normKey(refs.card as string))
        if (byName) return byName.id
        warnings.push(`未在本机找到角色卡「${refs.card}」，请先导入素材包`)
      }
      return null
    }
    const resolvePresetId = (): string | null => {
      if (b.writingPresetId && presets.some((p) => p.id === b.writingPresetId)) return b.writingPresetId
      if (typeof refs.preset === 'string') {
        const byName = presets.find((p) => normKey(p.name) === normKey(refs.preset as string))
        if (byName) return byName.id
        warnings.push(`未在本机找到写作预设「${refs.preset}」`)
      }
      return null
    }
    const resolvePersonaId = (): string | null => {
      if (b.personaId && personas.some((p) => p.id === b.personaId)) return b.personaId
      if (typeof refs.persona === 'string') {
        const byName = personas.find((p) => normKey(p.name) === normKey(refs.persona as string))
        if (byName) return byName.id
        warnings.push(`未在本机找到玩家人设「${refs.persona}」`)
      }
      return null
    }
    const resolveWorldbookIds = (): string[] => {
      const out: string[] = []
      const seen = new Set<string>()
      const rawIds = Array.isArray(b.worldbookIds) ? b.worldbookIds : []
      for (const id of rawIds) {
        if (books.some((w) => w.id === id) && !seen.has(id)) {
          seen.add(id)
          out.push(id)
        }
      }
      const refNames = Array.isArray(refs.worldbooks) ? refs.worldbooks : []
      for (const name of refNames) {
        if (typeof name !== 'string') continue
        const byName = books.find((w) => normKey(w.name) === normKey(name))
        if (byName && !seen.has(byName.id)) {
          seen.add(byName.id)
          out.push(byName.id)
        } else if (!byName) {
          warnings.push(`未在本机找到世界书「${name}」`)
        }
      }
      return out
    }

    sessionStore.saveBinding(targetSessionId, {
      enabled: b.enabled === true,
      cardId: resolveCardId(),
      writingPresetId: resolvePresetId(),
      personaId: resolvePersonaId(),
      worldbookIds: resolveWorldbookIds(),
      worldbookSelectionExplicit: b.worldbookSelectionExplicit === true,
      disabledWritingModuleIds: Array.isArray(b.disabledWritingModuleIds)
        ? b.disabledWritingModuleIds
        : [],
      disabledWorldbookEntryIds: Array.isArray(b.disabledWorldbookEntryIds)
        ? b.disabledWorldbookEntryIds
        : [],
      worldbookMode:
        b.worldbookMode === 'keyword' || b.worldbookMode === 'full' ? b.worldbookMode : 'inherit',
      greetingIndex: typeof b.greetingIndex === 'number' ? b.greetingIndex : 0,
      authorNote: typeof b.authorNote === 'string' ? b.authorNote : '',
      authorNoteEnabled: b.authorNoteEnabled !== false,
      authorNotePosition:
        b.authorNotePosition === 'in-chat' || b.authorNotePosition === 'before-prompt'
          ? b.authorNotePosition
          : 'post-history',
      authorNoteDepth: typeof b.authorNoteDepth === 'number' ? b.authorNoteDepth : 2,
      authorNoteRole:
        b.authorNoteRole === 'user' || b.authorNoteRole === 'assistant'
          ? b.authorNoteRole
          : 'system',
    })
    bindingRestored = true
  }

  if (opts.includeVariables !== false && isPlainRecord(rawArchive.variables)) {
    const vState = rawArchive.variables.state
    if (isPlainRecord(vState)) {
      sessionStore.replaceState(targetSessionId, vState, 'manual', 0)
      variablesRestored = true
    }
  }

  if (opts.includeMemory !== false && isPlainRecord(rawArchive.memory)) {
    const rawItems = Array.isArray(rawArchive.memory.items) ? rawArchive.memory.items : []
    const items = rawItems
      .filter(isPlainRecord)
      .map((item) => ({
        id: typeof item.id === 'string' && item.id ? item.id : makeFreshId('mem'),
        content: sanitizeModelOutput(String(item.content ?? ''), 8000),
        source: (item.source === 'summary' ? 'summary' : 'manual') as 'manual' | 'summary',
        createdAt:
          typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
            ? item.createdAt
            : Date.now(),
      }))
      .filter((item) => item.content.length > 0)
    const lastFloor =
      typeof rawArchive.memory.lastSummarizedFloor === 'number' &&
      Number.isFinite(rawArchive.memory.lastSummarizedFloor)
        ? rawArchive.memory.lastSummarizedFloor
        : undefined
    sessionStore.updateMemory(targetSessionId, items, lastFloor)
    memoryRestored = true
  }

  return { bindingRestored, variablesRestored, memoryRestored, warnings }
}
