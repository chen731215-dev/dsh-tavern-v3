/**
 * Interactive JSON/MUV/ERA Variable Tree Editor for RightSidebarTab.
 */

import { useEffect, useState } from 'react'
import { IconChevron } from '../components/Icons'
import { Badge, Toggle } from '../components/ui'

export function formatShortVal(val: unknown): string {
  if (val === undefined) return '∅'
  if (val === null) return 'null'
  if (typeof val === 'string') return val.length > 48 ? `${val.slice(0, 48)}…` : val
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  try {
    const s = JSON.stringify(val)
    return s.length > 56 ? `${s.slice(0, 56)}…` : s
  } catch {
    return String(val)
  }
}

function JsonArrayInput({
  value,
  disabled,
  onCommit,
}: {
  value: unknown[]
  disabled: boolean
  onCommit: (next: unknown) => void
}) {
  const serialized = JSON.stringify(value)
  const [text, setText] = useState(serialized)
  const [invalid, setInvalid] = useState(false)

  useEffect(() => {
    setText(serialized)
    setInvalid(false)
  }, [serialized])

  return (
    <input
      disabled={disabled}
      className="tv3-input tv3-var-input tv3-mono"
      title={invalid ? '请输入有效的 JSON 数组格式' : '编辑 JSON 数组，失焦生效'}
      style={invalid ? { borderColor: 'var(--dsw-alias-state-error-primary)' } : undefined}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        try {
          JSON.parse(e.target.value)
          setInvalid(false)
        } catch {
          setInvalid(true)
        }
      }}
      onBlur={() => {
        try {
          const parsed = JSON.parse(text)
          setInvalid(false)
          if (JSON.stringify(parsed) !== serialized) {
            onCommit(parsed)
          }
        } catch {
          setInvalid(true)
        }
      }}
    />
  )
}

export function VariableTreeNode({
  obj,
  prefix,
  query,
  readOnly,
  onChangeLeaf,
}: {
  obj: Record<string, unknown>
  prefix: string
  query: string
  readOnly: boolean
  onChangeLeaf: (path: string, nextVal: unknown) => void
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const entries = Object.entries(obj).filter(([k]) => !k.startsWith('$'))

  if (entries.length === 0) {
    return <div className="tv3-field-hint">（空对象）</div>
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {entries.map(([key, val]) => {
        const path = prefix ? `${prefix}.${key}` : key
        const isPlain = val !== null && typeof val === 'object' && !Array.isArray(val)

        if (isPlain) {
          const childObj = val as Record<string, unknown>
          if (query) {
            const matchSelf = path.toLowerCase().includes(query)
            const matchChild = JSON.stringify(childObj).toLowerCase().includes(query)
            if (!matchSelf && !matchChild) return null
          }
          const isClosed = Boolean(collapsed[path])
          return (
            <div key={path} className="tv3-var-group">
              <button
                type="button"
                className="tv3-var-group-hd"
                onClick={() => setCollapsed((prev) => ({ ...prev, [path]: !prev[path] }))}
              >
                <span className="tv3-row" style={{ gap: 5 }}>
                  <IconChevron size={13} dir={isClosed ? 'right' : 'down'} />
                  <span>{key}</span>
                </span>
                <Badge>{Object.keys(childObj).length}</Badge>
              </button>
              {!isClosed && (
                <div className="tv3-var-group-bd">
                  <VariableTreeNode
                    obj={childObj}
                    prefix={path}
                    query={query}
                    readOnly={readOnly}
                    onChangeLeaf={onChangeLeaf}
                  />
                </div>
              )}
            </div>
          )
        }

        if (query) {
          const hay = `${path} ${formatShortVal(val)}`.toLowerCase()
          if (!hay.includes(query)) return null
        }

        return (
          <div key={path} className="tv3-var-leaf">
            <span className="tv3-var-key" title={path}>
              {key}
            </span>
            {typeof val === 'boolean' ? (
              <Toggle
                checked={val}
                disabled={readOnly}
                label={path}
                onChange={(next) => onChangeLeaf(path, next)}
              />
            ) : typeof val === 'number' ? (
              <input
                type="number"
                disabled={readOnly}
                className="tv3-input tv3-var-input tv3-var-num"
                value={Number.isFinite(val) ? val : 0}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  if (Number.isFinite(n)) onChangeLeaf(path, n)
                }}
              />
            ) : Array.isArray(val) ? (
              <JsonArrayInput
                value={val}
                disabled={readOnly}
                onCommit={(next) => onChangeLeaf(path, next)}
              />
            ) : (
              <input
                disabled={readOnly}
                className="tv3-input tv3-var-input tv3-var-str"
                value={String(val ?? '')}
                onChange={(e) => onChangeLeaf(path, e.target.value)}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
