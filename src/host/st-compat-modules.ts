/**
 * Layer 3 — Clean-Room Virtual SillyTavern ES Module Shims.
 *
 * Served under `/api/tavern/st-compat/<module>.js` when user-installed
 * SillyTavern third-party extensions import ST core modules such as:
 *   `../../../../script.js`
 *   `../../../extensions.js`
 *   `../../../world-info.js`
 *   `../../../power-user.js`
 *   `../../../utils.js`
 *   `../../../popup.js`
 *   `../../../slash-commands/SlashCommandParser.js`
 *
 * Every module is 100% original and delegates at runtime to the client bridge
 * (`window.__DSH_TAVERN__` + `window.__DSH_TAVERN_ST_SHIM__`).
 */

const SHIM_HEADER = `// dsh-tavern clean-room SillyTavern compatibility shim
const _shim = () => (globalThis.__DSH_TAVERN_ST_SHIM__ || {});
const _api = () => (globalThis.__DSH_TAVERN__ || {});
const _st = () => (globalThis.SillyTavern?.getContext?.() || {});
`

const MODULE_SOURCES: Record<string, string> = {
  'script.js': `${SHIM_HEADER}
export const eventSource = new Proxy({}, {
  get(_, prop) {
    const src = _api().eventSource || _st().eventSource;
    const val = src?.[prop];
    return typeof val === 'function' ? val.bind(src) : val;
  }
});

export const event_types = new Proxy({}, {
  get(_, prop) {
    return _api().event_types?.[prop] ?? _st().event_types?.[prop] ?? String(prop).toLowerCase();
  }
});

export const extension_prompt_types = {
  NONE: -1,
  IN_PROMPT: 0,
  IN_CHAT: 1,
  BEFORE_PROMPT: 2,
};

export const extension_prompt_roles = {
  SYSTEM: 0,
  USER: 1,
  ASSISTANT: 2,
};

export const system_message_types = {
  GENERIC: 'generic',
  NARRATOR: 'narrator',
  COMMENT: 'comment',
  WELCOME: 'welcome',
};

export function getContext() {
  return _st();
}

export function saveSettingsDebounced() {
  return _shim().saveSettingsDebounced?.();
}

export function saveSettings() {
  return _shim().saveSettingsDebounced?.();
}

export function setExtensionPrompt(key, value, position, depth, scan, role) {
  return _api().setExtensionPrompt?.(key, value, position, depth, scan, role);
}

export function generateQuietPrompt(opts, ...rest) {
  if (typeof opts === 'string') {
    return _api().generateQuietPrompt?.({ quietPrompt: opts, ...(typeof rest[0] === 'object' ? rest[0] : {}) });
  }
  return _api().generateQuietPrompt?.(opts);
}

export async function generateRaw(opts) {
  return _shim().generateRaw?.(opts) ?? '';
}

export function substituteParams(text, name1, name2) {
  return _shim().substituteParams?.(text, name1, name2) ?? String(text ?? '');
}

export function substituteParamsExtended(text) {
  return substituteParams(text);
}

export function getRequestHeaders() {
  return { 'Content-Type': 'application/json' };
}

export const chat = new Proxy([], {
  get(_, prop) {
    const arr = _st().chat || [];
    const val = arr[prop];
    return typeof val === 'function' ? val.bind(arr) : val;
  }
});

export const characters = new Proxy([], {
  get(_, prop) {
    const arr = _st().characters || [];
    const val = arr[prop];
    return typeof val === 'function' ? val.bind(arr) : val;
  }
});

export const chat_metadata = new Proxy({}, {
  get(_, prop) {
    const meta = _st().chatMetadata || {};
    return meta[prop];
  },
  set(_, prop, val) {
    const meta = _st().chatMetadata;
    if (meta) meta[prop] = val;
    _shim().saveMetadataDebounced?.();
    return true;
  }
});

export let this_chid = 0;
export let name1 = 'User';
export let name2 = 'Assistant';
export let is_send_press = false;
export let main_api = 'openai';
export let online_status = 'connected';

export function getCurrentChatId() {
  return _st().chatId ?? null;
}

export function saveChatConditional() {
  return Promise.resolve();
}

export function saveChatDebounced() {
  return Promise.resolve();
}

export function reloadCurrentChat() {
  return _shim().reloadCurrentChat?.() ?? Promise.resolve();
}

export function addOneMessage() {
  return undefined;
}

export function sendMessageAsUser(text) {
  return _api().deliverTextToComposer?.(String(text || ''));
}

export function Generate(type, opts) {
  return _shim().generate?.({ ...(opts || {}), type }) ?? Promise.resolve('');
}

export function stopGeneration() {
  return false;
}

export function getCharacters() {
  return Promise.resolve(_st().characters || []);
}

export function callPopup(content, type, inputValue, opts) {
  return _shim().callGenericPopup?.(content, type, inputValue, opts) ?? Promise.resolve(true);
}

export default {
  eventSource,
  event_types,
  extension_prompt_types,
  extension_prompt_roles,
  getContext,
  saveSettingsDebounced,
  saveSettings,
  setExtensionPrompt,
  generateQuietPrompt,
  generateRaw,
  substituteParams,
  getRequestHeaders,
  chat,
  characters,
  chat_metadata,
  getCurrentChatId,
  sendMessageAsUser,
  Generate,
  callPopup,
};
`,

  'extensions.js': `${SHIM_HEADER}
export const extension_settings = new Proxy({}, {
  get(_, prop) {
    return _shim().getExtensionSettingsStore?.()?.[prop];
  },
  set(_, prop, val) {
    const store = _shim().getExtensionSettingsStore?.();
    if (store) {
      store[prop] = val;
      _shim().saveSettingsDebounced?.();
    }
    return true;
  },
  has(_, prop) {
    const store = _shim().getExtensionSettingsStore?.();
    return store ? prop in store : false;
  },
  ownKeys() {
    const store = _shim().getExtensionSettingsStore?.();
    return store ? Reflect.ownKeys(store) : [];
  },
  getOwnPropertyDescriptor(_, prop) {
    const store = _shim().getExtensionSettingsStore?.();
    return store ? Object.getOwnPropertyDescriptor(store, prop) : undefined;
  }
});

export const modules = [];

export function getContext() {
  return _st();
}

export function saveMetadataDebounced() {
  return _shim().saveMetadataDebounced?.();
}

export function renderExtensionTemplateAsync(extPath, templateName, templateData) {
  return _shim().renderExtensionTemplateAsync?.(extPath, templateName, templateData) ?? Promise.resolve('');
}

export function renderExtensionTemplate(extPath, templateName, templateData) {
  return renderExtensionTemplateAsync(extPath, templateName, templateData);
}

export function getApiUrl() {
  return '/api/tavern';
}

export function doExtrasFetch(url, opts) {
  return fetch(url, opts);
}

export function writeExtensionField(charId, key, value) {
  return _shim().setExtGlobalKey?.(\`char_field_\${charId}_\${key}\`, value) ?? Promise.resolve();
}

export function registerMacro(name, value, description) {
  return _shim().registerMacro?.(name, value, description);
}

export function unregisterMacro(name) {
  return _shim().unregisterMacro?.(name);
}

export default {
  extension_settings,
  modules,
  getContext,
  saveMetadataDebounced,
  renderExtensionTemplateAsync,
  renderExtensionTemplate,
  getApiUrl,
  doExtrasFetch,
  writeExtensionField,
  registerMacro,
  unregisterMacro,
};
`,

  'world-info.js': `${SHIM_HEADER}
export const world_info_position = {
  before: 0,
  after: 1,
  ANTop: 2,
  ANBottom: 3,
  atDepth: 4,
  EMTop: 5,
  EMBottom: 6,
};

export const world_info_logic = {
  AND_ANY: 0,
  NOT_ALL: 1,
  NOT_ANY: 2,
  AND_ALL: 3,
};

export const METADATAS = {};
export const world_info = { globalSelect: [] };

export const world_names = new Proxy([], {
  get(_, prop) {
    const arr = _shim().getCachedWorldbookNames?.() || [];
    const val = arr[prop];
    return typeof val === 'function' ? val.bind(arr) : val;
  }
});

export const selected_world_info = new Proxy([], {
  get(_, prop) {
    const arr = _shim().getCachedWorldbookNames?.() || [];
    const val = arr[prop];
    return typeof val === 'function' ? val.bind(arr) : val;
  }
});

export async function loadWorldInfo(name) {
  return _shim().loadWorldInfo?.(name) ?? { entries: {} };
}

export async function saveWorldInfo(name, data, immediately) {
  return _shim().saveWorldInfo?.(name, data, immediately) ?? true;
}

export async function createNewWorldInfo(name) {
  return _shim().createNewWorldInfo?.(name) ?? true;
}

export function createWorldInfoEntry(name, data) {
  return _shim().createWorldInfoEntry?.(name, data) ?? {
    uid: Date.now(),
    key: [],
    keysecondary: [],
    comment: '',
    content: '',
    constant: false,
    selective: false,
    order: 100,
    position: 1,
    disable: false,
  };
}

export async function deleteWorldInfoEntry(data, uid) {
  if (data && data.entries && uid in data.entries) {
    delete data.entries[uid];
    return true;
  }
  return false;
}

export async function updateWorldInfoList() {
  return _shim().refreshWorldbooksCache?.();
}

export async function getWorldInfoPrompt() {
  return { worldInfoString: '', worldInfoBefore: '', worldInfoAfter: '', worldInfoDepth: [] };
}

export default {
  world_names,
  selected_world_info,
  world_info,
  world_info_position,
  world_info_logic,
  METADATAS,
  loadWorldInfo,
  saveWorldInfo,
  createNewWorldInfo,
  createWorldInfoEntry,
  deleteWorldInfoEntry,
  updateWorldInfoList,
  getWorldInfoPrompt,
};
`,

  'power-user.js': `${SHIM_HEADER}
export const power_user = new Proxy({
  persona_description: '',
  personas: {},
  default_persona: '',
  fast_ui_mode: false,
  chat_display: 0,
  theme: 'Default',
}, {
  get(target, prop) {
    if (prop === 'persona_description') return _st().personaDescription ?? target.persona_description;
    return target[prop];
  }
});

export function collapseNewlines(str) {
  return String(str || '').replace(/\\n{3,}/g, '\\n\\n');
}

export function applyPowerUserSettings() {}
export function loadPowerUserSettings() {}

export default { power_user, collapseNewlines, applyPowerUserSettings, loadPowerUserSettings };
`,

  'utils.js': `${SHIM_HEADER}
export function debounce(func, timeout = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => func.apply(this, args), timeout);
  };
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function uuidv4() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function getStringHash(str) {
  let hash = 0;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  return hash;
}

export function isTrueBoolean(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') return ['true', '1', 'yes', 'on'].includes(val.trim().toLowerCase());
  return Boolean(val);
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function extractAllWords(str) {
  return String(str || '').match(/[\\p{L}\\p{N}_]+/gu) || [];
}

export function getBase64Async(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(file);
  });
}

export async function getFileText(file) {
  return await file.text();
}

export async function parseJsonFile(file) {
  return JSON.parse(await file.text());
}

export function download(content, fileName, contentType = 'application/json') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: contentType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'download.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text) {
  await navigator.clipboard?.writeText?.(String(text ?? ''));
}

export function timestampToMoment(ts) {
  const d = new Date(ts || Date.now());
  return {
    format: () => d.toISOString(),
    toDate: () => d,
    valueOf: () => d.getTime(),
  };
}

export async function waitUntilCondition(cond, timeout = 5000, interval = 50) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await cond()) return true;
    await delay(interval);
  }
  return false;
}

export function isMobile() {
  return typeof window !== 'undefined' && window.innerWidth <= 768;
}

export function getSortableDelay() {
  return isMobile() ? 200 : 50;
}

export default {
  debounce,
  delay,
  uuidv4,
  getStringHash,
  isTrueBoolean,
  escapeHtml,
  extractAllWords,
  getBase64Async,
  getFileText,
  parseJsonFile,
  download,
  copyText,
  timestampToMoment,
  waitUntilCondition,
  isMobile,
  getSortableDelay,
};
`,

  'popup.js': `${SHIM_HEADER}
export const POPUP_TYPE = {
  TEXT: 1,
  CONFIRM: 2,
  INPUT: 3,
  DISPLAY: 4,
};

export const POPUP_RESULT = {
  AFFIRMATIVE: 1,
  NEGATIVE: 0,
  CANCELLED: null,
};

export async function callGenericPopup(content, type = POPUP_TYPE.TEXT, inputValue = '', opts = {}) {
  return _shim().callGenericPopup?.(content, type, inputValue, opts) ?? POPUP_RESULT.AFFIRMATIVE;
}

export class Popup {
  constructor(content, type = POPUP_TYPE.TEXT, inputValue = '', opts = {}) {
    this.content = content;
    this.type = type;
    this.inputValue = inputValue;
    this.opts = opts;
    this.result = null;
    this.value = inputValue;
  }
  async show() {
    this.result = await callGenericPopup(this.content, this.type, this.inputValue, this.opts);
    this.value = this.result;
    return this.result;
  }
  complete(result) {
    this.result = result;
  }
}

export default { Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup };
`,

  'slash-commands.js': `${SHIM_HEADER}
export const ARGUMENT_TYPE = {
  STRING: 'string',
  NUMBER: 'number',
  BOOLEAN: 'boolean',
  RANGE: 'range',
  LIST: 'list',
  DICTIONARY: 'dictionary',
  CLOSURE: 'closure',
  SUBCOMMAND: 'subcommand',
  VARIABLE_NAME: 'varname',
};

export const enumTypes = {
  command: 'command',
  enum: 'enum',
  name: 'name',
  macro: 'macro',
  qr: 'qr',
  variable: 'variable',
};

export class SlashCommandEnumValue {
  constructor(value, description = '', type = enumTypes.enum, icon = '') {
    this.value = value;
    this.description = description;
    this.type = type;
    this.icon = icon;
  }
}

export class SlashCommandArgument {
  static fromProps(props = {}) { return new SlashCommandArgument(props); }
  constructor(props = {}) { Object.assign(this, props); }
}

export class SlashCommandNamedArgument {
  static fromProps(props = {}) { return new SlashCommandNamedArgument(props); }
  constructor(props = {}) { Object.assign(this, props); }
}

export class SlashCommandClosure {
  constructor(raw = '') { this.rawText = raw; }
  async execute() { return ''; }
}

export class SlashCommand {
  static fromProps(props = {}) { return new SlashCommand(props); }
  constructor(props = {}) { Object.assign(this, props); }
}

export const SlashCommandParser = {
  commands: {},
  addCommandObject(cmd) {
    if (!cmd || !cmd.name) return () => {};
    this.commands[cmd.name] = cmd;
    return _api().SlashCommandParser?.addCommandObject?.(cmd) ?? (() => {});
  },
  async parse(text) {
    return {
      execute: async () => {
        const res = await _api().executeSlashCommand?.(String(text || ''));
        return { pipe: res?.output ?? '' };
      }
    };
  }
};

export default {
  SlashCommandParser,
  SlashCommand,
  SlashCommandArgument,
  SlashCommandNamedArgument,
  SlashCommandEnumValue,
  SlashCommandClosure,
  ARGUMENT_TYPE,
  enumTypes,
};
`,

  'extra.js': `${SHIM_HEADER}
export const oai_settings = {
  chat_completion_source: 'custom',
  openai_model: '',
  prompts: [],
  prompt_order: [],
};

export const chat_completion_sources = {
  OPENAI: 'openai',
  CLAUDE: 'claude',
  OPENROUTER: 'openrouter',
  CUSTOM: 'custom',
  MAKERSUITE: 'makersuite',
  DEEPSEEK: 'deepseek',
};

export const regex_placement = {
  MD_DISPLAY: 0,
  USER_INPUT: 1,
  AI_OUTPUT: 2,
  SLASH_COMMAND: 3,
  WORLD_INFO: 5,
  REASONING: 6,
};

export const MacrosParser = {
  registerMacro(name, val, desc) {
    return _shim().registerMacro?.(name, val, desc);
  },
  unregisterMacro(name) {
    return _shim().unregisterMacro?.(name);
  },
  populateEnv() {},
};

export function getRegexedString(raw) {
  return String(raw ?? '');
}

export function t(str) {
  return String(str ?? '');
}

export function getContext() {
  return _st();
}

export function getGlobalVariable(name) {
  return _shim().getVariableByScope?.(name, 'global');
}

export function setGlobalVariable(name, value) {
  return _shim().setVariableByScope?.(name, value, 'global');
}

export function getLocalVariable(name) {
  return _shim().getVariableByScope?.(name, 'chat');
}

export function setLocalVariable(name, value) {
  return _shim().setVariableByScope?.(name, value, 'chat');
}

export const promptManager = {
  getPromptById: () => null,
  getPromptCollection: () => ({ collection: [] }),
};

export default {
  oai_settings,
  chat_completion_sources,
  regex_placement,
  MacrosParser,
  getRegexedString,
  t,
  getContext,
  getGlobalVariable,
  setGlobalVariable,
  getLocalVariable,
  setLocalVariable,
  promptManager,
};
`,
}

export function getVirtualStCompatModule(moduleName: string): string | null {
  const clean = String(moduleName || '')
    .trim()
    .replace(/^\/+/, '')
    .toLowerCase()
  return MODULE_SOURCES[clean] ?? null
}

export function listVirtualStCompatModules(): string[] {
  return Object.keys(MODULE_SOURCES)
}
