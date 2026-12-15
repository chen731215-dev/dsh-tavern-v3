/**
 * Workspace Tab 5: Rules & Settings (4 sub-pills, only 1 sub-section displayed at a time).
 *
 * Sub-sections:
 *  1. 正则与宏 (Global/Display Regex + Live Tester + Macro/Dice Tester)
 *  2. 渲染与安全 (HTML Sandbox HUD / Fallback / Display Regex toggles)
 *  3. 记忆总结模型 (DSH provider reuse vs custom OpenAI-compatible endpoint)
 *  4. DSH 集成与迁移 (DSH Agent Preset sync + Legacy v2/muv migration + Full backup export)
 */

import { useEffect, useState } from 'react'
import type { DshProviderInfo, LegacyMigrateResponse } from '../../core/api-contract'
import type { RegexRule, TavernConfig } from '../../core/types'
import { api } from '../api'
import {
  IconDownload,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconSliders,
  IconTrash,
} from '../components/Icons'
import { Badge, Button, DirtyBar, EmptyState, Field, PillTabs, Toggle } from '../components/ui'
import { tavernStore, useBootstrap, useTavernStore, type RulesSubTabId } from '../store'
import { BundleSyncCard } from './BundleSyncCard'
import { ComfyUiSettingsPanel } from './ComfyUiSettingsPanel'
import { ExtensionsPanel } from './ExtensionsPanel'

export function RulesAndSettingsTab() {
  const { bootstrap } = useBootstrap()
  const store = useTavernStore()
  const config = bootstrap?.config ?? null
  const regexRules = bootstrap?.regexRules ?? []
  const legacyDshPresetCount = bootstrap?.legacyDshPresetCount ?? 0
  const legacySkillNames = bootstrap?.legacySkillNames ?? []
  const hasLegacyResidue = legacyDshPresetCount > 0 || legacySkillNames.length > 0

  const subTab = store.rulesSubTab
  const [cfgDraft, setCfgDraft] = useState<TavernConfig | null>(null)
  const [cfgDirty, setCfgDirty] = useState(false)
  const [cfgSaving, setCfgSaving] = useState(false)

  // Regex editor & live tester
  const [editingRule, setEditingRule] = useState<RegexRule | null>(null)
  const [rxSample, setRxSample] = useState('测试文本：\\u4f60\\u597d，{{char}} 对 {{user}} 笑了笑。')
  const [rxOutput, setRxOutput] = useState<string | null>(null)
  const [rxTesting, setRxTesting] = useState(false)

  // Macro & Dice tester
  const [macroInput, setMacroInput] = useState(
    '角色 {{char}} 对 {{user}} 发起检定：{[roll::2d6+3]}，结果：{[random::大成功::险胜::失手]}',
  )
  const [macroOutput, setMacroOutput] = useState<string | null>(null)

  // DSH providers for summary LLM
  const [providers, setProviders] = useState<DshProviderInfo[]>([])
  const [providersLoading, setProvidersLoading] = useState(false)

  // Integration actions
  const [providersLoaded, setProvidersLoaded] = useState(false)
  const [cleaningLegacyPresets, setCleaningLegacyPresets] = useState(false)
  const [recheckingLegacy, setRecheckingLegacy] = useState(false)
  const [migrating, setMigrating] = useState(false)
  const [migrateResult, setMigrateResult] = useState<LegacyMigrateResponse | null>(null)

  useEffect(() => {
    if (config && !cfgDirty) {
      setCfgDraft(JSON.parse(JSON.stringify(config)) as TavernConfig)
    }
  }, [config, cfgDirty])

  useEffect(() => {
    if (subTab === 'summary' && !providersLoaded && !providersLoading) {
      setProvidersLoading(true)
      void api
        .listProviders()
        .then((list) => setProviders(list))
        .catch(() => setProviders([]))
        .finally(() => {
          setProvidersLoaded(true)
          setProvidersLoading(false)
        })
    }
  }, [subTab, providersLoaded, providersLoading])

  const patchCfg = (patch: Partial<TavernConfig>) => {
    setCfgDraft((prev) => (prev ? { ...prev, ...patch } : prev))
    setCfgDirty(true)
  }

  const patchSummary = (patch: Partial<TavernConfig['summaryLlm']>) => {
    setCfgDraft((prev) => (prev ? { ...prev, summaryLlm: { ...prev.summaryLlm, ...patch } } : prev))
    setCfgDirty(true)
  }

  const patchComfy = (patch: Partial<TavernConfig['comfyui']>) => {
    setCfgDraft((prev) => (prev ? { ...prev, comfyui: { ...prev.comfyui, ...patch } } : prev))
    setCfgDirty(true)
  }

  const handleSaveCfg = async () => {
    if (!cfgDraft) return
    setCfgSaving(true)
    try {
      await api.updateConfig({
        enableCardHtmlSandbox: cfgDraft.enableCardHtmlSandbox,
        enableStatusFallback: cfgDraft.enableStatusFallback,
        enableDisplayRegex: cfgDraft.enableDisplayRegex,
        summaryLlm: cfgDraft.summaryLlm,
        comfyui: cfgDraft.comfyui,
      })
      await tavernStore.refreshAll()
      setCfgDirty(false)
      tavernStore.toast('设置已保存', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存设置失败', 'err')
    } finally {
      setCfgSaving(false)
    }
  }

  const handleNewRule = () => {
    setEditingRule({
      id: '',
      name: '新正则规则',
      findRegex: '',
      replaceString: '',
      placement: [2],
      disabled: false,
      markdownOnly: true,
      promptOnly: false,
      scope: 'display',
    })
    setRxOutput(null)
  }

  const handleSaveRule = async () => {
    if (!editingRule || !editingRule.findRegex.trim()) {
      tavernStore.toast('请填写查找正则 (findRegex)', 'err')
      return
    }
    try {
      if (editingRule.id) {
        await api.updateRegex(editingRule.id, editingRule)
      } else {
        await api.createRegex(editingRule)
      }
      setEditingRule(null)
      await tavernStore.refreshAll()
      tavernStore.toast('正则规则已保存', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存正则失败', 'err')
    }
  }

  const handleToggleRule = async (rule: RegexRule, enabled: boolean) => {
    try {
      await api.updateRegex(rule.id, { disabled: !enabled })
      await tavernStore.refreshAll()
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '更新失败', 'err')
    }
  }

  const handleDeleteRule = async (rule: RegexRule) => {
    if (!window.confirm(`确定删除正则规则「${rule.name}」？`)) return
    try {
      await api.deleteRegex(rule.id)
      if (editingRule?.id === rule.id) setEditingRule(null)
      await tavernStore.refreshAll()
      tavernStore.toast('已删除规则', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
    }
  }

  const handleTestRule = async (rule: RegexRule) => {
    setRxTesting(true)
    try {
      const res = await api.testRegex(rule, rxSample)
      setRxOutput(`命中 ${res.appliedCount} 次：\n${res.text}`)
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '测试失败', 'err')
    } finally {
      setRxTesting(false)
    }
  }

  const handleEvalMacro = async () => {
    try {
      const res = await api.evalMacros({
        text: macroInput,
        char: '酒馆角色',
        user: '旅人',
      })
      setMacroOutput(res.output)
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '宏求值失败', 'err')
    }
  }

  const handleCleanLegacyDshPresets = async () => {
    setCleaningLegacyPresets(true)
    try {
      const res = await api.cleanLegacyDshPresets()
      await tavernStore.refreshAll()
      const cleaned = res.cleanedBlocks ?? legacyDshPresetCount
      tavernStore.toast(
        res.note || `已清理 ${cleaned} 处旧版 DSH 预设残留`,
        (res.legacyRemaining ?? 0) === 0 ? 'ok' : 'info',
      )
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '清理旧版 DSH 预设残留失败', 'err')
    } finally {
      setCleaningLegacyPresets(false)
    }
  }

  const handleRecheckLegacyPresets = async () => {
    setRecheckingLegacy(true)
    try {
      const fresh = await tavernStore.loadBootstrap(true)
      const count = (fresh?.legacyDshPresetCount ?? 0) + (fresh?.legacySkillNames?.length ?? 0)
      tavernStore.toast(
        count > 0 ? `检测到 ${count} 项旧版 v2 残留（预设/Skill），可点击清理` : '检测完成：无旧版预设或 Skill 残留',
        count > 0 ? 'info' : 'ok',
      )
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '重新检测失败', 'err')
    } finally {
      setRecheckingLegacy(false)
    }
  }

  const handleMigrateLegacy = async () => {
    setMigrating(true)
    try {
      const res = await api.migrateLegacy()
      setMigrateResult(res)
      await tavernStore.refreshAll()
      tavernStore.toast(
        `迁移完成：角色卡 ${res.cardsImported} 张 · 世界书 ${res.worldbooksImported} 本 · 写作预设 ${res.presetsImported} 套 · 人设 ${res.personasImported} 个 · 正则 ${res.regexImported} 条`,
        'ok',
      )
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '迁移失败', 'err')
    } finally {
      setMigrating(false)
    }
  }

  const handleDownloadBackup = async () => {
    try {
      const data = await api.getBackup()
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `dsh-tavern-v3-backup-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      tavernStore.toast('已导出全量备份 JSON', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导出备份失败', 'err')
    }
  }

  const selectedProvider = providers.find((p) => p.id === cfgDraft?.summaryLlm.providerId)

  return (
    <div className="tv3-ws-inner">
      <div className="tv3-row-between">
        <PillTabs<RulesSubTabId>
          size="sm"
          value={subTab}
          onChange={(next) => tavernStore.setRulesSubTab(next)}
          items={[
            { id: 'regex', label: '正则与宏', count: regexRules.length },
            { id: 'render', label: '渲染与安全' },
            { id: 'summary', label: '记忆总结模型' },
            { id: 'comfyui', label: '生图与视频' },
            { id: 'extensions', label: '扩展接口' },
            { id: 'integration', label: 'DSH 集成与迁移' },
          ]}
        />
      </div>

      {/* 1. Regex & Macros */}
      {subTab === 'regex' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="tv3-toolbar">
            <span className="tv3-section-label" style={{ margin: 0 }}>
              全局与显示正则规则（单引擎统一执行）
            </span>
            <Button variant="primary" size="sm" onClick={handleNewRule}>
              <IconPlus size={14} />
              <span>新增正则规则</span>
            </Button>
          </div>

          {editingRule && (
            <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="tv3-card-head" style={{ marginBottom: 0 }}>
                <h4 className="tv3-card-title">{editingRule.id ? '编辑正则规则' : '新建正则规则'}</h4>
                <Button variant="ghost" size="sm" onClick={() => setEditingRule(null)}>
                  取消
                </Button>
              </div>
              <div className="tv3-grid-2">
                <Field label="规则名称">
                  <input
                    className="tv3-input"
                    value={editingRule.name}
                    onChange={(e) => setEditingRule({ ...editingRule, name: e.target.value })}
                  />
                </Field>
                <Field label="作用域">
                  <select
                    className="tv3-select"
                    value={editingRule.promptOnly ? 'prompt' : 'display'}
                    onChange={(e) => {
                      const isPrompt = e.target.value === 'prompt'
                      setEditingRule({
                        ...editingRule,
                        markdownOnly: !isPrompt,
                        promptOnly: isPrompt,
                        scope: isPrompt ? 'global' : 'display',
                      })
                    }}
                  >
                    <option value="display">仅显示层美化（不修改原始记录）</option>
                    <option value="prompt">仅提示词层替换</option>
                  </select>
                </Field>
              </div>
              <Field label="查找正则 (支持 /pattern/flags 或纯表达式)">
                <input
                  className="tv3-input tv3-mono"
                  placeholder="/<tag>([\\s\\S]*?)<\\/tag>/gi"
                  value={editingRule.findRegex}
                  onChange={(e) => setEditingRule({ ...editingRule, findRegex: e.target.value })}
                />
              </Field>
              <Field label="替换模板 (支持 $1..$9 / $& / {{match}} / {{char}} / {{user}})">
                <textarea
                  className="tv3-textarea tv3-mono"
                  rows={4}
                  value={editingRule.replaceString}
                  onChange={(e) => setEditingRule({ ...editingRule, replaceString: e.target.value })}
                />
              </Field>
              <Field label="实时测试样本文本">
                <textarea
                  className="tv3-textarea"
                  rows={2}
                  value={rxSample}
                  onChange={(e) => setRxSample(e.target.value)}
                />
              </Field>
              <div className="tv3-row">
                <Button variant="primary" size="sm" onClick={() => void handleSaveRule()}>
                  保存规则
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={rxTesting}
                  onClick={() => void handleTestRule(editingRule)}
                >
                  <IconPlay size={13} />
                  <span>测试替换</span>
                </Button>
              </div>
              {rxOutput !== null && <pre className="tv3-code-pre">{rxOutput}</pre>}
            </div>
          )}

          {regexRules.length === 0 ? (
            <EmptyState
              icon={<IconSliders size={26} />}
              title="暂无自定义全局正则"
              description="角色卡自带的 regex_scripts 会在绑定该角色时自动生效；此处可补充跨角色通用的显示或清理正则。"
            />
          ) : (
            <div className="tv3-list">
              {regexRules.map((rule) => (
                <div key={rule.id} className="tv3-list-row">
                  <div className="tv3-list-main">
                    <div className="tv3-list-title">
                      <span>{rule.name}</span>
                      <Badge tone={rule.promptOnly ? 'warn' : 'brand'}>
                        {rule.promptOnly ? '提示词' : '显示层'}
                      </Badge>
                    </div>
                    <div className="tv3-list-sub tv3-mono">{rule.findRegex}</div>
                  </div>
                  <div className="tv3-row">
                    <Toggle
                      checked={!rule.disabled}
                      label={`启用 ${rule.name}`}
                      onChange={(enabled) => void handleToggleRule(rule, enabled)}
                    />
                    <Button variant="ghost" size="sm" onClick={() => setEditingRule({ ...rule })}>
                      编辑
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      aria-label="删除"
                      onClick={() => void handleDeleteRule(rule)}
                    >
                      <IconTrash size={14} />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="tv3-card-head" style={{ marginBottom: 0 }}>
              <h4 className="tv3-card-title">宏与骰子表达式测试器</h4>
              <Badge>支持 {'{[roll::2d6+3]}'} / {'{[random::甲::乙]}'}</Badge>
            </div>
            <textarea
              className="tv3-textarea tv3-mono"
              rows={2}
              value={macroInput}
              onChange={(e) => setMacroInput(e.target.value)}
            />
            <div className="tv3-row">
              <Button variant="secondary" size="sm" onClick={() => void handleEvalMacro()}>
                <IconPlay size={13} />
                <span>执行求值</span>
              </Button>
            </div>
            {macroOutput !== null && <pre className="tv3-code-pre">{macroOutput}</pre>}
          </div>
        </div>
      )}

      {/* 2. Render & Security */}
      {subTab === 'render' && cfgDraft && (
        <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="tv3-toggle-row">
            <div className="tv3-toggle-text">
              <span className="tv3-toggle-title">启用角色卡 HTML 沙盒状态栏</span>
              <span className="tv3-toggle-desc">
                在隔离沙盒 iframe（严格禁用同源权限、校验消息来源）中安全渲染 SillyTavern / MVU / ERA 角色卡状态皮肤。
              </span>
            </div>
            <Toggle
              checked={cfgDraft.enableCardHtmlSandbox}
              onChange={(enableCardHtmlSandbox) => patchCfg({ enableCardHtmlSandbox })}
            />
          </div>
          <div className="tv3-toggle-row">
            <div className="tv3-toggle-text">
              <span className="tv3-toggle-title">无皮肤卡自动状态栏兜底</span>
              <span className="tv3-toggle-desc">
                当角色卡未自带 HTML 状态栏时，自动从消息状态段或实时变量树渲染原生折叠状态卡。
              </span>
            </div>
            <Toggle
              checked={cfgDraft.enableStatusFallback}
              onChange={(enableStatusFallback) => patchCfg({ enableStatusFallback })}
            />
          </div>
          <div className="tv3-toggle-row">
            <div className="tv3-toggle-text">
              <span className="tv3-toggle-title">启用显示正则管线</span>
              <span className="tv3-toggle-desc">
                对 AI 输出按顺序运行全局显示正则与角色卡 regex_scripts，且自动跳过思考链（Reasoning）区块。
              </span>
            </div>
            <Toggle
              checked={cfgDraft.enableDisplayRegex}
              onChange={(enableDisplayRegex) => patchCfg({ enableDisplayRegex })}
            />
          </div>
        </div>
      )}

      {/* 3. Summary LLM */}
      {subTab === 'summary' && cfgDraft && (
        <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Field label="模型来源">
            <select
              className="tv3-select"
              value={cfgDraft.summaryLlm.mode}
              onChange={(e) =>
                patchSummary({ mode: e.target.value === 'custom' ? 'custom' : 'dsh' })
              }
            >
              <option value="dsh">复用 DSH 已配置模型</option>
              <option value="custom">自定义 OpenAI 兼容接口</option>
            </select>
          </Field>

          {cfgDraft.summaryLlm.mode === 'dsh' ? (
            <div className="tv3-grid-2">
              <Field label="DSH 模型提供商">
                <select
                  className="tv3-select"
                  value={cfgDraft.summaryLlm.providerId}
                  onChange={(e) => {
                    const pid = e.target.value
                    const found = providers.find((p) => p.id === pid)
                    patchSummary({
                      providerId: pid,
                      model: found?.models[0] || cfgDraft.summaryLlm.model,
                    })
                  }}
                >
                  <option value="">自动选择首个可用提供商</option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.hasKey ? '✓' : '(未配密钥)'}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="模型名称">
                {selectedProvider && selectedProvider.models.length > 0 ? (
                  <select
                    className="tv3-select"
                    value={cfgDraft.summaryLlm.model}
                    onChange={(e) => patchSummary({ model: e.target.value })}
                  >
                    {selectedProvider.models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="tv3-input"
                    placeholder="例如：deepseek-chat"
                    value={cfgDraft.summaryLlm.model}
                    onChange={(e) => patchSummary({ model: e.target.value })}
                  />
                )}
              </Field>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <Field label="Base URL (OpenAI 兼容)">
                <input
                  className="tv3-input"
                  placeholder="https://api.deepseek.com/v1"
                  value={cfgDraft.summaryLlm.baseUrl}
                  onChange={(e) => patchSummary({ baseUrl: e.target.value })}
                />
              </Field>
              <div className="tv3-grid-2">
                <Field label="API Key" hint="留空清空密钥，保持原掩码不变则保留已保存密钥。">
                  <input
                    type="password"
                    className="tv3-input"
                    value={cfgDraft.summaryLlm.apiKey}
                    onChange={(e) => patchSummary({ apiKey: e.target.value })}
                  />
                </Field>
                <Field label="模型名">
                  <input
                    className="tv3-input"
                    placeholder="deepseek-chat"
                    value={cfgDraft.summaryLlm.model}
                    onChange={(e) => patchSummary({ model: e.target.value })}
                  />
                </Field>
              </div>
            </div>
          )}

          <div className="tv3-toggle-row">
            <div className="tv3-toggle-text">
              <span className="tv3-toggle-title">自动阶段性总结剧情记忆</span>
              <span className="tv3-toggle-desc">每隔固定轮数自动提炼剧情要点，也可在右侧边栏手动触发。</span>
            </div>
            <Toggle
              checked={cfgDraft.summaryLlm.autoSummary}
              onChange={(autoSummary) => patchSummary({ autoSummary })}
            />
          </div>

          {cfgDraft.summaryLlm.autoSummary && (
            <Field label="自动总结间隔（对话轮数）">
              <input
                type="number"
                min={4}
                max={60}
                className="tv3-input"
                style={{ width: 140 }}
                value={cfgDraft.summaryLlm.autoSummaryInterval}
                onChange={(e) =>
                  patchSummary({ autoSummaryInterval: Math.max(4, Number(e.target.value) || 12) })
                }
              />
            </Field>
          )}

          <Field
            label="自定义总结系统提示词（可选）"
            hint="留空则使用内置 RP 前情提要模板；可自定义摘要风格、字数或重点关注的剧情要素。"
          >
            <textarea
              className="tv3-textarea"
              rows={4}
              placeholder="留空使用默认提示词…"
              value={cfgDraft.summaryLlm.customPrompt ?? ''}
              onChange={(e) => patchSummary({ customPrompt: e.target.value })}
            />
          </Field>
        </div>
      )}

      {/* 4. Local ComfyUI Illustration */}
      {subTab === 'comfyui' && cfgDraft && (
        <ComfyUiSettingsPanel
          comfy={cfgDraft.comfyui}
          onPatch={patchComfy}
          dirty={cfgDirty}
          onSaveNow={handleSaveCfg}
        />
      )}

      {/* 4b. Extension Compatibility Interface */}
      {subTab === 'extensions' && <ExtensionsPanel />}

      {/* 5. DSH Integration & Migration */}
      {subTab === 'integration' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="tv3-row-between">
              <div style={{ minWidth: 0, flex: '1 1 320px' }}>
                <h4 className="tv3-card-title">
                  <span>DSH「酒馆模式」Agent 预设</span>
                  <Badge tone="success">已随插件内置（卸载零残留）</Badge>
                </h4>
                <p className="tv3-card-sub" style={{ marginTop: 6, lineHeight: 1.55 }}>
                  v3 的酒馆模式预设直接声明在插件包自身内（并自动屏蔽冗余运行时上下文与工具），停用或卸载插件时会自动从 DSH 预设界面完全移除；写作预设始终独立管理在酒馆内部。
                </p>
              </div>
              <div className="tv3-row" style={{ flexShrink: 0 }}>
                {hasLegacyResidue ? (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={cleaningLegacyPresets}
                    onClick={() => void handleCleanLegacyDshPresets()}
                  >
                    清理旧版 v2 残留（{legacyDshPresetCount + legacySkillNames.length} 项）
                  </Button>
                ) : (
                  <>
                    <Badge tone="neutral">无旧版残留</Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={recheckingLegacy}
                      onClick={() => void handleRecheckLegacyPresets()}
                    >
                      <IconRefresh size={13} />
                      <span>重新检测</span>
                    </Button>
                  </>
                )}
              </div>
            </div>
            {hasLegacyResidue && (
              <div className="tv3-banner tv3-banner-warn">
                <span>
                  检测到旧版 v2 残留：
                  {[
                    legacyDshPresetCount > 0 ? `DSH profile 预设受管块 ${legacyDshPresetCount} 处` : '',
                    legacySkillNames.length > 0 ? `旧版 Skill（${legacySkillNames.join('、')}）` : '',
                  ]
                    .filter(Boolean)
                    .join('；')}
                  。卸载旧插件不会自动删除，点击上方按钮即可自动备份并安全清理。
                </span>
              </div>
            )}
          </div>

          <div className="tv3-card">
            <div className="tv3-row-between">
              <div>
                <h4 className="tv3-card-title">
                  <span>从旧版 dsh-tavern / muv 一键迁移数据</span>
                  {bootstrap?.config.legacyImportedAt ? (
                    <Badge tone="success">已处理</Badge>
                  ) : bootstrap?.legacyDetected ? (
                    <Badge tone="warn">检测到旧版数据</Badge>
                  ) : null}
                </h4>
                <p className="tv3-card-sub">
                  只读导入旧版角色卡、世界书、写作模块与显示正则到 v3 统一目录，不删除原目录数据。
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                loading={migrating}
                onClick={() => void handleMigrateLegacy()}
              >
                <IconRefresh size={14} />
                <span>开始迁移</span>
              </Button>
            </div>
            {migrateResult && (
              <div className="tv3-banner tv3-banner-brand" style={{ marginTop: 12 }}>
                <div>
                  迁移完成：角色卡 {migrateResult.cardsImported} 张 · 世界书{' '}
                  {migrateResult.worldbooksImported} 本 · 写作预设 {migrateResult.presetsImported} 套 ·
                  玩家人设 {migrateResult.personasImported} 个 · 正则 {migrateResult.regexImported} 条。
                  {migrateResult.notes.length > 0 && (
                    <div style={{ marginTop: 4 }}>{migrateResult.notes.join('；')}</div>
                  )}
                </div>
              </div>
            )}
          </div>

          <BundleSyncCard />

          <div className="tv3-card">
            <div className="tv3-row-between">
              <div>
                <h4 className="tv3-card-title">兼容旧版全量备份</h4>
                <p className="tv3-card-sub">
                  快速下载原始 JSON 备份快照（与上方跨端素材包格式完全互通）。
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void handleDownloadBackup()}>
                <IconDownload size={14} />
                <span>导出全量备份 JSON</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      <DirtyBar
        dirty={cfgDirty}
        saving={cfgSaving}
        onSave={() => void handleSaveCfg()}
        onReset={() => {
          if (config) setCfgDraft(JSON.parse(JSON.stringify(config)) as TavernConfig)
          setCfgDirty(false)
        }}
      />
    </div>
  )
}
