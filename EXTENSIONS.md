# `dsh-tavern` Extension & Compatibility API (`v1`)

`dsh-tavern` 提供一套稳定、解耦的三层兼容接口（**Host Cordis 服务 + HTTP `/api/tavern/ext/*` + 浏览器 `window.__DSH_TAVERN__` & 轻量 `SillyTavern` 兼容门面**），用于对接外部阅读主题、随机事件导演、RPG 骰子/好感系统、记忆增强与流式中间件等伴生插件。

> **核心原则**
> - **普通会话零干预**：所有动态提示词注入、请求/流式中间件与默认 `tavern-only` 主题样式，仅在 `binding.enabled === true` 的酒馆会话中生效。
> - **数据严格隔离**：扩展全局设置保存在 `$DSH_HOME/tavern-v3/ext-settings/<namespace>.json`，会话级扩展数据与动态提示词保存在 `$DSH_HOME/tavern-v3/sessions/<sid>/ext-state.json`，绝不修改 DSH 原始会话日志。
> - **密钥安全**：扩展通过 `callAuxLlm` / `generateQuietPrompt` 复用酒馆副模型配置，前端永远无法读取明文 API Key。

---

## 一、浏览器侧接口（`window.__DSH_TAVERN__` / `window.SillyTavern`）

加载 `dsh-tavern` 后，浏览器会自动挂载 `window.__DSH_TAVERN__`（若 `window.SillyTavern` 尚未定义，也会自动挂载轻量 `window.SillyTavern.getContext()` 兼容别名；同进程 DSH 客户端插件也可通过 `ctx.inject(['tavernClient'], ...)` 获取同一实例）。

### 1. 适配阅读面板 / 主题美化扩展

```js
const tavern = window.__DSH_TAVERN__

// 注册仅在酒馆会话生效的样式（切回普通编程会话时自动卸载）
const disposeTheme = tavern.registerThemeStyle(
  'my-reader-theme',
  `
    [data-chat-group-part="response"] {
      font-size: 17px;
      line-height: 1.9;
      letter-spacing: 0.02em;
    }
  `,
  { title: '自定义护眼阅读排版', scope: 'tavern-only' },
)

// 在右侧边栏「酒馆状态」挂载专属设置卡片
const disposeSidebar = tavern.registerSidebarSection({
  id: 'my-reader-controls',
  title: '阅读排版设置',
  order: 50,
  render(container, { sessionId }) {
    const btn = document.createElement('button')
    btn.className = 'tv3-btn tv3-btn-secondary'
    btn.textContent = '切换字号'
    btn.onclick = () => tavern.toast(`当前会话 ${sessionId}`, 'info')
    container.appendChild(btn)
    return () => btn.remove()
  },
})
```

### 2. 适配随机事件导演 / 骰子 / RPG 扩展（含 SillyTavern 风格别名）

```js
// 支持标准接口或 SillyTavern 风格 getContext()
const ctx = window.SillyTavern.getContext()
const tavern = window.__DSH_TAVERN__

// 1) 调用副 AI 生成事件（复用酒馆「记忆总结模型」配置，不暴露 API Key）
const eventText = await ctx.generateQuietPrompt({
  systemPrompt: '你是剧情导演，请输出一句简短的偶发环境事件。',
  quietPrompt: `当前角色：${ctx.name2}，请生成一条自然突发的雨夜插曲。`,
  maxTokens: 200,
})

// 2) 注入到下一轮主对话（支持 ttlTurns 自动衰减：1 = 仅下 1 轮生效，完成后自动清除！）
await tavern.setExtensionPrompt('director:event', `【偶发事件】${eventText}`, {
  position: 'in-chat', // 'before-prompt' | 'after-prompt' | 'in-chat'
  depth: 1,            // 0..20（in-chat 模式生效）
  role: 'system',      // 'system' | 'user' | 'assistant'
  scan: false,         // 是否参与世界书关键词扫描
  ttlTurns: 1,         // null = 持久；1 = 单次；N = 持续 N 轮后自动移除
})

// 也完全兼容经典 SillyTavern 6 参数签名：
// await ctx.setExtensionPrompt('director:event', text, ctx.extension_prompt_types.IN_CHAT, 1, false, ctx.extension_prompt_roles.SYSTEM)

// 3) 读写本扩展的会话级持久化数据
await tavern.setExtData('director', { pool: [eventText], active: true })
const saved = await tavern.getExtData('director')

// 4) 修改会话变量（自动留痕并刷新状态栏）
await tavern.patchVariables({ mood: '紧张', turnEventCount: 1 }, { mode: 'merge' })

// 5) 监听标准事件总线
ctx.eventSource.on(ctx.eventTypes.MESSAGE_RENDERED, ({ sessionId, messageText }) => {
  console.log('AI 回复渲染完成:', sessionId, messageText.length)
})
```

### 3. 在每条 AI 回复下方追加自定义动作按钮 / DOM 装饰器

```js
const tavern = window.__DSH_TAVERN__

tavern.registerMessageAction({
  id: 'my-dice-roll',
  label: '🎲 掷检定',
  order: 20,
  async onClick({ sessionId, messageText }) {
    const roll = Math.floor(Math.random() * 20) + 1
    await tavern.setExtensionPrompt('dice:last', `【判定结果】1d20 = ${roll}`, {
      sessionId,
      position: 'in-chat',
      depth: 0,
      ttlTurns: 1,
    })
    tavern.toast(`已掷出 1d20 = ${roll}（下轮自动生效）`, 'ok')
  },
})
```

### 4. 适配独立小手机 / 悬浮 App / 通用数据表 / 小剧场扩展

```js
const tavern = window.__DSH_TAVERN__

// 1) 在 shell.overlay 注册独立悬浮组件（如可拖拽悬浮球/小手机壳，默认仅酒馆会话可见）
let open = false
tavern.registerOverlayWidget({
  id: 'my-mini-phone',
  title: '独立小手机',
  scope: 'tavern-only',
  render(container, { sessionId }) {
    const btn = document.createElement('button')
    btn.className = 'tv3-btn tv3-btn-primary'
    btn.style.cssText = 'position:fixed;right:20px;bottom:84px;z-index:900;'
    btn.textContent = open ? '收起手机' : '📱 打开手机'
    btn.onclick = () => { open = !open; btn.textContent = open ? '收起手机' : '📱 打开手机' }
    container.appendChild(btn)
    return () => btn.remove()
  },
})

// 2) 注册斜杠命令（同时打通角色卡 HTML HUD 内的 triggerSlash('/phone-toggle')）
tavern.registerSlashCommand('phone-toggle', () => {
  open = !open
  tavern.toast(open ? '已打开小手机' : '已收起小手机', 'info')
}, { aliases: ['pt'], description: '开关小手机浮窗' })

// 3) 读取当前会话的世界书全文条目（支持 includeDisabled: true 索引停用条目）
const books = await tavern.getWorldbooks({ includeDisabled: true })

// 4) 行级结构化数据表 CRUD（适合联系人、聊天记录、日历、纪要、小剧场表，避免整表覆盖）
const { row } = await tavern.tables.insertRow('contacts', { name: '赛琳', unread: 1 }, {
  title: '联系人表',
  columns: ['name', 'unread'],
})
await tavern.tables.updateRow('contacts', row.rowId, { unread: 0 })
const table = await tavern.tables.get('contacts')
```

---

## 二、Host 侧 Cordis 服务（同进程 DSH 伴生插件）

任何安装在 DSH 中的伴生插件，都可以通过 `ctx.inject(['tavern'], ...)` 直接拿到 `TavernHostExtensionApi`：

```ts
export const name = 'my-tavern-companion'
export const inject = ['tavern'] as const

export function apply(ctx: { tavern: import('dsh-tavern').TavernHostExtensionApi; effect: Function }) {
  ctx.effect(() => {
    const offMeta = ctx.tavern.registerExtension({
      id: 'my-tavern-companion',
      name: '示例伴生插件',
      version: '1.0.0',
      description: '动态提示词与流式中间件示例',
    })

    // 1. 动态提示词提供方（仅酒馆启用会话调用）
    const offPrompt = ctx.tavern.registerPromptProvider('my-provider', ({ sessionId, variables }) => ({
      key: 'companion:weather',
      position: 'after-prompt',
      text: `当前天气变量：${String(variables?.weather ?? '晴')}`,
    }))

    // 2. LLM 请求改写中间件（仅酒馆启用会话调用）
    const offReq = ctx.tavern.registerRequestTransformer('my-req-mw', (request, meta) => {
      return request
    })

    // 3. LLM 流式 chunk 中间件（仅酒馆启用会话调用）
    const offStream = ctx.tavern.registerStreamTransformer('my-stream-mw', async function* (source, meta) {
      for await (const chunk of source) {
        yield chunk
      }
    })

    // 4. 监听 Host 生命周期事件
    const offTurn = ctx.tavern.on('turn:after', ({ sessionId }) => {
      console.log('酒馆轮次完成:', sessionId)
    })

    return () => {
      offTurn()
      offStream()
      offReq()
      offPrompt()
      offMeta()
    }
  })
}
```

---

## 三、HTTP REST 接口（`/api/tavern/ext/*`）

所有响应均使用统一包络 `{ ok: true, data }` / `{ ok: false, error }`：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/tavern/ext/capabilities` | 查询 API 版本、已注册 Host 扩展、中间件数量与支持事件 |
| `GET\|POST /api/tavern/ext/worldbooks` | 读取世界书及其全文条目，或创建新世界书 |
| `GET\|POST\|PUT /api/tavern/ext/worldbooks/:id/entries` | 读取、新增/更新或替换指定世界书的全部条目 |
| `PUT\|PATCH\|DELETE /api/tavern/ext/worldbooks/:id/entries/:entryId` | 更新或删除指定世界书词条 |
| `GET /api/tavern/ext/user-scripts` | 列出用户已导入的酒馆助手（JS-Slash-Runner）脚本 |
| `POST /api/tavern/ext/user-scripts/import` | 导入单个/批量 `.json` 脚本或角色卡内嵌 `tavern_helper.scripts` |
| `PATCH\|DELETE /api/tavern/ext/user-scripts/:id` | 启停或删除已导入的脚本 |
| `GET /api/tavern/ext/st-extensions` | 列出用户自行安装的第三方 SillyTavern 扩展 |
| `POST /api/tavern/ext/st-extensions/install/git` | 通过受信任 HTTPS Git 地址（`git clone --depth 1`）安装 ST 扩展 |
| `POST /api/tavern/ext/st-extensions/install/zip` | 上传标准 `.zip` 扩展包解压安装（自动剥离顶层单目录并防护路径穿越） |
| `POST /api/tavern/ext/st-extensions/install/local` | 挂载本机已有扩展目录（卸载时不删除原目录） |
| `POST /api/tavern/ext/st-extensions/:id/update` | 对 Git 安装的扩展执行 `git pull --ff-only` |
| `GET /api/tavern/ext/st-extensions/:id/files/*` | 静态托管扩展文件，并在内存中重写 ST 核心相对导入（不修改磁盘原文件） |
| `GET /api/tavern/st-compat/:module.js` | 虚拟 SillyTavern 核心 ES 模块垫片（`script.js`、`extensions.js`、`world-info.js`、`power-user.js`、`utils.js`、`popup.js`、`slash-commands.js`、`extra.js`） |
| `GET /api/tavern/ext/sessions/:sid/context?maxMessages=20` | 读取完整会话上下文（角色卡、人设、世界书摘要、变量、记忆、近期消息、活跃扩展注入） |
| `GET /api/tavern/ext/sessions/:sid/prompts` | 列出当前会话全部动态提示词注入 |
| `POST\|PUT /api/tavern/ext/sessions/:sid/prompts` | 新增或更新一条注入（`text` 为空字符串时自动删除该 `key`） |
| `DELETE /api/tavern/ext/sessions/:sid/prompts/:key` | 删除指定 `key` 的注入（`DELETE .../prompts?namespace=xxx` 按命名空间清空） |
| `POST\|PUT /api/tavern/ext/sessions/:sid/variables/patch` | 合并或替换会话变量（自动生成检查点快照） |
| `GET\|POST\|PUT\|DELETE /api/tavern/ext/sessions/:sid/data/:namespace` | 读写单会话命名空间扩展数据（上限 512 KB/命名空间） |
| `GET /api/tavern/ext/sessions/:sid/tables` | 列出该会话下全部结构化扩展数据表摘要 |
| `GET\|POST\|PUT\|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId` | 读取、更新表头元数据或删除整张扩展数据表 |
| `POST /api/tavern/ext/sessions/:sid/tables/:tableId/rows` | 行级新增数据行（自动分配稳定 `rowId` 与自增 `revision`） |
| `POST\|PUT\|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId/rows/:rowId` | 行级局部更新（merge/replace）或删除指定数据行 |
| `GET /api/tavern/ext/settings` | 列出全部已保存的全局扩展命名空间 |
| `GET\|POST\|PUT\|DELETE /api/tavern/ext/settings/:namespace` | 读写全局扩展设置（上限 512 KB/命名空间） |
| `POST /api/tavern/ext/aux-llm` | 代理调用酒馆配置的副模型（不暴露 API Key） |

---

## 四、SillyTavern 第三方扩展 & 酒馆助手脚本自助加载器

在工作台 **「正则与设置 → 扩展接口」** 中，`dsh-tavern` 提供完全原创的兼容加载器（**本插件本体不内置、不搬运任何第三方扩展源码，所有扩展与脚本均由用户自行安装**）：

1. **第三方 SillyTavern 扩展加载器**：
   - 支持用户自行粘贴 HTTPS Git 仓库地址（例如酒馆助手 `JS-Slash-Runner`、小白工具箱 `LittleWhiteBox`、随机事件导演、独立小手机等）、上传 `.zip` 压缩包或挂载本地目录。
   - 后端在返回扩展的 `.js` / `.mjs` 文件时，**仅在内存中**把 `../../../../script.js`、`../../../extensions.js`、`../../../world-info.js`、`../../../slash-commands/...` 等 ST 核心相对导入重写为 `/api/tavern/st-compat/*.js` 虚拟垫片模块，原文件一字不改。
   - 前端在酒馆会话或用户打开 **「ST 扩展设置抽屉」** 时提供虚拟 `#extensions_settings`、`#extensions_settings2`、`#extensionsMenu`、`#rm_extensions_block` 容器，在酒馆会话中非破坏性实时镜像 `#chat`、`#sheld`、`.mes[mesid][is_user][ch_name]`、`.mes_text`、`#send_textarea`、`#send_but` 及实时 `SillyTavern.getContext().chat` 数组（切回普通编程会话自动彻底清除），并提供轻量 `$` (jQuery)、`_` (lodash)、`toastr`、`window.TavernHelper` 垫片。
2. **酒馆助手脚本运行器（JS-Slash-Runner `.json`）**：
   - 支持单选/多选批量导入 `.json` 脚本（自动识别单脚本对象、脚本数组或角色卡内嵌 `tavern_helper.scripts`），提供完整 `TavernHelper` 全局 API（变量、世界书读写、`injectPrompts`、`generateRaw`、`eventOn`、`triggerSlash`、脚本快捷按钮）。
   - 所有脚本与扩展默认仅在已启用酒馆的会话或打开扩展面板时激活，对普通编程会话严格零干预。
