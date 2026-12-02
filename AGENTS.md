# dsh-tavern v3 工程规范（AI 助手与维护者必读）

> 本仓库是 `dsh-tavern`、`dsh-muv-engine` 与 `dsh-muv-table` 三合一重构版（v3.0.0）。
> 架构目标：**职责清晰、单向依赖、零全局污染、高可测性**。

## 1. 不可混淆的核心概念

| 概念 | 作用域 | 说明 | 禁止混淆 |
| --- | --- | --- | --- |
| **DSH Agent 预设** | DSH 全局顶部选择器 | DSH 的运行模式（如 `standard`、`tavern`） | 不要把写作模块称为 Agent 预设 |
| **写作预设 (`WritingPreset`)** | 酒馆全局库 / 单会话绑定 | 提示词模块包（文风、规则、ST Chat Completion 预设） | 面向用户统一叫「写作预设」 |
| **角色卡 (`CharacterCard`)** | 酒馆全局库 / 单会话绑定 | 角色设定、多开场白、卡正则 `regexScripts`、初值 `initvarData` | 导入时必须完整保留 `regexScripts` 原文 |
| **世界书 (`Worldbook`)** | 全局库或角色内嵌 | 词条库，仅单一触发模式 `keyword` / `full` | 不要再分散三套重复触发开关 |
| **玩家人设 (`PlayerPersona`)** | 全局库 / 单会话绑定 | `{{user}}` 与 `{{persona}}`，支持 `none/before/after/depth` | 统一取代旧「玩家名」字段 |
| **会话变量 (`SessionVariables`)** | 单会话隔离 | 统一承接 `<initvar>`、ERA JSON、`_.set/_.add`、`<JSONPatch>` | 落盘于 `<DSH_HOME>/tavern-v3/sessions/<sid>/variables.json` |

## 2. 严格 4 层单向依赖

```
src/core/      ← 纯 TypeScript 函数（禁止 import node:fs / document / window）
   ↑
src/storage/   ← Node 磁盘读写（只能依赖 src/core/ 与 node:*）
   ↑
src/host/      ← Cordis 宿主挂载（只能依赖 src/storage/ 与 src/core/）

src/client/    ← React 18 TSX（只能依赖 src/core/、react、react-dom）
```

- 任何新增接口字段**必须**先更新 `src/core/types.ts` 与 `src/core/api-contract.ts`，让 Host 与 Client 编译期对齐。
- 保持单文件精炼（建议每个模块 < 350 行）；禁止再造巨型单文件。

## 3. 安全与稳定性红线

1. **绝不改写 DSH 会话日志**：`session-log-reader.ts` 永远保持严格只读。
2. **沙盒 iframe 禁止 `allow-same-origin`**：`sandbox="allow-scripts allow-forms"` 是硬约束（`scripts/build.mjs` 自动拦截违规构建）。
3. **`postMessage` 必须校验 `e.source === iframe.contentWindow`**。
4. **禁止引入 `@deepseek-ai/dsh-client-ui-primitives`**：遵守 DSH 官方插件实践，所有 UI 控件使用 `src/client/components/ui.tsx` + 已验证的 `--dsw-alias-*` 令牌。
5. **禁止宿主 CSS 污染**：所有样式必须收敛在 `.tv3-*` 选择器下，严禁 `!important` 与修改宿主侧边栏/正文样式。
6. **禁止裸 `{{...}}` 泄漏进系统提示词**：提示词组装末尾必须经由 `sanitizePromptText()` 转义；所有模型输出记忆落盘前必须经由 `sanitizeModelOutput()` 净化。
7. **非酒馆会话零干预**：`binding.enabled === false` 时，系统提示词返回空串、前端消息观察器跳过装饰。
8. **宿主 `apply(ctx)` 弹性隔离**：`systemPrompt` 段注册与事件监听失败只写 `plugin.log`，绝不阻塞 `/api/tavern/` 路由注册。
9. **思维链免疫**：前端消息渲染器必须跳过 `[data-variant="think"]` 祖先块。

## 4. 验证命令

```bash
npm run typecheck   # tsc --noEmit
npm run build       # esbuild-wasm 构建 + 安全红线门禁
npm test            # Node 原生测试套件
npm run check       # 全量门禁
```
