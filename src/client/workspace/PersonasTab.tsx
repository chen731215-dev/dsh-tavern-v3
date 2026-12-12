/**
 * Workspace Tab 4: Reusable Player Personas ({{user}} / {{persona}}) with position & depth control.
 */

import { useEffect, useMemo, useState } from 'react'
import type { PersonaPosition, PlayerPersona } from '../../core/types'
import { api } from '../api'
import { IconCheck, IconChevron, IconPlus, IconTrash, IconUser } from '../components/Icons'
import { Badge, Button, DirtyBar, EmptyState, Field } from '../components/ui'
import { tavernStore, useBootstrap } from '../store'

const POSITION_LABELS: Record<PersonaPosition, string> = {
  none: '不注入',
  before: '角色设定前',
  after: '角色设定后',
  depth: '按深度插入',
}

const PERSONA_TEMPLATES: Array<{
  label: string
  name: string
  title: string
  description: string
  position: PersonaPosition
}> = [
  {
    label: '异界旅人',
    name: '旅人',
    title: '游历四方的记录者',
    description: '性格沉稳好奇，善于倾听与观察细节，随身携带一本记录风土人情的旧笔记，遇事习惯先衡量局势再行动。',
    position: 'after',
  },
  {
    label: '都市调查员',
    name: '林深',
    title: '独立调查员',
    description: '思维缜密、言辞克制，擅长从零碎线索中梳理关联，面对异常事件保持冷静务实的态度。',
    position: 'after',
  },
  {
    label: '学院搭档',
    name: '阿澈',
    title: '同级搭档',
    description: '随和直率、反应敏锐，与同伴相处自然默契，既能接住轻松玩笑，也能在关键时刻并肩应对难题。',
    position: 'after',
  },
  {
    label: '纯粹旁观者',
    name: '过客',
    title: '低存在感路人',
    description: '不自带特殊背景或超凡能力，以普通人视角参与事件，把叙事重心更多留给角色与世界本身。',
    position: 'after',
  },
]

export function PersonasTab() {
  const { bootstrap } = useBootstrap()
  const personas = bootstrap?.personas ?? []
  const defaultPersonaId = bootstrap?.config.defaultPersonaId ?? null

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<PlayerPersona | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  const selectedPersona = useMemo(
    () => (selectedId ? personas.find((p) => p.id === selectedId) ?? null : null),
    [personas, selectedId],
  )

  useEffect(() => {
    if (selectedPersona) {
      setDraft({ ...selectedPersona })
      setDirty(false)
    } else {
      setDraft(null)
      setDirty(false)
    }
  }, [selectedPersona])

  const patchDraft = (patch: Partial<PlayerPersona>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
    setDirty(true)
  }

  const handleCreate = async (template?: (typeof PERSONA_TEMPLATES)[number]) => {
    try {
      const created = await api.createPersona({
        name: template?.name ?? '旅人',
        title: template?.title ?? '',
        description: template?.description ?? '',
        position: template?.position ?? 'after',
        depth: 1,
        role: 'system',
      })
      await tavernStore.refreshAll()
      setSelectedId(created.id)
      tavernStore.toast(template ? `已按「${template.label}」模板创建人设` : '已新建玩家人设', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '新建失败', 'err')
    }
  }

  const handleSave = async () => {
    if (!draft) return
    setSaving(true)
    try {
      await api.updatePersona(draft.id, {
        name: draft.name.trim() || '用户',
        title: draft.title,
        description: draft.description,
        position: draft.position,
        depth: draft.depth,
        role: draft.role,
      })
      await tavernStore.refreshAll()
      setDirty(false)
      tavernStore.toast('玩家人设已保存', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err')
    } finally {
      setSaving(false)
    }
  }

  const handleSetDefault = async (id: string) => {
    try {
      await api.updateConfig({ defaultPersonaId: id })
      await tavernStore.refreshAll()
      tavernStore.toast('已设为默认玩家人设', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '设置失败', 'err')
    }
  }

  const handleDelete = async (persona: PlayerPersona) => {
    if (!window.confirm(`确定删除玩家人设「${persona.name}」？`)) return
    try {
      await api.deletePersona(persona.id)
      setSelectedId(null)
      await tavernStore.refreshAll()
      tavernStore.toast(`已删除「${persona.name}」`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
    }
  }

  // ── Editor View ──────────────────────────────────────────────────────────
  if (draft && selectedPersona) {
    const isDefault = defaultPersonaId === draft.id
    return (
      <div className="tv3-ws-inner">
        <div className="tv3-toolbar">
          <div className="tv3-row">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (dirty && !window.confirm('当前存在未保存更改，确定放弃并返回列表？')) return
                setSelectedId(null)
              }}
            >
              <IconChevron size={15} dir="left" />
              <span>返回列表</span>
            </Button>
            <strong style={{ fontSize: 15 }}>{draft.name || '未命名人设'}</strong>
            {isDefault && <Badge tone="brand">默认人设</Badge>}
          </div>
          <div className="tv3-row">
            {!isDefault && (
              <Button variant="secondary" size="sm" onClick={() => void handleSetDefault(draft.id)}>
                <IconCheck size={14} />
                <span>设为默认人设</span>
              </Button>
            )}
            <Button variant="danger" size="sm" onClick={() => void handleDelete(selectedPersona)}>
              <IconTrash size={14} />
              <span>删除</span>
            </Button>
          </div>
        </div>

        <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="tv3-grid-2">
            <Field label="玩家名称 ({{user}})" hint="将替换角色卡与世界书中的 {{user}} 宏。">
              <input
                className="tv3-input"
                value={draft.name}
                onChange={(e) => patchDraft({ name: e.target.value })}
              />
            </Field>
            <Field label="身份 / 称谓（可选）" hint="例如：调查员、流浪剑士、新任店长">
              <input
                className="tv3-input"
                value={draft.title || ''}
                onChange={(e) => patchDraft({ title: e.target.value })}
              />
            </Field>
          </div>

          <Field
            label="人设描述 ({{persona}})"
            hint="描述你的外貌、性格、背景或能力，在角色卡中可用 {{persona}} 引用。"
          >
            <textarea
              className="tv3-textarea"
              rows={5}
              value={draft.description}
              onChange={(e) => patchDraft({ description: e.target.value })}
            />
          </Field>

          <div className="tv3-grid-2">
            <Field label="提示词注入位置">
              <select
                className="tv3-select"
                value={draft.position}
                onChange={(e) => patchDraft({ position: e.target.value as PersonaPosition })}
              >
                <option value="none">不注入（仅用于替换 {'{{user}}'} 宏）</option>
                <option value="before">角色设定前</option>
                <option value="after">角色设定后</option>
                <option value="depth">按深度插入</option>
              </select>
            </Field>

            <Field label="消息角色 (Role)">
              <select
                className="tv3-select"
                value={draft.role}
                onChange={(e) => patchDraft({ role: e.target.value as PlayerPersona['role'] })}
              >
                <option value="system">system</option>
                <option value="user">user</option>
                <option value="assistant">assistant</option>
              </select>
            </Field>
          </div>

          {draft.position === 'depth' && (
            <Field
              label={`插入深度：${draft.depth}`}
              hint="0 表示靠近提示词顶部，4 表示靠近提示词末尾。"
            >
              <input
                type="range"
                min={0}
                max={4}
                step={1}
                value={draft.depth}
                onChange={(e) => patchDraft({ depth: Number(e.target.value) })}
              />
            </Field>
          )}
        </div>

        <DirtyBar
          dirty={dirty}
          saving={saving}
          onSave={() => void handleSave()}
          onReset={() => {
            setDraft({ ...selectedPersona })
            setDirty(false)
          }}
        />
      </div>
    )
  }

  // ── List View ────────────────────────────────────────────────────────────
  return (
    <div className="tv3-ws-inner">
      <div className="tv3-toolbar">
        <div className="tv3-row">
          <Badge tone="brand">全局库</Badge>
          <span className="tv3-field-hint">
            创建可复用的玩家身份档案，不同会话可自由绑定不同人设。
          </span>
        </div>
        <Button variant="primary" size="sm" onClick={() => void handleCreate()}>
          <IconPlus size={14} />
          <span>新建人设</span>
        </Button>
      </div>

      <div className="tv3-card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>一键套用快速人设模板</span>
        <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {PERSONA_TEMPLATES.map((tpl) => (
            <Button
              key={tpl.label}
              variant="secondary"
              size="sm"
              onClick={() => void handleCreate(tpl)}
            >
              + {tpl.label}（{tpl.title}）
            </Button>
          ))}
        </div>
      </div>

      {personas.length === 0 ? (
        <EmptyState
          icon={<IconUser size={28} />}
          title="还没有玩家人设"
          description="新建玩家人设以定义 {{user}} 与 {{persona}}，让角色记住你的身份与外貌设定。"
          action={
            <Button variant="primary" size="sm" onClick={() => void handleCreate()}>
              <IconPlus size={14} />
              <span>新建人设</span>
            </Button>
          }
        />
      ) : (
        <div className="tv3-list">
          {personas.map((p) => {
            const isDefault = defaultPersonaId === p.id
            return (
              <div
                key={p.id}
                className="tv3-list-row tv3-list-row-click"
                onClick={() => setSelectedId(p.id)}
              >
                <div className="tv3-list-main">
                  <div className="tv3-list-title">
                    <IconUser size={15} />
                    <span>{p.name}</span>
                    {p.title && <Badge tone="neutral">{p.title}</Badge>}
                    {isDefault && <Badge tone="brand">默认</Badge>}
                    <Badge>
                      {POSITION_LABELS[p.position]}
                      {p.position === 'depth' ? ` (${p.depth})` : ''}
                    </Badge>
                  </div>
                  <div className="tv3-list-sub">
                    {p.description.trim() || '暂无详细人设描述'}
                  </div>
                </div>
                <IconChevron size={15} dir="right" />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
