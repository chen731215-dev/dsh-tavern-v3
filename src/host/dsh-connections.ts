/**
 * Layer 3 — Read-only DSH Provider & Credentials Inspector.
 *
 * Parses `<dshHome>/settings.yaml` and `<dshHome>/.credentials.yaml` without external YAML deps.
 * SECURITY INVARIANT: `listDshProviders()` NEVER exposes raw API keys to browser clients;
 * `resolveProviderCredentials()` is host-only (used exclusively by `summary-service.ts`).
 */

import fs from 'node:fs'
import type { DshProviderInfo } from '../core/index'
import type { TavernPaths } from '../storage/index'

interface RawProviderEntry {
  id: string
  name: string
  baseUrl: string
  apiKeyEnv: string
  models: string[]
}

export interface ResolvedProviderCredentials {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  defaultModel: string
}

const DEFAULT_BASE_URLS: Record<string, string> = {
  deepseek: 'https://api.deepseek.com',
  'opencode-go': 'https://opencode.ai/zen/go/v1',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
}

const DEFAULT_MODELS: Record<string, string[]> = {
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  'opencode-go': ['deepseek-v4-flash'],
}

function unquote(s: string): string {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1)
  }
  return t
}

/** Minimal zero-dependency parser for flow-style YAML (`{ ... }`, `[ ... ]`, scalars). */
function parseFlowYaml(raw: string): unknown {
  let i = 0
  const skipWs = () => {
    while (i < raw.length && /\s/.test(raw[i]!)) i++
  }

  const parseValue = (): unknown => {
    skipWs()
    const ch = raw[i]
    if (ch === '{') return parseMap()
    if (ch === '[') return parseArray()
    return parseScalar()
  }

  const parseQuoted = (q: string): string => {
    i++ // skip opening quote
    let out = ''
    while (i < raw.length && raw[i] !== q) {
      if (raw[i] === '\\' && q === '"' && i + 1 < raw.length) {
        out += raw[++i]!
      } else {
        out += raw[i]!
      }
      i++
    }
    if (raw[i] === q) i++
    return out
  }

  const parseScalar = (): unknown => {
    skipWs()
    const ch = raw[i]
    if (ch === '"' || ch === "'") return parseQuoted(ch)
    let out = ''
    while (i < raw.length && !/[,\]}]/.test(raw[i]!)) {
      out += raw[i]!
      i++
    }
    const trimmed = out.trim()
    if (trimmed === '') return undefined
    if (trimmed === 'true') return true
    if (trimmed === 'false') return false
    if (trimmed === 'null' || trimmed === '~') return null
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed)
    return unquote(trimmed)
  }

  const parseMap = (): Record<string, unknown> => {
    i++ // skip {
    const obj: Record<string, unknown> = {}
    skipWs()
    while (i < raw.length && raw[i] !== '}') {
      skipWs()
      let key = ''
      if (raw[i] === '"' || raw[i] === "'") {
        key = parseQuoted(raw[i]!)
      } else {
        while (i < raw.length && raw[i] !== ':' && !/[,\s}]/.test(raw[i]!)) {
          key += raw[i]!
          i++
        }
      }
      skipWs()
      if (raw[i] === ':') i++
      else break
      const val = parseValue()
      if (key.trim() && val !== undefined) obj[key.trim()] = val
      skipWs()
      if (raw[i] === ',') {
        i++
        continue
      }
      if (raw[i] === '}') break
    }
    if (raw[i] === '}') i++
    return obj
  }

  const parseArray = (): unknown[] => {
    i++ // skip [
    const arr: unknown[] = []
    skipWs()
    while (i < raw.length && raw[i] !== ']') {
      const val = parseValue()
      if (val !== undefined) arr.push(val)
      skipWs()
      if (raw[i] === ',') {
        i++
        continue
      }
      if (raw[i] === ']') break
    }
    if (raw[i] === ']') i++
    return arr
  }

  try {
    return parseValue()
  } catch {
    return {}
  }
}

function extractBalancedBraces(text: string): string | null {
  const open = text.indexOf('{')
  if (open < 0) return null
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!
    if (quote) {
      if (ch === '\\' && quote === '"') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(open, i + 1)
    }
  }
  return null
}

function extractModelIds(rawModels: unknown): string[] {
  if (!Array.isArray(rawModels)) return []
  const ids: string[] = []
  for (const item of rawModels) {
    if (typeof item === 'string' && item.trim()) {
      ids.push(item.trim())
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>
      const id = rec.id ?? rec.model ?? rec.name
      if (typeof id === 'string' && id.trim()) ids.push(id.trim())
    }
  }
  return Array.from(new Set(ids))
}

/** Parse block-indented `providers:` YAML fallback when flow `{}` is not used. */
function parseBlockProviders(section: string): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  const lines = section.replace(/\r\n/g, '\n').split('\n')
  const provLineIdx = lines.findIndex((l) => /^\s*providers\s*:\s*$/.test(l))
  if (provLineIdx < 0) return out

  const baseIndent = lines[provLineIdx]!.length - lines[provLineIdx]!.trimStart().length
  let currentId: string | null = null
  let entryIndent = -1
  let inModels = false

  for (let idx = provLineIdx + 1; idx < lines.length; idx++) {
    const raw = lines[idx]!
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = raw.length - raw.trimStart().length
    if (indent <= baseIndent) break

    if (entryIndent < 0 || indent === entryIndent) {
      const m = /^([^:]+):\s*$/.exec(trimmed)
      if (m?.[1]) {
        entryIndent = indent
        currentId = unquote(m[1])
        out[currentId] = { models: [] }
        inModels = false
      }
      continue
    }

    if (!currentId) continue
    const cur = out[currentId]!

    if (inModels && trimmed.startsWith('-')) {
      const itemText = trimmed.slice(1).trim()
      const idMatch = /\bid\s*:\s*([^\s,}]+)/.exec(itemText)
      const val = idMatch?.[1] ? unquote(idMatch[1]) : unquote(itemText)
      if (val && !val.includes(':')) {
        ;(cur.models as string[]).push(val)
      }
      continue
    }

    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed)
    if (kv?.[1]) {
      const key = kv[1]
      const val = (kv[2] ?? '').trim()
      if (key === 'models') {
        inModels = val === ''
        if (val.startsWith('[')) {
          const parsed = parseFlowYaml(val)
          if (Array.isArray(parsed)) cur.models = extractModelIds(parsed)
        }
      } else {
        inModels = false
        cur[key] = unquote(val)
      }
    }
  }

  return out
}

function readProvidersFromSettings(settingsFile: string): Record<string, Record<string, unknown>> {
  let text: string
  try {
    text = fs.readFileSync(settingsFile, 'utf8')
  } catch {
    return {}
  }

  const piIdx = text.indexOf('llm-pi-ai:')
  const section = piIdx >= 0 ? text.slice(piIdx) : text
  const provIdx = section.indexOf('providers:')
  if (provIdx < 0) return {}

  const afterProv = section.slice(provIdx + 'providers:'.length)
  const trimmedAfter = afterProv.trimStart()
  if (trimmedAfter.startsWith('{')) {
    const braceBlock = extractBalancedBraces(trimmedAfter)
    if (braceBlock) {
      const parsed = parseFlowYaml(braceBlock)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, Record<string, unknown>>
      }
    }
  }

  return parseBlockProviders(section)
}

function readCredentialsMap(credentialsFile: string): Record<string, string> {
  const refs: Record<string, string> = {}
  let text: string
  try {
    text = fs.readFileSync(credentialsFile, 'utf8')
  } catch {
    return refs
  }

  let inRefs = false
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (trimmed === 'refs:') {
      inRefs = true
      continue
    }
    // Exit refs block if a new top-level key begins
    if (inRefs && rawLine.length > 0 && !/^\s/.test(rawLine)) {
      inRefs = false
    }
    const colonIdx = trimmed.indexOf(':')
    if (colonIdx <= 0) continue
    const key = trimmed.slice(0, colonIdx).trim()
    const val = unquote(trimmed.slice(colonIdx + 1))
    if ((inRefs || /^[A-Z0-9_]+$/.test(key)) && key && val) {
      refs[key] = val
    }
  }

  return refs
}

function resolveSecret(apiKeyEnv: string, creds: Record<string, string>): string {
  if (!apiKeyEnv) return ''
  const envVal = process.env[apiKeyEnv]
  if (typeof envVal === 'string' && envVal.trim()) return envVal.trim()
  return creds[apiKeyEnv] ?? ''
}

function collectRawProviders(paths: TavernPaths): RawProviderEntry[] {
  const rawMap = readProvidersFromSettings(paths.settingsFile)
  const entries: RawProviderEntry[] = []
  const seen = new Set<string>()

  const push = (entry: RawProviderEntry) => {
    if (!entry.id || seen.has(entry.id)) return
    seen.add(entry.id)
    entries.push(entry)
  }

  for (const [id, cfg] of Object.entries(rawMap)) {
    if (!cfg || typeof cfg !== 'object') continue
    const baseUrl = String(cfg.baseURL ?? cfg.baseUrl ?? DEFAULT_BASE_URLS[id] ?? '').trim()
    const apiKeyEnv = String(cfg.apiKeyEnv ?? '').trim()
    const parsedModels = extractModelIds(cfg.models)
    const models = parsedModels.length > 0 ? parsedModels : (DEFAULT_MODELS[id] ?? [])
    const name = String(cfg.displayName ?? cfg.name ?? id).trim() || id
    push({ id, name, baseUrl, apiKeyEnv, models })
  }

  // Built-in DeepSeek official fallback provider
  push({
    id: 'deepseek',
    name: 'DeepSeek 官方',
    baseUrl: DEFAULT_BASE_URLS.deepseek!,
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    models: DEFAULT_MODELS.deepseek!,
  })

  return entries
}

/**
 * List configured DSH LLM providers safely for the client UI.
 * NEVER returns raw API keys — only `hasKey: boolean`.
 */
export function listDshProviders(paths: TavernPaths): DshProviderInfo[] {
  const creds = readCredentialsMap(paths.credentialsFile)
  return collectRawProviders(paths).map((entry) => ({
    id: entry.id,
    name: entry.name,
    baseUrl: entry.baseUrl,
    models: entry.models,
    hasKey: resolveSecret(entry.apiKeyEnv, creds).length > 0,
  }))
}

/**
 * Host-only secret resolution for a specific DSH provider ID.
 * NEVER serialize the returned object into an HTTP response!
 */
export function resolveProviderCredentials(
  paths: TavernPaths,
  providerId: string,
): ResolvedProviderCredentials | null {
  const creds = readCredentialsMap(paths.credentialsFile)
  const providers = collectRawProviders(paths)
  const target = providerId
    ? providers.find((p) => p.id === providerId)
    : providers.find((p) => resolveSecret(p.apiKeyEnv, creds).length > 0) ?? providers[0]

  if (!target) return null
  const apiKey = resolveSecret(target.apiKeyEnv, creds)
  return {
    id: target.id,
    name: target.name,
    baseUrl: target.baseUrl,
    apiKey,
    defaultModel: target.models[0] ?? 'deepseek-chat',
  }
}
