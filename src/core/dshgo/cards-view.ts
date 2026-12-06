/**
 * dsh-go native adapter — card picker panel view (pure).
 *
 * v1 components only: text + list (≤50 rows, paginated) + actions.
 * Action ids handled by src/host/dshgo.ts: bind / page-prev / page-next.
 */

import { clampText, paginate } from './budget'
import { L, type DshGoCaps, type DshGoView, type DshGoViewNode } from './types'

export interface CardRowInput {
  id: string
  name: string
  tags: string[]
  description: string
  greetingCount: number
}

export interface CardsViewInput {
  hasSession: boolean
  boundCardId: string | null
  boundCardName: string | null
  /** Library cards, newest first (host sorts). */
  cards: CardRowInput[]
  page: number
  pageSize?: number
}

export const CARDS_PAGE_SIZE = 20

export function buildCardsView(input: CardsViewInput, caps?: DshGoCaps): DshGoView {
  const title = L(caps, '角色卡', 'Cards')
  const children: DshGoViewNode[] = []

  if (!input.hasSession) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(
        caps,
        '此处仅浏览卡库；从对话中打开可点选绑定到该会话。',
        'Browse only here; open from a session to bind a card.',
      ),
    })
  } else {
    children.push({
      type: 'text',
      text: input.boundCardName
        ? L(caps, `当前绑定：${clampText(input.boundCardName, 100)}`, `Bound: ${clampText(input.boundCardName, 100)}`)
        : L(caps, '当前未绑定角色卡，点下方列表即可绑定。', 'No card bound; tap a row to bind.')
      ,
    })
  }

  if (input.cards.length === 0) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(
        caps,
        '卡库还是空的。切到网页模式，在酒馆工作台导入角色卡（PNG/JSON）后即可在这里选用。',
        'Library is empty. Switch to web mode and import cards in the tavern workspace first.',
      ),
    })
    return { type: 'stack', v: 1, title, children }
  }

  const { rows, page, pages, total } = paginate(input.cards, input.page, input.pageSize ?? CARDS_PAGE_SIZE)
  children.push({
    type: 'list',
    items: rows.map((card) => {
      const subtitleParts: string[] = []
      if (card.tags.length > 0) subtitleParts.push(card.tags.slice(0, 3).join(' / '))
      if (card.greetingCount > 0) {
        subtitleParts.push(L(caps, `${card.greetingCount} 开场白`, `${card.greetingCount} greetings`))
      }
      const snippet = card.description.replace(/\s+/g, ' ').trim()
      if (snippet) subtitleParts.push(clampText(snippet, 40))
      const row: Record<string, unknown> = {
        title: clampText(card.name || card.id, 200),
        icon: 'user',
      }
      if (subtitleParts.length > 0) {
        row.subtitle = clampText(subtitleParts.join(' · '), 200)
      }
      if (input.boundCardId === card.id) {
        row.trailing = L(caps, '使用中', 'in use')
        row.tone = 'good'
      }
      if (input.hasSession) {
        row.action = { id: 'bind', args: { cardId: card.id } }
      }
      return row
    }),
  })

  if (pages > 1) {
    children.push({
      type: 'text',
      tone: 'muted',
      text: L(caps, `第 ${page + 1}/${pages} 页 · 共 ${total} 张`, `Page ${page + 1}/${pages} · ${total} cards`),
    })
    children.push({
      type: 'actions',
      items: [
        { label: L(caps, '上一页', 'Prev'), action: 'page-prev', icon: 'collapse' },
        { label: L(caps, '下一页', 'Next'), action: 'page-next', icon: 'expand' },
      ],
    })
  }

  return { type: 'stack', v: 1, title, children }
}
