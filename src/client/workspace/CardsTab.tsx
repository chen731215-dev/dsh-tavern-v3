/**
 * Workspace Tab 1: Character Cards Gallery (4:5 portrait) + Pre-Import Inspection + Detail Editor.
 */

import { useEffect, useMemo, useState } from 'react'
import type { CardImportRequest, CardImportResponse } from '../../core/api-contract'
import { extractPngCardJson } from '../../core/card-parser'
import type { CharacterCard } from '../../core/types'
import { serializeInitvar } from '../../core/var-engine'
import { api } from '../api'
import {
  IconAlert,
  IconCard,
  IconCheck,
  IconChevron,
  IconDownload,
  IconPlus,
  IconTrash,
} from '../components/Icons'
import {
  Badge,
  Button,
  CollapsibleCard,
  DirtyBar,
  DropZone,
  EmptyState,
  Field,
  Modal,
  Toggle,
  monogramGradient,
  type DroppedFilePayload,
} from '../components/ui'
import { tavernStore, useBootstrap } from '../store'

interface PendingImport {
  request: CardImportRequest
  sourceUrl?: string
  preview: CardImportResponse
  importEmbeddedWorldbook: boolean
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Downsample a PNG data URL into a compact portrait thumbnail (<= ~60 KB) for fast upload & storage. */
async function buildCompactAvatarThumbnail(pngBase64: string): Promise<string | undefined> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return undefined
  return await new Promise<string | undefined>((resolve) => {
    const img = new Image()
    const timer = window.setTimeout(() => resolve(undefined), 3000)
    img.onload = () => {
      window.clearTimeout(timer)
      try {
        const maxSide = 360
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
        const w = Math.max(1, Math.round((img.naturalWidth || maxSide) * scale))
        const h = Math.max(1, Math.round((img.naturalHeight || maxSide) * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) return resolve(undefined)
        ctx.drawImage(img, 0, 0, w, h)
        const webp = canvas.toDataURL('image/webp', 0.82)
        if (webp.startsWith('data:image/webp;base64,') && webp.length < 320_000) {
          return resolve(webp)
        }
        const jpeg = canvas.toDataURL('image/jpeg', 0.82)
        return resolve(jpeg.length < 320_000 ? jpeg : undefined)
      } catch {
        resolve(undefined)
      }
    }
    img.onerror = () => {
      window.clearTimeout(timer)
      resolve(undefined)
    }
    img.src = `data:image/png;base64,${pngBase64}`
  })
}

/**
 * Fast-path client-side PNG metadata extraction:
 * For standard uncompressed `tEXt`/`iTXt` SillyTavern PNG cards (the vast majority),
 * extracts compact JSON + downsampled portrait thumbnail locally so we upload ~150 KB
 * instead of 15–30 MB base64 pixels twice. Falls back to full `fileBase64` for compressed `zTXt`.
 */
async function prepareCardImportRequest(payload: DroppedFilePayload): Promise<CardImportRequest> {
  if (payload.isPng && payload.fileBase64) {
    try {
      const bytes = decodeBase64ToBytes(payload.fileBase64)
      const parsed = extractPngCardJson(bytes)
      const avatarDataUrl = await buildCompactAvatarThumbnail(payload.fileBase64)
      return {
        fileName: payload.fileName,
        jsonText: JSON.stringify(parsed),
        ...(avatarDataUrl ? { avatarDataUrl } : {}),
      }
    } catch {
      // Compressed zTXt / iTXt chunk or non-standard PNG: fall back to Host inflateSync
    }
  }
  return {
    fileName: payload.fileName,
    fileBase64: payload.fileBase64,
    jsonText: payload.jsonText,
  }
}

const GREETING_TEMPLATES: Array<{ label: string; text: string }> = [
  {
    label: '初遇切入',
    text: '细雨打在窗檐上，{{char}}抬眼看向推门而入的{{user}}，目光略作停顿后放下了手中的物件。\n\n“比约定时间早到了一会儿。先坐吧，外头风大。”',
  },
  {
    label: '日常互动',
    text: '午后的阳光斜斜洒在桌面上，{{char}}一边整理手头的琐事，一边随口朝{{user}}偏了偏头。\n\n“正好你也在——帮我拿个主意？”',
  },
  {
    label: '冲突转折',
    text: '空气骤然绷紧，{{char}}一步挡在门廊前，神色比平日冷静得多，低声向{{user}}示意。\n\n“别出声，情况有变。我们只有三分钟决定往哪边走。”',
  },
  {
    label: '久别重逢',
    text: '人群散去后的长街安静得出奇，{{char}}在路灯下站定，望着迎面走来的{{user}}，唇角终于露出一点真切的笑意。\n\n“好久不见，{{user}}。没想到会在这里碰上。”',
  },
]

export function CardsTab() {
  const { bootstrap } = useBootstrap()
  const cards = bootstrap?.cards ?? []
  const defaultCardId = bootstrap?.config.defaultCardId ?? null

  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<CharacterCard | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null)
  const [importing, setImporting] = useState(false)
  const [urlImportOpen, setUrlImportOpen] = useState(false)
  const [importUrlText, setImportUrlText] = useState('')
  const [batchMode, setBatchMode] = useState(false)
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([])

  const selectedCard = useMemo(
    () => (selectedId ? cards.find((c) => c.id === selectedId) ?? null : null),
    [cards, selectedId],
  )

  useEffect(() => {
    if (!selectedCard) {
      setDraft(null)
      setLoadingDetail(false)
      setDirty(false)
      return
    }
    if (!selectedCard.lite) {
      setDraft(JSON.parse(JSON.stringify(selectedCard)) as CharacterCard)
      setLoadingDetail(false)
      setDirty(false)
      return
    }
    let cancelled = false
    setDraft(null)
    setLoadingDetail(true)
    setDirty(false)
    void tavernStore
      .ensureCardFull(selectedCard.id)
      .then((full) => {
        if (cancelled) return
        if (full) {
          setDraft(JSON.parse(JSON.stringify(full)) as CharacterCard)
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedCard])

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return cards
    return cards.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.tags.some((t) => t.toLowerCase().includes(q)),
    )
  }, [cards, query])

  const patchDraft = (patch: Partial<CharacterCard>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
    setDirty(true)
  }

  const handleInspectFile = async (payload: DroppedFilePayload) => {
    setImporting(true)
    try {
      const prepared = await prepareCardImportRequest(payload)
      const preview = await api.importCard({
        ...prepared,
        dryRun: true,
      })
      setPendingImport({
        request: prepared,
        preview,
        importEmbeddedWorldbook: Boolean(preview.inspection.embeddedWorldbook),
      })
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '解析角色卡失败', 'err')
    } finally {
      setImporting(false)
    }
  }

  const handleBatchImport = async (payloads: DroppedFilePayload[]) => {
    setImporting(true)
    let okCount = 0
    const errors: string[] = []
    try {
      for (const payload of payloads) {
        try {
          const prepared = await prepareCardImportRequest(payload)
          await api.importCard({
            ...prepared,
            dryRun: false,
            importEmbeddedWorldbook: true,
          })
          okCount++
        } catch (err) {
          errors.push(`${payload.fileName}: ${err instanceof Error ? err.message : '解析失败'}`)
        }
      }
      await tavernStore.refreshAll()
      if (errors.length === 0) {
        tavernStore.toast(`批量导入完成：成功导入 ${okCount} 张角色卡（含内嵌世界书）`, 'ok')
      } else {
        tavernStore.toast(
          `批量导入完成：成功 ${okCount} 张，失败 ${errors.length} 张（${errors[0]}）`,
          okCount > 0 ? 'info' : 'err',
        )
      }
    } finally {
      setImporting(false)
    }
  }

  const toggleBatchSelect = (cardId: string) => {
    setBatchSelectedIds((prev) =>
      prev.includes(cardId) ? prev.filter((id) => id !== cardId) : [...prev, cardId],
    )
  }

  const handleBatchExport = async () => {
    const pickedLite = cards.filter((c) => batchSelectedIds.includes(c.id))
    if (pickedLite.length === 0) {
      tavernStore.toast('请先勾选至少 1 张角色卡', 'info')
      return
    }
    const picked = (
      await Promise.all(pickedLite.map((c) => tavernStore.ensureCardFull(c.id)))
    ).filter((c): c is CharacterCard => Boolean(c))
    const embIds = Array.from(
      new Set(picked.map((c) => c.embeddedWorldbookId).filter((id): id is string => Boolean(id))),
    )
    const linkedBooks = (
      await Promise.all(embIds.map((id) => tavernStore.ensureWorldbookFull(id)))
    ).filter((w): w is NonNullable<typeof w> => Boolean(w))
    const bundle = {
      format: 'dsh-tavern-library-bundle',
      version: 1,
      exportedAt: Date.now(),
      appVersion: bootstrap?.version || '3.6.2',
      cards: picked,
      worldbooks: linkedBooks,
      presets: [],
      personas: [],
      regexRules: [],
    }
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `tavern-cards-batch-${picked.length}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    tavernStore.toast(
      `已批量导出 ${picked.length} 张角色卡${linkedBooks.length > 0 ? `及 ${linkedBooks.length} 本内嵌世界书` : ''}（可在「正则与设置」一键导入）`,
      'ok',
    )
  }

  const handleImportFromUrl = async (directSave: boolean) => {
    const cleanUrl = importUrlText.trim()
    if (!cleanUrl) {
      tavernStore.toast('请粘贴角色卡下载链接（支持 Discord / SillyTavern 快速导入 URL）', 'info')
      return
    }
    setImporting(true)
    try {
      const res = await api.importCardFromUrl({
        url: cleanUrl,
        dryRun: !directSave,
        importEmbeddedWorldbook: true,
      })
      if (directSave) {
        setImportUrlText('')
        setUrlImportOpen(false)
        await tavernStore.refreshAll()
        tavernStore.toast(`已从链接导入角色卡「${res.card?.name || res.inspection.card.name}」`, 'ok')
        if (res.card?.id) setSelectedId(res.card.id)
      } else {
        setPendingImport({
          request: {
            fileName: cleanUrl.split('?')[0]?.split('/').pop() || 'remote-card.png',
            jsonText: undefined,
            fileBase64: undefined,
          },
          sourceUrl: cleanUrl,
          preview: res,
          importEmbeddedWorldbook: Boolean(res.inspection.embeddedWorldbook),
        })
      }
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '从链接导入角色卡失败', 'err')
    } finally {
      setImporting(false)
    }
  }

  const handleConfirmImport = async () => {
    if (!pendingImport) return
    setImporting(true)
    try {
      const res = pendingImport.sourceUrl
        ? await api.importCardFromUrl({
            url: pendingImport.sourceUrl,
            dryRun: false,
            importEmbeddedWorldbook: pendingImport.importEmbeddedWorldbook,
          })
        : await api.importCard({
            ...pendingImport.request,
            dryRun: false,
            importEmbeddedWorldbook: pendingImport.importEmbeddedWorldbook,
          })
      setPendingImport(null)
      if (pendingImport.sourceUrl) {
        setImportUrlText('')
        setUrlImportOpen(false)
      }
      await tavernStore.refreshAll()
      tavernStore.toast(`已导入角色卡「${res.card?.name || res.inspection.card.name}」`, 'ok')
      if (res.card?.id) setSelectedId(res.card.id)
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '导入角色卡失败', 'err')
    } finally {
      setImporting(false)
    }
  }

  const handleCreateBlank = async () => {
    try {
      const created = await api.createCard({
        name: '新角色',
        description: '',
        personality: '',
        scenario: '',
        firstMessage: '',
        alternateGreetings: [],
        tags: [],
      })
      await tavernStore.refreshAll()
      setSelectedId(created.id)
      tavernStore.toast('已新建空白角色卡', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '新建失败', 'err')
    }
  }

  const handleSave = async () => {
    if (!draft) return
    setSaving(true)
    try {
      await api.updateCard(draft.id, {
        name: draft.name.trim() || '未命名角色',
        creator: draft.creator,
        tags: draft.tags,
        description: draft.description,
        personality: draft.personality,
        scenario: draft.scenario,
        firstMessage: draft.firstMessage,
        alternateGreetings: draft.alternateGreetings,
        systemPrompt: draft.systemPrompt,
        postHistoryInstructions: draft.postHistoryInstructions,
        appearancePrompt: draft.appearancePrompt,
        regexScripts: draft.regexScripts,
      })
      await tavernStore.refreshAll()
      setDirty(false)
      tavernStore.toast('角色卡已保存', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err')
    } finally {
      setSaving(false)
    }
  }

  const handleSetDefault = async (cardId: string) => {
    try {
      await api.updateConfig({ defaultCardId: cardId })
      await tavernStore.refreshAll()
      tavernStore.toast('已设为新会话默认角色卡', 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '设置失败', 'err')
    }
  }

  const handleDelete = async (card: CharacterCard) => {
    if (!window.confirm(`确定删除角色卡「${card.name}」？此操作不可撤销。`)) return
    try {
      await api.deleteCard(card.id)
      setSelectedId(null)
      await tavernStore.refreshAll()
      tavernStore.toast(`已删除「${card.name}」`, 'ok')
    } catch (err) {
      tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
    }
  }

  // ── Detail Editor View ───────────────────────────────────────────────────
  if (selectedCard && loadingDetail && !draft) {
    return (
      <div className="tv3-ws-inner">
        <div className="tv3-toolbar">
          <div className="tv3-row">
            <Button variant="ghost" size="sm" onClick={() => setSelectedId(null)}>
              <IconChevron size={15} dir="left" />
              <span>返回列表</span>
            </Button>
            <strong style={{ fontSize: 15 }}>{selectedCard.name || '未命名角色'}</strong>
          </div>
        </div>
        <div className="tv3-card" style={{ padding: 24, textAlign: 'center', opacity: 0.75 }}>
          正在按需加载角色卡完整设定与内置脚本…
        </div>
      </div>
    )
  }

  if (draft && selectedCard) {
    const isDefault = defaultCardId === draft.id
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
            <strong style={{ fontSize: 15 }}>{draft.name || '未命名角色'}</strong>
            {isDefault && <Badge tone="brand">默认卡</Badge>}
            {draft.compatSummary.hasHtmlStatusBar && <Badge tone="success">HTML状态栏</Badge>}
            {draft.compatSummary.hasVariables && <Badge tone="warn">变量系统</Badge>}
          </div>
          <div className="tv3-row">
            {!isDefault && (
              <Button variant="secondary" size="sm" onClick={() => void handleSetDefault(draft.id)}>
                <IconCheck size={14} />
                <span>设为默认卡</span>
              </Button>
            )}
            <a
              href={api.exportCardUrl(draft.id)}
              download={`${draft.name || 'card'}.json`}
              className="tv3-btn tv3-btn-secondary tv3-btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <IconDownload size={14} />
              <span>导出 ST V2 JSON</span>
            </a>
            <Button variant="danger" size="sm" onClick={() => void handleDelete(selectedCard)}>
              <IconTrash size={14} />
              <span>删除</span>
            </Button>
          </div>
        </div>

        <div className="tv3-card">
          <div className="tv3-grid-2">
            <Field label="角色名 ({{char}})">
              <input
                className="tv3-input"
                value={draft.name}
                onChange={(e) => patchDraft({ name: e.target.value })}
              />
            </Field>
            <Field label="标签（逗号分隔）">
              <input
                className="tv3-input"
                defaultValue={draft.tags.join(', ')}
                key={`tags-${draft.id}`}
                placeholder="例如：奇幻, 悬疑, 现代"
                onBlur={(e) =>
                  patchDraft({
                    tags: e.target.value
                      .split(/[,，]/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
          </div>
        </div>

        <div className="tv3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Field label="角色设定 (Description)">
            <textarea
              className="tv3-textarea"
              rows={6}
              value={draft.description}
              onChange={(e) => patchDraft({ description: e.target.value })}
            />
          </Field>
          <div className="tv3-grid-2">
            <Field label="性格特征 (Personality)">
              <textarea
                className="tv3-textarea"
                rows={4}
                value={draft.personality}
                onChange={(e) => patchDraft({ personality: e.target.value })}
              />
            </Field>
            <Field label="场景背景 (Scenario)">
              <textarea
                className="tv3-textarea"
                rows={4}
                value={draft.scenario}
                onChange={(e) => patchDraft({ scenario: e.target.value })}
              />
            </Field>
          </div>
          <Field label="主开场白 (First Message)">
            <textarea
              className="tv3-textarea"
              rows={5}
              value={draft.firstMessage}
              onChange={(e) => patchDraft({ firstMessage: e.target.value })}
            />
          </Field>
          <Field
            label="角色外貌锚点（本地 ComfyUI 生图专用 · 可选）"
            hint="填写角色固定发色、瞳色、体型、标志性服饰，开启 ComfyUI 剧情插图时会自动拼接以保持画风与人物一致。"
          >
            <textarea
              className="tv3-textarea"
              rows={2}
              placeholder="例如：银色长发高马尾，琥珀色眼眸，身着深蓝滚金边旅行斗篷与白色衬衫"
              value={draft.appearancePrompt ?? ''}
              onChange={(e) => patchDraft({ appearancePrompt: e.target.value })}
            />
          </Field>
        </div>

        <CollapsibleCard
          title="备用开场白 (Alternate Greetings)"
          badge={<Badge>{draft.alternateGreetings.length} 段</Badge>}
          defaultOpen={draft.alternateGreetings.length > 0}
        >
          {draft.alternateGreetings.map((greeting, idx) => (
            <div key={idx} className="tv3-field">
              <div className="tv3-field-label">
                <span>备用开场白 #{idx + 1}（{greeting.length} 字）</span>
                <div className="tv3-row" style={{ gap: 4 }}>
                  <Button
                    variant="ghost"
                    size="sm"
                    title="与主开场白互换"
                    onClick={() => {
                      const prevFirst = draft.firstMessage
                      const next = draft.alternateGreetings.slice()
                      next[idx] = prevFirst
                      patchDraft({ firstMessage: greeting, alternateGreetings: next })
                      tavernStore.toast(`已将备用开场白 #${idx + 1} 设为主开场白`, 'info')
                    }}
                  >
                    设为主开场
                  </Button>
                  {idx > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      title="上移"
                      aria-label="上移"
                      onClick={() => {
                        const next = draft.alternateGreetings.slice()
                        ;[next[idx - 1], next[idx]] = [next[idx]!, next[idx - 1]!]
                        patchDraft({ alternateGreetings: next })
                      }}
                    >
                      <IconChevron size={13} dir="up" />
                    </Button>
                  )}
                  {idx < draft.alternateGreetings.length - 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      title="下移"
                      aria-label="下移"
                      onClick={() => {
                        const next = draft.alternateGreetings.slice()
                        ;[next[idx + 1], next[idx]] = [next[idx]!, next[idx + 1]!]
                        patchDraft({ alternateGreetings: next })
                      }}
                    >
                      <IconChevron size={13} dir="down" />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const next = draft.alternateGreetings.filter((_, i) => i !== idx)
                      patchDraft({ alternateGreetings: next })
                    }}
                  >
                    <IconTrash size={13} />
                    <span>移除</span>
                  </Button>
                </div>
              </div>
              <textarea
                className="tv3-textarea"
                rows={4}
                value={greeting}
                onChange={(e) => {
                  const next = draft.alternateGreetings.slice()
                  next[idx] = e.target.value
                  patchDraft({ alternateGreetings: next })
                }}
              />
            </div>
          ))}
          <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 6 }}>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => patchDraft({ alternateGreetings: [...draft.alternateGreetings, ''] })}
            >
              <IconPlus size={14} />
              <span>新增空白开场白</span>
            </Button>
            {GREETING_TEMPLATES.map((tpl) => (
              <Button
                key={tpl.label}
                variant="ghost"
                size="sm"
                onClick={() =>
                  patchDraft({ alternateGreetings: [...draft.alternateGreetings, tpl.text] })
                }
              >
                + 模板：{tpl.label}
              </Button>
            ))}
          </div>
        </CollapsibleCard>

        <CollapsibleCard
          title="卡内嵌正则脚本 (Card Regex Scripts)"
          badge={<Badge>{draft.regexScripts.length} 条</Badge>}
        >
          {draft.regexScripts.length === 0 ? (
            <div className="tv3-field-hint">该角色卡未携带内嵌正则脚本。</div>
          ) : (
            <div className="tv3-list">
              {draft.regexScripts.map((rx, idx) => (
                <div key={rx.id || idx} className="tv3-list-row">
                  <div className="tv3-list-main">
                    <div className="tv3-list-title">
                      <span>{rx.name || `脚本 ${idx + 1}`}</span>
                      {rx.markdownOnly && <Badge tone="brand">仅显示</Badge>}
                      {rx.promptOnly && <Badge tone="warn">仅提示词</Badge>}
                    </div>
                    <div className="tv3-list-sub tv3-mono">{rx.findRegex}</div>
                  </div>
                  <Toggle
                    checked={!rx.disabled}
                    label={`切换 ${rx.name}`}
                    onChange={(enabled) => {
                      const next = draft.regexScripts.slice()
                      next[idx] = { ...rx, disabled: !enabled }
                      patchDraft({ regexScripts: next })
                    }}
                  />
                </div>
              ))}
            </div>
          )}
        </CollapsibleCard>

        <CollapsibleCard
          title="提取的变量初值预览 (Initvar)"
          badge={
            <Badge tone={draft.initvarData ? 'success' : 'neutral'}>
              {draft.initvarData ? `${Object.keys(draft.initvarData).length} 个顶层键` : '无'}
            </Badge>
          }
        >
          {draft.initvarData ? (
            <pre className="tv3-code-pre">{serializeInitvar(draft.initvarData)}</pre>
          ) : (
            <div className="tv3-field-hint">
              未检测到 &lt;initvar&gt; 或 &lt;VariableInsert&gt; 初始变量定义。
            </div>
          )}
        </CollapsibleCard>

        <DirtyBar
          dirty={dirty}
          saving={saving}
          onSave={() => void handleSave()}
          onReset={() => {
            setDraft(JSON.parse(JSON.stringify(selectedCard)) as CharacterCard)
            setDirty(false)
          }}
        />
      </div>
    )
  }

  // ── Gallery View ─────────────────────────────────────────────────────────
  return (
    <div className="tv3-ws-inner">
      <div className="tv3-toolbar">
        <div className="tv3-search-wrap">
          <input
            className="tv3-input tv3-search-input"
            placeholder="搜索角色名、标签或简介（按 / 快速聚焦）…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="tv3-row" style={{ flexWrap: 'wrap' }}>
          <DropZone
            compact
            multiple
            accept=".png,.json,image/png,application/json"
            label={importing ? '正在解析角色卡…' : '拖拽/批量导入 (PNG/JSON)'}
            disabled={importing}
            onFile={handleInspectFile}
            onFiles={handleBatchImport}
            onError={(err) => tavernStore.toast(err.message, 'err')}
          />
          <Button
            variant={urlImportOpen ? 'primary' : 'secondary'}
            size="sm"
            disabled={importing}
            onClick={() => setUrlImportOpen((v) => !v)}
          >
            <IconDownload size={14} />
            <span>URL 导入</span>
          </Button>
          {cards.length > 0 && (
            <Button
              variant={batchMode ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => {
                setBatchMode((v) => !v)
                setBatchSelectedIds([])
              }}
            >
              <span>{batchMode ? '退出批量' : '批量导出'}</span>
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={() => void handleCreateBlank()}>
            <IconPlus size={14} />
            <span>新建空白卡</span>
          </Button>
        </div>
      </div>

      {urlImportOpen && (
        <div
          className="tv3-card"
          style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          <div className="tv3-row-between">
            <strong style={{ fontSize: 13 }}>通过 SillyTavern 快速导入 URL 导入角色卡</strong>
            <Button variant="ghost" size="sm" onClick={() => setUrlImportOpen(false)}>
              收起
            </Button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--tv3-text-2)' }}>
            支持直接粘贴 Discord 附件链接（<code>cdn.discordapp.com/attachments/.../*.png?...</code>）或任意
            PNG/JSON 角色卡直链，自动下载并解析内嵌世界书、正则与初始变量。
          </div>
          <div className="tv3-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              className="tv3-input"
              style={{ flex: '1 1 320px' }}
              value={importUrlText}
              onChange={(e) => setImportUrlText(e.target.value)}
              placeholder="粘贴角色卡 URL（例如 https://cdn.discordapp.com/attachments/.../xxx.png?...）"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !importing) void handleImportFromUrl(true)
              }}
            />
            <Button
              variant="secondary"
              size="sm"
              loading={importing}
              onClick={() => void handleImportFromUrl(false)}
            >
              预检
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={importing}
              onClick={() => void handleImportFromUrl(true)}
            >
              <IconDownload size={13} />
              <span>直接导入</span>
            </Button>
          </div>
        </div>
      )}

      {batchMode && (
        <div className="tv3-batch-bar">
          <div className="tv3-row" style={{ gap: 8 }}>
            <Badge tone="brand">已选 {batchSelectedIds.length} / {filteredCards.length} 张</Badge>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setBatchSelectedIds(
                  batchSelectedIds.length === filteredCards.length
                    ? []
                    : filteredCards.map((c) => c.id),
                )
              }
            >
              {batchSelectedIds.length === filteredCards.length ? '取消全选' : '全选当前列表'}
            </Button>
          </div>
          <Button
            variant="primary"
            size="sm"
            disabled={batchSelectedIds.length === 0}
            onClick={handleBatchExport}
          >
            <IconDownload size={14} />
            <span>导出选中角色卡包</span>
          </Button>
        </div>
      )}

      {filteredCards.length === 0 ? (
        <EmptyState
          icon={<IconCard size={30} />}
          title={cards.length === 0 ? '还没有角色卡' : '未找到匹配的角色卡'}
          description={
            cards.length === 0
              ? '支持拖拽导入 SillyTavern V2/V3 角色卡（PNG / JSON），自动保留 HTML 状态栏、内嵌世界书与初始变量。'
              : '尝试更换搜索关键词。'
          }
          action={
            cards.length === 0 ? (
              <div className="tv3-row" style={{ justifyContent: 'center' }}>
                <DropZone
                  compact
                  accept=".png,.json,image/png,application/json"
                  label={importing ? '正在解析…' : '导入角色卡 (PNG/JSON)'}
                  disabled={importing}
                  onFile={handleInspectFile}
                  onError={(err) => tavernStore.toast(err.message, 'err')}
                />
                <Button variant="primary" size="sm" onClick={() => void handleCreateBlank()}>
                  <IconPlus size={14} />
                  <span>新建空白卡</span>
                </Button>
              </div>
            ) : undefined
          }
        />
      ) : (
        <div className="tv3-card-grid">
          {filteredCards.map((card) => {
            const isDefault = defaultCardId === card.id
            const isBatchPicked = batchMode && batchSelectedIds.includes(card.id)
            const initial = (card.name.trim()[0] || '?').toUpperCase()
            const cs = card.compatSummary
            return (
              <button
                key={card.id}
                type="button"
                className={`tv3-char-tile ${isDefault ? 'tv3-char-tile-default' : ''} ${isBatchPicked ? 'tv3-char-tile-picked' : ''}`}
                onClick={() => (batchMode ? toggleBatchSelect(card.id) : setSelectedId(card.id))}
              >
                <div className="tv3-char-poster">
                  {card.avatar ? (
                    <img src={card.avatar} alt={card.name} loading="lazy" />
                  ) : (
                    <div className="tv3-char-monogram" style={{ background: monogramGradient(card.name) }}>
                      {initial}
                    </div>
                  )}
                  <div className="tv3-char-poster-top">
                    {batchMode ? (
                      <Badge tone={isBatchPicked ? 'brand' : 'neutral'}>
                        {isBatchPicked ? '✓ 已选' : '点选'}
                      </Badge>
                    ) : isDefault ? (
                      <Badge tone="brand">默认</Badge>
                    ) : (
                      <span />
                    )}
                    {cs.worldbookEntries > 0 && <Badge tone="neutral">世界书 {cs.worldbookEntries}</Badge>}
                  </div>
                </div>
                <div className="tv3-char-meta">
                  <div className="tv3-char-name">{card.name}</div>
                  <div className="tv3-char-desc">
                    {card.description.trim() || card.scenario.trim() || '点击查看与编辑角色设定'}
                  </div>
                  <div className="tv3-char-badges">
                    {cs.hasHtmlStatusBar && <Badge tone="success">HTML状态栏</Badge>}
                    {cs.hasVariables && <Badge tone="warn">变量</Badge>}
                    {cs.greetingCount > 0 && <Badge>开场白×{cs.greetingCount}</Badge>}
                    {cs.regexCount > 0 && <Badge>正则×{cs.regexCount}</Badge>}
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      )}

      {/* Pre-Import Compatibility Inspection Modal */}
      <Modal
        open={pendingImport !== null}
        title="导入角色卡 · 兼容性预检"
        badge={<Badge tone="brand">全局库</Badge>}
        onClose={() => !importing && setPendingImport(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingImport(null)} disabled={importing}>
              取消
            </Button>
            <Button variant="primary" loading={importing} onClick={() => void handleConfirmImport()}>
              确认导入
            </Button>
          </>
        }
      >
        {pendingImport && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="tv3-row" style={{ alignItems: 'flex-start', gap: 14 }}>
              <div className="tv3-hero-avatar" style={{ width: 64, height: 80, borderRadius: 10 }}>
                {pendingImport.preview.inspection.card.avatar ? (
                  <img
                    src={pendingImport.preview.inspection.card.avatar}
                    alt={pendingImport.preview.inspection.card.name}
                  />
                ) : (
                  <div
                    className="tv3-char-monogram"
                    style={{
                      fontSize: 24,
                      background: monogramGradient(pendingImport.preview.inspection.card.name),
                    }}
                  >
                    {(pendingImport.preview.inspection.card.name[0] || '?').toUpperCase()}
                  </div>
                )}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 16, fontWeight: 650 }}>
                  {pendingImport.preview.inspection.card.name}
                </div>
                <div className="tv3-field-hint" style={{ marginTop: 4 }}>
                  文件：{pendingImport.request.fileName}
                </div>
                <div className="tv3-row" style={{ marginTop: 8 }}>
                  <Badge>开场白 × {pendingImport.preview.inspection.summary.greetingCount}</Badge>
                  <Badge>正则 × {pendingImport.preview.inspection.summary.regexCount}</Badge>
                  <Badge>世界书 × {pendingImport.preview.inspection.summary.worldbookEntries}</Badge>
                  {pendingImport.preview.inspection.summary.hasHtmlStatusBar && (
                    <Badge tone="success">含 HTML 状态栏</Badge>
                  )}
                  {pendingImport.preview.inspection.summary.hasVariables && (
                    <Badge tone="warn">含初始变量</Badge>
                  )}
                </div>
              </div>
            </div>

            {pendingImport.preview.inspection.warnings.length > 0 && (
              <div className="tv3-banner tv3-banner-warn">
                <IconAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  {pendingImport.preview.inspection.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              </div>
            )}

            {pendingImport.preview.inspection.embeddedWorldbook && (
              <label className="tv3-toggle-row" style={{ cursor: 'pointer' }}>
                <div className="tv3-toggle-text">
                  <span className="tv3-toggle-title">
                    同时导入内嵌世界书「{pendingImport.preview.inspection.embeddedWorldbook.name}」
                  </span>
                  <span className="tv3-toggle-desc">
                    包含 {pendingImport.preview.inspection.embeddedWorldbook.entries.length} 条设定词条，并自动关联到此角色卡。
                  </span>
                </div>
                <Toggle
                  checked={pendingImport.importEmbeddedWorldbook}
                  onChange={(next) =>
                    setPendingImport((prev) => (prev ? { ...prev, importEmbeddedWorldbook: next } : prev))
                  }
                />
              </label>
            )}

            {pendingImport.preview.inspection.card.initvarData && (
              <Field label="检测到的初始变量预览">
                <pre className="tv3-code-pre">
                  {serializeInitvar(pendingImport.preview.inspection.card.initvarData).slice(0, 1200)}
                </pre>
              </Field>
            )}
          </div>
        )}
      </Modal>
    </div>
  )
}
