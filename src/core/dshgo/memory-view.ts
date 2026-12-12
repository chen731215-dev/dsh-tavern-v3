/**
 * dsh-go native adapter — session memory management sub-view (pure, NA v1).
 *
 * v1 components only: options (sub-tabs) + callout/text + list (newest ≤10 items) + actions + confirm.
 * Actions handled by src/host/dshgo.ts:
 *   session-tab / summarize-memory / compact-memory / delete-latest-memory.
 */

import { clampText } from './budget'
import { buildSessionTabBar } from './session-tabs'
import { L, type DshGoCaps, type DshGoView, type DshGoViewNode } from './types'

export interface MemoryRowInput {
  id: string
  content: string
  source: 'manual' | 'summary'
  createdAt: number
}

export interface MemoryTabViewInput {
  hasSession: boolean
  items: MemoryRowInput[]
  lastSummarizedFloor: number
}

const MAX_DISPLAY_MEMORIES = 10

export function buildMemoryTabView(input: MemoryTabViewInput, caps?: DshGoCaps): DshGoView {
  const title = L(caps, '酒馆会话 · 记忆', 'Tavern · Memory')
  const children: DshGoViewNode[] = [buildSessionTabBar('memory', caps)]

  if (!input.hasSession) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(caps, '请从对话中打开本面板管理剧情记忆。', 'Open from a session to manage plot memories.'),
    })
    return { type: 'stack', v: 1, title, children }
  }

  const total = input.items.length
  children.push({
    type: 'text',
    text: L(
      caps,
      `共 ${total} 条记忆 · 已总结至第 ${Math.max(0, input.lastSummarizedFloor)} 轮`,
      `${total} memories · summarized to floor ${Math.max(0, input.lastSummarizedFloor)}`,
    ),
  })

  if (total === 0) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(
        caps,
        '暂无剧情记忆。可点下方「AI 总结剧情」，或长按助手回复选择「存入记忆」。',
        'No memories yet. Tap "AI Summarize" below or long-press any reply and choose "Memorize".',
      ),
    })
  } else {
    // Show newest items first (up to 10) so the panel stays well inside 32 KiB / 120 nodes.
    const recent = input.items.slice(-MAX_DISPLAY_MEMORIES).reverse()
    children.push({
      type: 'list',
      items: recent.map((item, idx) => {
        const orderNum = total - idx
        const sourceLabel = item.source === 'summary' ? L(caps, 'AI 总结', 'AI') : L(caps, '手动', 'Manual')
        return {
          title: `#${orderNum} · ${sourceLabel}`,
          subtitle: clampText(item.content.replace(/\s+/g, ' ').trim(), 140),
          icon: 'bookmark',
        }
      }),
    })
    if (total > MAX_DISPLAY_MEMORIES) {
      children.push({
        type: 'text',
        tone: 'muted',
        text: L(
          caps,
          `仅展示最新 ${MAX_DISPLAY_MEMORIES} 条，完整列表请在网页侧栏查看。`,
          `Showing newest ${MAX_DISPLAY_MEMORIES}; open web sidebar for full list.`,
        ),
      })
    }
  }

  const actionItems: Array<Record<string, unknown>> = [
    {
      label: L(caps, 'AI 总结剧情', 'AI Summarize'),
      action: 'summarize-memory',
      icon: 'summary',
      style: 'primary',
    },
  ]
  if (total >= 4) {
    actionItems.push({
      label: L(caps, '合并旧记忆', 'Compact old'),
      action: 'compact-memory',
      icon: 'archive',
    })
  }
  children.push({ type: 'actions', items: actionItems })

  if (total > 0) {
    children.push({
      type: 'confirm',
      id: 'delete-latest-memory',
      confirmLabel: L(caps, '删最新一条', 'Delete last'),
      cancelLabel: L(caps, '取消', 'Cancel'),
    })
  }

  return { type: 'stack', v: 1, title, children }
}
