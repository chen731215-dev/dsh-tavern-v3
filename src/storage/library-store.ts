/**
 * Layer 2 — Library persistence (`<dshHome>/tavern-v3/library/*.json`)
 * and strictly read-only legacy v2 migration.
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  CharacterCard,
  LegacyMigrateResponse,
  PlayerPersona,
  RegexRule,
  SummaryLlmConfig,
  TavernConfig,
  Worldbook,
  WritingPreset,
} from '../core/index'
import {
  DEFAULT_DISPLAY_RULES,
  convertStPreset,
  deepClone,
  importWorldbookJson,
  inspectAndParseCard,
} from '../core/index'
import {
  ensureDir,
  readJsonSafe,
  writeJsonAtomic,
  type TavernPaths,
} from './paths'

export const MASKED_API_KEY = '••••••••'

export const DEFAULT_SUMMARY_LLM: SummaryLlmConfig = {
  mode: 'dsh',
  providerId: '',
  baseUrl: '',
  apiKey: '',
  model: '',
  autoSummary: false,
  autoSummaryInterval: 20,
}

export const DEFAULT_TAVERN_CONFIG: TavernConfig = {
  defaultCardId: null,
  defaultWritingPresetId: null,
  defaultPersonaId: null,
  defaultWorldbookMode: 'keyword',
  extraPrompt: '',
  antiClicheEnabled: true,
  bannedWords: [],
  restrictCodingTools: true,
  allowWebSearchHint: false,
  injectVariablesToPrompt: true,
  nsfwEnabled: false,
  nsfwPrompt: '',
  enableCardHtmlSandbox: true,
  enableStatusFallback: true,
  enableDisplayRegex: true,
  greetingRotation: 0,
  worldbookScanDepth: 2,
  worldbookScanUserOnly: false,
  worldbookScanAssistantChars: 400,
  worldbookMaxEntries: 12,
  presetSamplingEnabled: true,
  tavernPromptIsolation: true,
  experimentalRequestRewrite: false,
  requestRewriteStripCot: true,
  requestRewritePromptOnly: true,
  requestRewriteSplitHistory: true,
  requestRewriteSuppressReasoning: true,
  spresetAutoCompat: true,
  requestRewriteAllowPrefill: false,
  pseudoReplyTool: '',
  summaryLlm: { ...DEFAULT_SUMMARY_LLM },
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function normKey(name: string): string {
  return String(name || '').trim().toLowerCase()
}

/**
 * Worldbook scan depth: number of recent messages that may trigger entries.
 * `0` keeps the legacy "scan everything" behaviour; the default (2) is the safe one —
 * a long previous assistant reply must not re-trigger the whole lorebook.
 */
function normalizeScanDepth(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 2
  return Math.min(Math.round(n), 40)
}

function normalizeAssistantChars(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 400
  return Math.min(Math.round(n), 8000)
}

function normalizeMaxEntries(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 12
  return Math.min(Math.round(n), 200)
}

function normalizeConfig(raw: Partial<TavernConfig> | null | undefined): TavernConfig {
  const src = raw && typeof raw === 'object' ? raw : {}
  const rawSummary =
    src.summaryLlm && typeof src.summaryLlm === 'object' ? src.summaryLlm : ({} as Partial<SummaryLlmConfig>)

  const intervalNum = Number(rawSummary.autoSummaryInterval)
  const summaryLlm: SummaryLlmConfig = {
    mode: rawSummary.mode === 'custom' ? 'custom' : 'dsh',
    providerId: typeof rawSummary.providerId === 'string' ? rawSummary.providerId : '',
    baseUrl: typeof rawSummary.baseUrl === 'string' ? rawSummary.baseUrl : '',
    apiKey: typeof rawSummary.apiKey === 'string' ? rawSummary.apiKey : '',
    model: typeof rawSummary.model === 'string' ? rawSummary.model : '',
    autoSummary: rawSummary.autoSummary === true,
    autoSummaryInterval:
      Number.isFinite(intervalNum) && intervalNum >= 1 ? Math.min(Math.round(intervalNum), 500) : 20,
  }

  const rotNum = Number(src.greetingRotation)

  return {
    defaultCardId: typeof src.defaultCardId === 'string' && src.defaultCardId ? src.defaultCardId : null,
    defaultWritingPresetId:
      typeof src.defaultWritingPresetId === 'string' && src.defaultWritingPresetId
        ? src.defaultWritingPresetId
        : null,
    defaultPersonaId:
      typeof src.defaultPersonaId === 'string' && src.defaultPersonaId ? src.defaultPersonaId : null,
    defaultWorldbookMode: src.defaultWorldbookMode === 'full' ? 'full' : 'keyword',
    extraPrompt: typeof src.extraPrompt === 'string' ? src.extraPrompt : '',
    antiClicheEnabled: src.antiClicheEnabled !== false,
    bannedWords: Array.isArray(src.bannedWords)
      ? src.bannedWords.map((w) => String(w ?? '').trim()).filter(Boolean)
      : [],
    restrictCodingTools: src.restrictCodingTools !== false,
    allowWebSearchHint: src.allowWebSearchHint === true,
    injectVariablesToPrompt: src.injectVariablesToPrompt !== false,
    nsfwEnabled: src.nsfwEnabled === true,
    nsfwPrompt: typeof src.nsfwPrompt === 'string' ? src.nsfwPrompt : '',
    enableCardHtmlSandbox: src.enableCardHtmlSandbox !== false,
    enableStatusFallback: src.enableStatusFallback !== false,
    enableDisplayRegex: src.enableDisplayRegex !== false,
    greetingRotation: Number.isFinite(rotNum) && rotNum >= 0 ? Math.floor(rotNum) : 0,
    worldbookScanDepth: normalizeScanDepth(src.worldbookScanDepth),
    worldbookScanUserOnly: src.worldbookScanUserOnly === true,
    worldbookScanAssistantChars: normalizeAssistantChars(src.worldbookScanAssistantChars),
    worldbookMaxEntries: normalizeMaxEntries(src.worldbookMaxEntries),
    presetSamplingEnabled: src.presetSamplingEnabled !== false,
    tavernPromptIsolation: src.tavernPromptIsolation !== false,
    experimentalRequestRewrite: src.experimentalRequestRewrite === true,
    requestRewriteStripCot: src.requestRewriteStripCot !== false,
    requestRewritePromptOnly: src.requestRewritePromptOnly !== false,
    requestRewriteSplitHistory: src.requestRewriteSplitHistory !== false,
    requestRewriteSuppressReasoning: src.requestRewriteSuppressReasoning !== false,
    spresetAutoCompat: src.spresetAutoCompat !== false,
    requestRewriteAllowPrefill: src.requestRewriteAllowPrefill === true,
    pseudoReplyTool: typeof src.pseudoReplyTool === 'string' ? src.pseudoReplyTool.trim().slice(0, 64) : '',
    summaryLlm,
    legacyImportedAt:
      typeof src.legacyImportedAt === 'number' &&
      Number.isFinite(src.legacyImportedAt) &&
      src.legacyImportedAt > 0
        ? src.legacyImportedAt
        : undefined,
  }
}

/** Redact custom summary LLM API key before sending config to browser clients. */
export function redactConfigForClient(cfg: TavernConfig): TavernConfig {
  const cloned = deepClone(cfg)
  if (cloned.summaryLlm.apiKey) {
    cloned.summaryLlm.apiKey = MASKED_API_KEY
  }
  return cloned
}

function normalizePersona(raw: Partial<PlayerPersona>, existing?: PlayerPersona): PlayerPersona {
  const pos = raw.position ?? existing?.position ?? 'after'
  const position: PlayerPersona['position'] =
    pos === 'none' || pos === 'before' || pos === 'after' || pos === 'depth' ? pos : 'after'
  const roleRaw = raw.role ?? existing?.role ?? 'system'
  const role: PlayerPersona['role'] =
    roleRaw === 'user' || roleRaw === 'assistant' ? roleRaw : 'system'
  const depthRaw = Number(raw.depth ?? existing?.depth ?? 2)
  const depth = Number.isFinite(depthRaw) ? Math.min(Math.max(Math.round(depthRaw), 0), 4) : 2

  return {
    id: raw.id || existing?.id || makeId('persona'),
    name: String(raw.name ?? existing?.name ?? '玩家').trim() || '玩家',
    title: raw.title !== undefined ? String(raw.title).trim() || undefined : existing?.title,
    description: String(raw.description ?? existing?.description ?? ''),
    position,
    depth,
    role,
    updatedAt: Date.now(),
  }
}

function normalizeRegexRule(raw: Partial<RegexRule>, existing?: RegexRule): RegexRule {
  const placements = Array.isArray(raw.placement)
    ? raw.placement.map(Number).filter((n) => n === 1 || n === 2)
    : existing?.placement ?? [2]
  const scopeRaw = raw.scope ?? existing?.scope ?? 'global'
  const scope: RegexRule['scope'] =
    scopeRaw === 'display' || scopeRaw === 'preset' || scopeRaw === 'card' || scopeRaw === 'global'
      ? scopeRaw
      : 'global'
  const subRaw = raw.substituteRegex ?? existing?.substituteRegex
  const substituteRegex =
    typeof subRaw === 'number' && (subRaw === 0 || subRaw === 1 || subRaw === 2)
      ? subRaw
      : undefined

  return {
    id: raw.id || existing?.id || makeId('rx'),
    name: String(raw.name ?? existing?.name ?? '未命名正则').trim() || '未命名正则',
    findRegex: String(raw.findRegex ?? existing?.findRegex ?? ''),
    replaceString: String(raw.replaceString ?? existing?.replaceString ?? ''),
    trimStrings:
      raw.trimStrings !== undefined
        ? Array.isArray(raw.trimStrings)
          ? raw.trimStrings.map(String)
          : undefined
        : existing?.trimStrings,
    placement: placements.length > 0 ? placements : [2],
    disabled: raw.disabled !== undefined ? raw.disabled === true : existing?.disabled === true,
    markdownOnly:
      raw.markdownOnly !== undefined ? raw.markdownOnly === true : existing?.markdownOnly === true,
    promptOnly: raw.promptOnly !== undefined ? raw.promptOnly === true : existing?.promptOnly === true,
    minDepth: raw.minDepth !== undefined ? raw.minDepth : existing?.minDepth ?? null,
    maxDepth: raw.maxDepth !== undefined ? raw.maxDepth : existing?.maxDepth ?? null,
    ...(substituteRegex !== undefined ? { substituteRegex } : {}),
    scope,
  }
}

function recomputeCardSummary(card: CharacterCard, embeddedEntryCount?: number): CharacterCard {
  const hasHtmlStatusBar = (card.regexScripts || []).some(
    (r) => !r.disabled && /<!doctype\s+html|<html\b|<style\b|<div\b/i.test(r.replaceString || ''),
  )
  const greetingCount =
    (card.firstMessage?.trim() ? 1 : 0) +
    (card.alternateGreetings || []).filter((g) => typeof g === 'string' && g.trim()).length

  return {
    ...card,
    compatSummary: {
      hasHtmlStatusBar,
      hasVariables: Boolean(card.initvarData && Object.keys(card.initvarData).length > 0),
      regexCount: (card.regexScripts || []).length,
      worldbookEntries: embeddedEntryCount ?? card.compatSummary?.worldbookEntries ?? 0,
      greetingCount,
      helperScriptCount: (card.helperScripts || []).length,
    },
  }
}

/** Check whether `<dshHome>/.agent-presets` contains legacy v2 tavern files. */
export function detectLegacyData(paths: TavernPaths): boolean {
  const root = paths.legacyPresetsDir
  if (!root || !fs.existsSync(root)) return false

  if (fs.existsSync(path.join(root, 'tavern-state.json'))) {
    return true
  }

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return false
  }

  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const dir = path.join(root, ent.name)
    for (const file of ['characters.json', 'worldbook.json', 'worldbooks.json', 'presets.json']) {
      if (fs.existsSync(path.join(dir, file))) {
        return true
      }
    }
  }

  return false
}

export class LibraryStore {
  private readonly paths: TavernPaths
  private readonly listeners = new Set<() => void>()

  constructor(paths: TavernPaths) {
    this.paths = paths
  }

  /** Subscribe to library mutations (cards, worldbooks, presets, personas, regex, config). */
  public onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notifyChange(): void {
    if (this.listeners.size === 0) return
    for (const listener of Array.from(this.listeners)) {
      try {
        listener()
      } catch {
        // Ignore subscriber errors so storage writes never fail
      }
    }
  }

  private file(name: string): string {
    return path.join(this.paths.libraryDir, name)
  }

  // ── Character Cards ────────────────────────────────────────────────────────

  listCards(): CharacterCard[] {
    const raw = readJsonSafe<unknown>(this.file('cards.json'), [])
    return Array.isArray(raw) ? (raw as CharacterCard[]) : []
  }

  getCard(id: string | null | undefined): CharacterCard | null {
    if (!id) return null
    return this.listCards().find((c) => c.id === id) ?? null
  }

  saveCard(card: CharacterCard): CharacterCard {
    const list = this.listCards()
    const embedded = card.embeddedWorldbookId ? this.getWorldbook(card.embeddedWorldbookId) : null
    const normalized = recomputeCardSummary(
      { ...card, id: card.id || makeId('card'), updatedAt: Date.now() },
      embedded?.entries.length,
    )
    const idx = list.findIndex((c) => c.id === normalized.id)
    if (idx >= 0) list[idx] = normalized
    else list.push(normalized)
    writeJsonAtomic(this.file('cards.json'), list)
    this.notifyChange()
    return normalized
  }

  createCard(input: Partial<CharacterCard>): CharacterCard {
    const now = Date.now()
    const card: CharacterCard = {
      id: input.id || makeId('card'),
      name: String(input.name || '未命名角色').trim() || '未命名角色',
      creator: input.creator?.trim() || undefined,
      tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : [],
      description: String(input.description || ''),
      personality: String(input.personality || ''),
      scenario: String(input.scenario || ''),
      firstMessage: String(input.firstMessage || ''),
      alternateGreetings: Array.isArray(input.alternateGreetings)
        ? input.alternateGreetings.map(String)
        : [],
      systemPrompt: input.systemPrompt?.trim() ? input.systemPrompt : undefined,
      postHistoryInstructions: input.postHistoryInstructions?.trim()
        ? input.postHistoryInstructions
        : undefined,
      avatar: input.avatar,
      regexScripts: Array.isArray(input.regexScripts)
        ? input.regexScripts.map((r) => normalizeRegexRule({ ...r, scope: 'card' }))
        : [],
      helperScripts: Array.isArray(input.helperScripts) ? input.helperScripts : [],
      initvarData:
        input.initvarData && typeof input.initvarData === 'object' && !Array.isArray(input.initvarData)
          ? input.initvarData
          : null,
      embeddedWorldbookId: input.embeddedWorldbookId,
      compatSummary: {
        hasHtmlStatusBar: false,
        hasVariables: false,
        regexCount: 0,
        worldbookEntries: 0,
        greetingCount: 0,
        helperScriptCount: 0,
      },
      updatedAt: now,
    }
    return this.saveCard(card)
  }

  updateCard(id: string, patch: Partial<CharacterCard>): CharacterCard | null {
    const existing = this.getCard(id)
    if (!existing) return null
    const merged: CharacterCard = {
      ...existing,
      ...patch,
      id: existing.id,
      updatedAt: Date.now(),
    }
    return this.saveCard(merged)
  }

  deleteCard(id: string): boolean {
    const list = this.listCards()
    const next = list.filter((c) => c.id !== id)
    if (next.length === list.length) return false
    writeJsonAtomic(this.file('cards.json'), next)
    const cfg = this.getConfig()
    if (cfg.defaultCardId === id) {
      this.updateConfig({ defaultCardId: null })
    }
    this.notifyChange()
    return true
  }

  // ── Worldbooks ─────────────────────────────────────────────────────────────

  listWorldbooks(): Worldbook[] {
    const raw = readJsonSafe<unknown>(this.file('worldbooks.json'), [])
    return Array.isArray(raw) ? (raw as Worldbook[]) : []
  }

  getWorldbook(id: string | null | undefined): Worldbook | null {
    if (!id) return null
    return this.listWorldbooks().find((w) => w.id === id) ?? null
  }

  saveWorldbook(book: Worldbook): Worldbook {
    const list = this.listWorldbooks()
    const normalized: Worldbook = {
      ...book,
      id: book.id || makeId('wb'),
      name: String(book.name || '未命名世界书').trim() || '未命名世界书',
      enabled: book.enabled !== false,
      triggerMode: book.triggerMode === 'full' ? 'full' : 'keyword',
      source: book.source === 'embedded' ? 'embedded' : 'global',
      entries: Array.isArray(book.entries) ? book.entries : [],
      updatedAt: Date.now(),
    }
    const idx = list.findIndex((w) => w.id === normalized.id)
    if (idx >= 0) list[idx] = normalized
    else list.push(normalized)
    writeJsonAtomic(this.file('worldbooks.json'), list)
    this.notifyChange()
    return normalized
  }

  createWorldbook(input: Partial<Worldbook>): Worldbook {
    return this.saveWorldbook({
      id: input.id || makeId('wb'),
      name: String(input.name || '新建世界书').trim() || '新建世界书',
      description: input.description,
      enabled: input.enabled !== false,
      triggerMode: input.triggerMode === 'full' ? 'full' : 'keyword',
      source: input.source === 'embedded' ? 'embedded' : 'global',
      sourceCardId: input.sourceCardId,
      entries: Array.isArray(input.entries) ? input.entries : [],
      updatedAt: Date.now(),
    })
  }

  updateWorldbook(id: string, patch: Partial<Worldbook>): Worldbook | null {
    const existing = this.getWorldbook(id)
    if (!existing) return null
    return this.saveWorldbook({ ...existing, ...patch, id: existing.id })
  }

  deleteWorldbook(id: string): boolean {
    const list = this.listWorldbooks()
    const next = list.filter((w) => w.id !== id)
    if (next.length === list.length) return false
    writeJsonAtomic(this.file('worldbooks.json'), next)
    this.notifyChange()
    return true
  }

  // ── Writing Presets ────────────────────────────────────────────────────────

  listPresets(): WritingPreset[] {
    const raw = readJsonSafe<unknown>(this.file('presets.json'), [])
    return Array.isArray(raw) ? (raw as WritingPreset[]) : []
  }

  getPreset(id: string | null | undefined): WritingPreset | null {
    if (!id) return null
    return this.listPresets().find((p) => p.id === id) ?? null
  }

  savePreset(preset: WritingPreset): WritingPreset {
    const list = this.listPresets()
    const regexScripts = Array.isArray(preset.regexScripts)
      ? preset.regexScripts.map((r) => normalizeRegexRule({ ...r, scope: 'preset' }))
      : undefined
    const normalized: WritingPreset = {
      ...preset,
      id: preset.id || makeId('wp'),
      name: String(preset.name || '未命名写作预设').trim() || '未命名写作预设',
      modules: Array.isArray(preset.modules) ? preset.modules : [],
      ...(regexScripts && regexScripts.length > 0 ? { regexScripts } : { regexScripts: undefined }),
      updatedAt: Date.now(),
    }
    const idx = list.findIndex((p) => p.id === normalized.id)
    if (idx >= 0) list[idx] = normalized
    else list.push(normalized)
    writeJsonAtomic(this.file('presets.json'), list)
    this.notifyChange()
    return normalized
  }

  createPreset(input: Partial<WritingPreset>): WritingPreset {
    return this.savePreset({
      id: input.id || makeId('wp'),
      name: String(input.name || '新建写作预设').trim() || '新建写作预设',
      description: input.description,
      modules: Array.isArray(input.modules) ? input.modules : [],
      ...(Array.isArray(input.regexScripts) && input.regexScripts.length > 0
        ? { regexScripts: input.regexScripts }
        : {}),
      updatedAt: Date.now(),
    })
  }

  updatePreset(id: string, patch: Partial<WritingPreset>): WritingPreset | null {
    const existing = this.getPreset(id)
    if (!existing) return null
    return this.savePreset({ ...existing, ...patch, id: existing.id })
  }

  deletePreset(id: string): boolean {
    const list = this.listPresets()
    const next = list.filter((p) => p.id !== id)
    if (next.length === list.length) return false
    writeJsonAtomic(this.file('presets.json'), next)
    const cfg = this.getConfig()
    if (cfg.defaultWritingPresetId === id) {
      this.updateConfig({ defaultWritingPresetId: null })
    }
    this.notifyChange()
    return true
  }

  // ── Player Personas ────────────────────────────────────────────────────────

  listPersonas(): PlayerPersona[] {
    const raw = readJsonSafe<unknown>(this.file('personas.json'), [])
    return Array.isArray(raw) ? (raw as PlayerPersona[]) : []
  }

  getPersona(id: string | null | undefined): PlayerPersona | null {
    if (!id) return null
    return this.listPersonas().find((p) => p.id === id) ?? null
  }

  savePersona(persona: PlayerPersona): PlayerPersona {
    const list = this.listPersonas()
    const normalized = normalizePersona(persona)
    const idx = list.findIndex((p) => p.id === normalized.id)
    if (idx >= 0) list[idx] = normalized
    else list.push(normalized)
    writeJsonAtomic(this.file('personas.json'), list)
    this.notifyChange()
    return normalized
  }

  createPersona(input: Partial<PlayerPersona>): PlayerPersona {
    return this.savePersona(normalizePersona(input))
  }

  updatePersona(id: string, patch: Partial<PlayerPersona>): PlayerPersona | null {
    const existing = this.getPersona(id)
    if (!existing) return null
    return this.savePersona(normalizePersona({ ...patch, id: existing.id }, existing))
  }

  deletePersona(id: string): boolean {
    const list = this.listPersonas()
    const next = list.filter((p) => p.id !== id)
    if (next.length === list.length) return false
    writeJsonAtomic(this.file('personas.json'), next)
    const cfg = this.getConfig()
    if (cfg.defaultPersonaId === id) {
      this.updateConfig({ defaultPersonaId: null })
    }
    this.notifyChange()
    return true
  }

  // ── Regex Rules ────────────────────────────────────────────────────────────

  listRegexRules(): RegexRule[] {
    const target = this.file('regex-rules.json')
    if (!fs.existsSync(target)) {
      const seeded = deepClone(DEFAULT_DISPLAY_RULES)
      try {
        ensureDir(this.paths.libraryDir)
        writeJsonAtomic(target, seeded)
      } catch {
        // Return in-memory defaults if filesystem is read-only
      }
      return seeded
    }
    const raw = readJsonSafe<unknown>(target, [])
    return Array.isArray(raw) ? (raw as RegexRule[]) : []
  }

  getRegexRule(id: string | null | undefined): RegexRule | null {
    if (!id) return null
    return this.listRegexRules().find((r) => r.id === id) ?? null
  }

  saveRegexRule(rule: RegexRule): RegexRule {
    const list = this.listRegexRules()
    const normalized = normalizeRegexRule(rule)
    const idx = list.findIndex((r) => r.id === normalized.id)
    if (idx >= 0) list[idx] = normalized
    else list.push(normalized)
    writeJsonAtomic(this.file('regex-rules.json'), list)
    this.notifyChange()
    return normalized
  }

  createRegexRule(input: Partial<RegexRule>): RegexRule {
    return this.saveRegexRule(normalizeRegexRule(input))
  }

  updateRegexRule(id: string, patch: Partial<RegexRule>): RegexRule | null {
    const existing = this.getRegexRule(id)
    if (!existing) return null
    return this.saveRegexRule(normalizeRegexRule({ ...patch, id: existing.id }, existing))
  }

  deleteRegexRule(id: string): boolean {
    const list = this.listRegexRules()
    const next = list.filter((r) => r.id !== id)
    if (next.length === list.length) return false
    writeJsonAtomic(this.file('regex-rules.json'), next)
    this.notifyChange()
    return true
  }

  // ── Global Config & Backup ─────────────────────────────────────────────────

  getConfig(): TavernConfig {
    const raw = readJsonSafe<Partial<TavernConfig> | null>(this.file('config.json'), null)
    return normalizeConfig(raw)
  }

  getClientConfig(): TavernConfig {
    return redactConfigForClient(this.getConfig())
  }

  updateConfig(patch: Partial<TavernConfig>): TavernConfig {
    const current = this.getConfig()
    const incomingSummary = patch.summaryLlm
    const mergedSummary: SummaryLlmConfig = {
      ...current.summaryLlm,
      ...(incomingSummary ?? {}),
      apiKey:
        incomingSummary?.apiKey === undefined || incomingSummary.apiKey === MASKED_API_KEY
          ? current.summaryLlm.apiKey
          : incomingSummary.apiKey,
    }
    const nextLegacyImportedAt =
      typeof patch.legacyImportedAt === 'number' &&
      Number.isFinite(patch.legacyImportedAt) &&
      patch.legacyImportedAt > 0
        ? patch.legacyImportedAt
        : current.legacyImportedAt
    const next = normalizeConfig({
      ...current,
      ...patch,
      summaryLlm: mergedSummary,
      legacyImportedAt: nextLegacyImportedAt,
    })
    writeJsonAtomic(this.file('config.json'), next)
    this.notifyChange()
    return next
  }

  exportBackup(): {
    version: string
    exportedAt: number
    cards: CharacterCard[]
    worldbooks: Worldbook[]
    presets: WritingPreset[]
    personas: PlayerPersona[]
    regexRules: RegexRule[]
    config: TavernConfig
  } {
    return {
      version: '3.0.0',
      exportedAt: Date.now(),
      cards: this.listCards(),
      worldbooks: this.listWorldbooks(),
      presets: this.listPresets(),
      personas: this.listPersonas(),
      regexRules: this.listRegexRules(),
      config: this.getClientConfig(),
    }
  }

  // ── Non-Destructive Legacy v2 Migration ────────────────────────────────────

  detectLegacyData(paths: TavernPaths = this.paths): boolean {
    return detectLegacyData(paths)
  }

  /**
   * Read-only non-destructive import from legacy v2 `<dshHome>/.agent-presets/*`
   * and optional `global-regex.json`. Deduplicates by name so re-running never
   * creates duplicates. NEVER modifies or deletes any legacy file.
   */
  importLegacyV2(paths: TavernPaths = this.paths): LegacyMigrateResponse {
    const notes: string[] = []
    let cardsImported = 0
    let worldbooksImported = 0
    let presetsImported = 0
    let personasImported = 0
    let regexImported = 0

    const existingCardNames = new Set(this.listCards().map((c) => normKey(c.name)))
    const existingWbNames = new Set(this.listWorldbooks().map((w) => normKey(w.name)))
    const existingPresetNames = new Set(this.listPresets().map((p) => normKey(p.name)))
    const existingPersonaNames = new Set(this.listPersonas().map((p) => normKey(p.name)))
    const existingRegexKeys = new Set(
      this.listRegexRules().map((r) => `${normKey(r.name)}::${r.findRegex}`),
    )

    const legacyRoot = paths.legacyPresetsDir
    if (legacyRoot && fs.existsSync(legacyRoot)) {
      let subDirs: fs.Dirent[] = []
      try {
        subDirs = fs.readdirSync(legacyRoot, { withFileTypes: true }).filter((d) => d.isDirectory())
      } catch {
        subDirs = []
      }

      for (const dirEnt of subDirs) {
        const dir = path.join(legacyRoot, dirEnt.name)

        // 1. Legacy characters.json
        const charsPath = path.join(dir, 'characters.json')
        if (fs.existsSync(charsPath)) {
          const rawChars = readJsonSafe<unknown>(charsPath, null)
          if (Array.isArray(rawChars)) {
            for (const item of rawChars) {
              if (!item || typeof item !== 'object') continue
              const rec = item as Record<string, unknown>
              const rawSt: Record<string, unknown> =
                rec.data && typeof rec.data === 'object'
                  ? rec
                  : {
                      name: rec.name || dirEnt.name,
                      description: rec.description ?? rec.desc ?? rec.text ?? rec.content ?? '',
                      personality: rec.personality ?? '',
                      scenario: rec.scenario ?? '',
                      first_mes: rec.first_mes ?? rec.firstMessage ?? rec.first ?? '',
                      alternate_greetings:
                        rec.alternate_greetings ?? rec.alternateGreetings ?? rec.alternates ?? [],
                      system_prompt: rec.system_prompt ?? rec.systemPrompt ?? '',
                      post_history_instructions:
                        rec.post_history_instructions ?? rec.postHistoryInstructions ?? '',
                      tags: rec.tags ?? [],
                      creator: rec.creator ?? '',
                      character_book: rec.character_book,
                      extensions: {
                        regex_scripts:
                          (rec.extensions as Record<string, unknown> | undefined)?.regex_scripts ??
                          rec.regexScripts ??
                          rec.regex_scripts ??
                          [],
                        tavern_helper:
                          (rec.extensions as Record<string, unknown> | undefined)?.tavern_helper ??
                          rec.helperMeta,
                      },
                    }
              const parsed = inspectAndParseCard(rawSt, { fallbackName: dirEnt.name })
              const key = normKey(parsed.card.name)
              if (!key || existingCardNames.has(key)) continue
              if (parsed.embeddedWorldbook) {
                const wbKey = normKey(parsed.embeddedWorldbook.name)
                if (!existingWbNames.has(wbKey)) {
                  this.saveWorldbook(parsed.embeddedWorldbook)
                  existingWbNames.add(wbKey)
                  worldbooksImported++
                }
              }
              this.saveCard(parsed.card)
              existingCardNames.add(key)
              cardsImported++
            }
          }
        }

        // 2. Legacy worldbook.json / worldbooks.json
        for (const wbFile of ['worldbook.json', 'worldbooks.json']) {
          const wbPath = path.join(dir, wbFile)
          if (!fs.existsSync(wbPath)) continue
          const rawWb = readJsonSafe<unknown>(wbPath, null)
          if (!rawWb) continue
          const importedBooks = importWorldbookJson(rawWb, {
            fallbackName: `${dirEnt.name} · 世界书`,
            source: 'global',
          })
          for (const book of importedBooks) {
            const key = normKey(book.name)
            if (!key || existingWbNames.has(key)) continue
            this.saveWorldbook(book)
            existingWbNames.add(key)
            worldbooksImported++
          }
        }

        // 3. Legacy presets.json (writing module packs inside each preset dir)
        const presetsPath = path.join(dir, 'presets.json')
        if (fs.existsSync(presetsPath)) {
          const rawPresets = readJsonSafe<unknown>(presetsPath, null)
          const packList = Array.isArray(rawPresets) ? rawPresets : rawPresets ? [rawPresets] : []
          for (const pack of packList) {
            if (!pack || typeof pack !== 'object') continue
            const converted = convertStPreset(pack, `${dirEnt.name} · 写作预设`)
            if (converted.modules.length === 0) continue
            const key = normKey(converted.name)
            if (!key || existingPresetNames.has(key)) continue
            this.savePreset(converted)
            existingPresetNames.add(key)
            presetsImported++
          }
        }
      }

      // 4. Legacy tavern-state.json (personas, nsfwPrompt, bannedWords, extraPrompt, summaryLlm, displayRules)
      const statePath = path.join(legacyRoot, 'tavern-state.json')
      if (fs.existsSync(statePath)) {
        const legacyState = readJsonSafe<Record<string, unknown> | null>(statePath, null)
        if (legacyState && typeof legacyState === 'object') {
          if (Array.isArray(legacyState.personas)) {
            for (const p of legacyState.personas) {
              if (!p || typeof p !== 'object') continue
              const rec = p as Partial<PlayerPersona>
              const pName = String(rec.name || '').trim()
              if (!pName || existingPersonaNames.has(normKey(pName))) continue
              this.createPersona({
                name: pName,
                title: rec.title,
                description: rec.description || '',
                position: rec.position || 'after',
                depth: rec.depth ?? 2,
                role: rec.role || 'system',
              })
              existingPersonaNames.add(normKey(pName))
              personasImported++
            }
          }

          const cfg = this.getConfig()
          const cfgPatch: Partial<TavernConfig> = {}

          if (typeof legacyState.nsfwPrompt === 'string' && legacyState.nsfwPrompt.trim() && !cfg.nsfwPrompt.trim()) {
            cfgPatch.nsfwPrompt = legacyState.nsfwPrompt
            notes.push('已迁移旧版 nsfwPrompt 内容（安全起见默认保持开关关闭，请在设置中确认开启）。')
          }

          if (typeof legacyState.extraPrompt === 'string' && legacyState.extraPrompt.trim() && !cfg.extraPrompt.trim()) {
            cfgPatch.extraPrompt = legacyState.extraPrompt
          }

          if (Array.isArray(legacyState.bannedWords) && legacyState.bannedWords.length > 0) {
            const mergedBanned = Array.from(
              new Set([
                ...cfg.bannedWords,
                ...legacyState.bannedWords.map((w) => String(w ?? '').trim()).filter(Boolean),
              ]),
            )
            cfgPatch.bannedWords = mergedBanned
          }

          const legacyMem =
            legacyState.mem && typeof legacyState.mem === 'object'
              ? (legacyState.mem as Record<string, unknown>)
              : null
          if (legacyMem && !cfg.summaryLlm.providerId && !cfg.summaryLlm.baseUrl) {
            cfgPatch.summaryLlm = {
              mode: legacyMem.useDsh === true ? 'dsh' : legacyMem.apiUrl ? 'custom' : 'dsh',
              providerId: typeof legacyMem.dshConnection === 'string' ? legacyMem.dshConnection : '',
              baseUrl: typeof legacyMem.apiUrl === 'string' ? legacyMem.apiUrl : '',
              apiKey: typeof legacyMem.apiKey === 'string' ? legacyMem.apiKey : '',
              model:
                (typeof legacyMem.dshModel === 'string' && legacyMem.dshModel) ||
                (typeof legacyMem.model === 'string' && legacyMem.model) ||
                '',
              autoSummary: legacyMem.autoSummary === true,
              autoSummaryInterval:
                Number.isFinite(Number(legacyMem.interval)) && Number(legacyMem.interval) >= 1
                  ? Math.round(Number(legacyMem.interval))
                  : 20,
            }
          }

          // Legacy displayRules
          const dr =
            legacyState.displayRules && typeof legacyState.displayRules === 'object'
              ? (legacyState.displayRules as Record<string, unknown>)
              : null
          if (dr && Array.isArray(dr.rules)) {
            for (const item of dr.rules) {
              if (!item || typeof item !== 'object') continue
              const r = item as Record<string, unknown>
              if (r.builtinUnescape === true) continue
              const find = typeof r.find === 'string' ? r.find.trim() : ''
              if (!find) continue
              const flags = typeof r.flags === 'string' ? r.flags : 'g'
              const findRegex = find.startsWith('/') ? find : `/${find}/${flags}`
              const name = String(r.name || '旧版显示正则').trim()
              const key = `${normKey(name)}::${findRegex}`
              if (existingRegexKeys.has(key)) continue
              this.createRegexRule({
                name,
                findRegex,
                replaceString: typeof r.replace === 'string' ? r.replace : '',
                placement: [2],
                disabled: r.enabled === false,
                markdownOnly: true,
                promptOnly: false,
                scope: 'display',
              })
              existingRegexKeys.add(key)
              regexImported++
            }
          }

          if (Object.keys(cfgPatch).length > 0) {
            this.updateConfig(cfgPatch)
          }
        }
      }
    }

    // 5. Legacy global-regex.json (check read-only candidate locations)
    const regexCandidates = [
      path.join(paths.legacyDataDir, 'global-regex.json'),
      path.join(paths.legacyPresetsDir, 'global-regex.json'),
      ...(paths.profileDir
        ? [path.join(paths.profileDir, 'node_modules', 'dsh-muv-engine', 'data', 'global-regex.json')]
        : []),
    ]
    for (const candidate of regexCandidates) {
      if (!fs.existsSync(candidate)) continue
      const parsed = readJsonSafe<unknown>(candidate, null)
      const scripts = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).scripts)
          ? ((parsed as Record<string, unknown>).scripts as unknown[])
          : []
      for (const item of scripts) {
        if (!item || typeof item !== 'object') continue
        const r = item as Record<string, unknown>
        const findRegex = typeof r.findRegex === 'string' ? r.findRegex.trim() : ''
        if (!findRegex) continue
        const name = String(r.scriptName || r.name || '导入全局正则').trim()
        const key = `${normKey(name)}::${findRegex}`
        if (existingRegexKeys.has(key)) continue
        this.createRegexRule({
          name,
          findRegex,
          replaceString: typeof r.replaceString === 'string' ? r.replaceString : '',
          placement: Array.isArray(r.placement) ? r.placement.map(Number) : [2],
          disabled: r.disabled === true,
          markdownOnly: r.markdownOnly === true,
          promptOnly: r.promptOnly === true,
          minDepth: typeof r.minDepth === 'number' ? r.minDepth : null,
          maxDepth: typeof r.maxDepth === 'number' ? r.maxDepth : null,
          scope: 'global',
        })
        existingRegexKeys.add(key)
        regexImported++
      }
    }

    if (
      cardsImported === 0 &&
      worldbooksImported === 0 &&
      presetsImported === 0 &&
      personasImported === 0 &&
      regexImported === 0
    ) {
      notes.push('未发现需要新增导入的旧版数据（已存在同名资产已自动去重跳过，旧文件未被修改）。')
    } else {
      notes.push('已完成只读迁移，原有旧版目录与文件均保持原样未修改。')
    }

    // Always persist legacyImportedAt so the migration banner stays dismissed even when tavern-state.json is absent
    this.updateConfig({ legacyImportedAt: Date.now() })

    return {
      cardsImported,
      worldbooksImported,
      presetsImported,
      personasImported,
      regexImported,
      notes,
    }
  }
}
