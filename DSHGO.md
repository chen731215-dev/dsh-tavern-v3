# dsh-go 原生适配说明（dshGo / NA v1）

> 自 3.2.0 起内置。本插件仍是**一个普通 DSH 插件**：网页端（`dsh.client`）照旧；
> 在 dsh-go App（安卓客户端，[ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)）
> 连接的本机引擎上，额外出现原生状态条、面板、胶囊与消息菜单。
> App 只渲染我们给出的 JSON 视图，不执行插件代码。

## 1. 架构与数据流

```
src/core/dshgo/          纯函数视图层（领域模型 → v1 JSON 组件树 + 预算守卫）
   types.ts              视图/caps/scope/event/效果类型 + L() 双语 helper
   budget.ts             clampText / measureView / fitViewBudget / flattenVariables / paginate
   strip.ts              状态条文字（≤24 字）
   session-tabs.ts       会话枢纽 5 页签切换条（总览/写作预设/世界书/记忆/作者注释）
   session-view.ts       会话总览子视图
   presets-view.ts       写作预设快速切换子视图（分页 list + 解除）
   worldbooks-view.ts    世界书开关与触发模式子视图（分页 list + options）
   memory-view.ts        剧情记忆查看/AI总结/合并旧记忆/删最新一条子视图
   author-note-view.ts   作者注释启停、位置与深度调节子视图
   cards-view.ts         选卡面板（分页 list）
   vars-view.ts          变量摘要面板（平铺 keyValue，无树形组件）
   greetings-view.ts     开场白面板（options ≤8 + 预览 + 插入）
        ↑
src/host/dshgo.ts        ctx.inject(['dshGo'], …) 内注册插槽；直读 LibraryStore/SessionStore，
                         不走 HTTP 往返；动作返回白名单效果；全部回调弹性降级
        ↑
src/host/index.ts        createTavernHost 第 4 步挂载（失败只写 plugin.log，不影响路由）
```

- **无桥接主机（普通网页/桌面 DSH、SSH、中转）**：子注入永不触发，原生部分休眠，
  插件行为与 3.1.1 完全一致。顶层 `inject` 仍只有 `['webServer']`。
- **有桥接主机（dsh-go 本机引擎）**：状态条订阅 `SessionStore` / `LibraryStore` 变更事件即时推送（无盲轮询，内容去重后再交由桥接差分限频）；面板视图按 `(sessionId, panelId)` 隔离折叠状态，收起时惰性跳过读库。
- 关键坑（上游文档明文）：必须写 `ctx.inject(['dshGo'], …)`，**不能**写 `['dshGo?']`，
  **不能**放进顶层 `inject`，否则无桥接主机上整个插件起不来。

## 2. 原生位一览

| 位置 | id | 内容 | 点按 |
|---|---|---|---|
| 状态条 `composer.strip` | `tavern-strip` | 卡名 + 变量数（≤24 字） | 打开会话面板 |
| 面板 `panels` | `tavern-session` | 会话枢纽 5 页签（总览 / 写作预设切换 / 世界书开关 / 记忆总结与压缩 / 作者注释与深度） | toggle / session-tab / bind-preset / toggle-worldbook / summarize-memory / compact-memory / toggle-author-note / an-position / an-depth |
| 面板 | `tavern-cards` | 卡库分页列表（20/页，最多 50 行），当前卡标「使用中」 | bind（写 binding，不强制启用）/ page-prev / page-next |
| 面板 | `tavern-vars` | 变量平铺摘要（≤24 项）+ 最近变化表（≤8 行）+ 撤销上次变更 + 重置确认 | rollback-prev / reset-vars（confirmed 才执行） |
| 面板 | `tavern-greetings` | 开场白选项（≤8）+ 宏展开预览 + 插入按钮 | greeting-select / insert-greeting |
| 胶囊 `composer.actions` | `tavern-greeting-insert` | 插入当前开场白（宏已展开；>2000 字转复制） | insert / copy+toast |
| 胶囊 | `tavern-toggle` | 开关酒馆（零注入开关） | toast+refresh |
| 消息菜单 `message.actions` | `tavern-extract` | 从长按的回复提取变量（`_.set/_.add`、ERA、`<JSONPatch>` 全语法） | toast |
| 消息菜单 | `tavern-memorize` | 回复正文存入会话记忆（自动 sanitize） | toast |

面板位置：`session.tab`（对话详情「插件」页签）+ `chat.panel`（聊天页插件弹层）；
卡库面板额外放 `features`（全部功能，仅浏览）。`presentation: "sheet"` 在新 App 上
以弹层打开，老 App 自动忽略改推页。

## 3. 能力边界（为什么不是「完全原生化」）

dsh-go 原生视图是**受限 JSON 组件树**（v1 16 组件；面板 32 KiB / 120 节点 / 8 层；
图片仅 `asset:` 或 ≤64 KiB `data:`；无树形、无富文本、无自定义绘制、无 DOM 观察器）。
因此：

- 卡内 HTML 状态栏 / HUD 沙盒、正则美化、立绘大图 **不进原生面板**，仍走网页版
  （App 内一键切换网页模式，同一会话同一数据）。
- MUV/ERA 变量树在原生侧**平铺为路径→值**（≤24 项），完整树在网页工作台。
- 原生面板与网页端共用同一份 `<DSH_HOME>/tavern-v3/` 数据，改动即时互通。

## 4. 安装到手机本机引擎

前提：dsh-go App 已装好本机运行环境（内置 Ubuntu + Node + DSH）。
**不需要 adb**（adb 只是可选的传文件方式之一，见 §6）。

1. 把插件包弄进手机 Linux 环境，推荐目录 `/root/.dsh/dsh-go/plugins/dsh-tavern/`
   （「重置引擎」默认保留该目录）。三种办法任选：
   - 手机存储：把解压后的插件文件夹拷到手机「下载」，App「设置 › 访问手机文件」
     打开后，在 App「终端」里 `cp -r /sdcard/Download/dsh-tavern /root/.dsh/dsh-go/plugins/`；
   - 终端直拉：`git clone` 或 `curl` 源码后 `npm install && npm run build`；
   - 开发机推送：`adb push dsh-tavern /sdcard/Download/`（可选，需要 adb 时仅此一步）。
2. 在 App「终端」执行（本机引擎用 `web` profile）：
   ```sh
   dsh plugin --profile web add /root/.dsh/dsh-go/plugins/dsh-tavern
   ```
   装的是**指向目录的链接**，目录要保留。装上即生效；改了 `lib/` 代码后在
   App「引擎」页重启内核（或「设置 › 插件 › 已安装 › dsh-tavern › 重启内核以重载」）。
3. 验证：对话详情页「插件」页签应出现「酒馆会话 / 角色卡 / 会话变量 / 开场白」；
   输入框上方出现状态条与两枚胶囊；长按助手消息出现「提取变量 / 存入记忆」。
   异常时看插件详情页「加载状态 / 元数据诊断 / 原生界面」与「引擎日志」。

> 数据提示：手机本机引擎的卡库/会话与电脑是**两套独立数据**。自 v3.4.0 起，可在电脑端网页工作台「正则与设置 → DSH 集成与迁移」一键导出**跨端素材包**（自动脱敏 API Key），或在右侧边栏「诊断」导出**单会话存档**，拷到手机后直接导入合并即可。
> SSH/中转主机连电脑时**没有原生插槽**（桥接只随本机运行时安装），只有网页版可用。

## 4b. 让聊天页「插件」弹层秒开（推荐）

dsh-go 原生聊天页的「插件」弹层会把第三方网页槽位拉去构建**网页岛**（首岛约 200 MB、
冷开 1–3 秒）。本插件的会话胶囊（`conversation.session.header.actions`）与开场白启动条
（`conversation.input.dock`）会触发建岛，导致弹层每次加载很久。

在主机 `$DSH_HOME/dsh-go/ui.json` 把这两个槽位对本插件设为 `hidden`，弹层就只渲染
原生面板、秒开；**不影响网页版本身**渲染胶囊/启动条（seats 只管 App 弹层是否建岛）：

```json
{
  "version": 1,
  "plugins": {
    "seats": {
      "conversation.session.header.actions": { "dsh-tavern": "hidden" },
      "conversation.input.dock": { "dsh-tavern": "hidden" }
    }
  }
}
```

合并到现有 ui.json，不要覆盖其他键。手机本机引擎路径为 `/root/.dsh/dsh-go/ui.json`。

## 5. 开发与验证
```bash
npm run typecheck        # tsc --noEmit
npm run build            # rollup-wasm 构建 + 安全红线门禁
npm test                 # 49 项（含 tests/dshgo.test.mjs 17 项）
npm run check            # 全量门禁
```

- 视图层是纯函数，直接对 `buildXView(input, caps)` 单测；接线用 mock `ctx.dshGo`
  捕获注册并调用 view/actions 断言效果（见 tests/dshgo.test.mjs）。
- 真机预览可用上游 `docs/plugins/preview.md` 的 Flutter 渲染器（需 Linux 工具链）。
- 上游协议参考已镜像在仓库外 `../docs/dsh-go/`（plugins/ 与 design/ 文档）。

## 6. 需要开 adb 调试吗？——不需要

插件逻辑跑在引擎（Node）里，App 只渲染 JSON 视图。开发、安装、诊断全链路都不依赖 adb：

| 事项 | 无 adb 的做法 |
|---|---|
| 装 APK | 手机直接下载/文件管理器侧载（官方即 APK 侧载发行） |
| 传插件文件夹 | 手机「下载」+ App 内 `cp -r`；或终端 `git clone`/`curl` |
| 重载插件 | App「引擎」页重启 / 插件详情「重启内核以重载」 |
| 看错误 | 插件详情页三类诊断 + 「引擎日志」；引擎侧 `tavern-v3/plugin.log` |

adb 仅在两种可选场景有用：`adb install`/`adb push` 图省事，或你要调试 **App 本身**
（Flutter/logcat）——那是 dsh-go 客户端开发，不是本插件开发。另：App「手机操控」的
不打扰模式需要 Shizuku 或自连 ADB，与本插件无关。
