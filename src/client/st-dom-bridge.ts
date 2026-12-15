/**
 * Layer 4 — Non-Destructive Live SillyTavern Chat DOM & Message Mirror Bridge.
 *
 * Bridges DSH's live React chat DOM to SillyTavern's standard DOM conventions
 * (`#chat`, `#sheld`, `.mes[mesid][is_user][ch_name]`, `.mes_text`, `#send_textarea`, `#send_but`)
 * and mirrors the live `chat[]` message array for ST reader panels, CSS themes,
 * and chat-DOM extensions (e.g. reading panels, message decorators, toolbars).
 *
 * Hard invariants:
 *  - Strictly inert when `binding.enabled === false` OR when no ST extensions/scripts are enabled
 *  - Never mutates React's tree structure (only stamps reversible classes/attributes/vacant IDs)
 *  - Cleanly restores every stamped attribute/class/id when leaving a Tavern session or disposing
 */

import type { SessionDetailResponse } from '../core/api-contract'
import { TAVERN_EXT_EVENT_TYPES } from '../core/extension-contract'

export interface StChatMessageRecord {
  name: string
  is_user: boolean
  is_system: boolean
  mes: string
  send_date: string
  swipe_id: number
  swipes: string[]
  extra: Record<string, unknown>
}

const USER_MESSAGE_SELECTORS = [
  '[data-chat-flow-kind="user"]',
  '[data-role="user"]',
  '[data-message-role="user"]',
].join(', ')

const EXCLUDED_USER_ANCESTORS = [
  '[hidden]',
  '[data-chat-steering-batch]',
  '.tv3-workspace',
  '.tv3-sidebar',
  '.tv3-modal',
  '.tv3-hud-host',
  '.tv3-hud-float',
].join(', ')

function findLowestCommonAncestor(els: HTMLElement[]): HTMLElement | null {
  if (els.length === 0) return null
  if (els.length === 1) return els[0]!.parentElement
  const firstAncestors: HTMLElement[] = []
  let cur: HTMLElement | null = els[0]!.parentElement
  while (cur && cur !== document.body && cur !== document.documentElement) {
    firstAncestors.push(cur)
    cur = cur.parentElement
  }
  for (const cand of firstAncestors) {
    if (els.every((el) => cand.contains(el))) {
      return cand
    }
  }
  return els[0]!.parentElement
}

function collectUserMessageTargets(root: ParentNode): HTMLElement[] {
  if (typeof root.querySelectorAll !== 'function') return []
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(USER_MESSAGE_SELECTORS))
  const out: HTMLElement[] = []
  for (const el of candidates) {
    if (el.closest(EXCLUDED_USER_ANCESTORS)) continue
    if (out.some((prev) => prev.contains(el))) continue
    out.push(el)
  }
  return out
}

function extractCleanText(el: HTMLElement): string {
  // Prefer cloning and dropping our own `.tv3-*` trailer widgets so ST readers see pure story prose
  try {
    const clone = el.cloneNode(true) as HTMLElement
    clone
      .querySelectorAll('[data-tv3-trailer="1"], .tv3-hud-host, .tv3-illus-bar, .tv3-collapsed-note')
      .forEach((n) => n.remove())
    return (clone.innerText || clone.textContent || '').trim()
  } catch {
    return (el.innerText || el.textContent || '').trim()
  }
}

class StChatDomBridge {
  private stampedMesRows = new Set<HTMLElement>()
  private stampedMesTexts = new Set<HTMLElement>()
  private stampedChatEl: HTMLElement | null = null
  private stampedSheldEl: HTMLElement | null = null
  private stampedTextareaEl: HTMLElement | null = null
  private stampedSendBtnEl: HTMLElement | null = null

  private liveChat: StChatMessageRecord[] = []
  private lastSessionId: string | null = null
  private lastMessageCount = 0

  getLiveChat(): StChatMessageRecord[] {
    return this.liveChat
  }

  /**
   * Merge backend history messages into `liveChat` (useful when DSH virtualizes offscreen rows
   * or before the DOM finishes rendering all historical turns).
   */
  seedFromBackendMessages(
    sessionId: string,
    messages: Array<{ role: 'user' | 'assistant'; text: string }>,
    userName: string,
    charName: string,
  ): void {
    if (this.lastSessionId && this.lastSessionId !== sessionId) {
      this.liveChat.length = 0
    }
    if (messages.length >= this.liveChat.length) {
      this.liveChat.length = 0
      for (const m of messages) {
        const isUser = m.role === 'user'
        this.liveChat.push({
          name: isUser ? userName : charName,
          is_user: isUser,
          is_system: false,
          mes: m.text,
          send_date: '',
          swipe_id: 0,
          swipes: [m.text],
          extra: {},
        })
      }
    }
  }

  /**
   * Non-destructively mirror ST DOM attributes/classes onto DSH's live chat DOM
   * and keep `liveChat[]` synchronized.
   */
  sync(
    assistantTargets: HTMLElement[],
    detail: SessionDetailResponse,
    emitEvent?: (eventName: string, payload?: unknown) => void,
    root: ParentNode = document,
  ): void {
    if (typeof document === 'undefined') return

    const userName = detail.persona?.name || 'User'
    const charName = detail.card?.name || 'Character'

    // 1. Collect user + assistant messages in strict document order
    const userTargets = collectUserMessageTargets(root)
    const combined: Array<{ isUser: boolean; rowEl: HTMLElement; textEl: HTMLElement }> = []

    for (const u of userTargets) {
      const rowEl = (u.closest('[data-chat-flow-kind="user"]') as HTMLElement | null) ?? u
      combined.push({ isUser: true, rowEl, textEl: u })
    }
    for (const a of assistantTargets) {
      const rowEl = (a.closest('[data-chat-flow-kind="assistant-step"]') as HTMLElement | null) ?? a
      combined.push({ isUser: false, rowEl, textEl: a })
    }

    combined.sort((x, y) => {
      if (x.rowEl === y.rowEl) return 0
      const pos = x.rowEl.compareDocumentPosition(y.rowEl)
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1
      return 0
    })

    // 2. Stamp #chat and #sheld on the common conversation wrapper (only if IDs are vacant)
    const rows = combined.map((c) => c.rowEl)
    const chatContainer = findLowestCommonAncestor(rows)
    if (chatContainer && chatContainer !== this.stampedChatEl) {
      this.clearContainerIds()
      if (!chatContainer.id && !document.getElementById('chat')) {
        chatContainer.id = 'chat'
        chatContainer.dataset.tv3StChat = '1'
        this.stampedChatEl = chatContainer
      }
      const sheldCandidate = chatContainer.parentElement
      if (
        sheldCandidate &&
        sheldCandidate !== document.body &&
        !sheldCandidate.id &&
        !document.getElementById('sheld')
      ) {
        sheldCandidate.id = 'sheld'
        sheldCandidate.dataset.tv3StSheld = '1'
        this.stampedSheldEl = sheldCandidate
      }
    }

    // 3. Stamp vacant #send_textarea / #send_but on DSH's live composer controls
    if (!this.stampedTextareaEl || !this.stampedTextareaEl.isConnected) {
      this.clearComposerIds()
      if (!document.getElementById('send_textarea')) {
        const composer = document.querySelector<HTMLElement>(
          'textarea:not(.tv3-textarea):not(.tv3-input), [contenteditable="true"]:not(.tv3-workspace *)',
        )
        if (composer && !composer.id && !composer.closest('.tv3-workspace, .tv3-modal, .tv3-sidebar')) {
          composer.id = 'send_textarea'
          composer.dataset.tv3StComposer = '1'
          this.stampedTextareaEl = composer
        }
      }
      if (!document.getElementById('send_but')) {
        const sendBtn = document.querySelector<HTMLElement>(
          'button[type="submit"]:not(.tv3-btn), button[aria-label*="Send" i]:not(.tv3-btn), button[aria-label*="发送"]:not(.tv3-btn)',
        )
        if (sendBtn && !sendBtn.id && !sendBtn.closest('.tv3-workspace, .tv3-modal, .tv3-sidebar')) {
          sendBtn.id = 'send_but'
          sendBtn.dataset.tv3StSend = '1'
          this.stampedSendBtnEl = sendBtn
        }
      }
    }

    // 4. Reconcile .mes & .mes_text stamps on every message
    const activeRows = new Set<HTMLElement>()
    const activeTexts = new Set<HTMLElement>()
    const nextChat: StChatMessageRecord[] = []

    for (let i = 0; i < combined.length; i++) {
      const { isUser, rowEl, textEl } = combined[i]!
      const speaker = isUser ? userName : charName

      if (!rowEl.classList.contains('mes')) rowEl.classList.add('mes')
      const idxStr = String(i)
      if (rowEl.getAttribute('mesid') !== idxStr) rowEl.setAttribute('mesid', idxStr)
      const isUserStr = isUser ? 'true' : 'false'
      if (rowEl.getAttribute('is_user') !== isUserStr) rowEl.setAttribute('is_user', isUserStr)
      if (rowEl.getAttribute('ch_name') !== speaker) rowEl.setAttribute('ch_name', speaker)
      rowEl.dataset.tv3StMes = '1'
      activeRows.add(rowEl)
      this.stampedMesRows.add(rowEl)

      if (!textEl.classList.contains('mes_text')) textEl.classList.add('mes_text')
      textEl.dataset.tv3StMestext = '1'
      activeTexts.add(textEl)
      this.stampedMesTexts.add(textEl)

      const mesText = extractCleanText(textEl)
      nextChat.push({
        name: speaker,
        is_user: isUser,
        is_system: false,
        mes: mesText,
        send_date: '',
        swipe_id: 0,
        swipes: [mesText],
        extra: {},
      })
    }

    // Clean up any stale/disconnected rows
    for (const oldRow of Array.from(this.stampedMesRows)) {
      if (!activeRows.has(oldRow)) {
        this.unmarkRow(oldRow)
        this.stampedMesRows.delete(oldRow)
      }
    }
    for (const oldText of Array.from(this.stampedMesTexts)) {
      if (!activeTexts.has(oldText)) {
        this.unmarkText(oldText)
        this.stampedMesTexts.delete(oldText)
      }
    }

    // Mutate `liveChat` in-place so existing array references (e.g. `const { chat } = SillyTavern.getContext()`) stay live!
    if (nextChat.length > 0 || this.lastSessionId !== detail.sessionId) {
      this.liveChat.splice(0, this.liveChat.length, ...nextChat)
    }

    // 5. Emit ST lifecycle events on session change / new message arrival
    const sessionChanged = this.lastSessionId !== detail.sessionId
    if (sessionChanged) {
      this.lastSessionId = detail.sessionId
      this.lastMessageCount = this.liveChat.length
      emitEvent?.(TAVERN_EXT_EVENT_TYPES.CHAT_CHANGED, detail.sessionId)
    } else if (this.liveChat.length > this.lastMessageCount) {
      const lastIdx = this.liveChat.length - 1
      const lastMsg = this.liveChat[lastIdx]
      this.lastMessageCount = this.liveChat.length
      if (lastMsg && !lastMsg.is_user) {
        emitEvent?.(TAVERN_EXT_EVENT_TYPES.MESSAGE_RECEIVED, lastIdx)
      }
    }
  }

  private unmarkRow(el: HTMLElement): void {
    try {
      if (el.dataset.tv3StMes === '1') {
        el.classList.remove('mes')
        el.removeAttribute('mesid')
        el.removeAttribute('is_user')
        el.removeAttribute('ch_name')
        delete el.dataset.tv3StMes
      }
    } catch {
      // ignore detached element errors
    }
  }

  private unmarkText(el: HTMLElement): void {
    try {
      if (el.dataset.tv3StMestext === '1') {
        el.classList.remove('mes_text')
        delete el.dataset.tv3StMestext
      }
    } catch {
      // ignore
    }
  }

  private clearContainerIds(): void {
    if (this.stampedChatEl) {
      if (this.stampedChatEl.dataset.tv3StChat === '1') {
        if (this.stampedChatEl.id === 'chat') this.stampedChatEl.removeAttribute('id')
        delete this.stampedChatEl.dataset.tv3StChat
      }
      this.stampedChatEl = null
    }
    if (this.stampedSheldEl) {
      if (this.stampedSheldEl.dataset.tv3StSheld === '1') {
        if (this.stampedSheldEl.id === 'sheld') this.stampedSheldEl.removeAttribute('id')
        delete this.stampedSheldEl.dataset.tv3StSheld
      }
      this.stampedSheldEl = null
    }
  }

  private clearComposerIds(): void {
    if (this.stampedTextareaEl) {
      if (this.stampedTextareaEl.dataset.tv3StComposer === '1') {
        if (this.stampedTextareaEl.id === 'send_textarea') this.stampedTextareaEl.removeAttribute('id')
        delete this.stampedTextareaEl.dataset.tv3StComposer
      }
      this.stampedTextareaEl = null
    }
    if (this.stampedSendBtnEl) {
      if (this.stampedSendBtnEl.dataset.tv3StSend === '1') {
        if (this.stampedSendBtnEl.id === 'send_but') this.stampedSendBtnEl.removeAttribute('id')
        delete this.stampedSendBtnEl.dataset.tv3StSend
      }
      this.stampedSendBtnEl = null
    }
  }

  /**
   * Completely remove every stamped ST class/attribute/id (called when leaving Tavern session
   * into a normal coding session or on plugin teardown).
   */
  clear(): void {
    for (const el of this.stampedMesRows) this.unmarkRow(el)
    this.stampedMesRows.clear()
    for (const el of this.stampedMesTexts) this.unmarkText(el)
    this.stampedMesTexts.clear()
    this.clearContainerIds()
    this.clearComposerIds()
    this.liveChat.length = 0
    this.lastSessionId = null
    this.lastMessageCount = 0
  }
}

export const stChatDomBridge = new StChatDomBridge()
