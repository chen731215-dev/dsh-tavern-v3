/**
 * Workspace Sub-Panel: Extension Compatibility Interface (`正则与设置 → 扩展接口`).
 *
 * Inspects registered Host extensions, active Client theme styles / UI hooks,
 * and the current session's live dynamic prompt injections (`setExtensionPrompt`).
 */

import { useCallback, useEffect, useState } from 'react'
import type {
  ExtCapabilitiesResponse,
  PromptInjectionEntry,
  PromptInjectionPosition,
} from '../../core/extension-contract'
import { api } from '../api'
import { IconPlus, IconRefresh, IconTrash } from '../components/Icons'
import { Badge, Button, EmptyState, Field, Toggle } from '../components/ui'
import { clientExtensionRuntime, useClientExtensionsSnapshot } from '../extension-bridge'
import { tavernStore, useTavernStore } from '../store'
import { StCompatManagerCards } from './StCompatManagerCards'

export function ExtensionsPanel() {
  const store = useTavernStore()
  const activeSid = store.activeSessionId
  const clientSnap = useClientExtensionsSnapshot()

  const [caps, setCaps] = useState<ExtCapabilitiesResponse | null>(null)
  const [injections, setInjections] = useState<PromptInjectionEntry[]>([])
  const [loading, setLoading] = useState(false)

  // Quick test injection form
  const [testKey, setTestKey] = useState('custom:director-note')
  const [testText, setTestText] = useState('')
  const [testPos, setTestPos] = useState<PromptInjectionPosition>('after-prompt')
  const [testDepth, setTestDepth] = useState(2)
  const [testTtl, setTestTtl] = useState('1')
  const [saving, setSaving] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [c, p] = await Promise.all([
        api.getExtCapabilities(),
        activeSid ? api.listExtPrompts(activeSid) : Promise.resolve(null),
      ])
      setCaps(c)
      setInjections(p ? p.injections : [])
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '读取扩展接口状态失败', 'err')
    } finally {
      setLoading(false)
    }
  }, [activeSid])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleAddInjection = async () => {
    if (!activeSid) {
      tavernStore.toast('请先打开一个会话再添加动态提示词注入', 'info')
      return
    }
    if (!testKey.trim() || !testText.trim()) {
      tavernStore.toast('请填写注入 Key 与内容', 'info')
      return
    }
    setSaving(true)
    try {
      const ttlNum = testTtl.trim() ? Number(testTtl.trim()) : null
      const res = await api.upsertExtPrompt(activeSid, {
        key: testKey.trim(),
        text: testText.trim(),
        position: testPos,
        depth: testDepth,
        ttlTurns: ttlNum && Number.isFinite(ttlNum) && ttlNum > 0 ? ttlNum : null,
      })
      setInjections(res.injections)
      setTestText('')
      tavernStore.toast('已写入动态提示词注入（下一轮生效）', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '写入失败', 'err')
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteInjection = async (key: string) => {
    if (!activeSid) return
    try {
      const res = await api.deleteExtPrompt(activeSid, key)
      setInjections(res.injections)
      tavernStore.toast(`已移除注入：${key}`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
    }
  }

  const handleCopySnippet = async () => {
    const snippet = [
      '// 前端扩展 / 类脑兼容脚本示例（window.__DSH_TAVERN__ 或 window.SillyTavern.getContext()）',
      'const tavern = window.__DSH_TAVERN__',
      'const st = window.SillyTavern?.getContext()',
      '',
      '// 1. 写入单次事件导演提示词（下 1 轮生效后自动清除）',
      "await tavern.setExtensionPrompt('director:event', '【偶发事件】门外突然传来急促的敲门声。', {",
      "  position: 'in-chat', depth: 1, ttlTurns: 1",
      '})',
      '',
      '// 2. 调用酒馆副 AI（复用已配置的副模型，不暴露 API Key）',
      "const { text } = await tavern.callAuxLlm({ userPrompt: '生成一条奇幻酒馆偶发事件' })",
      '',
      '// 3. 注册仅酒馆会话生效的阅读主题样式',
      "tavern.registerThemeStyle('my-reader-theme', '.tv3-story { line-height: 1.9; }', { title: '自定义阅读排版' })",
    ].join('\n')
    try {
      await navigator.clipboard?.writeText(snippet)
      tavernStore.toast('已复制接口调用示例代码', 'ok')
    } catch {
      tavernStore.toast('复制失败，请查看插件内置 EXTENSIONS.md', 'err')
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <StCompatManagerCards />

      <div className="tv3-card">
        <div className="tv3-card-head">
          <div className="tv3-row" style={{ gap: 8 }}>
            <span className="tv3-card-title">酒馆扩展兼容底座（Tavern Extension API v{caps?.apiVersion ?? 1}）</span>
            <Badge tone="success">已就绪</Badge>
          </div>
          <div className="tv3-row" style={{ gap: 6 }}>
            <Button variant="secondary" size="sm" onClick={() => void handleCopySnippet()}>
              复制接入示例
            </Button>
            <Button variant="ghost" size="sm" loading={loading} onClick={() => void refresh()}>
              <IconRefresh size={13} />
              <span>刷新</span>
            </Button>
          </div>
        </div>
        <div className="tv3-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 12.5, color: 'var(--tv3-text-2)', lineHeight: 1.6 }}>
            外部阅读主题、随机事件导演、骰子/RPG 状态扩展及伴生 DSH 插件，均可通过
            <code>ctx.inject([&apos;tavern&apos;])</code>、<code>/api/tavern/ext/*</code> 或浏览器
            <code>window.__DSH_TAVERN__</code>（含轻量 <code>window.SillyTavern.getContext()</code> 兼容别名）接入，
            无需修改 <code>dsh-tavern</code> 主体源码；所有扩展在未启用酒馆的普通编程会话中自动零干预。
          </div>

          <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <Badge>Host 扩展 {caps?.hostExtensions.length ?? 0}</Badge>
            <Badge>提示词提供方 {caps?.middlewareCounts.promptProviders ?? 0}</Badge>
            <Badge>请求中间件 {caps?.middlewareCounts.requestTransformers ?? 0}</Badge>
            <Badge>流式中间件 {caps?.middlewareCounts.streamTransformers ?? 0}</Badge>
            <Badge>客户端主题 {clientSnap.themes.length}</Badge>
            <Badge>消息动作 {clientSnap.messageActions.length}</Badge>
            <Badge>消息装饰器 {clientSnap.decorators.length}</Badge>
            <Badge>侧栏扩展区 {clientSnap.sidebarSections.length}</Badge>
            <Badge>悬浮组件 {clientSnap.overlayWidgets.length}</Badge>
            <Badge>斜杠命令 {clientSnap.slashCommands.length}</Badge>
          </div>

          {caps && caps.hostExtensions.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
              <div className="tv3-section-label" style={{ margin: 0 }}>已注册 Host 伴生扩展</div>
              {caps.hostExtensions.map((ext) => (
                <div key={ext.id} className="tv3-row-between" style={{ padding: '6px 10px', borderRadius: 8, background: 'var(--tv3-bg-2)' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <strong style={{ fontSize: 12.5 }}>
                      {ext.name} {ext.version ? <span style={{ fontWeight: 400, color: 'var(--tv3-text-3)' }}>v{ext.version}</span> : null}
                    </strong>
                    {ext.description && <span style={{ fontSize: 11.5, color: 'var(--tv3-text-2)' }}>{ext.description}</span>}
                  </div>
                  <Badge>{ext.id}</Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Registered Client Theme Styles */}
      <div className="tv3-card">
        <div className="tv3-card-head">
          <span className="tv3-card-title">已注册前端主题 / 阅读样式</span>
          <Badge>{clientSnap.themes.length} 个</Badge>
        </div>
        <div className="tv3-card-body">
          {clientSnap.themes.length === 0 ? (
            <EmptyState
              title="暂无外部主题样式"
              description="外部阅读面板或美化脚本调用 window.__DSH_TAVERN__.registerThemeStyle(...) 后，将显示在此处，可一键开关并自动仅对酒馆会话生效。"
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {clientSnap.themes.map((t) => (
                <div key={t.id} className="tv3-row-between" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--tv3-bg-2)' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <strong style={{ fontSize: 12.5 }}>{t.title}</strong>
                    <span style={{ fontSize: 11.5, color: 'var(--tv3-text-3)' }}>
                      ID: {t.id} · {t.scope === 'tavern-only' ? '仅酒馆会话生效' : '全局生效'} · {t.cssLength} 字符
                    </span>
                  </div>
                  <Toggle
                    checked={t.enabled}
                    onChange={(next) => clientExtensionRuntime.setThemeStyleEnabled(t.id, next)}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Active Session Dynamic Prompt Injections */}
      <div className="tv3-card">
        <div className="tv3-card-head">
          <div className="tv3-row" style={{ gap: 8 }}>
            <span className="tv3-card-title">当前会话动态提示词注入（setExtensionPrompt）</span>
            <Badge>{injections.length} 条</Badge>
          </div>
          {activeSid && <span style={{ fontSize: 11.5, color: 'var(--tv3-text-3)' }}>会话：{activeSid.slice(0, 20)}</span>}
        </div>
        <div className="tv3-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {!activeSid ? (
            <EmptyState title="未选中会话" description="打开任意对话会话后，可在此查看或调试该会话的扩展提示词注入。" />
          ) : (
            <>
              {injections.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--tv3-text-3)' }}>
                  当前会话暂无动态扩展注入。事件导演、骰子系统等扩展可通过 <code>setExtensionPrompt</code> 或下方测试表单添加。
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {injections.map((item) => (
                    <div
                      key={item.key}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: 'var(--tv3-bg-2)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div className="tv3-row-between">
                        <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 12.5 }}>{item.key}</strong>
                          <Badge>{item.position === 'in-chat' ? `对话内 @D${item.depth}` : item.position}</Badge>
                          <Badge>{item.role}</Badge>
                          <Badge tone={item.ttlTurns ? 'warn' : 'neutral'}>
                            {item.ttlTurns ? `剩余 ${item.ttlTurns} 轮` : '持续生效'}
                          </Badge>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title="移除此注入"
                          onClick={() => void handleDeleteInjection(item.key)}
                        >
                          <IconTrash size={13} />
                        </Button>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--tv3-text-2)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                        {item.text.slice(0, 260)}
                        {item.text.length > 260 ? '…' : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ borderTop: '1px solid var(--tv3-border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="tv3-section-label" style={{ margin: 0 }}>快速调试 / 手动添加动态注入</div>
                <div className="tv3-grid-2" style={{ gap: 8 }}>
                  <Field label="注入 Key">
                    <input className="tv3-input" value={testKey} onChange={(e) => setTestKey(e.target.value)} placeholder="如 director:event" />
                  </Field>
                  <Field label="位置与有效期">
                    <div className="tv3-row" style={{ gap: 6 }}>
                      <select
                        className="tv3-select"
                        value={testPos}
                        onChange={(e) => setTestPos(e.target.value as PromptInjectionPosition)}
                      >
                        <option value="after-prompt">后置 (after-prompt)</option>
                        <option value="in-chat">对话内深度 (in-chat)</option>
                        <option value="before-prompt">前置 (before-prompt)</option>
                      </select>
                      {testPos === 'in-chat' && (
                        <input
                          className="tv3-input"
                          type="number"
                          min={0}
                          max={20}
                          style={{ width: 64 }}
                          value={testDepth}
                          onChange={(e) => setTestDepth(Number(e.target.value) || 0)}
                          title="深度 @D"
                        />
                      )}
                      <input
                        className="tv3-input"
                        type="number"
                        min={0}
                        max={100}
                        style={{ width: 78 }}
                        value={testTtl}
                        onChange={(e) => setTestTtl(e.target.value)}
                        placeholder="留空常驻"
                        title="剩余回合 TTL（1=仅下轮，留空=常驻）"
                      />
                    </div>
                  </Field>
                </div>
                <Field label="注入内容（支持 {{user}} / {{char}} 宏）">
                  <textarea
                    className="tv3-textarea"
                    rows={2}
                    value={testText}
                    onChange={(e) => setTestText(e.target.value)}
                    placeholder="例如：【本轮偶发事件】酒馆外忽然下起暴雨，一名陌生旅人推门而入。"
                  />
                </Field>
                <div className="tv3-row" style={{ justifyContent: 'flex-end' }}>
                  <Button variant="primary" size="sm" loading={saving} onClick={() => void handleAddInjection()}>
                    <IconPlus size={13} />
                    <span>写入注入</span>
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
