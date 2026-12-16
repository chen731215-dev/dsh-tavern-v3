/**
 * In-Chat Stream Truncation & Anomaly Diagnostic Banner.
 *
 * Mounted inside `conversation.input.dock` (right above the composer) for enabled
 * Tavern sessions. Reactively checks `/api/tavern/sessions/:sid/stream-status`
 * whenever a generation transitions from running -> idle (zero continuous polling),
 * surfaces the exact finish/error cause (`max_tokens`, upstream content filter,
 * timeout, rate-limit, context overflow, empty output, etc.), and provides
 * one-click「重新生成」and「继续生成」actions.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { StreamDiagnostic, StreamOutcomeKind } from '../../core/types'
import { api } from '../api'
import { IconAlert, IconChevron, IconInspect, IconPlay, IconRefresh, IconX } from '../components/Icons'
import { Button } from '../components/ui'
import { tavernStore } from '../store'

interface SessionSnapLike {
  running?: boolean
}

export interface StreamStatusBannerProps {
  sessionId: string
  enabled: boolean
  initialDiagnostic?: StreamDiagnostic | null
  useSession?: <T>(selector: (snap: SessionSnapLike) => T) => T
}

const KIND_SEVERITY: Record<StreamOutcomeKind, 'warn' | 'danger' | 'neutral'> = {
  ok: 'neutral',
  'user-aborted': 'neutral',
  'max-tokens': 'warn',
  'content-filter': 'danger',
  timeout: 'danger',
  'rate-limit': 'warn',
  'context-overflow': 'danger',
  'auth-error': 'danger',
  'network-error': 'danger',
  'incomplete-stream': 'warn',
  'empty-output': 'warn',
  aborted: 'danger',
  'upstream-error': 'danger',
}

/**
 * Unwrap ugly nested JSON error payloads (e.g. `429: {"message":"{\n  \"error\": ..."}`)
 * into a concise, readable technical summary for the expandable details drawer.
 */
function formatReadableDetail(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) return ''

  // Extract deepest `"message": "..."` from escaped or plain JSON error blobs
  const tryExtractMessage = (input: string, depth = 0): string | null => {
    if (depth > 3) return null
    const start = input.indexOf('{')
    const end = input.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(input.slice(start, end + 1)) as Record<string, unknown>
        const errObj =
          parsed.error && typeof parsed.error === 'object'
            ? (parsed.error as Record<string, unknown>)
            : parsed
        if (typeof errObj.message === 'string' && errObj.message.trim()) {
          const inner = tryExtractMessage(errObj.message, depth + 1)
          return inner || errObj.message.trim()
        }
      } catch {
        // Fallback to regex extraction below when JSON is truncated
      }
    }
    const m = /\\?"message\\?"\s*:\s*\\?"([^"\\]{6,}(?:\\.[^"\\]*)*)\\?"/.exec(input)
    if (m?.[1]) {
      return m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\s+/g, ' ').trim()
    }
    return null
  }

  const extracted = tryExtractMessage(text)
  if (extracted) {
    const httpMatch = /\b([45]\d{2})\b/.exec(text)
    const cleaned = extracted.length > 220 ? `${extracted.slice(0, 217)}…` : extracted
    return httpMatch ? `HTTP ${httpMatch[1]} · ${cleaned}` : cleaned
  }

  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine.length > 220 ? `${singleLine.slice(0, 217)}…` : singleLine
}

function StreamStatusBannerBody({
  sessionId,
  enabled,
  running,
  initialDiagnostic,
}: {
  sessionId: string
  enabled: boolean
  running: boolean
  initialDiagnostic?: StreamDiagnostic | null
}) {
  const [diagnostic, setDiagnostic] = useState<StreamDiagnostic | null>(
    initialDiagnostic?.isAbnormal ? initialDiagnostic : null,
  )
  const [lastUserMessage, setLastUserMessage] = useState('')
  const [busyAction, setBusyAction] = useState<'regen' | 'continue' | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const prevRunningRef = useRef<boolean>(running)
  const dismissedIdRef = useRef<string | null>(null)

  const fetchStatus = useCallback(async () => {
    if (!sessionId || !enabled) return
    try {
      const res = await api.getSessionStreamStatus(sessionId)
      setLastUserMessage(res.lastUserMessage || '')
      if (res.diagnostic && res.diagnostic.isAbnormal && res.diagnostic.id !== dismissedIdRef.current) {
        setDiagnostic(res.diagnostic)
      } else {
        setDiagnostic(null)
      }
    } catch {
      // Non-fatal: keep UI quiet if status endpoint is briefly unreachable
    }
  }, [sessionId, enabled])

  // Sync on session switch / initial detail load
  useEffect(() => {
    dismissedIdRef.current = null
    setDetailsOpen(false)
    if (!enabled) {
      setDiagnostic(null)
      return
    }
    if (initialDiagnostic?.isAbnormal) {
      setDiagnostic(initialDiagnostic)
    }
    if (!running) {
      void fetchStatus()
    }
  }, [sessionId, enabled, initialDiagnostic, fetchStatus])

  // Hide immediately when generation starts; fetch exact outcome right after generation stops
  useEffect(() => {
    const wasRunning = prevRunningRef.current
    prevRunningRef.current = running
    if (!enabled) return
    if (running) {
      setDiagnostic(null)
      setBusyAction(null)
      setDetailsOpen(false)
      return
    }
    if (wasRunning && !running) {
      const timer = window.setTimeout(() => {
        void fetchStatus()
      }, 220)
      return () => window.clearTimeout(timer)
    }
    return undefined
  }, [running, enabled, fetchStatus])

  const readableDetail = useMemo(
    () => formatReadableDetail(diagnostic?.detail || ''),
    [diagnostic?.detail],
  )

  if (!enabled || running || !diagnostic || !diagnostic.isAbnormal) {
    return null
  }

  const isDanger = (KIND_SEVERITY[diagnostic.kind] ?? 'danger') === 'danger'
  const summaryLine = diagnostic.suggestion?.trim() || readableDetail
  const hasExtraDetail = Boolean(
    (readableDetail && readableDetail !== summaryLine) || diagnostic.rawCode,
  )

  const handleDismiss = () => {
    const id = diagnostic.id
    dismissedIdRef.current = id
    setDiagnostic(null)
    void api.dismissSessionStreamStatus(sessionId, id).catch(() => {})
  }

  const handleRegenerate = async () => {
    setBusyAction('regen')
    const id = diagnostic.id
    let userMsg = lastUserMessage
    try {
      if (!userMsg) {
        const fresh = await api.getSessionStreamStatus(sessionId).catch(() => null)
        if (fresh?.lastUserMessage) userMsg = fresh.lastUserMessage
      }
      dismissedIdRef.current = id
      setDiagnostic(null)
      void api.dismissSessionStreamStatus(sessionId, id).catch(() => {})

      const outcome = tavernStore.triggerRegenerate(sessionId, userMsg)
      if (outcome === 'native') {
        tavernStore.toast('已触发重新生成', 'ok')
      } else if (outcome === 'sent') {
        tavernStore.toast('已重新发起上一轮请求', 'ok')
      } else if (outcome === 'filled') {
        tavernStore.toast('已将上一轮消息填入输入框，请按回车发送', 'info')
      } else {
        tavernStore.toast('未能自动触发重新生成，请手动点击发送', 'err')
      }
    } finally {
      setBusyAction(null)
    }
  }

  const handleContinue = () => {
    setBusyAction('continue')
    const id = diagnostic.id
    dismissedIdRef.current = id
    setDiagnostic(null)
    void api.dismissSessionStreamStatus(sessionId, id).catch(() => {})
    const outcome = tavernStore.triggerContinue(sessionId)
    if (outcome === 'sent') {
      tavernStore.toast('已发送续写指令', 'ok')
    } else if (outcome === 'filled') {
      tavernStore.toast('已将续写指令填入输入框，请按回车发送', 'info')
    } else {
      tavernStore.toast('未能自动写入输入框，请手动输入「继续」', 'err')
    }
    setBusyAction(null)
  }

  return (
    <div
      className={`tv3-stream-banner ${isDanger ? 'tv3-stream-banner-danger' : 'tv3-stream-banner-warn'}`}
      role="status"
      aria-live="polite"
    >
      <div className="tv3-stream-banner-row">
        <div className="tv3-stream-banner-icon" aria-hidden="true">
          <IconAlert size={14} />
        </div>

        <div className="tv3-stream-banner-main">
          <div className="tv3-stream-banner-head">
            <strong className="tv3-stream-banner-title">{diagnostic.title}</strong>
            {diagnostic.model && (
              <span className="tv3-stream-banner-meta">{diagnostic.model}</span>
            )}
            {diagnostic.emittedChars > 0 && (
              <span className="tv3-stream-banner-meta">已输出 {diagnostic.emittedChars} 字</span>
            )}
          </div>
          {summaryLine && <div className="tv3-stream-banner-desc">{summaryLine}</div>}
        </div>

        <div className="tv3-stream-banner-actions">
          {diagnostic.canContinue && (
            <Button
              variant="secondary"
              size="sm"
              loading={busyAction === 'continue'}
              onClick={handleContinue}
            >
              <IconPlay size={12} />
              <span>继续</span>
            </Button>
          )}
          {diagnostic.canRegenerate && (
            <Button
              variant="primary"
              size="sm"
              loading={busyAction === 'regen'}
              onClick={() => void handleRegenerate()}
            >
              <IconRefresh size={12} />
              <span>重试</span>
            </Button>
          )}
          {hasExtraDetail && (
            <button
              type="button"
              className={`tv3-stream-banner-toggle ${detailsOpen ? 'is-open' : ''}`}
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((v) => !v)}
            >
              <span>详情</span>
              <IconChevron size={12} dir={detailsOpen ? 'up' : 'down'} />
            </button>
          )}
          <button
            type="button"
            className="tv3-stream-banner-close"
            aria-label="关闭提示"
            title="关闭"
            onClick={handleDismiss}
          >
            <IconX size={13} />
          </button>
        </div>
      </div>

      {detailsOpen && hasExtraDetail && (
        <div className="tv3-stream-banner-details">
          <div className="tv3-stream-banner-details-body">
            {diagnostic.rawCode && (
              <code className="tv3-stream-banner-code">{diagnostic.rawCode}</code>
            )}
            {readableDetail && <span>{readableDetail}</span>}
          </div>
          <button
            type="button"
            className="tv3-stream-banner-inspect"
            onClick={() => tavernStore.openWorkspaceTab('inspector')}
          >
            <IconInspect size={12} />
            <span>透视实验室</span>
          </button>
        </div>
      )}
    </div>
  )
}

function StreamStatusBannerWithHook({
  useSession,
  ...rest
}: StreamStatusBannerProps & { useSession: NonNullable<StreamStatusBannerProps['useSession']> }) {
  const running = useSession((s) => Boolean(s?.running))
  return <StreamStatusBannerBody {...rest} running={running} />
}

export function StreamStatusBanner(props: StreamStatusBannerProps) {
  if (!props.sessionId || !props.enabled) return null
  if (props.useSession) {
    return <StreamStatusBannerWithHook {...props} useSession={props.useSession} />
  }
  return <StreamStatusBannerBody {...props} running={false} />
}
