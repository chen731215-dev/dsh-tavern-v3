/**
 * Lightweight useSyncExternalStore singleton store for dsh-tavern v3.
 *
 * Session identity flows cleanly from DSH slot props (`sessionId`) —
 * zero fetch/XHR monkey-patching.
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { BootstrapPayload, GalleryImageRecord, SessionDetailResponse } from '../core/api-contract'
import { api } from './api'
import type { ToastItem } from './components/ui'

export type WorkspaceTabId =
  | 'cards'
  | 'worldbooks'
  | 'presets'
  | 'personas'
  | 'rules'
  | 'inspector'
  | 'guide'
export type RulesSubTabId = 'regex' | 'render' | 'summary' | 'comfyui' | 'extensions' | 'integration'

export interface DshInputActionsLike {
  setDraft?: (text: string) => void
  captureInsertion?: () => unknown
  insertText?: (text: string, span: unknown) => boolean
  submit?: () => void
}

export interface IllustrateStudioRequest {
  sessionId: string
  messageText?: string
  messageSig?: string
  initialMode?: 'single' | 'batch' | 'grid4' | 'grid9'
}

export interface MediaPreviewRequest {
  sessionId: string
  item: GalleryImageRecord
  initialPanel?: 'none' | 'edit' | 'video'
}

export interface TavernStoreState {
  bootstrap: BootstrapPayload | null
  loading: boolean
  error: string | null
  sessions: Map<string, SessionDetailResponse>
  sessionLoading: Set<string>
  sessionErrors: Map<string, string>
  galleries: Map<string, GalleryImageRecord[]>
  activeSessionId: string | null
  bindingModalSessionId: string | null
  illustrateStudio: IllustrateStudioRequest | null
  mediaPreview: MediaPreviewRequest | null
  workspaceTab: WorkspaceTabId
  rulesSubTab: RulesSubTabId
  toasts: ToastItem[]
}

interface HostBridge {
  openWorkspaceTab?: (tab?: WorkspaceTabId, rulesSub?: RulesSubTabId) => void
  openConversation?: () => void
  openRightSidebar?: () => void
}

class TavernStore {
  private state: TavernStoreState = {
    bootstrap: null,
    loading: false,
    error: null,
    sessions: new Map(),
    sessionLoading: new Set(),
    sessionErrors: new Map(),
    galleries: new Map(),
    activeSessionId: null,
    bindingModalSessionId: null,
    illustrateStudio: null,
    mediaPreview: null,
    workspaceTab: 'cards',
    rulesSubTab: 'regex',
    toasts: [],
  }

  private listeners = new Set<() => void>()
  private bootstrapPromise: Promise<BootstrapPayload | null> | null = null
  private cardPromises = new Map<string, Promise<BootstrapPayload['cards'][number] | null>>()
  private worldbookPromises = new Map<string, Promise<BootstrapPayload['worldbooks'][number] | null>>()
  private presetPromises = new Map<string, Promise<BootstrapPayload['presets'][number] | null>>()
  private sessionPromises = new Map<string, Promise<SessionDetailResponse | null>>()
  private galleryPromises = new Map<string, Promise<GalleryImageRecord[]>>()
  private inputActionsBySession = new Map<string, DshInputActionsLike>()
  private hostBridge: HostBridge = {}
  private toastSeq = 0

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): TavernStoreState => this.state

  private emit(patch: Partial<TavernStoreState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) {
      try {
        fn()
      } catch {
        // Ignore subscriber error
      }
    }
  }

  setHostBridge(bridge: HostBridge): void {
    this.hostBridge = { ...this.hostBridge, ...bridge }
  }

  openWorkspaceTab(tab?: WorkspaceTabId, rulesSub?: RulesSubTabId): void {
    const patch: Partial<TavernStoreState> = {}
    if (tab && this.state.workspaceTab !== tab) patch.workspaceTab = tab
    if (rulesSub && this.state.rulesSubTab !== rulesSub) patch.rulesSubTab = rulesSub
    if (Object.keys(patch).length > 0) {
      this.emit(patch)
    }
    this.hostBridge.openWorkspaceTab?.(tab, rulesSub)
  }

  openConversation(): void {
    this.hostBridge.openConversation?.()
  }

  openRightSidebar(): void {
    this.hostBridge.openRightSidebar?.()
  }

  openBindingModal(sessionId?: string | null): void {
    const sid = (sessionId && sessionId.trim()) || this.state.activeSessionId
    if (!sid) return
    this.emit({ bindingModalSessionId: sid })
    if (!this.state.sessions.has(sid)) {
      void this.loadSession(sid)
    }
  }

  closeBindingModal(): void {
    if (this.state.bindingModalSessionId !== null) {
      this.emit({ bindingModalSessionId: null })
    }
  }

  openIllustrateStudio(req: IllustrateStudioRequest): void {
    if (!req.sessionId) return
    this.emit({ illustrateStudio: req })
    if (!this.state.sessions.has(req.sessionId)) {
      void this.loadSession(req.sessionId)
    }
  }

  closeIllustrateStudio(): void {
    if (this.state.illustrateStudio !== null) {
      this.emit({ illustrateStudio: null })
    }
  }

  openMediaPreview(req: MediaPreviewRequest): void {
    if (!req.sessionId || !req.item) return
    this.emit({ mediaPreview: req })
  }

  closeMediaPreview(): void {
    if (this.state.mediaPreview !== null) {
      this.emit({ mediaPreview: null })
    }
  }

  setWorkspaceTab(tab: WorkspaceTabId, rulesSub?: RulesSubTabId): void {
    const patch: Partial<TavernStoreState> = {}
    if (this.state.workspaceTab !== tab) patch.workspaceTab = tab
    if (rulesSub && this.state.rulesSubTab !== rulesSub) patch.rulesSubTab = rulesSub
    if (Object.keys(patch).length > 0) {
      this.emit(patch)
    }
  }

  setRulesSubTab(sub: RulesSubTabId): void {
    if (this.state.rulesSubTab !== sub) {
      this.emit({ rulesSubTab: sub })
    }
  }

  setActiveSessionId(sessionId: string | null): void {
    const clean = sessionId && sessionId.trim() ? sessionId.trim() : null
    if (this.state.activeSessionId !== clean) {
      this.emit({ activeSessionId: clean })
    }
    if (clean && !this.state.sessions.has(clean)) {
      void this.loadSession(clean)
    }
  }

  getActiveSessionDetail(): SessionDetailResponse | null {
    const sid = this.state.activeSessionId
    return sid ? this.state.sessions.get(sid) ?? null : null
  }

  registerInputActions(sessionId: string, actions: DshInputActionsLike | null | undefined): () => void {
    if (!sessionId || !actions) return () => {}
    this.inputActionsBySession.set(sessionId, actions)
    return () => {
      if (this.inputActionsBySession.get(sessionId) === actions) {
        this.inputActionsBySession.delete(sessionId)
      }
    }
  }

  /**
   * Deliver text into the composer AND submit it immediately (story options /
   * card commands should advance the plot with one tap, not require a second
   * manual send). Returns 'sent' when the host InputActions submitted, 'filled'
   * when only insertion succeeded (host without submit support), else 'failed'.
   */
  deliverTextAndSend(text: string, sessionId?: string | null): 'sent' | 'filled' | 'failed' {
    const ok = this.deliverTextToComposer(text, sessionId, true)
    if (!ok) return 'failed'
    const sid = sessionId || this.state.activeSessionId
    const actions = sid ? this.inputActionsBySession.get(sid) : undefined
    if (actions && typeof actions.submit === 'function') {
      try {
        actions.submit()
        return 'sent'
      } catch {
        return 'filled'
      }
    }
    return 'filled'
  }

  /**
   * Trigger regeneration cleanly:
   *  1. Prefer DSH's native Regenerate / Retry button on the latest assistant turn or error card.
   *  2. Fall back to re-sending the last user message via DSH's official Lexical `inputActions`.
   */
  triggerRegenerate(
    sessionId?: string | null,
    lastUserMessage?: string | null,
  ): 'native' | 'sent' | 'filled' | 'failed' {
    if (typeof document !== 'undefined') {
      const excluded =
        '.tv3-workspace, .tv3-sidebar, .tv3-modal, .tv3-hero, .tv3-hero-compact, .tv3-stream-banner, .tv3-toast-host'
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button:not([disabled])'))
      const matchRe = /(?:重新生成|重试|\bregenerate\b|\bretry\b)/i
      const exactTextRe = /^(?:重新生成|重试|regenerate|retry)$/i
      let nativeBtn: HTMLButtonElement | null = null
      for (let i = buttons.length - 1; i >= 0; i--) {
        const btn = buttons[i]!
        if (btn.closest(excluded)) continue
        if (btn.offsetParent === null) continue
        const meta = [
          btn.getAttribute('aria-label') || '',
          btn.getAttribute('title') || '',
          btn.getAttribute('data-action') || '',
          btn.getAttribute('data-testid') || '',
        ].join(' ')
        const label = (btn.textContent || '').trim()
        if (matchRe.test(meta) || exactTextRe.test(label)) {
          nativeBtn = btn
          break
        }
      }
      if (nativeBtn) {
        try {
          nativeBtn.click()
          return 'native'
        } catch {
          // Fall through to composer re-send
        }
      }
    }

    const prompt = (lastUserMessage || '').trim() || '请重新生成上一轮回复。'
    return this.deliverTextAndSend(prompt, sessionId)
  }

  /** Seamlessly continue a truncated assistant response. */
  triggerContinue(sessionId?: string | null): 'sent' | 'filled' | 'failed' {
    return this.deliverTextAndSend(
      '请紧接上文被截断的位置自然继续，不要重复前文内容。',
      sessionId,
    )
  }

  /**
   * Deliver text cleanly into the active DSH composer (Lexical InputActions first,
   * falling back to focused `[contenteditable="true"]` insertion).
   */
  deliverTextToComposer(text: string, sessionId?: string | null, replace = false): boolean {
    const clean = String(text ?? '')
    if (!clean.trim()) return false
    const sid = sessionId || this.state.activeSessionId
    const actions = sid ? this.inputActionsBySession.get(sid) : undefined

    if (actions) {
      try {
        if (replace && typeof actions.setDraft === 'function') {
          actions.setDraft(clean)
          return true
        }
        if (typeof actions.captureInsertion === 'function' && typeof actions.insertText === 'function') {
          const span = actions.captureInsertion()
          if (actions.insertText(clean, span)) return true
        }
        if (typeof actions.setDraft === 'function') {
          actions.setDraft(clean)
          return true
        }
      } catch {
        // Fall through to DOM insertion
      }
    }

    if (typeof document === 'undefined') return false
    const editables = Array.from(document.querySelectorAll<HTMLElement>('[contenteditable="true"]'))
    const target = editables.find((el) => el.offsetParent !== null && !el.closest('.tv3-modal')) ?? editables[0]
    if (target) {
      try {
        target.focus()
        if (replace) {
          const sel = window.getSelection()
          const range = document.createRange()
          range.selectNodeContents(target)
          sel?.removeAllRanges()
          sel?.addRange(range)
        }
        if (document.execCommand('insertText', false, clean)) {
          return true
        }
        target.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: clean, bubbles: true, cancelable: true }))
        return true
      } catch {
        // Fall through to textarea
      }
    }

    const ta = document.querySelector<HTMLTextAreaElement>('textarea:not(.tv3-textarea)')
    if (ta) {
      ta.focus()
      const nextVal = replace ? clean : ta.value ? `${ta.value}\n${clean}` : clean
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      if (setter) setter.call(ta, nextVal)
      else ta.value = nextVal
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    }

    return false
  }

  toast(text: string, kind: ToastItem['kind'] = 'info'): void {
    const id = `tv3-t-${++this.toastSeq}`
    const next = [...this.state.toasts.slice(-3), { id, text, kind }]
    this.emit({ toasts: next })
    window.setTimeout(() => {
      this.dismissToast(id)
    }, 3400)
  }

  dismissToast(id: string): void {
    if (!this.state.toasts.some((t) => t.id === id)) return
    this.emit({ toasts: this.state.toasts.filter((t) => t.id !== id) })
  }

  async loadBootstrap(force = false): Promise<BootstrapPayload | null> {
    if (!force && this.state.bootstrap) return this.state.bootstrap
    if (this.bootstrapPromise) return this.bootstrapPromise

    this.emit({ loading: true, error: null })
    this.bootstrapPromise = api
      .bootstrap(true)
      .then((data) => {
        // Preserve already-hydrated full items across refreshes when their updatedAt is unchanged.
        const prev = this.state.bootstrap
        const merged: BootstrapPayload = prev
          ? {
              ...data,
              cards: data.cards.map((c) => {
                if (!c.lite) return c
                const old = prev.cards.find((o) => o.id === c.id)
                return old && !old.lite && old.updatedAt === c.updatedAt ? old : c
              }),
              worldbooks: data.worldbooks.map((w) => {
                if (!w.lite) return w
                const old = prev.worldbooks.find((o) => o.id === w.id)
                return old && !old.lite && old.updatedAt === w.updatedAt ? old : w
              }),
              presets: data.presets.map((p) => {
                if (!p.lite) return p
                const old = prev.presets.find((o) => o.id === p.id)
                return old && !old.lite && old.updatedAt === p.updatedAt ? old : p
              }),
            }
          : data
        this.emit({ bootstrap: merged, loading: false, error: null })
        return merged
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        this.emit({ loading: false, error: msg })
        return null
      })
      .finally(() => {
        this.bootstrapPromise = null
      })

    return this.bootstrapPromise
  }

  async refreshAll(): Promise<void> {
    await this.loadBootstrap(true)
    const sid = this.state.activeSessionId
    if (sid) {
      // Refresh active session in background so workspace saves/imports never stall on heavy sessions
      void this.loadSession(sid, true)
    }
  }

  upsertCard(card: BootstrapPayload['cards'][number]): void {
    const cur = this.state.bootstrap
    if (!cur) return
    const idx = cur.cards.findIndex((c) => c.id === card.id)
    const nextCards =
      idx >= 0 ? cur.cards.map((c, i) => (i === idx ? card : c)) : [...cur.cards, card]
    this.emit({ bootstrap: { ...cur, cards: nextCards } })
  }

  async ensureCardFull(id: string): Promise<BootstrapPayload['cards'][number] | null> {
    const existing = this.state.bootstrap?.cards.find((c) => c.id === id)
    if (existing && !existing.lite) return existing
    const inflight = this.cardPromises.get(id)
    if (inflight) return inflight
    const p = api
      .getCard(id)
      .then((full) => {
        this.upsertCard(full)
        return full
      })
      .catch(() => existing ?? null)
      .finally(() => {
        this.cardPromises.delete(id)
      })
    this.cardPromises.set(id, p)
    return p
  }

  async ensureWorldbookFull(id: string): Promise<BootstrapPayload['worldbooks'][number] | null> {
    const existing = this.state.bootstrap?.worldbooks.find((w) => w.id === id)
    if (existing && !existing.lite) return existing
    const inflight = this.worldbookPromises.get(id)
    if (inflight) return inflight
    const p = api
      .getWorldbook(id)
      .then((full) => {
        this.upsertWorldbook(full)
        return full
      })
      .catch(() => existing ?? null)
      .finally(() => {
        this.worldbookPromises.delete(id)
      })
    this.worldbookPromises.set(id, p)
    return p
  }

  async ensurePresetFull(id: string): Promise<BootstrapPayload['presets'][number] | null> {
    const existing = this.state.bootstrap?.presets.find((p) => p.id === id)
    if (existing && !existing.lite) return existing
    const inflight = this.presetPromises.get(id)
    if (inflight) return inflight
    const p = api
      .getPreset(id)
      .then((full) => {
        this.upsertPreset(full)
        return full
      })
      .catch(() => existing ?? null)
      .finally(() => {
        this.presetPromises.delete(id)
      })
    this.presetPromises.set(id, p)
    return p
  }

  upsertPreset(preset: BootstrapPayload['presets'][number]): void {
    const cur = this.state.bootstrap
    if (!cur) return
    const idx = cur.presets.findIndex((p) => p.id === preset.id)
    const nextPresets =
      idx >= 0
        ? cur.presets.map((p, i) => (i === idx ? preset : p))
        : [...cur.presets, preset]
    this.emit({ bootstrap: { ...cur, presets: nextPresets } })
  }

  upsertWorldbook(book: BootstrapPayload['worldbooks'][number]): void {
    const cur = this.state.bootstrap
    if (!cur) return
    const idx = cur.worldbooks.findIndex((w) => w.id === book.id)
    const nextBooks =
      idx >= 0
        ? cur.worldbooks.map((w, i) => (i === idx ? book : w))
        : [...cur.worldbooks, book]
    this.emit({ bootstrap: { ...cur, worldbooks: nextBooks } })
  }

  patchWorldbookMeta(
    bookId: string,
    patch: Partial<Pick<BootstrapPayload['worldbooks'][number], 'name' | 'description' | 'enabled' | 'triggerMode' | 'updatedAt'>>,
  ): void {
    const cur = this.state.bootstrap
    if (!cur) return
    const idx = cur.worldbooks.findIndex((w) => w.id === bookId)
    if (idx < 0) return
    const nextBooks = cur.worldbooks.map((w, i) => (i === idx ? { ...w, ...patch } : w))
    this.emit({ bootstrap: { ...cur, worldbooks: nextBooks } })
  }

  patchWorldbookEntry(
    bookId: string,
    entryId: string,
    patch: Partial<BootstrapPayload['worldbooks'][number]['entries'][number]>,
    updatedAt?: number,
  ): void {
    const cur = this.state.bootstrap
    if (!cur) return
    const idx = cur.worldbooks.findIndex((w) => w.id === bookId)
    if (idx < 0) return
    const target = cur.worldbooks[idx]!
    const nextEntries = target.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e))
    const nextBook = {
      ...target,
      entries: nextEntries,
      ...(typeof updatedAt === 'number' ? { updatedAt } : {}),
    }
    const nextBooks = cur.worldbooks.map((w, i) => (i === idx ? nextBook : w))
    this.emit({ bootstrap: { ...cur, worldbooks: nextBooks } })
  }

  setSessionDetail(detail: SessionDetailResponse): void {
    const nextMap = new Map(this.state.sessions)
    nextMap.set(detail.sessionId, detail)
    this.emit({ sessions: nextMap })
  }

  setGalleryImages(sessionId: string, images: GalleryImageRecord[]): void {
    const next = new Map(this.state.galleries)
    next.set(sessionId, images)
    this.emit({ galleries: next })
  }

  prependGalleryImage(sessionId: string, image: GalleryImageRecord): void {
    const cur = this.state.galleries.get(sessionId) ?? []
    const nextList = [image, ...cur.filter((i) => i.id !== image.id)]
    this.setGalleryImages(sessionId, nextList)
  }

  async loadGallery(sessionId: string, force = false): Promise<GalleryImageRecord[]> {
    if (!sessionId) return []
    if (!force && this.state.galleries.has(sessionId)) {
      return this.state.galleries.get(sessionId) ?? []
    }
    const pending = this.galleryPromises.get(sessionId)
    if (pending) return pending
    const p = api
      .getSessionGallery(sessionId)
      .then((res) => {
        this.setGalleryImages(sessionId, res.images)
        return res.images
      })
      .catch(() => this.state.galleries.get(sessionId) ?? [])
      .finally(() => {
        this.galleryPromises.delete(sessionId)
      })
    this.galleryPromises.set(sessionId, p)
    return p
  }

  async loadSession(sessionId: string, force = false): Promise<SessionDetailResponse | null> {
    if (!sessionId) return null
    if (!force && this.state.sessions.has(sessionId)) {
      return this.state.sessions.get(sessionId) ?? null
    }
    const pending = this.sessionPromises.get(sessionId)
    if (pending) return pending

    const loadingSet = new Set(this.state.sessionLoading)
    loadingSet.add(sessionId)
    const clearedErrors = new Map(this.state.sessionErrors)
    clearedErrors.delete(sessionId)
    this.emit({ sessionLoading: loadingSet, sessionErrors: clearedErrors })

    const p = api
      .getSessionDetail(sessionId)
      .then((detail) => {
        const nextMap = new Map(this.state.sessions)
        nextMap.set(sessionId, detail)
        const nextLoading = new Set(this.state.sessionLoading)
        nextLoading.delete(sessionId)
        const nextErrors = new Map(this.state.sessionErrors)
        nextErrors.delete(sessionId)
        this.emit({ sessions: nextMap, sessionLoading: nextLoading, sessionErrors: nextErrors })
        return detail
      })
      .catch((err: unknown) => {
        const nextLoading = new Set(this.state.sessionLoading)
        nextLoading.delete(sessionId)
        const nextErrors = new Map(this.state.sessionErrors)
        nextErrors.set(sessionId, err instanceof Error ? err.message : String(err))
        this.emit({ sessionLoading: nextLoading, sessionErrors: nextErrors })
        return null
      })
      .finally(() => {
        this.sessionPromises.delete(sessionId)
      })

    this.sessionPromises.set(sessionId, p)
    return p
  }
}

export const tavernStore = new TavernStore()

export function useTavernStore(): TavernStoreState {
  return useSyncExternalStore(tavernStore.subscribe, tavernStore.getSnapshot, tavernStore.getSnapshot)
}

export function useBootstrap() {
  const state = useTavernStore()

  useEffect(() => {
    if (!state.bootstrap && !state.loading && !state.error) {
      void tavernStore.loadBootstrap()
    }
  }, [state.bootstrap, state.loading, state.error])

  const refresh = useCallback(() => tavernStore.loadBootstrap(true), [])

  return {
    bootstrap: state.bootstrap,
    loading: state.loading,
    error: state.error,
    refresh,
  }
}

export function useSessionDetail(sessionId: string | null | undefined) {
  const state = useTavernStore()
  const cleanId = sessionId && sessionId.trim() ? sessionId.trim() : null

  useEffect(() => {
    if (cleanId) {
      tavernStore.setActiveSessionId(cleanId)
      const snap = tavernStore.getSnapshot()
      if (!snap.sessions.has(cleanId) && !snap.sessionLoading.has(cleanId) && !snap.sessionErrors.has(cleanId)) {
        void tavernStore.loadSession(cleanId)
      }
    }
  }, [cleanId])

  const refresh = useCallback(
    () => (cleanId ? tavernStore.loadSession(cleanId, true) : Promise.resolve(null)),
    [cleanId],
  )

  return {
    sessionId: cleanId,
    detail: cleanId ? state.sessions.get(cleanId) ?? null : null,
    loading: cleanId ? state.sessionLoading.has(cleanId) : false,
    error: cleanId ? state.sessionErrors.get(cleanId) ?? null : null,
    refresh,
  }
}
