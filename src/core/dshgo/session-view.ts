/**
 * dsh-go native adapter — session overview panel view (pure).
 *
 * v1 components only: callout + keyValue + actions.
 * Action ids handled by src/host/dshgo.ts: toggle / open-cards / open-vars / open-greetings.
 */

import { clampText } from './budget'
import { buildSessionTabBar } from './session-tabs'
import { L, type DshGoCaps, type DshGoView } from './types'

export interface SessionViewInput {
  hasSession: boolean
  enabled: boolean
  cardName: string | null
  presetName: string | null
  personaName: string | null
  worldbookCount: number
  varCount: number
  memoryCount: number
  greetingCount: number
  greetingIndex: number
  regexCount: number
}

export function buildSessionView(input: SessionViewInput, caps?: DshGoCaps): DshGoView {
  if (!input.hasSession) {
    return {
      type: 'stack',
      v: 1,
      title: L(caps, '酒馆会话', 'Tavern session'),
      children: [
        {
          type: 'callout',
          tone: 'info',
          text: L(
            caps,
            '请从对话详情页或聊天页「插件」弹层打开本面板，即可管理该会话的酒馆绑定。',
            'Open this panel from a session to manage its tavern binding.',
          ),
        },
      ],
    }
  }

  const none = L(caps, '未绑定', 'none')
  const items: Array<[string, string]> = [
    [L(caps, '角色卡', 'Card'), clampText(input.cardName ?? none, 200)],
    [L(caps, '写作预设', 'Preset'), clampText(input.presetName ?? none, 200)],
    [L(caps, '玩家人设', 'Persona'), clampText(input.personaName ?? none, 200)],
    [L(caps, '世界书', 'Worldbooks'), String(Math.max(0, input.worldbookCount))],
    [L(caps, '会话变量', 'Variables'), String(Math.max(0, input.varCount))],
    [L(caps, '记忆条目', 'Memory'), String(Math.max(0, input.memoryCount))],
    [
      L(caps, '开场白', 'Greeting'),
      input.greetingCount > 0
        ? `${Math.min(input.greetingIndex + 1, input.greetingCount)}/${input.greetingCount}`
        : none,
    ],
    [L(caps, '生效正则', 'Regex rules'), String(Math.max(0, input.regexCount))],
  ]

  return {
    type: 'stack',
    v: 1,
    title: L(caps, '酒馆会话', 'Tavern session'),
    children: [
      {
        type: 'callout',
        tone: input.enabled ? 'good' : 'warn',
        text: input.enabled
          ? L(caps, '酒馆模式已启用：提示词注入生效。', 'Tavern enabled: prompt injection active.')
          : L(caps, '酒馆模式已停用：零提示词注入、零装饰。', 'Tavern disabled: zero injection.'),
      },
      { type: 'keyValue', items },
      {
        type: 'actions',
        items: [
          {
            label: input.enabled ? L(caps, '停用酒馆', 'Disable') : L(caps, '启用酒馆', 'Enable'),
            action: 'toggle',
            icon: 'power',
            style: 'primary',
          },
          { label: L(caps, '选卡', 'Cards'), action: 'open-cards', icon: 'user' },
          { label: L(caps, '变量', 'Vars'), action: 'open-vars', icon: 'table' },
          { label: L(caps, '开场白', 'Greetings'), action: 'open-greetings', icon: 'write' },
        ],
      },
      buildSessionTabBar('overview', caps),
      // 使用指南安放在会话面板底部：一行 muted 提示（v1 无折叠组件；
      // accordion 在 1.6.1 实测报「1 项有误」，不用）。完整指南见包内 TUTORIAL.md。
      // 网页版切换是 App 动作而非页面，协议禁止插件效果切换界面模式，故只能指引入口。
      {
        type: 'text',
        tone: 'muted',
        text: L(
          caps,
          '用法：选卡 → 开启 → 聊天。状态栏美化与完整工作台在网页版：回对话列表，点顶部「切换到网页界面」。',
          'Pick a card → enable → chat. For the status bar and full workspace, go back to the session list and tap "Switch to web" at the top.',
        ),
      },
    ],
  }
}
