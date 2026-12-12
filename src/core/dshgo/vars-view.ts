/**
 * dsh-go native adapter — session variables panel view (pure).
 *
 * Flat keyValue summary (≤24 items) — the native protocol has NO tree component,
 * so MUV/ERA trees are flattened to `path → value` pairs. Full tree stays in the
 * web workspace. v1 components: keyValue + text + table (recent diffs) + confirm.
 * Action ids handled by src/host/dshgo.ts: reset-vars.
 */

import { clampText, flattenVariables } from './budget'
import { L, type DshGoCaps, type DshGoView, type DshGoViewNode } from './types'

export interface VarDiffInput {
  path: string
  op: 'add' | 'replace' | 'remove'
  before: unknown
  after: unknown
}

export interface VarsViewInput {
  hasSession: boolean
  state: Record<string, unknown>
  lastDiffs: VarDiffInput[]
  revision: number
  canReset: boolean
  /** True when at least one previous checkpoint snapshot exists for one-tap undo */
  canUndo?: boolean
}

function diffCell(value: unknown): string {
  if (value === undefined) return '—'
  if (value === null) return 'null'
  if (typeof value === 'object') return clampText(JSON.stringify(value), 60)
  return clampText(String(value), 60)
}

export function buildVarsView(input: VarsViewInput, caps?: DshGoCaps): DshGoView {
  const title = L(caps, '会话变量', 'Variables')
  const children: DshGoViewNode[] = []

  if (!input.hasSession) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(caps, '请从对话中打开本面板查看该会话的变量。', 'Open from a session to see its variables.'),
    })
    return { type: 'stack', v: 1, title, children }
  }

  const flat = flattenVariables(input.state, 24)
  if (flat.items.length === 0) {
    children.push({
      type: 'callout',
      tone: 'info',
      text: L(
        caps,
        '本会话还没有变量。卡内 <initvar>、ERA JSON 与 _.set 都会自动落到这里。',
        'No variables yet. initvar / ERA / _.set land here automatically.',
      ),
    })
  } else {
    children.push({
      type: 'keyValue',
      items: flat.items.map((item) => [clampText(item.path, 200), item.value] as [string, string]),
    })
    children.push({
      type: 'text',
      tone: 'muted',
      text: L(
        caps,
        `共 ${flat.total} 项 · 版本 ${Math.max(0, input.revision)}${flat.truncated ? ' · 仅显示前 24 项' : ''}`,
        `${flat.total} leaves · rev ${Math.max(0, input.revision)}${flat.truncated ? ' · first 24 shown' : ''}`,
      ),
    })
    if (flat.truncated) {
      children.push({
        type: 'callout',
        tone: 'info',
        text: L(caps, '完整变量树请在网页工作台查看。', 'See the web workspace for the full tree.'),
      })
    }
  }

  if (input.lastDiffs.length > 0) {
    children.push({ type: 'text', text: L(caps, '最近变化', 'Recent changes') })
    children.push({
      type: 'table',
      columns: [L(caps, '路径', 'Path'), L(caps, '旧值', 'Before'), L(caps, '新值', 'After')],
      rows: input.lastDiffs.slice(0, 8).map((diff) => [
        clampText(diff.path, 200),
        diffCell(diff.before),
        diffCell(diff.after),
      ]),
    })
  }

  if (input.canUndo) {
    children.push({
      type: 'actions',
      items: [
        {
          id: 'rollback-prev',
          label: L(caps, '撤销上次变量变更', 'Undo last change'),
        },
      ],
    })
  }

  if (input.canReset) {
    children.push({
      type: 'confirm',
      id: 'reset-vars',
      confirmLabel: L(caps, '重置为初值', 'Reset'),
      cancelLabel: L(caps, '取消', 'Cancel'),
    })
  }

  return { type: 'stack', v: 1, title, children }
}
