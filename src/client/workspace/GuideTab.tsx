/**
 * Built-in Usage Guide Tab (`使用说明`) inside Tavern Workspace.
 *
 * Pure React components using existing `.tv3-*` design tokens (zero raw innerHTML).
 * Keeps practical onboarding, ST preset guides, worldbook anti-explosion tips,
 * summary strategy comparison, dsh-go mobile install steps, and troubleshooting
 * one click away directly inside the plugin UI.
 */

import { IconBook, IconCard, IconGlobe, IconSliders, IconSparkles } from '../components/Icons'
import { Badge, Button } from '../components/ui'
import { tavernStore, useBootstrap } from '../store'

export function GuideTab() {
  const { bootstrap } = useBootstrap()
  const cfg = bootstrap?.config

  return (
    <div className="tv3-ws-inner tv3-stack">
      {/* 1. Quick Start */}
      <div className="tv3-card">
        <div className="tv3-row-between">
          <div>
            <h3 className="tv3-card-title">
              <IconBook size={16} />
              <span>三分钟上手指南</span>
              {bootstrap?.version && <Badge tone="brand">v{bootstrap.version}</Badge>}
            </h3>
            <p className="tv3-card-sub" style={{ marginTop: 4 }}>
              三合一单包版本（已内置原 dsh-muv-engine 状态栏沙盒与 dsh-muv-table 变量表，无需再装旧伴生插件）。未启用酒馆绑定的普通编程会话零注入、零干扰。
            </p>
          </div>
          <div className="tv3-row" style={{ flexWrap: 'wrap' }}>
            <Button size="sm" variant="secondary" onClick={() => tavernStore.setWorkspaceTab('cards')}>
              <IconCard size={13} />
              <span>导入角色卡</span>
            </Button>
            <Button size="sm" variant="secondary" onClick={() => tavernStore.setWorkspaceTab('presets')}>
              <IconSparkles size={13} />
              <span>导入预设</span>
            </Button>
            <Button size="sm" variant="secondary" onClick={() => tavernStore.setWorkspaceTab('rules')}>
              <IconSliders size={13} />
              <span>正则与设置</span>
            </Button>
          </div>
        </div>

        <div className="tv3-stack-sm" style={{ marginTop: 12, fontSize: 13, lineHeight: 1.65 }}>
          <div>1. <strong>导入素材</strong>：在「角色卡」拖入 SillyTavern `.png` / `.json`（自动提取内嵌世界书、正则与初始变量）；按需在「世界书」「写作预设」「玩家人设」导入其余素材。</div>
          <div>2. <strong>新建会话并绑定</strong>：新建聊天（推荐直接选「酒馆模式」Agent 预设），点对话顶栏的 <strong>「酒馆」胶囊</strong>，开启酒馆并选择本会话要用的角色卡、预设、人设与世界书。</div>
          <div>3. <strong>开始互动</strong>：正常发消息即可；右侧边栏「酒馆状态」可实时查看 MUV/ERA 变量树、本轮差异、楼层快照、开场白切换与剧情记忆总结。</div>
          <div>4. <strong>提示</strong>：更新或新装插件后务必<strong>完全重启 DSH</strong>（手机端在「引擎」页点「重启内核」），服务端钩子才会重新加载。</div>
        </div>
      </div>

      {/* 2. Live Recommended Config Status */}
      {cfg && (
        <div className="tv3-card">
          <div className="tv3-row-between">
            <div>
              <h3 className="tv3-card-title">当前关键开关状态</h3>
              <p className="tv3-card-sub" style={{ marginTop: 2 }}>
                以下几项为防第 2 轮拒答与兼容主流 ST 预设的核心开关（v3.3.5 起开箱默认启用，可在「写作预设 → 全局提示词配置」调整）。
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => tavernStore.setWorkspaceTab('presets')}>
              去调整配置
            </Button>
          </div>
          <div className="tv3-row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            <Badge tone={cfg.tavernPromptIsolation ? 'success' : 'warn'}>
              提示词隔离：{cfg.tavernPromptIsolation ? '已开启' : '未开启'}
            </Badge>
            <Badge tone={cfg.experimentalRequestRewrite ? 'success' : 'warn'}>
              请求期改写：{cfg.experimentalRequestRewrite ? '已开启' : '未开启'}
            </Badge>
            <Badge tone={cfg.spresetAutoCompat ? 'success' : 'warn'}>
              SPreset 自动兼容：{cfg.spresetAutoCompat ? '已开启' : '未开启'}
            </Badge>
            <Badge tone={cfg.worldbookScanUserOnly ? 'success' : 'brand'}>
              世界书仅扫用户输入：{cfg.worldbookScanUserOnly ? '已开启（推荐）' : '扫双方消息'}
            </Badge>
            <Badge tone={cfg.requestRewriteAllowPrefill ? 'brand' : 'neutral'}>
              末尾助手预填：{cfg.requestRewriteAllowPrefill ? '保留（仅限支持预填通道）' : '默认关闭（防 400）'}
            </Badge>
          </div>
        </div>
      )}

      {/* 3. Mainstream ST Preset Compatibility */}
      <div className="tv3-card">
        <h3 className="tv3-card-title">
          <IconSparkles size={15} />
          <span>主流 SillyTavern 预设适配说明</span>
        </h3>
        <div className="tv3-stack-sm" style={{ marginTop: 10, fontSize: 13, lineHeight: 1.65 }}>
          <div>
            <strong>• Meowssiah（小猫之神 2.1.7 / 2.1.9-3）</strong>：导入后自动识别 <code>SPreset</code> 元数据，请求期自动启用 <code>context</code> + <code>soliumbra_reply</code> 工具流通道、自动压低原生思考强度、自动为 Gemini 路由注入 <code>thoughtSignature</code>、自动剥除野生 <code>&lt;think&gt;</code> 与历史 <code>&lt;think_nya&gt;</code>。
            <div className="tv3-card-sub" style={{ marginTop: 2 }}>
              小提示：2.1.9-3 原版里「修剪小总结」正则写重了双反斜杠，如需 24 楼外自动裁正文，可在正则列表里把 <code>\\s</code> / <code>\\S</code> / <code>\\/</code> 改为单斜杠。
            </div>
          </div>
          <div>
            <strong>• Kemini Aether（3.72 等压平型预设）</strong>：自动识别 <code>SPreset.ChatSquash</code> 与 <code>&lt;regex order=N&gt;</code> Clewd 正则，自动按 <code>&lt;|no-trans|&gt;</code> 分段并按序执行全部 Clewd 替换（如 <code>Human:</code> → <code>User:</code>），且保留显式正则 flags 不再双倍匹配。若反代明确支持 assistant prefill，可按需开启「保留末尾助手预填」。
          </div>
          <div>
            <strong>• 三人逆行（v10.0）与多角色预设</strong>：保留历史前多角色握手结构，支持 4 反引号 <code>````html</code> 皮肤解包、富样式 <code>&lt;details style="..."&gt;</code> 沙盒 HUD 渲染，以及 <code>&lt;branches&gt;</code>、<code>&lt;meow_FM&gt;</code>、<code>&lt;aftertalk&gt;</code>、<code>&lt;parallel_world&gt;</code>、<code>&lt;time_format&gt;</code>、<code>&lt;os&gt;</code> 等主流中文/英文语义标签兜底卡片。
          </div>
          <div>
            <strong>• 从旧版升级后</strong>：如果某些预设是在 3.3.2 之前导入的，建议删除旧条目后<strong>重新导入一次预设 JSON</strong>，以补全 <code>SPreset</code> 与采样元数据。
          </div>
        </div>
      </div>

      {/* 4. Worldbook, EJS & Summary Strategy */}
      <div className="tv3-card">
        <div className="tv3-row-between">
          <h3 className="tv3-card-title">
            <IconGlobe size={15} />
            <span>世界书、EJS 分阶段人设与总结怎么选</span>
          </h3>
          <Button size="sm" variant="ghost" onClick={() => tavernStore.setWorkspaceTab('worldbooks')}>
            打开世界书
          </Button>
        </div>
        <div className="tv3-stack-sm" style={{ marginTop: 10, fontSize: 13, lineHeight: 1.65 }}>
          <div>
            <strong>• 世界书常驻优先 & 防暴增</strong>：单次条目上限默认 12 条，<strong>蓝灯常驻条目严格优先保留</strong>，第 2 轮关键词命中只会填充剩余配额，绝不会把常驻世界观/总纲顶掉；开启「仅扫描用户输入」可避免上轮 AI 长文反触发大批角色档案。
          </div>
          <div>
            <strong>• 角色卡 EJS 分阶段人设</strong>：内置零 <code>eval</code> 的 ST EJS 解析器，原生支持世界书与角色卡中的 <code>&lt;%_ getvar(...) getwi(...) _%&gt;</code> 与 <code>if / else if / else</code> 条件分支，只注入当前好感/进度对应的单阶段人设，不再泄漏原始脚本。
          </div>
          <div>
            <strong>• 预设小总结 vs 酒馆记忆 vs DSH <code>/compact</code></strong>：
            <div className="tv3-card-sub" style={{ marginTop: 4, lineHeight: 1.65 }}>
              1) <strong>日常 5～50 轮（推荐主力）</strong>：直接用预设自带小总结（<code>&lt;summary&gt;</code> / <code>&lt;meow_FM&gt;</code>）+ <code>promptOnly</code> 深度裁剪，零额外请求、近楼层保留原文文风、远楼层自动瘦身，且不触发额外拒答。<br />
              2) <strong>超长线 50 轮以上</strong>：在「正则与设置 → 记忆总结模型」配置独立摘要模型，开启手动/自动剧情记忆总结（专为 RP 设计的中文提要，保留人物关系、约定与伏笔）。<br />
              3) <strong>DSH 原生 <code>/compact</code></strong>：采用编程 Agent 英文压缩模板且会跳过酒馆改写拦截器，容易丢失 RP 细节或在敏感剧情下被拒答；仅建议在上下文确实快顶满时应急使用（压缩前先点一次酒馆记忆留底）。
            </div>
          </div>
        </div>
      </div>

      {/* 5. dsh-go Mobile & Troubleshooting */}
      <div className="tv3-card">
        <h3 className="tv3-card-title">手机端 dsh-go 与常见问题排查</h3>
        <div className="tv3-stack-sm" style={{ marginTop: 10, fontSize: 13, lineHeight: 1.65 }}>
          <div>
            <strong>• 手机端 dsh-go 安装 / 升级</strong>：在手机 App 插件市场切到<strong>「全部」</strong>分区搜索 <code>dsh-tavern</code> 安装；或打开 App 内置终端执行 <code>dsh plugin --profile web add dsh-tavern@latest</code>，完成后去「引擎」页点<strong>「重启内核」</strong>。
            <div className="tv3-card-sub" style={{ marginTop: 2 }}>
              注：原生状态条与 4 个原生面板仅在手机本机运行时生效（SSH/中转连电脑走网页模式）；手机与电脑素材库独立，需先在手机网页工作台导入角色卡与预设。
            </div>
          </div>
          <div>
            <strong>• 怎么确认请求期改写已生效？</strong>查看 <code>&lt;DSH_HOME&gt;/tavern-v3/plugin.log</code>，看到 <code>Request rewrite active for ... [spreset-channel(soliumbra_reply)]</code>（或 <code>spreset-squash</code> / <code>st-split</code>）即说明拦截改写正常生效。
          </div>
          <div>
            <strong>• 避免中途切换模型</strong>：同一会话不要在普通模型与高思考模型之间来回切换（中途切模型会引入 <code>[model changed]</code> 标记并容易在原生思考阶段触发拒答）。
          </div>
          <div>
            <strong>• 遇到接口报 HTTP 400</strong>：先确认「保留末尾助手预填」处于关闭状态；若代理不支持自定义超长 <code>max_tokens</code>，插件已自动按当前模型上限钳位，也可在「写作预设 → 全局配置」暂时关闭「应用预设采样参数」排查。
          </div>
          <div>
            <strong>• 数据目录与备份</strong>：所有数据均保存在本机 <code>&lt;DSH_HOME&gt;/tavern-v3/</code>（<code>library/</code> 存素材库，<code>sessions/</code> 存单会话状态），插件绝不改写 DSH 原生会话日志；随时可在「正则与设置 → DSH 集成与迁移」一键导出全量备份。
          </div>
        </div>
      </div>
    </div>
  )
}
