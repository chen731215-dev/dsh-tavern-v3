/**
 * Quick Author's Note & Depth Injection Panel for RightSidebarTab.
 *
 * Lets players live-edit scene direction, pacing, tone, and ST-compatible injection
 * position/depth/role directly beside the chat without leaving the conversation.
 */

import { useEffect, useState } from 'react'
import type { AuthorNotePosition, AuthorNoteRole, SessionBinding } from '../../core/types'
import { estimateTokens } from '../../core/prompt-builder'
import { Badge, Button, DirtyBar, Field, Toggle } from '../components/ui'

export interface SidebarAuthorNotePanelProps {
  binding: SessionBinding
  experimentalRequestRewrite: boolean
  saving: boolean
  onSave: (patch: {
    authorNote: string
    authorNoteEnabled: boolean
    authorNotePosition: AuthorNotePosition
    authorNoteDepth: number
    authorNoteRole: AuthorNoteRole
  }) => Promise<void> | void
}

const QUICK_SNIPPETS: Array<{ label: string; text: string }> = [
  {
    label: '慢节奏细节',
    text: '放慢叙事节奏，重点刻画角色微表情、肢体动作、环境光影与对话留白，不要急于跳过当前场景。',
  },
  {
    label: '推进剧情',
    text: '本回合主动推进剧情发展，引入一个自然的新变数、伏笔或角色互动契机，避免原地踏步。',
  },
  {
    label: '强性格口吻',
    text: '严格贴合 {{char}} 的固有性格、说话习惯与立场反应，避免温和讨好或偏离人设。',
  },
  {
    label: '紧凑对话',
    text: '以自然干练的对白与简短动作描写为主，减少冗长心理独白与重复总结。',
  },
]

const QUICK_DEPTHS = [0, 1, 2, 4, 6]

const POSITION_LABELS: Record<AuthorNotePosition, string> = {
  'post-history': '文末（对话后）',
  'in-chat': '对话内深度',
  'before-prompt': '前置（设定开头）',
}

export function SidebarAuthorNotePanel({
  binding,
  experimentalRequestRewrite,
  saving,
  onSave,
}: SidebarAuthorNotePanelProps) {
  const baseText = binding.authorNote || ''
  const baseEnabled = binding.authorNoteEnabled !== false
  const basePos: AuthorNotePosition =
    binding.authorNotePosition === 'in-chat' || binding.authorNotePosition === 'before-prompt'
      ? binding.authorNotePosition
      : 'post-history'
  const baseDepth =
    typeof binding.authorNoteDepth === 'number' && Number.isFinite(binding.authorNoteDepth)
      ? Math.min(Math.max(Math.round(binding.authorNoteDepth), 0), 20)
      : 2
  const baseRole: AuthorNoteRole =
    binding.authorNoteRole === 'user' || binding.authorNoteRole === 'assistant'
      ? binding.authorNoteRole
      : 'system'

  const [text, setText] = useState(baseText)
  const [enabled, setEnabled] = useState(baseEnabled)
  const [position, setPosition] = useState<AuthorNotePosition>(basePos)
  const [depth, setDepth] = useState<number>(baseDepth)
  const [role, setRole] = useState<AuthorNoteRole>(baseRole)

  useEffect(() => {
    setText(baseText)
    setEnabled(baseEnabled)
    setPosition(basePos)
    setDepth(baseDepth)
    setRole(baseRole)
  }, [binding.sessionId, binding.updatedAt, baseText, baseEnabled, basePos, baseDepth, baseRole])

  const dirty =
    text !== baseText ||
    enabled !== baseEnabled ||
    position !== basePos ||
    depth !== baseDepth ||
    role !== baseRole

  const isActive = enabled && text.trim().length > 0
  const tokens = estimateTokens(text)

  const handleSave = () => {
    void onSave({
      authorNote: text,
      authorNoteEnabled: enabled,
      authorNotePosition: position,
      authorNoteDepth: Math.min(Math.max(Math.round(depth), 0), 20),
      authorNoteRole: role,
    })
  }

  const handleReset = () => {
    setText(baseText)
    setEnabled(baseEnabled)
    setPosition(basePos)
    setDepth(baseDepth)
    setRole(baseRole)
  }

  const appendSnippet = (snippet: string) => {
    setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${snippet}` : snippet))
    if (!enabled) setEnabled(true)
  }

  return (
    <>
      <div className="tv3-card" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="tv3-row-between">
          <div className="tv3-row" style={{ gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 650 }}>作者注释 (Author&apos;s Note)</span>
            <Badge tone={isActive ? 'success' : text.trim() ? 'warn' : 'neutral'}>
              {isActive
                ? position === 'in-chat'
                  ? `深度 ${depth}`
                  : POSITION_LABELS[position]
                : text.trim()
                  ? '已暂停'
                  : '未填写'}
            </Badge>
          </div>
          <Toggle
            label="启用作者注释"
            checked={enabled}
            onChange={(next) => setEnabled(next)}
          />
        </div>
        <div className="tv3-field-hint" style={{ margin: 0 }}>
          仅对当前会话生效，可随时暂停而不丢正文；支持 <code>{'{{char}}'}</code>、<code>{'{{user}}'}</code> 与 EJS 模板。
        </div>
      </div>

      <Field
        label="当前场景指导 / 文风与节奏要求"
        hint={text.trim() ? `约 ${text.length} 字 · ~${tokens} tokens · Ctrl+Enter 立即保存` : '留空则不注入任何作者注释'}
      >
        <textarea
          className="tv3-textarea"
          rows={5}
          placeholder="例：当前处于雨夜酒馆对峙场景，保持克制悬疑氛围，多写环境细节与角色微表情…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && dirty && !saving) {
              e.preventDefault()
              handleSave()
            }
          }}
        />
      </Field>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="tv3-row-between">
          <span className="tv3-section-label" style={{ margin: 0 }}>
            快捷追加片段
          </span>
          {text.trim().length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setText('')}>
              清空正文
            </Button>
          )}
        </div>
        <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {QUICK_SNIPPETS.map((item) => (
            <Button
              key={item.label}
              variant="secondary"
              size="sm"
              onClick={() => appendSnippet(item.text)}
            >
              + {item.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="tv3-card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>注入位置与深度</span>

        <Field label="注入位置">
          <select
            className="tv3-select"
            value={position}
            onChange={(e) => setPosition(e.target.value as AuthorNotePosition)}
          >
            <option value="post-history">文末（对话之后，紧邻生成）</option>
            <option value="in-chat">对话内深度注入（SillyTavern @D）</option>
            <option value="before-prompt">前置（系统设定最开头）</option>
          </select>
        </Field>

        {position === 'in-chat' && (
          <Field
            label={`注入深度：${depth}（0 = 最新消息之后，数值越大越靠前）`}
            hint={
              experimentalRequestRewrite
                ? '已开启请求改写：将在发送请求时精准插入聊天历史倒数第 N 条位置。'
                : '提示：未开启「实验性请求改写」时，深度注释仍会自动附于系统提示词尾部生效；如需精准插进历史轮次，请在工作台「写作预设」开启请求改写。'
            }
          >
            <div className="tv3-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <input
                type="number"
                className="tv3-input"
                style={{ width: 72 }}
                min={0}
                max={20}
                value={depth}
                onChange={(e) => {
                  const val = Number(e.target.value)
                  setDepth(Number.isFinite(val) ? Math.min(Math.max(Math.round(val), 0), 20) : 0)
                }}
              />
              {QUICK_DEPTHS.map((d) => (
                <Button
                  key={d}
                  variant={depth === d ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => setDepth(d)}
                >
                  D{d}
                </Button>
              ))}
            </div>
          </Field>
        )}

        <Field label="消息角色 (Role)">
          <select
            className="tv3-select"
            value={role}
            onChange={(e) => setRole(e.target.value as AuthorNoteRole)}
          >
            <option value="system">system（系统指令，推荐）</option>
            <option value="user">user（用户口吻提示）</option>
            <option value="assistant">assistant（助手视角补充）</option>
          </select>
        </Field>
      </div>

      <DirtyBar
        dirty={dirty}
        saving={saving}
        onSave={handleSave}
        onReset={handleReset}
      />
    </>
  )
}
