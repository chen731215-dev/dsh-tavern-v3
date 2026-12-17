/**
 * Workspace Tab 3: Writing Presets (写作预设) + Global Writing Style / Behavior Controls.
 *
 * Modularized under `src/client/workspace/prompts/`:
 *  - `PromptContentReader.tsx`      Pure-React syntax-highlighted prompt reader
 *  - `PresetDetailWorkbench.tsx`    Accordion module editor, preset regex panel & focus modal
 *  - `GlobalWritingConfigCards.tsx` Global writing/isolation/request-rewrite config cards
 */

import { useEffect, useMemo, useState } from 'react'
import { convertStPreset } from '../../core/preset-converter'
import type { RegexRule, TavernConfig, WritingModule, WritingPreset } from '../../core/types'
import { api } from '../api'
import { IconChevron, IconPlus, IconSparkles } from '../components/Icons'
import { Badge, Button, DropZone, EmptyState, type DroppedFilePayload } from '../components/ui'
import { tavernStore, useBootstrap } from '../store'
import { GlobalWritingConfigCards } from './prompts/GlobalWritingConfigCards'
import { PresetDetailWorkbench } from './prompts/PresetDetailWorkbench'
import { formatChars } from './prompts/PromptContentReader'

type ViewMode = 'read' | 'edit'

export function PromptsTab() {
  const { bootstrap } = useBootstrap()
  const presets = bootstrap?.presets ?? []
  const config = bootstrap?.config ?? null

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<WritingPreset | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [importing, setImporting] = useState(false)

  const [activeModId, setActiveModId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>('read')

  // Global writing config state
  const [cfgDraft, setCfgDraft] = useState<TavernConfig | null>(null)
  const [cfgDirty, setCfgDirty] = useState(false)
  const [cfgSaving, setCfgSaving] = useState(false)

  const selectedPreset = useMemo(
    () => (selectedId ? presets.find((p) => p.id === selectedId) ?? null : null),
    [presets, selectedId],
  )

  useEffect(() => {
    if (!selectedPreset) {
      setDraft(null)
      setLoadingDetail(false)
      setDirty(false)
      setActiveModId(null)
      return
    }
    if (!selectedPreset.lite) {
      setDraft(JSON.parse(JSON.stringify(selectedPreset)) as WritingPreset)
      setLoadingDetail(false)
      setDirty(false)
      setActiveModId(null)
      setViewMode('read')
      return
    }
    let cancelled = false
    setDraft(null)
    setLoadingDetail(true)
    setDirty(false)
    setActiveModId(null)
    setViewMode('read')
    void tavernStore
      .ensurePresetFull(selectedPreset.id)
      .then((full) => {
        if (cancelled) return
        if (full) {
          setDraft(JSON.parse(JSON.stringify(full)) as WritingPreset)
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false)
      })
    return () => {
      cancelled = true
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
    if (!payload.jsonText || !payload.jsonText.trim()) {
      tavernStore.toast('请选择 SillyTavern Chat Completion 预设 JSON 文件', 'err')
      return
    }
    setImporting(true)
    try {
      const created = await api.importPreset(
        payload.jsonText,
        payload.fileName.replace(/\.json$/i, ''),
      )
      tavernStore.upsertPreset(created)
      setSelectedId(created.id)
      const rxCount = created.regexScripts?.length ?? 0
      if (created.modules.length === 0 && rxCount === 0) {
        tavernStore.toast(
          `已导入「${created.name}」，但未识别到提示词模块（请确认文件为 ST 预设而非角色卡/世界书）`,
          'info',
        )
      } else {
        tavernStore.toast(
          `已导入写作预设「${created.name}」（${created.modules.length} 条模块${rxCount > 0 ? `，${rxCount} 条正则` : ''}）`,
          'ok',
        )
      }
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导入写作预设失败', 'err')
    } finally {
      setImporting(false)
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

  if (selectedPreset && loadingDetail && !draft) {
    return (
      <div className="tv3-ws-inner">
        <div className="tv3-toolbar">
          <div className="tv3-row">
            <Button variant="ghost" size="sm" onClick={() => setSelectedId(null)}>
              <IconChevron size={15} dir="left" />
              <span>返回预设列表</span>
            </Button>
            <strong style={{ fontSize: 15 }}>{selectedPreset.name}</strong>
          </div>
        </div>
        <div className="tv3-card" style={{ padding: 24, textAlign: 'center', opacity: 0.75 }}>
          正在按需加载写作预设正文（共 {selectedPreset.modules.length} 条模块）…
        </div>
      </div>
    )
  }

  if (selectedPreset && draft) {
    return (
      <PresetDetailWorkbench
        selectedPreset={selectedPreset}
        draft={draft}
        isDefault={config?.defaultWritingPresetId === selectedPreset.id}
        dirty={dirty}
        saving={saving}
        activeModId={activeModId}
        viewMode={viewMode}
        onSetActiveModId={setActiveModId}
        onSetViewMode={setViewMode}
        onBack={() => {
          if (dirty && !window.confirm('当前写作预设存在未保存更改，确定返回列表？')) return
          setSelectedId(null)
        }}
        onSetDefault={() => void handleSetDefault(selectedPreset.id)}
        onDeletePreset={() => void handleDeletePreset(selectedPreset)}
        onPatchDraft={patchDraft}
        onUpdateModule={updateModule}
        onMoveModule={moveModule}
        onAddModule={handleAddModule}
        onDeleteModule={handleDeleteModule}
        onImportPresetRegex={handleImportPresetRegex}
        onTogglePresetRegex={togglePresetRegex}
        onCopyContent={(text) => void handleCopyContent(text)}
        onSave={() => void handleSavePreset()}
        onReset={() => {
          setDraft(JSON.parse(JSON.stringify(selectedPreset)) as WritingPreset)
          setDirty(false)
        }}
      />
    )
  }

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
            disabled={importing}
            accept=".json,application/json"
            label={importing ? '正在导入写作预设…' : '导入 ST Chat Completion 预设'}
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
              .reduce((s, m) => s + (m.contentLength ?? m.content.length), 0)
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
        <GlobalWritingConfigCards
          cfgDraft={cfgDraft}
          cfgDirty={cfgDirty}
          cfgSaving={cfgSaving}
          onPatchCfg={patchCfg}
          onSaveCfg={() => void handleSaveCfg()}
          onResetCfg={() => {
            if (config) setCfgDraft(JSON.parse(JSON.stringify(config)) as TavernConfig)
            setCfgDirty(false)
          }}
        />
      )}
    </div>
  )
}
