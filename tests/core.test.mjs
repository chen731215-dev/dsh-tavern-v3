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
