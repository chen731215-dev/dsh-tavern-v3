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

test('ST Sequential Macros: setvar/addvar/incvar/decvar/getvar, nested braces, trim, roll, lastUserMessage, comments & empty switch suppression', () => {
  const vars = new Map()
  const rng = () => 0.99

  const out = core.expandMacros(
    [
      '{{// 这是多行\nST 注释}}',
      '{{setvar::tone::细腻白描\n含单个花括号 } 不截断}}',
      '{{trim}}',
      '{{setvar::nested::{{getvar::tone}} + {{random::甲::乙}}}}',
      '{{setvar::cnt::10}}{{addvar::cnt::5}}{{incvar::cnt}}',
      '{{addvar::label::前}}{{addvar::label::后}}',
      '结果={{getvar::nested}}|计数={{getvar::cnt}}|拼接={{getvar::label}}|骰子={{roll:2d6+3}}|上句={{lastUserMessage}}|回复={{lastCharMessage}}',
    ].join('\n'),
    {
      vars,
      rng,
      lastUserMessage: '推开木门',
      lastCharMessage: '掌柜抬头',
    },
  )

  assert.ok(!out.includes('ST 注释'))
  assert.ok(out.includes('结果=细腻白描\n含单个花括号 } 不截断 + 乙'))
  assert.ok(out.includes('计数=16'))
  assert.ok(out.includes('拼接=前后'))
  assert.ok(out.includes('骰子=15'))
  assert.ok(out.includes('上句=推开木门'))
  assert.ok(out.includes('回复=掌柜抬头'))

  // WritingPreset switch modules populate vars for later modules & nsfwSection, and empty switch modules emit no heading
  const preset = {
    id: 'wp-st',
    name: '开关预设',
    modules: [
      { id: 'sw1', name: '文风开关', content: '{{setvar::style::冷峻写实}}{{trim}}', enabled: true, role: 'system', order: 0 },
      { id: 'sw2', name: '总装框架', content: '当前文风：{{getvar::style}}；玩家输入：{{lastUserMessage}}', enabled: true, role: 'system', order: 1 },
    ],
    updatedAt: 1,
  }
  const assembled = core.buildSystemPrompt({
    card: null,
    persona: null,
    worldbooks: [],
    writingPreset: preset,
    binding: { sessionId: 's', enabled: true, cardId: null, writingPresetId: 'wp-st', personaId: null, worldbookIds: [], worldbookMode: 'keyword', greetingIndex: 0, authorNote: '', updatedAt: 1 },
    config: {
      defaultCardId: null, defaultWritingPresetId: null, defaultPersonaId: null, defaultWorldbookMode: 'keyword',
      extraPrompt: '', antiClicheEnabled: false, bannedWords: [], restrictCodingTools: false, allowWebSearchHint: false,
      injectVariablesToPrompt: false, nsfwEnabled: true, nsfwPrompt: '沿用{{getvar::style}}', enableCardHtmlSandbox: true,
      enableStatusFallback: true, enableDisplayRegex: true, greetingRotation: 0,
      summaryLlm: { mode: 'dsh', providerId: '', baseUrl: '', apiKey: '', model: '', autoSummary: false, autoSummaryInterval: 20 },
    },
    memory: null,
    variables: null,
    recentText: '',
    lastUserMessage: '你好',
  })

  assert.ok(!assembled.cardSection.includes('## 文风开关'), 'Pure setvar switch module must not emit an empty heading')
  assert.ok(assembled.cardSection.includes('当前文风：冷峻写实；玩家输入：你好'))
  assert.equal(assembled.nsfwSection, '沿用冷峻写实', 'nsfwSection must share writingPreset macroVars')
})

test('ST Preset Converter: supports >200 modules cleanly (up to 1000 cap)', () => {
  const prompts = []
  const order = []
  for (let i = 1; i <= 260; i++) {
    prompts.push({ identifier: `id-${i}`, name: `模块${i}`, content: `规则正文 ${i}`, role: 'system', enabled: true })
    order.push({ identifier: `id-${i}`, enabled: i <= 50 })
  }
  const converted = core.convertStPreset({ name: '大型预设', prompts, prompt_order: [{ character_id: 100001, order }] })
  assert.equal(converted.modules.length, 260, 'Must NOT truncate at legacy 200-module cap')
  assert.equal(converted.modules.filter((m) => m.enabled).length, 50)
})

test('ST Native Prompt Assembly: pure content (no UI labels), explicit slotOrder & implicit char//char wrapping, zero-tool clean', () => {
  // 1. Explicit ST slotOrder preserved by convertStPreset
  const stRaw = {
    name: 'ST-Ordered',
    prompts: [
      { identifier: 'p-pre', name: '（不要关）前置声明', content: 'PRE_FRAMING_BODY', role: 'system', enabled: true },
      { identifier: 'worldInfoBefore', name: 'World Info (before)', marker: true },
      { identifier: 'charDescription', name: 'Char Description', marker: true },
      { identifier: 'worldInfoAfter', name: 'World Info (after)', marker: true },
      { identifier: 'p-post', name: '【别关】末尾要求', content: 'POST_TAIL_BODY', role: 'system', enabled: true },
    ],
    prompt_order: [
      {
        character_id: 100001,
        order: [
          { identifier: 'p-pre', enabled: true },
          { identifier: 'worldInfoBefore', enabled: true },
          { identifier: 'charDescription', enabled: true },
          { identifier: 'worldInfoAfter', enabled: true },
          { identifier: 'p-post', enabled: true },
        ],
      },
    ],
  }
  const preset = core.convertStPreset(stRaw)
  assert.ok(Array.isArray(preset.slotOrder) && preset.slotOrder.includes('@slot:charDescription'))

  const baseCfg = {
    defaultCardId: null, defaultWritingPresetId: null, defaultPersonaId: null, defaultWorldbookMode: 'full',
    extraPrompt: '', antiClicheEnabled: false, bannedWords: [], restrictCodingTools: true, allowWebSearchHint: false,
    injectVariablesToPrompt: false, nsfwEnabled: false, nsfwPrompt: '', enableCardHtmlSandbox: true,
    enableStatusFallback: true, enableDisplayRegex: true, greetingRotation: 0,
    summaryLlm: { mode: 'dsh', providerId: '', baseUrl: '', apiKey: '', model: '', autoSummary: false, autoSummaryInterval: 20 },
  }
  const card = {
    id: 'c1', name: '测试角色', description: 'CARD_BODY_CONTENT', personality: '', scenario: '',
    firstMessage: '', alternateGreetings: [], tags: [], worldbookIds: [], regexScripts: [], updatedAt: 1,
  }
  const wb = {
    id: 'wb1', name: '世界书', enabled: true, entries: [
      { id: 'e1', name: '前置词条', keys: [], secondaryKeys: [], content: 'WB_BEFORE_TEXT', enabled: true, constant: true, selective: false, position: 'before', order: 0 },
      { id: 'e2', name: '后置词条', keys: [], secondaryKeys: [], content: 'WB_AFTER_TEXT', enabled: true, constant: true, selective: false, position: 'after', order: 1 },
    ], updatedAt: 1,
  }
  const binding = { sessionId: 's', enabled: true, cardId: 'c1', writingPresetId: preset.id, personaId: null, worldbookIds: ['wb1'], worldbookMode: 'full', greetingIndex: 0, authorNote: '', updatedAt: 1 }

  const res1 = core.buildSystemPrompt({
    card, persona: null, worldbooks: [wb], writingPreset: preset, binding, config: baseCfg,
    memory: null, variables: null, recentText: '', isZeroToolPreset: true,
  })
  assert.ok(!res1.cardSection.includes('（不要关）'), 'Must NEVER leak UI module names into system prompt')
  assert.ok(!res1.cardSection.includes('【别关】'), 'Must NEVER leak UI module names into system prompt')
  assert.ok(!res1.cardSection.includes('# 写作预设'), 'Must NEVER emit wrapper preset header')
  assert.ok(!res1.cardSection.includes('【扮演模式说明】'), 'Zero-tool Tavern preset must omit redundant coding-tool note')
  assert.ok(res1.cardSection.indexOf('PRE_FRAMING_BODY') < res1.cardSection.indexOf('WB_BEFORE_TEXT'))
  assert.ok(res1.cardSection.indexOf('WB_BEFORE_TEXT') < res1.cardSection.indexOf('CARD_BODY_CONTENT'))
  assert.ok(res1.cardSection.indexOf('CARD_BODY_CONTENT') < res1.cardSection.indexOf('WB_AFTER_TEXT'))
  assert.ok(res1.cardSection.indexOf('WB_AFTER_TEXT') < res1.cardSection.indexOf('POST_TAIL_BODY'))

  // 2. Implicit char // /char wrapper (already-imported presets like Meowssiah without slotOrder)
  const legacyPreset = {
    id: 'wp-meow',
    name: 'MeowLike',
    modules: [
      { id: 'm0', name: '（必看）前置', content: 'INIT_BLOCK', enabled: true, role: 'system', order: 0 },
      { id: 'm1', name: 'char', content: '<char>', enabled: true, role: 'system', order: 1 },
      { id: 'm2', name: '/char', content: '</char>', enabled: true, role: 'system', order: 2 },
      { id: 'm3', name: '末尾规则', content: 'TAIL_RULES', enabled: true, role: 'system', order: 3 },
    ],
    updatedAt: 1,
  }
  const res2 = core.buildSystemPrompt({
    card, persona: null, worldbooks: [wb], writingPreset: legacyPreset, binding, config: baseCfg,
    memory: null, variables: null, recentText: '', isZeroToolPreset: true,
  })
  assert.ok(res2.cardSection.indexOf('INIT_BLOCK') < res2.cardSection.indexOf('<char>'))
  assert.ok(res2.cardSection.indexOf('<char>') < res2.cardSection.indexOf('CARD_BODY_CONTENT'))
  assert.ok(res2.cardSection.indexOf('CARD_BODY_CONTENT') < res2.cardSection.indexOf('</char>'))
  assert.ok(res2.cardSection.indexOf('</char>') < res2.cardSection.indexOf('TAIL_RULES'))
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

test('ST Preset Regex Preservation, Multi-Artifact Extraction, Depth & substituteRegex', () => {
  const stPreset = {
    name: 'TestPreset',
    prompts: [{ identifier: 'style', name: '文风', content: '细腻文风', enabled: true }],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'style', enabled: true }] }],
    extensions: {
      regex_scripts: [
        {
          id: 'p-cot',
          scriptName: '思维链折叠',
          findRegex: '/<think_nya~?>([\\s\\S]*?)<\\/think_nya~?>/g',
          replaceString: '```\n<!DOCTYPE html><html><body><div>$1</div></body></html>```',
          placement: [2],
          markdownOnly: true,
          promptOnly: false,
        },
        {
          id: 'p-opt-hide',
          scriptName: '旧楼层隐藏选项',
          findRegex: '/(<options>[\\s\\S]*?<\\/options>)/g',
          replaceString: '',
          placement: [2],
          markdownOnly: true,
          minDepth: 1,
        },
        {
          id: 'p-sub',
          scriptName: '宏查找替换',
          findRegex: '{{user}}',
          replaceString: '【玩家】',
          placement: [2],
          markdownOnly: true,
          substituteRegex: 2,
        },
      ],
    },
  }
  const wp = core.convertStPreset(stPreset)
  assert.equal(wp.regexScripts?.length, 3)
  assert.equal(wp.regexScripts[0].scope, 'preset')
  assert.equal(wp.regexScripts[1].minDepth, 1)
  assert.equal(wp.regexScripts[2].substituteRegex, 2)

  const sampleMsg = [
    '<think_nya>角色推演</think_nya>',
    '普通剧情：阿明[test] 推开门。',
    '<options><option>推门进入</option></options>',
  ].join('\n')

  // Depth 0: CoT artifact extracted (top), macro-escaped regex matches "阿明[test]", minDepth:1 rule skipped!
  const d0 = core.applyRegexRules(sampleMsg, wp.regexScripts, {
    placement: 2,
    mode: 'display',
    depth: 0,
    macros: { user: '阿明[test]', char: '艾琳' },
  })
  assert.equal(d0.renderedArtifacts.length, 1)
  assert.equal(d0.renderedArtifacts[0].dialect, 'document')
  assert.equal(d0.renderedArtifacts[0].position, 'top')
  assert.ok(d0.renderedArtifacts[0].html.startsWith('<!DOCTYPE html>'))
  assert.ok(d0.text.includes('【玩家】'))
  assert.ok(d0.text.includes('<options>'), 'minDepth:1 rule must not run at depth 0')

  // Depth 2: minDepth:1 rule hides <options>
  const d2 = core.applyRegexRules(sampleMsg, wp.regexScripts, {
    placement: 2,
    mode: 'display',
    depth: 2,
    macros: { user: '阿明[test]', char: '艾琳' },
  })
  assert.ok(d2.hiddenMatches.some((h) => h.ruleId === 'p-opt-hide' && h.matchedText.includes('<options>')))
})

test('Semantic Tag Extractor & Extended Options Parser: handles Meowssiah and card envelopes without cutting code blocks', () => {
  const meowMsg = [
    '<think_nya>\n内部推演1\n\n内部推演2\n</think_nya>',
    '<game>\n这是正文里的 `<think_nya>` 代码示例。\n\n故事继续推进。\n</game>',
    '<options>\n<option>😏 选项一</option>\n<option>😈 选项二</option>\n</options>',
    '<summary>\n- 时间：清晨\n</summary>',
    '<comment>\n作者留言内容\n</comment>',
  ].join('\n')

  const sem = core.extractSemanticTags(meowMsg)
  assert.equal(sem.cotBlocks.length, 1)
  assert.ok(sem.cotBlocks[0].body.includes('内部推演2'))
  assert.equal(sem.detailsBlocks.length, 1)
  assert.equal(sem.detailsBlocks[0].kind, 'summary')
  assert.equal(sem.commentBlocks.length, 1)
  assert.equal(sem.commentBlocks[0].body, '作者留言内容')
  assert.deepEqual(sem.wrapperTags, ['<game>', '</game>'])
  assert.ok(sem.silentDirectiveBlocks.some((s) => s.includes('<options>')))

  const cardMsg = [
    '<content>\n开场正文。\n</content>',
    '<recap><details><summary>小总结</summary>\n地点：客厅\n</details></recap>',
    '<theater><details><summary>🎭 小剧场</summary>\n对话内容\n</details></theater>',
    '<choice>\n1. 正常推进剧情\n2. 支线探索\n</choice>',
    '<UpdateVariable><Analysis>思考</Analysis>_.set("hp", 90)</UpdateVariable>',
    '<tableEdit><!-- insertRow(0, {}) --></tableEdit>',
    '<StatusPlaceHolderImpl/>',
  ].join('\n')

  const sem2 = core.extractSemanticTags(cardMsg)
  assert.equal(sem2.detailsBlocks.length, 2, 'recap + theater without duplicate inner <details>')
  assert.equal(sem2.detailsBlocks[0].title, '小总结')
  assert.equal(sem2.detailsBlocks[1].title, '🎭 小剧场')
  assert.deepEqual(sem2.wrapperTags, ['<content>', '</content>'])
  assert.ok(sem2.silentDirectiveBlocks.some((s) => s.includes('<UpdateVariable>')))
  assert.ok(sem2.silentDirectiveBlocks.some((s) => s.includes('<tableEdit>')))
  assert.ok(sem2.silentDirectiveBlocks.some((s) => s.includes('<StatusPlaceHolderImpl/>')))

  assert.deepEqual(core.extractInteractiveOptions(cardMsg), ['正常推进剧情', '支线探索'])
})

test('extractSemanticTags & extractInteractiveOptions: inline code or bare tag mentions inside CoT never swallow subsequent blocks', () => {
  // Reproduces inline-code tag mentions inside <think_nya> (e.g., `<game>`, `<options>`, `<summary>`, `<comment>`)
  const msgWithInlineCode = [
    '<think_nya>',
    '1. 构思场景。',
    '6. **格式检查**：`<game>` 包裹，`<options>` 行动，`<summary>` 状态卡，`<comment>` 结尾。',
    '准备开始！',
    '</think_nya>',
    '',
    '<game>',
    '第一段剧情正文。',
    '第二段剧情正文，顺便提及 `<game>` 和 `<summary>` 的代码写法。',
    '</game>',
    '',
    '<options>',
    '<option>行动一</option>',
    '<option>行动二</option>',
    '</options>',
    '',
    '<summary>',
    '【时空与在场】：测试时间。测试地点。',
    '</summary>',
    '',
    '<comment>',
    '本轮点评',
    '</comment>',
  ].join('\n')

  const sem1 = core.extractSemanticTags(msgWithInlineCode)
  assert.equal(sem1.cotBlocks.length, 1)
  assert.ok(sem1.cotBlocks[0].body.includes('格式检查'))
  assert.equal(sem1.detailsBlocks.length, 1)
  assert.equal(sem1.detailsBlocks[0].kind, 'summary')
  assert.equal(sem1.detailsBlocks[0].body, '【时空与在场】：测试时间。测试地点。')
  assert.equal(sem1.commentBlocks.length, 1)
  assert.equal(sem1.commentBlocks[0].body, '本轮点评')
  assert.deepEqual(sem1.wrapperTags, ['<game>', '</game>'])
  assert.equal(sem1.silentDirectiveBlocks.length, 1)
  assert.ok(sem1.silentDirectiveBlocks[0].includes('<options>'))
  assert.deepEqual(core.extractInteractiveOptions(msgWithInlineCode), ['行动一', '行动二'])

  // Even WITHOUT backticks inside <think_nya>, blanking claimed CoT spans must stop later stages from crossing
  const msgWithoutBackticksInCot = msgWithInlineCode.replace(
    /<think_nya>[\s\S]*?<\/think_nya>/,
    (m) => m.replace(/`/g, ''),
  )
  const sem2 = core.extractSemanticTags(msgWithoutBackticksInCot)
  assert.equal(sem2.cotBlocks.length, 1)
  assert.equal(sem2.detailsBlocks.length, 1)
  assert.equal(sem2.detailsBlocks[0].body, '【时空与在场】：测试时间。测试地点。')
  assert.equal(sem2.commentBlocks.length, 1)
  assert.equal(sem2.commentBlocks[0].body, '本轮点评')
  assert.deepEqual(sem2.wrapperTags, ['<game>', '</game>'])
  assert.deepEqual(core.extractInteractiveOptions(msgWithoutBackticksInCot), ['行动一', '行动二'])

  // Also test <update>, <status_current_variables>, <VariableThink>, <era_data>, and trailing unclosed <comment>
  const edgeMsg = [
    '<status_current_variables>{ "hp": 100 }</status_current_variables>',
    '<update>_.set("hp", 95)</update>',
    '<VariableThink>推演变量</VariableThink>',
    '<era_data>{"turn":1}</era_data>',
    '<game>正文段落</game>',
    '<comment>\n结尾截断留言',
  ].join('\n')
  const sem3 = core.extractSemanticTags(edgeMsg)
  assert.equal(sem3.silentDirectiveBlocks.length, 4)
  assert.deepEqual(sem3.wrapperTags, ['<game>', '</game>'])
  assert.equal(sem3.commentBlocks.length, 1)
  assert.equal(sem3.commentBlocks[0].body, '结尾截断留言')
})

test('v3.3.1 ST import fidelity: keeps jailbreak / enhanceDefinitions / ----分区---- modules with real text', () => {
  const prompts = [
    { identifier: 'main', name: '主提示', content: '你是叙述者', role: 'system', enabled: true },
    { identifier: 'enhanceDefinitions', name: '（不要关）召唤术', content: '开场设定 730 字正文', role: 'system', enabled: true, marker: false },
    { identifier: 'jailbreak', name: '继续游戏', content: '衔接上一段剧情继续写', role: 'user', enabled: true },
    { identifier: 'div1', name: '----角色控制----', content: '|小猫之神|控制角色语气与行动|用户|', role: 'system', enabled: true },
    { identifier: 'div2', name: '----涩涩内容----', content: '描写要求正文', role: 'system', enabled: true },
    { identifier: 'sep', name: '--------------------', content: '--------------------', role: 'system', enabled: true },
    { identifier: 'empty', name: '空模块', content: '   ', role: 'system', enabled: true },
    { identifier: 'deep', name: '近期提醒', content: '本轮不要总结', role: 'system', enabled: true, injection_depth: 2, injection_position: 0 },
  ]
  const order = prompts.map((p) => ({ identifier: p.identifier, enabled: true }))
  const converted = core.convertStPreset({
    name: '小猫之神',
    temperature: 1.09,
    openai_max_tokens: 4000,
    stop: ['</game>'],
    top_p: 0.98,
    prompts,
    prompt_order: [{ character_id: 100001, order }],
    extensions: { SPreset: { FinalRequestProcessing: { script: 'x'.repeat(900) } }, regex_scripts: [] },
  })

  const names = converted.modules.map((m) => m.name)
  assert.ok(names.includes('（不要关）召唤术'), 'enhanceDefinitions must survive import')
  assert.ok(names.includes('继续游戏'), 'jailbreak must survive import')
  assert.ok(names.includes('----角色控制----'), 'a divider-named module WITH text must survive')
  assert.ok(!names.includes('--------------------'), 'pure decoration entries are still skipped')
  assert.ok(!names.includes('空模块'), 'empty modules are still skipped')

  const jail = converted.modules.find((m) => m.name === '继续游戏')
  assert.equal(jail.role, 'user', 'ST role is preserved')
  const deep = converted.modules.find((m) => m.name === '近期提醒')
  assert.equal(deep.injectionDepth, 2, 'injection_depth survives import')
  assert.deepEqual(converted.sampling, { temperature: 1.09, maxTokens: 4000, stop: ['</game>'], topP: 0.98 })
  assert.deepEqual(converted.unsupportedExtensions, ['SPreset'])
})

test('v3.3.1 worldbook scan window: long assistant prose is clipped and think blocks never trigger lore', () => {
  const filler = '普'.repeat(3000)
  const hidden = '<think_nya>这里提到了灭世魔剑与禁忌仪式</think_nya>'
  const assistantLong = `开头提到圣剑。${hidden}${filler}结尾再次提到圣剑。`
  const hay = core.buildWorldbookHaystack(
    [
      { role: 'assistant', text: assistantLong },
      { role: 'user', text: '我继续前进' },
    ],
    { depth: 2, assistantChars: 400 },
  )
  assert.ok(!hay.includes('灭世魔剑'), 'hidden CoT must never reach keyword matching')
  assert.ok(hay.length < 900, 'assistant contribution must be clipped to the window budget')
  assert.ok(hay.includes('圣剑'), 'head excerpt of the assistant reply is still scanned')

  const userOnly = core.buildWorldbookHaystack(
    [
      { role: 'assistant', text: '圣剑' },
      { role: 'user', text: '我继续前进' },
    ],
    { depth: 2, userOnly: true },
  )
  assert.ok(!userOnly.includes('圣剑'), 'userOnly drops all assistant text')

  // Depth 1 must ignore everything older than the latest message.
  const narrow = core.buildWorldbookHaystack(
    [
      { role: 'user', text: '旧消息：圣剑' },
      { role: 'user', text: '新消息：无关键词' },
    ],
    { depth: 1 },
  )
  assert.ok(!narrow.includes('圣剑'), 'scan depth must exclude older messages')
})

test('v3.3.1 second-turn explosion guard: deep keywords in previous long reply do not re-trigger the lorebook', () => {
  const wb = core.importWorldbookJson({
    name: '大世界书',
    entries: [
      { key: ['圣剑'], content: '圣剑设定正文'.repeat(50), order: 1 },
      { key: ['禁忌仪式'], content: '禁忌仪式设定'.repeat(50), order: 2 },
    ],
  })[0]
  // Keyword sits deep in the MIDDLE of the reply — head/tail excerpts never see it.
  const rawReply = `圣剑${'无'.repeat(1000)}禁忌仪式${'无'.repeat(1000)}`

  // Production path: the reply goes through the bounded haystack first.
  const clipped = core.buildWorldbookHaystack([{ role: 'assistant', text: rawReply }], {
    depth: 1,
    assistantChars: 400,
  })
  const before = core.selectWorldbookEntries([wb], clipped, 'keyword', 48000, { maxEntries: 12 })
  assert.ok(!before.matchedNames.includes('禁忌仪式'), 'default clipping keeps deep-埋 keywords out')

  // Legacy path (full text scanned) still reproduces the explosion this fix removes.
  const legacy = core.selectWorldbookEntries([wb], rawReply, 'keyword', 48000, { maxEntries: 12 })
  assert.deepEqual(legacy.matchedNames, ['圣剑', '禁忌仪式'], 'without clipping the legacy explosion still reproduces')
})

test('v3.3.1 injection_position semantics: depth metadata alone never reorders modules', () => {
  const cfg = {
    defaultCardId: null, defaultWritingPresetId: null, defaultPersonaId: null, defaultWorldbookMode: 'keyword',
    extraPrompt: '', antiClicheEnabled: false, bannedWords: [], restrictCodingTools: false, allowWebSearchHint: false,
    injectVariablesToPrompt: false, nsfwEnabled: false, nsfwPrompt: '', enableCardHtmlSandbox: true,
    enableStatusFallback: true, enableDisplayRegex: true, greetingRotation: 0,
    summaryLlm: { mode: 'dsh', providerId: '', baseUrl: '', apiKey: '', model: '', autoSummary: false, autoSummaryInterval: 20 },
  }
  const preset = {
    id: 'wp-pos', name: '位置语义', updatedAt: 1,
    modules: [
      { id: 'a', name: 'A', content: 'AAA', enabled: true, role: 'system', order: 0, injectionDepth: 4, injectionPosition: 0 },
      { id: 'b', name: 'B', content: 'BBB', enabled: true, role: 'system', order: 1, injectionDepth: 2, injectionPosition: 1 },
      { id: 'c', name: 'C', content: 'CCC', enabled: true, role: 'system', order: 2 },
    ],
  }
  const out = core.buildSystemPrompt({
    card: null, persona: null, worldbooks: [], writingPreset: preset,
    binding: { sessionId: 's', enabled: true, cardId: null, writingPresetId: preset.id, personaId: null, worldbookIds: [], worldbookMode: 'keyword', greetingIndex: 0, authorNote: '', updatedAt: 1 },
    config: cfg, memory: null, variables: null, recentText: '',
  })
  const s = out.cardSection
  const iA = s.indexOf('AAA'), iC = s.indexOf('CCC'), iB = s.indexOf('BBB')
  assert.ok(iA >= 0 && iC > iA, 'position 0 keeps the module in preset order')
  assert.ok(iB > iC, 'injection_position 1 (in-chat) is emitted at the tail')
})

test('v3.3.1 request rewrite: strips hidden CoT + reasoning blocks and applies promptOnly rules by depth', () => {
  const rules = [
    {
      id: 'cot', name: '思维链对AI隐藏', findRegex: '/<think_nya>[\\s\\S]*?<\\/think_nya>/g', replaceString: '',
      placement: [2], promptOnly: true, minDepth: 1, maxDepth: null, enabled: true,
    },
    {
      id: 'user-rx', name: '用户输入清洗', findRegex: '/（我）清除我/g', replaceString: '（我）',
      placement: [1], promptOnly: true, enabled: true,
    },
    {
      id: 'display-only', name: '仅显示', findRegex: '/只显示/g', replacementString: 'X',
      replaceString: 'X', placement: [2], promptOnly: false, enabled: true,
    },
  ]
  const messages = [
    { role: 'system', content: [{ type: 'text', text: '系统提示保持不动 <think_nya>保留</think_nya>' }] },
    { role: 'user', content: [{ type: 'text', text: '（我）清除我 继续' }] },
    { role: 'assistant', content: [
      { type: 'reasoning', text: '本轮思考' },
      { type: 'text', text: '<think_nya>隐藏推演</think_nya>正文第一段 只显示' },
    ] },
    { role: 'user', content: [{ type: 'text', text: '下一句' }] },
  ]

  const out = core.rewriteRequestHistory(messages, { stripCot: true, dropReasoningBlocks: true, rules })
  assert.equal(out.changed, true)
  // system message untouched
  assert.equal(out.messages[0].content[0].text, '系统提示保持不动 <think_nya>保留</think_nya>')
  // placement 1 rule only touches user text
  assert.equal(out.messages[1].content[0].text, '（我） 继续')
  // reasoning block dropped, CoT + promptOnly rule applied on assistant text at depth >= minDepth
  assert.equal(out.messages[2].content.length, 1)
  assert.equal(out.messages[2].content[0].type, 'text')
  assert.ok(!out.messages[2].content[0].text.includes('隐藏推演'))
  assert.ok(out.messages[2].content[0].text.includes('只显示'), 'display-only rules never run in prompt mode')
  assert.equal(out.messages[3].content[0].text, '下一句')
})

test('v3.3.1 request rewrite: no-op keeps the original array identity (cheap pass-through)', () => {
  const messages = [{ role: 'user', content: [{ type: 'text', text: '干净输入' }] }]
  const out = core.rewriteRequestHistory(messages, { stripCot: true, rules: [] })
  assert.equal(out.changed, false)
  assert.equal(out.messages, messages)
})

test('v3.3.1 pseudo reply tool: schema + tool-call chunks collapse into a text block', async () => {
  const schema = core.buildPseudoReplyTool('soliumbra_reply')
  assert.equal(schema.name, 'soliumbra_reply')
  assert.deepEqual(schema.parameters.required, ['text'])
  assert.equal(core.buildPseudoReplyTool('bad name!!').name, 'soliumbra_reply')

  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '「前言」' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '「前言」' } },
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 1, id: 'c1', name: 'soliumbra_reply', argumentsDelta: '{"text":"' },
    { type: 'tool-call-delta', index: 1, id: 'c1', argumentsDelta: '正文内容"}' },
    { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c1', name: 'soliumbra_reply', arguments: '{"text":"正文内容"}' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  async function* source() {
    for (const c of chunks) yield c
  }
  const out = []
  for await (const c of core.convertPseudoToolStream(source(), 'soliumbra_reply')) out.push(c)

  const textBlocks = out.filter((c) => c.type === 'block-end')
  assert.equal(textBlocks.length, 2)
  assert.equal(textBlocks[1].block.type, 'text')
  assert.equal(textBlocks[1].block.text, '正文内容')
  assert.ok(!out.some((c) => c.type === 'tool-call-delta'), 'pseudo tool call must not reach the loop as a tool call')
  assert.equal(out[out.length - 1].type, 'finish')
})

test('v3.3.1 pseudo reply tool: unrelated tool calls pass through unchanged', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: 'x', name: 'bash', argumentsDelta: '{"cmd":"ls"}' },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'x', name: 'bash', arguments: '{"cmd":"ls"}' } },
  ]
  async function* source() {
    for (const c of chunks) yield c
  }
  const out = []
  for await (const c of core.convertPseudoToolStream(source(), 'soliumbra_reply')) out.push(c)
  assert.equal(out.length, 3)
  assert.equal(out[2].block.name, 'bash')
})

test('v3.3.2 CatGodML / SPreset control markup stripping, spresetMeta detection, and <think_nya~> lore exclusion', () => {
  const rawSt = {
    name: 'Meowssiah-Test',
    temperature: 1.09,
    prompts: [
      {
        identifier: 'init',
        name: '初始化',
        content: '{{trim}}<|sep|><|merge|>小猫之神会使用reply工具回复<run_tool_replacement><<<|catgodml|enableMenu>>>',
        role: 'system',
        enabled: true,
      },
      { identifier: 'charDescription', name: 'Char Description', marker: true },
      { identifier: 'chatHistory', name: 'Chat History', marker: true },
      {
        identifier: 'jailbreak',
        name: '继续游戏',
        content: '<<<|catgodml|historyEnd>>>\n|小猫之神|继续吧喵',
        role: 'system',
        enabled: true,
      },
      {
        identifier: 'fmt',
        name: '格式',
        content: '<<<|catgodml|menu:输出格式模块:📏<game>正文包裹>>>\n正文用<game></game>包裹',
        role: 'system',
        enabled: true,
      },
      {
        identifier: 'tail-only-directive',
        name: '【别关】',
        content: '<<<|catgodml|setLastMessage:{{lastUserMessage}}>>>',
        role: 'system',
        enabled: true,
      },
    ],
    prompt_order: [
      {
        character_id: 100001,
        order: [
          { identifier: 'init', enabled: true },
          { identifier: 'charDescription', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'jailbreak', enabled: true },
          { identifier: 'fmt', enabled: true },
          { identifier: 'tail-only-directive', enabled: true },
        ],
      },
    ],
    extensions: {
      SPreset: {
        FinalRequestProcessing: {
          enabled: true,
          script: 'const x = "SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0."; delete request.reasoning_effort; ' + 'a'.repeat(600),
        },
        ToolBindings: {
          t1: { enabled: true, resolvedName: 'soliumbra_reply' },
        },
      },
    },
  }

  const preset = core.convertStPreset(rawSt)
  assert.deepEqual(preset.spresetMeta, {
    hasFinalRequestProcessing: true,
    replyToolName: 'soliumbra_reply',
    suppressNativeReasoning: true,
  })

  const cfg = {
    defaultCardId: null, defaultWritingPresetId: null, defaultPersonaId: null, defaultWorldbookMode: 'keyword',
    extraPrompt: '', antiClicheEnabled: false, bannedWords: [], restrictCodingTools: true, allowWebSearchHint: false,
    injectVariablesToPrompt: false, nsfwEnabled: false, nsfwPrompt: '', enableCardHtmlSandbox: true,
    enableStatusFallback: true, enableDisplayRegex: true, greetingRotation: 0,
    worldbookScanDepth: 2, worldbookScanUserOnly: false, worldbookScanAssistantChars: 400, worldbookMaxEntries: 12,
    presetSamplingEnabled: true, tavernPromptIsolation: true,
    experimentalRequestRewrite: true, requestRewriteStripCot: true, requestRewritePromptOnly: true,
    requestRewriteSplitHistory: true, requestRewriteSuppressReasoning: true, spresetAutoCompat: true, pseudoReplyTool: '',
    summaryLlm: { mode: 'dsh', providerId: '', baseUrl: '', apiKey: '', model: '', autoSummary: false, autoSummaryInterval: 20 },
  }
  const assembled = core.buildSystemPrompt({
    card: { id: 'c1', name: '昔涟', description: '设定', personality: '', scenario: '', firstMessage: '', alternateGreetings: [], tags: [], regexScripts: [], helperScripts: [], initvarData: null, compatSummary: {}, updatedAt: 1 },
    persona: null, worldbooks: [], writingPreset: preset,
    binding: { sessionId: 's', enabled: true, cardId: 'c1', writingPresetId: preset.id, personaId: null, worldbookIds: [], worldbookMode: 'keyword', greetingIndex: 0, authorNote: '', updatedAt: 1 },
    config: cfg, memory: null, variables: null, recentText: '你好', lastUserMessage: '你好',
  })

  assert.ok(!/catgodml|<\|sep\|>|<\|merge\|>|<run_tool_replacement>/i.test(assembled.cardSection), 'All inert SPreset/CatGodML control markers must be stripped from prompt')
  assert.ok(!assembled.cardSection.includes('【扮演模式说明】'), 'Coding tool restraint note must not leak into active SPreset mode')
  assert.ok(assembled.cardSection.includes('正文用<game></game>包裹'))
  assert.equal(assembled.stLayout.isSpresetMeowssiah, true)
  assert.equal(assembled.stLayout.detectedReplyTool, 'soliumbra_reply')
  assert.ok(assembled.stLayout.preHistorySystem.includes('设定'))
  assert.ok(!assembled.stLayout.preHistorySystem.includes('继续吧喵'), 'Post-history jailbreak must not stay in preHistorySystem')
  assert.ok(assembled.stLayout.postHistorySegments.some((s) => s.content.includes('继续吧喵')))

  // Verify `<think_nya~>` and `<<<|catgodml|...>>>` are stripped before worldbook scan
  const cleanedScan = core.stripScanNoise('<think_nya~>禁忌词</think_nya~><!--</think>--><<<|catgodml|menu:a:<tag>>>>保留正文')
  assert.ok(!cleanedScan.includes('禁忌词'))
  assert.ok(!cleanedScan.includes('catgodml'))
  assert.ok(cleanedScan.includes('保留正文'))
})

test('v3.3.2 ST chat-only depth, DSH context stripping, and ST pre/post-history split', () => {
  const rules = [
    {
      id: 'hide-old-cot',
      name: '隐藏旧楼层',
      findRegex: '/<secret>[\\s\\S]*?<\\/secret>/g',
      replaceString: '',
      placement: [2],
      promptOnly: true,
      minDepth: 1,
      maxDepth: null,
      enabled: true,
    },
  ]
  const rawMessages = [
    { role: 'system', content: [{ type: 'text', text: 'OLD_COMBINED_SYSTEM' }] },
    { role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'AGENTS.md' }] },
    { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '<available_skills>' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第一句' }] },
    {
      role: 'assistant',
      source: { kind: 'model', provider: 'gemini', model: 'm', replayState: { response: {}, blocks: [] } },
      content: [{ type: 'text', text: '<secret>内部</secret>第一轮正文' }],
    },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第二句' }] },
    // DSH appends runtime-context AFTER the latest user message; ST depth must ignore it!
    { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'Working directory: /tmp' }] },
  ]

  const cleaned = core.rewriteRequestHistory(rawMessages, { stripCot: true, stripDshContext: true, rules })
  assert.equal(cleaned.droppedContextCount, 3)
  assert.equal(cleaned.messages.length, 4) // system, user1, assistant1, user2
  assert.equal(cleaned.messages[2].content[0].text, '第一轮正文', 'assistant1 at chat-depth 1 must match minDepth: 1')
  assert.equal(cleaned.messages[2].source.replayState, undefined, 'modified assistant must drop stale replayState')

  const layout = {
    preHistorySystem: 'PRE_WORLD_AND_CARD',
    inChatInjections: [{ role: 'system', content: 'IN_CHAT_DEPTH_1', injectionDepth: 1 }],
    postHistorySegments: [{ role: 'system', content: 'POST_JAILBREAK_AND_STYLE' }],
    isSpresetMeowssiah: false,
  }
  const split = core.applyStPromptLayout(cleaned.messages, layout, { provider: 'gemini', model: 'm' })
  assert.equal(split.changed, true)
  assert.equal(split.messages[0].role, 'system')
  assert.equal(split.messages[0].content[0].text, 'PRE_WORLD_AND_CARD')
  // Last message must be POST_JAILBREAK_AND_STYLE (after user2!)
  assert.equal(split.messages[split.messages.length - 1].content[0].text, 'POST_JAILBREAK_AND_STYLE')
  // IN_CHAT_DEPTH_1 sits right before user2
  const user2Idx = split.messages.findIndex((m) => m.content[0].text === '第二句')
  assert.equal(split.messages[user2Idx - 1].content[0].text, 'IN_CHAT_DEPTH_1')
})

test('v3.3.2 SPreset tool-channel builder & Meowssiah multi-field + truncated stream folding', async () => {
  const layout = {
    preHistorySystem: '世界设定与角色卡',
    inChatInjections: [],
    postHistorySegments: [{ role: 'system', content: '文风与格式要求' }],
    isSpresetMeowssiah: true,
    detectedReplyTool: 'soliumbra_reply',
  }
  const turn2Msgs = [
    { role: 'system', content: [{ type: 'text', text: 'old' }] },
    { role: 'user', content: [{ type: 'text', text: '开场输入' }] },
    { role: 'assistant', content: [{ type: 'text', text: '<game>第一轮回复</game>' }] },
    { role: 'user', content: [{ type: 'text', text: '第二轮输入' }] },
  ]
  const sp = core.buildSpresetToolChannelRequest(turn2Msgs, layout, { provider: 'gemini', model: 'pg-gemini-4-neon' })
  assert.equal(sp.messages[0].content[0].text, core.SPRESET_MINIMAL_SYSTEM)
  assert.deepEqual(sp.tools.map((t) => t.name), ['soliumbra_reply', 'context'])
  assert.deepEqual(sp.tools[0].parameters.required, ['think_nya', 'game_content'])
  assert.equal(sp.messages[2].content[0].name, 'context')
  assert.equal(sp.messages[3].role, 'tool')
  assert.ok(sp.messages[3].content[0].text.includes('世界设定与角色卡'))
  assert.ok(sp.messages[3].content[0].text.includes('开场输入'))
  assert.equal(sp.messages[4].content[0].name, 'soliumbra_reply')
  assert.equal(sp.messages[5].role, 'tool')
  assert.ok(sp.messages[5].content[0].text.includes('第二轮输入'))
  assert.equal(sp.messages[6].content[0].name, 'context')
  assert.equal(sp.messages[7].role, 'tool')

  // Multi-field Meowssiah output (does NOT double-wrap existing <game>) + finish reason & replayState normalization
  const multiArgs = JSON.stringify({
    think_nya: '先想想剧情喵~',
    game_content: '<game>\n月色如水。\n</game>\n<options><option>推门</option></options>',
  })
  async function* multiStream() {
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'soliumbra_reply', argumentsDelta: multiArgs }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c1', name: 'soliumbra_reply', arguments: multiArgs } }
    yield {
      type: 'finish',
      reason: { kind: 'tool-calls' },
      replayState: { response: { stopReason: 'toolUse' }, blocks: [{ type: 'tool-call' }] },
    }
  }
  const chunks = []
  for await (const c of core.convertPseudoToolStream(multiStream(), 'soliumbra_reply')) chunks.push(c)
  assert.equal(chunks[0].type, 'block-start')
  assert.equal(chunks[0].block, undefined, 'block-start must not carry stray block field')
  const endChunk = chunks.find((c) => c.type === 'block-end')
  assert.ok(endChunk.block.text.includes('<think_nya>\n先想想剧情喵~\n</think_nya>'))
  assert.ok(endChunk.block.text.includes('<game>\n月色如水。\n</game>'))
  assert.equal((endChunk.block.text.match(/<game>/g) || []).length, 1, 'Must never double-wrap <game>')
  const finishChunk = chunks.find((c) => c.type === 'finish')
  assert.deepEqual(finishChunk.reason, { kind: 'stop' }, 'tool-calls finish must normalize to stop')
  assert.equal(finishChunk.replayState, undefined, 'stale tool-call replayState must be stripped')

  // Truncated max-tokens stream must still recover prose instead of dropping the chapter
  async function* truncatedStream() {
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: 'c2', name: 'soliumbra_reply', argumentsDelta: '{"think_nya":"思考喵","game_content":"长篇正文被截断到这' }
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  }
  const truncOut = []
  for await (const c of core.convertPseudoToolStream(truncatedStream(), 'soliumbra_reply')) truncOut.push(c)
  const recovered = truncOut.find((c) => c.type === 'block-end')
  assert.ok(recovered, 'truncated pseudo-tool call must recover partial text before finish')
  assert.ok(recovered.block.text.includes('长篇正文被截断到这'))
})

test('v3.3.3 regex-engine: preserves explicit /pattern/flags without forcing g (fixes /(.*)/s double-match)', () => {
  const aetherBottomRule = {
    id: 'aether-bottom',
    name: 'aether opus底部正则',
    findRegex: '/(.*)/s',
    replaceString: '$1</additional_settings><additional_settings>',
    placement: [1],
    promptOnly: true,
    enabled: true,
  }
  const applied = core.applyRegexRules('用户输入正文', [aetherBottomRule], {
    placement: 1,
    mode: 'prompt',
    depth: 0,
  })
  assert.equal(
    applied.text,
    '用户输入正文</additional_settings><additional_settings>',
    'Explicit /(.*)/s without g must match ONCE, never appending duplicate suffix',
  )

  // Bare patterns without /.../ delimiters still default to global replacement
  const bareRule = {
    id: 'bare-g',
    name: '裸模式全局替换',
    findRegex: 'foo',
    replaceString: 'bar',
    placement: [2],
    promptOnly: false,
    enabled: true,
  }
  const bareApplied = core.applyRegexRules('foo and foo', [bareRule], {
    placement: 2,
    mode: 'display',
    depth: 0,
  })
  assert.equal(bareApplied.text, 'bar and bar')
})

test('v3.3.3 Kemini Aether SPreset ChatSquash + parse_clewd <regex order=N> + assistant prefill guard', () => {
  const rawKemini = {
    name: 'Kemini Aether-Test',
    temperature: 1,
    openai_max_tokens: 8192,
    prompts: [
      {
        identifier: 'sys-head',
        name: 'System Head',
        content: '你是专业小说家。\n<|no-trans|>\n世界观背景',
        role: 'system',
        enabled: true,
      },
      {
        identifier: 'clewd-rules',
        name: 'Aether Clewd Regex',
        content:
          '<regex order=3>"<additional_settings>\\s*</additional_settings>":""</regex>\n' +
          '<regex order=3>"Human:":"User:"</regex>\n' +
          '<regex order=4>"<深度2>[\\s\\S]*?</深度2>":""</regex>',
        role: 'system',
        enabled: true,
      },
      { identifier: 'chatHistory', name: 'Chat History', marker: true },
      {
        identifier: 'in-chat-d2',
        name: '深度2提示',
        content: '<深度2>内部临时标记</深度2>保持紧张感',
        role: 'system',
        injection_position: 1,
        injection_depth: 2,
        enabled: true,
      },
      {
        identifier: 'post-rule',
        name: '尾部指令',
        content: '<additional_settings>   </additional_settings>请写1200字以上正文',
        role: 'user',
        enabled: true,
      },
      {
        identifier: 'prefill-ast',
        name: '回复预填',
        content: '<think>\n',
        role: 'assistant',
        enabled: true,
      },
    ],
    prompt_order: [
      {
        character_id: 100001,
        order: [
          { identifier: 'sys-head', enabled: true },
          { identifier: 'clewd-rules', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'in-chat-d2', enabled: true },
          { identifier: 'post-rule', enabled: true },
          { identifier: 'prefill-ast', enabled: true },
        ],
      },
    ],
    extensions: {
      SPreset: {
        ChatSquash: {
          enabled: true,
          role: 'user',
          enable_stop_string: true,
          stop_string: '**[END]**',
          user_prefix: 'Human: ',
          user_suffix: '',
          char_prefix: 'Assistant: ',
          char_suffix: '',
          prefix_system: '',
          suffix_system: '',
          enable_squashed_separator: true,
          squashed_separator_string: '<|no-trans|>',
          squashed_post_history: 'Human: 请继续创作',
          parse_clewd: true,
        },
        RegexBinding: {
          regexes: [
            {
              id: 'sp-rx-1',
              scriptName: '底部包裹',
              findRegex: '/(.*)/s',
              replaceString: '$1',
              placement: [1],
              promptOnly: true,
              disabled: false,
            },
          ],
        },
      },
    },
  }

  const preset = core.convertStPreset(rawKemini)
  assert.equal(preset.spresetMeta?.chatSquash?.enabled, true)
  assert.equal(preset.spresetMeta?.chatSquash?.parseClewd, true)
  assert.equal(preset.spresetMeta?.chatSquash?.squashedSeparatorString, '<|no-trans|>')
  assert.equal(preset.regexScripts.length, 1, 'Must import SPreset.RegexBinding.regexes fallback')

  const cfg = {
    defaultCardId: null, defaultWritingPresetId: null, defaultPersonaId: null, defaultWorldbookMode: 'keyword',
    extraPrompt: '', antiClicheEnabled: false, bannedWords: [], restrictCodingTools: true, allowWebSearchHint: false,
    injectVariablesToPrompt: false, nsfwEnabled: false, nsfwPrompt: '', enableCardHtmlSandbox: true,
    enableStatusFallback: true, enableDisplayRegex: true, greetingRotation: 0,
    worldbookScanDepth: 2, worldbookScanUserOnly: false, worldbookScanAssistantChars: 400, worldbookMaxEntries: 12,
    presetSamplingEnabled: true, tavernPromptIsolation: true,
    experimentalRequestRewrite: true, requestRewriteStripCot: true, requestRewritePromptOnly: true,
    requestRewriteSplitHistory: true, requestRewriteSuppressReasoning: true, requestRewriteAllowPrefill: false,
    spresetAutoCompat: true, pseudoReplyTool: '',
    summaryLlm: { mode: 'dsh', providerId: '', baseUrl: '', apiKey: '', model: '', autoSummary: false, autoSummaryInterval: 20 },
  }
  const assembled = core.buildSystemPrompt({
    card: { id: 'c1', name: '艾莉丝', description: '旅途伙伴', personality: '', scenario: '', firstMessage: '', alternateGreetings: [], tags: [], regexScripts: [], helperScripts: [], initvarData: null, compatSummary: {}, updatedAt: 1 },
    persona: null, worldbooks: [], writingPreset: preset,
    binding: { sessionId: 's', enabled: true, cardId: 'c1', writingPresetId: preset.id, personaId: null, worldbookIds: [], worldbookMode: 'keyword', greetingIndex: 0, authorNote: '作者补充：氛围偏温柔', updatedAt: 1 },
    config: cfg, memory: null, variables: null, recentText: '你好', lastUserMessage: '你好',
  })

  assert.ok(!assembled.cardSection.includes('<regex order=3>'), 'Clewd <regex> directives must never leak into prompt text')
  assert.ok(!assembled.cardSection.includes('【扮演模式说明】'), 'RESTRICT_TOOLS_NOTE must be suppressed when requestRewrite + isolation + restrictCodingTools are active')
  assert.equal(assembled.stLayout.clewdRegexRules?.length, 3)
  assert.equal(assembled.stLayout.chatSquash?.enabled, true)

  // Plugin author note must be inserted BEFORE trailing assistant prefill (<think>\n)
  const postSegs = assembled.stLayout.postHistorySegments
  assert.equal(postSegs[postSegs.length - 1].role, 'assistant')
  assert.ok(postSegs[postSegs.length - 1].content.includes('<think>'))
  const noteIdx = postSegs.findIndex((s) => s.content.includes('作者补充：氛围偏温柔'))
  assert.ok(noteIdx >= 0 && noteIdx < postSegs.length - 1, 'Author note must precede trailing assistant prefill')

  const chatMsgs = [
    { role: 'system', content: [{ type: 'text', text: 'raw' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第一回合输入' }] },
    { role: 'assistant', source: { kind: 'model', provider: 'gemini', model: 'm' }, content: [{ type: 'text', text: '第一回合回应' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第二回合输入' }] },
  ]

  // Default: allowAssistantPrefill = false drops trailing synthetic assistant prefill
  const squashedNoPrefill = core.buildChatSquashRequest(chatMsgs, assembled.stLayout, {
    provider: 'gemini',
    model: 'm',
    allowAssistantPrefill: false,
  })
  assert.equal(squashedNoPrefill.changed, true)
  const fullTextNoPrefill = squashedNoPrefill.messages.map((m) => m.content[0].text).join('\n---\n')
  assert.ok(squashedNoPrefill.messages.length >= 2, 'squashed_separator_string <|no-trans|> must split squashed prompt into segments')
  assert.ok(!fullTextNoPrefill.includes('<|no-trans|>'), 'Separator token must be consumed when splitting')
  assert.ok(!fullTextNoPrefill.includes('Human:'), 'Clewd <regex order=3> Human: -> User: must execute')
  assert.ok(fullTextNoPrefill.includes('User: 第一回合输入'))
  assert.ok(fullTextNoPrefill.includes('User: 请继续创作'))
  assert.ok(!fullTextNoPrefill.includes('<additional_settings>'), 'Clewd regex must strip empty <additional_settings>')
  assert.ok(!fullTextNoPrefill.includes('<深度2>'), 'Clewd <regex order=4> must strip <深度2>...</深度2>')
  assert.ok(fullTextNoPrefill.includes('保持紧张感'))
  assert.notEqual(
    squashedNoPrefill.messages[squashedNoPrefill.messages.length - 1].role,
    'assistant',
    'Trailing assistant prefill must be dropped when allowAssistantPrefill is false',
  )

  // Opt-in: allowAssistantPrefill = true keeps trailing assistant prefill
  const squashedWithPrefill = core.buildChatSquashRequest(chatMsgs, assembled.stLayout, {
    provider: 'gemini',
    model: 'm',
    allowAssistantPrefill: true,
  })
  const lastMsg = squashedWithPrefill.messages[squashedWithPrefill.messages.length - 1]
  assert.equal(lastMsg.role, 'assistant')
  assert.ok(lastMsg.content[0].text.includes('<think>'))
})

test('v3.3.3 mainstream ST CJK semantic tags & prefill-opened </think> card extraction', () => {
  const sample = [
    '这里是预填开启的思考推演内容。</think>',
    '<正文>',
    '雨夜的街道泛着霓虹微光。',
    '</正文>',
    '<小剧场>猫猫偷偷吃掉了小鱼干。</小剧场>',
    '<小总结>主角抵达旧城区。</小总结>',
    '<吐槽>这一段写得真有氛围！</吐槽>',
    '<状况>',
    '时间: 深夜 23:40',
    '地点: 旧城区雨巷',
    '好感度: 68',
    '</状况>',
    '<行动选项>',
    '1. 推开酒馆木门',
    '2. 在屋檐下继续观察',
    '</行动选项>',
  ].join('\n')

  const extracted = core.extractSemanticTags(sample)
  assert.equal(extracted.cotBlocks.length, 1, 'Prefill-opened ...思考...</think> must become a CoT card')
  assert.equal(extracted.cotBlocks[0].body, '这里是预填开启的思考推演内容。')
  assert.ok(extracted.wrapperTags.includes('<正文>') && extracted.wrapperTags.includes('</正文>'), 'CJK <正文> wrapper tags must match without ASCII \\b bug')
  assert.ok(extracted.detailsBlocks.some((b) => b.kind === 'theater' && b.body.includes('小鱼干')))
  assert.ok(extracted.detailsBlocks.some((b) => b.kind === 'summary' && b.body.includes('旧城区')))
  assert.ok(extracted.commentBlocks.some((b) => b.body.includes('真有氛围')))
  assert.ok(extracted.silentDirectiveBlocks.some((s) => s.includes('<状况>')))
  assert.ok(extracted.silentDirectiveBlocks.some((s) => s.includes('<行动选项>')))

  const opts = core.extractInteractiveOptions(sample)
  assert.deepEqual(opts, ['推开酒馆木门', '在屋檐下继续观察'])

  const status = core.parseStatusFallback(sample)
  assert.ok(status && status.source === 'yaml')
  assert.equal(status.fields.length, 3)
  assert.equal(status.fields[0].key, '时间')
  assert.deepEqual(status.options, ['推开酒馆木门', '在屋檐下继续观察'])
})

test('v3.3.4 4-backtick HTML fences, rich <details style> HUD classification, multi-role pre-history, 2.1.9-3 wild <think> strip & MoM/YO tags', async () => {
  // 1. 4-backtick HTML fence unwraps cleanly (e.g. 三人逆行 v10.0 对话-渲染 v7.1)
  const fourTick = '````html\n<!DOCTYPE html><html><body><div>ok</div></body></html>\n````'
  assert.equal(core.detectHtmlDialect(fourTick), 'document')
  assert.ok(core.unwrapHtmlFence(fourTick).startsWith('<!DOCTYPE html>'))
  assert.ok(core.extractHtmlDocument(`前缀\n${fourTick}\n后缀`)?.startsWith('<!DOCTYPE html>'))

  // 2. Plain <details> -> 'details', rich inline-styled <details style="..."> -> 'fragment'
  assert.equal(core.detectHtmlDialect('<details><summary>背景剧情</summary>\n纯文本\n</details>'), 'details')
  assert.equal(
    core.detectHtmlDialect('<details style="margin:10px 0;border:1px solid #ccc"><summary style="font-weight:bold">摘要</summary><div style="display:grid">卡片</div></details>'),
    'fragment',
  )

  // 3. Multi-role preHistorySegments (`[system, assistant, system]`, e.g. 三人逆行 v10.0) preserved in applyStPromptLayout
  const layout = {
    preHistorySystem: 'flat fallback',
    preHistorySegments: [
      { role: 'system', content: '致三人写手' },
      { role: 'assistant', content: '我们接住了这封滚烫的信' },
      { role: 'system', content: '活人感与角色设定' },
    ],
    inChatInjections: [],
    postHistorySegments: [{ role: 'system', content: '尾部规则' }],
    isSpresetMeowssiah: false,
  }
  const chat = [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '开始吧' }] }]
  const applied = core.applyStPromptLayout(chat, layout, { provider: 'gemini', model: 'm' })
  assert.equal(applied.messages[0].role, 'system')
  assert.equal(applied.messages[0].content[0].text, '致三人写手')
  assert.equal(applied.messages[1].role, 'assistant')
  assert.equal(applied.messages[1].content[0].text, '我们接住了这封滚烫的信')
  assert.equal(applied.messages[1].source?.kind, 'model')
  // System after assistant safely downgrades to user so DeepSeek/pi-ai never rejects mid-history system
  assert.equal(applied.messages[2].role, 'user')
  assert.equal(applied.messages[2].content[0].text, '活人感与角色设定')

  // 4. Meowssiah 2.1.9-3 OutputPreprocessing: stray wild <think>...</think> stripped from text block + <!--</think>--> trailer
  async function* stream219() {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '<think>野生思考</think>' } }
    yield { type: 'block-start', index: 1, blockType: 'tool-call' }
    const args = JSON.stringify({ think_nya: '软萌思考喵~', game_content: '<game>正片</game>' })
    yield { type: 'tool-call-delta', index: 1, id: 'c1', name: 'soliumbra_reply', argumentsDelta: args }
    yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c1', name: 'soliumbra_reply', arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
  const out219 = []
  for await (const c of core.convertPseudoToolStream(stream219(), 'soliumbra_reply')) out219.push(c)
  const wildEnd = out219.find((c) => c.type === 'block-end' && c.index === 0)
  assert.equal(wildEnd.block.text, '', 'Stray wild <think>...</think> must be stripped cleanly')
  const toolEnd = out219.find((c) => c.type === 'block-end' && c.index === 1)
  assert.ok(toolEnd.block.text.includes('</think_nya><!--</think>-->'))

  // 5. MoM / 三人逆行 semantic tags (<branches>, <meow_FM>, <aftertalk>, <parallel_world>, <os>)
  const s10Text = [
    '<os>内心波动</os>',
    '<time_format>time: 周五☆雨\nscene: 咖啡馆</time_format>',
    '<meow_FM>time: 周五☆雨\nplot: 相遇</meow_FM>',
    '<parallel_world>如果当初没撑伞</parallel_world>',
    '<aftertalk>双子吐槽时间</aftertalk>',
    '<branches>\nA. 递过热咖啡\nB. 保持沉默\n</branches>',
  ].join('\n')
  const sem = core.extractSemanticTags(s10Text)
  assert.equal(sem.cotBlocks.length, 1)
  assert.equal(sem.cotBlocks[0].title, '💭 内心独白')
  assert.equal(sem.detailsBlocks.length, 3)
  assert.equal(sem.commentBlocks.length, 1)
  assert.deepEqual(core.extractInteractiveOptions(s10Text), ['递过热咖啡', '保持沉默'])
})

test('v3.3.5 worldbook constant protection: Turn 2 keyword hits NEVER evict Turn 1 constant entries', () => {
  const wb = {
    id: 'wb-const-guard',
    name: '角色卡世界书',
    enabled: true,
    triggerMode: 'keyword',
    source: 'embedded',
    entries: [
      // 10 constant entries with higher order numbers (50..59)
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `c-${i}`,
        name: `常驻总纲_${i}`,
        keys: [],
        content: `核心设定_${i}`,
        enabled: true,
        constant: true,
        position: 'before',
        order: 50 + i,
      })),
      // 8 keyword entries with LOWER order numbers (1..8) that would previously evict constant entries!
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `k-${i}`,
        name: `三月七_语料_${i}`,
        keys: ['三月七'],
        content: `三月七大段档案_${i}`,
        enabled: true,
        constant: false,
        position: 'before',
        order: 1 + i,
      })),
    ],
    updatedAt: 1,
  }

  const res = core.selectWorldbookEntries([wb], '刚才提到了三月七', 'keyword', 48000, { maxEntries: 12 })
  assert.equal(res.matchedNames.length, 12)
  for (let i = 0; i < 10; i++) {
    assert.ok(
      res.matchedNames.includes(`常驻总纲_${i}`),
      `Constant entry 常驻总纲_${i} MUST NOT be evicted by lower-order keyword hits`,
    )
  }
  // Remaining 2 slots filled by lowest-order keyword entries
  assert.ok(res.matchedNames.includes('三月七_语料_0'))
  assert.ok(res.matchedNames.includes('三月七_语料_1'))
  assert.ok(!res.matchedNames.includes('三月七_语料_2'))
})

test('v3.3.5 zero-eval ST EJS evaluator: resolves getvar(), getwi(), and staged if/else without leaking <%_ ... _%>', () => {
  const wb = {
    id: 'wb-ejs',
    name: '翁法罗斯世界书',
    enabled: true,
    triggerMode: 'keyword',
    source: 'embedded',
    entries: [
      {
        id: 'e-stage',
        name: '昔涟_分阶段人设',
        keys: [],
        content: [
          '<%_ const aff = getvar("stat_data.昔涟.好感度") ?? 0; _%>',
          '<%_ if (aff >= 60) { _%>',
          '<%- getwi(null, "昔涟_亲密阶段") %>',
          '<%_ } else if (aff >= 20) { _%>',
          '当前阶段：熟悉（好感=<%= aff %>）',
          '<%_ } else { _%>',
          '当前阶段：初识',
          '<%_ } _%>',
        ].join('\n'),
        enabled: true,
        constant: true,
        position: 'before',
        order: 10,
      },
      {
        id: 'e-intimate',
        name: '昔涟_亲密阶段',
        keys: ['__never_direct__'],
        content: '已进入亲密信赖阶段（由 getwi 动态拉取）。',
        enabled: true,
        constant: false,
        position: 'before',
        order: 20,
      },
    ],
    updatedAt: 1,
  }

  const outLow = core.evaluateEjsTemplate(wb.entries[0].content, {
    variables: { 昔涟: { 好感度: 35 } },
    worldbooks: [wb],
  })
  assert.ok(!outLow.includes('<%'), 'No raw EJS tags may survive evaluation')
  assert.ok(outLow.includes('当前阶段：熟悉（好感=35）'))
  assert.ok(!outLow.includes('亲密信赖阶段'))
  assert.ok(!outLow.includes('初识'))

  const outHigh = core.evaluateEjsTemplate(wb.entries[0].content, {
    variables: { stat_data: { 昔涟: { 好感度: 85 } } },
    worldbooks: [wb],
  })
  assert.ok(!outHigh.includes('<%'))
  assert.ok(outHigh.includes('已进入亲密信赖阶段（由 getwi 动态拉取）。'))
})

test('v3.3.5 Gemini thoughtSignature replayState on SPreset synthetic tool calls (omitted on native DeepSeek)', () => {
  const layout = {
    preHistorySystem: '世界设定',
    inChatInjections: [],
    postHistorySegments: [{ role: 'system', content: '格式要求' }],
    isSpresetMeowssiah: true,
    detectedReplyTool: 'soliumbra_reply',
  }
  const chat = [{ role: 'user', content: [{ type: 'text', text: '开场输入' }] }]

  // 1. Gemini Turn 1 -> injects pi-ai v2 replayState with skip_thought_signature_validator
  const gemReq = core.buildSpresetToolChannelRequest(chat, layout, {
    provider: 'custom-gemini',
    model: 'pg-gemini-4-neon',
  })
  const synthToolCalls = gemReq.messages.filter((m) => m.role === 'assistant')
  assert.ok(synthToolCalls.length >= 2)
  for (const m of synthToolCalls) {
    assert.equal(m.source.replayState.response.kind, 'pi-ai')
    assert.equal(m.source.replayState.response.version, 2)
    assert.equal(m.source.replayState.response.api, 'google-generative-ai')
    assert.equal(m.source.replayState.blocks[0].thoughtSignature, 'skip_thought_signature_validator')
  }

  // 2. Inherits exact pi-ai `api` (e.g. google-vertex) from prior assistant replayState
  const chatWithVertex = [
    ...chat,
    {
      role: 'assistant',
      source: {
        kind: 'model',
        provider: 'my-vertex',
        model: 'pg-gemini-4-neon',
        replayState: { response: { kind: 'pi-ai', version: 2, api: 'google-vertex', provider: 'my-vertex', model: 'pg-gemini-4-neon', stopReason: 'stop' }, blocks: [{ type: 'text' }] },
      },
      content: [{ type: 'text', text: '<game>第一轮</game>' }],
    },
    { role: 'user', content: [{ type: 'text', text: '第二轮' }] },
  ]
  const vertexReq = core.buildSpresetToolChannelRequest(chatWithVertex, layout, {
    provider: 'my-vertex',
    model: 'pg-gemini-4-neon',
    originalMessages: chatWithVertex,
  })
  assert.equal(vertexReq.messages[2].source.replayState.response.api, 'google-vertex')

  // 3. Native DeepSeek route -> MUST NOT attach pi-ai replayState
  const dsReq = core.buildSpresetToolChannelRequest(chat, layout, {
    provider: 'deepseek-official',
    model: 'deepseek-chat',
  })
  assert.equal(dsReq.messages[2].source.replayState, undefined)
})

test('v3.4.0 inspector pure engine: summarizeRewriteRequest, traceWorldbookSelection & traceRegexRules', () => {
  // 1. Request trace summary
  const trace = core.summarizeRewriteRequest({
    id: 'tr-1',
    sessionId: 's1',
    provider: 'gemini',
    model: 'pg-gemini-4-neon',
    mode: 'spreset-channel(soliumbra_reply)',
    rewriteActive: true,
    suppressedReasoning: true,
    clampedMaxTokens: 8192,
    originalMessageCount: 4,
    droppedContextCount: 1,
    strippedBlocks: 2,
    appliedPromptRuleIds: ['rx-p1'],
    tools: [{ name: 'soliumbra_reply' }, { name: 'context' }],
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'EFFORT LEVEL: 0.' }] },
      {
        role: 'assistant',
        content: [{ type: 'tool-call', id: 'c1', name: 'context', arguments: '{"query":"sync"}' }],
      },
    ],
  })
  assert.equal(trace.finalMessageCount, 2)
  assert.equal(trace.clampedMaxTokens, 8192)
  assert.deepEqual(trace.toolNames, ['soliumbra_reply', 'context'])
  assert.deepEqual(trace.messages[1].toolCalls, ['context'])
  assert.ok(trace.estimatedTokens > 0)

  // 2. Worldbook trace: constant vs keyword vs evicted-max vs missed vs disabled vs EJS
  const book = {
    id: 'wb-1',
    name: '测试世界书',
    enabled: true,
    triggerMode: 'keyword',
    source: 'global',
    updatedAt: 1,
    entries: [
      { id: 'e-const', name: '蓝灯总纲', keys: [], content: '基础世界观', enabled: true, constant: true, order: 1, position: 'before' },
      { id: 'e-ejs', name: '阶段人设', keys: ['城镇'], content: '<%_ if (getvar("lv") >= 2) { _%>高阶<%_ } else { _%>初阶<%_ } _%>', enabled: true, constant: false, order: 2, position: 'after' },
      { id: 'e-evict', name: '被淘汰词条', keys: ['城镇'], content: '会被 maxEntries=2 淘汰', enabled: true, constant: false, order: 3, position: 'after' },
      { id: 'e-miss', name: '未命中词条', keys: ['火山'], content: '不会触发', enabled: true, constant: false, order: 4, position: 'after' },
      { id: 'e-init', name: '[initvar]初始变量', keys: [], content: '{"lv":1}', enabled: true, constant: true, order: 0, position: 'before' },
    ],
  }
  const wbReport = core.traceWorldbookSelection(
    [book],
    '玩家来到了城镇广场',
    'inherit',
    48000,
    { depth: 2, userOnly: true, maxEntries: 2 },
    { variables: { lv: 3 }, worldbooks: [book] },
  )
  assert.equal(wbReport.includedCount, 2)
  const byId = Object.fromEntries(wbReport.items.map((i) => [i.entryId, i]))
  assert.equal(byId['e-const'].status, 'constant')
  assert.equal(byId['e-ejs'].status, 'keyword')
  assert.equal(byId['e-ejs'].hasEjs, true)
  assert.equal(byId['e-ejs'].ejsChanged, true)
  assert.equal(byId['e-ejs'].preview, '高阶')
  assert.equal(byId['e-evict'].status, 'evicted-max')
  assert.equal(byId['e-miss'].status, 'missed')
  assert.equal(byId['e-init'].status, 'skipped-initvar')

  // 3. Regex step-by-step trace
  const rules = [
    { id: 'r-disabled', name: '禁用项', findRegex: '/abc/g', replaceString: 'x', placement: [2], disabled: true, scope: 'global' },
    { id: 'r-prompt', name: '仅请求期', findRegex: '/abc/g', replaceString: 'x', placement: [2], promptOnly: true, scope: 'preset' },
    { id: 'r-hit', name: '美化替换', findRegex: '/\\[HP:(\\d+)\\]/g', replaceString: '生命=$1', placement: [2], markdownOnly: true, scope: 'card' },
  ]
  const rxTrace = core.traceRegexRules('状态 [HP:99]', rules, { placement: 2, mode: 'display', depth: 0 })
  assert.equal(rxTrace.appliedCount, 1)
  assert.equal(rxTrace.finalText, '状态 生命=99')
  assert.equal(rxTrace.steps[0].skippedReason, '已禁用')
  assert.equal(rxTrace.steps[1].skippedReason, '仅请求期 promptOnly')
  assert.equal(rxTrace.steps[2].matched, true)
})

test('v3.4.0 Author Note: pause toggle, before-prompt, post-history, and in-chat depth injection', () => {
  const cfg = {
    defaultCardId: null,
    defaultWritingPresetId: null,
    defaultPersonaId: null,
    defaultWorldbookMode: 'keyword',
    extraPrompt: '',
    antiClicheEnabled: false,
    bannedWords: [],
    restrictCodingTools: false,
    allowWebSearchHint: false,
    injectVariablesToPrompt: false,
    nsfwEnabled: false,
    nsfwPrompt: '',
    enableCardHtmlSandbox: true,
    enableStatusFallback: true,
    enableDisplayRegex: true,
    greetingRotation: 0,
    summaryLlm: { mode: 'dsh', providerId: '', baseUrl: '', apiKey: '', model: '', autoSummary: false, autoSummaryInterval: 10 },
    worldbookScanDepth: 2,
    worldbookScanUserOnly: true,
    worldbookScanAssistantChars: 400,
    worldbookMaxEntries: 12,
    presetSamplingEnabled: true,
    tavernPromptIsolation: true,
    experimentalRequestRewrite: true,
    requestRewriteStripCot: true,
    requestRewritePromptOnly: true,
    requestRewriteSplitHistory: true,
    requestRewriteSuppressReasoning: false,
    spresetAutoCompat: true,
    requestRewriteAllowPrefill: false,
    pseudoReplyTool: '',
  }
  const card = {
    id: 'c1', name: '白凝冰', description: '冰系剑修', personality: '', scenario: '',
    firstMessage: '', alternateGreetings: [], tags: [], regexScripts: [], helperScripts: [],
    initvarData: null, compatSummary: {}, updatedAt: 1,
  }
  const baseBinding = {
    sessionId: 's-an', enabled: true, cardId: 'c1', writingPresetId: null, personaId: null,
    worldbookIds: [], worldbookMode: 'inherit', greetingIndex: 0,
    authorNote: '保持雨夜氛围，突出 {{char}} 的冷静细节', updatedAt: 1,
  }

  // 1. Paused (authorNoteEnabled: false) -> completely omitted even when text is present
  const paused = core.buildSystemPrompt({
    card, persona: null, worldbooks: [], writingPreset: null,
    binding: { ...baseBinding, authorNoteEnabled: false, authorNotePosition: 'in-chat', authorNoteDepth: 2 },
    config: cfg, memory: null, variables: null, recentText: '',
  })
  assert.equal(paused.stats.authorNote, 0)
  assert.ok(!paused.cardSection.includes('雨夜氛围'))
  assert.equal(paused.stLayout.inChatInjections.length, 0)

  // 2. in-chat @D2 with user role -> enters inChatInjections & splices at exact chat depth 2
  const inChat = core.buildSystemPrompt({
    card, persona: null, worldbooks: [], writingPreset: null,
    binding: { ...baseBinding, authorNoteEnabled: true, authorNotePosition: 'in-chat', authorNoteDepth: 2, authorNoteRole: 'user' },
    config: cfg, memory: null, variables: null, recentText: '',
  })
  assert.ok(inChat.stats.authorNote > 0)
  assert.equal(inChat.stLayout.inChatInjections.length, 1)
  assert.equal(inChat.stLayout.inChatInjections[0].injectionDepth, 2)
  assert.equal(inChat.stLayout.inChatInjections[0].role, 'user')
  assert.ok(inChat.stLayout.inChatInjections[0].content.includes('白凝冰'))
  assert.ok(!inChat.stLayout.inChatInjections[0].content.includes('{{char}}'))

  const history = [
    { role: 'system', content: [{ type: 'text', text: 'old' }] },
    { role: 'user', content: [{ type: 'text', text: '回合1' }] },
    { role: 'assistant', content: [{ type: 'text', text: '回复1' }] },
    { role: 'user', content: [{ type: 'text', text: '回合2' }] },
  ]
  const split = core.applyStPromptLayout(history, inChat.stLayout, { provider: 'gemini', model: 'm' })
  // chatHistory length = 3 -> depth 2 inserts at index 1 (between 回合1 and 回复1), plus leading system = index 2
  const injectedIdx = split.messages.findIndex((m) => m.content[0].text.includes('雨夜氛围'))
  const reply1Idx = split.messages.findIndex((m) => m.content[0].text === '回复1')
  assert.equal(injectedIdx, reply1Idx - 1, 'Depth 2 must splice right before the last 2 chat messages')

  // 3. before-prompt -> placed at the start of preHistorySystem
  const before = core.buildSystemPrompt({
    card, persona: null, worldbooks: [], writingPreset: null,
    binding: { ...baseBinding, authorNoteEnabled: true, authorNotePosition: 'before-prompt', authorNoteRole: 'system' },
    config: cfg, memory: null, variables: null, recentText: '',
  })
  assert.ok(before.stLayout.preHistorySystem.startsWith('# 当前场景作者注释'))
})

test('v3.4.0 Worldbook Analyzer: detects duplicate keys, dead entries, broad keys, constant quota & heatmap triggers', () => {
  const book = {
    id: 'wb-an',
    name: '修仙世界书',
    enabled: true,
    triggerMode: 'keyword',
    source: 'global',
    updatedAt: 1,
    entries: [
      { id: 'e1', name: '常驻总纲', keys: [], content: '世界背景总纲', enabled: true, constant: true, order: 1, position: 'before' },
      { id: 'e2', name: '青云宗甲', keys: ['青云', '剑'], content: '青云宗外门设定', enabled: true, constant: false, order: 2, position: 'after' },
      { id: 'e3', name: '青云宗乙', keys: ['青云'], content: '青云宗内门秘闻', enabled: true, constant: false, order: 3, position: 'after' },
      { id: 'e4', name: '忘记填关键词的词条', keys: [], content: '永远触发不了', enabled: true, constant: false, order: 4, position: 'after' },
      { id: 'e5', name: '停用词条', keys: ['青云'], content: '不计入冲突', enabled: false, constant: false, order: 5, position: 'after' },
    ],
  }

  const report = core.analyzeWorldbookHealth(book, { maxEntries: 2, testText: '主角步入青云山门' })
  assert.equal(report.totalEntries, 5)
  assert.equal(report.enabledEntries, 4)
  assert.equal(report.constantEntries, 1)
  assert.equal(report.deadEntries, 1)
  assert.equal(report.conflicts.length, 1)
  assert.equal(report.conflicts[0].keyword, '青云')
  assert.equal(report.conflicts[0].entries.length, 2)
  assert.ok(report.risks.some((r) => r.kind === 'duplicate-key'))
  assert.ok(report.risks.some((r) => r.kind === 'dead-entry'))
  assert.ok(report.risks.some((r) => r.kind === 'broad-key'))

  const byId = Object.fromEntries(report.cells.map((c) => [c.entryId, c]))
  assert.equal(byId.e1.status, 'constant')
  assert.equal(byId.e2.status, 'keyword')
  assert.equal(byId.e2.hasConflict, true)
  assert.equal(byId.e3.status, 'evicted-max', 'maxEntries=2 keeps constant e1 + higher-order e2, evicting e3')
  assert.equal(byId.e4.isDead, true)
  assert.equal(byId.e5.status, 'disabled')
  assert.equal(report.triggeredCount, 2)
  assert.equal(report.evictedCount, 1)
})

test('v3.4.0 Stream Diagnostics: classifies max-tokens, content-filter, timeout, rate-limit, context-overflow, empty-output & user-abort', () => {
  const maxTok = core.classifyStreamOutcome({
    sessionId: 's1',
    source: 'llm-stream',
    finishReason: { kind: 'max-tokens' },
    emittedChars: 2400,
    maxTokens: 4096,
    sawFinishChunk: true,
    durationMs: 6500,
  })
  assert.equal(maxTok.kind, 'max-tokens')
  assert.equal(maxTok.isAbnormal, true)
  assert.equal(maxTok.canContinue, true)
  assert.equal(maxTok.canRegenerate, true)
  assert.ok(maxTok.title.includes('max_tokens'))

  const safety = core.classifyStreamOutcome({
    sessionId: 's1',
    source: 'llm-stream',
    finishReason: { kind: 'content-filter' },
    emittedChars: 120,
    sawFinishChunk: true,
  })
  assert.equal(safety.kind, 'content-filter')
  assert.equal(safety.isAbnormal, true)
  assert.equal(safety.canContinue, false)
  assert.equal(safety.canRegenerate, true)

  const timeoutErr = Object.assign(new Error('Headers timed out with key sk-secret1234567890'), {
    code: 'UND_ERR_HEADERS_TIMEOUT',
  })
  const timed = core.classifyStreamOutcome({
    sessionId: 's1',
    source: 'llm-stream',
    error: timeoutErr,
    emittedChars: 0,
    durationMs: 30000,
  })
  assert.equal(timed.kind, 'timeout')
  assert.equal(timed.isAbnormal, true)
  assert.ok(timed.rawMessage.includes('[REDACTED_KEY]'), 'must redact leaked keys in rawMessage')
  assert.ok(!timed.rawMessage.includes('sk-secret1234567890'))

  const rate = core.classifyStreamOutcome({
    sessionId: 's1',
    source: 'turn-end',
    turnEndReason: { kind: 'error', error: { code: 'RATE_LIMIT', status: 429, message: 'Too many requests' } },
  })
  assert.equal(rate.kind, 'rate-limit')
  assert.equal(rate.isAbnormal, true)

  const ctxOv = core.classifyStreamOutcome({
    sessionId: 's1',
    source: 'turn-end',
    turnEndReason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'prompt is too long' } },
  })
  assert.equal(ctxOv.kind, 'context-overflow')
  assert.equal(ctxOv.isAbnormal, true)

  const empty = core.classifyStreamOutcome({
    sessionId: 's1',
    source: 'llm-stream',
    finishReason: { kind: 'stop' },
    emittedChars: 0,
    emittedToolCalls: 0,
    sawFinishChunk: true,
  })
  assert.equal(empty.kind, 'empty-output')
  assert.equal(empty.isAbnormal, true)
  assert.equal(empty.canRegenerate, true)

  const userStop = core.classifyStreamOutcome({
    sessionId: 's1',
    source: 'turn-end',
    turnEndReason: { kind: 'aborted', reason: 'user' },
    emittedChars: 300,
  })
  assert.equal(userStop.kind, 'user-aborted')
  assert.equal(userStop.isAbnormal, false)

  const ok = core.classifyStreamOutcome({
    sessionId: 's1',
    source: 'llm-stream',
    finishReason: { kind: 'stop' },
    emittedChars: 800,
    sawFinishChunk: true,
  })
  assert.equal(ok.kind, 'ok')
  assert.equal(ok.isAbnormal, false)
})

test('Worldbook >maxEntries constant preservation + cascading ST video/img regex + <source src> media parser', () => {
  // 1. A card worldbook with 20 constant entries + 8 keyword hits under maxEntries=12
  //    must keep ALL 20 constant entries (e.g. ⚙️格式 / ⚙️视频 / ⚙️插图 / ERA规则) AND reserve keyword slots!
  const wb = {
    id: 'wb-large-const',
    name: '大世界多媒体卡',
    enabled: true,
    triggerMode: 'keyword',
    source: 'embedded',
    updatedAt: 1,
    entries: [
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `const-${i}`,
        name: i === 17 ? '⚙️视频' : i === 19 ? 'ERA操作规则' : `常驻_${i}`,
        keys: [],
        content: `常驻规则_${i}`,
        enabled: true,
        constant: true,
        order: 1990 + i,
        position: i >= 13 ? 'after' : 'before',
      })),
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `kw-${i}`,
        name: `角色档案_${i}`,
        keys: ['糖糖'],
        content: `糖糖设定_${i}`,
        enabled: true,
        constant: false,
        order: 100 + i,
        position: 'before',
      })),
    ],
  }
  const sel = core.selectWorldbookEntries([wb], '糖糖在直播间', 'keyword', 48000, { maxEntries: 12 })
  assert.ok(sel.matchedNames.includes('⚙️视频'), 'Constant entry #17 (⚙️视频) must NEVER be truncated by maxEntries=12')
  assert.ok(sel.matchedNames.includes('ERA操作规则'), 'Constant entry #19 (ERA操作规则) must NEVER be truncated')
  assert.equal(sel.matchedNames.filter((n) => n.startsWith('常驻_') || n === '⚙️视频' || n === 'ERA操作规则').length, 20)
  assert.equal(sel.matchedNames.filter((n) => n.startsWith('角色档案_')).length, 6, 'Must reserve 6 keyword slots when constant >= maxEntries')

  // 1b. Huge global full-mode worldbook with low order (0..5) must NEVER crowd out embedded card rules (order 9999)
  const hugeGlobal = {
    id: 'wb-global-huge',
    name: '超大全局全量世界书',
    enabled: true,
    triggerMode: 'full',
    source: 'global',
    updatedAt: 1,
    entries: Array.from({ length: 6 }, (_, i) => ({
      id: `g-${i}`,
      name: `全局大条目_${i}`,
      keys: [],
      content: '全'.repeat(10000),
      enabled: true,
      constant: false,
      order: i,
      position: 'before',
    })),
  }
  const budgetSel = core.selectWorldbookEntries([hugeGlobal, wb], '糖糖在直播间', 'inherit', 35000, { maxEntries: 12 })
  assert.ok(budgetSel.matchedNames.includes('⚙️视频'), 'Embedded card ⚙️视频 must take priority over global full-mode entries under tight char budget')
  assert.ok(budgetSel.matchedNames.includes('ERA操作规则'), 'Embedded card ERA rules must take priority over global full-mode entries')

  // 1c. A 60-entry global full-mode worldbook MUST still be capped by maxEntries=12 (never flood 60+ entries)
  const massiveGlobal = {
    id: 'wb-global-60',
    name: '大体积全局世界书',
    enabled: true,
    triggerMode: 'full',
    source: 'global',
    updatedAt: 1,
    entries: Array.from({ length: 60 }, (_, i) => ({
      id: `mg-${i}`,
      name: `设定_${i}`,
      keys: [],
      content: `全局设定内容_${i}`,
      enabled: true,
      constant: false,
      order: i,
      position: 'before',
    })),
  }
  const cappedGlobalSel = core.selectWorldbookEntries([massiveGlobal], '你好', 'inherit', 48000, { maxEntries: 12 })
  assert.equal(cappedGlobalSel.matchedNames.length, 12, 'Global full-mode worldbook must still respect maxEntries=12')
  const cappedTrace = core.traceWorldbookSelection([massiveGlobal], '你好', 'inherit', 48000, { maxEntries: 12 })
  assert.equal(cappedTrace.includedCount, 12, 'Inspector trace must mirror maxEntries=12 cap on global full-mode worldbook')
  assert.equal(cappedTrace.items.filter((x) => x.status === 'evicted-max').length, 48)

  // 2. Cascading ST display regex: story-wrapper <!DOCTYPE html> rule followed by <video> & <img> rules
  //    must transform media tags INSIDE the captured document artifact without emitting duplicate detached cards.
  const rules = [
    {
      id: 'r-reader',
      name: '正文美化',
      findRegex: '/<now_plot>([\\s\\S]*?)<\\/now_plot>/is',
      replaceString: '<!DOCTYPE html><html><body><div id="readingContent">$1</div></body></html>',
      placement: [2],
      markdownOnly: true,
      promptOnly: false,
    },
    {
      id: 'r-video',
      name: '视频',
      findRegex: '/<video>([\\s\\S]*?)<\\/video>/g',
      replaceString: '<div style="width:100%"><video controls src="https://cdn.example.com/v/$1.mp4"></video></div>',
      placement: [2],
      markdownOnly: true,
      promptOnly: false,
    },
    {
      id: 'r-img',
      name: 'CG插图',
      findRegex: '/<img>(.*?)<\\/img>/gi',
      replaceString: '<img src="https://cdn.example.com/i/$1.webp" alt="$1" />',
      placement: [2],
      markdownOnly: true,
      promptOnly: false,
    },
  ]
  const sample = '<now_plot>剧情正文\n<img>SFW/糖糖/开心1</img>\n<video>NSFW/糖糖/足交1</video></now_plot>'
  const cascaded = core.applyRegexRules(sample, rules, { placement: 2, mode: 'display', depth: 0 })
  assert.equal(cascaded.renderedArtifacts.length, 1, 'Media inside story-wrapper must cascade in-place without duplicating detached media blocks')
  assert.equal(cascaded.renderedArtifacts[0].dialect, 'document')
  assert.ok(cascaded.renderedArtifacts[0].html.includes('https://cdn.example.com/v/NSFW/糖糖/足交1.mp4'))
  assert.ok(cascaded.renderedArtifacts[0].html.includes('https://cdn.example.com/i/SFW/糖糖/开心1.webp'))
  assert.ok(!cascaded.renderedArtifacts[0].html.includes('<video>NSFW/'))

  // 3. Without story-wrapper, standalone video/img emit native 'media' artifacts, and <source src> works too
  const standalone = core.applyRegexRules(sample, rules.slice(1), { placement: 2, mode: 'display', depth: 0 })
  assert.equal(standalone.renderedArtifacts.length, 2)
  assert.equal(standalone.renderedArtifacts[0].dialect, 'media')
  assert.equal(standalone.renderedArtifacts[1].dialect, 'media')

  const nestedSourceMedia = core.parseSafeMediaElements(
    '<div><video controls muted><source src="https://cdn.example.com/clip.mp4" type="video/mp4"></video><audio controls><source src="https://cdn.example.com/bgm.mp3" type="audio/mpeg"></audio></div>',
  )
  assert.equal(nestedSourceMedia.length, 2)
  assert.equal(nestedSourceMedia[0].tag, 'video')
  assert.equal(nestedSourceMedia[0].src, 'https://cdn.example.com/clip.mp4')
  assert.equal(nestedSourceMedia[1].tag, 'audio')
  assert.equal(nestedSourceMedia[1].src, 'https://cdn.example.com/bgm.mp3')

  // 4. Interactive startup greeting detection (e.g. 【主页】 setup form + direct HTML greeting)
  const startupRules = [
    {
      id: 'r-home',
      name: '主页',
      findRegex: '【主页】',
      replaceString: '```html\n<!DOCTYPE html><html><body><form id="setup">选择开局模式</form></body></html>\n```',
      placement: [1, 2],
      markdownOnly: true,
      promptOnly: false,
    },
  ]
  const interactive = core.resolveInteractiveGreeting('【主页】\n\n<VariableInsert>{"mode":"A"}</VariableInsert>', startupRules)
  assert.ok(interactive, 'Greeting triggering a document/fragment homepage rule must be detected')
  assert.equal(interactive.title, '主页')
  assert.ok(interactive.html.includes('<form id="setup">'))
  assert.equal(core.resolveInteractiveGreeting('普通的纯文本开场白。', startupRules), null)

  // 5. Preset-Card auto-harmony: when a <game> writing preset coexists with a <now_plot> video/img card,
  //    prompt-builder emits a post-history compatibility bridge before any assistant prefill
  const harmonyPrompt = core.buildSystemPrompt({
    card: {
      id: 'c-mm',
      name: '多媒体卡',
      description: '设定',
      personality: '',
      scenario: '',
      firstMessage: '',
      alternateGreetings: [],
      tags: [],
      regexScripts: [
        { id: 'rv', name: '视频', findRegex: '/<video>(.*?)<\\/video>/g', replaceString: '<video src="https://x/$1.mp4"></video>', placement: [2], markdownOnly: true },
        { id: 'ri', name: '插图', findRegex: '/<img>(.*?)<\\/img>/g', replaceString: '<img src="https://x/$1.webp"/>', placement: [2], markdownOnly: true },
      ],
      helperScripts: [],
      initvarData: null,
      compatSummary: {},
      updatedAt: 1,
    },
    persona: null,
    worldbooks: [
      {
        id: 'wb-mm',
        name: '卡内书',
        enabled: true,
        triggerMode: 'keyword',
        source: 'embedded',
        updatedAt: 1,
        entries: [
          { id: 'e1', name: '⚙️视频', keys: [], content: '插入到<now_plot>：<video>NSFW/a/1</video>', enabled: true, constant: true, order: 1, position: 'after' },
          { id: 'e2', name: '⚙️插图', keys: [], content: '插入到<now_plot>：<img>SFW/a/1</img>', enabled: true, constant: true, order: 2, position: 'after' },
        ],
      },
    ],
    writingPreset: {
      id: 'wp-meow',
      name: '猫神',
      slotOrder: ['@slot:worldInfoBefore', '@slot:charDescription', '@slot:worldInfoAfter', '@slot:chatHistory', 'jailbreak', 'prefill'],
      modules: [
        { id: 'jailbreak', name: '格式', role: 'user', content: '正文要用<game></game>标签包上', enabled: true },
        { id: 'prefill', name: '预填', role: 'assistant', content: '<think_nya>', enabled: true },
      ],
      updatedAt: 1,
    },
    binding: {
      sessionId: 's-h',
      enabled: true,
      cardId: 'c-mm',
      writingPresetId: 'wp-meow',
      personaId: null,
      worldbookIds: ['wb-mm'],
      worldbookMode: 'inherit',
      greetingIndex: 0,
      authorNote: '',
      updatedAt: 1,
    },
    config: {
      defaultCardId: null, defaultWritingPresetId: null, defaultPersonaId: null,
      defaultWorldbookMode: 'keyword', extraPrompt: '', antiClicheEnabled: false,
      bannedWords: [], restrictCodingTools: false, allowWebSearchHint: false,
      injectVariablesToPrompt: false, nsfwEnabled: false, nsfwPrompt: '',
      enableCardHtmlSandbox: true, enableStatusFallback: true, enableDisplayRegex: true,
      greetingRotation: 0,
      summaryLlm: { mode: 'dsh', providerId: '', baseUrl: '', apiKey: '', model: '', autoSummary: false, autoSummaryInterval: 10 },
      worldbookScanDepth: 2, worldbookScanUserOnly: true, worldbookScanAssistantChars: 400, worldbookMaxEntries: 12,
      presetSamplingEnabled: true, tavernPromptIsolation: true, experimentalRequestRewrite: true,
      requestRewriteStripCot: true, requestRewritePromptOnly: true, requestRewriteSplitHistory: true,
      requestRewriteSuppressReasoning: false, spresetAutoCompat: true, requestRewriteAllowPrefill: false, pseudoReplyTool: '',
    },
    memory: null,
    variables: null,
    recentText: '',
  })
  const postSegs = harmonyPrompt.stLayout.postHistorySegments
  const harmonyIdx = postSegs.findIndex((s) => s.content.includes('角色卡与写作预设协同规则'))
  const prefillIdx = postSegs.findIndex((s) => s.role === 'assistant')
  assert.ok(harmonyIdx >= 0, 'Harmony note must be appended to postHistorySegments when <game> preset clashes with <now_plot> media card')
  assert.ok(harmonyIdx < prefillIdx, 'Harmony note must be inserted BEFORE trailing assistant prefill')
  assert.ok(postSegs[harmonyIdx].content.includes('<img>...</img>'))
  assert.ok(postSegs[harmonyIdx].content.includes('<video>...</video>'))
  assert.ok(postSegs[harmonyIdx].content.includes('<game>'))
})
