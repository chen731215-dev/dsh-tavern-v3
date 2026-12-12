/**
 * Workspace Tab 2: Worldbooks Library (Global vs Embedded) + Entry Editor.
 */

import { useEffect, useMemo, useState } from 'react'
import type { Worldbook, WorldbookEntry, WorldbookTriggerMode } from '../../core/types'
import { api } from '../api'
import { IconChevron, IconDownload, IconGlobe, IconPlus, IconTrash } from '../components/Icons'
import {
  Badge,
  Button,
  DirtyBar,
  DropZone,
  EmptyState,
  Field,
  Toggle,
  type DroppedFilePayload,
} from '../components/ui'
import { tavernStore, useBootstrap } from '../store'
import { WorldbookHeatmapPanel } from './WorldbookHeatmapPanel'

export function WorldbooksTab() {
  const { bootstrap } = useBootstrap()
  const books = bootstrap?.worldbooks ?? []

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Worldbook | null>(null)
  const [entryQuery, setEntryQuery] = useState('')
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({})
  const [togglingEntryIds, setTogglingEntryIds] = useState<Record<string, boolean>>({})

  const selectedBook = useMemo(
    () => (selectedId ? books.find((b) => b.id === selectedId) ?? null : null),
    [books, selectedId],
  )

  useEffect(() => {
    if (!selectedId) {
      setDraft(null)
      setDirty(false)
      setEditingEntryId(null)
      return
    }
    const found = books.find((b) => b.id === selectedId) ?? null
    if (found) {
      setDraft(JSON.parse(JSON.stringify(found)) as Worldbook)
      setDirty(false)
      setEntryQuery('')
      setEditingEntryId(null)
    } else {
      setDraft(null)
      setDirty(false)
      setEditingEntryId(null)
    }
    // Only reset draft/search when switching which worldbook is opened
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId])

  const globalBooks = useMemo(() => books.filter((b) => b.source !== 'embedded'), [books])
  const embeddedBooks = useMemo(() => books.filter((b) => b.source === 'embedded'), [books])

  const patchDraft = (patch: Partial<Worldbook>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
    setDirty(true)
  }

  const updateEntry = (entryId: string, patch: Partial<WorldbookEntry>) => {
    setDraft((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        entries: prev.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e)),
      }
    })
    setDirty(true)
  }

  const handleAddEntry = () => {
    if (!draft) return
    const newEntry: WorldbookEntry = {
      id: `wb-e-${Date.now().toString(36)}`,
      name: `新词条 ${draft.entries.length + 1}`,
      keys: [],
      secondaryKeys: [],
      content: '',
      enabled: true,
      constant: false,
      order: draft.entries.length * 10,
      position: 'after',
    }
    patchDraft({ entries: [newEntry, ...draft.entries] })
    setEditingEntryId(newEntry.id)
  }

  const handleDeleteEntry = (entryId: string) => {
    if (!draft) return
    patchDraft({ entries: draft.entries.filter((e) => e.id !== entryId) })
    if (editingEntryId === entryId) setEditingEntryId(null)
  }

  const handleImport = async (payload: DroppedFilePayload) => {
    if (!payload.jsonText) {
      tavernStore.toast('请选择 SillyTavern 世界书 JSON 文件', 'err')
      return
    }
    try {
      const imported = await api.importWorldbook(
        payload.jsonText,
        payload.fileName.replace(/\.json$/i, ''),
      )
      await tavernStore.refreshAll()
      tavernStore.toast(`已导入 ${imported.length} 本世界书`, 'ok')
      if (imported[0]?.id) setSelectedId(imported[0].id)
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导入世界书失败', 'err')
    }
  }

  const handleCreate = async () => {
    try {
      const created = await api.createWorldbook({
        name: '新世界书',
        enabled: true,
        triggerMode: 'keyword',
        source: 'global',
        entries: [],
      })
      await tavernStore.refreshAll()
      setSelectedId(created.id)
      tavernStore.toast('已新建世界书', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '新建失败', 'err')
    }
  }

  const handleToggleQuick = async (book: Worldbook, enabled: boolean) => {
    if (togglingIds[book.id]) return
    const prevEnabled = book.enabled
    setTogglingIds((prev) => ({ ...prev, [book.id]: true }))
    tavernStore.patchWorldbookMeta(book.id, { enabled })
    setDraft((prev) => (prev && prev.id === book.id ? { ...prev, enabled } : prev))
    try {
      const updated = await api.updateWorldbookMeta(book.id, { enabled })
      tavernStore.patchWorldbookMeta(updated.id, {
        name: updated.name,
        description: updated.description,
        enabled: updated.enabled,
        triggerMode: updated.triggerMode,
        updatedAt: updated.updatedAt,
      })
      setDraft((prev) =>
        prev && prev.id === updated.id
          ? { ...prev, enabled: updated.enabled, updatedAt: updated.updatedAt }
          : prev,
      )
      tavernStore.toast(
        updated.enabled ? `已启用世界书「${updated.name}」` : `已关闭世界书「${updated.name}」`,
        'ok',
      )
    } catch (err) {
      tavernStore.patchWorldbookMeta(book.id, { enabled: prevEnabled })
      setDraft((prev) => (prev && prev.id === book.id ? { ...prev, enabled: prevEnabled } : prev))
      tavernStore.toast(err instanceof Error ? err.message : '更新世界书状态失败', 'err')
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev }
        delete next[book.id]
        return next
      })
    }
  }

  const handleChangeTriggerMode = async (mode: WorldbookTriggerMode) => {
    if (!draft) return
    if (dirty) {
      patchDraft({ triggerMode: mode })
      return
    }
    const bookId = draft.id
    const prevMode = draft.triggerMode
    setDraft((prev) => (prev && prev.id === bookId ? { ...prev, triggerMode: mode } : prev))
    tavernStore.patchWorldbookMeta(bookId, { triggerMode: mode })
    try {
      const updated = await api.updateWorldbookMeta(bookId, { triggerMode: mode })
      tavernStore.patchWorldbookMeta(updated.id, {
        triggerMode: updated.triggerMode,
        updatedAt: updated.updatedAt,
      })
      tavernStore.toast(
        updated.triggerMode === 'full' ? '已切换为全量注入模式' : '已切换为关键词触发模式',
        'ok',
      )
    } catch (err) {
      setDraft((prev) => (prev && prev.id === bookId ? { ...prev, triggerMode: prevMode } : prev))
      tavernStore.patchWorldbookMeta(bookId, { triggerMode: prevMode })
      tavernStore.toast(err instanceof Error ? err.message : '切换触发模式失败', 'err')
    }
  }

  const handleToggleEntryFlag = async (
    entry: WorldbookEntry,
    patch: Pick<Partial<WorldbookEntry>, 'enabled' | 'constant'>,
  ) => {
    if (!draft || !selectedBook) return
    const existsOnServer = selectedBook.entries.some((e) => e.id === entry.id)
    if (!existsOnServer) {
      updateEntry(entry.id, patch)
      return
    }
    const key = `${draft.id}:${entry.id}`
    if (togglingEntryIds[key]) return

    const bookId = draft.id
    const rollback: Partial<WorldbookEntry> = {}
    if (patch.enabled !== undefined) rollback.enabled = entry.enabled
    if (patch.constant !== undefined) rollback.constant = entry.constant

    setTogglingEntryIds((prev) => ({ ...prev, [key]: true }))
    setDraft((prev) =>
      prev && prev.id === bookId
        ? { ...prev, entries: prev.entries.map((e) => (e.id === entry.id ? { ...e, ...patch } : e)) }
        : prev,
    )
    tavernStore.patchWorldbookEntry(bookId, entry.id, patch)

    try {
      const res = await api.updateWorldbookEntry(bookId, entry.id, patch)
      tavernStore.patchWorldbookEntry(res.worldbookId, res.entry.id, res.entry, res.updatedAt)
      setDraft((prev) =>
        prev && prev.id === res.worldbookId
          ? {
              ...prev,
              updatedAt: res.updatedAt,
              entries: prev.entries.map((e) =>
                e.id === res.entry.id
                  ? {
                      ...e,
                      ...(patch.enabled !== undefined ? { enabled: res.entry.enabled } : {}),
                      ...(patch.constant !== undefined ? { constant: res.entry.constant } : {}),
                    }
                  : e,
              ),
            }
          : prev,
      )
    } catch (err) {
      setDraft((prev) =>
        prev && prev.id === bookId
          ? {
              ...prev,
              entries: prev.entries.map((e) => (e.id === entry.id ? { ...e, ...rollback } : e)),
            }
          : prev,
      )
      tavernStore.patchWorldbookEntry(bookId, entry.id, rollback)
      tavernStore.toast(err instanceof Error ? err.message : '更新词条状态失败', 'err')
    } finally {
      setTogglingEntryIds((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
    }
  }

  const handleSave = async () => {
    if (!draft) return
    setSaving(true)
    try {
      const updated = await api.updateWorldbook(draft.id, {
        name: draft.name.trim() || '未命名世界书',
        description: draft.description,
        enabled: draft.enabled,
        triggerMode: draft.triggerMode,
        entries: draft.entries,
      })
      tavernStore.upsertWorldbook(updated)
      setDraft(JSON.parse(JSON.stringify(updated)) as Worldbook)
      setDirty(false)
      tavernStore.toast('世界书已保存', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err')
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteBook = async (book: Worldbook) => {
    if (!window.confirm(`确定删除世界书「${book.name}」？`)) return
    try {
      await api.deleteWorldbook(book.id)
      setSelectedId(null)
      await tavernStore.refreshAll()
      tavernStore.toast(`已删除「${book.name}」`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
    }
  }

  // ── Drill-in Entry Editor ────────────────────────────────────────────────
  if (draft && selectedBook) {
    const q = entryQuery.trim().toLowerCase()
    const visibleEntries = q
      ? draft.entries.filter(
          (e) =>
            e.name.toLowerCase().includes(q) ||
            e.keys.some((k) => k.toLowerCase().includes(q)) ||
            e.content.toLowerCase().includes(q),
        )
      : draft.entries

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
            <strong style={{ fontSize: 15 }}>{draft.name}</strong>
            <Badge tone={draft.source === 'embedded' ? 'brand' : 'neutral'}>
              {draft.source === 'embedded' ? '角色内嵌' : '全局世界书'}
            </Badge>
          </div>
          <div className="tv3-row">
            <a
              href={api.exportWorldbookUrl(draft.id)}
              download={`${draft.name || 'worldbook'}.json`}
              className="tv3-btn tv3-btn-secondary tv3-btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <IconDownload size={14} />
              <span>导出 ST JSON</span>
            </a>
            <Button variant="danger" size="sm" onClick={() => void handleDeleteBook(selectedBook)}>
              <IconTrash size={14} />
              <span>删除世界书</span>
            </Button>
          </div>
        </div>

        <div className="tv3-card">
          <div className="tv3-grid-3">
            <Field label="世界书名称">
              <input
                className="tv3-input"
                value={draft.name}
                onChange={(e) => patchDraft({ name: e.target.value })}
              />
            </Field>
            <Field label="触发模式" hint="切换后立即生效，无需额外点保存">
              <select
                className="tv3-select"
                value={draft.triggerMode}
                onChange={(e) => void handleChangeTriggerMode(e.target.value as WorldbookTriggerMode)}
              >
                <option value="keyword">关键词触发（匹配上下文关键词 + 常驻词条）</option>
                <option value="full">全量注入（注入全部已启用词条）</option>
              </select>
            </Field>
            <Field label="启用状态" hint="点击开关即刻生效">
              <div style={{ paddingTop: 6 }}>
                <Toggle
                  checked={draft.enabled}
                  disabled={Boolean(togglingIds[draft.id])}
                  label="启用此世界书"
                  onChange={(enabled) => void handleToggleQuick(draft, enabled)}
                />
              </div>
            </Field>
          </div>
        </div>

        <WorldbookHeatmapPanel
          book={draft}
          maxEntries={bootstrap?.config.worldbookMaxEntries ?? 12}
          onSelectEntry={(entryId) => {
            setEntryQuery('')
            setEditingEntryId(entryId)
          }}
          onFilterKeyword={(kw) => setEntryQuery(kw)}
        />

        <div className="tv3-toolbar">
          <div className="tv3-search-wrap">
            <input
              className="tv3-input tv3-search-input"
              placeholder={`搜索 ${draft.entries.length} 条词条（按 / 快速聚焦）…`}
              value={entryQuery}
              onChange={(e) => setEntryQuery(e.target.value)}
            />
          </div>
          <Button variant="primary" size="sm" onClick={handleAddEntry}>
            <IconPlus size={14} />
            <span>新增词条</span>
          </Button>
        </div>

        <div className="tv3-list">
          {visibleEntries.length === 0 ? (
            <EmptyState
              icon={<IconGlobe size={26} />}
              title="暂无词条"
              description="点击上方「新增词条」添加设定条目。"
            />
          ) : (
            visibleEntries.map((entry) => {
              const expanded = editingEntryId === entry.id
              return (
                <div key={entry.id} className="tv3-collapsible">
                  <div
                    className="tv3-list-row tv3-list-row-click"
                    style={{ border: 'none', borderRadius: 0 }}
                    onClick={() => setEditingEntryId(expanded ? null : entry.id)}
                  >
                    <div className="tv3-list-main">
                      <div className="tv3-list-title">
                        <IconChevron size={14} dir={expanded ? 'down' : 'right'} />
                        <span>{entry.name || '未命名词条'}</span>
                        {entry.constant && <Badge tone="brand">常驻</Badge>}
                        <Badge tone="neutral">
                          {entry.position === 'before' ? '前置' : '后置'} · #{entry.order}
                        </Badge>
                      </div>
                      <div className="tv3-list-sub">
                        {entry.keys.length > 0 ? `关键词：${entry.keys.join('、')}` : '无关键词'}
                        {entry.content ? ` · ${entry.content.slice(0, 64)}` : ''}
                      </div>
                    </div>
                    <div className="tv3-row" onClick={(e) => e.stopPropagation()}>
                      <Toggle
                        checked={entry.enabled}
                        disabled={Boolean(togglingEntryIds[`${draft.id}:${entry.id}`])}
                        label={`启用 ${entry.name}`}
                        onChange={(enabled) => void handleToggleEntryFlag(entry, { enabled })}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        aria-label="删除词条"
                        onClick={() => handleDeleteEntry(entry.id)}
                      >
                        <IconTrash size={14} />
                      </Button>
                    </div>
                  </div>
                  {expanded && (
                    <div className="tv3-collapsible-body">
                      <div className="tv3-grid-2">
                        <Field label="词条名称">
                          <input
                            className="tv3-input"
                            value={entry.name}
                            onChange={(e) => updateEntry(entry.id, { name: e.target.value })}
                          />
                        </Field>
                        <Field label="主关键词（逗号分隔）">
                          <input
                            className="tv3-input"
                            key={`keys-${entry.id}`}
                            defaultValue={entry.keys.join(', ')}
                            onBlur={(e) =>
                              updateEntry(entry.id, {
                                keys: e.target.value
                                  .split(/[,，]/)
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              })
                            }
                          />
                        </Field>
                      </div>
                      <div className="tv3-grid-3">
                        <Field label="次级关键词（可选）">
                          <input
                            className="tv3-input"
                            key={`skeys-${entry.id}`}
                            defaultValue={(entry.secondaryKeys ?? []).join(', ')}
                            onBlur={(e) =>
                              updateEntry(entry.id, {
                                secondaryKeys: e.target.value
                                  .split(/[,，]/)
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              })
                            }
                          />
                        </Field>
                        <Field label="插入位置">
                          <select
                            className="tv3-select"
                            value={entry.position ?? 'after'}
                            onChange={(e) =>
                              updateEntry(entry.id, {
                                position: e.target.value === 'before' ? 'before' : 'after',
                              })
                            }
                          >
                            <option value="before">角色设定前</option>
                            <option value="after">角色设定后</option>
                          </select>
                        </Field>
                        <Field label="排序权重 & 常驻">
                          <div className="tv3-row">
                            <input
                              type="number"
                              className="tv3-input"
                              style={{ width: 90 }}
                              value={entry.order}
                              onChange={(e) => updateEntry(entry.id, { order: Number(e.target.value) || 0 })}
                            />
                            <Toggle
                              checked={entry.constant}
                              disabled={Boolean(togglingEntryIds[`${draft.id}:${entry.id}`])}
                              label="常驻注入"
                              onChange={(constant) => void handleToggleEntryFlag(entry, { constant })}
                            />
                            <span style={{ fontSize: 12 }}>常驻</span>
                          </div>
                        </Field>
                      </div>
                      <Field label={`词条正文（${entry.content.length} 字）`}>
                        <textarea
                          className="tv3-textarea"
                          rows={9}
                          style={{ minHeight: 180, lineHeight: 1.65 }}
                          value={entry.content}
                          onChange={(e) => updateEntry(entry.id, { content: e.target.value })}
                        />
                      </Field>
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>

        <DirtyBar
          dirty={dirty}
          saving={saving}
          onSave={() => void handleSave()}
          onReset={() => {
            setDraft(JSON.parse(JSON.stringify(selectedBook)) as Worldbook)
            setDirty(false)
          }}
        />
      </div>
    )
  }

  // ── Library Overview ─────────────────────────────────────────────────────
  const renderBookGroup = (title: string, items: Worldbook[], emptyMsg: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="tv3-section-label">
        <span>{title}</span>
        <span>{items.length} 本</span>
      </div>
      {items.length === 0 ? (
        <div className="tv3-field-hint" style={{ padding: '6px 2px' }}>
          {emptyMsg}
        </div>
      ) : (
        <div className="tv3-list">
          {items.map((book) => {
            const enabledCount = book.entries.filter((e) => e.enabled).length
            return (
              <div
                key={book.id}
                className="tv3-list-row tv3-list-row-click"
                onClick={() => setSelectedId(book.id)}
              >
                <div className="tv3-list-main">
                  <div className="tv3-list-title">
                    <IconGlobe size={15} />
                    <span>{book.name}</span>
                    <Badge tone={book.triggerMode === 'full' ? 'warn' : 'brand'}>
                      {book.triggerMode === 'full' ? '全量注入' : '关键词触发'}
                    </Badge>
                    <Badge>
                      {enabledCount} / {book.entries.length} 条启用
                    </Badge>
                  </div>
                  {book.description && <div className="tv3-list-sub">{book.description}</div>}
                </div>
                <div className="tv3-row" onClick={(e) => e.stopPropagation()}>
                  <Toggle
                    checked={book.enabled}
                    disabled={Boolean(togglingIds[book.id])}
                    label={`启用 ${book.name}`}
                    onChange={(enabled) => void handleToggleQuick(book, enabled)}
                  />
                  <IconChevron size={15} dir="right" />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )

  return (
    <div className="tv3-ws-inner">
      <div className="tv3-banner tv3-banner-brand">
        <IconGlobe size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <div>
          世界书库仅作独立素材仓库，不会强行注入所有对话；请在具体对话的「本对话配置」中自由勾选要挂载的世界书和单个条目。
        </div>
      </div>

      <div className="tv3-toolbar">
        <span className="tv3-section-label" style={{ margin: 0 }}>
          世界书素材库（{books.length}）
        </span>
        <div className="tv3-row">
          <DropZone
            compact
            accept=".json,application/json"
            label="导入 ST 世界书 JSON"
            onFile={handleImport}
          />
          <Button variant="primary" size="sm" onClick={() => void handleCreate()}>
            <IconPlus size={14} />
            <span>新建世界书</span>
          </Button>
        </div>
      </div>

      {books.length === 0 ? (
        <EmptyState
          icon={<IconGlobe size={30} />}
          title="还没有世界书"
          description="可导入 SillyTavern Lorebook JSON 或在导入角色卡时自动提取内嵌世界书。"
          action={
            <Button variant="primary" size="sm" onClick={() => void handleCreate()}>
              <IconPlus size={14} />
              <span>新建世界书</span>
            </Button>
          }
        />
      ) : (
        <>
          {renderBookGroup('全局世界书', globalBooks, '暂无全局世界书，可点击右上角新建或导入。')}
          {renderBookGroup('角色内嵌世界书', embeddedBooks, '暂无随角色卡提取的内嵌世界书。')}
        </>
      )}
    </div>
  )
}
