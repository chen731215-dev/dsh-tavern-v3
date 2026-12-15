/**
 * Session & agent lifecycle hooks mounted on the host root context:
 *  - `session/created`      — automatic binding/memory/variables inheritance on forked sessions
 *  - `agent/inbox/claimed`  — captures current turn's user input before `systemPrompt.assemble`
 *  - `agent/pre-step`       — rebaselines system prompt on binding edits & isolates AGENTS.md/skills
 *  - `session/event`        — cleans up pending text & runs non-blocking background `autoSummary`
 */

import { classifyStreamOutcome, isUserAbortReason } from '../../core/index'
import {
  appendPluginLog,
  extractTextBlocks,
  getCtxService,
  readSessionTextMessages,
} from '../../storage/index'
import { resolveEffectiveBinding, tryInheritForkedSession } from '../session-resolver'
import { summarizeSessionMemory } from '../summary-service'
import {
  computeBindingPromptStamp,
  disposeAll,
  extractMessagesFromLiveSession,
  extractSessionIdsFromContext,
  getHookRuntimeState,
  inspectExistingSystemNodes,
  isDroppedContextMessage,
  isPlainObject,
  isSummarizableTurnEndReason,
  safeRegister,
  type EventContextLike,
  type PromptHooksDeps,
} from './session-utils'

const AUTO_SUMMARY_RETRY_COOLDOWN_MS = 60_000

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
            deps.extensionRegistry?.emit('session:created', {
              sessionId: sid,
              isSeeded,
              inherited: Boolean(inherited),
            })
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
              sourceKind === 'skill-catalog' ||
              sourceKind === 'agent-instructions'
            ) {
              return
            }

            const text = extractTextBlocks(msg.content)
            if (text) {
              runtime.pendingClaimedBySession.set(sessionId, { text, at: Date.now() })
              deps.requestTraceStore?.dismissDiagnostic(sessionId)
            }
          } catch {
            // Non-fatal
          }
        }),
      ),
    )

    // C. Request a fresh request series ONLY when Tavern binding/config changed or duplicate system nodes exist.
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
                    sk === 'skill-catalog' ||
                    sk === 'agent-instructions'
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
                  (binding.enabled && sysInfo.legacyNonEmpty >= 2))
              ) {
                needsRebaseline = true
              }

              runtime.lastAppliedPromptStamp.set(sessionId, stamp)
              if (binding.enabled) {
                deps.extensionRegistry?.emit('turn:before', {
                  sessionId,
                  cardId: binding.cardId,
                  writingPresetId: binding.writingPresetId,
                })
              }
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

    // D. Prompt isolation: drop workspace AGENTS.md and skill catalog from the admitted batch in Tavern sessions.
    disposers.push(
      safeRegister(paths, 'event:agent/pre-step:isolation', () =>
        eventCtx.on!(
          'agent/pre-step',
          async (stepCtx: unknown, next?: unknown) => {
            const invokeNext =
              typeof next === 'function'
                ? (next as () => Promise<unknown>)
                : async () => ({ kind: 'enter', messages: [] })
            const decision = await invokeNext()
            try {
              if (disposed || !isPlainObject(decision) || decision.kind !== 'enter') return decision
              const config = libraryStore.getConfig()
              if (!config.tavernPromptIsolation) return decision
              const { sessionId, parentSessionId } = extractSessionIdsFromContext(stepCtx)
              if (!sessionId) return decision
              const binding = resolveEffectiveBinding(
                ctx,
                paths,
                sessionStore,
                libraryStore,
                sessionId,
                parentSessionId,
              )
              if (!binding.enabled) return decision
              const messages = Array.isArray(decision.messages) ? decision.messages : []
              const kept = messages.filter((m) => !isDroppedContextMessage(m))
              if (kept.length === messages.length) return decision
              return { ...decision, messages: kept }
            } catch (err) {
              appendPluginLog(paths, 'WARN', 'agent/pre-step isolation filter failed', err)
              return decision
            }
          },
          { prepend: true },
        ),
      ),
    )

    // E. Turn-end cleanup & non-blocking background auto-summary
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

            // Record turn/end stream diagnostic fallback (or clear banner on user abort)
            if (binding.enabled && deps.requestTraceStore) {
              try {
                const recent = deps.requestTraceStore.getLatestDiagnostic(sessionId)
                const isFreshStreamDiag =
                  recent !== null &&
                  recent.source === 'llm-stream' &&
                  Date.now() - recent.timestamp < 5_000

                if (isUserAbortReason(rawReason)) {
                  deps.requestTraceStore.recordDiagnostic(
                    classifyStreamOutcome({
                      sessionId,
                      source: 'turn-end',
                      turnEndReason: rawReason,
                      emittedChars: isFreshStreamDiag ? recent.emittedChars : 0,
                      durationMs: isFreshStreamDiag ? recent.durationMs : 0,
                      provider: isFreshStreamDiag ? recent.provider : undefined,
                      model: isFreshStreamDiag ? recent.model : undefined,
                    }),
                  )
                } else {
                  const turnDiag = classifyStreamOutcome({
                    sessionId,
                    source: 'turn-end',
                    turnEndReason: rawReason,
                  })
                  if (!isFreshStreamDiag || (!recent.isAbnormal && turnDiag.isAbnormal)) {
                    deps.requestTraceStore.recordDiagnostic(turnDiag)
                  }
                }
              } catch {
                // Non-fatal diagnostic tracking
              }
            }

            if (!isSummarizableTurnEndReason(rawReason)) return

            // Decay TTL-bounded extension prompt injections (e.g. one-shot director events) & notify extensions
            if (binding.enabled) {
              try {
                const decayed = deps.extStore?.decaySessionPromptInjections(sessionId)
                if (decayed && decayed.removedKeys.length > 0) {
                  deps.extensionRegistry?.emit('prompt:injections-changed', {
                    sessionId,
                    injections: decayed.remaining,
                    removedKeys: decayed.removedKeys,
                  })
                }
                deps.extensionRegistry?.emit('turn:after', {
                  sessionId,
                  reason: rawReason,
                })
              } catch {
                // Non-fatal extension lifecycle hook
              }
            }

            if (inFlightSummaries.has(sessionId)) return

            const lastFailureAt = failureCooldowns.get(sessionId)
            if (
              lastFailureAt !== undefined &&
              Date.now() - lastFailureAt < AUTO_SUMMARY_RETRY_COOLDOWN_MS
            ) {
              return
            }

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
    disposeAll(disposers)
  }
}
