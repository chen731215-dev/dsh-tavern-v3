/**
 * Workspace Tab 1: Character Cards Gallery (4:5 portrait) + Pre-Import Inspection + Detail Editor.
 */

import { useEffect, useMemo, useState } from 'react'
import type { CardImportResponse } from '../../core/api-contract'
import type { CharacterCard } from '../../core/types'
import { serializeInitvar } from '../../core/var-engine'
import { api } from '../api'
import {
  IconAlert,
  IconCard,
  IconCheck,
  IconChevron,
  IconDownload,
  IconPlus,
  IconTrash,
} from '../components/Icons'
import {
  Badge,
  Button,
  CollapsibleCard,
  DirtyBar,
  DropZone,
  EmptyState,
  Field,
  Modal,
  Toggle,
  monogramGradient,
  type DroppedFilePayload,
} from '../components/ui'
import { tavernStore, useBootstrap } from '../store'

interface PendingImport {
  payload: DroppedFilePayload
  preview: CardImportResponse
  importEmbeddedWorldbook: boolean
}

export function CardsTab() {
  const { bootstrap } = useBootstrap()
  const cards = bootstrap?.cards ?? []
  const defaultCardId = bootstrap?.config.defaultCardId ?? null

  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<CharacterCard | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null)
  const [importing, setImporting] = useState(false)

  const selectedCard = useMemo(
    () => (selectedId ? cards.find((c) => c.id === selectedId) ?? null : null),
    [cards, selectedId],
  )

  useEffect(() => {
    if (selectedCard) {
      setDraft(JSON.parse(JSON.stringify(selectedCard)) as CharacterCard)
      setDirty(false)
    } else {
      setDraft(null)
      setDirty(false)
    }
  }, [selectedCard])

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return cards
    return cards.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.tags.some((t) => t.toLowerCase().includes(q)),
    )
  }, [cards, query])

  const patchDraft = (patch: Partial<CharacterCard>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
    setDirty(true)
  }

  const handleInspectFile = async (payload: DroppedFilePayload) => {
    setImporting(true)
    try {
      const preview = await api.importCard({
        fileName: payload.fileName,
        fileBase64: payload.fileBase64,
        jsonText: payload.jsonText,
        dryRun: true,
      })
      setPendingImport({
        payload,
        preview,
        importEmbeddedWorldbook: Boolean(preview.inspection.embeddedWorldbook),
      })
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '解析角色卡失败', 'err')
    } finally {
      setImporting(false)
    }
  }

  const handleConfirmImport = async () => {
    if (!pendingImport) return
    setImporting(true)
    try {
      const res = await api.importCard({
        fileName: pendingImport.payload.fileName,
        fileBase64: pendingImport.payload.fileBase64,
        jsonText: pendingImport.payload.jsonText,
        dryRun: false,
        importEmbeddedWorldbook: pendingImport.importEmbeddedWorldbook,
      })
      setPendingImport(null)
      await tavernStore.refreshAll()
      tavernStore.toast(`已导入角色卡「${res.card?.name || res.inspection.card.name}」`, 'ok')
      if (res.card?.id) setSelectedId(res.card.id)
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导入角色卡失败', 'err')
    } finally {
      setImporting(false)
    }
  }

  const handleCreateBlank = async () => {
    try {
      const created = await api.createCard({
        name: '新角色',
        description: '',
        personality: '',
        scenario: '',
        firstMessage: '',
        alternateGreetings: [],
        tags: [],
      })
      await tavernStore.refreshAll()
      setSelectedId(created.id)
      tavernStore.toast('已新建空白角色卡', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '新建失败', 'err')
    }
  }

  const handleSave = async () => {
    if (!draft) return
    setSaving(true)
    try {
      await api.updateCard(draft.id, {
        name: draft.name.trim() || '未命名角色',
        creator: draft.creator,
        tags: draft.tags,
        description: draft.description,
        personality: draft.personality,
        scenario: draft.scenario,
        firstMessage: draft.firstMessage,
        alternateGreetings: draft.alternateGreetings,
        systemPrompt: draft.systemPrompt,
        postHistoryInstructions: draft.postHistoryInstructions,
        regexScripts: draft.regexScripts,
      })
      await tavernStore.refreshAll()
      setDirty(false)
      tavernStore.toast('角色卡已保存', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err')
    } finally {
      setSaving(false)
    }
  }

  const handleSetDefault = async (cardId: string) => {
    try {
      await api.updateConfig({ defaultCardId: cardId })
      await tavernStore.refreshAll()
      tavernStore.toast('已设为新会话默认角色卡', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '设置失败', 'err')
    }
  }

  const handleDelete = async (card: CharacterCard) => {
    if (!window.confirm(`确定删除角色卡「${card.name}」？此操作不可撤销。`)) return
    try {
      await api.deleteCard(card.id)
      setSelectedId(null)
      await tavernStore.refreshAll()
      tavernStore.toast(`已删除「${card.name}」`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
    }
  }

  // ── Detail Editor View ───────────────────────────────────────────────────
  if (draft && selectedCard) {
    const isDefault = defaultCardId === draft.id
    return (
      <div className="tv3-ws-inner">
        <div className="tv3-toolbar">
          <div className="tv3-row">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (dirty && !window.confirm('当前存在未保存更改，确定放弃并返回列表？')) return
                setSelectedId(null)
              }}
            >
              <IconChevron size={15} dir="left" />
              <span>返回列表</span>
            </Button>
            <strong style={{ fontSize: 15 }}>{draft.name || '未命名角色'}</strong>
            {isDefault && <Badge tone="brand">默认卡</Badge>}
            {draft.compatSummary.hasHtmlStatusBar && <Badge tone="success">HTML状态栏</Badge>}
            {draft.compatSummary.hasVariables && <Badge tone="warn">变量系统</Badge>}
          </div>
          <div className="tv3-row">
            {!isDefault && (
              <Button variant="secondary" size="sm" onClick={() => void handleSetDefault(draft.id)}>
                <IconCheck size={14} />
                <span>设为默认卡</span>
              </Button>
            )}
            <a
              href={api.exportCardUrl(draft.id)}
              download={`${draft.name || 'card'}.json`}
              className="tv3-btn tv3-btn-secondary tv3-btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <IconDownload size={14} />
              <span>导出 ST V2 JSON</span>
            </a>
            <Button variant="danger" size="sm" onClick={() => void handleDelete(selectedCard)}>
              <IconTrash size={14} />
              <span>删除</span>
            </Button>
          </div>
        </div>

        <div className="tv3-card">
          <div className="tv3-grid-2">
            <Field label="角色名 ({{char}})">
              <input
                className="tv3-input"
                value={draft.name}
                onChange={(e) => patchDraft({ name: e.target.value })}
              />
            </Field>
            <Field label="标签（逗号分隔）">
              <input
                className="tv3-input"
                defaultValue={draft.tags.join(', ')}
                key={`tags-${draft.id}`}
                placeholder="例如：奇幻, 悬疑, 现代"
                onBlur={(e) =>
                  patchDraft({
                    tags: e.target.value
                      .split(/[,，]/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
          </div>
        </div>

        <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Field label="角色设定 (Description)">
            <textarea
              className="tv3-textarea"
              rows={6}
              value={draft.description}
              onChange={(e) => patchDraft({ description: e.target.value })}
            />
          </Field>
          <div className="tv3-grid-2">
            <Field label="性格特征 (Personality)">
              <textarea
                className="tv3-textarea"
                rows={4}
                value={draft.personality}
                onChange={(e) => patchDraft({ personality: e.target.value })}
              />
            </Field>
            <Field label="场景背景 (Scenario)">
              <textarea
                className="tv3-textarea"
                rows={4}
                value={draft.scenario}
                onChange={(e) => patchDraft({ scenario: e.target.value })}
              />
            </Field>
          </div>
          <Field label="主开场白 (First Message)">
            <textarea
              className="tv3-textarea"
              rows={5}
              value={draft.firstMessage}
              onChange={(e) => patchDraft({ firstMessage: e.target.value })}
            />
          </Field>
        </div>

        <CollapsibleCard
          title="备用开场白 (Alternate Greetings)"
          badge={<Badge>{draft.alternateGreetings.length} 段</Badge>}
          defaultOpen={draft.alternateGreetings.length > 0}
        >
          {draft.alternateGreetings.map((greeting, idx) => (
            <div key={idx} className="tv3-field">
              <div className="tv3-field-label">
                <span>备用开场白 #{idx + 1}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const next = draft.alternateGreetings.filter((_, i) => i !== idx)
                    patchDraft({ alternateGreetings: next })
                  }}
                >
                  <IconTrash size={13} />
                  <span>移除</span>
                </Button>
              </div>
              <textarea
                className="tv3-textarea"
                rows={4}
                value={greeting}
                onChange={(e) => {
                  const next = draft.alternateGreetings.slice()
                  next[idx] = e.target.value
                  patchDraft({ alternateGreetings: next })
                }}
              />
            </div>
          ))}
          <div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => patchDraft({ alternateGreetings: [...draft.alternateGreetings, ''] })}
            >
              <IconPlus size={14} />
              <span>新增备用开场白</span>
            </Button>
          </div>
        </CollapsibleCard>

        <CollapsibleCard
          title="卡内嵌正则脚本 (Card Regex Scripts)"
          badge={<Badge>{draft.regexScripts.length} 条</Badge>}
        >
          {draft.regexScripts.length === 0 ? (
            <div className="tv3-field-hint">该角色卡未携带内嵌正则脚本。</div>
          ) : (
            <div className="tv3-list">
              {draft.regexScripts.map((rx, idx) => (
                <div key={rx.id || idx} className="tv3-list-row">
                  <div className="tv3-list-main">
                    <div className="tv3-list-title">
                      <span>{rx.name || `脚本 ${idx + 1}`}</span>
                      {rx.markdownOnly && <Badge tone="brand">仅显示</Badge>}
                      {rx.promptOnly && <Badge tone="warn">仅提示词</Badge>}
                    </div>
                    <div className="tv3-list-sub tv3-mono">{rx.findRegex}</div>
                  </div>
                  <Toggle
                    checked={!rx.disabled}
                    label={`切换 ${rx.name}`}
                    onChange={(enabled) => {
                      const next = draft.regexScripts.slice()
                      next[idx] = { ...rx, disabled: !enabled }
                      patchDraft({ regexScripts: next })
                    }}
                  />
                </div>
              ))}
            </div>
          )}
        </CollapsibleCard>

        <CollapsibleCard
          title="提取的变量初值预览 (Initvar)"
          badge={
            <Badge tone={draft.initvarData ? 'success' : 'neutral'}>
              {draft.initvarData ? `${Object.keys(draft.initvarData).length} 个顶层键` : '无'}
            </Badge>
          }
        >
          {draft.initvarData ? (
            <pre className="tv3-code-pre">{serializeInitvar(draft.initvarData)}</pre>
          ) : (
            <div className="tv3-field-hint">
              未检测到 &lt;initvar&gt; 或 &lt;VariableInsert&gt; 初始变量定义。
            </div>
          )}
        </CollapsibleCard>

        <DirtyBar
          dirty={dirty}
          saving={saving}
          onSave={() => void handleSave()}
          onReset={() => {
            setDraft(JSON.parse(JSON.stringify(selectedCard)) as CharacterCard)
            setDirty(false)
          }}
        />
      </div>
    )
  }

  // ── Gallery View ─────────────────────────────────────────────────────────
  return (
    <div className="tv3-ws-inner">
      <div className="tv3-toolbar">
        <div className="tv3-search-wrap">
          <input
            className="tv3-input tv3-search-input"
            placeholder="搜索角色名、标签或简介…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="tv3-row">
          <DropZone
            compact
            accept=".png,.json,image/png,application/json"
            label={importing ? '正在解析角色卡…' : '拖拽或导入角色卡 (PNG / JSON)'}
            disabled={importing}
            onFile={handleInspectFile}
          />
          <Button variant="primary" size="sm" onClick={() => void handleCreateBlank()}>
            <IconPlus size={14} />
            <span>新建空白卡</span>
          </Button>
        </div>
      </div>

      {filteredCards.length === 0 ? (
        <EmptyState
          icon={<IconCard size={30} />}
          title={cards.length === 0 ? '还没有角色卡' : '未找到匹配的角色卡'}
          description={
            cards.length === 0
              ? '支持拖拽导入 SillyTavern V2/V3 角色卡（PNG / JSON），自动保留 HTML 状态栏、内嵌世界书与初始变量。'
              : '尝试更换搜索关键词。'
          }
          action={
            cards.length === 0 ? (
              <div className="tv3-row" style={{ justifyContent: 'center' }}>
                <DropZone
                  compact
                  accept=".png,.json,image/png,application/json"
                  label={importing ? '正在解析…' : '导入角色卡 (PNG/JSON)'}
                  disabled={importing}
                  onFile={handleInspectFile}
                />
                <Button variant="primary" size="sm" onClick={() => void handleCreateBlank()}>
                  <IconPlus size={14} />
                  <span>新建空白卡</span>
                </Button>
              </div>
            ) : undefined
          }
        />
      ) : (
        <div className="tv3-card-grid">
          {filteredCards.map((card) => {
            const isDefault = defaultCardId === card.id
            const initial = (card.name.trim()[0] || '?').toUpperCase()
            const cs = card.compatSummary
            return (
              <button
                key={card.id}
                type="button"
                className={`tv3-char-tile ${isDefault ? 'tv3-char-tile-default' : ''}`}
                onClick={() => setSelectedId(card.id)}
              >
                <div className="tv3-char-poster">
                  {card.avatar ? (
                    <img src={card.avatar} alt={card.name} loading="lazy" />
                  ) : (
                    <div className="tv3-char-monogram" style={{ background: monogramGradient(card.name) }}>
                      {initial}
                    </div>
                  )}
                  <div className="tv3-char-poster-top">
                    {isDefault ? <Badge tone="brand">默认</Badge> : <span />}
                    {cs.worldbookEntries > 0 && <Badge tone="neutral">世界书 {cs.worldbookEntries}</Badge>}
                  </div>
                </div>
                <div className="tv3-char-meta">
                  <div className="tv3-char-name">{card.name}</div>
                  <div className="tv3-char-desc">
                    {card.description.trim() || card.scenario.trim() || '点击查看与编辑角色设定'}
                  </div>
                  <div className="tv3-char-badges">
                    {cs.hasHtmlStatusBar && <Badge tone="success">HTML状态栏</Badge>}
                    {cs.hasVariables && <Badge tone="warn">变量</Badge>}
                    {cs.greetingCount > 0 && <Badge>开场白×{cs.greetingCount}</Badge>}
                    {cs.regexCount > 0 && <Badge>正则×{cs.regexCount}</Badge>}
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      )}

      {/* Pre-Import Compatibility Inspection Modal */}
      <Modal
        open={pendingImport !== null}
        title="导入角色卡 · 兼容性预检"
        badge={<Badge tone="brand">全局库</Badge>}
        onClose={() => !importing && setPendingImport(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingImport(null)} disabled={importing}>
              取消
            </Button>
            <Button variant="primary" loading={importing} onClick={() => void handleConfirmImport()}>
              确认导入
            </Button>
          </>
        }
      >
        {pendingImport && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="tv3-row" style={{ alignItems: 'flex-start', gap: 14 }}>
              <div className="tv3-hero-avatar" style={{ width: 64, height: 80, borderRadius: 10 }}>
                {pendingImport.preview.inspection.card.avatar ? (
                  <img
                    src={pendingImport.preview.inspection.card.avatar}
                    alt={pendingImport.preview.inspection.card.name}
                  />
                ) : (
                  <div
                    className="tv3-char-monogram"
                    style={{
                      fontSize: 24,
                      background: monogramGradient(pendingImport.preview.inspection.card.name),
                    }}
                  >
                    {(pendingImport.preview.inspection.card.name[0] || '?').toUpperCase()}
                  </div>
                )}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 16, fontWeight: 650 }}>
                  {pendingImport.preview.inspection.card.name}
                </div>
                <div className="tv3-field-hint" style={{ marginTop: 4 }}>
                  文件：{pendingImport.payload.fileName}
                </div>
                <div className="tv3-row" style={{ marginTop: 8 }}>
                  <Badge>开场白 × {pendingImport.preview.inspection.summary.greetingCount}</Badge>
                  <Badge>正则 × {pendingImport.preview.inspection.summary.regexCount}</Badge>
                  <Badge>世界书 × {pendingImport.preview.inspection.summary.worldbookEntries}</Badge>
                  {pendingImport.preview.inspection.summary.hasHtmlStatusBar && (
                    <Badge tone="success">含 HTML 状态栏</Badge>
                  )}
                  {pendingImport.preview.inspection.summary.hasVariables && (
                    <Badge tone="warn">含初始变量</Badge>
                  )}
                </div>
              </div>
            </div>

            {pendingImport.preview.inspection.warnings.length > 0 && (
              <div className="tv3-banner tv3-banner-warn">
                <IconAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  {pendingImport.preview.inspection.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              </div>
            )}

            {pendingImport.preview.inspection.embeddedWorldbook && (
              <label className="tv3-toggle-row" style={{ cursor: 'pointer' }}>
                <div className="tv3-toggle-text">
                  <span className="tv3-toggle-title">
                    同时导入内嵌世界书「{pendingImport.preview.inspection.embeddedWorldbook.name}」
                  </span>
                  <span className="tv3-toggle-desc">
                    包含 {pendingImport.preview.inspection.embeddedWorldbook.entries.length} 条设定词条，并自动关联到此角色卡。
                  </span>
                </div>
                <Toggle
                  checked={pendingImport.importEmbeddedWorldbook}
                  onChange={(next) =>
                    setPendingImport((prev) => (prev ? { ...prev, importEmbeddedWorldbook: next } : prev))
                  }
                />
              </label>
            )}

            {pendingImport.preview.inspection.card.initvarData && (
              <Field label="检测到的初始变量预览">
                <pre className="tv3-code-pre">
                  {serializeInitvar(pendingImport.preview.inspection.card.initvarData).slice(0, 1200)}
                </pre>
              </Field>
            )}
          </div>
        )}
      </Modal>
    </div>
  )
}
