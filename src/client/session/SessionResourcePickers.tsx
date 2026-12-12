/**
 * Per-Session Decoupled Resource Pickers:
 *  - `PresetModulePickerCard`: per-session writing module override checklist & inline preview
 *  - `WorldbookPickerSection`: per-session worldbook & entry-level override checklist
 */

import { useMemo, useState } from 'react'
import type { CharacterCard, Worldbook, WritingPreset } from '../../core/types'
import { IconChevron } from '../components/Icons'
import { Badge, Button, Field } from '../components/ui'

export interface PresetModulePickerCardProps {
  preset: WritingPreset
  disabledModSet: Set<string>
  onToggleModule: (modId: string) => void
  onSetAllModules: (preset: WritingPreset, selectAll: boolean) => void
}

export function PresetModulePickerCard({
  preset,
  disabledModSet,
  onToggleModule,
  onSetAllModules,
}: PresetModulePickerCardProps) {
  const [expanded, setExpanded] = useState(false)
  const [modSearch, setModSearch] = useState('')
  const [previewModId, setPreviewModId] = useState<string | null>(null)

  const filteredModules = useMemo(() => {
    const q = modSearch.trim().toLowerCase()
    if (!q) return preset.modules
    return preset.modules.filter(
      (m) => m.name.toLowerCase().includes(q) || m.content.toLowerCase().includes(q),
    )
  }, [preset, modSearch])

  const activeModuleCount = preset.modules.filter((m) => m.enabled && !disabledModSet.has(m.id)).length

  return (
    <div className="tv3-picker-card tv3-picker-card-on">
      <div className="tv3-picker-head">
        <div className="tv3-row" style={{ gap: 6, minWidth: 0 }}>
          <span className="tv3-picker-title">{preset.name}</span>
          <Badge tone="brand">写作预设</Badge>
        </div>
        <button
          type="button"
          className="tv3-picker-expand-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span>
            调整本对话模块 (启用 {activeModuleCount} / 总 {preset.modules.length})
          </span>
          <IconChevron size={13} dir={expanded ? 'down' : 'right'} />
        </button>
      </div>

      {expanded && (
        <div className="tv3-picker-body">
          {preset.modules.length === 0 ? (
            <div className="tv3-field-hint" style={{ padding: '4px 2px' }}>
              此写作预设暂无提示词模块。
            </div>
          ) : (
            <>
              <div className="tv3-picker-toolbar">
                {preset.modules.length > 8 ? (
                  <input
                    className="tv3-input tv3-picker-search"
                    placeholder={`筛选 ${preset.modules.length} 条模块…`}
                    value={modSearch}
                    onChange={(e) => setModSearch(e.target.value)}
                  />
                ) : (
                  <span className="tv3-field-hint">
                    逐条勾选本对话启用的模块（不修改全局素材库）
                  </span>
                )}
                <div className="tv3-row" style={{ gap: 4, flexShrink: 0 }}>
                  <Button variant="ghost" size="sm" onClick={() => onSetAllModules(preset, true)}>
                    全选
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => onSetAllModules(preset, false)}>
                    全不选
                  </Button>
                </div>
              </div>

              <div className="tv3-entry-checklist tv3-scroll">
                {filteredModules.length === 0 ? (
                  <div className="tv3-field-hint" style={{ padding: '6px 4px' }}>
                    未找到匹配的模块。
                  </div>
                ) : (
                  filteredModules.map((mod) => {
                    const libDisabled = !mod.enabled
                    const modChecked = mod.enabled && !disabledModSet.has(mod.id)
                    const isPreviewing = previewModId === mod.id
                    return (
                      <div key={mod.id}>
                        <div
                          className={`tv3-entry-check-item ${libDisabled ? 'tv3-entry-check-disabled' : ''}`}
                        >
                          <input
                            type="checkbox"
                            className="tv3-checkbox"
                            checked={modChecked}
                            disabled={libDisabled}
                            aria-label={`启用模块 ${mod.name || '未命名模块'}`}
                            onChange={() => !libDisabled && onToggleModule(mod.id)}
                          />
                          <span
                            className="tv3-entry-check-main"
                            style={{ cursor: 'pointer' }}
                            onClick={() => setPreviewModId(isPreviewing ? null : mod.id)}
                          >
                            <span className="tv3-entry-check-name">{mod.name || '未命名模块'}</span>
                            {mod.content.trim() && (
                              <span className="tv3-entry-check-meta">
                                {mod.content.replace(/\s+/g, ' ').trim().slice(0, 52)}
                              </span>
                            )}
                          </span>
                          <span className="tv3-entry-check-tags">
                            <Badge tone="neutral">{mod.role}</Badge>
                            {libDisabled && <Badge tone="neutral">库内停用</Badge>}
                            {mod.content.trim() && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setPreviewModId(isPreviewing ? null : mod.id)}
                              >
                                {isPreviewing ? '收起' : '查看'}
                              </Button>
                            )}
                          </span>
                        </div>
                        {isPreviewing && mod.content.trim() && (
                          <div className="tv3-mod-preview-box tv3-scroll">{mod.content}</div>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export interface WorldbookPickerSectionProps {
  worldbooks: Worldbook[]
  selectedWorldbookIds: string[]
  activeCard: CharacterCard | null
  isEntryDisabled: (wbId: string, entryId: string) => boolean
  onToggleWorldbook: (wbId: string) => void
  onToggleEntry: (wbId: string, entryId: string) => void
  onSetAllEntries: (wb: Worldbook, selectAll: boolean) => void
}

export function WorldbookPickerSection({
  worldbooks,
  selectedWorldbookIds,
  activeCard,
  isEntryDisabled,
  onToggleWorldbook,
  onToggleEntry,
  onSetAllEntries,
}: WorldbookPickerSectionProps) {
  const [expandedWbIds, setExpandedWbIds] = useState<Record<string, boolean>>({})
  const [wbSearch, setWbSearch] = useState<Record<string, string>>({})

  return (
    <Field
      label="世界书与条目选择"
      hint="勾选本对话要挂载的世界书（支持独立库与角色内嵌）；展开可控制单条条目在本对话内的启停。"
      extra={
        <Badge tone="neutral">
          已选 {selectedWorldbookIds.length} / {worldbooks.length} 本
        </Badge>
      }
    >
      {worldbooks.length === 0 ? (
        <div className="tv3-field-hint">素材库暂无世界书，可在「酒馆工作台 → 世界书」中导入或新建。</div>
      ) : (
        <div className="tv3-picker-list">
          {worldbooks.map((wb) => {
            const checked = selectedWorldbookIds.includes(wb.id)
            const isActiveEmb = Boolean(
              activeCard?.embeddedWorldbookId && wb.id === activeCard.embeddedWorldbookId,
            )
            const expanded = Boolean(expandedWbIds[wb.id])
            const totalEntryCount = wb.entries.length
            const activeEntryCount = wb.entries.filter(
              (e) => e.enabled && !isEntryDisabled(wb.id, e.id),
            ).length
            const query = (wbSearch[wb.id] || '').trim().toLowerCase()
            const filteredEntries = query
              ? wb.entries.filter(
                  (e) =>
                    e.name.toLowerCase().includes(query) ||
                    e.keys.some((k) => k.toLowerCase().includes(query)),
                )
              : wb.entries

            return (
              <div
                key={wb.id}
                className={`tv3-picker-card ${checked ? 'tv3-picker-card-on' : ''}`}
              >
                <div className="tv3-picker-head">
                  <label className="tv3-picker-check-label">
                    <input
                      type="checkbox"
                      className="tv3-checkbox"
                      checked={checked}
                      onChange={() => onToggleWorldbook(wb.id)}
                    />
                    <span className="tv3-picker-title">{wb.name}</span>
                    {isActiveEmb ? (
                      <Badge tone="brand">内嵌</Badge>
                    ) : wb.source === 'embedded' ? (
                      <Badge tone="neutral">内嵌</Badge>
                    ) : (
                      <Badge tone="neutral">库</Badge>
                    )}
                  </label>

                  {checked ? (
                    <button
                      type="button"
                      className="tv3-picker-expand-btn"
                      aria-expanded={expanded}
                      onClick={() =>
                        setExpandedWbIds((prev) => ({ ...prev, [wb.id]: !prev[wb.id] }))
                      }
                    >
                      <span>
                        {expanded ? '收起条目' : '展开条目'} (启用 {activeEntryCount} / 总 {totalEntryCount})
                      </span>
                      <IconChevron size={13} dir={expanded ? 'down' : 'right'} />
                    </button>
                  ) : (
                    <span className="tv3-field-hint" style={{ flexShrink: 0 }}>
                      {totalEntryCount} 条
                    </span>
                  )}
                </div>

                {checked && expanded && (
                  <div className="tv3-picker-body">
                    {totalEntryCount === 0 ? (
                      <div className="tv3-field-hint" style={{ padding: '4px 2px' }}>
                        此世界书暂无条目。
                      </div>
                    ) : (
                      <>
                        <div className="tv3-picker-toolbar">
                          {totalEntryCount > 8 ? (
                            <input
                              className="tv3-input tv3-picker-search"
                              placeholder={`筛选 ${totalEntryCount} 条词条（名称或关键词）…`}
                              value={wbSearch[wb.id] || ''}
                              onChange={(e) =>
                                setWbSearch((prev) => ({ ...prev, [wb.id]: e.target.value }))
                              }
                            />
                          ) : (
                            <span className="tv3-field-hint">
                              逐条勾选本对话启用的词条（不修改全局素材库）
                            </span>
                          )}
                          <div className="tv3-row" style={{ gap: 4, flexShrink: 0 }}>
                            <Button variant="ghost" size="sm" onClick={() => onSetAllEntries(wb, true)}>
                              全选
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => onSetAllEntries(wb, false)}>
                              全不选
                            </Button>
                          </div>
                        </div>

                        <div className="tv3-entry-checklist tv3-scroll">
                          {filteredEntries.length === 0 ? (
                            <div className="tv3-field-hint" style={{ padding: '6px 4px' }}>
                              未找到匹配的词条。
                            </div>
                          ) : (
                            filteredEntries.map((entry) => {
                              const libDisabled = !entry.enabled
                              const entryChecked =
                                entry.enabled && !isEntryDisabled(wb.id, entry.id)
                              return (
                                <label
                                  key={entry.id}
                                  className={`tv3-entry-check-item ${libDisabled ? 'tv3-entry-check-disabled' : ''}`}
                                  title={
                                    libDisabled
                                      ? '该词条在世界书素材库中已关闭，如需启用请前往素材库开启'
                                      : entry.keys.length > 0
                                        ? `关键词：${entry.keys.join('、')}`
                                        : entry.constant
                                          ? '常驻词条'
                                          : entry.name
                                  }
                                >
                                  <input
                                    type="checkbox"
                                    className="tv3-checkbox"
                                    checked={entryChecked}
                                    disabled={libDisabled}
                                    onChange={() => !libDisabled && onToggleEntry(wb.id, entry.id)}
                                  />
                                  <span className="tv3-entry-check-main">
                                    <span className="tv3-entry-check-name">
                                      {entry.name || '未命名词条'}
                                    </span>
                                    {entry.keys.length > 0 && (
                                      <span className="tv3-entry-check-meta">
                                        {entry.keys.slice(0, 3).join('、')}
                                        {entry.keys.length > 3 ? ` +${entry.keys.length - 3}` : ''}
                                      </span>
                                    )}
                                  </span>
                                  <span className="tv3-entry-check-tags">
                                    {entry.constant && <Badge tone="brand">常驻</Badge>}
                                    {libDisabled && <Badge tone="neutral">库内停用</Badge>}
                                  </span>
                                </label>
                              )
                            })
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </Field>
  )
}
