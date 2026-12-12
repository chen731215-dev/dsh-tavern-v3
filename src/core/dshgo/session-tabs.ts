/**
 * Shared sub-tab switcher for `tavern-session` hub panel (NA v1 `options`, 5 items ≤ 8).
 *
 * Because the NA v1 protocol caps each plugin at 4 top-level panels, `tavern-session`
 * acts as a tabbed Session Hub exposing Overview / Presets / Worldbooks / Memory / Author's Note
 * without exceeding the 4-panel manifest limit.
 */

import { L, type DshGoCaps, type DshGoViewNode } from './types'

export type SessionSubTab = 'overview' | 'presets' | 'worldbooks' | 'memory' | 'note'

export function isSessionSubTab(value: unknown): value is SessionSubTab {
  return (
    value === 'overview' ||
    value === 'presets' ||
    value === 'worldbooks' ||
    value === 'memory' ||
    value === 'note'
  )
}

export function buildSessionTabBar(active: SessionSubTab, caps?: DshGoCaps): DshGoViewNode {
  return {
    type: 'options',
    id: 'session-tab',
    selected: active,
    options: [
      { label: L(caps, '总览', 'Overview'), value: 'overview' },
      { label: L(caps, '写作预设', 'Presets'), value: 'presets' },
      { label: L(caps, '世界书', 'Worldbooks'), value: 'worldbooks' },
      { label: L(caps, '记忆', 'Memory'), value: 'memory' },
      { label: L(caps, '作者注释', 'Note'), value: 'note' },
    ],
  }
}
