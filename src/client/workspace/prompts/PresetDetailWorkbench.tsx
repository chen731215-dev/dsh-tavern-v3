/**
 * Writing Preset Detail Workbench:
 * accordion module list, built-in preset regex toggle/import, and fullscreen focus modal.
 */

import { useState } from 'react'
import { estimateTokens } from '../../../core/prompt-builder'
import type { WritingModule, WritingPreset } from '../../../core/types'
import {
  IconCheck,
  IconChevron,
  IconExternal,
  IconPlus,
  IconSparkles,
  IconTrash,
} from '../../components/Icons'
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
} from '../../components/ui'
import { formatChars, PromptContentReader } from './PromptContentReader'

type ModFilter = 'all' | 'enabled' | 'disabled'
type ViewMode = 'read' | 'edit'

export interface PresetDetailWorkbenchProps {
  selectedPreset: WritingPreset
  draft: WritingPreset
  isDefault: boolean
  dirty: boolean
  saving: boolean
  activeModId: string | null
  viewMode: ViewMode
  onSetActiveModId: (id: string | null) => void
  onSetViewMode: (mode: ViewMode) => void
  onBack: () => void
  onSetDefault: () => void
  onDeletePreset: () => void
  onPatchDraft: (patch: Partial<WritingPreset>) => void
  onUpdateModule: (modId: string, patch: Partial<WritingModule>) => void
  onMoveModule: (modId: string, delta: -1 | 1) => void
  onAddModule: () => void
  onDeleteModule: (mod: WritingModule) => void
  onImportPresetRegex: (payload: DroppedFilePayload) => void
  onTogglePresetRegex: (ruleId: string, enabled: boolean) => void
  onCopyContent: (text: string) => void
  onSave: () => void
  onReset: () => void
}

const MODULES_PAGE_SIZE = 60

export function PresetDetailWorkbench({
  draft,
  isDefault,
  dirty,
  saving,
  activeModId,
  viewMode,
  onSetActiveModId,
  onSetViewMode,
  onBack,
  onSetDefault,
  onDeletePreset,
  onPatchDraft,
  onUpdateModule,
  onMoveModule,
  onAddModule,
  onDeleteModule,
  onImportPresetRegex,
  onTogglePresetRegex,
  onCopyContent,
  onSave,
  onReset,
}: PresetDetailWorkbenchProps) {
  const [modSearch, setModSearch] = useState('')
  const [modFilter, setModFilter] = useState<ModFilter>('all')
  const [modPage, setModPage] = useState(1)
  const [metaExpanded, setMetaExpanded] = useState(false)
  const [fullscreenOpen, setFullscreenOpen] = useState(false)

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
  const totalModPages = Math.max(1, Math.ceil(visibleModules.length / MODULES_PAGE_SIZE))
  const safeModPage = Math.min(modPage, totalModPages)
  const modPageStart = (safeModPage - 1) * MODULES_PAGE_SIZE
  const pagedModules = visibleModules.slice(modPageStart, modPageStart + MODULES_PAGE_SIZE)

  const activeMod = activeModId
    ? draft.modules.find((m) => m.id === activeModId) ?? null
    : null
  const activeOrderIdx = activeMod ? draft.modules.findIndex((m) => m.id === activeMod.id) : -1
  const activeVisIdx = activeMod ? visibleModules.findIndex((m) => m.id === activeMod.id) : -1
  const activeTokens = activeMod ? estimateTokens(activeMod.content) : 0

  const goSiblingMod = (step: -1 | 1) => {
    if (visibleModules.length <= 1 || activeVisIdx < 0) return
    const next = visibleModules[(activeVisIdx + step + visibleModules.length) % visibleModules.length]
    if (next) onSetActiveModId(next.id)
  }

  return (
    <div className="tv3-ws-inner">
      <div className="tv3-toolbar">
        <div className="tv3-row">
          <Button variant="ghost" size="sm" onClick={onBack}>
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
          <Button variant="ghost" size="sm" onClick={() => setMetaExpanded((v) => !v)}>
            <span>{metaExpanded ? '收起预设简介' : '编辑名称与说明'}</span>
            <IconChevron size={13} dir={metaExpanded ? 'down' : 'right'} />
          </Button>
          {!isDefault && (
            <Button variant="secondary" size="sm" onClick={onSetDefault}>
              <IconCheck size={14} />
              <span>设为默认</span>
            </Button>
          )}
          <Button variant="danger" size="sm" onClick={onDeletePreset}>
            <IconTrash size={14} />
            <span>删除</span>
          </Button>
        </div>
      </div>

      {metaExpanded ? (
        <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Field label="写作预设名称">
            <input
              className="tv3-input"
              value={draft.name}
              onChange={(e) => onPatchDraft({ name: e.target.value })}
            />
          </Field>
          <Field label="预设说明 / 作者备注">
            <textarea
              className="tv3-textarea"
              rows={3}
              placeholder="记录这套写作预设的文风特点、适用题材或使用注意事项…"
              value={draft.description ?? ''}
              onChange={(e) => onPatchDraft({ description: e.target.value })}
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

      <div className="tv3-toolbar" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div className="tv3-search-wrap" style={{ flex: '1 1 200px' }}>
          <input
            className="tv3-input"
            placeholder={`搜索 ${draft.modules.length} 条模块名或正文…`}
            value={modSearch}
            onChange={(e) => {
              setModSearch(e.target.value)
              setModPage(1)
            }}
          />
        </div>
        <PillTabs<ModFilter>
          size="sm"
          value={modFilter}
          onChange={(next) => {
            setModFilter(next)
            setModPage(1)
          }}
          items={[
            { id: 'all', label: '全部', count: draft.modules.length },
            { id: 'enabled', label: '启用', count: enabledMods.length },
            { id: 'disabled', label: '停用', count: draft.modules.length - enabledMods.length },
          ]}
        />
        <Button variant="primary" size="sm" onClick={onAddModule}>
          <IconPlus size={14} />
          <span>新增模块</span>
        </Button>
      </div>

      <div className="tv3-list">
        {draft.modules.length === 0 ? (
          <EmptyState
            icon={<IconSparkles size={26} />}
            title="暂无提示词模块"
            description="点击上方「新增模块」新建模块，或导入 SillyTavern Chat Completion 预设。"
            action={
              <Button variant="primary" size="sm" onClick={onAddModule}>
                <IconPlus size={14} />
                <span>新增模块</span>
              </Button>
            }
          />
        ) : visibleModules.length === 0 ? (
          <EmptyState
            icon={<IconSparkles size={26} />}
            title="未找到匹配的提示词模块"
            description="尝试清空搜索关键词或切换筛选状态。"
          />
        ) : (
          <>
            {totalModPages > 1 && (
              <div className="tv3-row-between" style={{ padding: '4px 2px', fontSize: 12 }}>
                <span className="tv3-field-hint" style={{ margin: 0 }}>
                  显示第 {modPageStart + 1}–{Math.min(modPageStart + MODULES_PAGE_SIZE, visibleModules.length)} 条，共 {visibleModules.length} 条（第 {safeModPage} / {totalModPages} 页）
                </span>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safeModPage <= 1}
                    onClick={() => setModPage((p) => Math.max(1, p - 1))}
                  >
                    上一页
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safeModPage >= totalModPages}
                    onClick={() => setModPage((p) => Math.min(totalModPages, p + 1))}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            )}
            {pagedModules.map((mod) => {
            const orderIdx = draft.modules.findIndex((m) => m.id === mod.id)
            const expanded = activeModId === mod.id
            const excerpt = mod.content.replace(/\s+/g, ' ').trim()
            const modTokens = estimateTokens(mod.content)
            return (
              <div
                key={mod.id}
                className="tv3-collapsible"
                style={!mod.enabled && !expanded ? { opacity: 0.68 } : undefined}
              >
                <div
                  className="tv3-list-row tv3-list-row-click"
                  style={{ border: 'none', borderRadius: 0 }}
                  onClick={() => onSetActiveModId(expanded ? null : mod.id)}
                >
                  <div className="tv3-list-main">
                    <div className="tv3-list-title">
                      <IconChevron size={14} dir={expanded ? 'down' : 'right'} />
                      <Badge tone="neutral">#{String(orderIdx + 1).padStart(2, '0')}</Badge>
                      <span>{mod.name || '未命名模块'}</span>
                      <Badge tone={mod.role === 'system' ? 'neutral' : 'brand'}>{mod.role}</Badge>
                      <Badge tone="neutral">{formatChars(mod.content.length)}</Badge>
                    </div>
                    <div className="tv3-list-sub">
                      {excerpt ? excerpt.slice(0, 80) : '（空模块）'}
                    </div>
                  </div>
                  <div className="tv3-row" onClick={(e) => e.stopPropagation()}>
                    <Toggle
                      checked={mod.enabled}
                      label={`启用模块 ${mod.name}`}
                      onChange={(enabled) => onUpdateModule(mod.id, { enabled })}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      aria-label="删除模块"
                      onClick={() => onDeleteModule(mod)}
                    >
                      <IconTrash size={14} />
                    </Button>
                  </div>
                </div>

                {expanded && (
                  <div className="tv3-collapsible-body">
                    <div className="tv3-grid-2">
                      <Field label="模块名称">
                        <input
                          className="tv3-input"
                          placeholder="模块名称"
                          value={mod.name}
                          onChange={(e) => onUpdateModule(mod.id, { name: e.target.value })}
                        />
                      </Field>
                      <Field label="角色与顺序">
                        <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <select
                            className="tv3-select"
                            aria-label="提示词角色"
                            style={{ flex: '1 1 110px', minWidth: 100 }}
                            value={mod.role}
                            onChange={(e) =>
                              onUpdateModule(mod.id, {
                                role: e.target.value as WritingModule['role'],
                              })
                            }
                          >
                            <option value="system">system</option>
                            <option value="user">user</option>
                            <option value="assistant">assistant</option>
                          </select>
                          <Button
                            variant="secondary"
                            size="sm"
                            iconOnly
                            disabled={orderIdx <= 0}
                            title="上移注入顺序"
                            aria-label="上移模块"
                            onClick={() => onMoveModule(mod.id, -1)}
                          >
                            <IconChevron size={14} dir="up" />
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            iconOnly
                            disabled={orderIdx < 0 || orderIdx >= draft.modules.length - 1}
                            title="下移注入顺序"
                            aria-label="下移模块"
                            onClick={() => onMoveModule(mod.id, 1)}
                          >
                            <IconChevron size={14} dir="down" />
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => onCopyContent(mod.content)}>
                            复制
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => setFullscreenOpen(true)}>
                            <IconExternal size={13} />
                            <span>大屏</span>
                          </Button>
                        </div>
                      </Field>
                    </div>

                    <div className="tv3-row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <PillTabs<ViewMode>
                        size="sm"
                        value={viewMode}
                        onChange={onSetViewMode}
                        items={[
                          { id: 'read', label: '舒适阅读' },
                          { id: 'edit', label: '编辑正文' },
                        ]}
                      />
                      <span className="tv3-field-hint">
                        第 {orderIdx + 1} / {draft.modules.length} 项 · {mod.content.length} 字（约 {modTokens} tokens）
                      </span>
                    </div>

                    {viewMode === 'read' ? (
                      <div className="tv3-mod-inline-reader" onDoubleClick={() => onSetViewMode('edit')}>
                        <PromptContentReader content={mod.content} />
                      </div>
                    ) : (
                      <textarea
                        className="tv3-textarea"
                        rows={10}
                        placeholder="输入此提示词模块的写作要求、格式规范或文风引导…"
                        value={mod.content}
                        onChange={(e) => onUpdateModule(mod.id, { content: e.target.value })}
                      />
                    )}
                  </div>
                )}
              </div>
            )
          })}
            {totalModPages > 1 && (
              <div className="tv3-row-between" style={{ padding: '6px 2px', fontSize: 12 }}>
                <span className="tv3-field-hint" style={{ margin: 0 }}>
                  第 {safeModPage} / {totalModPages} 页 · 共 {visibleModules.length} 条模块
                </span>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safeModPage <= 1}
                    onClick={() => setModPage((p) => Math.max(1, p - 1))}
                  >
                    上一页
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={safeModPage >= totalModPages}
                    onClick={() => setModPage((p) => Math.min(totalModPages, p + 1))}
                  >
                    下一页
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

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
            onFile={onImportPresetRegex}
          />
        </div>
        {(draft.regexScripts?.length ?? 0) === 0 ? (
          <div className="tv3-field-hint">
            当前写作预设暂未附带内置正则。若原始 ST 预设包含 <code>extensions.regex_scripts</code>，可点击右侧重新导入正则（不会覆盖已编辑模块）。
          </div>
        ) : (
          <div className="tv3-list">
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
                  onChange={(enabled) => onTogglePresetRegex(rule.id, enabled)}
                />
              </div>
            ))}
          </div>
        )}
      </CollapsibleCard>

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
                onChange={onSetViewMode}
                items={[
                  { id: 'read', label: '舒适阅读' },
                  { id: 'edit', label: '编辑正文' },
                ]}
              />
              <Button variant="ghost" size="sm" onClick={() => onCopyContent(activeMod.content)}>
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
              onDoubleClick={() => onSetViewMode('edit')}
            >
              <PromptContentReader content={activeMod.content} />
            </div>
          ) : (
            <textarea
              className="tv3-mod-editor tv3-scroll"
              style={{ minHeight: '100%' }}
              value={activeMod.content}
              onChange={(e) => onUpdateModule(activeMod.id, { content: e.target.value })}
            />
          )}
        </Modal>
      )}

      <DirtyBar dirty={dirty} saving={saving} onSave={onSave} onReset={onReset} />
    </div>
  )
}
