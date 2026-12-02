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
