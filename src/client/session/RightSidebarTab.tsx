/**
 * Right Sidebar Inspector Tab (`sidebar.right.pane.tab`, key: 'dsh-tavern/inspector').
 *
 * Unifies `dsh-muv-table` + `dsh-muv-engine` runtime variables, turn diffs,
 * snapshot time-travel, greetings, session memory summaries, and prompt diagnostics.
 */

import { useEffect, useMemo, useState } from 'react'
import type { VariableDiff } from '../../core/types'
import { stripGreetingEnvelopes } from '../../core/macro-engine'
import { deepClone, setAtPath, parsePathSegments } from '../../core/var-engine'
import { api } from '../api'
import {
  IconChevron,
  IconExternal,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconSparkles,
  IconTable,
  IconTavern,
  IconTrash,
} from '../components/Icons'
import { Badge, Button, DirtyBar, EmptyState, Field, PillTabs, Toggle } from '../components/ui'
import { pushVarsToSessionHuds } from '../renderer/sandbox-hud'
import { tavernStore, useBootstrap, useSessionDetail } from '../store'

export interface RightSidebarTabProps {
  sessionId?: string
  useTabInfo?: () => unknown
}

type InspectorTabId = 'vars' | 'memory' | 'diag'

function formatShortVal(val: unknown): string {
  if (val === undefined) return '∅'
  if (val === null) return 'null'
  if (typeof val === 'string') return val.length > 48 ? `${val.slice(0, 48)}…` : val
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  try {
    const s = JSON.stringify(val)
    return s.length > 56 ? `${s.slice(0, 56)}…` : s
  } catch {
    return String(val)
  }
}

function VariableTreeNode({
  obj,
  prefix,
  query,
  readOnly,
  onChangeLeaf,
}: {
  obj: Record<string, unknown>
  prefix: string
  query: string
  readOnly: boolean
  onChangeLeaf: (path: string, nextVal: unknown) => void
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const entries = Object.entries(obj).filter(([k]) => !k.startsWith('$'))

  if (entries.length === 0) {
    return <div className="tv3-field-hint">（空对象）</div>
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {entries.map(([key, val]) => {
        const path = prefix ? `${prefix}.${key}` : key
        const isPlain = val !== null && typeof val === 'object' && !Array.isArray(val)

        if (isPlain) {
          const childObj = val as Record<string, unknown>
          if (query) {
            const matchSelf = path.toLowerCase().includes(query)
            const matchChild = JSON.stringify(childObj).toLowerCase().includes(query)
            if (!matchSelf && !matchChild) return null
          }
          const isClosed = Boolean(collapsed[path])
          return (
            <div key={path} className="tv3-var-group">
              <button
                type="button"
                className="tv3-var-group-hd"
                onClick={() => setCollapsed((prev) => ({ ...prev, [path]: !prev[path] }))}
              >
                <span className="tv3-row" style={{ gap: 5 }}>
                  <IconChevron size={13} dir={isClosed ? 'right' : 'down'} />
                  <span>{key}</span>
                </span>
                <Badge>{Object.keys(childObj).length}</Badge>
              </button>
              {!isClosed && (
                <div className="tv3-var-group-bd">
                  <VariableTreeNode
                    obj={childObj}
                    prefix={path}
                    query={query}
                    readOnly={readOnly}
                    onChangeLeaf={onChangeLeaf}
                  />
                </div>
              )}
            </div>
          )
        }

        if (query) {
          const hay = `${path} ${formatShortVal(val)}`.toLowerCase()
          if (!hay.includes(query)) return null
        }

        return (
          <div key={path} className="tv3-var-leaf">
            <span className="tv3-var-key" title={path}>
              {key}
            </span>
            {typeof val === 'boolean' ? (
              <Toggle
                checked={val}
                disabled={readOnly}
                label={path}
                onChange={(next) => onChangeLeaf(path, next)}
              />
            ) : typeof val === 'number' ? (
              <input
                type="number"
                disabled={readOnly}
                className="tv3-input tv3-var-input tv3-var-num"
                value={Number.isFinite(val) ? val : 0}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  if (Number.isFinite(n)) onChangeLeaf(path, n)
                }}
              />
            ) : Array.isArray(val) ? (
              <JsonArrayInput
                value={val}
                disabled={readOnly}
                onCommit={(next) => onChangeLeaf(path, next)}
              />
            ) : (
              <input
                disabled={readOnly}
                className="tv3-input tv3-var-input tv3-var-str"
                value={String(val ?? '')}
                onChange={(e) => onChangeLeaf(path, e.target.value)}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

function JsonArrayInput({
  value,
  disabled,
  onCommit,
}: {
  value: unknown[]
  disabled: boolean
  onCommit: (next: unknown) => void
}) {
  const serialized = JSON.stringify(value)
  const [text, setText] = useState(serialized)
  const [invalid, setInvalid] = useState(false)

  useEffect(() => {
    setText(serialized)
    setInvalid(false)
  }, [serialized])

  return (
    <input
      disabled={disabled}
      className="tv3-input tv3-var-input tv3-mono"
      title={invalid ? '请输入有效的 JSON 数组格式' : '编辑 JSON 数组，失焦生效'}
      style={invalid ? { borderColor: 'var(--dsw-alias-state-error-primary)' } : undefined}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        try {
          JSON.parse(e.target.value)
          setInvalid(false)
        } catch {
          setInvalid(true)
        }
      }}
      onBlur={() => {
        try {
          const parsed = JSON.parse(text)
          setInvalid(false)
          if (JSON.stringify(parsed) !== serialized) {
            onCommit(parsed)
          }
        } catch {
          setInvalid(true)
        }
      }}
    />
  )
}

export function RightSidebarTab({ sessionId }: RightSidebarTabProps) {
  const { bootstrap } = useBootstrap()
  const { detail, loading, error, refresh } = useSessionDetail(sessionId)

  const [tab, setTab] = useState<InspectorTabId>('vars')
  const [enabling, setEnabling] = useState(false)

  // Variables state
  const [varQuery, setVarQuery] = useState('')
  const [snapshotId, setSnapshotId] = useState<string>('live')
  const [varDraft, setVarDraft] = useState<Record<string, unknown>>({})
  const [varDirty, setVarDirty] = useState(false)
  const [varSaving, setVarSaving] = useState(false)

  // Memory & greeting state
  const [newMem, setNewMem] = useState('')
  const [summarizing, setSummarizing] = useState(false)
  const [greetingIdx, setGreetingIdx] = useState(0)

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
      const res = await api.editSessionVariables(sessionId, {
        mode: 'generate',
        state: varDraft,
      })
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

  const greetings = detail.greetings || []
  const safeGIdx = greetings.length > 0 ? ((greetingIdx % greetings.length) + greetings.length) % greetings.length : 0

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
            { id: 'vars', label: '变量表', icon: <IconTable size={13} /> },
            { id: 'memory', label: '记忆与开场', count: detail.memory.items.length },
            { id: 'diag', label: '诊断' },
          ]}
        />
      </div>

      <div className="tv3-sidebar-body">
        {/* Sub-tab 1: Variables Table */}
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

        {/* Sub-tab 2: Memory & Greetings */}
        {tab === 'memory' && (
          <>
            {greetings.length > 0 && (
              <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="tv3-row-between">
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                    开场白切换（{safeGIdx + 1} / {greetings.length}）
                  </span>
                  <div className="tv3-row">
                    {greetings.length > 1 && (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          aria-label="上一段开场白"
                          title="上一段开场白"
                          onClick={() => setGreetingIdx((i) => (i - 1 + greetings.length) % greetings.length)}
                        >
                          <IconChevron size={13} dir="left" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          aria-label="下一段开场白"
                          title="下一段开场白"
                          onClick={() => setGreetingIdx((i) => (i + 1) % greetings.length)}
                        >
                          <IconChevron size={13} dir="right" />
                        </Button>
                      </>
                    )}
                    <Button variant="primary" size="sm" onClick={() => void handleInsertGreeting()}>
                      <IconPlay size={12} />
                      <span>填入</span>
                    </Button>
                  </div>
                </div>
                <div className="tv3-field-hint" style={{ maxHeight: 72, overflow: 'hidden' }}>
                  {stripGreetingEnvelopes(greetings[safeGIdx] ?? '').slice(0, 180)}
                </div>
              </div>
            )}

            <div className="tv3-row-between">
              <span className="tv3-section-label" style={{ margin: 0 }}>
                会话记忆（{detail.memory.items.length}）
              </span>
              <Button variant="secondary" size="sm" loading={summarizing} onClick={() => void handleSummarize()}>
                <IconSparkles size={13} />
                <span>AI 总结当前剧情</span>
              </Button>
            </div>

            <div className="tv3-row">
              <input
                className="tv3-input"
                style={{ flex: 1 }}
                placeholder="手动补充一条剧情记忆…"
                value={newMem}
                onChange={(e) => setNewMem(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleAddMemory()
                  }
                }}
              />
              <Button variant="primary" size="sm" onClick={() => void handleAddMemory()}>
                <IconPlus size={13} />
                <span>添加</span>
              </Button>
            </div>

            {detail.memory.items.length === 0 ? (
              <div className="tv3-field-hint">暂无剧情记忆。</div>
            ) : (
              <div className="tv3-list">
                {detail.memory.items.map((item) => (
                  <div key={item.id} className="tv3-card" style={{ padding: '10px 12px' }}>
                    <div className="tv3-row-between" style={{ marginBottom: 4 }}>
                      <Badge tone={item.source === 'summary' ? 'brand' : 'neutral'}>
                        {item.source === 'summary' ? 'AI 总结' : '手动记录'}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        aria-label="删除记忆"
                        onClick={() => void handleDeleteMemory(item.id)}
                      >
                        <IconTrash size={13} />
                      </Button>
                    </div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                      {item.content}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* Sub-tab 3: Session Diagnostics */}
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
                <div className="tv3-meter-row">
                  <span>总计</span>
                  <span className="tv3-meter-val">{stats.totalChars} 字</span>
                </div>
              </div>
            </div>

            <Field label="快速导航">
              <Button variant="secondary" size="sm" onClick={() => tavernStore.openWorkspaceTab('cards')}>
                <IconExternal size={13} />
                <span>打开酒馆工作台</span>
              </Button>
            </Field>
          </>
        )}
      </div>
    </div>
  )
}
