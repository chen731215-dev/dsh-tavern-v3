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

import { useCallback, useEffect, useRef, useState } from 'react'
import type { StreamDiagnostic, StreamOutcomeKind } from '../../core/types'
import { api } from '../api'
import { IconAlert, IconInspect, IconPlay, IconRefresh, IconX } from '../components/Icons'
import { Badge, Button } from '../components/ui'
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

const KIND_BADGE_META: Record<
  StreamOutcomeKind,
  { label: string; tone: 'warn' | 'danger' | 'neutral' | 'brand' }
> = {
  ok: { label: '正常', tone: 'neutral' },
  'user-aborted': { label: '已中止', tone: 'neutral' },
  'max-tokens': { label: 'max_tokens 截断', tone: 'warn' },
  'content-filter': { label: '上游过滤拦截', tone: 'danger' },
  timeout: { label: '响应超时', tone: 'danger' },
  'rate-limit': { label: '限流 / 额度', tone: 'warn' },
  'context-overflow': { label: '上下文超长', tone: 'danger' },
  'auth-error': { label: '鉴权失败', tone: 'danger' },
  'network-error': { label: '连接中断', tone: 'danger' },
  'incomplete-stream': { label: '流式中断', tone: 'warn' },
  'empty-output': { label: '空回复', tone: 'warn' },
  aborted: { label: '异常中止', tone: 'danger' },
  'upstream-error': { label: '上游异常', tone: 'danger' },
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

  if (!enabled || running || !diagnostic || !diagnostic.isAbnormal) {
    return null
  }

  const meta = KIND_BADGE_META[diagnostic.kind] ?? KIND_BADGE_META['upstream-error']
  const isDanger = meta.tone === 'danger'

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
      <div className="tv3-stream-banner-main">
        <div className="tv3-stream-banner-head">
          <IconAlert size={15} style={{ flexShrink: 0 }} />
          <strong className="tv3-stream-banner-title">{diagnostic.title}</strong>
          <Badge tone={meta.tone}>{meta.label}</Badge>
          {diagnostic.model && <Badge tone="neutral">{diagnostic.model}</Badge>}
          {diagnostic.emittedChars > 0 && (
            <Badge tone="neutral">已输出 {diagnostic.emittedChars} 字</Badge>
          )}
          {diagnostic.rawCode && <Badge tone="neutral">{diagnostic.rawCode}</Badge>}
        </div>
        <div className="tv3-stream-banner-desc">
          <span>{diagnostic.detail}</span>
          {diagnostic.suggestion && (
            <span className="tv3-stream-banner-hint"> {diagnostic.suggestion}</span>
          )}
        </div>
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
            <span>继续生成</span>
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
            <span>重新生成</span>
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          title="打开透视实验室查看详情"
          aria-label="打开透视实验室"
          onClick={() => tavernStore.openWorkspaceTab('inspector')}
        >
          <IconInspect size={13} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          aria-label="关闭提示"
          onClick={handleDismiss}
        >
          <IconX size={13} />
        </Button>
      </div>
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
