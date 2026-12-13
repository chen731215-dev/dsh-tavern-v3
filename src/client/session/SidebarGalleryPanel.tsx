/**
 * Right Sidebar Tab: ComfyUI Illustration Generator & Session Gallery.
 */

import { useEffect, useState } from 'react'
import type { ComfyUiConfig, ComfyUiWorkflowMode, GalleryImageRecord } from '../../core/types'
import { api } from '../api'
import { IconExternal, IconPlay, IconRefresh, IconTrash } from '../components/Icons'
import { Button, EmptyState, Field } from '../components/ui'
import { tavernStore, useTavernStore } from '../store'
import { GalleryMediaPreviewModal, isVideoGalleryItem } from './GalleryMediaPreviewModal'

export interface SidebarGalleryPanelProps {
  sessionId: string
  cardName?: string
  cardAppearance?: string
  comfy?: ComfyUiConfig
}

const QUICK_SIZES: Array<{ label: string; width: number; height: number }> = [
  { label: '1:1', width: 1024, height: 1024 },
  { label: '竖版', width: 832, height: 1216 },
  { label: '横版', width: 1216, height: 832 },
]

export function SidebarGalleryPanel({
  sessionId,
  cardName,
  cardAppearance,
  comfy,
}: SidebarGalleryPanelProps) {
  const store = useTavernStore()
  const images = store.galleries.get(sessionId) ?? []

  const [prompt, setPrompt] = useState('')
  const [sizeIdx, setSizeIdx] = useState(0)
  const [qualityMode, setQualityMode] = useState<'turbo' | 'standard'>(
    comfy?.workflowMode === 'qwen-image-2.1-standard' ? 'standard' : 'turbo',
  )
  const [generating, setGenerating] = useState(false)
  const [generatingVideo, setGeneratingVideo] = useState(false)
  const [loadingList, setLoadingList] = useState(false)
  const [preview, setPreview] = useState<GalleryImageRecord | null>(null)
  const [previewPanel, setPreviewPanel] = useState<'none' | 'edit' | 'video'>('none')

  const openPreview = (item: GalleryImageRecord, panel: 'none' | 'edit' | 'video' = 'none') => {
    setPreview(item)
    setPreviewPanel(panel)
  }

  useEffect(() => {
    setLoadingList(true)
    void tavernStore.loadGallery(sessionId, false).finally(() => setLoadingList(false))
  }, [sessionId])

  const selectedSize = QUICK_SIZES[sizeIdx] ?? {
    width: comfy?.width ?? 1024,
    height: comfy?.height ?? 1024,
  }

  const resolvedWorkflowMode: ComfyUiWorkflowMode =
    comfy?.workflowMode === 'custom'
      ? 'custom'
      : qualityMode === 'standard'
        ? 'qwen-image-2.1-standard'
        : 'qwen-image-2.1-turbo'

  const runGenerate = async (mode: 'manual' | 'latest', customPrompt?: string) => {
    if (mode === 'manual' && !(customPrompt ?? prompt).trim()) {
      tavernStore.toast('请输入画面描述，或点击「按最新剧情生图」', 'err')
      return
    }
    setGenerating(true)
    try {
      const res = await api.generateComfyUiImage({
        sessionId,
        prompt: mode === 'manual' ? (customPrompt ?? prompt).trim() : undefined,
        workflowMode: resolvedWorkflowMode,
        width: selectedSize.width,
        height: selectedSize.height,
      })
      tavernStore.prependGalleryImage(sessionId, res.image)
      tavernStore.toast(`插图已生成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : 'ComfyUI 生图失败', 'err')
    } finally {
      setGenerating(false)
    }
  }

  const runTextToVideo = async () => {
    setGeneratingVideo(true)
    try {
      const res = await api.generateComfyUiVideo({
        sessionId,
        prompt: prompt.trim() || undefined,
        width: comfy?.videoWidth ?? 512,
        height: comfy?.videoHeight ?? 512,
        frames: comfy?.videoFrames ?? 49,
        steps: comfy?.videoSteps ?? 16,
        fps: comfy?.videoFps ?? 24,
      })
      tavernStore.prependGalleryImage(sessionId, res.video)
      setPreview(res.video)
      tavernStore.toast(`视频已生成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : 'ComfyUI 视频生成失败', 'err')
    } finally {
      setGeneratingVideo(false)
    }
  }

  const handleDelete = async (img: GalleryImageRecord) => {
    try {
      const res = await api.deleteSessionGalleryImage(sessionId, img.id)
      tavernStore.setGalleryImages(sessionId, res.images)
      if (preview?.id === img.id) setPreview(null)
      tavernStore.toast('已删除插图', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
    }
  }

  const enabled = comfy?.enabled === true

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {!enabled && (
        <div className="tv3-banner tv3-banner-warn">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
            <span>尚未启用本地 ComfyUI 生图开关（仍可先去工作台测试连接并开启）。</span>
            <div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => tavernStore.openWorkspaceTab('rules', 'comfyui')}
              >
                <IconExternal size={13} />
                <span>打开 ComfyUI 配置</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="tv3-row-between" style={{ flexWrap: 'wrap', gap: 6 }}>
          <strong style={{ fontSize: 12.5 }}>本地 ComfyUI 生图 / 视频</strong>
          <div className="tv3-row" style={{ gap: 4 }}>
            {comfy?.workflowMode !== 'custom' && (
              <>
                <Button
                  variant={qualityMode === 'turbo' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => setQualityMode('turbo')}
                >
                  8步极速
                </Button>
                <Button
                  variant={qualityMode === 'standard' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => setQualityMode('standard')}
                >
                  25步高精
                </Button>
              </>
            )}
            {QUICK_SIZES.map((s, idx) => (
              <Button
                key={s.label}
                variant={sizeIdx === idx ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setSizeIdx(idx)}
              >
                {s.label}
              </Button>
            ))}
          </div>
        </div>

        <Field
          label="自定义画面描述（中文直出）"
          hint={
            cardAppearance
              ? `已自动关联「${cardName || '角色'}」外貌锚点`
              : '可在角色卡编辑页填写「角色外貌锚点」锁定人物形象'
          }
        >
          <textarea
            className="tv3-textarea"
            rows={3}
            placeholder="留空点击下方「按最新剧情生图」，或直接写场景/构图描述…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </Field>

        <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <Button
            variant="primary"
            size="sm"
            loading={generating}
            onClick={() => void runGenerate(prompt.trim() ? 'manual' : 'latest')}
          >
            <IconPlay size={13} />
            <span>{prompt.trim() ? '按描述生图' : '按最新剧情生图'}</span>
          </Button>
          {prompt.trim() && (
            <Button
              variant="secondary"
              size="sm"
              loading={generating}
              onClick={() => void runGenerate('latest')}
            >
              <span>按最新剧情生图</span>
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={generating}
            onClick={() =>
              tavernStore.openIllustrateStudio({
                sessionId,
                initialMode: 'single',
              })
            }
          >
            <span>选段 / 批量</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={generating}
            onClick={() =>
              tavernStore.openIllustrateStudio({
                sessionId,
                initialMode: 'grid4',
              })
            }
          >
            <span>四格漫画</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={generating}
            onClick={() =>
              tavernStore.openIllustrateStudio({
                sessionId,
                initialMode: 'grid9',
              })
            }
          >
            <span>九格漫画</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={generatingVideo}
            disabled={generating}
            onClick={() => void runTextToVideo()}
          >
            <span>{generatingVideo ? '生成视频中…' : '文生视频'}</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => tavernStore.openWorkspaceTab('rules', 'comfyui')}
          >
            <span>配置</span>
          </Button>
        </div>
      </div>

      <div className="tv3-row-between">
        <span className="tv3-section-label" style={{ margin: 0 }}>
          本局插画画廊（{images.length}）
        </span>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          loading={loadingList}
          title="刷新画廊"
          onClick={() => {
            setLoadingList(true)
            void tavernStore.loadGallery(sessionId, true).finally(() => setLoadingList(false))
          }}
        >
          <IconRefresh size={13} />
        </Button>
      </div>

      {images.length === 0 ? (
        <EmptyState
          title="暂无插图"
          description="点击上方「按最新剧情生图」，或在聊天回复下方点击「生成本轮插图」。"
        />
      ) : (
        <div className="tv3-comfy-sidebar-grid">
          {images.map((img) => {
            const isVid = isVideoGalleryItem(img)
            return (
              <div key={img.id} className="tv3-comfy-thumb">
                <div className="tv3-comfy-thumb-wrap" onClick={() => openPreview(img, 'none')}>
                  {isVid ? (
                    <video
                      src={img.url}
                      muted
                      preload="metadata"
                      playsInline
                      className="tv3-comfy-thumb-img"
                    />
                  ) : (
                    <img
                      src={img.url}
                      alt={img.messageSnippet || '剧情插图'}
                      loading="lazy"
                      className="tv3-comfy-thumb-img"
                    />
                  )}
                  {isVid && <span className="tv3-comfy-video-tag">视频</span>}
                </div>
                <div className="tv3-comfy-thumb-foot">
                  <span className="tv3-comfy-thumb-meta">
                    {img.width}×{img.height}
                    {img.durationSec ? ` · ${img.durationSec.toFixed(1)}s` : ''}
                  </span>
                  <div className="tv3-row" style={{ gap: 2 }}>
                    {!isVid && (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          title="局部修图（修手修脚/改细节）"
                          onClick={() => openPreview(img, 'edit')}
                        >
                          修图
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          title="Wan 2.2 图生视频"
                          onClick={() => openPreview(img, 'video')}
                        >
                          转视频
                        </Button>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      aria-label="删除"
                      onClick={() => void handleDelete(img)}
                    >
                      <IconTrash size={12} />
                    </Button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <GalleryMediaPreviewModal
        sessionId={sessionId}
        item={preview}
        initialPanel={previewPanel}
        comfy={comfy}
        busy={generating}
        onClose={() => {
          setPreview(null)
          setPreviewPanel('none')
        }}
        onSelectItem={(next) => {
          setPreview(next)
          setPreviewPanel('none')
        }}
        onDelete={handleDelete}
        onReroll={(item) => {
          const text = item.messageSnippet || item.prompt
          setPreview(null)
          setPreviewPanel('none')
          void runGenerate('manual', text)
        }}
      />
    </div>
  )
}
