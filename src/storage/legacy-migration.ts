/**
 * Layer 2 — Strictly Read-Only Non-Destructive Legacy v2 Migration.
 *
 * Imports legacy v2 `<dshHome>/.agent-presets/*` and optional `global-regex.json`
 * into the v3 `LibraryStore`. Deduplicates by name and NEVER modifies or deletes
 * any legacy file.
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  CharacterCard,
  LegacyMigrateResponse,
  PlayerPersona,
  RegexRule,
  TavernConfig,
  Worldbook,
  WritingPreset,
} from '../core/index'
import { convertStPreset, importWorldbookJson, inspectAndParseCard } from '../core/index'
import { normKey } from './library-normalizers'
import { readJsonSafe, type TavernPaths } from './paths'

export interface LegacyImportTarget {
  listCards(): CharacterCard[]
  listWorldbooks(): Worldbook[]
  listPresets(): WritingPreset[]
  listPersonas(): PlayerPersona[]
  listRegexRules(): RegexRule[]
  getConfig(): TavernConfig
  saveCard(card: CharacterCard): CharacterCard
  saveWorldbook(book: Worldbook): Worldbook
  savePreset(preset: WritingPreset): WritingPreset
  createPersona(input: Partial<PlayerPersona>): PlayerPersona
  createRegexRule(input: Partial<RegexRule>): RegexRule
  updateConfig(patch: Partial<TavernConfig>): TavernConfig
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

export function importLegacyV2Data(
  store: LegacyImportTarget,
  paths: TavernPaths,
): LegacyMigrateResponse {
  const notes: string[] = []
  let cardsImported = 0
  let worldbooksImported = 0
  let presetsImported = 0
  let personasImported = 0
  let regexImported = 0

  const existingCardNames = new Set(store.listCards().map((c) => normKey(c.name)))
  const existingWbNames = new Set(store.listWorldbooks().map((w) => normKey(w.name)))
  const existingPresetNames = new Set(store.listPresets().map((p) => normKey(p.name)))
  const existingPersonaNames = new Set(store.listPersonas().map((p) => normKey(p.name)))
  const existingRegexKeys = new Set(
    store.listRegexRules().map((r) => `${normKey(r.name)}::${r.findRegex}`),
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
                store.saveWorldbook(parsed.embeddedWorldbook)
                existingWbNames.add(wbKey)
                worldbooksImported++
              }
            }
            store.saveCard(parsed.card)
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
          store.saveWorldbook(book)
          existingWbNames.add(key)
          worldbooksImported++
        }
      }

      // 3. Legacy presets.json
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
          store.savePreset(converted)
          existingPresetNames.add(key)
          presetsImported++
        }
      }
    }

    // 4. Legacy tavern-state.json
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
            store.createPersona({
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

        const cfg = store.getConfig()
        const cfgPatch: Partial<TavernConfig> = {}

        if (typeof legacyState.nsfwPrompt === 'string' && legacyState.nsfwPrompt.trim() && !cfg.nsfwPrompt.trim()) {
          cfgPatch.nsfwPrompt = legacyState.nsfwPrompt
          notes.push('已迁移旧版 nsfwPrompt 内容（安全起见默认保持开关关闭，请在设置中确认开启）。')
        }

        if (typeof legacyState.extraPrompt === 'string' && legacyState.extraPrompt.trim() && !cfg.extraPrompt.trim()) {
          cfgPatch.extraPrompt = legacyState.extraPrompt
        }

        if (Array.isArray(legacyState.bannedWords) && legacyState.bannedWords.length > 0) {
          cfgPatch.bannedWords = Array.from(
            new Set([
              ...cfg.bannedWords,
              ...legacyState.bannedWords.map((w) => String(w ?? '').trim()).filter(Boolean),
            ]),
          )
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
            store.createRegexRule({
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
          store.updateConfig(cfgPatch)
        }
      }
    }
  }

  // 5. Legacy global-regex.json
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
      store.createRegexRule({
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

  store.updateConfig({ legacyImportedAt: Date.now() })

  return {
    cardsImported,
    worldbooksImported,
    presetsImported,
    personasImported,
    regexImported,
    notes,
  }
}
