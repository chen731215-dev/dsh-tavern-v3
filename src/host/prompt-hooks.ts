/**
 * Layer 3 — Resilient Cordis Prompt Sections & Turn-End Auto-Summary Lifecycle Hook.
 *
 * Registers inside `safeRegister` wrappers so an inactive context or missing optional
 * service NEVER blocks `/api/tavern` route registration:
 *  - `registerPromptHooks`:
 *      - `tavern:core`  (order: -900000) — full card/persona/worldbook/preset/memory/variables prompt
 *      - `tavern:nsfw`  (order: -1)      — user-owned NSFW slot (strictly OFF unless enabled & non-empty)
 *  - `registerSessionLifecycleHooks`:
 *      - `session/created`               — automatic inheritance of binding/memory/variables on forked sessions
 *      - `agent/inbox/claimed`           — captures current turn's pending user text before `systemPrompt.assemble`
 *      - `agent/pre-step`                — sets `startsRequestSeries: true` ONLY when binding/config changed or stale
 *                                          system nodes accumulated (NEVER mutates `decision.messages`!)
 *      - `session/event` (`turn/end`)    — non-blocking background `autoSummary` trigger & pending-input cleanup
 *
 * NOTE: Never mutates `agent/pre-step` `decision.messages` (which in DSH 0.2.2-rc.5 is the pending
 * inbox batch persisted into the session log).
 */

import { buildSystemPrompt, type SessionBinding, type TavernConfig } from '../core/index'
import {
  appendPluginLog,
  extractTextBlocks,
  getCtxService,
  readSessionTextMessages,
  type LibraryStore,
  type SessionStore,
  type SessionTextMessage,
  type TavernPaths,
} from '../storage/index'
import {
  detectSessionAgentPreset,
  isTavernAgentPresetId,
  resolveEffectiveBinding,
  resolveSessionResources,
  tryInheritForkedSession,
} from './session-resolver'
import { summarizeSessionMemory } from './summary-service'

const AUTO_SUMMARY_RETRY_COOLDOWN_MS = 60_000
const PENDING_CLAIM_TTL_MS = 60_000

interface HookRuntimeState {
  pendingClaimedBySession: Map<string, { text: string; at: number }>
  lastAppliedPromptStamp: Map<string, string>
}

const runtimeStateByStore = new WeakMap<SessionStore, HookRuntimeState>()

function getHookRuntimeState(store: SessionStore): HookRuntimeState {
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
}

interface SystemPromptServiceLike {
  section?: (def: {
    name: string
    order: number
    text: string | ((context: unknown) => string)
  }) => (() => void) | void
}

interface EventContextLike {
  on?: (
    event: string,
    listener: (...args: unknown[]) => unknown,
    options?: { prepend?: boolean },
  ) => (() => void) | void
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function safeRegister(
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

function extractSessionIdsFromContext(context: unknown): {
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

function extractMessagesFromLiveSession(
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

  // Real DSH 0.2.2-rc.5 live Session exposes derived model history via `deriveMessages()`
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
            if (sourceKind === 'runtime-context' || sourceKind === 'time-context') continue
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
      if (sourceKind === 'runtime-context' || sourceKind === 'time-context') continue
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

function gatherSessionMessages(
  ctx: unknown,
  paths: TavernPaths,
  sessionId: string,
  sessionObj: Record<string, unknown> | null,
): SessionTextMessage[] {
  const live = extractMessagesFromLiveSession(ctx, sessionId, sessionObj)
  if (live.length > 0) return live
  return readSessionTextMessages(paths.sessionsRoot, sessionId)
}

function withPendingClaimedUserMessage(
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

function computeBindingPromptStamp(binding: SessionBinding, config: TavernConfig): string {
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
  })
}

function inspectExistingSystemNodes(sessionObj: Record<string, unknown> | null): {
  total: number
  nonEmpty: number
  latestTime: number
} {
  if (!sessionObj) return { total: 0, nonEmpty: 0, latestTime: 0 }

  const recordInfo = (ev: unknown): { nonEmpty: boolean; time: number } | null => {
    if (!isPlainObject(ev) || ev.type !== 'system/message') return null
    const data = isPlainObject(ev.data) ? ev.data : null
    const msg = data && isPlainObject(data.message) ? data.message : null
    const text = extractTextBlocks(msg?.content)
    const time = typeof ev.time === 'number' && Number.isFinite(ev.time) ? ev.time : 0
    return { nonEmpty: text.length > 0, time }
  }

  const surface = isPlainObject(sessionObj.surface) ? sessionObj.surface : null
  const surfaceNodes = surface && Array.isArray(surface.nodes) ? surface.nodes : null
  if (surfaceNodes && typeof sessionObj.eventAt === 'function') {
    let total = 0
    let nonEmpty = 0
    let latestTime = 0
    for (const seq of surfaceNodes) {
      try {
        const info = recordInfo((sessionObj.eventAt as (s: unknown) => unknown)(seq))
        if (!info) continue
        total++
        if (info.nonEmpty) nonEmpty++
        if (info.time > latestTime) latestTime = info.time
      } catch {
        // ignore lookup failure
      }
    }
    return { total, nonEmpty, latestTime }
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

  const surviving = new Map<number, { nonEmpty: boolean; time: number }>()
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
  let latestTime = 0
  for (const info of surviving.values()) {
    if (info.nonEmpty) nonEmpty++
    if (info.time > latestTime) latestTime = info.time
  }
  return { total: surviving.size, nonEmpty, latestTime }
}

function extractLastMessages(messages: SessionTextMessage[]): {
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

function syncVariablesFromMessages(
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

function isSummarizableTurnEndReason(reason: unknown): boolean {
  if (reason === undefined || reason === null) return true
  if (typeof reason === 'string') {
    return reason === 'completed' || reason === 'max-tokens'
  }
  if (isPlainObject(reason)) {
    return reason.kind === 'completed' || reason.kind === 'max-tokens'
  }
  return false
}

/**
 * Register Tavern `systemPrompt` sections (`tavern:core` and `tavern:nsfw`).
 * Returns a single combined disposer that cleanly removes every registered section.
 */
export function registerPromptHooks(ctx: unknown, deps: PromptHooksDeps): () => void {
  const { paths, libraryStore, sessionStore } = deps
  const runtime = getHookRuntimeState(sessionStore)
  const disposers: Array<() => void> = []

  const systemPrompt = getCtxService<SystemPromptServiceLike>(ctx, 'systemPrompt')
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    // 1. Core Tavern system prompt section (order: 100 — placed AFTER DSH HARNESS_IDENTITY (-1000) & DEPLOYMENT_PERSONA_PREFIX (0))
    disposers.push(
      safeRegister(paths, 'systemPrompt:tavern:core', () =>
        systemPrompt.section!({
          name: 'tavern:core',
          order: 100,
          text(context: unknown): string {
            try {
              const { sessionId, parentSessionId, sessionObj } = extractSessionIdsFromContext(context)
              if (!sessionId) return ''

              const binding = resolveEffectiveBinding(
                ctx,
                paths,
                sessionStore,
                libraryStore,
                sessionId,
                parentSessionId,
              )
              if (!binding.enabled) return ''

              const config = libraryStore.getConfig()
              const resources = resolveSessionResources(binding, libraryStore)
              const historyMessages = gatherSessionMessages(ctx, paths, sessionId, sessionObj)
              const messages = withPendingClaimedUserMessage(historyMessages, runtime, sessionId)
              const { lastUserMessage, lastCharMessage } = extractLastMessages(messages)
              const recentText = messages
                .slice(-12)
                .map((m) => m.text)
                .join('\n\n')
              const variables = syncVariablesFromMessages(
                sessionStore,
                sessionId,
                resources.card?.initvarData ?? null,
                messages,
              )
              const memory = sessionStore.getMemory(sessionId)
              const isZeroToolPreset = isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId))

              const assembled = buildSystemPrompt({
                card: resources.card,
                persona: resources.persona,
                worldbooks: resources.worldbooks,
                writingPreset: resources.writingPreset,
                binding,
                config,
                memory,
                variables,
                recentText,
                lastUserMessage,
                lastCharMessage,
                isZeroToolPreset,
              })
              return assembled.cardSection
            } catch (err) {
              appendPluginLog(paths, 'ERROR', 'tavern:core prompt assembly failed', err)
              return ''
            }
          },
        }),
      ),
    )

    // 2. User-owned NSFW slot (order: 20000 — end of system prompt; strictly OFF unless enabled & non-empty)
    disposers.push(
      safeRegister(paths, 'systemPrompt:tavern:nsfw', () =>
        systemPrompt.section!({
          name: 'tavern:nsfw',
          order: 20000,
          text(context: unknown): string {
            try {
              const { sessionId, parentSessionId, sessionObj } = extractSessionIdsFromContext(context)
              if (!sessionId) return ''

              const binding = resolveEffectiveBinding(
                ctx,
                paths,
                sessionStore,
                libraryStore,
                sessionId,
                parentSessionId,
              )
              if (!binding.enabled) return ''

              const config = libraryStore.getConfig()
              if (!config.nsfwEnabled || !config.nsfwPrompt.trim()) return ''

              const resources = resolveSessionResources(binding, libraryStore)
              const historyMessages = gatherSessionMessages(ctx, paths, sessionId, sessionObj)
              const messages = withPendingClaimedUserMessage(historyMessages, runtime, sessionId)
              const { lastUserMessage, lastCharMessage } = extractLastMessages(messages)
              const assembled = buildSystemPrompt({
                card: resources.card,
                persona: resources.persona,
                worldbooks: [],
                writingPreset: resources.writingPreset,
                binding,
                config,
                memory: null,
                variables: null,
                recentText: '',
                lastUserMessage,
                lastCharMessage,
              })
              return assembled.nsfwSection
            } catch (err) {
              appendPluginLog(paths, 'ERROR', 'tavern:nsfw prompt assembly failed', err)
              return ''
            }
          },
        }),
      ),
    )
  } else {
    appendPluginLog(paths, 'INFO', 'Optional service systemPrompt not present; prompt sections skipped')
  }

  return () => {
    while (disposers.length > 0) {
      const dispose = disposers.pop()
      try {
        dispose?.()
      } catch {
        // ignore disposal errors
      }
    }
  }
}

/**
 * Register session & agent lifecycle hooks directly on the host context:
 *  - `session/created`: inherits binding/memory/variables on newly forked sessions
 *  - `agent/inbox/claimed`: captures current turn's pending user message for immediate keyword triggering
 *  - `agent/pre-step`: signals `startsRequestSeries: true` on binding/config updates (never mutates messages)
 *  - `session/event` (`turn/end`): cleans up pending turn text & runs non-blocking background `autoSummary`
 */
export function registerSessionLifecycleHooks(ctx: unknown, deps: PromptHooksDeps): () => void {
  const { paths, libraryStore, sessionStore } = deps
  const runtime = getHookRuntimeState(sessionStore)
  const disposers: Array<() => void> = []
  const inFlightSummaries = new Set<string>()
  const activeControllers = new Map<string, AbortController>()
  const failureCooldowns = new Map<string, number>()
  let disposed = false

  const eventCtx = ctx as EventContextLike | null
  if (eventCtx && typeof eventCtx.on === 'function') {
    // A. Auto-inherit binding/memory/variables immediately when DSH forks a seeded session
    disposers.push(
      safeRegister(paths, 'event:session/created', () =>
        eventCtx.on!('session/created', (session: unknown) => {
          if (disposed || !isPlainObject(session)) return
          try {
            const header = isPlainObject(session.header) ? session.header : null
            const isSeeded = header?.isSeeded === true || session.isSeeded === true
            const sid =
              typeof session.id === 'string' && session.id.trim()
                ? session.id.trim()
                : typeof header?.id === 'string'
                  ? header.id.trim()
                  : ''
            if (!isSeeded || !sid) return
            const inherited = tryInheritForkedSession(
              ctx,
              paths,
              sessionStore,
              libraryStore,
              sid,
              session,
            )
            if (inherited) {
              appendPluginLog(
                paths,
                'INFO',
                `Inherited Tavern binding/state onto forked session ${sid} (card=${inherited.cardId ?? 'none'})`,
              )
            }
          } catch (err) {
            appendPluginLog(paths, 'WARN', 'session/created fork inheritance check failed', err)
          }
        }),
      ),
    )

    // B. Capture claimed user input BEFORE systemPrompt.assemble() so worldbook keywords trigger on the exact turn
    disposers.push(
      safeRegister(paths, 'event:agent/inbox/claimed', () =>
        eventCtx.on!('agent/inbox/claimed', (arg: unknown) => {
          if (disposed || !isPlainObject(arg)) return
          try {
            const agentObj = isPlainObject(arg.agent) ? arg.agent : null
            const sessionObj =
              agentObj && isPlainObject(agentObj.session) ? agentObj.session : null
            const header =
              sessionObj && isPlainObject(sessionObj.header) ? sessionObj.header : null
            const sidRaw = sessionObj?.id ?? header?.id ?? agentObj?.id ?? arg.sessionId ?? ''
            const sessionId = typeof sidRaw === 'string' ? sidRaw.trim() : ''
            if (!sessionId) return

            const msg = isPlainObject(arg.message) ? arg.message : null
            if (!msg) return
            const source = isPlainObject(msg.source) ? msg.source : null
            const sourceKind = typeof source?.kind === 'string' ? source.kind : ''
            if (
              sourceKind === 'runtime-context' ||
              sourceKind === 'time-context' ||
              sourceKind === 'skill-catalog'
            ) {
              return
            }

            const text = extractTextBlocks(msg.content)
            if (text) {
              runtime.pendingClaimedBySession.set(sessionId, { text, at: Date.now() })
            }
          } catch {
            // Non-fatal
          }
        }),
      ),
    )

    // C. Request a fresh request series (replacing node-0 system prompt) ONLY when Tavern binding/config changed
    //    or duplicate in-history system nodes exist. Strictly NEVER mutates `decision.messages`!
    disposers.push(
      safeRegister(paths, 'event:agent/pre-step', () =>
        eventCtx.on!('agent/pre-step', async (stepCtx: unknown, next?: unknown) => {
          const invokeNext =
            typeof next === 'function'
              ? (next as () => Promise<unknown>)
              : async () => ({ kind: 'enter', messages: [] })

          if (disposed || !isPlainObject(stepCtx)) {
            return invokeNext()
          }

          let needsRebaseline = false
          try {
            const { sessionId, parentSessionId, sessionObj } =
              extractSessionIdsFromContext(stepCtx)
            if (sessionId) {
              if (Array.isArray(stepCtx.messages) && !runtime.pendingClaimedBySession.has(sessionId)) {
                for (let i = stepCtx.messages.length - 1; i >= 0; i--) {
                  const m = stepCtx.messages[i]
                  if (!isPlainObject(m)) continue
                  const src = isPlainObject(m.source) ? m.source : null
                  const sk = typeof src?.kind === 'string' ? src.kind : ''
                  if (
                    sk === 'runtime-context' ||
                    sk === 'time-context' ||
                    sk === 'skill-catalog'
                  ) {
                    continue
                  }
                  const txt = extractTextBlocks(m.content)
                  if (txt) {
                    runtime.pendingClaimedBySession.set(sessionId, { text: txt, at: Date.now() })
                    break
                  }
                }
              }

              const binding = resolveEffectiveBinding(
                ctx,
                paths,
                sessionStore,
                libraryStore,
                sessionId,
                parentSessionId,
              )
              const config = libraryStore.getConfig()
              const stamp = computeBindingPromptStamp(binding, config)
              const prevStamp = runtime.lastAppliedPromptStamp.get(sessionId)
              const sysInfo = inspectExistingSystemNodes(sessionObj)

              if (
                sysInfo.total > 0 &&
                ((prevStamp !== undefined && prevStamp !== stamp) ||
                  (prevStamp === undefined &&
                    binding.updatedAt > 0 &&
                    binding.updatedAt > sysInfo.latestTime) ||
                  (binding.enabled && sysInfo.nonEmpty >= 2))
              ) {
                needsRebaseline = true
              }

              runtime.lastAppliedPromptStamp.set(sessionId, stamp)
            }
          } catch (err) {
            appendPluginLog(paths, 'WARN', 'agent/pre-step prompt-stamp check failed', err)
          }

          const decision = await invokeNext()
          if (needsRebaseline && isPlainObject(decision) && decision.kind === 'enter') {
            return { ...decision, startsRequestSeries: true }
          }
          return decision
        }),
      ),
    )

    disposers.push(
      safeRegister(paths, 'event:session/event', () =>
        eventCtx.on!('session/event', (arg1: unknown, arg2?: unknown) => {
          if (disposed) return
          try {
            let subjectObj: Record<string, unknown> | null = null
            let eventObj: Record<string, unknown> | null = null

            if (isPlainObject(arg2)) {
              subjectObj = isPlainObject(arg1) ? arg1 : null
              eventObj = arg2
            } else if (isPlainObject(arg1)) {
              // Single-arg mock compatibility: listener(event)
              eventObj = arg1
              if (isPlainObject(arg1.session)) {
                subjectObj = arg1.session
              }
            }

            if (!eventObj || eventObj.type !== 'turn/end') return

            const eventData = isPlainObject(eventObj.data) ? eventObj.data : null
            const subjectHeader =
              subjectObj && isPlainObject(subjectObj.header) ? subjectObj.header : null
            const sidRaw =
              subjectObj?.id ??
              subjectHeader?.id ??
              eventObj.sessionId ??
              eventData?.sessionId ??
              ''
            const sessionId = typeof sidRaw === 'string' ? sidRaw.trim() : ''
            if (!sessionId) return

            runtime.pendingClaimedBySession.delete(sessionId)

            const rawReason = eventData?.reason ?? eventObj.reason
            if (!isSummarizableTurnEndReason(rawReason)) return

            if (inFlightSummaries.has(sessionId)) return

            const lastFailureAt = failureCooldowns.get(sessionId)
            if (
              lastFailureAt !== undefined &&
              Date.now() - lastFailureAt < AUTO_SUMMARY_RETRY_COOLDOWN_MS
            ) {
              return
            }

            const parentRaw =
              subjectHeader?.parentSession ??
              subjectHeader?.parentSessionId ??
              subjectHeader?.parentId ??
              subjectObj?.parentSession ??
              subjectObj?.parentSessionId ??
              eventObj.parentSession ??
              eventObj.parentSessionId ??
              null
            const parentSessionId =
              typeof parentRaw === 'string' && parentRaw.trim() ? parentRaw.trim() : null

            const binding = resolveEffectiveBinding(
              ctx,
              paths,
              sessionStore,
              libraryStore,
              sessionId,
              parentSessionId,
            )
            if (!binding.enabled) return

            const config = libraryStore.getConfig()
            if (config.summaryLlm?.autoSummary !== true) return

            const rawInterval = Number(config.summaryLlm.autoSummaryInterval)
            const interval = Math.max(
              1,
              Math.round(Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : 20),
            )

            const controller = new AbortController()
            inFlightSummaries.add(sessionId)
            activeControllers.set(sessionId, controller)

            void (async () => {
              try {
                if (disposed || controller.signal.aborted) return

                // 1. Best-effort drain of DSH write-behind persistence so disk log has the closing turn
                const sessionsSvc = getCtxService<Record<string, unknown>>(ctx, 'sessions')
                let flushTarget: unknown = subjectObj
                if (!flushTarget && sessionsSvc && typeof sessionsSvc.get === 'function') {
                  try {
                    flushTarget = (sessionsSvc.get as (id: string) => unknown)(sessionId)
                  } catch {
                    // ignore optional lookup error
                  }
                }
                if (flushTarget && sessionsSvc && typeof sessionsSvc.flush === 'function') {
                  try {
                    await (sessionsSvc.flush as (s: unknown) => Promise<void>)(flushTarget)
                  } catch {
                    // Non-fatal: continue with available on-disk session log
                  }
                }

                if (disposed || controller.signal.aborted) return

                // 2. Read messages consistently from disk first (matches summary-service.ts even
                //    after DSH compaction); fall back to live messages only if disk log is absent/empty
                const diskMessages = readSessionTextMessages(paths.sessionsRoot, sessionId)
                const messages =
                  diskMessages.length > 0
                    ? diskMessages
                    : extractMessagesFromLiveSession(ctx, sessionId, subjectObj)
                if (messages.length === 0) return

                const memory = sessionStore.getMemory(sessionId)
                let unsummarizedAssistantCount = 0
                for (const msg of messages) {
                  if (msg.role === 'assistant' && msg.floor > memory.lastSummarizedFloor) {
                    unsummarizedAssistantCount++
                  }
                }
                if (unsummarizedAssistantCount < interval) return

                if (disposed || controller.signal.aborted) return

                const result = await summarizeSessionMemory(
                  paths,
                  libraryStore,
                  sessionStore,
                  sessionId,
                  {
                    signal: controller.signal,
                    messages,
                  },
                )
                failureCooldowns.delete(sessionId)
                appendPluginLog(
                  paths,
                  'INFO',
                  `Auto-summary completed for ${sessionId} (floor=${result.memory.lastSummarizedFloor}, items=${result.memory.items.length})`,
                )
              } catch (err) {
                if (disposed || controller.signal.aborted) return
                failureCooldowns.set(sessionId, Date.now())
                appendPluginLog(paths, 'WARN', `Auto-summary failed for ${sessionId}`, err)
              } finally {
                inFlightSummaries.delete(sessionId)
                if (activeControllers.get(sessionId) === controller) {
                  activeControllers.delete(sessionId)
                }
              }
            })()
          } catch (err) {
            appendPluginLog(paths, 'WARN', 'session/event auto-summary hook failed', err)
          }
        }),
      ),
    )
  }

  return () => {
    if (disposed) return
    disposed = true
    for (const controller of activeControllers.values()) {
      try {
        controller.abort(new Error('Tavern plugin disposed'))
      } catch {
        // ignore abort errors
      }
    }
    activeControllers.clear()
    inFlightSummaries.clear()
    failureCooldowns.clear()
    while (disposers.length > 0) {
      const dispose = disposers.pop()
      try {
        dispose?.()
      } catch {
        // ignore disposal errors
      }
    }
  }
}
