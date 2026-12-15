/**
 * Layer 3 — HTTP Routes for SillyTavern Third-Party Extension Loader,
 * Virtual ST ES Module Shims (`/api/tavern/st-compat/*`), and
 * User-Imported JS-Slash-Runner Scripts (`/api/tavern/ext/user-scripts/*`).
 */

import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { rewriteStModuleImports } from '../../core/index'
import { getVirtualStCompatModule } from '../st-compat-modules'
import {
  HttpError,
  MAX_BODY_BUNDLE_IMPORT,
  MAX_BODY_CARD_IMPORT,
  MAX_BODY_DEFAULT,
  readJsonBody,
  sendOk,
  validateIdParam,
  type RouteDeps,
} from './http-utils'

const MIME_BY_EXT: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
}

function sendRaw(res: ServerResponse, status: number, contentType: string, body: string | Buffer): void {
  if (res.writableEnded) return
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': String(buf.length),
    'Cache-Control': 'no-store',
  })
  res.end(buf)
}

/**
 * Serve `/api/tavern/st-compat/<module>.js` virtual ES modules.
 */
export async function handleStCompatModuleRoute(
  method: string,
  segments: string[],
  res: ServerResponse,
): Promise<boolean> {
  if (segments[0] !== 'st-compat') return false
  if (method !== 'GET') throw new HttpError(405, '仅支持 GET 请求')
  if (segments.length < 2) return false

  const modName = segments.slice(1).map((s) => decodeURIComponent(s)).join('/')
  const source = getVirtualStCompatModule(modName)
  if (!source) {
    // Graceful catch-all for less common ST submodules so extensions don't hard-crash on import
    if (modName.endsWith('.js') || modName.endsWith('.mjs')) {
      const fallback = getVirtualStCompatModule('extra.js') ?? 'export default {};\n'
      sendRaw(res, 200, 'application/javascript; charset=utf-8', fallback)
      return true
    }
    throw new HttpError(404, `未找到 ST 兼容模块：${modName}`)
  }

  sendRaw(res, 200, 'application/javascript; charset=utf-8', source)
  return true
}

/**
 * Handle `/api/tavern/ext/user-scripts/*` and `/api/tavern/ext/st-extensions/*`.
 */
export async function handleStCompatExtSubroute(
  deps: RouteDeps,
  method: string,
  segments: string[],
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const store = deps.stCompatStore
  if (!store) return false

  // ── User-Imported JS-Slash-Runner Scripts ──────────────────────────────────
  if (segments[1] === 'user-scripts') {
    // GET /api/tavern/ext/user-scripts
    if (segments.length === 2 && method === 'GET') {
      sendOk(res, { scripts: store.listUserScripts() })
      return true
    }

    // POST /api/tavern/ext/user-scripts/import
    if (segments.length === 3 && segments[2] === 'import' && method === 'POST') {
      const body = await readJsonBody<unknown>(req, MAX_BODY_CARD_IMPORT)
      try {
        const imported = store.importUserScripts(body)
        sendOk(res, { imported, scripts: store.listUserScripts() }, 201)
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '导入脚本失败')
      }
      return true
    }

    // PATCH|PUT|DELETE /api/tavern/ext/user-scripts/:id
    if (segments.length === 3) {
      const id = validateIdParam(decodeURIComponent(segments[2]!))
      try {
        if (method === 'PATCH' || method === 'PUT') {
          const body = await readJsonBody<{ enabled?: boolean; name?: string; data?: Record<string, unknown> }>(
            req,
            MAX_BODY_DEFAULT,
          )
          const script = store.updateUserScript(id, body)
          sendOk(res, { script, scripts: store.listUserScripts() })
          return true
        }
        if (method === 'DELETE') {
          const deleted = store.deleteUserScript(id)
          sendOk(res, { id, deleted, scripts: store.listUserScripts() })
          return true
        }
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '更新或删除脚本失败')
      }
    }
  }

  // ── User-Installed SillyTavern Third-Party Extensions ──────────────────────
  if (segments[1] === 'st-extensions') {
    // GET /api/tavern/ext/st-extensions
    if (segments.length === 2 && method === 'GET') {
      sendOk(res, { extensions: store.listStExtensions() })
      return true
    }

    // POST /api/tavern/ext/st-extensions/install/git
    if (segments.length === 4 && segments[2] === 'install' && segments[3] === 'git' && method === 'POST') {
      const body = await readJsonBody<{ url?: string; branch?: string }>(req, MAX_BODY_DEFAULT)
      try {
        const ext = await store.installStExtensionFromGit(body.url || '', body.branch)
        sendOk(res, { extension: ext, extensions: store.listStExtensions() }, 201)
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '通过 Git 安装扩展失败')
      }
      return true
    }

    // POST /api/tavern/ext/st-extensions/install/local
    if (segments.length === 4 && segments[2] === 'install' && segments[3] === 'local' && method === 'POST') {
      const body = await readJsonBody<{ path?: string }>(req, MAX_BODY_DEFAULT)
      try {
        const ext = store.installStExtensionFromLocalPath(body.path || '')
        sendOk(res, { extension: ext, extensions: store.listStExtensions() }, 201)
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '挂载本地扩展目录失败')
      }
      return true
    }

    // POST /api/tavern/ext/st-extensions/install/zip
    if (segments.length === 4 && segments[2] === 'install' && segments[3] === 'zip' && method === 'POST') {
      const body = await readJsonBody<{ filename?: string; base64?: string }>(req, MAX_BODY_BUNDLE_IMPORT)
      if (!body.base64 || typeof body.base64 !== 'string') {
        throw new HttpError(400, '缺少 ZIP 文件 base64 数据')
      }
      try {
        const cleaned = body.base64.replace(/^data:[^;]+;base64,/, '')
        const buf = Buffer.from(cleaned, 'base64')
        const ext = store.installStExtensionFromZip(buf, body.filename || 'extension.zip')
        sendOk(res, { extension: ext, extensions: store.listStExtensions() }, 201)
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '解压安装 ZIP 扩展失败')
      }
      return true
    }

    // POST /api/tavern/ext/st-extensions/:id/update
    if (segments.length === 4 && segments[3] === 'update' && method === 'POST') {
      const id = validateIdParam(decodeURIComponent(segments[2]!))
      try {
        const ext = await store.updateStExtensionGit(id)
        sendOk(res, { extension: ext, extensions: store.listStExtensions() })
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '更新扩展失败')
      }
      return true
    }

    // PATCH|PUT|DELETE /api/tavern/ext/st-extensions/:id
    if (segments.length === 3) {
      const id = validateIdParam(decodeURIComponent(segments[2]!))
      try {
        if (method === 'PATCH' || method === 'PUT') {
          const body = await readJsonBody<{ enabled?: boolean }>(req, MAX_BODY_DEFAULT)
          const ext = store.setStExtensionEnabled(id, Boolean(body.enabled))
          sendOk(res, { extension: ext, extensions: store.listStExtensions() })
          return true
        }
        if (method === 'DELETE') {
          const deleted = store.uninstallStExtension(id)
          sendOk(res, { id, deleted, extensions: store.listStExtensions() })
          return true
        }
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '操作扩展失败')
      }
    }

    // GET /api/tavern/ext/st-extensions/:id/files/*
    if (segments.length >= 5 && segments[3] === 'files' && method === 'GET') {
      const id = validateIdParam(decodeURIComponent(segments[2]!))
      const relPath = segments.slice(4).map((s) => decodeURIComponent(s)).join('/')
      const filePath = store.resolveExtensionFile(id, relPath)
      if (!filePath) {
        throw new HttpError(404, `未找到扩展文件：${relPath}`)
      }
      const ext = path.extname(filePath).toLowerCase()
      const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream'

      if (ext === '.js' || ext === '.mjs') {
        const rawCode = fs.readFileSync(filePath, 'utf8')
        const rewritten = rewriteStModuleImports(rawCode, id)
        sendRaw(res, 200, mime, rewritten)
        return true
      }

      const data = fs.readFileSync(filePath)
      sendRaw(res, 200, mime, data)
      return true
    }
  }

  return false
}
