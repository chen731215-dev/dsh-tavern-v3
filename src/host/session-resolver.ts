/**
 * Layer 3 — Session normalization, effective binding resolution, and resource lookup.
 *
 * Guarantees:
 *  - Handles BOTH DSH 0.2.2-rc.5 `{ header, revision }` snapshots AND legacy flat headers (fixes #22)
 *  - Drops malformed session records lacking an `id`
 *  - Enforces strict isolation: ordinary coding sessions default to `enabled: false` (zero injection)
 *  - Supports automatic activation under `tavern` / legacy tavern DSH Agent Presets and subagent inheritance
 */

import fs from 'node:fs'
import type {
  CharacterCard,
  DshSessionSummary,
  PlayerPersona,
  RegexRule,
  SessionBinding,
  Worldbook,
  WritingPreset,
} from '../core/index'
import {
  extractTextBlocks,
  findSessionLogFile,
  getCtxService,
  readSessionAgentPresetId,
  readSessionForkProfile,
  readSessionTextMessages,
  type LibraryStore,
  type SessionForkProfile,
  type SessionStore,
  type SessionTextMessage,
  type TavernPaths,
} from '../storage/index'

export interface NormalizedSessionEntry {
  id: string
  title: string
  cwd?: string
  updatedAt?: number
  agentPresetId?: string | null
  parentSessionId?: string | null
}

export interface ResolvedSessionResources {
  card: CharacterCard | null
  writingPreset: WritingPreset | null
  persona: PlayerPersona | null
  worldbooks: Worldbook[]
  activeRegexRules: RegexRule[]
}

const BUILTIN_NON_TAVERN_PRESETS = new Set([
  'standard',
  'chat',
  'ptc',
  'minimal',
  'cordis',
  'default',
  'preset-standard',
  'preset-chat',
  'preset-ptc',
  'preset-minimal',
  'preset-cordis',
])

const SKIPPED_LIVE_USER_SOURCE_KINDS = new Set([
  'runtime-context',
  'time-context',
  'skill-catalog',
  'agent-instructions',
])

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function parseTimestamp(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string' && val.trim()) {
    const ms = Date.parse(val)
    if (Number.isFinite(ms)) return ms
  }
  return undefined
}

/**
 * Normalize DSH session listings across DSH versions:
 *  - DSH 0.2.2-rc.5 `{ header: { id, title, cwd, updatedAt, ... }, revision }` snapshots
 *  - Legacy flat `{ id, title, cwd, updatedAt, ... }` header objects
 * Drops any malformed item without a non-empty string `id`.
 */
export function normalizeSessionEntries(rawList: unknown): NormalizedSessionEntry[] {
  let items: unknown[] = []
  if (Array.isArray(rawList)) {
    items = rawList
  } else if (isPlainObject(rawList)) {
    for (const key of ['items', 'sessions', 'list', 'rows']) {
      if (Array.isArray(rawList[key])) {
        items = rawList[key] as unknown[]
        break
      }
    }
  }

  const out: NormalizedSessionEntry[] = []
  const seen = new Set<string>()

  for (const raw of items) {
    if (!isPlainObject(raw)) continue
    const header = isPlainObject(raw.header) ? raw.header : raw
    const idRaw = header.id ?? raw.id ?? header.sessionId ?? raw.sessionId
    if (typeof idRaw !== 'string' || !idRaw.trim()) continue

    const id = idRaw.trim()
    if (seen.has(id)) continue
    seen.add(id)

    const titleRaw = header.title ?? raw.title ?? header.name ?? raw.name
    const title = typeof titleRaw === 'string' && titleRaw.trim() ? titleRaw.trim() : id

    const cwdRaw = header.cwd ?? raw.cwd
    const cwd = typeof cwdRaw === 'string' && cwdRaw.trim() ? cwdRaw.trim() : undefined

    const updatedAt =
      parseTimestamp(raw.updatedAt) ??
      parseTimestamp(header.updatedAt) ??
      parseTimestamp(header.createdAt) ??
      parseTimestamp(raw.createdAt)

    const presetRaw =
      header.agentPreset ??
      header.agentPresetId ??
      header.presetId ??
      raw.agentPreset ??
      raw.presetId
    const agentPresetId =
      typeof presetRaw === 'string' && presetRaw.trim() ? presetRaw.trim() : null

    const parentRaw =
      header.parentSessionId ??
      header.parentId ??
      raw.parentSessionId ??
      raw.parentId
    const parentSessionId =
      typeof parentRaw === 'string' && parentRaw.trim() ? parentRaw.trim() : null

    out.push({ id, title, cwd, updatedAt, agentPresetId, parentSessionId })
  }

  return out
}

/** Check whether a DSH Agent Preset ID identifies a Tavern mode preset. */
export function isTavernAgentPresetId(presetId: string | null | undefined): boolean {
  if (!presetId || typeof presetId !== 'string') return false
  const id = presetId.trim().toLowerCase()
  if (!id || BUILTIN_NON_TAVERN_PRESETS.has(id)) return false
  return (
    id === 'tavern' ||
    id === 'tavern-lite' ||
    id === 'preset-tavern' ||
    id.startsWith('tavern-') ||
    id.startsWith('tavern_')
  )
}

/**
 * Inspect live DSH services (`agentPresets`, `sessionProjections`, `sessions`) and
 * optionally fall back to the read-only session log to detect the session's active DSH Agent Preset ID.
 */
export function detectSessionAgentPreset(
  ctx: unknown,
  paths: TavernPaths,
  sessionId: string,
  opts: { allowDiskFallback?: boolean } = {},
): string | null {
  if (!sessionId) return null

  // Resolve live Session object first when `ctx.sessions.get` is available
  let liveSession: unknown = undefined
  let hasSessionsGet = false
  try {
    const sessions = getCtxService<Record<string, unknown>>(ctx, 'sessions')
    if (sessions && typeof sessions.get === 'function') {
      hasSessionsGet = true
      liveSession = (sessions.get as (sid: string) => unknown)(sessionId)
    }
  } catch {
    // ignore optional service errors
  }

  // 1. ctx.agentPresets?.presetForSession
  try {
    const agentPresets = getCtxService<Record<string, unknown>>(ctx, 'agentPresets')
    if (agentPresets && typeof agentPresets.presetForSession === 'function') {
      const target = hasSessionsGet ? liveSession : sessionId
      if (target !== undefined && target !== null) {
        const res = (agentPresets.presetForSession as (arg: unknown) => unknown)(target)
        if (typeof res === 'string' && res.trim()) return res.trim()
        if (isPlainObject(res) && typeof res.id === 'string' && res.id.trim()) return res.id.trim()
      }
    }
  } catch {
    // ignore optional service errors
  }

  // 2. Native projection (`sessionProjections.stateOf(sessions.get(sid), 'agentPreset')`)
  try {
    const projections = getCtxService<Record<string, unknown>>(ctx, 'sessionProjections')
    if (liveSession && projections && typeof projections.stateOf === 'function') {
      const val = (projections.stateOf as (s: unknown, key: string) => unknown)(
        liveSession,
        'agentPreset',
      )
      if (typeof val === 'string' && val.trim()) return val.trim()
    }
    if (isPlainObject(liveSession) && isPlainObject(liveSession.header)) {
      const hPreset =
        liveSession.header.agentPreset ??
        liveSession.header.agentPresetId ??
        liveSession.header.presetId
      if (typeof hPreset === 'string' && hPreset.trim()) return hPreset.trim()
    }
  } catch {
    // ignore optional service errors
  }

  // 3. Read-only DSH session log fallback (skipped when caller requests zero-disk mode, e.g. listSessions)
  if (opts.allowDiskFallback === false) {
    return null
  }
  try {
    return readSessionAgentPresetId(paths.sessionsRoot, sessionId)
  } catch {
    return null
  }
}

const forkProfileCache = new Map<string, { mtimeMs: number; profile: SessionForkProfile | null }>()

function getLiveSessionObject(ctx: unknown, sessionId: string): Record<string, unknown> | null {
  if (!sessionId) return null
  try {
    const sessions = getCtxService<Record<string, unknown>>(ctx, 'sessions')
    if (sessions && typeof sessions.get === 'function') {
      const live = (sessions.get as (sid: string) => unknown)(sessionId)
      if (isPlainObject(live)) return live
    }
  } catch {
    // ignore optional service errors
  }
  return null
}

function getCachedCandidateForkProfile(
  ctx: unknown,
  paths: TavernPaths,
  sessionId: string,
): SessionForkProfile | null {
  const live = getLiveSessionObject(ctx, sessionId)
  if (live) {
    const liveProfile = readSessionForkProfile(paths.sessionsRoot, sessionId, live)
    if (liveProfile) return liveProfile
  }

  const logFile = findSessionLogFile(paths.sessionsRoot, sessionId)
  if (!logFile) return null
  let mtimeMs = 0
  try {
    mtimeMs = fs.statSync(logFile).mtimeMs
  } catch {
    // ignore stat failure
  }

  const cacheKey = `${paths.sessionsRoot}:${sessionId}`
  const cached = forkProfileCache.get(cacheKey)
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.profile
  }

  const profile = readSessionForkProfile(paths.sessionsRoot, sessionId, null)
  if (forkProfileCache.size >= 200) {
    forkProfileCache.clear()
  }
  forkProfileCache.set(cacheKey, { mtimeMs, profile })
  return profile
}

function readLiveMessagesFromSession(sessionObj: Record<string, unknown> | null): SessionTextMessage[] {
  if (!sessionObj || typeof sessionObj.deriveMessages !== 'function') return []
  try {
    const derived = (sessionObj.deriveMessages as () => unknown)()
    if (!Array.isArray(derived) || derived.length === 0) return []
    const out: SessionTextMessage[] = []
    let floor = 0
    for (const item of derived) {
      if (!isPlainObject(item)) continue
      if (item.role !== 'user' && item.role !== 'assistant') continue
      if (item.role === 'user' && isPlainObject(item.source)) {
        const sk = typeof item.source.kind === 'string' ? item.source.kind : ''
        if (SKIPPED_LIVE_USER_SOURCE_KINDS.has(sk)) continue
      }
      const text = extractTextBlocks(item.content)
      if (text) {
        floor++
        out.push({ role: item.role, text, floor })
      }
    }
    return out
  } catch {
    return []
  }
}

/**
 * Find the enabled Tavern source session from which `childSessionId` was forked,
 * by matching the child's `inherited` seed event prefix against bound Tavern sessions.
 */
export function findForkParentSessionId(
  ctx: unknown,
  paths: TavernPaths,
  sessionStore: SessionStore,
  childSessionId: string,
  liveChildSession?: Record<string, unknown> | null,
): string | null {
  if (!childSessionId || sessionStore.hasBinding(childSessionId)) return null
  const liveChild = liveChildSession ?? getLiveSessionObject(ctx, childSessionId)
  const childProfile = readSessionForkProfile(paths.sessionsRoot, childSessionId, liveChild)
  if (!childProfile || !childProfile.isSeeded || !childProfile.anchorSignature) {
    return null
  }

  const prefixLimit = Math.min(childProfile.inheritedCount, childProfile.eventKeys.length)
  if (prefixLimit <= 0) return null

  let bestParentId: string | null = null
  let bestPrefixLen = 0
  let bestUpdatedAt = -1

  for (const candId of sessionStore.listBoundSessionIds()) {
    if (!candId || candId === childSessionId) continue
    const candBinding = sessionStore.getBinding(candId)
    if (!candBinding.enabled) continue

    const candProfile = getCachedCandidateForkProfile(ctx, paths, candId)
    if (!candProfile || candProfile.anchorSignature !== childProfile.anchorSignature) {
      continue
    }

    const limit = Math.min(prefixLimit, candProfile.eventKeys.length)
    let commonLen = 0
    while (commonLen < limit && childProfile.eventKeys[commonLen] === candProfile.eventKeys[commonLen]) {
      commonLen++
    }
    if (commonLen <= 0) continue

    if (
      commonLen > bestPrefixLen ||
      (commonLen === bestPrefixLen && candBinding.updatedAt > bestUpdatedAt)
    ) {
      bestParentId = candId
      bestPrefixLen = commonLen
      bestUpdatedAt = candBinding.updatedAt
    }
  }

  return bestParentId
}

/**
 * Materialize an independent copy of `parentSessionId`'s Tavern binding, memory,
 * and fork-point replayed variables for a newly forked `childSessionId`.
 */
export function inheritForkSessionState(
  ctx: unknown,
  paths: TavernPaths,
  sessionStore: SessionStore,
  libraryStore: LibraryStore,
  childSessionId: string,
  parentSessionId: string,
  liveChildSession?: Record<string, unknown> | null,
): SessionBinding | null {
  if (!childSessionId || !parentSessionId || childSessionId === parentSessionId) return null
  if (sessionStore.hasBinding(childSessionId)) return null

  const parentBinding = sessionStore.getBinding(parentSessionId)
  if (!parentBinding.enabled) return null

  const savedBinding = sessionStore.saveBinding(childSessionId, {
    ...parentBinding,
    disabledWritingModuleIds: [...(parentBinding.disabledWritingModuleIds ?? [])],
    worldbookIds: [...(parentBinding.worldbookIds ?? [])],
    disabledWorldbookEntryIds: [...(parentBinding.disabledWorldbookEntryIds ?? [])],
    sessionId: childSessionId,
  })

  sessionStore.cloneMemoryFrom(childSessionId, parentSessionId)

  if (!sessionStore.hasVariables(childSessionId)) {
    const card = parentBinding.cardId ? libraryStore.getCard(parentBinding.cardId) : null
    const liveChild = liveChildSession ?? getLiveSessionObject(ctx, childSessionId)
    const liveMsgs = readLiveMessagesFromSession(liveChild)
    const childMessages =
      liveMsgs.length > 0 ? liveMsgs : readSessionTextMessages(paths.sessionsRoot, childSessionId)
    const seeded = sessionStore.getVariables(
      childSessionId,
      card?.initvarData ?? null,
      childMessages,
    )
    if (Object.keys(seeded.state).length === 0 && sessionStore.hasVariables(parentSessionId)) {
      const parentVars = sessionStore.getVariables(parentSessionId)
      if (Object.keys(parentVars.state).length > 0) {
        sessionStore.replaceState(childSessionId, parentVars.state, 'manual', 0)
      }
    }
  }

  return savedBinding
}

/**
 * Detect whether `sessionId` is a newly forked DSH child session lacking an explicit
 * Tavern binding and inherit its parent session's Tavern configuration & state.
 */
export function tryInheritForkedSession(
  ctx: unknown,
  paths: TavernPaths,
  sessionStore: SessionStore,
  libraryStore: LibraryStore,
  sessionId: string,
  liveSession?: Record<string, unknown> | null,
): SessionBinding | null {
  const parentId = findForkParentSessionId(ctx, paths, sessionStore, sessionId, liveSession)
  if (!parentId) return null
  return inheritForkSessionState(ctx, paths, sessionStore, libraryStore, sessionId, parentId, liveSession)
}

/**
 * Resolve the effective SessionBinding for `sessionId`:
 *  1. Explicit `binding.json` if saved for this session
 *  2. Auto-enable with library defaults if running under `tavern` / legacy tavern DSH Agent Preset
 *  3. Inherit from `parentSessionId` (subagent) OR automatically detected DSH fork parent session
 *  4. Otherwise `{ enabled: false, ... }` (100% zero injection for ordinary coding sessions)
 */
export function resolveEffectiveBinding(
  ctx: unknown,
  paths: TavernPaths,
  sessionStore: SessionStore,
  libraryStore: LibraryStore,
  sessionId: string,
  parentSessionId?: string | null,
  visited = new Set<string>(),
): SessionBinding {
  const emptyDisabled: SessionBinding = {
    sessionId: sessionId || '',
    enabled: false,
    cardId: null,
    writingPresetId: null,
    disabledWritingModuleIds: [],
    personaId: null,
    worldbookIds: [],
    worldbookSelectionExplicit: false,
    disabledWorldbookEntryIds: [],
    worldbookMode: 'inherit',
    greetingIndex: 0,
    authorNote: '',
    updatedAt: 0,
  }

  if (!sessionId || visited.has(sessionId)) {
    return emptyDisabled
  }
  visited.add(sessionId)

  // 1. Explicit per-session binding always wins (including explicit disable!)
  if (sessionStore.hasBinding(sessionId)) {
    return sessionStore.getBinding(sessionId)
  }

  // 2. Check DSH Agent Preset (tavern / tavern-lite / preset-tavern)
  const agentPresetId = detectSessionAgentPreset(ctx, paths, sessionId)
  if (isTavernAgentPresetId(agentPresetId)) {
    const cfg = libraryStore.getConfig()
    return {
      sessionId,
      enabled: true,
      cardId: cfg.defaultCardId,
      writingPresetId: cfg.defaultWritingPresetId,
      disabledWritingModuleIds: [],
      personaId: cfg.defaultPersonaId,
      worldbookIds: [],
      worldbookSelectionExplicit: false,
      disabledWorldbookEntryIds: [],
      worldbookMode: 'inherit',
      greetingIndex: 0,
      authorNote: '',
      updatedAt: 0,
    }
  }

  // 3. Subagent inheritance from explicit parent session OR DSH fork-seed parent detection
  if (parentSessionId && parentSessionId !== sessionId) {
    const parentBinding = resolveEffectiveBinding(
      ctx,
      paths,
      sessionStore,
      libraryStore,
      parentSessionId,
      null,
      visited,
    )
    if (parentBinding.enabled) {
      return {
        ...parentBinding,
        disabledWritingModuleIds: [...(parentBinding.disabledWritingModuleIds ?? [])],
        worldbookIds: [...(parentBinding.worldbookIds ?? [])],
        disabledWorldbookEntryIds: [...(parentBinding.disabledWorldbookEntryIds ?? [])],
        sessionId,
      }
    }
  } else {
    const inherited = tryInheritForkedSession(ctx, paths, sessionStore, libraryStore, sessionId)
    if (inherited) {
      return inherited
    }
  }

  // 4. Ordinary coding session: strictly disabled
  return emptyDisabled
}

/**
 * Resolve all library resources referenced by a SessionBinding:
 * active card, writing preset (with per-session disabled modules applied on a clone),
 * persona, strictly decoupled per-session worldbooks (with per-session disabled entries
 * applied on a clone), and ordered regex rules.
 */
export function resolveSessionResources(
  binding: SessionBinding,
  libraryStore: LibraryStore,
): ResolvedSessionResources {
  const cfg = libraryStore.getConfig()
  const card = binding.cardId ? libraryStore.getCard(binding.cardId) : null
  const rawWritingPreset = binding.writingPresetId
    ? libraryStore.getPreset(binding.writingPresetId)
    : null
  const disabledModSet = new Set(binding.disabledWritingModuleIds ?? [])
  const writingPreset: WritingPreset | null =
    rawWritingPreset && disabledModSet.size > 0
      ? {
          ...rawWritingPreset,
          modules: rawWritingPreset.modules.map((m) =>
            disabledModSet.has(m.id) ? { ...m, enabled: false } : m,
          ),
        }
      : rawWritingPreset
  const persona = binding.personaId ? libraryStore.getPersona(binding.personaId) : null

  // Per-session decoupled worldbooks: NEVER auto-inject global library worldbooks!
  const selectedIds = new Set<string>(binding.worldbookIds || [])
  if (binding.worldbookSelectionExplicit !== true && card?.embeddedWorldbookId) {
    selectedIds.add(card.embeddedWorldbookId)
  }

  const disabledEntrySet = new Set<string>(binding.disabledWorldbookEntryIds ?? [])
  const worldbooks: Worldbook[] = []

  if (selectedIds.size > 0) {
    const seenWbIds = new Set<string>()
    const booksById = new Map(libraryStore.listWorldbooks().map((b) => [b.id, b]))
    const pushBook = (id: string) => {
      if (!id || seenWbIds.has(id)) return
      const book = booksById.get(id)
      if (!book) return
      seenWbIds.add(id)
      const entries =
        disabledEntrySet.size > 0
          ? book.entries.map((e) =>
              disabledEntrySet.has(`${book.id}:${e.id}`) || disabledEntrySet.has(e.id)
                ? { ...e, enabled: false }
                : e,
            )
          : book.entries
      worldbooks.push({
        ...book,
        enabled: true,
        entries,
      })
    }

    if (binding.worldbookSelectionExplicit !== true && card?.embeddedWorldbookId) {
      pushBook(card.embeddedWorldbookId)
    }
    for (const id of selectedIds) {
      pushBook(id)
    }
  }

  // Ordered regex rules (ST order: global/display rules -> active preset rules -> active card scripts)
  const activeRegexRules: RegexRule[] = [
    ...(cfg.enableDisplayRegex ? libraryStore.listRegexRules() : []),
    ...(cfg.enableDisplayRegex ? (writingPreset?.regexScripts ?? []) : []),
    ...(card?.regexScripts ?? []),
  ]

  return { card, writingPreset, persona, worldbooks, activeRegexRules }
}

export function readSessionMessagesFast(
  ctx: unknown,
  paths: TavernPaths,
  sessionId: string,
): SessionTextMessage[] {
  const live = getLiveSessionObject(ctx, sessionId)
  const liveMsgs = readLiveMessagesFromSession(live)
  if (liveMsgs.length > 0) return liveMsgs
  return readSessionTextMessages(paths.sessionsRoot, sessionId)
}

/**
 * List DSH sessions from `ctx.sessionPersistence?.list?.()` (plus live `ctx.sessions`),
 * normalized across DSH versions and enriched with Tavern binding status and card name.
 *
 * PERFORMANCE INVARIANT (fixes GitHub #1 & #2):
 * NEVER decompresses on-disk session logs across the session list! Only checks explicit
 * `binding.json`, session header `agentPresetId`, and in-memory live DSH services.
 */
export async function listSessions(
  ctx: unknown,
  paths: TavernPaths,
  sessionStore: SessionStore,
  libraryStore: LibraryStore,
): Promise<DshSessionSummary[]> {
  const rawEntries: unknown[] = []

  try {
    const persistence = getCtxService<Record<string, unknown>>(ctx, 'sessionPersistence')
    if (persistence && typeof persistence.list === 'function') {
      const persisted = await (persistence.list as () => Promise<unknown> | unknown)()
      if (Array.isArray(persisted)) rawEntries.push(...persisted)
      else if (persisted) rawEntries.push(persisted)
    }
  } catch {
    // Graceful degradation when sessionPersistence is unavailable
  }

  try {
    const sessions = getCtxService<Record<string, unknown>>(ctx, 'sessions')
    if (sessions && typeof sessions.list === 'function') {
      const live = (sessions.list as () => unknown)()
      if (Array.isArray(live)) rawEntries.push(...live)
    }
  } catch {
    // ignore optional sessions service error
  }

  const normalized = normalizeSessionEntries(rawEntries)
  normalized.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))

  const cardsById = new Map(libraryStore.listCards().map((c) => [c.id, c.name]))
  const cfg = libraryStore.getConfig()

  return normalized.map((entry): DshSessionSummary => {
    const presetId =
      entry.agentPresetId ?? detectSessionAgentPreset(ctx, paths, entry.id, { allowDiskFallback: false })

    let tavernEnabled = false
    let cardId: string | null = null
    if (sessionStore.hasBinding(entry.id)) {
      const b = sessionStore.getBinding(entry.id)
      tavernEnabled = b.enabled
      cardId = b.cardId
    } else if (isTavernAgentPresetId(presetId)) {
      tavernEnabled = true
      cardId = cfg.defaultCardId
    } else if (entry.parentSessionId && sessionStore.hasBinding(entry.parentSessionId)) {
      const pb = sessionStore.getBinding(entry.parentSessionId)
      if (pb.enabled) {
        tavernEnabled = true
        cardId = pb.cardId
      }
    }

    const cardName = tavernEnabled && cardId ? (cardsById.get(cardId) ?? null) : null
    return {
      id: entry.id,
      title: entry.title,
      cwd: entry.cwd,
      updatedAt: entry.updatedAt,
      agentPresetId: presetId,
      tavernEnabled,
      cardName,
    }
  })
}
