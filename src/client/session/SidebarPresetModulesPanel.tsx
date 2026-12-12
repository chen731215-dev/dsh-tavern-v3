/**
 * Inline Per-Session Writing Preset Module Checklist for RightSidebarTab.
 *
 * Allows toggling individual preset modules ON/OFF for the current session right
 * beside the chat (persisted via `binding.disabledWritingModuleIds` without mutating
 * the global writing preset library).
 */

import { useMemo, useState } from 'react'
import type { WritingPreset } from '../../core/types'
import { IconChevron } from '../components/Icons'
import { Badge, Button } from '../components/ui'

export interface SidebarPresetModulesPanelProps {
  preset: WritingPreset | null
  disabledModuleIds: string[]
  saving: boolean
  onChangeDisabledIds: (nextDisabledIds: string[]) => Promise<void> | void
}

export function SidebarPresetModulesPanel({
  preset,
  disabledModuleIds,
  saving,
  onChangeDisabledIds,
}: SidebarPresetModulesPanelProps) {
  const [expanded, setExpanded] = useState(false)
  const [query, setQuery] = useState('')
  const [previewId, setPreviewId] = useState<string | null>(null)

  const disabledSet = useMemo(() => new Set(disabledModuleIds), [disabledModuleIds])

  const filtered = useMemo(() => {
    if (!preset) return []
    const q = query.trim().toLowerCase()
    if (!q) return preset.modules
    return preset.modules.filter(
      (m) => m.name.toLowerCase().includes(q) || m.content.toLowerCase().includes(q),
    )
  }, [preset, query])

  if (!preset) {
    return (
      <div className="tv3-card" style={{ padding: '10px 12px' }}>
        <div className="tv3-row-between">
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>预设条目精细开关</span>
          <Badge tone="neutral">未绑定预设</Badge>
        </div>
        <div className="tv3-field-hint" style={{ marginTop: 4 }}>
          在「本对话配置」绑定写作预设后，可在此逐条勾选/取消单个预设条目，无需复制预设。
        </div>
      </div>
    )
  }

  const libEnabledCount = preset.modules.filter((m) => m.enabled).length
  const activeCount = preset.modules.filter((m) => m.enabled && !disabledSet.has(m.id)).length
  const overriddenCount = preset.modules.filter((m) => m.enabled && disabledSet.has(m.id)).length

  const handleToggle = (modId: string) => {
    if (saving) return
    const exists = disabledSet.has(modId)
    const next = exists
      ? disabledModuleIds.filter((id) => id !== modId)
      : [...disabledModuleIds, modId]
    void onChangeDisabledIds(next)
  }

  const handleResetAll = () => {
    if (saving || disabledModuleIds.length === 0) return
    void onChangeDisabledIds([])
  }

  const handleDisableAll = () => {
    if (saving) return
    const allEnabledIds = preset.modules.filter((m) => m.enabled).map((m) => m.id)
    void onChangeDisabledIds(allEnabledIds)
  }

  return (
    <div className="tv3-card" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        className="tv3-row-between"
        style={{ cursor: 'pointer' }}
        onClick={() => setExpanded((v) => !v)}
      >
        <div className="tv3-row" style={{ gap: 6, minWidth: 0 }}>
          <IconChevron size={13} dir={expanded ? 'down' : 'right'} />
          <span style={{ fontSize: 12.5, fontWeight: 650, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            预设条目：{preset.name}
          </span>
        </div>
        <div className="tv3-row" style={{ gap: 4, flexShrink: 0 }}>
          <Badge tone={overriddenCount > 0 ? 'warn' : 'brand'}>
            {activeCount}/{libEnabledCount}
          </Badge>
        </div>
      </div>

      {expanded && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="tv3-row" style={{ gap: 6 }}>
            <input
              className="tv3-input"
              style={{ flex: 1, minWidth: 0 }}
              placeholder={`筛选 ${preset.modules.length} 条预设模块…`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {overriddenCount > 0 && (
              <Button variant="ghost" size="sm" disabled={saving} onClick={handleResetAll}>
                恢复默认
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={saving} onClick={handleDisableAll}>
              全停
            </Button>
          </div>

          <div className="tv3-entry-checklist tv3-scroll" style={{ maxHeight: 280 }}>
            {filtered.length === 0 ? (
              <div className="tv3-field-hint" style={{ padding: '6px 4px' }}>
                未找到匹配的预设条目。
              </div>
            ) : (
              filtered.map((mod) => {
                const libDisabled = !mod.enabled
                const checked = mod.enabled && !disabledSet.has(mod.id)
                const isPreview = previewId === mod.id
                return (
                  <div key={mod.id}>
                    <div
                      className={`tv3-entry-check-item ${libDisabled ? 'tv3-entry-check-disabled' : ''}`}
                    >
                      <input
                        type="checkbox"
                        className="tv3-checkbox"
                        checked={checked}
                        disabled={libDisabled || saving}
                        aria-label={`本会话启用模块 ${mod.name || '未命名'}`}
                        onChange={() => !libDisabled && handleToggle(mod.id)}
                      />
                      <span
                        className="tv3-entry-check-main"
                        style={{ cursor: 'pointer' }}
                        onClick={() => setPreviewId(isPreview ? null : mod.id)}
                      >
                        <span className="tv3-entry-check-name">{mod.name || '未命名模块'}</span>
                        {mod.content.trim() && (
                          <span className="tv3-entry-check-meta">
                            {mod.content.replace(/\s+/g, ' ').trim().slice(0, 44)}
                          </span>
                        )}
                      </span>
                      <span className="tv3-entry-check-tags">
                        <Badge tone="neutral">{mod.role}</Badge>
                        {libDisabled && <Badge tone="neutral">库停</Badge>}
                      </span>
                    </div>
                    {isPreview && mod.content.trim() && (
                      <div className="tv3-mod-preview-box tv3-scroll">{mod.content}</div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}
