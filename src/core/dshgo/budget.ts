/**
 * dsh-go native adapter — budget guards & pure data shaping helpers.
 *
 * Every builder clamps its own limits (list ≤50 rows, keyValue ≤24 items,
 * options ≤8, actions ≤4, text ≤2000 / label ≤200). `fitViewBudget` is the
 * final safety net so a malformed oversized tree can never reach the bridge
 * (oversized roots make the App drop the WHOLE view).
 */

import {
  PANEL_BUDGET,
  type DshGoBudget,
  type DshGoView,
  type DshGoViewNode,
} from './types'

/** Clamp a string to `max` chars, appending an ellipsis when cut. */
export function clampText(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value)
  if (max <= 0) return ''
  if (text.length <= max) return text
  return text.slice(0, Math.max(0, max - 1)) + '…'
}

export interface ViewMeasure {
  bytes: number
  nodes: number
  depth: number
}

/** Measure a view tree (JSON bytes, node count, max nesting depth). */
export function measureView(root: unknown): ViewMeasure {
  let nodes = 0
  let depth = 0
  const walk = (node: unknown, level: number): void => {
    if (!node || typeof node !== 'object') return
    nodes += 1
    if (level > depth) depth = level
    const children = (node as DshGoViewNode).children
    if (Array.isArray(children)) {
      for (const child of children) walk(child, level + 1)
    }
  }
  walk(root, 1)
  // TextEncoder keeps this module pure (no node: globals), usable in any runtime.
  return { bytes: new TextEncoder().encode(JSON.stringify(root ?? null)).length, nodes, depth }
}

function isContainer(node: unknown): node is DshGoViewNode & { children: DshGoViewNode[] } {
  return (
    !!node &&
    typeof node === 'object' &&
    Array.isArray((node as DshGoViewNode).children)
  )
}

/**
 * Shrink a view until it fits the panel budget:
 *  1. drop trailing children from the largest containers,
 *  2. clamp over-long text fields,
 *  3. as a last resort replace the body with a single callout.
 * Never throws; always returns a renderable stack root.
 */
export function fitViewBudget(view: DshGoView, budget: DshGoBudget = PANEL_BUDGET): DshGoView {
  let root: DshGoView
  try {
    root = JSON.parse(JSON.stringify(view)) as DshGoView
  } catch {
    return { type: 'stack', v: 1, children: [{ type: 'callout', text: '视图数据无法序列化', tone: 'warn' }] }
  }
  if (!root || root.type !== 'stack' || !Array.isArray(root.children)) {
    return { type: 'stack', v: 1, children: [{ type: 'callout', text: '视图结构有误', tone: 'warn' }] }
  }

  const fits = (): boolean => {
    const m = measureView(root)
    return m.bytes <= budget.maxBytes && m.nodes <= budget.maxNodes && m.depth <= budget.maxDepth
  }

  // 1. Trim children of the widest/deepest containers until within node/depth/byte budget.
  let guard = 0
  while (!fits() && guard < 500) {
    guard += 1
    let target: { children: DshGoViewNode[] } | null = null
    let targetScore = -1
    const visit = (node: unknown, level: number): void => {
      if (!isContainer(node)) return
      const score = node.children.length * 100 + level
      if (node.children.length > 0 && score > targetScore) {
        targetScore = score
        target = node
      }
      for (const child of node.children) visit(child, level + 1)
    }
    visit(root, 1)
    if (!target) break
    ;(target as { children: DshGoViewNode[] }).children.pop()
  }

  // 2. Clamp any over-long text-ish fields (text 2000 / labels 200 per component docs).
  const clampWalk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const rec = node as Record<string, unknown>
    for (const key of ['text', 'title', 'label', 'subtitle', 'caption', 'message', 'alt']) {
      if (typeof rec[key] === 'string') {
        const max = key === 'text' || key === 'message' ? 2000 : 200
        rec[key] = clampText(rec[key], max)
      }
    }
    if (Array.isArray(rec.children)) for (const child of rec.children) clampWalk(child)
    if (Array.isArray(rec.items)) {
      for (const item of rec.items) {
        if (item && typeof item === 'object') clampWalk(item)
      }
    }
    if (Array.isArray(rec.rows)) {
      rec.rows = (rec.rows as unknown[]).map((row) =>
        Array.isArray(row) ? row.map((cell) => (typeof cell === 'string' ? clampText(cell, 200) : cell)) : row,
      )
    }
  }
  clampWalk(root)

  // 3. Last resort: single callout (still a valid root).
  if (!fits()) {
    return {
      type: 'stack',
      v: 1,
      title: root.title,
      children: [{ type: 'callout', text: '内容超出面板预算，请在网页工作台查看完整数据。', tone: 'warn' }],
    }
  }
  return root
}

// ── Variable flattening (flat keyValue, NEVER a tree — no tree component) ────

export interface FlatVariable {
  path: string
  value: string
}

export interface FlattenResult {
  items: FlatVariable[]
  total: number
  truncated: boolean
}

function displayValue(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.length} 项]`
  if (typeof value === 'object') return Object.keys(value as object).length === 0 ? '{}' : '{…}'
  return String(value)
}

/**
 * Depth-first flatten of a variable tree into `path → display` pairs.
 * Leaves are scalars; empty objects/arrays count as leaves.
 */
export function flattenVariables(
  state: Record<string, unknown> | null | undefined,
  maxItems = 24,
): FlattenResult {
  // An empty root means "no variables" (not a `(root) {}` leaf).
  if (!state || Object.keys(state).length === 0) {
    return { items: [], total: 0, truncated: false }
  }
  const items: FlatVariable[] = []
  let total = 0
  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > 12) return
    const isObj = !!node && typeof node === 'object'
    const entries = isObj
      ? Array.isArray(node)
        ? (node as unknown[]).map((v, i) => [String(i), v] as const)
        : Object.entries(node as Record<string, unknown>)
      : []
    if (!isObj || entries.length === 0) {
      total += 1
      if (items.length < maxItems) {
        items.push({ path: path || '(root)', value: clampText(displayValue(node), 200) })
      }
      return
    }
    for (const [key, child] of entries) {
      const childPath = path
        ? Array.isArray(node)
          ? `${path}[${key}]`
          : `${path}.${key}`
        : key
      walk(child, childPath, depth + 1)
    }
  }
  walk(state ?? {}, '', 0)
  return { items, total, truncated: total > items.length }
}

// ── Pagination ───────────────────────────────────────────────────────────────

export interface PageResult<T> {
  rows: T[]
  page: number
  pages: number
  total: number
}

export function paginate<T>(items: T[], page: number, pageSize: number): PageResult<T> {
  const size = Math.max(1, Math.floor(pageSize))
  const total = items.length
  const pages = Math.max(1, Math.ceil(total / size))
  const current = Math.min(Math.max(0, Math.floor(page)), pages - 1)
  return { rows: items.slice(current * size, current * size + size), page: current, pages, total }
}
