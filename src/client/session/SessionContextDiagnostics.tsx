/**
 * Right Column of SessionBindingModal: Live Context Token Budget & Prompt Preview.
 */

import type { SessionDetailResponse } from '../../core/api-contract'
import { Badge, CollapsibleCard } from '../components/ui'

export interface SessionContextDiagnosticsProps {
  detail: SessionDetailResponse
  enabled: boolean
  isDraftDirty: boolean
}

export function SessionContextDiagnostics({
  detail,
  enabled,
  isDraftDirty,
}: SessionContextDiagnosticsProps) {
  const stats = detail.promptPreview.stats
  const tokenPct = stats ? Math.min(100, Math.round((stats.estimatedTokens / 16000) * 100)) : 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="tv3-card">
        <div className="tv3-row-between">
          <span className="tv3-card-title">本轮上下文诊断</span>
          <div className="tv3-row" style={{ gap: 6 }}>
            {isDraftDirty && <Badge tone="warn">改动未保存，保存后刷新诊断</Badge>}
            <Badge tone={enabled ? 'success' : 'neutral'}>{enabled ? '生效中' : '未启用'}</Badge>
          </div>
        </div>
        <div className="tv3-meter-bar">
          <div className="tv3-meter-fill" style={{ width: `${tokenPct}%` }} />
        </div>
        <div className="tv3-row-between" style={{ fontSize: 12, marginBottom: 10 }}>
          <span>总字符：{stats?.totalChars ?? 0}</span>
          <strong>约 {stats?.estimatedTokens ?? 0} tokens</strong>
        </div>

        {stats && (
          <div className="tv3-meter-rows">
            <div className="tv3-meter-row">
              <span>角色卡</span>
              <span className="tv3-meter-val">{stats.card} 字</span>
            </div>
            <div className="tv3-meter-row">
              <span>玩家人设</span>
              <span className="tv3-meter-val">{stats.persona} 字</span>
            </div>
            <div className="tv3-meter-row">
              <span>世界书</span>
              <span className="tv3-meter-val">{stats.worldbook} 字</span>
            </div>
            <div className="tv3-meter-row">
              <span>写作预设</span>
              <span className="tv3-meter-val">{stats.writingPreset} 字</span>
            </div>
            <div className="tv3-meter-row">
              <span>记忆总结</span>
              <span className="tv3-meter-val">{stats.memory} 字</span>
            </div>
            <div className="tv3-meter-row">
              <span>实时变量</span>
              <span className="tv3-meter-val">{stats.variables} 字</span>
            </div>
            <div className="tv3-meter-row">
              <span>风格与约束</span>
              <span className="tv3-meter-val">{stats.style} 字</span>
            </div>
            <div className="tv3-meter-row">
              <span>作者注释</span>
              <span className="tv3-meter-val">{stats.authorNote} 字</span>
            </div>
            {stats.nsfw > 0 && (
              <div className="tv3-meter-row">
                <span>自定义提示段</span>
                <span className="tv3-meter-val">{stats.nsfw} 字</span>
              </div>
            )}
          </div>
        )}

        {stats && stats.matchedWorldbookEntries.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div className="tv3-field-hint" style={{ marginBottom: 6 }}>
              已命中的世界书词条（{stats.matchedWorldbookEntries.length}）
            </div>
            <div className="tv3-chip-list">
              {stats.matchedWorldbookEntries.slice(0, 16).map((name, i) => (
                <Badge key={`${name}-${i}`} tone="neutral">
                  {name}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </div>

      {detail.promptPreview.cardSection && (
        <CollapsibleCard title="原始系统提示词预览">
          <pre className="tv3-code-pre">
            {detail.promptPreview.cardSection}
            {detail.promptPreview.nsfwSection
              ? `\n\n--- [自定义提示段] ---\n\n${detail.promptPreview.nsfwSection}`
              : ''}
          </pre>
        </CollapsibleCard>
      )}
    </div>
  )
}
