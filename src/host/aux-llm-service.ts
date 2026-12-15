/**
 * Layer 3 — Auxiliary LLM Proxy Service for Tavern Extensions.
 *
 * Reuses the user's configured `summaryLlm` credentials (either an active DSH provider
 * or custom OpenAI-compatible endpoint) so extensions like Event Directors, Dice/RPG engines,
 * or memory helpers can invoke an auxiliary model without ever receiving raw API keys.
 */

import {
  sanitizeModelOutput,
  type ExtAuxLlmRequest,
  type ExtAuxLlmResponse,
} from '../core/index'
import type { LibraryStore, TavernPaths } from '../storage/index'
import { resolveProviderCredentials } from './dsh-connections'

const AUX_LLM_TIMEOUT_MS = 60_000
const MAX_AUX_PROMPT_CHARS = 64_000

export interface CallAuxLlmOptions {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

function resolveChatCompletionsUrl(rawBaseUrl: string): string {
  const cleaned = String(rawBaseUrl || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(cleaned)) {
    throw new Error('副模型接口地址无效（必须以 http:// 或 https:// 开头）')
  }
  if (/\/chat\/completions$/i.test(cleaned)) return cleaned
  if (/\/v\d+(?:beta\d*)?$/i.test(cleaned) || /\/openai$/i.test(cleaned)) {
    return `${cleaned}/chat/completions`
  }
  return `${cleaned}/v1/chat/completions`
}

function extractCompletionText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const rec = payload as Record<string, unknown>
  const choices = Array.isArray(rec.choices) ? rec.choices : []
  const first = choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : null
  if (!first) return ''
  const msg = first.message && typeof first.message === 'object' ? (first.message as Record<string, unknown>) : null
  if (typeof msg?.content === 'string') return msg.content
  if (Array.isArray(msg?.content)) {
    return msg.content
      .map((part) =>
        part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string'
          ? String((part as Record<string, unknown>).text)
          : '',
      )
      .join('\n')
  }
  if (typeof first.text === 'string') return first.text
  return ''
}

export async function callAuxLlm(
  paths: TavernPaths,
  libraryStore: LibraryStore,
  req: ExtAuxLlmRequest,
  opts: CallAuxLlmOptions = {},
): Promise<ExtAuxLlmResponse> {
  if (opts.signal?.aborted) {
    throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error('副模型请求已取消')
  }

  const config = libraryStore.getConfig()
  const llmCfg = config.summaryLlm

  let baseUrl = ''
  let apiKey = ''
  let defaultModel = ''

  if (llmCfg.mode === 'custom') {
    baseUrl = llmCfg.baseUrl.trim()
    apiKey = llmCfg.apiKey.trim()
    defaultModel = llmCfg.model.trim() || 'deepseek-chat'
  } else {
    const resolved = resolveProviderCredentials(paths, llmCfg.providerId)
    if (!resolved) {
      throw new Error('未找到可用的副模型连接，请先在「正则与设置 → 记忆总结」中配置副模型提供商或自定义接口。')
    }
    baseUrl = resolved.baseUrl
    apiKey = resolved.apiKey
    defaultModel = llmCfg.model.trim() || resolved.defaultModel || 'deepseek-chat'
  }

  if (!baseUrl) throw new Error('副模型未配置接口地址（baseUrl）。')
  if (!apiKey) throw new Error('副模型未配置有效的 API Key。')

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = []
  if (Array.isArray(req.messages) && req.messages.length > 0) {
    for (const m of req.messages) {
      if (!m || typeof m !== 'object') continue
      const role = m.role === 'system' || m.role === 'assistant' ? m.role : 'user'
      const content = String(m.content ?? '').slice(0, MAX_AUX_PROMPT_CHARS)
      if (content.trim()) messages.push({ role, content })
    }
  } else {
    if (typeof req.systemPrompt === 'string' && req.systemPrompt.trim()) {
      messages.push({ role: 'system', content: req.systemPrompt.trim().slice(0, MAX_AUX_PROMPT_CHARS) })
    }
    if (typeof req.userPrompt === 'string' && req.userPrompt.trim()) {
      messages.push({ role: 'user', content: req.userPrompt.trim().slice(0, MAX_AUX_PROMPT_CHARS) })
    }
  }

  if (messages.length === 0) {
    throw new Error('副模型请求缺少消息内容（请提供 userPrompt 或 messages）。')
  }

  const model = (typeof req.model === 'string' && req.model.trim()) || defaultModel
  const maxTokensNum = Number(req.maxTokens)
  const maxTokens =
    Number.isFinite(maxTokensNum) && maxTokensNum > 0
      ? Math.min(Math.max(Math.round(maxTokensNum), 32), 8192)
      : 1024
  const tempNum = Number(req.temperature)
  const temperature =
    Number.isFinite(tempNum) ? Math.min(Math.max(tempNum, 0), 2) : 0.7

  const endpoint = resolveChatCompletionsUrl(baseUrl)
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    throw new Error('当前 Node 运行环境缺少原生 fetch 支持')
  }

  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('副模型请求超时')), AUX_LLM_TIMEOUT_MS)
  const onExternalAbort = () => controller.abort(opts.signal?.reason ?? new Error('副模型请求已取消'))
  opts.signal?.addEventListener('abort', onExternalAbort, { once: true })

  try {
    const resp = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature,
        stream: false,
      }),
      signal: controller.signal,
    })

    const rawText = await resp.text()
    if (!resp.ok) {
      throw new Error(`副模型请求失败（HTTP ${resp.status}）：${rawText.slice(0, 240)}`)
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      throw new Error('副模型返回的不是合法 JSON 响应')
    }

    const content = sanitizeModelOutput(extractCompletionText(parsed)).trim()
    return {
      text: content,
      model,
      elapsedMs: Date.now() - startedAt,
    }
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onExternalAbort)
  }
}
