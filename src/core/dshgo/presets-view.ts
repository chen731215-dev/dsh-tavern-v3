/**
 * dsh-go native adapter — writing preset switcher sub-view (pure, NA v1).
 *
 * v1 components only: options (sub-tabs) + text/callout + list (≤50 rows, paginated) + actions.
 * Actions handled by src/host/dshgo.ts: session-tab / bind-preset / clear-preset / preset-prev / preset-next.
 */

import { clampText, paginate } from './budget'
import { buildSessionTabBar } from './session-tabs'
import { L, type DshGoCaps, type DshGoView, type DshGoViewNode } from './types'

export interface PresetRowInput {
  id: string
  name: string
  description?: string
  enabledModules: number
  totalModules: number
  hasSampling: boolean
}

export interface PresetsTabViewInput {
  hasSession: boolean
  boundPresetId: string | null
  boundPresetName: string | null
  presets: PresetRowInput[]
  page: number
  pageSize?: number
}

export const PRESETS_PAGE_SIZE = 15

export function buildPresetsTabView(input: PresetsTabViewInput, caps?: DshGoCaps): DshGoView {
  const title = L(caps, '酒馆会话 · 写作预设', 'Tavern · Presets')
  const children: DshGoViewNode[] = [buildSessionTabBar('presets', caps)]

  if (!input.hasSession) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(caps, '请从对话中打开本面板切换写作预设。', 'Open from a session to switch writing presets.'),
    })
    return { type: 'stack', v: 1, title, children }
  }

  children.push({
    type: 'text',
    text: input.boundPresetName
      ? L(
          caps,
          `当前写作预设：${clampText(input.boundPresetName, 100)}`,
          `Active preset: ${clampText(input.boundPresetName, 100)}`,
        )
      : L(caps, '当前未绑定写作预设，点下方列表即可切换。', 'No writing preset bound; tap a row to bind.'),
  })

  if (input.presets.length === 0) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(
        caps,
        '写作预设库为空。切到网页工作台导入 SillyTavern 预设（JSON）后即可在此快速切换。',
        'No writing presets yet. Import ST presets in the web workspace first.',
      ),
    })
    return { type: 'stack', v: 1, title, children }
  }

  const { rows, page, pages, total } = paginate(
    input.presets,
    input.page,
    input.pageSize ?? PRESETS_PAGE_SIZE,
  )

  children.push({
    type: 'list',
    items: rows.map((preset) => {
      const subParts: string[] = [
        L(
          caps,
          `${preset.enabledModules}/${preset.totalModules} 模块`,
          `${preset.enabledModules}/${preset.totalModules} modules`,
        ),
      ]
      if (preset.hasSampling) subParts.push(L(caps, '含采样参数', 'sampling'))
      const desc = (preset.description || '').replace(/\s+/g, ' ').trim()
      if (desc) subParts.push(clampText(desc, 40))

      const row: Record<string, unknown> = {
        title: clampText(preset.name || preset.id, 200),
        subtitle: clampText(subParts.join(' · '), 200),
        icon: 'settings',
        action: { id: 'bind-preset', args: { presetId: preset.id } },
      }
      if (input.boundPresetId === preset.id) {
        row.trailing = L(caps, '使用中', 'in use')
        row.tone = 'good'
      }
      return row
    }),
  })

  const actionItems: Array<Record<string, unknown>> = []
  if (input.boundPresetId) {
    actionItems.push({
      label: L(caps, '解除预设', 'Clear preset'),
      action: 'clear-preset',
      icon: 'clear',
    })
  }
  if (pages > 1) {
    children.push({
      type: 'text',
      tone: 'muted',
      text: L(caps, `第 ${page + 1}/${pages} 页 · 共 ${total} 套`, `Page ${page + 1}/${pages} · ${total} presets`),
    })
    actionItems.push(
      { label: L(caps, '上一页', 'Prev'), action: 'preset-prev', icon: 'collapse' },
      { label: L(caps, '下一页', 'Next'), action: 'preset-next', icon: 'expand' },
    )
  }
  if (actionItems.length > 0) {
    children.push({ type: 'actions', items: actionItems.slice(0, 4) })
  }

  return { type: 'stack', v: 1, title, children }
}
