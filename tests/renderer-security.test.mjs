import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { bundleToString } from '../scripts/build.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

async function loadShimModule() {
  const code = await bundleToString(path.join(rootDir, 'src/client/renderer/card-compat-shim.ts'), {
    format: 'es',
    external: (id) => id.startsWith('node:'),
  })
  const url = 'data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64')
  return import(url)
}

const shimMod = await loadShimModule()

test('Sandbox Shim (#16): injects after real <head>, ignores <head> inside <script> and comments, preserves <!doctype>', () => {
  const tricky = [
    '<!doctype html>',
    '<!-- fake <head> inside comment -->',
    '<html><head><title>Card</title></head><body><script>var s = "<head>";</script></body></html>',
  ].join('\n')

  const doc = shimMod.buildCardSandboxDocument(tricky, {
    uid: 'hud-1',
    charName: '艾琳',
    userName: '阿明',
    sessionId: 'session-1',
    initialVars: { hp: 88 },
    kvSeed: { theme: 'night' },
  })

  assert.ok(doc.startsWith('<!doctype html>'), '<!doctype html> must stay first (no quirks mode)')
  const realHeadEnd = doc.indexOf('<head>') + '<head>'.length
  const shimIdx = doc.indexOf('__tv3CompatOn')
  const cardScriptIdx = doc.indexOf('var s = "<head>"')
  assert.ok(shimIdx >= realHeadEnd && shimIdx < cardScriptIdx, 'Shim must be injected right after real <head> and before card scripts')

  // Idempotent if called twice
  const doc2 = shimMod.buildCardSandboxDocument(doc, {
    uid: 'hud-1',
    charName: '艾琳',
    userName: '阿明',
    sessionId: 'session-1',
  })
  assert.equal(doc2.split('__tv3CompatOn').length - 1, doc.split('__tv3CompatOn').length - 1)
})

test('Sandbox Shim (#16): live VM execution recovers localStorage SecurityError, exposes triggerSlash & eventOn', () => {
  const doc = shimMod.buildCardSandboxDocument('<!doctype html><html><head></head><body></body></html>', {
    uid: 'hud-vm',
    charName: '雪莉',
    userName: '林风',
    sessionId: 's1',
    initialVars: { gold: 42 },
    kvSeed: { savedTheme: 'dark' },
  })
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(doc)
  assert.ok(scriptMatch?.[1], 'Shim script tag must exist')

  const posted = []
  const sandbox = {
    console,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    Promise,
    Set,
    Map,
    Date,
    RegExp,
    Error,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    document: {
      readyState: 'complete',
      documentElement: { scrollHeight: 320 },
      body: { scrollHeight: 320, offsetHeight: 320 },
      addEventListener: () => {},
      querySelectorAll: () => [],
      getElementById: () => null,
    },
    parent: { postMessage: (msg) => posted.push(msg) },
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.top = sandbox.parent

  // Simulate opaque sandbox SecurityError on localStorage getter!
  Object.defineProperty(sandbox, 'localStorage', {
    configurable: true,
    get() {
      const err = new Error('The document is sandboxed and lacks allow-same-origin')
      err.name = 'SecurityError'
      throw err
    },
  })
  Object.defineProperty(sandbox, 'sessionStorage', {
    configurable: true,
    get() {
      const err = new Error('SecurityError')
      err.name = 'SecurityError'
      throw err
    },
  })

  vm.createContext(sandbox)
  vm.runInContext(scriptMatch[1], sandbox)

  // Verify storage shim rescued localStorage & loaded kvSeed
  assert.equal(sandbox.localStorage.getItem('savedTheme'), 'dark')
  sandbox.localStorage.setItem('fontSize', '16')
  assert.equal(sandbox.localStorage.getItem('fontSize'), '16')

  // Verify ST / TavernHelper / Mvu / triggerSlash / eventOn exist and work
  assert.equal(typeof sandbox.eventOn, 'function')
  assert.equal(typeof sandbox.triggerSlash, 'function')
  assert.equal(sandbox.SillyTavern.getContext().name1, '林风')
  assert.equal(sandbox.SillyTavern.getContext().name2, '雪莉')
  assert.equal(sandbox.TavernHelper.getVariables().stat_data.gold, 42)

  // triggerSlash('/send hello|/trigger') must postMessage __tvHud op:'send'
  sandbox.triggerSlash('/send 推开酒馆木门|/trigger')
  assert.ok(
    posted.some((m) => m && m.__tvHud === 'hud-vm' && m.op === 'send' && m.text === '推开酒馆木门'),
    'triggerSlash(/send ...) must forward text to host via postMessage',
  )

  // era:requestWriteDone must emit era:writeDone with statWithoutMeta
  let eraDetail = null
  sandbox.eventOn('era:writeDone', (d) => { eraDetail = d })
  sandbox.eventEmit('era:requestWriteDone')
  assert.ok(eraDetail && eraDetail.statWithoutMeta && eraDetail.statWithoutMeta.gold === 42)

  // P1-1: Shim must reject prototype pollution via /setvar & insertOrAssignVariables
  sandbox.triggerSlash('/setvar __proto__.shimPolluted=yes')
  sandbox.TavernHelper.insertOrAssignVariables(JSON.parse('{"__proto__":{"shimPolluted":"yes"},"hp":99}'))
  assert.equal(sandbox.Object.prototype.shimPolluted, undefined, 'Shim must NEVER pollute Object.prototype')
  assert.equal(sandbox.TavernHelper.getVariables().stat_data.hp, 99)
})

test('HUD Height Convergence (#18): locks repeating +8px viewport feedback, still allows >40px growth & shrinking', () => {
  const rec = {
    isFloat: false,
    curHeight: 600,
    lastSmallDelta: 0,
    steadyHits: 0,
    locked: false,
    frame: { style: { height: '600px' } },
  }

  // Self-referential card reports cur + 8 every tick -> must converge and lock!
  for (let i = 0; i < 20; i++) {
    shimMod.applyConvergentHeight(rec, rec.curHeight + 8)
  }
  assert.equal(rec.locked, true, 'Must lock on repeating +8px feedback loop')
  assert.ok(rec.curHeight <= 624, `Height must stay bounded, got ${rec.curHeight}`)

  // Real large content jump (+300px) must unlock and apply immediately
  shimMod.applyConvergentHeight(rec, rec.curHeight + 300)
  assert.equal(rec.locked, false)
  assert.ok(rec.curHeight >= 900)

  // Shrinking must always apply
  shimMod.applyConvergentHeight(rec, 420)
  assert.equal(rec.curHeight, 420)
})

test('Built Artifacts & DSH Display Checklist: zero security violations, zero hostile CSS, valid metadata & SVG icon', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  const hostJs = fs.readFileSync(path.join(rootDir, 'lib/index.js'), 'utf8')
  const clientJs = fs.readFileSync(path.join(rootDir, 'lib/client.js'), 'utf8')
  const iconSvg = fs.readFileSync(path.join(rootDir, 'icon.svg'), 'utf8')
  const localeEn = JSON.parse(fs.readFileSync(path.join(rootDir, 'locale/en.json'), 'utf8'))
  const localeZh = JSON.parse(fs.readFileSync(path.join(rootDir, 'locale/zh.json'), 'utf8'))
  const patchYml = fs.readFileSync(path.join(rootDir, 'cordis.patch.yml'), 'utf8')

  // Manifest checks
  assert.equal(pkg.name, 'dsh-tavern')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.equal(pkg.exports['.'], './lib/index.js')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.ok(patchYml.includes("name: 'dsh-tavern'"))
  assert.ok(patchYml.includes('id: preset-tavern'), 'Bundle cordis.patch.yml should carry the uninstall-clean preset-tavern row')
  assert.ok(patchYml.includes("prefix: ''"), 'Bundle preset-tavern must declare persona prefix')
  assert.ok(patchYml.includes('includeRuntimeContext: false'), 'Bundle preset-tavern must suppress optional runtime-context')
  assert.ok(!/complete\s*:\s*true/i.test(patchYml), 'Bundle preset-tavern must NEVER set complete: true')

  // Security & DSH practice checks
  assert.ok(!/allow-same-origin/i.test(clientJs), 'Must NEVER include allow-same-origin')
  assert.ok(!/!important/i.test(clientJs), 'Must NEVER inject !important CSS (issue muv#3)')
  assert.ok(!clientJs.includes('@deepseek-ai/dsh-client-ui-primitives'), 'Must NOT require ui-primitives')
  assert.ok(!clientJs.includes('dangerouslySetInnerHTML'), 'Must NOT use dangerouslySetInnerHTML')
  assert.ok(!clientJs.includes('@local/') && !hostJs.includes('@local/'), 'Must NOT reference @local/')
  assert.ok(clientJs.includes('id: "dsh-tavern"'), 'Client bundle must register id "dsh-tavern"')

  // Icon & locale checks
  assert.ok(iconSvg.includes('viewBox="0 0 36 36"'))
  assert.ok(!/<(?:script|style|text|foreignObject|image)\b/i.test(iconSvg))
  assert.ok(localeEn.meta.title && localeEn.meta.description)
  assert.ok(localeZh.meta.title && localeZh.meta.description)

  // Gap #1: Real DSH 0.2.2-rc.5 chat selectors & reasoning immunity present in client bundle
  assert.ok(
    clientJs.includes('data-chat-flow-kind="assistant-step"'),
    'Client observer must target real DSH 0.2.2-rc.5 assistant-step rows',
  )
  assert.ok(
    clientJs.includes('data-chat-group-part="reasoning"'),
    'Client observer & pipeline must strictly ignore DSH 0.2.2-rc.5 reasoning blocks',
  )
  assert.ok(
    clientJs.includes('data-tv3-folded'),
    'Client pipeline must include non-destructive raw directive folding',
  )
})

test('Gap #1 & #4 (P0-2/P1-3): real runtime execution of applyTextDisplayPass on DSH FenceCodeBlock & ReasoningRow DOM', async () => {
  // Build display-pipeline with lightweight in-memory mock for react/store so we execute the REAL function!
  const pipelineCode = await bundleToString(path.join(rootDir, 'src/client/renderer/display-pipeline.ts'), {
    format: 'es',
    external: (id) => id === 'react' || id === 'react-dom' || id.startsWith('node:'),
  })
  // Stub out bare `import ... from 'react'` since applyTextDisplayPass never calls React
  const runnable = pipelineCode.replace(
    /import\s+(?:[^;]*from\s+)?['"]react['"];?/g,
    'const useCallback=x=>x, useEffect=()=>{}, useSyncExternalStore=(_,g)=>g();',
  )
  const mod = await import('data:text/javascript;base64,' + Buffer.from(runnable, 'utf8').toString('base64'))

  // Minimal DOM node mock implementing the exact DOM APIs used by applyTextDisplayPass
  class FakeNode {
    constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; this.childNodes = [] }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null }
    appendChild(child) { child.parentNode = this; this.childNodes.push(child); return child }
  }
  class FakeText extends FakeNode {
    constructor(val) { super(3); this.nodeValue = val }
    get textContent() { return this.nodeValue }
  }
  class FakeEl extends FakeNode {
    constructor(tag, attrs = {}, cls = '') {
      super(1)
      this.tagName = tag.toUpperCase()
      this.attrs = { ...attrs }
      this.classListMutated = false
      const classes = new Set(cls ? cls.split(/\s+/).filter(Boolean) : [])
      this._classes = classes
      this.classList = {
        contains: (c) => classes.has(c),
        add: (c) => { this.classListMutated = true; classes.add(c) },
        remove: (c) => { this.classListMutated = true; classes.delete(c) },
      }
      this.dataset = new Proxy({}, {
        get: (_t, k) => this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())],
        set: (_t, k, v) => { this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())] = String(v); return true },
        deleteProperty: (_t, k) => { delete this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())]; return true },
      })
    }
    get className() { return Array.from(this._classes).join(' ') }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1) }
    get textContent() { return this.childNodes.map((n) => n.textContent).join('') }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null }
    hasAttribute(k) { return k in this.attrs }
    matches(sel) {
      return sel.split(',').some((s) => {
        s = s.trim()
        if (s.startsWith('.')) return this._classes.has(s.slice(1))
        const am = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(s)
        if (am) return am[2] !== undefined ? this.attrs[am[1]] === am[2] : am[1] in this.attrs
        return this.tagName.toLowerCase() === s.toLowerCase()
      })
    }
    closest(sel) {
      let cur = this
      while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement }
      return null
    }
    querySelector(sel) {
      const parts = sel.trim().split(/\s+/)
      const findOne = (node, idx) => {
        for (const ch of node.children) {
          if (ch.matches(parts[idx])) {
            if (idx === parts.length - 1) return ch
            const deeper = findOne(ch, idx + 1)
            if (deeper) return deeper
          }
          const rec = findOne(ch, idx)
          if (rec) return rec
        }
        return null
      }
      return findOne(this, 0)
    }
  }

  // Construct real DSH 0.2.2-rc.5 message fixture
  const root = new FakeEl('div', { 'data-chat-flow-kind': 'assistant-step', 'data-chat-group-part': 'response' })

  const proseP = new FakeEl('p')
  const proseTxt = new FakeText('欢迎来到酒馆：\\u4f60\\u597d！')
  proseP.appendChild(proseTxt)
  root.appendChild(proseP)

  const codeEl = new FakeEl('code')
  const codeTxt = new FakeText('\\u4f60\\u597d')
  codeEl.appendChild(codeTxt)
  root.appendChild(codeEl)

  const reasoningEl = new FakeEl('div', { 'data-chat-group-part': 'reasoning' })
  const reasonTxt = new FakeText('思考 \\u4f60\\u597d')
  reasoningEl.appendChild(reasonTxt)
  root.appendChild(reasoningEl)

  const mixedP = new FakeEl('p')
  mixedP.appendChild(new FakeText('她轻笑道。<Status_block>hp:10</Status_block>'))
  root.appendChild(mixedP)

  const dirP = new FakeEl('p')
  dirP.appendChild(new FakeText('<UpdateVariable><JSONPatch>[{"op":"add","path":"/hp","value":99}]</JSONPatch></UpdateVariable>'))
  root.appendChild(dirP)

  // Real DSH 0.2.2-rc.5 FenceCodeBlock (.md-code-block + banner "html Copy" + content pre)
  const fence = new FakeEl('div', {}, 'md-code-block')
  const banner = new FakeEl('div', { 'data-code-block-banner': 'true' })
  banner.appendChild(new FakeText('html Copy'))
  const contentWrap = new FakeEl('div', { 'data-code-block-content': 'true' })
  const pre = new FakeEl('pre')
  pre.appendChild(new FakeText('<style>.hud{color:red}</style><div class="hud">HP 100</div>'))
  contentWrap.appendChild(pre)
  fence.appendChild(banner)
  fence.appendChild(contentWrap)
  root.appendChild(fence)

  const unicodeRule = {
    id: 'builtin-unicode-unescape',
    name: 'unicode',
    findRegex: '/\\\\u([0-9a-fA-F]{4})/g',
    replaceString: '__UNICODE_UNESCAPE__',
    placement: [2],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
  }

  const dispose = mod.applyTextDisplayPass(root, [unicodeRule], { char: '艾琳', user: '林风' }, true)

  // 1. Plain-text regex transformed prose ONLY; code & reasoning stayed untouched!
  assert.equal(proseTxt.nodeValue, '欢迎来到酒馆：你好！')
  assert.equal(codeTxt.nodeValue, '\\u4f60\\u597d', '<code> text must NOT be touched')
  assert.equal(reasonTxt.nodeValue, '思考 \\u4f60\\u597d', 'reasoning block must NOT be touched')

  // 2. Pure directive <p> AND entire DSH .md-code-block folded atomically, mixed prose NOT folded, ZERO classList mutation!
  assert.equal(dirP.dataset.tv3Folded, '1', 'Pure directive <p> must be folded')
  assert.equal(fence.dataset.tv3Folded, '1', 'Entire DSH .md-code-block (incl. banner) must be folded atomically')
  assert.equal(mixedP.dataset.tv3Folded, undefined, 'Mixed prose block must NOT be folded')
  assert.equal(dirP.classListMutated, false, 'Must NEVER mutate host classList (avoids MutationObserver self-trigger)')
  assert.equal(fence.classListMutated, false, 'Must NEVER mutate host classList on .md-code-block')

  // 3. Disposer cleanly restores EVERYTHING
  dispose()
  assert.equal(proseTxt.nodeValue, '欢迎来到酒馆：\\u4f60\\u597d！', 'Disposer must restore original text')
  assert.equal(dirP.dataset.tv3Folded, undefined, 'Disposer must clear data-tv3-folded')
  assert.equal(fence.dataset.tv3Folded, undefined, 'Disposer must clear data-tv3-folded on .md-code-block')
})

test('Sandbox Shim: supports lodash (_), jQuery ($), getAllVariables, waitGlobalInitialized, errorCatched, resizeIframe & virtual composer', async () => {
  const doc = shimMod.buildCardSandboxDocument('<!doctype html><html><head></head><body><div id="sys-date"></div><div id="grid"></div></body></html>', {
    uid: 'hud-jq',
    charName: '昔涟',
    userName: '旅人',
    sessionId: 's-jq',
    initialVars: {
      系统: { 日期: ['2025年04月10日', 'desc'] },
      昔涟: { 好感度: [30, 'desc'] },
    },
  })
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(doc)
  assert.ok(scriptMatch?.[1])

  const posted = []
  const mkEl = (id) => {
    const el = {
      id,
      nodeType: 1,
      textContent: '',
      innerHTML: '',
      value: '',
      style: {},
      children: [],
      childNodes: [],
      classList: new Set(),
      dataset: {},
      _listeners: {},
      appendChild(ch) { this.children.push(ch); this.childNodes.push(ch); return ch },
      addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn) },
      dispatchEvent(ev) { (this._listeners[ev.type] || []).forEach((fn) => fn(ev)); return true },
      focus() {},
      setSelectionRange() {},
    }
    el.classList.contains = (c) => Set.prototype.has.call(el.classList, c)
    return el
  }
  const sysDateEl = mkEl('sys-date')
  const gridEl = mkEl('grid')
  const msgListeners = []

  const sandbox = {
    console,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    Promise,
    Set,
    Map,
    Date,
    RegExp,
    Error,
    Event: class { constructor(type) { this.type = type } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener(ev, fn) { if (ev === 'message') msgListeners.push(fn) },
    removeEventListener: () => {},
    document: {
      readyState: 'complete',
      documentElement: { scrollHeight: 200, style: {} },
      body: { scrollHeight: 200, offsetHeight: 200, style: {} },
      addEventListener: () => {},
      querySelectorAll: (sel) => (sel === '#sys-date' ? [sysDateEl] : sel === '#grid' ? [gridEl] : []),
      getElementById: (id) => (id === 'sys-date' ? sysDateEl : id === 'grid' ? gridEl : null),
      createElement: (tag) => mkEl(tag),
      createTextNode: (txt) => ({ nodeType: 3, textContent: txt }),
    },
    parent: { postMessage: (msg) => posted.push(msg) },
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.top = sandbox.parent

  vm.createContext(sandbox)
  vm.runInContext(scriptMatch[1], sandbox)

  // Typical ST / MVU card script execution pattern
  let ranInit = false
  const initFn = sandbox.errorCatched(async () => {
    await sandbox.waitGlobalInitialized('Mvu')
    const allVars = sandbox.getAllVariables()
    const stat = sandbox._.get(allVars, 'stat_data', {})
    const dt = sandbox._.get(stat, '系统.日期[0]', '未知')
    sandbox.$('#sys-date').text(dt)
    sandbox.$('#grid').empty().append('卡面')
    ranInit = true
  })
  sandbox.$(initFn)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(ranInit, true)
  assert.equal(sysDateEl.textContent, '2025年04月10日')
  assert.equal(gridEl.childNodes[0].textContent, '卡面')

  // Virtual #send_textarea + #send_but bridge (Meowssiah getElementById + startup homepage querySelector)
  const vTa = sandbox.document.getElementById('send_textarea')
  const vBtn = sandbox.document.getElementById('send_but')
  assert.ok(vTa && vBtn)
  if (typeof sandbox.document.querySelector === 'function') {
    assert.equal(sandbox.document.querySelector('#send_textarea'), vTa)
    assert.equal(sandbox.document.querySelector('textarea#send_textarea'), vTa)
    assert.equal(sandbox.document.querySelector('#send_but'), vBtn)
  }
  vTa.value = '选择行动A'
  vBtn.click()
  assert.ok(posted.some((m) => m && m.op === 'send' && m.text === '选择行动A' && m.replace === true))

  // resizeIframe message bridge
  for (const fn of msgListeners) fn({ data: { type: 'resizeIframe', height: 480 } })
  assert.ok(posted.some((m) => m && m.op === 'height' && m.h === 480))

  // ERA PC/mobile status bar event protocol: era:getCurrentVars -> era:queryResult & era:forceSync -> era:writeDone
  let eraQueryGot = null
  let eraWriteGot = null
  sandbox.window.eventOn('era:queryResult', (detail) => { eraQueryGot = detail })
  sandbox.window.eventOn('era:writeDone', (detail) => { eraWriteGot = detail })
  sandbox.window.eventEmit('era:getCurrentVars')
  assert.ok(eraQueryGot && eraQueryGot.queryType === 'getCurrentVars', 'era:getCurrentVars must emit era:queryResult')
  assert.equal(eraQueryGot.result?.statWithoutMeta?.系统?.日期?.[0], '2025年04月10日')
  sandbox.window.eventEmit('era:forceSync', { mode: 'latest' })
  assert.equal(eraWriteGot?.statWithoutMeta?.昔涟?.好感度?.[0], 30)
})

test('Multi-node DOM Span Folding: strips bare DSH HTML Text nodes & multi-paragraph CoT/options/summary while keeping story prose intact', async () => {
  const pipelineCode = await bundleToString(path.join(rootDir, 'src/client/renderer/display-pipeline.ts'), {
    format: 'es',
    external: (id) => id === 'react' || id === 'react-dom' || id.startsWith('node:'),
  })
  const runnable = pipelineCode.replace(
    /import\s+(?:[^;]*from\s+)?['"]react['"];?/g,
    'const useCallback=x=>x, useEffect=()=>{}, useSyncExternalStore=(_,g)=>g();',
  )
  const mod = await import('data:text/javascript;base64,' + Buffer.from(runnable, 'utf8').toString('base64'))

  class FakeNode {
    constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; this.childNodes = [] }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null }
    appendChild(child) { child.parentNode = this; this.childNodes.push(child); return child }
  }
  class FakeText extends FakeNode {
    constructor(val) { super(3); this.nodeValue = val }
    get textContent() { return this.nodeValue }
  }
  class FakeEl extends FakeNode {
    constructor(tag, attrs = {}, cls = '') {
      super(1)
      this.tagName = tag.toUpperCase()
      this.attrs = { ...attrs }
      const classes = new Set(cls ? cls.split(/\s+/).filter(Boolean) : [])
      this._classes = classes
      this.classList = { contains: (c) => classes.has(c) }
      this.dataset = new Proxy({}, {
        get: (_t, k) => this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())],
        set: (_t, k, v) => { this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())] = String(v); return true },
        deleteProperty: (_t, k) => { delete this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())]; return true },
      })
    }
    get className() { return Array.from(this._classes).join(' ') }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1) }
    get textContent() { return this.childNodes.map((n) => n.textContent).join('') }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null }
    matches(sel) {
      return sel.split(',').some((s) => {
        s = s.trim()
        if (s.startsWith('.')) return this._classes.has(s.slice(1))
        const am = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(s)
        if (am) return am[2] !== undefined ? this.attrs[am[1]] === am[2] : am[1] in this.attrs
        return this.tagName.toLowerCase() === s.toLowerCase()
      })
    }
    closest(sel) {
      let cur = this
      while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement }
      return null
    }
    querySelector() { return null }
  }

  // Replicate DSH MarkdownText output (bare Text nodes from case 'html' + <p>/<ul> blocks)
  const root = new FakeEl('div', { 'data-chat-flow-kind': 'assistant-step', 'data-chat-group-part': 'response' })
  const tOpenThink = new FakeText('<think_nya>')
  const pThink1 = new FakeEl('p'); pThink1.appendChild(new FakeText('第一段思考。'))
  const pThink2 = new FakeEl('p'); pThink2.appendChild(new FakeText('第二段思考。'))
  const tCloseThink = new FakeText('</think_nya>')
  const tOpenGame = new FakeText('<game>')
  const pStory = new FakeEl('p')
  pStory.appendChild(new FakeText('阳光洒在客厅里，她轻声提到'))
  const inlineCode = new FakeEl('code'); inlineCode.appendChild(new FakeText('<game>'))
  pStory.appendChild(inlineCode)
  pStory.appendChild(new FakeText('标签。'))
  const tCloseGame = new FakeText('</game>')
  const tOpts = new FakeText('<options>\n<option>😏 选项A</option>\n</options>')
  const tOpenSum = new FakeText('<summary>')
  const ulSum = new FakeEl('ul')
  const liSum = new FakeEl('li'); liSum.appendChild(new FakeText('场记条目'))
  ulSum.appendChild(liSum)
  const tCloseSum = new FakeText('</summary>')

  for (const n of [tOpenThink, pThink1, pThink2, tCloseThink, tOpenGame, pStory, tCloseGame, tOpts, tOpenSum, ulSum, tCloseSum]) {
    root.appendChild(n)
  }

  const dispose = mod.applyTextDisplayPass(root, [], { char: '角色', user: '旅人' }, true, {
    foldTargets: [
      '<think_nya>\n第一段思考。\n\n第二段思考。\n</think_nya>',
      '<options>\n<option>😏 选项A</option>\n</options>',
      '<summary>\n场记条目\n</summary>',
    ],
    stripTagTokens: ['<game>', '</game>'],
  })

  // Bare Text tags cleared, multi-paragraph <p>/<ul> folded, story prose & inline <code> preserved!
  assert.equal(tOpenThink.nodeValue, '')
  assert.equal(tCloseThink.nodeValue, '')
  assert.equal(tOpenGame.nodeValue, '')
  assert.equal(tCloseGame.nodeValue, '')
  assert.equal(tOpts.nodeValue, '')
  assert.equal(pThink1.dataset.tv3Folded, '1')
  assert.equal(pThink2.dataset.tv3Folded, '1')
  assert.equal(ulSum.dataset.tv3Folded, '1')
  assert.equal(pStory.dataset.tv3Folded, undefined)
  assert.equal(inlineCode.textContent, '<game>')
  assert.ok(pStory.textContent.includes('阳光洒在客厅里'))

  // Full clean restore on dispose
  dispose()
  assert.equal(tOpenThink.nodeValue, '<think_nya>')
  assert.equal(tOpenGame.nodeValue, '<game>')
  assert.equal(tOpts.nodeValue, '<options>\n<option>😏 选项A</option>\n</options>')
  assert.equal(pThink1.dataset.tv3Folded, undefined)
  assert.equal(ulSum.dataset.tv3Folded, undefined)
})

test('End-to-end decorateMessageElement: folds CoT with inline <code> tags, preserves inline <code> in prose, renders summary/comment/options cards & folds internal <hr>', async () => {
  const pipelineCode = await bundleToString(path.join(rootDir, 'src/client/renderer/display-pipeline.ts'), {
    format: 'es',
    external: (id) => id === 'react' || id === 'react-dom' || id.startsWith('node:'),
  })
  const runnable = pipelineCode.replace(
    /import\s+(?:[^;]*from\s+)?['"]react['"];?/g,
    'const useCallback=x=>x, useEffect=()=>{}, useSyncExternalStore=(_,g)=>g();',
  )
  const mod = await import('data:text/javascript;base64,' + Buffer.from(runnable, 'utf8').toString('base64'))

  class FakeNode {
    constructor(nodeType) { this.nodeType = nodeType; this.parentNode = null; this.childNodes = [] }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null }
    get firstChild() { return this.childNodes[0] ?? null }
    appendChild(child) { child.parentNode = this; this.childNodes.push(child); return child }
    insertBefore(child, ref) {
      child.parentNode = this
      if (!ref) { this.childNodes.push(child); return child }
      const idx = this.childNodes.indexOf(ref)
      if (idx < 0) this.childNodes.push(child)
      else this.childNodes.splice(idx, 0, child)
      return child
    }
    remove() {
      if (!this.parentNode) return
      const idx = this.parentNode.childNodes.indexOf(this)
      if (idx >= 0) this.parentNode.childNodes.splice(idx, 1)
      this.parentNode = null
    }
  }
  class FakeText extends FakeNode {
    constructor(val) { super(3); this.nodeValue = val }
    get textContent() { return this.nodeValue }
  }
  class FakeEl extends FakeNode {
    constructor(tag, attrs = {}, cls = '') {
      super(1)
      this.tagName = tag.toUpperCase()
      this.attrs = { ...attrs }
      this._textOverride = null
      this.open = false
      this.type = ''
      const classes = new Set(cls ? cls.split(/\s+/).filter(Boolean) : [])
      this._classes = classes
      this.classList = {
        contains: (c) => classes.has(c),
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
      }
      this.dataset = new Proxy({}, {
        get: (_t, k) => this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())],
        set: (_t, k, v) => { this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())] = String(v); return true },
        deleteProperty: (_t, k) => { delete this.attrs['data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())]; return true },
      })
    }
    get className() { return Array.from(this._classes).join(' ') }
    set className(v) {
      this._classes.clear()
      for (const tok of String(v || '').split(/\s+/).filter(Boolean)) this._classes.add(tok)
    }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1) }
    get childElementCount() { return this.children.length }
    get textContent() {
      if (this._textOverride !== null && this.childNodes.length === 0) return this._textOverride
      return this.childNodes.map((n) => n.textContent).join('')
    }
    set textContent(v) {
      this.childNodes = []
      this._textOverride = String(v ?? '')
      if (this._textOverride.length > 0) this.appendChild(new FakeText(this._textOverride))
    }
    setAttribute(k, v) { this.attrs[k] = String(v) }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null }
    addEventListener() {}
    matches(sel) {
      return sel.split(',').some((s) => {
        s = s.trim()
        if (!s) return false
        if (s.startsWith('.')) return this._classes.has(s.slice(1))
        const am = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(s)
        if (am) return am[2] !== undefined ? this.attrs[am[1]] === am[2] : am[1] in this.attrs
        return this.tagName.toLowerCase() === s.toLowerCase()
      })
    }
    closest(sel) {
      let cur = this
      while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentElement }
      return null
    }
    contains(other) {
      let cur = other
      while (cur) { if (cur === this) return true; cur = cur.parentNode }
      return false
    }
    querySelectorAll(sel) {
      const out = []
      const walk = (n) => {
        for (const ch of n.children) {
          if (ch.matches(sel)) out.push(ch)
          walk(ch)
        }
      }
      walk(this)
      return out
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null }
  }

  const prevDoc = globalThis.document
  globalThis.document = {
    createElement: (tag) => new FakeEl(tag),
  }

  try {
    const root = new FakeEl('div', { 'data-chat-flow-kind': 'assistant-step', 'data-chat-group-part': 'response' })
    const pThinkHead = new FakeEl('p'); pThinkHead.appendChild(new FakeText('<think_nya>\n计划列表：'))
    const olThink = new FakeEl('ol')
    const liThink = new FakeEl('li')
    liThink.appendChild(new FakeText('格式检查：'))
    const c1 = new FakeEl('code'); c1.appendChild(new FakeText('<game>')); liThink.appendChild(c1)
    liThink.appendChild(new FakeText(' 包裹，'))
    const c2 = new FakeEl('code'); c2.appendChild(new FakeText('<options>')); liThink.appendChild(c2)
    liThink.appendChild(new FakeText(' 行动，'))
    const c3 = new FakeEl('code'); c3.appendChild(new FakeText('<summary>')); liThink.appendChild(c3)
    liThink.appendChild(new FakeText(' 状态卡，'))
    const c4 = new FakeEl('code'); c4.appendChild(new FakeText('<comment>')); liThink.appendChild(c4)
    liThink.appendChild(new FakeText(' 结尾。'))
    olThink.appendChild(liThink)
    const hrInsideThink = new FakeEl('hr')
    const pThinkTail = new FakeEl('p'); pThinkTail.appendChild(new FakeText('准备开始！\n</think_nya>'))

    const tGameOpen = new FakeText('<game>\n清晨的阳光照进房间。')
    const pStory = new FakeEl('p')
    pStory.appendChild(new FakeText('普通剧情段落，也提到 '))
    const cStory = new FakeEl('code'); cStory.appendChild(new FakeText('<game>')); pStory.appendChild(cStory)
    pStory.appendChild(new FakeText(' 示例。'))
    const hrInStory = new FakeEl('hr')
    const tGameClose = new FakeText('</game>')
    const tOptions = new FakeText('<options>\n<option>😏 选项一</option>\n<option>🥺 选项二</option>\n</options>')
    const tSummary = new FakeText('<summary>\n【时空与在场】：清晨 09:00 客厅\n</summary>')
    const tComment = new FakeText('<comment>\n喵呜~ 状态总结完毕！\n</comment>')

    for (const n of [pThinkHead, olThink, hrInsideThink, pThinkTail, tGameOpen, pStory, hrInStory, tGameClose, tOptions, tSummary, tComment]) {
      root.appendChild(n)
    }

    const detail = {
      sessionId: 'sess-e2e',
      binding: { enabled: true },
      card: { id: 'card-1', name: '角色卡' },
      persona: { id: 'p-1', name: '旅人', description: '' },
      activeRegexRules: [],
      variables: { revision: 1, state: {} },
    }

    mod.decorateMessageElement(root, detail, 0)

    // 1. Collect all visible (non-folded, non-overlay) text nodes from original host DOM
    const collectVisibleHostText = (node, out = []) => {
      if (node.nodeType === 3) { out.push(node.nodeValue); return out }
      if (node.nodeType !== 1) return out
      if (node.dataset.tv3Folded === '1' || node.dataset.tv3Trailer === '1') return out
      for (const ch of node.childNodes) collectVisibleHostText(ch, out)
      return out
    }
    const visibleHostText = collectVisibleHostText(root).join('\n')

    for (const leakedTag of ['<think_nya>', '</think_nya>', '</game>', '<options>', '</options>', '<summary>', '</summary>', '<comment>', '</comment>']) {
      assert.ok(!visibleHostText.includes(leakedTag), `Leaked tag found in visible DOM: ${leakedTag}\n${visibleHostText}`)
    }
    assert.ok(visibleHostText.startsWith('清晨的阳光照进房间。'), 'Leading <game>\\n must trim cleanly')
    assert.equal(cStory.textContent, '<game>', 'Inline <code><game></code> inside story prose must stay intact')
    assert.equal(pThinkHead.dataset.tv3Folded, '1')
    assert.equal(olThink.dataset.tv3Folded, '1')
    assert.equal(hrInsideThink.dataset.tv3Folded, '1', '<hr> inside folded <think_nya> must be folded')
    assert.equal(pThinkTail.dataset.tv3Folded, '1')
    assert.equal(hrInStory.dataset.tv3Folded, undefined, '<hr> in story prose must NOT be folded')

    // 2. Verify native UI cards rendered in topSlot and bottomSlot
    const cotCard = root.querySelector('.tv3-cot-card')
    assert.ok(cotCard, 'Top CoT card must be rendered')
    const summaryCard = root.querySelector('.tv3-details-native')
    assert.ok(summaryCard, 'Bottom <summary> native details card must NOT be dropped!')
    assert.ok(summaryCard.textContent.includes('📋 场记状态摘要'))
    assert.ok(summaryCard.textContent.includes('清晨 09:00 客厅'))
    const optsBox = root.querySelector('.tv3-options-box')
    assert.ok(optsBox && optsBox.textContent.includes('选项一') && optsBox.textContent.includes('选项二'))
    const commentCard = root.querySelector('.tv3-comment-card')
    assert.ok(commentCard && commentCard.textContent.includes('喵呜~ 状态总结完毕！'))

    // 3. Full clean restore
    mod.disposeMessageDecoration(root)
    assert.equal(tGameOpen.nodeValue, '<game>\n清晨的阳光照进房间。')
    assert.equal(olThink.dataset.tv3Folded, undefined)
    assert.equal(hrInsideThink.dataset.tv3Folded, undefined)
    assert.equal(root.querySelector('.tv3-cot-card'), null)
    assert.equal(root.querySelector('.tv3-details-native'), null)

    // 4. Indented .md-code-block inside <UpdateVariable> folds atomically, while normal prose .md-code-block stays intact
    const root2 = new FakeEl('div', { 'data-chat-flow-kind': 'assistant-step', 'data-chat-group-part': 'response' })
    const mkCodeFence = (lang, code) => {
      const box = new FakeEl('div', {}, 'md-code-block')
      const ban = new FakeEl('div', { 'data-code-block-banner': 'true' })
      ban.appendChild(new FakeText(`${lang} Copy`))
      const cw = new FakeEl('div', { 'data-code-block-content': 'true' })
      const pre = new FakeEl('pre')
      const cd = new FakeEl('code')
      cd.appendChild(new FakeText(code))
      pre.appendChild(cd)
      cw.appendChild(pre)
      box.appendChild(ban)
      box.appendChild(cw)
      return box
    }
    const pProse2 = new FakeEl('p'); pProse2.appendChild(new FakeText('教程示例：'))
    const proseFence = mkCodeFence('xml', '<game>\n示例标签\n</game>')
    const uvOpen = new FakeText('<UpdateVariable>\n<Analysis>\n分析变量\n</Analysis>')
    const uvIndentedFence = mkCodeFence('text', '_.set("hp", 90);')
    const uvClose = new FakeText('</UpdateVariable>')

    for (const n of [pProse2, proseFence, uvOpen, uvIndentedFence, uvClose]) {
      root2.appendChild(n)
    }

    mod.decorateMessageElement(root2, detail, 0)
    const vis2 = collectVisibleHostText(root2).join('\n')
    assert.ok(!vis2.includes('<UpdateVariable>'), 'Leading <UpdateVariable> must fold completely')
    assert.ok(!vis2.includes('</UpdateVariable>'), 'Trailing </UpdateVariable> must fold completely')
    assert.ok(!vis2.includes('<Analysis>'), '<Analysis> must fold completely')
    assert.equal(uvIndentedFence.dataset.tv3Folded, '1', 'Indented .md-code-block inside <UpdateVariable> must fold atomically')
    assert.equal(proseFence.dataset.tv3Folded, undefined, 'Normal .md-code-block in story prose must NOT be folded')
    assert.ok(proseFence.textContent.includes('<game>'), 'Normal code fence content must stay intact')

    mod.disposeMessageDecoration(root2)
    assert.equal(uvOpen.nodeValue, '<UpdateVariable>\n<Analysis>\n分析变量\n</Analysis>')
    assert.equal(uvIndentedFence.dataset.tv3Folded, undefined)
  } finally {
    globalThis.document = prevDoc
  }
})

test('Sandbox Shim & HUD (v3.3.0): rewriteViewportHeights keeps height:auto AND min-height:0 together + op:measure + computeHudScaleLayout', async () => {
  const html = '<!doctype html><html><head><style>.box{height:100vh;min-height:100vh;line-height:1.5vh}</style></head><body></body></html>'
  const doc = shimMod.buildCardSandboxDocument(html, {
    uid: 'hud-vh',
    charName: '角色',
    userName: '用户',
    sessionId: 'sess-vh',
  })

  // Extract injected shim script and execute inside a minimal DOM mock
  const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(doc)
  assert.ok(scriptMatch, 'Shim script must be present')
  assert.ok(scriptMatch[1].includes('d.op === "measure"'), 'Shim must support host op:"measure" on expand')

  const styleNode = { textContent: '.box{height:100vh;min-height:100vh;line-height:1.5vh}' }
  const msgListeners = []
  const sandbox = {
    window: {
      __tv3CompatOn: undefined,
      addEventListener: (ev, fn) => { if (ev === 'message') msgListeners.push(fn) },
      setTimeout: () => 0,
      clearTimeout: () => {},
    },
    document: {
      readyState: 'loading',
      documentElement: { style: {}, appendChild: () => {} },
      body: { style: {} },
      head: { appendChild: () => {} },
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'style' ? [styleNode] : []),
      createElement: () => ({ style: {} }),
      addEventListener: (ev, fn) => {
        if (ev === 'DOMContentLoaded') fn()
      },
    },
    ResizeObserver: undefined,
    MutationObserver: undefined,
  }
  sandbox.window.parent = sandbox.window
  vm.createContext(sandbox)
  vm.runInContext(scriptMatch[1], sandbox)

  assert.ok(styleNode.textContent.includes('height:auto'), `height:100vh must rewrite to height:auto: ${styleNode.textContent}`)
  assert.ok(styleNode.textContent.includes('min-height:0'), `min-height:100vh must NOT overwrite height:auto and must become min-height:0: ${styleNode.textContent}`)
  assert.ok(styleNode.textContent.includes('line-height:1.5vh'), `line-height must NOT be touched: ${styleNode.textContent}`)

  // Test pure computeHudScaleLayout helper directly from bundled sandbox-hud.ts
  const hudCode = await bundleToString(path.join(rootDir, 'src/client/renderer/sandbox-hud.ts'), {
    format: 'es',
    external: (id) => id === 'react' || id === 'react-dom' || id.startsWith('node:'),
  })
  const runnableHud = hudCode.replace(
    /import\s+(?:[^;]*from\s+)?['"]react['"];?/g,
    'const useCallback=x=>x, useEffect=()=>{}, useSyncExternalStore=(_,g)=>g();',
  )
  const hudMod = await import('data:text/javascript;base64,' + Buffer.from(runnableHud, 'utf8').toString('base64'))

  const scaled400 = hudMod.computeHudScaleLayout(600, 360, 400)
  assert.equal(scaled400.scaled, true)
  assert.equal(scaled400.scale, 0.6)
  assert.equal(scaled400.widthCss, '600px')
  assert.equal(scaled400.transformCss, 'scale(0.6)')
  assert.equal(scaled400.marginBottomCss, '-160px')

  const scaled700 = hudMod.computeHudScaleLayout(600, 360, 700)
  assert.equal(scaled700.marginBottomCss, '-280px')

  const unscaled = hudMod.computeHudScaleLayout(600, 620, 700)
  assert.equal(unscaled.scaled, false)
  assert.equal(unscaled.widthCss, '100%')
  assert.equal(unscaled.transformCss, '')
  assert.equal(unscaled.marginBottomCss, '')

  // Viewport-coupled width overflow feedback loop (e.g. 100% + margin/padding):
  // widening the iframe causes scrollWidth to grow again -> must lock & snap back to 100%
  const fluidRec = {
    isFloat: false,
    naturalWidth: 0,
    appliedScaledWidth: 0,
    lastScaleAppliedAt: 0,
    widthFeedbackHits: 0,
    widthScaleLocked: false,
  }
  const avail = 760
  let now = 1000
  // Tick 1: initial report at 760px iframe -> 776px (+16px margin/padding overflow)
  hudMod.applyConvergentNaturalWidth(fluidRec, 776, avail, now)
  assert.equal(fluidRec.widthScaleLocked, false)
  assert.equal(fluidRec.naturalWidth, 776)
  fluidRec.appliedScaledWidth = 776
  fluidRec.lastScaleAppliedAt = now
  // Tick 2 (+50ms): iframe widened to 776 -> card grows again to 792 (+16px)
  now += 50
  hudMod.applyConvergentNaturalWidth(fluidRec, 792, avail, now)
  assert.equal(fluidRec.widthScaleLocked, false)
  assert.equal(fluidRec.widthFeedbackHits, 1)
  fluidRec.appliedScaledWidth = 792
  fluidRec.lastScaleAppliedAt = now
  // Tick 3 (+50ms): iframe widened to 792 -> card grows again to 808 -> feedback loop locked!
  now += 50
  hudMod.applyConvergentNaturalWidth(fluidRec, 808, avail, now)
  assert.equal(fluidRec.widthScaleLocked, true, 'Repeating post-scale width growth must lock scaling off')
  assert.equal(fluidRec.naturalWidth, 0, 'Locked fluid HUD must reset naturalWidth to 0 (100% width)')
  assert.equal(fluidRec.appliedScaledWidth, 0)
  // Subsequent reports stay locked at 100%
  hudMod.applyConvergentNaturalWidth(fluidRec, 2400, avail, now + 50)
  assert.equal(fluidRec.naturalWidth, 0)

  // Genuine fixed-width card (900px inside 400px mobile container): converges without locking
  const fixedRec = {
    isFloat: false,
    naturalWidth: 0,
    appliedScaledWidth: 0,
    lastScaleAppliedAt: 0,
    widthFeedbackHits: 0,
    widthScaleLocked: false,
  }
  hudMod.applyConvergentNaturalWidth(fixedRec, 900, 400, 2000)
  assert.equal(fixedRec.naturalWidth, 900)
  fixedRec.appliedScaledWidth = 900
  fixedRec.lastScaleAppliedAt = 2000
  // After widening iframe to 900px, card stays 900px (does NOT grow further)
  hudMod.applyConvergentNaturalWidth(fixedRec, 900, 400, 2060)
  assert.equal(fixedRec.widthScaleLocked, false)
  assert.equal(fixedRec.widthFeedbackHits, 0)
  assert.equal(fixedRec.naturalWidth, 900)
  // One-time async font expansion to 940px then stable 940px must NOT falsely lock
  hudMod.applyConvergentNaturalWidth(fixedRec, 940, 400, 2180)
  assert.equal(fixedRec.widthScaleLocked, false)
  assert.equal(fixedRec.naturalWidth, 940)
  fixedRec.appliedScaledWidth = 940
  fixedRec.lastScaleAppliedAt = 2180
  hudMod.applyConvergentNaturalWidth(fixedRec, 940, 400, 2240)
  assert.equal(fixedRec.widthScaleLocked, false)
  assert.equal(fixedRec.widthFeedbackHits, 0)
})

test('Live ST Chat DOM Bridge: mirrors #chat/#sheld/.mes[mesid][is_user]/.mes_text & live chat[] and cleanly restores on leave', async () => {
  const code = await bundleToString(path.join(rootDir, 'src/client/st-dom-bridge.ts'), {
    format: 'es',
    external: (id) => id === 'react' || id === 'react-dom' || id.startsWith('node:'),
  })
  const mod = await import('data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64'))

  const makeMockEl = (tag, attrs = {}, text = '') => {
    const attrMap = new Map(Object.entries(attrs))
    const classes = new Set()
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      children: [],
      parentElement: null,
      isConnected: true,
      dataset: {},
      innerText: text,
      textContent: text,
      get id() { return attrMap.get('id') || '' },
      set id(v) { if (v) attrMap.set('id', String(v)); else attrMap.delete('id') },
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        contains: (c) => classes.has(c),
      },
      getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => attrMap.set(k, String(v)),
      removeAttribute: (k) => attrMap.delete(k),
      appendChild(ch) {
        ch.parentElement = this
        this.children.push(ch)
        return ch
      },
      contains(other) {
        let cur = other
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement
        }
        return false
      },
      closest(sel) {
        if (sel.includes('data-chat-flow-kind="user"') && attrMap.get('data-chat-flow-kind') === 'user') return this
        if (sel.includes('data-chat-flow-kind="assistant-step"') && attrMap.get('data-chat-flow-kind') === 'assistant-step') return this
        return this.parentElement ? this.parentElement.closest(sel) : null
      },
      cloneNode() {
        return { innerText: this.innerText, textContent: this.textContent, querySelectorAll: () => [] }
      },
      compareDocumentPosition(other) {
        const order = [userRow, asstRow]
        const ia = order.indexOf(this)
        const ib = order.indexOf(other)
        if (ia < ib) return 4 // DOCUMENT_POSITION_FOLLOWING
        if (ia > ib) return 2 // DOCUMENT_POSITION_PRECEDING
        return 0
      },
      querySelectorAll(sel) {
        if (sel.includes('data-chat-flow-kind="user"')) return [userRow]
        return []
      },
    }
    return el
  }

  const body = makeMockEl('body')
  const sheldWrap = makeMockEl('div')
  const chatFlow = makeMockEl('div')
  const userRow = makeMockEl('div', { 'data-chat-flow-kind': 'user' }, '你好，老板娘')
  const asstRow = makeMockEl('div', { 'data-chat-flow-kind': 'assistant-step' })
  const asstResp = makeMockEl('div', { 'data-chat-group-part': 'response' }, '欢迎来到银月酒馆。')
  asstRow.appendChild(asstResp)
  chatFlow.appendChild(userRow)
  chatFlow.appendChild(asstRow)
  sheldWrap.appendChild(chatFlow)
  body.appendChild(sheldWrap)

  const prevDoc = globalThis.document
  const prevNode = globalThis.Node
  globalThis.Node = { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 }
  globalThis.document = {
    body,
    documentElement: body,
    getElementById: (id) => [sheldWrap, chatFlow, userRow, asstRow].find((e) => e.id === id) ?? null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel.includes('data-chat-flow-kind="user"') ? [userRow] : []),
  }

  try {
    const events = []
    const detail = {
      sessionId: 'sess-st-dom',
      binding: { enabled: true },
      card: { id: 'c1', name: '赛琳' },
      persona: { id: 'p1', name: '旅人' },
    }
    mod.stChatDomBridge.sync([asstResp], detail, (ev, p) => events.push([ev, p]), globalThis.document)

    assert.equal(chatFlow.id, 'chat', 'chat container should get #chat')
    assert.equal(sheldWrap.id, 'sheld', 'outer scroll wrapper should get #sheld')
    assert.equal(userRow.classList.contains('mes'), true)
    assert.equal(userRow.getAttribute('mesid'), '0')
    assert.equal(userRow.getAttribute('is_user'), 'true')
    assert.equal(userRow.getAttribute('ch_name'), '旅人')
    assert.equal(asstRow.classList.contains('mes'), true)
    assert.equal(asstRow.getAttribute('mesid'), '1')
    assert.equal(asstRow.getAttribute('is_user'), 'false')
    assert.equal(asstRow.getAttribute('ch_name'), '赛琳')
    assert.equal(asstResp.classList.contains('mes_text'), true)

    const liveChat = mod.stChatDomBridge.getLiveChat()
    assert.equal(liveChat.length, 2)
    assert.equal(liveChat[0].mes, '你好，老板娘')
    assert.equal(liveChat[1].mes, '欢迎来到银月酒馆。')
    assert.equal(events[0][0], 'chat_id_changed')

    // Leaving Tavern session cleanly strips every ST marker
    mod.stChatDomBridge.clear()
    assert.equal(chatFlow.id, '')
    assert.equal(sheldWrap.id, '')
    assert.equal(userRow.classList.contains('mes'), false)
    assert.equal(userRow.getAttribute('mesid'), null)
    assert.equal(asstResp.classList.contains('mes_text'), false)
    assert.equal(mod.stChatDomBridge.getLiveChat().length, 0)
  } finally {
    globalThis.document = prevDoc
    globalThis.Node = prevNode
  }
})

test('Sandbox Shim: audio autoplay guard blocks historical turns, permits user gesture, and honors pause-audio', async () => {
  const doc = shimMod.buildCardSandboxDocument('<!doctype html><html><head></head><body></body></html>', {
    uid: 'hud-bgm-hist',
    charName: '角色A',
    userName: '玩家',
    sessionId: 's-bgm',
    allowAutoplay: false,
  })
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(doc)
  assert.ok(scriptMatch?.[1])

  const posted = []
  const winListeners = {}
  const docListeners = {}
  let nativePlayCalls = 0
  let pauseCalls = 0
  let removedAutoplay = false

  function FakeMedia() {}
  FakeMedia.prototype.play = function () {
    nativePlayCalls += 1
    return Promise.resolve()
  }

  const fakeAudio = Object.create(FakeMedia.prototype)
  fakeAudio.tagName = 'AUDIO'
  fakeAudio.pause = () => { pauseCalls += 1 }
  fakeAudio.removeAttribute = (k) => { if (k === 'autoplay') removedAutoplay = true }

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    RegExp,
    Error,
    setTimeout,
    clearTimeout,
    HTMLMediaElement: FakeMedia,
    document: {
      readyState: 'complete',
      documentElement: { style: {}, scrollWidth: 320, scrollHeight: 120, getBoundingClientRect: () => ({ width: 320, height: 120 }) },
      body: { style: {}, scrollWidth: 320, scrollHeight: 120, getBoundingClientRect: () => ({ width: 320, height: 120 }) },
      head: { appendChild() {} },
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'audio' ? [fakeAudio] : []),
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
      addEventListener: (ev, fn) => { (docListeners[ev] = docListeners[ev] || []).push(fn) },
    },
    window: null,
    parent: {
      postMessage: (msg) => { posted.push(msg) },
    },
    addEventListener: (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn) },
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.globalThis = sandbox

  vm.runInNewContext(scriptMatch[1], sandbox)

  // 1. Historical turn: non-gesture autoplay is blocked cleanly without notifying audio-play
  await fakeAudio.play()
  assert.equal(nativePlayCalls, 0, 'Historical turn must block non-gesture audio.play()')
  assert.equal(removedAutoplay, true, 'Historical turn must strip autoplay attribute')
  assert.equal(pauseCalls, 1, 'Blocked autoplay must pause audio')
  assert.equal(posted.some((m) => m.op === 'audio-play'), false)

  // 2. User click gesture inside the historical turn permits manual play and notifies host
  ;(docListeners.click || []).forEach((fn) => fn({ type: 'click' }))
  await fakeAudio.play()
  assert.equal(nativePlayCalls, 1, 'Manual click gesture must allow audio.play()')
  assert.equal(posted.some((m) => m.op === 'audio-play'), true, 'Manual play must notify host op:audio-play')

  // 3. Host pause-audio command pauses local audio cleanly
  const beforePause = pauseCalls
  ;(winListeners.message || []).forEach((fn) =>
    fn({ data: { __tvHudHost: 'hud-bgm-hist', op: 'pause-audio' } }),
  )
  assert.equal(pauseCalls > beforePause, true, 'Host pause-audio must pause active audio')
})
