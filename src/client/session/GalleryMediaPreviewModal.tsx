/**
 * Gallery Media Preview Modal:
 *  - Full-size Image & HTML5 Video (<video controls loop>) preview
 *  - Built-in Qwen-Image 2.1 Turbo Surgical Local Edit ("修手修脚/局部改图")
 *  - Built-in Wan 2.2 TI2V-5B Image-to-Video ("转动态视频")
 */

import { useEffect, useState } from 'react'
import type { ComfyUiConfig, GalleryImageRecord } from '../../core/types'
import { api } from '../api'
import { IconPlay, IconTrash } from '../components/Icons'
import { Badge, Button, Field, Modal } from '../components/ui'
import { tavernStore } from '../store'

export interface GalleryMediaPreviewModalProps {
  sessionId: string
  item: GalleryImageRecord | null
  initialPanel?: 'none' | 'edit' | 'video'
  comfy?: ComfyUiConfig
  busy?: boolean
  onClose: () => void
  onSelectItem: (next: GalleryImageRecord) => void
  onDelete: (item: GalleryImageRecord) => Promise<void>
  onReroll: (item: GalleryImageRecord) => void
}

const EDIT_PRESETS: Array<{ label: string; prompt: string }> = [
  {
    label: '修左/右脚解剖',
    prompt:
      '保持人物面部、发型、姿势、服装、光影和背景完全不变，只修正她的脚部，改为解剖结构自然正确的左脚与右脚，大脚趾在内侧，五趾数量和透视自然准确',
  },
  {
    label: '修正手指细节',
    prompt:
      '保持人物面部、服装、构图和背景完全不变，只修正手部与手指，改为自然准确的五指解剖结构，消除多余或畸形手指',
  },
  {
    label: '微调神态表情',
    prompt: '保持人物服装、姿势、发型和背景完全不变，将她的表情改为温柔含蓄的浅笑，眼神柔和自然',
  },
  {
    label: '修改服饰/配饰',
    prompt: '保持人物面部、发型、姿势和背景完全不变，将她身上的主要配饰改为精致的红宝石与鎏金材质',
  },
]

const VIDEO_MOTION_PRESETS: Array<{ label: string; prompt: string }> = [
  {
    label: '眨眼呼吸+发丝飘动',
    prompt:
      '人物微微眨眼、自然轻缓呼吸，长发与衣袂随微风轻轻晃动，周围暖色光影柔和摇曳，电影级平滑镜头运动',
  },
  {
    label: '微笑+缓慢推镜',
    prompt: '人物露出一抹温柔浅笑，目光自然看向镜头，镜头缓慢平稳向前推进，光影质感细腻流畅',
  },
  {
    label: '回眸转身+氛围光',
    prompt: '人物优雅地轻轻侧身回眸，披风与发丝随之飘动，背景灯火与尘埃粒子轻柔浮动',
  },
]

const VIDEO_QUALITY_PRESETS: Array<{ label: string; width: number; height: number; frames: number; steps: number }> = [
  { label: '512×512 · 33帧 (极速)', width: 512, height: 512, frames: 33, steps: 12 },
  { label: '512×512 · 49帧 (推荐)', width: 512, height: 512, frames: 49, steps: 16 },
  { label: '640×640 · 49帧 (清晰)', width: 640, height: 640, frames: 49, steps: 16 },
]

export function isVideoGalleryItem(item: GalleryImageRecord): boolean {
  return item.mediaKind === 'video' || /\.(?:mp4|webm)$/i.test(item.fileName)
}

export function GalleryMediaPreviewModal({
  sessionId,
  item,
  initialPanel = 'none',
  comfy,
  busy,
  onClose,
  onSelectItem,
  onDelete,
  onReroll,
}: GalleryMediaPreviewModalProps) {
  const [panelMode, setPanelMode] = useState<'none' | 'edit' | 'video'>(initialPanel)
  const [editPrompt, setEditPrompt] = useState('')
  const [editRes, setEditRes] = useState<number>(comfy?.editResolution ?? 768)
  const [editing, setEditing] = useState(false)

  const [videoPrompt, setVideoPrompt] = useState(VIDEO_MOTION_PRESETS[0]!.prompt)
  const [videoPresetIdx, setVideoPresetIdx] = useState(0)
  const [renderingVideo, setRenderingVideo] = useState(false)

  useEffect(() => {
    setPanelMode(initialPanel)
    setEditRes(comfy?.editResolution ?? 768)
  }, [item?.id, initialPanel, comfy?.editResolution])

  const isVideo = item ? isVideoGalleryItem(item) : false
  const anyWorking = Boolean(busy || editing || renderingVideo)

  const handleRunEdit = async () => {
    if (!item || isVideo) return
    if (!editPrompt.trim()) {
      tavernStore.toast('请输入局部修改指令（也可点上方快捷预设）', 'err')
      return
    }
    setEditing(true)
    try {
      const res = await api.editComfyUiImage({
        sessionId,
        sourceImageId: item.id,
        prompt: editPrompt.trim(),
        resolution: editRes,
      })
      tavernStore.prependGalleryImage(sessionId, res.image)
      onSelectItem(res.image)
      setPanelMode('none')
      tavernStore.toast(`局部修图完成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '局部修图失败', 'err')
    } finally {
      setEditing(false)
    }
  }

  const handleRunI2v = async () => {
    if (!item || isVideo) return
    const preset = VIDEO_QUALITY_PRESETS[videoPresetIdx] ?? VIDEO_QUALITY_PRESETS[0]!
    setRenderingVideo(true)
    try {
      const res = await api.generateComfyUiVideo({
        sessionId,
        sourceImageId: item.id,
        prompt: videoPrompt.trim() || VIDEO_MOTION_PRESETS[0]!.prompt,
        width: preset.width,
        height: preset.height,
        frames: preset.frames,
        steps: preset.steps,
        fps: comfy?.videoFps ?? 24,
      })
      tavernStore.prependGalleryImage(sessionId, res.video)
      onSelectItem(res.video)
      setPanelMode('none')
      tavernStore.toast(`动态视频已生成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '图生视频失败', 'err')
    } finally {
      setRenderingVideo(false)
    }
  }

  return (
    <Modal
      open={Boolean(item)}
      title={isVideo ? '动态视频预览' : '插图详情预览'}
      subtitle={
        item
          ? `${item.width}×${item.height}${item.durationSec ? ` · ${item.durationSec.toFixed(1)}s` : ''} · Seed ${item.seed}`
          : undefined
      }
      size="lg"
      onClose={onClose}
      footer={
        item && (
          <div className="tv3-row-between" style={{ width: '100%', flexWrap: 'wrap', gap: 6 }}>
            <Button variant="danger" size="sm" disabled={anyWorking} onClick={() => void onDelete(item)}>
              <IconTrash size={13} />
              <span>删除</span>
            </Button>
            <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {!isVideo && (
                <>
                  <Button
                    variant={panelMode === 'edit' ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={anyWorking}
                    onClick={() => setPanelMode((m) => (m === 'edit' ? 'none' : 'edit'))}
                  >
                    <span>局部修图</span>
                  </Button>
                  <Button
                    variant={panelMode === 'video' ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={anyWorking}
                    onClick={() => setPanelMode((m) => (m === 'video' ? 'none' : 'video'))}
                  >
                    <span>转动态视频</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busy}
                    disabled={editing || renderingVideo}
                    onClick={() => onReroll(item)}
                  >
                    <span>换种子重画</span>
                  </Button>
                </>
              )}
              <Button variant="primary" size="sm" onClick={onClose}>
                关闭
              </Button>
            </div>
          </div>
        )
      }
    >
      {item && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {isVideo ? (
            <video
              key={item.id}
              src={item.url}
              controls
              loop
              playsInline
              className="tv3-comfy-img"
            />
          ) : (
            <img src={item.url} alt="插图大图" className="tv3-comfy-img" />
          )}

          <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 6 }}>
            <Badge tone="brand">
              {item.width}×{item.height}
            </Badge>
            {isVideo && <Badge tone="success">Wan 2.2 视频</Badge>}
            {item.workflowMode && !isVideo && <Badge>{item.workflowMode}</Badge>}
            {item.durationSec && <Badge>{item.durationSec.toFixed(1)}s</Badge>}
            <Badge>Seed {item.seed}</Badge>
          </div>

          {panelMode === 'edit' && !isVideo && (
            <div className="tv3-card" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="tv3-row-between">
                <strong style={{ fontSize: 12.5 }}>Qwen-Image 2.1 Turbo 局部修图（修手修脚 / 改细节）</strong>
                <div className="tv3-row" style={{ gap: 4 }}>
                  <Button
                    size="sm"
                    variant={editRes === 768 ? 'primary' : 'ghost'}
                    onClick={() => setEditRes(768)}
                  >
                    768 极速
                  </Button>
                  <Button
                    size="sm"
                    variant={editRes === 1024 ? 'primary' : 'ghost'}
                    onClick={() => setEditRes(1024)}
                  >
                    1024 原清
                  </Button>
                </div>
              </div>
              <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 5 }}>
                {EDIT_PRESETS.map((p) => (
                  <Button key={p.label} size="sm" variant="secondary" onClick={() => setEditPrompt(p.prompt)}>
                    {p.label}
                  </Button>
                ))}
              </div>
              <textarea
                className="tv3-textarea"
                rows={3}
                placeholder="用中文描述要修改的局部，例如：保持面部、服装和背景完全不变，只把画反的左脚修正为正确的左脚…"
                value={editPrompt}
                onChange={(e) => setEditPrompt(e.target.value)}
              />
              <div className="tv3-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <Button size="sm" variant="ghost" disabled={editing} onClick={() => setPanelMode('none')}>
                  取消
                </Button>
                <Button size="sm" variant="primary" loading={editing} onClick={() => void handleRunEdit()}>
                  <IconPlay size={13} />
                  <span>{editing ? '修图中（约 1~2 分钟）…' : '立即局部修图'}</span>
                </Button>
              </div>
            </div>
          )}

          {panelMode === 'video' && !isVideo && (
            <div className="tv3-card" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong style={{ fontSize: 12.5 }}>Wan 2.2 TI2V-5B 图生视频（让当前插图动起来）</strong>
              <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 5 }}>
                {VIDEO_QUALITY_PRESETS.map((p, idx) => (
                  <Button
                    key={p.label}
                    size="sm"
                    variant={videoPresetIdx === idx ? 'primary' : 'secondary'}
                    onClick={() => setVideoPresetIdx(idx)}
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
              <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 5 }}>
                {VIDEO_MOTION_PRESETS.map((p) => (
                  <Button key={p.label} size="sm" variant="ghost" onClick={() => setVideoPrompt(p.prompt)}>
                    {p.label}
                  </Button>
                ))}
              </div>
              <textarea
                className="tv3-textarea"
                rows={2}
                placeholder="描述画面中的动态动作、表情变化和运镜…"
                value={videoPrompt}
                onChange={(e) => setVideoPrompt(e.target.value)}
              />
              <div className="tv3-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <Button size="sm" variant="ghost" disabled={renderingVideo} onClick={() => setPanelMode('none')}>
                  取消
                </Button>
                <Button size="sm" variant="primary" loading={renderingVideo} onClick={() => void handleRunI2v()}>
                  <IconPlay size={13} />
                  <span>{renderingVideo ? '视频生成中（约 2~5 分钟）…' : '生成动态视频'}</span>
                </Button>
              </div>
            </div>
          )}

          <Field label="使用提示词">
            <div className="tv3-field-hint" style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>
              {item.prompt}
            </div>
          </Field>
        </div>
      )}
    </Modal>
  )
}
