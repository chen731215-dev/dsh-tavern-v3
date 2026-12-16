/**
 * Shared runtime state & session message extraction utilities for Host prompt/lifecycle hooks.
 */

import { DROPPED_HISTORY_CONTEXT_KINDS, type SessionBinding, type TavernConfig } from '../../core/index'
import type { TavernExtensionRegistry } from '../extension-registry'
import type { RequestTraceStore } from '../request-trace'
import {
  appendPluginLog,
  extractTextBlocks,
  getCtxService,
  readSessionTextMessages,
  type ExtStore,
  type LibraryStore,
  type SessionStore,
  type SessionTextMessage,
  type TavernPaths,
} from '../../storage/index'

export const PENDING_CLAIM_TTL_MS = 60_000

export interface HookRuntimeState {
  pendingClaimedBySession: Map<string, { text: string; at: number }>
  lastAppliedPromptStamp: Map<string, string>
}

const runtimeStateByStore = new WeakMap<SessionStore, HookRuntimeState>()

export function getHookRuntimeState(store: SessionStore): HookRuntimeState {
  let state = runtimeStateByStore.get(store)
  if (!state) {
    state = {
      pendingClaimedBySession: new Map(),
      lastAppliedPromptStamp: new Map(),
    }
    runtimeStateByStore.set(store, state)
  }
  return state
}

export interface PromptHooksDeps {
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
  extStore?: ExtStore
  extensionRegistry?: TavernExtensionRegistry
  requestTraceStore?: RequestTraceStore
}

export interface SystemPromptServiceLike {
  section?: (def: {
    name: string
    order: number
    text: string | ((context: unknown) => string)
  }) => (() => void) | void
}

export interface EventContextLike {
  on?: (
    event: string,
    listener: (...args: unknown[]) => unknown,
    options?: { prepend?: boolean },
  ) => (() => void) | void
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function safeRegister(
  paths: TavernPaths,
  label: string,
  fn: () => (() => void) | void,
): () => void {
  try {
    const disposer = fn()
    return typeof disposer === 'function' ? disposer : () => {}
  } catch (err) {
    appendPluginLog(paths, 'WARN', `Prompt hook registration skipped (${label})`, err)
    return () => {}
  }
}

export function disposeAll(disposers: Array<() => void>): void {
  while (disposers.length > 0) {
    const dispose = disposers.pop()
    try {
      dispose?.()
    } catch {
      // ignore disposal errors
    }
  }
}

export function extractSessionIdsFromContext(context: unknown): {
  sessionId: string
  parentSessionId: string | null
  sessionObj: Record<string, unknown> | null
} {
  if (!isPlainObject(context)) {
    return { sessionId: '', parentSessionId: null, sessionObj: null }
  }
  const agent = isPlainObject(context.agent) ? context.agent : null
  const sessionObj =
    (agent && isPlainObject(agent.session) ? agent.session : null) ??
    (isPlainObject(context.session) ? context.session : null)
  const header = sessionObj && isPlainObject(sessionObj.header) ? sessionObj.header : null

  const sidRaw =
    sessionObj?.id ??
    header?.id ??
    context.sessionId ??
    context.sid ??
    ''
  const parentRaw =
    header?.parentSession ??
    header?.parentSessionId ??
    header?.parentId ??
    sessionObj?.parentSession ??
    sessionObj?.parentSessionId ??
    context.parentSession ??
    context.parentSessionId ??
    null

  return {
    sessionId: typeof sidRaw === 'string' ? sidRaw.trim() : '',
    parentSessionId: typeof parentRaw === 'string' && parentRaw.trim() ? parentRaw.trim() : null,
    sessionObj,
  }
}

export function isSkippedUserSourceKind(kind: string): boolean {
  return DROPPED_HISTORY_CONTEXT_KINDS.has(kind)
}

export function extractMessagesFromLiveSession(
  ctx: unknown,
  sessionId: string,
  sessionObj: Record<string, unknown> | null,
): SessionTextMessage[] {
  let target = sessionObj
  if (!target && sessionId) {
    try {
      const sessions = getCtxService<Record<string, unknown>>(ctx, 'sessions')
      if (sessions && typeof sessions.get === 'function') {
        const live = (sessions.get as (id: string) => unknown)(sessionId)
        if (isPlainObject(live)) target = live
      }
    } catch {
      // ignore optional service error
    }
  }
  if (!target) return []

  // Real DSH 0.2.2+ / 0.3.0 live Session exposes derived model history via `deriveMessages()`
  if (typeof target.deriveMessages === 'function') {
    try {
      const derived = (target.deriveMessages as () => unknown)()
      if (Array.isArray(derived) && derived.length > 0) {
        const messages: SessionTextMessage[] = []
        let floor = 0
        for (const item of derived) {
          if (!isPlainObject(item)) continue
          if (item.role !== 'user' && item.role !== 'assistant') continue
          if (item.role === 'user' && isPlainObject(item.source)) {
            const sourceKind = typeof item.source.kind === 'string' ? item.source.kind : ''
            if (isSkippedUserSourceKind(sourceKind)) continue
          }
          const text = extractTextBlocks(item.content)
          if (text) {
            floor++
            messages.push({ role: item.role, text, floor })
          }
        }
        if (messages.length > 0) return messages
      }
    } catch {
      // ignore and fall back to raw events/log or disk reader
    }
  }

  const rawEvents = Array.isArray(target.events)
    ? target.events
    : Array.isArray(target.log)
      ? target.log
      : []

  const messages: SessionTextMessage[] = []
  let floor = 0
  for (const item of rawEvents) {
    if (!isPlainObject(item)) continue
    const data = isPlainObject(item.data) ? item.data : null
    if (!data) continue
    if (item.type === 'user/message') {
      const nested = isPlainObject(data.message) ? data.message : null
      const source = isPlainObject(data.source)
        ? data.source
        : nested && isPlainObject(nested.source)
          ? nested.source
          : null
      const sourceKind = typeof source?.kind === 'string' ? source.kind : ''
      if (isSkippedUserSourceKind(sourceKind)) continue
      const text = extractTextBlocks(data.content ?? nested?.content)
      if (text) {
        floor++
        messages.push({ role: 'user', text, floor })
      }
    } else if (item.type === 'assistant/message') {
      const nested = isPlainObject(data.message) ? data.message : null
      const text = extractTextBlocks(nested?.content ?? data.content)
      if (text) {
        floor++
        messages.push({ role: 'assistant', text, floor })
      }
    }
  }
  return messages
}

export function gatherSessionMessages(
  ctx: unknown,
  paths: TavernPaths,
  sessionId: string,
  sessionObj: Record<string, unknown> | null,
): SessionTextMessage[] {
  const live = extractMessagesFromLiveSession(ctx, sessionId, sessionObj)
  if (live.length > 0) return live
  return readSessionTextMessages(paths.sessionsRoot, sessionId)
}

export function withPendingClaimedUserMessage(
  messages: SessionTextMessage[],
  runtime: HookRuntimeState,
  sessionId: string,
): SessionTextMessage[] {
  const pending = runtime.pendingClaimedBySession.get(sessionId)
  if (!pending || !pending.text) return messages
  if (Date.now() - pending.at > PENDING_CLAIM_TTL_MS) {
    runtime.pendingClaimedBySession.delete(sessionId)
    return messages
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      if (messages[i]!.text === pending.text) return messages
      break
    }
  }
  const nextFloor = (messages[messages.length - 1]?.floor ?? messages.length) + 1
  return [...messages, { role: 'user', text: pending.text, floor: nextFloor }]
}

export function computeBindingPromptStamp(binding: SessionBinding, config: TavernConfig): string {
  return JSON.stringify({
    enabled: binding.enabled,
    updatedAt: binding.updatedAt,
    cardId: binding.cardId,
    writingPresetId: binding.writingPresetId,
    personaId: binding.personaId,
    worldbookIds: binding.worldbookIds,
    disabledWritingModuleIds: binding.disabledWritingModuleIds,
    disabledWorldbookEntryIds: binding.disabledWorldbookEntryIds,
    worldbookMode: binding.worldbookMode,
    authorNote: binding.authorNote,
    nsfwEnabled: config.nsfwEnabled,
    nsfwPrompt: config.nsfwPrompt,
    extraPrompt: config.extraPrompt,
    antiClicheEnabled: config.antiClicheEnabled,
    bannedWords: config.bannedWords,
    restrictCodingTools: config.restrictCodingTools,
    injectVariablesToPrompt: config.injectVariablesToPrompt,
    tavernPromptIsolation: config.tavernPromptIsolation,
    worldbookScanDepth: config.worldbookScanDepth,
    worldbookScanUserOnly: config.worldbookScanUserOnly,
    worldbookScanAssistantChars: config.worldbookScanAssistantChars,
    worldbookMaxEntries: config.worldbookMaxEntries,
    experimentalRequestRewrite: config.experimentalRequestRewrite,
    requestRewriteSplitHistory: config.requestRewriteSplitHistory,
    spresetAutoCompat: config.spresetAutoCompat,
    requestRewriteAllowPrefill: config.requestRewriteAllowPrefill,
    pseudoReplyTool: config.pseudoReplyTool,
  })
}

export function inspectExistingSystemNodes(sessionObj: Record<string, unknown> | null): {
  total: number
  nonEmpty: number
  legacyNonEmpty: number
  latestTime: number
} {
  if (!sessionObj) return { total: 0, nonEmpty: 0, legacyNonEmpty: 0, latestTime: 0 }

  const recordInfo = (
    ev: unknown,
  ): { nonEmpty: boolean; sectionTracked: boolean; time: number } | null => {
    if (!isPlainObject(ev) || ev.type !== 'system/message') return null
    const data = isPlainObject(ev.data) ? ev.data : null
    const msg = data && isPlainObject(data.message) ? data.message : null
    const text = extractTextBlocks(msg?.content)
    const msgSource = msg && isPlainObject(msg.source) ? msg.source : null
    // DSH 0.2.2-rc.5+ / 0.3.0 emits incremental section-tracked system updates with `source.sections`.
    // Multiple section-tracked system messages are normal and should NOT trigger duplicate-node rebaseline.
    const sectionTracked = Boolean(msgSource && Array.isArray(msgSource.sections))
    const time = typeof ev.time === 'number' && Number.isFinite(ev.time) ? ev.time : 0
    return { nonEmpty: text.length > 0, sectionTracked, time }
  }

  const surface = isPlainObject(sessionObj.surface) ? sessionObj.surface : null
  const surfaceNodes = surface && Array.isArray(surface.nodes) ? surface.nodes : null
  if (surfaceNodes && typeof sessionObj.eventAt === 'function') {
    let total = 0
    let nonEmpty = 0
    let legacyNonEmpty = 0
    let latestTime = 0
    for (const seq of surfaceNodes) {
      try {
        const info = recordInfo((sessionObj.eventAt as (s: unknown) => unknown)(seq))
        if (!info) continue
        total++
        if (info.nonEmpty) {
          nonEmpty++
          if (!info.sectionTracked) legacyNonEmpty++
        }
        if (info.time > latestTime) latestTime = info.time
      } catch {
        // ignore lookup failure
      }
    }
    return { total, nonEmpty, legacyNonEmpty, latestTime }
  }

  const evList =
    typeof sessionObj.snapshotEvents === 'function'
      ? (() => {
          try {
            const res = (sessionObj.snapshotEvents as () => unknown)()
            return Array.isArray(res) ? res : []
          } catch {
            return []
          }
        })()
      : Array.isArray(sessionObj.events)
        ? sessionObj.events
        : Array.isArray(sessionObj.log)
          ? sessionObj.log
          : []

  const surviving = new Map<number, { nonEmpty: boolean; sectionTracked: boolean; time: number }>()
  let syntheticSeq = 1
  for (const ev of evList) {
    const info = recordInfo(ev)
    if (!info || !isPlainObject(ev)) continue
    const seq = typeof ev.seq === 'number' && Number.isFinite(ev.seq) ? ev.seq : -syntheticSeq++
    const op = ev.surfaceOp
    if (isPlainObject(op) && op.op === 'replace') {
      const start = typeof op.startSeq === 'number' ? op.startSeq : seq
      const end = typeof op.endSeq === 'number' ? op.endSeq : start
      for (const existingSeq of Array.from(surviving.keys())) {
        if (existingSeq >= start && existingSeq <= end) {
          surviving.delete(existingSeq)
        }
      }
    }
    surviving.set(seq, info)
  }

  let nonEmpty = 0
  let legacyNonEmpty = 0
  let latestTime = 0
  for (const info of surviving.values()) {
    if (info.nonEmpty) {
      nonEmpty++
      if (!info.sectionTracked) legacyNonEmpty++
    }
    if (info.time > latestTime) latestTime = info.time
  }
  return { total: surviving.size, nonEmpty, legacyNonEmpty, latestTime }
}

export function extractLastMessages(messages: SessionTextMessage[]): {
  lastUserMessage: string
  lastCharMessage: string
} {
  let lastUserMessage = ''
  let lastCharMessage = ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (!lastUserMessage && msg.role === 'user') {
      lastUserMessage = msg.text
    } else if (!lastCharMessage && msg.role === 'assistant') {
      lastCharMessage = msg.text
    }
    if (lastUserMessage && lastCharMessage) break
  }
  return { lastUserMessage, lastCharMessage }
}

export function syncVariablesFromMessages(
  sessionStore: SessionStore,
  sessionId: string,
  initvarData: Record<string, unknown> | null,
  messages: SessionTextMessage[],
): Record<string, unknown> {
  let vars = sessionStore.getVariables(sessionId, initvarData, messages)
  if (messages.length > 0) {
    let lastProcessedFloor = 0
    for (const snap of vars.snapshots) {
      if (snap.source === 'message' && snap.floor > lastProcessedFloor) {
        lastProcessedFloor = snap.floor
      }
    }
    for (const msg of messages) {
      if (msg.floor > lastProcessedFloor && msg.role === 'assistant') {
        vars = sessionStore.applyMessage(sessionId, msg.text, msg.floor, 'message')
      }
    }
  }
  return vars.state
}

/** Context messages DSH injects for coding work — never useful (and often harmful) in RP. */
const DROPPED_CONTEXT_KINDS = new Set(['agent-instructions', 'skill-catalog'])

export function isDroppedContextMessage(message: unknown): boolean {
  if (!isPlainObject(message)) return false
  const source = isPlainObject(message.source) ? message.source : null
  const kind = typeof source?.kind === 'string' ? source.kind : ''
  return DROPPED_CONTEXT_KINDS.has(kind)
}

export function isSummarizableTurnEndReason(reason: unknown): boolean {
  if (reason === undefined || reason === null) return true
  if (typeof reason === 'string') {
    return reason === 'completed' || reason === 'max-tokens'
  }
  if (isPlainObject(reason)) {
    return reason.kind === 'completed' || reason.kind === 'max-tokens'
  }
  return false
}
