# dsh-tavern v3 使用说明

> 适用版本：**3.3.5+**（三合一全功能版，配套 DeepSeek Harness `>=0.2.2-rc.1` / `0.2.3`，支持桌面端、网页端与手机端 `dsh-go` 原生面板）
> 所有数据均保存在本机 `<DSH_HOME>/tavern-v3/`，插件不会上传任何聊天内容或密钥。
> 也可以直接在插件内打开 **酒馆工作台 → 「使用说明」** 页签随时查阅本指南。

---

## 0. 三分钟上手

1. **安装并重启**：安装 `dsh-tavern` 后**完全重启 DSH**（手机 `dsh-go` 在「引擎」页点「重启内核」），新增服务端路由与请求拦截钩子才会生效。
2. **导入素材**：打开左侧边栏 **「酒馆」** 进入酒馆工作台：
   - **角色卡**：拖入 SillyTavern `.png`（支持 `ccv3` / `chara`）或 `.json`，自动提取内嵌世界书、卡内正则与 `initvar` 初始变量；
   - **世界书**（可选）：导入 ST 世界书 JSON；
   - **写作预设**（可选）：导入 ST Chat Completion 预设（如 `Meowssiah`、`Kemini Aether`、`三人逆行` 等）；
   - **玩家人设**（可选）：设置 `{{user}}` 身份与注入位置。
3. **单会话绑定**：新建聊天会话（推荐直接选用 **「酒馆模式」** Agent 预设），点对话顶栏的 **「酒馆」胶囊**，开启开关并绑定角色卡 / 写作预设 / 人设 / 世界书。
4. **开始对话**：正常发送消息即可；右侧边栏 **「酒馆状态」** 实时展示 MUV/ERA 变量树、本轮变化、楼层快照、记忆总结与开场白切换。

> 未开启酒馆绑定的普通编程会话**零提示词注入、零请求拦截、零界面装饰**，完全不影响日常写代码。

---

## 1. 界面入口一览

| 入口 | 位置 | 用途 |
|---|---|---|
| 酒馆工作台 | 左侧边栏「酒馆」 | 管理全局素材库（角色卡 / 世界书 / 写作预设 / 人设 / 正则与设置 / 使用说明） |
| 设置摘要 | 设置 →「酒馆」 | 查看资源统计、快捷切换渲染开关、一键跳工作台 |
| 会话胶囊 | 对话顶栏「酒馆」 | 本会话独立启用开关、绑定卡/预设/人设/世界书、填写作者注释 |
| 酒馆状态 | 右侧边栏「酒馆状态」 | 实时变量树与编辑、本轮 `before → after` 差异、楼层快照、记忆总结、开场白 |

---

## 2. 核心配置（v3.3.5 开箱默认已配好）

在 **酒馆工作台 → 写作预设 → 全局提示词配置** 中可查看和微调以下核心选项：

| 开关 | 默认值 | 作用说明 |
|---|---|---|
| **酒馆模式提示词隔离** | 开启 | 彻底置空 DSH 编程身份、`deployment:persona-*`、运行时上下文与历史 `AGENTS.md` / `skill-catalog`，并剔除默认模式下的编码工具列表 |
| **实验：请求期改写** | 开启 | 在 `llm/stream` 阶段按 SillyTavern 真实拓扑改写请求：剥离历史 `<think_nya>` / `<think>` 与 `reasoning` 块、按楼层深度执行 `promptOnly` 正则、执行 `@slot:chatHistory` 历史前后拆分 |
| **自动兼容 SPreset 预设** | 开启 | 自动识别 `Meowssiah` 工具流通道与 `Kemini Aether` `ChatSquash` / Clewd 正则并自动切换对应发包模式 |
| **自动压低原生思考强度** | 开启 | 通过 DSH `prepareCall` 查询模型 `reasoning.efforts`，自动选 `off` 或最低支持档位（不支持推理开关的模型自动跳过不报错） |
| **世界书仅扫描用户输入** | 开启 | 防止上轮数千字 AI 回复在第 2 轮把整本世界书反触发导致系统提示词暴涨 |
| **应用预设采样参数** | 开启 | 透传预设的 `temperature` / `max_tokens`（自动按模型 `defaultMaxTokens` 上限钳位防 400）；`stop` 仅透传原生 DeepSeek 路由以规避 `llm-pi-ai` 报错 |
| **保留末尾助手预填（Prefill）** | 关闭 | 默认丢弃预设末尾合成的 `assistant` 预填，防止不支持 assistant prefill 的接口/反代报 HTTP 400；确认通道支持预填时可按需开启 |

---

## 3. 主流 SillyTavern 预设适配说明

### 3.1 Meowssiah（小猫之神 2.1.7 / 2.1.9-3）
- 导入时自动提取 `SPreset.FinalRequestProcessing`、`ToolBindings`（`soliumbra_reply`）与原生思考抑制标记；自动剥除 `<<<|catgodml|...>>>`、`<|sep|>`、`<|merge|>`、`<run_tool_replacement>` 控制符。
- 请求期自动构造 `EFFORT LEVEL: 0.` + `context(init_world)` + 历史 `soliumbra_reply` 调用对 + `context(sync)` 工具流，并自动为 Gemini / `pi-ai` 路由的合成工具调用注入 `thoughtSignature: "skip_thought_signature_validator"`（原生 DeepSeek 路由不注入）。
- 响应侧自动把 `{ think_nya, game_content, options, summary, comment }` 折叠回正文并补齐 `<!--</think>-->`，同步剥除工具调用同轮吐出的野生 `<think>...</think>`，并支持 `max-tokens` 截断时的部分 JSON 恢复。
- **小提示**：`Meowssiah-2.1.9-3.json` 原版里 `修剪小总结` 那条正则作者多打了一层双反斜杠（`\\s` / `\\S`），如果希望 24 楼外自动把旧正文裁成纯 `<summary>`，可在正则列表里把该规则的 `\\s`、`\\S`、`\\/` 改为单反斜杠。

### 3.2 Kemini Aether（3.72 等 `ChatSquash` / Clewd 压平型预设）
- 自动提取 `SPreset.ChatSquash` 与 `SPreset.RegexBinding.regexes` 兜底正则。
- 严格保留 `/pattern/flags` 的显式标志（不再对 `/(.*)/s` 强行加 `g`，彻底修复双倍 `</additional_settings>` 污染）。
- 自动提取并剥除提示词里的 `<regex order=N>"pattern":"replacement"</regex>`（支持 `\s` / `\S` / `\[` / `\|` 等原始正则转义），按 `<|no-trans|>` 拆分压平后的消息，再按 `order` 升序执行全部 Clewd 替换。

### 3.3 三人逆行（v10.0）与多角色预设
- 保留 `@slot:chatHistory` 之前与之后的多角色握手结构（如 `[system] → [assistant] → [user/system]`）。
- 支持 4 反引号 ```` ````html ```` 皮肤围栏解包（如 72KB `对话-渲染 v7.1`），并区分纯文本 `<details>` 与带 `style=` / `<div>` 布局的富样式卡片（如 YO 简约美化系列），后者进入沙盒 HUD 完整保留 CSS。

> **升级提示**：如果某套预设是在 `3.3.2` 之前导入的，请删除旧条目后**重新导入一次 JSON**，让导入器写入完整的 `SPreset` 与采样元数据。

---

## 4. 世界书、EJS 分阶段人设与宏

### 4.1 世界书常驻优先与防暴增
- 支持按书设置「关键词触发」或「全量注入」，并在单会话内独立覆盖。
- 默认扫描窗口：最近 **2 条**消息、**仅扫描用户输入**、单次最多注入 **12 条**。
- **常驻条目严格优先**：截断 `maxEntries` 时优先保留全部蓝灯常驻（`constant`）条目，绿灯关键词命中仅填充剩余配额，彻底避免第 2 轮关键词命中把常驻世界观/总纲顶掉。
- `[initvar]` 条目不会拼进正文提示词，而是自动作为本会话变量初值。

### 4.2 角色卡 EJS 模板（分阶段人设）
- 内置零 `eval` / 零 `new Function` 的 ST EJS 模板求值器，原生解析世界书与角色卡中的 `<%_ ... _%>`、`<%= ... %>`、`<%- ... %>`、`<%# ... %>`。
- 支持 `getvar('stat_data.xxx')`、`getwi(bookName, entryName)`、`setvar(...)`、`hasvar(...)` 以及嵌套 `if / else if / else`，只注入当前好感/变量阶段对应的内容，不再把原始 EJS 脚本发给模型。

### 4.3 支持的 ST / MUV 宏
- 标准宏：`{{user}}`、`{{char}}`、`{{persona}}`、`{{lastUserMessage}}`、`{{lastCharMessage}}`、`{{newline}}`、`{{noop}}`、`{{trim}}`、`{{// 注释}}`、`{{random::a::b}}` / `{{random::a,b}}`、`{{roll::2d6+3}}`。
- 顺序状态宏：`{{setvar}}` / `{{getvar}}` / `{{addvar}}` / `{{incvar}}` / `{{decvar}}` 及 `globalvar` 版本，从左到右求值并支持嵌套，在一次装配内跨预设/角色卡/世界书共享。
- MUV 交互宏：`{[random::a::b]}`、`{[pick::key::a::b]}`、`{[roll::2d6+3]}`。

---

## 5. 总结怎么用？（预设小总结 vs 酒馆记忆 vs DSH `/compact`）

| 方案 | 适用场景 | 特点 |
|---|---|---|
| **预设自带小总结 + `promptOnly` 深度裁剪**（主力推荐） | 日常 5～50 轮 | 每轮末尾顺带输出 `<summary>` / `<meow_FM>`，超楼层后自动只把摘要发给模型；零额外请求、保留近楼层文风、不改写聊天记录、不易触发额外拒答 |
| **酒馆内置「记忆总结」** | 超长线 50 轮以上 | 在「正则与设置 → 记忆总结模型」可单独配便宜/宽松的摘要模型；专为 RP 写的中文提示词，重点保留人物关系、好感变化、约定与伏笔，可手动或按轮数自动总结 |
| **DSH 原生手动压缩 `/compact`** | 上下文真的快顶满时应急 | 真正缩短底层历史，但使用偏编程的英文压缩模板且会跳过酒馆改写拦截器，容易丢 RP 细节或在敏感剧情下压缩失败；如要使用，建议先点一次酒馆记忆总结留底 |

---

## 6. 渲染美化与安全沙盒

- **沙盒 iframe**：角色卡 HTML 状态栏与富样式美化片段运行在 `sandbox="allow-scripts allow-forms"`（无 `allow-same-origin`），内置 `TavernHelper` / MVU / jQuery / lodash 兼容垫片与高度收敛锁，卡内样式绝不污染宿主界面。
- **主流中文/英文语义标签兜底**：即使关闭或无美化正则，仍自动将常见标签转为原生卡片：
  - 思维链折叠卡：`<think_nya>` / `<report_nya>` / `<thinking>` / `<think>` / `<thought>` / `<cot>` / `<os>` / `<思考>` / `<内心独白>` / 预填开头的 `...思考...</think>`
  - 附属折叠卡：`<summary>` / `<小总结>` / `<摘要>` / `<meow_FM>` / `<recap>` / `<theater>` / `<小剧场>` / `<parallel_world>` / `<background>` / `<背景剧情>` / `<time_format>` / `<refine>` / `<润色>` / `<memory>` / `<记忆>` / `<details>`
  - 留言与状态/选项：`<comment>` / `<aftertalk>` / `<吐槽>` / `<作者的话>` / `<猫猫留言>`、`<Status_block>` / `<状况>` / `<状态栏>` / `<角色状态面板>`、`<options>` / `<choices>` / `<branches>` / `<SUOT>` / `<行动选项>` / `<剧情选项>`
  - 正文外壳自动剥离：`<game>` / `<content>` / `<正文>` / `<story>` / `<maintext>` / `<now_plot>` / `<scene>` / `<done>` / `<finish>`

---

## 7. 手机端 `dsh-go` 安装与使用

1. 确保 `dsh-go` 已启用 **本机运行环境**（原生状态条与 4 个原生面板仅在本机运行时生效；SSH/中转连电脑时走网页模式）。
2. **安装 / 升级**：
   - 方式一：打开 `dsh-go` → 插件市场 → 切到 **「全部」** 分区 → 搜索 `dsh-tavern` 安装/更新。
   - 方式二：打开 `dsh-go` → 全部功能 › 终端，执行：
     ```sh
     dsh plugin --profile web add dsh-tavern@latest
     ```
     若之前从本地路径手动安装过旧版，顺手清理残留目录：
     ```sh
     rm -rf /root/.dsh/dsh-go/plugins/dsh-tavern
     ```
3. 去 **「引擎」页点「重启内核」** 使新版生效。
4. 手机与电脑数据独立：先在 `dsh-go` 切到网页模式打开酒馆工作台导入角色卡与预设，切回原生聊天即可使用状态条、4 个原生面板、快捷胶囊与长按「提取变量 / 存入记忆」。

---

## 8. 常见问题排查

1. **怎么确认请求期改写已经生效？**
   查看 `<DSH_HOME>/tavern-v3/plugin.log`，出现 `Request rewrite active for <sessionId> [spreset-channel(soliumbra_reply)]`（或 `spreset-squash` / `st-split`）即说明请求改写已正常工作。
2. **第 2 轮突然被模型拒答？**
   - 检查 `plugin.log` 确认请求期改写已激活；
   - 确认「世界书仅扫描用户输入」已开启，避免第 1 轮 AI 长文反触发大批条目；
   - **不要在同一会话中途切换模型**（特别是从非思考模型切到高思考模型）。
3. **接口报 HTTP 400？**
   - 确认「保留末尾助手预填（Prefill）」处于关闭状态；
   - 若某自定义反代不接受预设采样参数，可在「写作预设 → 全局配置」临时关闭「应用预设采样参数」定位。
4. **旧版 v2 残留清理与备份**
   - 工作台顶部出现旧版残留提示时，点 **「一键备份并清理残留」** 即可无损备份并清理旧版 `cordis.patch.yml` 声明与 `tavern-lite` Skill。
   - 「正则与设置 → DSH 集成与迁移 → 全量数据备份」可随时导出全部素材与配置 JSON。
