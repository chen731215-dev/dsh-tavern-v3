/**
 * Right Sidebar Inspector Tab (`sidebar.right.pane.tab`, key: 'dsh-tavern/inspector').
 *
 * Unifies runtime variables, turn diffs, snapshot time-travel & checkpoint rollback,
 * greetings, session memory summaries/compaction, and portable session archive diagnostics.
 * Sub-components live in `VariableTreeEditor.tsx` and `SidebarMemoryPanel.tsx`.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { resolveInteractiveGreeting } from '../../core/regex-engine'
import { openHudFloat } from '../renderer/sandbox-hud'
import type { AuthorNotePosition, AuthorNoteRole, VariableDiff } from '../../core/types'
import { deepClone, parsePathSegments, setAtPath } from '../../core/var-engine'
import { api } from '../api'
import {
  IconDownload,
  IconExternal,
  IconInspect,
  IconRefresh,
  IconSparkles,
  IconTable,
  IconTavern,
  IconUpload,
} from '../components/Icons'
import { Badge, Button, DirtyBar, EmptyState, Field, PillTabs } from '../components/ui'
import {
  clientExtensionRuntime,
  useClientExtensionsSnapshot,
  type ClientSidebarSectionDef,
} from '../extension-bridge'
import { stCompatRuntime, useStCompatSnapshot } from '../st-compat-runtime'
import { pushVarsToSessionHuds } from '../renderer/sandbox-hud'
import { tavernStore, useBootstrap, useSessionDetail } from '../store'
import { SidebarAuthorNotePanel } from './SidebarAuthorNotePanel'
import { SidebarGalleryPanel } from './SidebarGalleryPanel'
import { SidebarMemoryPanel } from './SidebarMemoryPanel'
import { SidebarPresetModulesPanel } from './SidebarPresetModulesPanel'
import { formatShortVal, VariableTreeNode } from './VariableTreeEditor'

export interface RightSidebarTabProps {
  sessionId?: string
  useTabInfo?: () => unknown
}

type InspectorTabId = 'vars' | 'note' | 'memory' | 'gallery' | 'diag'

function ExtensionSidebarSectionCard({
  section,
  sessionId,
  detail,
}: {
  section: ClientSidebarSectionDef
  sessionId: string
  detail: NonNullable<ReturnType<typeof useSessionDetail>['detail']>
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    el.innerHTML = ''
    let dispose: (() => void) | void
    try {
      dispose = section.render(el, { sessionId, detail })
    } catch (err) {
      el.textContent = `扩展面板渲染失败：${err instanceof Error ? err.message : String(err)}`
    }
    return () => {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        // ignore
      }
      el.innerHTML = ''
    }
  }, [section, sessionId, detail])

  return (
    <div className="tv3-card" style={{ padding: 10 }}>
      <div className="tv3-section-label" style={{ marginTop: 0, marginBottom: 6 }}>
        {section.title}
      </div>
      <div ref={hostRef} />
    </div>
  )
}

export function RightSidebarTab({ sessionId }: RightSidebarTabProps) {
  const { bootstrap } = useBootstrap()
  const { detail, loading, error, refresh } = useSessionDetail(sessionId)
  const extSnap = useClientExtensionsSnapshot()
  const stSnap = useStCompatSnapshot()

  const [tab, setTab] = useState<InspectorTabId>('vars')
  const [enabling, setEnabling] = useState(false)

  // Variables state
  const [varQuery, setVarQuery] = useState('')
  const [snapshotId, setSnapshotId] = useState<string>('live')
  const [varDraft, setVarDraft] = useState<Record<string, unknown>>({})
  const [varDirty, setVarDirty] = useState(false)
  const [varSaving, setVarSaving] = useState(false)

  // Memory, rollback, archive & greeting state
  const [newMem, setNewMem] = useState('')
  const [summarizing, setSummarizing] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [rollingBack, setRollingBack] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [savingNote, setSavingNote] = useState(false)
  const [savingModules, setSavingModules] = useState(false)
  const [greetingIdx, setGreetingIdx] = useState(0)
  const archiveFileRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (detail?.variables?.state) {
      setVarDraft(deepClone(detail.variables.state))
      setVarDirty(false)
    }
  }, [detail?.sessionId, detail?.variables?.revision])

  useEffect(() => {
    if (detail) {
      setGreetingIdx(detail.binding.greetingIndex ?? detail.defaultGreetingIndex ?? 0)
    }
  }, [detail?.sessionId, detail?.binding.greetingIndex, detail?.defaultGreetingIndex])

  const snapshots = detail?.variables?.snapshots ?? []
  const viewingSnapshot = useMemo(
    () => (snapshotId === 'live' ? null : snapshots.find((s) => s.id === snapshotId) ?? null),
    [snapshotId, snapshots],
  )

  const displayedVars = viewingSnapshot ? viewingSnapshot.state : varDraft
  const displayedDiffs: VariableDiff[] = viewingSnapshot
    ? viewingSnapshot.diffs
    : detail?.variables?.lastDiffs ?? []

  const greetings = detail?.greetings ?? []
  const safeGIdx = greetings.length > 0 ? ((greetingIdx % greetings.length) + greetings.length) % greetings.length : 0
  const currentGreetingRaw = greetings[safeGIdx] ?? ''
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

  if (!sessionId) {
    return (
      <div className="tv3-sidebar" style={{ padding: 16 }}>
        <EmptyState
          icon={<IconTavern size={26} />}
          title="未选择会话"
          description="进入任意对话会话后，可在此实时查看与编辑本会话的酒馆状态与变量表。"
        />
      </div>
    )
  }

  const handleEnableSession = async () => {
    setEnabling(true)
    try {
      const updated = await api.updateSessionBinding(sessionId, {
        enabled: true,
        cardId: bootstrap?.config.defaultCardId ?? bootstrap?.cards[0]?.id ?? null,
        writingPresetId: bootstrap?.config.defaultWritingPresetId ?? null,
        personaId: bootstrap?.config.defaultPersonaId ?? null,
      })
      tavernStore.setSessionDetail(updated)
      tavernStore.toast('已在本会话启用酒馆模式', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '启用失败', 'err')
    } finally {
      setEnabling(false)
    }
  }

  if (!detail && loading) {
    return (
      <div className="tv3-sidebar" style={{ padding: 16 }}>
        <EmptyState icon={<IconTavern size={26} />} title="正在加载酒馆状态…" />
      </div>
    )
  }

  if (!detail && error) {
    return (
      <div className="tv3-sidebar" style={{ padding: 16 }}>
        <EmptyState
          icon={<IconTavern size={26} />}
          title="读取会话状态失败"
          description={error}
          action={
            <Button variant="secondary" size="sm" onClick={() => void refresh()}>
              重试
            </Button>
          }
        />
      </div>
    )
  }

  if (!detail?.binding.enabled) {
    return (
      <div className="tv3-sidebar" style={{ padding: 16 }}>
        <EmptyState
          icon={<IconTavern size={28} />}
          title="本会话尚未启用酒馆"
          description="启用后将自动跟踪本会话的 MUV/ERA 变量表、开场白、记忆总结与状态栏渲染。"
          action={
            <div className="tv3-row" style={{ justifyContent: 'center' }}>
              <Button variant="primary" size="sm" loading={enabling} onClick={() => void handleEnableSession()}>
                快捷启用
              </Button>
              <Button variant="secondary" size="sm" onClick={() => tavernStore.openBindingModal(sessionId)}>
                选择角色并配置
              </Button>
            </div>
          }
        />
      </div>
    )
  }

  const handleLeafChange = (path: string, nextVal: unknown) => {
    setVarDraft((prev) => {
      const cloned = deepClone(prev)
      setAtPath(cloned, parsePathSegments(path), nextVal)
      return cloned
    })
    setVarDirty(true)
  }

  const handleSaveVars = async () => {
    setVarSaving(true)
    try {
      const res = await api.editSessionVariables(sessionId, {
        mode: 'replace',
        state: varDraft,
        source: 'manual',
      })
      await refresh()
      pushVarsToSessionHuds(sessionId, res.variables.state)
      setVarDirty(false)
      tavernStore.toast('变量表已保存并同步到状态栏', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存变量失败', 'err')
    } finally {
      setVarSaving(false)
    }
  }

  const handleGenerateBlock = async () => {
    try {
      const res = await api.editSessionVariables(sessionId, { mode: 'generate', state: varDraft })
      const block = res.generatedBlock || ''
      if (!block) {
        tavernStore.toast('当前没有可生成的变量内容', 'info')
        return
      }
      const inserted = tavernStore.deliverTextToComposer(block, sessionId)
      if (!inserted && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(block)
        tavernStore.toast('已复制 <UpdateVariable> 块到剪贴板', 'ok')
      } else {
        tavernStore.toast('已将 <UpdateVariable> 块填入输入框', 'ok')
      }
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '生成块失败', 'err')
    }
  }

  const handleResetVars = async () => {
    if (!window.confirm('确定将当前会话变量重置为角色卡初值？')) return
    try {
      const res = await api.editSessionVariables(sessionId, { mode: 'reset' })
      await refresh()
      pushVarsToSessionHuds(sessionId, res.variables.state)
      setSnapshotId('live')
      tavernStore.toast('已重置为角色卡初值', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '重置失败', 'err')
    }
  }

  const handleRollbackSnapshot = async (targetId: string, floor: number) => {
    if (!window.confirm(`确定将当前会话变量回滚至「第 ${floor} 轮」检查点？（保留历史快照，可随时再次撤销）`)) {
      return
    }
    setRollingBack(true)
    try {
      const res = await api.editSessionVariables(sessionId, { mode: 'rollback', snapshotId: targetId })
      await refresh()
      pushVarsToSessionHuds(sessionId, res.variables.state)
      setSnapshotId('live')
      tavernStore.toast(`已回滚变量至第 ${floor} 轮检查点`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '变量回滚失败', 'err')
    } finally {
      setRollingBack(false)
    }
  }

  const handleCompactMemory = async () => {
    if (!window.confirm('将较早的历史记忆合并压缩为 1 条总览（保留最新 2 条不动）？')) return
    setCompacting(true)
    try {
      const res = await api.compactMemory(sessionId, { keepLatest: 2 })
      await refresh()
      tavernStore.toast(`已将 ${res.compactedCount} 条旧记忆合并为 1 条总览`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '合并旧记忆失败', 'err')
    } finally {
      setCompacting(false)
    }
  }

  const handleExportArchive = async () => {
    setArchiving(true)
    try {
      const archive = await api.exportSessionArchive(sessionId)
      const blob = new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `tavern-session-${sessionId.slice(0, 12)}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      tavernStore.toast('已导出本会话存档（绑定 + 变量 + 记忆）', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导出会话存档失败', 'err')
    } finally {
      setArchiving(false)
    }
  }

  const handleImportArchive = async (file: File) => {
    setArchiving(true)
    try {
      const parsed: unknown = JSON.parse(await file.text())
      const res = await api.importSessionArchive(sessionId, { archive: parsed })
      tavernStore.setSessionDetail(res.detail)
      pushVarsToSessionHuds(sessionId, res.detail.variables.state)
      tavernStore.toast(
        res.warnings.length > 0
          ? `存档已恢复（提示：${res.warnings.join('；')}）`
          : '会话存档已完整恢复',
        res.warnings.length > 0 ? 'info' : 'ok',
      )
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导入会话存档失败', 'err')
    } finally {
      setArchiving(false)
    }
  }

  const handleAddMemory = async () => {
    const content = newMem.trim()
    if (!content) return
    try {
      await api.addMemory(sessionId, content)
      setNewMem('')
      await refresh()
      tavernStore.toast('已添加剧情记忆', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '添加记忆失败', 'err')
    }
  }

  const handleDeleteMemory = async (itemId: string) => {
    if (!window.confirm('确定删除这条剧情记忆？删除后不可恢复。')) return
    try {
      await api.deleteMemory(sessionId, itemId)
      await refresh()
      tavernStore.toast('已删除剧情记忆', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除记忆失败', 'err')
    }
  }

  const handleSummarize = async () => {
    setSummarizing(true)
    try {
      await api.summarizeMemory(sessionId)
      await refresh()
      tavernStore.toast('AI 剧情记忆总结已生成', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : 'AI 总结失败', 'err')
    } finally {
      setSummarizing(false)
    }
  }

  const handleSaveAuthorNote = async (patch: {
    authorNote: string
    authorNoteEnabled: boolean
    authorNotePosition: AuthorNotePosition
    authorNoteDepth: number
    authorNoteRole: AuthorNoteRole
  }) => {
    setSavingNote(true)
    try {
      const updated = await api.updateSessionBinding(sessionId, patch)
      tavernStore.setSessionDetail(updated)
      tavernStore.toast('作者注释与注入设置已保存', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存作者注释失败', 'err')
    } finally {
      setSavingNote(false)
    }
  }

  const handleSavePresetModules = async (nextDisabledIds: string[]) => {
    setSavingModules(true)
    try {
      const updated = await api.updateSessionBinding(sessionId, {
        disabledWritingModuleIds: Array.from(new Set(nextDisabledIds)),
      })
      tavernStore.setSessionDetail(updated)
      tavernStore.toast('本会话预设条目已更新', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '更新预设条目失败', 'err')
    } finally {
      setSavingModules(false)
    }
  }

  const handleSelectGreetingIndex = async (nextIndex: number) => {
    setGreetingIdx(nextIndex)
    try {
      const updated = await api.updateSessionBinding(sessionId, { greetingIndex: nextIndex })
      tavernStore.setSessionDetail(updated)
    } catch {
      // keep local selection even if persistence fails transiently
    }
  }

  const handleOpenInteractiveGreeting = async () => {
    if (!interactiveGreeting) return
    try {
      await api.prepareGreeting(sessionId, { index: safeGIdx, replace: false }).catch(() => null)
      const latestDetail = (await tavernStore.loadSession(sessionId, true).catch(() => null)) || detail
      let closeModal: (() => void) | null = null
      closeModal = openHudFloat(
        `${detail.card?.name || '角色'} · ${interactiveGreeting.title}`,
        interactiveGreeting.html,
        {
          sessionId,
          charName: detail.card?.name || '角色',
          userName: detail.persona?.name || '用户',
          initialVars: latestDetail?.variables?.state ?? detail.variables?.state ?? null,
          messageText: currentGreetingRaw,
          modal: true,
          subtitle: '填写开局设定并点击确认后，将自动填入下方输入框',
          onDelivered: () => {
            closeModal?.()
          },
        },
      )
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '打开交互主页失败', 'err')
    }
  }

  const handleInsertGreeting = async () => {
    try {
      const res = await api.prepareGreeting(sessionId, { index: safeGIdx, replace: false })
      const ok = tavernStore.deliverTextToComposer(res.text, sessionId)
      tavernStore.toast(ok ? `已填入第 ${safeGIdx + 1} 段开场白` : '填入失败', ok ? 'ok' : 'err')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '获取开场白失败', 'err')
    }
  }

  const stats = detail.promptPreview.stats

  return (
    <div className="tv3-sidebar">
      <div className="tv3-sidebar-head">
        <div className="tv3-row-between">
          <div className="tv3-row" style={{ minWidth: 0 }}>
            <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {detail.card?.name || '酒馆会话'}
            </strong>
            <Badge tone="success">实时状态</Badge>
          </div>
          <Button variant="ghost" size="sm" iconOnly loading={loading} title="刷新" onClick={() => void refresh()}>
            <IconRefresh size={14} />
          </Button>
        </div>

        <PillTabs<InspectorTabId>
          size="sm"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'vars', label: '变量', icon: <IconTable size={13} /> },
            {
              id: 'note',
              label: '调校',
              icon: <IconSparkles size={13} />,
              count:
                (detail.binding.authorNoteEnabled !== false && detail.binding.authorNote.trim()
                  ? 1
                  : 0) + (detail.binding.disabledWritingModuleIds?.length ? 1 : 0) || undefined,
            },
            { id: 'memory', label: '记忆', count: detail.memory.items.length },
            { id: 'gallery', label: '插画/视频' },
            { id: 'diag', label: '诊断' },
          ]}
        />
      </div>

      <div className="tv3-sidebar-body">
        {tab === 'vars' && (
          <>
            <div className="tv3-row">
              <input
                className="tv3-input"
                style={{ flex: 1, minWidth: 110 }}
                placeholder="筛选变量路径或值…"
                value={varQuery}
                onChange={(e) => setVarQuery(e.target.value)}
              />
              <select
                className="tv3-select"
                style={{ width: 'auto', maxWidth: 150 }}
                value={snapshotId}
                onChange={(e) => setSnapshotId(e.target.value)}
              >
                <option value="live">当前实时 (r{detail.variables.revision})</option>
                {snapshots
                  .slice()
                  .reverse()
                  .map((snap) => (
                    <option key={snap.id} value={snap.id}>
                      第 {snap.floor} 轮 · {snap.source}
                    </option>
                  ))}
              </select>
            </div>

            {displayedDiffs.length > 0 && (
              <div className="tv3-diff-box">
                <div className="tv3-row-between">
                  <span style={{ fontSize: 11.5, fontWeight: 650 }}>
                    {viewingSnapshot ? `第 ${viewingSnapshot.floor} 轮变化` : '本轮变量变化'}
                  </span>
                  <Badge tone="brand">{displayedDiffs.length} 项</Badge>
                </div>
                {displayedDiffs.slice(0, 12).map((d, i) => (
                  <div key={`${d.path}-${i}`} className="tv3-diff-item">
                    <Badge tone={d.op === 'add' ? 'success' : d.op === 'remove' ? 'danger' : 'warn'}>
                      {d.op === 'add' ? '新增' : d.op === 'remove' ? '移除' : '变更'}
                    </Badge>
                    <span className="tv3-diff-path">{d.path}</span>
                    {d.op !== 'add' && <span className="tv3-diff-before">{formatShortVal(d.before)}</span>}
                    {d.op === 'replace' && <span>→</span>}
                    {d.op !== 'remove' && <span className="tv3-diff-after">{formatShortVal(d.after)}</span>}
                  </div>
                ))}
              </div>
            )}

            {Object.keys(displayedVars).length === 0 ? (
              <EmptyState
                icon={<IconTable size={24} />}
                title="暂无变量数据"
                description="当角色卡包含 <initvar> 或回复中包含 MVU/ERA/JSONPatch 指令时，变量将自动同步至此。"
              />
            ) : (
              <VariableTreeNode
                obj={displayedVars}
                prefix=""
                query={varQuery.trim().toLowerCase()}
                readOnly={viewingSnapshot !== null}
                onChangeLeaf={handleLeafChange}
              />
            )}

            {viewingSnapshot !== null && (
              <div className="tv3-banner tv3-banner-brand tv3-row-between" style={{ marginTop: 4 }}>
                <span style={{ fontSize: 12 }}>
                  正在预览第 {viewingSnapshot.floor} 轮快照（{viewingSnapshot.source}）
                </span>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={rollingBack}
                    onClick={() => void handleRollbackSnapshot(viewingSnapshot.id, viewingSnapshot.floor)}
                  >
                    回滚至此检查点
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setSnapshotId('live')}>
                    返回实时
                  </Button>
                </div>
              </div>
            )}

            {viewingSnapshot === null && (
              <>
                <div className="tv3-row" style={{ paddingTop: 4 }}>
                  <Button variant="secondary" size="sm" onClick={() => void handleGenerateBlock()}>
                    生成 &lt;UpdateVariable&gt; 块
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => void handleResetVars()}>
                    重置初值
                  </Button>
                </div>
                <DirtyBar
                  dirty={varDirty}
                  saving={varSaving}
                  onSave={() => void handleSaveVars()}
                  onReset={() => {
                    if (detail?.variables?.state) {
                      setVarDraft(deepClone(detail.variables.state))
                    }
                    setVarDirty(false)
                  }}
                />
              </>
            )}
          </>
        )}

        {tab === 'note' && (
          <>
            <SidebarAuthorNotePanel
              binding={detail.binding}
              experimentalRequestRewrite={bootstrap?.config.experimentalRequestRewrite === true}
              saving={savingNote}
              onSave={handleSaveAuthorNote}
            />
            <SidebarPresetModulesPanel
              preset={
                detail.binding.writingPresetId
                  ? (bootstrap?.presets ?? []).find((p) => p.id === detail.binding.writingPresetId) ??
                    detail.writingPreset
                  : null
              }
              disabledModuleIds={detail.binding.disabledWritingModuleIds ?? []}
              saving={savingModules}
              onChangeDisabledIds={handleSavePresetModules}
            />
          </>
        )}

        {tab === 'memory' && (
          <SidebarMemoryPanel
            greetings={greetings}
            safeGreetingIndex={safeGIdx}
            hasInteractiveGreeting={Boolean(interactiveGreeting)}
            onOpenInteractiveGreeting={() => void handleOpenInteractiveGreeting()}
            onChangeGreetingIndex={(idx) => void handleSelectGreetingIndex(idx)}
            onInsertGreeting={() => void handleInsertGreeting()}
            memoryItems={detail.memory.items}
            newMem={newMem}
            onChangeNewMem={setNewMem}
            onAddMemory={() => void handleAddMemory()}
            onDeleteMemory={(id) => void handleDeleteMemory(id)}
            summarizing={summarizing}
            compacting={compacting}
            onSummarize={() => void handleSummarize()}
            onCompactMemory={() => void handleCompactMemory()}
          />
        )}

        {tab === 'gallery' && (
          <SidebarGalleryPanel
            sessionId={sessionId}
            cardName={detail.card?.name}
            cardAppearance={detail.card?.appearancePrompt}
            comfy={bootstrap?.config.comfyui}
          />
        )}

        {tab === 'diag' && (
          <>
            <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="tv3-row-between" style={{ marginBottom: 4 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>本会话装配</span>
                <Button variant="secondary" size="sm" onClick={() => tavernStore.openBindingModal(sessionId)}>
                  更改绑定
                </Button>
              </div>
              <div className="tv3-meter-row">
                <span>角色卡</span>
                <span className="tv3-meter-val">{detail.card?.name || '未绑定'}</span>
              </div>
              <div className="tv3-meter-row">
                <span>写作预设</span>
                <span className="tv3-meter-val">{detail.writingPreset?.name || '未绑定'}</span>
              </div>
              <div className="tv3-meter-row">
                <span>玩家人设</span>
                <span className="tv3-meter-val">{detail.persona?.name || '默认用户'}</span>
              </div>
              <div className="tv3-meter-row">
                <span>生效世界书</span>
                <span className="tv3-meter-val">{detail.worldbooks.length} 本</span>
              </div>
              <div className="tv3-meter-row">
                <span>生效正则脚本</span>
                <span className="tv3-meter-val">{detail.activeRegexRules.length} 条</span>
              </div>
            </div>

            <div className="tv3-card" style={{ padding: 12 }}>
              <div className="tv3-row-between" style={{ marginBottom: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>系统提示词预算</span>
                <Badge tone="brand">约 {stats.estimatedTokens} tokens</Badge>
              </div>
              <div className="tv3-meter-rows">
                <div className="tv3-meter-row">
                  <span>角色设定</span>
                  <span className="tv3-meter-val">{stats.card} 字</span>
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
                  <span>变量 + 记忆</span>
                  <span className="tv3-meter-val">{stats.variables + stats.memory} 字</span>
                </div>
                {stats.authorNote > 0 && (
                  <div className="tv3-meter-row">
                    <span>作者注释</span>
                    <span className="tv3-meter-val">{stats.authorNote} 字</span>
                  </div>
                )}
                <div className="tv3-meter-row">
                  <span>总计</span>
                  <span className="tv3-meter-val">{stats.totalChars} 字</span>
                </div>
              </div>
            </div>

            <Field label="快速导航与跨端会话存档">
              <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <Button variant="secondary" size="sm" onClick={() => tavernStore.openWorkspaceTab('inspector')}>
                  <IconInspect size={13} />
                  <span>请求透视台</span>
                </Button>
                <Button variant="secondary" size="sm" onClick={() => tavernStore.openWorkspaceTab('cards')}>
                  <IconExternal size={13} />
                  <span>打开工作台</span>
                </Button>
                <Button variant="ghost" size="sm" loading={archiving} onClick={() => void handleExportArchive()}>
                  <IconDownload size={13} />
                  <span>导出存档</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  loading={archiving}
                  onClick={() => archiveFileRef.current?.click()}
                >
                  <IconUpload size={13} />
                  <span>导入存档</span>
                </Button>
                <input
                  ref={archiveFileRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) void handleImportArchive(file)
                  }}
                />
              </div>
            </Field>
          </>
        )}

        {(stSnap.stExtensions.some((e) => e.enabled) || stSnap.scriptButtons.length > 0) && (
          <div className="tv3-card" style={{ marginTop: 10 }}>
            <div className="tv3-card-head">
              <span className="tv3-card-title">ST 扩展与脚本快捷栏</span>
              <Button variant="secondary" size="sm" onClick={() => stCompatRuntime.openDrawer()}>
                打开扩展面板
              </Button>
            </div>
            {stSnap.scriptButtons.length > 0 && (
              <div className="tv3-card-body" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {stSnap.scriptButtons.map((btn) => (
                  <Button
                    key={`${btn.scriptId}:${btn.name}`}
                    variant="secondary"
                    size="sm"
                    title={`脚本：${btn.scriptName}`}
                    onClick={() => stCompatRuntime.triggerScriptButton(btn.scriptId, btn.name)}
                  >
                    {btn.name}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}

        {extSnap.sidebarSections.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
            {clientExtensionRuntime.getOrderedSidebarSections().map((sec) => (
              <ExtensionSidebarSectionCard
                key={sec.id}
                section={sec}
                sessionId={sessionId}
                detail={detail}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
