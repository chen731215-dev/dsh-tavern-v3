/**
 * Card Compatibility Shim for Sandboxed HTML HUD Iframes.
 *
 * Pure document builder that injects an early compatibility runtime into
 * SillyTavern / TavernHelper / MVU / ERA card status bar HTML without breaking
 * `<!doctype html>` or corrupting inline `<script>` / `<!-- -->` blocks.
 */

import { toMvuCompatPayload } from '../../core/var-engine'

export interface CardSandboxOptions {
  uid: string
  charName: string
  userName: string
  sessionId: string
  initialVars?: Record<string, unknown> | null
  kvSeed?: Record<string, string>
  messageText?: string
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * Find the safe character index right after `<head...>` (or `<html...>` / `<!doctype...>`)
 * while skipping `<!-- ... -->` comments and `<script>` / `<style>` contents.
 */
function findSafeHeadInsertOffset(html: string): number {
  const len = html.length
  let i = 0
  let afterDoctype = -1
  let afterHtml = -1

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt < 0) break

    // Skip HTML comments <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      if (end < 0) break
      i = end + 3
      continue
    }

    // Parse tag end respecting quoted attributes
    let j = lt + 1
    let quote = ''
    while (j < len) {
      const ch = html[j]!
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      j++
    }
    if (j >= len) break

    const tagContent = html.slice(lt + 1, j).trim()
    const tagLower = tagContent.toLowerCase()
    const nextPos = j + 1

    // Skip raw text containers <script> and <style>
    if (/^script(?:\s|$|\/)/.test(tagLower)) {
      const closeIdx = html.toLowerCase().indexOf('</script', nextPos)
      if (closeIdx < 0) break
      const closeEnd = html.indexOf('>', closeIdx + 8)
      i = closeEnd < 0 ? len : closeEnd + 1
      continue
    }
    if (/^style(?:\s|$|\/)/.test(tagLower)) {
      const closeIdx = html.toLowerCase().indexOf('</style', nextPos)
      if (closeIdx < 0) break
      const closeEnd = html.indexOf('>', closeIdx + 7)
      i = closeEnd < 0 ? len : closeEnd + 1
      continue
    }

    if (/^!doctype\b/.test(tagLower) && afterDoctype < 0) {
      afterDoctype = nextPos
    } else if (/^html(?:\s|$)/.test(tagLower) && afterHtml < 0) {
      afterHtml = nextPos
    } else if (/^head(?:\s|$)/.test(tagLower)) {
      return nextPos
    } else if (/^body(?:\s|$)/.test(tagLower)) {
      return lt
    }

    i = nextPos
  }

  if (afterHtml >= 0) return afterHtml
  if (afterDoctype >= 0) return afterDoctype
  return 0
}

function normalizeToDocument(rawHtml: string): string {
  const trimmed = String(rawHtml || '').trim()
  if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed)) {
    return trimmed
  }
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<style>',
    'html,body{margin:0;padding:0;background:transparent;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;}',
    '</style>',
    '</head>',
    '<body>',
    trimmed,
    '</body>',
    '</html>',
  ].join('')
}

function buildShimScript(opts: CardSandboxOptions): string {
  const mvuInit = toMvuCompatPayload(opts.initialVars ?? {})
  const boot = {
    uid: opts.uid,
    charName: opts.charName || '角色',
    userName: opts.userName || '用户',
    sessionId: opts.sessionId || '',
    statData: mvuInit.stat_data,
    kvSeed: opts.kvSeed ?? {},
    messageText: (opts.messageText || '').slice(0, 20000),
  }

  return `<script>(function(){
"use strict";
if (window.__tv3CompatOn) return;
window.__tv3CompatOn = 1;
var BOOT = ${safeJsonForScript(boot)};
var REAL_PARENT = window.parent;
function postHost(payload){
  try {
    if (REAL_PARENT && REAL_PARENT !== window && typeof REAL_PARENT.postMessage === "function") {
      payload.__tvHud = BOOT.uid;
      REAL_PARENT.postMessage(payload, "*");
    }
  } catch (_) {}
}

// 1. Self-mask window.parent / window.top so cards checking iframe nesting stay happy
try { Object.defineProperty(window, "parent", { configurable: true, get: function(){ return window; } }); } catch (_) {}
try { Object.defineProperty(window, "top", { configurable: true, get: function(){ return window; } }); } catch (_) {}

// 2. Quota-aware storage shim (distinguishes QuotaExceededError from SecurityError)
function createMemStorage(seed, syncHost){
  var store = Object.create(null);
  if (seed && typeof seed === "object") {
    Object.keys(seed).forEach(function(k){ store[k] = String(seed[k]); });
  }
  var api = {
    get length(){ return Object.keys(store).length; },
    key: function(i){ var ks = Object.keys(store); return i >= 0 && i < ks.length ? ks[i] : null; },
    getItem: function(k){ k = String(k); return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem: function(k, v){
      k = String(k); v = String(v);
      store[k] = v;
      if (syncHost) postHost({ op: "kv", action: "set", key: k, value: v });
    },
    removeItem: function(k){
      k = String(k);
      delete store[k];
      if (syncHost) postHost({ op: "kv", action: "remove", key: k });
    },
    clear: function(){
      store = Object.create(null);
      if (syncHost) postHost({ op: "kv", action: "clear" });
    }
  };
  return api;
}

function isStorageUsable(prop){
  try {
    var st = window[prop];
    if (!st || typeof st.getItem !== "function" || typeof st.setItem !== "function") return false;
    var probeKey = "__tv3_probe__";
    st.getItem(probeKey);
    try {
      st.setItem(probeKey, "1");
      st.removeItem(probeKey);
    } catch (wErr) {
      var name = wErr && wErr.name || "";
      var code = wErr && wErr.code;
      if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22 || code === 1014) {
        return true;
      }
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

if (!isStorageUsable("localStorage")) {
  var memLocal = createMemStorage(BOOT.kvSeed, true);
  try { Object.defineProperty(window, "localStorage", { configurable: true, get: function(){ return memLocal; } }); } catch (_) {}
}
if (!isStorageUsable("sessionStorage")) {
  var memSession = createMemStorage({}, false);
  try { Object.defineProperty(window, "sessionStorage", { configurable: true, get: function(){ return memSession; } }); } catch (_) {}
}

// 3. Event bus (global ST / TavernHelper / Mvu compatible)
var listeners = Object.create(null);
function eventOn(ev, fn){
  if (!ev || typeof fn !== "function") return fn;
  (listeners[ev] = listeners[ev] || []).push({ fn: fn, once: false });
  return fn;
}
function eventOnce(ev, fn){
  if (!ev || typeof fn !== "function") return fn;
  (listeners[ev] = listeners[ev] || []).push({ fn: fn, once: true });
  return fn;
}
function eventOff(ev, fn){
  var arr = listeners[ev];
  if (!arr) return;
  if (!fn) { delete listeners[ev]; return; }
  listeners[ev] = arr.filter(function(item){ return item.fn !== fn; });
}
function eventEmit(ev){
  var args = Array.prototype.slice.call(arguments, 1);
  if (ev === "era:requestWriteDone") {
    postHost({ op: "ready" });
    eventEmit("era:writeDone", { statWithoutMeta: clone(stateStore.stat_data) });
    return;
  }
  var arr = listeners[ev];
  if (!arr || !arr.length) return;
  var copy = arr.slice();
  listeners[ev] = arr.filter(function(item){ return !item.once; });
  for (var i = 0; i < copy.length; i++) {
    try { copy[i].fn.apply(null, args); } catch (_) {}
  }
}
function eventClearAllEvents(){ listeners = Object.create(null); }

window.eventOn = eventOn;
window.eventOnce = eventOnce;
window.eventOff = eventOff;
window.eventRemoveListener = eventOff;
window.eventEmit = eventEmit;
window.eventClearAllEvents = eventClearAllEvents;

// 4. Shared variable state ({ stat_data }) + path helpers
function clone(v){ try { return JSON.parse(JSON.stringify(v)); } catch (_) { return v; } }
function isObj(v){ return v !== null && typeof v === "object" && !Array.isArray(v); }
function isSafeKey(k){ return k !== "__proto__" && k !== "constructor" && k !== "prototype"; }
var stateStore = { stat_data: isObj(BOOT.statData) ? clone(BOOT.statData) : {} };

function parsePath(p){
  var s = String(p || "").trim().replace(/^stat_data\\.?/i, "");
  if (!s) return [];
  var out = [];
  var re = /[^.[\\]]+|\\[(\\d+|"[^"]*"|'[^']*')\\]/g;
  var m;
  while ((m = re.exec(s)) !== null) {
    var seg;
    if (m[1] !== undefined) {
      seg = /^\\d+$/.test(m[1]) ? Number(m[1]) : m[1].slice(1, -1);
    } else if (m[0]) {
      seg = m[0];
    } else {
      continue;
    }
    if (!isSafeKey(String(seg))) return null;
    out.push(seg);
  }
  return out;
}

function getByPath(root, path){
  var segs = parsePath(path);
  if (!segs) return undefined;
  var cur = root;
  for (var i = 0; i < segs.length; i++) {
    var seg = segs[i];
    if (cur === null || typeof cur !== "object") return undefined;
    if (!isSafeKey(String(seg)) || !Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function setByPath(root, path, val){
  if (!root || typeof root !== "object") return;
  var segs = parsePath(path);
  if (!segs || !segs.length) return;
  var cur = root;
  for (var i = 0; i < segs.length - 1; i++) {
    var seg = segs[i];
    if (!isSafeKey(String(seg))) return;
    if (!Object.prototype.hasOwnProperty.call(cur, seg) || !cur[seg] || typeof cur[seg] !== "object") {
      cur[seg] = typeof segs[i + 1] === "number" ? [] : {};
    }
    cur = cur[seg];
  }
  var last = segs[segs.length - 1];
  if (!isSafeKey(String(last))) return;
  cur[last] = clone(val);
}

function delByPath(root, path){
  if (!root || typeof root !== "object") return;
  var segs = parsePath(path);
  if (!segs || !segs.length) return;
  var cur = root;
  for (var i = 0; i < segs.length - 1; i++) {
    var seg = segs[i];
    if (!cur || typeof cur !== "object" || !isSafeKey(String(seg)) || !Object.prototype.hasOwnProperty.call(cur, seg)) return;
    cur = cur[seg];
  }
  var last = segs[segs.length - 1];
  if (cur && typeof cur === "object" && isSafeKey(String(last)) && Object.prototype.hasOwnProperty.call(cur, last)) {
    delete cur[last];
  }
}

function deepMerge(target, src){
  if (!isObj(target) || !isObj(src)) return target;
  Object.keys(src).forEach(function(k){
    if (!isSafeKey(k) || !Object.prototype.hasOwnProperty.call(src, k)) return;
    if (isObj(src[k])) {
      if (!Object.prototype.hasOwnProperty.call(target, k) || !isObj(target[k])) {
        target[k] = {};
      }
      deepMerge(target[k], src[k]);
    } else {
      target[k] = clone(src[k]);
    }
  });
  return target;
}

function syncVarsToHost(mode, payload){
  postHost({ op: "varWrite", mode: mode, state: clone(stateStore.stat_data), patch: payload ? clone(payload) : undefined });
}

// 5. SillyTavern & TavernHelper & Mvu compatibility facades
function substituteParams(str){
  return String(str || "")
    .replace(/\\{\\{\\s*char\\s*\\}\\}/gi, BOOT.charName)
    .replace(/\\{\\{\\s*user\\s*\\}\\}/gi, BOOT.userName);
}

var chatMessages = [
  { message_id: 0, name: BOOT.charName, is_user: false, mes: BOOT.messageText, message: BOOT.messageText, variables: [clone(stateStore)] }
];

var tavernEvents = {
  MESSAGE_RECEIVED: "message_received",
  MESSAGE_SENT: "message_sent",
  MESSAGE_UPDATED: "message_updated",
  MESSAGE_EDITED: "message_edited",
  CHAT_CHANGED: "chat_id_changed",
  GENERATION_ENDED: "generation_ended",
  WORLDINFO_UPDATED: "worldinfo_updated"
};

var stContext = {
  chat: chatMessages,
  chatId: BOOT.sessionId,
  characterId: 0,
  characters: [{ name: BOOT.charName }],
  name1: BOOT.userName,
  name2: BOOT.charName,
  chatMetadata: { variables: stateStore },
  extensionSettings: {},
  substituteParams: substituteParams,
  getRequestHeaders: function(){ return { "Content-Type": "application/json" }; },
  eventSource: { on: eventOn, once: eventOnce, off: eventOff, emit: eventEmit },
  event_types: tavernEvents
};

window.SillyTavern = {
  getContext: function(){ return stContext; },
  getCurrentChatId: function(){ return BOOT.sessionId; },
  getCharacters: function(){ return stContext.characters; },
  getRequestHeaders: stContext.getRequestHeaders,
  substituteParams: substituteParams,
  chat: chatMessages,
  chatMetadata: stContext.chatMetadata,
  extensionSettings: stContext.extensionSettings
};

function sendUserMessage(text){
  var cleaned = String(text || "").trim();
  if (cleaned) postHost({ op: "send", text: cleaned });
}
window.sendUserMessage = sendUserMessage;

function triggerSlash(cmd){
  var raw = String(cmd || "").trim();
  if (!raw) return "";
  var segments = raw.split(/\\s*\\|\\s*(?=\\/)/);
  var lastResult = "";
  for (var i = 0; i < segments.length; i++) {
    var part = segments[i].trim();
    if (!part) continue;
    var sendMatch = /^\\/(?:send|sendas)\\s+([\\s\\S]+)$/i.exec(part);
    if (sendMatch) {
      var msgText = sendMatch[1].replace(/\\s*\\|\\s*\\/trigger\\b.*$/i, "").trim();
      sendUserMessage(msgText);
      lastResult = msgText;
      continue;
    }
    var setMatch = /^\\/setvar\\s+key=([^\\s]+)\\s+([\\s\\S]+)$/i.exec(part) || /^\\/setvar\\s+([^\\s=]+)(?:=|\\s+)([\\s\\S]+)$/i.exec(part);
    if (setMatch) {
      setByPath(stateStore.stat_data, setMatch[1], setMatch[2].trim());
      syncVarsToHost("replace");
      lastResult = setMatch[2].trim();
      continue;
    }
    var getMatch = /^\\/getvar\\s+(?:key=)?([^\\s]+)$/i.exec(part);
    if (getMatch) {
      var val = getByPath(stateStore.stat_data, getMatch[1]);
      lastResult = val === undefined ? "" : String(val);
      continue;
    }
    var echoMatch = /^\\/echo\\s+([\\s\\S]+)$/i.exec(part);
    if (echoMatch) {
      lastResult = echoMatch[1];
      continue;
    }
  }
  return lastResult;
}
window.triggerSlash = triggerSlash;

window.TavernHelper = {
  tavern_events: tavernEvents,
  eventOn: eventOn,
  eventOnce: eventOnce,
  eventOff: eventOff,
  eventRemoveListener: eventOff,
  eventEmit: eventEmit,
  eventClearAllEvents: eventClearAllEvents,
  triggerSlash: triggerSlash,
  getVariables: function(){ return clone(stateStore); },
  getAllVariables: function(){ return clone(stateStore); },
  replaceVariables: function(next){
    if (isObj(next)) {
      stateStore.stat_data = isObj(next.stat_data) ? clone(next.stat_data) : clone(next);
      syncVarsToHost("replace");
      eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, clone(stateStore));
    }
    return clone(stateStore);
  },
  insertOrAssignVariables: function(patch){
    if (isObj(patch)) {
      var inner = isObj(patch.stat_data) ? patch.stat_data : patch;
      deepMerge(stateStore.stat_data, inner);
      syncVarsToHost("merge", inner);
      eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, clone(stateStore));
    }
    return clone(stateStore);
  },
  updateVariablesWith: function(fn){
    if (typeof fn === "function") {
      var draft = clone(stateStore);
      var res = fn(draft);
      var finalObj = isObj(res) ? res : draft;
      stateStore.stat_data = isObj(finalObj.stat_data) ? clone(finalObj.stat_data) : clone(finalObj);
      syncVarsToHost("replace");
      eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, clone(stateStore));
    }
    return clone(stateStore);
  },
  deleteVariable: function(path){
    delByPath(stateStore.stat_data, path);
    syncVarsToHost("replace");
    eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, clone(stateStore));
    return clone(stateStore);
  },
  getChatMessages: function(){ return clone(chatMessages); },
  getLastMessageId: function(){ return 0; }
};

var mvuEvents = {
  VARIABLE_INITIALIZED: "mvu_variable_initialized",
  VARIABLE_UPDATE_STARTED: "mvu_variable_update_started",
  SINGLE_VARIABLE_UPDATED: "mvu_single_variable_updated",
  VARIABLE_UPDATE_ENDED: "mvu_variable_update_ended",
  BEFORE_MESSAGE_UPDATE: "mvu_before_message_update"
};

window.Mvu = {
  events: mvuEvents,
  getMvuData: function(){ return clone(stateStore); },
  getCurrentMvuData: function(){ return clone(stateStore); },
  getMvuVariable: function(data, path, opt){
    var src = isObj(data) ? (isObj(data.stat_data) ? data.stat_data : data) : stateStore.stat_data;
    var v = getByPath(src, path);
    if (v === undefined && opt && "default_value" in opt) return opt.default_value;
    return v;
  },
  replaceMvuData: function(data){
    if (isObj(data)) {
      stateStore.stat_data = isObj(data.stat_data) ? clone(data.stat_data) : clone(data);
      syncVarsToHost("replace");
      eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, clone(stateStore));
    }
    return clone(stateStore);
  }
};

// Receive host live variable pushes
window.addEventListener("message", function(ev){
  var d = ev && ev.data;
  if (!d || d.__tvHudHost !== BOOT.uid) return;
  if (d.op === "vars" && isObj(d.vars)) {
    stateStore.stat_data = isObj(d.vars.stat_data) ? clone(d.vars.stat_data) : clone(d.vars);
    chatMessages[0].variables = [clone(stateStore)];
    eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, clone(stateStore));
    eventEmit("era:writeDone", clone(stateStore.stat_data));
    eventEmit(tavernEvents.MESSAGE_UPDATED, 0);
  }
});

// 6. Rewrite min-height:*vh / height:100vh rules so iframe height converges cleanly
function rewriteViewportHeights(){
  try {
    var styles = document.querySelectorAll("style");
    for (var i = 0; i < styles.length; i++) {
      var el = styles[i];
      var css = el.textContent || "";
      if (/min-height\\s*:\\s*\\d+(?:\\.\\d+)?(?:d|l|s)?vh/i.test(css)) {
        el.textContent = css.replace(/min-height\\s*:\\s*\\d+(?:\\.\\d+)?(?:d|l|s)?vh/gi, "min-height:auto");
      }
    }
    if (document.documentElement) {
      document.documentElement.style.minHeight = "0";
      document.documentElement.style.height = "auto";
    }
    if (document.body) {
      document.body.style.minHeight = "0";
      document.body.style.height = "auto";
    }
  } catch (_) {}
}

// 7. Convergent height measurement & reporting
var lastSentH = 0;
var measureTimer = 0;
function reportHeight(){
  try {
    var b = document.body;
    var d = document.documentElement;
    if (!b || !d) return;
    var h = Math.max(
      b.scrollHeight || 0,
      b.offsetHeight || 0,
      Math.ceil(b.getBoundingClientRect().height || 0)
    );
    if (h > 0 && Math.abs(h - lastSentH) >= 1) {
      lastSentH = h;
      postHost({ op: "height", h: h });
    }
  } catch (_) {}
}

function scheduleMeasure(){
  if (measureTimer) return;
  measureTimer = window.setTimeout(function(){
    measureTimer = 0;
    reportHeight();
  }, 48);
}

function onDomReady(){
  rewriteViewportHeights();
  reportHeight();
  postHost({ op: "ready" });
  try {
    if (typeof ResizeObserver !== "undefined" && document.body) {
      new ResizeObserver(scheduleMeasure).observe(document.body);
    }
    if (typeof MutationObserver !== "undefined" && document.body) {
      new MutationObserver(scheduleMeasure).observe(document.body, { childList: true, subtree: true, attributes: true });
    }
  } catch (_) {}
  window.setTimeout(reportHeight, 120);
  window.setTimeout(reportHeight, 450);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
} else {
  onDomReady();
}
window.addEventListener("load", function(){
  rewriteViewportHeights();
  reportHeight();
  eventEmit(mvuEvents.VARIABLE_INITIALIZED, clone(stateStore));
});
})();</script>`
}

export interface ConvergentHeightState {
  isFloat: boolean
  curHeight: number
  lastSmallDelta: number
  steadyHits: number
  locked: boolean
  frame: { style: { height: string } }
}

/**
 * Convergent height update with (1, 40] repeating-delta lock (permanently fixes issue #18).
 */
export function applyConvergentHeight(rec: ConvergentHeightState, rawH: number): void {
  if (rec.isFloat) return
  if (!Number.isFinite(rawH) || rawH <= 0) return
  const want = Math.max(48, Math.min(Math.ceil(rawH), 4000))
  const cur = rec.curHeight
  const delta = want - cur

  if (Math.abs(delta) <= 1) return

  // Always allow shrinking and large structural jumps (> 40px), unlocking steady state
  if (delta < 0 || delta > 40) {
    rec.locked = false
    rec.steadyHits = 0
    rec.lastSmallDelta = 0
    rec.curHeight = want
    rec.frame.style.height = `${want}px`
    return
  }

  // Small positive delta in (1, 40]: detect repeating scrollbar/padding offset feedback loop
  if (rec.locked) return
  if (rec.lastSmallDelta > 0 && Math.abs(delta - rec.lastSmallDelta) <= 1) {
    rec.steadyHits += 1
    if (rec.steadyHits >= 2) {
      rec.locked = true
      return
    }
  } else {
    rec.lastSmallDelta = delta
    rec.steadyHits = 1
  }

  rec.curHeight = want
  rec.frame.style.height = `${want}px`
}

/**
 * Build a complete, safe `srcdoc` HTML string with the SillyTavern/MVU/ERA compatibility shim injected.
 */
export function buildCardSandboxDocument(rawHtml: string, opts: CardSandboxOptions): string {
  const doc = normalizeToDocument(rawHtml)
  if (doc.includes('__tv3CompatOn')) return doc
  const shim = buildShimScript(opts)
  const idx = findSafeHeadInsertOffset(doc)
  return doc.slice(0, idx) + shim + doc.slice(idx)
}
