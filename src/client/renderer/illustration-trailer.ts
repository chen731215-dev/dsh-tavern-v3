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

function openLightbox(img: GalleryImageRecord): void {
  if (typeof document === 'undefined' || !document.body) return
  const backdrop = document.createElement('div')
  backdrop.className = 'tv3-illus-lightbox'
  backdrop.setAttribute('role', 'dialog')
  backdrop.setAttribute('aria-modal', 'true')

  const box = document.createElement('div')
  box.className = 'tv3-illus-lightbox-box'

  const pic = document.createElement('img')
  pic.src = img.url
  pic.alt = img.messageSnippet || '剧情插图'
  pic.className = 'tv3-illus-lightbox-img'

  const meta = document.createElement('div')
  meta.className = 'tv3-illus-lightbox-meta'
  meta.textContent = `${img.width}×${img.height} · Seed ${img.seed} · ${img.prompt.slice(0, 180)}`

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'tv3-btn tv3-btn-secondary tv3-btn-sm'
  closeBtn.textContent = '关闭预览'

  const close = () => {
    window.removeEventListener('keydown', onKey)
    backdrop.remove()
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close()
  }

  closeBtn.addEventListener('click', close)
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close()
  })
  window.addEventListener('keydown', onKey)

  box.appendChild(pic)
  const foot = document.createElement('div')
  foot.className = 'tv3-row-between'
  foot.style.gap = '10px'
  foot.appendChild(meta)
  foot.appendChild(closeBtn)
  box.appendChild(foot)
  backdrop.appendChild(box)
  document.body.appendChild(backdrop)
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

  const statusSpan = document.createElement('span')
  statusSpan.className = 'tv3-illus-status'

  bar.appendChild(genBtn)
  bar.appendChild(studioBtn)
  bar.appendChild(grid4Btn)
  bar.appendChild(grid9Btn)
  bar.appendChild(statusSpan)
  host.appendChild(galleryWrap)
  host.appendChild(bar)
  container.appendChild(host)

  let generating = false
  let disposed = false

  const renderMatchingImages = () => {
    if (disposed) return
    const all = tavernStore.getSnapshot().galleries.get(sessionId) ?? []
    const matched = all.filter((item) => item.messageSig === messageSig)

    galleryWrap.replaceChildren()
    galleryWrap.style.display = matched.length > 0 ? 'flex' : 'none'

    for (const img of matched) {
      const card = document.createElement('div')
      card.className = 'tv3-illus-card'

      const pic = document.createElement('img')
      pic.src = img.url
      pic.alt = img.messageSnippet || '本轮剧情插图'
      pic.loading = 'lazy'
      pic.className = 'tv3-illus-img'
      pic.addEventListener('click', () => openLightbox(img))

      const caption = document.createElement('div')
      caption.className = 'tv3-illus-caption'

      const info = document.createElement('span')
      info.textContent = `${img.width}×${img.height} · Seed ${img.seed}`

      const delBtn = document.createElement('button')
      delBtn.type = 'button'
      delBtn.className = 'tv3-illus-del'
      delBtn.textContent = '删除'
      delBtn.addEventListener('click', async () => {
        try {
          const res = await api.deleteSessionGalleryImage(sessionId, img.id)
          tavernStore.setGalleryImages(sessionId, res.images)
        } catch (err) {
          tavernStore.toast(err instanceof Error ? err.message : '删除插图失败', 'err')
        }
      })

      caption.appendChild(info)
      caption.appendChild(delBtn)
      card.appendChild(pic)
      card.appendChild(caption)
      galleryWrap.appendChild(card)
    }

    if (!generating) {
      genBtn.disabled = false
      genBtn.textContent = matched.length > 0 ? '再画一张插图' : '生成本轮插图'
    }
  }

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
