/**
 * Host root request-pipeline hooks:
 *  - `system-prompt/assemble` — blank DSH coding/agent sections & runtime contexts in Tavern sessions
 *  - `agent/request`          — forward imported ST preset temperature / maxTokens / native DeepSeek stop
 */

import { appendPluginLog, type LibraryStore, type SessionStore, type TavernPaths } from '../../storage/index'
import { resolveEffectiveBinding, resolveSessionResources } from '../session-resolver'
import {
  disposeAll,
  extractSessionIdsFromContext,
  isPlainObject,
  safeRegister,
  type EventContextLike,
  type PromptHooksDeps,
} from './session-utils'

/** Sections the Tavern plugin owns outright. */
const TAVERN_SECTION_PREFIX = 'tavern:'

/** Providers handled by DSH's native DeepSeek Messages adapter (the only built-in adapter supporting `stop`). */
const NATIVE_STOP_SUPPORTED_PROVIDER_RE = /^deepseek(?:-official|-account|-api-key)?$/i

interface AssembledSectionLike {
  name?: unknown
  order?: unknown
  text?: unknown
  complete?: unknown
  [key: string]: unknown
}

interface PromptAssemblyLike {
  sections?: unknown
  contexts?: unknown
  variables?: unknown
  [key: string]: unknown
}

/**
 * Prompt isolation for Tavern sessions: keep section names so incumbent-update retires old text,
 * blank every non-`tavern:*` section, and clear runtime-context snapshots.
 */
function filterTavernAssembly(
  ctx: unknown,
  paths: TavernPaths,
  libraryStore: LibraryStore,
  sessionStore: SessionStore,
  assembly: unknown,
  context: unknown,
  loggedOnce?: Set<string>,
  warnedCompleteOnce?: Set<string>,
): unknown {
  if (!isPlainObject(assembly)) return assembly
  const config = libraryStore.getConfig()
  if (!config.tavernPromptIsolation) return assembly

  const { sessionId, parentSessionId } = extractSessionIdsFromContext(context)
  if (!sessionId) return assembly
  const binding = resolveEffectiveBinding(
    ctx,
    paths,
    sessionStore,
    libraryStore,
    sessionId,
    parentSessionId,
  )
  if (!binding.enabled) return assembly

  const record = assembly as PromptAssemblyLike
  if (!Array.isArray(record.sections)) return assembly

  let changed = false
  let blockingCompleteSection: string | null = null
  const sections = (record.sections as AssembledSectionLike[]).map((section) => {
    if (!isPlainObject(section)) return section
    const name = typeof section.name === 'string' ? section.name : ''
    if (!name) return section
    if (name.startsWith(TAVERN_SECTION_PREFIX)) return section
    if (section.complete === true && !blockingCompleteSection) {
      blockingCompleteSection = name
    }
    if (typeof section.text === 'string' && section.text.length === 0) return section
    changed = true
    return { ...section, text: '' }
  })
  if (
    blockingCompleteSection &&
    !config.experimentalRequestRewrite &&
    (!warnedCompleteOnce || !warnedCompleteOnce.has(sessionId))
  ) {
    warnedCompleteOnce?.add(sessionId)
    appendPluginLog(
      paths,
      'WARN',
      `Tavern session ${sessionId} is using a DSH complete-prompt preset (section "${blockingCompleteSection}", complete=true, e.g. built-in "chat" mode); DSH 0.3.0 overwrites non-complete sections after assemble. Switch to the "standard" preset or enable experimentalRequestRewrite so Tavern prompts take effect.`,
    )
  }
  const hasContexts = Array.isArray(record.contexts) && record.contexts.length > 0
  if (hasContexts) changed = true
  if (!changed) return assembly
  if (loggedOnce && !loggedOnce.has(sessionId)) {
    loggedOnce.add(sessionId)
    appendPluginLog(
      paths,
      'INFO',
      `Tavern prompt isolation applied to ${sessionId} (DSH coding sections & runtime contexts emptied)`,
    )
  }
  return {
    ...record,
    sections,
    ...(hasContexts ? { contexts: [] } : {}),
  }
}

/**
 * Forward the imported ST preset's sampling scalars (`temperature`, `stop`, `max_tokens`)
 * to the request. Only forward `stop` to native DeepSeek routes (pi-ai throws UNSUPPORTED_OPTION).
 */
function applyPresetSampling(
  ctx: unknown,
  paths: TavernPaths,
  libraryStore: LibraryStore,
  sessionStore: SessionStore,
  config: Record<string, unknown>,
  payload: unknown,
): Record<string, unknown> {
  const pluginConfig = libraryStore.getConfig()
  if (!pluginConfig.presetSamplingEnabled) return config
  if (!isPlainObject(payload)) return config

  const { sessionId, parentSessionId } = extractSessionIdsFromContext(payload)
  if (!sessionId) return config

  const binding = resolveEffectiveBinding(
    ctx,
    paths,
    sessionStore,
    libraryStore,
    sessionId,
    parentSessionId,
  )
  if (!binding.enabled) return config

  const preset = resolveSessionResources(binding, libraryStore).writingPreset
  const sampling = preset?.sampling
  if (!sampling) return config

  const next: Record<string, unknown> = { ...config }
  if (typeof sampling.temperature === 'number' && Number.isFinite(sampling.temperature)) {
    next.temperature = Math.min(Math.max(sampling.temperature, 0), 2)
  }
  if (typeof sampling.maxTokens === 'number' && Number.isFinite(sampling.maxTokens) && sampling.maxTokens > 0) {
    next.maxTokens = Math.round(sampling.maxTokens)
  }
  const provider = typeof config.provider === 'string' ? config.provider : ''
  if (
    Array.isArray(sampling.stop) &&
    sampling.stop.length > 0 &&
    NATIVE_STOP_SUPPORTED_PROVIDER_RE.test(provider)
  ) {
    next.stop = sampling.stop.slice(0, 4)
  }
  return next
}

/**
 * Register request-pipeline hooks on the HOST root context.
 */
export function registerRequestPipelineHooks(ctx: unknown, deps: PromptHooksDeps): () => void {
  const { paths, libraryStore, sessionStore } = deps
  const disposers: Array<() => void> = []
  const loggedIsolation = new Set<string>()
  const warnedComplete = new Set<string>()
  const eventCtx = ctx as EventContextLike | null
  if (!eventCtx || typeof eventCtx.on !== 'function') return () => {}

  disposers.push(
    safeRegister(paths, 'event:system-prompt/assemble', () =>
      eventCtx.on!(
        'system-prompt/assemble',
        async (assembly: unknown, context: unknown, next: unknown) => {
          const delegate =
            typeof next === 'function' ? (next as () => Promise<unknown>) : async () => assembly
          const result = await delegate()
          try {
            return filterTavernAssembly(
              ctx,
              paths,
              libraryStore,
              sessionStore,
              result,
              context,
              loggedIsolation,
              warnedComplete,
            )
          } catch (err) {
            appendPluginLog(paths, 'WARN', 'system-prompt/assemble isolation failed', err)
            return result
          }
        },
        { prepend: true },
      ),
    ),
  )

  disposers.push(
    safeRegister(paths, 'event:agent/request', () =>
      eventCtx.on!('agent/request', async (payload: unknown, next: unknown) => {
        const delegate =
          typeof next === 'function' ? (next as () => Promise<Record<string, unknown>>) : async () => ({})
        const config = await delegate()
        try {
          return applyPresetSampling(ctx, paths, libraryStore, sessionStore, config, payload)
        } catch (err) {
          appendPluginLog(paths, 'WARN', 'agent/request sampling override failed', err)
          return config
        }
      }),
    ),
  )

  return () => disposeAll(disposers)
}
