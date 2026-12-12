/**
 * Comfortable reading viewer for Writing Preset module content (pure React, ZERO innerHTML).
 * Highlights `{{macro}}` / `{[macro]}` tokens, `<xml>` tags, and markdown `#` heading lines.
 */

import { useMemo, type ReactNode } from 'react'

export function formatChars(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k 字`
  return `${n} 字`
}

export function PromptContentReader({ content }: { content: string }) {
  const lines = useMemo(() => String(content || '').replace(/\r\n/g, '\n').split('\n'), [content])

  if (!content.trim()) {
    return (
      <div className="tv3-field-hint" style={{ padding: '12px 0' }}>
        （此模块正文为空，可切换到「编辑正文」填写提示词要求）
      </div>
    )
  }

  const renderInline = (line: string): ReactNode[] => {
    const tokenRe = /(\{\{[^}]+\}\}|\{\[[^\]]+\]\}|<\/?[a-zA-Z_][\w:-]*(?:\s[^<>]{0,80})?\/?>)/g
    const nodes: ReactNode[] = []
    let lastIdx = 0
    let m: RegExpExecArray | null
    let key = 0
    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index > lastIdx) {
        nodes.push(line.slice(lastIdx, m.index))
      }
      const tok = m[0]
      const isMacro = tok.startsWith('{{') || tok.startsWith('{[')
      nodes.push(
        <span key={key++} className={isMacro ? 'tv3-mod-token-macro' : 'tv3-mod-token-tag'}>
          {tok}
        </span>,
      )
      lastIdx = m.index + tok.length
    }
    if (lastIdx < line.length) {
      nodes.push(line.slice(lastIdx))
    }
    return nodes
  }

  return (
    <div className="tv3-mod-reader-inner">
      {lines.map((line, idx) => {
        const trimmed = line.trim()
        if (!trimmed) {
          return <div key={idx} className="tv3-mod-line-empty" />
        }
        const isHeading = /^#{1,4}\s+\S/.test(trimmed) || /^【[^】]{1,36}】$/.test(trimmed)
        return (
          <p key={idx} className={`tv3-mod-line ${isHeading ? 'tv3-mod-line-heading' : ''}`}>
            {renderInline(line)}
          </p>
        )
      })}
    </div>
  )
}
