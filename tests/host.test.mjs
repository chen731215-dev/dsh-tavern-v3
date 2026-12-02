import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import zlib from 'node:zlib'
import { EventEmitter } from 'node:events'
import { createTavernHost, apply } from '../lib/index.js'

function makeTmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tavern-v3-host-'))
}

function makeMockCtx(opts = {}) {
  const sections = []
  const preStepListeners = []
  const sessionEventListeners = []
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
      if (event === 'agent/pre-step') preStepListeners.push(fn)
      if (event === 'session/event') sessionEventListeners.push(fn)
      return () => {
        const list = event === 'agent/pre-step' ? preStepListeners : event === 'session/event' ? sessionEventListeners : null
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
    get(name) {
      return ctx[name]
    },
  }
  return { ctx, sections, preStepListeners, sessionEventListeners, registeredRoutes }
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

    // 1. ZERO agent/pre-step listeners registered (never crashes DSH ReactLoopAgent or mutates session log)
    assert.equal(preStepListeners.length, 0, 'Must NOT mutate agent/pre-step inbox messages')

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
