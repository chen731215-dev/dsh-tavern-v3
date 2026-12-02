/**
 * Layer 2 — Path resolution, multi-profile discovery, atomic JSON persistence,
 * and safe filesystem identifier sanitization.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface TavernPaths {
  dshHome: string
  rootDir: string
  libraryDir: string
  sessionsDir: string
  backupsDir: string
  sessionsRoot: string
  settingsFile: string
  credentialsFile: string
  legacyPresetsDir: string
  legacyDataDir: string
  pluginLogFile: string
  profileDir: string | null
}

/** Expand leading `~`, `~/`, or `~\` against os.homedir(). */
export function expandTilde(input: string): string {
  const s = String(input || '').trim()
  if (s === '~') return os.homedir()
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(os.homedir(), s.slice(2))
  }
  return s
}

/** Safely read an optional Cordis service without throwing on undeclared injects. */
export function getCtxService<T = unknown>(ctx: unknown, name: string): T | undefined {
  if (!ctx || typeof ctx !== 'object') return undefined
  const record = ctx as Record<string, unknown>
  try {
    if (typeof record.get === 'function') {
      const svc = (record.get as (key: string) => unknown)(name)
      if (svc !== undefined && svc !== null) return svc as T
    }
  } catch {
    // Fall through to direct property access
  }
  try {
    const direct = record[name]
    if (direct !== undefined && direct !== null) return direct as T
  } catch {
    // Cordis proxy throws on uninjected property access — ignore safely
  }
  return undefined
}

function extractHomeFromService(svc: unknown): string | null {
  if (typeof svc === 'string' && svc.trim()) return svc.trim()
  if (typeof svc === 'function') {
    try {
      const val = (svc as () => unknown)()
      if (typeof val === 'string' && val.trim()) return val.trim()
    } catch {
      return null
    }
  }
  if (svc && typeof svc === 'object') {
    const obj = svc as Record<string, unknown>
    for (const key of ['home', 'root', 'dshHome', 'path']) {
      if (typeof obj[key] === 'string' && (obj[key] as string).trim()) {
        return (obj[key] as string).trim()
      }
    }
    if (typeof obj.resolve === 'function') {
      try {
        const val = (obj.resolve as () => unknown)()
        if (typeof val === 'string' && val.trim()) return val.trim()
      } catch {
        // ignore
      }
    }
  }
  return null
}

/**
 * Resolve DSH home directory with strict priority:
 *   1. `explicitHome`
 *   2. `ctx.dshHomePath` (string, function, or service object)
 *   3. `process.env.DSH_HOME` (non-empty)
 *   4. `path.join(os.homedir(), '.dsh')`
 */
export function resolveDshHome(ctx?: unknown, explicitHome?: string): string {
  if (typeof explicitHome === 'string' && explicitHome.trim().length > 0) {
    return path.resolve(expandTilde(explicitHome.trim()))
  }

  const fromCtx = extractHomeFromService(getCtxService(ctx, 'dshHomePath'))
  if (fromCtx) {
    return path.resolve(expandTilde(fromCtx))
  }

  const envHome = process.env.DSH_HOME
  if (typeof envHome === 'string' && envHome.trim().length > 0) {
    return path.resolve(expandTilde(envHome.trim()))
  }

  return path.resolve(path.join(os.homedir(), '.dsh'))
}

function samePath(a: string, b: string): boolean {
  const pa = path.resolve(a)
  const pb = path.resolve(b)
  return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb
}

function isInsideDir(child: string, parent: string): boolean {
  const c = path.resolve(child)
  const p = path.resolve(parent)
  const normC = process.platform === 'win32' ? c.toLowerCase() : c
  const normP = process.platform === 'win32' ? p.toLowerCase() : p
  return normC === normP || normC.startsWith(normP + path.sep)
}

function selfLocateProfileFromUrl(dshHome: string, moduleUrl?: string): string | null {
  try {
    const url = moduleUrl || import.meta.url
    if (!url || !url.startsWith('file:')) return null
    let cur = path.dirname(fileURLToPath(url))
    const profilesRoot = path.join(path.resolve(dshHome), 'profiles')
    for (let depth = 0; depth < 12; depth++) {
      const parent = path.dirname(cur)
      if (parent === cur) break
      if (
        path.basename(parent).toLowerCase() === 'profiles' &&
        samePath(parent, profilesRoot) &&
        fs.existsSync(path.join(cur, 'cordis.patch.yml'))
      ) {
        return cur
      }
      cur = parent
    }
  } catch {
    // Ignore URL resolution failures
  }
  return null
}

/**
 * Resolve the active DSH profile directory containing `cordis.patch.yml`.
 *
 * Priority:
 *  1. Self-locate via `import.meta.url` (`.../profiles/<name>/node_modules/dsh-tavern/lib/index.js`)
 *  2. `process.env.DSH_PROFILE_DIR` (if present and under `dshHome`, or when `dshHome/profiles` is absent)
 *  3. Score `<dshHome>/profiles/*` (`cordis.patch.yml`, installed `dsh-tavern`, `desktop`/`web`, mtime)
 */
export function resolveProfileDir(dshHome: string, moduleUrl?: string): string | null {
  const home = path.resolve(dshHome)
  const profilesRoot = path.join(home, 'profiles')

  // 1. Self-locate from executing bundle location (fixes multi-profile mismatch)
  const selfLocated = selfLocateProfileFromUrl(home, moduleUrl)
  if (selfLocated) return selfLocated

  // 2. Explicit environment override
  const envProfile = process.env.DSH_PROFILE_DIR
  if (typeof envProfile === 'string' && envProfile.trim().length > 0) {
    const candidate = path.resolve(expandTilde(envProfile.trim()))
    const hasProfilesRoot = fs.existsSync(profilesRoot)
    if (
      fs.existsSync(candidate) &&
      (isInsideDir(candidate, home) || !hasProfilesRoot)
    ) {
      return candidate
    }
  }

  // 3. Score `<dshHome>/profiles/*`
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(profilesRoot, { withFileTypes: true })
  } catch {
    return null
  }

  let bestDir: string | null = null
  let bestScore = -1

  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const dir = path.join(profilesRoot, ent.name)
    const patchFile = path.join(dir, 'cordis.patch.yml')
    const hasPatch = fs.existsSync(patchFile)
    if (!hasPatch) continue

    let score = 100
    if (
      fs.existsSync(path.join(dir, 'node_modules', 'dsh-tavern')) ||
      fs.existsSync(path.join(dir, 'node_modules', '@local', 'dsh-tavern'))
    ) {
      score += 50
    }
    const lower = ent.name.toLowerCase()
    if (lower === 'desktop') score += 20
    else if (lower === 'web') score += 15
    else if (lower === 'default') score += 10

    try {
      const stat = fs.statSync(patchFile)
      // Tiny tie-breaker favoring most recently modified patch
      score += Math.min(stat.mtimeMs / 1e14, 5)
    } catch {
      // ignore stat error
    }

    if (score > bestScore) {
      bestScore = score
      bestDir = dir
    }
  }

  return bestDir
}

/** Build the complete TavernPaths descriptor for a resolved DSH home. */
export function buildTavernPaths(dshHome: string, moduleUrl?: string): TavernPaths {
  const home = path.resolve(dshHome)
  const rootDir = path.join(home, 'tavern-v3')
  return {
    dshHome: home,
    rootDir,
    libraryDir: path.join(rootDir, 'library'),
    sessionsDir: path.join(rootDir, 'sessions'),
    backupsDir: path.join(rootDir, 'backups'),
    sessionsRoot: path.join(home, 'sessions'),
    settingsFile: path.join(home, 'settings.yaml'),
    credentialsFile: path.join(home, '.credentials.yaml'),
    legacyPresetsDir: path.join(home, '.agent-presets'),
    legacyDataDir: path.join(home, 'tavern-data'),
    pluginLogFile: path.join(rootDir, 'plugin.log'),
    profileDir: resolveProfileDir(home, moduleUrl),
  }
}

/** Resolve DSH home and return all derived Tavern v3 paths. */
export function resolvePaths(ctx?: unknown, explicitHome?: string, moduleUrl?: string): TavernPaths {
  const home = resolveDshHome(ctx, explicitHome)
  return buildTavernPaths(home, moduleUrl)
}

/**
 * Validate and sanitize a path segment ID (session ID, card ID, etc.).
 * Strictly rejects path traversal (`..`, `/`, `\`, null bytes, control chars).
 */
export function sanitizeId(raw: string): string {
  const s = String(raw ?? '').trim()
  if (!s) {
    throw new Error('Invalid identifier: empty string')
  }
  if (s.includes('..') || s.includes('/') || s.includes('\\') || s.includes('\0')) {
    throw new Error(`Invalid identifier (path traversal rejected): ${JSON.stringify(s)}`)
  }
  if (/[\x00-\x1f\x7f<>:"|?*]/.test(s)) {
    throw new Error(`Invalid identifier (illegal filesystem characters): ${JSON.stringify(s)}`)
  }
  if (s === '.' || s.startsWith('.')) {
    throw new Error(`Invalid identifier (leading dot rejected): ${JSON.stringify(s)}`)
  }
  if (s.length > 180) {
    throw new Error('Invalid identifier: exceeds maximum length (180)')
  }
  return s
}

/** Ensure a directory exists recursively. */
export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
}

/**
 * Write text atomically via a unique sibling temporary file + `fs.renameSync`.
 */
export function writeTextAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  ensureDir(dir)
  const rand = Math.random().toString(36).slice(2, 10)
  const tmpPath = `${filePath}.tmp.${process.pid}.${rand}`
  try {
    fs.writeFileSync(tmpPath, content, 'utf8')
    try {
      fs.renameSync(tmpPath, filePath)
    } catch (renameErr) {
      // On Windows an antivirus or concurrent handle may briefly block rename over existing file
      fs.writeFileSync(filePath, content, 'utf8')
      try {
        fs.unlinkSync(tmpPath)
      } catch {
        // ignore cleanup failure
      }
      if (!fs.existsSync(filePath)) throw renameErr
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

/** Atomically persist a JSON value with stable pretty formatting. */
export function writeJsonAtomic(filePath: string, data: unknown): void {
  const serialized = `${JSON.stringify(data, null, 2)}\n`
  writeTextAtomic(filePath, serialized)
}

/** Safely read and parse a JSON file, returning `fallback` on ENOENT or corruption. */
export function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return parsed as T
  } catch {
    return fallback
  }
}

/** Append a timestamped diagnostic entry to `<rootDir>/plugin.log` (never throws). */
export function appendPluginLog(
  paths: Pick<TavernPaths, 'rootDir' | 'pluginLogFile'>,
  level: 'INFO' | 'WARN' | 'ERROR',
  message: string,
  err?: unknown,
): void {
  try {
    ensureDir(paths.rootDir)
    const detail =
      err instanceof Error
        ? ` | ${err.message}${err.stack ? `\n${err.stack}` : ''}`
        : err !== undefined
          ? ` | ${String(err)}`
          : ''
    const line = `[${new Date().toISOString()}] [${level}] ${message}${detail}\n`
    fs.appendFileSync(paths.pluginLogFile, line, 'utf8')
  } catch {
    // Logging must never crash host plugin operations
  }
}
