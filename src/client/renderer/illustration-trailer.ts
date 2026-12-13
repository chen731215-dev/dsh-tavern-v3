/**
 * In-chat per-message illustration trailer (`data-tv3-trailer="1"`).
 *
 * Mounts a compact 1-click "生成本轮插图" action bar and renders persisted
 * ComfyUI illustrations bound to the message signature (`messageSig`).
 * Strictly pure DOM creation (zero `innerHTML`) and never mutates DSH logs.
 */

import type { GalleryImageRecord } from '../../core/types'
import { api } from '../api'
import { tavernStore } from '../store'

function isVideoRecord(item: GalleryImageRecord): boolean {
  return item.mediaKind === 'video' || /\.(?:mp4|webm)$/i.test(item.fileName)
}

function openMediaPreview(
  sessionId: string,
  img: GalleryImageRecord,
  initialPanel: 'none' | 'edit' | 'video' = 'none',
): void {
  tavernStore.openMediaPreview({ sessionId, item: img, initialPanel })
}

export function mountIllustrationTrailer(
  container: HTMLElement,
  opts: {
    sessionId: string
    messageText: string
    messageSig: string
  },
): () => void {
  const { sessionId, messageText, messageSig } = opts
  const host = document.createElement('div')
  host.className = 'tv3-illus-host'
  host.dataset.tv3Trailer = '1'

  const galleryWrap = document.createElement('div')
  galleryWrap.className = 'tv3-illus-grid'

  const bar = document.createElement('div')
  bar.className = 'tv3-illus-bar'

  const genBtn = document.createElement('button')
  genBtn.type = 'button'
  genBtn.className = 'tv3-illus-btn'

  const studioBtn = document.createElement('button')
  studioBtn.type = 'button'
  studioBtn.className = 'tv3-illus-btn'
  studioBtn.textContent = '选段 / 批量'
  studioBtn.addEventListener('click', () => {
    tavernStore.openIllustrateStudio({
      sessionId,
      messageText,
      messageSig,
      initialMode: 'single',
    })
  })

  const grid4Btn = document.createElement('button')
  grid4Btn.type = 'button'
  grid4Btn.className = 'tv3-illus-btn'
  grid4Btn.textContent = '四格漫画'
  grid4Btn.addEventListener('click', () => {
    tavernStore.openIllustrateStudio({
      sessionId,
      messageText,
      messageSig,
      initialMode: 'grid4',
    })
  })

  const grid9Btn = document.createElement('button')
  grid9Btn.type = 'button'
  grid9Btn.className = 'tv3-illus-btn'
  grid9Btn.textContent = '九格漫画'
  grid9Btn.addEventListener('click', () => {
    tavernStore.openIllustrateStudio({
      sessionId,
      messageText,
      messageSig,
      initialMode: 'grid9',
    })
  })

  const videoBtn = document.createElement('button')
  videoBtn.type = 'button'
  videoBtn.className = 'tv3-illus-btn'
  videoBtn.textContent = '生成视频'

  const statusSpan = document.createElement('span')
  statusSpan.className = 'tv3-illus-status'

  bar.appendChild(genBtn)
  bar.appendChild(studioBtn)
  bar.appendChild(grid4Btn)
  bar.appendChild(grid9Btn)
  bar.appendChild(videoBtn)
  bar.appendChild(statusSpan)
  host.appendChild(galleryWrap)
  host.appendChild(bar)
  container.appendChild(host)

  let generating = false
  let generatingVideo = false
  let disposed = false

  const renderMatchingImages = () => {
    if (disposed) return
    const all = tavernStore.getSnapshot().galleries.get(sessionId) ?? []
    const matched = all.filter((item) => item.messageSig === messageSig)

    galleryWrap.replaceChildren()
    galleryWrap.style.display = matched.length > 0 ? 'flex' : 'none'

    for (const img of matched) {
      const isVid = isVideoRecord(img)
      const card = document.createElement('div')
      card.className = 'tv3-illus-card'

      const mediaWrap = document.createElement('div')
      mediaWrap.className = 'tv3-illus-media-wrap'

      if (isVid) {
        const vid = document.createElement('video')
        vid.src = img.url
        vid.controls = true
        vid.loop = true
        vid.playsInline = true
        vid.preload = 'metadata'
        vid.className = 'tv3-illus-img'
        mediaWrap.appendChild(vid)

        const badge = document.createElement('span')
        badge.className = 'tv3-illus-video-badge'
        badge.textContent = '视频'
        mediaWrap.appendChild(badge)
      } else {
        const pic = document.createElement('img')
        pic.src = img.url
        pic.alt = img.messageSnippet || '本轮剧情插图'
        pic.loading = 'lazy'
        pic.className = 'tv3-illus-img'
        pic.addEventListener('click', () => openMediaPreview(sessionId, img, 'none'))
        mediaWrap.appendChild(pic)
      }

      const caption = document.createElement('div')
      caption.className = 'tv3-illus-caption'

      const info = document.createElement('span')
      info.textContent = isVid
        ? `${img.width}×${img.height}${img.durationSec ? ` · ${img.durationSec.toFixed(1)}s` : ''}`
        : `${img.width}×${img.height} · Seed ${img.seed}`

      const actions = document.createElement('div')
      actions.className = 'tv3-illus-actions'

      if (!isVid) {
        const editBtn = document.createElement('button')
        editBtn.type = 'button'
        editBtn.className = 'tv3-illus-act'
        editBtn.textContent = '局部修图'
        editBtn.addEventListener('click', () => openMediaPreview(sessionId, img, 'edit'))

        const i2vBtn = document.createElement('button')
        i2vBtn.type = 'button'
        i2vBtn.className = 'tv3-illus-act'
        i2vBtn.textContent = '转视频'
        i2vBtn.addEventListener('click', () => openMediaPreview(sessionId, img, 'video'))

        actions.appendChild(editBtn)
        actions.appendChild(i2vBtn)
      } else {
        const zoomBtn = document.createElement('button')
        zoomBtn.type = 'button'
        zoomBtn.className = 'tv3-illus-act'
        zoomBtn.textContent = '放大'
        zoomBtn.addEventListener('click', () => openMediaPreview(sessionId, img, 'none'))
        actions.appendChild(zoomBtn)
      }

      const delBtn = document.createElement('button')
      delBtn.type = 'button'
      delBtn.className = 'tv3-illus-del'
      delBtn.textContent = '删除'
      delBtn.addEventListener('click', async () => {
        try {
          const res = await api.deleteSessionGalleryImage(sessionId, img.id)
          tavernStore.setGalleryImages(sessionId, res.images)
        } catch (err) {
          tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
        }
      })

      actions.appendChild(delBtn)
      caption.appendChild(info)
      caption.appendChild(actions)
      card.appendChild(mediaWrap)
      card.appendChild(caption)
      galleryWrap.appendChild(card)
    }

    if (!generating) {
      genBtn.disabled = false
      genBtn.textContent = matched.length > 0 ? '再画一张插图' : '生成本轮插图'
    }
    if (!generatingVideo) {
      videoBtn.disabled = false
      videoBtn.textContent = '生成视频'
    }
  }

  videoBtn.addEventListener('click', async () => {
    if (generatingVideo || disposed) return
    // If this message already has a static image, open I2V modal directly on the latest image; otherwise run T2V
    const all = tavernStore.getSnapshot().galleries.get(sessionId) ?? []
    const existingImg = all.find((item) => item.messageSig === messageSig && !isVideoRecord(item))
    if (existingImg) {
      openMediaPreview(sessionId, existingImg, 'video')
      return
    }
    generatingVideo = true
    videoBtn.disabled = true
    videoBtn.textContent = '生成视频中…'
    statusSpan.textContent = 'Wan 2.2 本地视频生成中，请稍候…'
    try {
      const res = await api.generateComfyUiVideo({
        sessionId,
        messageText,
        messageSig,
      })
      tavernStore.prependGalleryImage(sessionId, res.video)
      openMediaPreview(sessionId, res.video, 'none')
      if (!disposed) {
        statusSpan.textContent = `视频已完成（${(res.elapsedMs / 1000).toFixed(1)}s）`
      }
      tavernStore.toast(`本地视频已生成（${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok')
    } catch (err) {
      const msg = err instanceof Error ? err.message : '视频生成失败'
      if (!disposed) {
        statusSpan.textContent = msg
      }
      tavernStore.toast(msg, 'err')
    } finally {
      generatingVideo = false
      renderMatchingImages()
    }
  })

  genBtn.addEventListener('click', async () => {
    if (generating || disposed) return
    generating = true
    genBtn.disabled = true
    genBtn.textContent = '正在本地生图…'
    statusSpan.textContent = 'ComfyUI 绘制中，请稍候…'
    try {
      const res = await api.generateComfyUiImage({
        sessionId,
        messageText,
        messageSig,
      })
      tavernStore.prependGalleryImage(sessionId, res.image)
      if (!disposed) {
        statusSpan.textContent = `已完成（${(res.elapsedMs / 1000).toFixed(1)}s）`
      }
      tavernStore.toast(`剧情插图已生成（${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok')
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生图失败'
      if (!disposed) {
        statusSpan.textContent = msg
      }
      tavernStore.toast(msg, 'err')
    } finally {
      generating = false
      renderMatchingImages()
    }
  })

  // Ensure session gallery is loaded once so saved images re-attach after reload
  if (!tavernStore.getSnapshot().galleries.has(sessionId)) {
    void tavernStore.loadGallery(sessionId)
  }
  renderMatchingImages()

  const unsub = tavernStore.subscribe(() => {
    renderMatchingImages()
  })

  return () => {
    disposed = true
    unsub()
    host.remove()
  }
}
