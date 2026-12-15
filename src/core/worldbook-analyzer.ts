/**
 * Layer 1 — Pure Worldbook Conflict & Trigger Heatmap Analyzer.
 *
 * Zero Node / DOM dependencies. Analyzes a Worldbook (single or multi-book) for:
 *  - Exact duplicate keywords shared across enabled entries
 *  - Dead entries (enabled, non-constant, zero keys — unreachable in keyword mode)
 *  - Overly broad single-character keywords prone to accidental triggers
 *  - Constant-entry quota pressure against `maxEntries`
 *  - Live trigger heatmap classification (constant / keyword / full / evicted / missed / disabled)
 */

import type { Worldbook, WorldbookEntry, WorldbookTraceStatus } from './types'
import { estimateTokens } from './prompt-builder'
import { traceWorldbookSelection } from './inspector'

export interface WorldbookKeywordConflict {
  keyword: string
  entries: Array<{ id: string; name: string }>
}

export interface WorldbookRiskItem {
  kind: 'duplicate-key' | 'dead-entry' | 'broad-key' | 'constant-quota'
  severity: 'warn' | 'info'
  message: string
  entryIds: string[]
}

export interface WorldbookHeatmapCell {
  entryId: string
  entryName: string
  order: number
  position: 'before' | 'after'
  enabled: boolean
  constant: boolean
  keysCount: number
  chars: number
  charSharePct: number
  status: WorldbookTraceStatus
  matchedKeys: string[]
  hasConflict: boolean
  isDead: boolean
}

export interface WorldbookAnalysisReport {
  totalEntries: number
  enabledEntries: number
  constantEntries: number
  keywordEntries: number
  deadEntries: number
  totalChars: number
  estimatedTokens: number
  maxEntries: number
  constantQuotaPct: number
  conflicts: WorldbookKeywordConflict[]
  risks: WorldbookRiskItem[]
  cells: WorldbookHeatmapCell[]
  triggeredCount: number
  evictedCount: number
}

const INITVAR_NAME_RE = /^\[initvar\]/i

export function analyzeWorldbookHealth(
  book: Worldbook,
  options: { maxEntries?: number; testText?: string } = {},
): WorldbookAnalysisReport {
  const maxEntries =
    typeof options.maxEntries === 'number' && Number.isFinite(options.maxEntries) && options.maxEntries > 0
      ? Math.round(options.maxEntries)
      : 12
  const testText = typeof options.testText === 'string' ? options.testText : ''

  const entries = Array.isArray(book.entries) ? book.entries : []
  const enabledList = entries.filter((e) => e.enabled && !INITVAR_NAME_RE.test(e.name.trim()))
  const constantList = enabledList.filter((e) => e.constant)
  const keywordList = enabledList.filter((e) => !e.constant)

  // 1. Keyword conflict map & dead/broad checks
  const keyOwners = new Map<string, { display: string; entries: Array<{ id: string; name: string }> }>()
  const deadIds = new Set<string>()
  const broadEntryIds = new Set<string>()
  const broadKeysSeen = new Set<string>()

  for (const entry of enabledList) {
    const cleanKeys = (entry.keys || []).map((k) => k.trim()).filter(Boolean)
    if (!entry.constant && cleanKeys.length === 0) {
      deadIds.add(entry.id)
    }
    const seenInEntry = new Set<string>()
    for (const rawKey of cleanKeys) {
      const norm = rawKey.toLowerCase()
      if (seenInEntry.has(norm)) continue
      seenInEntry.add(norm)
      const existing = keyOwners.get(norm)
      if (existing) {
        existing.entries.push({ id: entry.id, name: entry.name || entry.id })
      } else {
        keyOwners.set(norm, { display: rawKey, entries: [{ id: entry.id, name: entry.name || entry.id }] })
      }
      if (rawKey.length === 1 && !broadKeysSeen.has(norm)) {
        broadKeysSeen.add(norm)
        broadEntryIds.add(entry.id)
      }
    }
  }

  const conflicts: WorldbookKeywordConflict[] = []
  const conflictedEntryIds = new Set<string>()
  for (const owner of keyOwners.values()) {
    if (owner.entries.length >= 2) {
      conflicts.push({ keyword: owner.display, entries: owner.entries })
      for (const e of owner.entries) conflictedEntryIds.add(e.id)
    }
  }

  const risks: WorldbookRiskItem[] = []
  if (constantList.length > maxEntries) {
    risks.push({
      kind: 'constant-quota',
      severity: 'warn',
      message: `常驻蓝灯词条（${constantList.length} 条）超过默认单次上限（${maxEntries} 条）；插件会自动全量保留蓝灯词条并额外保底 ${Math.min(maxEntries, 6)} 条绿灯槽位，若需更多绿灯可调大世界书单次上限。`,
      entryIds: constantList.map((e) => e.id),
    })
  } else if (constantList.length >= Math.ceil(maxEntries * 0.75) && keywordList.length > 0) {
    risks.push({
      kind: 'constant-quota',
      severity: 'info',
      message: `常驻蓝灯词条已占满 ${constantList.length}/${maxEntries} 配额，剩余绿灯触发空间仅 ${maxEntries - constantList.length} 条。`,
      entryIds: constantList.map((e) => e.id),
    })
  }

  if (deadIds.size > 0 && book.triggerMode === 'keyword') {
    const deadNames = entries
      .filter((e) => deadIds.has(e.id))
      .slice(0, 4)
      .map((e) => e.name || e.id)
    risks.push({
      kind: 'dead-entry',
      severity: 'warn',
      message: `有 ${deadIds.size} 条已启用词条既非常驻又未填关键词（${deadNames.join('、')}${deadIds.size > 4 ? '…' : ''}），在关键词模式下永远不会被触发。`,
      entryIds: Array.from(deadIds),
    })
  }

  for (const conflict of conflicts.slice(0, 8)) {
    risks.push({
      kind: 'duplicate-key',
      severity: 'warn',
      message: `关键词「${conflict.keyword}」同时命中 ${conflict.entries.length} 条词条（${conflict.entries.map((e) => e.name).join(' / ')}），可能争抢注入配额。`,
      entryIds: conflict.entries.map((e) => e.id),
    })
  }

  if (broadKeysSeen.size > 0) {
    risks.push({
      kind: 'broad-key',
      severity: 'info',
      message: `存在 ${broadKeysSeen.size} 个单字关键词（${Array.from(broadKeysSeen).slice(0, 6).join('、')}），容易在无关对话中误触发。`,
      entryIds: Array.from(broadEntryIds),
    })
  }

  // 2. Live trigger trace for heatmap
  const virtualBook: Worldbook = { ...book, enabled: true }
  const trace = traceWorldbookSelection(
    [virtualBook],
    testText,
    'inherit',
    96000,
    { maxEntries, depth: 2, userOnly: false },
  )
  const traceById = new Map(trace.items.map((item) => [item.entryId, item]))

  const totalChars = enabledList.reduce((sum, e) => sum + (e.content || '').length, 0)
  const cells: WorldbookHeatmapCell[] = entries.map((entry: WorldbookEntry) => {
    const traced = traceById.get(entry.id)
    const chars = (entry.content || '').length
    return {
      entryId: entry.id,
      entryName: entry.name || '未命名词条',
      order: entry.order,
      position: entry.position === 'before' ? 'before' : 'after',
      enabled: entry.enabled,
      constant: entry.constant,
      keysCount: (entry.keys || []).filter((k) => k.trim()).length,
      chars,
      charSharePct: totalChars > 0 && entry.enabled ? Math.round((chars / totalChars) * 100) : 0,
      status: traced?.status ?? (entry.enabled ? 'missed' : 'disabled'),
      matchedKeys: traced?.matchedKeys ?? [],
      hasConflict: conflictedEntryIds.has(entry.id),
      isDead: deadIds.has(entry.id),
    }
  })

  const evictedCount = cells.filter(
    (c) => c.status === 'evicted-max' || c.status === 'evicted-chars',
  ).length

  return {
    totalEntries: entries.length,
    enabledEntries: enabledList.length,
    constantEntries: constantList.length,
    keywordEntries: keywordList.length,
    deadEntries: deadIds.size,
    totalChars,
    estimatedTokens: estimateTokens(enabledList.map((e) => e.content).join('\n')),
    maxEntries,
    constantQuotaPct: Math.min(100, Math.round((constantList.length / maxEntries) * 100)),
    conflicts,
    risks,
    cells,
    triggeredCount: trace.includedCount,
    evictedCount,
  }
}
