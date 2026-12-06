/**
 * Layer 3 — Unified HTTP API Router under `/api/tavern`.
 *
 * Registers ONE prefix route on `ctx.webServer` (`kind: 'prefix', path: '/api/tavern'`)
 * matching DSH `@deepseek-ai/dsh-host-webserver` prefix matching (`pathname === prefix || pathname.startsWith(prefix + '/')`).
 *
 * Dispatches requests across modular system, library, and session route handlers
 * with uniform `{ ok: true, data }` / `{ ok: false, error }` envelopes.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { appendPluginLog, getCtxService } from '../storage/index'
import { HttpError, sendErr, type RouteDeps } from './routes/http-utils'
import { handleLibraryRoute } from './routes/library-routes'
import { handleSessionRoute } from './routes/session-routes'
import { handleSystemRoute } from './routes/system-routes'

export { type RouteDeps } from './routes/http-utils'

/**
 * Create the standalone Node HTTP request handler for `/api/tavern/*`.
 * Exported separately so unit/integration tests can invoke it directly.
 */
export function createTavernRequestHandler(
  deps: RouteDeps,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { paths } = deps

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method || 'GET').toUpperCase()
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const rawPath = url.pathname
    const subPath = rawPath.replace(/^\/api\/tavern\/?/, '').replace(/\/+$/, '')
    const segments = subPath ? subPath.split('/') : []

    try {
      const head = segments[0] ?? ''
      let handled = false
      if (head === 'sessions') {
        handled = await handleSessionRoute(deps, method, segments, url, req, res)
      } else if (
        head === 'cards' ||
        head === 'worldbooks' ||
        head === 'presets' ||
        head === 'personas' ||
        head === 'regex'
      ) {
        handled = await handleLibraryRoute(deps, method, segments, url, req, res)
      } else {
        handled = await handleSystemRoute(deps, method, segments, req, res)
      }
      if (handled) return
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
