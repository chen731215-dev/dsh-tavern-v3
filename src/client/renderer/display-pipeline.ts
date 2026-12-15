/**
 * Unified Per-Message Display Pipeline (thin orchestrator).
 *
 * Guarantees:
 *  - NEVER touches `[data-variant="think"]` or `[data-chat-group-part="reasoning"]` blocks.
 *  - Skips while streaming (boolean `[data-streaming]` unless `"false"`, or ancestor `/_running\b/` class)
 *    or when output ends mid-tag / mid-fence.
 *  - Idempotent via FNV-1a signature (`data-tv3-sig`) computed over original unmodified text.
 *  - Silently extracts MVU/ERA/JSONPatch variable directives once per message signature.
 *  - Safe non-destructive pure-text display regex pass on Text nodes (zero raw HTML injection).
 *  - Non-destructive multi-node span & block folding via `data-tv3-folded="1"` + tracked Text node slices.
 *  - Routes ST regex HTML artifacts & built-in semantic tags (`<think_nya>`, `<game>`, `<options>`,
 *    `<summary>`, `<recap>`, `<theater>`, `<comment>`) safely into top/bottom native cards & sandbox HUDs.
 */

import type { SessionDetailResponse } from '../../core/api-contract'
import type { MacroContext } from '../../core/macro-engine'
import {
  applyRegexRules,
  detectHtmlDialect,
  extractHtmlDocument,
  type RenderedRegexArtifact,
} from '../../core/regex-engine'
import { extractSemanticTags, type SemanticTagExtraction } from '../../core/semantic-tags'
import { extractInteractiveOptions, parseStatusFallback } from '../../core/status-fallback'
import { api } from '../api'
import { clientExtensionRuntime, runExtensionMessageHooks } from '../extension-bridge'
import { tavernStore } from '../store'
import {
  NON_REPLY_SELECTOR,
  closestSelector,
  extractCleanMessageText,
  extractHtmlFromCodeBlocks,
  fnv1a,
  inspectDshCodeBlock,
  isStreamingOrIncomplete,
  matchesSelector,
} from './dom-utils'
import { mountIllustrationTrailer } from './illustration-trailer'
import {
  renderFallbackStatusCard,
  renderInteractiveOptions,
  renderNativeCommentCard,
  renderNativeCotCard,
  renderNativeDetailsCard,
  renderSafeDetails,
  renderSafeMedia,
} from './native-cards'
import { mountHudInline, pushVarsToSessionHuds } from './sandbox-hud'
import {
  applyTextDisplayPass,
  renderFoldTogglePill,
  runTextDisplayPass,
  type TextDisplayPassOptions,
} from './text-fold-pass'

export { inspectDshCodeBlock, isStreamingOrIncomplete }
export { applyTextDisplayPass, type TextDisplayPassOptions }

const VAR_DIRECTIVE_RE =
  /<(?:VariableInsert|VariableEdit|VariableDelete|initvar|JSONPatch|UpdateVariable(?:variable)?)\b|_\.(?:set|add)\s*\(/i

const extractedVarSigs = new Set<string>()
const elementDisposers = new WeakMap<HTMLElement, () => void>()
const decoratedElements = new Set<HTMLElement>()

export function disposeMessageDecoration(el: HTMLElement): void {
  const prev = elementDisposers.get(el)
  if (prev) {
    elementDisposers.delete(el)
    prev()
  }
  decoratedElements.delete(el)
  delete el.dataset.tv3ShowRaw
  delete el.dataset.tv3Sig
}

export function disposeAllMessageDecorations(): void {
  for (const el of Array.from(decoratedElements)) {
    disposeMessageDecoration(el)
  }
  decoratedElements.clear()
}

export function pruneDisconnectedDecorations(): void {
  for (const el of Array.from(decoratedElements)) {
    if (!el.isConnected) {
      disposeMessageDecoration(el)
    }
  }
}

function isSpanClaimedByMatches(rawSpan: string, claimedNorms: string[]): boolean {
  if (claimedNorms.length === 0) return false
  const norm = rawSpan.replace(/\s+/g, '')
  if (!norm) return false
  for (const c of claimedNorms) {
    if (c === norm || c.includes(norm) || norm.includes(c)) return true
  }
  return false
}

function hasNonMetaVariables(state: Record<string, unknown> | null | undefined): boolean {
  if (!state) return false
  return Object.keys(state).some((k) => !k.startsWith('$') && !k.startsWith('_'))
}

/**
 * Decorate a single assistant message element deterministically and idempotently.
 */
export function decorateMessageElement(
  el: HTMLElement,
  detail: SessionDetailResponse,
  depth = 0,
): void {
  if (!detail.binding.enabled) return

  // Hard invariant: NEVER touch reasoning / thinking or non-reply blocks
  if (matchesSelector(el, NON_REPLY_SELECTOR) || closestSelector(el, NON_REPLY_SELECTOR)) return

  const rawText = extractCleanMessageText(el)
  if (!rawText || rawText.length < 4) return
  if (isStreamingOrIncomplete(el, rawText)) return

  const config = tavernStore.getSnapshot().bootstrap?.config
  const enableSandbox = config ? config.enableCardHtmlSandbox : true
  const enableFallback = config ? config.enableStatusFallback : true
  const enableRegex = config ? config.enableDisplayRegex : true
  const enableComfyBtn = Boolean(config?.comfyui?.enabled && config.comfyui.showMessageButton !== false)

  const hasDepthRules =
    enableRegex &&
    detail.activeRegexRules.some(
      (r) => !r.disabled && (typeof r.minDepth === 'number' || typeof r.maxDepth === 'number'),
    )
  const depthKey = hasDepthRules ? String(depth) : depth === 0 ? 'latest' : 'hist'

  const rulesSig = enableRegex
    ? fnv1a(
        detail.activeRegexRules
          .filter((r) => !r.disabled)
          .map(
            (r) =>
              `${r.id}:${r.findRegex}:${r.replaceString}:${(r.placement || []).join(',')}:${r.markdownOnly ? 1 : 0}:${r.promptOnly ? 1 : 0}:${r.minDepth ?? ''}:${r.maxDepth ?? ''}`,
          )
          .join('|'),
      )
    : 'off'

  const msgHash = fnv1a(rawText)
  const sig = [
    detail.sessionId,
    detail.card?.id ?? 'none',
    String(detail.variables?.revision ?? 0),
    enableSandbox ? '1' : '0',
    enableFallback ? '1' : '0',
    enableRegex ? '1' : '0',
    enableComfyBtn ? '1' : '0',
    clientExtensionRuntime.getExtensionSignaturePart(),
    depthKey,
    rulesSig,
    String(rawText.length),
    msgHash,
  ].join(':')

  if (el.dataset.tv3Sig === sig) return

  disposeMessageDecoration(el)
  el.dataset.tv3Sig = sig

  // 1. Silent one-shot variable extraction when message carries MVU/ERA/JSONPatch directives
  const hasVarDirectives = VAR_DIRECTIVE_RE.test(rawText)
  if (hasVarDirectives) {
    const varSig = `${detail.sessionId}:${fnv1a(rawText)}`
    if (!extractedVarSigs.has(varSig)) {
      if (extractedVarSigs.size > 400) extractedVarSigs.clear()
      extractedVarSigs.add(varSig)
      void api
        .editSessionVariables(detail.sessionId, {
          mode: 'extract',
          messageText: rawText,
          source: 'message',
        })
        .then((res) => {
          void tavernStore.loadSession(detail.sessionId, true)
          pushVarsToSessionHuds(detail.sessionId, res.variables.state)
        })
        .catch(() => {
          // Non-fatal
        })
    }
  }

  const topSlot = document.createElement('div')
  topSlot.dataset.tv3Trailer = '1'
  topSlot.dataset.tv3Slot = 'top'
  topSlot.className = 'tv3-slot-top'

  const bottomSlot = document.createElement('div')
  bottomSlot.dataset.tv3Trailer = '1'
  bottomSlot.dataset.tv3Slot = 'bottom'
  bottomSlot.className = 'tv3-slot-bottom'

  const disposers: Array<() => void> = []

  const charName = detail.card?.name || '角色'
  const userName = detail.persona?.name || '用户'
  const macros: MacroContext = {
    char: charName,
    user: userName,
    persona: detail.persona?.description || '',
  }

  // 2. Unified ST regex pass (display mode, placement 2, depth-aware)
  // Keep `minDepth` strictly respected, but relax `maxDepth: 0` on non-status-bar media & story-wrapper
  // display rules so Turn 1's videos/CG/story beautifier do NOT vanish the instant Turn 2 arrives.
  const displayRules = detail.activeRegexRules.map((r) => {
    if (r.disabled || r.promptOnly || r.maxDepth !== 0) return r
    const sigText = `${r.name || ''}\n${r.findRegex || ''}`
    if (/StatusPlaceHolderImpl|状态栏/i.test(sigText)) return r
    const dialect = detectHtmlDialect(r.replaceString || '')
    if (dialect === 'media') {
      return { ...r, maxDepth: undefined }
    }
    if (
      /<(?:content|TXT|正文|response|gametext|geme|maincontent|now_plot)\b/i.test(r.findRegex || '') ||
      /正文美化|阅读器/.test(r.name || '')
    ) {
      return { ...r, maxDepth: 10 }
    }
    return r
  })

  const applied =
    enableRegex && displayRules.length > 0
      ? applyRegexRules(rawText, displayRules, {
          placement: 2,
          mode: 'display',
          depth,
          macros,
        })
      : { text: rawText, appliedCount: 0, appliedIds: [], statusBarHtml: null, renderedArtifacts: [], hiddenMatches: [] }

  const claimedArtifactNorms: string[] = []
  let renderedAnyHud = false
  let renderedStatusHud = false

  const renderArtifact = (art: RenderedRegexArtifact): boolean => {
    const targetSlot = art.position === 'top' ? topSlot : bottomSlot
    if ((art.dialect === 'document' || art.dialect === 'fragment') && enableSandbox) {
      // 状态栏类内嵌 HUD 默认收起（带记忆），避免挡住正文和其他插件；
      // 替换正文的阅读器/主页类卡片（如“正文美化”“主页”）默认展开，避免正文被折叠后一片空白。
      const isStoryWrapper =
        /<(?:content|TXT|正文|response|gametext|geme|maincontent|now_plot)\b/i.test(art.matchedText) ||
        /正文美化|主页|开场/.test(art.ruleName || '')
      const disposeHud = mountHudInline(targetSlot, art.html, {
        title: `${charName} · ${art.ruleName || '界面'}`,
        sessionId: detail.sessionId,
        charName,
        userName,
        initialVars: detail.variables?.state ?? null,
        messageText: rawText,
        collapsible: true,
        defaultOpen: isStoryWrapper,
        allowAutoplay: depth === 0,
      })
      disposers.push(disposeHud)
      renderedAnyHud = true
      if (/StatusPlaceHolderImpl/i.test(art.matchedText) || /状态栏/i.test(art.ruleName)) {
        renderedStatusHud = true
      }
      return true
    }
    if (art.dialect === 'media') {
      return renderSafeMedia(targetSlot, art.html)
    }
    if (art.dialect === 'details') {
      return renderSafeDetails(targetSlot, art.html)
    }
    return false
  }

  for (const art of applied.renderedArtifacts) {
    if (renderArtifact(art)) {
      claimedArtifactNorms.push(art.matchedText.replace(/\s+/g, ''))
    }
  }

  // Also detect direct fenced ```html / ```<!doctype document emitted in message or DOM code block
  if (!renderedAnyHud && enableSandbox) {
    const directDoc = extractHtmlDocument(rawText) ?? extractHtmlFromCodeBlocks(el)
    if (directDoc) {
      const dialect = detectHtmlDialect(directDoc)
      if (dialect === 'document' || dialect === 'fragment') {
        const disposeHud = mountHudInline(bottomSlot, directDoc, {
          title: `${charName} · 状态栏`,
          sessionId: detail.sessionId,
          charName,
          userName,
          initialVars: detail.variables?.state ?? null,
          messageText: rawText,
          collapsible: true,
          defaultOpen: false,
          allowAutoplay: depth === 0,
        })
        disposers.push(disposeHud)
        renderedAnyHud = true
        renderedStatusHud = true
      } else if (dialect === 'media') {
        renderedAnyHud = renderSafeMedia(bottomSlot, directDoc)
      } else if (dialect === 'details') {
        renderedAnyHud = renderSafeDetails(bottomSlot, directDoc)
      }
    }
  }

  // 3. Built-in semantic tag beautification (CoT, recap/theater/summary/details, comments)
  const semantic: SemanticTagExtraction = extractSemanticTags(rawText)

  for (const cot of semantic.cotBlocks) {
    if (!isSpanClaimedByMatches(cot.rawMatch, claimedArtifactNorms)) {
      renderNativeCotCard(topSlot, cot.title, cot.body)
    }
  }

  for (const det of semantic.detailsBlocks) {
    if (!isSpanClaimedByMatches(det.rawMatch, claimedArtifactNorms)) {
      renderNativeDetailsCard(bottomSlot, det.title, det.body)
    }
  }

  for (const cmt of semantic.commentBlocks) {
    if (!isSpanClaimedByMatches(cmt.rawMatch, claimedArtifactNorms)) {
      renderNativeCommentCard(bottomSlot, cmt.title, cmt.body)
    }
  }

  // 4. Interactive <options> / <choices> / <choice> / <SUOT>
  const options = extractInteractiveOptions(rawText)
  const optionsClaimedByHtml = claimedArtifactNorms.some((norm) =>
    /<(?:options|choices|choice|branches|SUOT|行动选项|剧情选项|选项)(?=[\s/>])/i.test(norm),
  )
  const renderedOptions = options.length > 0 && !optionsClaimedByHtml
  if (renderedOptions) {
    renderInteractiveOptions(bottomSlot, options, detail.sessionId)
  }

  // 5. Latest-turn auto StatusBar HUD when card provides <StatusPlaceHolderImpl/> script & live variables exist
  if (
    depth === 0 &&
    enableSandbox &&
    !renderedStatusHud &&
    !/StatusPlaceHolderImpl/i.test(rawText) &&
    hasNonMetaVariables(detail.variables?.state)
  ) {
    const statusRules = detail.activeRegexRules.filter(
      (r) =>
        !r.disabled &&
        !r.promptOnly &&
        /StatusPlaceHolderImpl/i.test(r.findRegex) &&
        detectHtmlDialect(r.replaceString) !== 'text',
    )
    if (statusRules.length > 0) {
      const synth = applyRegexRules('<StatusPlaceHolderImpl/>', statusRules, {
        placement: 2,
        mode: 'display',
        depth: 0,
        macros,
      })
      for (const art of synth.renderedArtifacts) {
        if (art.dialect === 'document' || art.dialect === 'fragment') {
          const disposeHud = mountHudInline(bottomSlot, art.html, {
            title: `${charName} · ${art.ruleName || '状态栏'}`,
            sessionId: detail.sessionId,
            charName,
            userName,
            initialVars: detail.variables?.state ?? null,
            messageText: rawText,
            collapsible: true,
            defaultOpen: false,
          })
          disposers.push(disposeHud)
          renderedAnyHud = true
          renderedStatusHud = true
        }
      }
    }
  }

  // 6. Native fallback status card (when card has no HTML status skin)
  let renderedFallback = false
  if (!renderedStatusHud && enableFallback) {
    const hasStatusHint =
      /<(?:Status_block|状况|状态栏|角色状态|当前状态|角色状态面板|状态面板|StatusBar|status)(?=[\s/>])/i.test(rawText) ||
      /[⏰🕒📍🗺️👤❤️💖💰🎒⚡🔥🌤️📅]\s*[^:：\n]{1,20}[:：]/.test(rawText) ||
      /(?:【|\[)(?:角色状态|状态栏|当前状态)(?:】|\])/.test(rawText) ||
      hasVarDirectives

    if (hasStatusHint) {
      const fallback = parseStatusFallback(rawText, detail.variables?.state ?? null)
      if (fallback && fallback.fields.length > 0) {
        renderFallbackStatusCard(bottomSlot, fallback)
        renderedFallback = true
      }
    }
  }

  // 7. Non-destructive multi-node DOM span folding + plain-text regex pass
  const foldTargets: string[] = [
    ...applied.renderedArtifacts.map((a) => a.matchedText),
    ...applied.hiddenMatches.map((m) => m.matchedText),
    ...semantic.cotBlocks.map((b) => b.rawMatch),
    ...semantic.detailsBlocks.map((b) => b.rawMatch),
    ...semantic.commentBlocks.map((b) => b.rawMatch),
    ...semantic.silentDirectiveBlocks,
  ]
  const stripTagTokens: string[] = [...semantic.wrapperTags]

  const hasSemanticBlocks =
    foldTargets.length > 0 ||
    stripTagTokens.length > 0 ||
    hasVarDirectives ||
    renderedAnyHud ||
    renderedOptions ||
    renderedFallback

  const textPass = runTextDisplayPass(
    el,
    enableRegex ? detail.activeRegexRules : [],
    macros,
    hasSemanticBlocks,
    { foldTargets, stripTagTokens },
  )
  disposers.push(textPass.dispose)

  if (textPass.foldedCount > 0) {
    renderFoldTogglePill(bottomSlot, el, textPass.foldedCount, textPass.setShowRaw)
  }

  // 8. Optional local ComfyUI 1-click illustration trailer (strictly opt-in & Tavern-only)
  if (enableComfyBtn) {
    const disposeIllus = mountIllustrationTrailer(bottomSlot, {
      sessionId: detail.sessionId,
      messageText: rawText,
      messageSig: `${detail.sessionId}:${msgHash}`,
    })
    disposers.push(disposeIllus)
  }

  // 9. Client Extension message actions, DOM decorators & MESSAGE_RENDERED event
  const disposeExtHooks = runExtensionMessageHooks(el, bottomSlot, {
    sessionId: detail.sessionId,
    messageText: rawText,
    messageSig: `${detail.sessionId}:${msgHash}`,
    element: el,
    detail,
  })
  disposers.push(disposeExtHooks)

  const hasTop = topSlot.childElementCount > 0
  const hasBottom = bottomSlot.childElementCount > 0
  if (hasTop) {
    el.insertBefore(topSlot, el.firstChild)
  }
  if (hasBottom) {
    el.appendChild(bottomSlot)
  }

  decoratedElements.add(el)
  elementDisposers.set(el, () => {
    for (const fn of disposers) fn()
    if (hasTop) topSlot.remove()
    if (hasBottom) bottomSlot.remove()
  })
}
