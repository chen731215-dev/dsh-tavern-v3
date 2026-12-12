/**
 * Layer 3 — Resilient Cordis Prompt Sections, Request-Pipeline & Session Lifecycle Hooks.
 *
 * Modularized under `src/host/hooks/`:
 *  - `session-utils.ts`      Shared runtime state, message extraction & prompt stamp helpers
 *  - `prompt-sections.ts`    `tavern:core` & `tavern:nsfw` system prompt sections
 *  - `request-pipeline.ts`   `system-prompt/assemble` isolation & `agent/request` sampling
 *  - `session-lifecycle.ts`  Fork inheritance, inbox claim, pre-step rebaseline & turn/end auto-summary
 */

export type { PromptHooksDeps } from './hooks/session-utils'
export { registerPromptHooks } from './hooks/prompt-sections'
export { registerRequestPipelineHooks } from './hooks/request-pipeline'
export { registerSessionLifecycleHooks } from './hooks/session-lifecycle'
