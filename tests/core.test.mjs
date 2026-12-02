import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { bundleToString } from '../scripts/build.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

async function loadCore() {
  const code = await bundleToString(path.join(rootDir, 'src/core/index.ts'), {
    format: 'es',
    external: (id) => id.startsWith('node:'),
  })
  const url = 'data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64')
  return import(url)
}

const core = await loadCore()

// Helper: build minimal synthetic PNG with custom text chunk
function makePngWithChunk(chunkType, chunkData) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const makeChunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const t = Buffer.from(type, 'latin1')
    const crc = Buffer.alloc(4) // CRC ignored by parser
    return Buffer.concat([len, t, data, crc])
  }
  return Buffer.concat([
    sig,
    makeChunk(chunkType, chunkData),
    makeChunk('IEND', Buffer.alloc(0)),
  ])
}

test('Macro Engine: expands {{persona}} before {{user}}/{{char}} and escapes surviving {{...}}', () => {
  const expanded = core.expandMacros('你好 {{user}}！关于你：{{persona}}；对手是 {{char}}。', {
    user: '林风',
    char: '艾琳',
    persona: '{{user}} 是一名来自北境的旅者，曾见过 {{char}}',
  })
  assert.equal(expanded, '你好 林风！关于你：林风 是一名来自北境的旅者，曾见过 艾琳；对手是 艾琳。')

  const pickStore = new Map()
  const rng = () => 0.99
  const rolled = core.expandMacros('点数 {[roll::2d6+3]} 抽签 {[pick::weather::晴::雨]} 再读 {[pick::weather::晴::雨]}', {
    pickStore,
    rng,
  })
  assert.equal(rolled, '点数 15 抽签 雨 再读 雨')

  const safe = core.sanitizePromptText('保留正文 {{setvar::a::1}} 逃逸 {{unknown_var}} 与 {{user}}')
  assert.ok(!/(?<!\\)\{\{/.test(safe), `Must not contain unescaped {{: ${safe}`)
  assert.ok(!safe.includes('setvar'))
  assert.ok(safe.includes('\\{\\{unknown_var\\}\\}'))
})

test('PNG Card Parser: supports tEXt, zTXt, and iTXt (prefers ccv3 over chara)', () => {
  const sampleCard = {
    spec: 'chara_card_v2',
    data: {
      name: '测试角色',
      description: '描述 {{user}}',
      personality: '冷静',
      scenario: '酒馆',
      first_mes: '开场一',
      alternate_greetings: ['开场二', '开场一'],
      alternates: ['开场三'],
      extensions: {
        regex_scripts: [
          {
            id: 'r1',
            scriptName: '状态栏',
            findRegex: '/<Status>/g',
            replaceString: '<!doctype html><html><body>OK $&</body></html>',
            placement: [2],
            markdownOnly: true,
          },
        ],
        tavern_helper: {
          scripts: [
            { name: 'MVU', enabled: true, content: "import 'https://example.com/MagVarUpdate/bundle.js'" },
          ],
        },
      },
      character_book: {
        name: '内嵌书',
        entries: {
          '0': { key: ['北境'], content: '北境终年积雪', constant: false, enabled: true },
          '1': { comment: '[initvar]', content: 'hp: 100\ngold: 50', disable: true },
        },
      },
    },
  }
  const b64 = Buffer.from(JSON.stringify(sampleCard), 'utf8').toString('base64')

  // 1. tEXt
  const pngText = makePngWithChunk('tEXt', Buffer.concat([Buffer.from('chara\0', 'latin1'), Buffer.from(b64, 'latin1')]))
  const parsedText = core.extractPngCardJson(pngText)
  assert.equal(parsedText.data.name, '测试角色')

  // 2. zTXt
  const compressed = zlib.deflateSync(Buffer.from(b64, 'utf8'))
  const pngZtxt = makePngWithChunk('zTXt', Buffer.concat([Buffer.from('chara\0', 'latin1'), Buffer.from([0]), compressed]))
  const parsedZtxt = core.extractPngCardJson(pngZtxt, (buf) => zlib.inflateSync(buf))
  assert.equal(parsedZtxt.data.name, '测试角色')

  // 3. iTXt uncompressed with ccv3
  const pngItxt = makePngWithChunk(
    'iTXt',
    Buffer.concat([Buffer.from('ccv3\0', 'latin1'), Buffer.from([0, 0, 0, 0]), Buffer.from(b64, 'utf8')]),
  )
  const parsedItxt = core.extractPngCardJson(pngItxt)
  assert.equal(parsedItxt.data.name, '测试角色')

  // Inspection fidelity
  const insp = core.inspectAndParseCard(parsedItxt)
  assert.equal(insp.card.name, '测试角色')
  assert.deepEqual(core.getCardGreetings(insp.card), ['开场一', '开场二', '开场三'])
  assert.equal(insp.card.regexScripts.length, 1)
  assert.equal(insp.card.compatSummary.hasHtmlStatusBar, true)
  assert.equal(insp.card.compatSummary.hasVariables, true)
  assert.deepEqual(insp.card.initvarData, { hp: 100, gold: 50 })
  assert.equal(insp.card.helperScripts[0].framework, 'mvu')
  assert.ok(insp.embeddedWorldbook)
  assert.equal(insp.embeddedWorldbook.entries.length, 2)
})

test('Regex Engine: function-based replace prevents $\' corruption, supports >64KB scripts, whitelists media URLs', () => {
  const bigHtml = '<div>' + 'x'.repeat(80000) + "$' $& end</div>"
  const rules = [
    {
      id: 'big',
      name: '大脚本',
      findRegex: '/<TAG>([\\s\\S]*?)<\\/TAG>/g',
      replaceString: bigHtml + '::$1',
      placement: [2],
      markdownOnly: true,
    },
  ]
  const res = core.applyRegexRules('PREFIX <TAG>INNER</TAG> SUFFIX', rules, { placement: 2, mode: 'display' })
  assert.equal(res.appliedCount, 1)
  // $' must remain literal and NOT duplicate " SUFFIX"!
  assert.ok(res.text.includes("$'"), 'Literal $\' in replacement must not be expanded')
  assert.equal(res.text.split('SUFFIX').length - 1, 1, 'SUFFIX must appear only once')

  assert.equal(core.detectHtmlDialect('<div><video src="https://cdn.example.com/a.mp4" autoplay muted></video></div>'), 'media')
  assert.equal(core.detectHtmlDialect('<!doctype html><html><body>HUD</body></html>'), 'document')

  const safeMedia = core.parseSafeMediaElements(
    '<video src="https://cdn.example.com/v.mp4" autoplay muted controls></video><img src="javascript:alert(1)"><img src="data:text/html,x">',
  )
  assert.equal(safeMedia.length, 1)
  assert.equal(safeMedia[0].tag, 'video')
  assert.equal(safeMedia[0].src, 'https://cdn.example.com/v.mp4')
  assert.equal(safeMedia[0].attrs.autoplay, true)
  assert.equal(safeMedia[0].attrs.muted, true)
})

test('Variable Engine: handles initvar, strict ERA Insert/Edit/Delete + ZW chars, _.set 3-arg/[0], _.add, JSONPatch', () => {
  const base = { player: { hp: 100, items: ['木剑'] }, npc: { favor: 10, temp: 'old' } }
  const msg = [
    '<Variable\u200BInsert>{"player":{"hp":999,"mp":50}}</Variable\u200BInsert>',
    '<VariableEdit>{"player":{"hp":85},"nonexistent":1}</VariableEdit>',
    '<VariableDelete>{"npc":{"temp":{}}}</VariableDelete>',
    "_.set('player.items[0]', '木剑', '铁剑')",
    "_.add('npc.favor', 5)",
    '<UpdateVariable><JSONPatch>[{"op":"delta","path":"/player/mp","value":-10},{"op":"add","path":"/location","value":"王都"}]</JSONPatch></UpdateVariable>',
  ].join('\n')

  const res = core.applyMessageVariables(base, msg)
  assert.equal(res.changed, true)
  // ERA Insert must NOT overwrite existing hp (100), only add mp (50); then Edit updates hp -> 85, JSONPatch mp -> 40
  assert.equal(res.state.player.hp, 85)
  assert.equal(res.state.player.mp, 40)
  assert.equal(res.state.nonexistent, undefined)
  assert.equal(res.state.npc.temp, undefined)
  assert.equal(res.state.npc.favor, 15)
  assert.deepEqual(res.state.player.items, ['铁剑'])
  assert.equal(res.state.location, '王都')
  assert.ok(res.diffs.length >= 5)

  const gen = core.generateUpdateBlock(res.state, { 'player.hp': 95 })
  assert.ok(gen.block.includes('<UpdateVariable>'))
  assert.ok(gen.block.includes('hp: 95'))
})

test('Security (P1-1): Variable Engine blocks prototype pollution via __proto__, constructor, and prototype', () => {
  const pollutedBefore = ({}).polluted
  assert.equal(pollutedBefore, undefined)

  const evilMsg = [
    '<JSONPatch>[{"op":"add","path":"/__proto__/polluted","value":true},{"op":"add","path":"/constructor/prototype/polluted","value":true}]</JSONPatch>',
    "_.set('__proto__.polluted', true)",
    "_.set('constructor.prototype.polluted', true)",
    '<VariableInsert>{"__proto__":{"polluted":true},"safe":1}</VariableInsert>',
    '<VariableEdit>{"toString":"hacked","constructor":{"prototype":{"polluted":true}}}</VariableEdit>',
  ].join('\n')

  const res = core.applyMessageVariables({ ok: 1 }, evilMsg)
  assert.equal(({}).polluted, undefined, 'Object.prototype must NEVER be polluted')
  assert.equal(res.state.safe, 1)
  assert.equal(Object.prototype.hasOwnProperty.call(res.state, 'toString'), false)

  const merged = core.mergeVariableState({ a: 1 }, JSON.parse('{"__proto__":{"polluted":true},"b":2}'))
  assert.equal(({}).polluted, undefined, 'mergeVariableState must NEVER pollute Object.prototype')
  assert.equal(merged.state.b, 2)
})

test('Worldbook & Prompt Builder: skips [initvar], respects keyword/constant, NSFW OFF by default, persona depth splicing', () => {
  const wb = core.importWorldbookJson({
    name: '世界书A',
    entries: [
      { key: ['常驻'], content: '基础法则', constant: true, order: 1 },
      { key: ['圣剑'], content: '圣剑传说', constant: false, order: 2 },
      { key: ['隐藏'], content: '不会触发', constant: false, order: 3 },
      { comment: '[initvar]', content: 'gold: 10', constant: true, order: 0 },
    ],
  })[0]

  const sel = core.selectWorldbookEntries([wb], '主角拔出了圣剑', 'keyword')
  assert.deepEqual(sel.matchedNames, ['常驻', '圣剑'])

  const card = core.inspectAndParseCard({
    name: '艾琳',
    description: '骑士长，看着 {{user}}',
    first_mes: '欢迎 {{user}}',
  }).card

  const persona = {
    id: 'p1',
    name: '阿明',
    description: '{{user}} 是新手冒险者',
    position: 'before',
    depth: 0,
    role: 'system',
    updatedAt: Date.now(),
  }

  const binding = {
    sessionId: 's1',
    enabled: true,
    cardId: card.id,
    writingPresetId: null,
    personaId: persona.id,
    worldbookIds: [wb.id],
    worldbookMode: 'keyword',
    greetingIndex: 0,
    authorNote: '当前在下雨',
    updatedAt: Date.now(),
  }

  const config = {
    defaultCardId: null,
    defaultWritingPresetId: null,
    defaultPersonaId: null,
    defaultWorldbookMode: 'keyword',
    extraPrompt: '',
    antiClicheEnabled: true,
    bannedWords: ['嘴角勾起'],
    restrictCodingTools: true,
    allowWebSearchHint: false,
    injectVariablesToPrompt: true,
    nsfwEnabled: false,
    nsfwPrompt: 'SECRET_NSFW_TEXT',
    enableCardHtmlSandbox: true,
    enableStatusFallback: true,
    enableDisplayRegex: true,
    greetingRotation: 0,
    summaryLlm: { mode: 'dsh', providerId: '', baseUrl: '', apiKey: '', model: '', autoSummary: false, autoSummaryInterval: 20 },
  }

  const assembled = core.buildSystemPrompt({
    card,
    persona,
    worldbooks: [wb],
    writingPreset: null,
    binding,
    config,
    memory: { sessionId: 's1', items: [{ id: 'm1', content: '昨天见过面 <script>alert(1)</script>', source: 'summary', createdAt: 1 }], lastSummarizedFloor: 1, updatedAt: 1 },
    variables: { hp: 85 },
    recentText: '圣剑在发光',
  })

  assert.equal(assembled.nsfwSection, '', 'NSFW must be empty when nsfwEnabled is false')
  assert.ok(assembled.cardSection.indexOf('玩家人设：阿明') < assembled.cardSection.indexOf('# 角色卡：艾琳'))
  assert.ok(assembled.cardSection.includes('圣剑传说'))
  assert.ok(!assembled.cardSection.includes('<script>'))
  assert.ok(!/(?<!\\)\{\{/.test(assembled.cardSection))
  assert.ok(assembled.cardSection.includes('hp: 85'))
  assert.ok(assembled.stats.estimatedTokens > 0)
})

test('Status Fallback & Options Parser: extracts structured status and options without cutting prose', () => {
  const reply = [
    '1. 这是正文里的编号叙述，不应该变成按钮。',
    '<Status_block>\n时间: 夜晚\n地点: 港口\n</Status_block>',
    '<options><option>A. 走进酒馆</option><option>B. 观察码头</option></options>',
  ].join('\n')

  const fb = core.parseStatusFallback(reply)
  assert.ok(fb)
  assert.equal(fb.source, 'yaml')
  assert.equal(fb.fields.length, 2)
  assert.deepEqual(fb.options, ['走进酒馆', '观察码头'])
})
