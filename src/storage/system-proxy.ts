/**
 * Layer 2 — System proxy detection & zero-dependency HTTP/HTTPS proxy-aware fetcher.
 *
 * Node's built-in `fetch()` ignores Windows Registry ("Internet Settings") and macOS
 * `scutil --proxy` system proxies when `HTTP_PROXY`/`HTTPS_PROXY` env vars are unset.
 * This module detects the active OS system proxy so remote character card URL imports
 * (e.g. Discord CDN) and `git clone` for third-party ST extensions work automatically
 * behind Clash / v2rayN / Mihomo / Shadowrocket system proxies.
 */

import { execFile } from 'node:child_process'
import http from 'node:http'
import tls from 'node:tls'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const PROXY_CACHE_TTL_MS = 10_000
let cachedProxy: { checkedAt: number; url: string | null } | null = null

export class RemoteSizeLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RemoteSizeLimitError'
  }
}

export class RemoteUrlBlockedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RemoteUrlBlockedError'
  }
}

class ProxyConnectError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProxyConnectError'
  }
}

export function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!h) return true
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (m) {
    const a = Number(m[1])
    const b = Number(m[2])
    if (a === 10 || a === 127 || a === 0) return true
    if (a === 169 && b === 254) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 100 && b >= 64 && b <= 127) return true
  }
  if (/^(?:fc|fd|fe80):/i.test(h)) return true
  return false
}

/**
 * Parses Windows `Internet Settings\ProxyServer` values into an `http://host:port` URL.
 * Supports plain `127.0.0.1:7897`, full `http://127.0.0.1:7897`, and protocol-keyed
 * `http=127.0.0.1:7897;https=127.0.0.1:7897;socks=127.0.0.1:7898`.
 */
export function parseWindowsProxyServer(raw: string): string | null {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return null

  let candidate = ''
  if (trimmed.includes('=')) {
    const map = new Map<string, string>()
    for (const part of trimmed.split(';')) {
      const idx = part.indexOf('=')
      if (idx <= 0) continue
      const key = part.slice(0, idx).trim().toLowerCase()
      const val = part.slice(idx + 1).trim()
      if (val) map.set(key, val)
    }
    candidate = map.get('https') || map.get('http') || ''
  } else {
    candidate = trimmed
  }

  if (!candidate) return null
  if (/^socks/i.test(candidate)) return null
  const normalized = /^https?:\/\//i.test(candidate) ? candidate : `http://${candidate}`
  try {
    const u = new URL(normalized)
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return null
    return u.toString().replace(/\/$/, '')
  } catch {
    return null
  }
}

function readEnvProxyUrl(): string | null {
  const raw =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    ''
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^socks/i.test(trimmed)) return null
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  try {
    const u = new URL(normalized)
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return null
    return u.toString().replace(/\/$/, '')
  } catch {
    return null
  }
}

async function detectWindowsRegistryProxy(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { timeout: 2500, windowsHide: true },
    )
    const enableMatch = /\bProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(stdout)
    if (!enableMatch || parseInt(enableMatch[1]!, 16) === 0) return null
    const serverMatch = /\bProxyServer\s+REG_SZ\s+(.+)/i.exec(stdout)
    if (!serverMatch) return null
    return parseWindowsProxyServer(serverMatch[1]!.trim())
  } catch {
    return null
  }
}

async function detectMacOsProxy(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('scutil', ['--proxy'], { timeout: 2500 })
    const readField = (key: string): string => {
      const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm').exec(stdout)
      return m ? m[1]!.trim() : ''
    }
    if (readField('HTTPSEnable') === '1' && readField('HTTPSProxy') && readField('HTTPSPort')) {
      return `http://${readField('HTTPSProxy')}:${readField('HTTPSPort')}`
    }
    if (readField('HTTPEnable') === '1' && readField('HTTPProxy') && readField('HTTPPort')) {
      return `http://${readField('HTTPProxy')}:${readField('HTTPPort')}`
    }
    return null
  } catch {
    return null
  }
}

export async function detectSystemProxyUrl(bypassCache = false): Promise<string | null> {
  const envProxy = readEnvProxyUrl()
  if (envProxy) return envProxy

  const now = Date.now()
  if (!bypassCache && cachedProxy && now - cachedProxy.checkedAt < PROXY_CACHE_TTL_MS) {
    return cachedProxy.url
  }

  let detected: string | null = null
  if (process.platform === 'win32') {
    detected = await detectWindowsRegistryProxy()
  } else if (process.platform === 'darwin') {
    detected = await detectMacOsProxy()
  }

  cachedProxy = { checkedAt: now, url: detected }
  return detected
}

export async function buildChildProcessProxyEnv(): Promise<NodeJS.ProcessEnv> {
  if (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy
  ) {
    return process.env
  }
  const proxy = await detectSystemProxyUrl()
  if (!proxy) return process.env
  return {
    ...process.env,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
  }
}

export interface RemoteBufferResponse {
  status: number
  statusText: string
  contentType: string
  finalUrl: string
  buffer: Buffer
  usedProxy: string | null
}

export interface FetchRemoteBufferOptions {
  maxBytes: number
  timeoutMs?: number
  maxRedirects?: number
  userAgent?: string
  accept?: string
  /** Optional explicit proxy override (primarily for tests). */
  proxyUrl?: string | null
}

function buildProxyAuthHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined
  const cred = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
  return `Basic ${Buffer.from(cred, 'utf8').toString('base64')}`
}

async function fetchSingleHopViaHttpProxy(
  target: URL,
  proxy: URL,
  opts: { maxBytes: number; timeoutMs: number; userAgent: string; accept: string },
): Promise<{
  status: number
  statusText: string
  headers: http.IncomingHttpHeaders
  buffer: Buffer
}> {
  return new Promise((resolve, reject) => {
    let settled = false
    let activeSocket: { destroy: () => void } | null = null
    let activeReq: { destroy: () => void } | null = null

    const finishErr = (err: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        activeReq?.destroy()
      } catch {
        // ignore
      }
      try {
        activeSocket?.destroy()
      } catch {
        // ignore
      }
      reject(err)
    }

    const finishOk = (res: http.IncomingMessage, chunks: Buffer[]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        status: res.statusCode || 0,
        statusText: res.statusMessage || '',
        headers: res.headers,
        buffer: Buffer.concat(chunks),
      })
    }

    const timer = setTimeout(() => {
      finishErr(new Error(`请求超时（${Math.round(opts.timeoutMs / 1000)}s）`))
    }, opts.timeoutMs)

    const readResponse = (res: http.IncomingMessage) => {
      const lenHeader = Number(res.headers['content-length'] || 0)
      if (lenHeader > opts.maxBytes) {
        res.destroy()
        finishErr(new RemoteSizeLimitError('远程文件超过大小上限'))
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer | Uint8Array) => {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += b.length
        if (total > opts.maxBytes) {
          res.destroy()
          finishErr(new RemoteSizeLimitError('远程文件超过大小上限'))
          return
        }
        chunks.push(b)
      })
      res.on('end', () => finishOk(res, chunks))
      res.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))))
    }

    const proxyAuth = buildProxyAuthHeader(proxy)
    const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80)

    if (target.protocol === 'http:') {
      const req = http.request(
        {
          hostname: proxy.hostname,
          port: proxyPort,
          method: 'GET',
          path: target.toString(),
          headers: {
            Host: target.host,
            'User-Agent': opts.userAgent,
            Accept: opts.accept,
            Connection: 'close',
            ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
          },
          agent: false,
        },
        readResponse,
      )
      activeReq = req
      req.on('error', (err) => finishErr(new ProxyConnectError(err.message)))
      req.end()
      return
    }

    // HTTPS target over HTTP CONNECT tunnel
    const targetPort = Number(target.port) || 443
    const authority = `${target.hostname}:${targetPort}`
    const connectReq = http.request({
      hostname: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: {
        Host: authority,
        ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
      },
      agent: false,
    })
    activeReq = connectReq

    connectReq.on('connect', (proxyRes, socket) => {
      activeSocket = socket
      if (proxyRes.statusCode !== 200) {
        finishErr(new ProxyConnectError(`代理隧道握手失败（HTTP ${proxyRes.statusCode || 0}）`))
        return
      }
      socket.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))))

      const tlsSocket = tls.connect({
        socket,
        servername: target.hostname,
      })
      activeSocket = tlsSocket
      tlsSocket.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))))

      const innerReq = http.request(
        {
          hostname: target.hostname,
          port: targetPort,
          method: 'GET',
          path: `${target.pathname}${target.search}`,
          headers: {
            Host: target.host,
            'User-Agent': opts.userAgent,
            Accept: opts.accept,
            Connection: 'close',
          },
          createConnection: () => tlsSocket,
        },
        readResponse,
      )
      activeReq = innerReq
      innerReq.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))))
      innerReq.end()
    })

    connectReq.on('error', (err) => finishErr(new ProxyConnectError(err.message)))
    connectReq.end()
  })
}

async function fetchSingleHopDirect(
  target: URL,
  opts: { maxBytes: number; timeoutMs: number; userAgent: string; accept: string },
): Promise<{
  status: number
  statusText: string
  contentType: string
  location: string | null
  buffer: Buffer
}> {
  const res = await fetch(target.toString(), {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(opts.timeoutMs),
    headers: {
      'User-Agent': opts.userAgent,
      Accept: opts.accept,
    },
  })

  const location = res.headers.get('location')
  const contentType = (res.headers.get('content-type') || '').toLowerCase()
  if (res.status >= 300 && res.status < 400 && location) {
    try {
      await res.body?.cancel()
    } catch {
      // ignore
    }
    return {
      status: res.status,
      statusText: res.statusText,
      contentType,
      location,
      buffer: Buffer.alloc(0),
    }
  }

  const contentLen = Number(res.headers.get('content-length') || 0)
  if (contentLen > opts.maxBytes) {
    try {
      await res.body?.cancel()
    } catch {
      // ignore
    }
    throw new RemoteSizeLimitError('远程文件超过大小上限')
  }

  const chunks: Buffer[] = []
  let total = 0
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          total += value.byteLength
          if (total > opts.maxBytes) {
            throw new RemoteSizeLimitError('远程文件超过大小上限')
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
        }
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // ignore
      }
    }
  } else {
    const ab = await res.arrayBuffer()
    if (ab.byteLength > opts.maxBytes) {
      throw new RemoteSizeLimitError('远程文件超过大小上限')
    }
    chunks.push(Buffer.from(ab))
  }

  return {
    status: res.status,
    statusText: res.statusText,
    contentType,
    location: null,
    buffer: Buffer.concat(chunks),
  }
}

/**
 * Downloads a remote HTTP/HTTPS URL into a Buffer, automatically honoring Windows/macOS
 * system proxies (and `HTTP_PROXY`/`HTTPS_PROXY` env vars), following redirects safely
 * while blocking private/loopback SSRF targets on every hop.
 */
export async function fetchBufferWithSystemProxy(
  rawUrl: string,
  options: FetchRemoteBufferOptions,
): Promise<RemoteBufferResponse> {
  const timeoutMs = options.timeoutMs ?? 30_000
  const maxRedirects = options.maxRedirects ?? 5
  const userAgent = options.userAgent ?? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) dsh-tavern'
  const accept = options.accept ?? '*/*'

  const resolvedProxyStr =
    options.proxyUrl !== undefined ? options.proxyUrl : await detectSystemProxyUrl()
  let activeProxy: URL | null = null
  if (resolvedProxyStr) {
    try {
      activeProxy = new URL(resolvedProxyStr)
    } catch {
      activeProxy = null
    }
  }

  let currentUrl = new URL(rawUrl)
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (currentUrl.protocol !== 'https:' && currentUrl.protocol !== 'http:') {
      throw new RemoteUrlBlockedError('仅支持 http:// 或 https:// 链接')
    }
    if (isBlockedPrivateHost(currentUrl.hostname)) {
      throw new RemoteUrlBlockedError('不允许从本机或内网地址导入资源')
    }

    let status = 0
    let statusText = ''
    let contentType = ''
    let location: string | null = null
    let buffer: Buffer = Buffer.alloc(0)
    let usedProxy: string | null = null

    if (activeProxy) {
      try {
        const viaProxy = await fetchSingleHopViaHttpProxy(currentUrl, activeProxy, {
          maxBytes: options.maxBytes,
          timeoutMs,
          userAgent,
          accept,
        })
        status = viaProxy.status
        statusText = viaProxy.statusText
        contentType = String(viaProxy.headers['content-type'] || '').toLowerCase()
        location = typeof viaProxy.headers.location === 'string' ? viaProxy.headers.location : null
        buffer = viaProxy.buffer
        usedProxy = activeProxy.toString().replace(/\/$/, '')
      } catch (err) {
        if (err instanceof ProxyConnectError) {
          // Proxy unreachable (e.g. proxy software closed while OS flag remained); fall back to direct fetch
          activeProxy = null
          const direct = await fetchSingleHopDirect(currentUrl, {
            maxBytes: options.maxBytes,
            timeoutMs,
            userAgent,
            accept,
          })
          status = direct.status
          statusText = direct.statusText
          contentType = direct.contentType
          location = direct.location
          buffer = direct.buffer
          usedProxy = null
        } else {
          throw err
        }
      }
    } else {
      const direct = await fetchSingleHopDirect(currentUrl, {
        maxBytes: options.maxBytes,
        timeoutMs,
        userAgent,
        accept,
      })
      status = direct.status
      statusText = direct.statusText
      contentType = direct.contentType
      location = direct.location
      buffer = direct.buffer
      usedProxy = null
    }

    if (status >= 300 && status < 400 && location) {
      if (hop === maxRedirects) {
        throw new Error('远程链接重定向次数过多')
      }
      currentUrl = new URL(location, currentUrl)
      continue
    }

    return {
      status,
      statusText,
      contentType,
      finalUrl: currentUrl.toString(),
      buffer,
      usedProxy,
    }
  }

  throw new Error('远程链接重定向次数过多')
}
