/**
 * Layer 3 — Resilient Cordis Prompt Sections & Turn-End Auto-Summary Lifecycle Hook.
 *
 * Registers inside `safeRegister` wrappers so an inactive context or missing optional
 * service NEVER blocks `/api/tavern` route registration:
 *  - `registerPromptHooks`:
 *      - `tavern:core`  (order: -900000) — full card/persona/worldbook/preset/memory/variables prompt
 *      - `tavern:nsfw`  (order: -1)      — user-owned NSFW slot (strictly OFF unless enabled & non-empty)
 *  - `registerSessionLifecycleHooks`:
 *      - `session/event` (`turn/end`)    — non-blocking background `autoSummary` trigger with reason gate,
 *                                          re-entrancy guard, failure cooldown, and disposal cancellation
 *
 * NOTE: Never mutates `agent/pre-step` `decision.messages` (which in DSH 0.2.2-rc.5 is the pending
 * inbox batch persisted into the session log).
 */

import { buildSystemPrompt } from '../core/index'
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
} from './session-resolver'
import { summarizeSessionMemory } from './summary-service'

const AUTO_SUMMARY_RETRY_COOLDOWN_MS = 60_000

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
              const messages = gatherSessionMessages(ctx, paths, sessionId, sessionObj)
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
              const messages = gatherSessionMessages(ctx, paths, sessionId, sessionObj)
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
 * Register session lifecycle hooks (`session/event` `turn/end` background auto-summary) directly on
 * the host context, independent of optional `systemPrompt` injection.
 *
 * Guarantees:
 *  - Gates `turn/end` strictly on `!reason || reason.kind === 'completed' || reason.kind === 'max-tokens'`
 *  - Best-effort flushes `ctx.sessions.flush(subjectObj)` before reading on-disk messages so floor
 *    numbering aligns 100% with `summary-service.ts` even after DSH compaction
 *  - Enforces per-session re-entrancy guard + 60s failure retry cooldown
 *  - Aborts in-flight summary tasks on disposal and never persists after plugin unload
 */
export function registerSessionLifecycleHooks(ctx: unknown, deps: PromptHooksDeps): () => void {
  const { paths, libraryStore, sessionStore } = deps
  const disposers: Array<() => void> = []
  const inFlightSummaries = new Set<string>()
  const activeControllers = new Map<string, AbortController>()
  const failureCooldowns = new Map<string, number>()
  let disposed = false

  const eventCtx = ctx as EventContextLike | null
  if (eventCtx && typeof eventCtx.on === 'function') {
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
            const rawReason = eventData?.reason ?? eventObj.reason
            if (!isSummarizableTurnEndReason(rawReason)) return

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
