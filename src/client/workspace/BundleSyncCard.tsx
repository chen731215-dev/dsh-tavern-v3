/**
 * Portable Library Bundle Sync Card (embedded in RulesAndSettingsTab -> integration).
 *
 * Supports:
 *  - One-click export of full library bundle (cards + worldbooks + presets + personas + regex + config, API keys redacted)
 *  - Dry-run diff preview & conflict-strategy merge import (`skip` | `overwrite` | `rename`)
 */

import { useRef, useState } from 'react'
import type { BundleConflictStrategy, LibraryBundleImportReport } from '../../core/api-contract'
import { api } from '../api'
import { IconDownload, IconUpload } from '../components/Icons'
import { Badge, Button, Field, Toggle } from '../components/ui'
import { tavernStore } from '../store'

function summarizeCounts(label: string, c: { added: number; overwritten: number; renamed: number; skipped: number }): string {
  const parts: string[] = []
  if (c.added > 0) parts.push(`+${c.added} 新增`)
  if (c.overwritten > 0) parts.push(`${c.overwritten} 覆盖`)
  if (c.renamed > 0) parts.push(`${c.renamed} 重命名`)
  if (c.skipped > 0) parts.push(`${c.skipped} 跳过`)
  return parts.length > 0 ? `${label}：${parts.join(' / ')}` : `${label}：无变化`
}

export function BundleSyncCard() {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [strategy, setStrategy] = useState<BundleConflictStrategy>('skip')
  const [includeConfig, setIncludeConfig] = useState(false)
  const [pendingBundle, setPendingBundle] = useState<unknown>(null)
  const [pendingFileName, setPendingFileName] = useState('')
  const [preview, setPreview] = useState<LibraryBundleImportReport | null>(null)

  const handleExportBundle = async () => {
    setExporting(true)
    try {
      const bundle = await api.exportLibraryBundle()
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `dsh-tavern-bundle-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      tavernStore.toast('已导出跨端素材库打包文件（已自动脱敏 API 密钥）', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导出失败', 'err')
    } finally {
      setExporting(false)
    }
  }

  const runDryRun = async (rawBundle: unknown, nextStrategy: BundleConflictStrategy, nextIncludeCfg: boolean) => {
    setImporting(true)
    try {
      const report = await api.importLibraryBundle({
        bundle: rawBundle,
        strategy: nextStrategy,
        includeConfig: nextIncludeCfg,
        dryRun: true,
      })
      setPreview(report)
    } catch (err) {
      setPreview(null)
      tavernStore.toast(err instanceof Error ? err.message : '解析导入包失败', 'err')
    } finally {
      setImporting(false)
    }
  }

  const handlePickFile = async (file: File) => {
    try {
      const text = await file.text()
      const parsed: unknown = JSON.parse(text)
      setPendingBundle(parsed)
      setPendingFileName(file.name)
      await runDryRun(parsed, strategy, includeConfig)
    } catch {
      tavernStore.toast('读取 JSON 文件失败，请确认是有效的酒馆素材包或备份文件', 'err')
    }
  }

  const handleConfirmImport = async () => {
    if (!pendingBundle) return
    setImporting(true)
    try {
      const report = await api.importLibraryBundle({
        bundle: pendingBundle,
        strategy,
        includeConfig,
        dryRun: false,
      })
      await tavernStore.refreshAll()
      setPreview(report)
      setPendingBundle(null)
      tavernStore.toast('素材包导入完成，素材库已刷新', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导入素材包失败', 'err')
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="tv3-row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h4 className="tv3-card-title">
            <span>跨设备素材库打包 & 冲突合并导入</span>
            <Badge tone="brand">电脑 ↔ 手机 dsh-go</Badge>
          </h4>
          <p className="tv3-card-sub" style={{ marginTop: 4 }}>
            导出包含全部角色卡（含头像）、世界书、写作预设、玩家人设与正则的便携包（自动剔除 API Key）；导入时先预览差异再合并。
          </p>
        </div>
        <div className="tv3-row" style={{ gap: 8 }}>
          <Button variant="secondary" size="sm" loading={exporting} onClick={() => void handleExportBundle()}>
            <IconDownload size={14} />
            <span>导出跨端素材包</span>
          </Button>
          <Button variant="primary" size="sm" loading={importing} onClick={() => fileRef.current?.click()}>
            <IconUpload size={14} />
            <span>选择素材包导入</span>
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void handlePickFile(file)
            }}
          />
        </div>
      </div>

      <div className="tv3-grid-2">
        <Field label="同名/同 ID 冲突策略">
          <select
            className="tv3-select"
            value={strategy}
            onChange={(e) => {
              const next = e.target.value as BundleConflictStrategy
              setStrategy(next)
              if (pendingBundle) void runDryRun(pendingBundle, next, includeConfig)
            }}
          >
            <option value="skip">跳过已有（最安全，仅增量补全）</option>
            <option value="rename">保留两者（导入项自动追加「(导入)」后缀）</option>
            <option value="overwrite">覆盖本地同名项</option>
          </select>
        </Field>
        <div className="tv3-toggle-row" style={{ alignSelf: 'end' }}>
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">同时同步全局偏好开关</span>
            <span className="tv3-toggle-desc">绝不覆盖本机摘要 API Key</span>
          </div>
          <Toggle
            checked={includeConfig}
            onChange={(next) => {
              setIncludeConfig(next)
              if (pendingBundle) void runDryRun(pendingBundle, strategy, next)
            }}
          />
        </div>
      </div>

      {preview && (
        <div className={`tv3-banner ${preview.dryRun ? 'tv3-banner-brand' : 'tv3-banner-ok'}`}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
            <div className="tv3-row-between">
              <strong>
                {preview.dryRun ? `导入预览：${pendingFileName}` : '导入完成'}
              </strong>
              {preview.dryRun && pendingBundle !== null && (
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={importing}
                    onClick={() => void handleConfirmImport()}
                  >
                    确认写入素材库
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setPendingBundle(null)
                      setPreview(null)
                    }}
                  >
                    取消
                  </Button>
                </div>
              )}
            </div>
            <div style={{ fontSize: 12.5, lineHeight: 1.6 }}>
              <div>{summarizeCounts('角色卡', preview.counts.cards)}</div>
              <div>{summarizeCounts('世界书', preview.counts.worldbooks)}</div>
              <div>{summarizeCounts('写作预设', preview.counts.presets)}</div>
              <div>{summarizeCounts('玩家人设', preview.counts.personas)}</div>
              <div>{summarizeCounts('全局正则', preview.counts.regexRules)}</div>
              {preview.configUpdated && <div>全局开关配置：将合并更新（保留本机 API Key）</div>}
              {preview.warnings.length > 0 && (
                <div style={{ marginTop: 4 }}>提示：{preview.warnings.join('；')}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
