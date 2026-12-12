/**
 * dsh-go native adapter — worldbook toggle & trigger mode sub-view (pure, NA v1).
 *
 * v1 components only: options (sub-tabs + trigger mode) + callout/text + list (paginated) + actions.
 * Actions handled by src/host/dshgo.ts: session-tab / wb-mode / toggle-worldbook / wb-prev / wb-next.
 */

import { clampText, paginate } from './budget'
import { buildSessionTabBar } from './session-tabs'
import { L, type DshGoCaps, type DshGoView, type DshGoViewNode } from './types'

export interface WorldbookRowInput {
  id: string
  name: string
  source: 'global' | 'embedded'
  isCardEmbedded: boolean
  enabledEntries: number
  totalEntries: number
  selected: boolean
}

export interface WorldbooksTabViewInput {
  hasSession: boolean
  worldbookMode: 'inherit' | 'keyword' | 'full'
  worldbooks: WorldbookRowInput[]
  page: number
  pageSize?: number
}

export const WORLDBOOKS_PAGE_SIZE = 15

export function buildWorldbooksTabView(input: WorldbooksTabViewInput, caps?: DshGoCaps): DshGoView {
  const title = L(caps, '酒馆会话 · 世界书', 'Tavern · Worldbooks')
  const children: DshGoViewNode[] = [buildSessionTabBar('worldbooks', caps)]

  if (!input.hasSession) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(caps, '请从对话中打开本面板开关世界书。', 'Open from a session to toggle worldbooks.'),
    })
    return { type: 'stack', v: 1, title, children }
  }

  const activeCount = input.worldbooks.filter((w) => w.selected).length
  children.push({
    type: 'text',
    text: L(
      caps,
      `已启用 ${activeCount}/${input.worldbooks.length} 本世界书（点按列表即可随时开关）`,
      `${activeCount}/${input.worldbooks.length} worldbooks active (tap a row to toggle)`,
    ),
  })

  children.push({
    type: 'options',
    id: 'wb-mode',
    selected: input.worldbookMode,
    options: [
      { label: L(caps, '触发：跟随各书', 'Mode: inherit'), value: 'inherit' },
      { label: L(caps, '强制关键词', 'Force keyword'), value: 'keyword' },
      { label: L(caps, '强制全量', 'Force full'), value: 'full' },
    ],
  })

  if (input.worldbooks.length === 0) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(
        caps,
        '世界书库为空。切到网页工作台导入世界书或带内嵌世界书的角色卡后即可在此开关。',
        'No worldbooks yet. Import worldbooks in the web workspace first.',
      ),
    })
    return { type: 'stack', v: 1, title, children }
  }

  const { rows, page, pages, total } = paginate(
    input.worldbooks,
    input.page,
    input.pageSize ?? WORLDBOOKS_PAGE_SIZE,
  )

  children.push({
    type: 'list',
    items: rows.map((wb) => {
      const tag = wb.isCardEmbedded
        ? L(caps, '当前卡内嵌', 'card embedded')
        : wb.source === 'embedded'
          ? L(caps, '卡内嵌', 'embedded')
          : L(caps, '全局库', 'global')
      return {
        title: clampText(wb.name || wb.id, 200),
        subtitle: clampText(
          `${tag} · ${L(caps, `${wb.enabledEntries}/${wb.totalEntries} 条`, `${wb.enabledEntries}/${wb.totalEntries} entries`)}`,
          200,
        ),
        icon: 'book',
        trailing: wb.selected ? L(caps, '已启用', 'ON') : L(caps, '未启用', 'OFF'),
        tone: wb.selected ? 'good' : 'muted',
        action: { id: 'toggle-worldbook', args: { worldbookId: wb.id } },
      }
    }),
  })

  if (pages > 1) {
    children.push({
      type: 'text',
      tone: 'muted',
      text: L(caps, `第 ${page + 1}/${pages} 页 · 共 ${total} 本`, `Page ${page + 1}/${pages} · ${total} books`),
    })
    children.push({
      type: 'actions',
      items: [
        { label: L(caps, '上一页', 'Prev'), action: 'wb-prev', icon: 'collapse' },
        { label: L(caps, '下一页', 'Next'), action: 'wb-next', icon: 'expand' },
      ],
    })
  }

  return { type: 'stack', v: 1, title, children }
}
