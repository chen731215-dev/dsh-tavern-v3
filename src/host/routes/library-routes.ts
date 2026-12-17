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
  type CardImportUrlRequest,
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
import {
  RemoteSizeLimitError,
  RemoteUrlBlockedError,
  fetchBufferWithSystemProxy,
  isBlockedPrivateHost,
} from '../../storage/index'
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

const MAX_REMOTE_CARD_BYTES = 35 * 1024 * 1024 // 35 MB remote PNG/JSON download cap

async function handleCardImportFromUrl(
  deps: RouteDeps,
  body: CardImportUrlRequest,
): Promise<CardImportResponse> {
  const rawUrl = String(body.url || '').trim()
  if (!rawUrl) {
    throw new HttpError(400, '请输入角色卡下载链接（https://...）')
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    throw new HttpError(400, '角色卡链接格式无效，请粘贴完整的 https:// 链接')
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new HttpError(400, '仅支持 http:// 或 https:// 角色卡链接')
  }
  if (isBlockedPrivateHost(parsedUrl.hostname)) {
    throw new HttpError(400, '不允许从本机或内网地址导入角色卡')
  }

  let fetched
  try {
    fetched = await fetchBufferWithSystemProxy(parsedUrl.toString(), {
      maxBytes: MAX_REMOTE_CARD_BYTES,
      timeoutMs: 35_000,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) dsh-tavern',
      accept: 'image/png,application/json,*/*;q=0.8',
    })
  } catch (err) {
    if (err instanceof RemoteSizeLimitError) {
      throw new HttpError(413, '远程角色卡文件超过 35 MB 上限')
    }
    if (err instanceof RemoteUrlBlockedError) {
      throw new HttpError(400, err.message)
    }
    const msg = err instanceof Error ? err.message : String(err)
    throw new HttpError(502, `下载角色卡失败（请确认代理软件已开启或链接未过期，也可在浏览器另存 PNG 后拖入）：${msg}`)
  }

  if (fetched.status < 200 || fetched.status >= 300) {
    throw new HttpError(
      502,
      fetched.status === 403 || fetched.status === 404 || fetched.status === 410
        ? `远程角色卡链接已失效或无权访问（HTTP ${fetched.status}，Discord 链接具有时效性，请重新获取）`
        : `下载角色卡失败（HTTP ${fetched.status}）`,
    )
  }

  const contentType = fetched.contentType
  const buf = fetched.buffer
  if (buf.length === 0) {
    throw new HttpError(400, '远程链接返回了空文件')
  }

  // Detect HTML error/login pages cleanly instead of throwing cryptic JSON parse errors
  if (
    !isPngBytes(buf) &&
    (contentType.includes('text/html') || /^\s*<(?:!doctype|html)\b/i.test(buf.subarray(0, 256).toString('utf8')))
  ) {
    throw new HttpError(400, '该链接返回的是网页而非 PNG/JSON 角色卡（可能已过期或需要登录，请下载后拖入）')
  }

  let finalParsed = parsedUrl
  try {
    finalParsed = new URL(fetched.finalUrl)
  } catch {
    // keep initial parsedUrl
  }
  const pathTail = decodeURIComponent(finalParsed.pathname.split('/').filter(Boolean).pop() || '')
  const fileName = /\.(?:png|json)$/i.test(pathTail)
    ? pathTail
    : isPngBytes(buf)
      ? 'remote-card.png'
      : 'remote-card.json'

  return handleCardImport(deps, {
    fileName,
    fileBase64: buf.toString('base64'),
    dryRun: body.dryRun,
    importEmbeddedWorldbook: body.importEmbeddedWorldbook,
  })
}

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
    if (
      typeof body.avatarDataUrl === 'string' &&
      /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(body.avatarDataUrl) &&
      Buffer.byteLength(body.avatarDataUrl, 'utf8') <= MAX_AVATAR_BYTES * 2
    ) {
      avatarDataUrl = body.avatarDataUrl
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
    get?: (id: string) => T | null
    create: (body: Partial<T>) => T
    update: (id: string, body: Partial<T>) => T | null
    remove: (id: string) => boolean
    validateCreate?: (body: Partial<T>) => void
    maxBodyBytes?: number
  },
): Promise<boolean> {
  const limit = opts.maxBodyBytes ?? MAX_BODY_DEFAULT
  if (segments.length === 1 && method === 'GET') {
    sendOk(res, opts.list())
    return true
  }
  if (segments.length === 1 && method === 'POST') {
    const body = await readJsonBody<Partial<T>>(req, limit)
    opts.validateCreate?.(body)
    sendOk(res, opts.create(body), 201)
    return true
  }
  if (segments.length === 2) {
    const id = validateIdParam(segments[1]!)
    if (method === 'GET' && opts.get) {
      const item = opts.get(id)
      if (!item) throw new HttpError(404, `${opts.label}不存在：${id}`)
      sendOk(res, item)
      return true
    }
    if (method === 'PUT' || method === 'POST') {
      const body = await readJsonBody<Partial<T>>(req, limit)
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
    if (segments.length === 2 && segments[1] === 'import-url' && method === 'POST') {
      const body = await readJsonBody<CardImportUrlRequest>(req, MAX_BODY_DEFAULT)
      const result = await handleCardImportFromUrl(deps, body)
      sendOk(res, result, result.saved ? 201 : 200)
      return true
    }
    if (segments.length === 3 && segments[2] === 'avatar' && method === 'GET') {
      const id = validateIdParam(segments[1]!)
      const card = libraryStore.getCard(id)
      if (!card || !card.avatar) throw new HttpError(404, `角色卡头像不存在：${id}`)
      const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(card.avatar)
      if (!m) throw new HttpError(404, `角色卡头像格式无效：${id}`)
      const buf = Buffer.from(m[2]!.replace(/\s+/g, ''), 'base64')
      res.writeHead(200, {
        'Content-Type': m[1]!.toLowerCase(),
        'Content-Length': String(buf.length),
        'Cache-Control': 'private, max-age=86400',
      })
      res.end(buf)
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
      maxBodyBytes: MAX_BODY_CARD_IMPORT,
      list: () => libraryStore.listCards(),
      get: (id) => libraryStore.getCard(id),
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
      maxBodyBytes: MAX_BODY_CARD_IMPORT,
      list: () => libraryStore.listWorldbooks(),
      get: (id) => libraryStore.getWorldbook(id),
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
      maxBodyBytes: MAX_BODY_CARD_IMPORT,
      list: () => libraryStore.listPresets(),
      get: (id) => libraryStore.getPreset(id),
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
