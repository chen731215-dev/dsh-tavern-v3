/**
 * Layer 3 — Plot Memory Summarization Service.
 *
 * Uses Node 20+/24 native `fetch()` with AbortSignal timeout (45s) — zero `node:http`/`https`
 * imports (permanently fixes issue #21).
 * Reads recent text-only messages from DSH session logs, calls OpenAI-compatible
 * `/chat/completions`, sanitizes output via `sanitizeModelOutput`, and persists to `SessionStore`.
 */

import type { SummarizeMemoryResponse } from '../core/index'
import { sanitizeModelOutput } from '../core/index'
import {
  readSessionTextMessages,
  type LibraryStore,
  type SessionStore,
  type SessionTextMessage,
  type TavernPaths,
} from '../storage/index'
import { resolveProviderCredentials } from './dsh-connections'

const SUMMARY_TIMEOUT_MS = 45_000
const MAX_TRANSCRIPT_CHARS = 24_000

export interface SummarizeOptions {
  maxMessages?: number
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  messages?: SessionTextMessage[]
}

function resolveChatCompletionsUrl(rawBaseUrl: string): string {
  const cleaned = String(rawBaseUrl || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(cleaned)) {
    throw new Error('摘要 LLM 接口地址无效（必须以 http:// 或 https:// 开头）')
  }
  if (/\/chat\/completions$/i.test(cleaned)) {
    return cleaned
  }
  if (/\/v\d+(?:beta\d*)?$/i.test(cleaned) || /\/openai$/i.test(cleaned)) {
    return `${cleaned}/chat/completions`
  }
  return `${cleaned}/v1/chat/completions`
}

function buildSummaryMessages(
  transcript: string,
  existingMemories: string[],
): Array<{ role: 'system' | 'user'; content: string }> {
  const existingBlock =
    existingMemories.length > 0
      ? `\n已有前情记忆（避免重复记录相同信息）：\n${existingMemories.slice(-6).map((m, i) => `${i + 1}. ${m}`).join('\n')}\n`
      : ''

  return [
    {
      role: 'system',
      content: [
        '你是角色扮演（RP）剧情记忆整理助手。',
        '请将提供的对话片段提炼为一段紧凑、客观、可直接用于后续剧情延续的中文前情提要（150~400字）。',
        '要求：',
        '1. 保留关键人物、地点、事件转折、人物关系/好感变化、重要约定与未解伏笔。',
        '2. 忽略状态栏代码、HTML 标签、变量指令、工具输出与寒暄废话。',
        '3. 只输出提要正文，不要添加标题、客套话或免责声明。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `${existingBlock}请总结以下新增对话内容：\n\n${transcript}`,
    },
  ]
}

function extractCompletionContent(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const rec = payload as Record<string, unknown>
  const choices = Array.isArray(rec.choices) ? rec.choices : []
  const first = choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : null
  if (!first) return ''
  const msg = first.message && typeof first.message === 'object' ? (first.message as Record<string, unknown>) : null
  if (typeof msg?.content === 'string') return msg.content
  if (Array.isArray(msg?.content)) {
    return msg.content
      .map((part) => (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string'
        ? String((part as Record<string, unknown>).text)
        : ''))
      .join('\n')
  }
  if (typeof first.text === 'string') return first.text
  return ''
}

export async function summarizeSessionMemory(
  paths: TavernPaths,
  libraryStore: LibraryStore,
  sessionStore: SessionStore,
  sessionId: string,
  opts: SummarizeOptions = {},
): Promise<SummarizeMemoryResponse> {
  if (opts.signal?.aborted) {
    throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error('摘要请求已取消')
  }

  const config = libraryStore.getConfig()
  const llmCfg = config.summaryLlm

  let baseUrl = ''
  let apiKey = ''
  let model = ''

  if (llmCfg.mode === 'custom') {
    baseUrl = llmCfg.baseUrl.trim()
    apiKey = llmCfg.apiKey.trim()
    model = llmCfg.model.trim() || 'deepseek-chat'
  } else {
    const resolved = resolveProviderCredentials(paths, llmCfg.providerId)
    if (!resolved) {
      throw new Error('未找到可用的 DSH 模型连接，请先在设置中选择摘要 LLM 提供商或改用自定义接口。')
    }
    baseUrl = resolved.baseUrl
    apiKey = resolved.apiKey
    model = llmCfg.model.trim() || resolved.defaultModel || 'deepseek-chat'
  }

  if (!baseUrl) {
    throw new Error('摘要 LLM 未配置接口地址（baseUrl）。')
  }
  if (!apiKey) {
    throw new Error('摘要 LLM 未配置有效的 API Key（请检查 DSH 凭据或自定义密钥）。')
  }

  const allMessages = opts.messages ?? readSessionTextMessages(paths.sessionsRoot, sessionId)
  if (allMessages.length === 0) {
    throw new Error('当前会话暂无可供总结的文本对话记录。')
  }

  const memory = sessionStore.getMemory(sessionId)
  const maxMsgs = Math.min(Math.max(opts.maxMessages ?? 40, 4), 100)
  const unsummarized = allMessages.filter((m) => m.floor > memory.lastSummarizedFloor)
  const selected = (unsummarized.length > 0 ? unsummarized : allMessages).slice(-maxMsgs)
  const latestFloor = selected[selected.length - 1]?.floor ?? memory.lastSummarizedFloor

  let transcript = selected
    .map((m) => `${m.role === 'user' ? '玩家' : '角色'}：${m.text}`)
    .join('\n\n')
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    transcript = transcript.slice(-MAX_TRANSCRIPT_CHARS)
  }

  const endpoint = resolveChatCompletionsUrl(baseUrl)
  const messages = buildSummaryMessages(
    transcript,
    memory.items.map((item) => item.content),
  )

  const timeoutSignal = AbortSignal.timeout(SUMMARY_TIMEOUT_MS)
  const requestSignal = opts.signal
    ? AbortSignal.any([timeoutSignal, opts.signal])
    : timeoutSignal

  const doFetch = opts.fetchImpl ?? fetch
  const response = await doFetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.3,
      max_tokens: 900,
    }),
    signal: requestSignal,
  })

  if (!response.ok) {
    let errBody = ''
    try {
      errBody = (await response.text()).slice(0, 300)
    } catch {
      // ignore body read error
    }
    throw new Error(`摘要 LLM 请求失败（HTTP ${response.status}）${errBody ? `：${errBody}` : ''}`)
  }

  const jsonPayload: unknown = await response.json()
  if (opts.signal?.aborted) {
    throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error('摘要请求已取消')
  }

  const rawSummary = extractCompletionContent(jsonPayload)
  const cleaned = sanitizeModelOutput(rawSummary, 4000)
  if (!cleaned) {
    throw new Error('摘要 LLM 返回内容为空。')
  }

  const { item, memory: updatedMemory } = sessionStore.addMemoryItem(
    sessionId,
    cleaned,
    'summary',
    latestFloor,
  )
  return { added: item, memory: updatedMemory }
}
