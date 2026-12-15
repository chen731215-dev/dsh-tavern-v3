/**
 * Experimental request-layer interceptors (opt-in).
 *
 * DSH intentionally makes the outgoing request a pure function of the session log: the
 * `agent/request` hook may only change call controls, and a loop-built `llm/stream`
 * request arrives deep-frozen ("listeners read it, never rewrite it"). SillyTavern presets
 * (especially SPreset presets like 小猫之神 / Meowssiah 2.1.7) rely on:
 *  1) stripping hidden CoT & historical DSH coding context and applying `promptOnly` regexes,
 *  2) splitting pre-history vs post-history (`@slot:chatHistory`) and in-chat depth injections,
 *  3) wrapping context & history into a `context` + `soliumbra_reply` tool-call channel,
 *  4) lowering native provider `reasoningEffort` so the model doesn't self-refuse in native CoT.
 *
 * This module reproduces that behaviour cleanly inside the `llm/stream` waterfall via
 * `llm.prepareCall(controls, signal, configure).stream(rewrittenRequest)` without patching DSH:
 *  - skips auxiliary calls (`options.purpose` set, e.g. session title / compaction);
 *  - marks nested requests in a `WeakSet` so they pass straight to the adapter without recursion;
 *  - safely lowers `reasoningEffort` via `prepareCall`'s `configure(controls, modelInfo)` callback;
 *  - folds pseudo-tool responses back into plain `text` blocks and cleans `finish` / `replayState`.
 */

import {
  applyStPromptLayout,
  buildChatSquashRequest,
  buildPseudoReplyTool,
  buildSpresetToolChannelRequest,
  buildSystemPrompt,
  classifyStreamOutcome,
  convertPseudoToolStream,
  rewriteRequestHistory,
  summarizeRewriteRequest,
  type RewriteMessageLike,
  type ScanMessage,
  type StreamChunkLike,
} from '../core/index'
import {
  appendPluginLog,
  extractTextBlocks,
  type ExtStore,
  type LibraryStore,
  type SessionStore,
  type TavernPaths,
} from '../storage/index'
import {
  detectSessionAgentPreset,
  isTavernAgentPresetId,
  resolveEffectiveBinding,
  resolveSessionResources,
} from './session-resolver'
import type { TavernExtensionRegistry } from './extension-registry'
import type { RequestTraceStore } from './request-trace'

export interface LlmInterceptorDeps {
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
  extStore?: ExtStore
  extensionRegistry?: TavernExtensionRegistry
  requestTraceStore?: RequestTraceStore
}

type ConfigureCallLike = (
  controls: Record<string, unknown>,
  modelInfo: Record<string, unknown>,
) => Record<string, unknown>

interface LlmStreamContextLike {
  llm?: {
    prepareCall?: (
      config: Record<string, unknown>,
      signal?: unknown,
      configure?: ConfigureCallLike,
    ) => Promise<{
      config?: Record<string, unknown>
      stream?: (options: unknown) => AsyncIterable<StreamChunkLike>
    }>
  }
  on?: (
    event: string,
    listener: (...args: unknown[]) => unknown,
    options?: { prepend?: boolean },
  ) => (() => void) | void
}

const NATIVE_STOP_SUPPORTED_PROVIDER_RE = /^deepseek(?:-official|-account|-api-key)?$/i
const WEB_TOOL_NAME_RE = /^web[_-]?(?:search|fetch)$/i

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message))
}

function extractChatMessagesFromRequest(messages: RewriteMessageLike[]): ScanMessage[] {
  const out: ScanMessage[] = []
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue
    const text =
      typeof m.content === 'string'
        ? m.content.trim()
        : extractTextBlocks(m.content)
    if (text) {
      out.push({ role: m.role, text })
    }
  }
  return out
}

function createCallConfigurator(
  suppressReasoning: boolean,
  onClampedMaxTokens?: (clamped: number) => void,
): ConfigureCallLike {
  return (controls, modelInfo) => {
    let next: Record<string, unknown> = controls

    // Clamp overly large ST preset `max_tokens` (e.g. 30000 / 65535) to the route's advertised
    // `defaultMaxTokens` ceiling so 8K/16K models never reject the request with HTTP 400.
    const modelMaxTokens =
      typeof modelInfo?.defaultMaxTokens === 'number' &&
      Number.isFinite(modelInfo.defaultMaxTokens) &&
      modelInfo.defaultMaxTokens > 0
        ? Math.round(modelInfo.defaultMaxTokens)
        : undefined
    if (
      modelMaxTokens !== undefined &&
      typeof controls.maxTokens === 'number' &&
      controls.maxTokens > modelMaxTokens
    ) {
      onClampedMaxTokens?.(modelMaxTokens)
      next = { ...next, maxTokens: modelMaxTokens }
    }

    if (!suppressReasoning) return next

    const reasoning = isPlainObject(modelInfo?.reasoning) ? modelInfo.reasoning : null
    const efforts = reasoning && Array.isArray(reasoning.efforts) ? reasoning.efforts : null
    if (!efforts || efforts.length === 0) {
      const copy = { ...next }
      delete copy.reasoningEffort
      return copy
    }
    const offEntry = efforts.find(
      (e) => isPlainObject(e) && typeof e.id === 'string' && /^(?:off|none|disabled|0)$/i.test(e.id),
    )
    const lowest = offEntry ?? efforts[0]
    const lowestId = isPlainObject(lowest) && typeof lowest.id === 'string' ? lowest.id : undefined
    if (!lowestId) return next
    return { ...next, reasoningEffort: lowestId }
  }
}

interface StreamObserveMeta {
  sessionId: string
  provider?: string
  model?: string
  maxTokens?: number
  clampedMaxTokens?: number
  signal?: unknown
}

async function* observeStreamForDiagnostics(
  source: AsyncIterable<StreamChunkLike>,
  meta: StreamObserveMeta,
  traceStore: RequestTraceStore | undefined,
): AsyncIterable<StreamChunkLike> {
  if (!traceStore || !meta.sessionId) {
    yield* source
    return
  }
  const startedAt = Date.now()
  let emittedChars = 0
  let emittedToolCalls = 0
  let sawFinishChunk = false
  let finishReason: unknown = undefined
  let streamError: unknown = undefined
  const sawDeltaForBlock = new Set<number>()

  try {
    for await (const chunk of source) {
      if (chunk && typeof chunk === 'object') {
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.length > 0) {
          emittedChars += chunk.text.length
          if (typeof chunk.index === 'number') sawDeltaForBlock.add(chunk.index)
        } else if (
          chunk.type === 'block-end' &&
          chunk.block?.type === 'text' &&
          typeof chunk.block.text === 'string' &&
          chunk.block.text.length > 0
        ) {
          if (typeof chunk.index !== 'number' || !sawDeltaForBlock.has(chunk.index)) {
            emittedChars += chunk.block.text.length
          }
        } else if (
          (chunk.type === 'block-start' && chunk.blockType === 'tool-call') ||
          (chunk.type === 'block-end' && chunk.block?.type === 'tool-call')
        ) {
          emittedToolCalls += 1
        } else if (chunk.type === 'finish') {
          sawFinishChunk = true
          if (chunk.reason !== undefined) finishReason = chunk.reason
        } else if (chunk.type === 'error') {
          streamError = (chunk as Record<string, unknown>).error ?? (chunk as Record<string, unknown>).failure ?? chunk
        }
      }
      yield chunk
    }
  } catch (err) {
    streamError = err
    throw err
  } finally {
    try {
      const diag = classifyStreamOutcome({
        sessionId: meta.sessionId,
        source: 'llm-stream',
        finishReason,
        error: streamError,
        emittedChars,
        emittedToolCalls,
        sawFinishChunk,
        durationMs: Date.now() - startedAt,
        provider: meta.provider,
        model: meta.model,
        maxTokens: meta.maxTokens,
        clampedMaxTokens: meta.clampedMaxTokens,
      })
      traceStore.recordDiagnostic(diag)
    } catch {
      // Diagnostic capture must never disturb stream teardown
    }
  }
}

function resolveEnabledSessionMeta(
  ctx: unknown,
  options: unknown,
  deps: LlmInterceptorDeps,
): StreamObserveMeta | null {
  if (!isPlainObject(options)) return null
  if (typeof options.purpose === 'string' && options.purpose.length > 0) return null
  const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : ''
  if (!sessionId) return null
  const binding = resolveEffectiveBinding(
    ctx,
    deps.paths,
    deps.sessionStore,
    deps.libraryStore,
    sessionId,
    null,
  )
  if (!binding.enabled) return null
  const maxTokens =
    typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens)
      ? Math.round(options.maxTokens)
      : undefined
  return {
    sessionId,
    provider: typeof options.provider === 'string' ? options.provider : undefined,
    model: typeof options.model === 'string' ? options.model : undefined,
    maxTokens,
    signal: options.signal,
  }
}

/**
 * Mount the experimental interceptors. Safe to call on any host: without an `llm` service
 * (or without `inject`) it quietly registers nothing.
 */
export function registerLlmInterceptors(ctx: unknown, deps: LlmInterceptorDeps): () => void {
  const { paths, libraryStore, sessionStore } = deps
  const disposers: Array<() => void> = []
  const ownRequests = new WeakSet<object>()
  const loggedSessions = new Set<string>()

  const root = ctx as { inject?: (names: string[], cb: (sub: unknown) => void) => unknown }
  if (typeof root.inject !== 'function') return () => {}

  try {
    root.inject(['llm'], (sub: unknown) => {
      const subCtx = sub as LlmStreamContextLike
      if (!subCtx || typeof subCtx.on !== 'function' || !subCtx.llm?.prepareCall) {
        appendPluginLog(paths, 'INFO', 'llm service present but has no prepareCall(); request rewrite disabled')
        return
      }
      try {
        const off = subCtx.on(
          'llm/stream',
          async function* (options: unknown, next: unknown) {
            // Cordis waterfalls hand `next()` back synchronously and allow exactly ONE call,
            // so memoize it and never touch it again once a fallback has been taken.
            let nextUsed = false
            const takeNext = (): AsyncIterable<StreamChunkLike> | null => {
              if (nextUsed) return null
              nextUsed = true
              if (typeof next !== 'function') return null
              const raw = (next as () => unknown)()
              if (!raw || typeof (raw as AsyncIterable<StreamChunkLike>)[Symbol.asyncIterator] !== 'function') {
                return null
              }
              return raw as AsyncIterable<StreamChunkLike>
            }

            // Our own nested dispatch: hand straight to the adapter.
            if (isPlainObject(options) && ownRequests.has(options)) {
              const passthrough = takeNext()
              if (passthrough) yield* passthrough
              return
            }

            let plan: RewritePlan | null = null
            try {
              plan = buildPlan(subCtx, options, deps, loggedSessions)
            } catch (err) {
              appendPluginLog(paths, 'WARN', 'llm/stream plan failed; using logged request', err)
            }
            if (!plan) {
              const passthroughMeta = resolveEnabledSessionMeta(subCtx, options, deps)
              if (passthroughMeta) {
                recordPassthroughTrace(subCtx, options, deps)
              }
              const passthrough = takeNext()
              if (passthrough) {
                const extWrapped =
                  passthroughMeta && deps.extensionRegistry?.hasStreamTransformers()
                    ? deps.extensionRegistry.wrapStreamTransformers(passthrough, {
                        sessionId: passthroughMeta.sessionId,
                        provider: passthroughMeta.provider,
                        model: passthroughMeta.model,
                      })
                    : passthrough
                if (passthroughMeta && deps.requestTraceStore) {
                  yield* observeStreamForDiagnostics(extWrapped, passthroughMeta, deps.requestTraceStore)
                } else {
                  yield* extWrapped
                }
              }
              return
            }

            let dispatched: AsyncIterable<StreamChunkLike> | null = null
            let clampedMaxTokens: number | undefined
            try {
              const signal = isPlainObject(options) ? options.signal : undefined
              const needsConfigure = plan.suppressReasoning || typeof plan.controls.maxTokens === 'number'
              const configure = needsConfigure
                ? createCallConfigurator(plan.suppressReasoning, (n) => {
                    clampedMaxTokens = n
                  })
                : undefined
              const call = configure
                ? await subCtx.llm!.prepareCall!(plan.controls, signal, configure)
                : await subCtx.llm!.prepareCall!(plan.controls, signal)
              if (typeof call.stream === 'function') {
                // Strip control scalars from the original options BEFORE spreading `call.config`
                // so a lowered/omitted `reasoningEffort` or `stop` never conflicts with `callConfigEquals`.
                const {
                  reasoningEffort: _re,
                  temperature: _temp,
                  maxTokens: _max,
                  stop: _stop,
                  ...baseOptions
                } = options as Record<string, unknown>
                let request: Record<string, unknown> = {
                  ...baseOptions,
                  ...(call.config ?? {}),
                  ...plan.overrides,
                }
                if (deps.extensionRegistry?.hasRequestTransformers()) {
                  request = await deps.extensionRegistry.applyRequestTransformers(request, {
                    sessionId: plan.traceMeta.sessionId,
                    provider: plan.traceMeta.provider,
                    model: plan.traceMeta.model,
                    modeLabel: plan.traceMeta.modeLabel,
                  })
                }
                if (deps.requestTraceStore) {
                  try {
                    const finalMessages = Array.isArray(request.messages)
                      ? (request.messages as RewriteMessageLike[])
                      : []
                    const finalTools = Array.isArray(request.tools) ? request.tools : []
                    deps.requestTraceStore.record(
                      summarizeRewriteRequest({
                        id: `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                        sessionId: plan.traceMeta.sessionId,
                        provider: plan.traceMeta.provider,
                        model: plan.traceMeta.model,
                        mode: plan.traceMeta.modeLabel,
                        rewriteActive: true,
                        suppressedReasoning: plan.suppressReasoning,
                        clampedMaxTokens,
                        originalMessageCount: plan.traceMeta.originalMessageCount,
                        droppedContextCount: plan.traceMeta.droppedContextCount,
                        strippedBlocks: plan.traceMeta.strippedBlocks,
                        appliedPromptRuleIds: plan.traceMeta.appliedPromptRuleIds,
                        tools: finalTools,
                        messages: finalMessages,
                      }),
                    )
                  } catch {
                    // Never let diagnostic tracing affect LLM dispatch
                  }
                }
                ownRequests.add(request)
                const rawStream = call.stream(request) as unknown
                dispatched =
                  rawStream && typeof (rawStream as PromiseLike<unknown>).then === 'function'
                    ? ((await (rawStream as Promise<unknown>)) as AsyncIterable<StreamChunkLike>)
                    : (rawStream as AsyncIterable<StreamChunkLike>)
              }
            } catch (err) {
              if (isAbortError(err)) {
                deps.requestTraceStore?.recordDiagnostic(
                  classifyStreamOutcome({
                    sessionId: plan.traceMeta.sessionId,
                    source: 'llm-stream',
                    error: err,
                    emittedChars: 0,
                    sawFinishChunk: false,
                    provider: plan.traceMeta.provider,
                    model: plan.traceMeta.model,
                    maxTokens:
                      typeof plan.controls.maxTokens === 'number' ? plan.controls.maxTokens : undefined,
                    clampedMaxTokens,
                  }),
                )
                throw err
              }
              appendPluginLog(paths, 'WARN', 'llm/stream rewrite dispatch failed; using logged request', err)
            }

            const observeMeta: StreamObserveMeta = {
              sessionId: plan.traceMeta.sessionId,
              provider: plan.traceMeta.provider,
              model: plan.traceMeta.model,
              maxTokens: typeof plan.controls.maxTokens === 'number' ? plan.controls.maxTokens : undefined,
              clampedMaxTokens,
              signal: isPlainObject(options) ? options.signal : undefined,
            }

            if (!dispatched) {
              const passthrough = takeNext()
              if (passthrough) {
                yield* observeStreamForDiagnostics(passthrough, observeMeta, deps.requestTraceStore)
              }
              return
            }

            const foldedStream = plan.pseudoToolName
              ? convertPseudoToolStream(dispatched, plan.pseudoToolName)
              : dispatched
            const outputStream = deps.extensionRegistry?.hasStreamTransformers()
              ? deps.extensionRegistry.wrapStreamTransformers(foldedStream, {
                  sessionId: observeMeta.sessionId,
                  provider: observeMeta.provider,
                  model: observeMeta.model,
                })
              : foldedStream
            yield* observeStreamForDiagnostics(outputStream, observeMeta, deps.requestTraceStore)
          },
          { prepend: true },
        )
        if (typeof off === 'function') disposers.push(off)
      } catch (err) {
        appendPluginLog(paths, 'WARN', 'llm/stream interceptor registration failed', err)
      }
    })
  } catch (err) {
    appendPluginLog(paths, 'WARN', 'ctx.inject(llm) failed; request rewrite disabled', err)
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

interface RewritePlan {
  controls: Record<string, unknown>
  overrides: Record<string, unknown>
  pseudoToolName: string
  suppressReasoning: boolean
  traceMeta: {
    sessionId: string
    provider: string
    model: string
    modeLabel: string
    originalMessageCount: number
    droppedContextCount: number
    strippedBlocks: number
    appliedPromptRuleIds: string[]
  }
}

function recordPassthroughTrace(ctx: unknown, options: unknown, deps: LlmInterceptorDeps): void {
  if (!deps.requestTraceStore || !isPlainObject(options)) return
  try {
    if (typeof options.purpose === 'string' && options.purpose.length > 0) return
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId : ''
    if (!sessionId) return
    const binding = resolveEffectiveBinding(
      ctx,
      deps.paths,
      deps.sessionStore,
      deps.libraryStore,
      sessionId,
      null,
    )
    if (!binding.enabled) return
    const messages = Array.isArray(options.messages) ? (options.messages as RewriteMessageLike[]) : []
    deps.requestTraceStore.record(
      summarizeRewriteRequest({
        id: `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        sessionId,
        provider: typeof options.provider === 'string' ? options.provider : '',
        model: typeof options.model === 'string' ? options.model : '',
        mode: 'passthrough',
        rewriteActive: false,
        suppressedReasoning: false,
        originalMessageCount: messages.length,
        droppedContextCount: 0,
        strippedBlocks: 0,
        appliedPromptRuleIds: [],
        tools: Array.isArray(options.tools) ? options.tools : [],
        messages,
      }),
    )
  } catch {
    // Never let tracing affect passthrough
  }
}

function buildPlan(
  ctx: unknown,
  options: unknown,
  deps: LlmInterceptorDeps,
  loggedSessions: Set<string>,
): RewritePlan | null {
  const { paths, libraryStore, sessionStore } = deps
  if (!isPlainObject(options)) return null

  // Never intercept auxiliary DSH calls (session titles, compaction, etc.).
  if (typeof options.purpose === 'string' && options.purpose.length > 0) return null

  const config = libraryStore.getConfig()
  if (!config.experimentalRequestRewrite) return null

  const provider = typeof options.provider === 'string' ? options.provider : ''
  const model = typeof options.model === 'string' ? options.model : ''
  const sessionId = typeof options.sessionId === 'string' ? options.sessionId : ''
  if (!provider || !model || !sessionId) return null

  const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, null)
  if (!binding.enabled) return null

  const resources = resolveSessionResources(binding, libraryStore)
  const rules = config.requestRewritePromptOnly ? resources.activeRegexRules : []
  const rawMessages = Array.isArray(options.messages) ? (options.messages as RewriteMessageLike[]) : []

  // 1. Clean conversation history (strip DSH coding contexts, reasoning blocks, CoT tags, promptOnly regex).
  const rewritten = rewriteRequestHistory(rawMessages, {
    stripCot: config.requestRewriteStripCot,
    dropReasoningBlocks: true,
    stripDshContext: config.tavernPromptIsolation,
    rules,
  })

  let workingMessages = rewritten.messages
  let changed = rewritten.changed
  const overrides: Record<string, unknown> = {}

  // 2. Build ST prompt layout when session has RP assets (needed for SPreset mode or ST history split).
  const persistedExtInjections = deps.extStore?.listPromptInjections(sessionId) ?? []
  const hasDynamicPromptProviders = Boolean(
    deps.extensionRegistry && deps.extensionRegistry.getCapabilities().middlewareCounts.promptProviders > 0,
  )
  const hasRpAssets = Boolean(
    resources.card ||
      resources.writingPreset ||
      resources.worldbooks.length > 0 ||
      binding.authorNote.trim() ||
      (config.nsfwEnabled && config.nsfwPrompt.trim()) ||
      persistedExtInjections.length > 0 ||
      hasDynamicPromptProviders,
  )
  let stLayout: ReturnType<typeof buildSystemPrompt>['stLayout'] = undefined
  if (hasRpAssets) {
    const chatMessages = extractChatMessagesFromRequest(workingMessages)
    let lastUserMessage = ''
    let lastCharMessage = ''
    for (let i = chatMessages.length - 1; i >= 0; i--) {
      const m = chatMessages[i]!
      if (!lastUserMessage && m.role === 'user') lastUserMessage = m.text
      else if (!lastCharMessage && m.role === 'assistant') lastCharMessage = m.text
      if (lastUserMessage && lastCharMessage) break
    }
    const scanSlice =
      config.worldbookScanDepth > 0
        ? chatMessages.slice(-Math.max(config.worldbookScanDepth, 12))
        : chatMessages
    const recentText = chatMessages
      .slice(-12)
      .map((m) => m.text)
      .join('\n\n')
    const variables = sessionStore.getVariables(sessionId, resources.card?.initvarData ?? null).state
    const memory = sessionStore.getMemory(sessionId)
    const isZeroToolPreset = isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId))
    const extensionInjections = deps.extensionRegistry
      ? deps.extensionRegistry.collectEffectiveInjections(sessionId, {
          sessionId,
          cardId: binding.cardId,
          writingPresetId: binding.writingPresetId,
          variables,
          recentMessages: chatMessages.slice(-12).map((m, i) => ({
            role: m.role,
            text: m.text,
            floor: i + 1,
          })),
        })
      : persistedExtInjections

    stLayout = buildSystemPrompt({
      card: resources.card,
      persona: resources.persona,
      worldbooks: resources.worldbooks,
      writingPreset: resources.writingPreset,
      binding,
      config,
      memory,
      variables,
      recentText,
      recentMessages: scanSlice,
      lastUserMessage,
      lastCharMessage,
      isZeroToolPreset,
      extensionInjections,
    }).stLayout
  }

  const manualPseudoTool = String(config.pseudoReplyTool || '').trim()
  const useFullSpresetMode = Boolean(config.spresetAutoCompat && stLayout?.isSpresetMeowssiah)
  const useChatSquashMode = Boolean(
    !useFullSpresetMode && config.spresetAutoCompat && stLayout?.chatSquash?.enabled,
  )
  const allowAssistantPrefill = config.requestRewriteAllowPrefill === true
  let activePseudoToolName = ''
  let modeLabel = 'history-clean'

  if (useFullSpresetMode && stLayout) {
    // Mode A: Full Meowssiah / SPreset Tool-Channel wire format (`context` + `soliumbra_reply`).
    const spreset = buildSpresetToolChannelRequest(workingMessages, stLayout, {
      provider,
      model,
      toolName: manualPseudoTool || stLayout.detectedReplyTool || 'soliumbra_reply',
      originalMessages: rawMessages,
    })
    workingMessages = spreset.messages
    overrides.messages = spreset.messages
    overrides.tools = spreset.tools
    overrides.toolHistory = undefined
    activePseudoToolName = spreset.toolName
    modeLabel = `spreset-channel(${spreset.toolName})`
    changed = true
  } else if (useChatSquashMode && stLayout) {
    // Mode B: Full SPreset ChatSquash + Clewd `<regex order=N>` (e.g. Kemini Aether).
    const squashed = buildChatSquashRequest(workingMessages, stLayout, {
      provider,
      model,
      allowAssistantPrefill,
    })
    if (squashed.changed) {
      workingMessages = squashed.messages
      overrides.messages = squashed.messages
      modeLabel = `spreset-squash(${stLayout.clewdRegexRules?.length ?? 0}rx)`
      changed = true
    } else if (rewritten.changed) {
      overrides.messages = workingMessages
    }
    if (manualPseudoTool) {
      const schema = buildPseudoReplyTool(manualPseudoTool)
      overrides.tools = [schema]
      overrides.toolHistory = undefined
      activePseudoToolName = schema.name
      modeLabel += `+pseudo(${schema.name})`
      changed = true
    } else if (
      config.tavernPromptIsolation &&
      config.restrictCodingTools &&
      Array.isArray(options.tools) &&
      options.tools.length > 0
    ) {
      const filteredTools = config.allowWebSearchHint
        ? options.tools.filter(
            (t) => isPlainObject(t) && typeof t.name === 'string' && WEB_TOOL_NAME_RE.test(t.name),
          )
        : []
      if (filteredTools.length !== options.tools.length) {
        overrides.tools = filteredTools
        overrides.toolHistory = undefined
        changed = true
      }
    }
  } else {
    // Mode C: True ST pre/post-history & in-chat depth split (for all standard ST presets).
    if (
      config.requestRewriteSplitHistory &&
      stLayout &&
      (stLayout.postHistorySegments.length > 0 || stLayout.inChatInjections.length > 0)
    ) {
      const split = applyStPromptLayout(workingMessages, stLayout, {
        provider,
        model,
        allowAssistantPrefill,
      })
      if (split.changed) {
        workingMessages = split.messages
        overrides.messages = split.messages
        modeLabel = 'st-split'
        changed = true
      }
    } else if (rewritten.changed) {
      overrides.messages = workingMessages
    }

    if (manualPseudoTool) {
      const schema = buildPseudoReplyTool(manualPseudoTool)
      overrides.tools = [schema]
      overrides.toolHistory = undefined
      activePseudoToolName = schema.name
      modeLabel += `+pseudo(${schema.name})`
      changed = true
    } else if (
      config.tavernPromptIsolation &&
      config.restrictCodingTools &&
      Array.isArray(options.tools) &&
      options.tools.length > 0
    ) {
      // Strip DSH coding tools even when user forgot to pick the `tavern` DSH Agent Preset.
      const filteredTools = config.allowWebSearchHint
        ? options.tools.filter(
            (t) => isPlainObject(t) && typeof t.name === 'string' && WEB_TOOL_NAME_RE.test(t.name),
          )
        : []
      if (filteredTools.length !== options.tools.length) {
        overrides.tools = filteredTools
        overrides.toolHistory = undefined
        changed = true
      }
    }
  }

  const suppressReasoning = Boolean(
    config.requestRewriteSuppressReasoning ||
      (useFullSpresetMode && resources.writingPreset?.spresetMeta?.suppressNativeReasoning),
  )
  if (suppressReasoning && options.reasoningEffort !== undefined) {
    changed = true
  }

  if (!changed) return null

  if (!loggedSessions.has(sessionId)) {
    loggedSessions.add(sessionId)
    appendPluginLog(
      paths,
      'INFO',
      `Request rewrite active for ${sessionId} [${modeLabel}]: ${rewritten.strippedBlocks} hidden block(s), ${rewritten.droppedContextCount} DSH context(s), ${rewritten.appliedRuleIds.length} promptOnly rule(s)${activePseudoToolName ? `, pseudo tool ${activePseudoToolName}` : ''}${suppressReasoning ? ', suppressReasoning=on' : ''}`,
    )
  }

  const controls: Record<string, unknown> = {
    provider,
    model,
    ...(!suppressReasoning && options.reasoningEffort !== undefined
      ? { reasoningEffort: options.reasoningEffort }
      : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
    ...(Array.isArray(options.stop) && NATIVE_STOP_SUPPORTED_PROVIDER_RE.test(provider)
      ? { stop: options.stop }
      : {}),
  }

  return {
    controls,
    overrides,
    pseudoToolName: activePseudoToolName,
    suppressReasoning,
    traceMeta: {
      sessionId,
      provider,
      model,
      modeLabel,
      originalMessageCount: rawMessages.length,
      droppedContextCount: rewritten.droppedContextCount,
      strippedBlocks: rewritten.strippedBlocks,
      appliedPromptRuleIds: rewritten.appliedRuleIds,
    },
  }
}
