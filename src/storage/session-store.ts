/**
 * Layer 2 — Per-Session Isolated Persistence (`<dshHome>/tavern-v3/sessions/<safeSid>/*`).
 *
 * Manages:
 *  - `binding.json`:   strict default `enabled: false` (zero injection for coding sessions!)
 *  - `variables.json`: durable unified MVU/ERA/initvar/JSONPatch state + capped snapshots
 *  - `memory.json`:    sanitized per-session manual/summary memory items
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  GalleryImageRecord,
  MemoryItem,
  SessionBinding,
  SessionMemory,
  SessionVariables,
  VariableDiff,
  VariableSnapshot,
} from '../core/index'
import {
  applyMessageVariables,
  deepClone,
  mergeVariableState,
  sanitizeModelOutput,
} from '../core/index'
import { ensureDir, readJsonSafe, sanitizeId, writeJsonAtomic, type TavernPaths } from './paths'

const MAX_SNAPSHOTS = 100
const MAX_GALLERY_IMAGES = 120
const SAFE_IMAGE_FILE_RE = /^[A-Za-z0-9._-]+\.(?:png|jpg|jpeg|webp|mp4|webm)$/i

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function normalizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const id = String(item ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function normalizeAuthorNotePosition(raw: unknown): SessionBinding['authorNotePosition'] {
  return raw === 'in-chat' || raw === 'before-prompt' ? raw : 'post-history'
}

function normalizeAuthorNoteDepth(raw: unknown): number {
  const num = Number(raw)
  if (!Number.isFinite(num)) return 2
  return Math.min(Math.max(Math.round(num), 0), 20)
}

function normalizeAuthorNoteRole(raw: unknown): SessionBinding['authorNoteRole'] {
  return raw === 'user' || raw === 'assistant' ? raw : 'system'
}

function defaultBinding(sessionId: string, defaults?: Partial<SessionBinding>): SessionBinding {
  return {
    sessionId,
    enabled: defaults?.enabled === true,
    cardId: defaults?.cardId ?? null,
    writingPresetId: defaults?.writingPresetId ?? null,
    disabledWritingModuleIds: normalizeIdList(defaults?.disabledWritingModuleIds),
    personaId: defaults?.personaId ?? null,
    worldbookIds: normalizeIdList(defaults?.worldbookIds),
    worldbookSelectionExplicit: defaults?.worldbookSelectionExplicit === true,
    disabledWorldbookEntryIds: normalizeIdList(defaults?.disabledWorldbookEntryIds),
    worldbookMode:
      defaults?.worldbookMode === 'keyword' || defaults?.worldbookMode === 'full'
        ? defaults.worldbookMode
        : 'inherit',
    greetingIndex:
      typeof defaults?.greetingIndex === 'number' && Number.isFinite(defaults.greetingIndex)
        ? Math.max(0, Math.floor(defaults.greetingIndex))
        : 0,
    authorNote: typeof defaults?.authorNote === 'string' ? defaults.authorNote : '',
    authorNoteEnabled: defaults?.authorNoteEnabled !== false,
    authorNotePosition: normalizeAuthorNotePosition(defaults?.authorNotePosition),
    authorNoteDepth: normalizeAuthorNoteDepth(defaults?.authorNoteDepth),
    authorNoteRole: normalizeAuthorNoteRole(defaults?.authorNoteRole),
    updatedAt: defaults?.updatedAt ?? 0,
  }
}

function normalizeBinding(sessionId: string, raw: unknown): SessionBinding {
  if (!isPlainObject(raw)) return defaultBinding(sessionId)
  const modeRaw = raw.worldbookMode
  const worldbookMode: SessionBinding['worldbookMode'] =
    modeRaw === 'keyword' || modeRaw === 'full' ? modeRaw : 'inherit'
  const greetingNum = Number(raw.greetingIndex)

  return {
    sessionId,
    enabled: raw.enabled === true,
    cardId: typeof raw.cardId === 'string' && raw.cardId ? raw.cardId : null,
    writingPresetId:
      typeof raw.writingPresetId === 'string' && raw.writingPresetId ? raw.writingPresetId : null,
    disabledWritingModuleIds: normalizeIdList(raw.disabledWritingModuleIds),
    personaId: typeof raw.personaId === 'string' && raw.personaId ? raw.personaId : null,
    worldbookIds: normalizeIdList(raw.worldbookIds),
    worldbookSelectionExplicit: raw.worldbookSelectionExplicit === true,
    disabledWorldbookEntryIds: normalizeIdList(raw.disabledWorldbookEntryIds),
    worldbookMode,
    greetingIndex: Number.isFinite(greetingNum) && greetingNum >= 0 ? Math.floor(greetingNum) : 0,
    authorNote: typeof raw.authorNote === 'string' ? raw.authorNote : '',
    authorNoteEnabled: raw.authorNoteEnabled !== false,
    authorNotePosition: normalizeAuthorNotePosition(raw.authorNotePosition),
    authorNoteDepth: normalizeAuthorNoteDepth(raw.authorNoteDepth),
    authorNoteRole: normalizeAuthorNoteRole(raw.authorNoteRole),
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  }
}

function defaultVariables(sessionId: string): SessionVariables {
  return {
    sessionId,
    state: {},
    lastDiffs: [],
    snapshots: [],
    revision: 0,
    updatedAt: 0,
  }
}

function normalizeVariables(sessionId: string, raw: unknown): SessionVariables {
  if (!isPlainObject(raw)) return defaultVariables(sessionId)
  return {
    sessionId,
    state: isPlainObject(raw.state) ? raw.state : {},
    lastDiffs: Array.isArray(raw.lastDiffs) ? (raw.lastDiffs as VariableDiff[]) : [],
    snapshots: Array.isArray(raw.snapshots)
      ? (raw.snapshots as VariableSnapshot[]).slice(-MAX_SNAPSHOTS)
      : [],
    revision: typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? raw.revision : 0,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  }
}

function computeReplaceDiffs(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): VariableDiff[] {
  const diffs: VariableDiff[] = []
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of keys) {
    const inBefore = key in before
    const inAfter = key in after
    if (!inBefore && inAfter) {
      diffs.push({ path: key, op: 'add', before: undefined, after: deepClone(after[key]) })
    } else if (inBefore && !inAfter) {
      diffs.push({ path: key, op: 'remove', before: deepClone(before[key]), after: undefined })
    } else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      diffs.push({
        path: key,
        op: 'replace',
        before: deepClone(before[key]),
        after: deepClone(after[key]),
      })
    }
  }
  return diffs
}

export class SessionStore {
  private readonly paths: TavernPaths
  private readonly listeners = new Set<(sessionId: string) => void>()

  constructor(paths: TavernPaths) {
    this.paths = paths
  }

  /** Subscribe to session mutations (binding, variables, memory). Returns unsubscribe. */
  public onChange(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notifyChange(sid: string): void {
    if (this.listeners.size === 0) return
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(sid)
      } catch {
        // Ignore subscriber errors so storage writes never fail
      }
    }
  }

  private sessionDir(sid: string): string {
    return path.join(this.paths.sessionsDir, sanitizeId(sid))
  }

  private bindingFile(sid: string): string {
    return path.join(this.sessionDir(sid), 'binding.json')
  }

  private variablesFile(sid: string): string {
    return path.join(this.sessionDir(sid), 'variables.json')
  }

  private memoryFile(sid: string): string {
    return path.join(this.sessionDir(sid), 'memory.json')
  }

  // ── Session Binding ────────────────────────────────────────────────────────

  hasBinding(sid: string): boolean {
    try {
      return fs.existsSync(this.bindingFile(sid))
    } catch {
      return false
    }
  }

  listBoundSessionIds(): string[] {
    try {
      if (!fs.existsSync(this.paths.sessionsDir)) return []
      const entries = fs.readdirSync(this.paths.sessionsDir, { withFileTypes: true })
      const out: string[] = []
      const seen = new Set<string>()
      for (const ent of entries) {
        if (!ent.isDirectory()) continue
        const bFile = path.join(this.paths.sessionsDir, ent.name, 'binding.json')
        if (!fs.existsSync(bFile)) continue
        const raw = readJsonSafe<unknown>(bFile, null)
        const sid =
          isPlainObject(raw) && typeof raw.sessionId === 'string' && raw.sessionId.trim()
            ? raw.sessionId.trim()
            : ent.name
        if (sid && !seen.has(sid)) {
          seen.add(sid)
          out.push(sid)
        }
      }
      return out
    } catch {
      return []
    }
  }

  hasVariables(sid: string): boolean {
    try {
      return fs.existsSync(this.variablesFile(sid))
    } catch {
      return false
    }
  }

  hasMemory(sid: string): boolean {
    try {
      return fs.existsSync(this.memoryFile(sid))
    } catch {
      return false
    }
  }

  cloneMemoryFrom(targetSid: string, sourceSid: string): SessionMemory | null {
    if (!targetSid || !sourceSid || targetSid === sourceSid) return null
    if (this.hasMemory(targetSid) || !this.hasMemory(sourceSid)) return null
    const src = this.getMemory(sourceSid)
    if (src.items.length === 0 && src.lastSummarizedFloor === 0) return null
    const cloned: SessionMemory = {
      sessionId: targetSid,
      items: src.items.map((item) => ({ ...item })),
      lastSummarizedFloor: src.lastSummarizedFloor,
      updatedAt: Date.now(),
    }
    writeJsonAtomic(this.memoryFile(targetSid), cloned)
    this.notifyChange(targetSid)
    return cloned
  }

  getBinding(sid: string, defaults?: Partial<SessionBinding>): SessionBinding {
    const file = this.bindingFile(sid)
    if (!fs.existsSync(file)) {
      return defaultBinding(sid, { ...defaults, enabled: defaults?.enabled ?? false })
    }
    const raw = readJsonSafe<unknown>(file, null)
    return normalizeBinding(sid, raw)
  }

  saveBinding(sid: string, patch: Partial<SessionBinding>): SessionBinding {
    const current = this.getBinding(sid)
    const cleanPatch: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) cleanPatch[key] = value
    }
    const merged: SessionBinding = normalizeBinding(sid, {
      ...current,
      ...cleanPatch,
      sessionId: sid,
      updatedAt: Date.now(),
    })
    writeJsonAtomic(this.bindingFile(sid), merged)
    this.notifyChange(sid)
    return merged
  }

  // ── Session Variables ──────────────────────────────────────────────────────

  private persistVariables(sid: string, vars: SessionVariables): SessionVariables {
    if (vars.snapshots.length > MAX_SNAPSHOTS) {
      vars.snapshots = vars.snapshots.slice(-MAX_SNAPSHOTS)
    }
    writeJsonAtomic(this.variablesFile(sid), vars)
    this.notifyChange(sid)
    return vars
  }

  private appendSnapshot(
    vars: SessionVariables,
    floor: number,
    source: VariableSnapshot['source'],
    diffs: VariableDiff[],
  ): void {
    const now = Date.now()
    vars.revision += 1
    vars.lastDiffs = diffs
    vars.updatedAt = now
    vars.snapshots.push({
      id: makeId('snap'),
      floor,
      timestamp: now,
      source,
      diffs,
      state: deepClone(vars.state),
    })
    if (vars.snapshots.length > MAX_SNAPSHOTS) {
      vars.snapshots = vars.snapshots.slice(-MAX_SNAPSHOTS)
    }
  }

  /**
   * Load durable `variables.json` if present; if missing or empty, seed from `cardInitvar`
   * and replay `sessionMessages` via `applyMessageVariables` so state survives DSH restarts.
   */
  getVariables(
    sid: string,
    cardInitvar?: Record<string, unknown> | null,
    sessionMessages?: Array<{ role: 'user' | 'assistant'; text: string; floor: number }>,
  ): SessionVariables {
    const file = this.variablesFile(sid)
    const exists = fs.existsSync(file)
    const loaded = exists
      ? normalizeVariables(sid, readJsonSafe<unknown>(file, null))
      : defaultVariables(sid)

    const needsSeed =
      !exists || (loaded.revision === 0 && Object.keys(loaded.state).length === 0)

    if (!needsSeed) {
      return loaded
    }

    let dirty = false
    if (cardInitvar && isPlainObject(cardInitvar) && Object.keys(cardInitvar).length > 0) {
      loaded.state = deepClone(cardInitvar)
      const diffs = computeReplaceDiffs({}, loaded.state)
      this.appendSnapshot(loaded, 0, 'initvar', diffs)
      dirty = true
    }

    if (Array.isArray(sessionMessages) && sessionMessages.length > 0) {
      for (const msg of sessionMessages) {
        if (!msg || typeof msg.text !== 'string' || !msg.text.trim()) continue
        const res = applyMessageVariables(loaded.state, msg.text)
        if (res.changed) {
          loaded.state = res.state
          this.appendSnapshot(loaded, msg.floor || 0, 'message', res.diffs)
          dirty = true
        }
      }
    }

    if (dirty) {
      return this.persistVariables(sid, loaded)
    }
    return loaded
  }

  applyMessage(
    sid: string,
    text: string,
    floor = 0,
    source: VariableSnapshot['source'] = 'message',
  ): SessionVariables {
    const current = this.getVariables(sid)
    const res = applyMessageVariables(current.state, text)
    if (!res.changed) return current
    current.state = res.state
    this.appendSnapshot(current, floor, source, res.diffs)
    return this.persistVariables(sid, current)
  }

  mergePatch(
    sid: string,
    patch: Record<string, unknown>,
    source: VariableSnapshot['source'] = 'manual',
    floor = 0,
  ): SessionVariables {
    const current = this.getVariables(sid)
    const res = mergeVariableState(current.state, patch)
    if (!res.changed) return current
    current.state = res.state
    this.appendSnapshot(current, floor, source, res.diffs)
    return this.persistVariables(sid, current)
  }

  replaceState(
    sid: string,
    state: Record<string, unknown>,
    source: VariableSnapshot['source'] = 'manual',
    floor = 0,
  ): SessionVariables {
    const current = this.getVariables(sid)
    const nextState = isPlainObject(state) ? deepClone(state) : {}
    const diffs = computeReplaceDiffs(current.state, nextState)
    current.state = nextState
    this.appendSnapshot(current, floor, source, diffs)
    return this.persistVariables(sid, current)
  }

  resetToInitvar(sid: string, initvar: Record<string, unknown> | null): SessionVariables {
    const current = this.getVariables(sid)
    const nextState = isPlainObject(initvar) ? deepClone(initvar) : {}
    const diffs = computeReplaceDiffs(current.state, nextState)
    current.state = nextState
    this.appendSnapshot(current, 0, 'initvar', diffs)
    return this.persistVariables(sid, current)
  }

  /**
   * Non-destructive checkpoint rollback: restores variable state to the specified historical
   * snapshot and appends a new `rollback` snapshot so even a rollback can be undone.
   */
  rollbackToSnapshot(sid: string, snapshotId: string): SessionVariables {
    const cleanId = String(snapshotId || '').trim()
    if (!cleanId) {
      throw new Error('缺少目标快照 ID')
    }
    const current = this.getVariables(sid)
    const target = current.snapshots.find((s) => s.id === cleanId)
    if (!target) {
      throw new Error(`未找到变量快照：${cleanId}`)
    }
    const nextState = isPlainObject(target.state) ? deepClone(target.state) : {}
    const diffs = computeReplaceDiffs(current.state, nextState)
    current.state = nextState
    this.appendSnapshot(current, target.floor, 'rollback', diffs)
    return this.persistVariables(sid, current)
  }

  // ── Session Memory ─────────────────────────────────────────────────────────

  getMemory(sid: string): SessionMemory {
    const file = this.memoryFile(sid)
    if (!fs.existsSync(file)) {
      return { sessionId: sid, items: [], lastSummarizedFloor: 0, updatedAt: 0 }
    }
    const raw = readJsonSafe<unknown>(file, null)
    if (!isPlainObject(raw)) {
      return { sessionId: sid, items: [], lastSummarizedFloor: 0, updatedAt: 0 }
    }
    const items: MemoryItem[] = Array.isArray(raw.items)
      ? raw.items
          .filter((item): item is Record<string, unknown> => isPlainObject(item))
          .map((item) => ({
            id: typeof item.id === 'string' && item.id ? item.id : makeId('mem'),
            content: sanitizeModelOutput(String(item.content || ''), 8000),
            source: (item.source === 'summary' ? 'summary' : 'manual') as MemoryItem['source'],
            createdAt:
              typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
                ? item.createdAt
                : Date.now(),
          }))
          .filter((item) => item.content.length > 0)
      : []

    return {
      sessionId: sid,
      items,
      lastSummarizedFloor:
        typeof raw.lastSummarizedFloor === 'number' && Number.isFinite(raw.lastSummarizedFloor)
          ? raw.lastSummarizedFloor
          : 0,
      updatedAt:
        typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    }
  }

  addMemoryItem(
    sid: string,
    content: string,
    source: MemoryItem['source'] = 'manual',
    lastSummarizedFloor?: number,
  ): { item: MemoryItem; memory: SessionMemory } {
    const cleaned = sanitizeModelOutput(content, 8000)
    if (!cleaned) {
      throw new Error('记忆内容不能为空')
    }
    const memory = this.getMemory(sid)
    const item: MemoryItem = {
      id: makeId('mem'),
      content: cleaned,
      source: source === 'summary' ? 'summary' : 'manual',
      createdAt: Date.now(),
    }
    memory.items.push(item)
    if (
      typeof lastSummarizedFloor === 'number' &&
      Number.isFinite(lastSummarizedFloor) &&
      lastSummarizedFloor > memory.lastSummarizedFloor
    ) {
      memory.lastSummarizedFloor = Math.floor(lastSummarizedFloor)
    }
    memory.updatedAt = Date.now()
    writeJsonAtomic(this.memoryFile(sid), memory)
    this.notifyChange(sid)
    return { item, memory }
  }

  updateMemory(
    sid: string,
    items: MemoryItem[],
    lastSummarizedFloor?: number,
  ): SessionMemory {
    const current = this.getMemory(sid)
    const sanitizedItems: MemoryItem[] = (Array.isArray(items) ? items : [])
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : makeId('mem'),
        content: sanitizeModelOutput(String(item.content || ''), 8000),
        source: (item.source === 'summary' ? 'summary' : 'manual') as MemoryItem['source'],
        createdAt:
          typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
            ? item.createdAt
            : Date.now(),
      }))
      .filter((item) => item.content.length > 0)

    const next: SessionMemory = {
      sessionId: sid,
      items: sanitizedItems,
      lastSummarizedFloor:
        typeof lastSummarizedFloor === 'number' && Number.isFinite(lastSummarizedFloor)
          ? Math.max(0, Math.floor(lastSummarizedFloor))
          : current.lastSummarizedFloor,
      updatedAt: Date.now(),
    }
    writeJsonAtomic(this.memoryFile(sid), next)
    this.notifyChange(sid)
    return next
  }

  deleteMemoryItem(sid: string, id: string): { deleted: boolean; memory: SessionMemory } {
    const memory = this.getMemory(sid)
    const nextItems = memory.items.filter((item) => item.id !== id)
    if (nextItems.length === memory.items.length) {
      return { deleted: false, memory }
    }
    memory.items = nextItems
    memory.updatedAt = Date.now()
    writeJsonAtomic(this.memoryFile(sid), memory)
    this.notifyChange(sid)
    return { deleted: true, memory }
  }

  // ── Session Illustration Gallery (ComfyUI) ─────────────────────────────────

  private galleryRootDir(sid: string): string {
    if (sid === '__test__') {
      return path.join(this.paths.rootDir, 'comfyui-test')
    }
    return this.sessionDir(sid)
  }

  private galleryMetaFile(sid: string): string {
    return path.join(this.galleryRootDir(sid), 'gallery.json')
  }

  private galleryImagesDir(sid: string): string {
    return path.join(this.galleryRootDir(sid), 'images')
  }

  listGallery(sid: string): GalleryImageRecord[] {
    const raw = readJsonSafe<unknown>(this.galleryMetaFile(sid), [])
    if (!Array.isArray(raw)) return []
    return raw
      .filter((item): item is GalleryImageRecord => Boolean(item && typeof item === 'object'))
      .filter((item) => typeof item.id === 'string' && typeof item.fileName === 'string')
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  }

  getGalleryImage(sid: string, imageId: string): GalleryImageRecord | null {
    const safeSid = sid === '__test__' ? '__test__' : sanitizeId(sid)
    return this.listGallery(safeSid).find((item) => item.id === imageId) ?? null
  }

  saveGalleryImage(
    sid: string,
    meta: {
      prompt: string
      negativePrompt: string
      seed: number
      width: number
      height: number
      mediaKind?: 'image' | 'video'
      workflowMode?: string
      sourceImageId?: string
      durationSec?: number
      messageSig?: string
      messageSnippet?: string
    },
    imageBytes: Buffer,
    ext: 'png' | 'jpg' | 'webp' | 'mp4' | 'webm' = 'png',
  ): GalleryImageRecord {
    const safeSid = sid === '__test__' ? '__test__' : sanitizeId(sid)
    const isVideo = meta.mediaKind === 'video' || ext === 'mp4' || ext === 'webm'
    const id = makeId(isVideo ? 'vid' : 'img')
    const fileName = `${id}.${ext}`
    const imagesDir = this.galleryImagesDir(safeSid)
    ensureDir(imagesDir)
    const targetPath = path.join(imagesDir, fileName)
    fs.writeFileSync(targetPath, imageBytes)

    const record: GalleryImageRecord = {
      id,
      sessionId: safeSid,
      fileName,
      url: `/api/tavern/comfyui/images/${encodeURIComponent(safeSid)}/${encodeURIComponent(fileName)}`,
      mediaKind: isVideo ? 'video' : 'image',
      ...(meta.workflowMode ? { workflowMode: meta.workflowMode } : {}),
      ...(meta.sourceImageId ? { sourceImageId: meta.sourceImageId } : {}),
      ...(typeof meta.durationSec === 'number' && Number.isFinite(meta.durationSec)
        ? { durationSec: meta.durationSec }
        : {}),
      prompt: meta.prompt,
      negativePrompt: meta.negativePrompt,
      seed: meta.seed,
      width: meta.width,
      height: meta.height,
      ...(meta.messageSig ? { messageSig: meta.messageSig } : {}),
      ...(meta.messageSnippet ? { messageSnippet: meta.messageSnippet } : {}),
      createdAt: Date.now(),
    }

    const existing = this.listGallery(safeSid)
    const next = [record, ...existing]
    if (next.length > MAX_GALLERY_IMAGES) {
      const evicted = next.splice(MAX_GALLERY_IMAGES)
      for (const old of evicted) {
        try {
          const oldPath = this.resolveGalleryImagePath(safeSid, old.fileName)
          if (oldPath && fs.existsSync(oldPath)) fs.unlinkSync(oldPath)
        } catch {
          // ignore cleanup failure
        }
      }
    }
    writeJsonAtomic(this.galleryMetaFile(safeSid), next)
    if (safeSid !== '__test__') {
      this.notifyChange(safeSid)
    }
    return record
  }

  resolveGalleryImagePath(sid: string, fileName: string): string | null {
    const safeSid = sid === '__test__' ? '__test__' : sanitizeId(sid)
    const cleanFile = String(fileName || '').trim()
    if (!SAFE_IMAGE_FILE_RE.test(cleanFile) || cleanFile.includes('..')) {
      return null
    }
    const baseDir = path.resolve(this.galleryImagesDir(safeSid))
    const resolved = path.resolve(baseDir, cleanFile)
    const normBase = process.platform === 'win32' ? baseDir.toLowerCase() : baseDir
    const normRes = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    if (!normRes.startsWith(normBase + path.sep)) {
      return null
    }
    return resolved
  }

  deleteGalleryImage(sid: string, imageId: string): { deleted: boolean; images: GalleryImageRecord[] } {
    const safeSid = sid === '__test__' ? '__test__' : sanitizeId(sid)
    const existing = this.listGallery(safeSid)
    const target = existing.find((item) => item.id === imageId)
    if (!target) return { deleted: false, images: existing }
    const next = existing.filter((item) => item.id !== imageId)
    writeJsonAtomic(this.galleryMetaFile(safeSid), next)
    try {
      const p = this.resolveGalleryImagePath(safeSid, target.fileName)
      if (p && fs.existsSync(p)) fs.unlinkSync(p)
    } catch {
      // ignore unlink failure
    }
    if (safeSid !== '__test__') {
      this.notifyChange(safeSid)
    }
    return { deleted: true, images: next }
  }
}
