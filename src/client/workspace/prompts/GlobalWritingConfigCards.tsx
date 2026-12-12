/**
 * Global Writing & Behavior Controls Cards (rendered below the Writing Presets library list).
 */

import { useState } from 'react'
import type { TavernConfig } from '../../../core/types'
import { IconX } from '../../components/Icons'
import { Badge, Button, CollapsibleCard, DirtyBar, Field, Toggle } from '../../components/ui'

export interface GlobalWritingConfigCardsProps {
  cfgDraft: TavernConfig
  cfgDirty: boolean
  cfgSaving: boolean
  onPatchCfg: (patch: Partial<TavernConfig>) => void
  onSaveCfg: () => void
  onResetCfg: () => void
}

export function GlobalWritingConfigCards({
  cfgDraft,
  cfgDirty,
  cfgSaving,
  onPatchCfg,
  onSaveCfg,
  onResetCfg,
}: GlobalWritingConfigCardsProps) {
  const [newBannedWord, setNewBannedWord] = useState('')

  const addBannedWord = () => {
    const w = newBannedWord.trim()
    if (!w) return
    if (!cfgDraft.bannedWords.includes(w)) {
      onPatchCfg({ bannedWords: [...cfgDraft.bannedWords, w] })
    }
    setNewBannedWord('')
  }

  return (
    <>
      <div className="tv3-section-label" style={{ marginTop: 8 }}>
        <span>全局写作与行为控制（作用于所有启用酒馆的会话）</span>
      </div>

      <CollapsibleCard title="写作风格与防八股" defaultOpen>
        <Field label="全局附加写作要求" hint="会追加到所有启用酒馆的会话系统提示词中，支持 {{char}} / {{user}} 宏。">
          <textarea
            className="tv3-textarea"
            rows={4}
            value={cfgDraft.extraPrompt}
            onChange={(e) => onPatchCfg({ extraPrompt: e.target.value })}
          />
        </Field>
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">启用防八股文风约束</span>
            <span className="tv3-toggle-desc">减少“嘴角勾起弧度 / 空气凝固”等套话，禁止代写玩家心理与发言。</span>
          </div>
          <Toggle
            label="启用防八股文风约束"
            checked={cfgDraft.antiClicheEnabled}
            onChange={(antiClicheEnabled) => onPatchCfg({ antiClicheEnabled })}
          />
        </div>
        <Field label="禁用词 / 避免表达">
          <div className="tv3-row">
            <input
              className="tv3-input"
              style={{ maxWidth: 260 }}
              placeholder="输入禁用词后回车或点击添加"
              value={newBannedWord}
              onChange={(e) => setNewBannedWord(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addBannedWord()
                }
              }}
            />
            <Button variant="secondary" size="sm" onClick={addBannedWord}>
              添加
            </Button>
          </div>
          {cfgDraft.bannedWords.length > 0 && (
            <div className="tv3-chip-list" style={{ marginTop: 6 }}>
              {cfgDraft.bannedWords.map((w) => (
                <span key={w} className="tv3-tag-chip">
                  <span>{w}</span>
                  <button
                    type="button"
                    className="tv3-tag-remove"
                    aria-label={`移除 ${w}`}
                    onClick={() =>
                      onPatchCfg({ bannedWords: cfgDraft.bannedWords.filter((x) => x !== w) })
                    }
                  >
                    <IconX size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </Field>
      </CollapsibleCard>

      <CollapsibleCard title="模型行为约束">
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">纯扮演模式（引导模型不主动调用代码工具）</span>
            <span className="tv3-toggle-desc">防止模型在剧情演绎时误调终端或文件工具。</span>
          </div>
          <Toggle
            label="纯扮演模式"
            checked={cfgDraft.restrictCodingTools}
            onChange={(restrictCodingTools) => onPatchCfg({ restrictCodingTools })}
          />
        </div>
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">允许联网资料核实提示</span>
            <span className="tv3-toggle-desc">提示模型在涉及现实资料时可按需调用搜索。</span>
          </div>
          <Toggle
            label="允许联网资料核实提示"
            checked={cfgDraft.allowWebSearchHint}
            onChange={(allowWebSearchHint) => onPatchCfg({ allowWebSearchHint })}
          />
        </div>
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">将实时 MUV/ERA 变量表注入系统提示词</span>
            <span className="tv3-toggle-desc">以紧凑 YAML 摘要注入当前变量，保证剧情与数值一致。</span>
          </div>
          <Toggle
            label="将实时变量表注入系统提示词"
            checked={cfgDraft.injectVariablesToPrompt}
            onChange={(injectVariablesToPrompt) => onPatchCfg({ injectVariablesToPrompt })}
          />
        </div>
      </CollapsibleCard>

      <CollapsibleCard title="第二轮防暴增（世界书触发范围）" defaultOpen>
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">只用用户输入触发世界书</span>
            <span className="tv3-toggle-desc">
              开启后历史 AI 正文完全不再触发词条；关闭时仍会扫描最近窗口内的 AI 摘录（推荐关闭以防设定漂移）。
            </span>
          </div>
          <Toggle
            label="只用用户输入触发世界书"
            checked={cfgDraft.worldbookScanUserOnly}
            onChange={(worldbookScanUserOnly) => onPatchCfg({ worldbookScanUserOnly })}
          />
        </div>
        <Field
          label="扫描深度（最近消息条数）"
          hint="0 = 扫描全部历史；默认 2 只扫描最近一轮，避免上一轮长文把整个世界书重新触发。"
        >
          <input
            className="tv3-input"
            type="number"
            min={0}
            max={40}
            style={{ maxWidth: 120 }}
            value={cfgDraft.worldbookScanDepth}
            onChange={(e) =>
              onPatchCfg({
                worldbookScanDepth: Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : 2,
              })
            }
          />
        </Field>
        <Field
          label="历史 AI 消息参与扫描的字数上限"
          hint="只取该条消息的开头与结尾；0 = 不截断。设为 400 可显著降低关键词误触发。"
        >
          <input
            className="tv3-input"
            type="number"
            min={0}
            max={8000}
            style={{ maxWidth: 120 }}
            value={cfgDraft.worldbookScanAssistantChars}
            onChange={(e) =>
              onPatchCfg({
                worldbookScanAssistantChars: Number.isFinite(Number(e.target.value))
                  ? Number(e.target.value)
                  : 400,
              })
            }
          />
        </Field>
        <Field label="单次请求最多注入条目数" hint="0 = 不限；默认 12，防止前几轮就把整个世界书灌进系统提示词。">
          <input
            className="tv3-input"
            type="number"
            min={0}
            max={200}
            style={{ maxWidth: 120 }}
            value={cfgDraft.worldbookMaxEntries}
            onChange={(e) =>
              onPatchCfg({
                worldbookMaxEntries: Number.isFinite(Number(e.target.value))
                  ? Number(e.target.value)
                  : 12,
              })
            }
          />
        </Field>
      </CollapsibleCard>

      <CollapsibleCard title="酒馆模式提示词隔离">
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">屏蔽 DSH 编程身份与 AGENTS.md / 技能目录</span>
            <span className="tv3-toggle-desc">
              酒馆会话中清空“编程智能体”身份、工具说明与工作区指令，只保留角色卡 / 世界书 / 写作预设，避免模型以“编码助手”口吻拒答。
            </span>
          </div>
          <Toggle
            label="屏蔽编程身份与工作区指令"
            checked={cfgDraft.tavernPromptIsolation}
            onChange={(tavernPromptIsolation) => onPatchCfg({ tavernPromptIsolation })}
          />
        </div>
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">应用预设导入的采样参数</span>
            <span className="tv3-toggle-desc">
              使用 ST 预设里的 temperature / 最大输出 / 停止串（DSH 不提供 top_p、top_k 覆盖）。
            </span>
          </div>
          <Toggle
            label="应用预设采样参数"
            checked={cfgDraft.presetSamplingEnabled}
            onChange={(presetSamplingEnabled) => onPatchCfg({ presetSamplingEnabled })}
          />
        </div>
      </CollapsibleCard>

      <CollapsibleCard
        title="实验：请求期改写（等价 ST 的 SPreset / promptOnly）"
        badge={<Badge tone={cfgDraft.experimentalRequestRewrite ? 'warn' : 'neutral'}>{cfgDraft.experimentalRequestRewrite ? '已启用' : '默认关闭'}</Badge>}
      >
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">启用请求期历史清洗</span>
            <span className="tv3-toggle-desc">
              发包前重写 messages：剥离历史里的 think 隐藏思考、按 placement/depth 套用预设 promptOnly 正则。
              注意：开启后发出的请求不再等于会话日志（DSH 的「可重建」保证失效），出问题请关掉。
            </span>
          </div>
          <Toggle
            label="启用请求期历史清洗"
            checked={cfgDraft.experimentalRequestRewrite}
            onChange={(experimentalRequestRewrite) => onPatchCfg({ experimentalRequestRewrite })}
          />
        </div>
        {cfgDraft.experimentalRequestRewrite && (
          <>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">自动兼容 SPreset（小猫之神工具流 / ChatSquash + Clewd 正则）</span>
                <span className="tv3-toggle-desc">
                  自动识别小猫之神等工具流预设（context + soliumbra_reply），以及 Kemini Aether 等 ChatSquash 预设（自动拼接历史、按分隔符切分并执行 Clewd regex）。
                </span>
              </div>
              <Toggle
                label="自动兼容 SPreset"
                checked={cfgDraft.spresetAutoCompat}
                onChange={(spresetAutoCompat) => onPatchCfg({ spresetAutoCompat })}
              />
            </div>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">保留末尾 assistant 预填（卡思维链）</span>
                <span className="tv3-toggle-desc">
                  部分预设末尾带 role:assistant 预填（如 &lt;think&gt;）。仅 Claude 或支持 prefill 的反代建议开启；默认关闭以防 OpenAI / Gemini / DeepSeek 报 400 或空回。
                </span>
              </div>
              <Toggle
                label="保留末尾 assistant 预填"
                checked={cfgDraft.requestRewriteAllowPrefill}
                onChange={(requestRewriteAllowPrefill) => onPatchCfg({ requestRewriteAllowPrefill })}
              />
            </div>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">按 ST 历史槽位拆分前后文与深度注入</span>
                <span className="tv3-toggle-desc">
                  把 @slot:chatHistory 之后的续写规则（jailbreak / 文风 / 格式 / 作者注释）放回最新消息末尾，不再全压在顶部系统提示。
                </span>
              </div>
              <Toggle
                label="按 ST 历史槽位拆分前后文"
                checked={cfgDraft.requestRewriteSplitHistory}
                onChange={(requestRewriteSplitHistory) => onPatchCfg({ requestRewriteSplitHistory })}
              />
            </div>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">自动压低模型原生思考强度</span>
                <span className="tv3-toggle-desc">
                  发包时将模型原生 reasoningEffort 压至 off 或最低支持档位（避免 Gemini 等模型在原生思考阶段提前拒答，交由预设自身 think_nya 思考）。
                </span>
              </div>
              <Toggle
                label="自动压低模型原生思考强度"
                checked={cfgDraft.requestRewriteSuppressReasoning}
                onChange={(requestRewriteSuppressReasoning) => onPatchCfg({ requestRewriteSuppressReasoning })}
              />
            </div>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">剥离隐藏思考块</span>
                <span className="tv3-toggle-desc">移除历史中的 think_nya / think / thinking / analysis 等标签，思考内容不再回传给模型。</span>
              </div>
              <Toggle
                label="剥离隐藏思考块"
                checked={cfgDraft.requestRewriteStripCot}
                onChange={(requestRewriteStripCot) => onPatchCfg({ requestRewriteStripCot })}
              />
            </div>
            <div className="tv3-toggle-row">
              <div className="tv3-toggle-text">
                <span className="tv3-toggle-title">应用预设 promptOnly 正则</span>
                <span className="tv3-toggle-desc">按 ST 的 placement / minDepth / maxDepth 规则（仅计聊天楼层深度）清洗发给模型的历史，不改动聊天记录。</span>
              </div>
              <Toggle
                label="应用预设 promptOnly 正则"
                checked={cfgDraft.requestRewritePromptOnly}
                onChange={(requestRewritePromptOnly) => onPatchCfg({ requestRewritePromptOnly })}
              />
            </div>
            <Field
              label="自定义伪回复工具名（留空 = 自动/关闭）"
              hint="SPreset 预设开启自动兼容时会自动使用 soliumbra_reply；非 SPreset 预设可在此手动指定工具名。模型不调用时正文照常输出。"
            >
              <input
                className="tv3-input"
                style={{ maxWidth: 260 }}
                placeholder="留空或填 soliumbra_reply"
                value={cfgDraft.pseudoReplyTool}
                onChange={(e) => onPatchCfg({ pseudoReplyTool: e.target.value })}
              />
            </Field>
          </>
        )}
      </CollapsibleCard>

      <CollapsibleCard
        title="自定义提示段"
        badge={<Badge tone={cfgDraft.nsfwEnabled ? 'warn' : 'neutral'}>{cfgDraft.nsfwEnabled ? '已启用' : '默认关闭'}</Badge>}
      >
        <div className="tv3-toggle-row">
          <div className="tv3-toggle-text">
            <span className="tv3-toggle-title">启用自定义提示槽位</span>
            <span className="tv3-toggle-desc">
              默认关闭且正文为空；仅在您手动勾选并填写正文后，才会在系统提示词末尾的独立段落注入您填写的文本。
            </span>
          </div>
          <Toggle
            label="启用自定义提示槽位"
            checked={cfgDraft.nsfwEnabled}
            onChange={(nsfwEnabled) => onPatchCfg({ nsfwEnabled })}
          />
        </div>
        {cfgDraft.nsfwEnabled && (
          <Field label="自定义提示正文">
            <textarea
              className="tv3-textarea"
              rows={6}
              placeholder="此处由用户自行填写…"
              value={cfgDraft.nsfwPrompt}
              onChange={(e) => onPatchCfg({ nsfwPrompt: e.target.value })}
            />
          </Field>
        )}
      </CollapsibleCard>

      <DirtyBar
        dirty={cfgDirty}
        saving={cfgSaving}
        label="全局写作与行为配置有未保存的更改"
        onSave={onSaveCfg}
        onReset={onResetCfg}
      />
    </>
  )
}
