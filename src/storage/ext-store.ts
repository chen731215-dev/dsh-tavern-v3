/**
 * Layer 2 — Atomic Extension State & Prompt Injection Store.
 *
 * Persists:
 *  - Global extension settings under `<rootDir>/ext-settings/<namespace>.json`
 *  - Per-session extension prompt injections & namespaced KV data under
 *    `<sessionsDir>/<safeSessionId>/ext-state.json`
 *
 * Strictly isolated from DSH session logs (never reads/writes DSH session files).
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  MAX_PROMPT_INJECTIONS_PER_SESSION,
  decayPromptInjections,
  isValidExtKey,
  isValidExtNamespace,
  normalizePromptInjection,
  sortPromptInjections,
  type ExtPromptInjectionUpsertRequest,
  type ExtTableRecord,
  type ExtTableRow,
  type ExtTableSummary,
  type PromptInjectionEntry,
  type SessionExtStateFile,
} from '../core/index'
import {
  ensureDir,
  readJsonSafe,
  sanitizeId,
  writeJsonAtomic,
  type TavernPaths,
} from './paths'

const MAX_EXT_DATA_BYTES = 512 * 1024

function assertNamespace(namespace: string): string {
  const cleaned = String(namespace || '').trim()
  if (!isValidExtNamespace(cleaned)) {
    throw new Error(`非法的扩展命名空间：${cleaned || '(空)'}`)
  }
  return cleaned
}

function assertDataSize(value: unknown): void {
  const bytes = Buffer.byteLength(JSON.stringify(value ?? null), 'utf8')
  if (bytes > MAX_EXT_DATA_BYTES) {
    throw new Error(`扩展存储数据超出单命名空间上限（${Math.round(MAX_EXT_DATA_BYTES / 1024)} KB）`)
  }
}

export class ExtStore {
  private readonly paths: TavernPaths
  private readonly extSettingsDir: string

  constructor(paths: TavernPaths) {
    this.paths = paths
    this.extSettingsDir = path.join(paths.rootDir, 'ext-settings')
    ensureDir(this.extSettingsDir)
  }

  private sessionExtPath(sessionId: string): string {
    const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId))
    ensureDir(dir)
    return path.join(dir, 'ext-state.json')
  }

  private globalSettingsPath(namespace: string): string {
    const ns = assertNamespace(namespace)
    ensureDir(this.extSettingsDir)
    const target = path.resolve(this.extSettingsDir, `${ns}.json`)
    const root = path.resolve(this.extSettingsDir)
    if (!target.startsWith(root + path.sep)) {
      throw new Error('非法的扩展设置路径')
    }
    return target
  }

  private readSessionState(sessionId: string): SessionExtStateFile {
    const filePath = this.sessionExtPath(sessionId)
    const raw = readJsonSafe<Partial<SessionExtStateFile> | null>(filePath, null)
    if (!raw || typeof raw !== 'object') {
      return {
        version: 1,
        sessionId,
        injections: [],
        data: {},
        updatedAt: 0,
      }
    }
    const injections: PromptInjectionEntry[] = []
    if (Array.isArray(raw.injections)) {
      for (const item of raw.injections) {
        if (!item || typeof item !== 'object') continue
        try {
          injections.push(normalizePromptInjection(item as ExtPromptInjectionUpsertRequest, Number(item.updatedAt) || Date.now()))
        } catch {
          // Skip malformed legacy entries safely
        }
      }
    }
    const data =
      raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
        ? (raw.data as Record<string, unknown>)
        : {}
    return {
      version: 1,
      sessionId,
      injections: sortPromptInjections(injections),
      data,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    }
  }

  private writeSessionState(sessionId: string, state: SessionExtStateFile): SessionExtStateFile {
    const next: SessionExtStateFile = {
      version: 1,
      sessionId,
      injections: sortPromptInjections(state.injections).slice(0, MAX_PROMPT_INJECTIONS_PER_SESSION),
      data: state.data,
      updatedAt: Date.now(),
    }
    writeJsonAtomic(this.sessionExtPath(sessionId), next)
    return next
  }

  // ── Per-Session Dynamic Prompt Injections ────────────────────────────────

  listPromptInjections(sessionId: string): PromptInjectionEntry[] {
    if (!sessionId) return []
    const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId))
    const filePath = path.join(dir, 'ext-state.json')
    if (!fs.existsSync(filePath)) return []
    return this.readSessionState(sessionId).injections
  }

  upsertPromptInjection(
    sessionId: string,
    input: ExtPromptInjectionUpsertRequest,
  ): PromptInjectionEntry[] {
    const state = this.readSessionState(sessionId)
    const key = String(input.key || '').trim()
    if (!isValidExtKey(key)) {
      throw new Error(`非法的扩展提示词 key：${key || '(空)'}`)
    }
    // Empty text clears the injection (matching SillyTavern `setExtensionPrompt(key, '')` semantics)
    if (!String(input.text ?? '').trim()) {
      state.injections = state.injections.filter((e) => e.key !== key)
      return this.writeSessionState(sessionId, state).injections
    }

    const entry = normalizePromptInjection(input)
    const idx = state.injections.findIndex((e) => e.key === entry.key)
    if (idx >= 0) {
      state.injections[idx] = entry
    } else {
      if (state.injections.length >= MAX_PROMPT_INJECTIONS_PER_SESSION) {
        throw new Error(`单个会话最多支持 ${MAX_PROMPT_INJECTIONS_PER_SESSION} 条扩展提示词注入`)
      }
      state.injections.push(entry)
    }
    return this.writeSessionState(sessionId, state).injections
  }

  deletePromptInjection(sessionId: string, key: string): PromptInjectionEntry[] {
    const cleaned = String(key || '').trim()
    if (!isValidExtKey(cleaned)) {
      throw new Error(`非法的扩展提示词 key：${cleaned || '(空)'}`)
    }
    const state = this.readSessionState(sessionId)
    const next = state.injections.filter((e) => e.key !== cleaned)
    if (next.length === state.injections.length) return state.injections
    state.injections = next
    return this.writeSessionState(sessionId, state).injections
  }

  clearPromptInjections(sessionId: string, namespace?: string): PromptInjectionEntry[] {
    const state = this.readSessionState(sessionId)
    if (namespace) {
      const ns = assertNamespace(namespace)
      state.injections = state.injections.filter((e) => e.namespace !== ns)
    } else {
      state.injections = []
    }
    return this.writeSessionState(sessionId, state).injections
  }

  decaySessionPromptInjections(sessionId: string): {
    removedKeys: string[]
    remaining: PromptInjectionEntry[]
  } {
    const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId))
    const filePath = path.join(dir, 'ext-state.json')
    if (!fs.existsSync(filePath)) return { removedKeys: [], remaining: [] }
    const state = this.readSessionState(sessionId)
    if (state.injections.length === 0) return { removedKeys: [], remaining: [] }
    const res = decayPromptInjections(state.injections)
    if (!res.changed) return { removedKeys: [], remaining: state.injections }
    state.injections = res.entries
    const saved = this.writeSessionState(sessionId, state)
    return { removedKeys: res.removedKeys, remaining: saved.injections }
  }

  // ── Per-Session Extension KV Data ────────────────────────────────────────

  getSessionData(sessionId: string, namespace: string): unknown {
    const ns = assertNamespace(namespace)
    const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId))
    const filePath = path.join(dir, 'ext-state.json')
    if (!fs.existsSync(filePath)) return null
    const state = this.readSessionState(sessionId)
    return Object.prototype.hasOwnProperty.call(state.data, ns) ? state.data[ns] : null
  }

  setSessionData(sessionId: string, namespace: string, value: unknown): unknown {
    const ns = assertNamespace(namespace)
    assertDataSize(value)
    const state = this.readSessionState(sessionId)
    if (value === undefined) {
      delete state.data[ns]
    } else {
      state.data[ns] = value
    }
    this.writeSessionState(sessionId, state)
    return value ?? null
  }

  deleteSessionData(sessionId: string, namespace: string): void {
    const ns = assertNamespace(namespace)
    const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId))
    const filePath = path.join(dir, 'ext-state.json')
    if (!fs.existsSync(filePath)) return
    const state = this.readSessionState(sessionId)
    if (!Object.prototype.hasOwnProperty.call(state.data, ns)) return
    delete state.data[ns]
    this.writeSessionState(sessionId, state)
  }

  // ── Global Extension Settings ────────────────────────────────────────────

  listGlobalNamespaces(): string[] {
    if (!fs.existsSync(this.extSettingsDir)) return []
    try {
      return fs
        .readdirSync(this.extSettingsDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .filter((ns) => isValidExtNamespace(ns))
        .sort()
    } catch {
      return []
    }
  }

  getGlobalSettings(namespace: string): unknown {
    const filePath = this.globalSettingsPath(namespace)
    return readJsonSafe<unknown>(filePath, null)
  }

  setGlobalSettings(namespace: string, value: unknown): unknown {
    const filePath = this.globalSettingsPath(namespace)
    assertDataSize(value)
    writeJsonAtomic(filePath, value ?? null)
    return value ?? null
  }

  deleteGlobalSettings(namespace: string): void {
    const filePath = this.globalSettingsPath(namespace)
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
    } catch {
      // ignore
    }
  }

  // ── Per-Session Structured Tables (Row-Level CRUD) ───────────────────────

  private sessionTablesDir(sessionId: string): string {
    return path.join(this.paths.sessionsDir, sanitizeId(sessionId), 'ext-tables')
  }

  private tablePath(sessionId: string, tableId: string): string {
    const tid = assertNamespace(tableId)
    const dir = this.sessionTablesDir(sessionId)
    ensureDir(dir)
    const target = path.resolve(dir, `${tid}.json`)
    const root = path.resolve(dir)
    if (!target.startsWith(root + path.sep)) {
      throw new Error('非法的扩展数据表路径')
    }
    return target
  }

  listTables(sessionId: string): ExtTableSummary[] {
    const dir = this.sessionTablesDir(sessionId)
    if (!fs.existsSync(dir)) return []
    const out: ExtTableSummary[] = []
    try {
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.json')) continue
        const tableId = file.slice(0, -5)
        if (!isValidExtNamespace(tableId)) continue
        const rec = readJsonSafe<ExtTableRecord | null>(path.join(dir, file), null)
        if (!rec || typeof rec !== 'object') continue
        out.push({
          tableId,
          title: typeof rec.title === 'string' && rec.title.trim() ? rec.title : tableId,
          ...(Array.isArray(rec.columns) ? { columns: rec.columns } : {}),
          rowCount: Array.isArray(rec.rows) ? rec.rows.length : 0,
          revision: typeof rec.revision === 'number' ? rec.revision : 0,
          updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0,
        })
      }
    } catch {
      return []
    }
    return out.sort((a, b) => a.tableId.localeCompare(b.tableId))
  }

  getTable(sessionId: string, tableId: string): ExtTableRecord {
    const tid = assertNamespace(tableId)
    const filePath = path.join(this.sessionTablesDir(sessionId), `${tid}.json`)
    const raw = fs.existsSync(filePath) ? readJsonSafe<Partial<ExtTableRecord> | null>(filePath, null) : null
    if (!raw || typeof raw !== 'object') {
      return {
        tableId: tid,
        title: tid,
        rows: [],
        revision: 0,
        updatedAt: 0,
      }
    }
    return {
      tableId: tid,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : tid,
      ...(Array.isArray(raw.columns) ? { columns: raw.columns.map(String) } : {}),
      rows: Array.isArray(raw.rows) ? (raw.rows as ExtTableRow[]) : [],
      revision: typeof raw.revision === 'number' ? raw.revision : 0,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    }
  }

  private writeTable(sessionId: string, record: ExtTableRecord): ExtTableRecord {
    assertDataSize(record)
    const next: ExtTableRecord = {
      ...record,
      revision: (record.revision || 0) + 1,
      updatedAt: Date.now(),
    }
    writeJsonAtomic(this.tablePath(sessionId, record.tableId), next)
    return next
  }

  upsertTableMeta(
    sessionId: string,
    tableId: string,
    meta: { title?: string; columns?: string[] },
  ): ExtTableRecord {
    const table = this.getTable(sessionId, tableId)
    if (typeof meta.title === 'string' && meta.title.trim()) {
      table.title = meta.title.trim().slice(0, 120)
    }
    if (Array.isArray(meta.columns)) {
      table.columns = meta.columns.map((c) => String(c).trim()).filter(Boolean).slice(0, 64)
    }
    return this.writeTable(sessionId, table)
  }

  insertTableRow(
    sessionId: string,
    tableId: string,
    data: Record<string, unknown>,
    opts?: { rowId?: string; title?: string; columns?: string[] },
  ): { table: ExtTableRecord; row: ExtTableRow } {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('表格行数据必须是对象')
    }
    const table = this.getTable(sessionId, tableId)
    if (table.rows.length >= 2000) {
      throw new Error('单张扩展数据表最多存储 2000 行')
    }
    if (typeof opts?.title === 'string' && opts.title.trim()) {
      table.title = opts.title.trim().slice(0, 120)
    }
    if (Array.isArray(opts?.columns) && opts.columns.length > 0 && !table.columns) {
      table.columns = opts.columns.map((c) => String(c).trim()).filter(Boolean).slice(0, 64)
    }
    const now = Date.now()
    const customId = typeof opts?.rowId === 'string' ? opts.rowId.trim() : ''
    const rowId =
      customId && isValidExtNamespace(customId)
        ? customId
        : `row-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    const existingIdx = table.rows.findIndex((r) => r.rowId === rowId)
    const row: ExtTableRow = {
      rowId,
      data: { ...data },
      createdAt: existingIdx >= 0 ? table.rows[existingIdx]!.createdAt : now,
      updatedAt: now,
    }
    if (existingIdx >= 0) table.rows[existingIdx] = row
    else table.rows.push(row)
    const saved = this.writeTable(sessionId, table)
    return { table: saved, row }
  }

  updateTableRow(
    sessionId: string,
    tableId: string,
    rowId: string,
    patch: Record<string, unknown>,
    replace = false,
  ): { table: ExtTableRecord; row: ExtTableRow } {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('表格行更新数据必须是对象')
    }
    const rid = assertNamespace(rowId)
    const table = this.getTable(sessionId, tableId)
    const idx = table.rows.findIndex((r) => r.rowId === rid)
    if (idx < 0) {
      throw new Error(`未找到数据行：${rid}`)
    }
    const prev = table.rows[idx]!
    const row: ExtTableRow = {
      rowId: prev.rowId,
      data: replace ? { ...patch } : { ...prev.data, ...patch },
      createdAt: prev.createdAt,
      updatedAt: Date.now(),
    }
    table.rows[idx] = row
    const saved = this.writeTable(sessionId, table)
    return { table: saved, row }
  }

  deleteTableRow(
    sessionId: string,
    tableId: string,
    rowId: string,
  ): { table: ExtTableRecord; deleted: boolean } {
    const rid = assertNamespace(rowId)
    const table = this.getTable(sessionId, tableId)
    const next = table.rows.filter((r) => r.rowId !== rid)
    if (next.length === table.rows.length) {
      return { table, deleted: false }
    }
    table.rows = next
    const saved = this.writeTable(sessionId, table)
    return { table: saved, deleted: true }
  }

  deleteTable(sessionId: string, tableId: string): boolean {
    const filePath = this.tablePath(sessionId, tableId)
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath)
        return true
      }
    } catch {
      // ignore
    }
    return false
  }
}
