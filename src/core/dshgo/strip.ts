/**
 * dsh-go native adapter — composer.strip text builder (pure).
 *
 * Strip budget: text ≤24 chars, emit ≤2 KiB / 8 nodes / 3 levels.
 * We only emit `{ text, icon, tone }`, far inside budget.
 */

import { clampText } from './budget'
import { L, type DshGoCaps } from './types'

export interface StripInput {
  /** Session has an effective tavern binding (explicit or preset auto-enable). */
  bound: boolean
  enabled: boolean
  cardName: string | null
  varCount: number
}

/** One-line status above the composer: card name + live variable count. */
export function buildStripText(input: StripInput, caps?: DshGoCaps): string {
  if (!input.bound || !input.enabled) {
    return clampText(L(caps, '酒馆 · 未启用', 'Tavern off'), 24)
  }
  if (!input.cardName) {
    return clampText(L(caps, '酒馆 · 未选卡', 'Tavern · no card'), 24)
  }
  const name = clampText(input.cardName, 12)
  const count = Math.max(0, Math.floor(input.varCount))
  return clampText(
    L(caps, `${name} · ${count}变量`, `${name} · ${count} vars`),
    24,
  )
}
