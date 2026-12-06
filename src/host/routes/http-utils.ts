/**
 * Layer 3 — Shared HTTP envelope, body parsing, validation & route dependencies.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { sanitizeId, type LibraryStore, type SessionStore, type TavernPaths } from '../../storage/index'

export const MAX_BODY_DEFAULT = 2 * 1024 * 1024 // 2 MB
export const MAX_BODY_CARD_IMPORT = 16 * 1024 * 1024 // 16 MB
export const MAX_AVATAR_BYTES = 512 * 1024 // 512 KB cap for inline data URL avatar

export interface RouteDeps {
  ctx: unknown
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
}

export class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

export function sendOk<T>(res: ServerResponse, data: T, status = 200): void {
  sendJson(res, status, { ok: true, data })
}

export function sendErr(res: ServerResponse, status: number, error: string): void {
  sendJson(res, status, { ok: false, error })
}

export function readJsonBody<T = Record<string, unknown>>(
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

export function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new HttpError(400, '无效的 URL 路径参数编码')
  }
}

export function validateIdParam(raw: string): string {
  const decoded = decodeSegment(raw)
  try {
    return sanitizeId(decoded)
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : '非法的标识符参数')
  }
}

export function parseImportJson(body: Record<string, unknown>): unknown {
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
