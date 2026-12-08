/**
 * Workspace Tab 3: Writing Presets (写作预设) + Global Writing Style / Behavior / Custom Prompt Slot Controls.
 *
 * Scope discipline: Always called 「写作预设」, explicitly distinguished from 「DSH Agent 预设」.
 * Detail view uses a Master-Detail Split Workbench (left scannable catalog + right spacious
 * reader/editor + optional fullscreen focus modal) so long ST presets are effortless to read.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { estimateTokens } from '../../core/prompt-builder'
import { convertStPreset } from '../../core/preset-converter'
import type { RegexRule, TavernConfig, WritingModule, WritingPreset } from '../../core/types'
import { api } from '../api'
import {
  IconCheck,
  IconChevron,
  IconExternal,
  IconPlus,
  IconSparkles,
  IconTrash,
  IconX,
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
  PillTabs,
  Toggle,
  type DroppedFilePayload,
} from '../components/ui'
import { tavernStore, useBootstrap } from '../store'

type ModFilter = 'all' | 'enabled' | 'disabled'
type ViewMode = 'read' | 'edit'

function formatChars(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k 字`
  return `${n} 字`
}

/**
 * Render prompt content in comfortable reading view using pure React nodes (ZERO innerHTML).
 * Highlights `{{macro}}` / `{[macro]}` tokens, `<xml>` tags, and markdown `#` heading lines.
 */
function PromptContentReader({ content }: { content: string }) {
  const lines = useMemo(() => String(content || '').replace(/\r\n/g, '\n').split('\n'), [content])

  if (!content.trim()) {
    return (
      <div className="tv3-field-hint" style={{ padding: '12px 0' }}>
        （此模块正文为空，可切换到「编辑正文」填写提示词要求）
      </div>
    )
  }

  const renderInline = (line: string): ReactNode[] => {
    const tokenRe = /(\{\{[^}]+\}\}|\{\[[^\]]+\]\}|<\/?[a-zA-Z_][\w:-]*(?:\s[^<>]{0,80})?\/?>)/g
    const nodes: ReactNode[] = []
    let lastIdx = 0
    let m: RegExpExecArray | null
    let key = 0
    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index > lastIdx) {
        nodes.push(line.slice(lastIdx, m.index))
      }
      const tok = m[0]
      const isMacro = tok.startsWith('{{') || tok.startsWith('{[')
      nodes.push(
        <span key={key++} className={isMacro ? 'tv3-mod-token-macro' : 'tv3-mod-token-tag'}>
          {tok}
        </span>,
      )
      lastIdx = m.index + tok.length
    }
    if (lastIdx < line.length) {
      nodes.push(line.slice(lastIdx))
    }
    return nodes
  }

  return (
    <div className="tv3-mod-reader-inner">
      {lines.map((line, idx) => {
        const trimmed = line.trim()
        if (!trimmed) {
          return <div key={idx} className="tv3-mod-line-empty" />
        }
        const isHeading = /^#{1,4}\s+\S/.test(trimmed) || /^【[^】]{1,36}】$/.test(trimmed)
        return (
          <p key={idx} className={`tv3-mod-line ${isHeading ? 'tv3-mod-line-heading' : ''}`}>
            {renderInline(line)}
          </p>
        )
      })}
    </div>
  )
}

export function PromptsTab() {
  const { bootstrap } = useBootstrap()
  const presets = bootstrap?.presets ?? []
  const config = bootstrap?.config ?? null

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<WritingPreset | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  // Master-detail workbench UI state
  const [activeModId, setActiveModId] = useState<string | null>(null)
  const [modSearch, setModSearch] = useState('')
  const [modFilter, setModFilter] = useState<ModFilter>('all')
  const [viewMode, setViewMode] = useState<ViewMode>('read')
  const [metaExpanded, setMetaExpanded] = useState(false)
  const [fullscreenOpen, setFullscreenOpen] = useState(false)

  // Global writing config state
  const [cfgDraft, setCfgDraft] = useState<TavernConfig | null>(null)
  const [cfgDirty, setCfgDirty] = useState(false)
  const [cfgSaving, setCfgSaving] = useState(false)
  const [newBannedWord, setNewBannedWord] = useState('')

  const selectedPreset = useMemo(
    () => (selectedId ? presets.find((p) => p.id === selectedId) ?? null : null),
    [presets, selectedId],
  )

  useEffect(() => {
    if (selectedPreset) {
      const copy = JSON.parse(JSON.stringify(selectedPreset)) as WritingPreset
      setDraft(copy)
      setDirty(false)
      setActiveModId(copy.modules[0]?.id ?? null)
      setModSearch('')
      setModFilter('all')
      setViewMode('read')
      setMetaExpanded(false)
      setFullscreenOpen(false)
    } else {
      setDraft(null)
      setDirty(false)
      setActiveModId(null)
      setFullscreenOpen(false)
    }
  }, [selectedPreset])

  useEffect(() => {
    if (config && !cfgDirty) {
      setCfgDraft(JSON.parse(JSON.stringify(config)) as TavernConfig)
    }
  }, [config, cfgDirty])

  const patchDraft = (patch: Partial<WritingPreset>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
    setDirty(true)
  }

  const updateModule = (modId: string, patch: Partial<WritingModule>) => {
    setDraft((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        modules: prev.modules.map((m) => (m.id === modId ? { ...m, ...patch } : m)),
      }
    })
    setDirty(true)
  }

  const moveModule = (modId: string, delta: -1 | 1) => {
    setDraft((prev) => {
      if (!prev) return prev
      const idx = prev.modules.findIndex((m) => m.id === modId)
      const nextIdx = idx + delta
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.modules.length) return prev
      const list = [...prev.modules]
      const [moved] = list.splice(idx, 1)
      list.splice(nextIdx, 0, moved!)
      return {
        ...prev,
        modules: list.map((m, i) => ({ ...m, order: i })),
      }
    })
    setDirty(true)
  }

  const patchCfg = (patch: Partial<TavernConfig>) => {
    setCfgDraft((prev) => (prev ? { ...prev, ...patch } : prev))
    setCfgDirty(true)
  }

  const handleImportPreset = async (payload: DroppedFilePayload) => {
    if (!payload.jsonText) {
      tavernStore.toast('请选择 SillyTavern Chat Completion 预设 JSON 文件', 'err')
      return
    }
    try {
      const created = await api.importPreset(
        payload.jsonText,
        payload.fileName.replace(/\.json$/i, ''),
      )
      await tavernStore.refreshAll()
      setSelectedId(created.id)
      tavernStore.toast(`已导入写作预设「${created.name}」（${created.modules.length} 条模块）`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导入写作预设失败', 'err')
    }
  }

  const handleImportPresetRegex = (payload: DroppedFilePayload) => {
    if (!draft || !payload.jsonText) {
      tavernStore.toast('请选择 SillyTavern Chat Completion 预设 JSON 文件', 'err')
      return
    }
    try {
      const parsed = JSON.parse(payload.jsonText) as unknown
      const converted = convertStPreset(parsed, draft.name)
      const rules: RegexRule[] = converted.regexScripts ?? []
      if (rules.length === 0) {
        tavernStore.toast('该 ST 预设文件中未包含 extensions.regex_scripts', 'info')
        return
      }
      patchDraft({ regexScripts: rules })
      tavernStore.toast(`已加载 ${rules.length} 条预设正则（点击底部保存生效）`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '解析预设正则失败', 'err')
    }
  }

  const togglePresetRegex = (ruleId: string, enabled: boolean) => {
    if (!draft) return
    const next = (draft.regexScripts ?? []).map((r) =>
      r.id === ruleId ? { ...r, disabled: !enabled } : r,
    )
    patchDraft({ regexScripts: next })
  }

  const handleCreatePreset = async () => {
    try {
      const created = await api.createPreset({
        name: '新写作预设',
        description: '',
        modules: [
          {
            id: `mod-${Date.now().toString(36)}`,
            name: '叙事基调',
            role: 'system',
            enabled: true,
            order: 0,
            content: '请用细腻自然的文学笔法推进剧情，注重环境氛围、肢体细节与人物潜台词。',
          },
        ],
      })
      await tavernStore.refreshAll()
      setSelectedId(created.id)
      tavernStore.toast('已创建写作预设', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '创建失败', 'err')
    }
  }

  const handleSavePreset = async () => {
    if (!draft) return
    setSaving(true)
    try {
      await api.updatePreset(draft.id, draft)
      await tavernStore.refreshAll()
      setDirty(false)
      tavernStore.toast(`已保存写作预设「${draft.name}」`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err')
    } finally {
      setSaving(false)
    }
  }

  const handleDeletePreset = async (preset: WritingPreset) => {
    if (!window.confirm(`确定删除写作预设「${preset.name}」？`)) return
    try {
      await api.deletePreset(preset.id)
      setSelectedId(null)
      await tavernStore.refreshAll()
      tavernStore.toast(`已删除写作预设「${preset.name}」`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
    }
  }

  const handleSetDefault = async (presetId: string) => {
    try {
      await api.updateConfig({ defaultWritingPresetId: presetId })
      await tavernStore.refreshAll()
      tavernStore.toast('已设为新会话默认写作预设', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '设置默认失败', 'err')
    }
  }

  const handleAddModule = () => {
    if (!draft) return
    const next: WritingModule = {
      id: `mod-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name: `新模块 ${draft.modules.length + 1}`,
      role: 'system',
      enabled: true,
      order: draft.modules.length,
      content: '',
    }
    patchDraft({ modules: [...draft.modules, next] })
    setActiveModId(next.id)
    setViewMode('edit')
  }

  const handleDeleteModule = (mod: WritingModule) => {
    if (!draft) return
    if (!window.confirm(`确定删除提示词模块「${mod.name || '未命名模块'}」？`)) return
    const idx = draft.modules.findIndex((m) => m.id === mod.id)
    const nextList = draft.modules.filter((m) => m.id !== mod.id)
    patchDraft({ modules: nextList })
    if (activeModId === mod.id) {
      const fallback = nextList[Math.min(idx, nextList.length - 1)] ?? null
      setActiveModId(fallback?.id ?? null)
    }
  }

  const handleCopyContent = async (text: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        tavernStore.toast('已复制模块正文到剪贴板', 'ok')
      }
    } catch {
      tavernStore.toast('复制失败，请手动选中复制', 'err')
    }
  }

  const handleSaveCfg = async () => {
    if (!cfgDraft) return
    setCfgSaving(true)
    try {
      await api.updateConfig({
        extraPrompt: cfgDraft.extraPrompt,
        antiClicheEnabled: cfgDraft.antiClicheEnabled,
        bannedWords: cfgDraft.bannedWords,
        restrictCodingTools: cfgDraft.restrictCodingTools,
        allowWebSearchHint: cfgDraft.allowWebSearchHint,
        injectVariablesToPrompt: cfgDraft.injectVariablesToPrompt,
        worldbookScanDepth: cfgDraft.worldbookScanDepth,
        worldbookScanUserOnly: cfgDraft.worldbookScanUserOnly,
        worldbookScanAssistantChars: cfgDraft.worldbookScanAssistantChars,
        worldbookMaxEntries: cfgDraft.worldbookMaxEntries,
        presetSamplingEnabled: cfgDraft.presetSamplingEnabled,
        tavernPromptIsolation: cfgDraft.tavernPromptIsolation,
        experimentalRequestRewrite: cfgDraft.experimentalRequestRewrite,
        requestRewriteStripCot: cfgDraft.requestRewriteStripCot,
        requestRewritePromptOnly: cfgDraft.requestRewritePromptOnly,
        requestRewriteSplitHistory: cfgDraft.requestRewriteSplitHistory,
        requestRewriteSuppressReasoning: cfgDraft.requestRewriteSuppressReasoning,
        spresetAutoCompat: cfgDraft.spresetAutoCompat,
        requestRewriteAllowPrefill: cfgDraft.requestRewriteAllowPrefill,
        pseudoReplyTool: cfgDraft.pseudoReplyTool,
        nsfwEnabled: cfgDraft.nsfwEnabled,
        nsfwPrompt: cfgDraft.nsfwPrompt,
      })
      await tavernStore.refreshAll()
      setCfgDirty(false)
      tavernStore.toast('全局写作与行为配置已保存', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存配置失败', 'err')
    } finally {
      setCfgSaving(false)
    }
  }

  const addBannedWord = () => {
    const w = newBannedWord.trim()
    if (!w || !cfgDraft) return
    if (!cfgDraft.bannedWords.includes(w)) {
      patchCfg({ bannedWords: [...cfgDraft.bannedWords, w] })
    }
    setNewBannedWord('')
  }

  // ── Detail View: Master-Detail Split Prompt Workbench ───────────────────
  if (selectedPreset && draft) {
    const isDefault = config?.defaultWritingPresetId === selectedPreset.id
    const enabledMods = draft.modules.filter((m) => m.enabled)
    const enabledChars = enabledMods.reduce((sum, m) => sum + m.content.length, 0)
    const enabledTokens = enabledMods.reduce((sum, m) => sum + estimateTokens(m.content), 0)

    const q = modSearch.trim().toLowerCase()
    const visibleModules = draft.modules.filter((m) => {
      if (modFilter === 'enabled' && !m.enabled) return false
      if (modFilter === 'disabled' && m.enabled) return false
      if (!q) return true
      return m.name.toLowerCase().includes(q) || m.content.toLowerCase().includes(q)
    })

    const activeMod =
      draft.modules.find((m) => m.id === activeModId) ?? visibleModules[0] ?? draft.modules[0] ?? null
    const activeOrderIdx = activeMod ? draft.modules.findIndex((m) => m.id === activeMod.id) : -1
    const activeVisIdx = activeMod ? visibleModules.findIndex((m) => m.id === activeMod.id) : -1
    const activeTokens = activeMod ? estimateTokens(activeMod.content) : 0

    const goSiblingMod = (step: -1 | 1) => {
      if (visibleModules.length <= 1 || activeVisIdx < 0) return
      const next = visibleModules[(activeVisIdx + step + visibleModules.length) % visibleModules.length]
      if (next) setActiveModId(next.id)
    }

    return (
      <div className="tv3-ws-inner">
        <div className="tv3-toolbar">
          <div className="tv3-row">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (dirty && !window.confirm('当前写作预设存在未保存更改，确定返回列表？')) return
                setSelectedId(null)
              }}
            >
              <IconChevron size={14} dir="left" />
              <span>返回列表</span>
            </Button>
            <strong style={{ fontSize: 15 }}>{draft.name || '未命名写作预设'}</strong>
            {isDefault && <Badge tone="brand">默认写作预设</Badge>}
            <Badge tone="neutral">
              启用 {enabledMods.length} / {draft.modules.length} 条 · {formatChars(enabledChars)} · 约{' '}
              {enabledTokens} tokens
            </Badge>
            {(draft.regexScripts?.length ?? 0) > 0 && (
              <Badge tone="brand">正则 {draft.regexScripts!.length} 条</Badge>
            )}
          </div>
          <div className="tv3-row">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setMetaExpanded((v) => !v)}
            >
              <span>{metaExpanded ? '收起预设简介' : '编辑名称与说明'}</span>
              <IconChevron size={13} dir={metaExpanded ? 'down' : 'right'} />
            </Button>
            {!isDefault && (
              <Button variant="secondary" size="sm" onClick={() => void handleSetDefault(selectedPreset.id)}>
                <IconCheck size={14} />
                <span>设为默认</span>
              </Button>
            )}
            <Button variant="danger" size="sm" onClick={() => void handleDeletePreset(selectedPreset)}>
              <IconTrash size={14} />
              <span>删除</span>
            </Button>
          </div>
        </div>

        {/* Optional compact collapsible preset name & description editor */}
        {metaExpanded ? (
          <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Field label="写作预设名称">
              <input
                className="tv3-input"
                value={draft.name}
                onChange={(e) => patchDraft({ name: e.target.value })}
              />
            </Field>
            <Field label="预设说明 / 作者备注">
              <textarea
                className="tv3-textarea"
                rows={3}
                placeholder="记录这套写作预设的文风特点、适用题材或使用注意事项…"
                value={draft.description ?? ''}
                onChange={(e) => patchDraft({ description: e.target.value })}
              />
            </Field>
          </div>
        ) : (
          draft.description?.trim() && (
            <div className="tv3-banner" style={{ padding: '8px 12px' }}>
              <span style={{ whiteSpace: 'pre-wrap' }}>{draft.description}</span>
            </div>
          )
        )}

        {/* Master-Detail Split Workbench */}
        {draft.modules.length === 0 ? (
          <EmptyState
            icon={<IconSparkles size={26} />}
            title="暂无提示词模块"
            description="点击下方按钮新建模块，或导入 SillyTavern Chat Completion 预设。"
            action={
              <Button variant="primary" size="sm" onClick={handleAddModule}>
                <IconPlus size={14} />
                <span>新增模块</span>
              </Button>
            }
          />
        ) : (
          <div className="tv3-mod-workbench">
            {/* Left Rail: Scannable Module Catalog */}
            <div className="tv3-mod-rail">
              <div className="tv3-mod-rail-top">
                <div className="tv3-row" style={{ gap: 6 }}>
                  <input
                    className="tv3-input"
                    style={{ flex: 1, minWidth: 0, padding: '5px 9px', fontSize: 12.5 }}
                    placeholder="搜索模块名或正文…"
                    value={modSearch}
                    onChange={(e) => setModSearch(e.target.value)}
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    iconOnly
                    title="新增提示词模块"
                    aria-label="新增提示词模块"
                    onClick={handleAddModule}
                  >
                    <IconPlus size={14} />
                  </Button>
                </div>
                <PillTabs<ModFilter>
                  size="sm"
                  value={modFilter}
                  onChange={setModFilter}
                  items={[
                    { id: 'all', label: '全部', count: draft.modules.length },
                    { id: 'enabled', label: '启用', count: enabledMods.length },
                    { id: 'disabled', label: '停用', count: draft.modules.length - enabledMods.length },
                  ]}
                />
              </div>

              <div className="tv3-mod-rail-list tv3-scroll">
                {visibleModules.length === 0 ? (
                  <div className="tv3-field-hint" style={{ padding: 14, textAlign: 'center' }}>
                    未找到匹配的提示词模块
                  </div>
                ) : (
                  visibleModules.map((mod) => {
                    const orderIdx = draft.modules.findIndex((m) => m.id === mod.id)
                    const isSelected = activeMod?.id === mod.id
                    const excerpt = mod.content.replace(/\s+/g, ' ').trim()
                    return (
                      <div
                        key={mod.id}
                        role="button"
                        tabIndex={0}
                        className={[
                          'tv3-mod-item',
                          isSelected ? 'tv3-mod-item-active' : '',
                          !mod.enabled ? 'tv3-mod-item-disabled' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onClick={() => setActiveModId(mod.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setActiveModId(mod.id)
                          }
                        }}
                      >
                        <div className="tv3-mod-item-body">
                          <div className="tv3-mod-item-head">
                            <span className="tv3-mod-idx">#{String(orderIdx + 1).padStart(2, '0')}</span>
                            <span className="tv3-mod-name" title={mod.name || '未命名模块'}>
                              {mod.name || '未命名模块'}
                            </span>
                          </div>
                          {excerpt && <div className="tv3-mod-excerpt">{excerpt}</div>}
                          <div className="tv3-mod-meta">
                            <span>{mod.role}</span>
                            <span>·</span>
                            <span>{formatChars(mod.content.length)}</span>
                          </div>
                        </div>
                        <div
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                          style={{ paddingTop: 2 }}
                        >
                          <Toggle
                            checked={mod.enabled}
                            label={`启用模块 ${mod.name}`}
                            onChange={(enabled) => updateModule(mod.id, { enabled })}
                          />
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            </div>

            {/* Right Pane: Spacious Reader / Editor */}
            <div className="tv3-mod-pane">
              {!activeMod ? (
                <EmptyState
                  icon={<IconSparkles size={26} />}
                  title="请选择左侧模块"
                  description="点击左侧任意提示词模块即可在此大视野阅读与编辑完整内容。"
                />
              ) : (
                <>
                  <div className="tv3-mod-pane-head">
                    <Toggle
                      checked={activeMod.enabled}
                      label={`启用 ${activeMod.name}`}
                      onChange={(enabled) => updateModule(activeMod.id, { enabled })}
                    />
                    <input
                      className="tv3-input"
                      style={{ flex: '1 1 200px', fontWeight: 600 }}
                      placeholder="模块名称"
                      value={activeMod.name}
                      onChange={(e) => updateModule(activeMod.id, { name: e.target.value })}
                    />
                    <select
                      className="tv3-select"
                      aria-label="提示词角色"
                      title="系统规则 / 用户侧指令 / 助手侧约定，均通过系统提示词安全注入，不改写会话日志"
                      style={{ width: 112 }}
                      value={activeMod.role}
                      onChange={(e) =>
                        updateModule(activeMod.id, {
                          role: e.target.value as WritingModule['role'],
                        })
                      }
                    >
                      <option value="system">system</option>
                      <option value="user">user</option>
                      <option value="assistant">assistant</option>
                    </select>
                    <div className="tv3-row" style={{ gap: 4 }}>
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        disabled={activeOrderIdx <= 0}
                        title="上移注入顺序"
                        aria-label="上移模块"
                        onClick={() => moveModule(activeMod.id, -1)}
                      >
                        <IconChevron size={14} dir="up" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        disabled={activeOrderIdx < 0 || activeOrderIdx >= draft.modules.length - 1}
                        title="下移注入顺序"
                        aria-label="下移模块"
                        onClick={() => moveModule(activeMod.id, 1)}
                      >
                        <IconChevron size={14} dir="down" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleCopyContent(activeMod.content)}
                      >
                        复制
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        title="放大到全屏专注窗口阅读或编辑"
                        onClick={() => setFullscreenOpen(true)}
                      >
                        <IconExternal size={13} />
                        <span>大屏阅读</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        title="删除此模块"
                        aria-label="删除模块"
                        onClick={() => handleDeleteModule(activeMod)}
                      >
                        <IconTrash size={14} />
                      </Button>
                    </div>
                  </div>

                  <div className="tv3-mod-pane-bar">
                    <PillTabs<ViewMode>
                      size="sm"
                      value={viewMode}
                      onChange={setViewMode}
                      items={[
                        { id: 'read', label: '舒适阅读' },
                        { id: 'edit', label: '编辑正文' },
                      ]}
                    />
                    <div className="tv3-row" style={{ gap: 10, fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>
                      <span>
                        第 {activeOrderIdx + 1} / {draft.modules.length} 项
                      </span>
                      <span>·</span>
                      <span>
                        {activeMod.content.length} 字（约 {activeTokens} tokens）
                      </span>
                      {viewMode === 'read' && (
                        <span className="tv3-field-hint">双击正文可快速进入编辑</span>
                      )}
                    </div>
                  </div>

                  {viewMode === 'read' ? (
                    <div
                      className="tv3-mod-reader tv3-scroll"
                      onDoubleClick={() => setViewMode('edit')}
                    >
                      <PromptContentReader content={activeMod.content} />
                    </div>
                  ) : (
                    <div className="tv3-mod-editor-wrap">
                      <textarea
                        className="tv3-mod-editor tv3-scroll"
                        placeholder="输入此提示词模块的写作要求、格式规范或文风引导…"
                        value={activeMod.content}
                        onChange={(e) => updateModule(activeMod.id, { content: e.target.value })}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* Preset Built-in Regex Scripts (ST extensions.regex_scripts) */}
        <CollapsibleCard
          title={`预设内置前端正则（${draft.regexScripts?.length ?? 0} 条）`}
          badge={
            (draft.regexScripts?.length ?? 0) > 0 ? (
              <Badge tone="brand">
                启用 {(draft.regexScripts ?? []).filter((r) => !r.disabled).length} / {draft.regexScripts!.length}
              </Badge>
            ) : (
              <Badge>未配置</Badge>
            )
          }
        >
          <div className="tv3-row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="tv3-field-hint">
              用于前端美化思维链、行动选项、折叠摘要等（按 ST 全局 → 预设 → 角色卡顺序执行）。
            </span>
            <DropZone
              compact
              accept=".json,application/json"
              label="从 ST 预设 JSON 导入/同步正则"
              onFile={handleImportPresetRegex}
            />
          </div>
          {(draft.regexScripts?.length ?? 0) === 0 ? (
            <div className="tv3-field-hint">
              当前写作预设暂未附带内置正则。若原始 ST 预设包含 <code>extensions.regex_scripts</code>，可点击右侧重新导入正则（不会覆盖已编辑模块）。
            </div>
          ) : (
            <div className="tv3-list" style={{ maxHeight: 280, overflowY: 'auto' }}>
              {(draft.regexScripts ?? []).map((rule) => (
                <div key={rule.id} className="tv3-list-row" style={{ padding: '8px 10px' }}>
                  <div className="tv3-list-main">
                    <div className="tv3-list-title" style={{ gap: 6 }}>
                      <span>{rule.name}</span>
                      {rule.markdownOnly && <Badge tone="brand">显示</Badge>}
                      {rule.promptOnly && <Badge tone="warn">提示词</Badge>}
                      {(typeof rule.minDepth === 'number' || typeof rule.maxDepth === 'number') && (
                        <Badge>
                          深度 {rule.minDepth ?? 0}..{rule.maxDepth ?? '∞'}
                        </Badge>
                      )}
                    </div>
                    <div className="tv3-list-sub tv3-mono" style={{ fontSize: 11 }}>
                      {rule.findRegex.slice(0, 120)}
                    </div>
                  </div>
                  <Toggle
                    checked={!rule.disabled}
                    label={`启用预设正则 ${rule.name}`}
                    onChange={(enabled) => togglePresetRegex(rule.id, enabled)}
                  />
                </div>
              ))}
            </div>
          )}
        </CollapsibleCard>

        {/* Fullscreen Focus Reader / Editor Modal */}
        {activeMod && (
          <Modal
            open={fullscreenOpen}
            size="xl"
            title={activeMod.name || '未命名模块'}
            subtitle={`写作预设「${draft.name}」 · 第 ${activeOrderIdx + 1} / ${draft.modules.length} 项 · ${activeMod.role} · ${activeMod.content.length} 字（约 ${activeTokens} tokens）`}
            badge={
              <Badge tone={activeMod.enabled ? 'success' : 'neutral'}>
                {activeMod.enabled ? '已启用' : '已停用'}
              </Badge>
            }
            onClose={() => setFullscreenOpen(false)}
            footer={
              <>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={visibleModules.length <= 1}
                    onClick={() => goSiblingMod(-1)}
                  >
                    <IconChevron size={13} dir="left" />
                    <span>上一模块</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={visibleModules.length <= 1}
                    onClick={() => goSiblingMod(1)}
                  >
                    <span>下一模块</span>
                    <IconChevron size={13} dir="right" />
                  </Button>
                </div>
                <div style={{ flex: 1 }} />
                <PillTabs<ViewMode>
                  size="sm"
                  value={viewMode}
                  onChange={setViewMode}
                  items={[
                    { id: 'read', label: '舒适阅读' },
                    { id: 'edit', label: '编辑正文' },
                  ]}
                />
                <Button variant="ghost" size="sm" onClick={() => void handleCopyContent(activeMod.content)}>
                  复制正文
                </Button>
                <Button variant="primary" size="sm" onClick={() => setFullscreenOpen(false)}>
                  完成
                </Button>
              </>
            }
          >
            {viewMode === 'read' ? (
              <div
                className="tv3-mod-reader tv3-scroll"
                style={{ padding: '12px 18px' }}
                onDoubleClick={() => setViewMode('edit')}
              >
                <PromptContentReader content={activeMod.content} />
              </div>
            ) : (
              <textarea
                className="tv3-mod-editor tv3-scroll"
                style={{ minHeight: '100%' }}
                value={activeMod.content}
                onChange={(e) => updateModule(activeMod.id, { content: e.target.value })}
              />
            )}
          </Modal>
        )}

        <DirtyBar
          dirty={dirty}
          saving={saving}
          onSave={() => void handleSavePreset()}
          onReset={() => {
            setDraft(JSON.parse(JSON.stringify(selectedPreset)) as WritingPreset)
            setDirty(false)
          }}
        />
      </div>
    )
  }

  // ── Presets List + 3 Global Writing Cards ────────────────────────────────
  return (
    <div className="tv3-ws-inner">
      <div className="tv3-banner tv3-banner-brand">
        <IconSparkles size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <div>
          写作预设完全独立于 DSH 系统预设（卸载插件不会在 DSH 留下残留）；此处仅作素材库管理，具体启用哪套预设与其中哪些模块由每个对话独立配置。
        </div>
      </div>

      <div className="tv3-toolbar">
        <span className="tv3-section-label" style={{ margin: 0 }}>
          写作预设库（{presets.length}）
        </span>
        <div className="tv3-row">
          <DropZone
            compact
            accept=".json,application/json"
            label="导入 ST Chat Completion 预设"
            onFile={handleImportPreset}
          />
          <Button variant="primary" size="sm" onClick={() => void handleCreatePreset()}>
            <IconPlus size={14} />
            <span>新建写作预设</span>
          </Button>
        </div>
      </div>

      {presets.length === 0 ? (
        <EmptyState
          icon={<IconSparkles size={28} />}
          title="还没有写作预设"
          description="可导入常见 SillyTavern Chat Completion 预设 JSON，自动过滤占位符并转换为可逐条开关的写作模块。"
        />
      ) : (
        <div className="tv3-list">
          {presets.map((preset) => {
            const isDefault = config?.defaultWritingPresetId === preset.id
            const enabledCount = preset.modules.filter((m) => m.enabled).length
            const totalChars = preset.modules
              .filter((m) => m.enabled)
              .reduce((s, m) => s + m.content.length, 0)
            return (
              <div
                key={preset.id}
                role="button"
                tabIndex={0}
                className="tv3-list-row tv3-list-row-click"
                onClick={() => setSelectedId(preset.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setSelectedId(preset.id)
                  }
                }}
              >
                <div className="tv3-list-main">
                  <div className="tv3-list-title">
                    <IconSparkles size={15} />
                    <span>{preset.name}</span>
                    {isDefault && <Badge tone="brand">默认</Badge>}
                    <Badge>
                      {enabledCount} / {preset.modules.length} 模块启用 · {formatChars(totalChars)}
                    </Badge>
                    {(preset.regexScripts?.length ?? 0) > 0 && (
                      <Badge tone="brand">正则 {preset.regexScripts!.length} 条</Badge>
                    )}
                    {preset.spresetMeta?.hasFinalRequestProcessing && (
                      <Badge tone="warn">SPreset 工具流</Badge>
                    )}
                    {!preset.spresetMeta?.hasFinalRequestProcessing && preset.spresetMeta?.chatSquash?.enabled && (
                      <Badge tone="warn">SPreset ChatSquash</Badge>
                    )}
                  </div>
                  {preset.description && <div className="tv3-list-sub">{preset.description}</div>}
                </div>
                <IconChevron size={15} dir="right" />
              </div>
            )
          })}
        </div>
      )}

      {cfgDraft && (
        <>
          <div className="tv3-section-label" style={{ marginTop: 8 }}>
            <span>全局写作与行为控制（作用于所有启用酒馆的会话）</span>
          </div>

          <CollapsibleCard title="写作风格与防八股" defaultOpen>
            <Field label="全局附加写作要求" hint="会追加到所有启用酒馆的会话系统提示词中，支持 {{char}} / {{user}} 宏。">
              <textarea
                className="tv3-textarea"
                rows={4}
                value={cfgDraft.extraPrompt}
                onChange={(e) => patchCfg({ extraPrompt: e.target.value })}
              />
            </Field>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">启用防八股文风约束</span>
                <span className="tv3-toggle-desc">减少“嘴角勾起弧度 / 空气凝固”等套话，禁止代写玩家心理与发言。</span>
              </div>
              <Toggle
                label="启用防八股文风约束"
                checked={cfgDraft.antiClicheEnabled}
                onChange={(antiClicheEnabled) => patchCfg({ antiClicheEnabled })}
              />
            </div>
            <Field label="禁用词 / 避免表达">
              <div className="tv3-row">
                <input
                  className="tv3-input"
                  style={{ maxWidth: 260 }}
                  placeholder="输入禁用词后回车或点击添加"
                  value={newBannedWord}
                  onChange={(e) => setNewBannedWord(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addBannedWord()
                    }
                  }}
                />
                <Button variant="secondary" size="sm" onClick={addBannedWord}>
                  添加
                </Button>
              </div>
              {cfgDraft.bannedWords.length > 0 && (
                <div className="tv3-chip-list" style={{ marginTop: 6 }}>
                  {cfgDraft.bannedWords.map((w) => (
                    <span key={w} className="tv3-tag-chip">
                      <span>{w}</span>
                      <button
                        type="button"
                        className="tv3-tag-remove"
                        aria-label={`移除 ${w}`}
                        onClick={() =>
                          patchCfg({ bannedWords: cfgDraft.bannedWords.filter((x) => x !== w) })
                        }
                      >
                        <IconX size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </Field>
          </CollapsibleCard>

          <CollapsibleCard title="模型行为约束">
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">纯扮演模式（引导模型不主动调用代码工具）</span>
                <span className="tv3-toggle-desc">防止模型在剧情演绎时误调终端或文件工具。</span>
              </div>
              <Toggle
                label="纯扮演模式"
                checked={cfgDraft.restrictCodingTools}
                onChange={(restrictCodingTools) => patchCfg({ restrictCodingTools })}
              />
            </div>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">允许联网资料核实提示</span>
                <span className="tv3-toggle-desc">提示模型在涉及现实资料时可按需调用搜索。</span>
              </div>
              <Toggle
                label="允许联网资料核实提示"
                checked={cfgDraft.allowWebSearchHint}
                onChange={(allowWebSearchHint) => patchCfg({ allowWebSearchHint })}
              />
            </div>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">将实时 MUV/ERA 变量表注入系统提示词</span>
                <span className="tv3-toggle-desc">以紧凑 YAML 摘要注入当前变量，保证剧情与数值一致。</span>
              </div>
              <Toggle
                label="将实时变量表注入系统提示词"
                checked={cfgDraft.injectVariablesToPrompt}
                onChange={(injectVariablesToPrompt) => patchCfg({ injectVariablesToPrompt })}
              />
            </div>
          </CollapsibleCard>

          <CollapsibleCard title="第二轮防暴增（世界书触发范围）" defaultOpen>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">只用用户输入触发世界书</span>
                <span className="tv3-toggle-desc">
                  开启后历史 AI 正文完全不再触发词条；关闭时仍会扫描最近窗口内的 AI 摘录（推荐关闭以防设定漂移）。
                </span>
              </div>
              <Toggle
                label="只用用户输入触发世界书"
                checked={cfgDraft.worldbookScanUserOnly}
                onChange={(worldbookScanUserOnly) => patchCfg({ worldbookScanUserOnly })}
              />
            </div>
            <Field
              label="扫描深度（最近消息条数）"
              hint="0 = 扫描全部历史；默认 2 只扫描最近一轮，避免上一轮长文把整个世界书重新触发。"
            >
              <input
                className="tv3-input"
                type="number"
                min={0}
                max={40}
                style={{ maxWidth: 120 }}
                value={cfgDraft.worldbookScanDepth}
                onChange={(e) =>
                  patchCfg({
                    worldbookScanDepth: Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : 2,
                  })
                }
              />
            </Field>
            <Field
              label="历史 AI 消息参与扫描的字数上限"
              hint="只取该条消息的开头与结尾；0 = 不截断。设为 400 可显著降低关键词误触发。"
            >
              <input
                className="tv3-input"
                type="number"
                min={0}
                max={8000}
                style={{ maxWidth: 120 }}
                value={cfgDraft.worldbookScanAssistantChars}
                onChange={(e) =>
                  patchCfg({
                    worldbookScanAssistantChars: Number.isFinite(Number(e.target.value))
                      ? Number(e.target.value)
                      : 400,
                  })
                }
              />
            </Field>
            <Field label="单次请求最多注入条目数" hint="0 = 不限；默认 12，防止前几轮就把整个世界书灌进系统提示词。">
              <input
                className="tv3-input"
                type="number"
                min={0}
                max={200}
                style={{ maxWidth: 120 }}
                value={cfgDraft.worldbookMaxEntries}
                onChange={(e) =>
                  patchCfg({
                    worldbookMaxEntries: Number.isFinite(Number(e.target.value))
                      ? Number(e.target.value)
                      : 12,
                  })
                }
              />
            </Field>
          </CollapsibleCard>

          <CollapsibleCard title="酒馆模式提示词隔离">
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">屏蔽 DSH 编程身份与 AGENTS.md / 技能目录</span>
                <span className="tv3-toggle-desc">
                  酒馆会话中清空“编程智能体”身份、工具说明与工作区指令，只保留角色卡 / 世界书 / 写作预设，避免模型以“编码助手”口吻拒答。
                </span>
              </div>
              <Toggle
                label="屏蔽编程身份与工作区指令"
                checked={cfgDraft.tavernPromptIsolation}
                onChange={(tavernPromptIsolation) => patchCfg({ tavernPromptIsolation })}
              />
            </div>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">应用预设导入的采样参数</span>
                <span className="tv3-toggle-desc">
                  使用 ST 预设里的 temperature / 最大输出 / 停止串（DSH 不提供 top_p、top_k 覆盖）。
                </span>
              </div>
              <Toggle
                label="应用预设采样参数"
                checked={cfgDraft.presetSamplingEnabled}
                onChange={(presetSamplingEnabled) => patchCfg({ presetSamplingEnabled })}
              />
            </div>
          </CollapsibleCard>

          <CollapsibleCard
            title="实验：请求期改写（等价 ST 的 SPreset / promptOnly）"
            badge={<Badge tone={cfgDraft.experimentalRequestRewrite ? 'warn' : 'neutral'}>{cfgDraft.experimentalRequestRewrite ? '已启用' : '默认关闭'}</Badge>}
          >
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">启用请求期历史清洗</span>
                <span className="tv3-toggle-desc">
                  发包前重写 messages：剥离历史里的 think 隐藏思考、按 placement/depth 套用预设 promptOnly 正则。
                  注意：开启后发出的请求不再等于会话日志（DSH 的「可重建」保证失效），出问题请关掉。
                </span>
              </div>
              <Toggle
                label="启用请求期历史清洗"
                checked={cfgDraft.experimentalRequestRewrite}
                onChange={(experimentalRequestRewrite) => patchCfg({ experimentalRequestRewrite })}
              />
            </div>
            {cfgDraft.experimentalRequestRewrite && (
              <>
                <div className="tv3-toggle-row">
                  <div className="tv3-toggle-text">
                    <span className="tv3-toggle-title">自动兼容 SPreset（小猫之神工具流 / ChatSquash + Clewd 正则）</span>
                    <span className="tv3-toggle-desc">
                      自动识别小猫之神等工具流预设（context + soliumbra_reply），以及 Kemini Aether 等 ChatSquash 预设（自动拼接历史、按分隔符切分并执行 Clewd regex）。
                    </span>
                  </div>
                  <Toggle
                    label="自动兼容 SPreset"
                    checked={cfgDraft.spresetAutoCompat}
                    onChange={(spresetAutoCompat) => patchCfg({ spresetAutoCompat })}
                  />
                </div>
                <div className="tv3-toggle-row">
                  <div className="tv3-toggle-text">
                    <span className="tv3-toggle-title">保留末尾 assistant 预填（卡思维链）</span>
                    <span className="tv3-toggle-desc">
                      部分预设末尾带 role:assistant 预填（如 &lt;think&gt;）。仅 Claude 或支持 prefill 的反代建议开启；默认关闭以防 OpenAI / Gemini / DeepSeek 报 400 或空回。
                    </span>
                  </div>
                  <Toggle
                    label="保留末尾 assistant 预填"
                    checked={cfgDraft.requestRewriteAllowPrefill}
                    onChange={(requestRewriteAllowPrefill) => patchCfg({ requestRewriteAllowPrefill })}
                  />
                </div>
                <div className="tv3-toggle-row">
                  <div className="tv3-toggle-text">
                    <span className="tv3-toggle-title">按 ST 历史槽位拆分前后文与深度注入</span>
                    <span className="tv3-toggle-desc">
                      把 @slot:chatHistory 之后的续写规则（jailbreak / 文风 / 格式 / 作者注释）放回最新消息末尾，不再全压在顶部系统提示。
                    </span>
                  </div>
                  <Toggle
                    label="按 ST 历史槽位拆分前后文"
                    checked={cfgDraft.requestRewriteSplitHistory}
                    onChange={(requestRewriteSplitHistory) => patchCfg({ requestRewriteSplitHistory })}
                  />
                </div>
                <div className="tv3-toggle-row">
                  <div className="tv3-toggle-text">
                    <span className="tv3-toggle-title">自动压低模型原生思考强度</span>
                    <span className="tv3-toggle-desc">
                      发包时将模型原生 reasoningEffort 压至 off 或最低支持档位（避免 Gemini 等模型在原生思考阶段提前拒答，交由预设自身 think_nya 思考）。
                    </span>
                  </div>
                  <Toggle
                    label="自动压低模型原生思考强度"
                    checked={cfgDraft.requestRewriteSuppressReasoning}
                    onChange={(requestRewriteSuppressReasoning) => patchCfg({ requestRewriteSuppressReasoning })}
                  />
                </div>
                <div className="tv3-toggle-row">
                  <div className="tv3-toggle-text">
                    <span className="tv3-toggle-title">剥离隐藏思考块</span>
                    <span className="tv3-toggle-desc">移除历史中的 think_nya / think / thinking / analysis 等标签，思考内容不再回传给模型。</span>
                  </div>
                  <Toggle
                    label="剥离隐藏思考块"
                    checked={cfgDraft.requestRewriteStripCot}
                    onChange={(requestRewriteStripCot) => patchCfg({ requestRewriteStripCot })}
                  />
                </div>
                <div className="tv3-toggle-row">
                  <div className="tv3-toggle-text">
                    <span className="tv3-toggle-title">应用预设 promptOnly 正则</span>
                    <span className="tv3-toggle-desc">按 ST 的 placement / minDepth / maxDepth 规则（仅计聊天楼层深度）清洗发给模型的历史，不改动聊天记录。</span>
                  </div>
                  <Toggle
                    label="应用预设 promptOnly 正则"
                    checked={cfgDraft.requestRewritePromptOnly}
                    onChange={(requestRewritePromptOnly) => patchCfg({ requestRewritePromptOnly })}
                  />
                </div>
                <Field
                  label="自定义伪回复工具名（留空 = 自动/关闭）"
                  hint="SPreset 预设开启自动兼容时会自动使用 soliumbra_reply；非 SPreset 预设可在此手动指定工具名。模型不调用时正文照常输出。"
                >
                  <input
                    className="tv3-input"
                    style={{ maxWidth: 260 }}
                    placeholder="留空或填 soliumbra_reply"
                    value={cfgDraft.pseudoReplyTool}
                    onChange={(e) => patchCfg({ pseudoReplyTool: e.target.value })}
                  />
                </Field>
              </>
            )}
          </CollapsibleCard>

          <CollapsibleCard
            title="自定义提示段"
            badge={<Badge tone={cfgDraft.nsfwEnabled ? 'warn' : 'neutral'}>{cfgDraft.nsfwEnabled ? '已启用' : '默认关闭'}</Badge>}
          >
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">启用自定义提示槽位</span>
                <span className="tv3-toggle-desc">
                  默认关闭且正文为空；仅在您手动勾选并填写正文后，才会在系统提示词末尾的独立段落注入您填写的文本。
                </span>
              </div>
              <Toggle
                label="启用自定义提示槽位"
                checked={cfgDraft.nsfwEnabled}
                onChange={(nsfwEnabled) => patchCfg({ nsfwEnabled })}
              />
            </div>
            {cfgDraft.nsfwEnabled && (
              <Field label="自定义提示正文">
                <textarea
                  className="tv3-textarea"
                  rows={6}
                  placeholder="此处由用户自行填写…"
                  value={cfgDraft.nsfwPrompt}
                  onChange={(e) => patchCfg({ nsfwPrompt: e.target.value })}
                />
              </Field>
            )}
          </CollapsibleCard>

          <DirtyBar
            dirty={cfgDirty}
            saving={cfgSaving}
            label="全局写作与行为配置有未保存的更改"
            onSave={() => void handleSaveCfg()}
            onReset={() => {
              if (config) setCfgDraft(JSON.parse(JSON.stringify(config)) as TavernConfig)
              setCfgDirty(false)
            }}
          />
        </>
      )}
    </div>
  )
}
