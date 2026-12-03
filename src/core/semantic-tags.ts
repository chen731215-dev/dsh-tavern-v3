/**
 * Built-in Semantic Tag Extractor for SillyTavern / Tavern-Preset Outputs.
 *
 * Extracts common roleplay markup emitted by presets & character cards
 * (`<think_nya>`, `<thinking>`, `<game>`, `<content>`, `<summary>`, `<recap>`,
 * `<theater>`, `<background>`, `<details>`, `<comment>`, `<options>`, `<UpdateVariable>`,
 * `<tableEdit>`, `<StatusPlaceHolderImpl/>`, etc.) while ignoring fenced code blocks
 * and inline code spans so ordinary coding explanations stay intact.
 */

export interface SemanticCotBlock {
  title: string
  body: string
  rawMatch: string
  start: number
  end: number
}

export interface SemanticDetailsBlock {
  kind: 'summary' | 'recap' | 'theater' | 'background' | 'details'
  title: string
  body: string
  rawMatch: string
  start: number
  end: number
}

export interface SemanticCommentBlock {
  title: string
  body: string
  rawMatch: string
  start: number
  end: number
}

export interface SemanticTagExtraction {
  cotBlocks: SemanticCotBlock[]
  detailsBlocks: SemanticDetailsBlock[]
  commentBlocks: SemanticCommentBlock[]
  silentDirectiveBlocks: string[]
  wrapperTags: string[]
}

interface TextSpan {
  start: number
  end: number
}

/**
 * Replace fenced code blocks and inline code spans with spaces of identical length
 * so regex match indices correspond 1:1 to `rawText`.
 */
function maskMarkdownCode(rawText: string): string {
  // Mask fenced ```...``` blocks first, then double-backtick ``...``, then single-backtick `...`
  const step1 = rawText.replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length))
  const step2 = step1.replace(/``(?:(?!``)[^\n])+``/g, (m) => ' '.repeat(m.length))
  return step2.replace(/`[^`\n]+`/g, (m) => ' '.repeat(m.length))
}

function blankSpan(text: string, start: number, end: number): string {
  return text.slice(0, start) + ' '.repeat(end - start) + text.slice(end)
}

function insideSpans(start: number, end: number, spans: TextSpan[]): boolean {
  for (const sp of spans) {
    if (start >= sp.start && end <= sp.end) return true
  }
  return false
}

function stripOuterDetails(inner: string, defaultTitle: string): { title: string; body: string } {
  let work = inner.trim()
  const detailsWrap = /^<details\b[^>]*>([\s\S]*?)<\/details>$/i.exec(work)
  if (detailsWrap?.[1] !== undefined) {
    work = detailsWrap[1].trim()
  }
  const sumMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(work)
  const title =
    (sumMatch?.[1] || '').replace(/<[^>]+>/g, '').trim() || defaultTitle
  const body = work
    .replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/i, '')
    .trim()
  return { title, body }
}

const COT_RE = /<(think_nya~?|thinking|think|draft_notes)\b[^>]*>((?:(?!<\1\b)[\s\S])*?)<\/\1>/gi
const WRAPPER_CARD_RE = /<(recap|theater|background)\b[^>]*>((?:(?!<\1\b)[\s\S])*?)<\/\1>/gi
const DETAILS_RE = /<details\b[^>]*>((?:(?!<details\b)[\s\S])*?)<\/details>/gi
const SUMMARY_RE = /<summary\b[^>]*>((?:(?!<summary\b)[\s\S])*?)<\/summary>/gi
const COMMENT_RE = /<comment\b[^>]*>((?:(?!<comment\b)[\s\S])*?)<\/comment>/gi
const WRAPPER_TAG_RE = /<\/?(?:game|content|正文|response|gametext|TXT|now_plot|scene)\b[^>]*>/gi

const pairedDirective = (openTag: string, closeTag = openTag): string =>
  `<${openTag}\\b[^>]*>(?:(?!<${openTag}\\b)[\\s\\S])*?<\\/${closeTag}>`

const SILENT_DIRECTIVE_RE = new RegExp(
  [
    pairedDirective('UpdateVariable(?:variable)?'),
    pairedDirective('update'),
    pairedDirective('VariableInsert'),
    pairedDirective('VariableEdit'),
    pairedDirective('VariableDelete'),
    pairedDirective('initvar'),
    pairedDirective('JSONPatch'),
    pairedDirective('tableEdit'),
    pairedDirective('Analysis'),
    pairedDirective('VariableThink'),
    pairedDirective('era_data'),
    pairedDirective('Status_block'),
    pairedDirective('状况'),
    pairedDirective('StatusBar'),
    pairedDirective('status'),
    pairedDirective('status_current_variables'),
    '<StatusPlaceHolderImpl\\s*\\/?>',
    pairedDirective('ew'),
    '<!--[\\s\\S]*?-->',
    pairedDirective('options'),
    pairedDirective('choices'),
    pairedDirective('choice'),
    pairedDirective('SUOT'),
    pairedDirective('行动选项'),
  ].join('|'),
  'gi',
)

/**
 * Extract structured semantic blocks & fold targets from an assistant message.
 */
export function extractSemanticTags(rawText: string): SemanticTagExtraction {
  const source = String(rawText || '')
  const cotBlocks: SemanticCotBlock[] = []
  const detailsBlocks: SemanticDetailsBlock[] = []
  const commentBlocks: SemanticCommentBlock[] = []
  const silentDirectiveBlocks: string[] = []
  const wrapperTags: string[] = []

  if (!source) {
    return { cotBlocks, detailsBlocks, commentBlocks, silentDirectiveBlocks, wrapperTags }
  }

  let masked = maskMarkdownCode(source)
  const ownedContainerSpans: TextSpan[] = []

  const claimStepSpans = (spans: TextSpan[]) => {
    for (const sp of spans) {
      ownedContainerSpans.push(sp)
      masked = blankSpan(masked, sp.start, sp.end)
    }
  }

  // 1. CoT / reasoning blocks (<think_nya>, <thinking>, <think>, <draft_notes>)
  const cotSpans: TextSpan[] = []
  COT_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = COT_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    const rawMatch = source.slice(start, end)
    const body = source.slice(start + m[0].indexOf('>') + 1, end - (`</${m[1]}>`.length)).trim()
    const tagLower = (m[1] || '').toLowerCase()
    const title = tagLower === 'draft_notes' ? '💭 构思草稿' : '💭 思考过程'
    cotSpans.push({ start, end })
    if (body) {
      cotBlocks.push({ title, body, rawMatch, start, end })
    } else {
      silentDirectiveBlocks.push(rawMatch)
    }
  }
  claimStepSpans(cotSpans)

  // 2. <recap> / <theater> / <background> cards (skip if inside CoT)
  const cardSpans: TextSpan[] = []
  WRAPPER_CARD_RE.lastIndex = 0
  while ((m = WRAPPER_CARD_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    cardSpans.push({ start, end })
    const rawMatch = source.slice(start, end)
    const kind = (m[1] || '').toLowerCase() as 'recap' | 'theater' | 'background'
    const innerStart = start + m[0].indexOf('>') + 1
    const innerEnd = end - (`</${m[1]}>`.length)
    const inner = source.slice(innerStart, innerEnd)
    const defaultTitle =
      kind === 'recap'
        ? '📋 本轮场记摘要'
        : kind === 'theater'
          ? '🎭 角色小剧场'
          : '📖 背景剧情'
    const parsed = stripOuterDetails(inner, defaultTitle)
    if (parsed.body) {
      detailsBlocks.push({
        kind,
        title: parsed.title,
        body: parsed.body,
        rawMatch,
        start,
        end,
      })
    } else {
      silentDirectiveBlocks.push(rawMatch)
    }
  }
  claimStepSpans(cardSpans)

  // 3. Standalone <details>...</details> (not inside CoT / recap / theater / background)
  const detailsSpans: TextSpan[] = []
  DETAILS_RE.lastIndex = 0
  while ((m = DETAILS_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    detailsSpans.push({ start, end })
    const rawMatch = source.slice(start, end)
    const parsed = stripOuterDetails(rawMatch, '展开详情')
    if (parsed.body) {
      detailsBlocks.push({
        kind: 'details',
        title: parsed.title,
        body: parsed.body,
        rawMatch,
        start,
        end,
      })
    } else {
      silentDirectiveBlocks.push(rawMatch)
    }
  }
  claimStepSpans(detailsSpans)

  // 4. Standalone <summary>...</summary> (not inside <details> / <recap> / <theater> / CoT)
  const summarySpans: TextSpan[] = []
  SUMMARY_RE.lastIndex = 0
  while ((m = SUMMARY_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    summarySpans.push({ start, end })
    const rawMatch = source.slice(start, end)
    const innerStart = start + m[0].indexOf('>') + 1
    const innerEnd = end - '</summary>'.length
    const body = source.slice(innerStart, innerEnd).trim()
    if (body) {
      detailsBlocks.push({
        kind: 'summary',
        title: '📋 场记状态摘要',
        body,
        rawMatch,
        start,
        end,
      })
    } else {
      silentDirectiveBlocks.push(rawMatch)
    }
  }
  claimStepSpans(summarySpans)

  // 5. <comment>...</comment> (not inside CoT)
  const commentSpans: TextSpan[] = []
  COMMENT_RE.lastIndex = 0
  while ((m = COMMENT_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    commentSpans.push({ start, end })
    const rawMatch = source.slice(start, end)
    const innerStart = start + m[0].indexOf('>') + 1
    const innerEnd = end - '</comment>'.length
    const body = source.slice(innerStart, innerEnd).trim()
    if (body) {
      commentBlocks.push({
        title: '💬 留言',
        body,
        rawMatch,
        start,
        end,
      })
    } else {
      silentDirectiveBlocks.push(rawMatch)
    }
  }
  claimStepSpans(commentSpans)

  // 5b. Unclosed trailing <comment>...</comment> fallback when reply truncated cleanly at end
  const unclosedCmt = /<comment\b[^>]*>([\s\S]+)$/i.exec(masked)
  if (
    unclosedCmt &&
    !insideSpans(unclosedCmt.index, unclosedCmt.index + unclosedCmt[0].length, ownedContainerSpans)
  ) {
    const start = unclosedCmt.index
    const end = start + unclosedCmt[0].length
    const innerStart = start + unclosedCmt[0].indexOf('>') + 1
    const tailRaw = source.slice(innerStart, end)
    if (!/<\/?(?:game|content|think_nya|thinking|summary|options|choices|UpdateVariable)\b/i.test(tailRaw)) {
      const rawMatch = source.slice(start, end)
      const body = tailRaw.trim()
      claimStepSpans([{ start, end }])
      if (body) {
        commentBlocks.push({
          title: '💬 留言',
          body,
          rawMatch,
          start,
          end,
        })
      } else {
        silentDirectiveBlocks.push(rawMatch)
      }
    }
  }

  // 6. Silent technical directives & option blocks
  const silentSpans: TextSpan[] = []
  SILENT_DIRECTIVE_RE.lastIndex = 0
  while ((m = SILENT_DIRECTIVE_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    silentSpans.push({ start, end })
    silentDirectiveBlocks.push(source.slice(start, end))
  }
  claimStepSpans(silentSpans)

  // 7. Outer story wrapper tags (<game>, </game>, <content>, </content>, etc.)
  WRAPPER_TAG_RE.lastIndex = 0
  while ((m = WRAPPER_TAG_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    wrapperTags.push(source.slice(start, end))
  }

  return {
    cotBlocks,
    detailsBlocks,
    commentBlocks,
    silentDirectiveBlocks,
    wrapperTags,
  }
}
