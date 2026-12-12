/**
 * dsh-go native adapter — shared types (pure, no runtime deps).
 *
 * Mirrors the dsh-go NA v1 protocol surface we use:
 *   - view JSON component trees (v1 components only, see docs/plugins/components.md)
 *   - caps / scope / event callback parameters (docs/plugins/slots.md)
 *   - whitelisted effects (docs/plugins/actions.md)
 *
 * The App renders these JSON trees; it never executes plugin code.
 */

// ── View JSON (v1 subset) ────────────────────────────────────────────────────

export type DshGoTone = 'good' | 'warn' | 'bad' | 'info' | 'muted'

export interface DshGoViewNode {
  type: string
  [key: string]: unknown
}

export interface DshGoView extends DshGoViewNode {
  type: 'stack'
  v?: 1
  title?: string
  children: DshGoViewNode[]
}

export interface DshGoBudget {
  maxBytes: number
  maxNodes: number
  maxDepth: number
  maxChildren: number
}

/** Panel budget from docs/plugins/components.md (32 KiB / 120 nodes / 8 levels / 32 children). */
export const PANEL_BUDGET: DshGoBudget = {
  maxBytes: 32 * 1024,
  maxNodes: 120,
  maxDepth: 8,
  maxChildren: 32,
}

// ── Callback parameters ──────────────────────────────────────────────────────

export interface DshGoCaps {
  protocol?: number
  app?: string
  locale?: string
  surfaces?: string[]
  components?: string[]
  features?: string[]
}

export interface DshGoScope {
  sessionId?: string
  turnId?: string
  messageId?: string
  callId?: string
  /** Only present when `wants` declared, user consented and surface matches. */
  draft?: string
  clipboard?: string
  message?: string
}

export interface DshGoEvent {
  surface?: string
  id?: string
  action?: string
  value?: Record<string, unknown>
  locale?: string
}

export type DshGoEmit = (data: Record<string, unknown> | null) => void

// ── Effects (whitelist, docs/plugins/actions.md) ─────────────────────────────

export type DshGoEffect =
  | { type: 'insert'; text: string }
  | { type: 'command'; name: string; args?: string }
  | { type: 'open'; page: string }
  | { type: 'link'; url: string }
  | { type: 'toast'; text: string }
  | { type: 'copy'; text: string }
  | { type: 'refresh'; id?: string }
  | { type: 'patch'; data: Record<string, unknown>; id?: string }

/** Handlers may return an effect, an effect array, a shorthand object, or nothing. */
export type DshGoActionResult =
  | DshGoEffect
  | DshGoEffect[]
  | Record<string, unknown>
  | undefined
  | void

export type DshGoActionHandler = (
  scope: DshGoScope,
  event: DshGoEvent,
) => DshGoActionResult | Promise<DshGoActionResult>
export type DshGoViewFn = (scope: DshGoScope, caps: DshGoCaps) => DshGoView
export type DshGoDataFn = (
  scope: DshGoScope,
  emit: DshGoEmit,
  caps: DshGoCaps,
) => (() => void) | void

/** The `ctx.dshGo` service face we depend on (all optional beyond v1 core). */
export interface DshGoService {
  on: (id: string, handler: DshGoActionHandler) => unknown
  strip: (id: string, dataFn: DshGoDataFn) => unknown
  panel: (
    id: string,
    spec: { view: DshGoViewFn | DshGoView; data?: DshGoDataFn; actions?: Record<string, DshGoActionHandler> },
  ) => unknown
  refresh?: (id: string, scope?: DshGoScope) => unknown
  turnNote?: unknown
}

// ── Locale helper ────────────────────────────────────────────────────────────

/** Pick zh/en text by App locale (zh-first, matching tavern's UI language). */
export function L(caps: DshGoCaps | undefined, zh: string, en: string): string {
  const locale = String(caps?.locale || '').toLowerCase()
  return locale.startsWith('en') ? en : zh
}
