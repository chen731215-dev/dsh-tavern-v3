/**
 * Greetings Switcher + Session Memory Panel for RightSidebarTab.
 */

import { stripGreetingEnvelopes } from '../../core/macro-engine'
import type { MemoryItem } from '../../core/types'
import { IconChevron, IconPlay, IconPlus, IconSparkles, IconTrash } from '../components/Icons'
import { Badge, Button } from '../components/ui'

export interface SidebarMemoryPanelProps {
  greetings: string[]
  safeGreetingIndex: number
  hasInteractiveGreeting?: boolean
  onOpenInteractiveGreeting?: () => void
  onChangeGreetingIndex: (nextIndex: number) => void
  onInsertGreeting: () => void
  memoryItems: MemoryItem[]
  newMem: string
  onChangeNewMem: (value: string) => void
  onAddMemory: () => void
  onDeleteMemory: (id: string) => void
  summarizing: boolean
  compacting: boolean
  onSummarize: () => void
  onCompactMemory: () => void
}

export function SidebarMemoryPanel({
  greetings,
  safeGreetingIndex,
  hasInteractiveGreeting,
  onOpenInteractiveGreeting,
  onChangeGreetingIndex,
  onInsertGreeting,
  memoryItems,
  newMem,
  onChangeNewMem,
  onAddMemory,
  onDeleteMemory,
  summarizing,
  compacting,
  onSummarize,
  onCompactMemory,
}: SidebarMemoryPanelProps) {
  return (
    <>
      {greetings.length > 0 && (
        <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="tv3-row-between">
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>
              开场白切换（{safeGreetingIndex + 1} / {greetings.length}）
            </span>
            <div className="tv3-row">
              {greetings.length > 1 && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label="上一段开场白"
                    title="上一段开场白"
                    onClick={() =>
                      onChangeGreetingIndex((safeGreetingIndex - 1 + greetings.length) % greetings.length)
                    }
                  >
                    <IconChevron size={13} dir="left" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label="下一段开场白"
                    title="下一段开场白"
                    onClick={() => onChangeGreetingIndex((safeGreetingIndex + 1) % greetings.length)}
                  >
                    <IconChevron size={13} dir="right" />
                  </Button>
                </>
              )}
              {hasInteractiveGreeting && onOpenInteractiveGreeting && (
                <Button variant="primary" size="sm" onClick={onOpenInteractiveGreeting}>
                  <IconSparkles size={12} />
                  <span>交互主页</span>
                </Button>
              )}
              <Button variant={hasInteractiveGreeting ? 'secondary' : 'primary'} size="sm" onClick={onInsertGreeting}>
                <IconPlay size={12} />
                <span>填入</span>
              </Button>
            </div>
          </div>
          {greetings.length > 1 && (
            <select
              className="tv3-select"
              value={safeGreetingIndex}
              aria-label="直接选择开场白"
              onChange={(e) => onChangeGreetingIndex(Number(e.target.value) || 0)}
            >
              {greetings.map((raw, idx) => {
                const preview = stripGreetingEnvelopes(raw).replace(/\s+/g, ' ').trim().slice(0, 28)
                return (
                  <option key={idx} value={idx}>
                    {idx === 0 ? '#1 主开场' : `#${idx + 1} 备选`}
                    {preview ? ` · ${preview}` : ''}
                  </option>
                )
              })}
            </select>
          )}
          <div className="tv3-field-hint" style={{ maxHeight: 72, overflow: 'hidden' }}>
            {stripGreetingEnvelopes(greetings[safeGreetingIndex] ?? '').slice(0, 180)}
          </div>
        </div>
      )}

      <div className="tv3-row-between" style={{ flexWrap: 'wrap', gap: 6 }}>
        <span className="tv3-section-label" style={{ margin: 0 }}>
          会话记忆（{memoryItems.length}）
        </span>
        <div className="tv3-row" style={{ gap: 6 }}>
          {memoryItems.length >= 4 && (
            <Button variant="ghost" size="sm" loading={compacting} onClick={onCompactMemory}>
              <span>合并旧记忆</span>
            </Button>
          )}
          <Button variant="secondary" size="sm" loading={summarizing} onClick={onSummarize}>
            <IconSparkles size={13} />
            <span>AI 总结当前剧情</span>
          </Button>
        </div>
      </div>

      <div className="tv3-row">
        <input
          className="tv3-input"
          style={{ flex: 1 }}
          placeholder="手动补充一条剧情记忆…"
          value={newMem}
          onChange={(e) => onChangeNewMem(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              onAddMemory()
            }
          }}
        />
        <Button variant="primary" size="sm" onClick={onAddMemory}>
          <IconPlus size={13} />
          <span>添加</span>
        </Button>
      </div>

      {memoryItems.length === 0 ? (
        <div className="tv3-field-hint">暂无剧情记忆。</div>
      ) : (
        <div className="tv3-list">
          {memoryItems.map((item) => (
            <div key={item.id} className="tv3-card" style={{ padding: '10px 12px' }}>
              <div className="tv3-row-between" style={{ marginBottom: 4 }}>
                <Badge tone={item.source === 'summary' ? 'brand' : 'neutral'}>
                  {item.source === 'summary' ? 'AI 总结' : '手动记录'}
                </Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label="删除记忆"
                  onClick={() => onDeleteMemory(item.id)}
                >
                  <IconTrash size={13} />
                </Button>
              </div>
              <div style={{ fontSize: 12.5, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                {item.content}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
