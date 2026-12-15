/**
 * Layer 2 — Persistent Store for User-Imported JS-Slash-Runner Scripts &
 * User-Installed SillyTavern Third-Party Extensions.
 *
 * Security & Clean-Room guarantees:
 *  - `dsh-tavern` NEVER bundles or redistributes third-party extension code;
 *    everything managed here is explicitly imported/installed by the end user.
 *  - Git installs strictly validate HTTPS URLs and use `execFile('git', ...)`
 *    (no shell invocation, no option injection).
 *  - ZIP installs use pure Node `zlib` with strict Zip-Slip path containment
 *    and uncompressed size/file-count caps.
 *  - Uninstalling a `local`-linked extension removes only the registry entry,
 *    NEVER deleting the user's external directory on disk.
 *  - Never touches DSH session logs.
 */

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import {
  parseTavernHelperScriptJson,
  validateGitRepoUrl,
  type InstalledStExtensionRecord,
  type ParsedUserScriptInput,
  type StExtensionManifest,
  type StExtensionPublicView,
  type UserScriptRecord,
} from '../core/index'
import {
  ensureDir,
  expandTilde,
  readJsonSafe,
  sanitizeId,
  writeJsonAtomic,
  type TavernPaths,
} from './paths'
import { buildChildProcessProxyEnv } from './system-proxy'

const execFileAsync = promisify(execFile)

const MAX_USER_SCRIPTS = 200
const MAX_SCRIPT_CONTENT_BYTES = 8 * 1024 * 1024 // 8 MB per script JSON
const MAX_ZIP_FILES = 2500
const MAX_ZIP_UNCOMPRESSED_BYTES = 80 * 1024 * 1024 // 80 MB

interface UserScriptsIndexFile {
  version: 1
  scripts: UserScriptRecord[]
}

interface StExtensionsRegistryFile {
  version: 1
  extensions: InstalledStExtensionRecord[]
}

function isPathInside(child: string, parent: string): boolean {
  const c = path.resolve(child)
  const p = path.resolve(parent)
  const normC = process.platform === 'win32' ? c.toLowerCase() : c
  const normP = process.platform === 'win32' ? p.toLowerCase() : p
  return normC === normP || normC.startsWith(normP + path.sep)
}

function readManifestFromDir(dirPath: string): {
  manifest: StExtensionManifest
  hasJs: boolean
  hasCss: boolean
  jsEntry?: string
  cssEntry?: string
} {
  const manifestPath = path.join(dirPath, 'manifest.json')
  const raw = readJsonSafe<Record<string, unknown>>(manifestPath, {})
  const manifest: StExtensionManifest = {
    display_name: typeof raw.display_name === 'string' ? raw.display_name.trim() : undefined,
    loading_order: typeof raw.loading_order === 'number' ? raw.loading_order : undefined,
    requires: Array.isArray(raw.requires) ? raw.requires.map(String) : undefined,
    optional: Array.isArray(raw.optional) ? raw.optional.map(String) : undefined,
    js: typeof raw.js === 'string' ? raw.js.trim() : undefined,
    css: typeof raw.css === 'string' ? raw.css.trim() : undefined,
    author: typeof raw.author === 'string' ? raw.author.trim() : undefined,
    version: typeof raw.version === 'string' ? raw.version.trim() : undefined,
    homePage: typeof raw.homePage === 'string' ? raw.homePage.trim() : undefined,
    auto_update: typeof raw.auto_update === 'boolean' ? raw.auto_update : undefined,
  }

  const candidateJs = [manifest.js, 'index.js', 'dist/index.js'].filter(
    (x): x is string => typeof x === 'string' && x.length > 0,
  )
  let jsEntry: string | undefined
  for (const rel of candidateJs) {
    const cleanRel = rel.replace(/^\/+/, '').replace(/\\/g, '/')
    const resolved = path.resolve(dirPath, cleanRel)
    if (isPathInside(resolved, dirPath) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      jsEntry = cleanRel
      break
    }
  }

  const candidateCss = [manifest.css, 'style.css', 'dist/style.css'].filter(
    (x): x is string => typeof x === 'string' && x.length > 0,
  )
  let cssEntry: string | undefined
  for (const rel of candidateCss) {
    const cleanRel = rel.replace(/^\/+/, '').replace(/\\/g, '/')
    const resolved = path.resolve(dirPath, cleanRel)
    if (isPathInside(resolved, dirPath) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      cssEntry = cleanRel
      break
    }
  }

  return {
    manifest,
    hasJs: Boolean(jsEntry),
    hasCss: Boolean(cssEntry),
    jsEntry,
    cssEntry,
  }
}

/**
 * Pure Node ZIP parser (Store + Deflate) with Zip-Slip and bomb protection.
 */
function extractZipSafe(zipBuffer: Buffer, destDir: string): void {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 scanning backward
  const minOffset = Math.max(0, zipBuffer.length - 65557)
  let eocdOffset = -1
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无效的 ZIP 压缩包（未找到中央目录）')
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16)
  if (totalEntries === 0) {
    throw new Error('ZIP 压缩包为空')
  }
  if (totalEntries > MAX_ZIP_FILES) {
    throw new Error(`ZIP 文件数量超限（最多 ${MAX_ZIP_FILES} 个）`)
  }

  interface ZipEntryMeta {
    name: string
    method: number
    compSize: number
    uncompSize: number
    localHeaderOffset: number
    isDir: boolean
  }

  const entries: ZipEntryMeta[] = []
  let ptr = cdOffset
  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > zipBuffer.length || zipBuffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('ZIP 中央目录结构损坏')
    }
    const method = zipBuffer.readUInt16LE(ptr + 10)
    const compSize = zipBuffer.readUInt32LE(ptr + 20)
    const uncompSize = zipBuffer.readUInt32LE(ptr + 24)
    const nameLen = zipBuffer.readUInt16LE(ptr + 28)
    const extraLen = zipBuffer.readUInt16LE(ptr + 30)
    const commentLen = zipBuffer.readUInt16LE(ptr + 32)
    const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42)
    const rawName = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8')
    ptr += 46 + nameLen + extraLen + commentLen

    const normalizedName = rawName.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!normalizedName || normalizedName.startsWith('__MACOSX/')) continue
    entries.push({
      name: normalizedName,
      method,
      compSize,
      uncompSize,
      localHeaderOffset,
      isDir: normalizedName.endsWith('/'),
    })
  }

  // Detect GitHub-style single top-level wrapper folder (e.g. `LittleWhiteBox-main/manifest.json`)
  const topSegments = new Set<string>()
  for (const e of entries) {
    const first = e.name.split('/')[0]
    if (first) topSegments.add(first)
  }
  let stripPrefix = ''
  if (topSegments.size === 1) {
    const onlyTop = Array.from(topSegments)[0]!
    const hasNested = entries.some((e) => e.name.startsWith(`${onlyTop}/`) && e.name.length > onlyTop.length + 1)
    if (hasNested) {
      stripPrefix = `${onlyTop}/`
    }
  }

  ensureDir(destDir)
  let totalWrittenBytes = 0

  for (const entry of entries) {
    const rel = stripPrefix && entry.name.startsWith(stripPrefix)
      ? entry.name.slice(stripPrefix.length)
      : entry.name
    if (!rel || entry.isDir) continue
    if (rel.includes('\0') || rel.split('/').some((seg) => seg === '..')) {
      throw new Error(`ZIP 包含非法路径：${rel}`)
    }

    const targetPath = path.resolve(destDir, rel)
    if (!isPathInside(targetPath, destDir)) {
      throw new Error(`ZIP 路径越界：${rel}`)
    }

    const lh = entry.localHeaderOffset
    if (lh + 30 > zipBuffer.length || zipBuffer.readUInt32LE(lh) !== 0x04034b50) {
      throw new Error(`ZIP 条目头损坏：${rel}`)
    }
    const lhNameLen = zipBuffer.readUInt16LE(lh + 26)
    const lhExtraLen = zipBuffer.readUInt16LE(lh + 28)
    const dataStart = lh + 30 + lhNameLen + lhExtraLen
    const dataEnd = dataStart + entry.compSize
    if (dataEnd > zipBuffer.length) {
      throw new Error(`ZIP 数据截断：${rel}`)
    }
    const compressed = zipBuffer.subarray(dataStart, dataEnd)

    let content: Buffer
    if (entry.method === 0) {
      content = compressed
    } else if (entry.method === 8) {
      content = zlib.inflateRawSync(compressed)
    } else {
      throw new Error(`不支持的 ZIP 压缩算法 (${entry.method})：${rel}`)
    }

    totalWrittenBytes += content.length
    if (totalWrittenBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('ZIP 解压后总大小超出 80MB 上限')
    }

    ensureDir(path.dirname(targetPath))
    fs.writeFileSync(targetPath, content)
  }
}

export class StCompatStore {
  private readonly scriptsDir: string
  private readonly scriptsIndexPath: string
  private readonly extensionsDir: string
  private readonly registryPath: string

  constructor(private readonly paths: TavernPaths) {
    this.scriptsDir = path.join(paths.rootDir, 'user-scripts')
    this.scriptsIndexPath = path.join(this.scriptsDir, 'index.json')
    this.extensionsDir = path.join(paths.rootDir, 'st-extensions')
    this.registryPath = path.join(this.extensionsDir, 'registry.json')
  }

  // ── User-Imported JS-Slash-Runner Scripts ──────────────────────────────────

  private loadScriptsIndex(): UserScriptRecord[] {
    const raw = readJsonSafe<UserScriptsIndexFile>(this.scriptsIndexPath, { version: 1, scripts: [] })
    return Array.isArray(raw.scripts) ? raw.scripts : []
  }

  private saveScriptsIndex(scripts: UserScriptRecord[]): void {
    ensureDir(this.scriptsDir)
    writeJsonAtomic(this.scriptsIndexPath, { version: 1, scripts })
  }

  listUserScripts(): UserScriptRecord[] {
    return this.loadScriptsIndex()
  }

  getUserScript(id: string): UserScriptRecord | null {
    return this.loadScriptsIndex().find((s) => s.id === id) ?? null
  }

  importUserScripts(rawPayload: unknown): UserScriptRecord[] {
    const parsed: ParsedUserScriptInput[] = parseTavernHelperScriptJson(rawPayload)
    if (parsed.length === 0) {
      throw new Error('未在 JSON 中识别到有效的酒馆助手脚本（需包含非空 content 字段）')
    }

    const current = this.loadScriptsIndex()
    const now = Date.now()
    const imported: UserScriptRecord[] = []

    for (const item of parsed) {
      if (Buffer.byteLength(item.content, 'utf8') > MAX_SCRIPT_CONTENT_BYTES) {
        throw new Error(`脚本「${item.name}」体积超过 8MB 上限`)
      }
      const idBase = item.id ? sanitizeId(item.id) : ''
      const id =
        idBase ||
        `script_${crypto.createHash('sha1').update(`${item.name}:${now}:${Math.random()}`).digest('hex').slice(0, 12)}`

      const existingIdx = current.findIndex((s) => s.id === id)
      const record: UserScriptRecord = {
        id,
        name: item.name,
        enabled: item.enabled !== false,
        content: item.content,
        info: item.info,
        button: item.button,
        data: item.data,
        source: 'imported',
        createdAt: existingIdx >= 0 ? current[existingIdx]!.createdAt : now,
        updatedAt: now,
      }
      if (existingIdx >= 0) {
        current[existingIdx] = record
      } else {
        if (current.length >= MAX_USER_SCRIPTS) {
          throw new Error(`最多允许导入 ${MAX_USER_SCRIPTS} 个用户脚本`)
        }
        current.push(record)
      }
      imported.push(record)
    }

    this.saveScriptsIndex(current)
    return imported
  }

  updateUserScript(
    id: string,
    patch: { enabled?: boolean; name?: string; data?: Record<string, unknown> },
  ): UserScriptRecord {
    const current = this.loadScriptsIndex()
    const idx = current.findIndex((s) => s.id === id)
    if (idx < 0) throw new Error(`未找到脚本：${id}`)
    const prev = current[idx]!
    const next: UserScriptRecord = {
      ...prev,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : prev.enabled,
      name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : prev.name,
      data: patch.data && typeof patch.data === 'object' ? patch.data : prev.data,
      updatedAt: Date.now(),
    }
    current[idx] = next
    this.saveScriptsIndex(current)
    return next
  }

  deleteUserScript(id: string): boolean {
    const current = this.loadScriptsIndex()
    const filtered = current.filter((s) => s.id !== id)
    if (filtered.length === current.length) return false
    this.saveScriptsIndex(filtered)
    return true
  }

  // ── User-Installed SillyTavern Third-Party Extensions ──────────────────────

  private loadExtensionsRegistry(): InstalledStExtensionRecord[] {
    const raw = readJsonSafe<StExtensionsRegistryFile>(this.registryPath, {
      version: 1,
      extensions: [],
    })
    return Array.isArray(raw.extensions) ? raw.extensions : []
  }

  private saveExtensionsRegistry(extensions: InstalledStExtensionRecord[]): void {
    ensureDir(this.extensionsDir)
    writeJsonAtomic(this.registryPath, { version: 1, extensions })
  }

  toPublicView(rec: InstalledStExtensionRecord): StExtensionPublicView {
    const encId = encodeURIComponent(rec.id)
    return {
      id: rec.id,
      displayName: rec.displayName,
      sourceType: rec.sourceType,
      sourceRef: rec.sourceRef,
      enabled: rec.enabled,
      author: rec.manifest.author,
      version: rec.manifest.version,
      homePage: rec.manifest.homePage,
      loadingOrder: typeof rec.manifest.loading_order === 'number' ? rec.manifest.loading_order : 100,
      hasJs: rec.hasJs,
      hasCss: rec.hasCss,
      jsUrl: rec.jsEntry ? `/api/tavern/ext/st-extensions/${encId}/files/${rec.jsEntry}` : undefined,
      cssUrl: rec.cssEntry ? `/api/tavern/ext/st-extensions/${encId}/files/${rec.cssEntry}` : undefined,
      installedAt: rec.installedAt,
      updatedAt: rec.updatedAt,
    }
  }

  listStExtensions(): StExtensionPublicView[] {
    return this.loadExtensionsRegistry()
      .map((rec) => this.toPublicView(rec))
      .sort((a, b) => a.loadingOrder - b.loadingOrder || a.displayName.localeCompare(b.displayName))
  }

  getStExtensionRecord(id: string): InstalledStExtensionRecord | null {
    return this.loadExtensionsRegistry().find((e) => e.id === id) ?? null
  }

  private upsertRegistryEntry(rec: InstalledStExtensionRecord): StExtensionPublicView {
    const list = this.loadExtensionsRegistry()
    const idx = list.findIndex((e) => e.id === rec.id)
    if (idx >= 0) list[idx] = rec
    else list.push(rec)
    this.saveExtensionsRegistry(list)
    return this.toPublicView(rec)
  }

  async installStExtensionFromGit(rawUrl: string, branch?: string): Promise<StExtensionPublicView> {
    const validated = validateGitRepoUrl(rawUrl)
    if (!validated.ok) throw new Error(validated.error)

    const id = sanitizeId(validated.suggestedId)
    if (!id) throw new Error('无法生成合法的扩展 ID')

    const cleanBranch = typeof branch === 'string' ? branch.trim() : ''
    if (cleanBranch && (!/^[A-Za-z0-9._/-]+$/.test(cleanBranch) || cleanBranch.startsWith('-'))) {
      throw new Error('分支名不合法')
    }

    ensureDir(this.extensionsDir)
    const targetDir = path.join(this.extensionsDir, id)
    if (!isPathInside(targetDir, this.extensionsDir)) {
      throw new Error('目标安装目录越界')
    }

    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true })
    }

    const args = ['clone', '--depth', '1']
    if (cleanBranch) args.push('--branch', cleanBranch)
    args.push('--', validated.url, targetDir)

    try {
      const env = await buildChildProcessProxyEnv()
      await execFileAsync('git', args, { timeout: 90_000, windowsHide: true, env })
    } catch (err) {
      if (fs.existsSync(targetDir)) {
        try {
          fs.rmSync(targetDir, { recursive: true, force: true })
        } catch {
          // ignore cleanup failure
        }
      }
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`git clone 失败（请确认本机已安装 git 且网络可访问该仓库）：${msg}`)
    }

    const parsed = readManifestFromDir(targetDir)
    if (!parsed.hasJs && !parsed.hasCss) {
      fs.rmSync(targetDir, { recursive: true, force: true })
      throw new Error('该仓库根目录未找到 manifest.json 指向的 JS/CSS 或 index.js（部分仓库需先构建或选择 dist 分支）')
    }

    const now = Date.now()
    const rec: InstalledStExtensionRecord = {
      id,
      displayName: parsed.manifest.display_name || id,
      sourceType: 'git',
      sourceRef: validated.url,
      rootPath: targetDir,
      enabled: true,
      manifest: parsed.manifest,
      hasJs: parsed.hasJs,
      hasCss: parsed.hasCss,
      jsEntry: parsed.jsEntry,
      cssEntry: parsed.cssEntry,
      installedAt: now,
      updatedAt: now,
    }
    return this.upsertRegistryEntry(rec)
  }

  async updateStExtensionGit(id: string): Promise<StExtensionPublicView> {
    const rec = this.getStExtensionRecord(id)
    if (!rec) throw new Error(`未找到已安装扩展：${id}`)
    if (rec.sourceType !== 'git') {
      throw new Error('仅支持对 Git 安装的扩展执行在线更新')
    }
    if (!isPathInside(rec.rootPath, this.extensionsDir)) {
      throw new Error('扩展目录不在托管路径下，已拒绝更新')
    }

    try {
      const env = await buildChildProcessProxyEnv()
      await execFileAsync('git', ['-C', rec.rootPath, 'pull', '--ff-only'], {
        timeout: 60_000,
        windowsHide: true,
        env,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`git pull 更新失败：${msg}`)
    }

    const parsed = readManifestFromDir(rec.rootPath)
    const next: InstalledStExtensionRecord = {
      ...rec,
      displayName: parsed.manifest.display_name || rec.displayName,
      manifest: parsed.manifest,
      hasJs: parsed.hasJs,
      hasCss: parsed.hasCss,
      jsEntry: parsed.jsEntry,
      cssEntry: parsed.cssEntry,
      updatedAt: Date.now(),
    }
    return this.upsertRegistryEntry(next)
  }

  installStExtensionFromZip(zipBuffer: Buffer, filename: string): StExtensionPublicView {
    const base = path
      .basename(filename || 'st-extension.zip', path.extname(filename || '.zip'))
      .replace(/-(?:main|master|dist|release)$/i, '')
    const id = sanitizeId(base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')) || `ext_${Date.now()}`

    ensureDir(this.extensionsDir)
    const targetDir = path.join(this.extensionsDir, id)
    if (!isPathInside(targetDir, this.extensionsDir)) {
      throw new Error('目标安装目录越界')
    }
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true })
    }

    try {
      extractZipSafe(zipBuffer, targetDir)
    } catch (err) {
      if (fs.existsSync(targetDir)) {
        try {
          fs.rmSync(targetDir, { recursive: true, force: true })
        } catch {
          // ignore
        }
      }
      throw err
    }

    const parsed = readManifestFromDir(targetDir)
    if (!parsed.hasJs && !parsed.hasCss) {
      fs.rmSync(targetDir, { recursive: true, force: true })
      throw new Error('ZIP 包内未找到有效的 manifest.json / index.js / style.css')
    }

    const now = Date.now()
    const rec: InstalledStExtensionRecord = {
      id,
      displayName: parsed.manifest.display_name || id,
      sourceType: 'zip',
      sourceRef: filename || `${id}.zip`,
      rootPath: targetDir,
      enabled: true,
      manifest: parsed.manifest,
      hasJs: parsed.hasJs,
      hasCss: parsed.hasCss,
      jsEntry: parsed.jsEntry,
      cssEntry: parsed.cssEntry,
      installedAt: now,
      updatedAt: now,
    }
    return this.upsertRegistryEntry(rec)
  }

  installStExtensionFromLocalPath(rawLocalPath: string): StExtensionPublicView {
    const expanded = expandTilde(String(rawLocalPath || '').trim())
    if (!expanded) throw new Error('请输入本地扩展目录路径')
    const absPath = path.resolve(expanded)
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
      throw new Error(`本地目录不存在：${absPath}`)
    }

    const parsed = readManifestFromDir(absPath)
    if (!parsed.hasJs && !parsed.hasCss) {
      throw new Error('该目录未找到 manifest.json 指向的 JS/CSS 或 index.js')
    }

    const dirBase = path.basename(absPath)
    const id = sanitizeId(dirBase.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')) || `local_${Date.now()}`
    const now = Date.now()
    const rec: InstalledStExtensionRecord = {
      id,
      displayName: parsed.manifest.display_name || dirBase,
      sourceType: 'local',
      sourceRef: absPath,
      rootPath: absPath,
      enabled: true,
      manifest: parsed.manifest,
      hasJs: parsed.hasJs,
      hasCss: parsed.hasCss,
      jsEntry: parsed.jsEntry,
      cssEntry: parsed.cssEntry,
      installedAt: now,
      updatedAt: now,
    }
    return this.upsertRegistryEntry(rec)
  }

  setStExtensionEnabled(id: string, enabled: boolean): StExtensionPublicView {
    const list = this.loadExtensionsRegistry()
    const idx = list.findIndex((e) => e.id === id)
    if (idx < 0) throw new Error(`未找到已安装扩展：${id}`)
    const next: InstalledStExtensionRecord = {
      ...list[idx]!,
      enabled: Boolean(enabled),
      updatedAt: Date.now(),
    }
    list[idx] = next
    this.saveExtensionsRegistry(list)
    return this.toPublicView(next)
  }

  uninstallStExtension(id: string): boolean {
    const list = this.loadExtensionsRegistry()
    const rec = list.find((e) => e.id === id)
    if (!rec) return false
    const filtered = list.filter((e) => e.id !== id)
    this.saveExtensionsRegistry(filtered)

    // Only delete managed directories inside `<rootDir>/st-extensions/`; never delete external `local` folders.
    if (rec.sourceType !== 'local' && isPathInside(rec.rootPath, this.extensionsDir)) {
      try {
        if (fs.existsSync(rec.rootPath)) {
          fs.rmSync(rec.rootPath, { recursive: true, force: true })
        }
      } catch {
        // ignore fs cleanup error
      }
    }
    return true
  }

  /**
   * Safely resolve a static file inside an installed extension's root directory.
   */
  resolveExtensionFile(extId: string, rawRelPath: string): string | null {
    const rec = this.getStExtensionRecord(extId)
    if (!rec) return null
    const cleaned = String(rawRelPath || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
    if (!cleaned || cleaned.includes('\0') || cleaned.split('/').some((seg) => seg === '..')) {
      return null
    }
    const candidate = path.resolve(rec.rootPath, cleaned)
    if (!isPathInside(candidate, rec.rootPath)) return null
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null
    return candidate
  }
}
