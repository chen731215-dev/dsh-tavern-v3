/**
 * Layer 3 — Shared HTTP envelope, body parsing, validation & route dependencies.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { sanitizeId, type ExtStore, type LibraryStore, type SessionStore, type StCompatStore, type TavernPaths } from '../../storage/index'
import type { TavernExtensionRegistry } from '../extension-registry'
import type { RequestTraceStore } from '../request-trace'

export const MAX_BODY_DEFAULT = 2 * 1024 * 1024 // 2 MB
export const MAX_BODY_CARD_IMPORT = 48 * 1024 * 1024 // 48 MB (supports up to ~35 MB base64 PNG cards)
export const MAX_BODY_BUNDLE_IMPORT = 64 * 1024 * 1024 // 64 MB
export const MAX_AVATAR_BYTES = 3 * 1024 * 1024 // 3 MB cap for inline data URL avatar (covers typical Discord PNG cards)

export interface RouteDeps {
  ctx: unknown
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
  extStore?: ExtStore
  stCompatStore?: StCompatStore
  extensionRegistry?: TavernExtensionRegistry
  requestTraceStore?: RequestTraceStore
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
    'Content-Length': String(Buffer.byteLength(body, 'utf8')),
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

const BODY_READ_TIMEOUT_MS = 12_000
const BODY_READ_LARGE_TIMEOUT_MS = 60_000

function isStreamLikeObject(val: unknown): boolean {
  if (!val || typeof val !== 'object') return false
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) return true
  const obj = val as Record<PropertyKey, unknown>
  return (
    typeof obj.getReader === 'function' ||
    typeof obj.on === 'function' ||
    typeof obj.pipe === 'function' ||
    typeof obj[Symbol.asyncIterator] === 'function'
  )
}

function raceTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new HttpError(408, '读取请求体超时，请重试'))
    }, ms)
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

export function describeRequestShape(req: IncomingMessage): string {
  const anyReq = req as unknown as Record<PropertyKey, unknown>
  const cl = req.headers?.['content-length'] ?? 'none'
  const flags = [
    `cl=${String(cl)}`,
    `ended=${String(Boolean(req.readableEnded))}`,
    `complete=${String(Boolean(req.complete))}`,
    `asyncIter=${typeof anyReq[Symbol.asyncIterator] === 'function'}`,
    `on=${typeof anyReq.on === 'function'}`,
    `text=${typeof anyReq.text === 'function'}`,
    `body=${anyReq.body === undefined ? 'undef' : typeof anyReq.body}`,
  ]
  return flags.join(',')
}

function parseJsonObjectString<T>(raw: string): T {
  const trimmed = raw.trim()
  if (!trimmed) return {} as T
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object') {
      throw new HttpError(400, '请求体必须是 JSON 对象')
    }
    return parsed as T
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw new HttpError(400, '无效的 JSON 请求体')
  }
}

async function readAsyncIterableBody<T>(
  iterable: AsyncIterable<unknown>,
  maxBytes: number,
): Promise<T> {
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of iterable) {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : chunk instanceof Uint8Array
          ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
          : Buffer.from(String(chunk), 'utf8')
      total += buf.length
      if (total > maxBytes) {
        throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`)
      }
      chunks.push(buf)
    }
  } catch (err) {
    if (err instanceof HttpError) throw err
    const msg = err instanceof Error ? err.message : String(err)
    throw new HttpError(400, `读取请求失败：${msg}`)
  }
  return parseJsonObjectString<T>(Buffer.concat(chunks).toString('utf8'))
}

async function readWebStreamBody<T>(
  stream: { getReader: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }>; releaseLock?: () => void } },
  maxBytes: number,
): Promise<T> {
  const reader = stream.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
        total += buf.length
        if (total > maxBytes) {
          throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`)
        }
        chunks.push(buf)
      }
    }
  } catch (err) {
    if (err instanceof HttpError) throw err
    const msg = err instanceof Error ? err.message : String(err)
    throw new HttpError(400, `读取请求失败：${msg}`)
  } finally {
    try {
      reader.releaseLock?.()
    } catch {
      // ignore
    }
  }
  return parseJsonObjectString<T>(Buffer.concat(chunks).toString('utf8'))
}

export function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes: number,
): Promise<T> {
  const timeoutMs = maxBytes > MAX_BODY_DEFAULT ? BODY_READ_LARGE_TIMEOUT_MS : BODY_READ_TIMEOUT_MS
  const anyReq = req as IncomingMessage & {
    body?: unknown
    rawBody?: unknown
    text?: () => Promise<string>
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>
  }

  // 1. Support hosts/middlewares that pre-parse `req.rawBody` or plain-object `req.body`
  if (typeof anyReq.rawBody === 'string') {
    if (Buffer.byteLength(anyReq.rawBody, 'utf8') > maxBytes) {
      return Promise.reject(
        new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`),
      )
    }
    try {
      return Promise.resolve(parseJsonObjectString<T>(anyReq.rawBody))
    } catch (err) {
      return Promise.reject(err)
    }
  }
  if (Buffer.isBuffer(anyReq.rawBody)) {
    if (anyReq.rawBody.length > maxBytes) {
      return Promise.reject(
        new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`),
      )
    }
    try {
      return Promise.resolve(parseJsonObjectString<T>(anyReq.rawBody.toString('utf8')))
    } catch (err) {
      return Promise.reject(err)
    }
  }
  if (anyReq.body !== undefined && anyReq.body !== null) {
    if (typeof anyReq.body === 'string') {
      if (Buffer.byteLength(anyReq.body, 'utf8') > maxBytes) {
        return Promise.reject(
          new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`),
        )
      }
      try {
        return Promise.resolve(parseJsonObjectString<T>(anyReq.body))
      } catch (err) {
        return Promise.reject(err)
      }
    }
    if (typeof anyReq.body === 'object' && !isStreamLikeObject(anyReq.body)) {
      return Promise.resolve(anyReq.body as T)
    }
  }

  // 2. Prefer standard async-iterator consumption (matches DSH Desktop webServer & Node streams)
  if (typeof anyReq[Symbol.asyncIterator] === 'function') {
    return raceTimeout(readAsyncIterableBody<T>(anyReq as AsyncIterable<unknown>, maxBytes), timeoutMs)
  }

  // 3. Support Web Fetch Request-like objects (`req.text()` or `req.body.getReader()`)
  if (typeof anyReq.text === 'function') {
    return raceTimeout(
      anyReq.text().then((raw) => {
        if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
          throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`)
        }
        return parseJsonObjectString<T>(raw)
      }),
      timeoutMs,
    )
  }
  if (
    anyReq.body &&
    typeof anyReq.body === 'object' &&
    typeof (anyReq.body as { getReader?: unknown }).getReader === 'function'
  ) {
    return raceTimeout(
      readWebStreamBody<T>(
        anyReq.body as {
          getReader: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }>; releaseLock?: () => void }
        },
        maxBytes,
      ),
      timeoutMs,
    )
  }

  // 4. Fallback for minimal EventEmitter mocks without Symbol.asyncIterator
  if (req.readableEnded || req.complete) {
    let buffered = ''
    if (typeof req.read === 'function') {
      const parts: Buffer[] = []
      let chunk: unknown
      while ((chunk = req.read()) !== null) {
        parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      }
      if (parts.length > 0) buffered = Buffer.concat(parts).toString('utf8')
    }
    try {
      return Promise.resolve(parseJsonObjectString<T>(buffered))
    } catch (err) {
      return Promise.reject(err)
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false

    const timer = setTimeout(() => {
      fail(new HttpError(408, '读取请求体超时，请重试'))
    }, timeoutMs)

    const cleanup = () => {
      clearTimeout(timer)
      if (typeof req.off === 'function') {
        req.off('data', onData)
        req.off('error', onError)
        req.off('end', onEnd)
        req.off('aborted', onAborted)
        req.off('close', onClose)
      }
    }

    const fail = (err: Error) => {
      if (done) return
      done = true
      cleanup()
      reject(err)
    }

    const succeed = (raw: string) => {
      if (done) return
      done = true
      cleanup()
      try {
        resolve(parseJsonObjectString<T>(raw))
      } catch (err) {
        reject(err)
      }
    }

    const onData = (chunk: Buffer | Uint8Array | string) => {
      if (done) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > maxBytes) {
        fail(new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`))
        return
      }
      chunks.push(buf)
    }

    const onError = (err: Error) => fail(new HttpError(400, `读取请求失败：${err.message}`))
    const onAborted = () => fail(new HttpError(400, '请求连接已中断'))
    const onEnd = () => succeed(Buffer.concat(chunks).toString('utf8'))
    const onClose = () => {
      if (done) return
      if (chunks.length > 0) {
        succeed(Buffer.concat(chunks).toString('utf8'))
      } else if (req.complete || req.readableEnded) {
        succeed('')
      } else {
        fail(new HttpError(400, '请求连接在完成前关闭'))
      }
    }

    req.on('data', onData)
    req.on('error', onError)
    req.on('end', onEnd)
    req.on('aborted', onAborted)
    req.on('close', onClose)

    if (typeof req.resume === 'function') {
      req.resume()
    }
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
      const cleaned = body.jsonText.replace(/^\uFEFF/, '')
      return JSON.parse(cleaned)
    } catch {
      throw new HttpError(400, '导入的 JSON 文本解析失败（请确认是有效的 JSON 文件）')
    }
  }
  if (body.data !== undefined) {
    return body.data
  }
  throw new HttpError(400, '缺少导入内容（jsonText 或 data）')
}
