/**
 * Layer 3 — Inspector & Debugging Lab HTTP Routes:
 *  - GET    /api/tavern/sessions/:sid/inspector  (live traces + worldbook trace + prompt stats)
 *  - DELETE /api/tavern/sessions/:sid/inspector  (clear in-memory traces for session)
 *  - POST   /api/tavern/inspector/lab            (interactive Regex + HUD + Semantic + EJS + Worldbook lab)
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  buildSystemPrompt,
  buildWorldbookHaystack,
  evaluateEjsTemplate,
  expandMacros,
  extractInteractiveOptions,
  extractSemanticTags,
  parseStatusFallback,
  traceRegexRules,
  traceWorldbookSelection,
  type EjsEvalContext,
  type InspectorLabRequest,
  type InspectorLabResponse,
  type MacroContext,
  type SessionInspectorResponse,
} from '../../core/index'
import { readSessionTextMessages } from '../../storage/index'
import {
  detectSessionAgentPreset,
  isTavernAgentPresetId,
  resolveEffectiveBinding,
  resolveSessionResources,
} from '../session-resolver'
import { MAX_BODY_DEFAULT, readJsonBody, sendOk, validateIdParam, type RouteDeps } from './http-utils'

export function buildSessionInspector(deps: RouteDeps, sessionId: string): SessionInspectorResponse {
  const { ctx, paths, libraryStore, sessionStore, requestTraceStore } = deps
  const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId)
  const resources = resolveSessionResources(binding, libraryStore)
  const config = libraryStore.getConfig()
  const messages = readSessionTextMessages(paths.sessionsRoot, sessionId)

  let lastUserMessage = ''
  let lastCharMessage = ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (!lastUserMessage && msg.role === 'user') lastUserMessage = msg.text
    else if (!lastCharMessage && msg.role === 'assistant') lastCharMessage = msg.text
    if (lastUserMessage && lastCharMessage) break
  }

  const recentText = messages
    .slice(-12)
    .map((m) => m.text)
    .join('\n\n')
  const scanSlice =
    config.worldbookScanDepth > 0
      ? messages.slice(-Math.max(config.worldbookScanDepth, 12))
      : messages
  const recentMessages = scanSlice.map((m) => ({ role: m.role, text: m.text }))

  const variables = sessionStore.getVariables(
    sessionId,
    resources.card?.initvarData ?? null,
    messages,
  )
  const memory = sessionStore.getMemory(sessionId)

  const promptPreview = buildSystemPrompt({
    card: resources.card,
    persona: resources.persona,
    worldbooks: resources.worldbooks,
    writingPreset: resources.writingPreset,
    binding,
    config,
    memory,
    variables: variables.state,
    recentText,
    recentMessages,
    lastUserMessage,
    lastCharMessage,
    isZeroToolPreset: isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId)),
  })

  const scanOptions = {
    depth: config.worldbookScanDepth,
    userOnly: config.worldbookScanUserOnly,
    assistantChars: config.worldbookScanAssistantChars,
    maxEntries: config.worldbookMaxEntries,
  }
  const haystack =
    recentMessages.length > 0 ? buildWorldbookHaystack(recentMessages, scanOptions) : recentText
  const ejsCtx: EjsEvalContext = {
    variables: variables.state,
    worldbooks: resources.worldbooks,
  }
  const worldbookTrace = traceWorldbookSelection(
    resources.worldbooks,
    haystack,
    binding.worldbookMode,
    48_000,
    scanOptions,
    ejsCtx,
  )

  return {
    sessionId,
    traces: requestTraceStore ? requestTraceStore.list(sessionId) : [],
    diagnostics: requestTraceStore ? requestTraceStore.listDiagnostics(sessionId) : [],
    worldbookTrace,
    promptStats: promptPreview.stats,
  }
}

export async function handleInspectorLabRoute(
  deps: RouteDeps,
  method: string,
  segments: string[],
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  if (segments.length !== 2 || segments[0] !== 'inspector' || segments[1] !== 'lab' || method !== 'POST') {
    return false
  }

  const { ctx, paths, libraryStore, sessionStore } = deps
  const body = await readJsonBody<InspectorLabRequest>(req, MAX_BODY_DEFAULT)
  const sid = body.sessionId ? validateIdParam(body.sessionId) : ''
  const cfg = libraryStore.getConfig()
  const binding = sid ? resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid) : null
  const resources = binding ? resolveSessionResources(binding, libraryStore) : null

  const rules = resources ? resources.activeRegexRules : libraryStore.listRegexRules()
  const macros: MacroContext = {
    user: resources?.persona?.name || '用户',
    char: resources?.card?.name || '角色',
    persona: resources?.persona?.description || '',
  }
  const mode = body.mode === 'prompt' ? 'prompt' : 'display'
  const placement: 1 | 2 = body.placement === 1 ? 1 : 2
  const sampleText = String(body.sampleText ?? '')

  const regexTrace = traceRegexRules(sampleText, rules, {
    placement,
    mode,
    depth: typeof body.depth === 'number' && Number.isFinite(body.depth) ? body.depth : undefined,
    macros,
  })

  const statusBarHtml = cfg.enableCardHtmlSandbox ? regexTrace.statusBarHtml : null
  const vars = sid
    ? sessionStore.getVariables(sid, resources?.card?.initvarData ?? null).state
    : {}
  const fallback =
    !statusBarHtml && cfg.enableStatusFallback
      ? parseStatusFallback(sampleText, Object.keys(vars).length > 0 ? vars : null)
      : null

  const semantic = extractSemanticTags(regexTrace.finalText)
  const options = extractInteractiveOptions(regexTrace.finalText)
  const semanticSummary = {
    thinkingCount: semantic.cotBlocks.length,
    summaryCount: semantic.detailsBlocks.length,
    commentCount: semantic.commentBlocks.length,
    optionCount: options.length,
    options,
    cleanedStoryChars: regexTrace.finalText.length,
  }

  const worldbooks = resources ? resources.worldbooks : libraryStore.listWorldbooks()
  const ejsCtx: EjsEvalContext = { variables: vars, worldbooks }

  let ejsOutput: string | undefined
  if (typeof body.testEjs === 'string' && body.testEjs.trim()) {
    ejsOutput = expandMacros(evaluateEjsTemplate(body.testEjs, ejsCtx), macros)
  }

  let worldbookTrace: InspectorLabResponse['worldbookTrace']
  if (typeof body.testWorldbookInput === 'string' && body.testWorldbookInput.trim()) {
    worldbookTrace = traceWorldbookSelection(
      worldbooks,
      body.testWorldbookInput,
      binding?.worldbookMode ?? 'inherit',
      48_000,
      {
        depth: cfg.worldbookScanDepth,
        userOnly: cfg.worldbookScanUserOnly,
        assistantChars: cfg.worldbookScanAssistantChars,
        maxEntries: cfg.worldbookMaxEntries,
      },
      ejsCtx,
    )
  }

  const resp: InspectorLabResponse = {
    regexSteps: regexTrace.steps,
    appliedCount: regexTrace.appliedCount,
    finalText: regexTrace.finalText,
    statusBarHtml,
    renderedArtifacts: regexTrace.renderedArtifacts.map((a) => ({
      ruleId: a.ruleId,
      ruleName: a.ruleName,
      dialect: a.dialect,
      position: a.position,
      chars: a.html.length,
      html: a.html,
    })),
    fallback,
    semanticSummary,
    ...(ejsOutput !== undefined ? { ejsOutput } : {}),
    ...(worldbookTrace ? { worldbookTrace } : {}),
  }
  sendOk(res, resp)
  return true
}
