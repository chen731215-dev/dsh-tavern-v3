/**
 * In-Session Header Chip (`conversation.session.header.actions`)
 * + 2-Column Per-Session Decoupled Configuration & Context Diagnostics Modal.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { BootstrapPayload, SessionDetailResponse } from '../../core/api-contract'
import type {
  SessionBinding,
  Worldbook,
  WorldbookTriggerMode,
  WritingPreset,
} from '../../core/types'
import { api } from '../api'
import { IconChevron, IconExternal, IconTable, IconTavern } from '../components/Icons'
import { Badge, Button, CollapsibleCard, Field, Modal, Toggle } from '../components/ui'
import { tavernStore, useBootstrap, useSessionDetail } from '../store'

export interface SessionHeaderChipProps {
  sessionId?: string
}

interface BindingDraft {
  enabled: boolean
  cardId: string | null
  writingPresetId: string | null
  disabledWritingModuleIds: string[]
  personaId: string | null
  worldbookIds: string[]
  disabledWorldbookEntryIds: string[]
  worldbookMode: 'inherit' | WorldbookTriggerMode
  authorNote: string
}

const EMPTY_DRAFT: BindingDraft = {
  enabled: false,
  cardId: null,
  writingPresetId: null,
  disabledWritingModuleIds: [],
  personaId: null,
  worldbookIds: [],
  disabledWorldbookEntryIds: [],
  worldbookMode: 'inherit',
  authorNote: '',
}

function sameStringSet(a: string[], b: string[]): boolean {
  const sa = new Set(a)
  const sb = new Set(b)
  if (sa.size !== sb.size) return false
  for (const item of sa) {
    if (!sb.has(item)) return false
  }
  return true
}

function isSameDraft(a: BindingDraft, b: BindingDraft): boolean {
  return (
    a.enabled === b.enabled &&
    (a.cardId || null) === (b.cardId || null) &&
    (a.writingPresetId || null) === (b.writingPresetId || null) &&
    (a.personaId || null) === (b.personaId || null) &&
    a.worldbookMode === b.worldbookMode &&
    a.authorNote === b.authorNote &&
    sameStringSet(a.worldbookIds, b.worldbookIds) &&
    sameStringSet(a.disabledWorldbookEntryIds, b.disabledWorldbookEntryIds) &&
    sameStringSet(a.disabledWritingModuleIds, b.disabledWritingModuleIds)
  )
}

function buildDraftFromDetail(
  detail: SessionDetailResponse,
  bootstrap: BootstrapPayload | null,
): BindingDraft {
  const b = detail.binding
  const isUnconfigured = !b.enabled && !b.updatedAt
  const cardId = isUnconfigured
    ? (b.cardId ?? bootstrap?.config.defaultCardId ?? bootstrap?.cards[0]?.id ?? null)
    : (b.cardId ?? null)
  const writingPresetId = isUnconfigured
    ? (b.writingPresetId ?? bootstrap?.config.defaultWritingPresetId ?? null)
    : (b.writingPresetId ?? null)
  const personaId = isUnconfigured
    ? (b.personaId ?? bootstrap?.config.defaultPersonaId ?? null)
    : (b.personaId ?? null)

  const activeCard = cardId
    ? ((bootstrap?.cards ?? []).find((c) => c.id === cardId) ?? detail.card)
    : detail.card

  let worldbookIds = [...(b.worldbookIds || [])]
  if (!b.worldbookSelectionExplicit && activeCard?.embeddedWorldbookId) {
    const embId = activeCard.embeddedWorldbookId
    const existsInLib = !bootstrap || bootstrap.worldbooks.some((w) => w.id === embId)
    if (existsInLib && !worldbookIds.includes(embId)) {
      worldbookIds = [embId, ...worldbookIds]
    }
  }

  return {
    enabled: b.enabled,
    cardId,
    writingPresetId,
    disabledWritingModuleIds: [...(b.disabledWritingModuleIds || [])],
    personaId,
    worldbookIds,
    disabledWorldbookEntryIds: [...(b.disabledWorldbookEntryIds || [])],
    worldbookMode: b.worldbookMode ?? 'inherit',
    authorNote: b.authorNote || '',
  }
}

export function SessionHeaderChip({ sessionId }: SessionHeaderChipProps) {
  const { detail } = useSessionDetail(sessionId)

  if (!sessionId) return null

  // dsh-go 原生「插件」弹层把网页部件装进 iframe 岛；单独一枚顶栏胶囊在那里
  // 是无意义碎片（用户反馈「只有一小段非常奇怪」）——岛内隐藏，真实网页顶栏保留。
  if (typeof window !== 'undefined' && window.self !== window.top) return null

  const enabled = Boolean(detail?.binding.enabled)
  const activeCardName = detail?.card?.name || (enabled ? '酒馆已开启' : '酒馆')

  return (
    <div className="tv3-chip-wrap">
      <button
        type="button"
        className={`tv3-header-chip ${enabled ? 'tv3-header-chip-on' : ''}`}
        title={enabled ? `酒馆模式：${activeCardName}（点击配置）` : '为当前对话配置酒馆角色卡与设定'}
        onClick={() => tavernStore.openBindingModal(sessionId)}
      >
        <IconTavern size={14} />
        <span className="tv3-header-chip-name">{activeCardName}</span>
      </button>

      {enabled && (
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          title="打开右侧边栏 · 酒馆状态与变量"
          aria-label="打开酒馆状态与变量"
          onClick={() => tavernStore.openRightSidebar()}
        >
          <IconTable size={14} />
        </Button>
      )}
    </div>
  )
}

export function SessionBindingModal({
  sessionId,
  onClose,
}: {
  sessionId: string
  onClose: () => void
}) {
  const { bootstrap } = useBootstrap()
  const { detail, loading, error, refresh } = useSessionDetail(sessionId)

  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState<BindingDraft>(EMPTY_DRAFT)
  const [baseline, setBaseline] = useState<BindingDraft | null>(null)
  const initKeyRef = useRef<string>('')
  const userExplicitlyToggledRef = useRef<boolean>(false)

  // Accordion & filter UI state
  const [expandedWbIds, setExpandedWbIds] = useState<Record<string, boolean>>({})
  const [wbSearch, setWbSearch] = useState<Record<string, string>>({})
  const [modulesExpanded, setModulesExpanded] = useState(false)
  const [modSearch, setModSearch] = useState('')
  const [previewModId, setPreviewModId] = useState<string | null>(null)

  useEffect(() => {
    if (!detail) return
    const key = `${detail.sessionId}:${detail.binding.updatedAt}:${bootstrap ? 1 : 0}`
    if (initKeyRef.current === key) return
    const sessionOrRevChanged = !initKeyRef.current.startsWith(
      `${detail.sessionId}:${detail.binding.updatedAt}:`,
    )
    if (!sessionOrRevChanged && baseline && !isSameDraft(draft, baseline)) {
      initKeyRef.current = key
      return
    }
    if (!initKeyRef.current.startsWith(`${detail.sessionId}:`)) {
      userExplicitlyToggledRef.current = false
    }
    const next = buildDraftFromDetail(detail, bootstrap)
    initKeyRef.current = key
    setDraft(next)
    setBaseline(next)
  }, [detail, bootstrap, draft, baseline])

  const activeCard = useMemo(
    () => (draft.cardId ? (bootstrap?.cards ?? []).find((c) => c.id === draft.cardId) ?? null : null),
    [bootstrap?.cards, draft.cardId],
  )

  const selectedWritingPreset = useMemo(
    () =>
      draft.writingPresetId
        ? (bootstrap?.presets ?? []).find((p) => p.id === draft.writingPresetId) ?? null
        : null,
    [bootstrap?.presets, draft.writingPresetId],
  )

  const sortedWorldbooks = useMemo(() => {
    const all = bootstrap?.worldbooks ?? []
    const activeEmbId = activeCard?.embeddedWorldbookId
    const priority = (wb: Worldbook): number => {
      if (activeEmbId && wb.id === activeEmbId) return 0
      if (wb.source !== 'embedded') return 1
      return 2
    }
    return [...all].sort((a, b) => priority(a) - priority(b))
  }, [bootstrap?.worldbooks, activeCard?.embeddedWorldbookId])

  const disabledEntrySet = useMemo(
    () => new Set(draft.disabledWorldbookEntryIds),
    [draft.disabledWorldbookEntryIds],
  )

  const disabledModSet = useMemo(
    () => new Set(draft.disabledWritingModuleIds),
    [draft.disabledWritingModuleIds],
  )

  const isDraftDirty = useMemo(() => {
    if (!baseline) return false
    return !isSameDraft(draft, baseline)
  }, [draft, baseline])

  const enabled = Boolean(detail?.binding.enabled)
  const isUnconfiguredSession = Boolean(detail && !detail.binding.enabled && !detail.binding.updatedAt)
  const shouldAutoEnable = (): boolean => isUnconfiguredSession && !userExplicitlyToggledRef.current
  const stats = detail?.promptPreview.stats

  const handleCardChange = (nextCardId: string | null) => {
    setDraft((prev) => {
      const nextCard = nextCardId
        ? (bootstrap?.cards ?? []).find((c) => c.id === nextCardId) ?? null
        : null
      const embId = nextCard?.embeddedWorldbookId
      const embExists = embId ? (bootstrap?.worldbooks ?? []).some((w) => w.id === embId) : false
      let nextWbIds = prev.worldbookIds
      if (embId && embExists && !prev.worldbookIds.includes(embId)) {
        nextWbIds = [embId, ...prev.worldbookIds]
      }
      return {
        ...prev,
        enabled: nextCardId && shouldAutoEnable() ? true : prev.enabled,
        cardId: nextCardId,
        worldbookIds: nextWbIds,
      }
    })
  }

  const handleWritingPresetChange = (nextPresetId: string | null) => {
    setDraft((prev) => ({
      ...prev,
      enabled: nextPresetId && shouldAutoEnable() ? true : prev.enabled,
      writingPresetId: nextPresetId,
      disabledWritingModuleIds:
        prev.writingPresetId === nextPresetId ? prev.disabledWritingModuleIds : [],
    }))
    setModSearch('')
  }

  const toggleWorldbook = (wbId: string) => {
    setDraft((prev) => {
      const exists = prev.worldbookIds.includes(wbId)
      return {
        ...prev,
        enabled: !exists && shouldAutoEnable() ? true : prev.enabled,
        worldbookIds: exists
          ? prev.worldbookIds.filter((id) => id !== wbId)
          : [...prev.worldbookIds, wbId],
      }
    })
  }

  const scopedEntryKey = (wbId: string, entryId: string) => `${wbId}:${entryId}`

  const isEntryDisabled = (wbId: string, entryId: string) =>
    disabledEntrySet.has(scopedEntryKey(wbId, entryId)) || disabledEntrySet.has(entryId)

  const toggleWorldbookEntry = (wbId: string, entryId: string) => {
    const scoped = scopedEntryKey(wbId, entryId)
    setDraft((prev) => {
      const exists =
        prev.disabledWorldbookEntryIds.includes(scoped) ||
        prev.disabledWorldbookEntryIds.includes(entryId)
      return {
        ...prev,
        disabledWorldbookEntryIds: exists
          ? prev.disabledWorldbookEntryIds.filter((id) => id !== scoped && id !== entryId)
          : [...prev.disabledWorldbookEntryIds, scoped],
      }
    })
  }

  const setAllBookEntries = (wb: Worldbook, selectAll: boolean) => {
    const scopedSet = new Set(wb.entries.map((e) => scopedEntryKey(wb.id, e.id)))
    const enableableScoped = wb.entries
      .filter((e) => e.enabled)
      .map((e) => scopedEntryKey(wb.id, e.id))
    setDraft((prev) => {
      const rest = prev.disabledWorldbookEntryIds.filter((id) => !scopedSet.has(id))
      return {
        ...prev,
        disabledWorldbookEntryIds: selectAll ? rest : [...rest, ...enableableScoped],
      }
    })
  }

  const toggleWritingModule = (modId: string) => {
    setDraft((prev) => {
      const exists = prev.disabledWritingModuleIds.includes(modId)
      return {
        ...prev,
        disabledWritingModuleIds: exists
          ? prev.disabledWritingModuleIds.filter((id) => id !== modId)
          : [...prev.disabledWritingModuleIds, modId],
      }
    })
  }

  const setAllPresetModules = (preset: WritingPreset, selectAll: boolean) => {
    const modIds = new Set(preset.modules.map((m) => m.id))
    const enableableIds = preset.modules.filter((m) => m.enabled).map((m) => m.id)
    setDraft((prev) => {
      const rest = prev.disabledWritingModuleIds.filter((id) => !modIds.has(id))
      return {
        ...prev,
        disabledWritingModuleIds: selectAll ? rest : [...rest, ...enableableIds],
      }
    })
  }

  const handleSave = async () => {
    if (!detail) return
    setSaving(true)
    try {
      const patch: Partial<SessionBinding> = {
        enabled: draft.enabled,
        cardId: draft.cardId || null,
        writingPresetId: draft.writingPresetId || null,
        disabledWritingModuleIds: Array.from(new Set(draft.disabledWritingModuleIds)),
        personaId: draft.personaId || null,
        worldbookSelectionExplicit: true,
        worldbookIds: Array.from(new Set(draft.worldbookIds)),
        disabledWorldbookEntryIds: Array.from(new Set(draft.disabledWorldbookEntryIds)),
        worldbookMode: draft.worldbookMode,
        authorNote: draft.authorNote,
      }
      const updated = await api.updateSessionBinding(sessionId, patch)
      tavernStore.setSessionDetail(updated)
      onClose()
      tavernStore.toast(
        updated.binding.enabled
          ? `本对话已保存配置：${updated.card?.name || '酒馆模式'}`
          : '已关闭本对话酒馆注入',
        'ok',
      )
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存本对话配置失败', 'err')
    } finally {
      setSaving(false)
    }
  }

  const tokenPct = stats ? Math.min(100, Math.round((stats.estimatedTokens / 16000) * 100)) : 0

  const filteredModules = useMemo(() => {
    if (!selectedWritingPreset) return []
    const q = modSearch.trim().toLowerCase()
    if (!q) return selectedWritingPreset.modules
    return selectedWritingPreset.modules.filter(
      (m) => m.name.toLowerCase().includes(q) || m.content.toLowerCase().includes(q),
    )
  }, [selectedWritingPreset, modSearch])

  const activeModuleCount = selectedWritingPreset
    ? selectedWritingPreset.modules.filter((m) => m.enabled && !disabledModSet.has(m.id)).length
    : 0

  return (
    <Modal
      open={true}
      size="lg"
      title="本对话配置"
      badge={<Badge tone="brand">仅本对话独立保存</Badge>}
      subtitle="每个对话独立保存自己的角色卡、世界书（含单条条目启停）、写作预设（含单条模块启停）与玩家人设，修改不会影响全局库或其他对话。"
      onClose={() => !saving && onClose()}
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onClose()
              tavernStore.openWorkspaceTab('cards')
            }}
          >
            <IconExternal size={13} />
            <span>打开素材库</span>
          </Button>
          <div style={{ flex: 1 }} />
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button variant="primary" loading={saving} disabled={!detail} onClick={() => void handleSave()}>
            保存并应用
          </Button>
        </>
      }
    >
      {!detail ? (
        <div className="tv3-banner tv3-banner-warn tv3-row-between">
          <span>{loading ? '正在加载本对话配置…' : `加载失败：${error || '无法读取当前对话'}`}</span>
          {!loading && (
            <Button variant="secondary" size="sm" onClick={() => void refresh()}>
              重试
            </Button>
          )}
        </div>
      ) : (
        <div className="tv3-session-modal-grid">
          {/* Left Column: Per-Session Decoupled Config */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="tv3-card" style={{ padding: '10px 14px' }}>
              <div className="tv3-toggle-row" style={{ padding: 0 }}>
                <div className="tv3-toggle-text">
                  <span className="tv3-toggle-title">在本对话启用酒馆注入与美化</span>
                  <span className="tv3-toggle-desc">关闭后对普通编程/日常对话零提示词注入、零 DOM 干预。</span>
                </div>
                <Toggle
                  label="在本对话启用酒馆注入与美化"
                  checked={draft.enabled}
                  onChange={(next) => {
                    userExplicitlyToggledRef.current = true
                    setDraft((prev) => ({ ...prev, enabled: next }))
                  }}
                />
              </div>
            </div>

            <Field label="角色卡" hint="切换带有内嵌世界书的角色卡时会自动勾选对应世界书，可在下方随时取消。">
              <select
                className="tv3-select"
                value={draft.cardId ?? ''}
                onChange={(e) => handleCardChange(e.target.value || null)}
              >
                <option value="">（不绑定角色卡）</option>
                {(bootstrap?.cards ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>

            <div className="tv3-grid-2">
              <Field label="写作预设" hint="独立于 DSH 系统预设，仅控制本对话提示词与文风">
                <select
                  className="tv3-select"
                  value={draft.writingPresetId ?? ''}
                  onChange={(e) => handleWritingPresetChange(e.target.value || null)}
                >
                  <option value="">（不绑定写作预设）</option>
                  {(bootstrap?.presets ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="玩家人设 ({{user}})">
                <select
                  className="tv3-select"
                  value={draft.personaId ?? ''}
                  onChange={(e) => {
                    const val = e.target.value || null
                    setDraft((prev) => ({
                      ...prev,
                      enabled: val && shouldAutoEnable() ? true : prev.enabled,
                      personaId: val,
                    }))
                  }}
                >
                  <option value="">（默认用户）</option>
                  {(bootstrap?.personas ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.title ? ` · ${p.title}` : ''}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            {selectedWritingPreset && (
              <div className="tv3-picker-card tv3-picker-card-on">
                <div className="tv3-picker-head">
                  <div className="tv3-row" style={{ gap: 6, minWidth: 0 }}>
                    <span className="tv3-picker-title">{selectedWritingPreset.name}</span>
                    <Badge tone="brand">写作预设</Badge>
                  </div>
                  <button
                    type="button"
                    className="tv3-picker-expand-btn"
                    aria-expanded={modulesExpanded}
                    onClick={() => setModulesExpanded((v) => !v)}
                  >
                    <span>
                      调整本对话模块 (启用 {activeModuleCount} / 总 {selectedWritingPreset.modules.length})
                    </span>
                    <IconChevron size={13} dir={modulesExpanded ? 'down' : 'right'} />
                  </button>
                </div>

                {modulesExpanded && (
                  <div className="tv3-picker-body">
                    {selectedWritingPreset.modules.length === 0 ? (
                      <div className="tv3-field-hint" style={{ padding: '4px 2px' }}>
                        此写作预设暂无提示词模块。
                      </div>
                    ) : (
                      <>
                        <div className="tv3-picker-toolbar">
                          {selectedWritingPreset.modules.length > 8 ? (
                            <input
                              className="tv3-input tv3-picker-search"
                              placeholder={`筛选 ${selectedWritingPreset.modules.length} 条模块…`}
                              value={modSearch}
                              onChange={(e) => setModSearch(e.target.value)}
                            />
                          ) : (
                            <span className="tv3-field-hint">
                              逐条勾选本对话启用的模块（不修改全局素材库）
                            </span>
                          )}
                          <div className="tv3-row" style={{ gap: 4, flexShrink: 0 }}>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setAllPresetModules(selectedWritingPreset, true)}
                            >
                              全选
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setAllPresetModules(selectedWritingPreset, false)}
                            >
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
                                      onChange={() => !libDisabled && toggleWritingModule(mod.id)}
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
                                    <div className="tv3-mod-preview-box tv3-scroll">
                                      {mod.content}
                                    </div>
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
            )}

            <Field
              label="世界书与条目选择"
              hint="勾选本对话要挂载的世界书（支持独立库与角色内嵌）；展开可控制单条条目在本对话内的启停。"
              extra={
                <Badge tone="neutral">
                  已选 {draft.worldbookIds.length} / {sortedWorldbooks.length} 本
                </Badge>
              }
            >
              {sortedWorldbooks.length === 0 ? (
                <div className="tv3-field-hint">素材库暂无世界书，可在「酒馆工作台 → 世界书」中导入或新建。</div>
              ) : (
                <div className="tv3-picker-list">
                  {sortedWorldbooks.map((wb) => {
                    const checked = draft.worldbookIds.includes(wb.id)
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
                              onChange={() => toggleWorldbook(wb.id)}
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
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setAllBookEntries(wb, true)}
                                    >
                                      全选
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setAllBookEntries(wb, false)}
                                    >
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
                                            onChange={() =>
                                              !libDisabled && toggleWorldbookEntry(wb.id, entry.id)
                                            }
                                          />
                                          <span className="tv3-entry-check-main">
                                            <span className="tv3-entry-check-name">
                                              {entry.name || '未命名词条'}
                                            </span>
                                            {entry.keys.length > 0 && (
                                              <span className="tv3-entry-check-meta">
                                                {entry.keys.slice(0, 3).join('、')}
                                                {entry.keys.length > 3
                                                  ? ` +${entry.keys.length - 3}`
                                                  : ''}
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

            <Field label="本对话世界书触发模式">
              <select
                className="tv3-select"
                value={draft.worldbookMode}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    worldbookMode: e.target.value as 'inherit' | WorldbookTriggerMode,
                  }))
                }
              >
                <option value="inherit">跟随各世界书自身设置</option>
                <option value="keyword">强制关键词触发</option>
                <option value="full">强制全量注入</option>
              </select>
            </Field>

            <Field label="本对话作者注释 / 剧情指令 (Author's Note)">
              <textarea
                className="tv3-textarea"
                rows={3}
                placeholder="仅对当前对话生效的临时剧情指导或场景补充…"
                value={draft.authorNote}
                onChange={(e) => setDraft((prev) => ({ ...prev, authorNote: e.target.value }))}
              />
            </Field>
          </div>

          {/* Right Column: Live Context Diagnostics */}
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

            {detail?.promptPreview.cardSection && (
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
        </div>
      )}
    </Modal>
  )
}
