import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import zlib from 'node:zlib'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import {
  createTavernHost,
  apply,
  parseWindowsProxyServer,
  fetchBufferWithSystemProxy,
} from '../lib/index.js'

function makeTmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tavern-v3-host-'))
}

function makeMockCtx(opts = {}) {
  const sections = []
  const preStepListeners = []
  const sessionEventListeners = []
  const sessionCreatedListeners = []
  const inboxClaimedListeners = []
  const assembleListeners = []
  const requestListeners = []
  const registeredRoutes = []

  const ctx = {
    webServer: {
      register(route) {
        registeredRoutes.push(route)
        return () => {
          const idx = registeredRoutes.indexOf(route)
          if (idx >= 0) registeredRoutes.splice(idx, 1)
        }
      },
    },
    systemPrompt: opts.throwSystemPrompt
      ? {
          section() {
            throw new Error('cannot get required service "systemPrompt" in inactive context')
          },
        }
      : {
          section(spec) {
            sections.push(spec)
            return () => {}
          },
        },
    sessionPersistence: {
      async list() {
        return opts.sessionList ?? []
      },
    },
    agentPresets: opts.presetBySession
      ? {
          presetForSession(session) {
            const id = session?.header?.id || session?.id
            return opts.presetBySession[id] ?? null
          },
        }
      : undefined,
    on(event, fn) {
      const map = {
        'agent/pre-step': preStepListeners,
        'session/event': sessionEventListeners,
        'session/created': sessionCreatedListeners,
        'agent/inbox/claimed': inboxClaimedListeners,
        'system-prompt/assemble': assembleListeners,
        'agent/request': requestListeners,
      }
      const list = map[event] ?? null
      if (list) list.push(fn)
      return () => {
        if (list) {
          const idx = list.indexOf(fn)
          if (idx >= 0) list.splice(idx, 1)
        }
      }
    },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    ...(opts.llmSub
      ? {
          inject(names, cb) {
            if (Array.isArray(names) && names.includes('llm')) cb(opts.llmSub)
            return () => {}
          },
        }
      : {}),
    get(name) {
      return ctx[name]
    },
  }
  return {
    ctx,
    sections,
    preStepListeners,
    sessionEventListeners,
    sessionCreatedListeners,
    inboxClaimedListeners,
    assembleListeners,
    requestListeners,
    registeredRoutes,
  }
}

async function invokeApi(handler, method, urlPath, bodyObj) {
  const req = new EventEmitter()
  req.method = method
  req.url = urlPath
  req.headers = { 'content-type': 'application/json' }

  const chunks = []
  let statusCode = 200
  const headers = {}
  const res = {
    writeHead(code, hdrs) {
      statusCode = code
      if (hdrs) Object.assign(headers, hdrs)
    },
    setHeader(k, v) {
      headers[k.toLowerCase()] = v
    },
    end(chunk) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    },
  }

  const p = handler(req, res)
  if (bodyObj !== undefined) {
    req.emit('data', Buffer.from(JSON.stringify(bodyObj), 'utf8'))
  }
  req.emit('end')
  await p

  const rawText = Buffer.concat(chunks).toString('utf8')
  let json = null
  try {
    json = JSON.parse(rawText)
  } catch {}
  return { statusCode, headers, rawText, json }
}

test('Host apply() resilience: systemPrompt inactive-context error never blocks route registration', () => {
  const home = makeTmpHome()
  try {
    const { ctx, registeredRoutes } = makeMockCtx({ throwSystemPrompt: true })
    assert.doesNotThrow(() => apply(ctx, { dshHome: home }))
    assert.equal(registeredRoutes.length, 1)
    assert.equal(registeredRoutes[0].kind, 'prefix')
    assert.equal(registeredRoutes[0].path, '/api/tavern')
    assert.ok(fs.existsSync(path.join(home, 'tavern-v3', 'plugin.log')))
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Host isolation & full HTTP lifecycle: zero coding-session injection, rc.5 sessions, variables, cards, legacy migration', async () => {
  const home = makeTmpHome()
  try {
    // Seed DSH settings + credentials (verify key NEVER leaks)
    fs.writeFileSync(
      path.join(home, 'settings.yaml'),
      'providers:\n  deepseek:\n    baseUrl: https://api.example.com/v1\n    apiKeyEnv: DS_KEY\n    models: [deepseek-chat]\n',
      'utf8',
    )
    fs.writeFileSync(path.join(home, '.credentials.yaml'), 'DS_KEY: sk-super-secret-value\n', 'utf8')

    // Seed a real zstd multi-frame bare-UUID session log
    const bareUuid = '11111111-2222-3333-4444-555555555555'
    const logDir = path.join(home, 'sessions', 'proj-a', bareUuid)
    fs.mkdirSync(logDir, { recursive: true })
    const logLines = [
      JSON.stringify({ type: 'user/message', data: { content: [{ type: 'text', text: '进入港口' }] } }),
      JSON.stringify({
        type: 'assistant/message',
        data: {
          content: [
            { type: 'tool-call', name: 'bash', input: {} },
            { type: 'text', text: '海风呼啸。\n<VariableInsert>{"gold":120,"place":"港口"}</VariableInsert>' },
          ],
        },
      }),
    ].join('\n')
    const zstdBuf = typeof zlib.zstdCompressSync === 'function'
      ? zlib.zstdCompressSync(Buffer.from(logLines, 'utf8'))
      : Buffer.from(logLines, 'utf8')
    const logFile = typeof zlib.zstdCompressSync === 'function' ? 'session.v3.jsonl.zstd' : 'session.v3.jsonl'
    fs.writeFileSync(path.join(logDir, logFile), zstdBuf)

    // Seed legacy v2 data for read-only migration verification
    const legacyPresetDir = path.join(home, '.agent-presets', 'tavern-lite')
    fs.mkdirSync(legacyPresetDir, { recursive: true })
    fs.writeFileSync(
      path.join(legacyPresetDir, 'characters.json'),
      JSON.stringify([{ name: '旧版角色', desc: '旧设定', first: '你好', enabled: true }]),
      'utf8',
    )
    fs.writeFileSync(
      path.join(legacyPresetDir, 'worldbook.json'),
      JSON.stringify({ injectMode: 'keyword', groups: [{ name: '旧世界书', entries: [{ keys: ['王城'], content: '王城简介' }] }] }),
      'utf8',
    )

    // Create mock DSH context with rc.5 snapshot list + malformed entry without id
    const { ctx, sections } = makeMockCtx({
      sessionList: [
        { header: { id: 'session-' + bareUuid, title: '港口冒险', cwd: '/tmp/rp' }, revision: 4 },
        { id: 'session-coding-1', title: '普通编码' },
        { broken: true }, // malformed entry must be skipped, not crash!
      ],
    })

    const host = createTavernHost(ctx, { dshHome: home })
    const handler = host.requestHandler

    // 1. Bootstrap & providers (must NEVER leak secret)
    const boot = await invokeApi(handler, 'GET', '/api/tavern/bootstrap')
    assert.equal(boot.statusCode, 200)
    assert.equal(boot.json.ok, true)
    assert.equal(boot.json.data.legacyDetected, true)

    const prov = await invokeApi(handler, 'GET', '/api/tavern/providers')
    assert.equal(prov.statusCode, 200)
    assert.ok(!prov.rawText.includes('sk-super-secret-value'), 'API key must NEVER leak to client')

    // 2. Sessions list handles rc.5 snapshot + flat + malformed (issue #22)
    const sess = await invokeApi(handler, 'GET', '/api/tavern/sessions')
    assert.equal(sess.statusCode, 200)
    assert.equal(sess.json.data.length, 2)

    // 3. Coding session receives ZERO prompt injection
    const coreSec = sections.find((s) => s.name === 'tavern:core')
    assert.ok(coreSec)
    const codingOut = await coreSec.text({ agent: { session: { header: { id: 'session-coding-1' } } } })
    assert.equal(codingOut, '', 'Unbound coding session must get zero injection')

    // 4. Import card JSON (dryRun then save)
    const cardPayload = {
      fileName: 'heroine.json',
      jsonText: JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: '雪莉',
          description: '海盗船长，信任 {{user}}',
          first_mes: '<content>欢迎登船，{{user}}！</content>',
          alternate_greetings: ['夜色降临，{{user}}。'],
          character_book: {
            name: '船员手册',
            entries: [{ key: ['港口'], content: '港口戒备森严', constant: false, enabled: true }],
          },
        },
      }),
    }
    const dry = await invokeApi(handler, 'POST', '/api/tavern/cards/import', { ...cardPayload, dryRun: true })
    assert.equal(dry.statusCode, 200)
    assert.equal(dry.json.data.inspection.card.name, '雪莉')
    assert.equal(dry.json.data.saved, false)

    const imp = await invokeApi(handler, 'POST', '/api/tavern/cards/import', {
      ...cardPayload,
      dryRun: false,
      importEmbeddedWorldbook: true,
    })
    assert.ok(imp.statusCode === 200 || imp.statusCode === 201)
    const cardId = imp.json.data.card.id

    // 5. Bind session-' + bareUuid to Tavern + Card -> prompt injects AND variables replay from zstd log!
    const sid = 'session-' + bareUuid
    const bindRes = await invokeApi(handler, 'PUT', `/api/tavern/sessions/${sid}/binding`, {
      enabled: true,
      cardId,
    })
    assert.equal(bindRes.statusCode, 200)
    assert.equal(bindRes.json.data.binding.enabled, true)
    assert.equal(bindRes.json.data.variables.state.gold, 120)
    assert.equal(bindRes.json.data.variables.state.place, '港口')

    const rpOut = await coreSec.text({ agent: { session: { header: { id: sid } } } })
    assert.ok(rpOut.includes('雪莉'))
    assert.ok(rpOut.includes('gold: 120'))
    assert.ok(!/(?<!\\)\{\{/.test(rpOut))

    // 6. Subagent inherits parent Tavern binding
    const subOut = await coreSec.text({
      agent: { session: { header: { id: 'session-sub-1', parentSession: sid } } },
    })
    assert.ok(subOut.includes('雪莉'))

    // 7. Variable manual merge + generate block honors unsaved body.state (P1-5)
    const varMerge = await invokeApi(handler, 'POST', `/api/tavern/sessions/${sid}/variables`, {
      mode: 'merge',
      patch: { gold: 250 },
    })
    assert.equal(varMerge.json.data.variables.state.gold, 250)
    assert.ok(varMerge.json.data.variables.lastDiffs.some((d) => d.path === 'gold' && d.after === 250))

    const varGen = await invokeApi(handler, 'POST', `/api/tavern/sessions/${sid}/variables`, {
      mode: 'generate',
      state: { gold: 777, place: '灯塔' },
    })
    assert.equal(varGen.statusCode, 200)
    assert.ok(varGen.json.data.generatedBlock.includes('gold: 777'), 'mode=generate must honor unsaved body.state')
    assert.ok(varGen.json.data.generatedBlock.includes('灯塔'))

    // 8. Greeting preparation strips envelopes & advances rotation
    const greet = await invokeApi(handler, 'POST', `/api/tavern/sessions/${sid}/greeting`, { index: 0 })
    assert.equal(greet.statusCode, 200)
    assert.ok(!greet.json.data.text.includes('<content>'))
    assert.ok(greet.json.data.text.includes('欢迎登船'))

    // 9. Path traversal rejected
    const badPath = await invokeApi(handler, 'GET', '/api/tavern/sessions/..%2F..%2Fetc/binding')
    assert.ok(badPath.statusCode >= 400)

    // 10. Legacy migration is non-destructive, idempotent, and ALWAYS persists legacyImportedAt (even without tavern-state.json)
    const mig1 = await invokeApi(handler, 'POST', '/api/tavern/migrate-legacy', {})
    assert.equal(mig1.statusCode, 200)
    assert.equal(mig1.json.data.cardsImported, 1)
    assert.equal(mig1.json.data.worldbooksImported, 1)
    const bootAfterMig = await invokeApi(handler, 'GET', '/api/tavern/bootstrap')
    assert.ok(
      typeof bootAfterMig.json.data.config.legacyImportedAt === 'number' &&
        bootAfterMig.json.data.config.legacyImportedAt > 0,
      'legacyImportedAt must be persisted even when tavern-state.json does not exist',
    )
    const mig2 = await invokeApi(handler, 'POST', '/api/tavern/migrate-legacy', {})
    assert.equal(mig2.json.data.cardsImported, 0, 'Re-running migration must not create duplicates')
    assert.ok(fs.existsSync(path.join(legacyPresetDir, 'characters.json')), 'Legacy files must remain untouched')

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Per-session decoupled config: worldbooks do NOT leak globally; entry & writing-module overrides stay strictly per-session', async () => {
  const home = makeTmpHome()
  try {
    const { ctx, sections } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    const handler = host.requestHandler

    // Create 2 standalone worldbooks (both enabled in library) — intentionally colliding entry IDs ("0")!
    const wb1Res = await invokeApi(handler, 'POST', '/api/tavern/worldbooks', {
      name: '世界书甲',
      enabled: true,
      triggerMode: 'full',
      source: 'global',
      entries: [
        { id: '0', name: '保留条目', keys: [], content: '内容ALPHA', enabled: true, constant: true, order: 1 },
        { id: '1', name: '屏蔽条目', keys: [], content: '内容BETA', enabled: true, constant: true, order: 2 },
      ],
    })
    const wb2Res = await invokeApi(handler, 'POST', '/api/tavern/worldbooks', {
      name: '世界书乙',
      enabled: true,
      triggerMode: 'full',
      source: 'global',
      entries: [
        { id: '1', name: '同名ID条目', keys: [], content: '内容GAMMA', enabled: true, constant: true, order: 1 },
      ],
    })
    const presetRes = await invokeApi(handler, 'POST', '/api/tavern/presets', {
      name: '独立写作预设',
      modules: [
        { id: 'm-keep', name: '保留文风', content: '风格ONE', enabled: true, role: 'system', order: 0 },
        { id: 'm-drop', name: '屏蔽文风', content: '风格TWO', enabled: true, role: 'system', order: 1 },
      ],
    })
    const wb1Id = wb1Res.json.data.id
    const wb2Id = wb2Res.json.data.id
    const presetId = presetRes.json.data.id

    // Session A: explicitly selects BOTH wb1 and wb2, disables ONLY `${wb1Id}:1` (NOT `${wb2Id}:1`!) and module 'm-drop'
    const bindA = await invokeApi(handler, 'PUT', '/api/tavern/sessions/session-decoupled-a/binding', {
      enabled: true,
      cardId: null,
      writingPresetId: presetId,
      disabledWritingModuleIds: ['m-drop'],
      worldbookIds: [wb1Id, wb2Id],
      worldbookSelectionExplicit: true,
      disabledWorldbookEntryIds: [`${wb1Id}:1`],
    })
    assert.equal(bindA.statusCode, 200)

    // Session B: explicitly selects ONLY wb2 with NO entry/module disables
    const bindB = await invokeApi(handler, 'PUT', '/api/tavern/sessions/session-decoupled-b/binding', {
      enabled: true,
      cardId: null,
      writingPresetId: presetId,
      disabledWritingModuleIds: [],
      worldbookIds: [wb2Id],
      worldbookSelectionExplicit: true,
      disabledWorldbookEntryIds: [],
    })
    assert.equal(bindB.statusCode, 200)

    const coreSec = sections.find((s) => s.name === 'tavern:core')
    const promptA = await coreSec.text({ agent: { session: { header: { id: 'session-decoupled-a' } } } })
    const promptB = await coreSec.text({ agent: { session: { header: { id: 'session-decoupled-b' } } } })

    // Session A gets ALPHA & GAMMA (colliding id "1" in wb2 MUST survive!) & ONE, excludes BETA & TWO
    assert.ok(promptA.includes('内容ALPHA'))
    assert.ok(!promptA.includes('内容BETA'), 'Per-session disabled worldbook entry must not inject')
    assert.ok(promptA.includes('内容GAMMA'), 'Scoped wb1:1 disable must NOT collide with wb2:1')
    assert.ok(promptA.includes('风格ONE'))
    assert.ok(!promptA.includes('风格TWO'), 'Per-session disabled writing module must not inject')

    // Session B gets ONLY wb2 (GAMMA), wb1 must NOT leak globally, and gets BOTH writing modules
    assert.ok(promptB.includes('内容GAMMA'))
    assert.ok(!promptB.includes('内容ALPHA'), 'Unselected global worldbook must NOT leak into session B')
    assert.ok(promptB.includes('风格ONE'))
    assert.ok(promptB.includes('风格TWO'), 'Disabling module in session A must NOT affect session B or library')

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Zero-residue DSH preset & legacy v2/v3 cordis.patch.yml cleaner preserves user YAML intact', async () => {
  const home = makeTmpHome()
  const origProfileDir = process.env.DSH_PROFILE_DIR
  try {
    const profileDir = path.join(home, 'profiles', 'desktop')
    fs.mkdirSync(profileDir, { recursive: true })
    process.env.DSH_PROFILE_DIR = profileDir

    const patchFile = path.join(profileDir, 'cordis.patch.yml')
    const userEntry = "- id: custom-user-row\n  name: '@example/keep-me'\n"
    const legacyV2Block = [
      '# >>> dsh-tavern agent-preset declarations (managed; do not edit) >>>',
      '- insert:',
      '    - id: preset-old',
      "      name: '@deepseek-ai/dsh-agent-preset'",
      '# <<< dsh-tavern agent-preset declarations (managed) <<<',
    ].join('\n')
    const oldV3Block = [
      '# >>> dsh-tavern-v3-preset-begin',
      '- insert:',
      '    - id: preset-tavern',
      '# <<< dsh-tavern-v3-preset-end',
    ].join('\n')
    fs.writeFileSync(patchFile, `${userEntry}\n${legacyV2Block}\n\n${oldV3Block}\n`, 'utf8')

    // Also seed legacy v2 tavern-lite skill + an unrelated user custom skill (must NOT be touched!)
    const legacySkillDir = path.join(home, 'skills', 'tavern-lite')
    const userSkillDir = path.join(home, 'skills', 'tavern-my-custom')
    const otherSkillDir = path.join(home, 'skills', 'office-helper')
    fs.mkdirSync(legacySkillDir, { recursive: true })
    fs.mkdirSync(userSkillDir, { recursive: true })
    fs.mkdirSync(otherSkillDir, { recursive: true })
    fs.writeFileSync(
      path.join(legacySkillDir, 'SKILL.md'),
      '---\nname: tavern-lite\ndescription: 《酒馆默认》写作指令：角色：测试\n---\n> 本文件由 dsh-tavern 自动生成。\n',
      'utf8',
    )
    fs.writeFileSync(path.join(userSkillDir, 'SKILL.md'), '---\nname: tavern-my-custom\n---\nMy own hand-written skill.\n', 'utf8')
    fs.writeFileSync(path.join(otherSkillDir, 'SKILL.md'), '---\nname: office-helper\n---\nOffice tool.\n', 'utf8')

    const { ctx } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    const handler = host.requestHandler

    const bootBefore = await invokeApi(handler, 'GET', '/api/tavern/bootstrap')
    assert.equal(bootBefore.json.data.dshPresetDeclared, true)
    assert.equal(bootBefore.json.data.legacyDshPresetCount, 2)
    assert.deepEqual(bootBefore.json.data.legacySkillNames, ['tavern-lite'])

    const cleanRes = await invokeApi(handler, 'POST', '/api/tavern/dsh-preset/clean-legacy', {})
    assert.equal(cleanRes.statusCode, 200)
    assert.equal(cleanRes.json.data.cleanedBlocks, 2)
    assert.deepEqual(cleanRes.json.data.cleanedSkills, ['tavern-lite'])
    assert.equal(cleanRes.json.data.legacyRemaining, 0)

    assert.equal(fs.existsSync(legacySkillDir), false, 'Legacy v2 tavern-lite skill must be removed')
    assert.equal(fs.existsSync(userSkillDir), true, 'User custom tavern-* skill without v2 signature must be preserved')
    assert.equal(fs.existsSync(otherSkillDir), true, 'Unrelated skills must be preserved')

    const afterText = fs.readFileSync(patchFile, 'utf8')
    assert.ok(afterText.includes("name: '@example/keep-me'"), 'User YAML outside managed blocks must remain intact')
    assert.ok(!afterText.includes('dsh-tavern agent-preset declarations'))
    assert.ok(!afterText.includes('dsh-tavern-v3-preset-begin'))

    // Backups created for both cordis.patch.yml and legacy skills
    const backupDir = path.join(home, 'tavern-v3', 'backups')
    const backups = fs.readdirSync(backupDir)
    assert.ok(backups.some((f) => f.startsWith('cordis.patch.') && f.endsWith('.bak.yml')))
    assert.ok(backups.some((f) => f.startsWith('legacy-skills-')))

    // Sync(true) must NEVER write back into user's cordis.patch.yml
    const syncRes = await invokeApi(handler, 'POST', '/api/tavern/dsh-preset/sync', { enabled: true })
    assert.equal(syncRes.statusCode, 200)
    assert.equal(fs.readFileSync(patchFile, 'utf8'), afterText)

    host.dispose()
  } finally {
    if (origProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = origProfileDir
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Memory summary service uses native fetch against real local HTTP server (fixes issue #21)', async () => {
  const home = makeTmpHome()
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '主角在酒馆结识了雪莉，并获得了藏宝图。<script>alert(1)</script>' } }],
        }),
      )
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    const sid = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const logDir = path.join(home, 'sessions', 'proj', sid)
    fs.mkdirSync(logDir, { recursive: true })
    fs.writeFileSync(
      path.join(logDir, 'session.v3.jsonl'),
      JSON.stringify({ type: 'user/message', data: { content: [{ type: 'text', text: '我们去酒馆吧' }] } }) +
        '\n' +
        JSON.stringify({ type: 'assistant/message', data: { content: [{ type: 'text', text: '雪莉递来一张藏宝图。' }] } }),
      'utf8',
    )

    const { ctx } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    await invokeApi(host.requestHandler, 'PUT', '/api/tavern/config', {
      summaryLlm: {
        mode: 'custom',
        providerId: '',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'test-key',
        model: 'test-model',
        autoSummary: false,
        autoSummaryInterval: 20,
      },
    })

    const sumRes = await invokeApi(host.requestHandler, 'POST', `/api/tavern/sessions/${sid}/memory/summarize`, {})
    assert.equal(sumRes.statusCode, 200, `Unexpected error: ${sumRes.rawText}`)
    assert.equal(sumRes.json.ok, true)
    assert.ok(sumRes.json.data.added.content.includes('藏宝图'))
    assert.ok(!sumRes.json.data.added.content.includes('<script>'), 'Summary must be sanitized before persistence')
    host.dispose()
  } finally {
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Gap #2 & P0-1/P1-6: all writing module roles & @depth persona assemble safely in tavern:core with ZERO agent/pre-step log mutation', async () => {
  const home = makeTmpHome()
  try {
    const { ctx, sections, preStepListeners } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    const handler = host.requestHandler

    const cardRes = await invokeApi(handler, 'POST', '/api/tavern/cards', {
      name: '艾琳',
      description: '骑士长',
    })
    const personaRes = await invokeApi(handler, 'POST', '/api/tavern/personas', {
      name: '林风',
      title: '旅人',
      description: '{{user}} 精通剑术',
      position: 'depth',
      depth: 1,
      role: 'user',
    })
    const presetRes = await invokeApi(handler, 'POST', '/api/tavern/presets', {
      name: '分角色测试预设',
      modules: [
        { id: 'm-sys', name: '系统文风', content: 'SYS_ONLY_RULE', enabled: true, role: 'system', order: 0 },
        { id: 'm-usr', name: '用户提醒', content: 'USER_ROLE_HINT {{char}}', enabled: true, role: 'user', order: 1 },
        { id: 'm-ast', name: '助手确认', content: 'ASSISTANT_ROLE_ACK {{user}}', enabled: true, role: 'assistant', order: 2 },
      ],
    })

    const sid = 'session-role-test'
    await invokeApi(handler, 'PUT', `/api/tavern/sessions/${sid}/binding`, {
      enabled: true,
      cardId: cardRes.json.data.id,
      personaId: personaRes.json.data.id,
      writingPresetId: presetRes.json.data.id,
      worldbookSelectionExplicit: true,
      worldbookIds: [],
    })

    // 1. agent/pre-step listener never mutates decision.messages (preserving inbox log purity)
    const sampleUserMsg = { id: 'msg-1', role: 'user', content: [{ type: 'text', text: '测试消息' }] }
    const baseMessages = [sampleUserMsg]
    let stepDecision = { kind: 'enter', messages: baseMessages }
    for (const fn of preStepListeners) {
      stepDecision = await fn(
        { agent: { session: { id: sid, header: { id: sid } } }, messages: baseMessages },
        async () => stepDecision,
      )
    }
    assert.equal(stepDecision.kind, 'enter')
    assert.deepEqual(stepDecision.messages, [sampleUserMsg], 'Must NOT mutate agent/pre-step inbox messages')

    // 2. tavern:core (order 100, after HARNESS_IDENTITY -1000) & tavern:nsfw (order 20000)
    //    include all enabled modules in exact order as PURE ST content (zero UI label leakage)
    const coreSec = sections.find((s) => s.name === 'tavern:core')
    const nsfwSec = sections.find((s) => s.name === 'tavern:nsfw')
    assert.equal(coreSec.order, 100, 'tavern:core must sit AFTER DSH HARNESS_IDENTITY (-1000)')
    assert.equal(nsfwSec.order, 20000, 'tavern:nsfw must sit at the end of the system prompt')
    const sysPrompt = await coreSec.text({ agent: { session: { header: { id: sid } } } })
    assert.ok(sysPrompt.includes('SYS_ONLY_RULE'))
    assert.ok(!sysPrompt.includes('## 系统文风'), 'UI module names must NOT leak into model prompt')
    assert.ok(!sysPrompt.includes('## [用户侧指令]'), 'UI role headings must NOT leak into model prompt')
    assert.ok(sysPrompt.includes('USER_ROLE_HINT 艾琳'))
    assert.ok(sysPrompt.includes('ASSISTANT_ROLE_ACK 林风'))
    assert.ok(sysPrompt.includes('林风 精通剑术'))
    assert.ok(sysPrompt.indexOf('SYS_ONLY_RULE') < sysPrompt.indexOf('USER_ROLE_HINT'))
    assert.ok(sysPrompt.indexOf('USER_ROLE_HINT') < sysPrompt.indexOf('ASSISTANT_ROLE_ACK'))

    // 3. Prompt preview matches tavern:core truths
    const detailRes = await invokeApi(handler, 'GET', `/api/tavern/sessions/${sid}`)
    assert.ok(detailRes.json.data.promptPreview.cardSection.includes('USER_ROLE_HINT 艾琳'))
    assert.ok(detailRes.json.data.promptPreview.cardSection.includes('林风 精通剑术'))

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('P1-4: detectSessionAgentPreset passes live Session object to presetForSession and does not misclassify preset-reviewer', async () => {
  const home = makeTmpHome()
  try {
    let receivedSessionObj = null
    const liveSessions = new Map([
      ['s-tavern', { id: 's-tavern', header: { id: 's-tavern' } }],
      ['s-review', { id: 's-review', header: { id: 's-review' } }],
    ])
    const { ctx, sections } = makeMockCtx()
    ctx.sessions = { get: (id) => liveSessions.get(id) }
    ctx.agentPresets = {
      presetForSession(session) {
        assert.equal(typeof session, 'object', 'presetForSession must receive live Session object, not raw string')
        receivedSessionObj = session
        return session.id === 's-tavern' ? 'tavern' : 'preset-reviewer'
      },
    }

    const host = createTavernHost(ctx, { dshHome: home })
    const cardRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/cards', {
      name: '酒馆老板娘',
      description: '欢迎光临',
    })
    await invokeApi(host.requestHandler, 'PUT', '/api/tavern/config', {
      defaultCardId: cardRes.json.data.id,
    })

    const coreSec = sections.find((s) => s.name === 'tavern:core')
    const tavernOut = await coreSec.text({ agent: { session: liveSessions.get('s-tavern') } })
    const reviewOut = await coreSec.text({ agent: { session: liveSessions.get('s-review') } })

    assert.ok(receivedSessionObj !== null)
    assert.ok(tavernOut.includes('酒馆老板娘'), 'tavern preset should auto-activate')
    assert.equal(reviewOut, '', 'Unrelated preset-reviewer must NOT be misclassified as Tavern')

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Gap #3 & P1-2: autoSummary filters aborted turn/end, runs 1st & 2nd summaries accurately, guards bursts & errors', async () => {
  const home = makeTmpHome()
  let llmCalls = 0
  let failNext = false
  const server = http.createServer((req, res) => {
    llmCalls++
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (failNext) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'unauthorized' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: `自动总结第 ${llmCalls} 轮剧情。` } }] }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    const { ctx, sessionEventListeners } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    const handler = host.requestHandler
    assert.equal(sessionEventListeners.length, 1)

    await invokeApi(handler, 'PUT', '/api/tavern/config', {
      summaryLlm: {
        mode: 'custom',
        providerId: '',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'k',
        model: 'm',
        autoSummary: true,
        autoSummaryInterval: 2,
      },
    })

    const writeLog = (sid, turns) => {
      const dir = path.join(home, 'sessions', 'p', sid)
      fs.mkdirSync(dir, { recursive: true })
      const entries = []
      for (let i = 1; i <= turns; i++) {
        entries.push({ type: 'user/message', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '系统上下文注入' }] } })
        entries.push({ type: 'user/message', data: { content: [{ type: 'text', text: `回合${i}问` }] } })
        entries.push({ type: 'assistant/message', data: { content: [{ type: 'text', text: `回合${i}答` }] } })
      }
      fs.writeFileSync(path.join(dir, 'session.v3.jsonl'), entries.map((o) => JSON.stringify(o)).join('\n'), 'utf8')
    }

    // 1. Unbound coding session -> ZERO calls
    const codingSid = 'session-coding-autosum'
    writeLog(codingSid, 2)
    sessionEventListeners[0]({ id: codingSid }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(llmCalls, 0)

    // 2. Aborted turn/end on enabled Tavern session -> ZERO calls (P1-2)
    const rpSid = 'session-rp-autosum'
    writeLog(rpSid, 2)
    await invokeApi(handler, 'PUT', `/api/tavern/sessions/${rpSid}/binding`, { enabled: true })
    sessionEventListeners[0]({ id: rpSid }, { type: 'turn/end', data: { reason: { kind: 'aborted' } } })
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(llmCalls, 0, 'Aborted turn/end must NOT trigger autoSummary')

    // 3. Completed turn/end burst -> EXACTLY 1 summary
    sessionEventListeners[0]({ id: rpSid }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    sessionEventListeners[0]({ id: rpSid }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await new Promise((r) => setTimeout(r, 180))
    assert.equal(llmCalls, 1)

    // 4. Add 2 more turns -> 2nd summary triggers accurately (proving no floor drift!)
    writeLog(rpSid, 4)
    sessionEventListeners[0]({ id: rpSid }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await new Promise((r) => setTimeout(r, 180))
    assert.equal(llmCalls, 2, '2nd autoSummary must trigger after 2 additional assistant turns')

    // 5. Failing LLM triggers cooldown (2 rapid turn/ends after adding 2 more turns only call once)
    failNext = true
    writeLog(rpSid, 6)
    sessionEventListeners[0]({ id: rpSid }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await new Promise((r) => setTimeout(r, 150))
    const callsAfterFail = llmCalls
    sessionEventListeners[0]({ id: rpSid }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(llmCalls, callsAfterFail, 'Failure cooldown must block immediate retry storms')

    host.dispose()
  } finally {
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Preset regexScripts persist through LibraryStore & order global -> preset -> card in session detail', async () => {
  const home = makeTmpHome()
  try {
    const { ctx } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    const handler = host.requestHandler

    const importedPreset = await invokeApi(handler, 'POST', '/api/tavern/presets/import', {
      name: '带正则预设',
      jsonText: JSON.stringify({
        name: '带正则预设',
        prompts: [{ identifier: 'm1', name: '规则', content: '保持文风', enabled: true }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'm1', enabled: true }] }],
        extensions: {
          regex_scripts: [
            {
              id: 'prx-1',
              scriptName: '预设思考折叠',
              findRegex: '/<think_nya>([\\s\\S]*?)<\\/think_nya>/g',
              replaceString: '<details><summary>思考</summary>$1</details>',
              placement: [2],
              markdownOnly: true,
            },
          ],
        },
      }),
    })
    assert.equal(importedPreset.statusCode, 201)
    assert.equal(importedPreset.json.data.regexScripts.length, 1)

    const cardRes = await invokeApi(handler, 'POST', '/api/tavern/cards', {
      name: '卡A',
      description: '设定',
      regexScripts: [
        {
          id: 'crx-1',
          name: '卡状态栏',
          findRegex: '<StatusPlaceHolderImpl/>',
          replaceString: '<div>HUD</div>',
          placement: [2],
          markdownOnly: true,
        },
      ],
    })
    assert.equal(cardRes.statusCode, 201)

    const sid = 'session-regex-order-test'
    await invokeApi(handler, 'PUT', `/api/tavern/sessions/${sid}/binding`, {
      enabled: true,
      cardId: cardRes.json.data.id,
      writingPresetId: importedPreset.json.data.id,
    })

    const detail = await invokeApi(handler, 'GET', `/api/tavern/sessions/${sid}`)
    assert.equal(detail.statusCode, 200)
    const names = detail.json.data.activeRegexRules.map((r) => r.name)
    const presetIdx = names.indexOf('预设思考折叠')
    const cardIdx = names.indexOf('卡状态栏')
    assert.ok(presetIdx > 0 && cardIdx > presetIdx, 'Expected global -> preset -> card regex order')

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Fork inheritance: seeded child session inherits parent binding, memory & variables cleanly via both GET detail and session/created', async () => {
  const home = makeTmpHome()
  try {
    const parentId = 'session-parent-1111'
    const childLazyId = 'session-child-lazy-2222'
    const childLiveId = 'session-child-live-3333'
    const unrelatedId = 'session-coding-4444'

    const sessBase = path.join(home, 'sessions', 'proj')
    for (const d of [parentId, childLazyId, childLiveId, unrelatedId]) {
      fs.mkdirSync(path.join(sessBase, d), { recursive: true })
    }

    const prefixEvents = [
      { type: 'session', version: 4, id: parentId, isSeeded: false },
      { type: 'permission/preset', seq: 0, time: 1700000001000, data: { preset: 'workspace-write' } },
      { type: 'user/message', seq: 1, time: 1700000002000, data: { content: [{ type: 'text', text: '进入酒馆' }] } },
      {
        type: 'assistant/message',
        seq: 2,
        time: 1700000003000,
        data: {
          turn: 1,
          step: 1,
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: '<UpdateVariable>_.set("hp", 75)</UpdateVariable>\n剧情推进。' }],
          },
        },
      },
      { type: 'turn/end', seq: 3, time: 1700000003500, data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    const parentEvents = [
      ...prefixEvents,
      { type: 'user/message', seq: 4, time: 1700000005000, data: { content: [{ type: 'text', text: '继续对话' }] } },
    ]
    const childLazyEvents = [
      { type: 'session', version: 4, id: childLazyId, isSeeded: true },
      ...prefixEvents.slice(1),
      { type: 'session/end-seed', seq: 4, time: 1700000003500, data: { inherited: true } },
    ]
    const unrelatedEvents = [
      { type: 'session', version: 4, id: unrelatedId, isSeeded: false },
      { type: 'user/message', seq: 0, time: 1700000099000, data: { content: [{ type: 'text', text: 'fix build error' }] } },
    ]

    const writeLog = (sid, rows) => {
      fs.writeFileSync(
        path.join(sessBase, sid, 'session.v4.jsonl'),
        rows.map((r) => JSON.stringify(r)).join('\n'),
        'utf8',
      )
    }
    writeLog(parentId, parentEvents)
    writeLog(childLazyId, childLazyEvents)
    writeLog(unrelatedId, unrelatedEvents)

    const { ctx, sessionCreatedListeners } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    const handler = host.requestHandler

    const cardRes = await invokeApi(handler, 'POST', '/api/tavern/cards', {
      name: '分支角色',
      description: '设定描述',
      initvarData: { hp: 100 },
    })
    const presetRes = await invokeApi(handler, 'POST', '/api/tavern/presets', {
      name: '分支预设',
      modules: [{ id: 'pm-1', name: '文风', content: 'BRANCH_PRESET_RULE', enabled: true, role: 'system', order: 0 }],
    })
    const wbRes = await invokeApi(handler, 'POST', '/api/tavern/worldbooks', {
      name: '分支世界书',
      entries: [{ id: 'w1', name: '常驻词条', keys: [], content: 'WB_RULE', enabled: true, constant: true, order: 0, position: 'before' }],
    })

    await invokeApi(handler, 'PUT', `/api/tavern/sessions/${parentId}/binding`, {
      enabled: true,
      cardId: cardRes.json.data.id,
      writingPresetId: presetRes.json.data.id,
      worldbookSelectionExplicit: true,
      worldbookIds: [wbRes.json.data.id],
    })
    await invokeApi(handler, 'POST', `/api/tavern/sessions/${parentId}/memory`, {
      content: '父会话重要前情记忆',
    })

    // 1. Lazy HTTP detail lookup on forked child automatically inherits & materializes binding/memory/vars
    const childDetail = await invokeApi(handler, 'GET', `/api/tavern/sessions/${childLazyId}`)
    assert.equal(childDetail.statusCode, 200)
    assert.equal(childDetail.json.data.binding.enabled, true)
    assert.equal(childDetail.json.data.binding.cardId, cardRes.json.data.id)
    assert.equal(childDetail.json.data.binding.writingPresetId, presetRes.json.data.id)
    assert.deepEqual(childDetail.json.data.binding.worldbookIds, [wbRes.json.data.id])
    assert.equal(childDetail.json.data.memory.items.length, 1)
    assert.equal(childDetail.json.data.memory.items[0].content, '父会话重要前情记忆')
    assert.equal(childDetail.json.data.variables.state.hp, 75, 'Forked child variables must replay up to fork boundary')

    // 2. Modifying child binding stays isolated from parent
    await invokeApi(handler, 'PUT', `/api/tavern/sessions/${childLazyId}/binding`, {
      authorNote: '分支新剧情线',
    })
    const parentAfter = await invokeApi(handler, 'GET', `/api/tavern/sessions/${parentId}`)
    assert.equal(parentAfter.json.data.binding.authorNote, '')

    // 3. Live session/created event immediately materializes inheritance on a fresh fork
    const liveChildEvents = [
      ...prefixEvents.slice(1),
      { type: 'session/end-seed', seq: 4, time: 1700000003500, data: { inherited: true } },
    ]
    for (const fn of sessionCreatedListeners) {
      fn({
        id: childLiveId,
        header: { id: childLiveId, isSeeded: true },
        inheritedEventCount: prefixEvents.length - 1,
        snapshotEvents: () => liveChildEvents,
      })
    }
    assert.equal(host.sessionStore.hasBinding(childLiveId), true, 'session/created must immediately inherit binding')
    assert.equal(host.sessionStore.getBinding(childLiveId).cardId, cardRes.json.data.id)
    assert.equal(host.sessionStore.getMemory(childLiveId).items.length, 1)

    // 4. Ordinary non-seeded coding session remains strictly disabled
    const unrelatedDetail = await invokeApi(handler, 'GET', `/api/tavern/sessions/${unrelatedId}`)
    assert.equal(unrelatedDetail.json.data.binding.enabled, false)

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Mid-session binding edit triggers startsRequestSeries, current-turn claimed user text triggers keywords immediately, and random macro is deterministic', async () => {
  const home = makeTmpHome()
  try {
    const { ctx, sections, preStepListeners, inboxClaimedListeners, sessionEventListeners } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    const handler = host.requestHandler

    const cardRes = await invokeApi(handler, 'POST', '/api/tavern/cards', {
      name: '角色A',
      description: '随机衣装 {{random::白丝::黑丝::赤足}}',
    })
    const wbRes = await invokeApi(handler, 'POST', '/api/tavern/worldbooks', {
      name: '触发世界书',
      entries: [
        {
          id: 'kw-1',
          name: '暗香词条',
          keys: ['触发暗号'],
          content: 'HIT_KEYWORD_NOW 用户刚才说了：{{lastUserMessage}}',
          enabled: true,
          constant: false,
          order: 0,
          position: 'after',
        },
      ],
    })
    const presetB = await invokeApi(handler, 'POST', '/api/tavern/presets', {
      name: '新预设B',
      modules: [{ id: 'mb-1', name: '规则', content: 'PRESET_B_ACTIVE', enabled: true, role: 'system', order: 0 }],
    })

    const sid = 'session-mid-edit-test'
    await invokeApi(handler, 'PUT', `/api/tavern/sessions/${sid}/binding`, {
      enabled: true,
      cardId: cardRes.json.data.id,
      worldbookSelectionExplicit: true,
      worldbookIds: [wbRes.json.data.id],
      worldbookMode: 'keyword',
    })

    const sysTurn1Event = {
      type: 'system/message',
      seq: 2,
      time: Date.now() + 500,
      surfaceOp: 'append',
      data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: 'initial system prompt' }] } },
    }
    const mockSessionObj = {
      id: sid,
      header: { id: sid },
      surface: { nodes: [2] },
      eventAt: (seq) => (seq === 2 ? sysTurn1Event : undefined),
      deriveMessages: () => [],
    }
    const coreSec = sections.find((s) => s.name === 'tavern:core')

    // Turn 1: deterministic prompt generation with {{random::...}}
    const p1a = await coreSec.text({ agent: { session: mockSessionObj } })
    const p1b = await coreSec.text({ agent: { session: mockSessionObj } })
    assert.equal(p1a, p1b, 'Prompt with {{random::...}} must stay deterministic across turns when binding is unchanged')
    assert.ok(!p1a.includes('{{random::'))

    // Run Turn 1 pre-step to establish initial stamp (not changed yet -> no forced startsRequestSeries)
    const uMsg1 = { id: 'u-1', role: 'user', content: [{ type: 'text', text: '普通消息' }], source: { kind: 'user-rpc' } }
    for (const fn of inboxClaimedListeners) {
      fn({ agent: { id: sid, session: mockSessionObj }, message: uMsg1, turn: 1 })
    }
    let d1 = { kind: 'enter', messages: [uMsg1] }
    for (const fn of preStepListeners) {
      d1 = await fn({ agent: { session: mockSessionObj }, messages: [uMsg1] }, async () => d1)
    }
    assert.equal(d1.startsRequestSeries, undefined)
    for (const fn of sessionEventListeners) {
      fn(mockSessionObj, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    }

    // Turn 2: Mid-session binding update (switch preset + keep worldbook) + current user message containing keyword
    await invokeApi(handler, 'PUT', `/api/tavern/sessions/${sid}/binding`, {
      writingPresetId: presetB.json.data.id,
    })
    const uMsg2 = { id: 'u-2', role: 'user', content: [{ type: 'text', text: '现在输入触发暗号继续剧情' }], source: { kind: 'user-rpc' } }
    for (const fn of inboxClaimedListeners) {
      fn({ agent: { id: sid, session: mockSessionObj }, message: uMsg2, turn: 2 })
    }

    const p2 = await coreSec.text({ agent: { session: mockSessionObj } })
    assert.ok(p2.includes('PRESET_B_ACTIVE'), 'Mid-session writingPreset edit must enter prompt immediately')
    assert.ok(p2.includes('HIT_KEYWORD_NOW'), 'Worldbook keyword in current turn pending message must trigger immediately without 1-turn lag')
    assert.ok(p2.includes('现在输入触发暗号继续剧情'), '{{lastUserMessage}} must reflect current turn claimed message')

    let d2 = { kind: 'enter', messages: [uMsg2] }
    for (const fn of preStepListeners) {
      d2 = await fn({ agent: { session: mockSessionObj }, messages: [uMsg2] }, async () => d2)
    }
    assert.equal(d2.startsRequestSeries, true, 'Mid-session binding change must set startsRequestSeries: true so DSH re-baselines node-0 system prompt')
    assert.deepEqual(d2.messages, [uMsg2], 'agent/pre-step must NEVER mutate decision.messages')

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Host request rewrite (opt-in): rewrites history, injects pseudo tool and folds its call back into text', async () => {
  const home = makeTmpHome()
  try {
    let llmListener = null
    let seenRequest = null
    const fakeSub = {
      on(event, fn) {
        if (event === 'llm/stream') llmListener = fn
        return () => {}
      },
      llm: {
        async prepareCall(config) {
          return {
            config,
            stream(request) {
              seenRequest = request
              return (async function* () {
                yield { type: 'block-start', index: 0, blockType: 'tool-call' }
                yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'soliumbra_reply', argumentsDelta: '{"text":"' }
                yield { type: 'tool-call-delta', index: 0, id: 'c1', argumentsDelta: '风起。"}' }
                yield {
                  type: 'block-end',
                  index: 0,
                  block: { type: 'tool-call', id: 'c1', name: 'soliumbra_reply', arguments: '{"text":"风起。"}' },
                }
                yield { type: 'finish', reason: { kind: 'stop' } }
              })()
            },
          }
        },
      },
    }

    const { ctx } = makeMockCtx({ llmSub: fakeSub })
    const host = createTavernHost(ctx, { dshHome: home })

    host.libraryStore.updateConfig({
      experimentalRequestRewrite: true,
      requestRewriteStripCot: true,
      requestRewritePromptOnly: true,
      pseudoReplyTool: 'soliumbra_reply',
    })
    const preset = host.libraryStore.savePreset({
      id: 'wp-rx',
      name: '清洗预设',
      modules: [],
      regexScripts: [
        {
          id: 'hide-cot',
          name: '思维链对AI隐藏',
          findRegex: '/<inner>x<\\/inner>/g',
          replaceString: '',
          placement: [2],
          promptOnly: true,
          minDepth: 1,
          enabled: true,
        },
      ],
      updatedAt: Date.now(),
    })
    host.sessionStore.saveBinding('s-rx', {
      enabled: true,
      cardId: null,
      writingPresetId: preset.id,
      personaId: null,
      worldbookIds: [],
      greetingIndex: 0,
      authorNote: '',
      worldbookMode: 'keyword',
    })

    assert.equal(typeof llmListener, 'function', 'llm/stream interceptor must register when llm is available')

    const options = {
      provider: 'deepseek',
      model: 'deepseek-chat',
      sessionId: 's-rx',
      tools: [],
      messages: [
        { role: 'user', content: [{ type: 'text', text: '继续' }] },
        {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '思考' },
            { type: 'text', text: '<think_nya>隐藏</think_nya><inner>x</inner>正文' },
          ],
        },
      ],
    }
    const chunks = []
    for await (const chunk of llmListener(options, async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })) {
      chunks.push(chunk)
    }

    // 1) the dispatched request carries cleaned history
    assert.ok(seenRequest, 'nested dispatch must build a rewritten request')
    const assistant = seenRequest.messages[1]
    assert.equal(assistant.content.length, 1, 'reasoning block is dropped')
    assert.ok(!assistant.content[0].text.includes('隐藏'))
    assert.ok(!assistant.content[0].text.includes('<inner>'))
    assert.ok(assistant.content[0].text.includes('正文'))

    // 2) pseudo tool schema is injected once
    const names = seenRequest.tools.map((t) => t.name)
    assert.deepEqual(names, ['soliumbra_reply'])

    // 3) the tool call never reaches the loop; it becomes prose
    const textEnd = chunks.filter((c) => c.type === 'block-end')
    assert.equal(textEnd.length, 1)
    assert.equal(textEnd[0].block.type, 'text')
    assert.equal(textEnd[0].block.text, '风起。')
    assert.ok(!chunks.some((c) => c.type === 'tool-call-delta'))
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.3.2 Host prompt isolation blanks deployment:persona-prefix & contexts; sampling guards pi-ai stop crash', async () => {
  const home = makeTmpHome()
  try {
    const { ctx, assembleListeners, requestListeners } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })

    const preset = host.libraryStore.savePreset({
      id: 'wp-samp',
      name: '带停止串预设',
      modules: [{ id: 'm1', name: '主规则', content: '纯扮演规则', enabled: true, role: 'system', order: 0 }],
      sampling: { temperature: 1.09, maxTokens: 4096, stop: ['</game>'] },
      updatedAt: Date.now(),
    })
    host.sessionStore.saveBinding('s-iso', {
      enabled: true,
      cardId: null,
      writingPresetId: preset.id,
      personaId: null,
      worldbookIds: [],
      greetingIndex: 0,
      authorNote: '',
      worldbookMode: 'keyword',
    })

    // 1. system-prompt/assemble must blank harness:identity, deployment:persona-prefix (coding agent!), tool:*, AND contexts
    assert.equal(assembleListeners.length, 1)
    const rawAssembly = {
      sections: [
        { name: 'harness:identity', order: -1000, text: 'You are an AI agent powered by DeepSeek Harness.' },
        { name: 'deployment:persona-prefix', order: 0, text: 'You are a coding agent...' },
        { name: 'tavern:core', order: 100, text: '纯扮演规则' },
        { name: 'tool:bash', order: 1000, text: 'Use bash carefully.' },
        { name: 'deployment:persona-suffix', order: 10200, text: 'Web GUI note.' },
      ],
      contexts: [
        { name: 'working-directory', text: 'Working directory: /workspace' },
        { name: 'sandbox-policy', text: 'Sandbox: full' },
      ],
      variables: {},
    }
    const isolated = await assembleListeners[0](
      rawAssembly,
      { agent: { session: { id: 's-iso' } } },
      async () => rawAssembly,
    )
    const byName = new Map(isolated.sections.map((s) => [s.name, s.text]))
    assert.equal(byName.get('harness:identity'), '')
    assert.equal(byName.get('deployment:persona-prefix'), '', 'Coding agent persona-prefix MUST be emptied')
    assert.equal(byName.get('deployment:persona-suffix'), '')
    assert.equal(byName.get('tool:bash'), '')
    assert.equal(byName.get('tavern:core'), '纯扮演规则')
    assert.deepEqual(isolated.contexts, [], 'Runtime contexts MUST be emptied in Tavern isolation')

    // 2. agent/request must NOT forward `stop` to pi-ai providers (gemini/openai/etc.), but SHOULD forward to deepseek
    assert.equal(requestListeners.length, 1)
    const geminiCfg = await requestListeners[0](
      { agent: { session: { id: 's-iso' } } },
      async () => ({ provider: 'gemini', model: 'pg-gemini-4-neon' }),
    )
    assert.equal(geminiCfg.temperature, 1.09)
    assert.equal(geminiCfg.maxTokens, 4096)
    assert.equal(geminiCfg.stop, undefined, 'Must NOT forward stop to llm-pi-ai routes (throws UNSUPPORTED_OPTION)')

    const dsCfg = await requestListeners[0](
      { agent: { session: { id: 's-iso' } } },
      async () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
    )
    assert.deepEqual(dsCfg.stop, ['</game>'], 'Native DeepSeek route should still receive stop')

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.3.2 Host SPreset auto-compat: skips auxiliary purpose calls, suppresses reasoningEffort, builds full context+soliumbra_reply flow', async () => {
  const home = makeTmpHome()
  try {
    let llmListener = null
    let seenRequest = null
    let seenControls = null
    const fakeSub = {
      on(event, fn) {
        if (event === 'llm/stream') llmListener = fn
        return () => {}
      },
      llm: {
        async prepareCall(config, _signal, configure) {
          const fakeModelInfo = {
            provider: config.provider,
            id: config.model,
            reasoning: {
              efforts: [
                { id: 'off', name: 'Off' },
                { id: 'low', name: 'Low' },
                { id: 'high', name: 'High' },
              ],
              defaultEffort: 'high',
            },
          }
          const finalControls = typeof configure === 'function' ? { ...configure(config, fakeModelInfo), provider: config.provider, model: config.model } : config
          seenControls = finalControls
          return {
            config: finalControls,
            stream(request) {
              seenRequest = request
              return (async function* () {
                const args = JSON.stringify({
                  think_nya: '本喵来写第二轮喵~',
                  game_content: '<game>\n雨声敲窗。\n</game>',
                })
                yield { type: 'block-start', index: 0, blockType: 'tool-call' }
                yield { type: 'tool-call-delta', index: 0, id: 'c9', name: 'soliumbra_reply', argumentsDelta: args }
                yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c9', name: 'soliumbra_reply', arguments: args } }
                yield { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { response: {}, blocks: [{ type: 'tool-call' }] } }
              })()
            },
          }
        },
      },
    }

    const { ctx } = makeMockCtx({ llmSub: fakeSub })
    const host = createTavernHost(ctx, { dshHome: home })

    host.libraryStore.updateConfig({
      experimentalRequestRewrite: true,
      requestRewriteStripCot: true,
      requestRewritePromptOnly: true,
      requestRewriteSuppressReasoning: true,
      spresetAutoCompat: true,
    })
    const preset = host.libraryStore.savePreset({
      id: 'wp-meow',
      name: '小猫之神',
      modules: [
        { id: 'init', name: '初始化', content: '<|sep|><run_tool_replacement>小猫之神用reply工具', enabled: true, role: 'system', order: 0 },
        { id: 'jailbreak', name: '继续游戏', content: '<<<|catgodml|historyEnd>>>|小猫之神|继续写喵', enabled: true, role: 'system', order: 1 },
      ],
      slotOrder: ['init', '@slot:chatHistory', 'jailbreak'],
      spresetMeta: { hasFinalRequestProcessing: true, replyToolName: 'soliumbra_reply', suppressNativeReasoning: true },
      updatedAt: Date.now(),
    })
    host.sessionStore.saveBinding('s-meow', {
      enabled: true,
      cardId: null,
      writingPresetId: preset.id,
      personaId: null,
      worldbookIds: [],
      greetingIndex: 0,
      authorNote: '',
      worldbookMode: 'keyword',
    })

    // 1. Auxiliary call (`purpose: 'session-title'`) must pass through untouched
    let auxPassthrough = false
    for await (const _ of llmListener(
      { provider: 'gemini', model: 'pg-gemini-4-neon', sessionId: 's-meow', purpose: 'session-title', messages: [] },
      async function* () {
        auxPassthrough = true
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    )) {}
    assert.equal(auxPassthrough, true, 'Auxiliary calls with purpose must NOT be intercepted')
    assert.equal(seenRequest, null)

    // 2. Normal Turn 2 request auto-activates SPreset tool-channel + suppresses reasoningEffort -> 'off'
    const turn2 = {
      provider: 'gemini',
      model: 'pg-gemini-4-neon',
      reasoningEffort: 'high',
      sessionId: 's-meow',
      tools: [{ name: 'bash', description: 'shell', parameters: {} }],
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'full prompt' }] },
        { role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'AGENTS.md' }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第一句' }] },
        { role: 'assistant', source: { kind: 'model', provider: 'gemini', model: 'pg-gemini-4-neon' }, content: [{ type: 'text', text: '<think_nya>旧思考</think_nya><game>第一轮</game>' }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第二句' }] },
      ],
    }
    const outChunks = []
    for await (const c of llmListener(turn2, async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })) {
      outChunks.push(c)
    }

    assert.equal(seenControls.reasoningEffort, 'off', 'Native reasoning must be lowered to off when supported')
    assert.equal(seenRequest.reasoningEffort, 'off', 'Final request must not leak original high reasoningEffort')
    assert.deepEqual(seenRequest.tools.map((t) => t.name), ['soliumbra_reply', 'context'])
    assert.equal(seenRequest.messages[0].content[0].text, 'SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.')
    assert.ok(!JSON.stringify(seenRequest.messages).includes('AGENTS.md'), 'Historical AGENTS.md must be stripped')
    assert.ok(!JSON.stringify(seenRequest.messages).includes('旧思考'), 'Historical <think_nya> must be stripped')

    const blockEnd = outChunks.find((c) => c.type === 'block-end')
    assert.ok(blockEnd.block.text.includes('<think_nya>\n本喵来写第二轮喵~\n</think_nya>'))
    assert.ok(blockEnd.block.text.includes('<game>\n雨声敲窗。\n</game>'))
    const finish = outChunks.find((c) => c.type === 'finish')
    assert.deepEqual(finish.reason, { kind: 'stop' })
    assert.equal(finish.replayState, undefined)

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.3.2 UI regression guard: PromptsTab handleSaveCfg persists every v3.3.1/v3.3.2 config field', () => {
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'src/client/workspace/PromptsTab.tsx'),
    'utf8',
  )
  const saveBlockMatch = /const handleSaveCfg = async \(\) => \{[\s\S]*?\n  \}/.exec(src)
  assert.ok(saveBlockMatch, 'handleSaveCfg must exist in PromptsTab.tsx')
  const saveBlock = saveBlockMatch[0]
  const requiredFields = [
    'worldbookScanDepth',
    'worldbookScanUserOnly',
    'worldbookScanAssistantChars',
    'worldbookMaxEntries',
    'presetSamplingEnabled',
    'tavernPromptIsolation',
    'experimentalRequestRewrite',
    'requestRewriteStripCot',
    'requestRewritePromptOnly',
    'requestRewriteSplitHistory',
    'requestRewriteSuppressReasoning',
    'requestRewriteAllowPrefill',
    'spresetAutoCompat',
    'pseudoReplyTool',
  ]
  for (const field of requiredFields) {
    assert.ok(
      saveBlock.includes(field),
      `PromptsTab handleSaveCfg MUST persist "${field}" (regression guard for v3.3.1 save bug)`,
    )
  }
})

test('v3.3.3 Host SPreset ChatSquash + Clewd regex end-to-end: executes <regex order=N>, strips coding tools, respects requestRewriteAllowPrefill', async () => {
  const home = makeTmpHome()
  try {
    let llmListener = null
    let seenRequest = null
    const fakeSub = {
      on(event, fn) {
        if (event === 'llm/stream') llmListener = fn
        return () => {}
      },
      llm: {
        async prepareCall(config) {
          return {
            config,
            stream(request) {
              seenRequest = request
              return (async function* () {
                yield { type: 'block-start', index: 0, blockType: 'text' }
                yield { type: 'text-delta', index: 0, text: '<正文>雪落庭院。</正文>' }
                yield { type: 'block-end', index: 0, block: { type: 'text', text: '<正文>雪落庭院。</正文>' } }
                yield { type: 'finish', reason: { kind: 'stop' } }
              })()
            },
          }
        },
      },
    }

    const { ctx } = makeMockCtx({ llmSub: fakeSub })
    const host = createTavernHost(ctx, { dshHome: home })

    host.libraryStore.updateConfig({
      experimentalRequestRewrite: true,
      requestRewriteStripCot: true,
      requestRewritePromptOnly: true,
      requestRewriteAllowPrefill: false,
      spresetAutoCompat: true,
      tavernPromptIsolation: true,
      restrictCodingTools: true,
    })

    const preset = host.libraryStore.savePreset({
      id: 'wp-kemini',
      name: 'Kemini Aether',
      modules: [
        {
          id: 'head',
          name: '主设定',
          content: '系统设定<|no-trans|>世界背景\n<regex order=3>"Human:":"User:"</regex>',
          enabled: true,
          role: 'system',
          order: 0,
        },
        {
          id: 'prefill',
          name: '预填',
          content: '<think>\n',
          enabled: true,
          role: 'assistant',
          order: 1,
        },
      ],
      slotOrder: ['head', '@slot:chatHistory', 'prefill'],
      spresetMeta: {
        hasFinalRequestProcessing: false,
        suppressNativeReasoning: false,
        chatSquash: {
          enabled: true,
          role: 'user',
          userPrefix: 'Human: ',
          charPrefix: 'Assistant: ',
          enableSquashedSeparator: true,
          squashedSeparatorString: '<|no-trans|>',
          squashedPostHistory: 'Human: 继续续写',
          parseClewd: true,
        },
      },
      updatedAt: Date.now(),
    })

    host.sessionStore.saveBinding('s-kemini', {
      enabled: true,
      cardId: null,
      writingPresetId: preset.id,
      personaId: null,
      worldbookIds: [],
      greetingIndex: 0,
      authorNote: '',
      worldbookMode: 'keyword',
    })

    const req = {
      provider: 'gemini',
      model: 'gemini-2.5-pro',
      sessionId: 's-kemini',
      tools: [{ name: 'bash', description: 'shell', parameters: {} }],
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'raw sys' }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] },
      ],
    }

    for await (const _ of llmListener(req, async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })) {}

    assert.ok(seenRequest, 'ChatSquash mode must intercept and dispatch rewritten request')
    assert.deepEqual(seenRequest.tools, [], 'Coding tools must be stripped in tavern isolated rewrite mode')
    const serialized = JSON.stringify(seenRequest.messages)
    assert.ok(!serialized.includes('<regex order=3>'), 'Clewd regex directives must not reach model')
    assert.ok(!serialized.includes('Human:'), 'Clewd Human: -> User: replacement must execute')
    assert.ok(serialized.includes('User: 你好'))
    assert.ok(serialized.includes('User: 继续续写'))
    assert.notEqual(
      seenRequest.messages[seenRequest.messages.length - 1].role,
      'assistant',
      'With requestRewriteAllowPrefill=false, trailing assistant prefill must be omitted',
    )

    // Enable allowPrefill and re-dispatch -> trailing assistant prefill must be preserved
    host.libraryStore.updateConfig({ requestRewriteAllowPrefill: true })
    seenRequest = null
    for await (const _ of llmListener(req, async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })) {}
    assert.equal(seenRequest.messages[seenRequest.messages.length - 1].role, 'assistant')
    assert.ok(seenRequest.messages[seenRequest.messages.length - 1].content[0].text.includes('<think>'))

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.3.4 Host llm-interceptor clamps oversized preset maxTokens (e.g. 65535) to modelInfo.defaultMaxTokens', async () => {
  const home = makeTmpHome()
  try {
    let llmListener = null
    let seenControls = null
    const fakeSub = {
      on(event, fn) {
        if (event === 'llm/stream') llmListener = fn
        return () => {}
      },
      llm: {
        async prepareCall(config, _signal, configure) {
          const modelInfo = { provider: config.provider, id: config.model, defaultMaxTokens: 8192 }
          const finalControls = typeof configure === 'function' ? configure(config, modelInfo) : config
          seenControls = finalControls
          return {
            config: finalControls,
            stream() {
              return (async function* () {
                yield { type: 'finish', reason: { kind: 'stop' } }
              })()
            },
          }
        },
      },
    }
    const { ctx } = makeMockCtx({ llmSub: fakeSub })
    const host = createTavernHost(ctx, { dshHome: home })
    host.libraryStore.updateConfig({ experimentalRequestRewrite: true, requestRewriteStripCot: true })
    host.sessionStore.saveBinding('s-clamp', {
      enabled: true, cardId: null, writingPresetId: null, personaId: null, worldbookIds: [], greetingIndex: 0, authorNote: '', worldbookMode: 'keyword',
    })

    const req = {
      provider: 'deepseek-official',
      model: 'deepseek-chat',
      maxTokens: 65535,
      sessionId: 's-clamp',
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'sys' }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] },
        { role: 'assistant', source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-chat' }, content: [{ type: 'text', text: '<think>old</think>reply' }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] },
      ],
    }
    for await (const _ of llmListener(req, async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })) {}
    assert.equal(seenControls.maxTokens, 8192, 'Preset maxTokens 65535 must clamp to route defaultMaxTokens 8192')

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.3.5 Host fresh install defaults: request rewrite & worldbookScanUserOnly active out-of-the-box without config.json', async () => {
  const home = makeTmpHome()
  try {
    let llmListener = null
    let seenRequest = null
    const fakeSub = {
      on(event, fn) {
        if (event === 'llm/stream') llmListener = fn
        return () => {}
      },
      llm: {
        async prepareCall(config) {
          return {
            config,
            stream(request) {
              seenRequest = request
              return (async function* () {
                yield { type: 'finish', reason: { kind: 'stop' } }
              })()
            },
          }
        },
      },
    }
    const { ctx } = makeMockCtx({ llmSub: fakeSub })
    const host = createTavernHost(ctx, { dshHome: home })

    // Verify fresh install (no config.json written) defaults
    const cfg = host.libraryStore.getConfig()
    assert.equal(cfg.experimentalRequestRewrite, true, 'experimentalRequestRewrite must default to true on fresh install')
    assert.equal(cfg.worldbookScanUserOnly, true, 'worldbookScanUserOnly must default to true to prevent Turn 2 lore floods')

    const preset = host.libraryStore.savePreset({
      id: 'wp-meow-fresh',
      name: 'Meowssiah-2.1.9-3',
      modules: [{ id: 'm1', name: 'init', content: '小猫之神规则', enabled: true, role: 'system', order: 0 }],
      spresetMeta: { hasFinalRequestProcessing: true, replyToolName: 'soliumbra_reply', suppressNativeReasoning: true },
      updatedAt: Date.now(),
    })
    host.sessionStore.saveBinding('s-fresh', {
      enabled: true, cardId: null, writingPresetId: preset.id, personaId: null, worldbookIds: [], greetingIndex: 0, authorNote: '', worldbookMode: 'keyword',
    })

    const req = {
      provider: 'gemini',
      model: 'pg-gemini-4-neon',
      sessionId: 's-fresh',
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'raw' }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第一句' }] },
      ],
    }
    for await (const _ of llmListener(req, async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })) {}

    assert.ok(seenRequest, 'Fresh install MUST auto-activate SPreset tool-channel without manual config save')
    assert.deepEqual(seenRequest.tools.map((t) => t.name), ['soliumbra_reply', 'context'])
    assert.equal(seenRequest.messages[2].source.replayState.blocks[0].thoughtSignature, 'skip_thought_signature_validator')

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.4.0 Host Inspector: live request trace ring-buffer, GET/DELETE /sessions/:sid/inspector & POST /inspector/lab', async () => {
  const home = makeTmpHome()
  try {
    let llmListener = null
    const fakeSub = {
      on(event, fn) {
        if (event === 'llm/stream') llmListener = fn
        return () => {}
      },
      llm: {
        async prepareCall(config) {
          return {
            config,
            stream() {
              return (async function* () {
                yield { type: 'finish', reason: { kind: 'stop' } }
              })()
            },
          }
        },
      },
    }
    const { ctx } = makeMockCtx({ llmSub: fakeSub })
    const host = createTavernHost(ctx, { dshHome: home })
    const wb = host.libraryStore.createWorldbook({
      name: '透视世界书',
      entries: [
        { id: 'w1', name: '龙族传闻', keys: ['巨龙'], content: '北方雪山栖息着古龙', enabled: true, constant: false, order: 1, position: 'after' },
      ],
    })
    host.sessionStore.saveBinding('s-insp', {
      enabled: true,
      cardId: null,
      writingPresetId: null,
      personaId: null,
      worldbookIds: [wb.id],
      worldbookSelectionExplicit: true,
      greetingIndex: 0,
      authorNote: '',
      worldbookMode: 'keyword',
    })
    host.sessionStore.replaceState('s-insp', { lv: 5 }, 'manual', 1)

    const req = {
      provider: 'deepseek-official',
      model: 'deepseek-chat',
      sessionId: 's-insp',
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'sys' }] },
        { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'cwd=/tmp' }] },
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '打听巨龙的消息' }] },
      ],
    }
    for await (const _ of llmListener(req, async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })) {}

    const inspRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/s-insp/inspector')
    assert.equal(inspRes.statusCode, 200)
    assert.equal(inspRes.json.data.traces.length, 1)
    assert.equal(inspRes.json.data.traces[0].droppedContextCount, 1)
    assert.equal(inspRes.json.data.traces[0].rewriteActive, true)

    // Interactive lab: EJS + Worldbook + Semantic tags
    const labRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/inspector/lab', {
      sessionId: 's-insp',
      sampleText: '<think_nya>喵思考</think_nya><game>正文内容</game><options><option>前进</option><option>后退</option></options>',
      mode: 'display',
      placement: 2,
      testEjs: '<%_ if (getvar("lv") >= 5) { _%>满级<%_ } _%>',
      testWorldbookInput: '我想知道巨龙在哪',
    })
    assert.equal(labRes.statusCode, 200)
    assert.equal(labRes.json.data.ejsOutput, '满级')
    assert.equal(labRes.json.data.semanticSummary.thinkingCount, 1)
    assert.equal(labRes.json.data.semanticSummary.optionCount, 2)
    assert.equal(labRes.json.data.worldbookTrace.includedCount, 1)

    // Clear in-memory traces
    const delRes = await invokeApi(host.requestHandler, 'DELETE', '/api/tavern/sessions/s-insp/inspector')
    assert.equal(delRes.statusCode, 200)
    const afterClear = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/s-insp/inspector')
    assert.equal(afterClear.json.data.traces.length, 0)

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.4.0 Portable Library Bundle & Session Archive: dryRun, conflict strategies, API key redaction & cross-device restore', async () => {
  const homeA = makeTmpHome()
  const homeB = makeTmpHome()
  try {
    const hostA = createTavernHost(makeMockCtx().ctx, { dshHome: homeA })
    const hostB = createTavernHost(makeMockCtx().ctx, { dshHome: homeB })

    // Populate Device A (including a secret summary API key)
    hostA.libraryStore.updateConfig({
      summaryLlm: { mode: 'custom', baseUrl: 'https://example.test/v1', apiKey: 'sk-super-secret', model: 'm1', autoSummary: true, autoSummaryInterval: 10, providerId: '', customPrompt: '自定义摘要模板' },
    })
    const wbA = hostA.libraryStore.createWorldbook({
      name: '共享世界书',
      entries: [{ id: 'e1', name: '规则', keys: ['k'], content: '内容', enabled: true, constant: true, order: 1 }],
    })
    const cardA = hostA.libraryStore.createCard({
      name: '艾莉丝',
      description: '旅人',
      embeddedWorldbookId: wbA.id,
      initvarData: { gold: 100 },
    })
    hostA.sessionStore.saveBinding('sess-a', {
      enabled: true,
      cardId: cardA.id,
      writingPresetId: null,
      personaId: null,
      worldbookIds: [wbA.id],
      worldbookSelectionExplicit: true,
      authorNote: '注意氛围',
      greetingIndex: 0,
      worldbookMode: 'keyword',
    })
    hostA.sessionStore.replaceState('sess-a', { gold: 250, hp: 90 }, 'manual', 3)
    hostA.sessionStore.addMemoryItem('sess-a', '在酒馆结识了艾莉丝', 'manual')

    // 1. Export bundle from Device A and verify secret redaction
    const expRes = await invokeApi(hostA.requestHandler, 'GET', '/api/tavern/bundle/export')
    assert.equal(expRes.statusCode, 200)
    const bundle = expRes.json.data
    assert.equal(bundle.format, 'dsh-tavern-library-bundle')
    assert.equal(bundle.config.summaryLlm.apiKey, '', 'Exported bundle MUST redact summaryLlm.apiKey')
    assert.equal(bundle.config.summaryLlm.customPrompt, '自定义摘要模板')

    // 2. Device B already has a local API key and a same-named card -> dryRun + rename strategy
    hostB.libraryStore.updateConfig({
      summaryLlm: { mode: 'custom', baseUrl: 'https://local.test/v1', apiKey: 'sk-device-b-key', model: 'local', autoSummary: false, autoSummaryInterval: 20, providerId: '' },
    })
    hostB.libraryStore.createCard({ name: '艾莉丝', description: '本地旧卡' })

    const dryRes = await invokeApi(hostB.requestHandler, 'POST', '/api/tavern/bundle/import', {
      bundle,
      strategy: 'rename',
      includeConfig: true,
      dryRun: true,
    })
    assert.equal(dryRes.statusCode, 200)
    assert.equal(dryRes.json.data.dryRun, true)
    assert.equal(dryRes.json.data.counts.cards.renamed, 1)
    assert.equal(hostB.libraryStore.listCards().length, 1, 'dryRun must NOT mutate disk')

    const impRes = await invokeApi(hostB.requestHandler, 'POST', '/api/tavern/bundle/import', {
      bundle,
      strategy: 'rename',
      includeConfig: true,
      dryRun: false,
    })
    assert.equal(impRes.statusCode, 200)
    assert.equal(hostB.libraryStore.listCards().length, 2)
    assert.equal(hostB.libraryStore.getConfig().summaryLlm.apiKey, 'sk-device-b-key', 'Bundle import must NEVER clobber local API key')
    assert.equal(hostB.libraryStore.getConfig().summaryLlm.customPrompt, '自定义摘要模板')

    // 3. Export Session Archive from Device A and restore into Device B (matches card/worldbook by name!)
    const archExp = await invokeApi(hostA.requestHandler, 'GET', '/api/tavern/sessions/sess-a/archive')
    assert.equal(archExp.statusCode, 200)
    assert.equal(archExp.json.data.referencedNames.card, '艾莉丝')

    const archImp = await invokeApi(hostB.requestHandler, 'POST', '/api/tavern/sessions/sess-b/archive', {
      archive: archExp.json.data,
    })
    assert.equal(archImp.statusCode, 200)
    assert.equal(archImp.json.data.bindingRestored, true)
    assert.equal(archImp.json.data.variablesRestored, true)
    assert.equal(archImp.json.data.memoryRestored, true)
    assert.equal(archImp.json.data.detail.variables.state.gold, 250)
    assert.equal(archImp.json.data.detail.memory.items.length, 1)
    assert.ok(archImp.json.data.detail.card, 'Should resolve card by name fallback on Device B')

    hostA.dispose()
    hostB.dispose()
  } finally {
    fs.rmSync(homeA, { recursive: true, force: true })
    fs.rmSync(homeB, { recursive: true, force: true })
  }
})

test('v3.4.0 Variable Checkpoint Rollback & Memory Compaction with custom summary prompt', async () => {
  const home = makeTmpHome()
  let server = null
  try {
    const receivedPrompts = []
    server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        receivedPrompts.push(body.messages[0]?.content ?? '')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '合并后的精炼剧情总览。' } }],
          }),
        )
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()

    const host = createTavernHost(makeMockCtx().ctx, { dshHome: home })
    host.libraryStore.updateConfig({
      summaryLlm: {
        mode: 'custom',
        providerId: '',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'test-key',
        model: 'test-model',
        autoSummary: false,
        autoSummaryInterval: 10,
        customPrompt: '请用武侠章回体总结剧情。',
      },
    })

    // 1. Non-destructive variable rollback
    host.sessionStore.replaceState('s-rb', { hp: 100, gold: 10 }, 'manual', 1)
    const snap1 = host.sessionStore.getVariables('s-rb').snapshots[0]
    host.sessionStore.replaceState('s-rb', { hp: 5, gold: 0 }, 'message', 2)
    assert.equal(host.sessionStore.getVariables('s-rb').state.hp, 5)

    const rbRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/sessions/s-rb/variables', {
      mode: 'rollback',
      snapshotId: snap1.id,
    })
    assert.equal(rbRes.statusCode, 200)
    assert.equal(rbRes.json.data.variables.state.hp, 100)
    assert.equal(rbRes.json.data.variables.state.gold, 10)
    assert.equal(rbRes.json.data.variables.snapshots.at(-1).source, 'rollback')

    // 2. Custom summary prompt is forwarded to LLM + memory compaction condenses oldest entries
    host.sessionStore.addMemoryItem('s-rb', '第一幕：初入江湖', 'manual')
    host.sessionStore.addMemoryItem('s-rb', '第二幕：客栈遇险', 'manual')
    host.sessionStore.addMemoryItem('s-rb', '第三幕：拜师学艺', 'manual')
    host.sessionStore.addMemoryItem('s-rb', '第四幕：下山历练', 'manual')

    const compactRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/sessions/s-rb/memory/compact', {
      keepLatest: 2,
    })
    assert.equal(compactRes.statusCode, 200)
    assert.equal(compactRes.json.data.compactedCount, 2)
    assert.equal(compactRes.json.data.memory.items.length, 3, '2 old items compacted to 1 + 2 kept = 3')
    assert.equal(compactRes.json.data.memory.items[0].content, '合并后的精炼剧情总览。')
    assert.equal(compactRes.json.data.memory.items[1].content, '第三幕：拜师学艺')

    // 3. Author Note position/depth/role/enabled persist via PUT binding and round-trip via session archive
    const anRes = await invokeApi(host.requestHandler, 'PUT', '/api/tavern/sessions/s-rb/binding', {
      enabled: true,
      authorNote: '保持悬疑基调',
      authorNoteEnabled: true,
      authorNotePosition: 'in-chat',
      authorNoteDepth: 3,
      authorNoteRole: 'user',
    })
    assert.equal(anRes.statusCode, 200)
    assert.equal(anRes.json.data.binding.authorNotePosition, 'in-chat')
    assert.equal(anRes.json.data.binding.authorNoteDepth, 3)
    assert.equal(anRes.json.data.binding.authorNoteRole, 'user')
    assert.equal(anRes.json.data.binding.authorNoteEnabled, true)

    const expArch = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/s-rb/archive')
    assert.equal(expArch.statusCode, 200)
    const impArch = await invokeApi(host.requestHandler, 'POST', '/api/tavern/sessions/s-rb-copy/archive', {
      archive: expArch.json.data,
    })
    assert.equal(impArch.statusCode, 200)
    assert.equal(impArch.json.data.detail.binding.authorNote, '保持悬疑基调')
    assert.equal(impArch.json.data.detail.binding.authorNotePosition, 'in-chat')
    assert.equal(impArch.json.data.detail.binding.authorNoteDepth, 3)
    assert.equal(impArch.json.data.detail.binding.authorNoteRole, 'user')

    // 4. Worldbook update accepts both PUT and POST (and pre-parsed req.body without hanging)
    const wb = host.libraryStore.createWorldbook({ name: '测试开关世界书', enabled: true })
    const postToggle = await invokeApi(host.requestHandler, 'POST', `/api/tavern/worldbooks/${wb.id}`, {
      enabled: false,
    })
    assert.equal(postToggle.statusCode, 200)
    assert.equal(postToggle.json.data.enabled, false)
    assert.equal(host.libraryStore.getWorldbook(wb.id).enabled, false)

    const putToggle = await invokeApi(host.requestHandler, 'PUT', `/api/tavern/worldbooks/${wb.id}`, {
      enabled: true,
    })
    assert.equal(putToggle.statusCode, 200)
    assert.equal(putToggle.json.data.enabled, true)

    // 5. Surgical worldbook meta & entry toggle routes (lightweight payloads, entries preserved)
    const wbWithEntries = host.libraryStore.createWorldbook({
      name: '即时开关测试书',
      enabled: true,
      triggerMode: 'keyword',
      entries: [
        {
          id: 'e-1',
          name: '核心设定',
          keys: ['核心'],
          content: '第一条设定正文',
          enabled: true,
          constant: false,
          order: 10,
          position: 'after',
        },
        {
          id: 'e-2',
          name: '补充设定',
          keys: ['补充'],
          content: '第二条设定正文',
          enabled: true,
          constant: true,
          order: 20,
          position: 'before',
        },
      ],
    })

    const metaRes = await invokeApi(
      host.requestHandler,
      'POST',
      `/api/tavern/worldbooks/${wbWithEntries.id}/meta`,
      { enabled: false, triggerMode: 'full' },
    )
    assert.equal(metaRes.statusCode, 200)
    assert.equal(metaRes.json.data.enabled, false)
    assert.equal(metaRes.json.data.triggerMode, 'full')
    assert.equal(metaRes.json.data.entries, undefined) // compact response omits entries
    assert.equal(host.libraryStore.getWorldbook(wbWithEntries.id).entries.length, 2)
    assert.equal(host.libraryStore.getWorldbook(wbWithEntries.id).enabled, false)

    const entryRes = await invokeApi(
      host.requestHandler,
      'POST',
      `/api/tavern/worldbooks/${wbWithEntries.id}/entries/e-1`,
      { enabled: false, constant: true },
    )
    assert.equal(entryRes.statusCode, 200)
    assert.equal(entryRes.json.data.entry.id, 'e-1')
    assert.equal(entryRes.json.data.entry.enabled, false)
    assert.equal(entryRes.json.data.entry.constant, true)
    const reloadedBook = host.libraryStore.getWorldbook(wbWithEntries.id)
    assert.equal(reloadedBook.entries.find((e) => e.id === 'e-1').enabled, false)
    assert.equal(reloadedBook.entries.find((e) => e.id === 'e-1').constant, true)
    assert.equal(reloadedBook.entries.find((e) => e.id === 'e-2').enabled, true)

    // 6. Async-iterable Node Readable stream (multi-chunk > 128 KB) & Web ReadableStream req.body guard
    const largeContent = '设'.repeat(50000)
    const largePayload = JSON.stringify({
      name: '大体积世界书',
      enabled: true,
      triggerMode: 'keyword',
      entries: [
        {
          id: 'e-big',
          name: '大词条',
          keys: ['大'],
          content: largeContent,
          enabled: true,
          constant: false,
          order: 1,
          position: 'after',
        },
      ],
    })
    const chunkSize = 16384
    const bufPayload = Buffer.from(largePayload, 'utf8')
    const parts = []
    for (let i = 0; i < bufPayload.length; i += chunkSize) {
      parts.push(bufPayload.subarray(i, i + chunkSize))
    }
    const streamReq = Readable.from(parts)
    streamReq.method = 'POST'
    streamReq.url = `/api/tavern/worldbooks/${wbWithEntries.id}`
    streamReq.headers = { 'content-type': 'application/json' }
    const streamResChunks = []
    const streamHeaders = {}
    let streamStatus = 0
    await host.requestHandler(streamReq, {
      writeHead(code, hdrs) {
        streamStatus = code
        Object.assign(streamHeaders, hdrs)
      },
      end(chunk) {
        if (chunk) streamResChunks.push(Buffer.from(chunk))
      },
    })
    assert.equal(streamStatus, 200)
    assert.ok(Number(streamHeaders['Content-Length']) > 0)
    assert.equal(host.libraryStore.getWorldbook(wbWithEntries.id).entries[0].content.length, 50000)

    // Web Fetch Request-like object whose `body` is a ReadableStream (must not be treated as JSON object!)
    const webPayloadBytes = Buffer.from(JSON.stringify({ enabled: true }), 'utf8')
    let pulled = false
    const webReq = {
      method: 'POST',
      url: `/api/tavern/worldbooks/${wbWithEntries.id}/meta`,
      headers: { 'content-type': 'application/json' },
      body: {
        getReader() {
          return {
            async read() {
              if (!pulled) {
                pulled = true
                return { done: false, value: new Uint8Array(webPayloadBytes) }
              }
              return { done: true, value: undefined }
            },
            releaseLock() {},
          }
        },
      },
    }
    let webStatus = 0
    const webChunks = []
    await host.requestHandler(webReq, {
      writeHead(code) {
        webStatus = code
      },
      end(chunk) {
        if (chunk) webChunks.push(Buffer.from(chunk))
      },
    })
    assert.equal(webStatus, 200)
    assert.equal(JSON.parse(Buffer.concat(webChunks).toString('utf8')).data.enabled, true)

    // 7. Preset import supports UTF-8 BOM jsonText, legacy top-level prompt keys, and wrapped prompt map
    const bomPreset = `\uFEFF${JSON.stringify({
      name: 'BOM旧格式预设',
      main_prompt: '保持克制细腻的叙事风格。',
      post_history_instructions: '每轮推进一个具体动作。',
    })}`
    const bomRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/presets/import', {
      jsonText: bomPreset,
      name: 'bom-test',
    })
    assert.equal(bomRes.statusCode, 201)
    assert.equal(bomRes.json.data.name, 'BOM旧格式预设')
    assert.equal(bomRes.json.data.modules.length, 2)

    const mapWrappedRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/presets/import', {
      data: {
        preset: {
          name: 'Map包裹预设',
          prompts: {
            a: { identifier: 'p1', name: '文风', role: 'system', enabled: true, content: '电影镜头感描写。' },
          },
          prompt_order: [{ character_id: 100001, order: [{ identifier: 'missing_id', enabled: true }] }],
        },
      },
    })
    assert.equal(mapWrappedRes.statusCode, 201)
    assert.equal(mapWrappedRes.json.data.modules.length, 1)
    assert.equal(mapWrappedRes.json.data.modules[0].name, '文风')

    host.dispose()
  } finally {
    if (server) server.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.4.0 Local ComfyUI integration: status probe, Qwen-Image 2.1 Turbo generate, same-origin image proxy & gallery CRUD', async () => {
  const home = makeTmpHome()
  let comfyServer
  try {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    let capturedPromptGraph = null
    let lastPromptId = 'pid-test-1'

    comfyServer = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      if (u.pathname === '/system_stats') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            system: { comfyui_version: '0.48.0', pytorch_version: '2.6.0+mock' },
            devices: [{ name: 'Mock GPU Device', type: 'cuda', vram_total: 16 * 1024 ** 3, vram_free: 12 * 1024 ** 3 }],
          }),
        )
        return
      }
      if (u.pathname === '/queue') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }))
        return
      }
      if (u.pathname === '/prompt' && req.method === 'POST') {
        let body = ''
        req.on('data', (c) => (body += c))
        req.on('end', () => {
          const parsed = JSON.parse(body)
          capturedPromptGraph = parsed.prompt
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ prompt_id: lastPromptId }))
        })
        return
      }
      if (u.pathname === `/history/${lastPromptId}`) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            [lastPromptId]: {
              status: { status_str: 'success', completed: true },
              outputs: {
                '13': { images: [{ filename: 'dsh_tavern_00001_.png', subfolder: '', type: 'output' }] },
              },
            },
          }),
        )
        return
      }
      if (u.pathname === '/view') {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(fakePng.length) })
        res.end(fakePng)
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise((resolve) => comfyServer.listen(0, '127.0.0.1', resolve))
    const comfyPort = comfyServer.address().port
    const comfyUrl = `http://127.0.0.1:${comfyPort}`

    const { ctx } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })

    const card = host.libraryStore.createCard({
      name: '艾拉',
      appearancePrompt: '银发高马尾，琥珀色眼眸，深蓝斗篷',
      description: '酒馆冒险者',
    })
    host.sessionStore.saveBinding('sess-comfy', { enabled: true, cardId: card.id })
    host.libraryStore.updateConfig({
      comfyui: {
        ...host.libraryStore.getConfig().comfyui,
        enabled: true,
        baseUrl: comfyUrl,
        width: 832,
        height: 1216,
      },
    })

    // 1. Status probe
    const stRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/comfyui/status')
    assert.equal(stRes.statusCode, 200)
    assert.equal(stRes.json.data.connected, true)
    assert.equal(stRes.json.data.comfyuiVersion, '0.48.0')
    assert.equal(stRes.json.data.devices[0].name, 'Mock GPU Device')

    // 2. Generate illustration from message with <image> cue + card appearance
    const genRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/generate', {
      sessionId: 'sess-comfy',
      messageText: '<think>思考内容忽略</think>艾拉推开木门。<image>雨夜酒馆门口，提着油灯回望</image>',
      messageSig: 'sig-1234',
      seed: 424242,
    })
    assert.equal(genRes.statusCode, 201)
    assert.equal(genRes.json.data.image.width, 832)
    assert.equal(genRes.json.data.image.height, 1216)
    assert.equal(genRes.json.data.image.seed, 424242)
    assert.equal(genRes.json.data.image.messageSig, 'sig-1234')
    assert.ok(capturedPromptGraph['5'].inputs.prompt.includes('银发高马尾'))
    assert.ok(capturedPromptGraph['5'].inputs.prompt.includes('雨夜酒馆门口'))
    assert.ok(!capturedPromptGraph['5'].inputs.prompt.includes('思考内容忽略'))
    assert.equal(capturedPromptGraph['6'].inputs.width, 832)
    assert.equal(capturedPromptGraph['6'].inputs.height, 1216)
    assert.equal(capturedPromptGraph['7'].inputs.noise_seed, 424242)

    // 3. Same-origin image proxy serves exact PNG bytes
    const imgUrl = genRes.json.data.image.url
    const rawChunks = []
    let imgStatus = 0
    const imgHeaders = {}
    const imgReq = new EventEmitter()
    imgReq.method = 'GET'
    imgReq.url = imgUrl
    imgReq.headers = {}
    await host.requestHandler(imgReq, {
      writeHead(code, hdrs) {
        imgStatus = code
        Object.assign(imgHeaders, hdrs)
      },
      end(chunk) {
        if (chunk) rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      },
    })
    assert.equal(imgStatus, 200)
    assert.equal(imgHeaders['Content-Type'], 'image/png')
    assert.equal(imgHeaders['X-Content-Type-Options'], 'nosniff')
    assert.deepEqual(Buffer.concat(rawChunks), fakePng)

    // Path traversal blocked
    const badImg = await invokeApi(host.requestHandler, 'GET', '/api/tavern/comfyui/images/sess-comfy/..%2Fsecret.png')
    assert.equal(badImg.statusCode, 404)

    // 4. Gallery list & delete
    const listRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-comfy/gallery')
    assert.equal(listRes.statusCode, 200)
    assert.equal(listRes.json.data.images.length, 1)

    const delRes = await invokeApi(
      host.requestHandler,
      'DELETE',
      `/api/tavern/sessions/sess-comfy/gallery/${genRes.json.data.image.id}`,
    )
    assert.equal(delRes.statusCode, 200)
    assert.equal(delRes.json.data.deleted, true)
    assert.equal(delRes.json.data.images.length, 0)

    // 5. Storyboard splitter (4-panel & 9-panel) + composite manga sheet save
    const sb4 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/storyboard', {
      sessionId: 'sess-comfy',
      panelCount: 4,
      text: '<think>跳过</think>第一段：暴雨夜的酒馆门被推开。\n第二段：银发少女抖落斗篷上的雨水。\n第三段：她在吧台前坐下，推过一枚古老金币。\n第四段：烛火映出她琥珀色眼中一闪而过的冷光。',
    })
    assert.equal(sb4.statusCode, 200)
    assert.equal(sb4.json.data.panels.length, 4)
    assert.ok(sb4.json.data.panels[0].prompt.includes('暴雨夜'))
    assert.ok(!sb4.json.data.panels[0].prompt.includes('跳过'))

    const sb9 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/storyboard', {
      sessionId: 'sess-comfy',
      panelCount: 9,
      text: '第一幕雨夜启程。第二幕穿过森林。第三幕遇见旅人。第四幕抵达古城。第五幕推开石门。第六幕火把燃起。第七幕发现密信。第八幕黑影逼近。第九幕拔剑对峙。',
    })
    assert.equal(sb9.statusCode, 200)
    assert.equal(sb9.json.data.panels.length, 9)

    const validPngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(32, 1),
    ])
    const compRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/save-composite', {
      sessionId: 'sess-comfy',
      fileBase64: `data:image/png;base64,${validPngBytes.toString('base64')}`,
      prompt: '四格漫画拼版页',
      width: 1614,
      height: 1614,
      messageSig: 'sig-comic-4',
    })
    assert.equal(compRes.statusCode, 201)
    assert.equal(compRes.json.data.image.width, 1614)
    assert.equal(compRes.json.data.image.messageSig, 'sig-comic-4')

    const badComp = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/save-composite', {
      sessionId: 'sess-comfy',
      fileBase64: Buffer.from('not-a-real-image-at-all-1234567890').toString('base64'),
      prompt: 'bad',
      width: 512,
      height: 512,
    })
    assert.equal(badComp.statusCode, 400)

    const lpRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-comfy/latest-paragraphs')
    assert.equal(lpRes.statusCode, 200)
    assert.ok(Array.isArray(lpRes.json.data.paragraphs))

    host.dispose()
  } finally {
    if (comfyServer) comfyServer.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.4.0 Stream truncation & anomaly diagnostics: captures llm/stream finish/errors, turn/end fallback, stream-status API & zero-intervention', async () => {
  const home = makeTmpHome()
  try {
    let llmListener = null
    const fakeSub = {
      on(event, fn) {
        if (event === 'llm/stream') llmListener = fn
        return () => {}
      },
      llm: {
        async prepareCall(config) {
          return { config, stream: () => (async function* () {})() }
        },
      },
    }

    const mock = makeMockCtx({ llmSub: fakeSub })
    const host = createTavernHost(mock.ctx, { dshHome: home })
    host.libraryStore.updateConfig({ experimentalRequestRewrite: false })

    // Enable Tavern on sess-diag; leave sess-coding disabled (zero-intervention)
    host.sessionStore.saveBinding('sess-diag', { enabled: true })

    // 1. Passthrough llm/stream ending with max-tokens -> captured & exposed via /stream-status and /sessions/:sid
    assert.ok(llmListener, 'llm/stream listener must be mounted')
    const out1 = []
    for await (const c of llmListener(
      {
        sessionId: 'sess-diag',
        provider: 'deepseek',
        model: 'deepseek-chat',
        maxTokens: 2048,
        messages: [{ role: 'user', content: [{ type: 'text', text: '继续写下一章' }] }],
      },
      () =>
        (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '雨夜的酒馆门被缓缓推开，烛火摇曳不止……' }
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
        })(),
    )) {
      out1.push(c)
    }
    assert.equal(out1.length, 3)

    const st1 = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-diag/stream-status')
    assert.equal(st1.statusCode, 200)
    assert.equal(st1.json.data.diagnostic.kind, 'max-tokens')
    assert.equal(st1.json.data.diagnostic.isAbnormal, true)
    assert.equal(st1.json.data.diagnostic.canContinue, true)
    assert.equal(st1.json.data.diagnostic.canRegenerate, true)
    assert.ok(st1.json.data.diagnostic.emittedChars >= 15)

    const detail1 = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-diag')
    assert.equal(detail1.statusCode, 200)
    assert.equal(detail1.json.data.lastStreamDiagnostic.kind, 'max-tokens')

    // 2. Dismiss via DELETE /stream-status
    const del1 = await invokeApi(host.requestHandler, 'DELETE', '/api/tavern/sessions/sess-diag/stream-status')
    assert.equal(del1.statusCode, 200)
    const stCleared = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-diag/stream-status')
    assert.equal(stCleared.json.data.diagnostic, null)

    // 3. Thrown timeout error in llm/stream -> captured AND rethrown untouched
    let caught = null
    try {
      for await (const _c of llmListener(
        { sessionId: 'sess-diag', provider: 'openai', model: 'gpt-4o', messages: [] },
        () =>
          (async function* () {
            throw Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' })
          })(),
      )) {
        // noop
      }
    } catch (err) {
      caught = err
    }
    assert.ok(caught, 'original stream error must be rethrown to DSH')
    const stTimeout = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-diag/stream-status')
    assert.equal(stTimeout.json.data.diagnostic.kind, 'timeout')
    assert.equal(stTimeout.json.data.diagnostic.isAbnormal, true)

    // 4. User abort turn/end clears active abnormal diagnostic
    for (const fn of mock.sessionEventListeners) {
      fn({ id: 'sess-diag' }, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: 'user' } } })
    }
    const stAborted = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-diag/stream-status')
    assert.equal(stAborted.json.data.diagnostic, null)

    // 5. turn/end fallback captures content-filter / upstream error even without llm/stream
    for (const fn of mock.sessionEventListeners) {
      fn(
        { id: 'sess-diag' },
        {
          type: 'turn/end',
          data: { reason: { kind: 'error', error: { code: 'PROHIBITED_CONTENT', message: 'blocked by safety filter' } } },
        },
      )
    }
    const stFilter = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-diag/stream-status')
    assert.equal(stFilter.json.data.diagnostic.kind, 'content-filter')
    assert.equal(stFilter.json.data.diagnostic.canRegenerate, true)

    // 6. Inspector includes diagnostics history
    const insp = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-diag/inspector')
    assert.equal(insp.statusCode, 200)
    assert.ok(Array.isArray(insp.json.data.diagnostics))
    assert.ok(insp.json.data.diagnostics.length >= 3)

    // 7. Zero-intervention: disabled session records nothing
    for await (const _c of llmListener(
      { sessionId: 'sess-coding', provider: 'deepseek', model: 'deepseek-chat', messages: [] },
      () =>
        (async function* () {
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
        })(),
    )) {
      // noop
    }
    const stCoding = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-coding/stream-status')
    assert.equal(stCoding.json.data.diagnostic, null)

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('v3.4.0 Local ComfyUI extended media: Qwen-Image 2.1 Standard 25-step, Turbo Image Edit, Wan 2.2 TI2V-5B I2V/T2V & HTTP Range MP4 proxy', async () => {
  const home = makeTmpHome()
  let comfyServer = null
  try {
    const fakePng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('mock-qwen-png-payload-1234567890'),
    ])
    const fakeMp4 = Buffer.from('00000018ftypmp42mock-wan22-video-bytes-abcdef0123456789')
    const capturedGraphs = []
    let uploadCalls = 0
    let promptSeq = 0

    comfyServer = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      if (u.pathname === '/upload/image' && req.method === 'POST') {
        const chunks = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', () => {
          uploadCalls += 1
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ name: `uploaded_${uploadCalls}.png`, subfolder: '', type: 'input' }))
        })
        return
      }
      if (u.pathname === '/prompt' && req.method === 'POST') {
        let body = ''
        req.on('data', (c) => (body += c))
        req.on('end', () => {
          const parsed = JSON.parse(body)
          promptSeq += 1
          const pid = `pid-ext-${promptSeq}`
          capturedGraphs.push({ pid, graph: parsed.prompt })
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ prompt_id: pid }))
        })
        return
      }
      if (u.pathname.startsWith('/history/')) {
        const pid = u.pathname.slice('/history/'.length)
        const rec = capturedGraphs.find((g) => g.pid === pid)
        const isVideo = Boolean(rec && Object.values(rec.graph).some((n) => n?.class_type === 'SaveVideo'))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            [pid]: {
              status: { status_str: 'success', completed: true },
              outputs: isVideo
                ? {
                    '12': {
                      images: [
                        {
                          filename: 'dsh_tavern_wan22_00001_.mp4',
                          subfolder: 'video',
                          type: 'output',
                          metadata: { width: 512, height: 512, duration: 2.04 },
                        },
                      ],
                    },
                  }
                : {
                    '13': {
                      images: [
                        {
                          filename: 'dsh_tavern_out_00001_.png',
                          subfolder: '',
                          type: 'output',
                          metadata: { width: 768, height: 768 },
                        },
                      ],
                    },
                  },
            },
          }),
        )
        return
      }
      if (u.pathname === '/view') {
        const fn = u.searchParams.get('filename') || ''
        if (fn.endsWith('.mp4')) {
          res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(fakeMp4.length) })
          res.end(fakeMp4)
        } else {
          res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(fakePng.length) })
          res.end(fakePng)
        }
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise((resolve) => comfyServer.listen(0, '127.0.0.1', resolve))
    const comfyUrl = `http://127.0.0.1:${comfyServer.address().port}`

    const { ctx } = makeMockCtx()
    const host = createTavernHost(ctx, { dshHome: home })
    host.sessionStore.saveBinding('sess-media', { enabled: true })
    host.libraryStore.updateConfig({
      comfyui: {
        ...host.libraryStore.getConfig().comfyui,
        enabled: true,
        baseUrl: comfyUrl,
      },
    })

    // 1. Qwen-Image 2.1 Standard (25-step) override via workflowMode
    const stdRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/generate', {
      sessionId: 'sess-media',
      prompt: '全身站姿女冒险者',
      workflowMode: 'qwen-image-2.1-standard',
      width: 832,
      height: 1216,
      seed: 1001,
    })
    assert.equal(stdRes.statusCode, 201)
    assert.equal(stdRes.json.data.image.workflowMode, 'qwen-image-2.1-standard')
    const stdGraph = capturedGraphs[0].graph
    assert.equal(stdGraph['1'].inputs.unet_name, 'qwen_image_2.1_int8_convrot.safetensors')
    assert.equal(stdGraph['7'].class_type, 'KSampler')
    assert.equal(stdGraph['7'].inputs.steps, 25)

    // 2. Qwen-Image 2.1 Turbo Image Edit on saved source image
    const editRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/edit', {
      sessionId: 'sess-media',
      sourceImageId: stdRes.json.data.image.id,
      prompt: '仅修正她的左脚为解剖结构正确的左脚',
      resolution: 768,
      seed: 2002,
    })
    assert.equal(editRes.statusCode, 201)
    assert.equal(uploadCalls, 1)
    assert.equal(editRes.json.data.image.sourceImageId, stdRes.json.data.image.id)
    assert.equal(editRes.json.data.image.workflowMode, 'qwen-image-2.1-edit')
    const editGraph = capturedGraphs[1].graph
    assert.equal(editGraph['6'].class_type, 'LoadImage')
    assert.equal(editGraph['6'].inputs.image, 'uploaded_1.png')
    assert.deepEqual(editGraph['5'].inputs['images.image_1'], ['6', 0])
    assert.equal(editGraph['5'].inputs.resolution, 768)

    // 3. Wan 2.2 TI2V-5B Image-to-Video (I2V)
    const i2vRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/video', {
      sessionId: 'sess-media',
      sourceImageId: editRes.json.data.image.id,
      prompt: '微微眨眼，长发轻柔晃动',
      width: 512,
      height: 512,
      frames: 49,
      steps: 16,
      seed: 3003,
    })
    assert.equal(i2vRes.statusCode, 201)
    assert.equal(uploadCalls, 2)
    assert.equal(i2vRes.json.data.video.mediaKind, 'video')
    assert.equal(i2vRes.json.data.video.workflowMode, 'wan2.2-ti2v-5b')
    assert.equal(i2vRes.json.data.video.sourceImageId, editRes.json.data.image.id)
    const i2vGraph = capturedGraphs[2].graph
    assert.equal(i2vGraph['1'].inputs.unet_name, 'wan2.2_ti2v_5B_fp16.safetensors')
    assert.equal(i2vGraph['1'].inputs.weight_dtype, 'fp8_e4m3fn')
    assert.equal(i2vGraph['5'].inputs.image, 'uploaded_2.png')
    assert.deepEqual(i2vGraph['8'].inputs.start_image, ['5', 0])

    // 4. Wan 2.2 TI2V-5B Text-to-Video (T2V, no LoadImage)
    const t2vRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/comfyui/video', {
      sessionId: 'sess-media',
      prompt: '雨夜奇幻酒馆门廊灯火摇曳',
      frames: 33,
      steps: 12,
    })
    assert.equal(t2vRes.statusCode, 201)
    assert.equal(uploadCalls, 2)
    const t2vGraph = capturedGraphs[3].graph
    assert.equal(t2vGraph['5'], undefined)
    assert.equal(t2vGraph['8'].inputs.start_image, undefined)
    assert.equal(t2vGraph['8'].inputs.length, 33)

    // 5. Same-origin MP4 proxy supports Range requests (206 Partial Content)
    const vidUrl = i2vRes.json.data.video.url
    const rangeChunks = []
    let rangeStatus = 0
    const rangeHeaders = {}
    const rangeReq = new EventEmitter()
    rangeReq.method = 'GET'
    rangeReq.url = vidUrl
    rangeReq.headers = { range: 'bytes=0-15' }
    await host.requestHandler(rangeReq, {
      writeHead(code, hdrs) {
        rangeStatus = code
        Object.assign(rangeHeaders, hdrs)
      },
      end(chunk) {
        if (chunk) rangeChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      },
    })
    assert.equal(rangeStatus, 206)
    assert.equal(rangeHeaders['Content-Type'], 'video/mp4')
    assert.equal(rangeHeaders['Accept-Ranges'], 'bytes')
    assert.equal(rangeHeaders['Content-Range'], `bytes 0-15/${fakeMp4.length}`)
    assert.deepEqual(Buffer.concat(rangeChunks), fakeMp4.subarray(0, 16))

    host.dispose()
  } finally {
    if (comfyServer) comfyServer.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('DSH 0.3.0 compatibility: chat preset non-tavern, section-tracked system nodes, v4 skill-catalog filter, complete-section warning', async () => {
  const home = makeTmpHome()
  try {
    const mock = makeMockCtx({
      presetBySession: {
        'sess-chat-mode': 'chat',
        'sess-chat-prefixed': 'preset-chat',
      },
    })
    const host = createTavernHost(mock.ctx, { dshHome: home })

    // 1. DSH 0.3.0 built-in `chat` / `preset-chat` presets stay isolated (disabled by default)
    const chatRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-chat-mode')
    assert.equal(chatRes.statusCode, 200)
    assert.equal(chatRes.json.data.binding.enabled, false)

    const chatRes2 = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/sess-chat-prefixed')
    assert.equal(chatRes2.statusCode, 200)
    assert.equal(chatRes2.json.data.binding.enabled, false)

    // 2. DSH 0.3.0 incremental section-tracked system/message nodes (>=2) do NOT trigger false startsRequestSeries rebaseline
    const card = host.libraryStore.createCard({
      name: 'Aria',
      description: 'Test character {{lastUserMessage}}',
    })
    const savedBinding = host.sessionStore.saveBinding('sess-030-inc', {
      enabled: true,
      cardId: card.id,
    })
    const afterBindingTime = (savedBinding.updatedAt || Date.now()) + 1000

    const sectionTrackedSession = {
      id: 'sess-030-inc',
      events: [
        {
          type: 'system/message',
          seq: 1,
          time: afterBindingTime,
          data: {
            message: {
              role: 'system',
              source: { kind: 'system-prompt', sections: [{ name: 'tavern:core', state: 'active', contentIndex: 0 }] },
              content: [{ type: 'text', text: 'Initial system prompt' }],
            },
          },
        },
        {
          type: 'system/message',
          seq: 5,
          time: afterBindingTime + 1000,
          data: {
            message: {
              role: 'system',
              source: { kind: 'system-prompt', sections: [{ name: 'tavern:core', state: 'active', contentIndex: 0 }] },
              content: [{ type: 'text', text: 'Incremental section update' }],
            },
          },
        },
      ],
      deriveMessages() {
        return [
          {
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: '真正的玩家发言' }],
          },
          {
            role: 'user',
            source: { kind: 'skill-catalog', form: 'catalog' },
            content: [{ type: 'text', text: '<system-reminder><available_skills>noise</available_skills></system-reminder>' }],
          },
          {
            role: 'user',
            source: { kind: 'agent-instructions' },
            content: [{ type: 'text', text: 'AGENTS.md coding rules' }],
          },
        ]
      },
    }

    // Run pre-step listener chain (first listener checks rebaseline stamp)
    assert.ok(mock.preStepListeners.length >= 1)
    const rebaselineListener = mock.preStepListeners[0]
    const decision = await rebaselineListener(
      { agent: { session: sectionTrackedSession }, messages: [] },
      async () => ({ kind: 'enter', messages: [] }),
    )
    assert.equal(decision.kind, 'enter')
    assert.notEqual(decision.startsRequestSeries, true)

    // 3. v4 skill-catalog & agent-instructions are excluded from live deriveMessages (lastUserMessage stays clean)
    const coreSec = mock.sections.find((s) => s.name === 'tavern:core')
    assert.ok(coreSec)
    const promptText = coreSec.text({ agent: { session: sectionTrackedSession } })
    assert.ok(promptText.includes('真正的玩家发言'))
    assert.ok(!promptText.includes('available_skills'))
    assert.ok(!promptText.includes('AGENTS.md coding rules'))

    // 4. system-prompt/assemble logs clear warning when a complete=true preset section collides with Tavern in standard mode
    host.libraryStore.updateConfig({ experimentalRequestRewrite: false })
    assert.ok(mock.assembleListeners.length >= 1)
    const assembleListener = mock.assembleListeners[0]
    await assembleListener(
      {
        sections: [
          { name: 'deployment:persona-prefix', order: 0, text: '该助手为DeepSeek', complete: true },
          { name: 'tavern:core', order: 100, text: 'Aria prompt' },
        ],
        contexts: [],
      },
      { agent: { session: sectionTrackedSession } },
      async () => ({
        sections: [
          { name: 'deployment:persona-prefix', order: 0, text: '该助手为DeepSeek', complete: true },
          { name: 'tavern:core', order: 100, text: 'Aria prompt' },
        ],
        contexts: [],
      }),
    )
    const logContent = fs.readFileSync(host.paths.pluginLogFile, 'utf8')
    assert.ok(logContent.includes('complete=true'))
    assert.ok(logContent.includes('deployment:persona-prefix'))

    // 5. v4 session log reader also skips skill-catalog & agent-instructions user/message events
    const v4Dir = path.join(home, 'sessions', 'proj-v4', 'sess-v4-disk')
    fs.mkdirSync(v4Dir, { recursive: true })
    const v4Lines = [
      JSON.stringify({ type: 'session', version: 4, id: 'sess-v4-disk', agentPreset: 'standard' }),
      JSON.stringify({
        type: 'user/message',
        seq: 1,
        data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '磁盘真实玩家消息' }] },
      }),
      JSON.stringify({
        type: 'user/message',
        seq: 2,
        data: { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '<available_skills>skip-me</available_skills>' }] },
      }),
      JSON.stringify({
        type: 'user/message',
        seq: 3,
        data: { role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'skip-agents-md' }] },
      }),
    ].join('\n')
    fs.writeFileSync(path.join(v4Dir, 'session.v4.jsonl'), v4Lines, 'utf8')
    host.sessionStore.saveBinding('sess-v4-disk', { enabled: true, cardId: card.id })
    const diskPrompt = coreSec.text({ sessionId: 'sess-v4-disk' })
    assert.ok(diskPrompt.includes('磁盘真实玩家消息'))
    assert.ok(!diskPrompt.includes('skip-me'))
    assert.ok(!diskPrompt.includes('skip-agents-md'))

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Tavern Extension Compatibility API v1: Cordis service, /api/tavern/ext/*, ST prompt injections + TTL decay, KV store, Aux LLM & stream middleware', async () => {
  const home = makeTmpHome()
  let auxServer = null
  try {
    auxServer = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: `【导演事件】根据请求(${body.model})生成：窗外忽然飘起细雨。`,
                },
              },
            ],
          }),
        )
      })
    })
    await new Promise((resolve) => auxServer.listen(0, '127.0.0.1', resolve))
    const auxPort = auxServer.address().port

    let providedTavernApi = null
    let llmListener = null
    const fakeLlmSub = {
      on(event, fn) {
        if (event === 'llm/stream') llmListener = fn
        return () => {}
      },
      llm: {
        async prepareCall(config) {
          return {
            config,
            stream: (opts) =>
              (async function* () {
                const injectedTag = opts.__extTag || ''
                yield { type: 'text-delta', index: 0, text: `hello${injectedTag}` }
                yield { type: 'finish', reason: 'stop' }
              })(),
          }
        },
      },
    }

    const mock = makeMockCtx({ llmSub: fakeLlmSub })
    const origInject = mock.ctx.inject
    mock.ctx.inject = (names, cb) => {
      if (Array.isArray(names) && names.includes('systemPrompt')) cb(mock.ctx)
      return origInject(names, cb)
    }
    mock.ctx.reflect = {
      provide(name, value) {
        if (name === 'tavern') providedTavernApi = value
        return () => {
          if (name === 'tavern') providedTavernApi = null
        }
      },
    }

    const host = createTavernHost(mock.ctx, { dshHome: home })
    assert.ok(providedTavernApi, 'Cordis tavern service should be provided')
    assert.equal(providedTavernApi.apiVersion, 1)

    const offExt = providedTavernApi.registerExtension({
      id: 'demo-director',
      name: 'Demo Event Director',
      version: '1.0.0',
    })
    const offProvider = providedTavernApi.registerPromptProvider('demo-provider', () => ({
      key: 'demo-director:dynamic',
      position: 'after-prompt',
      text: '【动态导演指令】保持悬疑气氛。',
    }))
    const offReqMw = providedTavernApi.registerRequestTransformer('demo-req', (request) => ({
      ...request,
      __extTag: '-mw',
    }))
    const offStreamMw = providedTavernApi.registerStreamTransformer('demo-stream', async function* (source) {
      for await (const chunk of source) {
        if (chunk.type === 'text-delta') {
          yield { ...chunk, text: `${chunk.text}!` }
        } else {
          yield chunk
        }
      }
    })

    // 1. Capabilities endpoint reflects registered extensions & middleware counts
    const capsRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/ext/capabilities')
    assert.equal(capsRes.statusCode, 200)
    assert.equal(capsRes.json.data.apiVersion, 1)
    assert.equal(capsRes.json.data.hostExtensions.length, 1)
    assert.equal(capsRes.json.data.middlewareCounts.promptProviders, 1)
    assert.equal(capsRes.json.data.middlewareCounts.requestTransformers, 1)
    assert.equal(capsRes.json.data.middlewareCounts.streamTransformers, 1)

    // 2. Setup worldbook + card + enabled session + disabled coding session
    const wb = host.libraryStore.createWorldbook({
      name: 'Event Lore',
      source: 'global',
      triggerMode: 'keyword',
      entries: [{ name: '银月秘密', keys: ['银月征兆'], content: '银月出现时潮汐逆流。', enabled: true, constant: false, order: 1 }],
    })
    const card = host.libraryStore.createCard({ name: '赛琳', description: '旅馆老板娘' })
    host.sessionStore.saveBinding('sess-ext-on', {
      enabled: true,
      cardId: card.id,
      worldbookIds: [wb.id],
    })
    host.sessionStore.saveBinding('sess-ext-off', { enabled: false })

    // 3. Upsert ST-style one-shot prompt injection (numeric position=1 IN_CHAT, scan=true, ttlTurns=1)
    const upsertRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/sessions/sess-ext-on/prompts', {
      key: 'director:event',
      text: '【偶发事件】天边亮起银月征兆。',
      position: 1,
      depth: 1,
      role: 0,
      scan: true,
      ttlTurns: 1,
    })
    assert.equal(upsertRes.statusCode, 200)
    assert.equal(upsertRes.json.data.injections.length, 1)
    assert.equal(upsertRes.json.data.injections[0].position, 'in-chat')
    assert.equal(upsertRes.json.data.injections[0].ttlTurns, 1)

    // Also add an injection to disabled session — must remain ZERO intervention!
    await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/sessions/sess-ext-off/prompts', {
      key: 'director:ignored',
      text: 'SHOULD NEVER APPEAR',
    })

    const coreSec = mock.sections.find((s) => s.name === 'tavern:core')
    assert.ok(coreSec)
    const promptOn = coreSec.text({ sessionId: 'sess-ext-on' })
    assert.ok(promptOn.includes('【偶发事件】天边亮起银月征兆。'))
    assert.ok(promptOn.includes('【动态导演指令】保持悬疑气氛。'))
    assert.ok(promptOn.includes('银月出现时潮汐逆流。'), 'scan:true injection should trigger keyword worldbook')

    const promptOff = coreSec.text({ sessionId: 'sess-ext-off' })
    assert.equal(promptOff, '', 'disabled session must stay strictly zero-intervention')

    // 4. Turn completion auto-decays ttlTurns=1 injection & emits turn:after
    const turnAfterEvents = []
    const offTurnAfter = providedTavernApi.on('turn:after', (p) => turnAfterEvents.push(p))
    for (const fn of mock.sessionEventListeners) {
      fn({ id: 'sess-ext-on' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    }
    assert.equal(turnAfterEvents.length, 1)
    const afterList = await invokeApi(host.requestHandler, 'GET', '/api/tavern/ext/sessions/sess-ext-on/prompts')
    assert.equal(afterList.json.data.injections.length, 0, 'one-shot ttlTurns=1 injection should auto-clear after turn/end')

    // 5. Session context, variable patch, per-session KV & global settings + path-traversal rejection
    const varPatchRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/sessions/sess-ext-on/variables/patch', {
      patch: { affinity: 42, weather: '雨夜' },
    })
    assert.equal(varPatchRes.statusCode, 200)
    assert.equal(varPatchRes.json.data.state.affinity, 42)

    const setDataRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/sessions/sess-ext-on/data/director', {
      data: { pool: ['A', 'B'], cooldown: 2 },
    })
    assert.equal(setDataRes.statusCode, 200)
    const getDataRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/ext/sessions/sess-ext-on/data/director')
    assert.deepEqual(getDataRes.json.data.data, { pool: ['A', 'B'], cooldown: 2 })

    const setGlobalRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/settings/my-reader', {
      data: { fontSize: 18, indent: true },
    })
    assert.equal(setGlobalRes.statusCode, 200)
    const getGlobalRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/ext/settings/my-reader')
    assert.deepEqual(getGlobalRes.json.data.data, { fontSize: 18, indent: true })

    const badNsRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/ext/settings/..%2Fevil')
    assert.equal(badNsRes.statusCode, 400)

    const ctxRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/ext/sessions/sess-ext-on/context')
    assert.equal(ctxRes.statusCode, 200)
    assert.equal(ctxRes.json.data.card.name, '赛琳')
    assert.equal(ctxRes.json.data.variables.affinity, 42)

    // 6. Aux LLM proxy uses configured summaryLlm without exposing API key
    host.libraryStore.updateConfig({
      summaryLlm: {
        mode: 'custom',
        providerId: '',
        baseUrl: `http://127.0.0.1:${auxPort}`,
        apiKey: 'sk-local-test-secret',
        model: 'aux-test-model',
        autoSummary: false,
        autoSummaryInterval: 20,
      },
    })
    const auxRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/aux-llm', {
      userPrompt: '生成一个随机事件',
      maxTokens: 128,
    })
    assert.equal(auxRes.statusCode, 200)
    assert.ok(auxRes.json.data.text.includes('窗外忽然飘起细雨'))
    assert.equal(auxRes.json.data.model, 'aux-test-model')

    // 7. Request & stream transformers execute inside llm/stream for enabled sessions
    assert.ok(llmListener)
    const streamOut = []
    for await (const chunk of llmListener(
      {
        sessionId: 'sess-ext-on',
        provider: 'deepseek',
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: '推开门' }] }],
      },
      () => (async function* () {})(),
    )) {
      streamOut.push(chunk)
    }
    const textOut = streamOut.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.equal(textOut, 'hello-mw!')

    // 8. Worldbook full entries (including disabled) & Row-level Structured Tables CRUD
    const wbDisabledEntryBook = host.libraryStore.createWorldbook({
      name: 'Phone Lore',
      source: 'global',
      triggerMode: 'keyword',
      entries: [
        { name: '公开设定', keys: ['公开'], content: '公开内容', enabled: true, constant: false, order: 1 },
        { name: '隐藏日程', keys: ['隐藏'], content: '2026-12-14 秘密约会', enabled: false, constant: false, order: 2 },
      ],
    })
    const wbEntriesActive = await invokeApi(
      host.requestHandler,
      'GET',
      `/api/tavern/ext/worldbooks/${wbDisabledEntryBook.id}/entries`,
    )
    assert.equal(wbEntriesActive.statusCode, 200)
    assert.equal(wbEntriesActive.json.data.entries.length, 1)

    const wbEntriesAll = await invokeApi(
      host.requestHandler,
      'GET',
      `/api/tavern/ext/worldbooks/${wbDisabledEntryBook.id}/entries?includeDisabled=1`,
    )
    assert.equal(wbEntriesAll.statusCode, 200)
    assert.equal(wbEntriesAll.json.data.entries.length, 2)
    assert.equal(wbEntriesAll.json.data.entries[1].content, '2026-12-14 秘密约会')

    const insRow = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/sessions/sess-ext-on/tables/contacts/rows', {
      title: '联系人表',
      columns: ['name', 'unread'],
      data: { name: '赛琳', unread: 2 },
    })
    assert.equal(insRow.statusCode, 201)
    const rowId = insRow.json.data.row.rowId
    assert.ok(rowId)

    const updRow = await invokeApi(
      host.requestHandler,
      'POST',
      `/api/tavern/ext/sessions/sess-ext-on/tables/contacts/rows/${rowId}`,
      { patch: { unread: 0, note: '已读' } },
    )
    assert.equal(updRow.statusCode, 200)
    assert.equal(updRow.json.data.row.data.name, '赛琳')
    assert.equal(updRow.json.data.row.data.unread, 0)
    assert.equal(updRow.json.data.row.data.note, '已读')

    const listTablesRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/ext/sessions/sess-ext-on/tables')
    assert.equal(listTablesRes.statusCode, 200)
    assert.equal(listTablesRes.json.data.tables.length, 1)
    assert.equal(listTablesRes.json.data.tables[0].rowCount, 1)

    const delRow = await invokeApi(
      host.requestHandler,
      'DELETE',
      `/api/tavern/ext/sessions/sess-ext-on/tables/contacts/rows/${rowId}`,
    )
    assert.equal(delRow.statusCode, 200)
    assert.equal(delRow.json.data.deleted, true)
    assert.equal(delRow.json.data.table.rows.length, 0)

    const delTable = await invokeApi(host.requestHandler, 'DELETE', '/api/tavern/ext/sessions/sess-ext-on/tables/contacts')
    assert.equal(delTable.statusCode, 200)
    assert.equal(delTable.json.data.deleted, true)

    offTurnAfter()
    offStreamMw()
    offReqMw()
    offProvider()
    offExt()
    host.dispose()
    assert.equal(providedTavernApi, null, 'Cordis tavern service should unregister on dispose')
  } finally {
    if (auxServer) auxServer.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

// Minimal pure-Node Store ZIP builder for ST extension ZIP install test
function buildTestZipBuffer(files) {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }

  const localParts = []
  const centralParts = []
  let offset = 0

  for (const { name, content } of files) {
    const nameBuf = Buffer.from(name, 'utf8')
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const crc = crc32(dataBuf)

    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0, 6)
    lh.writeUInt16LE(0, 8) // Store
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(dataBuf.length, 18)
    lh.writeUInt32LE(dataBuf.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    lh.writeUInt16LE(0, 28)
    localParts.push(lh, nameBuf, dataBuf)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0, 8)
    cd.writeUInt16LE(0, 10) // Store
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(dataBuf.length, 20)
    cd.writeUInt32LE(dataBuf.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt16LE(0, 30)
    cd.writeUInt16LE(0, 32)
    cd.writeUInt32LE(offset, 42)
    centralParts.push(cd, nameBuf)

    offset += lh.length + nameBuf.length + dataBuf.length
  }

  const cdBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

test('SillyTavern Third-Party Extension Loader, Virtual ESM Shims, User Scripts & Worldbook Write API', async () => {
  const home = makeTmpHome()
  const localExtDir = path.join(home, 'external-st-ext')
  fs.mkdirSync(localExtDir, { recursive: true })
  fs.writeFileSync(
    path.join(localExtDir, 'manifest.json'),
    JSON.stringify({
      display_name: 'Mock ST Extension',
      author: 'tester',
      version: '1.2.3',
      js: 'index.js',
      css: 'style.css',
      loading_order: 42,
    }),
  )
  const originalJs = [
    "import { eventSource, saveSettingsDebounced } from '../../../../script.js'",
    "import { extension_settings, renderExtensionTemplateAsync } from '../../../extensions.js'",
    "import { loadWorldInfo, saveWorldInfo } from '../../../world-info.js'",
    "import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js'",
    "import { localHelper } from './helper.js'",
    "const tplUrl = '/scripts/extensions/third-party/external-st-ext/settings.html'",
    'export function init() { return [eventSource, extension_settings, loadWorldInfo, SlashCommandParser, localHelper, tplUrl] }',
  ].join('\n')
  fs.writeFileSync(path.join(localExtDir, 'index.js'), originalJs)
  fs.writeFileSync(path.join(localExtDir, 'helper.js'), 'export const localHelper = 1\n')
  fs.writeFileSync(path.join(localExtDir, 'style.css'), '.mock-ext { color: red; }\n')
  fs.writeFileSync(path.join(home, 'secret-outside.txt'), 'DO_NOT_LEAK')

  const mock = makeMockCtx()
  const host = createTavernHost(mock.ctx, { dshHome: home })

  try {
    // 1. Virtual ST ESM shims served at /api/tavern/st-compat/*
    for (const mod of ['script.js', 'extensions.js', 'world-info.js', 'power-user.js', 'utils.js', 'popup.js', 'slash-commands.js', 'unknown-submod.js']) {
      const r = await invokeApi(host.requestHandler, 'GET', `/api/tavern/st-compat/${mod}`)
      assert.equal(r.statusCode, 200, `virtual module ${mod} should return 200`)
      assert.ok(r.rawText.includes('export '), `virtual module ${mod} should export ESM bindings`)
    }

    // 2. User-imported JS-Slash-Runner scripts (single + array + card-embedded)
    const imp1 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/user-scripts/import', {
      type: 'script',
      id: 'demo-helper-script',
      name: '示例酒馆助手脚本',
      enabled: true,
      content: 'console.log(TavernHelper.getScriptName())',
      button: { enabled: true, buttons: [{ name: '刷新状态', visible: true }] },
    })
    assert.equal(imp1.statusCode, 201)
    assert.equal(imp1.json.data.imported.length, 1)

    const imp2 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/user-scripts/import', {
      data: {
        extensions: {
          tavern_helper: {
            scripts: [{ name: '角色卡内嵌脚本', content: 'eventOn("message_received", () => {})' }],
          },
        },
      },
    })
    assert.equal(imp2.statusCode, 201)
    assert.equal(imp2.json.data.scripts.length, 2)

    const toggleScript = await invokeApi(host.requestHandler, 'PATCH', '/api/tavern/ext/user-scripts/demo-helper-script', {
      enabled: false,
    })
    assert.equal(toggleScript.statusCode, 200)
    assert.equal(toggleScript.json.data.script.enabled, false)

    const delScript = await invokeApi(host.requestHandler, 'DELETE', '/api/tavern/ext/user-scripts/demo-helper-script')
    assert.equal(delScript.statusCode, 200)
    assert.equal(delScript.json.data.deleted, true)

    // 3. Git URL security validation (reject flag injection / non-https / untrusted host)
    const badGit1 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/st-extensions/install/git', {
      url: '--upload-pack=calc.exe',
    })
    assert.equal(badGit1.statusCode, 400)
    const badGit2 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/st-extensions/install/git', {
      url: 'http://evil.example.com/foo/bar',
    })
    assert.equal(badGit2.statusCode, 400)

    // 4. Local ST extension mount + in-memory ES module import rewriting (original file untouched!)
    const mountLocal = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/st-extensions/install/local', {
      path: localExtDir,
    })
    assert.equal(mountLocal.statusCode, 201)
    const extId = mountLocal.json.data.extension.id
    assert.equal(mountLocal.json.data.extension.displayName, 'Mock ST Extension')
    assert.equal(mountLocal.json.data.extension.hasJs, true)
    assert.equal(mountLocal.json.data.extension.hasCss, true)

    const jsRes = await invokeApi(host.requestHandler, 'GET', `/api/tavern/ext/st-extensions/${extId}/files/index.js`)
    assert.equal(jsRes.statusCode, 200)
    assert.ok(jsRes.rawText.includes("from '/api/tavern/st-compat/script.js'"), 'script.js import should be rewritten')
    assert.ok(jsRes.rawText.includes("from '/api/tavern/st-compat/extensions.js'"), 'extensions.js import should be rewritten')
    assert.ok(jsRes.rawText.includes("from '/api/tavern/st-compat/world-info.js'"), 'world-info.js import should be rewritten')
    assert.ok(jsRes.rawText.includes("from '/api/tavern/st-compat/slash-commands.js'"), 'slash-commands import should be rewritten')
    assert.ok(jsRes.rawText.includes("from './helper.js'"), 'relative local helper import must stay intact')
    assert.ok(
      jsRes.rawText.includes(`/api/tavern/ext/st-extensions/${extId}/files/settings.html`),
      'hardcoded third-party path should be rewritten',
    )
    // Verify original file on disk was NEVER modified
    assert.equal(fs.readFileSync(path.join(localExtDir, 'index.js'), 'utf8'), originalJs)

    // Verify path traversal is blocked
    const travRes = await invokeApi(host.requestHandler, 'GET', `/api/tavern/ext/st-extensions/${extId}/files/..%2Fsecret-outside.txt`)
    assert.equal(travRes.statusCode, 404)

    // Uninstall local extension must NOT delete the user's external directory
    const uninstLocal = await invokeApi(host.requestHandler, 'DELETE', `/api/tavern/ext/st-extensions/${extId}`)
    assert.equal(uninstLocal.statusCode, 200)
    assert.equal(fs.existsSync(path.join(localExtDir, 'manifest.json')), true, 'local source dir must never be deleted')

    // 5. ZIP upload install (with GitHub-style single top-level wrapper folder stripping)
    const zipBuf = buildTestZipBuffer([
      {
        name: 'MiniPhone-main/manifest.json',
        content: JSON.stringify({ display_name: 'ZIP Mini Extension', js: 'index.js', version: '0.9.0' }),
      },
      {
        name: 'MiniPhone-main/index.js',
        content: "import { eventSource } from '../../../../script.js'\nexport const ok = Boolean(eventSource)\n",
      },
    ])
    const zipRes = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/st-extensions/install/zip', {
      filename: 'MiniPhone-main.zip',
      base64: zipBuf.toString('base64'),
    })
    assert.equal(zipRes.statusCode, 201)
    assert.equal(zipRes.json.data.extension.displayName, 'ZIP Mini Extension')
    const zipExtId = zipRes.json.data.extension.id
    const zipJs = await invokeApi(host.requestHandler, 'GET', `/api/tavern/ext/st-extensions/${zipExtId}/files/index.js`)
    assert.equal(zipJs.statusCode, 200)
    assert.ok(zipJs.rawText.includes('/api/tavern/st-compat/script.js'))

    // 6. Extension Worldbook write API (create book + add/update/delete entries)
    const wbCreate = await invokeApi(host.requestHandler, 'POST', '/api/tavern/ext/worldbooks', {
      name: '扩展自动记忆书',
      entries: [],
    })
    assert.equal(wbCreate.statusCode, 201)
    const wbId = wbCreate.json.data.id

    const wbAdd = await invokeApi(host.requestHandler, 'POST', `/api/tavern/ext/worldbooks/${wbId}/entries`, {
      entries: [{ id: 'e1', name: '事件记录', keys: ['酒馆'], content: '今晚下起暴雨。' }],
    })
    assert.equal(wbAdd.statusCode, 200)
    assert.equal(wbAdd.json.data.entries.length, 1)

    const wbPatch = await invokeApi(host.requestHandler, 'PUT', `/api/tavern/ext/worldbooks/${wbId}/entries/e1`, {
      content: '今晚雨停了。',
    })
    assert.equal(wbPatch.statusCode, 200)
    assert.equal(wbPatch.json.data.entries[0].content, '今晚雨停了。')

    const wbDel = await invokeApi(host.requestHandler, 'DELETE', `/api/tavern/ext/worldbooks/${wbId}/entries/e1`)
    assert.equal(wbDel.statusCode, 200)
    assert.equal(wbDel.json.data.entries.length, 0)

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('Issues #1 & #2 + Card Import Timeout Fix: single-shot multi-frame zstd, zero-disk listSessions/disabled-detail, pre-extracted avatar card import', async () => {
  const home = makeTmpHome()
  try {
    // 1. Create a real multi-frame concatenated zstd log (60 frames) + a disabled huge-log coding session
    const sessDir = path.join(home, 'sessions', 'proj-perf', 'session-multiframe-1')
    fs.mkdirSync(sessDir, { recursive: true })
    const logPath = path.join(sessDir, 'session.v4.jsonl.zstd')

    const frames = []
    if (typeof zlib.zstdCompressSync === 'function') {
      frames.push(zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session/header', header: { id: 'session-multiframe-1', agentPreset: 'tavern' } }) + '\n')))
      for (let i = 0; i < 60; i++) {
        const line = JSON.stringify({
          type: i % 2 === 0 ? 'user/message' : 'assistant/message',
          seq: i + 1,
          data: { content: [{ type: 'text', text: `第 ${i + 1} 轮剧情对话内容` }] },
        }) + '\n'
        frames.push(zlib.zstdCompressSync(Buffer.from(line)))
      }
      fs.writeFileSync(logPath, Buffer.concat(frames))
    } else {
      const lines = [JSON.stringify({ type: 'session/header', header: { id: 'session-multiframe-1', agentPreset: 'tavern' } })]
      for (let i = 0; i < 60; i++) {
        lines.push(JSON.stringify({ type: i % 2 === 0 ? 'user/message' : 'assistant/message', seq: i + 1, data: { content: [{ type: 'text', text: `第 ${i + 1} 轮剧情对话内容` }] } }))
      }
      fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl'), lines.join('\n') + '\n')
    }

    // Create a >9 MiB disabled coding session log (must be skipped by heuristic 8 MiB cap & disabled detail)
    const hugeDir = path.join(home, 'sessions', 'proj-perf', 'session-huge-coding')
    fs.mkdirSync(hugeDir, { recursive: true })
    const hugeLine = JSON.stringify({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: 'x'.repeat(9 * 1024 * 1024) }] } }) + '\n'
    fs.writeFileSync(path.join(hugeDir, 'session.v4.jsonl'), hugeLine)

    const mock = makeMockCtx()
    mock.ctx.sessionPersistence = {
      async list() {
        return [
          { header: { id: 'session-multiframe-1', title: '多帧酒馆会话', agentPreset: 'tavern', updatedAt: Date.now() } },
          { header: { id: 'session-huge-coding', title: '超大编程会话', agentPreset: 'standard', updatedAt: Date.now() - 1000 } },
        ]
      },
    }
    const host = createTavernHost(mock.ctx, { dshHome: home })

    // 2. listSessions must complete fast without decompressing on-disk logs
    const t0 = Date.now()
    const listRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions')
    const listElapsed = Date.now() - t0
    assert.equal(listRes.statusCode, 200)
    assert.equal(listRes.json.data.length, 2)
    assert.equal(listRes.json.data[0].tavernEnabled, true)
    assert.equal(listRes.json.data[1].tavernEnabled, false)
    assert.ok(listElapsed < 500, `listSessions should stay fast without disk decompression (took ${listElapsed}ms)`)

    // 3. GET /sessions/:sid on disabled huge coding session must skip reading the 9 MiB log
    const t1 = Date.now()
    const hugeDetail = await invokeApi(host.requestHandler, 'GET', '/api/tavern/sessions/session-huge-coding')
    const detailElapsed = Date.now() - t1
    assert.equal(hugeDetail.statusCode, 200)
    assert.equal(hugeDetail.json.data.binding.enabled, false)
    assert.ok(detailElapsed < 500, `disabled session detail must not block on 9 MiB log (took ${detailElapsed}ms)`)

    // 4. Multi-frame zstd session messages still read accurately via single-shot fast path
    host.sessionStore.saveBinding('session-multiframe-1', { enabled: true })
    const extCtx = await invokeApi(host.requestHandler, 'GET', '/api/tavern/ext/sessions/session-multiframe-1/context?maxMessages=5')
    assert.equal(extCtx.statusCode, 200)
    assert.equal(extCtx.json.data.recentMessages.length, 5)
    assert.ok(extCtx.json.data.recentMessages[4].text.includes('第 60 轮'))

    // 5. Card import with client pre-extracted jsonText + compact avatarDataUrl succeeds immediately
    const cardImport = await invokeApi(host.requestHandler, 'POST', '/api/tavern/cards/import', {
      fileName: 'fast-card.png',
      jsonText: JSON.stringify({
        spec: 'chara_card_v2',
        data: { name: '极速导入角色', description: '测试', first_mes: '你好！' },
      }),
      avatarDataUrl: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
      dryRun: false,
    })
    assert.equal(cardImport.statusCode, 201)
    assert.equal(cardImport.json.data.saved, true)
    assert.equal(cardImport.json.data.card.name, '极速导入角色')
    assert.ok(cardImport.json.data.card.avatar.startsWith('data:image/webp;base64,'))

    // 6. Card import-url validates protocol & blocks SSRF to loopback/private hosts
    const badUrl1 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/cards/import-url', {
      url: 'http://127.0.0.1:8080/card.png',
    })
    assert.equal(badUrl1.statusCode, 400)
    const badUrl2 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/cards/import-url', {
      url: 'http://169.254.169.254/latest/meta-data/',
    })
    assert.equal(badUrl2.statusCode, 400)
    const badUrl3 = await invokeApi(host.requestHandler, 'POST', '/api/tavern/cards/import-url', {
      url: 'file:///etc/passwd',
    })
    assert.equal(badUrl3.statusCode, 400)

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('System proxy parser & HTTP proxy-aware fetcher (unit + mock proxy server)', async () => {
  assert.equal(parseWindowsProxyServer('127.0.0.1:7897'), 'http://127.0.0.1:7897')
  assert.equal(parseWindowsProxyServer('http://127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(
    parseWindowsProxyServer('http=127.0.0.1:7897;https=127.0.0.1:7898;socks=127.0.0.1:7899'),
    'http://127.0.0.1:7898',
  )
  assert.equal(parseWindowsProxyServer('socks=127.0.0.1:7898'), null)
  assert.equal(parseWindowsProxyServer(''), null)

  // Start a local mock HTTP proxy that intercepts http://example.test/card.json
  const proxyServer = http.createServer((req, res) => {
    if (req.url === 'http://example.test/card.json') {
      const payload = JSON.stringify({ spec: 'chara_card_v2', data: { name: '代理测试卡' } })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(payload)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
  const addr = proxyServer.address()
  const proxyUrl = `http://127.0.0.1:${addr.port}`

  try {
    const fetched = await fetchBufferWithSystemProxy('http://example.test/card.json', {
      maxBytes: 1024 * 1024,
      timeoutMs: 5000,
      proxyUrl,
    })
    assert.equal(fetched.status, 200)
    assert.equal(fetched.usedProxy, proxyUrl)
    const parsed = JSON.parse(fetched.buffer.toString('utf8'))
    assert.equal(parsed.data.name, '代理测试卡')

    // Loopback target must still be blocked by SSRF guard
    await assert.rejects(
      fetchBufferWithSystemProxy('http://127.0.0.1:80/secret', {
        maxBytes: 1024 * 1024,
        timeoutMs: 5000,
        proxyUrl,
      }),
      /本机或内网/,
    )
  } finally {
    await new Promise((resolve) => proxyServer.close(resolve))
  }
})

test('v3.6.3 Lite Bootstrap (?lite=1), on-demand detail endpoints & card avatar proxy', async () => {
  const home = makeTmpHome()
  try {
    const mock = makeMockCtx()
    const host = createTavernHost(mock.ctx, { dshHome: home })

    const bigBody = '宏大世界设定正文内容。'.repeat(1200) // ~13 KB
    const bigAvatarBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(70 * 1024, 0x41),
    ])
    const bigAvatarDataUrl = `data:image/png;base64,${bigAvatarBytes.toString('base64')}`

    const card = host.libraryStore.createCard({
      name: '重型测试卡',
      description: '简介'.repeat(200),
      firstMessage: bigBody,
      avatar: bigAvatarDataUrl,
      regexScripts: [
        {
          id: 'rx-1',
          name: '状态栏',
          findRegex: '/<status>/g',
          replaceString: `<div>${bigBody}</div>`,
          placement: [2],
          markdownOnly: true,
        },
      ],
    })

    const wb = host.libraryStore.createWorldbook({
      name: '超大世界书',
      entries: [
        {
          id: 'e1',
          name: '词条1',
          keys: ['关键词A'],
          content: bigBody,
          enabled: true,
          constant: false,
          order: 10,
        },
      ],
    })

    const preset = host.libraryStore.createPreset({
      name: '超大预设',
      modules: [
        {
          id: 'm1',
          name: '核心文风',
          role: 'system',
          enabled: true,
          order: 0,
          content: bigBody,
        },
      ],
      regexScripts: [
        {
          id: 'prx-1',
          name: '预设正则',
          findRegex: '/<p>/g',
          replaceString: bigBody,
          placement: [2],
          markdownOnly: true,
        },
      ],
    })

    // 1. Lite bootstrap strips heavy bodies & proxies >64KB avatar while preserving metadata/counts
    const liteRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/bootstrap?lite=1')
    assert.equal(liteRes.statusCode, 200)
    assert.equal(liteRes.json.data.lite, true)

    const liteCard = liteRes.json.data.cards.find((c) => c.id === card.id)
    assert.equal(liteCard.lite, true)
    assert.equal(liteCard.firstMessage, '')
    assert.equal(liteCard.regexScripts[0].replaceString, '')
    assert.ok(liteCard.avatar.startsWith(`/api/tavern/cards/${encodeURIComponent(card.id)}/avatar?v=`))

    const liteWb = liteRes.json.data.worldbooks.find((w) => w.id === wb.id)
    assert.equal(liteWb.lite, true)
    assert.equal(liteWb.entries[0].content, '')
    assert.equal(liteWb.entries[0].contentLength, bigBody.length)
    assert.equal(liteWb.totalChars, bigBody.length)

    const litePreset = liteRes.json.data.presets.find((p) => p.id === preset.id)
    assert.equal(litePreset.lite, true)
    assert.equal(litePreset.modules[0].content, '')
    assert.equal(litePreset.modules[0].contentLength, bigBody.length)
    assert.equal(litePreset.totalChars, bigBody.length)
    assert.equal(litePreset.regexScripts[0].replaceString, '')

    // 2. On-demand single-item endpoints return full unstripped content
    const fullCardRes = await invokeApi(host.requestHandler, 'GET', `/api/tavern/cards/${card.id}`)
    assert.equal(fullCardRes.statusCode, 200)
    assert.equal(fullCardRes.json.data.firstMessage, bigBody)
    assert.equal(fullCardRes.json.data.regexScripts[0].replaceString, `<div>${bigBody}</div>`)

    const fullWbRes = await invokeApi(host.requestHandler, 'GET', `/api/tavern/worldbooks/${wb.id}`)
    assert.equal(fullWbRes.statusCode, 200)
    assert.equal(fullWbRes.json.data.entries[0].content, bigBody)

    const fullPresetRes = await invokeApi(host.requestHandler, 'GET', `/api/tavern/presets/${preset.id}`)
    assert.equal(fullPresetRes.statusCode, 200)
    assert.equal(fullPresetRes.json.data.modules[0].content, bigBody)
    assert.equal(fullPresetRes.json.data.regexScripts[0].replaceString, bigBody)

    // 3. Card avatar proxy endpoint returns raw image bytes
    const avatarRes = await invokeApi(host.requestHandler, 'GET', `/api/tavern/cards/${card.id}/avatar`)
    assert.equal(avatarRes.statusCode, 200)
    assert.equal(avatarRes.headers['content-type'] ?? avatarRes.headers['Content-Type'], 'image/png')

    // 4. Updating card with lite proxy avatar URL preserves original stored base64 avatar
    const updated = host.libraryStore.updateCard(card.id, {
      name: '重型测试卡改名',
      avatar: liteCard.avatar,
    })
    assert.equal(updated.avatar, bigAvatarDataUrl)

    // 5. Default /bootstrap without ?lite=1 remains 100% backward compatible (full bodies)
    const fullBootRes = await invokeApi(host.requestHandler, 'GET', '/api/tavern/bootstrap')
    assert.equal(fullBootRes.statusCode, 200)
    assert.equal(fullBootRes.json.data.worldbooks.find((w) => w.id === wb.id).entries[0].content, bigBody)

    host.dispose()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
