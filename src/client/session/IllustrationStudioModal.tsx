/**
 * Unified Illustration Studio Modal:
 *  1. 选段单图 — pick exact paragraph(s) from the story reply to illustrate
 *  2. 多批次生图 — batch variations (2/4/6/9) or per-selected-paragraph batch
 *  3. 四格漫画 (2×2) & 九格漫画 (3×3) — high-res per-panel rendering + automatic
 *     Canvas manga sheet compositing (with borders, numbers, optional Chinese captions),
 *     plus fast single-shot grid mode.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  buildSingleShotComicGridPrompt,
  buildStoryboardPanels,
  splitStoryIntoParagraphs,
} from '../../core/comfyui-workflow'
import type { GalleryImageRecord } from '../../core/types'
import { api } from '../api'
import { IconPlay, IconSparkles } from '../components/Icons'
import { Badge, Button, Field, Modal, PillTabs, Toggle } from '../components/ui'
import { composeComicSheetPng } from '../renderer/comic-composer'
import { tavernStore, useBootstrap, type IllustrateStudioRequest } from '../store'

type StudioMode = 'single' | 'batch' | 'grid4' | 'grid9'
type BatchStrategy = 'variations' | 'per-paragraph'
type ComicRenderMode = 'stitch' | 'single-shot'

interface EditablePanel {
  index: number
  prompt: string
  caption: string
}

const STUDIO_SIZES: Array<{ label: string; width: number; height: number }> = [
  { label: '768×768 轻快', width: 768, height: 768 },
  { label: '1024×1024 方形', width: 1024, height: 1024 },
  { label: '832×1216 竖版', width: 832, height: 1216 },
  { label: '1216×832 横版', width: 1216, height: 832 },
]

export function IllustrationStudioModal({
  request,
  onClose,
}: {
  request: IllustrateStudioRequest
  onClose: () => void
}) {
  const { bootstrap } = useBootstrap()
  const comfy = bootstrap?.config.comfyui

  const [mode, setMode] = useState<StudioMode>(request.initialMode ?? 'single')
  const [sourceText, setSourceText] = useState(request.messageText ?? '')
  const [loadingSource, setLoadingSource] = useState(false)

  const paragraphs = useMemo(() => splitStoryIntoParagraphs(sourceText), [sourceText])
  const [selectedIdx, setSelectedIdx] = useState<number[]>([])
  const [customPrompt, setCustomPrompt] = useState('')
  const [sizeIdx, setSizeIdx] = useState(1)

  // Batch controls
  const [batchCount, setBatchCount] = useState<number>(4)
  const [batchStrategy, setBatchStrategy] = useState<BatchStrategy>('variations')

  // Comic 4/9-panel controls
  const [comicRenderMode, setComicRenderMode] = useState<ComicRenderMode>('stitch')
  const [panels, setPanels] = useState<EditablePanel[]>([])
  const [comicTheme, setComicTheme] = useState<'light' | 'dark'>('light')
  const [showCaptions, setShowCaptions] = useState(true)
  const [showNumbers, setShowNumbers] = useState(true)
  const [keepSinglePanels, setKeepSinglePanels] = useState(false)
  const [comicTitle, setComicTitle] = useState('')
  const [splittingLlm, setSplittingLlm] = useState(false)

  // Execution state
  const [running, setRunning] = useState(false)
  const [progressText, setProgressText] = useState('')
  const [progressDone, setProgressDone] = useState(0)
  const [progressTotal, setProgressTotal] = useState(0)
  const [results, setResults] = useState<GalleryImageRecord[]>([])
  const cancelRef = useRef(false)

  // Load latest assistant reply paragraphs when opened from sidebar without messageText
  useEffect(() => {
    if (request.messageText && request.messageText.trim()) {
      setSourceText(request.messageText)
      return
    }
    setLoadingSource(true)
    void api
      .getSessionLatestParagraphs(request.sessionId)
      .then((res) => {
        if (res.rawText) setSourceText(res.rawText)
      })
      .catch(() => {})
      .finally(() => setLoadingSource(false))
  }, [request.sessionId, request.messageText])

  // Select all paragraphs by default once sourceText loads
  useEffect(() => {
    if (paragraphs.length > 0) {
      setSelectedIdx(paragraphs.map((_, i) => i))
    } else {
      setSelectedIdx([])
    }
  }, [paragraphs.length, sourceText])

  const selectedParagraphTexts = useMemo(() => {
    const picked = selectedIdx
      .filter((i) => i >= 0 && i < paragraphs.length)
      .sort((a, b) => a - b)
      .map((i) => paragraphs[i]!)
    return picked
  }, [paragraphs, selectedIdx])

  const joinedSelectedText = useMemo(() => {
    if (customPrompt.trim()) return customPrompt.trim()
    if (selectedParagraphTexts.length > 0) return selectedParagraphTexts.join('\n')
    return sourceText.trim()
  }, [customPrompt, selectedParagraphTexts, sourceText])

  // Auto-populate 4 or 9 storyboard panels when entering grid mode
  const panelCount: 4 | 9 = mode === 'grid9' ? 9 : 4
  useEffect(() => {
    if (mode === 'grid4' || mode === 'grid9') {
      const base = joinedSelectedText || sourceText
      setPanels(buildStoryboardPanels(base, panelCount))
      // For 9-panel stitch, default to lighter 768x768 cells so 9 images finish fast
      if (mode === 'grid9' && sizeIdx === 1) {
        setSizeIdx(0)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  const toggleParagraph = (idx: number) => {
    setSelectedIdx((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx].sort((a, b) => a - b),
    )
  }

  const handleRebuildStoryboard = async (useLlm: boolean) => {
    const base = joinedSelectedText || sourceText
    if (!base.trim()) {
      tavernStore.toast('请先勾选至少一段剧情或输入画面描述', 'err')
      return
    }
    if (!useLlm) {
      setPanels(buildStoryboardPanels(base, panelCount))
      tavernStore.toast(`已按所选剧情拆分为 ${panelCount} 格分镜`, 'ok')
      return
    }
    setSplittingLlm(true)
    try {
      const res = await api.buildComfyUiStoryboard({
        sessionId: request.sessionId,
        text: base,
        panelCount,
        useLlm: true,
      })
      setPanels(res.panels)
      tavernStore.toast(
        res.refinedByLlm
          ? `AI 已生成 ${panelCount} 格漫画分镜与字幕`
          : `未配置记忆总结模型，已使用本地规则拆分为 ${panelCount} 格`,
        res.refinedByLlm ? 'ok' : 'info',
      )
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '拆分分镜失败', 'err')
    } finally {
      setSplittingLlm(false)
    }
  }

  const chosenSize = STUDIO_SIZES[sizeIdx] ?? {
    width: comfy?.width ?? 1024,
    height: comfy?.height ?? 1024,
  }

  const handleRun = async () => {
    if (running) return
    cancelRef.current = false
    setRunning(true)
    setResults([])
    setProgressDone(0)

    try {
      // ── Mode 1: Single selected excerpt ───────────────────────────────────
      if (mode === 'single') {
        const text = joinedSelectedText
        if (!text) {
          tavernStore.toast('请先勾选段落或填写画面描述', 'err')
          return
        }
        setProgressTotal(1)
        setProgressText('正在根据所选段落生成插图…')
        const res = await api.generateComfyUiImage({
          sessionId: request.sessionId,
          prompt: customPrompt.trim() || undefined,
          messageText: customPrompt.trim() ? undefined : text,
          messageSig: request.messageSig,
          width: chosenSize.width,
          height: chosenSize.height,
        })
        tavernStore.prependGalleryImage(request.sessionId, res.image)
        setResults([res.image])
        setProgressDone(1)
        setProgressText(`生成完成（${(res.elapsedMs / 1000).toFixed(1)}s）`)
        tavernStore.toast(`选段插图已生成（${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok')
        return
      }

      // ── Mode 2: Multi-batch generation ────────────────────────────────────
      if (mode === 'batch') {
        const queue: Array<{ label: string; prompt?: string; messageText?: string }> = []
        if (batchStrategy === 'per-paragraph' && selectedParagraphTexts.length > 0) {
          for (let i = 0; i < selectedParagraphTexts.length; i++) {
            queue.push({
              label: `第 ${i + 1} 选中段`,
              messageText: selectedParagraphTexts[i],
            })
          }
        } else {
          const text = joinedSelectedText
          if (!text) {
            tavernStore.toast('请先勾选段落或填写画面描述', 'err')
            return
          }
          const count = Math.max(2, Math.min(9, batchCount))
          for (let i = 0; i < count; i++) {
            queue.push({
              label: `第 ${i + 1}/${count} 张抽卡`,
              prompt: customPrompt.trim() || undefined,
              messageText: customPrompt.trim() ? undefined : text,
            })
          }
        }

        setProgressTotal(queue.length)
        const produced: GalleryImageRecord[] = []
        for (let i = 0; i < queue.length; i++) {
          if (cancelRef.current) break
          const item = queue[i]!
          setProgressText(`正在绘制 ${i + 1} / ${queue.length}（${item.label}）…`)
          const res = await api.generateComfyUiImage({
            sessionId: request.sessionId,
            prompt: item.prompt,
            messageText: item.messageText,
            messageSig: request.messageSig,
            width: chosenSize.width,
            height: chosenSize.height,
          })
          tavernStore.prependGalleryImage(request.sessionId, res.image)
          produced.push(res.image)
          setResults([...produced])
          setProgressDone(i + 1)
        }
        const stopped = cancelRef.current
        setProgressText(
          stopped
            ? `已停止，共完成 ${produced.length} / ${queue.length} 张`
            : `批量出图完成（共 ${produced.length} 张）`,
        )
        tavernStore.toast(
          stopped ? `已停止，已保存 ${produced.length} 张插图` : `批量生成完成，共 ${produced.length} 张`,
          'ok',
        )
        return
      }

      // ── Mode 3 & 4: 4-Panel / 9-Panel Comic Grid ──────────────────────────
      const activePanels =
        panels.length === panelCount
          ? panels
          : buildStoryboardPanels(joinedSelectedText || sourceText, panelCount)

      if (comicRenderMode === 'single-shot') {
        setProgressTotal(1)
        setProgressText(`正在单图极速绘制 ${panelCount} 格漫画页…`)
        const singlePrompt = buildSingleShotComicGridPrompt(activePanels, panelCount)
        const res = await api.generateComfyUiImage({
          sessionId: request.sessionId,
          prompt: singlePrompt,
          messageSig: request.messageSig,
          width: chosenSize.width,
          height: chosenSize.height,
        })
        tavernStore.prependGalleryImage(request.sessionId, res.image)
        setResults([res.image])
        setProgressDone(1)
        setProgressText(`${panelCount} 格漫画单图生成完成（${(res.elapsedMs / 1000).toFixed(1)}s）`)
        tavernStore.toast(`${panelCount} 格漫画页已生成`, 'ok')
        return
      }

      // High-res stitch mode: render each panel sequentially, then stitch into manga sheet
      setProgressTotal(panelCount + 1)
      const panelImages: GalleryImageRecord[] = []
      for (let i = 0; i < panelCount; i++) {
        if (cancelRef.current) break
        const p = activePanels[i]!
        setProgressText(`正在绘制第 ${i + 1} / ${panelCount} 格分镜…`)
        const res = await api.generateComfyUiImage({
          sessionId: request.sessionId,
          prompt: p.prompt,
          width: chosenSize.width,
          height: chosenSize.height,
        })
        panelImages.push(res.image)
        if (keepSinglePanels) {
          tavernStore.prependGalleryImage(request.sessionId, res.image)
        }
        setResults([...panelImages])
        setProgressDone(i + 1)
      }

      if (cancelRef.current || panelImages.length < panelCount) {
        setProgressText(`已停止，共绘出 ${panelImages.length} / ${panelCount} 格`)
        tavernStore.toast(`已取消拼版（保留了已完成分镜）`, 'info')
        return
      }

      setProgressText(`正在排版合成高清 ${panelCount} 格漫画页…`)
      const composed = await composeComicSheetPng({
        grid: panelCount,
        theme: comicTheme,
        showCaptions,
        showNumbers,
        title: comicTitle.trim() || undefined,
        panels: panelImages.map((img, i) => ({
          imageUrl: img.url,
          index: i + 1,
          caption: activePanels[i]?.caption,
        })),
      })

      const savedComposite = await api.saveComfyUiComposite({
        sessionId: request.sessionId,
        fileBase64: composed.fileBase64,
        prompt: `${panelCount}格漫画拼版页：${activePanels.map((p) => `[${p.index}]${p.caption || p.prompt.slice(0, 24)}`).join(' / ')}`,
        width: composed.width,
        height: composed.height,
        messageSig: request.messageSig,
        messageSnippet: `${panelCount}格漫画页 · ${comicTitle.trim() || activePanels[0]?.caption || ''}`.slice(0, 120),
      })

      // Clean up intermediate single panels if user only wants the stitched comic sheet
      if (!keepSinglePanels) {
        for (const pImg of panelImages) {
          try {
            await api.deleteSessionGalleryImage(request.sessionId, pImg.id)
          } catch {
            // ignore cleanup failure
          }
        }
      }

      const freshGallery = await tavernStore.loadGallery(request.sessionId, true)
      if (!freshGallery.some((x) => x.id === savedComposite.image.id)) {
        tavernStore.prependGalleryImage(request.sessionId, savedComposite.image)
      }
      setResults([savedComposite.image, ...(keepSinglePanels ? panelImages : [])])
      setProgressDone(panelCount + 1)
      setProgressText(`${panelCount} 格漫画整页已合成并保存到本楼层与画廊！`)
      tavernStore.toast(`高清 ${panelCount} 格漫画页已生成！`, 'ok')
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生图失败'
      setProgressText(`出错：${msg}`)
      tavernStore.toast(msg, 'err')
    } finally {
      setRunning(false)
    }
  }

  return (
    <Modal
      open
      title="ComfyUI 选段 · 批量 · 漫画分镜工坊"
      subtitle="支持按段落精准选段生图、多批次抽卡/逐段生图、以及高清四格 (2×2) / 九格 (3×3) 漫画自动拼版"
      size="xl"
      onClose={() => {
        if (running) {
          cancelRef.current = true
        }
        onClose()
      }}
      footer={
        <div className="tv3-row-between" style={{ width: '100%' }}>
          <div className="tv3-row" style={{ gap: 8 }}>
            {STUDIO_SIZES.map((s, idx) => (
              <Button
                key={s.label}
                variant={sizeIdx === idx ? 'primary' : 'ghost'}
                size="sm"
                disabled={running}
                onClick={() => setSizeIdx(idx)}
              >
                {s.label}
              </Button>
            ))}
          </div>
          <div className="tv3-row" style={{ gap: 8 }}>
            {running && (
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  cancelRef.current = true
                  setProgressText('正在等待当前单张完成后停止…')
                }}
              >
                停止剩余任务
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onClose}>
              关闭
            </Button>
            <Button variant="primary" size="sm" loading={running} onClick={() => void handleRun()}>
              <IconPlay size={13} />
              <span>
                {mode === 'single'
                  ? '生成选段插图'
                  : mode === 'batch'
                    ? batchStrategy === 'per-paragraph'
                      ? `按 ${selectedParagraphTexts.length} 段逐段生图`
                      : `批量生成 ${batchCount} 张`
                    : comicRenderMode === 'stitch'
                      ? `逐格精绘并拼成 ${panelCount} 格漫画`
                      : `极速生成 ${panelCount} 格单图`}
              </span>
            </Button>
          </div>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <PillTabs<StudioMode>
          size="sm"
          value={mode}
          onChange={(next) => !running && setMode(next)}
          items={[
            { id: 'single', label: '选段单图' },
            { id: 'batch', label: '多批次生图' },
            { id: 'grid4', label: '四格漫画 (2×2)' },
            { id: 'grid9', label: '九格漫画 (3×3)' },
          ]}
        />

        {/* 1. Paragraph Picker */}
        <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="tv3-row-between">
            <div className="tv3-row" style={{ gap: 8 }}>
              <strong style={{ fontSize: 13 }}>选择文章段落</strong>
              <Badge tone="brand">
                已选 {selectedParagraphTexts.length} / {paragraphs.length} 段
              </Badge>
            </div>
            <div className="tv3-row" style={{ gap: 4 }}>
              <Button
                variant="ghost"
                size="sm"
                disabled={running || paragraphs.length === 0}
                onClick={() => setSelectedIdx(paragraphs.map((_, i) => i))}
              >
                全选
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={running || paragraphs.length === 0}
                onClick={() => setSelectedIdx(paragraphs.length > 0 ? [0] : [])}
              >
                仅首段
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={running || selectedIdx.length === 0}
                onClick={() => setSelectedIdx([])}
              >
                清空
              </Button>
            </div>
          </div>

          {loadingSource ? (
            <div className="tv3-field-hint">正在读取最新剧情回复段落…</div>
          ) : paragraphs.length === 0 ? (
            <div className="tv3-field-hint">未检测到可拆分段落，可在下方直接手写画面描述。</div>
          ) : (
            <div className="tv3-comfy-para-list">
              {paragraphs.map((p, idx) => {
                const checked = selectedIdx.includes(idx)
                return (
                  <label
                    key={idx}
                    className={`tv3-comfy-para-item ${checked ? 'tv3-comfy-para-picked' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={running}
                      onChange={() => toggleParagraph(idx)}
                    />
                    <span className="tv3-comfy-para-num">#{idx + 1}</span>
                    <span className="tv3-comfy-para-text">{p}</span>
                  </label>
                )
              })}
            </div>
          )}

          {(mode === 'single' || mode === 'batch') && (
            <Field
              label="自定义补充 / 覆盖画面词（留空则直接使用上面勾选的段落）"
              hint="提示：在角色卡详情页填好「外貌锚点」后会自动拼接，无需每张重复写外貌。"
            >
              <textarea
                className="tv3-textarea"
                rows={2}
                disabled={running}
                placeholder="可选：留空即按勾选段落直出，或手动改写镜头与细节…"
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
              />
            </Field>
          )}
        </div>

        {/* 2. Batch Options */}
        {mode === 'batch' && (
          <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="tv3-grid-2">
              <Field label="批次模式">
                <select
                  className="tv3-select"
                  disabled={running}
                  value={batchStrategy}
                  onChange={(e) =>
                    setBatchStrategy(e.target.value === 'per-paragraph' ? 'per-paragraph' : 'variations')
                  }
                >
                  <option value="variations">同段多批次抽卡（相同画面词 · 不同随机种子）</option>
                  <option value="per-paragraph">按选中段落逐段出图（每勾选 1 段生成 1 张）</option>
                </select>
              </Field>
              {batchStrategy === 'variations' && (
                <Field label="生成张数">
                  <div className="tv3-row" style={{ gap: 6 }}>
                    {[2, 4, 6, 9].map((n) => (
                      <Button
                        key={n}
                        variant={batchCount === n ? 'primary' : 'secondary'}
                        size="sm"
                        disabled={running}
                        onClick={() => setBatchCount(n)}
                      >
                        {n} 张
                      </Button>
                    ))}
                  </div>
                </Field>
              )}
            </div>
          </div>
        )}

        {/* 3. Comic 4-Panel / 9-Panel Workbench */}
        {(mode === 'grid4' || mode === 'grid9') && (
          <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="tv3-row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="tv3-row" style={{ gap: 8 }}>
                <strong style={{ fontSize: 13 }}>{panelCount} 格漫画分镜编辑</strong>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={running}
                  onClick={() => void handleRebuildStoryboard(false)}
                >
                  按勾选段落自动拆 {panelCount} 格
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={splittingLlm}
                  disabled={running}
                  onClick={() => void handleRebuildStoryboard(true)}
                >
                  <IconSparkles size={13} />
                  <span>AI 拆漫画分镜</span>
                </Button>
              </div>
              <select
                className="tv3-select"
                style={{ width: 'auto' }}
                disabled={running}
                value={comicRenderMode}
                onChange={(e) =>
                  setComicRenderMode(e.target.value === 'single-shot' ? 'single-shot' : 'stitch')
                }
              >
                <option value="stitch">高清逐格精绘 + 自动排版拼页（推荐 · 最清晰）</option>
                <option value="single-shot">极速单图直出 {panelCount} 格（1 次出图最快）</option>
              </select>
            </div>

            {comicRenderMode === 'stitch' && (
              <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 14, fontSize: 12.5 }}>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Toggle checked={showCaptions} disabled={running} onChange={setShowCaptions} />
                  <span>每格中文字幕</span>
                </div>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Toggle checked={showNumbers} disabled={running} onChange={setShowNumbers} />
                  <span>显示格号</span>
                </div>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <Toggle checked={keepSinglePanels} disabled={running} onChange={setKeepSinglePanels} />
                  <span>同时保留单格原图</span>
                </div>
                <div className="tv3-row" style={{ gap: 6 }}>
                  <span>纸面：</span>
                  <Button
                    variant={comicTheme === 'light' ? 'primary' : 'ghost'}
                    size="sm"
                    disabled={running}
                    onClick={() => setComicTheme('light')}
                  >
                    漫画白底
                  </Button>
                  <Button
                    variant={comicTheme === 'dark' ? 'primary' : 'ghost'}
                    size="sm"
                    disabled={running}
                    onClick={() => setComicTheme('dark')}
                  >
                    暗黑映画
                  </Button>
                </div>
                <input
                  className="tv3-input"
                  style={{ width: 200 }}
                  disabled={running}
                  placeholder="漫画页顶标题（可选）"
                  value={comicTitle}
                  onChange={(e) => setComicTitle(e.target.value)}
                />
              </div>
            )}

            <div className={mode === 'grid9' ? 'tv3-comfy-panel-grid-3' : 'tv3-comfy-panel-grid-2'}>
              {panels.map((p, idx) => (
                <div key={idx} className="tv3-comfy-panel-box">
                  <div className="tv3-row-between">
                    <Badge tone="brand">第 {idx + 1} 格</Badge>
                  </div>
                  <textarea
                    className="tv3-textarea"
                    rows={3}
                    disabled={running}
                    value={p.prompt}
                    placeholder="该格画面描述…"
                    onChange={(e) => {
                      const val = e.target.value
                      setPanels((prev) => prev.map((item, i) => (i === idx ? { ...item, prompt: val } : item)))
                    }}
                  />
                  {comicRenderMode === 'stitch' && showCaptions && (
                    <input
                      className="tv3-input"
                      disabled={running}
                      value={p.caption}
                      placeholder="该格中文字幕（留空则不显示）"
                      onChange={(e) => {
                        const val = e.target.value
                        setPanels((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, caption: val } : item)),
                        )
                      }}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 4. Progress & Live Output Preview */}
        {(progressText || results.length > 0) && (
          <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {progressText && (
              <div className="tv3-row-between">
                <span style={{ fontSize: 12.5, fontWeight: 500 }}>{progressText}</span>
                {progressTotal > 0 && (
                  <Badge tone={running ? 'brand' : 'success'}>
                    {progressDone} / {progressTotal}
                  </Badge>
                )}
              </div>
            )}
            {results.length > 0 && (
              <div className="tv3-comfy-result-grid">
                {results.map((img) => (
                  <div key={img.id} className="tv3-comfy-result-item">
                    <img src={img.url} alt="生成结果" className="tv3-comfy-result-img" />
                    <div className="tv3-field-hint" style={{ padding: '4px 6px' }}>
                      {img.width}×{img.height}
                      {img.seed ? ` · Seed ${img.seed}` : ' · 拼版整页'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
