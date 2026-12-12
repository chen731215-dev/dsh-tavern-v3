/**
 * Pure Browser Canvas 2D Manga Page Compositor (2x2 四格 / 3x3 九格).
 *
 * Stitches 4 or 9 individually rendered ComfyUI panel images into a single crisp
 * manga page PNG with clean gutters, borders, optional panel number badges, and
 * CJK-aware caption bars.
 */

export interface ComicPanelInput {
  imageUrl: string
  index: number
  caption?: string
}

export interface ComicComposeOptions {
  panels: ComicPanelInput[]
  grid: 4 | 9
  theme?: 'light' | 'dark'
  showCaptions?: boolean
  showNumbers?: boolean
  title?: string
}

export interface ComicComposeResult {
  fileBase64: string
  width: number
  height: number
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`加载分镜图失败：${url}`))
    img.src = url
  })
}

function wrapCjkLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  const lines: string[] = []
  let current = ''

  for (const ch of Array.from(clean)) {
    const candidate = current + ch
    if (ctx.measureText(candidate).width > maxWidth && current) {
      lines.push(current)
      current = ch
      if (lines.length >= maxLines) break
    } else {
      current = candidate
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current)
  } else if (lines.length === maxLines && clean.length > lines.join('').length) {
    const last = lines[maxLines - 1]!
    lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : '…'
  }
  return lines
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
): void {
  const sw = img.naturalWidth || img.width || 1
  const sh = img.naturalHeight || img.height || 1
  const srcRatio = sw / sh
  const dstRatio = dw / dh

  let sx = 0
  let sy = 0
  let cw = sw
  let ch = sh
  if (srcRatio > dstRatio) {
    cw = sh * dstRatio
    sx = (sw - cw) / 2
  } else {
    ch = sw / dstRatio
    sy = (sh - ch) / 2
  }
  ctx.drawImage(img, sx, sy, cw, ch, dx, dy, dw, dh)
}

export async function composeComicSheetPng(opts: ComicComposeOptions): Promise<ComicComposeResult> {
  const cols = opts.grid === 9 ? 3 : 2
  const rows = cols
  const loaded = await Promise.all(opts.panels.slice(0, opts.grid).map((p) => loadImage(p.imageUrl)))

  const first = loaded[0]
  const aspect =
    first && first.naturalWidth > 0 && first.naturalHeight > 0
      ? Math.max(0.65, Math.min(1.5, first.naturalWidth / first.naturalHeight))
      : 1

  const cellW = opts.grid === 9 ? 620 : 760
  const cellH = Math.round(cellW / aspect)
  const pad = opts.grid === 9 ? 28 : 34
  const gutter = opts.grid === 9 ? 20 : 26
  const titleH = opts.title?.trim() ? 54 : 0
  const borderW = 3

  const width = pad * 2 + cols * cellW + (cols - 1) * gutter
  const height = pad * 2 + titleH + rows * cellH + (rows - 1) * gutter

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('当前环境无法创建 Canvas 2D 画布')
  }

  const isDark = opts.theme === 'dark'
  ctx.fillStyle = isDark ? '#111318' : '#fafaf8'
  ctx.fillRect(0, 0, width, height)

  const fontStack = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif'

  if (titleH > 0 && opts.title?.trim()) {
    ctx.fillStyle = isDark ? '#f3f4f6' : '#18181b'
    ctx.font = `700 26px ${fontStack}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(opts.title.trim().slice(0, 36), width / 2, pad + titleH / 2 - 4)
  }

  for (let i = 0; i < loaded.length; i++) {
    const col = i % cols
    const row = Math.floor(i / cols)
    const x = pad + col * (cellW + gutter)
    const y = pad + titleH + row * (cellH + gutter)
    const panel = opts.panels[i]!
    const img = loaded[i]!

    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, cellW, cellH)
    ctx.clip()

    drawCoverImage(ctx, img, x, y, cellW, cellH)

    // Optional Chinese caption bar at the bottom of the panel
    if (opts.showCaptions !== false && panel.caption?.trim()) {
      const fontSize = opts.grid === 9 ? 20 : 22
      ctx.font = `600 ${fontSize}px ${fontStack}`
      const lines = wrapCjkLines(ctx, panel.caption, cellW - 28, 2)
      if (lines.length > 0) {
        const lineH = fontSize + 8
        const boxH = lines.length * lineH + 16
        const boxY = y + cellH - boxH
        ctx.fillStyle = isDark ? 'rgba(10, 12, 16, 0.82)' : 'rgba(255, 255, 255, 0.9)'
        ctx.fillRect(x, boxY, cellW, boxH)
        ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(24, 24, 27, 0.16)'
        ctx.fillRect(x, boxY, cellW, 1.5)

        ctx.fillStyle = isDark ? '#f9fafb' : '#111827'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'top'
        for (let li = 0; li < lines.length; li++) {
          ctx.fillText(lines[li]!, x + 14, boxY + 9 + li * lineH)
        }
      }
    }

    // Optional panel number badge at top-left
    if (opts.showNumbers !== false) {
      const badgeSize = opts.grid === 9 ? 34 : 38
      ctx.fillStyle = isDark ? 'rgba(250, 250, 248, 0.92)' : 'rgba(17, 24, 39, 0.88)'
      ctx.fillRect(x + 10, y + 10, badgeSize, badgeSize)
      ctx.fillStyle = isDark ? '#111827' : '#ffffff'
      ctx.font = `700 ${opts.grid === 9 ? 17 : 19}px ${fontStack}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(panel.index || i + 1), x + 10 + badgeSize / 2, y + 10 + badgeSize / 2 + 1)
    }

    ctx.restore()

    // Crisp manga panel border
    ctx.strokeStyle = isDark ? '#e5e7eb' : '#18181b'
    ctx.lineWidth = borderW
    ctx.strokeRect(x + borderW / 2, y + borderW / 2, cellW - borderW, cellH - borderW)
  }

  const dataUrl = canvas.toDataURL('image/png')
  const comma = dataUrl.indexOf(',')
  return {
    fileBase64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
    width,
    height,
  }
}
