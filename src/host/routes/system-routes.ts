/**
 * Layer 3 — Bootstrap, providers, config, backup, migration, preset sync & preview routes.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import pkg from '../../../package.json'
import {
  applyRegexRules,
  expandMacros,
  parseStatusFallback,
  type BootstrapPayload,
  type CharacterCard,
  type LibraryBundleImportRequest,
  type MacroContext,
  type MacroEvalRequest,
  type MacroEvalResponse,
  type RenderPreviewRequest,
  type RenderPreviewResponse,
  type TavernConfig,
  type Worldbook,
  type WritingPreset,
} from '../../core/index'
import {
  cleanLegacyResidualPresets,
  countLegacyResidualPresetBlocks,
  exportLibraryBundle,
  findLegacyTavernSkills,
  importLibraryBundle,
  isTavernPresetDeclared,
  syncTavernPresetDeclaration,
} from '../../storage/index'
import { listDshProviders } from '../dsh-connections'
import { resolveEffectiveBinding, resolveSessionResources } from '../session-resolver'
import {
  HttpError,
  MAX_BODY_BUNDLE_IMPORT,
  MAX_BODY_DEFAULT,
  readJsonBody,
  sendOk,
  validateIdParam,
  type RouteDeps,
} from './http-utils'

const LITE_AVATAR_INLINE_MAX_CHARS = 64 * 1024

function toLiteCard(card: CharacterCard): CharacterCard {
  const avatar =
    card.avatar && card.avatar.length > LITE_AVATAR_INLINE_MAX_CHARS && card.avatar.startsWith('data:image/')
      ? `/api/tavern/cards/${encodeURIComponent(card.id)}/avatar?v=${card.updatedAt}`
      : card.avatar
  return {
    id: card.id,
    name: card.name,
    creator: card.creator,
    tags: card.tags,
    description: card.description.length > 240 ? card.description.slice(0, 240) : card.description,
    personality: '',
    scenario: card.scenario.length > 240 ? card.scenario.slice(0, 240) : card.scenario,
    firstMessage: '',
    alternateGreetings: [],
    avatar,
    appearancePrompt: card.appearancePrompt,
    regexScripts: card.regexScripts.map((r) => ({ ...r, replaceString: '' })),
    helperScripts: card.helperScripts.map((h) => ({
      id: h.id,
      name: h.name,
      enabled: h.enabled,
      framework: h.framework,
    })),
    initvarData: null,
    embeddedWorldbookId: card.embeddedWorldbookId,
    compatSummary: card.compatSummary,
    lite: true,
    updatedAt: card.updatedAt,
  }
}

function toLiteWorldbook(book: Worldbook): Worldbook {
  let totalChars = 0
  const entries = book.entries.map((e) => {
    const len = e.content.length
    totalChars += len
    return {
      ...e,
      content: '',
      contentLength: len,
    }
  })
  return {
    ...book,
    entries,
    lite: true,
    totalChars,
  }
}

function toLitePreset(preset: WritingPreset): WritingPreset {
  let totalChars = 0
  const modules = preset.modules.map((m) => {
    const len = m.content.length
    totalChars += len
    return {
      ...m,
      content: '',
      contentLength: len,
    }
  })
  return {
    ...preset,
    modules,
    ...(preset.regexScripts
      ? { regexScripts: preset.regexScripts.map((r) => ({ ...r, replaceString: '' })) }
      : {}),
    lite: true,
    totalChars,
  }
}

export async function handleSystemRoute(
  deps: RouteDeps,
  method: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const { ctx, paths, libraryStore, sessionStore } = deps

  if (segments.length === 1 && segments[0] === 'bootstrap' && method === 'GET') {
    const isLite = url.searchParams.get('lite') === '1'
    const cards = libraryStore.listCards()
    const worldbooks = libraryStore.listWorldbooks()
    const presets = libraryStore.listPresets()
    const payload: BootstrapPayload = {
      version: pkg.version,
      cards: isLite ? cards.map(toLiteCard) : cards,
      worldbooks: isLite ? worldbooks.map(toLiteWorldbook) : worldbooks,
      presets: isLite ? presets.map(toLitePreset) : presets,
      personas: libraryStore.listPersonas(),
      regexRules: libraryStore.listRegexRules(),
      config: libraryStore.getClientConfig(),
      dshPresetDeclared: isTavernPresetDeclared(),
      legacyDshPresetCount: countLegacyResidualPresetBlocks(paths),
      legacySkillNames: findLegacyTavernSkills(paths),
      legacyDetected: libraryStore.detectLegacyData(paths),
      ...(isLite ? { lite: true } : {}),
    }
    sendOk(res, payload)
    return true
  }

  if (segments.length === 1 && segments[0] === 'providers' && method === 'GET') {
    sendOk(res, listDshProviders(paths))
    return true
  }

  if (segments.length === 1 && segments[0] === 'config') {
    if (method === 'GET') {
      sendOk(res, libraryStore.getClientConfig())
      return true
    }
    if (method === 'PUT' || method === 'POST') {
      const body = await readJsonBody<Partial<TavernConfig>>(req, MAX_BODY_DEFAULT)
      libraryStore.updateConfig(body)
      sendOk(res, libraryStore.getClientConfig())
      return true
    }
  }

  if (segments.length === 1 && segments[0] === 'backup' && method === 'GET') {
    sendOk(res, libraryStore.exportBackup())
    return true
  }

  if (segments.length === 2 && segments[0] === 'bundle' && segments[1] === 'export' && method === 'GET') {
    sendOk(res, exportLibraryBundle(libraryStore, pkg.version))
    return true
  }

  if (segments.length === 2 && segments[0] === 'bundle' && segments[1] === 'import' && method === 'POST') {
    const body = await readJsonBody<LibraryBundleImportRequest>(req, MAX_BODY_BUNDLE_IMPORT)
    try {
      const report = importLibraryBundle(libraryStore, body.bundle, {
        strategy: body.strategy,
        includeConfig: body.includeConfig === true,
        dryRun: body.dryRun === true,
      })
      sendOk(res, report)
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : '导入素材包失败')
    }
    return true
  }

  if (segments.length === 1 && segments[0] === 'migrate-legacy' && method === 'POST') {
    await readJsonBody(req, MAX_BODY_DEFAULT)
    sendOk(res, libraryStore.importLegacyV2(paths))
    return true
  }

  if (segments.length === 2 && segments[0] === 'dsh-preset' && segments[1] === 'clean-legacy' && method === 'POST') {
    await readJsonBody(req, MAX_BODY_DEFAULT)
    sendOk(res, cleanLegacyResidualPresets(paths))
    return true
  }

  if (segments.length === 2 && segments[0] === 'dsh-preset' && segments[1] === 'sync' && method === 'POST') {
    const body = await readJsonBody<{ enabled?: boolean }>(req, MAX_BODY_DEFAULT)
    sendOk(res, syncTavernPresetDeclaration(paths, body.enabled === true))
    return true
  }

  if (segments.length === 2 && segments[0] === 'macros' && segments[1] === 'eval' && method === 'POST') {
    const body = await readJsonBody<MacroEvalRequest>(req, MAX_BODY_DEFAULT)
    const resp: MacroEvalResponse = {
      output: expandMacros(String(body.text ?? ''), {
        user: body.user,
        char: body.char,
        persona: body.persona,
      }),
    }
    sendOk(res, resp)
    return true
  }

  if (segments.length === 1 && segments[0] === 'render' && method === 'POST') {
    const body = await readJsonBody<RenderPreviewRequest>(req, MAX_BODY_DEFAULT)
    const sid = body.sessionId ? validateIdParam(body.sessionId) : ''
    const cfg = libraryStore.getConfig()
    const binding = sid ? resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid) : null
    const resources = binding ? resolveSessionResources(binding, libraryStore) : null
    const rules = resources
      ? resources.activeRegexRules
      : cfg.enableDisplayRegex
        ? libraryStore.listRegexRules()
        : []

    const macros: MacroContext = {
      user: resources?.persona?.name || '用户',
      char: resources?.card?.name || '角色',
      persona: resources?.persona?.description || '',
    }
    const rawText = String(body.text ?? '')
    const applied = applyRegexRules(rawText, rules, {
      placement: 2,
      mode: 'display',
      depth: typeof body.depth === 'number' ? body.depth : undefined,
      macros,
    })

    const statusBarHtml = cfg.enableCardHtmlSandbox ? applied.statusBarHtml : null
    const vars =
      sid && !statusBarHtml && cfg.enableStatusFallback
        ? sessionStore.getVariables(sid, resources?.card?.initvarData ?? null).state
        : null
    const fallback =
      !statusBarHtml && cfg.enableStatusFallback ? parseStatusFallback(rawText, vars) : null

    const resp: RenderPreviewResponse = {
      text: applied.text,
      appliedCount: applied.appliedCount,
      statusBarHtml,
      fallback,
    }
    sendOk(res, resp)
    return true
  }

  return false
}
