/**
 * Cordis `systemPrompt` section registrations (`tavern:core` and `tavern:nsfw`).
 */

import { buildSystemPrompt } from '../../core/index'
import { appendPluginLog, getCtxService } from '../../storage/index'
import {
  detectSessionAgentPreset,
  isTavernAgentPresetId,
  resolveEffectiveBinding,
  resolveSessionResources,
} from '../session-resolver'
import {
  disposeAll,
  extractLastMessages,
  extractSessionIdsFromContext,
  gatherSessionMessages,
  getHookRuntimeState,
  safeRegister,
  syncVariablesFromMessages,
  withPendingClaimedUserMessage,
  type PromptHooksDeps,
  type SystemPromptServiceLike,
} from './session-utils'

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
              const scanSlice =
                config.worldbookScanDepth > 0
                  ? messages.slice(-Math.max(config.worldbookScanDepth, 12))
                  : messages
              const recentMessages = scanSlice.map((m) => ({ role: m.role, text: m.text }))
              const variables = syncVariablesFromMessages(
                sessionStore,
                sessionId,
                resources.card?.initvarData ?? null,
                messages,
              )
              const memory = sessionStore.getMemory(sessionId)
              const isZeroToolPreset = isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId))
              const extensionInjections = deps.extensionRegistry
                ? deps.extensionRegistry.collectEffectiveInjections(sessionId, {
                    sessionId,
                    cardId: binding.cardId,
                    writingPresetId: binding.writingPresetId,
                    variables,
                    recentMessages: messages.slice(-12),
                  })
                : deps.extStore
                  ? deps.extStore.listPromptInjections(sessionId)
                  : undefined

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
                recentMessages,
                lastUserMessage,
                lastCharMessage,
                isZeroToolPreset,
                extensionInjections,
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

  return () => disposeAll(disposers)
}
