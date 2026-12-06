/**
 * dsh-go native adapter — greeting switcher panel view (pure).
 *
 * v1 components: options (≤8, selected pushed by plugin) + text preview + actions.
 * Action ids handled by src/host/dshgo.ts: greeting-select / insert-greeting.
 */

import { clampText } from './budget'
import { L, type DshGoCaps, type DshGoView, type DshGoViewNode } from './types'

export interface GreetingsViewInput {
  hasSession: boolean
  /** Raw greeting texts (firstMessage + alternates). */
  greetings: string[]
  selected: number
  /** Macro-expanded, envelope-stripped preview of the selected greeting. */
  previewText: string
}

export const GREETINGS_MAX_OPTIONS = 8

export function buildGreetingsView(input: GreetingsViewInput, caps?: DshGoCaps): DshGoView {
  const title = L(caps, '开场白', 'Greetings')
  const children: DshGoViewNode[] = []

  if (!input.hasSession) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(caps, '请从对话中打开本面板切换该会话的开场白。', 'Open from a session to switch greetings.'),
    })
    return { type: 'stack', v: 1, title, children }
  }

  if (input.greetings.length === 0) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(caps, '当前绑定的角色卡没有开场白。', 'The bound card has no greetings.'),
    })
    return { type: 'stack', v: 1, title, children }
  }

  const shown = input.greetings.slice(0, GREETINGS_MAX_OPTIONS)
  const selected = Math.min(Math.max(0, input.selected), shown.length - 1)
  children.push({
    type: 'options',
    id: 'greeting-select',
    options: shown.map((text, index) => {
      const desc = clampText(text.replace(/\s+/g, ' ').trim(), 40)
      return {
        label: L(caps, `开场白 ${index + 1}`, `Greeting ${index + 1}`),
        ...(desc ? { description: desc } : {}),
        value: String(index),
      }
    }),
    selected: String(selected),
  })
  if (input.greetings.length > GREETINGS_MAX_OPTIONS) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(
        caps,
        `共 ${input.greetings.length} 条，原生面板仅列前 ${GREETINGS_MAX_OPTIONS} 条；其余请在网页工作台切换。`,
        `${input.greetings.length} total; only first ${GREETINGS_MAX_OPTIONS} listed here.`,
      ),
    })
  }

  // 原生弹层只放短预览（整段开场白可能上千字，全渲染会让弹层超长、滚动失控）；
  // 完整文本经「插入输入框」或网页版查看，插入用的是未截断的 preparedGreeting。
  children.push({
    type: 'text',
    text: clampText(input.previewText, 160) || L(caps, '（空开场白）', '(empty greeting)'),
  })
  if (input.previewText.length > 160) {
    children.push({
      type: 'text',
      tone: 'muted',
      text: L(caps, '仅显示开头，完整开场白点「插入输入框」或网页版查看', 'Preview only; insert or open web mode for the full text'),
    })
  }
  children.push({
    type: 'actions',
    items: [
      {
        label: L(caps, '插入输入框', 'Insert'),
        action: 'insert-greeting',
        icon: 'write',
        style: 'primary',
      },
    ],
  })

  return { type: 'stack', v: 1, title, children }
}
