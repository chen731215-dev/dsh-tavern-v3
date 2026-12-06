/**
 * Layer 3 — dsh-go native adapter (NA v1, built-in).
 *
 * Mounts ONLY when the host provides the `dshGo` bridge service (dsh-go local
 * engine). On ordinary web/desktop hosts the sub-inject never fires and the
 * plugin behaves exactly as before — routes, prompt hooks and web client are
 * untouched.
 *
 * CRITICAL (dsh-go docs/plugins/slots.md):
 *   - write `ctx.inject(['dshGo'], …)` — NOT `['dshGo?']`, NOT top-level inject;
 *     a top-level required inject would keep the WHOLE plugin from mounting on
 *     hosts without the bridge.
 *
 * Data flow: view functions read LibraryStore/SessionStore directly (no HTTP
 * round-trip); actions return whitelisted effects; the strip polls cheap store
 * reads every 3 s (bridge diffs & rate-limits emits).
 */

import {
  buildCardsView,
  buildGreetingsView,
  buildSessionView,
  buildStripText,
  buildVarsView,
  clampText,
  fitViewBudget,
  L,
  type DshGoActionHandler,
  type DshGoActionResult,
  type DshGoCaps,
  type DshGoEvent,
  type DshGoScope,
  type DshGoService,
  type DshGoView,
  type DshGoViewFn,
  type DshGoViewNode,
} from '../core/dshgo/index'
import {
  expandMacros,
  getCardGreetings,
  stripGreetingEnvelopes,
  type MacroContext,
  type SessionBinding,
} from '../core/index'
import {
  appendPluginLog,
  getCtxService,
  sanitizeId,
  type LibraryStore,
  type SessionStore,
  type TavernPaths,
} from '../storage/index'
import { resolveEffectiveBinding, resolveSessionResources, type ResolvedSessionResources } from './session-resolver'
import type { CordisLikeContext } from './index'

export interface DshGoDeps {
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
}

const STRIP_POLL_MS = 3000
const INSERT_MAX = 2000
const COPY_MAX = 8000

/** Register the native adapter; returns a disposer. Never throws. */
export function registerDshGo(ctx: CordisLikeContext, deps: DshGoDeps): () => void {
  const disposers: Array<() => void> = []

  const mount = (subCtx: CordisLikeContext): void => {
    const svc = getCtxService<DshGoService>(subCtx, 'dshGo')
    if (
      !svc ||
      typeof svc.on !== 'function' ||
      typeof svc.strip !== 'function' ||
      typeof svc.panel !== 'function'
    ) {
      return
    }
    try {
      disposers.push(wireDshGo(svc, subCtx, deps))
    } catch (err) {
      appendPluginLog(deps.paths, 'ERROR', 'dshGo wiring failed; web UI unaffected', err)
    }
  }

  try {
    if (typeof ctx.inject === 'function') {
      const off = ctx.inject(['dshGo'], (subCtx) => mount(subCtx))
      if (typeof off === 'function') disposers.push(off as () => void)
    } else {
      // Mock contexts without inject (unit tests): probe the service directly.
      mount(ctx)
    }
  } catch (err) {
    appendPluginLog(deps.paths, 'WARN', 'ctx.inject(dshGo) failed; native adapter dormant', err)
  }

  return () => {
    while (disposers.length > 0) {
      const fn = disposers.pop()
      try {
        fn?.()
      } catch {
        // ignore disposal errors
      }
    }
  }
}

function wireDshGo(svc: DshGoService, ctx: CordisLikeContext, deps: DshGoDeps): () => void {
  const { paths, libraryStore, sessionStore } = deps
  const timers = new Set<ReturnType<typeof setInterval>>()
  const cardPages = new Map<string, number>()

  const log = (level: 'WARN' | 'ERROR', message: string, err?: unknown): void => {
    try {
      appendPluginLog(paths, level, message, err)
    } catch {
      // logging must never break a callback
    }
  }

  const sidOf = (scope: DshGoScope): string => {
    const raw = typeof scope?.sessionId === 'string' ? scope.sessionId.trim() : ''
    if (!raw) return ''
    try {
      return sanitizeId(raw)
    } catch {
      return ''
    }
  }

  const le = (event: DshGoEvent | undefined, zh: string, en: string): string =>
    L({ locale: event?.locale }, zh, en)

  const readSession = (sid: string): { binding: SessionBinding; resources: ResolvedSessionResources } => {
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
    return { binding, resources: resolveSessionResources(binding, libraryStore) }
  }

  const macroCtx = (resources: ResolvedSessionResources): MacroContext => ({
    user: resources.persona?.name || '用户',
    char: resources.card?.name || '角色',
    persona: resources.persona?.description || '',
  })

  const preparedGreeting = (resources: ResolvedSessionResources, index: number): string => {
    const greetings = getCardGreetings(resources.card)
    if (greetings.length === 0) return ''
    const i = ((Math.floor(index) % greetings.length) + greetings.length) % greetings.length
    return stripGreetingEnvelopes(expandMacros(greetings[i] ?? '', macroCtx(resources)))
  }

  const safeView = (fn: DshGoViewFn): DshGoViewFn => (scope, caps) => {
    try {
      return fitViewBudget(fn(scope, caps))
    } catch (err) {
      log('ERROR', 'dshGo view failed', err)
      return {
        type: 'stack',
        v: 1,
        children: [
          { type: 'callout', tone: 'bad', text: L(caps, '面板暂时不可用，请查看插件日志。', 'Panel unavailable; see plugin log.') },
        ],
      }
    }
  }

  const safeAction = (fn: DshGoActionHandler): DshGoActionHandler => (scope, event) => {
    try {
      return fn(scope, event)
    } catch (err) {
      log('ERROR', `dshGo action failed: ${event?.action ?? event?.id ?? '?'}`, err)
      return { toast: le(event, '操作失败，请查看插件日志', 'Action failed; see plugin log') }
    }
  }

  const insertGreeting = (sid: string, event: DshGoEvent): DshGoActionResult => {
    if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
    const { binding, resources } = readSession(sid)
    const greetings = getCardGreetings(resources.card)
    if (greetings.length === 0) return { toast: le(event, '当前卡没有开场白', 'No greetings on card') }
    const index = Math.min(Math.max(0, binding.greetingIndex), greetings.length - 1)
    const text = preparedGreeting(resources, index)
    if (!text.trim()) return { toast: le(event, '开场白为空', 'Empty greeting') }
    if (text.length <= INSERT_MAX) return { insert: text }
    return { copy: clampText(text, COPY_MAX), toast: le(event, '开场白超长，已复制', 'Too long; copied') }
  }

  const toggleBinding = (sid: string, event: DshGoEvent): DshGoActionResult => {
    if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
    const { binding } = readSession(sid)
    const next = !binding.enabled
    sessionStore.saveBinding(sid, { enabled: next })
    const result: Record<string, unknown> = {
      toast: next ? le(event, '酒馆已启用', 'Tavern enabled') : le(event, '酒馆已停用', 'Tavern disabled'),
    }
    // refresh 缺省指向「发起点按的面板」；从输入框胶囊（composer.actions）点按时
    // 没有面板上下文，refresh 会被 App 判为非法效果并报「出错了」。仅在面板内
    // 点按（surface === 'panel'）时才刷新视图；胶囊路径靠状态条轮询自然更新。
    if (event.surface === 'panel') result.refresh = true
    return result
  }

  // ── composer.strip: card name + live variable count (poll cheap reads) ─────
  svc.strip('tavern-strip', (scope, emit, caps) => {
    const sid = sidOf(scope)
    if (!sid) {
      emit({ text: L(caps, '酒馆 · 未启用', 'Tavern off'), icon: 'chat' })
      return
    }
    // Resolve once (may scan session log for preset detection); later polls only
    // touch binding.json / variables.json so large logs are never re-parsed.
    // Hardened: a throw here would count as a bridge violation, so fall back to disabled.
    let cached: SessionBinding
    try {
      cached = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
    } catch (err) {
      log('WARN', 'dshGo strip initial resolve failed; showing disabled', err)
      cached = {
        sessionId: sid, enabled: false, cardId: null, writingPresetId: null,
        disabledWritingModuleIds: [], personaId: null, worldbookIds: [],
        worldbookSelectionExplicit: false, disabledWorldbookEntryIds: [],
        worldbookMode: 'inherit', greetingIndex: 0, authorNote: '', updatedAt: 0,
      }
    }
    const push = (): void => {
      try {
        if (sessionStore.hasBinding(sid)) cached = sessionStore.getBinding(sid)
        const card = cached.cardId ? libraryStore.getCard(cached.cardId) : null
        const varCount = cached.enabled ? Object.keys(sessionStore.getVariables(sid).state).length : 0
        emit({
          text: buildStripText(
            { bound: true, enabled: cached.enabled, cardName: card?.name ?? null, varCount },
            caps,
          ),
          icon: 'chat',
          tone: cached.enabled ? 'info' : 'muted',
        })
      } catch (err) {
        log('WARN', 'dshGo strip push failed', err)
      }
    }
    push()
    const timer = setInterval(push, STRIP_POLL_MS)
    timers.add(timer)
    return () => {
      clearInterval(timer)
      timers.delete(timer)
    }
  })

  // ── panels ──────────────────────────────────────────────────────────────────
  // 每个面板可折叠（默认收起）：v1 无原生折叠组件，用「展开/收起按钮 + 插件自管
  // 状态 + refresh」实现。收起时只剩标题+按钮，聊天弹层因此保持短小；展开看全文。
  const panelExpanded = new Map<string, boolean>()
  const foldToggle = (caps: DshGoCaps, expanded: boolean): DshGoViewNode => ({
    type: 'actions',
    items: [
      {
        label: expanded ? L(caps, '收起', 'Collapse') : L(caps, '展开', 'Expand'),
        action: 'toggle-fold',
        icon: expanded ? 'collapse' : 'expand',
      },
    ],
  })
  const withFold = (
    id: string,
    label: (caps: DshGoCaps) => string,
    spec: { view: DshGoViewFn; actions: Record<string, DshGoActionHandler> },
  ): { view: DshGoViewFn; actions: Record<string, DshGoActionHandler> } => ({
    view: safeView((scope, caps) => {
      const title = label(caps)
      const expanded = panelExpanded.get(id) ?? false
      const full = spec.view(scope, caps)
      if (expanded) {
        return { type: 'stack', v: 1, title, children: [...full.children, foldToggle(caps, true)] }
      }
      return {
        type: 'stack',
        v: 1,
        title,
        children: [{ type: 'text', text: `**${title}**` }, foldToggle(caps, false)],
      }
    }),
    actions: {
      'toggle-fold': safeAction(() => {
        panelExpanded.set(id, !(panelExpanded.get(id) ?? false))
        return { refresh: true }
      }),
      ...spec.actions,
    },
  })

  svc.panel('tavern-session', withFold(
    'tavern-session',
    (caps) => L(caps, '酒馆会话', 'Tavern session'),
    {
    view: safeView((scope, caps) => {
      const sid = sidOf(scope)
      if (!sid) {
        return buildSessionView(
          { hasSession: false, enabled: false, cardName: null, presetName: null, personaName: null, worldbookCount: 0, varCount: 0, memoryCount: 0, greetingCount: 0, greetingIndex: 0, regexCount: 0 },
          caps,
        )
      }
      const { binding, resources } = readSession(sid)
      const vars = sessionStore.getVariables(sid, resources.card?.initvarData ?? null)
      const memory = sessionStore.getMemory(sid)
      const greetings = getCardGreetings(resources.card)
      return buildSessionView(
        {
          hasSession: true,
          enabled: binding.enabled,
          cardName: resources.card?.name ?? null,
          presetName: resources.writingPreset?.name ?? null,
          personaName: resources.persona?.name ?? null,
          worldbookCount: resources.worldbooks.length,
          varCount: Object.keys(vars.state).length,
          memoryCount: memory.items.length,
          greetingCount: greetings.length,
          greetingIndex: binding.greetingIndex,
          regexCount: resources.activeRegexRules.length,
        },
        caps,
      )
    }),
    actions: {
      toggle: safeAction((scope, event) => toggleBinding(sidOf(scope), event)),
      'open-cards': safeAction(() => ({ open: 'panel:tavern-cards' })),
      'open-vars': safeAction(() => ({ open: 'panel:tavern-vars' })),
      'open-greetings': safeAction(() => ({ open: 'panel:tavern-greetings' })),
    },
  }))

  svc.panel('tavern-cards', withFold(
    'tavern-cards',
    (caps) => L(caps, '角色卡', 'Cards'),
    {
    view: safeView((scope, caps) => {
      const sid = sidOf(scope)
      const cards = libraryStore.listCards().slice().sort((a, b) => b.updatedAt - a.updatedAt)
      const binding = sid ? readSession(sid).binding : null
      const boundCard = binding?.cardId ? libraryStore.getCard(binding.cardId) : null
      return buildCardsView(
        {
          hasSession: !!sid,
          boundCardId: binding?.cardId ?? null,
          boundCardName: boundCard?.name ?? null,
          cards: cards.map((c) => ({
            id: c.id,
            name: c.name,
            tags: c.tags ?? [],
            description: c.description ?? '',
            greetingCount: getCardGreetings(c).length,
          })),
          page: cardPages.get(sid || '(global)') ?? 0,
        },
        caps,
      )
    }),
    actions: {
      bind: safeAction((scope, event) => {
        const sid = sidOf(scope)
        if (!sid) return { toast: le(event, '请在对话中绑定', 'Open from a session') }
        const card = libraryStore.getCard(String(event.value?.cardId ?? ''))
        if (!card) return { toast: le(event, '角色卡不存在', 'Card not found') }
        // Never force-enable: respect an explicit disable (zero-intervention rule).
        sessionStore.saveBinding(sid, { cardId: card.id })
        return { toast: le(event, `已绑定「${clampText(card.name, 30)}」`, 'Card bound'), refresh: true }
      }),
      'page-prev': safeAction((scope) => {
        const key = sidOf(scope) || '(global)'
        cardPages.set(key, Math.max(0, (cardPages.get(key) ?? 0) - 1))
        return { refresh: true }
      }),
      'page-next': safeAction((scope) => {
        const key = sidOf(scope) || '(global)'
        cardPages.set(key, (cardPages.get(key) ?? 0) + 1)
        return { refresh: true }
      }),
    },
  }))

  svc.panel('tavern-vars', withFold(
    'tavern-vars',
    (caps) => L(caps, '会话变量', 'Variables'),
    {
    view: safeView((scope, caps) => {
      const sid = sidOf(scope)
      if (!sid) {
        return buildVarsView({ hasSession: false, state: {}, lastDiffs: [], revision: 0, canReset: false }, caps)
      }
      const { binding, resources } = readSession(sid)
      const vars = sessionStore.getVariables(sid, resources.card?.initvarData ?? null)
      return buildVarsView(
        {
          hasSession: true,
          state: vars.state,
          lastDiffs: vars.lastDiffs,
          revision: vars.revision,
          canReset: binding.enabled && !!resources.card?.initvarData,
        },
        caps,
      )
    }),
    actions: {
      'reset-vars': safeAction((scope, event) => {
        const sid = sidOf(scope)
        if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
        if (event.value?.confirmed !== true) return undefined
        const { resources } = readSession(sid)
        sessionStore.resetToInitvar(sid, resources.card?.initvarData ?? null)
        return { toast: le(event, '已重置为卡初值', 'Reset to initvar'), refresh: true }
      }),
    },
  }))

  svc.panel('tavern-greetings', withFold(
    'tavern-greetings',
    (caps) => L(caps, '开场白', 'Greetings'),
    {
    view: safeView((scope, caps) => {
      const sid = sidOf(scope)
      if (!sid) {
        return buildGreetingsView({ hasSession: false, greetings: [], selected: 0, previewText: '' }, caps)
      }
      const { binding, resources } = readSession(sid)
      const greetings = getCardGreetings(resources.card)
      const selected = greetings.length > 0 ? Math.min(Math.max(0, binding.greetingIndex), greetings.length - 1) : 0
      return buildGreetingsView(
        { hasSession: true, greetings, selected, previewText: preparedGreeting(resources, selected) },
        caps,
      )
    }),
    actions: {
      'greeting-select': safeAction((scope, event) => {
        const sid = sidOf(scope)
        if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
        const raw = Number(event.value?.value)
        if (!Number.isFinite(raw)) return undefined
        const { resources } = readSession(sid)
        const greetings = getCardGreetings(resources.card)
        if (greetings.length === 0) return { toast: le(event, '没有开场白', 'No greetings') }
        const index = Math.min(Math.max(0, Math.floor(raw)), greetings.length - 1)
        sessionStore.saveBinding(sid, { greetingIndex: index })
        return { refresh: true }
      }),
      'insert-greeting': safeAction((scope, event) => insertGreeting(sidOf(scope), event)),
    },
  }))

  // ── composer.actions / message.actions ─────────────────────────────────────
  svc.on('tavern-greeting-insert', safeAction((scope, event) => insertGreeting(sidOf(scope), event)))
  svc.on('tavern-toggle', safeAction((scope, event) => toggleBinding(sidOf(scope), event)))
  svc.on('tavern-extract', safeAction((scope, event) => {
    const sid = sidOf(scope)
    if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
    const text = typeof scope.message === 'string' ? scope.message : ''
    if (!text.trim()) return { toast: le(event, '没有可提取的正文', 'No message text') }
    const before = sessionStore.getVariables(sid).revision
    const after = sessionStore.applyMessage(sid, text, 0, 'message')
    return {
      toast: after.revision !== before
        ? le(event, '变量已更新', 'Variables updated')
        : le(event, '未发现变量变化', 'No variable changes'),
    }
  }))
  svc.on('tavern-memorize', safeAction((scope, event) => {
    const sid = sidOf(scope)
    if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
    const text = typeof scope.message === 'string' ? scope.message.trim() : ''
    if (!text) return { toast: le(event, '没有可保存的正文', 'No message text') }
    // addMemoryItem sanitizes model output internally (red line #6).
    sessionStore.addMemoryItem(sid, text, 'manual')
    return { toast: le(event, '已存入记忆', 'Saved to memory') }
  }))

  return () => {
    for (const timer of timers) clearInterval(timer)
    timers.clear()
  }
}
