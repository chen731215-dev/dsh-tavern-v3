# dsh-tavern (v3.4.0 · All-in-One)

**DeepSeek Harness 三合一酒馆插件** — 将原 `dsh-tavern`、`dsh-muv-engine` 与 `dsh-muv-table` 彻底重构并合而为一，采用清晰的 4 层 TypeScript + React 架构，全面兼容 DeepSeek Harness `>=0.2.2-rc.1` / `0.2.3`（桌面端、网页端与手机端 `dsh-go` 原生面板）。

> **三合一说明**：状态栏/HUD 沙盒渲染（原 `dsh-muv-engine`）与 MUV/ERA 变量表格（原 `dsh-muv-table`）已全部内建，安装本包后**不再需要**安装旧伴生插件。
>
> **v2 归档**：`chen731215-dev/dsh-tavern-v2` 与 `dsh-tavern@2.x` 已封档，后续仅维护 v3。
>
> 文档：[完整使用说明](./TUTORIAL.md) · [dsh-go 原生适配说明](./DSHGO.md) · [更新日志](./CHANGELOG.md) · [工程规范](./AGENTS.md)

## 核心特性（v3.4.0）

- **请求透视 & 调试实验室（纯内存、零落盘）**：工作台内置「透视实验室」页签，支持实时抓取每轮发往 LLM 的改写后消息结构与 Token 估算、逐条追踪世界书命中/淘汰原因与 EJS 求值变化、以及正则/语义标签/HUD 交互式试验场。
- **跨设备素材库打包 & 会话存档迁移**：一键导出/导入全库便携包（自动脱敏 API Key，支持 `dryRun` 差异预览与跳过/覆盖/重命名合并策略），并支持单会话存档（绑定 + 变量 + 记忆）在电脑端与手机 `dsh-go` 之间无痛迁移。
- **变量检查点无损回滚 & 记忆总结增强**：右侧边栏支持按历史快照一键回滚变量（手机 `dsh-go` 原生面板支持一键撤销上次变量变更）；记忆总结支持自定义提示词模板与旧记忆合并压缩。
- **本地 ComfyUI 剧情插图 & 四格/九格漫画工坊**：支持接入本机 ComfyUI API（默认内置 `Qwen-Image 2.1 Turbo` 原生中文工作流，也支持自定义 API 工作流 JSON），提供角色外貌锚点、按文章段落选段生图、多批次抽卡/逐段生图，以及 2×2 四格 / 3×3 九格漫画分镜自动排版拼页（同源代理展示 + 本地画廊持久化，零改写 DSH 日志）。
- **输出截断与异常诊断**：自动识别 `max_tokens` 截断、安全过滤、超时、限流、上下文超长与空回，输入框上方提供一键重新生成与继续生成。

- **主流 SillyTavern 预设全兼容**：
  - **Meowssiah（小猫之神 2.1.7 / 2.1.9-3）**：自动识别 `SPreset` 工具流通道（`context` + `soliumbra_reply`）、自动压低原生思考强度、Gemini / `pi-ai` 合成工具调用注入 `thoughtSignature: "skip_thought_signature_validator"`、野生 `<think>` 剥除与截断流部分 JSON 恢复。
  - **Kemini Aether（3.72）**：原生支持 `SPreset.ChatSquash` + `parse_clewd` `<regex order=N>` 引擎 + `<|no-trans|>` 分段 + 显式正则 flags 保真 + 可选末尾助手预填开关。
  - **三人逆行（v10.0）与多角色预设**：保留历史前多角色握手结构、支持 4 反引号 ```` ````html ```` 皮肤解包、YO 富样式 `<details style="...">` 沙盒渲染与 MoM/中文语义标签兜底卡片。
- **开箱防第 2 轮暴增与提示词隔离**：
  - 默认开启**酒馆模式提示词隔离**（彻底清空编程身份、`deployment:persona-*`、运行时上下文与 `AGENTS.md`）与**请求期改写**（未绑定酒馆的普通编程会话零干扰）。
  - 世界书扫描窗口默认**仅扫描用户输入**且**蓝灯常驻条目严格优先**（关键词命中绝不顶掉常驻总纲）；内置零 `eval` 的 ST EJS 模板解析器（原生支持 `*_分阶段人设` 中的 `<%_ getvar(...) getwi(...) _%>` 与条件分支）。
- **三层清晰作用域 & 手机端 `dsh-go` 原生适配**：
  - 全局素材库（左侧栏「酒馆」工作台，含内置「使用说明」页签）+ 单会话绑定（顶栏「酒馆」胶囊）+ 实时状态栏/变量表（右侧边栏「酒馆状态」）。
  - 内建 `dsh-go` NA v1 适配层（状态条 + 4 个可折叠原生面板 + 快捷胶囊 + 长按提取变量/存入记忆），在非 `dsh-go` 宿主上自动休眠。

## 安装

- **桌面端 / 网页端**：
  - 图形界面：DSH → 设置 → 插件 → 添加插件，搜索 `dsh-tavern` 安装。
  - 命令行：`dsh plugin --profile desktop add dsh-tavern` 或 `dsh plugin --profile web add dsh-tavern`。
- **手机端 `dsh-go`**：
  - 在 App 插件市场切到 **「全部」** 分区搜索 `dsh-tavern` 安装；或在 App 内置终端执行 `dsh plugin --profile web add dsh-tavern@latest`。

安装或升级后请**完全重启 DSH**（手机端在「引擎」页点 **「重启内核」**）。完整教程见 [TUTORIAL.md](./TUTORIAL.md) 或直接在工作台点击 **「使用说明」** 页签。

## 架构分层

```
src/
├── core/        纯领域引擎（零 Node FS / 零 DOM，100% 纯函数可单测）
│   ├── types.ts            统一领域模型与 SPreset/ChatSquash 类型
│   ├── api-contract.ts     Host 与 Client 共享的强类型 HTTP 契约
│   ├── card-parser.ts      统一 PNG (tEXt/zTXt/iTXt, ccv3/chara) + JSON 卡解析与导出
│   ├── worldbook.ts        世界书规范化、常驻优先防暴增扫描与 Clewd 指令提取
│   ├── ejs-template.ts     零 eval 的 ST-Prompt-Template / TavernHelper EJS 求值器
│   ├── preset-converter.ts ST 预设保真转换与 SPreset/采样/正则元数据提取
│   ├── macro-engine.ts     ST 顺序宏与 MUV 交互宏求值器
│   ├── regex-engine.ts     唯一 ST 正则引擎（函数式 replace、保留 flags、支持多反引号）
│   ├── var-engine.ts       统一变量引擎（initvar + ERA + _.set/_.add + RFC-6902 JSONPatch）
│   ├── semantic-tags.ts    主流中英文 ST 语义标签与预填 </think> 提取器
│   ├── status-fallback.ts  无皮肤卡 5 级状态栏文本兜底与交互选项提取
│   ├── rewrite/            模块化的历史清洗、ST 拆分、ChatSquash、SPreset 工具流与流折叠引擎
│   ├── inspector.ts        纯函数请求透视、世界书命中追踪与正则逐条调试引擎
│   ├── prompt-builder.ts   唯一系统提示词组装器与结构化 StPromptLayout 输出
│   └── dshgo/              dsh-go 原生 NA v1 纯函数视图层
├── storage/     统一磁盘存储与旧版迁移（原子写入，绝不改写 DSH 会话日志）
├── host/        Cordis 宿主插件（prompt-hooks / llm-interceptor / summary-service / dshgo / routes）
└── client/      DSH 原生 React 18 TSX 前端（工作台 + 使用说明 + 会话面板 + 单一观察器 + 沙盒 HUD）
```

## 开发与验证

```bash
pnpm install
npm run typecheck   # TypeScript 严格类型检查
npm run build       # 构建 lib/index.js 与 lib/client.js，并运行安全门禁校验
npm test            # 运行全部单元测试与集成测试（90 项）
npm run check       # 一键执行 typecheck + build + test
```

## 许可协议

PolyForm-Noncommercial-Copyleft-1.0.0（禁止商用），详见 [LICENSE](./LICENSE)。
