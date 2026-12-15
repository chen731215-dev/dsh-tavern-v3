/**
 * Layer 3 — Unified Extension Compatibility HTTP Routes under `/api/tavern/ext/*`.
 *
 * Provides REST access for external/web/companion extensions:
 *  - `GET /api/tavern/ext/capabilities`
 *  - `GET /api/tavern/ext/sessions/:sid/context`
 *  - `GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/prompts`
 *  - `DELETE /api/tavern/ext/sessions/:sid/prompts/:key`
 *  - `POST|PUT /api/tavern/ext/sessions/:sid/variables/patch`
 *  - `GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/data/:namespace`
 *  - `GET /api/tavern/ext/settings`
 *  - `GET|POST|PUT|DELETE /api/tavern/ext/settings/:namespace`
 *  - `POST /api/tavern/ext/aux-llm`
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type {
  ExtAuxLlmRequest,
  ExtPromptInjectionUpsertRequest,
  ExtVariablesPatchRequest,
  WorldbookEntry,
} from '../../core/index'
import { handleStCompatExtSubroute } from './st-compat-routes'
import {
  HttpError,
  MAX_BODY_DEFAULT,
  readJsonBody,
  sendOk,
  validateIdParam,
  type RouteDeps,
} from './http-utils'

export async function handleExtRoute(
  deps: RouteDeps,
  method: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const registry = deps.extensionRegistry
  if (!registry) {
    throw new HttpError(503, '酒馆扩展兼容服务未初始化')
  }
  const api = registry.publicApi

  // Delegate `/api/tavern/ext/user-scripts/*` and `/api/tavern/ext/st-extensions/*`
  if (segments[1] === 'user-scripts' || segments[1] === 'st-extensions') {
    return await handleStCompatExtSubroute(deps, method, segments, req, res)
  }

  // GET /api/tavern/ext/capabilities
  if (segments.length === 2 && segments[1] === 'capabilities' && method === 'GET') {
    sendOk(res, api.getCapabilities())
    return true
  }

  // GET|POST /api/tavern/ext/worldbooks?sessionId=...&includeDisabled=1
  if (segments.length === 2 && segments[1] === 'worldbooks') {
    if (method === 'GET') {
      const sid = url.searchParams.get('sessionId')?.trim() || undefined
      const includeDisabled = url.searchParams.get('includeDisabled') === '1' || url.searchParams.get('includeDisabled') === 'true'
      sendOk(res, { worldbooks: api.listWorldbooksWithEntries({ sessionId: sid, includeDisabled }) })
      return true
    }
    if (method === 'POST') {
      const body = await readJsonBody<{ name?: string; entries?: WorldbookEntry[]; enabled?: boolean }>(
        req,
        MAX_BODY_DEFAULT,
      )
      const name = String(body.name || '').trim()
      if (!name) throw new HttpError(400, '创建世界书需要非空 name')
      const created = deps.libraryStore.saveWorldbook({
        id: '',
        name,
        enabled: body.enabled !== false,
        triggerMode: 'keyword',
        source: 'global',
        entries: Array.isArray(body.entries) ? body.entries : [],
        updatedAt: Date.now(),
      })
      sendOk(res, api.getWorldbookWithEntries(created.id, true) ?? created, 201)
      return true
    }
  }

  // GET|POST|PUT /api/tavern/ext/worldbooks/:id/entries?includeDisabled=1
  if (segments.length === 4 && segments[1] === 'worldbooks' && segments[3] === 'entries') {
    const bookId = validateIdParam(decodeURIComponent(segments[2]!))
    if (method === 'GET') {
      const includeDisabled = url.searchParams.get('includeDisabled') === '1' || url.searchParams.get('includeDisabled') === 'true'
      const book = api.getWorldbookWithEntries(bookId, includeDisabled)
      if (!book) throw new HttpError(404, `未找到世界书：${bookId}`)
      sendOk(res, book)
      return true
    }
    if (method === 'POST' || method === 'PUT') {
      const existing = deps.libraryStore.getWorldbook(bookId)
      if (!existing) throw new HttpError(404, `未找到世界书：${bookId}`)
      const body = await readJsonBody<{
        entries?: Partial<WorldbookEntry>[]
        entry?: Partial<WorldbookEntry>
        replaceAll?: boolean
      }>(req, MAX_BODY_DEFAULT)
      const incoming = Array.isArray(body.entries)
        ? body.entries
        : body.entry
          ? [body.entry]
          : [body as unknown as Partial<WorldbookEntry>]

      const normalizeIncoming = (raw: Partial<WorldbookEntry>, idx: number): WorldbookEntry => ({
        id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `ext_e_${Date.now()}_${idx}`,
        name: String(raw.name ?? raw.comment ?? '').trim() || `词条 #${idx + 1}`,
        keys: Array.isArray(raw.keys) ? raw.keys.map(String) : [],
        secondaryKeys: Array.isArray(raw.secondaryKeys) ? raw.secondaryKeys.map(String) : [],
        content: String(raw.content ?? ''),
        constant: Boolean(raw.constant),
        selective: Boolean(raw.selective),
        enabled: raw.enabled !== false,
        order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 100,
        position: raw.position === 'before' ? 'before' : 'after',
        ...(typeof raw.comment === 'string' ? { comment: raw.comment } : {}),
      })

      const nextEntries = body.replaceAll
        ? incoming.map(normalizeIncoming)
        : (() => {
            const list = existing.entries.slice()
            incoming.forEach((raw, idx) => {
              const norm = normalizeIncoming(raw, idx)
              const found = list.findIndex((e) => e.id === norm.id)
              if (found >= 0) list[found] = norm
              else list.push(norm)
            })
            return list
          })()

      deps.libraryStore.saveWorldbook({ ...existing, entries: nextEntries })
      sendOk(res, api.getWorldbookWithEntries(bookId, true))
      return true
    }
  }

  // PUT|PATCH|DELETE /api/tavern/ext/worldbooks/:id/entries/:entryId
  if (segments.length === 5 && segments[1] === 'worldbooks' && segments[3] === 'entries') {
    const bookId = validateIdParam(decodeURIComponent(segments[2]!))
    const entryId = decodeURIComponent(segments[4]!)
    const existing = deps.libraryStore.getWorldbook(bookId)
    if (!existing) throw new HttpError(404, `未找到世界书：${bookId}`)
    if (method === 'PUT' || method === 'PATCH') {
      const patch = await readJsonBody<Partial<WorldbookEntry>>(req, MAX_BODY_DEFAULT)
      const updated = deps.libraryStore.updateWorldbookEntry(bookId, entryId, patch)
      if (!updated) throw new HttpError(404, `未找到世界书词条：${entryId}`)
      sendOk(res, api.getWorldbookWithEntries(bookId, true))
      return true
    }
    if (method === 'DELETE') {
      const nextEntries = existing.entries.filter((e) => e.id !== entryId)
      deps.libraryStore.saveWorldbook({ ...existing, entries: nextEntries })
      sendOk(res, api.getWorldbookWithEntries(bookId, true))
      return true
    }
  }

  // POST /api/tavern/ext/aux-llm
  if (segments.length === 2 && segments[1] === 'aux-llm' && method === 'POST') {
    const body = await readJsonBody<ExtAuxLlmRequest>(req, MAX_BODY_DEFAULT)
    try {
      const result = await api.callAuxLlm(body)
      sendOk(res, result)
    } catch (err) {
      throw new HttpError(502, err instanceof Error ? err.message : '副模型调用失败')
    }
    return true
  }

  // GET /api/tavern/ext/settings
  if (segments.length === 2 && segments[1] === 'settings' && method === 'GET') {
    sendOk(res, { namespaces: api.listGlobalNamespaces() })
    return true
  }

  // GET|POST|PUT|DELETE /api/tavern/ext/settings/:namespace
  if (segments.length === 3 && segments[1] === 'settings') {
    const ns = decodeURIComponent(segments[2]!)
    try {
      if (method === 'GET') {
        sendOk(res, { namespace: ns, data: api.getGlobalSettings(ns) })
        return true
      }
      if (method === 'PUT' || method === 'POST') {
        const body = await readJsonBody<{ data?: unknown }>(req, MAX_BODY_DEFAULT)
        const value = body && typeof body === 'object' && 'data' in body ? body.data : body
        const saved = api.setGlobalSettings(ns, value)
        sendOk(res, { namespace: ns, data: saved })
        return true
      }
      if (method === 'DELETE') {
        api.deleteGlobalSettings(ns)
        sendOk(res, { namespace: ns, deleted: true })
        return true
      }
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : '扩展全局设置操作失败')
    }
  }

  // /api/tavern/ext/sessions/:sid/...
  if (segments[1] === 'sessions' && segments.length >= 4) {
    const sid = validateIdParam(decodeURIComponent(segments[2]!))
    const sub = segments[3]

    // GET /api/tavern/ext/sessions/:sid/context
    if (segments.length === 4 && sub === 'context' && method === 'GET') {
      const maxMsgs = Number(url.searchParams.get('maxMessages') || 20)
      sendOk(res, api.getSessionContext(sid, maxMsgs))
      return true
    }

    // GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/prompts
    if (segments.length === 4 && sub === 'prompts') {
      if (method === 'GET') {
        sendOk(res, { sessionId: sid, injections: api.listPromptInjections(sid) })
        return true
      }
      if (method === 'POST' || method === 'PUT') {
        const body = await readJsonBody<ExtPromptInjectionUpsertRequest>(req, MAX_BODY_DEFAULT)
        try {
          const injections = api.setPromptInjection(sid, body)
          sendOk(res, { sessionId: sid, injections })
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : '写入扩展提示词注入失败')
        }
        return true
      }
      if (method === 'DELETE') {
        const ns = url.searchParams.get('namespace') || undefined
        try {
          const injections = api.clearAllPromptInjections(sid, ns)
          sendOk(res, { sessionId: sid, injections })
        } catch (err) {
          throw new HttpError(400, err instanceof Error ? err.message : '清空扩展提示词注入失败')
        }
        return true
      }
    }

    // DELETE /api/tavern/ext/sessions/:sid/prompts/:key
    if (segments.length === 5 && sub === 'prompts' && method === 'DELETE') {
      const key = decodeURIComponent(segments[4]!)
      try {
        const injections = api.clearPromptInjection(sid, key)
        sendOk(res, { sessionId: sid, injections })
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '删除扩展提示词注入失败')
      }
      return true
    }

    // POST|PUT /api/tavern/ext/sessions/:sid/variables/patch
    if (segments.length === 5 && sub === 'variables' && segments[4] === 'patch' && (method === 'POST' || method === 'PUT')) {
      const body = await readJsonBody<ExtVariablesPatchRequest>(req, MAX_BODY_DEFAULT)
      try {
        const updated = api.patchVariables(sid, body)
        sendOk(res, updated)
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '更新会话变量失败')
      }
      return true
    }

    // GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/data/:namespace
    if (segments.length === 5 && sub === 'data') {
      const ns = decodeURIComponent(segments[4]!)
      try {
        if (method === 'GET') {
          sendOk(res, { sessionId: sid, namespace: ns, data: api.getExtData(sid, ns) })
          return true
        }
        if (method === 'POST' || method === 'PUT') {
          const body = await readJsonBody<{ data?: unknown }>(req, MAX_BODY_DEFAULT)
          const value = body && typeof body === 'object' && 'data' in body ? body.data : body
          const saved = api.setExtData(sid, ns, value)
          sendOk(res, { sessionId: sid, namespace: ns, data: saved })
          return true
        }
        if (method === 'DELETE') {
          api.deleteExtData(sid, ns)
          sendOk(res, { sessionId: sid, namespace: ns, deleted: true })
          return true
        }
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '会话扩展数据操作失败')
      }
    }

    // GET /api/tavern/ext/sessions/:sid/tables
    if (segments.length === 4 && sub === 'tables' && method === 'GET') {
      sendOk(res, { sessionId: sid, tables: api.listTables(sid) })
      return true
    }

    // GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId
    if (segments.length === 5 && sub === 'tables') {
      const tableId = decodeURIComponent(segments[4]!)
      try {
        if (method === 'GET') {
          sendOk(res, api.getTable(sid, tableId))
          return true
        }
        if (method === 'POST' || method === 'PUT') {
          const body = await readJsonBody<{ title?: string; columns?: string[] }>(req, MAX_BODY_DEFAULT)
          sendOk(res, api.upsertTableMeta(sid, tableId, body))
          return true
        }
        if (method === 'DELETE') {
          const deleted = api.deleteTable(sid, tableId)
          sendOk(res, { sessionId: sid, tableId, deleted })
          return true
        }
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '扩展数据表操作失败')
      }
    }

    // POST /api/tavern/ext/sessions/:sid/tables/:tableId/rows
    if (segments.length === 6 && sub === 'tables' && segments[5] === 'rows' && method === 'POST') {
      const tableId = decodeURIComponent(segments[4]!)
      const body = await readJsonBody<{
        data?: Record<string, unknown>
        rowId?: string
        title?: string
        columns?: string[]
      }>(req, MAX_BODY_DEFAULT)
      try {
        const rowData =
          body && typeof body === 'object' && body.data && typeof body.data === 'object' && !Array.isArray(body.data)
            ? body.data
            : (body as unknown as Record<string, unknown>)
        const resObj = api.insertTableRow(sid, tableId, rowData, {
          rowId: body.rowId,
          title: body.title,
          columns: body.columns,
        })
        sendOk(res, resObj, 201)
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '新增数据行失败')
      }
      return true
    }

    // PUT|POST|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId/rows/:rowId
    if (segments.length === 7 && sub === 'tables' && segments[5] === 'rows') {
      const tableId = decodeURIComponent(segments[4]!)
      const rowId = decodeURIComponent(segments[6]!)
      try {
        if (method === 'PUT' || method === 'POST') {
          const body = await readJsonBody<{ patch?: Record<string, unknown>; data?: Record<string, unknown>; replace?: boolean }>(
            req,
            MAX_BODY_DEFAULT,
          )
          const patch =
            body?.patch && typeof body.patch === 'object'
              ? body.patch
              : body?.data && typeof body.data === 'object'
                ? body.data
                : (body as unknown as Record<string, unknown>)
          sendOk(res, api.updateTableRow(sid, tableId, rowId, patch, body?.replace === true))
          return true
        }
        if (method === 'DELETE') {
          sendOk(res, api.deleteTableRow(sid, tableId, rowId))
          return true
        }
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '更新/删除数据行失败')
      }
    }
  }

  return false
}
