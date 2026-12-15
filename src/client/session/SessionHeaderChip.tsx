/**
 * In-Session Header Chip (`conversation.session.header.actions`)
 * + 2-Column Per-Session Decoupled Configuration & Context Diagnostics Modal.
 *
 * Sub-components live in `SessionResourcePickers.tsx` and `SessionContextDiagnostics.tsx`.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { BootstrapPayload, SessionDetailResponse } from '../../core/api-contract'
import type {
  AuthorNotePosition,
  AuthorNoteRole,
  SessionBinding,
  Worldbook,
  WorldbookTriggerMode,
  WritingPreset,
} from '../../core/types'
import { resolveInteractiveGreeting } from '../../core/regex-engine'
import { api } from '../api'
import { IconExternal, IconSparkles, IconTable, IconTavern } from '../components/Icons'
import { Badge, Button, Field, Modal, Toggle } from '../components/ui'
import { openHudFloat } from '../renderer/sandbox-hud'
import { tavernStore, useBootstrap, useSessionDetail } from '../store'
import { SessionContextDiagnostics } from './SessionContextDiagnostics'
import { PresetModulePickerCard, WorldbookPickerSection } from './SessionResourcePickers'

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
  authorNoteEnabled: boolean
  authorNotePosition: AuthorNotePosition
  authorNoteDepth: number
  authorNoteRole: AuthorNoteRole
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
  authorNoteEnabled: true,
  authorNotePosition: 'post-history',
  authorNoteDepth: 2,
  authorNoteRole: 'system',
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
    a.authorNoteEnabled === b.authorNoteEnabled &&
    a.authorNotePosition === b.authorNotePosition &&
    a.authorNoteDepth === b.authorNoteDepth &&
    a.authorNoteRole === b.authorNoteRole &&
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
    authorNoteEnabled: b.authorNoteEnabled !== false,
    authorNotePosition:
      b.authorNotePosition === 'in-chat' || b.authorNotePosition === 'before-prompt'
        ? b.authorNotePosition
        : 'post-history',
    authorNoteDepth:
      typeof b.authorNoteDepth === 'number' && Number.isFinite(b.authorNoteDepth)
        ? Math.min(Math.max(Math.round(b.authorNoteDepth), 0), 20)
        : 2,
    authorNoteRole:
      b.authorNoteRole === 'user' || b.authorNoteRole === 'assistant'
        ? b.authorNoteRole
        : 'system',
  }
}

export function SessionHeaderChip({ sessionId }: SessionHeaderChipProps) {
  const { detail } = useSessionDetail(sessionId)

  const greetingIdx = detail?.binding.greetingIndex ?? detail?.defaultGreetingIndex ?? 0
  const greetings = detail?.greetings ?? []
  const safeIdx = greetings.length > 0 ? ((greetingIdx % greetings.length) + greetings.length) % greetings.length : 0
  const currentGreetingRaw = greetings[safeIdx] ?? ''
  const interactiveGreeting = useMemo(() => {
    if (!detail?.binding.enabled || !currentGreetingRaw) return null
    return resolveInteractiveGreeting(currentGreetingRaw, detail.activeRegexRules, {
      char: detail.card?.name || '角色',
      user: detail.persona?.name || '用户',
      persona: detail.persona?.description || '',
    })
  }, [
    detail?.binding.enabled,
    detail?.activeRegexRules,
    detail?.card?.name,
    detail?.persona?.name,
    detail?.persona?.description,
    currentGreetingRaw,
  ])

  if (!sessionId) return null
  if (typeof window !== 'undefined' && window.self !== window.top) return null

  const enabled = Boolean(detail?.binding.enabled)
  const activeCardName = detail?.card?.name || (enabled ? '酒馆已开启' : '酒馆')

  const handleOpenHomepage = () => {
    if (!interactiveGreeting || !detail) return
    let closeModal: (() => void) | null = null
    closeModal = openHudFloat(
      `${detail.card?.name || '角色'} · ${interactiveGreeting.title}`,
      interactiveGreeting.html,
      {
        sessionId,
        charName: detail.card?.name || '角色',
        userName: detail.persona?.name || '用户',
        initialVars: detail.variables?.state ?? null,
        messageText: currentGreetingRaw,
        modal: true,
        subtitle: '角色名册 / 视频展示 / 开局设定（提交后将自动填入聊天输入框）',
        onDelivered: () => {
          closeModal?.()
        },
      },
    )
  }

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

      {enabled && interactiveGreeting && (
        <Button
          variant="ghost"
          size="sm"
          title={`打开「${interactiveGreeting.title}」交互界面 / 角色视频名册`}
          onClick={handleOpenHomepage}
        >
          <IconSparkles size={13} />
          <span>主页</span>
        </Button>
      )}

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
        authorNoteEnabled: draft.authorNoteEnabled,
        authorNotePosition: draft.authorNotePosition,
        authorNoteDepth: draft.authorNoteDepth,
        authorNoteRole: draft.authorNoteRole,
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
              <PresetModulePickerCard
                key={selectedWritingPreset.id}
                preset={selectedWritingPreset}
                disabledModSet={disabledModSet}
                onToggleModule={toggleWritingModule}
                onSetAllModules={setAllPresetModules}
              />
            )}

            <WorldbookPickerSection
              worldbooks={sortedWorldbooks}
              selectedWorldbookIds={draft.worldbookIds}
              activeCard={activeCard}
              isEntryDisabled={isEntryDisabled}
              onToggleWorldbook={toggleWorldbook}
              onToggleEntry={toggleWorldbookEntry}
              onSetAllEntries={setAllBookEntries}
            />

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

            <Field
              label="本对话作者注释 / 剧情指令 (Author's Note)"
              hint="也可直接在聊天右侧边栏「注释」页签实时编辑与切换深度。"
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="tv3-row-between">
                  <span style={{ fontSize: 12, color: 'var(--dsw-alias-text-secondary, #6b7280)' }}>
                    启用注入（关闭时保留正文但不生效）
                  </span>
                  <Toggle
                    label="启用作者注释"
                    checked={draft.authorNoteEnabled}
                    onChange={(next) => setDraft((prev) => ({ ...prev, authorNoteEnabled: next }))}
                  />
                </div>
                <textarea
                  className="tv3-textarea"
                  rows={3}
                  placeholder="仅对当前对话生效的临时剧情指导或场景补充…"
                  value={draft.authorNote}
                  onChange={(e) => setDraft((prev) => ({ ...prev, authorNote: e.target.value }))}
                />
                <div className="tv3-grid-2">
                  <select
                    className="tv3-select"
                    value={draft.authorNotePosition}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        authorNotePosition: e.target.value as AuthorNotePosition,
                      }))
                    }
                  >
                    <option value="post-history">位置：文末（对话后）</option>
                    <option value="in-chat">位置：对话内深度注入</option>
                    <option value="before-prompt">位置：前置（设定开头）</option>
                  </select>
                  <div className="tv3-row" style={{ gap: 6 }}>
                    {draft.authorNotePosition === 'in-chat' && (
                      <input
                        type="number"
                        className="tv3-input"
                        style={{ width: 76 }}
                        min={0}
                        max={20}
                        title="注入深度（0 = 最新消息之后）"
                        value={draft.authorNoteDepth}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          setDraft((prev) => ({
                            ...prev,
                            authorNoteDepth: Number.isFinite(v)
                              ? Math.min(Math.max(Math.round(v), 0), 20)
                              : 2,
                          }))
                        }}
                      />
                    )}
                    <select
                      className="tv3-select"
                      style={{ flex: 1 }}
                      value={draft.authorNoteRole}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          authorNoteRole: e.target.value as AuthorNoteRole,
                        }))
                      }
                    >
                      <option value="system">角色：system</option>
                      <option value="user">角色：user</option>
                      <option value="assistant">角色：assistant</option>
                    </select>
                  </div>
                </div>
              </div>
            </Field>
          </div>

          <SessionContextDiagnostics
            detail={detail}
            enabled={enabled}
            isDraftDirty={isDraftDirty}
          />
        </div>
      )}
    </Modal>
  )
}
