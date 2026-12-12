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
 * round-trip); actions return whitelisted effects; the strip subscribes to
 * store change events with payload deduplication.
 */

import {
  buildAuthorNoteTabView,
  buildCardsView,
  buildGreetingsView,
  buildMemoryTabView,
  buildPresetsTabView,
  buildSessionView,
  buildStripText,
  buildVarsView,
  buildWorldbooksTabView,
  CARDS_PAGE_SIZE,
  clampText,
  fitViewBudget,
  isSessionSubTab,
  L,
  PRESETS_PAGE_SIZE,
  WORLDBOOKS_PAGE_SIZE,
  type DshGoActionHandler,
  type DshGoActionResult,
  type DshGoCaps,
  type DshGoEvent,
  type DshGoScope,
  type DshGoService,
  type DshGoView,
  type DshGoViewFn,
  type DshGoViewNode,
  type SessionSubTab,
} from '../core/dshgo/index'
import {
  expandMacros,
  getCardGreetings,
  stripGreetingEnvelopes,
  type AuthorNotePosition,
  type AuthorNoteRole,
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
import { compactSessionMemories, summarizeSessionMemory } from './summary-service'
import type { CordisLikeContext } from './index'

export interface DshGoDeps {
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
  summarizeMemory?: typeof summarizeSessionMemory
  compactMemory?: typeof compactSessionMemories
}

const INSERT_MAX = 2000
const COPY_MAX = 8000
const STATE_MAP_MAX = 200

function setBounded<K, V>(map: Map<K, V>, key: K, val: V, max = STATE_MAP_MAX): void {
  if (map.has(key)) map.delete(key)
  map.set(key, val)
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
    else break
  }
}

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
  const runSummarize = deps.summarizeMemory ?? summarizeSessionMemory
  const runCompact = deps.compactMemory ?? compactSessionMemories
  const stripCleanups = new Set<() => void>()
  const cardPages = new Map<string, number>()
  const presetPages = new Map<string, number>()
  const worldbookPages = new Map<string, number>()
  const sessionTabs = new Map<string, SessionSubTab>()
  const panelExpanded = new Map<string, boolean>()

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
    const onError = (err: unknown): DshGoActionResult => {
      log('ERROR', `dshGo action failed: ${event?.action ?? event?.id ?? '?'}`, err)
      return { toast: le(event, '操作失败，请查看插件日志', 'Action failed; see plugin log') }
    }
    try {
      const res = fn(scope, event)
      if (res && typeof (res as Promise<DshGoActionResult>).then === 'function') {
        return (res as Promise<DshGoActionResult>).catch(onError)
      }
      return res
    } catch (err) {
      return onError(err)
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

  // ── composer.strip: card name + live variable count (event-driven) ─────────
  svc.strip('tavern-strip', (scope, emit, caps) => {
    const sid = sidOf(scope)
    if (!sid) {
      emit({ text: L(caps, '酒馆 · 未启用', 'Tavern off'), icon: 'chat' })
      return
    }
    // Resolve once (may scan session log for preset detection); later updates
    // are driven by SessionStore / LibraryStore onChange events with dedup.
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
    let active = true
    let lastPayloadKey = ''
    const push = (): void => {
      if (!active) return
      try {
        if (sessionStore.hasBinding(sid)) cached = sessionStore.getBinding(sid)
        const card = cached.cardId ? libraryStore.getCard(cached.cardId) : null
        const varCount = cached.enabled ? Object.keys(sessionStore.getVariables(sid).state).length : 0
        const text = buildStripText(
          { bound: true, enabled: cached.enabled, cardName: card?.name ?? null, varCount },
          caps,
        )
        const tone = cached.enabled ? 'info' : 'muted'
        const payloadKey = `${text}\u0000${tone}`
        if (payloadKey === lastPayloadKey) return
        lastPayloadKey = payloadKey
        emit({ text, icon: 'chat', tone })
      } catch (err) {
        log('WARN', 'dshGo strip push failed', err)
      }
    }
    push()
    const offSession = sessionStore.onChange((changedSid) => {
      if (changedSid === sid) push()
    })
    const offLibrary = libraryStore.onChange(() => push())
    const cleanup = () => {
      if (!active) return
      active = false
      stripCleanups.delete(cleanup)
      offSession()
      offLibrary()
    }
    stripCleanups.add(cleanup)
    return cleanup
  })

  // ── panels ──────────────────────────────────────────────────────────────────
  // 每个面板可折叠（默认收起）：v1 无原生折叠组件，用「展开/收起按钮 + 插件自管
  // 状态 + refresh」实现。按 (sessionId, panelId) 隔离折叠状态，且收起时惰性求值，
  // 跳过所有读库和视图构建开销。
  const foldKey = (scope: DshGoScope, id: string): string => `${sidOf(scope) || '(global)'}:${id}`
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
  ): { view: DshGoViewFn; actions: Record<string, DshGoActionHandler> } => {
    const safeActions: Record<string, DshGoActionHandler> = {
      'toggle-fold': safeAction((scope) => {
        const key = foldKey(scope, id)
        setBounded(panelExpanded, key, !(panelExpanded.get(key) ?? false))
        return { refresh: true }
      }),
    }
    for (const [actionId, handler] of Object.entries(spec.actions)) {
      safeActions[actionId] = safeAction(handler)
    }
    return {
      view: safeView((scope, caps) => {
        const expanded = panelExpanded.get(foldKey(scope, id)) ?? false
        if (!expanded) {
          const title = label(caps)
          return {
            type: 'stack',
            v: 1,
            title,
            children: [{ type: 'text', text: `**${title}**` }, foldToggle(caps, false)],
          }
        }
        const full = spec.view(scope, caps)
        return {
          type: 'stack',
          v: 1,
          title: full.title || label(caps),
          children: [...full.children, foldToggle(caps, true)],
        }
      }),
      actions: safeActions,
    }
  }

  svc.panel('tavern-session', withFold(
    'tavern-session',
    (caps) => L(caps, '酒馆会话', 'Tavern session'),
    {
      view: (scope, caps) => {
        const sid = sidOf(scope)
        const tabKey = sid || '(global)'
        const activeTab: SessionSubTab = sessionTabs.get(tabKey) ?? 'overview'

        if (!sid) {
          if (activeTab === 'presets') {
            return buildPresetsTabView(
              { hasSession: false, boundPresetId: null, boundPresetName: null, presets: [], page: 0 },
              caps,
            )
          }
          if (activeTab === 'worldbooks') {
            return buildWorldbooksTabView(
              { hasSession: false, worldbookMode: 'inherit', worldbooks: [], page: 0 },
              caps,
            )
          }
          if (activeTab === 'memory') {
            return buildMemoryTabView({ hasSession: false, items: [], lastSummarizedFloor: 0 }, caps)
          }
          if (activeTab === 'note') {
            return buildAuthorNoteTabView(
              {
                hasSession: false,
                authorNote: '',
                authorNoteEnabled: true,
                authorNotePosition: 'post-history',
                authorNoteDepth: 2,
                authorNoteRole: 'system',
              },
              caps,
            )
          }
          return buildSessionView(
            { hasSession: false, enabled: false, cardName: null, presetName: null, personaName: null, worldbookCount: 0, varCount: 0, memoryCount: 0, greetingCount: 0, greetingIndex: 0, regexCount: 0 },
            caps,
          )
        }

        const { binding, resources } = readSession(sid)

        if (activeTab === 'presets') {
          const presets = libraryStore.listPresets().slice().sort((a, b) => b.updatedAt - a.updatedAt)
          return buildPresetsTabView(
            {
              hasSession: true,
              boundPresetId: binding.writingPresetId ?? null,
              boundPresetName: resources.writingPreset?.name ?? null,
              presets: presets.map((p) => ({
                id: p.id,
                name: p.name,
                description: p.description,
                enabledModules: p.modules.filter((m) => m.enabled).length,
                totalModules: p.modules.length,
                hasSampling: Boolean(
                  p.sampling &&
                    (p.sampling.temperature !== undefined || p.sampling.maxTokens !== undefined),
                ),
              })),
              page: presetPages.get(tabKey) ?? 0,
            },
            caps,
          )
        }

        if (activeTab === 'worldbooks') {
          const activeEmbId = resources.card?.embeddedWorldbookId
          const activeWbIds = new Set(resources.worldbooks.map((w) => w.id))
          const allBooks = libraryStore.listWorldbooks().slice().sort((a, b) => {
            const prio = (w: typeof a) =>
              activeEmbId && w.id === activeEmbId ? 0 : w.source !== 'embedded' ? 1 : 2
            const dp = prio(a) - prio(b)
            return dp !== 0 ? dp : b.updatedAt - a.updatedAt
          })
          return buildWorldbooksTabView(
            {
              hasSession: true,
              worldbookMode: binding.worldbookMode ?? 'inherit',
              worldbooks: allBooks.map((wb) => ({
                id: wb.id,
                name: wb.name,
                source: wb.source,
                isCardEmbedded: Boolean(activeEmbId && wb.id === activeEmbId),
                enabledEntries: wb.entries.filter((e) => e.enabled).length,
                totalEntries: wb.entries.length,
                selected: activeWbIds.has(wb.id),
              })),
              page: worldbookPages.get(tabKey) ?? 0,
            },
            caps,
          )
        }

        if (activeTab === 'memory') {
          const memory = sessionStore.getMemory(sid)
          return buildMemoryTabView(
            {
              hasSession: true,
              items: memory.items,
              lastSummarizedFloor: memory.lastSummarizedFloor,
            },
            caps,
          )
        }

        if (activeTab === 'note') {
          return buildAuthorNoteTabView(
            {
              hasSession: true,
              authorNote: binding.authorNote || '',
              authorNoteEnabled: binding.authorNoteEnabled !== false,
              authorNotePosition: binding.authorNotePosition ?? 'post-history',
              authorNoteDepth: binding.authorNoteDepth ?? 2,
              authorNoteRole: binding.authorNoteRole ?? 'system',
            },
            caps,
          )
        }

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
      },
      actions: {
        toggle: (scope, event) => toggleBinding(sidOf(scope), event),
        'open-cards': () => ({ open: 'panel:tavern-cards' }),
        'open-vars': () => ({ open: 'panel:tavern-vars' }),
        'open-greetings': () => ({ open: 'panel:tavern-greetings' }),
        'session-tab': (scope, event) => {
          const val = event.value?.value
          if (!isSessionSubTab(val)) return undefined
          setBounded(sessionTabs, sidOf(scope) || '(global)', val)
          return { refresh: true }
        },
        'bind-preset': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const preset = libraryStore.getPreset(String(event.value?.presetId ?? ''))
          if (!preset) return { toast: le(event, '写作预设不存在', 'Preset not found') }
          // Never force-enable: respect an explicit disable (zero-intervention rule).
          sessionStore.saveBinding(sid, { writingPresetId: preset.id, disabledWritingModuleIds: [] })
          return { toast: le(event, `已切换预设「${clampText(preset.name, 26)}」`, 'Preset switched'), refresh: true }
        },
        'clear-preset': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          sessionStore.saveBinding(sid, { writingPresetId: null, disabledWritingModuleIds: [] })
          return { toast: le(event, '已解除写作预设', 'Preset cleared'), refresh: true }
        },
        'preset-prev': (scope) => {
          const key = sidOf(scope) || '(global)'
          setBounded(presetPages, key, Math.max(0, (presetPages.get(key) ?? 0) - 1))
          return { refresh: true }
        },
        'preset-next': (scope) => {
          const key = sidOf(scope) || '(global)'
          const total = libraryStore.listPresets().length
          const maxPage = Math.max(0, Math.ceil(total / PRESETS_PAGE_SIZE) - 1)
          setBounded(presetPages, key, Math.min(maxPage, (presetPages.get(key) ?? 0) + 1))
          return { refresh: true }
        },
        'wb-mode': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const raw = event.value?.value
          if (raw !== 'inherit' && raw !== 'keyword' && raw !== 'full') return undefined
          sessionStore.saveBinding(sid, { worldbookMode: raw })
          const label =
            raw === 'keyword'
              ? le(event, '已设为关键词触发', 'Mode: keyword')
              : raw === 'full'
                ? le(event, '已设为全量注入', 'Mode: full')
                : le(event, '已设为跟随各书', 'Mode: inherit')
          return { toast: label, refresh: true }
        },
        'toggle-worldbook': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const wb = libraryStore.getWorldbook(String(event.value?.worldbookId ?? ''))
          if (!wb) return { toast: le(event, '世界书不存在', 'Worldbook not found') }
          const { binding, resources } = readSession(sid)
          const currentIds = binding.worldbookSelectionExplicit
            ? [...binding.worldbookIds]
            : resources.worldbooks.map((w) => w.id)
          const exists = currentIds.includes(wb.id)
          const nextIds = exists ? currentIds.filter((id) => id !== wb.id) : [...currentIds, wb.id]
          // Never force-enable: respect an explicit disable (zero-intervention rule).
          sessionStore.saveBinding(sid, { worldbookIds: nextIds, worldbookSelectionExplicit: true })
          return {
            toast: exists
              ? le(event, `已停用「${clampText(wb.name, 26)}」`, 'Worldbook disabled')
              : le(event, `已启用「${clampText(wb.name, 26)}」`, 'Worldbook enabled'),
            refresh: true,
          }
        },
        'wb-prev': (scope) => {
          const key = sidOf(scope) || '(global)'
          setBounded(worldbookPages, key, Math.max(0, (worldbookPages.get(key) ?? 0) - 1))
          return { refresh: true }
        },
        'wb-next': (scope) => {
          const key = sidOf(scope) || '(global)'
          const total = libraryStore.listWorldbooks().length
          const maxPage = Math.max(0, Math.ceil(total / WORLDBOOKS_PAGE_SIZE) - 1)
          setBounded(worldbookPages, key, Math.min(maxPage, (worldbookPages.get(key) ?? 0) + 1))
          return { refresh: true }
        },
        'summarize-memory': async (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          try {
            await runSummarize(paths, libraryStore, sessionStore, sid)
            return { toast: le(event, 'AI 剧情记忆已生成', 'Summary generated'), refresh: true }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            return { toast: clampText(msg || le(event, 'AI 总结失败', 'Summarize failed'), 80) }
          }
        },
        'compact-memory': async (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          try {
            const res = await runCompact(paths, libraryStore, sessionStore, sid, { keepLatest: 2 })
            return {
              toast: le(event, `已将 ${res.compactedCount} 条旧记忆合并为 1 条`, `Compacted ${res.compactedCount} memories`),
              refresh: true,
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            return { toast: clampText(msg || le(event, '合并记忆失败', 'Compact failed'), 80) }
          }
        },
        'delete-latest-memory': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          if (event.value?.confirmed !== true) return undefined
          const memory = sessionStore.getMemory(sid)
          const latest = memory.items[memory.items.length - 1]
          if (!latest) return { toast: le(event, '没有可删除的记忆', 'No memory to delete') }
          sessionStore.deleteMemoryItem(sid, latest.id)
          return { toast: le(event, '已删除最新一条记忆', 'Deleted latest memory'), refresh: true }
        },
        'toggle-author-note': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const { binding } = readSession(sid)
          const next = binding.authorNoteEnabled === false
          sessionStore.saveBinding(sid, { authorNoteEnabled: next })
          return {
            toast: next
              ? le(event, '已启用作者注释', 'Author Note enabled')
              : le(event, '已暂停作者注释', 'Author Note paused'),
            refresh: true,
          }
        },
        'an-position': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const raw = event.value?.value
          if (raw !== 'post-history' && raw !== 'in-chat' && raw !== 'before-prompt') return undefined
          sessionStore.saveBinding(sid, { authorNotePosition: raw as AuthorNotePosition })
          return { refresh: true }
        },
        'an-depth': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const raw = Number(event.value?.value)
          if (!Number.isFinite(raw)) return undefined
          const clamped = Math.min(Math.max(Math.round(raw), 0), 20)
          sessionStore.saveBinding(sid, { authorNoteDepth: clamped })
          return { toast: le(event, `注入深度已设为 ${clamped}`, `Depth set to ${clamped}`), refresh: true }
        },
        'cycle-an-role': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const { binding } = readSession(sid)
          const cur: AuthorNoteRole = binding.authorNoteRole ?? 'system'
          const next: AuthorNoteRole = cur === 'system' ? 'user' : cur === 'user' ? 'assistant' : 'system'
          sessionStore.saveBinding(sid, { authorNoteRole: next })
          return { toast: le(event, `作者注释角色：${next}`, `Role: ${next}`), refresh: true }
        },
      },
    },
  ))

  svc.panel('tavern-cards', withFold(
    'tavern-cards',
    (caps) => L(caps, '角色卡', 'Cards'),
    {
      view: (scope, caps) => {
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
      },
      actions: {
        bind: (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中绑定', 'Open from a session') }
          const card = libraryStore.getCard(String(event.value?.cardId ?? ''))
          if (!card) return { toast: le(event, '角色卡不存在', 'Card not found') }
          // Never force-enable: respect an explicit disable (zero-intervention rule).
          sessionStore.saveBinding(sid, { cardId: card.id })
          return { toast: le(event, `已绑定「${clampText(card.name, 30)}」`, 'Card bound'), refresh: true }
        },
        'page-prev': (scope) => {
          const key = sidOf(scope) || '(global)'
          setBounded(cardPages, key, Math.max(0, (cardPages.get(key) ?? 0) - 1))
          return { refresh: true }
        },
        'page-next': (scope) => {
          const key = sidOf(scope) || '(global)'
          const totalCards = libraryStore.listCards().length
          const maxPage = Math.max(0, Math.ceil(totalCards / CARDS_PAGE_SIZE) - 1)
          setBounded(cardPages, key, Math.min(maxPage, (cardPages.get(key) ?? 0) + 1))
          return { refresh: true }
        },
      },
    },
  ))

  svc.panel('tavern-vars', withFold(
    'tavern-vars',
    (caps) => L(caps, '会话变量', 'Variables'),
    {
      view: (scope, caps) => {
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
            canUndo: binding.enabled && vars.snapshots.length >= 2,
          },
          caps,
        )
      },
      actions: {
        'rollback-prev': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const vars = sessionStore.getVariables(sid)
          if (vars.snapshots.length < 2) {
            return { toast: le(event, '没有可撤销的历史检查点', 'No previous checkpoint') }
          }
          const prev = vars.snapshots[vars.snapshots.length - 2]!
          sessionStore.rollbackToSnapshot(sid, prev.id)
          return {
            toast: le(event, `已回滚至第 ${prev.floor} 轮快照`, `Rolled back to floor ${prev.floor}`),
            refresh: true,
          }
        },
        'reset-vars': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          if (event.value?.confirmed !== true) return undefined
          const { resources } = readSession(sid)
          sessionStore.resetToInitvar(sid, resources.card?.initvarData ?? null)
          return { toast: le(event, '已重置为卡初值', 'Reset to initvar'), refresh: true }
        },
      },
    },
  ))

  svc.panel('tavern-greetings', withFold(
    'tavern-greetings',
    (caps) => L(caps, '开场白', 'Greetings'),
    {
      view: (scope, caps) => {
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
      },
      actions: {
        'greeting-select': (scope, event) => {
          const sid = sidOf(scope)
          if (!sid) return { toast: le(event, '请在对话中操作', 'Open from a session') }
          const rawVal = event.value?.value
          const raw =
            typeof rawVal === 'number'
              ? rawVal
              : typeof rawVal === 'string' && rawVal.trim() !== ''
                ? Number(rawVal)
                : NaN
          if (!Number.isFinite(raw)) return undefined
          const { resources } = readSession(sid)
          const greetings = getCardGreetings(resources.card)
          if (greetings.length === 0) return { toast: le(event, '没有开场白', 'No greetings') }
          const index = Math.min(Math.max(0, Math.floor(raw)), greetings.length - 1)
          sessionStore.saveBinding(sid, { greetingIndex: index })
          return { refresh: true }
        },
        'insert-greeting': (scope, event) => insertGreeting(sidOf(scope), event),
      },
    },
  ))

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
    for (const cleanup of Array.from(stripCleanups)) cleanup()
    stripCleanups.clear()
  }
}
