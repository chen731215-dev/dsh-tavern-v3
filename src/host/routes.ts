/**
 * Layer 3 — Unified HTTP API Router under `/api/tavern`.
 *
 * Registers ONE prefix route on `ctx.webServer` (`kind: 'prefix', path: '/api/tavern'`)
 * matching DSH `@deepseek-ai/dsh-host-webserver` prefix matching (`pathname === prefix || pathname.startsWith(prefix + '/')`).
 *
 * Implements every route defined in `src/core/api-contract.ts` with strict body limits,
 * uniform `{ ok: true, data }` / `{ ok: false, error }` envelopes, and zero API key leaks.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { inflateSync } from 'node:zlib'
import pkg from '../../package.json'
import {
  applyRegexRules,
  buildSystemPrompt,
  convertStPreset,
  expandMacros,
  exportCardAsStV2,
  exportWorldbookAsSt,
  extractPngCardJson,
  generateUpdateBlock,
  getCardGreetings,
  importWorldbookJson,
  inspectAndParseCard,
  isPngBytes,
  parseStatusFallback,
  stripGreetingEnvelopes,
  type BootstrapPayload,
  type CardImportRequest,
  type CardImportResponse,
  type CharacterCard,
  type GreetingInsertRequest,
  type GreetingInsertResponse,
  type MacroContext,
  type MacroEvalRequest,
  type MacroEvalResponse,
  type MemoryItem,
  type PlayerPersona,
  type RegexRule,
  type RenderPreviewRequest,
  type RenderPreviewResponse,
  type SessionBinding,
  type SessionDetailResponse,
  type TavernConfig,
  type VariableEditRequest,
  type VariableEditResponse,
  type Worldbook,
  type WritingPreset,
} from '../core/index'
import {
  appendPluginLog,
  cleanLegacyResidualPresets,
  countLegacyResidualPresetBlocks,
  findLegacyTavernSkills,
  getCtxService,
  isTavernPresetDeclared,
  readSessionTextMessages,
  sanitizeId,
  syncTavernPresetDeclaration,
  type LibraryStore,
  type SessionStore,
  type TavernPaths,
} from '../storage/index'
import { listDshProviders } from './dsh-connections'
import {
  detectSessionAgentPreset,
  isTavernAgentPresetId,
  listSessions,
  resolveEffectiveBinding,
  resolveSessionResources,
} from './session-resolver'
import { summarizeSessionMemory } from './summary-service'

const MAX_BODY_DEFAULT = 2 * 1024 * 1024 // 2 MB
const MAX_BODY_CARD_IMPORT = 16 * 1024 * 1024 // 16 MB
const MAX_AVATAR_BYTES = 512 * 1024 // 512 KB cap for inline data URL avatar

export interface RouteDeps {
  ctx: unknown
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function sendOk<T>(res: ServerResponse, data: T, status = 200): void {
  sendJson(res, status, { ok: true, data })
}

function sendErr(res: ServerResponse, status: number, error: string): void {
  sendJson(res, status, { ok: false, error })
}

function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes: number,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false

    const fail = (err: Error) => {
      if (done) return
      done = true
      reject(err)
    }

    req.on('data', (chunk: Buffer | string) => {
      if (done) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > maxBytes) {
        fail(new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`))
        return
      }
      chunks.push(buf)
    })

    req.on('error', (err) => fail(new HttpError(400, `读取请求失败：${err.message}`)))

    req.on('end', () => {
      if (done) return
      done = true
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) {
        resolve({} as T)
        return
      }
      try {
        const parsed: unknown = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object') {
          reject(new HttpError(400, '请求体必须是 JSON 对象'))
          return
        }
        resolve(parsed as T)
      } catch {
        reject(new HttpError(400, '无效的 JSON 请求体'))
      }
    })
  })
}

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, '无效的 URL 路径参数编码')
  }
}

function validateIdParam(raw: string): string {
  const decoded = decodeSegment(raw)
  try {
    return sanitizeId(decoded)
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : '非法的标识符参数')
  }
}

function parseImportJson(body: Record<string, unknown>): unknown {
  if (typeof body.jsonText === 'string' && body.jsonText.trim()) {
    try {
      return JSON.parse(body.jsonText)
    } catch {
      throw new HttpError(400, '导入的 JSON 文本解析失败')
    }
  }
  if (body.data !== undefined) {
    return body.data
  }
  throw new HttpError(400, '缺少导入内容（jsonText 或 data）')
}

function buildSessionDetail(deps: RouteDeps, sessionId: string): SessionDetailResponse {
  const { ctx, paths, libraryStore, sessionStore } = deps
  const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId)
  const resources = resolveSessionResources(binding, libraryStore)
  const config = libraryStore.getConfig()
  const messages = readSessionTextMessages(paths.sessionsRoot, sessionId)
  let lastUserMessage = ''
  let lastCharMessage = ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (!lastUserMessage && msg.role === 'user') {
      lastUserMessage = msg.text
    } else if (!lastCharMessage && msg.role === 'assistant') {
      lastCharMessage = msg.text
    }
    if (lastUserMessage && lastCharMessage) break
  }
  const recentText = messages
    .slice(-12)
    .map((m) => m.text)
    .join('\n\n')
  const variables = sessionStore.getVariables(
    sessionId,
    resources.card?.initvarData ?? null,
    messages,
  )
  const memory = sessionStore.getMemory(sessionId)
  const greetings = getCardGreetings(resources.card)
  const defaultGreetingIndex =
    greetings.length > 0 ? Math.min(Math.max(binding.greetingIndex, 0), greetings.length - 1) : 0

  const promptPreview = buildSystemPrompt({
    card: resources.card,
    persona: resources.persona,
    worldbooks: resources.worldbooks,
    writingPreset: resources.writingPreset,
    binding,
    config,
    memory,
    variables: variables.state,
    recentText,
    lastUserMessage,
    lastCharMessage,
    isZeroToolPreset: isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId)),
  })

  return {
    sessionId,
    binding,
    card: resources.card,
    writingPreset: resources.writingPreset,
    persona: resources.persona,
    worldbooks: resources.worldbooks,
    variables,
    memory,
    greetings,
    defaultGreetingIndex,
    promptPreview,
    activeRegexRules: resources.activeRegexRules,
  }
}

function handleCardImport(deps: RouteDeps, body: CardImportRequest): CardImportResponse {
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

async function handleSessionRoute(
  deps: RouteDeps,
  method: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const { ctx, paths, libraryStore, sessionStore } = deps

  // GET /api/tavern/sessions
  if (segments.length === 1 && method === 'GET') {
    const list = await listSessions(ctx, paths, sessionStore, libraryStore)
    sendOk(res, list)
    return true
  }

  if (segments.length < 2) return false
  const sid = validateIdParam(segments[1]!)

  // GET /api/tavern/sessions/:sid
  if (segments.length === 2 && method === 'GET') {
    sendOk(res, buildSessionDetail(deps, sid))
    return true
  }

  const sub = segments[2]

  // PUT /api/tavern/sessions/:sid/binding
  if (sub === 'binding' && segments.length === 3 && method === 'PUT') {
    const body = await readJsonBody<Partial<SessionBinding>>(req, MAX_BODY_DEFAULT)
    const patch: Partial<SessionBinding> = {}
    if (body.enabled !== undefined) patch.enabled = body.enabled
    if (body.cardId !== undefined) patch.cardId = body.cardId
    if (body.writingPresetId !== undefined) patch.writingPresetId = body.writingPresetId
    if (body.disabledWritingModuleIds !== undefined) {
      patch.disabledWritingModuleIds = body.disabledWritingModuleIds
    }
    if (body.personaId !== undefined) patch.personaId = body.personaId
    if (body.worldbookIds !== undefined) patch.worldbookIds = body.worldbookIds
    if (body.worldbookSelectionExplicit !== undefined) {
      patch.worldbookSelectionExplicit = body.worldbookSelectionExplicit
    }
    if (body.disabledWorldbookEntryIds !== undefined) {
      patch.disabledWorldbookEntryIds = body.disabledWorldbookEntryIds
    }
    if (body.worldbookMode !== undefined) patch.worldbookMode = body.worldbookMode
    if (body.greetingIndex !== undefined) patch.greetingIndex = body.greetingIndex
    if (body.authorNote !== undefined) patch.authorNote = body.authorNote
    sessionStore.saveBinding(sid, patch)
    sendOk(res, buildSessionDetail(deps, sid))
    return true
  }

  // GET/POST /api/tavern/sessions/:sid/variables
  if (sub === 'variables' && segments.length === 3) {
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
    const resources = resolveSessionResources(binding, libraryStore)
    const messages = readSessionTextMessages(paths.sessionsRoot, sid)

    if (method === 'GET') {
      const vars = sessionStore.getVariables(sid, resources.card?.initvarData ?? null, messages)
      sendOk(res, vars)
      return true
    }

    if (method === 'POST') {
      const body = await readJsonBody<VariableEditRequest>(req, MAX_BODY_DEFAULT)
      // Ensure initialized before applying edits
      const current = sessionStore.getVariables(sid, resources.card?.initvarData ?? null, messages)
      let response: VariableEditResponse

      switch (body.mode) {
        case 'merge': {
          const updated = sessionStore.mergePatch(
            sid,
            body.patch ?? {},
            body.source ?? 'manual',
            body.floor ?? 0,
          )
          response = { variables: updated }
          break
        }
        case 'replace': {
          const updated = sessionStore.replaceState(
            sid,
            body.state ?? {},
            body.source ?? 'manual',
            body.floor ?? 0,
          )
          response = { variables: updated }
          break
        }
        case 'reset': {
          const updated = sessionStore.resetToInitvar(sid, resources.card?.initvarData ?? null)
          response = { variables: updated }
          break
        }
        case 'extract': {
          if (typeof body.messageText === 'string' && body.messageText.trim()) {
            const updated = sessionStore.applyMessage(
              sid,
              body.messageText,
              body.floor ?? 0,
              body.source ?? 'message',
            )
            response = { variables: updated }
          } else {
            let latest = current
            for (const m of messages) {
              latest = sessionStore.applyMessage(sid, m.text, m.floor, 'message')
            }
            response = { variables: latest }
          }
          break
        }
        case 'generate': {
          const baseState =
            body.state && typeof body.state === 'object' && !Array.isArray(body.state)
              ? body.state
              : current.state
          const generated = generateUpdateBlock(baseState, body.patch ?? {})
          const updated =
            generated.diffs.length > 0
              ? sessionStore.replaceState(sid, generated.state, body.source ?? 'manual', body.floor ?? 0)
              : current
          response = { variables: updated, generatedBlock: generated.block }
          break
        }
        default:
          throw new HttpError(400, `不支持的变量操作模式：${String(body.mode)}`)
      }

      sendOk(res, response)
      return true
    }
  }

  // Memory endpoints under /api/tavern/sessions/:sid/memory[...]
  if (sub === 'memory') {
    if (segments.length === 4 && segments[3] === 'summarize' && method === 'POST') {
      const body = await readJsonBody<{ maxMessages?: number }>(req, MAX_BODY_DEFAULT)
      try {
        const result = await summarizeSessionMemory(paths, libraryStore, sessionStore, sid, {
          maxMessages: body.maxMessages,
        })
        sendOk(res, result)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const status = /HTTP \d+|请求失败|返回内容为空/.test(msg) ? 502 : 400
        sendErr(res, status, msg)
      }
      return true
    }

    if (segments.length === 4 && method === 'DELETE') {
      const memId = decodeSegment(segments[3]!)
      const result = sessionStore.deleteMemoryItem(sid, memId)
      sendOk(res, result)
      return true
    }

    if (segments.length === 3) {
      if (method === 'GET') {
        sendOk(res, sessionStore.getMemory(sid))
        return true
      }
      if (method === 'POST') {
        const body = await readJsonBody<{ content?: string; source?: MemoryItem['source'] }>(
          req,
          MAX_BODY_DEFAULT,
        )
        const content = String(body.content ?? '').trim()
        if (!content) throw new HttpError(400, '记忆内容不能为空')
        const { item, memory } = sessionStore.addMemoryItem(
          sid,
          content,
          body.source ?? 'manual',
        )
        sendOk(res, { added: item, memory }, 201)
        return true
      }
      if (method === 'PUT') {
        const body = await readJsonBody<{ items?: MemoryItem[]; lastSummarizedFloor?: number }>(
          req,
          MAX_BODY_DEFAULT,
        )
        const memory = sessionStore.updateMemory(sid, body.items ?? [], body.lastSummarizedFloor)
        sendOk(res, memory)
        return true
      }
      if (method === 'DELETE') {
        let memId = url.searchParams.get('id')?.trim() ?? ''
        if (!memId) {
          const body = await readJsonBody<{ id?: string }>(req, MAX_BODY_DEFAULT)
          memId = String(body.id ?? '').trim()
        }
        if (!memId) throw new HttpError(400, '缺少要删除的记忆 id')
        const result = sessionStore.deleteMemoryItem(sid, memId)
        sendOk(res, result)
        return true
      }
    }
  }

  // POST /api/tavern/sessions/:sid/greeting (NEVER rewrites DSH session log!)
  if (sub === 'greeting' && segments.length === 3 && method === 'POST') {
    const body = await readJsonBody<GreetingInsertRequest>(req, MAX_BODY_DEFAULT)
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
    const resources = resolveSessionResources(binding, libraryStore)
    const greetings = getCardGreetings(resources.card)

    if (greetings.length === 0) {
      const emptyResp: GreetingInsertResponse = {
        inserted: false,
        replaced: false,
        index: 0,
        text: '',
        note: '当前会话绑定的角色卡未配置开场白。',
      }
      sendOk(res, emptyResp)
      return true
    }

    const cfg = libraryStore.getConfig()
    let index: number
    if (typeof body.index === 'number' && Number.isFinite(body.index)) {
      const norm = Math.floor(body.index)
      index = ((norm % greetings.length) + greetings.length) % greetings.length
    } else {
      index = cfg.greetingRotation % greetings.length
      libraryStore.updateConfig({ greetingRotation: cfg.greetingRotation + 1 })
    }

    if (sessionStore.hasBinding(sid) || binding.enabled) {
      sessionStore.saveBinding(sid, { ...binding, greetingIndex: index })
    }

    const macros: MacroContext = {
      user: resources.persona?.name || '用户',
      char: resources.card?.name || '角色',
      persona: resources.persona?.description || '',
    }
    const preparedText = stripGreetingEnvelopes(expandMacros(greetings[index] ?? '', macros))

    const resp: GreetingInsertResponse = {
      inserted: true,
      replaced: body.replace === true,
      index,
      text: preparedText,
      note: '已生成展开宏后的开场白文本（安全只读，不修改 DSH 会话日志）。',
    }
    sendOk(res, resp)
    return true
  }

  return false
}

/**
 * Create the standalone Node HTTP request handler for `/api/tavern/*`.
 * Exported separately so unit/integration tests can invoke it directly.
 */
export function createTavernRequestHandler(
  deps: RouteDeps,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { paths, libraryStore, sessionStore, ctx } = deps

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method || 'GET').toUpperCase()
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const rawPath = url.pathname
    const subPath = rawPath.replace(/^\/api\/tavern\/?/, '').replace(/\/+$/, '')
    const segments = subPath ? subPath.split('/') : []

    try {
      // ── Bootstrap & Providers ────────────────────────────────────────────
      if (segments.length === 1 && segments[0] === 'bootstrap' && method === 'GET') {
        const payload: BootstrapPayload = {
          version: pkg.version,
          cards: libraryStore.listCards(),
          worldbooks: libraryStore.listWorldbooks(),
          presets: libraryStore.listPresets(),
          personas: libraryStore.listPersonas(),
          regexRules: libraryStore.listRegexRules(),
          config: libraryStore.getClientConfig(),
          dshPresetDeclared: isTavernPresetDeclared(),
          legacyDshPresetCount: countLegacyResidualPresetBlocks(paths),
          legacySkillNames: findLegacyTavernSkills(paths),
          legacyDetected: libraryStore.detectLegacyData(paths),
        }
        sendOk(res, payload)
        return
      }

      if (segments.length === 1 && segments[0] === 'providers' && method === 'GET') {
        sendOk(res, listDshProviders(paths))
        return
      }

      // ── Cards ────────────────────────────────────────────────────────────
      if (segments[0] === 'cards') {
        if (segments.length === 1 && method === 'GET') {
          sendOk(res, libraryStore.listCards())
          return
        }
        if (segments.length === 1 && method === 'POST') {
          const body = await readJsonBody<Partial<CharacterCard>>(req, MAX_BODY_DEFAULT)
          sendOk(res, libraryStore.createCard(body), 201)
          return
        }
        if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
          const body = await readJsonBody<CardImportRequest>(req, MAX_BODY_CARD_IMPORT)
          const result = handleCardImport(deps, body)
          sendOk(res, result, result.saved ? 201 : 200)
          return
        }
        if (segments.length === 3 && segments[2] === 'export' && method === 'GET') {
          const id = validateIdParam(segments[1]!)
          const card = libraryStore.getCard(id)
          if (!card) throw new HttpError(404, `角色卡不存在：${id}`)
          const embedded = card.embeddedWorldbookId
            ? libraryStore.getWorldbook(card.embeddedWorldbookId)
            : null
          const stJson = exportCardAsStV2(card, embedded)
          if (url.searchParams.get('raw') === '1') {
            sendJson(res, 200, stJson)
          } else {
            sendOk(res, stJson)
          }
          return
        }
        if (segments.length === 2) {
          const id = validateIdParam(segments[1]!)
          if (method === 'PUT') {
            const body = await readJsonBody<Partial<CharacterCard>>(req, MAX_BODY_DEFAULT)
            const updated = libraryStore.updateCard(id, body)
            if (!updated) throw new HttpError(404, `角色卡不存在：${id}`)
            sendOk(res, updated)
            return
          }
          if (method === 'DELETE') {
            const deleted = libraryStore.deleteCard(id)
            if (!deleted) throw new HttpError(404, `角色卡不存在：${id}`)
            sendOk(res, { deleted: true, id })
            return
          }
        }
      }

      // ── Worldbooks ───────────────────────────────────────────────────────
      if (segments[0] === 'worldbooks') {
        if (segments.length === 1 && method === 'GET') {
          sendOk(res, libraryStore.listWorldbooks())
          return
        }
        if (segments.length === 1 && method === 'POST') {
          const body = await readJsonBody<Partial<Worldbook>>(req, MAX_BODY_DEFAULT)
          sendOk(res, libraryStore.createWorldbook(body), 201)
          return
        }
        if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
          const body = await readJsonBody<Record<string, unknown>>(req, MAX_BODY_DEFAULT)
          const parsed = parseImportJson(body)
          const fallbackName = String(body.name || body.fileName || '导入世界书').replace(/\.json$/i, '')
          const books = importWorldbookJson(parsed, { fallbackName, source: 'global' })
          if (books.length === 0) throw new HttpError(400, '未能从导入数据中解析出有效世界书条目')
          const saved = books.map((b) => libraryStore.saveWorldbook(b))
          sendOk(res, saved, 201)
          return
        }
        if (segments.length === 3 && segments[2] === 'export' && method === 'GET') {
          const id = validateIdParam(segments[1]!)
          const book = libraryStore.getWorldbook(id)
          if (!book) throw new HttpError(404, `世界书不存在：${id}`)
          const exported = exportWorldbookAsSt(book)
          if (url.searchParams.get('raw') === '1') {
            sendJson(res, 200, exported)
          } else {
            sendOk(res, exported)
          }
          return
        }
        if (segments.length === 2) {
          const id = validateIdParam(segments[1]!)
          if (method === 'PUT') {
            const body = await readJsonBody<Partial<Worldbook>>(req, MAX_BODY_DEFAULT)
            const updated = libraryStore.updateWorldbook(id, body)
            if (!updated) throw new HttpError(404, `世界书不存在：${id}`)
            sendOk(res, updated)
            return
          }
          if (method === 'DELETE') {
            const deleted = libraryStore.deleteWorldbook(id)
            if (!deleted) throw new HttpError(404, `世界书不存在：${id}`)
            sendOk(res, { deleted: true, id })
            return
          }
        }
      }

      // ── Writing Presets ──────────────────────────────────────────────────
      if (segments[0] === 'presets') {
        if (segments.length === 1 && method === 'GET') {
          sendOk(res, libraryStore.listPresets())
          return
        }
        if (segments.length === 1 && method === 'POST') {
          const body = await readJsonBody<Partial<WritingPreset>>(req, MAX_BODY_DEFAULT)
          sendOk(res, libraryStore.createPreset(body), 201)
          return
        }
        if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
          const body = await readJsonBody<Record<string, unknown>>(req, MAX_BODY_DEFAULT)
          const parsed = parseImportJson(body)
          const fallbackName = String(body.name || body.fileName || '导入写作预设').replace(/\.json$/i, '')
          const converted = convertStPreset(parsed, fallbackName)
          const saved = libraryStore.savePreset(converted)
          sendOk(res, saved, 201)
          return
        }
        if (segments.length === 2) {
          const id = validateIdParam(segments[1]!)
          if (method === 'PUT') {
            const body = await readJsonBody<Partial<WritingPreset>>(req, MAX_BODY_DEFAULT)
            const updated = libraryStore.updatePreset(id, body)
            if (!updated) throw new HttpError(404, `写作预设不存在：${id}`)
            sendOk(res, updated)
            return
          }
          if (method === 'DELETE') {
            const deleted = libraryStore.deletePreset(id)
            if (!deleted) throw new HttpError(404, `写作预设不存在：${id}`)
            sendOk(res, { deleted: true, id })
            return
          }
        }
      }

      // ── Player Personas ──────────────────────────────────────────────────
      if (segments[0] === 'personas') {
        if (segments.length === 1 && method === 'GET') {
          sendOk(res, libraryStore.listPersonas())
          return
        }
        if (segments.length === 1 && method === 'POST') {
          const body = await readJsonBody<Partial<PlayerPersona>>(req, MAX_BODY_DEFAULT)
          sendOk(res, libraryStore.createPersona(body), 201)
          return
        }
        if (segments.length === 2) {
          const id = validateIdParam(segments[1]!)
          if (method === 'PUT') {
            const body = await readJsonBody<Partial<PlayerPersona>>(req, MAX_BODY_DEFAULT)
            const updated = libraryStore.updatePersona(id, body)
            if (!updated) throw new HttpError(404, `玩家人设不存在：${id}`)
            sendOk(res, updated)
            return
          }
          if (method === 'DELETE') {
            const deleted = libraryStore.deletePersona(id)
            if (!deleted) throw new HttpError(404, `玩家人设不存在：${id}`)
            sendOk(res, { deleted: true, id })
            return
          }
        }
      }

      // ── Regex Rules ──────────────────────────────────────────────────────
      if (segments[0] === 'regex') {
        if (segments.length === 1 && method === 'GET') {
          sendOk(res, libraryStore.listRegexRules())
          return
        }
        if (segments.length === 1 && method === 'POST') {
          const body = await readJsonBody<Partial<RegexRule>>(req, MAX_BODY_DEFAULT)
          if (!body.findRegex || !String(body.findRegex).trim()) {
            throw new HttpError(400, '正则规则缺少 findRegex')
          }
          sendOk(res, libraryStore.createRegexRule(body), 201)
          return
        }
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
          return
        }
        if (segments.length === 2) {
          const id = validateIdParam(segments[1]!)
          if (method === 'PUT') {
            const body = await readJsonBody<Partial<RegexRule>>(req, MAX_BODY_DEFAULT)
            const updated = libraryStore.updateRegexRule(id, body)
            if (!updated) throw new HttpError(404, `正则规则不存在：${id}`)
            sendOk(res, updated)
            return
          }
          if (method === 'DELETE') {
            const deleted = libraryStore.deleteRegexRule(id)
            if (!deleted) throw new HttpError(404, `正则规则不存在：${id}`)
            sendOk(res, { deleted: true, id })
            return
          }
        }
      }

      // ── Config, Backup, Migration, DSH Preset Sync ───────────────────────
      if (segments.length === 1 && segments[0] === 'config') {
        if (method === 'GET') {
          sendOk(res, libraryStore.getClientConfig())
          return
        }
        if (method === 'PUT') {
          const body = await readJsonBody<Partial<TavernConfig>>(req, MAX_BODY_DEFAULT)
          libraryStore.updateConfig(body)
          sendOk(res, libraryStore.getClientConfig())
          return
        }
      }

      if (segments.length === 1 && segments[0] === 'backup' && method === 'GET') {
        sendOk(res, libraryStore.exportBackup())
        return
      }

      if (segments.length === 1 && segments[0] === 'migrate-legacy' && method === 'POST') {
        await readJsonBody(req, MAX_BODY_DEFAULT)
        sendOk(res, libraryStore.importLegacyV2(paths))
        return
      }

      if (segments.length === 2 && segments[0] === 'dsh-preset' && segments[1] === 'clean-legacy' && method === 'POST') {
        await readJsonBody(req, MAX_BODY_DEFAULT)
        sendOk(res, cleanLegacyResidualPresets(paths))
        return
      }

      if (segments.length === 2 && segments[0] === 'dsh-preset' && segments[1] === 'sync' && method === 'POST') {
        const body = await readJsonBody<{ enabled?: boolean }>(req, MAX_BODY_DEFAULT)
        sendOk(res, syncTavernPresetDeclaration(paths, body.enabled === true))
        return
      }

      // ── Sessions ─────────────────────────────────────────────────────────
      if (segments[0] === 'sessions') {
        const handled = await handleSessionRoute(deps, method, segments, url, req, res)
        if (handled) return
      }

      // ── Macros & Render Preview ──────────────────────────────────────────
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
        return
      }

      if (segments.length === 1 && segments[0] === 'render' && method === 'POST') {
        const body = await readJsonBody<RenderPreviewRequest>(req, MAX_BODY_DEFAULT)
        const sid = body.sessionId ? validateIdParam(body.sessionId) : ''
        const cfg = libraryStore.getConfig()
        const binding = sid
          ? resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
          : null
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
          !statusBarHtml && cfg.enableStatusFallback
            ? parseStatusFallback(rawText, vars)
            : null

        const resp: RenderPreviewResponse = {
          text: applied.text,
          appliedCount: applied.appliedCount,
          statusBarHtml,
          fallback,
        }
        sendOk(res, resp)
        return
      }

      sendErr(res, 404, `未找到路由：${method} ${rawPath}`)
    } catch (err) {
      if (err instanceof HttpError) {
        sendErr(res, err.status, err.message)
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      appendPluginLog(paths, 'ERROR', `HTTP route error (${method} ${rawPath})`, err)
      sendErr(res, 500, message || '服务器内部错误')
    }
  }
}

interface WebServerServiceLike {
  register?: (route: {
    kind: 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }) => (() => void) | void
}

/**
 * Register the single `/api/tavern` prefix route on `ctx.webServer` and return its disposer.
 *
 * NOTE: DSH `@deepseek-ai/dsh-host-webserver` matches prefix routes using:
 *   `pathname === prefix || pathname.startsWith(prefix + '/')`
 * Therefore registering `path: '/api/tavern'` (without a trailing slash) matches every
 * `/api/tavern/*` request in both live DSH and standard mock routers.
 */
export function registerRoutes(ctx: unknown, deps: RouteDeps): () => void {
  const webServer = getCtxService<WebServerServiceLike>(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    appendPluginLog(deps.paths, 'ERROR', 'ctx.webServer.register unavailable; routes not registered')
    return () => {}
  }

  const handler = createTavernRequestHandler(deps)
  const disposer = webServer.register({
    kind: 'prefix',
    path: '/api/tavern',
    handler,
  })
  return typeof disposer === 'function' ? disposer : () => {}
}
