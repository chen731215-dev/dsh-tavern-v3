/**
 * Layer 2 — Library persistence (`<dshHome>/tavern-v3/library/*.json`).
 *
 * Normalizers live in `library-normalizers.ts`; read-only v2 migration lives in `legacy-migration.ts`.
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
  WorldbookEntry,
  WritingPreset,
} from '../core/index'
import { DEFAULT_DISPLAY_RULES, deepClone } from '../core/index'
import { detectLegacyData, importLegacyV2Data } from './legacy-migration'
import {
  DEFAULT_SUMMARY_LLM,
  DEFAULT_TAVERN_CONFIG,
  MASKED_API_KEY,
  makeLibraryId,
  normalizeConfig,
  normalizePersona,
  normalizeRegexRule,
  recomputeCardSummary,
  redactConfigForClient,
} from './library-normalizers'
import { ensureDir, readJsonSafe, writeJsonAtomic, type TavernPaths } from './paths'

export {
  DEFAULT_SUMMARY_LLM,
  DEFAULT_TAVERN_CONFIG,
  MASKED_API_KEY,
  detectLegacyData,
  redactConfigForClient,
}

export class LibraryStore {
  private readonly paths: TavernPaths
  private readonly listeners = new Set<() => void>()
  private readonly jsonCache = new Map<string, { mtimeMs: number; size: number; value: unknown }>()

  constructor(paths: TavernPaths) {
    this.paths = paths
  }

  private readCachedJson<T>(filePath: string, fallback: T): T {
    try {
      const st = fs.statSync(filePath)
      const hit = this.jsonCache.get(filePath)
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
        return hit.value as T
      }
      const parsed = readJsonSafe<T>(filePath, fallback)
      this.jsonCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value: parsed })
      return parsed
    } catch {
      this.jsonCache.delete(filePath)
      return fallback
    }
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
    const raw = this.readCachedJson<unknown>(this.file('cards.json'), [])
    return Array.isArray(raw) ? (raw as CharacterCard[]).slice() : []
  }

  getCard(id: string | null | undefined): CharacterCard | null {
    if (!id) return null
    return this.listCards().find((c) => c.id === id) ?? null
  }

  saveCard(card: CharacterCard): CharacterCard {
    const list = this.listCards()
    const embedded = card.embeddedWorldbookId ? this.getWorldbook(card.embeddedWorldbookId) : null
    const cleanCard: CharacterCard = { ...card }
    delete cleanCard.lite
    const normalized = recomputeCardSummary(
      { ...cleanCard, id: cleanCard.id || makeLibraryId('card'), updatedAt: Date.now() },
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
      id: input.id || makeLibraryId('card'),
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
      appearancePrompt:
        typeof input.appearancePrompt === 'string' && input.appearancePrompt.trim()
          ? input.appearancePrompt.trim()
          : undefined,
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
    const nextPatch: Partial<CharacterCard> = { ...patch }
    // Never overwrite stored base64 avatar with a lite proxy URL (`/api/tavern/cards/:id/avatar?...`)
    if (typeof nextPatch.avatar === 'string' && nextPatch.avatar.startsWith('/api/tavern/cards/')) {
      nextPatch.avatar = existing.avatar
    }
    delete nextPatch.lite
    return this.saveCard({ ...existing, ...nextPatch, id: existing.id, updatedAt: Date.now() })
  }

  deleteCard(id: string): boolean {
    const list = this.listCards()
    const next = list.filter((c) => c.id !== id)
    if (next.length === list.length) return false
    writeJsonAtomic(this.file('cards.json'), next)
    if (this.getConfig().defaultCardId === id) {
      this.updateConfig({ defaultCardId: null })
    }
    this.notifyChange()
    return true
  }

  // ── Worldbooks ─────────────────────────────────────────────────────────────

  listWorldbooks(): Worldbook[] {
    const raw = this.readCachedJson<unknown>(this.file('worldbooks.json'), [])
    return Array.isArray(raw) ? (raw as Worldbook[]).slice() : []
  }

  getWorldbook(id: string | null | undefined): Worldbook | null {
    if (!id) return null
    return this.listWorldbooks().find((w) => w.id === id) ?? null
  }

  saveWorldbook(book: Worldbook): Worldbook {
    const list = this.listWorldbooks()
    const cleanEntries = Array.isArray(book.entries)
      ? book.entries.map((e) => {
          if (e.contentLength === undefined) return e
          const copy = { ...e }
          delete copy.contentLength
          return copy
        })
      : []
    const normalized: Worldbook = {
      ...book,
      id: book.id || makeLibraryId('wb'),
      name: String(book.name || '未命名世界书').trim() || '未命名世界书',
      enabled: book.enabled !== false,
      triggerMode: book.triggerMode === 'full' ? 'full' : 'keyword',
      source: book.source === 'embedded' ? 'embedded' : 'global',
      entries: cleanEntries,
      updatedAt: Date.now(),
    }
    delete normalized.lite
    delete normalized.totalChars
    const idx = list.findIndex((w) => w.id === normalized.id)
    if (idx >= 0) list[idx] = normalized
    else list.push(normalized)
    writeJsonAtomic(this.file('worldbooks.json'), list)
    this.notifyChange()
    return normalized
  }

  createWorldbook(input: Partial<Worldbook>): Worldbook {
    return this.saveWorldbook({
      id: input.id || makeLibraryId('wb'),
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

  updateWorldbookEntry(
    bookId: string,
    entryId: string,
    patch: Partial<WorldbookEntry>,
  ): { book: Worldbook; entry: WorldbookEntry } | null {
    const existing = this.getWorldbook(bookId)
    if (!existing) return null
    const idx = existing.entries.findIndex((e) => e.id === entryId)
    if (idx < 0) return null
    const prev = existing.entries[idx]!
    const nextEntry: WorldbookEntry = {
      ...prev,
      ...patch,
      id: prev.id,
      keys: Array.isArray(patch.keys) ? patch.keys.map(String) : prev.keys,
      secondaryKeys: Array.isArray(patch.secondaryKeys)
        ? patch.secondaryKeys.map(String)
        : prev.secondaryKeys,
    }
    const nextEntries = existing.entries.slice()
    nextEntries[idx] = nextEntry
    const saved = this.saveWorldbook({ ...existing, entries: nextEntries })
    const savedEntry = saved.entries.find((e) => e.id === entryId) ?? nextEntry
    return { book: saved, entry: savedEntry }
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
    const raw = this.readCachedJson<unknown>(this.file('presets.json'), [])
    return Array.isArray(raw) ? (raw as WritingPreset[]).slice() : []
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
    const cleanModules = Array.isArray(preset.modules)
      ? preset.modules.map((m) => {
          if (m.contentLength === undefined) return m
          const copy = { ...m }
          delete copy.contentLength
          return copy
        })
      : []
    const normalized: WritingPreset = {
      ...preset,
      id: preset.id || makeLibraryId('wp'),
      name: String(preset.name || '未命名写作预设').trim() || '未命名写作预设',
      modules: cleanModules,
      ...(regexScripts && regexScripts.length > 0 ? { regexScripts } : { regexScripts: undefined }),
      updatedAt: Date.now(),
    }
    delete normalized.lite
    delete normalized.totalChars
    const idx = list.findIndex((p) => p.id === normalized.id)
    if (idx >= 0) list[idx] = normalized
    else list.push(normalized)
    writeJsonAtomic(this.file('presets.json'), list)
    this.notifyChange()
    return normalized
  }

  createPreset(input: Partial<WritingPreset>): WritingPreset {
    return this.savePreset({
      id: input.id || makeLibraryId('wp'),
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
    if (this.getConfig().defaultWritingPresetId === id) {
      this.updateConfig({ defaultWritingPresetId: null })
    }
    this.notifyChange()
    return true
  }

  // ── Player Personas ────────────────────────────────────────────────────────

  listPersonas(): PlayerPersona[] {
    const raw = this.readCachedJson<unknown>(this.file('personas.json'), [])
    return Array.isArray(raw) ? (raw as PlayerPersona[]).slice() : []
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
    if (this.getConfig().defaultPersonaId === id) {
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
    const raw = this.readCachedJson<unknown>(target, [])
    return Array.isArray(raw) ? (raw as RegexRule[]).slice() : []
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
    const raw = this.readCachedJson<Partial<TavernConfig> | null>(this.file('config.json'), null)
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
    const incomingComfy = patch.comfyui
    const mergedComfy = incomingComfy
      ? { ...current.comfyui, ...incomingComfy }
      : current.comfyui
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
      comfyui: mergedComfy,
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

  importLegacyV2(paths: TavernPaths = this.paths): LegacyMigrateResponse {
    return importLegacyV2Data(this, paths)
  }
}
