/**
 * Layer 1 — Pure SillyTavern & JS-Slash-Runner (TavernHelper) Compatibility Contracts.
 *
 * Clean-room, zero-dependency types and pure helpers:
 *  - User-imported JS-Slash-Runner script schema & JSON parser
 *  - User-installed SillyTavern third-party extension manifest & registry schema
 *  - Pure ES Module relative import rewriter (rewrites ST core imports in memory)
 *  - Pure HTTPS Git repository URL validator (prevents git flag/command injection)
 */

export interface TavernHelperScriptButtonDef {
  name: string
  visible?: boolean
}

export interface UserScriptRecord {
  id: string
  name: string
  enabled: boolean
  content: string
  info?: string
  button?: {
    enabled?: boolean
    buttons?: TavernHelperScriptButtonDef[]
  }
  data?: Record<string, unknown>
  source: 'imported' | 'card'
  createdAt: number
  updatedAt: number
}

export interface ParsedUserScriptInput {
  id?: string
  name: string
  enabled?: boolean
  content: string
  info?: string
  button?: {
    enabled?: boolean
    buttons?: TavernHelperScriptButtonDef[]
  }
  data?: Record<string, unknown>
}

export interface StExtensionManifest {
  display_name?: string
  loading_order?: number
  requires?: string[]
  optional?: string[]
  js?: string
  css?: string
  author?: string
  version?: string
  homePage?: string
  auto_update?: boolean
  i18n?: Record<string, string>
}

export type StExtensionSourceType = 'git' | 'zip' | 'local'

export interface InstalledStExtensionRecord {
  id: string
  displayName: string
  sourceType: StExtensionSourceType
  sourceRef: string
  /** Absolute directory path on disk containing manifest.json / entry files. */
  rootPath: string
  enabled: boolean
  manifest: StExtensionManifest
  hasJs: boolean
  hasCss: boolean
  jsEntry?: string
  cssEntry?: string
  installedAt: number
  updatedAt: number
}

export interface StExtensionPublicView {
  id: string
  displayName: string
  sourceType: StExtensionSourceType
  sourceRef: string
  enabled: boolean
  author?: string
  version?: string
  homePage?: string
  loadingOrder: number
  hasJs: boolean
  hasCss: boolean
  jsUrl?: string
  cssUrl?: string
  installedAt: number
  updatedAt: number
}

/**
 * Parse a single JS-Slash-Runner script object, an array of scripts,
 * a `{ scripts: [...] }` wrapper, or a SillyTavern character card JSON containing
 * `extensions.tavern_helper.scripts`.
 */
export function parseTavernHelperScriptJson(raw: unknown): ParsedUserScriptInput[] {
  const candidates: unknown[] = []

  const collect = (node: unknown, depth = 0): void => {
    if (!node || depth > 5) return
    if (Array.isArray(node)) {
      for (const item of node) collect(item, depth + 1)
      return
    }
    if (typeof node !== 'object') return
    const obj = node as Record<string, unknown>

    // Direct script object: { content: string, name?: string, type?: 'script' }
    if (typeof obj.content === 'string' && obj.content.trim().length > 0) {
      if (!obj.type || obj.type === 'script') {
        candidates.push(obj)
        return
      }
    }

    // Wrapper containers: { scripts: [...] } / { data: { extensions: { tavern_helper: { scripts } } } }
    if (Array.isArray(obj.scripts)) {
      collect(obj.scripts, depth + 1)
    }
    if (obj.tavern_helper && typeof obj.tavern_helper === 'object') {
      collect(obj.tavern_helper, depth + 1)
    }
    if (obj.extensions && typeof obj.extensions === 'object') {
      collect(obj.extensions, depth + 1)
    }
    if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
      const dataObj = obj.data as Record<string, unknown>
      if (dataObj.extensions || dataObj.scripts || dataObj.tavern_helper) {
        collect(dataObj, depth + 1)
      }
    }
  }

  collect(raw)

  const out: ParsedUserScriptInput[] = []
  for (let idx = 0; idx < candidates.length; idx++) {
    const obj = candidates[idx] as Record<string, unknown>
    const content = typeof obj.content === 'string' ? obj.content : ''
    if (!content.trim()) continue

    const rawName = typeof obj.name === 'string' ? obj.name.trim() : ''
    const rawId = typeof obj.id === 'string' ? obj.id.trim() : ''
    const rawInfo = typeof obj.info === 'string' ? obj.info : undefined
    const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true

    let button: ParsedUserScriptInput['button']
    if (obj.button && typeof obj.button === 'object' && !Array.isArray(obj.button)) {
      const btnObj = obj.button as Record<string, unknown>
      const buttons = Array.isArray(btnObj.buttons)
        ? btnObj.buttons
            .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
            .map((b) => ({
              name: typeof b.name === 'string' ? b.name.trim() : '',
              visible: typeof b.visible === 'boolean' ? b.visible : true,
            }))
            .filter((b) => b.name.length > 0)
        : []
      button = {
        enabled: typeof btnObj.enabled === 'boolean' ? btnObj.enabled : buttons.length > 0,
        buttons,
      }
    }

    const data =
      obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
        ? (obj.data as Record<string, unknown>)
        : undefined

    out.push({
      id: rawId || undefined,
      name: rawName || `未命名脚本 #${idx + 1}`,
      enabled,
      content,
      info: rawInfo,
      button,
      data,
    })
  }

  return out
}

const ALLOWED_GIT_HOSTS = new Set([
  'github.com',
  'gitee.com',
  'gitlab.com',
  'codeberg.org',
  'gitcode.com',
])

export type GitRepoValidationResult =
  | { ok: true; url: string; suggestedId: string }
  | { ok: false; error: string }

/**
 * Strictly validate an HTTPS Git repository URL before handing it to `git clone`.
 * Prevents option injection (leading `-`), non-HTTPS schemes, and unsafe characters.
 */
export function validateGitRepoUrl(rawUrl: string): GitRepoValidationResult {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed) return { ok: false, error: '请输入 Git 仓库地址' }
  if (trimmed.startsWith('-')) return { ok: false, error: '仓库地址不合法' }
  if (/[\s\r\n\0'"`$|;&<>\\]/.test(trimmed)) {
    return { ok: false, error: '仓库地址包含非法字符' }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: '仓库地址格式无效，请提供完整的 https:// 链接' }
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: '仅允许使用 https:// 协议安装扩展仓库' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '仓库地址不得包含用户名或密码' }
  }
  const host = parsed.hostname.toLowerCase()
  if (!ALLOWED_GIT_HOSTS.has(host)) {
    return {
      ok: false,
      error: `暂仅允许从受信任托管平台安装（${Array.from(ALLOWED_GIT_HOSTS).join(', ')}）`,
    }
  }

  const segments = parsed.pathname
    .replace(/\/+$/, '')
    .split('/')
    .filter(Boolean)
  if (segments.length < 2) {
    return { ok: false, error: '仓库路径不完整（示例：https://github.com/owner/repo）' }
  }
  for (const seg of segments) {
    if (!/^[A-Za-z0-9._-]+$/.test(seg) || seg === '.' || seg === '..') {
      return { ok: false, error: '仓库路径包含非法片段' }
    }
  }

  const owner = segments[0]!
  const repoRaw = segments[1]!.replace(/\.git$/i, '')
  if (!repoRaw) return { ok: false, error: '无法解析仓库名' }

  const normalizedUrl = `https://${host}/${owner}/${repoRaw}.git`
  const suggestedId = repoRaw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)

  return {
    ok: true,
    url: normalizedUrl,
    suggestedId: suggestedId || 'st-extension',
  }
}

/**
 * Map a SillyTavern core relative module specifier to a virtual `/api/tavern/st-compat/*.js` shim.
 * Returns `null` if the specifier points to a local file inside the extension itself or an external URL.
 */
export function resolveStCoreModuleCompatUrl(specifier: string): string | null {
  const raw = String(specifier || '').trim()
  if (!raw) return null
  if (/^(?:https?:|data:|blob:|\/api\/tavern\/)/i.test(raw)) return null

  // Match relative parent traversal (`../../...`) or absolute ST `/scripts/...` / `/script.js` paths
  const isStRootPath =
    raw.startsWith('/script.js') ||
    raw.startsWith('/scripts/') ||
    /^(?:\.\.\/){2,}/.test(raw)
  if (!isStRootPath) return null

  const normalized = raw
    .replace(/[?#].*$/, '')
    .replace(/^(?:\.\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/^scripts\//, '')
    .toLowerCase()

  if (normalized === 'script.js' || normalized.endsWith('/script.js')) {
    return '/api/tavern/st-compat/script.js'
  }
  if (normalized === 'extensions.js' || normalized.endsWith('/extensions.js')) {
    return '/api/tavern/st-compat/extensions.js'
  }
  if (normalized === 'world-info.js' || normalized.endsWith('/world-info.js')) {
    return '/api/tavern/st-compat/world-info.js'
  }
  if (normalized === 'power-user.js' || normalized.endsWith('/power-user.js')) {
    return '/api/tavern/st-compat/power-user.js'
  }
  if (normalized === 'utils.js' || normalized.endsWith('/utils.js')) {
    return '/api/tavern/st-compat/utils.js'
  }
  if (normalized === 'popup.js' || normalized.endsWith('/popup.js')) {
    return '/api/tavern/st-compat/popup.js'
  }
  if (
    normalized.startsWith('slash-commands/') ||
    normalized.includes('/slash-commands/')
  ) {
    return '/api/tavern/st-compat/slash-commands.js'
  }
  if (
    normalized === 'openai.js' ||
    normalized === 'chats.js' ||
    normalized === 'macros.js' ||
    normalized === 'i18n.js' ||
    normalized === 'templates.js' ||
    normalized === 'variables.js' ||
    normalized === 'group-chats.js' ||
    normalized === 'st-context.js' ||
    normalized === 'textgen-settings.js' ||
    normalized === 'custom-request.js' ||
    normalized === 'promptmanager.js' ||
    normalized.startsWith('extensions/regex/') ||
    normalized.endsWith('/engine.js') ||
    normalized.endsWith('/st-context.js')
  ) {
    return '/api/tavern/st-compat/extra.js'
  }

  return null
}

/**
 * Rewrite SillyTavern core ES Module imports and third-party extension asset paths in memory.
 * Original extension source files on disk are NEVER modified.
 */
export function rewriteStModuleImports(code: string, extId: string): string {
  if (!code) return code

  const safeExtId = encodeURIComponent(extId)
  const filesPrefix = `/api/tavern/ext/st-extensions/${safeExtId}/files/`

  // 1. Rewrite static import/export `from '...'` and bare `import '...'`
  let out = code.replace(
    /((?:^|[\s;{}()])(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?)(['"])([^'"\r\n]+)\2/g,
    (full, prefix: string, quote: string, spec: string) => {
      const mapped = resolveStCoreModuleCompatUrl(spec)
      if (mapped) return `${prefix}${quote}${mapped}${quote}`
      return full
    },
  )

  // 2. Rewrite dynamic `import('...')`
  out = out.replace(
    /(\bimport\s*\(\s*)(['"])([^'"\r\n]+)\2(\s*\))/g,
    (full, before: string, quote: string, spec: string, after: string) => {
      const mapped = resolveStCoreModuleCompatUrl(spec)
      if (mapped) return `${before}${quote}${mapped}${quote}${after}`
      return full
    },
  )

  // 3. Rewrite hardcoded `/scripts/extensions/third-party/<dir>/` string prefixes for this extension
  out = out.replace(
    /(['"`])\/?scripts\/extensions\/third-party\/([^/'"`]+)\//gi,
    (full, quote: string, dirName: string) => {
      const normDir = dirName.toLowerCase()
      const normId = extId.toLowerCase()
      if (normDir === normId || normDir.replace(/[^a-z0-9]/g, '') === normId.replace(/[^a-z0-9]/g, '')) {
        return `${quote}${filesPrefix}`
      }
      return full
    },
  )

  return out
}
