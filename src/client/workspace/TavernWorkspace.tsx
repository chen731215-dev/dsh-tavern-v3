/**
 * Full-page Tavern Workspace (`main` panel) + Compact Settings Summary Card (`settings.section`).
 */

import { useEffect, useState } from 'react'
import { api } from '../api'
import {
  IconBook,
  IconCard,
  IconChevron,
  IconExternal,
  IconGlobe,
  IconInspect,
  IconRefresh,
  IconSliders,
  IconSparkles,
  IconTavern,
  IconUser,
} from '../components/Icons'
import { Badge, Button, PillTabs, Toggle } from '../components/ui'
import { tavernStore, useBootstrap, useTavernStore, type WorkspaceTabId } from '../store'
import { CardsTab } from './CardsTab'
import { GuideTab } from './GuideTab'
import { InspectorTab } from './InspectorTab'
import { PersonasTab } from './PersonasTab'
import { PromptsTab } from './PromptsTab'
import { RulesAndSettingsTab } from './RulesAndSettingsTab'
import { WorldbooksTab } from './WorldbooksTab'

export function TavernWorkspace() {
  const { bootstrap, loading, error, refresh } = useBootstrap()
  const store = useTavernStore()
  const activeTab = store.workspaceTab

  const [migratingLegacy, setMigratingLegacy] = useState(false)
  const [ignoringLegacy, setIgnoringLegacy] = useState(false)
  const [cleaningLegacyPresets, setCleaningLegacyPresets] = useState(false)

  useEffect(() => {
    const TAB_ORDER: WorkspaceTabId[] = [
      'cards',
      'worldbooks',
      'presets',
      'personas',
      'rules',
      'inspector',
      'guide',
    ]
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (!inEditable && e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const searchEl = document.querySelector<HTMLInputElement>('.tv3-workspace .tv3-search-input')
        if (searchEl) {
          e.preventDefault()
          searchEl.focus()
          searchEl.select()
        }
        return
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key >= '1' && e.key <= '7') {
        const idx = Number(e.key) - 1
        const nextTab = TAB_ORDER[idx]
        if (nextTab) {
          e.preventDefault()
          tavernStore.setWorkspaceTab(nextTab)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const showLegacyBanner = Boolean(bootstrap?.legacyDetected && !bootstrap?.config.legacyImportedAt)
  const legacyDshPresetCount = bootstrap?.legacyDshPresetCount ?? 0
  const legacySkillNames = bootstrap?.legacySkillNames ?? []
  const hasLegacyResidue = legacyDshPresetCount > 0 || legacySkillNames.length > 0

  const handleMigrateLegacy = async () => {
    setMigratingLegacy(true)
    try {
      const res = await api.migrateLegacy()
      await tavernStore.refreshAll()
      tavernStore.toast(
        `迁移完成：角色卡 ${res.cardsImported} 张 · 世界书 ${res.worldbooksImported} 本 · 写作预设 ${res.presetsImported} 套 · 人设 ${res.personasImported} 个 · 正则 ${res.regexImported} 条`,
        'ok',
      )
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '迁移旧版数据失败', 'err')
    } finally {
      setMigratingLegacy(false)
    }
  }

  const handleIgnoreLegacy = async () => {
    setIgnoringLegacy(true)
    try {
      await api.updateConfig({ legacyImportedAt: Date.now() })
      await tavernStore.refreshAll()
      tavernStore.toast('已忽略旧版数据迁移提示（随时可在「正则与设置 → DSH 集成与迁移」中手动执行）', 'info')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存设置失败', 'err')
    } finally {
      setIgnoringLegacy(false)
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

  return (
    <div className="tv3-workspace">
      <div className="tv3-ws-header">
        <div className="tv3-ws-title-col">
          <div className="tv3-ws-title-group">
            <h2 className="tv3-ws-title">
              <IconTavern size={20} />
              <span>酒馆工作台</span>
            </h2>
            <Badge tone="brand">素材库</Badge>
            {bootstrap?.version && <Badge>v{bootstrap.version}</Badge>}
          </div>
          <p className="tv3-ws-subtitle">
            素材库（各资源独立存放，仅单对话装配配置与具体对话绑定）· 快捷键：<code>/</code> 搜索 · <code>Ctrl+S</code> 保存 · <code>Alt+1~7</code> 切页
          </p>
        </div>
        <div className="tv3-ws-actions">
          <Button variant="ghost" size="sm" loading={loading} onClick={() => void refresh()}>
            <IconRefresh size={14} />
            <span>刷新</span>
          </Button>
          <Button variant="secondary" size="sm" onClick={() => tavernStore.openConversation()}>
            <IconChevron size={14} dir="left" />
            <span>返回对话</span>
          </Button>
        </div>
      </div>

      <div className="tv3-ws-tabs-row">
        <PillTabs<WorkspaceTabId>
          value={activeTab}
          onChange={(tab) => tavernStore.setWorkspaceTab(tab)}
          items={[
            {
              id: 'cards',
              label: '角色卡',
              icon: <IconCard size={14} />,
              count: bootstrap?.cards.length,
            },
            {
              id: 'worldbooks',
              label: '世界书',
              icon: <IconGlobe size={14} />,
              count: bootstrap?.worldbooks.length,
            },
            {
              id: 'presets',
              label: '写作预设',
              icon: <IconSparkles size={14} />,
              count: bootstrap?.presets.length,
            },
            {
              id: 'personas',
              label: '玩家人设',
              icon: <IconUser size={14} />,
              count: bootstrap?.personas.length,
            },
            {
              id: 'rules',
              label: '正则与设置',
              icon: <IconSliders size={14} />,
            },
            {
              id: 'inspector',
              label: '透视实验室',
              icon: <IconInspect size={14} />,
            },
            {
              id: 'guide',
              label: '使用说明',
              icon: <IconBook size={14} />,
            },
          ]}
        />
      </div>

      <div className="tv3-ws-body">
        {error && (
          <div className="tv3-ws-inner" style={{ marginBottom: 14 }}>
            <div className="tv3-banner tv3-banner-warn tv3-row-between">
              <span>加载酒馆数据失败：{error}</span>
              <Button variant="secondary" size="sm" onClick={() => void refresh()}>
                重试
              </Button>
            </div>
          </div>
        )}

        {showLegacyBanner && (
          <div className="tv3-ws-inner" style={{ marginBottom: 14 }}>
            <div className="tv3-banner tv3-banner-brand tv3-row-between">
              <span>检测到旧版 dsh-tavern / muv 数据，可一键无损导入全部角色卡、世界书、写作模块与正则。</span>
              <div className="tv3-row" style={{ flexShrink: 0 }}>
                <Button
                  variant="primary"
                  size="sm"
                  loading={migratingLegacy}
                  disabled={ignoringLegacy}
                  onClick={() => void handleMigrateLegacy()}
                >
                  立即一键迁移
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={ignoringLegacy}
                  disabled={migratingLegacy}
                  onClick={() => void handleIgnoreLegacy()}
                >
                  暂不迁移（忽略）
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={migratingLegacy || ignoringLegacy}
                  onClick={() => tavernStore.setWorkspaceTab('rules', 'integration')}
                >
                  查看详情
                </Button>
              </div>
            </div>
          </div>
        )}

        {hasLegacyResidue && (
          <div className="tv3-ws-inner" style={{ marginBottom: 14 }}>
            <div className="tv3-banner tv3-banner-warn tv3-row-between">
              <span>
                检测到旧版 v2 残留（
                {[
                  legacyDshPresetCount > 0 ? `DSH 预设声明 ${legacyDshPresetCount} 处` : '',
                  legacySkillNames.length > 0 ? `旧版 Skill：${legacySkillNames.join('、')}` : '',
                ]
                  .filter(Boolean)
                  .join('；')}
                ），卸载旧插件不会自动清除并会污染日常会话。
              </span>
              <Button
                variant="primary"
                size="sm"
                loading={cleaningLegacyPresets}
                onClick={() => void handleCleanLegacyDshPresets()}
              >
                一键备份并清理残留
              </Button>
            </div>
          </div>
        )}

        {!bootstrap && loading ? (
          <div className="tv3-ws-inner">
            <div className="tv3-card" style={{ textAlign: 'center', padding: 32 }}>
              <span className="tv3-card-sub">正在加载酒馆资源库…</span>
            </div>
          </div>
        ) : (
          <>
            {activeTab === 'cards' && <CardsTab />}
            {activeTab === 'worldbooks' && <WorldbooksTab />}
            {activeTab === 'presets' && <PromptsTab />}
            {activeTab === 'personas' && <PersonasTab />}
            {activeTab === 'rules' && <RulesAndSettingsTab />}
            {activeTab === 'inspector' && <InspectorTab />}
            {activeTab === 'guide' && <GuideTab />}
          </>
        )}
      </div>
    </div>
  )
}

/**
 * Compact Settings Page Entry (`settings.section`, id: 'tavern').
 * Shows live library stats, quick global toggles, and a 1-click jump to the full workspace.
 */
export function TavernSettingsEntry({ close }: { close?: () => void }) {
  const { bootstrap, loading, error, refresh } = useBootstrap()
  const cfg = bootstrap?.config

  const openWorkspace = (tab: WorkspaceTabId = 'cards') => {
    try {
      close?.()
    } catch {
      // ignore
    }
    tavernStore.openWorkspaceTab(tab)
  }

  const quickToggle = async (
    key: 'enableCardHtmlSandbox' | 'enableStatusFallback' | 'enableDisplayRegex' | 'injectVariablesToPrompt',
    value: boolean,
  ) => {
    try {
      await api.updateConfig({ [key]: value })
      await tavernStore.refreshAll()
      tavernStore.toast('设置已更新', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '更新失败', 'err')
    }
  }

  return (
    <div className="tv3-settings-entry">
      <div className="tv3-card">
        <div className="tv3-row-between">
          <div>
            <h3 className="tv3-card-title" style={{ fontSize: 16 }}>
              <IconTavern size={18} />
              <span>酒馆套件（All-in-One）</span>
              {bootstrap?.version && <Badge tone="brand">v{bootstrap.version}</Badge>}
            </h3>
            <p className="tv3-card-sub" style={{ marginTop: 4 }}>
              统一管理角色卡、世界书、写作预设、玩家人设、安全沙盒状态栏与实时 MUV/ERA 变量表。
            </p>
          </div>
          <Button variant="primary" onClick={() => openWorkspace('cards')}>
            <IconExternal size={14} />
            <span>打开酒馆工作台</span>
          </Button>
        </div>

        <div className="tv3-stat-grid" style={{ marginTop: 14 }}>
          <div className="tv3-stat-box">
            <span className="tv3-stat-num">{bootstrap?.cards.length ?? (loading ? '…' : 0)}</span>
            <span className="tv3-stat-label">角色卡</span>
          </div>
          <div className="tv3-stat-box">
            <span className="tv3-stat-num">{bootstrap?.worldbooks.length ?? (loading ? '…' : 0)}</span>
            <span className="tv3-stat-label">世界书</span>
          </div>
          <div className="tv3-stat-box">
            <span className="tv3-stat-num">{bootstrap?.presets.length ?? (loading ? '…' : 0)}</span>
            <span className="tv3-stat-label">写作预设</span>
          </div>
          <div className="tv3-stat-box">
            <span className="tv3-stat-num">{bootstrap?.personas.length ?? (loading ? '…' : 0)}</span>
            <span className="tv3-stat-label">玩家人设</span>
          </div>
          <div className="tv3-stat-box">
            <span className="tv3-stat-num">{bootstrap?.regexRules.length ?? (loading ? '…' : 0)}</span>
            <span className="tv3-stat-label">全局正则</span>
          </div>
        </div>
      </div>

      {cfg && (
        <div className="tv3-card">
          <h4 className="tv3-card-title" style={{ marginBottom: 8 }}>
            快捷开关
          </h4>
          <div className="tv3-toggle-row">
            <div className="tv3-toggle-text">
              <span className="tv3-toggle-title">启用角色卡 HTML 沙盒状态栏</span>
              <span className="tv3-toggle-desc">安全渲染 ST/MVU/ERA 卡内嵌状态皮肤。</span>
            </div>
            <Toggle
              checked={cfg.enableCardHtmlSandbox}
              onChange={(v) => void quickToggle('enableCardHtmlSandbox', v)}
            />
          </div>
          <div className="tv3-toggle-row">
            <div className="tv3-toggle-text">
              <span className="tv3-toggle-title">无皮肤卡自动状态栏兜底</span>
              <span className="tv3-toggle-desc">自动把纯文本状态段或变量渲染成原生折叠状态卡。</span>
            </div>
            <Toggle
              checked={cfg.enableStatusFallback}
              onChange={(v) => void quickToggle('enableStatusFallback', v)}
            />
          </div>
          <div className="tv3-toggle-row">
            <div className="tv3-toggle-text">
              <span className="tv3-toggle-title">将实时变量表注入提示词</span>
              <span className="tv3-toggle-desc">确保模型持续感知 MUV/ERA 变量树当前数值。</span>
            </div>
            <Toggle
              label="将实时变量表注入提示词"
              checked={cfg.injectVariablesToPrompt}
              onChange={(v) => void quickToggle('injectVariablesToPrompt', v)}
            />
          </div>
        </div>
      )}

      {error && (
        <div className="tv3-banner tv3-banner-warn" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <span>无法读取酒馆服务：{error}</span>
          <Button variant="secondary" size="sm" onClick={() => void refresh()}>
            重试
          </Button>
        </div>
      )}
    </div>
  )
}
