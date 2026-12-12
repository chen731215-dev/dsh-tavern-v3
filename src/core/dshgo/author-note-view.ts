/**
 * dsh-go native adapter — Author's Note & Depth Injection sub-view (pure, NA v1).
 *
 * v1 components only: options (sub-tabs + position + depth) + callout + text + keyValue + actions.
 * Actions handled by src/host/dshgo.ts:
 *   session-tab / toggle-author-note / an-position / an-depth / cycle-an-role.
 */

import type { AuthorNotePosition, AuthorNoteRole } from '../types'
import { clampText } from './budget'
import { buildSessionTabBar } from './session-tabs'
import { L, type DshGoCaps, type DshGoView, type DshGoViewNode } from './types'

export interface AuthorNoteTabViewInput {
  hasSession: boolean
  authorNote: string
  authorNoteEnabled: boolean
  authorNotePosition: AuthorNotePosition
  authorNoteDepth: number
  authorNoteRole: AuthorNoteRole
}

const DEPTH_OPTIONS = [0, 1, 2, 4, 6, 8]

export function buildAuthorNoteTabView(input: AuthorNoteTabViewInput, caps?: DshGoCaps): DshGoView {
  const title = L(caps, '酒馆会话 · 作者注释', 'Tavern · Author Note')
  const children: DshGoViewNode[] = [buildSessionTabBar('note', caps)]

  if (!input.hasSession) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(caps, '请从对话中打开本面板管理作者注释。', 'Open from a session to manage the Author Note.'),
    })
    return { type: 'stack', v: 1, title, children }
  }

  const trimmed = input.authorNote.trim()
  const isActive = input.authorNoteEnabled && trimmed.length > 0
  const posLabel =
    input.authorNotePosition === 'in-chat'
      ? L(caps, `对话内深度 ${input.authorNoteDepth}`, `In-chat @D${input.authorNoteDepth}`)
      : input.authorNotePosition === 'before-prompt'
        ? L(caps, '前置（设定开头）', 'Before prompt')
        : L(caps, '文末（对话后）', 'Post-history')

  children.push({
    type: 'callout',
    tone: isActive ? 'good' : trimmed ? 'warn' : 'info',
    text: isActive
      ? L(caps, `作者注释生效中（${posLabel} · ${input.authorNoteRole}）。`, `Author Note active (${posLabel} · ${input.authorNoteRole}).`)
      : trimmed
        ? L(caps, '作者注释已暂停（保留正文，暂不注入）。', 'Author Note paused (text kept, not injected).')
        : L(caps, '尚未填写作者注释正文；可在网页右侧栏「注释」页签编辑正文。', 'Author Note is empty; edit its text in the web sidebar.'),
  })

  if (trimmed) {
    children.push({
      type: 'text',
      text: clampText(trimmed, 360),
    })
  }

  children.push({
    type: 'keyValue',
    items: [
      [L(caps, '状态', 'Status'), isActive ? L(caps, '生效中', 'Active') : trimmed ? L(caps, '已暂停', 'Paused') : L(caps, '空', 'Empty')],
      [L(caps, '注入位置', 'Position'), posLabel],
      [L(caps, '注入角色', 'Role'), input.authorNoteRole],
      [L(caps, '正文长度', 'Length'), L(caps, `${trimmed.length} 字`, `${trimmed.length} chars`)],
    ],
  })

  children.push({
    type: 'options',
    id: 'an-position',
    selected: input.authorNotePosition,
    options: [
      { label: L(caps, '文末', 'Post-history'), value: 'post-history' },
      { label: L(caps, '对话内深度', 'In-chat @D'), value: 'in-chat' },
      { label: L(caps, '前置', 'Before prompt'), value: 'before-prompt' },
    ],
  })

  if (input.authorNotePosition === 'in-chat') {
    const selectedDepth = DEPTH_OPTIONS.includes(input.authorNoteDepth)
      ? String(input.authorNoteDepth)
      : String(
          DEPTH_OPTIONS.reduce((best, cur) =>
            Math.abs(cur - input.authorNoteDepth) < Math.abs(best - input.authorNoteDepth) ? cur : best,
          ),
        )
    children.push({
      type: 'options',
      id: 'an-depth',
      selected: selectedDepth,
      options: DEPTH_OPTIONS.map((d) => ({
        label: L(caps, `深度 ${d}`, `D${d}`),
        value: String(d),
      })),
    })
  }

  children.push({
    type: 'actions',
    items: [
      {
        label: input.authorNoteEnabled ? L(caps, '暂停注释', 'Pause note') : L(caps, '启用注释', 'Enable note'),
        action: 'toggle-author-note',
        icon: 'power',
        style: 'primary',
      },
      {
        label: L(caps, `切换角色 (${input.authorNoteRole})`, `Role: ${input.authorNoteRole}`),
        action: 'cycle-an-role',
        icon: 'user',
      },
    ],
  })

  children.push({
    type: 'text',
    tone: 'muted',
    text: L(
      caps,
      '提示：NA v1 原生面板无多行输入框，长段注释正文请在网页侧栏「注释」页签编写，手机端可随时一键启停与调深度。',
      'Tip: edit multi-line text in web mode; toggle and adjust depth anytime here.',
    ),
  })

  return { type: 'stack', v: 1, title, children }
}
