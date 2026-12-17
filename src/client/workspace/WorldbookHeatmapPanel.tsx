/**
 * Worldbook Conflict Diagnostics & Interactive Trigger Heatmap Panel.
 *
 * Embedded inside `WorldbooksTab` drill-in editor: visualizes constant vs keyword
 * distribution, duplicate-keyword conflicts, dead entries, quota pressure, and live
 * simulated triggers against arbitrary test text.
 */

import { useMemo, useState } from 'react'
import type { Worldbook, WorldbookTraceStatus } from '../../core/types'
import { analyzeWorldbookHealth } from '../../core/worldbook-analyzer'
import { IconAlert } from '../components/Icons'
import { Badge, Button, CollapsibleCard, Field } from '../components/ui'

export interface WorldbookHeatmapPanelProps {
  book: Worldbook
  maxEntries: number
  onSelectEntry: (entryId: string) => void
  onFilterKeyword: (keyword: string) => void
}

const CELL_STATUS_META: Record<
  WorldbookTraceStatus,
  { label: string; cls: string }
> = {
  constant: { label: '蓝灯常驻', cls: 'tv3-hm-constant' },
  keyword: { label: '绿灯命中', cls: 'tv3-hm-hit' },
  full: { label: '全量注入', cls: 'tv3-hm-hit' },
  'evicted-max': { label: '超条数淘汰', cls: 'tv3-hm-evicted' },
  'evicted-chars': { label: '超字数淘汰', cls: 'tv3-hm-evicted' },
  missed: { label: '待触发', cls: 'tv3-hm-idle' },
  disabled: { label: '已停用', cls: 'tv3-hm-disabled' },
  'skipped-initvar': { label: '初始变量', cls: 'tv3-hm-disabled' },
}

const HEATMAP_PAGE_SIZE = 80

export function WorldbookHeatmapPanel({
  book,
  maxEntries,
  onSelectEntry,
  onFilterKeyword,
}: WorldbookHeatmapPanelProps) {
  const [testText, setTestText] = useState('')
  const [hmPage, setHmPage] = useState(1)

  const report = useMemo(
    () => analyzeWorldbookHealth(book, { maxEntries, testText }),
    [book, maxEntries, testText],
  )

  const warnCount = report.risks.filter((r) => r.severity === 'warn').length
  const totalHmPages = Math.max(1, Math.ceil(report.cells.length / HEATMAP_PAGE_SIZE))
  const safeHmPage = Math.min(hmPage, totalHmPages)
  const hmStart = (safeHmPage - 1) * HEATMAP_PAGE_SIZE
  const visibleCells = report.cells.slice(hmStart, hmStart + HEATMAP_PAGE_SIZE)

  return (
    <CollapsibleCard
      title="触发热力图与冲突体检"
      defaultOpen={warnCount > 0}
      badge={
        <div className="tv3-row" style={{ gap: 6 }}>
          <Badge tone="brand">蓝灯 {report.constantEntries}</Badge>
          <Badge tone="neutral">绿灯 {report.keywordEntries}</Badge>
          <Badge tone="neutral">~{report.estimatedTokens} tokens</Badge>
          {warnCount > 0 ? (
            <Badge tone="warn">{warnCount} 项冲突/风险</Badge>
          ) : (
            <Badge tone="success">体检健康</Badge>
          )}
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="tv3-row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
            <span className="tv3-hm-legend">
              <span className="tv3-hm-dot tv3-hm-constant" />
              常驻 ({report.constantEntries})
            </span>
            <span className="tv3-hm-legend">
              <span className="tv3-hm-dot tv3-hm-hit" />
              命中 ({report.triggeredCount})
            </span>
            <span className="tv3-hm-legend">
              <span className="tv3-hm-dot tv3-hm-evicted" />
              配额淘汰 ({report.evictedCount})
            </span>
            <span className="tv3-hm-legend">
              <span className="tv3-hm-dot tv3-hm-risk" />
              冲突/死词条
            </span>
          </div>
          <span className="tv3-field-hint" style={{ margin: 0 }}>
            常驻配额占用 {report.constantEntries}/{report.maxEntries}（{report.constantQuotaPct}%）· 点击任意热力格直达词条
          </span>
        </div>

        <Field
          label="实时触发模拟"
          hint="输入一句玩家对话或关键词，热力图即时高亮将命中的绿灯词条与被配额淘汰的词条。"
        >
          <div className="tv3-row" style={{ gap: 6 }}>
            <input
              className="tv3-input"
              style={{ flex: 1 }}
              placeholder="输入测试对话文本（如：主角来到青云宗大殿，取出灵石…）"
              value={testText}
              onChange={(e) => setTestText(e.target.value)}
            />
            {testText && (
              <Button variant="ghost" size="sm" onClick={() => setTestText('')}>
                清空
              </Button>
            )}
          </div>
        </Field>

        {report.cells.length > 0 && (
          <>
            {totalHmPages > 1 && (
              <div className="tv3-row-between" style={{ fontSize: 12 }}>
                <span className="tv3-field-hint" style={{ margin: 0 }}>
                  热力格分页：第 {hmStart + 1}–{Math.min(hmStart + HEATMAP_PAGE_SIZE, report.cells.length)} / {report.cells.length} 条（第 {safeHmPage} / {totalHmPages} 页）
                </span>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safeHmPage <= 1}
                    onClick={() => setHmPage((p) => Math.max(1, p - 1))}
                  >
                    上一页
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safeHmPage >= totalHmPages}
                    onClick={() => setHmPage((p) => Math.min(totalHmPages, p + 1))}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            )}
            <div className="tv3-hm-grid">
              {visibleCells.map((cell) => {
              const meta = CELL_STATUS_META[cell.status] ?? CELL_STATUS_META.missed
              const hasIssue = cell.hasConflict || cell.isDead
              const titleLines = [
                `${cell.entryName}（#${cell.order} · ${cell.position === 'before' ? '前置' : '后置'}）`,
                `状态：${meta.label}`,
                `字数：${cell.chars} 字（占启用总字数 ${cell.charSharePct}%）`,
                cell.matchedKeys.length > 0 ? `命中关键词：${cell.matchedKeys.join('、')}` : '',
                cell.hasConflict ? '⚠ 含重复关键词冲突' : '',
                cell.isDead ? '⚠ 死词条：未填关键词且非常驻' : '',
              ]
                .filter(Boolean)
                .join('\n')

              return (
                <button
                  key={cell.entryId}
                  type="button"
                  className={`tv3-hm-cell ${meta.cls} ${hasIssue ? 'tv3-hm-cell-issue' : ''}`}
                  title={titleLines}
                  onClick={() => onSelectEntry(cell.entryId)}
                >
                  <span className="tv3-hm-cell-name">{cell.entryName}</span>
                  <span className="tv3-hm-cell-meta">
                    #{cell.order} · {cell.chars}字
                    {cell.matchedKeys.length > 0 ? ` · 命中:${cell.matchedKeys[0]}` : ''}
                  </span>
                </button>
              )
            })}
            </div>
          </>
        )}

        {report.risks.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {report.risks.map((risk, idx) => (
              <div
                key={`${risk.kind}-${idx}`}
                className={`tv3-banner ${risk.severity === 'warn' ? 'tv3-banner-warn' : 'tv3-banner-brand'} tv3-row-between`}
                style={{ padding: '8px 10px', fontSize: 12 }}
              >
                <div className="tv3-row" style={{ alignItems: 'flex-start', gap: 6 }}>
                  <IconAlert size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span>{risk.message}</span>
                </div>
                {risk.kind === 'duplicate-key' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const match = risk.message.match(/「([^」]+)」/)
                      if (match?.[1]) onFilterKeyword(match[1])
                    }}
                  >
                    筛选冲突词条
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </CollapsibleCard>
  )
}
