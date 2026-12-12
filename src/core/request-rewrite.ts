/**
 * Request-time history rewriting & SillyTavern / SPreset wire-format emulation.
 *
 * Modularized into focused pure sub-modules under `src/core/rewrite/`:
 *  - `types.ts`           Shared structural types & message helpers
 *  - `history-layout.ts`  History CoT/DSH-context cleaning & ST pre/post-history split
 *  - `chat-squash.ts`     SPreset ChatSquash & Clewd `<regex order=N>` engine
 *  - `spreset-channel.ts` Meowssiah / SPreset tool-channel wire builder
 *  - `stream-folder.ts`   Pseudo-tool stream folding & truncated JSON recovery
 */

export * from './rewrite/types'
export * from './rewrite/history-layout'
export * from './rewrite/chat-squash'
export * from './rewrite/spreset-channel'
export * from './rewrite/stream-folder'
