/**
 * Layer 1 — Pure Inspector & Diagnostics Engine (zero Node FS / zero DOM).
 *
 * Powers the v3.4.0 Request, Worldbook, EJS & Regex Debugging Lab:
 *  - `summarizeRewriteRequest`: compacts live rewritten LLM requests into bounded traces
 *  - `traceWorldbookSelection`: explains why every lore entry was kept, evicted, or missed
 *  - `traceRegexRules`: step-by-step regex hit/skip/diff/artifact tracer
 */

import type {
  RegexRule,
  RegexTraceStep,
  RequestTraceEntry,
  RequestTraceMessage,
  Worldbook,
  WorldbookEntry,
  WorldbookTraceItem,
  WorldbookTraceReport,
  WorldbookTriggerMode,
} from './types'
import { evaluateEjsTemplate, type EjsEvalContext } from './ejs-template'
import {
  applyRegexRules,
  compileRegexPattern,
  type RegexApplyOptions,
  type RenderedRegexArtifact,
} from './regex-engine'
import {
  extractMessageText,
  isPlainRecord,
  toBlocks,
  type RewriteMessageLike,
} from './rewrite/types'
import { stripScanNoise, type WorldbookScanOptions } from './worldbook'

const MAX_TRACE_CONTENT_CHARS = 12_000
const MAX_PREVIEW_CHARS = 240

function estimateTokensRough(text: string): number {
  if (!text) return 0
  // CJK ~1.5 chars/token, Latin ~4 chars/token; blended heuristic matching prompt-builder
  let cjk = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff) cjk++
  }
  const other = text.length - cjk
  return Math.max(1, Math.ceil(cjk * 0.72 + other * 0.28))
}

function clipText(raw: string, max: number): string {
  const s = String(raw || '')
  if (s.length <= max) return s
  return `${s.slice(0, max)}\n…（已截断，原始共 ${s.length} 字）`
}

function formatMessageForTrace(msg: RewriteMessageLike, index: number): RequestTraceMessage {
  const role = typeof msg.role === 'string' ? msg.role : 'unknown'
  const blocks = toBlocks(msg.content)
  const blockTypes: string[] = []
  const toolCalls: string[] = []
  let content = ''

  if (typeof msg.content === 'string') {
    blockTypes.push('text')
    content = msg.content
  } else if (blocks) {
    const parts: string[] = []
    for (const b of blocks) {
      const t = typeof b.type === 'string' ? b.type : 'unknown'
      if (!blockTypes.includes(t)) blockTypes.push(t)
      if (t === 'text' && typeof b.text === 'string') {
        parts.push(b.text)
      } else if (t === 'tool-call') {
        const name = typeof b.name === 'string' ? b.name : 'tool'
        toolCalls.push(name)
        const args = typeof b.arguments === 'string' ? b.arguments : ''
        parts.push(`[tool-call ${name}] ${args}`)
      } else if (t === 'image') {
        parts.push('[image]')
      } else if (t === 'reasoning') {
        parts.push(`[reasoning ${typeof b.text === 'string' ? b.text.length : 0} chars]`)
      }
    }
    content = parts.join('\n')
  } else {
    content = extractMessageText(msg)
  }

  const chars = content.length
  const singleLine = content.replace(/\s+/g, ' ').trim()
  return {
    index,
    role,
    chars,
    estimatedTokens: estimateTokensRough(content),
    blockTypes,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(typeof msg.toolCallId === 'string' && msg.toolCallId ? { toolCallId: msg.toolCallId } : {}),
    preview: singleLine.length > MAX_PREVIEW_CHARS ? `${singleLine.slice(0, MAX_PREVIEW_CHARS)}…` : singleLine,
    content: clipText(content, MAX_TRACE_CONTENT_CHARS),
  }
}

export interface SummarizeRequestTraceInput {
  id: string
  timestamp?: number
  sessionId: string
  provider: string
  model: string
  mode: string
  rewriteActive: boolean
  suppressedReasoning: boolean
  clampedMaxTokens?: number
  originalMessageCount: number
  droppedContextCount: number
  strippedBlocks: number
  appliedPromptRuleIds: string[]
  tools?: unknown[]
  messages: RewriteMessageLike[]
}

/**
 * Compact an outgoing LLM request into an inspection trace entry safe for an in-memory ring buffer.
 */
export function summarizeRewriteRequest(input: SummarizeRequestTraceInput): RequestTraceEntry {
  const tracedMessages = input.messages.map((m, idx) => formatMessageForTrace(m, idx))
  let totalChars = 0
  let estimatedTokens = 0
  for (const m of tracedMessages) {
    totalChars += m.chars
    estimatedTokens += m.estimatedTokens
  }
  const toolNames: string[] = []
  if (Array.isArray(input.tools)) {
    for (const t of input.tools) {
      if (isPlainRecord(t) && typeof t.name === 'string' && t.name) {
        toolNames.push(t.name)
      }
    }
  }
  return {
    id: input.id,
    timestamp: input.timestamp ?? Date.now(),
    sessionId: input.sessionId,
    provider: input.provider,
    model: input.model,
    mode: input.mode,
    rewriteActive: input.rewriteActive,
    suppressedReasoning: input.suppressedReasoning,
    ...(typeof input.clampedMaxTokens === 'number' ? { clampedMaxTokens: input.clampedMaxTokens } : {}),
    originalMessageCount: input.originalMessageCount,
    finalMessageCount: tracedMessages.length,
    droppedContextCount: input.droppedContextCount,
    strippedBlocks: input.strippedBlocks,
    appliedPromptRuleIds: input.appliedPromptRuleIds,
    toolNames,
    totalChars,
    estimatedTokens,
    messages: tracedMessages,
  }
}

/**
 * Trace every worldbook entry's fate (constant, keyword, full, evicted-max, evicted-chars, missed,
 * disabled, skipped-initvar) plus EJS evaluation impact, mirroring `selectWorldbookEntries()`.
 */
export function traceWorldbookSelection(
  books: Worldbook[],
  recentText: string,
  overrideMode: 'inherit' | WorldbookTriggerMode = 'inherit',
  maxChars = 48_000,
  options: WorldbookScanOptions = {},
  ejsCtx?: EjsEvalContext,
): WorldbookTraceReport {
  const haystackRaw = stripScanNoise(String(recentText || ''))
  const haystack = haystackRaw.toLowerCase()
  const maxEntries = Number.isFinite(options.maxEntries)
    ? Math.max(0, Math.round(options.maxEntries as number))
    : 12
  const scanDepth = Number.isFinite(options.depth) ? Math.max(0, Math.round(options.depth as number)) : 2
  const userOnly = options.userOnly === true

  interface Candidate {
    book: Worldbook
    entry: WorldbookEntry
    kind: 'constant' | 'full' | 'keyword'
    matchedKeys: string[]
  }

  const embeddedConstantCandidates: Candidate[] = []
  const regularConstantCandidates: Candidate[] = []
  const keywordCandidates: Candidate[] = []
  const staticItems: WorldbookTraceItem[] = []
  let totalEntries = 0

  const makeItem = (
    book: Worldbook,
    entry: WorldbookEntry,
    status: WorldbookTraceItem['status'],
    matchedKeys: string[],
  ): WorldbookTraceItem => {
    const rawContent = entry.content || ''
    const hasEjs = /<%[\s\S]*?%>/.test(rawContent)
    const rendered = hasEjs && ejsCtx ? evaluateEjsTemplate(rawContent, ejsCtx) : rawContent
    const ejsChanged = hasEjs && rendered !== rawContent
    const singleLine = rendered.replace(/\s+/g, ' ').trim()
    return {
      bookId: book.id,
      bookName: book.name,
      entryId: entry.id,
      entryName: entry.name,
      order: entry.order,
      position: entry.position === 'before' ? 'before' : 'after',
      constant: entry.constant,
      status,
      matchedKeys,
      chars: rendered.length,
      hasEjs,
      ejsChanged,
      preview: singleLine.length > 160 ? `${singleLine.slice(0, 160)}…` : singleLine,
    }
  }

  for (const book of books) {
    if (!book) continue
    const effectiveMode: WorldbookTriggerMode =
      overrideMode === 'inherit' ? book.triggerMode : overrideMode

    for (const entry of book.entries) {
      totalEntries++
      if (!book.enabled || !entry.enabled || !entry.content.trim()) {
        staticItems.push(makeItem(book, entry, 'disabled', []))
        continue
      }
      if (/^\[initvar\]/i.test(entry.name.trim())) {
        staticItems.push(makeItem(book, entry, 'skipped-initvar', []))
        continue
      }
      if (book.source === 'embedded' && entry.constant) {
        embeddedConstantCandidates.push({ book, entry, kind: 'constant', matchedKeys: [] })
      } else if (effectiveMode === 'full') {
        regularConstantCandidates.push({ book, entry, kind: 'full', matchedKeys: [] })
      } else if (entry.constant) {
        regularConstantCandidates.push({ book, entry, kind: 'constant', matchedKeys: [] })
      } else if (entry.keys.length > 0 && haystack.length > 0) {
        const matchedPrimary = entry.keys.filter((kw) => kw && haystack.includes(kw.toLowerCase()))
        if (matchedPrimary.length > 0) {
          if (entry.selective && entry.secondaryKeys && entry.secondaryKeys.length > 0) {
            const matchedSecondary = entry.secondaryKeys.filter(
              (kw) => kw && haystack.includes(kw.toLowerCase()),
            )
            if (matchedSecondary.length > 0) {
              keywordCandidates.push({
                book,
                entry,
                kind: 'keyword',
                matchedKeys: [...matchedPrimary, ...matchedSecondary],
              })
            } else {
              staticItems.push(makeItem(book, entry, 'missed', matchedPrimary))
            }
          } else {
            keywordCandidates.push({ book, entry, kind: 'keyword', matchedKeys: matchedPrimary })
          }
        } else {
          staticItems.push(makeItem(book, entry, 'missed', []))
        }
      } else {
        staticItems.push(makeItem(book, entry, 'missed', []))
      }
    }
  }

  embeddedConstantCandidates.sort((a, b) => a.entry.order - b.entry.order)
  regularConstantCandidates.sort((a, b) => a.entry.order - b.entry.order)
  keywordCandidates.sort(
    (a, b) =>
      Number(b.book.source === 'embedded') - Number(a.book.source === 'embedded') ||
      a.entry.order - b.entry.order,
  )

  let kept: Candidate[]
  const evictedMax: Candidate[] = []
  if (maxEntries > 0) {
    const keptEmbeddedConst = embeddedConstantCandidates
    const keptRegularConst = regularConstantCandidates.slice(0, maxEntries)
    evictedMax.push(...regularConstantCandidates.slice(maxEntries))
    const remaining =
      keptEmbeddedConst.length >= maxEntries
        ? Math.min(maxEntries, 6)
        : Math.max(0, maxEntries - keptEmbeddedConst.length - keptRegularConst.length)
    const keptKw = remaining > 0 ? keywordCandidates.slice(0, remaining) : []
    evictedMax.push(...keywordCandidates.slice(remaining))
    kept = [...keptEmbeddedConst, ...keptRegularConst, ...keptKw].sort(
      (a, b) => a.entry.order - b.entry.order,
    )
  } else {
    kept = [...embeddedConstantCandidates, ...regularConstantCandidates, ...keywordCandidates].sort(
      (a, b) => a.entry.order - b.entry.order,
    )
  }

  // Allocate `maxChars` budget to embedded card worldbooks first, mirroring `selectWorldbookEntries()`
  const budgetQueue = [
    ...kept.filter((c) => c.book.source === 'embedded').sort((a, b) => a.entry.order - b.entry.order),
    ...kept.filter((c) => c.book.source !== 'embedded').sort((a, b) => a.entry.order - b.entry.order),
  ]

  const finalItems: WorldbookTraceItem[] = []
  let usedChars = 0
  let includedCount = 0

  for (const cand of budgetQueue) {
    if (usedChars + cand.entry.content.length <= maxChars || includedCount === 0) {
      usedChars += cand.entry.content.length
      includedCount++
      finalItems.push(makeItem(cand.book, cand.entry, cand.kind, cand.matchedKeys))
    } else {
      finalItems.push(makeItem(cand.book, cand.entry, 'evicted-chars', cand.matchedKeys))
    }
  }

  for (const cand of evictedMax) {
    finalItems.push(makeItem(cand.book, cand.entry, 'evicted-max', cand.matchedKeys))
  }
  finalItems.push(...staticItems)

  const compactHaystack = haystackRaw.replace(/\s+/g, ' ').trim()
  return {
    haystackChars: haystackRaw.length,
    haystackPreview:
      compactHaystack.length > 260 ? `${compactHaystack.slice(0, 260)}…` : compactHaystack,
    scanDepth,
    userOnly,
    maxEntries,
    includedCount,
    totalEntries,
    items: finalItems,
  }
}

export interface RegexTraceResult {
  steps: RegexTraceStep[]
  finalText: string
  appliedCount: number
  statusBarHtml: string | null
  renderedArtifacts: RenderedRegexArtifact[]
}

/**
 * Step-by-step regex tracer: executes each rule sequentially using the real `applyRegexRules`
 * engine while reporting why non-matching rules were skipped (disabled, placement, mode, depth,
 * invalid pattern) and what each matched rule changed.
 */
export function traceRegexRules(
  input: string,
  rules: RegexRule[],
  opts: RegexApplyOptions,
): RegexTraceResult {
  let current = String(input ?? '')
  const steps: RegexTraceStep[] = []
  let appliedCount = 0
  let statusBarHtml: string | null = null
  const renderedArtifacts: RenderedRegexArtifact[] = []
  const seenHtml = new Set<string>()

  for (const rule of rules) {
    const placements = Array.isArray(rule.placement) && rule.placement.length > 0 ? rule.placement : [2]
    const scope = rule.scope ?? 'global'
    const baseStep: RegexTraceStep = {
      ruleId: rule.id,
      ruleName: rule.name || rule.id,
      scope,
      placement: placements,
      mode: opts.mode,
      matched: false,
      beforeChars: current.length,
      afterChars: current.length,
      artifactDialects: [],
    }

    if (rule.disabled) {
      steps.push({ ...baseStep, skippedReason: '已禁用' })
      continue
    }
    if (!rule.findRegex || !String(rule.findRegex).trim()) {
      steps.push({ ...baseStep, skippedReason: '空正则表达式' })
      continue
    }
    if (!placements.includes(opts.placement)) {
      steps.push({ ...baseStep, skippedReason: `作用域不匹配（需 placement=${opts.placement}）` })
      continue
    }
    if (opts.mode === 'display' && rule.promptOnly && !rule.markdownOnly) {
      steps.push({ ...baseStep, skippedReason: '仅请求期 promptOnly' })
      continue
    }
    if (opts.mode === 'prompt' && !rule.promptOnly) {
      steps.push({ ...baseStep, skippedReason: '非 promptOnly 规则' })
      continue
    }
    if (typeof opts.depth === 'number') {
      if (typeof rule.minDepth === 'number' && opts.depth < rule.minDepth) {
        steps.push({ ...baseStep, skippedReason: `深度 ${opts.depth} < minDepth ${rule.minDepth}` })
        continue
      }
      if (typeof rule.maxDepth === 'number' && opts.depth > rule.maxDepth) {
        steps.push({ ...baseStep, skippedReason: `深度 ${opts.depth} > maxDepth ${rule.maxDepth}` })
        continue
      }
    }

    const compiled = compileRegexPattern(rule.findRegex, rule.substituteRegex, opts.macros)
    if (!compiled) {
      steps.push({ ...baseStep, skippedReason: '正则语法编译失败' })
      continue
    }

    // Grab first match preview before running the rule
    const firstMatch = compiled.exec(current)?.[0]
    const single = applyRegexRules(current, [rule], opts)
    const changed = single.appliedCount > 0 || single.text !== current
    if (changed) {
      appliedCount++
      current = single.text
      if (single.statusBarHtml) statusBarHtml = single.statusBarHtml
      for (const art of single.renderedArtifacts) {
        if (!seenHtml.has(art.html)) {
          seenHtml.add(art.html)
          renderedArtifacts.push(art)
        }
      }
    }

    steps.push({
      ...baseStep,
      matched: changed,
      afterChars: current.length,
      ...(firstMatch ? { matchPreview: firstMatch.replace(/\s+/g, ' ').slice(0, 140) } : {}),
      ...(changed
        ? {
            replacePreview: (single.renderedArtifacts[0]?.html || single.text)
              .replace(/\s+/g, ' ')
              .slice(0, 140),
          }
        : {}),
      artifactDialects: single.renderedArtifacts.map((a) => `${a.dialect}@${a.position}`),
    })
  }

  return {
    steps,
    finalText: current,
    appliedCount,
    statusBarHtml,
    renderedArtifacts,
  }
}
