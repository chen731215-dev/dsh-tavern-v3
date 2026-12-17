# Changelog

本文件记录 `dsh-tavern` 的版本变更。v3 起为「三合一」单包版本：原 `dsh-tavern`、`dsh-muv-engine`、`dsh-muv-table` 全部整合进本包，**不再需要单独安装后两个插件**。

## 3.6.3 — `bootstrap` 轻量瘦身、素材详情按需加载与大世界书/预设分页优化（2026-12-17）

- **轻量 `GET /api/tavern/bootstrap?lite=1` 与单条按需加载**（[system-routes.ts](src/host/routes/system-routes.ts)、[library-routes.ts](src/host/routes/library-routes.ts)、[library-store.ts](src/storage/library-store.ts)、[api.ts](src/client/api.ts)、[store.ts](src/client/store.ts)）：
  - 前端默认请求 `/bootstrap?lite=1`，剔除世界书词条正文、写作预设模块正文、角色卡/预设正则 `replaceString` 及大头像内联（>64 KB 头像自动转为独立可缓存的 `GET /api/tavern/cards/:id/avatar` 图片地址），首屏拉取体积与手机端远程加载开销大幅下降；未带 `?lite=1` 的默认 `/bootstrap` 保持 100% 向后兼容。
  - 新增单条完整详情接口 `GET /api/tavern/{cards,worldbooks,presets}/:id` 与 `tavernStore.ensure{Card,Worldbook,Preset}Full()` 按需水合缓存（带并发去重与 `updatedAt` 命中保留），批量导出角色卡前亦自动水合完整数据。
- **超大世界书 / 预设工作台分页渲染，告别几千条词条卡顿**（[WorldbooksTab.tsx](src/client/workspace/WorldbooksTab.tsx)、[WorldbookHeatmapPanel.tsx](src/client/workspace/WorldbookHeatmapPanel.tsx)、[PromptsTab.tsx](src/client/workspace/PromptsTab.tsx)、[PresetDetailWorkbench.tsx](src/client/workspace/prompts/PresetDetailWorkbench.tsx)、[CardsTab.tsx](src/client/workspace/CardsTab.tsx)）：
  - 世界书词条列表（每页 50 条）、触发热力图网格（每页 80 格，点击任意热力格自动跳至对应词条所在页）及写作预设模块列表（每页 60 条）全部改为分页渲染，10–20 MB 级大世界书与千条级预设编辑流畅不卡屏。

## 3.6.2 — 全局全量世界书配额收敛与内嵌蓝灯优先保护（2026-12-16）

- **世界书配额分级治理，避免多本全局全量世界书撑爆上下文与诱发流式超时**（[worldbook.ts](src/core/worldbook.ts)、[inspector.ts](src/core/inspector.ts)、[prompt-builder.ts](src/core/prompt-builder.ts)、[worldbook-analyzer.ts](src/core/worldbook-analyzer.ts)）：
  - 仅对**角色卡内嵌世界书的蓝灯常驻规则**（`source === 'embedded' && constant`）免除 `maxEntries` 截断并继续保底绿灯槽位，保证复杂多媒体/ERA 角色卡核心规则完整不丢。
  - 全局全量注入（`full`）或全局常驻世界书恢复受 `maxEntries`（默认 12 条）限流，并将默认世界书字符预算从 `96,000` 回调至 `48,000`（仍优先分配给内嵌世界书），大幅降低单轮输入 Token 体积与上游超时概率。
  - 透视追踪与世界书健康分析同步对齐同一配额逻辑，并补充 60 条全局 `full` 世界书限流回归测试。

## 3.6.1 — DSH 0.3.0-rc.3 细节补强与异常诊断提示条重设计（2026-12-16）

- **DSH `0.3.0-rc.3` 内部消息源过滤统一补齐**（[history-layout.ts](src/core/rewrite/history-layout.ts)、[session-log-reader.ts](src/storage/session-log-reader.ts)、[session-resolver.ts](src/host/session-resolver.ts)、[session-utils.ts](src/host/hooks/session-utils.ts)、[session-lifecycle.ts](src/host/hooks/session-lifecycle.ts)）：
  - 将 DSH `0.3.0-rc.3` 新增的非人类 `user` 消息 `source.kind`（`working-directory`、`plan-mode`、`ptc-mode`、`action-cards`、`goal`、`schedule`、`session-auto-resume`、`subagent-settled`、`timeline-priority`、`model-selection`）统一收敛至 `DROPPED_HISTORY_CONTEXT_KINDS`，防止切模型提示或系统注入消息污染楼层计数、`{{lastUserMessage}}` 与世界书扫描。
  - [observer.ts](src/client/renderer/observer.ts) 增补监听 `data-chat-running` 属性，输出结束后即时触发消息装饰。
- **聊天气泡上方异常诊断提示条 UI 重设计**（[StreamStatusBanner.tsx](src/client/session/StreamStatusBanner.tsx)、[session.css](src/client/styles/session.css)、[base.css](src/client/styles/base.css)）：
  - 与 DSH 输入框等宽居中对齐（`max-width: 760px`），改用轻盈 DSH 原生卡片外观与柔和状态圆标，去掉全屏宽横幅与重复标签堆砌。
  - 主视图仅展示清晰标题、模型胶囊与一句中文建议，将原始嵌套 JSON 报错自动解析为可读摘要并收敛进可折叠的「详情」抽屉（附带「透视实验室」直达入口）。

## 3.6.0 — 性能彻底修复（解决 #1 / #2 启动卡死）、SillyTavern 扩展兼容层、URL 直链导卡与复杂多媒体/ERA 角色卡全面支持（2026-12-15）

- **彻底修复大日志/多会话冷启动阻塞与卡死（Fixes #1, #2）**（[session-log-reader.ts](src/storage/session-log-reader.ts)、[session-resolver.ts](src/host/session-resolver.ts)、[session-routes.ts](src/host/routes/session-routes.ts)、[library-store.ts](src/storage/library-store.ts)、[inspector-routes.ts](src/host/routes/inspector-routes.ts)）：
  - `readLogText()` 优先采用 Node 原生单次 `zlib.zstdDecompressSync(buf)` 一次性解压多帧拼接 zstd 日志，回退路径改用数组 `push` + `join` 消除 `O(n²)` 字符串拼接。
  - `readSessionForkProfile` 与 `readSessionAgentPresetId` 新增文件大小上限保护与按 `mtimeMs + size` 内存缓存；`listSessions` 改为零盘扫描轻量列表，未启用酒馆模式的普通会话详情接口零读取会话日志。
  - `LibraryStore` 与角色卡 PNG `latin1` 解析器重构为内存缓存与 `O(n)` 线性解码，大幅降低导入大卡时的 CPU 耗时与前端超时风险。
- **角色卡 URL 直链导入 & 宿主自动识别系统代理**（[system-proxy.ts](src/storage/system-proxy.ts)、[library-routes.ts](src/host/routes/library-routes.ts)、[http-utils.ts](src/host/routes/http-utils.ts)、[CardsTab.tsx](src/client/workspace/CardsTab.tsx)、[st-compat-store.ts](src/storage/st-compat-store.ts)）：
  - 新增 `POST /api/tavern/cards/import-url` 与工作台「URL 导入」入口，支持直接粘贴 PNG/JSON 角色卡直链下载解析（自动提取内嵌世界书、正则与初始变量），并将头像上传上限由 512 KB 提升至 3 MB。
  - 新增跨平台系统代理自动探测（Windows 注册表 / macOS `scutil` / 环境变量），内置 HTTPS `CONNECT` 隧道与 SSRF 私网地址拦截，同步用于 URL 导卡与第三方扩展 `git clone/pull`。
- **净室「酒馆扩展兼容 API v1」与 SillyTavern 第三方扩展 / 酒馆助手兼容运行层**（[EXTENSIONS.md](EXTENSIONS.md)、[extension-contract.ts](src/core/extension-contract.ts)、[extension-registry.ts](src/host/extension-registry.ts)、[aux-llm-service.ts](src/host/aux-llm-service.ts)、[st-compat.ts](src/core/st-compat.ts)、[st-compat-modules.ts](src/host/st-compat-modules.ts)、[st-compat-runtime.ts](src/client/st-compat-runtime.ts)、[st-dom-bridge.ts](src/client/st-dom-bridge.ts)、[ExtensionsPanel.tsx](src/client/workspace/ExtensionsPanel.tsx)、[StCompatManagerCards.tsx](src/client/workspace/StCompatManagerCards.tsx)）：
  - 新增 4 层扩展接口（Cordis 服务、`/api/tavern/ext/*`、带 TTL 衰减的提示词注入、副 LLM 生成、扩展 KV 存储与前端扩展桥接）。
  - 新增第三方 ST 扩展加载器（支持用户自行安装 Git 仓库 / ZIP / 本地目录，不内置任何第三方源码）、虚拟 ESM 模块映射、`TavernHelper` 脚本运行器与实时 ST 聊天区 DOM 镜像桥（`#chat` / `.mes` / `.mes_text` / `SillyTavern.getContext().chat`）。
- **复杂多媒体 / ERA 角色卡与开局交互界面全面增强**（[worldbook.ts](src/core/worldbook.ts)、[prompt-builder.ts](src/core/prompt-builder.ts)、[regex-engine.ts](src/core/regex-engine.ts)、[display-pipeline.ts](src/client/renderer/display-pipeline.ts)、[sandbox-hud.ts](src/client/renderer/sandbox-hud.ts)、[storage-and-events.ts](src/client/renderer/shim/storage-and-events.ts)、[st-mvu-api.ts](src/client/renderer/shim/st-mvu-api.ts)、[viewport-and-height.ts](src/client/renderer/shim/viewport-and-height.ts)、[HeroLauncher.tsx](src/client/session/HeroLauncher.tsx)、[SessionHeaderChip.tsx](src/client/session/SessionHeaderChip.tsx)）：
  - **世界书配额与常驻保护**：蓝灯常驻词条不再被 `maxEntries` 截断，并始终为绿灯词条保留保底槽位；字符预算提升至 96,000 且优先保障角色卡内嵌世界书（`embedded`）先获配额。
  - **级联媒体正则与多轮保留**：后续 `<video>` / `<img>` 媒体正则自动级联作用于已捕获的正文美化/主页 HTML 产物，原生媒体支持 `<source src>`；对非状态栏类媒体/正文美化规则自动放宽 `maxDepth: 0`，避免第 2 轮到来时第 1 轮渲染消失。
  - **交互式开局主页 & 顶部快捷入口**：支持带表单/角色展示/视频的交互式开场界面居中弹窗（桥接 `#send_textarea` / `#send_but` 自动回填输入框），并在会话顶栏与右侧边栏提供常驻「主页」按钮。
  - **写作预设与角色卡自动协同**：当写作预设的正文标签包裹与角色卡内嵌媒体/变量指令并存时自动注入兼容提示，避免预设压制卡片原生 `<video>` / `<img>` / 变量块输出。
  - **ERA 变量事件协议、HUD 宽度收敛与 BGM 防叠音**：完整支持 `era:getCurrentVars` → `era:queryResult` 与 `era:writeDone`（`statWithoutMeta` / `stat` / `stat_data`）；修复视口耦合型状态栏无限缩小问题；新增历史楼层 `<audio>` 自动播放拦截与跨卡片单音轨互斥，彻底解决多轮回复 BGM 叠音。

## 3.5.0 — DSH 0.3.0 深度兼容与本地 ComfyUI 多模态扩展（Qwen-Image 修图 + Wan 2.2 视频生成）（2026-12-13）

- **DSH 0.3.0（React 19 / Cordis 4.2 / Session v4）全面兼容适配**（[package.json](package.json)、[session-resolver.ts](src/host/session-resolver.ts)、[session-utils.ts](src/host/hooks/session-utils.ts)、[session-lifecycle.ts](src/host/hooks/session-lifecycle.ts)、[request-pipeline.ts](src/host/hooks/request-pipeline.ts)、[session-log-reader.ts](src/storage/session-log-reader.ts)、[routes.ts](src/host/routes.ts)）：
  - `engines.dsh` 更新为 `">=0.2.2-rc.1 || >=0.3.0-alpha.1"`，兼容 DSH 0.2.2 与 0.3.0 全系列预览/正式版。
  - 适配 DSH 0.3.0 内置「聊天模式（`chat` / `preset-chat`）」：将其纳入非酒馆内置预设隔离列表，并在 `system-prompt/assemble` 检测到 `complete: true` 覆盖型预设与酒馆标准模式冲突时输出明确诊断提示。
  - 适配 DSH 0.3.0 增量章节式 `system/message`（`source.sections`）：`inspectExistingSystemNodes` 区分新式增量系统节点与旧式重复全量节点，避免每轮误触发 `startsRequestSeries: true` 击穿 Prompt Cache。
  - 统一在 v4 磁盘日志、实时 `deriveMessages()` 与 `agent/inbox/claimed` 中过滤 `skill-catalog` 与 `agent-instructions`，防止 `<available_skills>` 与 `AGENTS.md` 污染楼层计数、`{{lastUserMessage}}` 及世界书扫描。
  - 对 ComfyUI 长耗时生成/修图/视频及摘要接口豁免 2 秒 `Slow HTTP` 警告，保持 `plugin.log` 整洁。
- **本地 ComfyUI 扩展多模态工作流：标准精绘、Turbo 指令修图与 Wan 2.2 视频生成**（[comfyui-media-workflows.ts](src/core/comfyui-media-workflows.ts)、[comfyui-media-client.ts](src/host/comfyui-media-client.ts)、[comfyui-routes.ts](src/host/routes/comfyui-routes.ts)、[GalleryMediaPreviewModal.tsx](src/client/session/GalleryMediaPreviewModal.tsx)、[SidebarGalleryPanel.tsx](src/client/session/SidebarGalleryPanel.tsx)、[ComfyUiSettingsPanel.tsx](src/client/workspace/ComfyUiSettingsPanel.tsx)）：
  - 新增 `Qwen-Image 2.1 Standard`（25 步精绘）工作流模式与 `POST /api/tavern/comfyui/edit` 指令修图（基于 `Qwen-Image-Edit` Turbo 工作流，自动上传画廊原图并保留版本溯源 `sourceImageId`）。
  - 新增 `POST /api/tavern/comfyui/video`（基于 `Wan 2.2 TI2V-5B` 统一图生视频 I2V / 文生视频 T2V 工作流，支持 `fp8_e4m3fn` 权重精度、帧数与步数配置）及同源 MP4 代理 HTTP `Range` 分片流式播放（`206 Partial Content`）。
  - 新增画廊全屏媒体预览弹层，支持查看图片/视频、基于任意画廊图一键重画、局部指令修图与图生视频。

## 3.4.0 — 请求透视实验室、跨端素材包/会话存档同步、变量检查点回滚、记忆升级与核心模块拆分（2026-12-12）

- **内置「请求透视 & 调试实验室」页签**（[inspector.ts](src/core/inspector.ts)、[request-trace.ts](src/host/request-trace.ts)、[inspector-routes.ts](src/host/routes/inspector-routes.ts)、[InspectorTab.tsx](src/client/workspace/InspectorTab.tsx)）：
  - **实时请求抓包（纯内存环缓冲，零落盘）**：自动捕获每个酒馆会话最近 12 轮发往 LLM 的最终改写结果（`spreset-channel` / `spreset-squash` / `st-split` / `history-clean` / `passthrough`），展示原始→改写后消息数、已隔离 DSH 上下文与隐藏 CoT 数量、`maxTokens` 钳位状态、工具列表与逐条消息估算 Token。
  - **世界书 & EJS 命中追踪**：按条展示「蓝灯常驻 / 绿灯命中 / 全量注入 / 超条数淘汰 / 超字数淘汰 / 未命中 / 已禁用 / 跳过 `[initvar]`」完整原因、命中关键词与 `<%_ ... _%>` EJS 求值结果。
  - **交互式正则 / 语义标签 / EJS 试验场**：输入样本文本即可逐条追踪全局/预设/卡正则命中与跳过原因（禁用、placement、mode、depth、语法错误），实时预览语义标签提取、HUD 产物与模拟世界书触发。
- **跨设备素材库打包 & 会话存档迁移**（[bundle-sync.ts](src/storage/bundle-sync.ts)、[BundleSyncCard.tsx](src/client/workspace/BundleSyncCard.tsx)、[RightSidebarTab.tsx](src/client/session/RightSidebarTab.tsx)）：
  - 新增 `GET /api/tavern/bundle/export` 与 `POST /api/tavern/bundle/import`：一键导出全库便携包（自动脱敏剥离 `summaryLlm.apiKey`，绝不泄漏或覆盖本机密钥）；导入支持 `dryRun` 差异预览、`skip / overwrite / rename` 冲突策略以及重命名时内嵌世界书 ID 自动重映射。
  - 新增 `GET/POST /api/tavern/sessions/:sid/archive`：单会话存档导出/恢复（绑定 + 变量状态 + 剧情记忆），跨设备（电脑 ↔ 手机 `dsh-go`）恢复时自动按 ID 优先、名称兜底解析角色卡/预设/人设/世界书。
- **变量检查点无损回滚 + 记忆总结升级 + `dsh-go` 手机端一键撤销**（[session-store.ts](src/storage/session-store.ts)、[summary-service.ts](src/host/summary-service.ts)、[vars-view.ts](src/core/dshgo/vars-view.ts)、[dshgo.ts](src/host/dshgo.ts)）：
  - 右侧边栏预览任意历史变量快照时支持**「回滚至此检查点」**（无损追加 `rollback` 快照，支持二次撤销）；手机 `dsh-go` 原生变量面板同步新增 **「撤销上次变量变更」**（`rollback-prev`）快捷按钮。
  - 记忆总结支持配置**自定义摘要系统提示词**（`summaryLlm.customPrompt`），并新增 `POST /api/tavern/sessions/:sid/memory/compact` 一键将较早的旧记忆合并压缩为高密度总览（保留最新 N 条不动）。
- **会话侧栏「作者注释（Author's Note）+ 深度注入」快捷面板**（[SidebarAuthorNotePanel.tsx](src/client/session/SidebarAuthorNotePanel.tsx)、[RightSidebarTab.tsx](src/client/session/RightSidebarTab.tsx)、[prompt-builder.ts](src/core/prompt-builder.ts)）：
  - 聊天右侧边栏新增独立「注释」页签，支持随时暂停/启用（保留正文不丢失）、一键追加常用节奏/文风片段、`Ctrl+Enter` 即时保存、实时 Token 估算，以及按会话配置注入位置（文末 / 对话内深度 `@D0~20` / 前置）与消息角色（`system` / `user` / `assistant`）；同步支持会话存档导入导出。
- **`dsh-go` 手机端原生会话枢纽 5 页签补全**（[session-tabs.ts](src/core/dshgo/session-tabs.ts)、[presets-view.ts](src/core/dshgo/presets-view.ts)、[worldbooks-view.ts](src/core/dshgo/worldbooks-view.ts)、[memory-view.ts](src/core/dshgo/memory-view.ts)、[author-note-view.ts](src/core/dshgo/author-note-view.ts)、[dshgo.ts](src/host/dshgo.ts)）：
  - 在严格遵循 NA v1 四面板上限与 32 KiB 预算约束下，将 `tavern-session` 升级为 5 页签原生枢纽：**总览 / 写作预设（一键切换与解除）/ 世界书（逐本开关与触发模式）/ 记忆（浏览、AI 总结、一键合并旧记忆、删最新一条）/ 作者注释（一键启停、位置与深度调节、角色切换）**，全链路恪守零干预红线（停用会话切换预设/世界书不会强制启用）。
- **世界书可视化体检、角色卡批量导入导出、会话内预设条目微调与开箱体验升级**（[worldbook-analyzer.ts](src/core/worldbook-analyzer.ts)、[WorldbookHeatmapPanel.tsx](src/client/workspace/WorldbookHeatmapPanel.tsx)、[CardsTab.tsx](src/client/workspace/CardsTab.tsx)、[PersonasTab.tsx](src/client/workspace/PersonasTab.tsx)、[SidebarPresetModulesPanel.tsx](src/client/session/SidebarPresetModulesPanel.tsx)、[HeroLauncher.tsx](src/client/session/HeroLauncher.tsx)）：
  - **世界书触发热力图与冲突体检**：实时检测重复关键词冲突、未填关键词的死词条、单字误触发词与常驻蓝灯配额压力，内置交互式热力格与实时对话触发模拟，点击热力格直达对应词条。
  - **角色卡批量导入/导出 & 开场白/人设快速模板**：支持一次拖入多张 PNG/JSON 角色卡批量导入、多选导出为便携 JSON 包（自动打包关联内嵌世界书）；备用开场白支持上下排序、一键「设为主开场」与 4 套常用场景模板；玩家人设新增 4 套一键起步模板。
  - **会话内预设条目精细控制 & 多开场白一键直跳**：右侧边栏「调校」页签直接提供当前会话写作预设逐条勾选/搜索/恢复默认（不修改全局库、无需复制预设）；空白会话启动条与右侧边栏均升级为多开场白下拉直选并自动持久化 `greetingIndex`。
  - **开箱体验细节**：全部编辑器统一支持 `Ctrl+S` 快捷键保存、工作台支持 `/` 快速搜索与 `Alt+1~7` 切换页签、网络与 HTTP 报错自动转译为友好中文排障提示，并补齐窄屏/手机端容器查询适配。
- **输出截断 / 异常诊断增强 + 一键重新生成 / 续写**（[stream-diagnostics.ts](src/core/stream-diagnostics.ts)、[llm-interceptor.ts](src/host/llm-interceptor.ts)、[session-lifecycle.ts](src/host/hooks/session-lifecycle.ts)、[StreamStatusBanner.tsx](src/client/session/StreamStatusBanner.tsx)）：
  - 全链路无侵入观测 `llm/stream`（含改写与直通）及 `session/event` `turn/end`，自动识别并中文解释 `max_tokens` 截断、上游安全过滤拦截、响应超时、限流/额度不足、上下文超长、鉴权失败、连接中断、流式未正常结束与空回复（自动脱敏 API Key，主动停止不误报，停用酒馆会话零干预）。
  - 输入框上方即时弹出状态诊断条，提供一键**「重新生成」**（优先调用 DSH 原生重新生成按钮，缺省时无缝重发上一轮用户消息）与截断专属**「继续生成」**按钮，并在「透视实验室」保留最近流式诊断历史。
- **本地 ComfyUI 剧情插图 & 选段 / 多批次 / 四格·九格漫画工坊**（[comfyui-workflow.ts](src/core/comfyui-workflow.ts)、[comfyui-client.ts](src/host/comfyui-client.ts)、[comfyui-routes.ts](src/host/routes/comfyui-routes.ts)、[ComfyUiSettingsPanel.tsx](src/client/workspace/ComfyUiSettingsPanel.tsx)、[IllustrationStudioModal.tsx](src/client/session/IllustrationStudioModal.tsx)、[comic-composer.ts](src/client/renderer/comic-composer.ts)、[SidebarGalleryPanel.tsx](src/client/session/SidebarGalleryPanel.tsx)）：
  - 工作台「正则与设置 → 本地生图」支持一键测连本地 ComfyUI、分辨率预设、全局画风/负面词、内置 `Qwen-Image 2.1 Turbo` 中文工作流（同时支持粘贴任意自定义 API 工作流 JSON），并内置同源图片代理 `/api/tavern/comfyui/images/:sid/:file` 与每会话持久化画廊（零改写 DSH 原始会话日志）。
  - 角色卡新增可选「角色外貌锚点」字段；开启酒馆与本地生图后，每条剧情回复下方及右侧边栏「插画」页提供一键出图、**按文章段落勾选生图**、**多批次抽卡 / 逐段生图（2/4/6/9 张，支持随时停止）**，以及**四格（2×2）/ 九格（3×3）漫画工坊**（支持自动/AI 拆分镜、高清逐格精绘后自动排版成带边框、格号与可选中文字幕的漫画整页 PNG，以及极速单图直出）。
- **桌面端 HTTP 流兼容与世界书/预设交互加固**（[http-utils.ts](src/host/routes/http-utils.ts)、[library-routes.ts](src/host/routes/library-routes.ts)、[WorldbooksTab.tsx](src/client/workspace/WorldbooksTab.tsx)、[preset-converter.ts](src/core/preset-converter.ts)）：
  - `readJsonBody()` 优先走 `for await` 异步迭代器读取并显式返回 `Content-Length`，解决 DSH Desktop (`dsh-app://`) 下更新请求超时卡住的问题；所有更新接口同时兼容 `POST`/`PUT`。
  - 新增 `/worldbooks/:id/meta` 与 `/worldbooks/:id/entries/:entryId` 轻量接口，列表与详情页开关、触发模式、词条启停/常驻均为点击即刻生效（不再弹出「有未保存的更改」保存条）。
  - 写作预设与世界书导入上限提升至 16 MB、自动剥离 UTF-8 BOM、前端直传解析对象避免双重转义，并兼容外层包裹、对象映射及旧版顶层提示词字段。
- **核心架构拆解还债**（遵循 [AGENTS.md](AGENTS.md) 四层单向依赖与单文件精炼规范，零循环依赖、100% 向后兼容导出）：
  - `src/core/request-rewrite.ts`（1326 行）→ 拆分为 [src/core/rewrite/](src/core/rewrite/) 下 5 个纯函数子模块（`types` / `history-layout` / `chat-squash` / `spreset-channel` / `stream-folder`）。
  - `src/host/prompt-hooks.ts`（1189 行）→ 拆分为 [src/host/hooks/](src/host/hooks/) 下 4 个子模块（`session-utils` / `prompt-sections` / `request-pipeline` / `session-lifecycle`）。
  - `src/storage/library-store.ts`（1009 行）→ 拆分为 [library-normalizers.ts](src/storage/library-normalizers.ts)、[legacy-migration.ts](src/storage/legacy-migration.ts) 与精简后的 [library-store.ts](src/storage/library-store.ts)。
  - `src/client/workspace/PromptsTab.tsx`（1275 行）→ 拆分为 [src/client/workspace/prompts/](src/client/workspace/prompts/) 下 `PromptContentReader` / `PresetDetailWorkbench` / `GlobalWritingConfigCards` 与精简主壳。
  - `src/client/session/SessionHeaderChip.tsx`（933 行）与 `RightSidebarTab.tsx`（880 行）→ 拆出 [SessionResourcePickers.tsx](src/client/session/SessionResourcePickers.tsx)、[SessionContextDiagnostics.tsx](src/client/session/SessionContextDiagnostics.tsx)、[VariableTreeEditor.tsx](src/client/session/VariableTreeEditor.tsx) 与 [SidebarMemoryPanel.tsx](src/client/session/SidebarMemoryPanel.tsx)。

## 3.3.6 — 内置「使用说明」页签、包内文档更新与写作预设手风琴列表重构（2026-12-10）

- **工作台新增「使用说明」页签**（[GuideTab.tsx](src/client/workspace/GuideTab.tsx)、[TavernWorkspace.tsx](src/client/workspace/TavernWorkspace.tsx)）：
  - 直接在插件 UI 内提供三分钟上手、当前关键开关实时状态徽标、主流 ST 预设（Meowssiah / Kemini Aether / 三人逆行）适配说明、世界书与 EJS 说明、总结策略对比（预设小总结 vs 酒馆记忆 vs DSH `/compact`）、手机端 `dsh-go` 安装指引与常见问题速查。
  - 同步将随包发布的 [TUTORIAL.md](TUTORIAL.md) 与 [README.md](README.md) 全面更新至最新特性。
- **写作预设模块列表重构为世界书同款手风琴卡片**（[PromptsTab.tsx](src/client/workspace/PromptsTab.tsx)、[workspace.css](src/client/styles/workspace.css)）：
  - 移除窄屏/手机端 `max-height: 250px` 的内嵌小滚动框与文字重叠问题，改为整页自然滑动的独立折叠卡片（预设内置正则列表同步取消内嵌高度限制）。
  - 默认收起展示 `#序号`、模块名、角色徽标、字数、单行摘要与右侧快捷开关/删除，点击原位展开编辑并保留「舒适阅读 / 编辑正文」、排序、复制与「大屏」专注模式。

## 3.3.5 — 实机日志定位修复：开箱启用请求期改写、常驻世界书防顶掉、ST EJS 解析与 Gemini `thoughtSignature` 注入（2026-12-09）

针对真机运行日志（`session-aa7f052a` / `session-3a342202`）中定位出的 4 个根因，做彻底底层修复，让新装/升级后的手机端与桌面端开箱即用：

- **开箱自动启用请求期改写与防反触发默认项**（[library-store.ts](src/storage/library-store.ts)）：
  - 全新安装或尚未生成 `library/config.json` 时，`experimentalRequestRewrite` 与 `worldbookScanUserOnly` 默认改为 `true`（仅作用于已开启酒馆模式的会话，普通编程会话完全零影响，仍可在设置面板随时手动关闭）。导入 `Meowssiah` / `Kemini Aether` 等 `SPreset` 预设后，无需先手点保存配置即可直接激活 `spreset-channel(soliumbra_reply)`、历史 `<think_nya>` 清洗、`promptOnly` 正则与原生思考压低。
- **修复第 2 轮世界书洗牌顶掉常驻条目的致命 Bug**（[worldbook.ts](src/core/worldbook.ts)）：
  - `selectWorldbookEntries()` 此前将 `constant`（蓝灯常驻）与 `keyword`（绿灯关键词触发）混在一起按 `order` 排序截断 `maxEntries`，导致第 2 轮命中的低 `order` 关键词条目把第 1 轮的常驻总纲/世界观顶出窗口、造成顶部 `system` 被整体重写暴涨。现改为**常驻条目严格优先保留**，关键词命中仅填充剩余配额，彻底消除第 2 轮世界书洗牌。
- **新增零 `eval` 的 SillyTavern EJS 模板解析器**（[ejs-template.ts](src/core/ejs-template.ts)、[prompt-builder.ts](src/core/prompt-builder.ts)）：
  - 纯手写递归下降求值器（零 `eval` / 零 `new Function`，安全审计 0 违规），原生解析角色卡世界书（如 `*_分阶段人设`）中的 `<%_ ... _%>`、`<%= ... %>`、`<%- ... %>`、`<%# ... %>`、`getvar(...)`、`getwi(...)`、`setvar(...)`、`hasvar(...)` 与 `if / else if / else` 分支，不再把原始 EJS 脚本泄漏给模型，且仅注入当前好感/进度对应的单阶段人设。
- **为 Gemini / `dsh-llm-pi-ai` 合成工具调用注入 `thoughtSignature`**（[request-rewrite.ts](src/core/request-rewrite.ts)、[llm-interceptor.ts](src/host/llm-interceptor.ts)）：
  - 对齐 DSH `dsh-llm-pi-ai` `replayedAssistant()` 与 Google Gemini 2.5/3+ 协议：在非 DeepSeek 原生路由的合成 `assistant(tool-call)` 消息（`context` / `soliumbra_reply`）上附带合法 `pi-ai` v2 `replayState`，自动注入 `thoughtSignature: 'skip_thought_signature_validator'`（优先继承历史消息的真实 `api`，首轮 Gemini 路由默认 `google-generative-ai`），避免思考型 Gemini 反代因缺少签名报 400 或拒绝调用工具；原生 DeepSeek 路由保持不附带该字段。

## 3.3.4 — 兼容「三人逆行 v10.0」与「Meowssiah 2.1.9-3」最新特性与前端美化修复（2026-12-09）

深度审计并适配最新版的「三人逆行 v10.0」与「小猫之神 Meowssiah 2.1.9-3」预设，修复 5 项真实运行与前端渲染兼容缺陷：

- **保留 `@slot:chatHistory` 之前的多角色破限/握手结构（`三人逆行 v10.0`）**：
  - `applyStPromptLayout()` 此前将历史前所有模块拍平为单条 `system` 消息，丢失了「系统致信 → `assistant` 角色握手接信 → 设定世界书」的多角色结构；现检测到 `preHistorySegments` 含 `assistant` / `user` 时按角色分段输出（同时保证 DeepSeek/pi-ai 路由合法性）。
- **修复 4 反引号 HTML 围栏与富样式 `<details style="...">` 样式被剥离 Bug（`三人逆行 v10.0`）**：
  - `unwrapHtmlFence()` 与 `extractHtmlDocument()` 升级支持 3 个及以上反引号围栏（如 `对话-渲染 v7.1` 的 ```` ````html ```` 72KB 皮肤）。
  - `detectHtmlDialect()` 区分纯文本 `<details>` 与带内联 `style=` / `<div>` / `<svg>` 的富样式美化卡片（如 `摘要-简约美化-YO`、`双子札记-简约美化-YO`、`平行世界-简约美化-YO`），后者正确路由至沙盒 HUD 保留完整 CSS 排版，不再被原生卡片剥离样式。
  - `classifyArtifactPosition()` 补充匹配 `</think` 与 `思考`，确保预填型 CoT 正则（如 `CoT-简约美化-YO`）始终挂在消息顶部。
- **对齐 `Meowssiah 2.1.9-3` 新增 `OutputPreprocessing` 与 `toolCallFormatter`**：
  - `convertPseudoToolStream()` 在工具调用同轮自动剥除模型在正文文本块里先吐出的野生 `<think>...</think>` 杂讯，并为 `<think_nya>` 输出补齐 `<!--</think>-->` 收尾标记。
- **防止预设超大 `max_tokens`（30000 / 65535）触发 8K/16K 模型 400 报错**：
  - `llm-interceptor.ts` 在 `prepareCall()` 回调中根据 `modelInfo.defaultMaxTokens` 自动向下钳位超限 `maxTokens`，既不限制 Gemini 等长输出模型，又能避免小输出上限模型直接 400。
- **扩展 MoM / Prism / YO 主流标签原生兜底**：
  - `semantic-tags.ts` / `status-fallback.ts` / `display-pipeline.ts` 新增 `<branches>`（快捷选项）、`<meow_FM>`（剧情摘要）、`<aftertalk>`（幕后札记）、`<parallel_world>`（平行世界）、`<time_format>`（场景时间）、`<角色状态面板>` / `<状态面板>`、`<os>`（内心独白）以及 `<VariableCheck>` / `<math>` / `<Q>...</WF>` / `<Shiosai>` / `<snow>` / `<htm1fenge>` / `<finish>` 静默折叠。

## 3.3.3 — 兼容 Kemini Aether（SPreset ChatSquash / parse_clewd 正则）与主流 ST 预设/中文美化标签（2026-12-09）

全面兼容以 **Kemini Aether** 为代表的 `SPreset.ChatSquash` + Clewd `<regex order=N>` 压平型预设，并修复主流 SillyTavern 预设与前端中文语义标签的底层兼容缺陷：

- **修复显式正则标志强制加 `g` 导致双倍匹配 Bug（致命）**：
  - `compileRegexPattern()` 此前会对 `/pattern/flags` 强行追加 `g` 标志，导致 `/(.*)/s`（如 Kemini Aether 的 `aether opus底部正则`）在末尾空串触发二次匹配，凭空产出重复的 `</additional_settings><additional_settings>`；现严格保留作者显式声明的 flags，仅对裸模式默认启用 `g`。
- **完整支持 `SPreset.ChatSquash` 与 `parse_clewd` `<regex order=N>` 引擎**：
  - 预设导入器自动提取 `extensions.SPreset.ChatSquash` 元数据（`user_prefix`、`char_prefix`、`squashed_post_history`、`stop_string`、`squashed_separator_string` 等）与 `extensions.SPreset.RegexBinding.regexes` 兜底正则绑定。
  - `worldbook.ts` 新增 `extractClewdRegexRules()`，自动从提示词中提取并剥除 `<regex order=N>"pattern":"replacement"</regex>` 指令，不再把原始 `<regex order=3>` 规则文本泄漏给模型。
  - 请求期改写新增 Mode B（`buildChatSquashRequest`）：开启「请求期改写 + SPreset 自动兼容」后，自动将历史对话按 `ChatSquash` 规则拼接压平、按 `squashed_separator_string`（如 `<|no-trans|>`）拆分分段，并按 `order` 升序执行全部 Clewd 请求改写正则（如 `Human:` → `User:`、清理空 `<additional_settings>`、移除 `<深度2>` 等）。
- **末尾 `assistant` Prefill 顺序修正与安全开关**：
  - 修复 `buildSystemPrompt()` 把插件附加的文风/作者注释/NSFW 拼接到预设末尾 `assistant` 预填之后的问题，改为自动插入到末尾 `assistant` 预填之前。
  - 新增 `requestRewriteAllowPrefill` 配置开关（默认关闭）：默认丢弃末尾合成 `assistant` 预填，避免不支持 assistant prefill 的代理/厂商直接报 400；使用支持预填的直连或反代时可一键开启。
  - 开启「请求期改写 + 提示词隔离 + 限制编码工具」时不再注入英文编程工具声明（`RESTRICT_TOOLS_NOTE`），避免工具段为空时反而向模型暗示编码工具存在。
- **主流 ST 前端美化与中文标签边界 Bug 修复**：
  - 修复 JavaScript 正则 `\b` 无法匹配中文字符边界的隐蔽 Bug（此前 `<正文>`、`<行动选项>`、`<状况>` 全部匹配失败），在 `semantic-tags.ts`、`status-fallback.ts`、`display-pipeline.ts` 中统一改为 `(?=[\s/>])`。
  - 扩展主流 ST 语义标签原生卡片兼容：新增 `<thought>` / `<cot>` / `<思考>` / `<内心独白>` / 预填未闭合开头的 `...思考...</think>` 折叠卡、`<小剧场>` / `<背景剧情>` / `<refine>` / `<润色>` / `<memory>` / `<记忆>` / `<小总结>` / `<摘要>` 折叠卡、`<吐槽>` / `<作者的话>` / `<猫猫留言>` 留言卡、`<状态栏>` / `<角色状态>` / `<当前状态>` 状态卡、`<剧情选项>` / `<选项>` 交互按钮以及 `<story>` / `<maintext>` / `<done>` 外层正文壳剥离。

## 3.3.2 — 完整 SPreset/小猫之神工具通道、ST 历史前后拆分与 3.3.1 关键 Bug 修复（2026-12-09）

深度审计并重写 3.3.1 修复中的核心缺陷，进一步对齐 SillyTavern 与「小猫之神（Meowssiah 2.1.7）」的真实请求结构：

- **修复 3.3.1 四个致命/隐蔽 Bug**：
  - **设置面板无法保存（致命）**：`PromptsTab.tsx` 的 `handleSaveCfg()` 遗漏了 3.3.1 新增的全部 10 项配置字段（世界书扫描窗口、提示词隔离、采样开关、请求期改写与伪工具），导致用户点击保存后全部回退默认值；现已补全全部字段保存。
  - **`llm-pi-ai` 停止串崩溃（致命）**：DSH 的 `dsh-llm-pi-ai` 适配器（Gemini / OpenAI / Anthropic / 自定义反代）遇到 `options.stop` 会直接抛出 `UNSUPPORTED_OPTION`；现改为仅对原生 DeepSeek 路线透传 `stop`，避免任何 pi-ai 模型报错。
  - **默认模式下仍泄漏 `You are a coding agent` 与 `runtime-context`**：3.3.1 的 `filterTavernAssembly` 保留了 `deployment:persona-prefix` / `deployment:persona-suffix` 且未清空 `assembly.contexts`，导致未选「酒馆模式」Agent 预设时编程身份与运行时上下文依然进入提示词；现已彻底置空所有非 `tavern:*` 段落与运行时上下文。
  - **`<<<|catgodml|...>>>` 正则失效与 UI 预览不一致**：修复了 `worldbook.ts` 中无法匹配含 `|` / `>` 的 `<<<|catgodml|...>>>` 标记的正则（并在纯文本组装阶段自动剥除残留控制标记，不再把 `<|sep|><|merge|><run_tool_replacement>` 原样发给模型）；修复 `buildSessionDetail` 未传 `recentMessages` 与 `prompt-hooks.ts` 硬编码 `.slice(-8)` 导致扫描深度设置不生效的问题。
- **真正对齐 SillyTavern 请求拓扑（请求期改写增强）**：
  - **ST `@slot:chatHistory` 前后拆分与 `injection_position=1` 深度注入**：`buildSystemPrompt()` 新增结构化 `stLayout` 输出，开启请求期改写后，把 `@slot:chatHistory` 之后的 `jailbreak` / 文风 / 格式 / 作者注释 / 自定义提示段真正放到最新消息末尾，不再全部压在顶部系统提示词。
  - **精确 ST 聊天楼层深度 & 历史 DSH 噪声清理**：`rewriteRequestHistory()` 先剔除历史里残留的 `agent-instructions` / `skill-catalog` / `runtime-context` / `time-context`，再按纯聊天消息（`user`/`assistant`）计算 `depth`，并防止剥离 CoT 后出现空 `assistant` 消息或损坏 `replayState`。
  - **自动压低原生思考强度**：通过 `llm.prepareCall(controls, signal, configure)` 读取模型 `reasoning.efforts`，自动选择 `off` 或最低支持档位（不支持推理开关的模型自动跳过，不抛错），避免 Gemini 等模型在原生思考阶段提前触发拒答；同时跳过带 `options.purpose` 的辅助调用（如会话标题生成 / 压缩总结）并剔除默认模式下的编码工具。
- **完整 SPreset / 小猫之神工具流通道（自动识别）**：
  - 预设导入器自动提取 `SPreset` 元数据（`FinalRequestProcessing`、`ToolBindings` 回复工具名、原生思考抑制）；即使旧库里已导入的小猫之神预设也会通过 `<run_tool_replacement>` / `catgodml` 标记自动识别。
  - 开启请求期改写 + SPreset 自动兼容后，自动构建与原版小猫之神一致的线格式：极简系统提示（`EFFORT LEVEL: 0.`）+ `context(init_world)` 基线 + 历史 `soliumbra_reply` 工具调用/结果对 + 末尾 `context(sync)` 同步 + `{ think_nya, game_content }` 双字段工具定义。
  - 响应流折叠器完整对齐 Meowssiah `toolCallFormatter`：同时支持 `{ think_nya, game_content, game, options, summary, comment }` 与 `{ text }`、不重复包裹已有标签、支持 `max-tokens` 截断流的部分 JSON 恢复、正确将 `finish.reason` 从 `tool-calls` 规范化为 `stop` 并剥离失效 `replayState`。

## 3.3.1 — 对齐 SillyTavern：预设导入保真、第二轮防暴增、酒馆提示词隔离（2026-12-09）

针对「同一张卡、同一个写作预设（小猫之神 Meowssiah 2.1.7），SillyTavern 能写、dsh-tavern 第一轮能出第二轮被拒」的定位修复。

- **预设导入不再吞条目（导入保真）**：
  - `jailbreak` / `enhanceDefinitions` 不再被当作结构性占位符丢弃——它们是 ST 里的普通可注入提示（如「继续游戏」「（不要关）召唤术」）；现在只要有正文就导入。
  - 分隔线过滤改为「名称与正文都只是装饰字符」才跳过：`----角色控制----`、`----涩涩内容----`、`----文风要求----` 等带正文的分区条目全部保留。
  - 保留 ST `injection_depth` / `injection_position`：depth>0 的模块按「近期注入」放到提示词尾部，而不是被压到顶部当全局规则。
  - 保留预设 `temperature` / `max_tokens` / `stop`（`top_p`、`top_k` DSH 无对应覆盖，仅记录）；导入时标记无法执行的 ST 扩展（`SPreset`、`tavern_helper`），在预设描述里明确提示「需要请求重写的预设无法等价运行」。
- **第二轮世界书暴增修复（本次拒答的主因）**：
  - 新增扫描窗口：默认只扫描最近 **2 条**消息；历史 AI 消息只取**开头 65% + 结尾 35% 的 400 字摘录**；单次请求最多注入 **12 条**词条。上一轮 6k 字长文不再把整个世界书重新触发（复现场景：3 条 → 13 条、system 增加 5094 字）。
  - 扫描前剥离 `<think_nya>` / `<think>` / `<thinking>` 等思考块与 `<<<|…|>>>`、`<|…|>` 伪工具标记，思考内容不再参与关键词匹配（`promptOnly` 正则无法改写模型历史，这是等效兜底）。
- **酒馆模式提示词隔离**：
  - 新增 `system-prompt/assemble` 拦截：酒馆会话把 DSH 编程身份（`harness:identity`）、`tool:*` 指引等系统段**置空**（空文本即撤回指令），只保留角色卡 / 世界书 / 写作预设段落；不再保留 `You are an AI agent powered by DeepSeek Harness` 与 Web GUI 尾注。
  - 新增 `agent/pre-step` 前置过滤：酒馆会话剔除 `agent-instructions`（AGENTS.md）与 `skill-catalog` 上下文消息，避免数千字工程说明进入扮演上下文。
- **采样参数接管**：新增 `agent/request` 监听，把预设导入的 `temperature` / `max_tokens` / `stop` 应用到酒馆会话（保留 provider / model / reasoningEffort 不变）。
- **设置面板**：新增「第二轮防暴增（世界书触发范围）」（扫描深度 / 仅用户输入 / AI 摘录字数 / 单次条目上限）与「酒馆模式提示词隔离」（隔离开关、预设采样开关）。
- **实验：请求期改写（等价 ST `SPreset` / `promptOnly`，默认关闭）**：
  - 新增 `llm/stream` 拦截器：在 `llm/stream` 瀑布里构造一份改写后的请求（清洗后的 messages + 可选伪工具 schema），用 `llm.prepareCall().stream()` 自己派发；`WeakSet` 标记自家请求，嵌套派发直达适配器，不会递归。
  - 历史清洗：剥离 `<think_nya>` / `<analysis>` 等隐藏思考块、丢弃历史 `reasoning` 内容块、按 ST 的 placement / minDepth / maxDepth 只套用 `promptOnly` 正则（不改聊天记录）。
  - 伪工具通道：可配置工具名（默认空=关，等价 `soliumbra_reply`），开启时把工具集替换为仅该工具（与 SPreset 一致，避免中途调用编码工具），并把它作为唯一正文通道写进系统提示；响应侧把该工具的 `tool-call` 流折叠回普通 `text` 块（其他工具调用原样透传）。DSH 没有 `tool_choice`，无法强制模型调用，只能靠提示，模型不调用时正文照常输出。
  - 代价与开关：开启后发出的请求不再等于会话日志（DSH 的「可重建」保证失效），且被自己派发的请求会跳过内侧监听器，因此默认关闭，设置面板有独立开关与说明。
- **门禁**：`tsc --noEmit` + 构建 + 63/63 测试全绿（新增用例：导入保真、扫描窗口裁剪与思考块剥离、第二轮暴增复现与修复、位置语义、请求期清洗、伪工具流折叠、宿主拦截器集成）。

## 3.3.0 — 深度架构重构、dsh-go Schema 修复与 HUD 布局修正（2026-12-06）

- **dsh-go 原生适配重写与 Schema 合规修复**：
  - 修复 `greetings-view` 中 `options[].value` / `selected` 使用数字导致 dsh-go App 判定「视图有误」的协议违例（现统一使用字符串并清理空描述字段）。
  - 为 `SessionStore` 与 `LibraryStore` 增加事件订阅 `onChange`，`composer.strip` 状态条由 3 秒盲轮询改为事件驱动 + 载荷去重，消除手机端空闲磁盘 I/O。
  - 修复面板折叠状态跨会话泄漏，按 `(sessionId, panelId)` 隔离；收起态改为先判断再惰性求值，彻底跳过无谓读库与视图构建；修复卡片分页 `page-next` 越界及移除双层 `safeView` 包装。
- **沙盒 HUD 缩放与高度测量修复**：
  - 修复 `card-compat-shim` 中 `rewriteViewportHeights()` 对同一 `<style>` 块内 `height:*vh` 与 `min-height:*vh` 后写覆盖前写的问题。
  - 调整 `sandbox-hud.ts` 消息顺序：先执行 `applyConvergentHeight` 再按最新高度计算 `syncHudLayout` 负 `marginBottom`；新增折叠展开时解锁高度收敛并向 iframe 发送 `op: 'measure'` 即时重测；通过共享 `ResizeObserver` 响应宿主容器宽度变化（横竖屏/分栏缩放）。
  - 视图不可见（`document.hidden`）时暂停 `observer.ts` 心跳，切回可见时触发补扫。
- **单体大文件模块化拆分（零循环依赖）**：
  - `src/client/styles/tavern.css` 拆分为 `base.css` / `workspace.css` / `session.css` / `renderer.css` / `mobile.css` + `index.ts`。
  - `src/client/renderer/display-pipeline.ts` 拆分为 `dom-utils.ts` / `text-fold-pass.ts` / `native-cards.ts` + 精简协调器。
  - `src/client/renderer/card-compat-shim.ts` 拆分为 `src/client/renderer/shim/*`（4 个独立运行时片段模块）+ 精简构建器。
  - `src/host/routes.ts` 拆分为 `src/host/routes/{http-utils,system-routes,library-routes,session-routes}.ts` 并复用通用 CRUD 处理，精简冗余路由代码。
- **门禁**：`tsc --noEmit` + `rollup-wasm` 构建 + `test.mjs` 全量测试（含 NA v1 严格 Schema 校验与回归测试）全绿。

## 3.2.7 — 去掉「99」引号图标（2026-12-06）

- **「插入开场白」胶囊去掉图标**：`quote` 图标在 App 里渲染成「99」字形，用户反馈困惑；移除该胶囊图标，纯文字「插入开场白」。
- 开场白面板与「开场白」按钮的 `quote` 图标统一改为 `write`（笔形），避免「99」字形再现。
- 门禁：typecheck + build + 50/50 测试全绿。

## 3.2.6 — 每个原生面板可折叠（默认收起）（2026-12-06）

- **面板折叠**：酒馆会话/角色卡/会话变量/开场白四个原生面板全部可折叠，默认收起只剩标题+「展开」按钮，聊天弹层因此保持短小；点「展开」看全文、「收起」折回。v1 无原生折叠组件，用「按钮 + 插件自管状态 + refresh」实现（withFold 包装器），状态按面板记忆于本次运行。
- 门禁：typecheck + build + 50/50 测试全绿（新增折叠行为专项测试）。

## 3.2.5 — 开场白面板短预览，弹层不再超长（2026-12-06）

- **插件弹层滚动失控修复**：开场白面板原先把整段开场白（最多 2000 字，常是一整段故事）全渲染进原生弹层，导致弹层极长——往下划很久、往上快滑一下冲顶。改为只显示开头 160 字 + 「完整开场白点插入或网页版查看」提示；插入输入框仍用未截断全文。弹层大幅缩短，滚动恢复正常。
- 门禁：typecheck + build + 49/49 测试全绿（新增长预览截断断言）。

## 3.2.4 — 开关酒馆报错修复与网页版指引（2026-12-06）

- **「开关酒馆」连点报错修复**：`toggleBinding` 原先无条件返回 `refresh:true`；从输入框胶囊（composer.actions）点按时没有面板上下文，`refresh` 被 App 判为非法效果 → 弹「『酒馆』出错了」，启用提示也被吞。改为仅当 `event.surface === 'panel'` 时才 refresh，胶囊路径靠状态条轮询更新；启用/停用提示均正常。
- **网页版入口指引**：网页版切换是 App 动作而非页面，NA 协议禁止插件效果切换界面模式，无法做原生跳转按钮；会话面板底部提示改为明确指引「回对话列表点顶部『切换到网页界面』」。
- 门禁：typecheck + build + 49/49 测试全绿。

## 3.2.3 — 展开修复、弹层秒开、HUD 整体缩放（2026-12-06）

- **「展开/收起」真正生效**：`.tv3-hud-frame{display:block}` 覆盖了 `hidden` 属性的默认 `display:none`，导致折叠按钮点了没反应、默认收起也收不起来；补 `[hidden]{display:none}` + 内联 display 双保险。
- **手机插件弹层秒开**：主机 `$DSH_HOME/dsh-go/ui.json` 的 `plugins.seats` 把本插件的 `conversation.session.header.actions` / `conversation.input.dock` 设为 `hidden`，原生弹层不再为这两个网页槽位构建网页岛（首岛 ~200MB、冷开 1–3 秒）；网页版本身照常渲染胶囊/启动条，美化与 activeSession 不受影响。详见 DSHGO.md §4b。
- **胶囊完整显示**：名字 span 补 `min-width:0`（flex 子项默认 min-width:auto 不收缩导致溢出被裁），窄顶栏内真正省略号收进。
- **HUD 整体缩放取代内部 zoom**：沙盒上报自然宽度，宿主对 iframe 做 transform 缩放（含绝对定位的红色日期印章等装饰），灰条与印章不再被裁半；负 margin 收起布局盒，不留空白。
- 门禁：typecheck + build + 49/49 测试全绿。

## 3.2.2 — 剧情直发、HUD 收纳与手机兼容第二批（2026-12-06）

- **剧情选项/卡内指令一键直发**：`<options>` 快捷行动与卡内 `sendMessageAsUser`/`triggerSlash` 改为「填入并立即提交」（宿主 InputActions.submit），不再需要手动点发送；宿主不支持 submit 时退回填入并提示。
- **内嵌 HUD 全部可折叠、默认收起、带记忆**：状态栏/变量面板等不再默认展开挡住其他插件；同一会话同一标题展开过一次即记住（localStorage）。
- **卡内 HTML 手机兼容（ST 式）**：沙盒注入 `viewport` meta（缺失时）+ 固定宽度卡片按 iframe 宽度自适应缩放（zoom），灰色状态段不再横向只有一半；随 resize/延迟重测。
- **原生弹层网页碎片清除**：dsh-go「插件」弹层的 iframe 岛内不再渲染孤零零的会话胶囊（`window.self !== window.top` 时隐藏），真实网页顶栏保留。
- **胶囊窄屏断点修正**：740px → 900px，对齐 dsh-go 网页手机布局实际视口，「黄金庭院」胶囊完整显示。
- **使用指南**：会话面板底部一行用法提示；完整指南见包内 TUTORIAL.md / DSHGO.md。（accordion 组件在 1.6.1 报诊断，弃用。）
- 门禁：typecheck + build + 49/49 测试全绿。

## 3.2.1 — 手机端网页 UI 修正与原生适配层恢复（2026-12-06）

- **恢复 dsh-go 原生适配层**：上一轮未提交改动误删了 `dshGo` 清单与 `src/host/dshgo.ts`/`src/core/dshgo/`，本版完整恢复（3.2.0 的原生状态条/面板/胶囊/消息菜单）。
- **本对话配置弹层不再与 App 原生键重叠**：dsh-go 网页模式的返回键/菜单键是悬浮在 WebView 之上的原生控件，DOM 无法覆盖；弹层在手机（粗指针窄屏）改为从原生键下方开始的全宽薄页，原生键落在遮罩上。
- **工作台页签选中白块与文字居中**：真因是滚动容器内按钮默认 flex-shrink 被压缩、白底盒小于 nowrap 内容；改 `flex:none` 后白块完整包住图标+文字+计数，容器横向滚动。辅以固定行盒高度（line-height 20px）消除字重切换基线漂移；移除上一轮无效的 line-height:1 补丁。
- **刷新 / 返回对话移到标题行右侧**（页头操作习惯），极窄换行时亦靠右。
- **空白会话邀请条居中**：「选择角色并启用酒馆」按钮与文案居中排布，不再贴左。
- **卡内状态栏 HUD 手机端只显示一小段**：沙盒内 `height:*vh` 一并重写为 auto（原先只处理 min-height，100vh 容器把内容钳在初始 120px）；高度收敛锁 1.5 秒自动过期（慢速 WebView 的渐进增长不再被误锁，#18 振荡护栏保留）；新增 1.2s/2.8s 延迟重测。
- **会话顶栏酒馆胶囊窄屏完整显示**：≤740px 时胶囊缩小（110px/24px），辅助侧栏按钮隐藏，不再被裁切一半。
- **工作台版本徽章修复**：bootstrap 版本原硬编码 3.0.2，改读 package.json（构建器新增 JSON 导入支持）。
- 门禁：typecheck + build + 49/49 测试全绿。

## 3.2.0 — dsh-go 原生适配管线（内置，NA v1）（2026-12-06）

- **dsh-go 原生界面内置适配层**：新增 `package.json` 的 `dshGo` 清单与 `src/host/dshgo.ts`（`ctx.inject(['dshGo'], …)` 子注入，仅在带 dsh-go 桥接的主机激活；普通网页/桌面主机零影响，路由与提示词钩子照常）。详见 [DSHGO.md](./DSHGO.md)。
- **首批原生位**：
  - `composer.strip` 状态条：当前卡名 + 实时变量数（≤24 字，3 秒轻量轮询，点开进会话面板）；
  - 4 个面板：酒馆会话（绑定总览 + 开关）、角色卡（分页选卡绑定，20/页）、会话变量（平铺 keyValue 摘要 + 最近变化表 + 重置初值确认）、开场白（≤8 选项切换 + 宏展开预览 + 插入输入框）；
  - 2 个输入框胶囊：插入开场白（>2000 字自动转复制）、开关酒馆；
  - 2 个消息长按菜单：提取变量（`_.set/_.add`、ERA、JSONPatch 全语法）、存入记忆（自动净化）。
- **纯函数视图层** `src/core/dshgo/`：领域模型 → v1 JSON 组件树，全部组件在 16 个 v1 组件内，面板预算守卫（32 KiB / 120 节点 / 8 层）兜底截断；无 SDK 运行时依赖。
- **安全与弹性**：视图/动作回调全部 try/catch 降级（callout/toast），绝不向桥接抛错；`sessionId` 经 `sanitizeId` 防路径穿越；选卡不强制启用（尊重显式停用）；记忆落盘沿用 `sanitizeModelOutput`。
- **测试**：新增 `tests/dshgo.test.mjs` 17 项（纯视图预算、mock 桥接接线、动作效果、无桥接休眠、清单协议约束），全套 49/49 通过。

## 3.1.1 — 自定义提示段文案中性化与市场截图（2026-12-05）

- **界面文案中性化**：写作预设中的「自定义成人向提示段 / 启用自定义成人向提示槽位」统一改为「自定义提示段 / 启用自定义提示槽位」，会话胶囊统计与提示词预览分隔标记同步改为「自定义提示段」；功能、配置字段与存储结构完全不变，已有配置无需迁移。
- **市场展示**：新增 `screenshots.json` 与 `assets/screenshots/`（工作台素材库、世界书、空白会话启动三张截图），供插件市场详情页展示。

## 3.1.0 — SillyTavern 前端美化、分支自动继承与会话配置热生效（2026-12-03）

- **SillyTavern 级前端美化与三层正则管线**：
  - 完整对齐 `全局 → 写作预设 → 角色卡` 三层正则作用域，支持写作预设 `extensions.regex_scripts` 导入/同步与开关、`substituteRegex`（原样 / 转义）、裸代码围栏 ` ``` ` HTML 拆包、多产物渲染分流与消息 `depth` 深度计算。
- **内置语义标签渲染与多节点无损折叠**：
  - 支持 `<think_nya>` / `<thinking>` / `<draft_notes>`、`<summary>` / `<recap>` / `<theater>` / `<background>` / `<details>`、`<comment>`、`<options>` / `<choice>` / `<SUOT>`、`<VariableThink>` / `<era_data>` / `<UpdateVariable>` / `<VariableEdit>` 等标签的原生卡片/交互按钮美化与多节点 DOM 无损折叠。
  - 正文中的行内 `<code>` 与普通代码块完整保留不被误伤；同时支持折叠 `<think_nya>` 内行内代码标签、`<UpdateVariable>` 内缩进 `.md-code-block` 及折叠区内部孤立 `<hr>`，消除原始标签与代码溢出。
- **HUD 沙盒兼容层升级**：
  - 补齐顶层 `getAllVariables` / `getVariables` / `replaceVariables` / `insertOrAssignVariables` / `updateVariablesWith` / `deleteVariable` / `getChatMessages` / `substituteParams` / `waitGlobalInitialized` / `errorCatched`、防原型污染 `window._`、`window.$`（支持混合 HTML 片段插入）、虚拟 `#send_textarea` / `#send_but` 桥接、`resizeIframe` 与可折叠状态栏；最新楼层自动挂载 `<StatusPlaceHolderImpl/>` 状态栏 HUD。
- **分支（Fork）自动继承与隔离**：
  - 自动识别 DSH `isSeeded` / `session/end-seed { inherited: true }` 分支并匹配父会话前缀，在 `session/created` 与会话加载时自动落盘独立 `binding.json`、克隆 `memory.json` 并按分支截断点重放 `variables.json`，分支后续修改与父会话完全隔离。
- **会话中途改配置即时生效与上下文防膨胀**：
  - 通过非侵入式 `agent/pre-step`（严格不修改 `decision.messages`）在酒馆绑定/配置变更或历史冗余系统节点累积时触发 `startsRequestSeries: true`，立即刷新第 0 号系统提示词。
  - 监听 `agent/inbox/claimed` 消除世界书关键词与 `{{lastUserMessage}}` 的 1 轮延迟；系统提示词中的 `{{random::...}}` 使用会话级确定性随机种子，防止无意义抖动触发重复 `in-history` 追加；未配置会话选卡/预设/世界书时自动开启总开关。
- **测试覆盖升级**：新增分支继承、热配置重基线、多节点折叠与行内代码免疫回归测试，32/32 全部通过。

## 3.0.2 — SillyTavern 原生槽位顺序与纯净正文组装（2026-12-03）

- **纯净正文输出**：写作预设组装不再向模型发送 `# 写作预设（...）` 壳子或 `## 模块名` 等作者侧 UI 标签，与 SillyTavern 一致仅输出展开后的纯 `content` 正文。
- **ST 结构槽位保留（`slotOrder`）**：导入 ST Chat Completion 预设时完整保留 `@slot:worldInfoBefore`、`@slot:personaDescription`、`@slot:charDescription`、`@slot:charPersonality`、`@slot:scenario`、`@slot:worldInfoAfter`、`@slot:chatHistory` 位置；对已导入的带 `char` / `/char` 模块对的预设亦自动识别并包裹角色卡与世界书。
- **DSH 系统提示词顺序优化**：`tavern:core` 调整至 `order: 100`（位于 DSH 默认身份段之后），`tavern:nsfw` 调整至 `order: 20000`；在零工具的「酒馆模式」预设下自动省略冗余的编程工具限制说明。
- **测试覆盖升级**：新增 ST 原生槽位顺序、隐式 `char`/`/char` 包裹、零 UI 标题泄漏与零工具静默回归测试（23/23 全绿）。

## 3.0.1 — 角色扮演上下文净化、旧版 Skill 一键清理与 CI 加固（2026-12-03）

- **「酒馆模式」预设净化（[cordis.patch.yml](./cordis.patch.yml)）**：为内置 `preset-tavern` 增加 `includeRuntimeContext: false`，在扮演会话中屏蔽冗余的沙盒/审批/宿主源码等可选 `runtime-context`，减少模型出戏。
- **旧版 v2 `tavern-*` Skill 自动检测与一键备份清理**：在工作台顶部与「正则与设置 → DSH 集成与迁移」中，自动检测旧版 v2 遗留在 `<DSH_HOME>/skills/` 下带 v2 签名的 `tavern-*` Skill 目录（严格校验签名，绝不误删自定义或官方 Skill），连同旧版 `cordis.patch.yml` 残留预设声明一并支持自动备份后安全清理。
- **NSFW 段共享写作预设宏变量**：`tavern:nsfw` 改由 `buildSystemPrompt` 同源组装，支持直接读取写作预设中 `{{setvar}}` 设置的临时宏变量。
- **工程与测试加固**：新增跨版本 `scripts/test.mjs`、GitHub Actions CI、npm `prepublishOnly` 防呆门禁，以及 ST 顺序宏 / >200 模块导入 / 旧版 Skill 清理回归测试（22/22 全绿）。

## 3.0.0 — 三合一重构版（2026-12-02）

> 破坏性升级：包结构、数据目录与内部实现均与 v2 不同。v2 线（`2.x`）进入归档状态，仅保留历史版本，不再接收功能更新。

### 一、三合一整合

- **一个包、一套引擎、一个观察器、一个沙盒**：`dsh-tavern@3` 同时提供角色卡、世界书、写作预设、玩家人设、ST 正则、MUV/ERA 变量表、状态栏沙盒、记忆总结与右侧「酒馆状态」页签。
- 原 `dsh-muv-engine`（状态栏/HUD 渲染）与 `dsh-muv-table`（MUV/ERA 变量表格）的能力已内建，**无需再安装这两个包**；它们的历史版本已在 npm 标记为归档，并指向本包。
- 旧的三套并发 DOM 观察器、四套正则/渲染管线合并为**唯一一条**消息观察器与显示管线，消除状态栏叠层、重渲染死循环与思维链误美化。
- 旧版 `!important` 全局样式、跨包 CSS 污染全部移除；所有样式收敛在 `.tv3-*` 命名空间。
- 旧客户端 13,000+ 行 ES5 字符串拼接重写为 React 18 + TypeScript 的四层架构。

### 二、全新四层架构

```
src/core/     纯领域引擎（零 Node FS / 零 DOM，100% 纯函数可单测）
src/storage/  磁盘读写与旧版迁移（原子写入，绝不改写 DSH 会话日志）
src/host/     Cordis 宿主插件（systemPrompt 段 + /api/tavern 路由）
src/client/   DSH 原生 React 18 TSX 前端（仅用 --dsw-alias-* 令牌）
```

- **统一入口**：左侧边栏「酒馆」= 全屏工作台；设置 →「酒馆」= 摘要卡片；会话顶栏「酒馆胶囊」= 单会话绑定；右侧边栏「酒馆状态」= 实时变量/记忆/开场白。
- **三层作用域**：全局素材库（角色卡/世界书/写作预设/人设/正则）→ 单会话装配（绑定与开关）→ 实时状态（变量树、楼层快照、记忆）。
- **非酒馆会话零干预**：`binding.enabled === false` 时零提示词注入、零 DOM 装饰。
- **兼容旧数据**：支持从旧版 `~/.dsh/.agent-presets/` 与 `global-regex.json` 只读迁移，并在插件内提供「DSH 集成与迁移」页签。

### 三、提示词宏引擎（完整 SillyTavern 顺序求值）

- **平衡花括号求值器**：按 `{{ ... }}` 从左到右顺序求值，支持嵌套宏、多行文本、值内包含 `::` 与单个 `}`，不会提前截断。
- **递归深度上限 8 层**，防止 `{{setvar}}` / `{{getvar}}` 自引用死循环。
- 支持的标准 ST 宏：
  - `{{// 注释}}`（可多行，内容不执行）
  - `{{persona}}`（递归展开，内部 `{{user}}` / `{{char}}` 正常生效）
  - `{{user}}` / `{{char}}` / `{{lastUserMessage}}` / `{{lastCharMessage}}`
  - `{{newline}}` / `{{noop}}` / `{{trim}}`（精确 ST trim 语义，折叠前后空白）
  - `{{random::a::b}}` / `{{random:a,b}}`、`{{roll::2d6+3}}` / `{{roll:1d100}}`（非法表达式原样保留）
  - `{{setvar}}` / `{{addvar}}` / `{{incvar}}` / `{{decvar}}` / `{{getvar}}`
  - 全局变量版：`{{setglobalvar}}` / `{{addglobalvar}}` / `{{incglobalvar}}` / `{{decglobalvar}}` / `{{getglobalvar}}`（未命中时回退到普通变量）
- 变量读写使用 `Map`，杜绝 `__proto__` / `constructor` 原型污染；数值累加与字符串拼接自动区分。
- 保留 MUV 交互宏：`{[random::...]}`、`{[pick::...]}`、`{[roll::...]}`（`pick` 按 key 稳定）。
- 未知宏原样保留，由 `sanitizePromptText` 幂等转义为 `\{\{...\}\}`，DSH 系统提示词不再抛 `unknown prompt variable`。
- `sanitizePromptText` 同时清理残留的多行 `{{// ...}}` 注释与未展开的变量指令。

### 四、写作预设（大型 ST 预设完整支持）

- 单套写作预设的**模块导入上限从 200 提升到 1000**，200+ 开关模块的 ST 大型预设不再被截断。
- 模块按原数组顺序逐条求值；**纯开关模块**（展开后为空，如 `{{setvar::文风::...}}{{trim}}`）不再输出空的 `## 模块名` 标题。
- 若全部启用模块展开后为空，则整段「写作预设」标题也不会输出。
- **求值顺序**：写作预设先于角色卡、世界书、文风附加要求、作者注释、Post-History 与 NSFW 段求值，因此预设中设置的变量可被后续所有段落读取。
- 保留占位符/分隔符/空内容过滤与 `(名称, 内容)` 精确去重。

### 五、角色卡、世界书与变量

- **角色卡**：完整解析 PNG（tEXt / zTXt / iTXt，`ccv3` 优先于 `chara`）与 JSON；保留 `regexScripts`、`extensions.tavern_helper`、`initvar`、多段备选开场白；支持导出 ST `chara_card_v2`。
- **世界书**：ST v2 格式规范化，支持关键词触发与全量注入；`[initvar]` 条目跳过注入并自动作为变量初值。
- **变量引擎**：统一承接 `<initvar>`、ERA Insert/Edit/Delete（含零宽字符）、`_.set` / `_.add`、RFC-6902 JSONPatch；楼层快照可回溯，防原型污染。
- **记忆总结**：复用 DSH 已配置模型或自定义 OpenAI 兼容接口；原生 `fetch` 同时兼容 HTTP/HTTPS；自动总结带轮次闸门、失败冷却与取消。

### 六、渲染与安全

- **唯一 ST 正则引擎**：函数式替换，杜绝 `$'` 注入与 >64KB 脚本截断；对齐 `placement` / `markdownOnly` / `promptOnly` / `minDepth` / `maxDepth` / `trimStrings`。
- **HUD 沙盒**：`sandbox="allow-scripts allow-forms"`，**永不**使用 `allow-same-origin`；卡内 CSS/JS 不外溢。
- **高度收敛**：自引用 `+8px` 反馈环会被锁定，真实内容增长/收缩仍即时生效。
- **存储垫片**：沙盒内 `localStorage` / `sessionStorage` 被拦截时自动降级，卡脚本不再崩溃。
- **思维链免疫**：渲染器跳过 `[data-variant="think"]` 祖先块。
- **NSFW 段**：默认关闭且正文为空，只有用户显式开启并填写正文才会注入。

### 七、从 v2 升级

1. 安装 `dsh-tavern@3.0.0`，重启 DSH（服务端路由需重启生效）。
2. 如果装有 `dsh-muv-engine` / `dsh-muv-table`，可以卸载；功能已内建。
3. 首次打开酒馆工作台时按提示执行「一键迁移」，旧版数据只读导入，不会修改原文件。
4. v2 的 Agent 预设机制不再维护；v3 内置「酒馆模式」预设，随插件安装/卸载零残留。

---

历史版本（v2 及更早）的变更记录见归档仓库 `chen731215-dev/dsh-tavern-v2`。
