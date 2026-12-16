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

// ── Scan window ──────────────────────────────────────────────────────────────

/** One recent conversation message, in the order the model will see it. */
export interface ScanMessage {
  role: 'user' | 'assistant'
  text: string
}

export interface WorldbookScanOptions {
  /** Only scan the last N messages (0 = everything). ST's `scan depth`, but safer defaults. */
  depth?: number
  /** Never let historical AI prose trigger entries (user input only). */
  userOnly?: boolean
  /** Per-message character cap for assistant text (0 = unlimited). Head+tail are kept. */
  assistantChars?: number
  /** Hard cap on injected entries per request (0 = unlimited). */
  maxEntries?: number
}

const DEFAULT_SCAN_DEPTH = 2
const DEFAULT_ASSISTANT_CHARS = 400
const DEFAULT_MAX_ENTRIES = 12

/** Inline chain-of-thought / hidden-scratchpad blocks that must never trigger lore or leak back to AI. */
const HIDDEN_BLOCK_RE =
  /<(think_nya~?|report_nya~?|think|thinking|thought|cot|analysis|reasoning|scratchpad|inner|VariableThink|draft_notes|思考|内心独白)(?=[\s/>])[^>]*>[\s\S]*?<\/\1>/gi

/** Prefill-opened thinking prefix (no opening `<think>`, ends with `</think>` / `</thinking>`). */
const ORPHAN_PREFILL_THINK_RE = /^(?![\s\S]*?<think(?:ing)?(?=[\s/>]))[\s\S]*?<\/think(?:ing)?>/i

/**
 * ST SPreset / CatGodML / Clewd internal control markers that are meant to be
 * consumed by ST extensions and must NEVER leak raw into plain-text prompts or lore scans.
 *
 * Matches:
 *  - `<<<|catgodml|...>>>` (including directives containing `|` or `<tag>` inside)
 *  - `<|sep|>`, `<|merge|>`, `<|no-trans|>` and similar `<|...|>` short control tokens
 *  - `<run_tool_replacement>`
 *  - `<regex order=N>"/...":"..."</regex>` Clewd/SPreset prompt-level regex directives
 */
const PRESET_CONTROL_MARKUP_RE =
  /<<<\|[\s\S]*?>>>|<\|[^|>\n]{1,40}\|>|<run_tool_replacement>|<regex(?:\s+[^>]*)?>[\s\S]*?<\/regex>/gi

export interface ClewdRegexRule {
  order: number
  findRegex: string
  replaceString: string
}

const CLEWD_REGEX_TAG_RE = /<regex(?:\s+order\s*=\s*(\d+))?[^>]*>([\s\S]*?)<\/regex>/gi

/**
 * Parse a single Clewd `"pattern":"replacement"` pair without choking on raw regex
 * escape sequences like `\s`, `\S`, `\[`, `\|`, `\/` that are invalid in strict JSON.
 */
function parseClewdPair(inner: string): { findRegex: string; replaceString: string } | null {
  const s = inner.trim()
  if (!s.startsWith('"')) return null

  // 1. Read pattern string (preserve regex escapes like \s, \[, \|, \n, \/; only unescape \")
  let i = 1
  let pattern = ''
  let closedPattern = false
  while (i < s.length) {
    const ch = s[i]!
    if (ch === '\\' && i + 1 < s.length) {
      const next = s[i + 1]!
      pattern += next === '"' ? '"' : `\\${next}`
      i += 2
      continue
    }
    if (ch === '"') {
      closedPattern = true
      i++
      break
    }
    pattern += ch
    i++
  }
  if (!closedPattern || !pattern) return null

  // 2. Expect `:` separator followed by opening `"`
  while (i < s.length && /\s/.test(s[i]!)) i++
  if (s[i] !== ':') return null
  i++
  while (i < s.length && /\s/.test(s[i]!)) i++
  if (s[i] !== '"') return null
  i++

  // 3. Read replacement string (decode standard \n, \r, \t, \", \\ escapes)
  let replacement = ''
  let closedRepl = false
  while (i < s.length) {
    const ch = s[i]!
    if (ch === '\\' && i + 1 < s.length) {
      const next = s[i + 1]!
      if (next === 'n') replacement += '\n'
      else if (next === 'r') replacement += '\r'
      else if (next === 't') replacement += '\t'
      else if (next === '"') replacement += '"'
      else if (next === '\\') replacement += '\\'
      else replacement += `\\${next}`
      i += 2
      continue
    }
    if (ch === '"') {
      closedRepl = true
      i++
      break
    }
    replacement += ch
    i++
  }
  if (!closedRepl) return null
  return { findRegex: pattern, replaceString: replacement }
}

/**
 * Parse Clewd / SPreset `<regex order=3>"/find/flags":"replace"</regex>` directives embedded
 * inside prompt modules (e.g. Kemini Aether's `➡️clewd正则`).
 */
export function extractClewdRegexRules(text: string): ClewdRegexRule[] {
  const s = String(text || '')
  if (!s.includes('<regex')) return []
  const rules: ClewdRegexRule[] = []
  CLEWD_REGEX_TAG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CLEWD_REGEX_TAG_RE.exec(s)) !== null) {
    const order = m[1] ? Number(m[1]) : 0
    const inner = (m[2] ?? '').trim()
    const pair = parseClewdPair(inner)
    if (pair) {
      rules.push({
        order: Number.isFinite(order) ? order : 0,
        findRegex: pair.findRegex,
        replaceString: pair.replaceString,
      })
    }
  }
  return rules
}

/** Quick detector for SPreset / Meowssiah control syntax before stripping. */
export function hasSpresetControlMarkup(text: string): boolean {
  const s = String(text || '')
  return s.includes('<run_tool_replacement>') || s.includes('<<<|catgodml|')
}

/**
 * Strip inert ST SPreset / CatGodML / Clewd control tags from prompt text while preserving
 * all real narrative / rule prose and clean paragraph breaks.
 */
export function stripPresetControlMarkup(text: string, opts: { preserveSeparator?: string } = {}): string {
  const sep = opts.preserveSeparator
  const cleaned = String(text || '').replace(PRESET_CONTROL_MARKUP_RE, (match) =>
    sep && match === sep ? match : '',
  )
  return cleaned
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Strip hidden reasoning and ST markup from a message before keyword matching or history replay.
 * Also handles prefill-opened `...思考...</think>` prefixes and trailing `<!--</think>-->` markers.
 */
export function stripScanNoise(text: string): string {
  return String(text || '')
    .replace(HIDDEN_BLOCK_RE, ' ')
    .replace(ORPHAN_PREFILL_THINK_RE, ' ')
    .replace(/<!--\s*<\/think>\s*-->/gi, ' ')
    .replace(PRESET_CONTROL_MARKUP_RE, ' ')
    .replace(/\u0000/g, ' ')
}

/** Keep the opening and closing slice of a long assistant message. */
function clipAssistantText(text: string, limit: number): string {
  if (limit <= 0) return text
  if (text.length <= limit) return text
  const head = Math.ceil(limit * 0.65)
  const tail = limit - head
  return `${text.slice(0, head)}\n…\n${text.slice(text.length - tail)}`
}

/**
 * Build the keyword haystack from a role-aware recent-message window.
 *
 * This is the fix for "turn 1 works, turn 2 gets refused": scanning the previous
 * assistant message in full (often 5k–7k chars) re-triggered most of the lorebook and
 * grew the system prompt by thousands of characters between turns. Now the assistant
 * contribution is a short head+tail excerpt and hidden `think` blocks are excluded.
 */
export function buildWorldbookHaystack(
  messages: ScanMessage[],
  options: WorldbookScanOptions = {},
): string {
  const depth = Number.isFinite(options.depth) ? Math.max(0, Math.round(options.depth as number)) : DEFAULT_SCAN_DEPTH
  const userOnly = options.userOnly === true
  const assistantChars = Number.isFinite(options.assistantChars)
    ? Math.max(0, Math.round(options.assistantChars as number))
    : DEFAULT_ASSISTANT_CHARS

  const window = depth > 0 ? messages.slice(-depth) : messages.slice()
  const parts: string[] = []
  for (const msg of window) {
    if (!msg || !msg.text) continue
    if (msg.role === 'assistant' && userOnly) continue
    const clean = stripScanNoise(msg.text)
    parts.push(msg.role === 'assistant' ? clipAssistantText(clean, assistantChars) : clean)
  }
  return parts.join('\n\n')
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
  options: WorldbookScanOptions = {},
): WorldbookSelectionResult {
  const haystack = stripScanNoise(String(recentText || '')).toLowerCase()
  const maxEntries = Number.isFinite(options.maxEntries)
    ? Math.max(0, Math.round(options.maxEntries as number))
    : DEFAULT_MAX_ENTRIES
  interface TaggedEntry {
    entry: WorldbookEntry
    isEmbedded: boolean
  }
  const embeddedConstant: TaggedEntry[] = []
  const regularConstant: TaggedEntry[] = []
  const keywordMatched: TaggedEntry[] = []

  for (const book of books) {
    if (!book || !book.enabled) continue
    const isEmbedded = book.source === 'embedded'
    const effectiveMode: WorldbookTriggerMode =
      overrideMode === 'inherit' ? book.triggerMode : overrideMode

    for (const entry of book.entries) {
      if (!entry.enabled) continue
      if (!entry.content.trim()) continue

      // Skip hidden [initvar] schema-only entries from raw prompt dump
      if (/^\[initvar\]/i.test(entry.name.trim())) continue

      if (isEmbedded && entry.constant) {
        embeddedConstant.push({ entry, isEmbedded })
      } else if (effectiveMode === 'full' || entry.constant) {
        regularConstant.push({ entry, isEmbedded })
      } else if (entry.keys.length > 0 && haystack.length > 0) {
        const primaryHit = entry.keys.some((kw) => kw && haystack.includes(kw.toLowerCase()))
        if (primaryHit) {
          if (entry.selective && entry.secondaryKeys && entry.secondaryKeys.length > 0) {
            if (entry.secondaryKeys.some((kw) => kw && haystack.includes(kw.toLowerCase()))) {
              keywordMatched.push({ entry, isEmbedded })
            }
          } else {
            keywordMatched.push({ entry, isEmbedded })
          }
        }
      }
    }
  }

  // Sort each group by order ascending (stable); prefer embedded keyword hits when capping
  embeddedConstant.sort((a, b) => a.entry.order - b.entry.order)
  regularConstant.sort((a, b) => a.entry.order - b.entry.order)
  keywordMatched.sort(
    (a, b) => Number(b.isEmbedded) - Number(a.isEmbedded) || a.entry.order - b.entry.order,
  )

  // Preserve ALL embedded card constant (blue-light) entries (complex ST cards carry 15-30 core
  // format/video/CG/ERA rules), while still capping global/full-mode worldbooks by `maxEntries`
  // so huge 50-100+ entry global full-mode books never flood a single turn with 60k+ tokens.
  let capped: TaggedEntry[]
  if (maxEntries > 0) {
    const keptEmbeddedConst = embeddedConstant
    const keptRegularConst = regularConstant.slice(0, maxEntries)
    const remainingSlots =
      keptEmbeddedConst.length >= maxEntries
        ? Math.min(maxEntries, 6)
        : Math.max(0, maxEntries - keptEmbeddedConst.length - keptRegularConst.length)
    const keptKeyword = remainingSlots > 0 ? keywordMatched.slice(0, remainingSlots) : []
    capped = [...keptEmbeddedConst, ...keptRegularConst, ...keptKeyword]
  } else {
    capped = [...embeddedConstant, ...regularConstant, ...keywordMatched]
  }

  // Allocate `maxChars` budget to embedded card worldbook entries FIRST so unrelated global
  // full-mode worldbooks (which often have lower order numbers 0..27) can NEVER crowd out the
  // active character card's own format/video/CG/ERA entries (often order 2000..9999).
  const budgetQueue = [
    ...capped.filter((t) => t.isEmbedded).sort((a, b) => a.entry.order - b.entry.order),
    ...capped.filter((t) => !t.isEmbedded).sort((a, b) => a.entry.order - b.entry.order),
  ]

  const admitted: WorldbookEntry[] = []
  let usedChars = 0
  for (const { entry } of budgetQueue) {
    if (usedChars + entry.content.length > maxChars && admitted.length > 0) {
      continue
    }
    usedChars += entry.content.length
    admitted.push(entry)
  }

  // Restore natural order sorting across all admitted entries for prompt assembly
  admitted.sort((a, b) => a.order - b.order)

  const beforeEntries: WorldbookEntry[] = []
  const afterEntries: WorldbookEntry[] = []
  const matchedNames: string[] = []
  for (const entry of admitted) {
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
