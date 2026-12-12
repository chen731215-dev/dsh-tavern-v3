/**
 * dsh-go native adapter tests.
 *
 * Part A — pure view builders (domain model → JSON component trees, budgets).
 * Part B — host wiring against a mock `ctx.dshGo` bridge (registrations,
 *          actions, effects, resilience, no-bridge dormancy).
 * Part C — package.json `dshGo` manifest protocol constraints.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createTavernHost,
  inject as topLevelInject,
  buildAuthorNoteTabView,
  buildStripText,
  buildSessionView,
  buildPresetsTabView,
  buildWorldbooksTabView,
  buildMemoryTabView,
  buildCardsView,
  buildVarsView,
  buildGreetingsView,
  fitViewBudget,
  flattenVariables,
  measureView,
  paginate,
  PANEL_BUDGET,
} from '../lib/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SID = 'dshgo-sess-1'

function makeTmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tavern-dshgo-'))
}

// ── Part A: pure builders ────────────────────────────────────────────────────

test('dshgo strip: card name + var count within 24 chars; disabled/no-card/en variants', () => {
  const text = buildStripText({ bound: true, enabled: true, cardName: '白凝冰', varCount: 12 })
  assert.ok(text.includes('白凝冰'))
  assert.ok(text.includes('12'))
  assert.ok(text.length <= 24)

  const long = buildStripText({ bound: true, enabled: true, cardName: '一个非常非常非常非常长的角色名字超过上限', varCount: 3 })
  assert.ok(long.length <= 24)

  assert.equal(buildStripText({ bound: true, enabled: false, cardName: 'x', varCount: 1 }), '酒馆 · 未启用')
  assert.equal(buildStripText({ bound: false, enabled: false, cardName: null, varCount: 0 }), '酒馆 · 未启用')
  assert.equal(buildStripText({ bound: true, enabled: true, cardName: null, varCount: 0 }), '酒馆 · 未选卡')
  assert.equal(buildStripText({ bound: true, enabled: true, cardName: 'A', varCount: 2 }, { locale: 'en-US' }), 'A · 2 vars')
})

test('dshgo session view: v1 stack, callout tone follows enabled, 8 keyValue rows, ≤4 actions with one primary', () => {
  const input = {
    hasSession: true, enabled: true, cardName: '卡', presetName: '预设', personaName: '人设',
    worldbookCount: 2, varCount: 5, memoryCount: 1, greetingCount: 3, greetingIndex: 1, regexCount: 4,
  }
  const view = buildSessionView(input)
  assert.equal(view.type, 'stack')
  assert.equal(view.v, 1)
  const [callout, kv, actions] = view.children
  assert.equal(callout.type, 'callout')
  assert.equal(callout.tone, 'good')
  assert.equal(kv.type, 'keyValue')
  assert.equal(kv.items.length, 8)
  assert.ok(kv.items.every(([k, v]) => typeof k === 'string' && typeof v === 'string'))
  assert.equal(actions.type, 'actions')
  assert.equal(actions.items.length, 4)
  assert.equal(actions.items.filter((a) => a.style === 'primary').length, 1)

  const off = buildSessionView({ ...input, enabled: false })
  assert.equal(off.children[0].tone, 'warn')

  const noSession = buildSessionView({ ...input, hasSession: false })
  assert.equal(noSession.children.length, 1)
  assert.equal(noSession.children[0].type, 'callout')
})

test('dshgo cards view: pagination 20/page, bound row marked, browse-only without session, empty library callout', () => {
  const cards = Array.from({ length: 25 }, (_, i) => ({
    id: `card-${i}`, name: `角色${i}`, tags: ['t1', 't2'], description: '简介 '.repeat(30), greetingCount: 2,
  }))
  const page0 = buildCardsView({ hasSession: true, boundCardId: 'card-3', boundCardName: '角色3', cards, page: 0 })
  const list0 = page0.children.find((c) => c.type === 'list')
  assert.equal(list0.items.length, 20)
  const boundRow = list0.items.find((r) => r.title === '角色3')
  assert.equal(boundRow.trailing, '使用中')
  assert.equal(boundRow.tone, 'good')
  assert.deepEqual(boundRow.action, { id: 'bind', args: { cardId: 'card-3' } })
  assert.ok(page0.children.some((c) => c.type === 'actions'))

  const page1 = buildCardsView({ hasSession: true, boundCardId: null, boundCardName: null, cards, page: 1 })
  assert.equal(page1.children.find((c) => c.type === 'list').items.length, 5)

  const browse = buildCardsView({ hasSession: false, boundCardId: null, boundCardName: null, cards, page: 0 })
  assert.ok(browse.children.find((c) => c.type === 'list').items.every((r) => r.action === undefined))

  const empty = buildCardsView({ hasSession: true, boundCardId: null, boundCardName: null, cards: [], page: 0 })
  assert.ok(empty.children.some((c) => c.type === 'callout'))
})

test('dshgo vars view: flat keyValue (no tree), truncation note, diffs table ≤8 rows, reset confirm gated', () => {
  const state = { a: { b: [1, 2] }, c: 'x' }
  const view = buildVarsView({ hasSession: true, state, lastDiffs: [], revision: 3, canReset: true })
  const kv = view.children.find((c) => c.type === 'keyValue')
  assert.deepEqual(kv.items.map(([k]) => k), ['a.b[0]', 'a.b[1]', 'c'])
  assert.ok(view.children.some((c) => c.type === 'confirm' && c.id === 'reset-vars'))

  const big = {}
  for (let i = 0; i < 40; i++) big[`k${i}`] = i
  const truncated = buildVarsView({ hasSession: true, state: big, lastDiffs: [], revision: 1, canReset: false })
  assert.equal(truncated.children.find((c) => c.type === 'keyValue').items.length, 24)
  assert.ok(truncated.children.some((c) => c.type === 'callout'))
  assert.ok(!truncated.children.some((c) => c.type === 'confirm'))

  const diffs = Array.from({ length: 12 }, (_, i) => ({ path: `p${i}`, op: 'replace', before: i, after: i + 1 }))
  const withDiffs = buildVarsView({ hasSession: true, state, lastDiffs: diffs, revision: 2, canReset: false })
  const table = withDiffs.children.find((c) => c.type === 'table')
  assert.equal(table.rows.length, 8)
  assert.equal(table.columns.length, 3)

  const empty = buildVarsView({ hasSession: true, state: {}, lastDiffs: [], revision: 0, canReset: false })
  assert.ok(empty.children.some((c) => c.type === 'callout'))
})

test('dshgo greetings view: options ≤8 with clamped string selected/values, preview text, overflow note, empty/no-session callouts', () => {
  const greetings = ['你好，{{char}}', '第二开场白', '第三开场白']
  const view = buildGreetingsView({ hasSession: true, greetings, selected: 1, previewText: '你好，白凝冰' })
  const options = view.children.find((c) => c.type === 'options')
  assert.equal(options.id, 'greeting-select')
  assert.equal(options.options.length, 3)
  assert.equal(options.selected, '1')
  assert.equal(options.options[1].value, '1')
  assert.ok(view.children.some((c) => c.type === 'text' && c.text === '你好，白凝冰'))
  assert.ok(view.children.some((c) => c.type === 'actions' && c.items[0].action === 'insert-greeting'))

  // 长开场白只渲染短预览（≤160）+ 提示，避免原生弹层超长滚动失控
  const longPreview = buildGreetingsView({ hasSession: true, greetings, selected: 0, previewText: '长'.repeat(2000) })
  const longText = longPreview.children.find((c) => c.type === 'text' && c.text.startsWith('长'))
  assert.ok(longText.text.length <= 161)
  assert.ok(longPreview.children.some((c) => c.type === 'text' && c.tone === 'muted'))

  const many = buildGreetingsView({ hasSession: true, greetings: Array.from({ length: 10 }, (_, i) => `g${i}`), selected: 99, previewText: 'x' })
  const manyOptions = many.children.find((c) => c.type === 'options')
  assert.equal(manyOptions.options.length, 8)
  assert.equal(manyOptions.selected, '7')
  assert.ok(many.children.some((c) => c.type === 'callout'))

  const empty = buildGreetingsView({ hasSession: true, greetings: [], selected: 0, previewText: '' })
  assert.ok(empty.children.some((c) => c.type === 'callout'))
  const noSession = buildGreetingsView({ hasSession: false, greetings, selected: 0, previewText: '' })
  assert.ok(noSession.children.some((c) => c.type === 'callout'))
})

test('dshgo budget: flatten/paginate helpers and fitViewBudget shrink oversized trees to panel limits', () => {
  const flat = flattenVariables({ a: { b: [1, 2] }, empty: {}, nil: null })
  assert.deepEqual(flat.items.map((i) => i.path), ['a.b[0]', 'a.b[1]', 'empty', 'nil'])
  assert.equal(flat.total, 4)
  assert.equal(flat.truncated, false)

  assert.deepEqual(paginate([1, 2, 3], -5, 2), { rows: [1, 2], page: 0, pages: 2, total: 3 })
  assert.deepEqual(paginate([1, 2, 3], 99, 2), { rows: [3], page: 1, pages: 2, total: 3 })

  const huge = {
    type: 'stack', v: 1,
    children: Array.from({ length: 200 }, () => ({ type: 'text', text: '长'.repeat(2000) })),
  }
  const fitted = fitViewBudget(huge)
  const m = measureView(fitted)
  assert.ok(m.bytes <= PANEL_BUDGET.maxBytes, `bytes ${m.bytes}`)
  assert.ok(m.nodes <= PANEL_BUDGET.maxNodes, `nodes ${m.nodes}`)
  assert.ok(m.depth <= PANEL_BUDGET.maxDepth, `depth ${m.depth}`)
  assert.equal(fitted.type, 'stack')

  const broken = fitViewBudget({ type: 'stack', v: 1, children: [{ type: 'text', text: { bad: true } }] })
  assert.equal(broken.type, 'stack')
})

// ── Part B: host wiring against a mock bridge ────────────────────────────────

function makeMockCtx({ withDshGo = true } = {}) {
  const calls = { inject: [], routes: [], strips: [], panels: [], ons: [] }
  const ctx = {
    webServer: {
      register(route) {
        calls.routes.push(route)
        return () => {}
      },
    },
    systemPrompt: { section() { return () => {} } },
    sessionPersistence: { async list() { return [] } },
    on() { return () => {} },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    get(name) { return ctx[name] },
    inject(deps, cb) {
      calls.inject.push(deps)
      if (deps.includes('systemPrompt')) cb(ctx)
      if (deps.includes('dshGo') && withDshGo) cb(ctx)
      return () => {}
    },
  }
  if (withDshGo) {
    ctx.dshGo = {
      on(id, handler) { calls.ons.push({ id, handler }); return () => {} },
      strip(id, dataFn) { calls.strips.push({ id, dataFn }); return () => {} },
      panel(id, spec) { calls.panels.push({ id, spec }); return () => {} },
    }
  }
  return { ctx, calls }
}

function seedHost() {
  const home = makeTmpHome()
  const { ctx, calls } = makeMockCtx()
  const host = createTavernHost(ctx, { dshHome: home })
  const card = host.libraryStore.createCard({
    name: '白凝冰',
    description: '测试角色',
    tags: ['测试'],
    firstMessage: '你好，我是{{char}}。',
    alternateGreetings: ['第二开场白', '第三开场白'],
    initvarData: { hp: 100 },
  })
  host.sessionStore.saveBinding(SID, { enabled: true, cardId: card.id })
  return { home, ctx, calls, host, card }
}

function panelOf(calls, id) {
  const entry = calls.panels.find((p) => p.id === id)
  assert.ok(entry, `panel ${id} registered`)
  return entry.spec
}

function onOf(calls, id) {
  const entry = calls.ons.find((o) => o.id === id)
  assert.ok(entry, `on(${id}) registered`)
  return entry.handler
}

function assertViewBudget(view) {
  const m = measureView(view)
  assert.ok(m.bytes <= PANEL_BUDGET.maxBytes, `view bytes ${m.bytes}`)
  assert.ok(m.nodes <= PANEL_BUDGET.maxNodes, `view nodes ${m.nodes}`)
  assert.ok(m.depth <= PANEL_BUDGET.maxDepth, `view depth ${m.depth}`)
  assert.equal(view.type, 'stack')
}

test('dshgo wiring: inject([\'dshGo\']) sub-context registers strip + 4 panels + 4 handlers; top-level inject stays [webServer]', () => {
  const { host, calls } = seedHost()
  try {
    assert.deepEqual(topLevelInject, ['webServer'])
    assert.ok(calls.inject.some((deps) => deps.length === 1 && deps[0] === 'dshGo'))
    assert.ok(!calls.inject.some((deps) => deps.some((d) => d.includes('?'))))
    assert.deepEqual(calls.strips.map((s) => s.id), ['tavern-strip'])
    assert.deepEqual(calls.panels.map((p) => p.id).sort(), ['tavern-cards', 'tavern-greetings', 'tavern-session', 'tavern-vars'])
    assert.deepEqual(calls.ons.map((o) => o.id).sort(), ['tavern-extract', 'tavern-greeting-insert', 'tavern-memorize', 'tavern-toggle'])
    assert.ok(calls.routes.length >= 1, 'routes still registered alongside native adapter')
  } finally {
    host.dispose()
  }
})

test('dshgo dormancy: hosts WITHOUT the bridge mount routes normally and register nothing native', () => {
  const home = makeTmpHome()
  const { ctx, calls } = makeMockCtx({ withDshGo: false })
  const host = createTavernHost(ctx, { dshHome: home })
  try {
    assert.ok(calls.routes.length >= 1)
    assert.equal(calls.strips.length, 0)
    assert.equal(calls.panels.length, 0)
    assert.equal(calls.ons.length, 0)
  } finally {
    host.dispose()
  }
})

test('dshgo strip: emits card name + var count immediately, returns unsubscribe, survives dispose', () => {
  const { host, calls } = seedHost()
  try {
    const emits = []
    const off = calls.strips[0].dataFn({ sessionId: SID }, (data) => emits.push(data), { locale: 'zh-CN' })
    assert.equal(typeof off, 'function')
    assert.ok(emits.length >= 1)
    assert.ok(emits[0].text.includes('白凝冰'))
    assert.ok(emits[0].text.length <= 24)
    off()

    const noSession = []
    const off2 = calls.strips[0].dataFn({}, (data) => noSession.push(data), {})
    assert.equal(noSession[0].text, '酒馆 · 未启用')
    if (typeof off2 === 'function') off2()
  } finally {
    host.dispose()
  }
})

test('dshgo session panel: overview reflects binding; toggle flips enabled; open-* return panel effects', () => {
  const { host, calls } = seedHost()
  try {
    const spec = panelOf(calls, 'tavern-session')
    spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' }) // 展开看内容
    const view = spec.view({ sessionId: SID }, { locale: 'zh-CN' })
    assertViewBudget(view)
    const kv = view.children.find((c) => c.type === 'keyValue')
    assert.ok(kv.items.some(([k, v]) => k === '角色卡' && v === '白凝冰'))
    assert.equal(view.children[0].tone, 'good')

    const toggled = spec.actions.toggle({ sessionId: SID }, { surface: 'panel', action: 'toggle', value: {} })
    assert.equal(toggled.refresh, true)
    assert.equal(host.sessionStore.getBinding(SID).enabled, false)
    // 从输入框胶囊（composer.actions）点按：无面板上下文，不得返回 refresh（会被 App 判非法）
    const viaComposer = onOf(calls, 'tavern-toggle')({ sessionId: SID }, { surface: 'composer.actions' })
    assert.equal(viaComposer.refresh, undefined)
    assert.ok(viaComposer.toast)
    assert.equal(host.sessionStore.getBinding(SID).enabled, true)
    const offView = spec.view({ sessionId: SID }, {})
    assert.equal(offView.children[0].tone, 'good')

    assert.deepEqual(spec.actions['open-cards']({ sessionId: SID }, {}), { open: 'panel:tavern-cards' })
    assert.deepEqual(spec.actions['open-vars']({ sessionId: SID }, {}), { open: 'panel:tavern-vars' })
    assert.deepEqual(spec.actions['open-greetings']({ sessionId: SID }, {}), { open: 'panel:tavern-greetings' })

    spec.actions['toggle-fold']({}, { surface: 'panel' })
    const noSession = spec.view({}, {})
    assertViewBudget(noSession)
    assert.equal(noSession.children[0].type, 'callout')
  } finally {
    host.dispose()
  }
})

test('dshgo panels fold: default collapsed (title + expand), toggle-fold expands/collapses with refresh', () => {
  const { host, calls } = seedHost()
  try {
    const spec = panelOf(calls, 'tavern-session')
    // 默认收起：只有标题文本 + 展开按钮，没有 keyValue 内容
    const collapsed = spec.view({ sessionId: SID }, {})
    assertViewBudget(collapsed)
    assert.ok(!collapsed.children.some((c) => c.type === 'keyValue'))
    const expandBtn = collapsed.children.find((c) => c.type === 'actions' && c.items[0].action === 'toggle-fold')
    assert.ok(expandBtn)
    assert.equal(expandBtn.items[0].label, '展开')

    // 展开：出现内容 + 收起按钮
    const r1 = spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    assert.equal(r1.refresh, true)
    const expanded = spec.view({ sessionId: SID }, {})
    assert.ok(expanded.children.some((c) => c.type === 'keyValue'))
    const collapseBtn = expanded.children.find((c) => c.type === 'actions' && c.items[0].action === 'toggle-fold')
    assert.equal(collapseBtn.items[0].label, '收起')

    // 再点收起
    spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    const recollapsed = spec.view({ sessionId: SID }, {})
    assert.ok(!recollapsed.children.some((c) => c.type === 'keyValue'))
  } finally {
    host.dispose()
  }
})

test('dshgo cards panel: bind writes binding WITHOUT force-enabling; pagination actions move pages', () => {
  const { host, calls, card } = seedHost()
  try {
    const extra = []
    for (let i = 0; i < 24; i++) {
      extra.push(host.libraryStore.createCard({ name: `路人${i}`, firstMessage: 'hi' }))
    }
    const spec = panelOf(calls, 'tavern-cards')
    spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    const view0 = spec.view({ sessionId: SID }, {})
    assertViewBudget(view0)
    const list0 = view0.children.find((c) => c.type === 'list')
    assert.equal(list0.items.length, 20)

    const next = spec.actions['page-next']({ sessionId: SID }, {})
    assert.equal(next.refresh, true)
    const view1 = spec.view({ sessionId: SID }, {})
    assert.equal(view1.children.find((c) => c.type === 'list').items.length, 5)
    spec.actions['page-prev']({ sessionId: SID }, {})

    // Explicitly disabled session: binding a card must NOT re-enable tavern.
    host.sessionStore.saveBinding(SID, { enabled: false })
    const target = extra[0]
    const result = spec.actions.bind({ sessionId: SID }, { action: 'bind', value: { cardId: target.id } })
    assert.ok(result.toast.includes('路人0'))
    assert.equal(result.refresh, true)
    const binding = host.sessionStore.getBinding(SID)
    assert.equal(binding.cardId, target.id)
    assert.equal(binding.enabled, false)

    const missing = spec.actions.bind({ sessionId: SID }, { value: { cardId: 'nope' } })
    assert.ok(missing.toast)
    assert.equal(missing.refresh, undefined)

    // restore for later assertions
    host.sessionStore.saveBinding(SID, { enabled: true, cardId: card.id })
  } finally {
    host.dispose()
  }
})

test('dshgo vars panel: flattened summary + reset confirm restores card initvar only when confirmed', () => {
  const { host, calls } = seedHost()
  try {
    const spec = panelOf(calls, 'tavern-vars')
    spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    host.sessionStore.applyMessage(SID, "_.set('hp', 55)", 1, 'message')
    const view = spec.view({ sessionId: SID }, {})
    assertViewBudget(view)
    const kv = view.children.find((c) => c.type === 'keyValue')
    assert.ok(kv.items.some(([k, v]) => k === 'hp' && v === '55'))
    assert.ok(view.children.some((c) => c.type === 'confirm' && c.id === 'reset-vars'))

    const cancelled = spec.actions['reset-vars']({ sessionId: SID }, { value: { confirmed: false } })
    assert.equal(cancelled, undefined)
    assert.equal(host.sessionStore.getVariables(SID).state.hp, 55)

    const done = spec.actions['reset-vars']({ sessionId: SID }, { value: { confirmed: true } })
    assert.equal(done.refresh, true)
    assert.equal(host.sessionStore.getVariables(SID).state.hp, 100)
  } finally {
    host.dispose()
  }
})

test('dshgo greetings panel: select persists index; insert expands macros; >2000 chars falls back to copy', () => {
  const { host, calls, card } = seedHost()
  try {
    const spec = panelOf(calls, 'tavern-greetings')
    spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    const view = spec.view({ sessionId: SID }, {})
    assertViewBudget(view)
    const options = view.children.find((c) => c.type === 'options')
    assert.equal(options.options.length, 3)
    assert.equal(options.options[0].value, '0')
    assert.equal(options.selected, '0')
    assert.ok(view.children.some((c) => c.type === 'text' && c.text.includes('白凝冰')))

    const selected = spec.actions['greeting-select']({ sessionId: SID }, { value: { value: '2' } })
    assert.equal(selected.refresh, true)
    assert.equal(host.sessionStore.getBinding(SID).greetingIndex, 2)
    const view2 = spec.view({ sessionId: SID }, {})
    assert.equal(view2.children.find((c) => c.type === 'options').selected, '2')

    const inserted = spec.actions['insert-greeting']({ sessionId: SID }, {})
    assert.equal(inserted.insert, '第三开场白')

    // composer action uses the same path
    const viaComposer = onOf(calls, 'tavern-greeting-insert')({ sessionId: SID }, {})
    assert.equal(viaComposer.insert, '第三开场白')

    // long greeting → copy + toast (insert cap 2000)
    host.libraryStore.updateCard(card.id, { firstMessage: '长'.repeat(2500), alternateGreetings: [] })
    host.sessionStore.saveBinding(SID, { greetingIndex: 0 })
    const long = onOf(calls, 'tavern-greeting-insert')({ sessionId: SID }, {})
    assert.equal(long.copy.length, 2500)
    assert.ok(long.toast)
    assert.equal(long.insert, undefined)
  } finally {
    host.dispose()
  }
})

test('dshgo message actions: extract variables from scope.message; memorize sanitizes and stores; empty inputs toast', () => {
  const { host, calls } = seedHost()
  try {
    const extract = onOf(calls, 'tavern-extract')
    const result = extract({ sessionId: SID, message: "剧情正文 _.set('hp', 80) _.add('hp', 5)" }, {})
    assert.ok(result.toast.includes('变量已更新'))
    assert.equal(host.sessionStore.getVariables(SID).state.hp, 85)

    const again = extract({ sessionId: SID, message: "_.set('hp', 85)" }, {})
    assert.ok(again.toast.includes('未发现变量变化'))

    const noText = extract({ sessionId: SID }, {})
    assert.ok(noText.toast)

    const memorize = onOf(calls, 'tavern-memorize')
    const saved = memorize({ sessionId: SID, message: '  重要剧情：主角离开了城市。  ' }, {})
    assert.ok(saved.toast.includes('已存入记忆'))
    const memory = host.sessionStore.getMemory(SID)
    assert.equal(memory.items.length, 1)
    assert.equal(memory.items[0].content, '重要剧情：主角离开了城市。')

    const empty = memorize({ sessionId: SID, message: '   ' }, {})
    assert.ok(empty.toast)
    assert.equal(host.sessionStore.getMemory(SID).items.length, 1)
  } finally {
    host.dispose()
  }
})

test('dshgo resilience: store failures degrade to callout/toast, never throw into the bridge', () => {
  const { host, calls } = seedHost()
  try {
    const spec = panelOf(calls, 'tavern-cards')
    spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    const original = host.libraryStore.listCards.bind(host.libraryStore)
    host.libraryStore.listCards = () => { throw new Error('disk gone') }
    const view = spec.view({ sessionId: SID }, {})
    assert.equal(view.type, 'stack')
    assert.equal(view.children[0].type, 'callout')
    assert.equal(view.children[0].tone, 'bad')
    host.libraryStore.listCards = original

    const bind = spec.actions.bind
    host.libraryStore.getCard = () => { throw new Error('disk gone') }
    const result = bind({ sessionId: SID }, { value: { cardId: 'x' } })
    assert.ok(result.toast)
  } finally {
    host.dispose()
  }
})

test('dshgo scope hardening: path-traversal sessionId is rejected, panels fall back to no-session views', () => {
  const { host, calls } = seedHost()
  try {
    const spec = panelOf(calls, 'tavern-session')
    spec.actions['toggle-fold']({}, { surface: 'panel' })
    const view = spec.view({ sessionId: '../../etc' }, {})
    assert.equal(view.children[0].type, 'callout')
    const toggled = spec.actions.toggle({ sessionId: '../../etc' }, {})
    assert.ok(toggled.toast)
    assert.equal(toggled.refresh, undefined)
  } finally {
    host.dispose()
  }
})

// ── Part C: manifest protocol constraints ────────────────────────────────────

test('dshGo manifest: unique ids, per-slot caps, label lengths, wants scope, ≤16 KiB', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
  const manifest = pkg.dshGo
  assert.ok(manifest, 'package.json declares dshGo')
  assert.equal(manifest.v, 1)
  assert.ok(Buffer.byteLength(JSON.stringify(manifest), 'utf8') <= 16 * 1024)

  const idRe = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/
  const ids = []
  const contributes = manifest.contributes
  const text = (v) => (typeof v === 'string' ? v : v?.zh ?? '')

  for (const item of contributes['composer.actions'] ?? []) {
    ids.push(item.id)
    assert.ok(text(item.label).length <= 10, `composer label too long: ${item.id}`)
  }
  assert.ok((contributes['composer.actions'] ?? []).length <= 2)

  for (const item of contributes['message.actions'] ?? []) {
    ids.push(item.id)
    assert.ok(text(item.label).length <= 12, `message label too long: ${item.id}`)
  }
  assert.ok((contributes['message.actions'] ?? []).length <= 2)

  for (const item of contributes['composer.strip'] ?? []) {
    ids.push(item.id)
    if (item.panel) assert.ok((contributes.panels ?? []).some((p) => p.id === item.panel))
  }
  assert.ok((contributes['composer.strip'] ?? []).length <= 1)

  for (const item of contributes.panels ?? []) {
    ids.push(item.id)
    assert.ok(text(item.title).length <= 16, `panel title too long: ${item.id}`)
    for (const placement of item.placement ?? []) {
      assert.ok(['session.tab', 'features', 'chat.panel', 'plugin'].includes(placement))
    }
  }
  assert.ok((contributes.panels ?? []).length <= 4)

  for (const id of ids) assert.ok(idRe.test(id), `bad id ${id}`)
  assert.equal(new Set(ids).size, ids.length, 'ids unique across slots')

  // `wants: ["message"]` is only meaningful for message.actions
  assert.deepEqual(manifest.wants, ['message'])
  assert.ok((contributes['message.actions'] ?? []).length > 0)

  // every registered handler id in the host matches a manifest entry
  const { host, calls } = seedHost()
  try {
    const manifestIds = new Set(ids)
    for (const entry of calls.ons) assert.ok(manifestIds.has(entry.id), `on(${entry.id}) not in manifest`)
    for (const entry of calls.panels) assert.ok(manifestIds.has(entry.id), `panel(${entry.id}) not in manifest`)
    for (const entry of calls.strips) assert.ok(manifestIds.has(entry.id), `strip(${entry.id}) not in manifest`)
  } finally {
    host.dispose()
  }
})

// ── Part D: v3.3.0 refactor & NA v1 strict schema validation regressions ───────

const ALLOWED_V1_ICONS = new Set([
  'bolt', 'star', 'sparkle', 'heart', 'flag', 'bookmark', 'pin', 'bell', 'clock', 'alarm',
  'calendar', 'todo', 'note', 'document', 'folder', 'search', 'code', 'terminal', 'globe', 'chart',
  'lightbulb', 'book', 'puzzle', 'robot', 'chat', 'mail', 'translate', 'image', 'camera', 'mic',
  'link', 'summary', 'wrench', 'bug', 'travel', 'school', 'home', 'play', 'refresh', 'archive',
  'team', 'wallet', 'palette', 'coin', 'money', 'speaker', 'read', 'copy', 'quote', 'share',
  'edit', 'write', 'save', 'paste', 'add', 'remove', 'delete', 'clear', 'fork', 'regenerate',
  'reply', 'select-text', 'qr', 'download', 'downloads', 'external', 'info', 'warning', 'check', 'done',
  'success', 'error', 'question', 'pending', 'running', 'tip', 'list', 'table', 'panel', 'sidebar',
  'menu', 'more', 'expand', 'collapse', 'file', 'folder-open', 'workspace', 'storage', 'pdf', 'zip',
  'slides', 'article', 'text', 'diff', 'gallery', 'audio', 'music', 'video', 'video-file', 'play-video',
  'pause', 'stop', 'replay', 'generate-image', 'generate-video', 'diagram', 'plugin', 'bot', 'agent', 'skill',
  'model', 'tool', 'workflow', 'goal', 'plan', 'job', 'automation', 'command', 'trajectory', 'web',
  'web-search', 'browser', 'history', 'time', 'today', 'timezone', 'schedule', 'repeat', 'reminder', 'user',
  'account', 'group', 'chats', 'mention', 'invite', 'announcement', 'reaction', 'poll', 'notification', 'send',
  'community', 'forum', 'feedback', 'wechat', 'qq', 'telegram', 'discord', 'phone', 'computer', 'cloud',
  'server', 'power', 'restart', 'retry', 'theme', 'color', 'text-size', 'pet', 'featured', 'badge',
  'favorite', 'settings',
])

function assertValidV1View(view) {
  assertViewBudget(view)
  assert.equal(view.v, 1)
  const walk = (node, p = 'root') => {
    assert.ok(node && typeof node === 'object', `${p}: node must be object`)
    assert.ok(typeof node.type === 'string', `${p}: type required`)
    if (node.icon !== undefined) {
      assert.ok(ALLOWED_V1_ICONS.has(node.icon), `${p}: unsupported icon "${node.icon}"`)
    }
    if (node.type === 'stack' || node.type === 'row') {
      assert.ok(Array.isArray(node.children), `${p}: children array required`)
      node.children.forEach((child, idx) => walk(child, `${p}.children[${idx}]`))
    } else if (node.type === 'options') {
      assert.equal(typeof node.id, 'string', `${p}: options.id required`)
      assert.ok(
        node.selected === undefined ||
          node.selected === null ||
          typeof node.selected === 'string' ||
          Array.isArray(node.selected),
        `${p}: options.selected must be string | string[] | null`,
      )
      for (const opt of node.options ?? []) {
        if (opt && typeof opt === 'object' && opt.value !== undefined) {
          assert.equal(typeof opt.value, 'string', `${p}: option.value must be string`)
        }
      }
    } else if (node.type === 'actions') {
      assert.ok(Array.isArray(node.items) && node.items.length <= 4, `${p}: actions.items <= 4`)
      let primaries = 0
      for (const item of node.items) {
        assert.equal(typeof item.label, 'string')
        assert.ok(item.label.length <= 24, `${p}: action label too long`)
        if (item.icon !== undefined) {
          assert.ok(ALLOWED_V1_ICONS.has(item.icon), `${p}: unsupported action icon "${item.icon}"`)
        }
        if (item.style === 'primary') primaries++
      }
      assert.ok(primaries <= 1, `${p}: at most 1 primary action`)
    } else if (node.type === 'confirm') {
      if (node.confirmLabel !== undefined) assert.ok(String(node.confirmLabel).length <= 12)
      if (node.cancelLabel !== undefined) assert.ok(String(node.cancelLabel).length <= 12)
    } else if (node.type === 'keyValue') {
      assert.ok(Array.isArray(node.items) && node.items.length <= 24)
    } else if (node.type === 'list') {
      assert.ok(Array.isArray(node.items) && node.items.length <= 50)
      for (const row of node.items) {
        if (row.icon !== undefined) {
          assert.ok(ALLOWED_V1_ICONS.has(row.icon), `${p}: unsupported row icon "${row.icon}"`)
        }
      }
    } else if (node.type === 'table') {
      assert.ok(Array.isArray(node.columns) && node.columns.length > 0 && node.columns.length <= 8)
      assert.ok(Array.isArray(node.rows) && node.rows.length <= 50)
    }
  }
  walk(view)
}

test('dshgo NA v1 schema compliance: all 4 panels (collapsed & expanded) pass strict v1 schema validation', () => {
  const { host, calls } = seedHost()
  try {
    host.sessionStore.applyMessage(SID, "_.set('hp', 66)", 1, 'message')
    for (const id of ['tavern-session', 'tavern-cards', 'tavern-vars', 'tavern-greetings']) {
      const spec = panelOf(calls, id)
      const collapsed = spec.view({ sessionId: SID }, { locale: 'zh-CN' })
      assertValidV1View(collapsed)
      spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
      const expanded = spec.view({ sessionId: SID }, { locale: 'zh-CN' })
      assertValidV1View(expanded)
    }
  } finally {
    host.dispose()
  }
})

test('dshgo per-session fold isolation, lazy collapsed evaluation & page-next clamp', () => {
  const { host, calls } = seedHost()
  const SID2 = 'dshgo-sess-2'
  try {
    for (let i = 0; i < 24; i++) {
      host.libraryStore.createCard({ name: `测试角色${i}`, firstMessage: 'hi' })
    }
    host.sessionStore.saveBinding(SID2, { enabled: false })
    const sessionSpec = panelOf(calls, 'tavern-session')
    // Expanding session 1 MUST NOT expand session 2
    sessionSpec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    const s1Expanded = sessionSpec.view({ sessionId: SID }, {})
    const s2Collapsed = sessionSpec.view({ sessionId: SID2 }, {})
    assert.ok(s1Expanded.children.some((c) => c.type === 'keyValue'))
    assert.ok(!s2Collapsed.children.some((c) => c.type === 'keyValue'))

    // Lazy collapsed evaluation: tavern-cards stays collapsed -> store error is NOT triggered
    const cardsSpec = panelOf(calls, 'tavern-cards')
    const origListCards = host.libraryStore.listCards.bind(host.libraryStore)
    host.libraryStore.listCards = () => {
      throw new Error('should not be called when collapsed')
    }
    const cardsCollapsed = cardsSpec.view({ sessionId: SID }, {})
    assertValidV1View(cardsCollapsed)
    host.libraryStore.listCards = origListCards

    // page-next clamps cleanly at last page (25 cards -> page 0 has 20, page 1 has 5)
    cardsSpec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    for (let i = 0; i < 5; i++) {
      cardsSpec.actions['page-next']({ sessionId: SID }, {})
    }
    const clampedView = cardsSpec.view({ sessionId: SID }, {})
    assert.equal(clampedView.children.find((c) => c.type === 'list').items.length, 5)
  } finally {
    host.dispose()
  }
})

test('dshgo event-driven strip: emits immediately on sessionStore & libraryStore changes and stops on unsubscribe', () => {
  const { host, calls, card } = seedHost()
  try {
    const emits = []
    const off = calls.strips[0].dataFn({ sessionId: SID }, (data) => emits.push(data), { locale: 'zh-CN' })
    assert.equal(emits.length, 1)
    assert.ok(emits[0].text.includes('白凝冰'))

    // Session var mutation immediately emits without polling delay
    host.sessionStore.applyMessage(SID, "_.set('mp', 42)", 1, 'message')
    assert.equal(emits.length, 2)
    assert.ok(emits[1].text.includes('1变量'))

    // Library card rename immediately emits
    host.libraryStore.updateCard(card.id, { name: '新名角色' })
    assert.equal(emits.length, 3)
    assert.ok(emits[2].text.includes('新名角色'))

    // Duplicate binding write with identical state is deduplicated
    host.sessionStore.saveBinding(SID, { greetingIndex: 1 })
    assert.equal(emits.length, 3)

    // Unsubscribe stops all further pushes
    off()
    host.sessionStore.saveBinding(SID, { enabled: false })
    assert.equal(emits.length, 3)
  } finally {
    host.dispose()
  }
})

test('v3.4.0 dshgo vars panel: one-tap rollback-prev restores previous snapshot & passes NA v1 schema', () => {
  const { host, calls } = seedHost()
  try {
    host.sessionStore.replaceState(SID, { hp: 100 }, 'manual', 1)
    host.sessionStore.replaceState(SID, { hp: 20 }, 'message', 2)

    const varsSpec = panelOf(calls, 'tavern-vars')
    varsSpec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })
    const expanded = varsSpec.view({ sessionId: SID }, { locale: 'zh-CN' })
    assertValidV1View(expanded)
    const actionsNode = expanded.children.find(
      (c) => c.type === 'actions' && c.items.some((i) => i.id === 'rollback-prev'),
    )
    assert.ok(actionsNode, 'Expanded vars view should expose rollback-prev action when ≥2 snapshots exist')

    const res = varsSpec.actions['rollback-prev']({ sessionId: SID }, { surface: 'panel', locale: 'zh-CN' })
    assert.equal(res.refresh, true)
    assert.equal(host.sessionStore.getVariables(SID).state.hp, 100)
  } finally {
    host.dispose()
  }
})

test('v3.4.0 dshgo session hub tabs: presets, worldbooks, memory & author note pass strict NA v1 schema and respect zero-intervention', async () => {
  const { host, calls } = seedHost()
  try {
    const presetA = host.libraryStore.createPreset({
      name: '慢热细腻文风',
      description: '注重心理与环境描写',
      modules: [
        { id: 'm1', name: '核心规则', content: '保持细腻文风', enabled: true, role: 'system', order: 0 },
      ],
      sampling: { temperature: 0.9 },
    })
    const wb1 = host.libraryStore.createWorldbook({
      name: '江湖门派录',
      source: 'global',
      enabled: true,
      triggerMode: 'keyword',
      entries: [
        { id: 'e1', name: '青云宗', keys: ['青云'], content: '正道大派', enabled: true, constant: false, order: 1, position: 'before' },
      ],
    })
    host.sessionStore.addMemoryItem(SID, '第一幕：雨夜相逢', 'manual')
    host.sessionStore.addMemoryItem(SID, '第二幕：约定同行', 'summary')
    host.sessionStore.saveBinding(SID, { authorNote: '保持古风克制语调' })

    const spec = panelOf(calls, 'tavern-session')
    spec.actions['toggle-fold']({ sessionId: SID }, { surface: 'panel' })

    // 1. Presets tab: binds & clears preset without force-enabling disabled session
    spec.actions['session-tab']({ sessionId: SID }, { value: { value: 'presets' } })
    const presetsView = spec.view({ sessionId: SID }, { locale: 'zh-CN' })
    assertValidV1View(presetsView)
    host.sessionStore.saveBinding(SID, { enabled: false })
    const bindRes = spec.actions['bind-preset']({ sessionId: SID }, { value: { presetId: presetA.id } })
    assert.equal(bindRes.refresh, true)
    assert.equal(host.sessionStore.getBinding(SID).writingPresetId, presetA.id)
    assert.equal(host.sessionStore.getBinding(SID).enabled, false, 'bind-preset must NEVER force-enable disabled session')
    const clearRes = spec.actions['clear-preset']({ sessionId: SID }, {})
    assert.equal(clearRes.refresh, true)
    assert.equal(host.sessionStore.getBinding(SID).writingPresetId, null)

    // 2. Worldbooks tab: toggles worldbook & switches trigger mode without force-enabling
    spec.actions['session-tab']({ sessionId: SID }, { value: { value: 'worldbooks' } })
    const wbView = spec.view({ sessionId: SID }, { locale: 'zh-CN' })
    assertValidV1View(wbView)
    const togWb = spec.actions['toggle-worldbook']({ sessionId: SID }, { value: { worldbookId: wb1.id } })
    assert.equal(togWb.refresh, true)
    assert.ok(host.sessionStore.getBinding(SID).worldbookIds.includes(wb1.id))
    assert.equal(host.sessionStore.getBinding(SID).worldbookSelectionExplicit, true)
    assert.equal(host.sessionStore.getBinding(SID).enabled, false, 'toggle-worldbook must NEVER force-enable disabled session')
    spec.actions['wb-mode']({ sessionId: SID }, { value: { value: 'full' } })
    assert.equal(host.sessionStore.getBinding(SID).worldbookMode, 'full')

    // 3. Memory tab: renders items, delete-latest requires confirmed, async summarize degrades gracefully to toast
    spec.actions['session-tab']({ sessionId: SID }, { value: { value: 'memory' } })
    const memView = spec.view({ sessionId: SID }, { locale: 'zh-CN' })
    assertValidV1View(memView)
    assert.equal(spec.actions['delete-latest-memory']({ sessionId: SID }, { value: { confirmed: false } }), undefined)
    assert.equal(host.sessionStore.getMemory(SID).items.length, 2)
    const delRes = spec.actions['delete-latest-memory']({ sessionId: SID }, { value: { confirmed: true } })
    assert.equal(delRes.refresh, true)
    assert.equal(host.sessionStore.getMemory(SID).items.length, 1)
    const sumRes = await spec.actions['summarize-memory']({ sessionId: SID }, { locale: 'zh-CN' })
    assert.ok(typeof sumRes.toast === 'string' && sumRes.toast.length > 0, 'Unconfigured LLM should return friendly toast')

    // 4. Author Note tab: pause/enable, switch to in-chat, adjust depth, cycle role
    spec.actions['session-tab']({ sessionId: SID }, { value: { value: 'note' } })
    const noteView1 = spec.view({ sessionId: SID }, { locale: 'zh-CN' })
    assertValidV1View(noteView1)
    spec.actions['toggle-author-note']({ sessionId: SID }, {})
    assert.equal(host.sessionStore.getBinding(SID).authorNoteEnabled, false)
    spec.actions['toggle-author-note']({ sessionId: SID }, {})
    assert.equal(host.sessionStore.getBinding(SID).authorNoteEnabled, true)
    spec.actions['an-position']({ sessionId: SID }, { value: { value: 'in-chat' } })
    spec.actions['an-depth']({ sessionId: SID }, { value: { value: '4' } })
    spec.actions['cycle-an-role']({ sessionId: SID }, {})
    const finalB = host.sessionStore.getBinding(SID)
    assert.equal(finalB.authorNotePosition, 'in-chat')
    assert.equal(finalB.authorNoteDepth, 4)
    assert.equal(finalB.authorNoteRole, 'user')
    const noteView2 = spec.view({ sessionId: SID }, { locale: 'zh-CN' })
    assertValidV1View(noteView2)
    assert.ok(noteView2.children.some((c) => c.type === 'options' && c.id === 'an-depth' && c.selected === '4'))

    // 5. Pure builders also pass strict NA v1 schema directly (including empty / no-session states)
    assertValidV1View(buildPresetsTabView({ hasSession: false, boundPresetId: null, boundPresetName: null, presets: [], page: 0 }))
    assertValidV1View(buildWorldbooksTabView({ hasSession: false, worldbookMode: 'inherit', worldbooks: [], page: 0 }))
    assertValidV1View(buildMemoryTabView({ hasSession: false, items: [], lastSummarizedFloor: 0 }))
    assertValidV1View(buildAuthorNoteTabView({ hasSession: false, authorNote: '', authorNoteEnabled: true, authorNotePosition: 'post-history', authorNoteDepth: 2, authorNoteRole: 'system' }))
  } finally {
    host.dispose()
  }
})
