/**
 * Unified Worldbook (Lorebook) v2 Engine.
 *
 * Handles:
 *  - Normalization of ST character_book (map or array entries), legacy tavern-v2 groups, and v3 Worldbook objects
 *  - Entry selection: constant entries + keys ∪ keywords union matching + selective secondaryKeys + order sorting
 *  - Single, unambiguous trigger mode ('keyword' | 'full')
 */

import type { Worldbook, WorldbookEntry, WorldbookTriggerMode } from './types'

function toStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v ?? '').trim()).filter(Boolean)
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
  }
  return []
}

function dedupeCaseInsensitive(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const low = item.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    out.push(item)
  }
  return out
}

export function normalizeWorldbookEntry(raw: Record<string, unknown>, idx: number): WorldbookEntry {
  const keys = dedupeCaseInsensitive([
    ...toStringList(raw.keys),
    ...toStringList(raw.key),
    ...toStringList(raw.keywords),
  ])
  const secondaryKeys = dedupeCaseInsensitive([
    ...toStringList(raw.secondaryKeys),
    ...toStringList(raw.secondary_keys),
    ...toStringList(raw.keysecondary),
  ])

  const disabled = raw.disable === true || raw.disabled === true || raw.enabled === false
  const constant = raw.constant === true
  const rawOrder = raw.insertion_order ?? raw.order ?? raw.priority ?? idx
  const order = Number.isFinite(Number(rawOrder)) ? Number(rawOrder) : idx
  const name = String(raw.comment || raw.name || raw.title || keys[0] || `条目 ${idx + 1}`).trim()
  const content = String(raw.content ?? raw.text ?? '')
  const posRaw = String(raw.position ?? '').toLowerCase()
  const position: 'before' | 'after' = posRaw.includes('before') || posRaw === '0' ? 'before' : 'after'

  return {
    id: String(raw.id ?? raw.uid ?? `wb-e-${idx + 1}`),
    name,
    keys,
    secondaryKeys: secondaryKeys.length > 0 ? secondaryKeys : undefined,
    content,
    enabled: !disabled,
    constant,
    selective: raw.selective === true,
    order,
    position,
    comment: typeof raw.comment === 'string' ? raw.comment : undefined,
  }
}

/**
 * Normalize ST Worldbook JSON (character_book, ST lorebook export, or tavern v2 worldbook.json)
 * into one or more clean v3 Worldbooks.
 */
export function importWorldbookJson(
  raw: unknown,
  opts: { fallbackName?: string; source?: 'global' | 'embedded'; sourceCardId?: string; idPrefix?: string } = {},
): Worldbook[] {
  const source = opts.source ?? 'global'
  const idPrefix = opts.idPrefix ?? `wb-${Date.now().toString(36)}`
  const now = Date.now()

  const makeBook = (
    name: string,
    rawEntries: unknown,
    enabled = true,
    triggerMode: WorldbookTriggerMode = 'keyword',
    idx = 0,
  ): Worldbook | null => {
    const arr = Array.isArray(rawEntries)
      ? rawEntries
      : rawEntries && typeof rawEntries === 'object'
        ? Object.values(rawEntries as Record<string, unknown>)
        : []
    const entries = arr
      .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
      .map((e, i) => normalizeWorldbookEntry(e, i))
      .filter((e) => e.content.trim().length > 0 || e.keys.length > 0)

    if (entries.length === 0) return null
    return {
      id: `${idPrefix}-${idx}`,
      name: name.trim() || opts.fallbackName || '未命名世界书',
      enabled,
      triggerMode,
      source,
      sourceCardId: opts.sourceCardId,
      entries,
      updatedAt: now,
    }
  }

  // Case 1: Array of groups OR flat array of entries
  if (Array.isArray(raw)) {
    const looksLikeGroups = raw.some((item) => item && typeof item === 'object' && 'entries' in item)
    if (looksLikeGroups) {
      const books: Worldbook[] = []
      raw.forEach((item, idx) => {
        if (!item || typeof item !== 'object') return
        const rec = item as Record<string, unknown>
        const book = makeBook(
          String(rec.name || rec.title || opts.fallbackName || `世界书 ${idx + 1}`),
          rec.entries,
          rec.enabled !== false,
          rec.injectMode === 'full' || rec.triggerMode === 'full' ? 'full' : 'keyword',
          idx,
        )
        if (book) books.push(book)
      })
      return books
    }
    const single = makeBook(opts.fallbackName || '导入世界书', raw, true, 'keyword', 0)
    return single ? [single] : []
  }

  // Case 2: Object with { groups: [...] } (tavern v2 format)
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (Array.isArray(obj.groups)) {
      const topMode: WorldbookTriggerMode =
        obj.injectMode === 'full' || obj.triggerMode === 'full' ? 'full' : 'keyword'
      const books: Worldbook[] = []
      obj.groups.forEach((g, idx) => {
        if (!g || typeof g !== 'object') return
        const rec = g as Record<string, unknown>
        const book = makeBook(
          String(rec.name || rec.title || opts.fallbackName || `世界书 ${idx + 1}`),
          rec.entries,
          rec.enabled !== false,
          rec.triggerMode === 'full' ? 'full' : topMode,
          idx,
        )
        if (book) books.push(book)
      })
      return books
    }

    // Case 3: Single ST lorebook / character_book { name?, entries: { "0": {...} } | [...] }
    if (obj.entries) {
      const book = makeBook(
        String(obj.name || obj.title || opts.fallbackName || '导入世界书'),
        obj.entries,
        obj.enabled !== false,
        obj.triggerMode === 'full' || obj.injectMode === 'full' ? 'full' : 'keyword',
        0,
      )
      return book ? [book] : []
    }
  }

  return []
}

export interface WorldbookSelectionResult {
  beforeEntries: WorldbookEntry[]
  afterEntries: WorldbookEntry[]
  matchedNames: string[]
}

/**
 * Select active entries across a list of worldbooks given recent conversation text.
 * `overrideMode`: 'inherit' respects each book's `triggerMode`; 'full' / 'keyword' overrides all.
 */
export function selectWorldbookEntries(
  books: Worldbook[],
  recentText: string,
  overrideMode: 'inherit' | WorldbookTriggerMode = 'inherit',
  maxChars = 48000,
): WorldbookSelectionResult {
  const haystack = String(recentText || '').toLowerCase()
  const matched: WorldbookEntry[] = []

  for (const book of books) {
    if (!book || !book.enabled) continue
    const effectiveMode: WorldbookTriggerMode =
      overrideMode === 'inherit' ? book.triggerMode : overrideMode

    for (const entry of book.entries) {
      if (!entry.enabled) continue
      if (!entry.content.trim()) continue

      // Skip hidden [initvar] schema-only entries from raw prompt dump
      if (/^\[initvar\]/i.test(entry.name.trim())) continue

      let hit = false
      if (effectiveMode === 'full' || entry.constant) {
        hit = true
      } else if (entry.keys.length > 0 && haystack.length > 0) {
        const primaryHit = entry.keys.some((kw) => kw && haystack.includes(kw.toLowerCase()))
        if (primaryHit) {
          if (entry.selective && entry.secondaryKeys && entry.secondaryKeys.length > 0) {
            hit = entry.secondaryKeys.some((kw) => kw && haystack.includes(kw.toLowerCase()))
          } else {
            hit = true
          }
        }
      }

      if (hit) matched.push(entry)
    }
  }

  // Sort by order ascending (stable)
  matched.sort((a, b) => a.order - b.order)

  const beforeEntries: WorldbookEntry[] = []
  const afterEntries: WorldbookEntry[] = []
  const matchedNames: string[] = []
  let usedChars = 0

  for (const entry of matched) {
    if (usedChars + entry.content.length > maxChars && matchedNames.length > 0) {
      break
    }
    usedChars += entry.content.length
    matchedNames.push(entry.name)
    if (entry.position === 'before') {
      beforeEntries.push(entry)
    } else {
      afterEntries.push(entry)
    }
  }

  return { beforeEntries, afterEntries, matchedNames }
}

/**
 * Export a v3 Worldbook back to SillyTavern-compatible JSON format.
 */
export function exportWorldbookAsSt(book: Worldbook): Record<string, unknown> {
  const entries: Record<string, unknown> = {}
  book.entries.forEach((e, idx) => {
    entries[String(idx)] = {
      uid: idx,
      key: e.keys,
      keysecondary: e.secondaryKeys ?? [],
      comment: e.name,
      content: e.content,
      constant: e.constant,
      selective: e.selective ?? false,
      order: e.order,
      position: e.position === 'before' ? 0 : 1,
      disable: !e.enabled,
    }
  })
  return {
    name: book.name,
    entries,
  }
}
