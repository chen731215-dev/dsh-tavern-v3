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
  kind: 'summary' | 'recap' | 'theater' | 'background' | 'refine' | 'memory' | 'details'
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

const COT_RE =
  /<(think_nya~?|report_nya~?|thinking|think|thought|cot|os|draft_notes|思考|内心独白)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi
const WRAPPER_CARD_RE =
  /<(recap|theater|background|小剧场|背景剧情|refine|润色|memory|记忆|meow_FM|parallel_world|time_format)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi
const DETAILS_RE = /<details(?=[\s/>])[^>]*>((?:(?!<details(?=[\s/>]))[\s\S])*?)<\/details>/gi
const SUMMARY_RE =
  /<(summary|小总结|摘要)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi
const COMMENT_RE =
  /<(comment|aftertalk|吐槽|作者的话|猫猫留言)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi
const WRAPPER_TAG_RE =
  /<\/?(?:game|content|正文|story|maintext|response|gametext|TXT|now_plot|scene|done|finish)(?=[\s/>])[^>]*>/gi

const pairedDirective = (openTag: string, closeTag = openTag): string =>
  `<${openTag}(?=[\\s/>])[^>]*>(?:(?!<${openTag}(?=[\\s/>]))[\\s\\S])*?<\\/${closeTag}>`

const SILENT_DIRECTIVE_RE = new RegExp(
  [
    pairedDirective('UpdateVariable(?:variable)?'),
    pairedDirective('update'),
    pairedDirective('VariableInsert'),
    pairedDirective('VariableEdit'),
    pairedDirective('VariableDelete'),
    pairedDirective('VariableCheck'),
    pairedDirective('initvar'),
    pairedDirective('JSONPatch'),
    pairedDirective('tableEdit'),
    pairedDirective('Analysis'),
    pairedDirective('VariableThink'),
    pairedDirective('era_data'),
    pairedDirective('Disclaimer'),
    pairedDirective('core_memory'),
    pairedDirective('math'),
    pairedDirective('Q', 'WF'),
    pairedDirective('Shiosai'),
    pairedDirective('snow'),
    pairedDirective('htm1fenge'),
    pairedDirective('Status_block'),
    pairedDirective('状况'),
    pairedDirective('状态栏'),
    pairedDirective('角色状态'),
    pairedDirective('当前状态'),
    pairedDirective('角色状态面板'),
    pairedDirective('状态面板'),
    pairedDirective('StatusBar'),
    pairedDirective('status'),
    pairedDirective('status_current_variables'),
    '<StatusPlaceHolderImpl\\s*\\/?>',
    pairedDirective('ew'),
    '<!--[\\s\\S]*?-->',
    pairedDirective('options'),
    pairedDirective('choices'),
    pairedDirective('choice'),
    pairedDirective('branches'),
    pairedDirective('SUOT'),
    pairedDirective('行动选项'),
    pairedDirective('剧情选项'),
    pairedDirective('选项'),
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

  // 1. CoT / reasoning blocks (<think_nya>, <thinking>, <think>, <thought>, <cot>, <思考>, <内心独白>, ...)
  const cotSpans: TextSpan[] = []
  COT_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = COT_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    const rawMatch = source.slice(start, end)
    const body = source.slice(start + m[0].indexOf('>') + 1, end - (`</${m[1]}>`.length)).trim()
    const tagLower = (m[1] || '').toLowerCase()
    const title =
      tagLower === 'draft_notes'
        ? '💭 构思草稿'
        : tagLower === '内心独白' || tagLower === 'os'
          ? '💭 内心独白'
          : '💭 思考过程'
    cotSpans.push({ start, end })
    if (body) {
      cotBlocks.push({ title, body, rawMatch, start, end })
    } else {
      silentDirectiveBlocks.push(rawMatch)
    }
  }
  claimStepSpans(cotSpans)

  // 1b. Prefill-opened leading CoT (`...思考...</think>` or `</thinking>` without preceding opening tag)
  const orphanThinkMatch = /^(\s*)((?:(?!<think(?:ing)?(?=[\s/>]))[\s\S])*?)<\/(think(?:ing)?)>/i.exec(masked)
  if (orphanThinkMatch) {
    const start = 0
    const end = orphanThinkMatch[0].length
    const overlapsExisting = ownedContainerSpans.some((sp) => sp.start < end && sp.end > start)
    const rawMatch = source.slice(start, end)
    const bodyStart = (orphanThinkMatch[1] ?? '').length
    const bodyEnd = end - (`</${orphanThinkMatch[3]}>`.length)
    const body = source.slice(bodyStart, bodyEnd).trim()
    const containsStoryTag = /<(?:game|content|正文|story|maintext|Status_block|状况|StatusBar)(?=[\s/>])/i.test(body)
    if (!overlapsExisting && !containsStoryTag) {
      claimStepSpans([{ start, end }])
      if (body) {
        cotBlocks.push({ title: '💭 思考过程', body, rawMatch, start, end })
      } else {
        silentDirectiveBlocks.push(rawMatch)
      }
    }
  }

  // 2. <recap> / <theater> / <background> / <小剧场> / <refine> / <memory> cards (skip if inside CoT)
  const cardSpans: TextSpan[] = []
  WRAPPER_CARD_RE.lastIndex = 0
  while ((m = WRAPPER_CARD_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    cardSpans.push({ start, end })
    const rawMatch = source.slice(start, end)
    const rawKind = (m[1] || '').toLowerCase()
    const kind: SemanticDetailsBlock['kind'] =
      rawKind === 'recap' || rawKind === 'meow_fm'
        ? 'recap'
        : rawKind === 'theater' || rawKind === '小剧场' || rawKind === 'parallel_world'
          ? 'theater'
          : rawKind === 'background' || rawKind === '背景剧情' || rawKind === 'time_format'
            ? 'background'
            : rawKind === 'refine' || rawKind === '润色'
              ? 'refine'
              : 'memory'
    const innerStart = start + m[0].indexOf('>') + 1
    const innerEnd = end - (`</${m[1]}>`.length)
    const inner = source.slice(innerStart, innerEnd)
    const defaultTitle =
      rawKind === 'parallel_world'
        ? '🎭 平行世界'
        : rawKind === 'time_format'
          ? '⏰ 场景时间'
          : kind === 'recap'
            ? '📋 本轮场记摘要'
            : kind === 'theater'
              ? '🎭 角色小剧场'
              : kind === 'background'
                ? '📖 背景剧情'
                : kind === 'refine'
                  ? '✨ 文本润色'
                  : '🧠 剧情记忆'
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

  // 4. Standalone <summary> / <小总结> / <摘要> (not inside <details> / <recap> / <theater> / CoT)
  const summarySpans: TextSpan[] = []
  SUMMARY_RE.lastIndex = 0
  while ((m = SUMMARY_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    summarySpans.push({ start, end })
    const rawMatch = source.slice(start, end)
    const innerStart = start + m[0].indexOf('>') + 1
    const innerEnd = end - (`</${m[1]}>`.length)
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

  // 5. <comment> / <吐槽> / <作者的话> / <猫猫留言> (not inside CoT)
  const commentSpans: TextSpan[] = []
  COMMENT_RE.lastIndex = 0
  while ((m = COMMENT_RE.exec(masked)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (insideSpans(start, end, ownedContainerSpans)) continue
    commentSpans.push({ start, end })
    const rawMatch = source.slice(start, end)
    const innerStart = start + m[0].indexOf('>') + 1
    const innerEnd = end - (`</${m[1]}>`.length)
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

  // 5b. Unclosed trailing <comment> / <吐槽> fallback when reply truncated cleanly at end
  const unclosedCmt = /<(comment|吐槽|作者的话|猫猫留言)(?=[\s/>])[^>]*>([\s\S]+)$/i.exec(masked)
  if (
    unclosedCmt &&
    !insideSpans(unclosedCmt.index, unclosedCmt.index + unclosedCmt[0].length, ownedContainerSpans)
  ) {
    const start = unclosedCmt.index
    const end = start + unclosedCmt[0].length
    const innerStart = start + unclosedCmt[0].indexOf('>') + 1
    const tailRaw = source.slice(innerStart, end)
    if (
      !/<\/?(?:game|content|正文|story|maintext|think_nya|thinking|think|summary|小总结|options|choices|行动选项|UpdateVariable)(?=[\s/>])/i.test(
        tailRaw,
      )
    ) {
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
