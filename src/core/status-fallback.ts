/**
 * 5-Stage Status Bar Text Fallback & Interactive Options Parser.
 *
 * When a character card does NOT provide an HTML status skin via regex_scripts,
 * extracts structured status fields & clickable plot options cleanly so the React
 * client can render a native themed card with ZERO innerHTML injection.
 */

import type { ParsedStatusFallback, StatusField } from './types'

const MAX_FIELDS = 24
const MAX_OPTIONS = 8

/**
 * Extract clickable action options from `<options><option>…</option></options>`
 * or `<choices><choice>…</choice></choices>` blocks cleanly (without cutting ordinary prose!).
 */
export function extractInteractiveOptions(text: string): string[] {
  if (!text) return []
  const options: string[] = []
  const seen = new Set<string>()

  const pushOpt = (raw: string) => {
    const clean = raw
      .replace(/<[^>]+>/g, '')
      .replace(/^(?:选项\s*)?(?:[A-Ha-h]|\d{1,2})\s*[.、．:：)）]\s*/, '')
      .trim()
    if (!clean || clean.length > 220 || seen.has(clean)) return
    seen.add(clean)
    options.push(clean)
  }

  const cleanSource = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/``(?:(?!``)[^\n])+``/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(
      /<(think_nya~?|report_nya~?|thinking|think|thought|cot|os|draft_notes|思考|内心独白)(?=[\s/>])[^>]*>(?:(?!<\1(?=[\s/>]))[\s\S])*?<\/\1>/gi,
      ' ',
    )
    .replace(/^(?![\s\S]*?<think(?:ing)?(?=[\s/>]))[\s\S]*?<\/think(?:ing)?>/i, ' ')

  // 1. Explicit <option> / <choice> tags inside <options>, <choices>, <choice>, <branches>, <SUOT>, <行动选项>, <剧情选项>, <选项>
  const containerRe =
    /<(options|choices|choice|branches|SUOT|行动选项|剧情选项|选项)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi
  let cm: RegExpExecArray | null
  while ((cm = containerRe.exec(cleanSource)) !== null) {
    const body = cm[2] ?? ''
    const itemRe = /<(?:option|choice)(?=[\s/>])[^>]*>([\s\S]*?)<\/(?:option|choice)>/gi
    let im: RegExpExecArray | null
    let foundTag = false
    while ((im = itemRe.exec(body)) !== null) {
      foundTag = true
      pushOpt(im[1] ?? '')
    }
    if (!foundTag) {
      for (const line of body.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (/^(?:选项\s*)?(?:[A-Ha-h]|\d{1,2}|[-*•·])\s*[.、．:：)）]?\s*\S/.test(trimmed)) {
          pushOpt(trimmed.replace(/^[-*•·]\s*/, ''))
        }
      }
    }
  }

  return options.slice(0, MAX_OPTIONS)
}

/**
 * Parse YAML-ish key:value lines inside `<Status_block>` / `<状况>` / `<StatusBar>`.
 */
function parseStructuredLines(body: string): StatusField[] {
  const fields: StatusField[] = []
  let currentGroup: string | undefined

  for (const rawLine of body.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || /^[-=─═]{3,}$/.test(line)) continue

    // Section heading: `【角色】` or `[时间]` or `角色:`
    const bracketGroup = /^[【\[]([^】\]]{1,24})[】\]]$/.exec(line)
    if (bracketGroup?.[1]) {
      currentGroup = bracketGroup[1].trim()
      continue
    }

    const kv = /^([^:：]{1,28})[:：]\s*(.+)$/.exec(line)
    if (kv?.[1] && kv?.[2]) {
      const key = kv[1].replace(/^[-*•·\s]+/, '').trim()
      const value = kv[2].trim()
      if (key && value && fields.length < MAX_FIELDS) {
        fields.push({ key, value, group: currentGroup })
      }
      continue
    }

    if (line.endsWith(':') || line.endsWith('：')) {
      currentGroup = line.slice(0, -1).trim()
    }
  }

  return fields
}

/**
 * Parse a status fallback card from an assistant message and optional live variable state.
 */
export function parseStatusFallback(
  messageText: string,
  variableState?: Record<string, unknown> | null,
): ParsedStatusFallback | null {
  const text = String(messageText || '')
  const options = extractInteractiveOptions(text)

  // Stage 1: Explicit <Status_block> / <状况> / <状态栏> / <角色状态> / <当前状态> / <角色状态面板> / <状态面板> / <StatusBar>
  const explicitMatch =
    /<(Status_block|状况|状态栏|角色状态|当前状态|角色状态面板|状态面板|StatusBar|status)(?=[\s/>])[^>]*>([\s\S]*?)<\/\1>/i.exec(
      text,
    )
  if (explicitMatch?.[2]) {
    const fields = parseStructuredLines(explicitMatch[2])
    if (fields.length > 0) {
      return { source: 'yaml', title: '当前状态', fields, options }
    }
  }

  // Stage 2: Emoji-led status block (`⏰ 时间: ...` / `📍 地点: ...` / `👤 ...`)
  const emojiLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[⏰🕒📍🗺️👤❤️💖💰🎒⚡🔥🌤️📅]\s*[^:：]{1,24}[:：]\s*\S/.test(l))
  if (emojiLines.length >= 2) {
    const fields = parseStructuredLines(emojiLines.join('\n'))
    if (fields.length >= 2) {
      return { source: 'free', title: '场景状态', fields, options }
    }
  }

  // Stage 3: `[角色状态]` / `【状态栏】` loose block
  const looseMatch = /(?:【|\[)(?:角色状态|状态栏|当前状态)(?:】|\])\s*\n([\s\S]{10,1200}?)(?:\n\n|$)/.exec(text)
  if (looseMatch?.[1]) {
    const fields = parseStructuredLines(looseMatch[1])
    if (fields.length >= 2) {
      return { source: 'loose', title: '角色状态', fields, options }
    }
  }

  // Stage 4: Derive compact summary from live MUV/ERA variable state if present
  if (variableState && Object.keys(variableState).length > 0) {
    const fields: StatusField[] = []
    const flatten = (obj: Record<string, unknown>, group?: string) => {
      for (const [k, v] of Object.entries(obj)) {
        if (fields.length >= MAX_FIELDS) return
        if (k.startsWith('$') || k.startsWith('_')) continue
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
          flatten(v as Record<string, unknown>, group ? `${group} · ${k}` : k)
        } else {
          const rendered = Array.isArray(v) ? v.join(', ') : String(v ?? '')
          if (rendered.trim()) {
            fields.push({ key: k, value: rendered.slice(0, 120), group })
          }
        }
      }
    }
    flatten(variableState)
    if (fields.length > 0) {
      return { source: 'variables', title: '会话变量状态', fields, options }
    }
  }

  return null
}
