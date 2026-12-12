/**
 * Inspector & Debugging Lab Tab (`workspaceTab === 'inspector'`).
 *
 * Three focused diagnostic views backed by pure in-memory traces (zero disk pollution):
 *  1. Live Request Traces: inspect exact rewritten messages, SPreset/ChatSquash mode, token stats
 *  2. Worldbook & EJS Trace: see why each lore entry was constant/keyword/evicted/missed + EJS diff
 *  3. Regex / Semantic / EJS Lab: test any reply against active rules with step-by-step hit tracing
 */

import { useEffect, useMemo, useState } from 'react'
import type {
  DshSessionSummary,
  InspectorLabResponse,
  SessionInspectorResponse,
  WorldbookTraceStatus,
} from '../../core/api-contract'
import { api } from '../api'
import { IconGlobe, IconInspect, IconPlay, IconRefresh, IconSliders, IconTrash } from '../components/Icons'
import { Badge, Button, EmptyState, Field, PillTabs } from '../components/ui'
import { tavernStore, useTavernStore } from '../store'

type SubView = 'traces' | 'worldbook' | 'lab'

const WB_STATUS_META: Record<
  WorldbookTraceStatus,
  { label: string; tone: 'brand' | 'success' | 'warn' | 'danger' | 'neutral' }
> = {
  constant: { label: '蓝灯常驻', tone: 'brand' },
  keyword: { label: '绿灯命中', tone: 'success' },
  full: { label: '全量注入', tone: 'brand' },
  'evicted-max': { label: '超条数淘汰', tone: 'warn' },
  'evicted-chars': { label: '超字数淘汰', tone: 'warn' },
  missed: { label: '未命中', tone: 'neutral' },
  disabled: { label: '已禁用', tone: 'neutral' },
  'skipped-initvar': { label: '跳过 [initvar]', tone: 'neutral' },
}

export function InspectorTab() {
  const store = useTavernStore()
  const [subView, setSubView] = useState<SubView>('traces')
  const [sessions, setSessions] = useState<DshSessionSummary[]>([])
  const [selectedSid, setSelectedSid] = useState<string>(store.activeSessionId ?? '')
  const [inspector, setInspector] = useState<SessionInspectorResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [expandedTraceId, setExpandedTraceId] = useState<string | null>(null)
  const [expandedMsgKey, setExpandedMsgKey] = useState<string | null>(null)
  const [wbFilter, setWbFilter] = useState<'all' | 'included' | 'evicted' | 'missed'>('all')

  // Interactive Lab state
  const [labSample, setLabSample] = useState('')
  const [labMode, setLabMode] = useState<'display' | 'prompt'>('display')
  const [labPlacement, setLabPlacement] = useState<1 | 2>(2)
  const [labDepth, setLabDepth] = useState<string>('0')
  const [labEjs, setLabEjs] = useState('')
  const [labWbInput, setLabWbInput] = useState('')
  const [labRunning, setLabRunning] = useState(false)
  const [labResult, setLabResult] = useState<InspectorLabResponse | null>(null)

  const loadSessions = async () => {
    try {
      const list = await api.listSessions()
      setSessions(list)
      if (!selectedSid) {
        const preferred =
          (store.activeSessionId && list.find((s) => s.id === store.activeSessionId)?.id) ||
          list.find((s) => s.tavernEnabled)?.id ||
          list[0]?.id ||
          ''
        if (preferred) setSelectedSid(preferred)
      }
    } catch {
      // ignore session listing errors
    }
  }

  const loadInspector = async (sid: string) => {
    if (!sid) {
      setInspector(null)
      return
    }
    setLoading(true)
    try {
      const data = await api.getSessionInspector(sid)
      setInspector(data)
      if (data.traces.length > 0 && !expandedTraceId) {
        setExpandedTraceId(data.traces[0]!.id)
      }
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '加载透视数据失败', 'err')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadSessions()
  }, [])

  useEffect(() => {
    if (selectedSid) void loadInspector(selectedSid)
  }, [selectedSid])

  const handleClearTraces = async () => {
    if (!selectedSid) return
    try {
      await api.clearSessionInspector(selectedSid)
      await loadInspector(selectedSid)
      tavernStore.toast('已清空该会话的内存请求抓包记录', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '清空失败', 'err')
    }
  }

  const handleRunLab = async () => {
    setLabRunning(true)
    try {
      const depthNum = labDepth.trim() === '' ? undefined : Number(labDepth)
      const res = await api.runInspectorLab({
        sessionId: selectedSid || undefined,
        sampleText: labSample,
        mode: labMode,
        placement: labPlacement,
        depth: Number.isFinite(depthNum) ? depthNum : undefined,
        testEjs: labEjs.trim() ? labEjs : undefined,
        testWorldbookInput: labWbInput.trim() ? labWbInput : undefined,
      })
      setLabResult(res)
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '调试运行失败', 'err')
    } finally {
      setLabRunning(false)
    }
  }

  const filteredWbItems = useMemo(() => {
    const items = inspector?.worldbookTrace.items ?? []
    if (wbFilter === 'included') {
      return items.filter((i) => i.status === 'constant' || i.status === 'keyword' || i.status === 'full')
    }
    if (wbFilter === 'evicted') {
      return items.filter((i) => i.status === 'evicted-max' || i.status === 'evicted-chars')
    }
    if (wbFilter === 'missed') {
      return items.filter((i) => i.status === 'missed' || i.status === 'disabled' || i.status === 'skipped-initvar')
    }
    return items
  }, [inspector, wbFilter])

  return (
    <div className="tv3-ws-inner" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top Toolbar */}
      <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="tv3-row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="tv3-row" style={{ gap: 8, flex: '1 1 280px' }}>
            <IconInspect size={16} />
            <strong>请求透视 & 调试实验室</strong>
            <Badge tone="brand">纯内存 · 零落盘</Badge>
          </div>
          <div className="tv3-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <select
              className="tv3-select"
              style={{ width: 'auto', minWidth: 200, maxWidth: 320 }}
              value={selectedSid}
              onChange={(e) => {
                setSelectedSid(e.target.value)
                setExpandedTraceId(null)
              }}
            >
              <option value="">（全局规则 / 未选会话）</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.tavernEnabled ? '● ' : '○ '}
                  {s.cardName ? `[${s.cardName}] ` : ''}
                  {s.title || s.id}
                </option>
              ))}
            </select>
            <Button
              variant="secondary"
              size="sm"
              loading={loading}
              disabled={!selectedSid}
              onClick={() => void loadInspector(selectedSid)}
            >
              <IconRefresh size={13} />
              <span>刷新</span>
            </Button>
          </div>
        </div>

        <PillTabs<SubView>
          size="sm"
          value={subView}
          onChange={setSubView}
          items={[
            {
              id: 'traces',
              label: '实时请求抓包',
              icon: <IconInspect size={13} />,
              count: inspector?.traces.length ?? 0,
            },
            {
              id: 'worldbook',
              label: '世界书 & EJS 追踪',
              icon: <IconGlobe size={13} />,
              count: inspector?.worldbookTrace.includedCount ?? 0,
            },
            {
              id: 'lab',
              label: '正则 / 语义 / EJS 试验场',
              icon: <IconSliders size={13} />,
            },
          ]}
        />
      </div>

      {/* View 1: Live Request Traces */}
      {subView === 'traces' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {!selectedSid ? (
            <EmptyState
              icon={<IconInspect size={26} />}
              title="请先在顶部选择一个酒馆会话"
              description="选择任意已启用酒馆模式的会话后，这里会自动展示最近发往模型的完整改写结果与 Token 估算。"
            />
          ) : !inspector || (inspector.traces.length === 0 && !(inspector.diagnostics?.length)) ? (
            <EmptyState
              icon={<IconInspect size={26} />}
              title="暂无请求抓包记录"
              description="在该会话发送一条消息触发模型调用后，点击右上角「刷新」即可查看真实发出的消息分段、SPreset/ChatSquash 通道与剥离统计。"
            />
          ) : (
            <>
              <div className="tv3-row-between">
                <span className="tv3-field-hint">
                  保留最近 {inspector.traces.length} 轮发往 LLM 的实况快照（仅驻留内存，重启后自动清空）
                </span>
                <Button variant="ghost" size="sm" onClick={() => void handleClearTraces()}>
                  <IconTrash size={13} />
                  <span>清空抓包</span>
                </Button>
              </div>
              {inspector.diagnostics && inspector.diagnostics.length > 0 && (
                <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="tv3-row-between">
                    <strong style={{ fontSize: 13 }}>最近流式结束与异常诊断</strong>
                    <Badge tone="neutral">{inspector.diagnostics.length} 条记录</Badge>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {inspector.diagnostics.slice(0, 6).map((d) => (
                      <div
                        key={d.id}
                        className="tv3-row-between"
                        style={{
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.05))',
                          flexWrap: 'wrap',
                          gap: 6,
                        }}
                      >
                        <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <Badge tone={d.isAbnormal ? (d.kind === 'max-tokens' ? 'warn' : 'danger') : 'success'}>
                            {d.kind}
                          </Badge>
                          <span style={{ fontSize: 12.5, fontWeight: 550 }}>{d.title}</span>
                          {d.emittedChars > 0 && <Badge tone="neutral">{d.emittedChars} 字</Badge>}
                          {d.durationMs > 0 && (
                            <Badge tone="neutral">{(d.durationMs / 1000).toFixed(1)}s</Badge>
                          )}
                          {d.rawCode && <Badge tone="neutral">{d.rawCode}</Badge>}
                        </div>
                        <span className="tv3-field-hint">
                          {new Date(d.timestamp).toLocaleTimeString()} · {d.source}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {inspector.traces.map((tr) => {
                const open = expandedTraceId === tr.id
                return (
                  <div key={tr.id} className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div
                      className="tv3-row-between"
                      style={{ cursor: 'pointer', flexWrap: 'wrap', gap: 8 }}
                      onClick={() => setExpandedTraceId(open ? null : tr.id)}
                    >
                      <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <Badge tone={tr.rewriteActive ? 'brand' : 'neutral'}>{tr.mode}</Badge>
                        <strong>
                          {tr.provider}/{tr.model}
                        </strong>
                        <Badge tone="success">约 {tr.estimatedTokens} tokens</Badge>
                        <Badge>{tr.totalChars} 字</Badge>
                        <Badge>
                          {tr.originalMessageCount} → {tr.finalMessageCount} 条消息
                        </Badge>
                      </div>
                      <span className="tv3-field-hint">
                        {new Date(tr.timestamp).toLocaleTimeString()} · {open ? '收起' : '展开详情'}
                      </span>
                    </div>

                    <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {tr.droppedContextCount > 0 && (
                        <Badge tone="warn">已隔离 DSH 上下文 {tr.droppedContextCount} 条</Badge>
                      )}
                      {tr.strippedBlocks > 0 && (
                        <Badge tone="warn">已剥离隐藏思考/推理块 {tr.strippedBlocks} 处</Badge>
                      )}
                      {tr.suppressedReasoning && <Badge tone="brand">已压低原生思考</Badge>}
                      {typeof tr.clampedMaxTokens === 'number' && (
                        <Badge tone="warn">maxTokens 钳位至 {tr.clampedMaxTokens}</Badge>
                      )}
                      {tr.appliedPromptRuleIds.length > 0 && (
                        <Badge tone="success">promptOnly 正则命中 {tr.appliedPromptRuleIds.length} 条</Badge>
                      )}
                      {tr.toolNames.length > 0 && <Badge>工具：{tr.toolNames.join(', ')}</Badge>}
                    </div>

                    {open && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                        {tr.messages.map((m) => {
                          const msgKey = `${tr.id}-${m.index}`
                          const msgOpen = expandedMsgKey === msgKey
                          return (
                            <div
                              key={msgKey}
                              className="tv3-card"
                              style={{ padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}
                            >
                              <div
                                className="tv3-row-between"
                                style={{ cursor: 'pointer', gap: 8 }}
                                onClick={() => setExpandedMsgKey(msgOpen ? null : msgKey)}
                              >
                                <div className="tv3-row" style={{ gap: 6, minWidth: 0 }}>
                                  <Badge
                                    tone={
                                      m.role === 'system'
                                        ? 'brand'
                                        : m.role === 'assistant'
                                          ? 'success'
                                          : m.role === 'tool'
                                            ? 'warn'
                                            : 'neutral'
                                    }
                                  >
                                    #{m.index} {m.role}
                                  </Badge>
                                  {m.toolCalls && <Badge>call:{m.toolCalls.join(',')}</Badge>}
                                  {m.toolCallId && <Badge>id:{m.toolCallId}</Badge>}
                                  <span
                                    className="tv3-field-hint"
                                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                                  >
                                    {m.preview || '（空）'}
                                  </span>
                                </div>
                                <span className="tv3-field-hint" style={{ flexShrink: 0 }}>
                                  {m.chars} 字 · ~{m.estimatedTokens}t
                                </span>
                              </div>
                              {msgOpen && (
                                <pre className="tv3-code-pre" style={{ maxHeight: 320, overflow: 'auto' }}>
                                  {m.content}
                                </pre>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </>
          )}
        </div>
      )}

      {/* View 2: Worldbook & EJS Trace */}
      {subView === 'worldbook' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {!selectedSid || !inspector ? (
            <EmptyState
              icon={<IconGlobe size={26} />}
              title="请先选择一个会话查看世界书命中报告"
              description="展示每条世界书条目的命中原因（蓝灯常驻 / 绿灯关键词 / 超条数淘汰 / 未命中）以及 EJS 模板求值状态。"
            />
          ) : (
            <>
              <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="tv3-row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <Badge tone="brand">
                      生效 {inspector.worldbookTrace.includedCount} / {inspector.worldbookTrace.totalEntries} 条
                    </Badge>
                    <Badge>扫描深度：{inspector.worldbookTrace.scanDepth || '全部'}</Badge>
                    <Badge>{inspector.worldbookTrace.userOnly ? '仅扫描用户输入' : '扫描双方消息'}</Badge>
                    <Badge>上限：{inspector.worldbookTrace.maxEntries || '不限'} 条</Badge>
                    <Badge>扫描窗口：{inspector.worldbookTrace.haystackChars} 字</Badge>
                  </div>
                  <div className="tv3-row" style={{ gap: 4 }}>
                    {(['all', 'included', 'evicted', 'missed'] as const).map((k) => (
                      <Button
                        key={k}
                        variant={wbFilter === k ? 'primary' : 'ghost'}
                        size="sm"
                        onClick={() => setWbFilter(k)}
                      >
                        {k === 'all' ? '全部' : k === 'included' ? '已注入' : k === 'evicted' ? '被淘汰' : '未命中'}
                      </Button>
                    ))}
                  </div>
                </div>
                {inspector.worldbookTrace.haystackPreview && (
                  <div className="tv3-field-hint">
                    当前扫描文本预览：{inspector.worldbookTrace.haystackPreview}
                  </div>
                )}
              </div>

              {filteredWbItems.length === 0 ? (
                <div className="tv3-card tv3-field-hint">当前筛选条件下无世界书条目。</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {filteredWbItems.map((item) => {
                    const meta = WB_STATUS_META[item.status] ?? { label: item.status, tone: 'neutral' as const }
                    return (
                      <div key={`${item.bookId}-${item.entryId}`} className="tv3-card" style={{ padding: '10px 12px' }}>
                        <div className="tv3-row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <Badge tone={meta.tone}>{meta.label}</Badge>
                            <strong>{item.entryName}</strong>
                            <Badge>{item.bookName}</Badge>
                            <Badge>order:{item.order}</Badge>
                            <Badge>{item.position === 'before' ? '前插' : '后插'}</Badge>
                            {item.hasEjs && (
                              <Badge tone={item.ejsChanged ? 'success' : 'brand'}>
                                {item.ejsChanged ? 'EJS 已动态求值' : '含 EJS'}
                              </Badge>
                            )}
                          </div>
                          <span className="tv3-field-hint">{item.chars} 字</span>
                        </div>
                        {item.matchedKeys.length > 0 && (
                          <div className="tv3-field-hint" style={{ marginTop: 4 }}>
                            命中关键词：{item.matchedKeys.join('、')}
                          </div>
                        )}
                        {item.preview && (
                          <div className="tv3-field-hint" style={{ marginTop: 4 }}>
                            {item.preview}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* View 3: Interactive Regex / Semantic / EJS Lab */}
      {subView === 'lab' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="tv3-grid-2">
              <Field label="测试模式">
                <select
                  className="tv3-select"
                  value={labMode}
                  onChange={(e) => setLabMode(e.target.value === 'prompt' ? 'prompt' : 'display')}
                >
                  <option value="display">display（前端美化显示正则）</option>
                  <option value="prompt">prompt（请求期 promptOnly 正则）</option>
                </select>
              </Field>
              <div className="tv3-grid-2">
                <Field label="消息角色 (placement)">
                  <select
                    className="tv3-select"
                    value={labPlacement}
                    onChange={(e) => setLabPlacement(Number(e.target.value) === 1 ? 1 : 2)}
                  >
                    <option value={2}>2 = AI 回复</option>
                    <option value={1}>1 = 玩家输入</option>
                  </select>
                </Field>
                <Field label="对话深度 (depth)">
                  <input
                    className="tv3-input"
                    type="number"
                    min={0}
                    value={labDepth}
                    onChange={(e) => setLabDepth(e.target.value)}
                  />
                </Field>
              </div>
            </div>

            <Field label="待测回复 / 样本文本">
              <textarea
                className="tv3-textarea tv3-mono"
                rows={5}
                placeholder="粘贴一段 AI 回复（可含 <think_nya> / <options> / 状态栏标签 / HTML 皮肤触发符）…"
                value={labSample}
                onChange={(e) => setLabSample(e.target.value)}
              />
            </Field>

            <div className="tv3-grid-2">
              <Field label="可选：EJS 模板测试（基于当前会话变量与世界书）">
                <textarea
                  className="tv3-textarea tv3-mono"
                  rows={3}
                  placeholder="例如：<%_ if (getvar('好感度') >= 50) { _%>亲密阶段<%_ } else { _%>初识阶段<%_ } _%>"
                  value={labEjs}
                  onChange={(e) => setLabEjs(e.target.value)}
                />
              </Field>
              <Field label="可选：模拟用户输入（测试世界书触发命中）">
                <textarea
                  className="tv3-textarea"
                  rows={3}
                  placeholder="输入一句触发词测试哪些世界书条目会被激活…"
                  value={labWbInput}
                  onChange={(e) => setLabWbInput(e.target.value)}
                />
              </Field>
            </div>

            <div className="tv3-row">
              <Button variant="primary" size="sm" loading={labRunning} onClick={() => void handleRunLab()}>
                <IconPlay size={13} />
                <span>运行逐条诊断</span>
              </Button>
            </div>
          </div>

          {labResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Badge tone="brand">命中正则 {labResult.appliedCount} / {labResult.regexSteps.length} 条</Badge>
                  <Badge>思考块 {labResult.semanticSummary.thinkingCount}</Badge>
                  <Badge>摘要/细节卡 {labResult.semanticSummary.summaryCount}</Badge>
                  <Badge>留言卡 {labResult.semanticSummary.commentCount}</Badge>
                  <Badge>快捷选项 {labResult.semanticSummary.optionCount}</Badge>
                  {labResult.statusBarHtml && (
                    <Badge tone="success">提取到沙盒 HUD ({labResult.statusBarHtml.length} 字)</Badge>
                  )}
                  {labResult.renderedArtifacts.length > 0 && (
                    <Badge tone="brand">富渲染产物 {labResult.renderedArtifacts.length} 个</Badge>
                  )}
                </div>

                {labResult.ejsOutput !== undefined && (
                  <Field label="EJS + 宏求值结果">
                    <pre className="tv3-code-pre">{labResult.ejsOutput || '（空输出）'}</pre>
                  </Field>
                )}

                {labResult.worldbookTrace && (
                  <Field
                    label={`模拟世界书命中（${labResult.worldbookTrace.includedCount}/${labResult.worldbookTrace.totalEntries}）`}
                  >
                    <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {labResult.worldbookTrace.items
                        .filter((i) => i.status === 'constant' || i.status === 'keyword' || i.status === 'full')
                        .map((i) => {
                          const m = WB_STATUS_META[i.status] ?? { label: i.status, tone: 'neutral' as const }
                          return (
                            <Badge key={`${i.bookId}-${i.entryId}`} tone={m.tone}>
                              {i.entryName}
                              {i.matchedKeys.length > 0 ? ` (${i.matchedKeys[0]})` : ''}
                            </Badge>
                          )
                        })}
                    </div>
                  </Field>
                )}

                <Field label="正则逐条执行轨迹">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {labResult.regexSteps.map((st, idx) => (
                      <div key={`${st.ruleId}-${idx}`} className="tv3-card" style={{ padding: '8px 10px' }}>
                        <div className="tv3-row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <Badge tone={st.matched ? 'success' : st.skippedReason ? 'neutral' : 'warn'}>
                              {st.matched ? '命中' : st.skippedReason ? '跳过' : '未匹配'}
                            </Badge>
                            <strong>{st.ruleName}</strong>
                            <Badge>{st.scope}</Badge>
                            {st.artifactDialects.map((d, di) => (
                              <Badge key={di} tone="brand">
                                {d}
                              </Badge>
                            ))}
                          </div>
                          <span className="tv3-field-hint">
                            {st.skippedReason || `${st.beforeChars} → ${st.afterChars} 字`}
                          </span>
                        </div>
                        {st.matchPreview && (
                          <div className="tv3-field-hint" style={{ marginTop: 4 }}>
                            匹配片段：{st.matchPreview}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </Field>

                <Field label="最终输出文本">
                  <pre className="tv3-code-pre" style={{ maxHeight: 260, overflow: 'auto' }}>
                    {labResult.finalText}
                  </pre>
                </Field>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
