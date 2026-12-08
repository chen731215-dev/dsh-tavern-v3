/**
 * Layer 3 — Session HTTP routes (`/api/tavern/sessions/*`).
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  buildSystemPrompt,
  expandMacros,
  generateUpdateBlock,
  getCardGreetings,
  stripGreetingEnvelopes,
  type GreetingInsertRequest,
  type GreetingInsertResponse,
  type MacroContext,
  type MemoryItem,
  type SessionBinding,
  type SessionDetailResponse,
  type VariableEditRequest,
  type VariableEditResponse,
} from '../../core/index'
import { readSessionTextMessages } from '../../storage/index'
import {
  detectSessionAgentPreset,
  isTavernAgentPresetId,
  listSessions,
  resolveEffectiveBinding,
  resolveSessionResources,
} from '../session-resolver'
import { summarizeSessionMemory } from '../summary-service'
import {
  decodeSegment,
  HttpError,
  MAX_BODY_DEFAULT,
  readJsonBody,
  sendErr,
  sendOk,
  validateIdParam,
  type RouteDeps,
} from './http-utils'

export function buildSessionDetail(deps: RouteDeps, sessionId: string): SessionDetailResponse {
  const { ctx, paths, libraryStore, sessionStore } = deps
  const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId)
  const resources = resolveSessionResources(binding, libraryStore)
  const config = libraryStore.getConfig()
  const messages = readSessionTextMessages(paths.sessionsRoot, sessionId)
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
  const greetings = getCardGreetings(resources.card)
  const defaultGreetingIndex =
    greetings.length > 0 ? Math.min(Math.max(binding.greetingIndex, 0), greetings.length - 1) : 0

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

  return {
    sessionId,
    binding,
    card: resources.card,
    writingPreset: resources.writingPreset,
    persona: resources.persona,
    worldbooks: resources.worldbooks,
    variables,
    memory,
    greetings,
    defaultGreetingIndex,
    promptPreview,
    activeRegexRules: resources.activeRegexRules,
  }
}

export async function handleSessionRoute(
  deps: RouteDeps,
  method: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const { ctx, paths, libraryStore, sessionStore } = deps

  // GET /api/tavern/sessions
  if (segments.length === 1 && method === 'GET') {
    const list = await listSessions(ctx, paths, sessionStore, libraryStore)
    sendOk(res, list)
    return true
  }

  if (segments.length < 2) return false
  const sid = validateIdParam(segments[1]!)

  // GET /api/tavern/sessions/:sid
  if (segments.length === 2 && method === 'GET') {
    sendOk(res, buildSessionDetail(deps, sid))
    return true
  }

  const sub = segments[2]

  // PUT /api/tavern/sessions/:sid/binding
  if (sub === 'binding' && segments.length === 3 && method === 'PUT') {
    const body = await readJsonBody<Partial<SessionBinding>>(req, MAX_BODY_DEFAULT)
    const patch: Partial<SessionBinding> = {}
    if (body.enabled !== undefined) patch.enabled = body.enabled
    if (body.cardId !== undefined) patch.cardId = body.cardId
    if (body.writingPresetId !== undefined) patch.writingPresetId = body.writingPresetId
    if (body.disabledWritingModuleIds !== undefined) {
      patch.disabledWritingModuleIds = body.disabledWritingModuleIds
    }
    if (body.personaId !== undefined) patch.personaId = body.personaId
    if (body.worldbookIds !== undefined) patch.worldbookIds = body.worldbookIds
    if (body.worldbookSelectionExplicit !== undefined) {
      patch.worldbookSelectionExplicit = body.worldbookSelectionExplicit
    }
    if (body.disabledWorldbookEntryIds !== undefined) {
      patch.disabledWorldbookEntryIds = body.disabledWorldbookEntryIds
    }
    if (body.worldbookMode !== undefined) patch.worldbookMode = body.worldbookMode
    if (body.greetingIndex !== undefined) patch.greetingIndex = body.greetingIndex
    if (body.authorNote !== undefined) patch.authorNote = body.authorNote
    sessionStore.saveBinding(sid, patch)
    sendOk(res, buildSessionDetail(deps, sid))
    return true
  }

  // GET/POST /api/tavern/sessions/:sid/variables
  if (sub === 'variables' && segments.length === 3) {
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
    const resources = resolveSessionResources(binding, libraryStore)
    const messages = readSessionTextMessages(paths.sessionsRoot, sid)

    if (method === 'GET') {
      const vars = sessionStore.getVariables(sid, resources.card?.initvarData ?? null, messages)
      sendOk(res, vars)
      return true
    }

    if (method === 'POST') {
      const body = await readJsonBody<VariableEditRequest>(req, MAX_BODY_DEFAULT)
      // Ensure initialized before applying edits
      const current = sessionStore.getVariables(sid, resources.card?.initvarData ?? null, messages)
      let response: VariableEditResponse

      switch (body.mode) {
        case 'merge': {
          const updated = sessionStore.mergePatch(
            sid,
            body.patch ?? {},
            body.source ?? 'manual',
            body.floor ?? 0,
          )
          response = { variables: updated }
          break
        }
        case 'replace': {
          const updated = sessionStore.replaceState(
            sid,
            body.state ?? {},
            body.source ?? 'manual',
            body.floor ?? 0,
          )
          response = { variables: updated }
          break
        }
        case 'reset': {
          const updated = sessionStore.resetToInitvar(sid, resources.card?.initvarData ?? null)
          response = { variables: updated }
          break
        }
        case 'extract': {
          if (typeof body.messageText === 'string' && body.messageText.trim()) {
            const updated = sessionStore.applyMessage(
              sid,
              body.messageText,
              body.floor ?? 0,
              body.source ?? 'message',
            )
            response = { variables: updated }
          } else {
            let latest = current
            for (const m of messages) {
              latest = sessionStore.applyMessage(sid, m.text, m.floor, 'message')
            }
            response = { variables: latest }
          }
          break
        }
        case 'generate': {
          const baseState =
            body.state && typeof body.state === 'object' && !Array.isArray(body.state)
              ? body.state
              : current.state
          const generated = generateUpdateBlock(baseState, body.patch ?? {})
          const updated =
            generated.diffs.length > 0
              ? sessionStore.replaceState(sid, generated.state, body.source ?? 'manual', body.floor ?? 0)
              : current
          response = { variables: updated, generatedBlock: generated.block }
          break
        }
        default:
          throw new HttpError(400, `不支持的变量操作模式：${String(body.mode)}`)
      }

      sendOk(res, response)
      return true
    }
  }

  // Memory endpoints under /api/tavern/sessions/:sid/memory[...]
  if (sub === 'memory') {
    if (segments.length === 4 && segments[3] === 'summarize' && method === 'POST') {
      const body = await readJsonBody<{ maxMessages?: number }>(req, MAX_BODY_DEFAULT)
      try {
        const result = await summarizeSessionMemory(paths, libraryStore, sessionStore, sid, {
          maxMessages: body.maxMessages,
        })
        sendOk(res, result)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const status = /HTTP \d+|请求失败|返回内容为空/.test(msg) ? 502 : 400
        sendErr(res, status, msg)
      }
      return true
    }

    if (segments.length === 4 && method === 'DELETE') {
      const memId = decodeSegment(segments[3]!)
      const result = sessionStore.deleteMemoryItem(sid, memId)
      sendOk(res, result)
      return true
    }

    if (segments.length === 3) {
      if (method === 'GET') {
        sendOk(res, sessionStore.getMemory(sid))
        return true
      }
      if (method === 'POST') {
        const body = await readJsonBody<{ content?: string; source?: MemoryItem['source'] }>(
          req,
          MAX_BODY_DEFAULT,
        )
        const content = String(body.content ?? '').trim()
        if (!content) throw new HttpError(400, '记忆内容不能为空')
        const { item, memory } = sessionStore.addMemoryItem(
          sid,
          content,
          body.source ?? 'manual',
        )
        sendOk(res, { added: item, memory }, 201)
        return true
      }
      if (method === 'PUT') {
        const body = await readJsonBody<{ items?: MemoryItem[]; lastSummarizedFloor?: number }>(
          req,
          MAX_BODY_DEFAULT,
        )
        const memory = sessionStore.updateMemory(sid, body.items ?? [], body.lastSummarizedFloor)
        sendOk(res, memory)
        return true
      }
      if (method === 'DELETE') {
        let memId = url.searchParams.get('id')?.trim() ?? ''
        if (!memId) {
          const body = await readJsonBody<{ id?: string }>(req, MAX_BODY_DEFAULT)
          memId = String(body.id ?? '').trim()
        }
        if (!memId) throw new HttpError(400, '缺少要删除的记忆 id')
        const result = sessionStore.deleteMemoryItem(sid, memId)
        sendOk(res, result)
        return true
      }
    }
  }

  // POST /api/tavern/sessions/:sid/greeting (NEVER rewrites DSH session log!)
  if (sub === 'greeting' && segments.length === 3 && method === 'POST') {
    const body = await readJsonBody<GreetingInsertRequest>(req, MAX_BODY_DEFAULT)
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
    const resources = resolveSessionResources(binding, libraryStore)
    const greetings = getCardGreetings(resources.card)

    if (greetings.length === 0) {
      const emptyResp: GreetingInsertResponse = {
        inserted: false,
        replaced: false,
        index: 0,
        text: '',
        note: '当前会话绑定的角色卡未配置开场白。',
      }
      sendOk(res, emptyResp)
      return true
    }

    const cfg = libraryStore.getConfig()
    let index: number
    if (typeof body.index === 'number' && Number.isFinite(body.index)) {
      const norm = Math.floor(body.index)
      index = ((norm % greetings.length) + greetings.length) % greetings.length
    } else {
      index = cfg.greetingRotation % greetings.length
      libraryStore.updateConfig({ greetingRotation: cfg.greetingRotation + 1 })
    }

    if (sessionStore.hasBinding(sid) || binding.enabled) {
      sessionStore.saveBinding(sid, { ...binding, greetingIndex: index })
    }

    const macros: MacroContext = {
      user: resources.persona?.name || '用户',
      char: resources.card?.name || '角色',
      persona: resources.persona?.description || '',
    }
    const preparedText = stripGreetingEnvelopes(expandMacros(greetings[index] ?? '', macros))

    const resp: GreetingInsertResponse = {
      inserted: true,
      replaced: body.replace === true,
      index,
      text: preparedText,
      note: '已生成展开宏后的开场白文本（安全只读，不修改 DSH 会话日志）。',
    }
    sendOk(res, resp)
    return true
  }

  return false
}
