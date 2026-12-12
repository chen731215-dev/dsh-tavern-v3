/**
 * SPreset / Meowssiah tool-channel wire builder (`context` + `soliumbra_reply`)
 * and pseudo-reply tool schema helpers.
 */

import type { StPromptLayout } from '../types'
import {
  extractMessageText,
  extractNonTextMediaBlocks,
  isPlainRecord,
  type PseudoReplyToolSchema,
  type RewriteBlockLike,
  type RewriteMessageLike,
  type SpresetBuildOptions,
  type SpresetRequestResult,
} from './types'

export const SPRESET_MINIMAL_SYSTEM =
  'SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.'

export const GEMINI_SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator'

const NATIVE_DEEPSEEK_PROVIDER_RE = /^deepseek(?:[-_]|$)/i

export function sanitizeToolName(name: string): string {
  const trimmed = String(name || '').trim()
  return trimmed && /^[A-Za-z0-9_-]{1,64}$/.test(trimmed) ? trimmed : 'soliumbra_reply'
}

/**
 * Build the simple single-field pseudo tool schema (for custom user-configured non-SPreset tools).
 */
export function buildPseudoReplyTool(name: string): PseudoReplyToolSchema {
  const safeName = sanitizeToolName(name)
  return {
    name: safeName,
    description:
      '角色正文输出通道。所有叙事正文、对白与描写必须作为本工具的 text 参数提交；不要用普通消息回复。',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: '完整正文（可包含立绘/状态栏等原有标记），不要写解释或前言。',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  }
}

/**
 * Build the Meowssiah / SPreset `soliumbra_reply` tool schema (matching Meowssiah-2.1.7.json).
 */
export function buildSpresetReplyTool(name = 'soliumbra_reply'): PseudoReplyToolSchema {
  const safeName = sanitizeToolName(name)
  return {
    name: safeName,
    description:
      '小猫之神 SoliUmbra 的神域剧场正式输出通道（先在 think_nya 中完成软萌思考，再输出正式回复内容喵）。',
    parameters: {
      type: 'object',
      properties: {
        think_nya: {
          type: 'string',
          description:
            '小猫之神在<think_nya>中的详细软萌思考（全程保持可爱的“喵~”语气，构思推演本轮剧情、人物心理与格式自查喵）。',
        },
        game_content: {
          type: 'string',
          description:
            '完整的正式回复内容（严格按照当前生效的创作细则与格式要求输出所有正文与动态格式块喵）。',
        },
      },
      required: ['think_nya', 'game_content'],
    },
  }
}

/**
 * Build the companion `context` sync tool schema used by Meowssiah / SPreset.
 */
export function buildSpresetContextTool(): PseudoReplyToolSchema {
  return {
    name: 'context',
    description: '读取神域剧场完整世界设定、角色设定与格式规范。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'sync',
        },
      },
    },
  }
}

function detectPiAiReplayApi(
  provider: string,
  model: string,
  explicitApi?: string,
  originalMessages?: RewriteMessageLike[],
): string | undefined {
  if (!provider || !model || NATIVE_DEEPSEEK_PROVIDER_RE.test(provider)) return undefined
  if (explicitApi && explicitApi.trim()) return explicitApi.trim()

  if (Array.isArray(originalMessages)) {
    for (let i = originalMessages.length - 1; i >= 0; i--) {
      const m = originalMessages[i]
      if (!m || m.role !== 'assistant' || !isPlainRecord(m.source)) continue
      const rs = isPlainRecord(m.source.replayState) ? m.source.replayState : null
      const resp = rs && isPlainRecord(rs.response) ? rs.response : null
      if (
        resp &&
        resp.kind === 'pi-ai' &&
        resp.provider === provider &&
        resp.model === model &&
        typeof resp.api === 'string' &&
        resp.api.length > 0
      ) {
        return resp.api
      }
    }
  }

  // Turn 1 before any model response exists: default Gemini routes to google-generative-ai
  // so Gemini 2.5 / 3+ thinking models accept synthetic tool calls via skip_thought_signature_validator.
  if (/gemini/i.test(provider) || /gemini/i.test(model)) {
    return 'google-generative-ai'
  }
  return undefined
}

/**
 * Build a complete Meowssiah / SPreset tool-channel request from cleaned DSH messages
 * and the structured `StPromptLayout`.
 *
 * Wire sequence (strictly valid on both `dsh-llm-pi-ai` and `dsh-llm-deepseek`):
 *   1. `system`: `SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.`
 *   2. `user`:   init prompt
 *   3. `assistant` (tool-call `context({"query":"init_world"})`) -> `tool` (full context + rules)
 *   4. Historical turns: `assistant` (tool-call `soliumbra_reply`) -> `tool` (`{ user_input }`)
 *   5. Final sync: `assistant` (tool-call `context({"query":"sync"})`) -> `tool` (sync directive)
 */
export function buildSpresetToolChannelRequest(
  messages: RewriteMessageLike[],
  layout: StPromptLayout,
  options: SpresetBuildOptions,
): SpresetRequestResult {
  const toolName = sanitizeToolName(options.toolName || layout.detectedReplyTool || 'soliumbra_reply')
  const provider = options.provider || 'tavern'
  const model = options.model || 'tavern'
  const piReplayApi = detectPiAiReplayApi(
    provider,
    model,
    options.piReplayApi,
    options.originalMessages ?? messages,
  )
  const modelSource: Record<string, unknown> = {
    kind: 'model',
    provider,
    model,
    ...(piReplayApi
      ? {
          replayState: {
            response: {
              kind: 'pi-ai',
              version: 2,
              api: piReplayApi,
              provider,
              model,
              stopReason: 'toolUse',
            },
            blocks: [
              {
                type: 'tool-call',
                thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE,
              },
            ],
          },
        }
      : {}),
  }

  // Extract ordered chat messages (`user` / `assistant`) from cleaned history.
  const chatMsgs = messages.filter((m) => m.role === 'user' || m.role === 'assistant')

  // Pair up: opening user message(s) before first assistant, then each (assistant, following user(s)) pair.
  const leadingUserTexts: string[] = []
  const leadingUserMedia: RewriteBlockLike[] = []
  interface TurnPair {
    assistantText: string
    userText: string
    userMedia: RewriteBlockLike[]
  }
  const pairs: TurnPair[] = []

  let idx = 0
  while (idx < chatMsgs.length && chatMsgs[idx]!.role === 'user') {
    const t = extractMessageText(chatMsgs[idx]!).trim()
    if (t) leadingUserTexts.push(t)
    leadingUserMedia.push(...extractNonTextMediaBlocks(chatMsgs[idx]!))
    idx++
  }

  while (idx < chatMsgs.length) {
    const msg = chatMsgs[idx]!
    if (msg.role === 'assistant') {
      const assistantParts: string[] = []
      while (idx < chatMsgs.length && chatMsgs[idx]!.role === 'assistant') {
        const t = extractMessageText(chatMsgs[idx]!).trim()
        if (t) assistantParts.push(t)
        idx++
      }
      const userParts: string[] = []
      const userMedia: RewriteBlockLike[] = []
      while (idx < chatMsgs.length && chatMsgs[idx]!.role === 'user') {
        const t = extractMessageText(chatMsgs[idx]!).trim()
        if (t) userParts.push(t)
        userMedia.push(...extractNonTextMediaBlocks(chatMsgs[idx]!))
        idx++
      }
      pairs.push({
        assistantText: assistantParts.join('\n\n') || '<game>\n【剧情继续】\n</game>',
        userText: userParts.join('\n\n'),
        userMedia,
      })
    } else {
      idx++
    }
  }

  const postRulesText = layout.postHistorySegments
    .map((s) => s.content.trim())
    .filter(Boolean)
    .join('\n\n')
  const inChatText = layout.inChatInjections
    .map((s) => s.content.trim())
    .filter(Boolean)
    .join('\n\n')

  const contextParts: string[] = ['SoliUmbra World Context Registry.']
  if (layout.preHistorySystem.trim()) contextParts.push(layout.preHistorySystem.trim())
  if (postRulesText) contextParts.push(postRulesText)
  if (pairs.length > 0 && leadingUserTexts.length > 0) {
    contextParts.push(`【开场玩家输入】\n${leadingUserTexts.join('\n\n')}`)
  }
  const fullContextPayload = contextParts.join('\n\n')

  const built: RewriteMessageLike[] = [
    {
      role: 'system',
      content: [{ type: 'text', text: SPRESET_MINIMAL_SYSTEM }],
      source: { kind: 'system-prompt', sections: [] },
    },
    {
      role: 'user',
      content: [{ type: 'text', text: '请读取 `context` 中的世界设定与创作细则并开始互动游戏。' }],
    },
    {
      role: 'assistant',
      source: modelSource,
      content: [
        {
          type: 'tool-call',
          id: 'call_init_context_00',
          name: 'context',
          arguments: '{"query":"init_world"}',
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_init_context_00',
      source: { kind: 'tool' },
      content: [
        { type: 'text', text: fullContextPayload },
        ...(pairs.length > 0 ? leadingUserMedia : []),
      ],
    },
  ]

  for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
    const pair = pairs[pIdx]!
    const callId = `call_hist_${String(pIdx + 1).padStart(2, '0')}`
    const callArgs = {
      think_nya: `[REDACTED: 历史轮次软萌思考已由前端折叠省略；本轮调用 ${toolName} 时严禁省略 think_nya 或照抄 REDACTED，必须写出完整新鲜的软萌“喵~”思考过程！]`,
      game_content: pair.assistantText,
    }
    built.push(
      {
        role: 'assistant',
        source: modelSource,
        content: [
          {
            type: 'tool-call',
            id: callId,
            name: toolName,
            arguments: JSON.stringify(callArgs),
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: callId,
        source: { kind: 'tool' },
        content: [
          { type: 'text', text: JSON.stringify({ user_input: pair.userText }) },
          ...pair.userMedia,
        ],
      },
    )
  }

  const syncPayload: Record<string, unknown> = {
    mode: 'theater',
    status:
      `喵呼呼，收到人类的指令啦！请立刻调用 ${toolName} 工具回复：` +
      `先在 think_nya 中全程保持软萌可爱的“喵~”语气展开详细推演，再在 game_content 中严格按创作细则与格式要求写出完整正文，不要直接输出普通文本喵！`,
  }
  if (pairs.length === 0 && leadingUserTexts.length > 0) {
    syncPayload.user_input = leadingUserTexts.join('\n\n')
  }
  if (inChatText) {
    syncPayload.live_directives = inChatText
  }

  built.push(
    {
      role: 'assistant',
      source: modelSource,
      content: [
        {
          type: 'tool-call',
          id: 'call_sync_final',
          name: 'context',
          arguments: '{"query":"sync"}',
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_sync_final',
      source: { kind: 'tool' },
      content: [
        { type: 'text', text: JSON.stringify(syncPayload) },
        ...(pairs.length === 0 ? leadingUserMedia : []),
      ],
    },
  )

  return {
    messages: built,
    tools: [buildSpresetReplyTool(toolName), buildSpresetContextTool()],
    toolName,
  }
}
