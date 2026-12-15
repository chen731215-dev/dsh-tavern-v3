/**
 * Safe DOM builders for native media, details, CoT, comment, fallback status cards, and quick options.
 * All host DOM is built strictly with `document.createElement` + `textContent` (zero raw innerHTML).
 */

import { parseSafeMediaElements } from '../../core/regex-engine'
import type { ParsedStatusFallback } from '../../core/types'
import { tavernStore } from '../store'

export function renderSafeMedia(container: HTMLElement, html: string): boolean {
  const items = parseSafeMediaElements(html)
  if (items.length === 0) return false
  const box = document.createElement('div')
  box.className = 'tv3-media-box'
  for (const item of items) {
    const el = document.createElement(item.tag)
    el.className = 'tv3-media-el'
    if (item.tag === 'img') {
      ;(el as HTMLImageElement).referrerPolicy = 'no-referrer'
    }
    if (item.tag === 'video' || item.tag === 'audio') {
      ;(el as HTMLMediaElement).controls = true
      if (item.tag === 'video') {
        ;(el as HTMLVideoElement).playsInline = true
      }
    }
    el.src = item.src
    for (const [k, v] of Object.entries(item.attrs)) {
      if (typeof v === 'boolean') {
        if (v) el.setAttribute(k, '')
      } else {
        el.setAttribute(k, v)
      }
    }
    box.appendChild(el)
  }
  container.appendChild(box)
  return true
}

function stripHtmlSummaryBody(html: string): { title: string; body: string } {
  const summaryMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(html)
  const title = (summaryMatch?.[1] || '展开详情').replace(/<[^>]+>/g, '').trim() || '展开详情'
  const body = html
    .replace(/<details\b[^>]*>/gi, '')
    .replace(/<\/details>/gi, '')
    .replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { title, body }
}

export function renderSafeDetails(container: HTMLElement, html: string, customTitle?: string): boolean {
  const parsed = stripHtmlSummaryBody(html)
  if (!parsed.body) return false
  const details = document.createElement('details')
  details.className = 'tv3-details-native'
  const summary = document.createElement('summary')
  summary.textContent = customTitle || parsed.title
  const body = document.createElement('div')
  body.className = 'tv3-details-body'
  body.textContent = parsed.body
  details.appendChild(summary)
  details.appendChild(body)
  container.appendChild(details)
  return true
}

export function renderNativeDetailsCard(container: HTMLElement, title: string, rawBody: string): boolean {
  const bodyText = rawBody
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!bodyText) return false
  const details = document.createElement('details')
  details.className = 'tv3-details-native'
  const summary = document.createElement('summary')
  summary.textContent = title || '展开详情'
  const body = document.createElement('div')
  body.className = 'tv3-details-body'
  body.textContent = bodyText
  details.appendChild(summary)
  details.appendChild(body)
  container.appendChild(details)
  return true
}

export function renderNativeCotCard(container: HTMLElement, title: string, bodyText: string): void {
  const details = document.createElement('details')
  details.className = 'tv3-cot-card'
  const summary = document.createElement('summary')
  summary.textContent = `${title}（${bodyText.length} 字）`
  const body = document.createElement('div')
  body.className = 'tv3-cot-body'
  body.textContent = bodyText
  details.appendChild(summary)
  details.appendChild(body)
  container.appendChild(details)
}

export function renderNativeCommentCard(container: HTMLElement, title: string, bodyText: string): void {
  const card = document.createElement('div')
  card.className = 'tv3-comment-card'
  const hd = document.createElement('div')
  hd.className = 'tv3-comment-title'
  hd.textContent = title
  const bd = document.createElement('div')
  bd.className = 'tv3-comment-body'
  bd.textContent = bodyText
  card.appendChild(hd)
  card.appendChild(bd)
  container.appendChild(card)
}

export function renderFallbackStatusCard(container: HTMLElement, fallback: ParsedStatusFallback): void {
  const details = document.createElement('details')
  details.className = 'tv3-status-card'
  details.open = fallback.source !== 'variables'

  const summary = document.createElement('summary')
  summary.textContent = `${fallback.title}（${fallback.fields.length} 项）`
  details.appendChild(summary)

  const body = document.createElement('div')
  body.className = 'tv3-status-body'

  let lastGroup: string | undefined
  for (const field of fallback.fields) {
    if (field.group && field.group !== lastGroup) {
      lastGroup = field.group
      const grp = document.createElement('div')
      grp.className = 'tv3-status-group'
      grp.textContent = field.group
      body.appendChild(grp)
    }
    const line = document.createElement('div')
    line.className = 'tv3-status-line'
    const k = document.createElement('span')
    k.className = 'tv3-status-k'
    k.textContent = `${field.key}：`
    const v = document.createElement('span')
    v.className = 'tv3-status-v'
    v.textContent = field.value
    line.appendChild(k)
    line.appendChild(v)
    body.appendChild(line)
  }

  details.appendChild(body)
  container.appendChild(details)
}

export function renderInteractiveOptions(container: HTMLElement, options: string[], sessionId: string): void {
  if (options.length === 0) return
  const box = document.createElement('div')
  box.className = 'tv3-options-box'

  const title = document.createElement('div')
  title.className = 'tv3-options-title'
  title.textContent = '快捷行动选项'
  box.appendChild(title)

  for (const opt of options) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'tv3-option-btn'
    btn.textContent = opt
    btn.addEventListener('click', () => {
      const result = tavernStore.deliverTextAndSend(opt, sessionId)
      if (result === 'sent') {
        tavernStore.toast('已发送选项，剧情继续', 'ok')
      } else if (result === 'filled') {
        tavernStore.toast('已将选项填入输入框，请点发送', 'info')
      } else {
        tavernStore.toast('未能写入输入框，请手动输入', 'err')
      }
    })
    box.appendChild(btn)
  }

  container.appendChild(box)
}
