/**
 * Workspace Sub-tab: Local ComfyUI Illustration Settings & Live Test Runner.
 */

import { useState } from 'react'
import type { ComfyUiStatusResponse } from '../../core/api-contract'
import type { ComfyUiConfig, GalleryImageRecord } from '../../core/types'
import { api } from '../api'
import { IconPlay, IconRefresh } from '../components/Icons'
import { Badge, Button, CollapsibleCard, Field, Toggle } from '../components/ui'
import { tavernStore } from '../store'

export interface ComfyUiSettingsPanelProps {
  comfy: ComfyUiConfig
  onPatch: (patch: Partial<ComfyUiConfig>) => void
  onSaveNow?: () => Promise<void>
  dirty?: boolean
}

const SIZE_PRESETS: Array<{ label: string; width: number; height: number }> = [
  { label: '1024×1024 方形', width: 1024, height: 1024 },
  { label: '832×1216 竖版立绘', width: 832, height: 1216 },
  { label: '1216×832 横版剧照', width: 1216, height: 832 },
  { label: '768×1024 轻快竖版', width: 768, height: 1024 },
]

export function ComfyUiSettingsPanel({
  comfy,
  onPatch,
  onSaveNow,
  dirty,
}: ComfyUiSettingsPanelProps) {
  const [status, setStatus] = useState<ComfyUiStatusResponse | null>(null)
  const [probing, setProbing] = useState(false)
  const [testPrompt, setTestPrompt] = useState(
    '暖色灯光下的奇幻酒馆木桌旁，一位银发女冒险者端着琥珀色麦酒微笑回眸，电影级光影，精致二次元厚涂插画',
  )
  const [testing, setTesting] = useState(false)
  const [testImage, setTestImage] = useState<{ image: GalleryImageRecord; elapsedMs: number } | null>(null)

  const handleProbe = async () => {
    setProbing(true)
    try {
      const res = await api.getComfyUiStatus(comfy.baseUrl)
      setStatus(res)
      if (res.connected) {
        const gpu = res.devices[0]
        tavernStore.toast(
          `已连接 ComfyUI ${res.comfyuiVersion || ''}${gpu ? ` · ${gpu.name}` : ''}`,
          'ok',
        )
      } else {
        tavernStore.toast(res.error || '未能连接到本地 ComfyUI', 'err')
      }
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '连接检测失败', 'err')
    } finally {
      setProbing(false)
    }
  }

  const handleTestRender = async () => {
    if (!testPrompt.trim()) {
      tavernStore.toast('请输入测试画面描述', 'err')
      return
    }
    setTesting(true)
    try {
      if (dirty && onSaveNow) {
        await onSaveNow()
      }
      const res = await api.generateComfyUiImage({
        sessionId: '__test__',
        prompt: testPrompt.trim(),
        negativePrompt: comfy.negativePrompt,
        width: comfy.width,
        height: comfy.height,
        useLlmRefine: false,
      })
      setTestImage({ image: res.image, elapsedMs: res.elapsedMs })
      tavernStore.toast(`测试出图完成（耗时 ${(res.elapsedMs / 1000).toFixed(1)} 秒）`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '测试出图失败', 'err')
    } finally {
      setTesting(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="tv3-row-between">
          <div>
            <h4 className="tv3-card-title">本地 ComfyUI 剧情插图对接</h4>
            <p className="tv3-card-sub">
              直接调用本机 ComfyUI API（默认内置 Qwen-Image 2.1 Turbo 8 步中文工作流），通过同源代理展示并缓存插图，不修改 DSH 原始会话日志。
            </p>
          </div>
          <Toggle
            checked={comfy.enabled}
            label="启用本地 ComfyUI 生图"
            onChange={(enabled) => onPatch({ enabled })}
          />
        </div>

        <div className="tv3-grid-2">
          <Field label="ComfyUI 服务地址" hint="默认本机 http://127.0.0.1:8188">
            <div className="tv3-row" style={{ gap: 8 }}>
              <input
                className="tv3-input"
                style={{ flex: 1 }}
                value={comfy.baseUrl}
                onChange={(e) => onPatch({ baseUrl: e.target.value })}
                placeholder="http://127.0.0.1:8188"
              />
              <Button variant="secondary" size="sm" loading={probing} onClick={() => void handleProbe()}>
                <IconRefresh size={13} />
                <span>测试连接</span>
              </Button>
            </div>
          </Field>

          <Field label="工作流模式" hint="Qwen-Image 2.1 Turbo 原生支持中文自然语言">
            <select
              className="tv3-select"
              value={comfy.workflowMode}
              onChange={(e) =>
                onPatch({
                  workflowMode: e.target.value === 'custom' ? 'custom' : 'qwen-image-2.1-turbo',
                })
              }
            >
              <option value="qwen-image-2.1-turbo">内置 Qwen-Image 2.1 Turbo（推荐 · 8 步原生中文）</option>
              <option value="custom">自定义 ComfyUI API 工作流 JSON（扩展 Flux / SDXL / LoRA）</option>
            </select>
          </Field>
        </div>

        {status && (
          <div className={`tv3-banner ${status.connected ? 'tv3-banner-brand' : 'tv3-banner-warn'}`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <Badge tone={status.connected ? 'success' : 'danger'}>
                  {status.connected ? '已连接' : '未连接'}
                </Badge>
                {status.comfyuiVersion && <Badge>ComfyUI {status.comfyuiVersion}</Badge>}
                {status.pytorchVersion && <Badge>{status.pytorchVersion}</Badge>}
                {status.devices[0] && (
                  <Badge tone="brand">
                    {status.devices[0].name} · {Math.round(status.devices[0].vramTotalMb / 1024)}GB VRAM
                  </Badge>
                )}
              </div>
              {status.error && <span style={{ fontSize: 12 }}>{status.error}</span>}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="tv3-row-between">
            <div>
              <div style={{ fontSize: 13, fontWeight: 500 }}>在酒馆剧情回复下方显示「生成插图」按钮</div>
              <div className="tv3-field-hint">仅在开启酒馆的会话中显示；普通/编程会话零干扰。</div>
            </div>
            <Toggle
              checked={comfy.showMessageButton}
              label="显示消息内生图按钮"
              onChange={(showMessageButton) => onPatch({ showMessageButton })}
            />
          </div>

          <div className="tv3-row-between">
            <div>
              <div style={{ fontSize: 13, fontWeight: 500 }}>自动附加角色卡「外貌锚点」词</div>
              <div className="tv3-field-hint">在角色卡详情页填写角色发色/瞳色/穿搭，多张剧情插图人物更稳定。</div>
            </div>
            <Toggle
              checked={comfy.includeCardAppearance}
              label="附加角色卡外貌锚点"
              onChange={(includeCardAppearance) => onPatch({ includeCardAppearance })}
            />
          </div>

          <div className="tv3-row-between">
            <div>
              <div style={{ fontSize: 13, fontWeight: 500 }}>用记忆总结模型自动提炼分镜画面词（可选）</div>
              <div className="tv3-field-hint">关闭时直接用中文剧情 + 外貌词出图（零额外 API 费用）；开启后复用「记忆总结模型」润色构图。</div>
            </div>
            <Toggle
              checked={comfy.useLlmPromptRefine}
              label="LLM 润色画面提示词"
              onChange={(useLlmPromptRefine) => onPatch({ useLlmPromptRefine })}
            />
          </div>
        </div>

        <Field label="默认画幅尺寸">
          <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
            {SIZE_PRESETS.map((p) => {
              const active = comfy.width === p.width && comfy.height === p.height
              return (
                <Button
                  key={p.label}
                  variant={active ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => onPatch({ width: p.width, height: p.height })}
                >
                  {p.label}
                </Button>
              )
            })}
          </div>
          <div className="tv3-grid-3">
            <Field label="宽度 (px)">
              <input
                type="number"
                step={64}
                min={512}
                max={2048}
                className="tv3-input"
                value={comfy.width}
                onChange={(e) => onPatch({ width: Number(e.target.value) || 1024 })}
              />
            </Field>
            <Field label="高度 (px)">
              <input
                type="number"
                step={64}
                min={512}
                max={2048}
                className="tv3-input"
                value={comfy.height}
                onChange={(e) => onPatch({ height: Number(e.target.value) || 1024 })}
              />
            </Field>
            <Field label="等待超时 (秒)">
              <input
                type="number"
                min={15}
                max={600}
                className="tv3-input"
                value={comfy.timeoutSec}
                onChange={(e) => onPatch({ timeoutSec: Number(e.target.value) || 120 })}
              />
            </Field>
          </div>
        </Field>

        <div className="tv3-grid-2">
          <Field label="全局画风前缀" hint="会拼接在每次生图提示词最前方">
            <textarea
              className="tv3-textarea"
              rows={3}
              value={comfy.stylePrefix}
              onChange={(e) => onPatch({ stylePrefix: e.target.value })}
            />
          </Field>
          <Field label="全局负面提示词" hint="避免畸形、低画质或水印">
            <textarea
              className="tv3-textarea"
              rows={3}
              value={comfy.negativePrompt}
              onChange={(e) => onPatch({ negativePrompt: e.target.value })}
            />
          </Field>
        </div>

        {comfy.workflowMode === 'qwen-image-2.1-turbo' ? (
          <CollapsibleCard title="高级：内置 Qwen-Image 2.1 模型文件名配置" defaultOpen={false}>
            <div className="tv3-grid-3">
              <Field label="Diffusion / UNET 模型">
                <input
                  className="tv3-input"
                  value={comfy.unetName}
                  onChange={(e) => onPatch({ unetName: e.target.value })}
                />
              </Field>
              <Field label="Text Encoder (CLIP)">
                <input
                  className="tv3-input"
                  value={comfy.clipName}
                  onChange={(e) => onPatch({ clipName: e.target.value })}
                />
              </Field>
              <Field label="VAE 模型">
                <input
                  className="tv3-input"
                  value={comfy.vaeName}
                  onChange={(e) => onPatch({ vaeName: e.target.value })}
                />
              </Field>
            </div>
          </CollapsibleCard>
        ) : (
          <Field
            label="自定义 ComfyUI API 工作流 JSON"
            hint="在 ComfyUI 中点击 Workflow → Export (API) 导出后粘贴；支持 {{prompt}}、{{negative_prompt}}、{{width}}、{{height}}、{{seed}} 占位符（未写占位符时会自动注入主提示词与种子节点）。"
          >
            <textarea
              className="tv3-textarea tv3-code"
              rows={10}
              placeholder='{"1": {"class_type": "...", "inputs": {...}}}'
              value={comfy.customWorkflowJson}
              onChange={(e) => onPatch({ customWorkflowJson: e.target.value })}
            />
          </Field>
        )}
      </div>

      <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="tv3-row-between">
          <div>
            <h4 className="tv3-card-title">快速测试出图</h4>
            <p className="tv3-card-sub">验证本地 ComfyUI 与同源图片代理链路是否畅通（首次加载模型约需 10–30 秒）。</p>
          </div>
          <Button variant="primary" size="sm" loading={testing} onClick={() => void handleTestRender()}>
            <IconPlay size={13} />
            <span>立即测试生图</span>
          </Button>
        </div>

        <Field label="测试画面描述">
          <textarea
            className="tv3-textarea"
            rows={2}
            value={testPrompt}
            onChange={(e) => setTestPrompt(e.target.value)}
          />
        </Field>

        {testImage && (
          <div className="tv3-comfy-preview">
            <img
              src={testImage.image.url}
              alt="ComfyUI 测试出图"
              className="tv3-comfy-img"
            />
            <div className="tv3-field-hint">
              生成成功 · {testImage.image.width}×{testImage.image.height} · Seed {testImage.image.seed} · 耗时{' '}
              {(testImage.elapsedMs / 1000).toFixed(1)}s
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
