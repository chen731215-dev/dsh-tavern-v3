/**
 * Layer 1 — Pure Stream Truncation & Anomaly Diagnostics Classifier.
 *
 * Zero Node / DOM imports. Translates raw DSH `llm/stream` finish chunks,
 * thrown transport/provider errors, and `session/event` `turn/end` reasons
 * into clear Chinese explanations + actionable regenerate / continue flags.
 */

import type { StreamDiagnostic, StreamOutcomeKind } from './types'

export interface StreamOutcomeInput {
  id?: string
  sessionId: string
  timestamp?: number
  source: 'llm-stream' | 'turn-end'
  /** Raw `finish.reason` object or string from `llm/stream` */
  finishReason?: unknown
  /** Raw `turn/end` `reason` object or string from `session/event` */
  turnEndReason?: unknown
  /** Error chunk or thrown exception during streaming */
  error?: unknown
  emittedChars?: number
  emittedToolCalls?: number
  sawFinishChunk?: boolean
  durationMs?: number
  provider?: string
  model?: string
  maxTokens?: number
  clampedMaxTokens?: number
  recoveredPartial?: boolean
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function clampMsg(raw: string | undefined, max = 240): string | undefined {
  if (!raw) return undefined
  const clean = raw
    .replace(/\s+/g, ' ')
    .replace(/\b(?:sk|pk|key)-[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]')
    .trim()
  if (!clean) return undefined
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function extractReasonKind(reason: unknown): string {
  if (typeof reason === 'string') return reason.trim().toLowerCase()
  if (isRecord(reason)) {
    const k = reason.kind ?? reason.reason ?? reason.finishReason ?? reason.finish_reason ?? reason.stopReason ?? reason.stop_reason
    if (typeof k === 'string') return k.trim().toLowerCase()
  }
  return ''
}

export function isUserAbortReason(reason: unknown): boolean {
  if (!isRecord(reason)) return false
  const kind = extractReasonKind(reason)
  if (kind !== 'aborted' && kind !== 'cancelled' && kind !== 'canceled') return false
  const cause = reason.reason ?? reason.cause
  if (typeof cause === 'string') {
    return /^(?:user|cancel|cancelled|canceled|manual)$/i.test(cause.trim())
  }
  if (isRecord(cause)) {
    const ck = typeof cause.kind === 'string' ? cause.kind.trim() : ''
    return /^(?:user|cancel|cancelled|canceled|manual)$/i.test(ck)
  }
  return false
}

interface ExtractedErrorInfo {
  code: string
  status?: number
  message: string
  isAbort: boolean
}

function extractErrorInfo(err: unknown, reasonObj?: unknown): ExtractedErrorInfo | null {
  const candidates: unknown[] = []
  if (err !== undefined && err !== null) candidates.push(err)
  if (isRecord(reasonObj)) {
    if (reasonObj.error !== undefined && reasonObj.error !== null) candidates.push(reasonObj.error)
    if (reasonObj.failure !== undefined && reasonObj.failure !== null) candidates.push(reasonObj.failure)
  }

  for (const item of candidates) {
    if (item instanceof Error) {
      const rec = item as Error & { code?: unknown; status?: unknown; statusCode?: unknown; cause?: unknown }
      const causeRec = isRecord(rec.cause) ? rec.cause : null
      const code = String(rec.code ?? causeRec?.code ?? '').trim()
      const statusRaw = Number(rec.status ?? rec.statusCode ?? causeRec?.status)
      const status = Number.isFinite(statusRaw) && statusRaw > 0 ? statusRaw : undefined
      const msg = [item.message, causeRec && typeof causeRec.message === 'string' ? causeRec.message : '']
        .filter(Boolean)
        .join(' | ')
      const isAbort = item.name === 'AbortError' || /\babort(?:ed)?\b/i.test(msg)
      return { code, status, message: msg, isAbort }
    }
    if (isRecord(item)) {
      const nested = isRecord(item.error) ? item.error : isRecord(item.failure) ? item.failure : null
      const code = String(item.code ?? nested?.code ?? item.type ?? '').trim()
      const statusRaw = Number(item.status ?? item.statusCode ?? nested?.status)
      const status = Number.isFinite(statusRaw) && statusRaw > 0 ? statusRaw : undefined
      const msg = String(item.message ?? nested?.message ?? item.detail ?? item.reason ?? '').trim()
      const isAbort = /abort/i.test(code) || /abort/i.test(String(item.name ?? ''))
      if (code || msg || status) {
        return { code, status, message: msg, isAbort }
      }
    }
    if (typeof item === 'string' && item.trim()) {
      return { code: '', message: item.trim(), isAbort: /\babort(?:ed)?\b/i.test(item) }
    }
  }
  return null
}

function classifyErrorSignals(info: ExtractedErrorInfo): StreamOutcomeKind {
  const code = info.code.toUpperCase()
  const msg = info.message
  const combined = `${code} ${msg}`

  if (
    /CONTENT.?FILTER|SAFETY|PROHIBITED|BLOCKLIST|RECITATION|MODERATION|POLICY|REFUSAL|HARM_CATEGORY|IMAGE_SAFETY|NO_CANDIDATES|FINISH_REASON_SAFETY/i.test(
      combined,
    )
  ) {
    return 'content-filter'
  }
  if (
    /TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|DEADLINE_EXCEEDED/i.test(
      combined,
    ) ||
    info.status === 408 ||
    info.status === 504 ||
    /\btimed?\s*out\b|超时/i.test(msg)
  ) {
    return 'timeout'
  }
  if (
    /CONTEXT_OVERFLOW|CONTEXT_LENGTH|CONTEXT_WINDOW|MAX_CONTEXT|TOKEN_LIMIT/i.test(code) ||
    /maximum context length|context window|context length exceeded|too many tokens|prompt is too long|exceeds.*token/i.test(
      msg,
    )
  ) {
    return 'context-overflow'
  }
  if (
    /RATE_LIMIT|TOO_MANY_REQUESTS|QUOTA|ACCOUNT_QUOTA|BILLING|RESOURCE_EXHAUSTED/i.test(code) ||
    info.status === 429 ||
    info.status === 402 ||
    /rate.?limit|too many requests|quota|insufficient.?balance|credit|余额不足|限流/i.test(msg)
  ) {
    return 'rate-limit'
  }
  if (
    /AUTH|UNAUTHORIZED|FORBIDDEN|MISSING_CREDENTIAL|INVALID_CREDENTIAL|INVALID_API_KEY|PERMISSION_DENIED/i.test(
      code,
    ) ||
    info.status === 401 ||
    info.status === 403 ||
    /invalid api.?key|unauthorized|authentication failed|forbidden/i.test(msg)
  ) {
    return 'auth-error'
  }
  if (
    /TRANSPORT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EPIPE|EAI_AGAIN|FETCH_FAILED|NETWORK|SOCKET|OVERLOADED|UNAVAILABLE/i.test(
      combined,
    ) ||
    info.status === 502 ||
    info.status === 503 ||
    /socket hang up|terminated|premature close|fetch failed|bad gateway|service unavailable|connection reset/i.test(
      msg,
    )
  ) {
    return 'network-error'
  }
  if (info.isAbort) {
    return 'aborted'
  }
  return 'upstream-error'
}

export function classifyStreamOutcome(input: StreamOutcomeInput): StreamDiagnostic {
  const timestamp = input.timestamp ?? Date.now()
  const id = input.id || `sd-${timestamp.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const emittedChars = Math.max(0, Math.round(input.emittedChars ?? 0))
  const emittedToolCalls = Math.max(0, Math.round(input.emittedToolCalls ?? 0))
  const durationMs = Math.max(0, Math.round(input.durationMs ?? 0))

  const rawReasonObj = input.finishReason ?? input.turnEndReason
  const reasonKind = extractReasonKind(input.finishReason) || extractReasonKind(input.turnEndReason)
  const errInfo = extractErrorInfo(input.error, rawReasonObj)

  let kind: StreamOutcomeKind = 'ok'

  if (isUserAbortReason(input.turnEndReason) || isUserAbortReason(input.finishReason)) {
    kind = 'user-aborted'
  } else if (
    reasonKind === 'max-tokens' ||
    reasonKind === 'max_tokens' ||
    reasonKind === 'length' ||
    reasonKind === 'max_output_tokens'
  ) {
    kind = 'max-tokens'
  } else if (
    reasonKind === 'content-filter' ||
    reasonKind === 'content_filter' ||
    reasonKind === 'safety' ||
    reasonKind === 'prohibited_content' ||
    reasonKind === 'recitation' ||
    reasonKind === 'refusal' ||
    reasonKind === 'blocklist' ||
    reasonKind === 'spii'
  ) {
    kind = 'content-filter'
  } else if (errInfo) {
    kind = classifyErrorSignals(errInfo)
  } else if (reasonKind === 'timeout' || reasonKind === 'timed-out') {
    kind = 'timeout'
  } else if (reasonKind === 'aborted' || reasonKind === 'cancelled' || reasonKind === 'canceled') {
    kind = 'aborted'
  } else if (reasonKind === 'interrupted') {
    kind = 'incomplete-stream'
  } else if (reasonKind === 'error' || reasonKind === 'failed') {
    kind = 'upstream-error'
  } else if (input.source === 'llm-stream' && input.sawFinishChunk === false) {
    kind = emittedChars > 0 ? 'incomplete-stream' : 'empty-output'
  } else if (
    input.source === 'llm-stream' &&
    emittedChars === 0 &&
    emittedToolCalls === 0 &&
    (reasonKind === 'stop' || reasonKind === 'completed' || reasonKind === 'other' || reasonKind === '')
  ) {
    kind = 'empty-output'
  } else {
    kind = 'ok'
  }

  const maxTokensNote =
    typeof input.clampedMaxTokens === 'number' && input.clampedMaxTokens > 0
      ? `（已按模型上限钳制为 ${input.clampedMaxTokens} tokens）`
      : typeof input.maxTokens === 'number' && input.maxTokens > 0
        ? `（当前上限 ${input.maxTokens} tokens）`
        : ''
  const charsNote = emittedChars > 0 ? `已输出约 ${emittedChars} 字` : '未输出正文'
  const rawCode = errInfo?.code || (errInfo?.status ? `HTTP_${errInfo.status}` : undefined)
  const rawMessage = clampMsg(errInfo?.message)
  const rawReason = reasonKind || undefined

  let title = '本轮输出正常完成'
  let detail = `${charsNote}`
  let suggestion = ''
  let isAbnormal = false
  let canContinue = false
  let canRegenerate = false

  switch (kind) {
    case 'ok':
      break
    case 'user-aborted':
      title = '已手动停止生成'
      detail = `你主动中止了本轮输出（${charsNote}）。`
      suggestion = '如需重新回答，可随时重新发送或重新生成。'
      isAbnormal = false
      canContinue = emittedChars > 0
      canRegenerate = true
      break
    case 'max-tokens':
      title = '输出达到 max_tokens 上限被截断'
      detail = `${charsNote}，触发单次输出长度上限${maxTokensNote}${input.recoveredPartial ? '；已自动抢救恢复已生成的正文片段' : ''}。`
      suggestion = '点击「继续生成」可无缝续写后文，或调高「写作预设」中的 max_tokens 后点「重新生成」。'
      isAbnormal = true
      canContinue = emittedChars > 0
      canRegenerate = true
      break
    case 'content-filter':
      title = '输出被上游安全策略过滤或拦截'
      detail = `上游模型/代理在生成期间触发内容过滤（${charsNote}${rawReason ? ` · ${rawReason}` : ''}）。`
      suggestion = '点击「重新生成」尝试换一轮采样，或调整表述、更换模型/写作预设。'
      isAbnormal = true
      canContinue = false
      canRegenerate = true
      break
    case 'timeout':
      title = '模型响应超时'
      detail = `等待上游返回超时（耗时 ${(durationMs / 1000).toFixed(1)}s，${charsNote}）。`
      suggestion = '通常是上游高负载或反代网络抖动所致，直接点击「重新生成」重试。'
      isAbnormal = true
      canContinue = emittedChars > 80
      canRegenerate = true
      break
    case 'rate-limit':
      title = '触发上游限流或额度不足'
      detail = `上游拒绝了本次请求${rawCode ? `（${rawCode}）` : ''}。${rawMessage ? `详情：${rawMessage}` : ''}`
      suggestion = '请稍等几秒后点击「重新生成」，或检查当前服务商 API 并发与余额。'
      isAbnormal = true
      canContinue = false
      canRegenerate = true
      break
    case 'context-overflow':
      title = '上下文长度超出模型窗口上限'
      detail = `当前历史消息 + 世界书 + 预设总长度超限。${rawMessage ? `详情：${rawMessage}` : ''}`
      suggestion = '请在右侧「酒馆状态 → 记忆」执行总结压缩，或暂时关闭部分世界书词条后再「重新生成」。'
      isAbnormal = true
      canContinue = false
      canRegenerate = true
      break
    case 'auth-error':
      title = 'API 鉴权失败或无模型权限'
      detail = `上游返回鉴权拒绝${rawCode ? `（${rawCode}）` : ''}。${rawMessage ? `详情：${rawMessage}` : ''}`
      suggestion = '请检查 DSH 的 API Key、服务商地址及当前模型权限配置。'
      isAbnormal = true
      canContinue = false
      canRegenerate = true
      break
    case 'network-error':
      title = '上游连接中断或服务暂不可用'
      detail = `流式连接意外断开（${charsNote}${rawCode ? ` · ${rawCode}` : ''}）。${rawMessage ? `详情：${rawMessage}` : ''}`
      suggestion = '网络或代理节点出现瞬断，直接点击「重新生成」重试即可。'
      isAbnormal = true
      canContinue = emittedChars > 80
      canRegenerate = true
      break
    case 'incomplete-stream':
      title = '流式输出异常中断（未收到结束标记）'
      detail = `连接在收到完整结束信号前关闭（${charsNote}），正文可能残缺。`
      suggestion = '可点「继续生成」补全结尾，或点「重新生成」重新作答。'
      isAbnormal = true
      canContinue = emittedChars > 0
      canRegenerate = true
      break
    case 'empty-output':
      title = '模型返回了空内容'
      detail = `流式已结束但未返回任何正文（常见于上游静默拦截、空回复或预设工具格式不兼容）。`
      suggestion = '点击「重新生成」重试；若频繁出现空回复，可打开「透视实验室」查看实际发送的请求体。'
      isAbnormal = true
      canContinue = false
      canRegenerate = true
      break
    case 'aborted':
      title = '流式请求异常中止'
      detail = `本轮输出被意外中止（${charsNote}）。${rawMessage ? `详情：${rawMessage}` : ''}`
      suggestion = '点击「重新生成」重新发起本轮对话。'
      isAbnormal = true
      canContinue = emittedChars > 80
      canRegenerate = true
      break
    case 'upstream-error':
      title = '模型调用返回异常'
      detail = `${rawCode ? `[${rawCode}] ` : ''}${rawMessage || '上游服务返回未知错误，本轮输出未能正常完成。'}`
      suggestion = '点击「重新生成」重试，或在「透视实验室」检查请求参数。'
      isAbnormal = true
      canContinue = false
      canRegenerate = true
      break
  }

  return {
    id,
    sessionId: input.sessionId,
    timestamp,
    kind,
    isAbnormal,
    title,
    detail,
    suggestion,
    ...(rawReason ? { rawReason } : {}),
    ...(rawCode ? { rawCode } : {}),
    ...(rawMessage ? { rawMessage } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.model ? { model: input.model } : {}),
    emittedChars,
    durationMs,
    ...(typeof input.maxTokens === 'number' ? { maxTokens: input.maxTokens } : {}),
    ...(typeof input.clampedMaxTokens === 'number' ? { clampedMaxTokens: input.clampedMaxTokens } : {}),
    ...(input.recoveredPartial ? { recoveredPartial: true } : {}),
    canContinue,
    canRegenerate,
    source: input.source,
  }
}
