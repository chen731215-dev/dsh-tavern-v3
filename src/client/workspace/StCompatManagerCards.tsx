/**
 * Workspace Sub-Component: Self-Service SillyTavern Extension Loader &
 * JS-Slash-Runner (`.json`) User Script Manager.
 *
 * Clean-room runtime UI: `dsh-tavern` NEVER bundles third-party extensions;
 * users install extensions/scripts themselves via Git URL, `.zip`, local folder,
 * or `.json` script files.
 */

import { useRef, useState } from 'react'
import { api } from '../api'
import { IconDownload, IconExternal, IconRefresh, IconTrash, IconUpload } from '../components/Icons'
import { Badge, Button, EmptyState, Field, Toggle } from '../components/ui'
import { stCompatRuntime, useStCompatSnapshot } from '../st-compat-runtime'
import { tavernStore } from '../store'

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

export function StCompatManagerCards() {
  const stSnap = useStCompatSnapshot()

  // ST extension installation states
  const [gitUrl, setGitUrl] = useState('')
  const [gitBranch, setGitBranch] = useState('')
  const [localPath, setLocalPath] = useState('')
  const [installMode, setInstallMode] = useState<'git' | 'zip' | 'local'>('git')
  const [busyExt, setBusyExt] = useState(false)
  const [busyScript, setBusyScript] = useState(false)
  const zipInputRef = useRef<HTMLInputElement | null>(null)
  const scriptInputRef = useRef<HTMLInputElement | null>(null)

  const handleInstallGit = async () => {
    const url = gitUrl.trim()
    if (!url) {
      tavernStore.toast('请输入 Git 仓库地址（例如 https://github.com/owner/repo）', 'info')
      return
    }
    if (/(?:cdn\.discordapp\.com|\.(?:png|webp|jpg|jpeg|json)(?:\?|$))/i.test(url)) {
      tavernStore.toast(
        '这是角色卡图片/JSON 链接（非 ST 扩展 Git 仓库），请到「角色卡 → URL 导入」粘贴导入',
        'info',
      )
      return
    }
    setBusyExt(true)
    try {
      const res = await api.installStExtensionGit(url, gitBranch.trim() || undefined)
      setGitUrl('')
      setGitBranch('')
      await stCompatRuntime.refreshCatalog()
      await stCompatRuntime.syncForCurrentState(true)
      tavernStore.toast(`已安装 ST 扩展：${res.extension.displayName}`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : 'Git 安装失败', 'err')
    } finally {
      setBusyExt(false)
    }
  }

  const handleInstallLocal = async () => {
    const p = localPath.trim()
    if (!p) {
      tavernStore.toast('请输入本机 ST 扩展目录路径', 'info')
      return
    }
    setBusyExt(true)
    try {
      const res = await api.installStExtensionLocal(p)
      setLocalPath('')
      await stCompatRuntime.refreshCatalog()
      await stCompatRuntime.syncForCurrentState(true)
      tavernStore.toast(`已挂载本地扩展：${res.extension.displayName}`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '挂载本地目录失败', 'err')
    } finally {
      setBusyExt(false)
    }
  }

  const handleInstallZipFile = async (file: File) => {
    setBusyExt(true)
    try {
      const b64 = await fileToBase64(file)
      const res = await api.installStExtensionZip(file.name, b64)
      await stCompatRuntime.refreshCatalog()
      await stCompatRuntime.syncForCurrentState(true)
      tavernStore.toast(`已解压安装扩展：${res.extension.displayName}`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : 'ZIP 安装失败', 'err')
    } finally {
      setBusyExt(false)
    }
  }

  const handleToggleExt = async (id: string, enabled: boolean) => {
    try {
      await api.setStExtensionEnabled(id, enabled)
      await stCompatRuntime.refreshCatalog()
      if (enabled) await stCompatRuntime.syncForCurrentState(true)
      tavernStore.toast(enabled ? '已启用扩展' : '已停用扩展（完整卸载其已执行逻辑可刷新页面）', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '切换失败', 'err')
    }
  }

  const handleUpdateExt = async (id: string) => {
    setBusyExt(true)
    try {
      const res = await api.updateStExtensionGit(id)
      await stCompatRuntime.refreshCatalog()
      await stCompatRuntime.reloadStExtension(id)
      tavernStore.toast(`已更新扩展：${res.extension.displayName}`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '更新失败', 'err')
    } finally {
      setBusyExt(false)
    }
  }

  const handleUninstallExt = async (id: string, name: string) => {
    try {
      await api.uninstallStExtension(id)
      await stCompatRuntime.refreshCatalog()
      tavernStore.toast(`已移除扩展：${name}`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '移除失败', 'err')
    }
  }

  const handleImportScripts = async (files: FileList) => {
    setBusyScript(true)
    let totalImported = 0
    const errors: string[] = []
    try {
      for (const file of Array.from(files)) {
        try {
          const text = await file.text()
          const parsed = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown
          const res = await api.importUserScripts(parsed)
          totalImported += res.imported.length
        } catch (err) {
          errors.push(`${file.name}: ${err instanceof Error ? err.message : '解析失败'}`)
        }
      }
      await stCompatRuntime.refreshCatalog()
      if (totalImported > 0) {
        await stCompatRuntime.syncForCurrentState(true)
        tavernStore.toast(
          errors.length
            ? `成功导入 ${totalImported} 个脚本（${errors.length} 个文件失败）`
            : `成功导入 ${totalImported} 个酒馆助手脚本`,
          errors.length ? 'info' : 'ok',
        )
      } else if (errors.length) {
        tavernStore.toast(errors[0]!, 'err')
      }
    } finally {
      setBusyScript(false)
    }
  }

  const handleToggleScript = async (id: string, enabled: boolean) => {
    try {
      await api.updateUserScript(id, { enabled })
      await stCompatRuntime.refreshCatalog()
      await stCompatRuntime.reloadUserScript(id)
      tavernStore.toast(enabled ? '脚本已启用并运行' : '脚本已停用', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '切换脚本状态失败', 'err')
    }
  }

  const handleDeleteScript = async (id: string, name: string) => {
    try {
      await api.deleteUserScript(id)
      await stCompatRuntime.refreshCatalog()
      tavernStore.toast(`已删除脚本：${name}`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除脚本失败', 'err')
    }
  }

  const renderStatusBadge = (st?: { state: string; error?: string }) => {
    if (!st || st.state === 'idle') return <Badge>待激活</Badge>
    if (st.state === 'loading') return <Badge tone="warn">加载中</Badge>
    if (st.state === 'running') return <Badge tone="success">运行中</Badge>
    return (
      <span title={st.error}>
        <Badge tone="danger">异常</Badge>
      </span>
    )
  }

  return (
    <>
      {/* 1. Self-Service SillyTavern Third-Party Extension Loader */}
      <div className="tv3-card">
        <div className="tv3-card-head">
          <div className="tv3-row" style={{ gap: 8 }}>
            <span className="tv3-card-title">SillyTavern 第三方扩展兼容加载器</span>
            <Badge>{stSnap.stExtensions.length} 个已安装</Badge>
          </div>
          <div className="tv3-row" style={{ gap: 6 }}>
            <Button variant="secondary" size="sm" onClick={() => stCompatRuntime.openDrawer()}>
              <IconExternal size={13} />
              <span>打开 ST 扩展设置抽屉</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void stCompatRuntime.syncForCurrentState(true)}
              title="立即激活已启用的兼容扩展与脚本"
            >
              <IconRefresh size={13} />
              <span>立即加载</span>
            </Button>
          </div>
        </div>

        <div className="tv3-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12.5, color: 'var(--tv3-text-2)', lineHeight: 1.6 }}>
            支持用户自行安装标准 SillyTavern 第三方扩展（如酒馆助手 <code>JS-Slash-Runner</code>、小白工具箱{' '}
            <code>LittleWhiteBox</code>、阅读面板、随机事件导演、独立小手机等）。兼容层会在内存中自动把{' '}
            <code>script.js</code> / <code>extensions.js</code> / <code>world-info.js</code> 等 ST 核心导入映射到
            <code>/api/tavern/st-compat/*</code>，在酒馆会话中实时镜像 <code>#chat &gt; .mes &gt; .mes_text</code>{' '}
            与 <code>SillyTavern.getContext().chat</code>，并提供 <code>#extensions_settings</code> /{' '}
            <code>#extensionsMenu</code> 抽屉容器；<strong>本插件不内置或分发任何第三方扩展源码</strong>。
          </div>

          {/* Install method selector */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, background: 'var(--tv3-bg-2)' }}>
            <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <Button
                variant={installMode === 'git' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setInstallMode('git')}
              >
                Git 仓库安装
              </Button>
              <Button
                variant={installMode === 'zip' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setInstallMode('zip')}
              >
                上传 ZIP 包
              </Button>
              <Button
                variant={installMode === 'local' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setInstallMode('local')}
              >
                挂载本地目录
              </Button>
            </div>

            {installMode === 'git' && (
              <div className="tv3-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 260px' }}>
                  <Field label="GitHub / Gitee 仓库地址（https://）">
                    <input
                      className="tv3-input"
                      value={gitUrl}
                      onChange={(e) => setGitUrl(e.target.value)}
                      placeholder="例如：https://github.com/N0VI028/JS-Slash-Runner 或 https://github.com/RT15548/LittleWhiteBox"
                    />
                  </Field>
                </div>
                <div style={{ width: 120 }}>
                  <Field label="分支（可选）">
                    <input
                      className="tv3-input"
                      value={gitBranch}
                      onChange={(e) => setGitBranch(e.target.value)}
                      placeholder="默认分支"
                    />
                  </Field>
                </div>
                <Button variant="primary" size="sm" loading={busyExt} onClick={() => void handleInstallGit()}>
                  <IconDownload size={13} />
                  <span>安装扩展</span>
                </Button>
              </div>
            )}

            {installMode === 'zip' && (
              <div className="tv3-row" style={{ gap: 8, alignItems: 'center' }}>
                <Button
                  variant="primary"
                  size="sm"
                  loading={busyExt}
                  onClick={() => zipInputRef.current?.click()}
                >
                  <IconUpload size={13} />
                  <span>选择扩展 .zip 压缩包</span>
                </Button>
                <span style={{ fontSize: 12, color: 'var(--tv3-text-3)' }}>
                  支持直接上传 GitHub Download ZIP（自动剥离顶层文件夹，含 manifest.json 或 index.js）
                </span>
                <input
                  ref={zipInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void handleInstallZipFile(f)
                  }}
                />
              </div>
            )}

            {installMode === 'local' && (
              <div className="tv3-row" style={{ gap: 8, alignItems: 'flex-end' }}>
                <div style={{ flex: 1 }}>
                  <Field label="本机已解压/克隆的扩展目录绝对路径（卸载时不会删除原目录）">
                    <input
                      className="tv3-input"
                      value={localPath}
                      onChange={(e) => setLocalPath(e.target.value)}
                      placeholder="例如：E:\\extensions\\LittleWhiteBox"
                    />
                  </Field>
                </div>
                <Button variant="primary" size="sm" loading={busyExt} onClick={() => void handleInstallLocal()}>
                  <span>挂载目录</span>
                </Button>
              </div>
            )}
          </div>

          {stSnap.stExtensions.length === 0 ? (
            <EmptyState
              title="尚未安装任何第三方 ST 扩展"
              description="在上方粘贴 GitHub 仓库链接、上传 ZIP 或挂载本机目录，即可免改源码运行兼容的 ST 扩展。"
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {stSnap.stExtensions.map((ext) => {
                const st = stSnap.extensionStatuses[ext.id]
                return (
                  <div
                    key={ext.id}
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
                        <strong style={{ fontSize: 12.5 }}>{ext.displayName}</strong>
                        {ext.version && <Badge>v{ext.version}</Badge>}
                        <Badge>{ext.sourceType.toUpperCase()}</Badge>
                        {renderStatusBadge(st)}
                      </div>
                      <div className="tv3-row" style={{ gap: 6 }}>
                        {ext.sourceType === 'git' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busyExt}
                            title="拉取最新提交 (git pull)"
                            onClick={() => void handleUpdateExt(ext.id)}
                          >
                            更新
                          </Button>
                        )}
                        <Toggle
                          checked={ext.enabled}
                          onChange={(next) => void handleToggleExt(ext.id, next)}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title={ext.sourceType === 'local' ? '取消挂载（不删本地文件）' : '卸载扩展'}
                          onClick={() => void handleUninstallExt(ext.id, ext.displayName)}
                        >
                          <IconTrash size={13} />
                        </Button>
                      </div>
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--tv3-text-3)', wordBreak: 'break-all' }}>
                      ID: {ext.id}
                      {ext.author ? ` · 作者: ${ext.author}` : ''}
                      {` · 来源: ${ext.sourceRef}`}
                    </div>
                    {st?.state === 'error' && st.error && (
                      <div style={{ fontSize: 11.5, color: 'var(--tv3-danger)' }}>
                        加载报错：{st.error}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* 2. JS-Slash-Runner (TavernHelper) User Script Importer */}
      <div className="tv3-card">
        <div className="tv3-card-head">
          <div className="tv3-row" style={{ gap: 8 }}>
            <span className="tv3-card-title">酒馆助手脚本运行器（JS-Slash-Runner `.json` 兼容）</span>
            <Badge>{stSnap.userScripts.length} 个脚本</Badge>
          </div>
          <div className="tv3-row" style={{ gap: 6 }}>
            <Button
              variant="primary"
              size="sm"
              loading={busyScript}
              onClick={() => scriptInputRef.current?.click()}
            >
              <IconUpload size={13} />
              <span>批量导入 .json 脚本</span>
            </Button>
            <input
              ref={scriptInputRef}
              type="file"
              accept=".json,application/json"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                const files = e.target.files
                if (files && files.length > 0) void handleImportScripts(files)
                e.target.value = ''
              }}
            />
          </div>
        </div>

        <div className="tv3-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 12.5, color: 'var(--tv3-text-2)', lineHeight: 1.6 }}>
            直接批量拖入/选择类脑社区导出的酒馆助手脚本 <code>.json</code>（支持单脚本、脚本数组及角色卡内嵌{' '}
            <code>tavern_helper.scripts</code>），内置完整 <code>TavernHelper</code> 全局 API（变量、世界书读写、
            <code>injectPrompts</code>、<code>generateRaw</code> 副模型、快捷按钮、<code>eventOn</code>、
            <code>triggerSlash</code>、<code>$</code> / <code>_</code> / <code>toastr</code>）。
          </div>

          {stSnap.userScripts.length === 0 ? (
            <EmptyState
              title="尚未导入酒馆助手脚本"
              description="点击右上角「批量导入 .json 脚本」，选择你下载的酒馆助手脚本文件即可在酒馆会话中直接运行。"
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {stSnap.userScripts.map((s) => {
                const st = stSnap.scriptStatuses[s.id]
                const btnCount = s.button?.buttons?.length ?? 0
                return (
                  <div
                    key={s.id}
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
                        <strong style={{ fontSize: 12.5 }}>{s.name}</strong>
                        <Badge>{Math.max(1, Math.round(s.content.length / 1024))} KB</Badge>
                        {btnCount > 0 && <Badge>{btnCount} 快捷按钮</Badge>}
                        {renderStatusBadge(st)}
                      </div>
                      <div className="tv3-row" style={{ gap: 6 }}>
                        <Button
                          variant="ghost"
                          size="sm"
                          title="重新执行此脚本"
                          onClick={() => void stCompatRuntime.reloadUserScript(s.id)}
                        >
                          重载
                        </Button>
                        <Toggle
                          checked={s.enabled}
                          onChange={(next) => void handleToggleScript(s.id, next)}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title="删除脚本"
                          onClick={() => void handleDeleteScript(s.id, s.name)}
                        >
                          <IconTrash size={13} />
                        </Button>
                      </div>
                    </div>
                    {s.info && (
                      <div style={{ fontSize: 11.5, color: 'var(--tv3-text-2)' }}>
                        {s.info.slice(0, 160)}
                        {s.info.length > 160 ? '…' : ''}
                      </div>
                    )}
                    {st?.state === 'error' && st.error && (
                      <div style={{ fontSize: 11.5, color: 'var(--tv3-danger)' }}>
                        运行报错：{st.error}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </>
  )
}
