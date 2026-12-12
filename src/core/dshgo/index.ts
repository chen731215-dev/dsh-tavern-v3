/**
 * dsh-go native adapter — pure view layer barrel.
 *
 * Layer discipline (AGENTS.md): this directory lives in src/core/ and contains
 * ONLY pure functions (domain model → dsh-go JSON component trees). No node:fs,
 * no document/window, no HTTP. The Cordis wiring lives in src/host/dshgo.ts.
 */

export * from './types'
export * from './budget'
export * from './strip'
export * from './session-tabs'
export * from './session-view'
export * from './presets-view'
export * from './worldbooks-view'
export * from './memory-view'
export * from './author-note-view'
export * from './cards-view'
export * from './vars-view'
export * from './greetings-view'
