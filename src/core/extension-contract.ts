/**
 * Layer 1 — Pure Tavern Extension & SillyTavern Compatibility Contract (`Tavern Extension API v1`).
 *
 * Zero Node/React dependencies. Shared across Storage, Host, Client, and third-party
 * companion plugins so themes, event directors, RPG dice engines, memory add-ons, and
 * stream middleware can integrate cleanly without modifying `dsh-tavern` core.
 */

import type {
  CharacterCard,
  MemoryItem,
  PlayerPersona,
  SessionBinding,
  VariableDiff,
  Worldbook,
} from './types'

export const TAVERN_EXT_API_VERSION = 1 as const

/** Numeric position constants matching SillyTavern's `extension_prompt_types`. */
export const ST_EXTENSION_PROMPT_TYPES = {
  NONE: -1,
  IN_PROMPT: 0,
  IN_CHAT: 1,
  BEFORE_PROMPT: 2,
} as const

/** Numeric role constants matching SillyTavern's `extension_prompt_roles`. */
export const ST_EXTENSION_PROMPT_ROLES = {
  SYSTEM: 0,
  USER: 1,
  ASSISTANT: 2,
} as const

/** Standard event names exposed on both `window.__DSH_TAVERN__.eventSource` and ST compat facade. */
export const TAVERN_EXT_EVENT_TYPES = {
  TAVERN_READY: 'tavern_ready',
  CHAT_CHANGED: 'chat_id_changed',
  MESSAGE_RECEIVED: 'message_received',
  MESSAGE_RENDERED: 'character_message_rendered',
  GENERATION_STARTED: 'generation_started',
  GENERATION_ENDED: 'generation_ended',
  VARIABLES_UPDATED: 'variables_updated',
  PROMPT_INJECTIONS_CHANGED: 'prompt_injections_changed',
  WORLDINFO_UPDATED: 'worldinfo_updated',
} as const

export type TavernExtEventName =
  | (typeof TAVERN_EXT_EVENT_TYPES)[keyof typeof TAVERN_EXT_EVENT_TYPES]
  | (string & {})

export type PromptInjectionPosition = 'before-prompt' | 'after-prompt' | 'in-chat'
export type PromptInjectionRole = 'system' | 'user' | 'assistant'

export interface PromptInjectionEntry {
  /** Unique key within one session (e.g. `director:event`, `dice:result`). */
  key: string
  /** Owning extension namespace (safe slug, e.g. `director`, `default`). */
  namespace: string
  /** Prompt text (supports standard `{{user}}` / `{{char}}` / `{{persona}}` macros). */
  text: string
  /** Where to inject in assembled prompt / chat history. */
  position: PromptInjectionPosition
  /** Depth from chat tail (0..20) when `position === 'in-chat'`. */
  depth: number
  /** Role assigned in ST layout / request rewrite. */
  role: PromptInjectionRole
  /** Deterministic ascending sort order within the same position/depth. */
  order: number
  /** When true, injection text also participates in worldbook keyword scanning. */
  scan: boolean
  /**
   * Optional auto-decay counter:
   *  - `null`: persistent until explicitly cleared
   *  - `1`: one-shot for the next completed turn, then auto-removed
   *  - `N > 1`: decremented by 1 after each completed turn until 0
   */
  ttlTurns: number | null
  enabled: boolean
  updatedAt: number
}

export interface SessionExtStateFile {
  version: 1
  sessionId: string
  injections: PromptInjectionEntry[]
  data: Record<string, unknown>
  updatedAt: number
}

export interface ExtHostManifest {
  id: string
  name: string
  version?: string
  description?: string
  author?: string
  capabilities?: string[]
}

export interface ExtCapabilitiesResponse {
  apiVersion: number
  pluginVersion: string
  hostExtensions: ExtHostManifest[]
  middlewareCounts: {
    promptProviders: number
    requestTransformers: number
    streamTransformers: number
  }
  supportedEvents: string[]
  endpoints: string[]
}

export interface ExtSessionContextResponse {
  sessionId: string
  enabled: boolean
  binding: SessionBinding
  card: Pick<
    CharacterCard,
    'id' | 'name' | 'description' | 'personality' | 'scenario' | 'firstMessage' | 'alternateGreetings' | 'tags' | 'appearancePrompt'
  > | null
  persona: Pick<PlayerPersona, 'id' | 'name' | 'title' | 'description' | 'position' | 'depth'> | null
  writingPreset: {
    id: string
    name: string
    moduleCount: number
  } | null
  worldbooks: Array<Pick<Worldbook, 'id' | 'name' | 'enabled' | 'triggerMode' | 'source'> & { entryCount: number }>
  variables: Record<string, unknown>
  variableRevision: number
  memories: MemoryItem[]
  recentMessages: Array<{ role: 'user' | 'assistant'; text: string; floor: number }>
  promptInjections: PromptInjectionEntry[]
}

export interface ExtPromptInjectionUpsertRequest {
  key: string
  namespace?: string
  text: string
  position?: PromptInjectionPosition | number
  depth?: number
  role?: PromptInjectionRole | number
  order?: number
  scan?: boolean
  ttlTurns?: number | null
  enabled?: boolean
}

export interface ExtVariablesPatchRequest {
  patch: Record<string, unknown>
  mode?: 'merge' | 'replace'
  source?: string
}

export interface ExtVariablesPatchResponse {
  state: Record<string, unknown>
  revision: number
  diffs: VariableDiff[]
}

export interface ExtAuxLlmRequest {
  systemPrompt?: string
  userPrompt?: string
  messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
  maxTokens?: number
  temperature?: number
  model?: string
}

export interface ExtAuxLlmResponse {
  text: string
  model: string
  elapsedMs: number
}

export interface ExtTableRow {
  rowId: string
  data: Record<string, unknown>
  createdAt: number
  updatedAt: number
}

export interface ExtTableRecord {
  tableId: string
  title: string
  columns?: string[]
  rows: ExtTableRow[]
  revision: number
  updatedAt: number
}

export interface ExtTableSummary {
  tableId: string
  title: string
  columns?: string[]
  rowCount: number
  revision: number
  updatedAt: number
}

export interface ExtWorldbookEntryView {
  id: string
  name: string
  keys: string[]
  secondaryKeys?: string[]
  content: string
  enabled: boolean
  constant: boolean
  order: number
  position?: 'before' | 'after'
  comment?: string
}

export interface ExtWorldbookFullView {
  id: string
  name: string
  enabled: boolean
  triggerMode: Worldbook['triggerMode']
  source: Worldbook['source']
  sourceCardId?: string
  entries: ExtWorldbookEntryView[]
}

const SAFE_EXT_NAMESPACE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const SAFE_EXT_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/
export const MAX_PROMPT_INJECTION_CHARS = 32_000
export const MAX_PROMPT_INJECTIONS_PER_SESSION = 64

export function isValidExtNamespace(ns: string): boolean {
  const cleaned = String(ns || '').trim()
  if (!SAFE_EXT_NAMESPACE_RE.test(cleaned)) return false
  if (cleaned.includes('..')) return false
  return true
}

export function normalizeExtNamespace(ns: unknown, fallback = 'default'): string {
  const cleaned = typeof ns === 'string' ? ns.trim() : ''
  if (cleaned && isValidExtNamespace(cleaned)) return cleaned
  return fallback
}

export function isValidExtKey(key: string): boolean {
  const cleaned = String(key || '').trim()
  if (!SAFE_EXT_KEY_RE.test(cleaned)) return false
  if (cleaned.includes('..')) return false
  return true
}

export function mapStPositionToTavern(pos: unknown): PromptInjectionPosition {
  if (pos === 'before-prompt' || pos === 'after-prompt' || pos === 'in-chat') return pos
  if (pos === 'before_prompt' || pos === 'before' || pos === ST_EXTENSION_PROMPT_TYPES.BEFORE_PROMPT) {
    return 'before-prompt'
  }
  if (pos === 'in_chat' || pos === 'depth' || pos === ST_EXTENSION_PROMPT_TYPES.IN_CHAT) {
    return 'in-chat'
  }
  return 'after-prompt'
}

export function mapStRoleToTavern(role: unknown): PromptInjectionRole {
  if (role === 'system' || role === 'user' || role === 'assistant') return role
  if (role === ST_EXTENSION_PROMPT_ROLES.USER) return 'user'
  if (role === ST_EXTENSION_PROMPT_ROLES.ASSISTANT) return 'assistant'
  return 'system'
}

export function clampInjectionDepth(depth: unknown, fallback = 4): number {
  const n = Number(depth)
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.round(n), 0), 20)
}

export function normalizeTtlTurns(ttl: unknown): number | null {
  if (ttl === null || ttl === undefined || ttl === '') return null
  const n = Number(ttl)
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.min(Math.max(Math.round(n), 1), 100)
}

export function normalizePromptInjection(
  input: ExtPromptInjectionUpsertRequest,
  now = Date.now(),
): PromptInjectionEntry {
  const key = String(input.key || '').trim()
  if (!isValidExtKey(key)) {
    throw new Error(`非法的扩展提示词 key：${key || '(空)'}`)
  }
  const inferredNs = key.includes(':') ? key.slice(0, key.indexOf(':')) : ''
  const namespace = normalizeExtNamespace(input.namespace ?? inferredNs, 'default')
  const rawText = String(input.text ?? '')
  const text = rawText.length > MAX_PROMPT_INJECTION_CHARS
    ? rawText.slice(0, MAX_PROMPT_INJECTION_CHARS)
    : rawText
  const orderNum = Number(input.order)
  return {
    key,
    namespace,
    text,
    position: mapStPositionToTavern(input.position),
    depth: clampInjectionDepth(input.depth, 4),
    role: mapStRoleToTavern(input.role),
    order: Number.isFinite(orderNum) ? Math.round(orderNum) : 100,
    scan: input.scan === true,
    ttlTurns: normalizeTtlTurns(input.ttlTurns),
    enabled: input.enabled !== false,
    updatedAt: now,
  }
}

export function sortPromptInjections(entries: readonly PromptInjectionEntry[]): PromptInjectionEntry[] {
  return [...entries].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt
    return a.key.localeCompare(b.key)
  })
}

/**
 * Decay active TTL-bounded prompt injections after one completed assistant turn.
 * Entries with `ttlTurns === 1` are removed; `ttlTurns > 1` are decremented by 1;
 * persistent (`ttlTurns === null`) or disabled entries are untouched.
 */
export function decayPromptInjections(entries: readonly PromptInjectionEntry[]): {
  entries: PromptInjectionEntry[]
  removedKeys: string[]
  changed: boolean
} {
  const next: PromptInjectionEntry[] = []
  const removedKeys: string[] = []
  let changed = false

  for (const entry of entries) {
    if (!entry.enabled || entry.ttlTurns === null) {
      next.push(entry)
      continue
    }
    const remaining = entry.ttlTurns - 1
    changed = true
    if (remaining <= 0) {
      removedKeys.push(entry.key)
    } else {
      next.push({ ...entry, ttlTurns: remaining })
    }
  }

  return { entries: next, removedKeys, changed }
}
