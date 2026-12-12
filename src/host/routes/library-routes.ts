/**
 * Layer 3 — Library CRUD & Import/Export HTTP routes (`/api/tavern/{cards,worldbooks,presets,personas,regex}/*`).
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { inflateSync } from 'node:zlib'
import {
  applyRegexRules,
  convertStPreset,
  exportCardAsStV2,
  exportWorldbookAsSt,
  extractPngCardJson,
  importWorldbookJson,
  inspectAndParseCard,
  isPngBytes,
  type CardImportRequest,
  type CardImportResponse,
  type CharacterCard,
  type PlayerPersona,
  type RegexRule,
  type Worldbook,
  type WorldbookEntry,
  type WorldbookEntryPatchResponse,
  type WorldbookMetaPatch,
  type WorldbookMetaResponse,
  type WritingPreset,
} from '../../core/index'
import { resolveEffectiveBinding, resolveSessionResources } from '../session-resolver'
import {
  HttpError,
  MAX_AVATAR_BYTES,
  MAX_BODY_CARD_IMPORT,
  MAX_BODY_DEFAULT,
  decodeSegment,
  parseImportJson,
  readJsonBody,
  sendJson,
  sendOk,
  validateIdParam,
  type RouteDeps,
} from './http-utils'

export function handleCardImport(deps: RouteDeps, body: CardImportRequest): CardImportResponse {
  const fileName = String(body.fileName || 'card').trim()
  const fallbackName = fileName.replace(/\.(?:png|json)$/i, '').trim() || '未命名角色'

  let rawCard: Record<string, unknown>
  let avatarDataUrl: string | undefined

  if (typeof body.fileBase64 === 'string' && body.fileBase64.trim()) {
    const cleaned = body.fileBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
    const buf = Buffer.from(cleaned, 'base64')
    if (isPngBytes(buf)) {
      try {
        rawCard = extractPngCardJson(buf, (compressed) => inflateSync(compressed))
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '无法解析 PNG 角色卡数据')
      }
      if (buf.length <= MAX_AVATAR_BYTES) {
        avatarDataUrl = `data:image/png;base64,${cleaned}`
      }
    } else {
      try {
        const parsed: unknown = JSON.parse(buf.toString('utf8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('角色卡 JSON 顶层必须是对象')
        }
        rawCard = parsed as Record<string, unknown>
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '无法解析角色卡文件')
      }
    }
  } else if (typeof body.jsonText === 'string' && body.jsonText.trim()) {
    try {
      const parsed: unknown = JSON.parse(body.jsonText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('角色卡 JSON 顶层必须是对象')
      }
      rawCard = parsed as Record<string, unknown>
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : '无效的角色卡 JSON')
    }
  } else {
    throw new HttpError(400, '请提供 PNG Base64（fileBase64）或角色卡 JSON（jsonText）')
  }

  const inspection = inspectAndParseCard(rawCard, { avatarDataUrl, fallbackName })
  if (body.dryRun === true) {
    return { inspection, saved: false }
  }

  let savedWorldbook: Worldbook | null = null
  if (inspection.embeddedWorldbook && body.importEmbeddedWorldbook !== false) {
    savedWorldbook = deps.libraryStore.saveWorldbook(inspection.embeddedWorldbook)
  }

  const cardToSave: CharacterCard = {
    ...inspection.card,
    embeddedWorldbookId: savedWorldbook?.id,
  }
  const savedCard = deps.libraryStore.saveCard(cardToSave)
  return {
    inspection,
    saved: true,
    card: savedCard,
    embeddedWorldbook: savedWorldbook,
  }
}

async function handleEntityCrud<T>(
  method: string,
  segments: string[],
  req: IncomingMessage,
  res: ServerResponse,
  opts: {
    label: string
    list: () => T[]
    create: (body: Partial<T>) => T
    update: (id: string, body: Partial<T>) => T | null
    remove: (id: string) => boolean
    validateCreate?: (body: Partial<T>) => void
  },
): Promise<boolean> {
  if (segments.length === 1 && method === 'GET') {
    sendOk(res, opts.list())
    return true
  }
  if (segments.length === 1 && method === 'POST') {
    const body = await readJsonBody<Partial<T>>(req, MAX_BODY_DEFAULT)
    opts.validateCreate?.(body)
    sendOk(res, opts.create(body), 201)
    return true
  }
  if (segments.length === 2) {
    const id = validateIdParam(segments[1]!)
    if (method === 'PUT' || method === 'POST') {
      const body = await readJsonBody<Partial<T>>(req, MAX_BODY_DEFAULT)
      const updated = opts.update(id, body)
      if (!updated) throw new HttpError(404, `${opts.label}不存在：${id}`)
      sendOk(res, updated)
      return true
    }
    if (method === 'DELETE') {
      const deleted = opts.remove(id)
      if (!deleted) throw new HttpError(404, `${opts.label}不存在：${id}`)
      sendOk(res, { deleted: true, id })
      return true
    }
  }
  return false
}

export async function handleLibraryRoute(
  deps: RouteDeps,
  method: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const { ctx, paths, libraryStore, sessionStore } = deps
  const resource = segments[0]

  if (resource === 'cards') {
    if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
      const body = await readJsonBody<CardImportRequest>(req, MAX_BODY_CARD_IMPORT)
      const result = handleCardImport(deps, body)
      sendOk(res, result, result.saved ? 201 : 200)
      return true
    }
    if (segments.length === 3 && segments[2] === 'export' && method === 'GET') {
      const id = validateIdParam(segments[1]!)
      const card = libraryStore.getCard(id)
      if (!card) throw new HttpError(404, `角色卡不存在：${id}`)
      const embedded = card.embeddedWorldbookId
        ? libraryStore.getWorldbook(card.embeddedWorldbookId)
        : null
      const stJson = exportCardAsStV2(card, embedded)
      if (url.searchParams.get('raw') === '1') sendJson(res, 200, stJson)
      else sendOk(res, stJson)
      return true
    }
    return handleEntityCrud<CharacterCard>(method, segments, req, res, {
      label: '角色卡',
      list: () => libraryStore.listCards(),
      create: (b) => libraryStore.createCard(b),
      update: (id, b) => libraryStore.updateCard(id, b),
      remove: (id) => libraryStore.deleteCard(id),
    })
  }

  if (resource === 'worldbooks') {
    if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
      const body = await readJsonBody<Record<string, unknown>>(req, MAX_BODY_CARD_IMPORT)
      const parsed = parseImportJson(body)
      const fallbackName = String(body.name || body.fileName || '导入世界书').replace(/\.json$/i, '')
      const books = importWorldbookJson(parsed, { fallbackName, source: 'global' })
      if (books.length === 0) throw new HttpError(400, '未能从导入数据中解析出有效世界书条目')
      const saved = books.map((b) => libraryStore.saveWorldbook(b))
      sendOk(res, saved, 201)
      return true
    }
    if (segments.length === 3 && segments[2] === 'export' && method === 'GET') {
      const id = validateIdParam(segments[1]!)
      const book = libraryStore.getWorldbook(id)
      if (!book) throw new HttpError(404, `世界书不存在：${id}`)
      const exported = exportWorldbookAsSt(book)
      if (url.searchParams.get('raw') === '1') sendJson(res, 200, exported)
      else sendOk(res, exported)
      return true
    }
    if (segments.length === 3 && segments[2] === 'meta' && (method === 'POST' || method === 'PUT')) {
      const id = validateIdParam(segments[1]!)
      const body = await readJsonBody<WorldbookMetaPatch>(req, MAX_BODY_DEFAULT)
      const patch: Partial<Worldbook> = {}
      if (typeof body.name === 'string') patch.name = body.name
      if (typeof body.description === 'string') patch.description = body.description
      if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
      if (body.triggerMode === 'full' || body.triggerMode === 'keyword') {
        patch.triggerMode = body.triggerMode
      }
      const updated = libraryStore.updateWorldbook(id, patch)
      if (!updated) throw new HttpError(404, `世界书不存在：${id}`)
      const resp: WorldbookMetaResponse = {
        id: updated.id,
        name: updated.name,
        description: updated.description,
        enabled: updated.enabled,
        triggerMode: updated.triggerMode,
        updatedAt: updated.updatedAt,
      }
      sendOk(res, resp)
      return true
    }
    if (
      segments.length === 4 &&
      segments[2] === 'entries' &&
      (method === 'POST' || method === 'PUT')
    ) {
      const id = validateIdParam(segments[1]!)
      const entryId = decodeSegment(segments[3]!).trim()
      if (!entryId) throw new HttpError(400, '缺少词条 ID')
      const body = await readJsonBody<Partial<WorldbookEntry>>(req, MAX_BODY_DEFAULT)
      const result = libraryStore.updateWorldbookEntry(id, entryId, body)
      if (!result) throw new HttpError(404, `世界书或词条不存在：${id}/${entryId}`)
      const resp: WorldbookEntryPatchResponse = {
        worldbookId: result.book.id,
        entry: result.entry,
        updatedAt: result.book.updatedAt,
      }
      sendOk(res, resp)
      return true
    }
    return handleEntityCrud<Worldbook>(method, segments, req, res, {
      label: '世界书',
      list: () => libraryStore.listWorldbooks(),
      create: (b) => libraryStore.createWorldbook(b),
      update: (id, b) => libraryStore.updateWorldbook(id, b),
      remove: (id) => libraryStore.deleteWorldbook(id),
    })
  }

  if (resource === 'presets') {
    if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
      const body = await readJsonBody<Record<string, unknown>>(req, MAX_BODY_CARD_IMPORT)
      const parsed = parseImportJson(body)
      const fallbackName = String(body.name || body.fileName || '导入写作预设').replace(/\.json$/i, '')
      const converted = convertStPreset(parsed, fallbackName)
      sendOk(res, libraryStore.savePreset(converted), 201)
      return true
    }
    return handleEntityCrud<WritingPreset>(method, segments, req, res, {
      label: '写作预设',
      list: () => libraryStore.listPresets(),
      create: (b) => libraryStore.createPreset(b),
      update: (id, b) => libraryStore.updatePreset(id, b),
      remove: (id) => libraryStore.deletePreset(id),
    })
  }

  if (resource === 'personas') {
    return handleEntityCrud<PlayerPersona>(method, segments, req, res, {
      label: '玩家人设',
      list: () => libraryStore.listPersonas(),
      create: (b) => libraryStore.createPersona(b),
      update: (id, b) => libraryStore.updatePersona(id, b),
      remove: (id) => libraryStore.deletePersona(id),
    })
  }

  if (resource === 'regex') {
    if (segments.length === 2 && segments[1] === 'test' && method === 'POST') {
      const body = await readJsonBody<{
        text?: string
        rules?: RegexRule[]
        rule?: RegexRule
        sessionId?: string
        placement?: 1 | 2
        mode?: 'display' | 'prompt'
        depth?: number
        user?: string
        char?: string
        persona?: string
      }>(req, MAX_BODY_DEFAULT)

      let rules: RegexRule[]
      if (body.rule) {
        rules = [body.rule]
      } else if (Array.isArray(body.rules)) {
        rules = body.rules
      } else if (body.sessionId) {
        const b = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, body.sessionId)
        rules = resolveSessionResources(b, libraryStore).activeRegexRules
      } else {
        rules = libraryStore.listRegexRules()
      }

      const resObj = applyRegexRules(String(body.text ?? ''), rules, {
        placement: body.placement === 1 ? 1 : 2,
        mode: body.mode === 'prompt' ? 'prompt' : 'display',
        depth: typeof body.depth === 'number' ? body.depth : undefined,
        macros: {
          user: body.user,
          char: body.char,
          persona: body.persona,
        },
      })
      sendOk(res, resObj)
      return true
    }

    return handleEntityCrud<RegexRule>(method, segments, req, res, {
      label: '正则规则',
      list: () => libraryStore.listRegexRules(),
      create: (b) => libraryStore.createRegexRule(b),
      update: (id, b) => libraryStore.updateRegexRule(id, b),
      remove: (id) => libraryStore.deleteRegexRule(id),
      validateCreate: (body) => {
        if (!body.findRegex || !String(body.findRegex).trim()) {
          throw new HttpError(400, '正则规则缺少 findRegex')
        }
      },
    })
  }

  return false
}
