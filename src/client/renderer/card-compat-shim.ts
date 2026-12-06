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

function subscribeCompatReady(fn){
  if (typeof fn !== "function") return;
  if (typeof document === "undefined" || document.readyState !== "loading") {
    try { fn(window.$); } catch (_) {}
  } else {
    document.addEventListener("DOMContentLoaded", function(){ try { fn(window.$); } catch (_) {} }, { once: true });
  }
}

function parseRawPath(p){
  var s = String(p || "").trim();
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

// 2b. Compact Lodash (_) shim (only installed if window._ is absent)
if (!window._) {
  window._ = {
    get: function(obj, path, defVal){
      if (obj === null || obj === undefined) return defVal;
      var segs = Array.isArray(path) ? path : parseRawPath(path);
      if (!segs || !segs.length) return defVal;
      var cur = obj;
      for (var i = 0; i < segs.length; i++) {
        var k = segs[i];
        if (cur === null || cur === undefined || typeof cur !== "object") return defVal;
        if (!isSafeKey(String(k)) || !Object.prototype.hasOwnProperty.call(cur, k)) return defVal;
        cur = cur[k];
      }
      return cur === undefined ? defVal : cur;
    },
    set: function(obj, path, val){
      if (!obj || typeof obj !== "object") return obj;
      var segs = Array.isArray(path) ? path : parseRawPath(path);
      if (!segs || !segs.length) return obj;
      var cur = obj;
      for (var i = 0; i < segs.length - 1; i++) {
        var seg = segs[i];
        if (!isSafeKey(String(seg))) return obj;
        if (!Object.prototype.hasOwnProperty.call(cur, seg) || !cur[seg] || typeof cur[seg] !== "object") {
          cur[seg] = typeof segs[i + 1] === "number" ? [] : {};
        }
        cur = cur[seg];
      }
      var last = segs[segs.length - 1];
      if (isSafeKey(String(last))) cur[last] = clone(val);
      return obj;
    },
    has: function(obj, path){
      return window._.get(obj, path, "__tv3_missing__") !== "__tv3_missing__";
    },
    cloneDeep: clone,
    merge: deepMerge,
    isObject: function(v){ return v !== null && (typeof v === "object" || typeof v === "function"); },
    isPlainObject: isObj,
    isArray: Array.isArray,
    isString: function(v){ return typeof v === "string"; },
    isNumber: function(v){ return typeof v === "number" && !isNaN(v); },
    isNil: function(v){ return v === null || v === undefined; },
    isEmpty: function(v){
      if (v === null || v === undefined) return true;
      if (Array.isArray(v) || typeof v === "string") return v.length === 0;
      if (typeof v === "object") return Object.keys(v).length === 0;
      return false;
    },
    isEqual: function(a, b){
      if (a === b) return true;
      try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; }
    },
    clamp: function(n, lo, hi){ n = Number(n); return Math.min(Math.max(n, lo), hi); },
    escape: function(s){
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    },
    unescape: function(s){
      return String(s == null ? "" : s)
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    },
    uniq: function(arr){ return Array.isArray(arr) ? Array.from(new Set(arr)) : []; },
    flatten: function(arr){ return Array.isArray(arr) ? [].concat.apply([], arr) : []; },
    toPath: function(p){ return Array.isArray(p) ? p.map(String) : (parseRawPath(p) || []).map(String); },
    debounce: function(fn, wait){
      var t = 0;
      return function(){ var self = this, args = arguments; clearTimeout(t); t = setTimeout(function(){ fn.apply(self, args); }, wait || 0); };
    },
    throttle: function(fn, wait){
      var last = 0;
      return function(){ var now = Date.now(); if (now - last >= (wait || 0)) { last = now; return fn.apply(this, arguments); } };
    }
  };
}

// 2c. Compact jQuery ($ / jQuery) DOM shim (only installed if absent)
if (!window.jQuery && !window.$) {
  var jqDataMap = typeof WeakMap !== "undefined" ? new WeakMap() : null;
  var jqEventMap = typeof WeakMap !== "undefined" ? new WeakMap() : null;

  function parseHtmlFragment(html){
    if (!html || typeof document === "undefined" || typeof document.createElement !== "function") return [];
    var tpl = document.createElement("template");
    if ("content" in tpl) {
      tpl.innerHTML = html;
      return Array.prototype.slice.call(tpl.content.childNodes);
    }
    var box = document.createElement("div");
    box.innerHTML = html;
    return Array.prototype.slice.call(box.childNodes);
  }

  function toNodeList(sel, ctx){
    if (!sel) return [];
    if (sel.__isJq) return sel.get();
    if (typeof sel === "function") { subscribeCompatReady(sel); return []; }
    if (typeof sel === "string") {
      var trimmed = sel.trim();
      if (trimmed.charAt(0) === "<" && trimmed.charAt(trimmed.length - 1) === ">") {
        return parseHtmlFragment(trimmed);
      }
      var root = ctx ? (ctx.__isJq ? ctx[0] : ctx) : (typeof document !== "undefined" ? document : null);
      if (!root || typeof root.querySelectorAll !== "function") return [];
      try { return Array.prototype.slice.call(root.querySelectorAll(trimmed)); } catch (_) { return []; }
    }
    if (sel.nodeType || sel === window) return [sel];
    if (typeof sel.length === "number" && typeof sel !== "string") return Array.prototype.slice.call(sel);
    return [];
  }

  function insertFrag(target, item, mode){
    if (!target || item === null || item === undefined) return;
    var nodes;
    if (typeof item === "string") {
      if (/<[a-zA-Z!/]/.test(item)) {
        nodes = parseHtmlFragment(item);
      } else if (item.length > 0 && typeof document !== "undefined" && typeof document.createTextNode === "function") {
        nodes = [document.createTextNode(item)];
      } else {
        nodes = [];
      }
    } else if (item.__isJq) {
      nodes = item.get();
    } else if (Array.isArray(item)) {
      item.forEach(function(sub){ insertFrag(target, sub, mode); });
      return;
    } else if (item.nodeType) {
      nodes = [item];
    } else {
      return;
    }
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!n) continue;
      if (mode === "append" && typeof target.appendChild === "function") target.appendChild(n);
      else if (mode === "prepend" && typeof target.insertBefore === "function") target.insertBefore(n, target.firstChild || null);
      else if (mode === "after" && target.parentNode) target.parentNode.insertBefore(n, target.nextSibling || null);
      else if (mode === "before" && target.parentNode) target.parentNode.insertBefore(n, target);
    }
  }

  function JQ(sel, ctx){
    var nodes = toNodeList(sel, ctx);
    for (var i = 0; i < nodes.length; i++) this[i] = nodes[i];
    this.length = nodes.length;
  }
  JQ.prototype = {
    constructor: JQ,
    __isJq: true,
    length: 0,
    get: function(i){
      if (typeof i === "number") return this[i < 0 ? this.length + i : i];
      var out = []; for (var k = 0; k < this.length; k++) out.push(this[k]); return out;
    },
    toArray: function(){ return this.get(); },
    each: function(fn){
      for (var i = 0; i < this.length; i++) {
        if (fn.call(this[i], i, this[i]) === false) break;
      }
      return this;
    },
    map: function(fn){
      var out = [];
      for (var i = 0; i < this.length; i++) {
        var r = fn.call(this[i], i, this[i]);
        if (r !== null && r !== undefined) out.push(r);
      }
      return new JQ(out);
    },
    eq: function(i){ var el = this.get(i); return new JQ(el ? [el] : []); },
    first: function(){ return this.eq(0); },
    last: function(){ return this.eq(-1); },
    find: function(sel){
      var out = [];
      for (var i = 0; i < this.length; i++) {
        if (this[i] && typeof this[i].querySelectorAll === "function") {
          var found = this[i].querySelectorAll(sel);
          for (var j = 0; j < found.length; j++) if (out.indexOf(found[j]) < 0) out.push(found[j]);
        }
      }
      return new JQ(out);
    },
    children: function(sel){
      var out = [];
      for (var i = 0; i < this.length; i++) {
        var ch = this[i] && this[i].children;
        if (!ch) continue;
        for (var j = 0; j < ch.length; j++) {
          if (!sel || (typeof ch[j].matches === "function" && ch[j].matches(sel))) out.push(ch[j]);
        }
      }
      return new JQ(out);
    },
    parent: function(sel){
      var out = [];
      for (var i = 0; i < this.length; i++) {
        var p = this[i] && this[i].parentElement;
        if (p && out.indexOf(p) < 0 && (!sel || (typeof p.matches === "function" && p.matches(sel)))) out.push(p);
      }
      return new JQ(out);
    },
    closest: function(sel){
      var out = [];
      for (var i = 0; i < this.length; i++) {
        var c = this[i] && typeof this[i].closest === "function" ? this[i].closest(sel) : null;
        if (c && out.indexOf(c) < 0) out.push(c);
      }
      return new JQ(out);
    },
    filter: function(sel){
      var out = [];
      for (var i = 0; i < this.length; i++) {
        var el = this[i];
        if (typeof sel === "function" ? sel.call(el, i, el) : (el && typeof el.matches === "function" && el.matches(sel))) out.push(el);
      }
      return new JQ(out);
    },
    is: function(sel){
      for (var i = 0; i < this.length; i++) {
        if (this[i] && typeof this[i].matches === "function" && this[i].matches(sel)) return true;
      }
      return false;
    },
    text: function(val){
      if (val === undefined) return this[0] ? String(this[0].textContent || "") : "";
      for (var i = 0; i < this.length; i++) if (this[i]) this[i].textContent = String(val);
      return this;
    },
    html: function(val){
      if (val === undefined) return this[0] ? String(this[0].innerHTML || "") : "";
      for (var i = 0; i < this.length; i++) if (this[i]) this[i].innerHTML = String(val);
      return this;
    },
    val: function(val){
      if (val === undefined) return this[0] ? this[0].value : undefined;
      for (var i = 0; i < this.length; i++) if (this[i]) this[i].value = String(val);
      return this;
    },
    empty: function(){
      for (var i = 0; i < this.length; i++) if (this[i]) this[i].textContent = "";
      return this;
    },
    remove: function(){
      for (var i = 0; i < this.length; i++) if (this[i] && this[i].parentNode) this[i].parentNode.removeChild(this[i]);
      return this;
    },
    append: function(){
      var args = arguments;
      for (var i = 0; i < this.length; i++) {
        for (var a = 0; a < args.length; a++) insertFrag(this[i], args[a], "append");
      }
      return this;
    },
    prepend: function(){
      var args = arguments;
      for (var i = 0; i < this.length; i++) {
        for (var a = args.length - 1; a >= 0; a--) insertFrag(this[i], args[a], "prepend");
      }
      return this;
    },
    after: function(){
      var args = arguments;
      for (var i = 0; i < this.length; i++) {
        for (var a = args.length - 1; a >= 0; a--) insertFrag(this[i], args[a], "after");
      }
      return this;
    },
    before: function(){
      var args = arguments;
      for (var i = 0; i < this.length; i++) {
        for (var a = 0; a < args.length; a++) insertFrag(this[i], args[a], "before");
      }
      return this;
    },
    attr: function(k, v){
      if (v === undefined && typeof k === "string") return this[0] && typeof this[0].getAttribute === "function" ? this[0].getAttribute(k) : undefined;
      var map = typeof k === "object" ? k : null;
      for (var i = 0; i < this.length; i++) {
        var el = this[i];
        if (!el || typeof el.setAttribute !== "function") continue;
        if (map) { Object.keys(map).forEach(function(key){ el.setAttribute(key, String(map[key])); }); }
        else el.setAttribute(k, String(v));
      }
      return this;
    },
    removeAttr: function(k){
      for (var i = 0; i < this.length; i++) if (this[i] && typeof this[i].removeAttribute === "function") this[i].removeAttribute(k);
      return this;
    },
    prop: function(k, v){
      if (v === undefined && typeof k === "string") return this[0] ? this[0][k] : undefined;
      for (var i = 0; i < this.length; i++) if (this[i]) this[i][k] = v;
      return this;
    },
    css: function(k, v){
      if (v === undefined && typeof k === "string") {
        if (!this[0]) return "";
        try { return (typeof getComputedStyle === "function" ? getComputedStyle(this[0])[k] : "") || this[0].style[k] || ""; } catch (_) { return ""; }
      }
      var map = typeof k === "object" ? k : null;
      for (var i = 0; i < this.length; i++) {
        var st = this[i] && this[i].style;
        if (!st) continue;
        if (map) { Object.keys(map).forEach(function(key){ st[key] = String(map[key]); }); }
        else st[k] = String(v);
      }
      return this;
    },
    addClass: function(cls){
      var list = String(cls || "").split(/\\s+/).filter(Boolean);
      for (var i = 0; i < this.length; i++) {
        var el = this[i];
        if (el && el.classList) for (var j = 0; j < list.length; j++) el.classList.add(list[j]);
      }
      return this;
    },
    removeClass: function(cls){
      var list = String(cls || "").split(/\\s+/).filter(Boolean);
      for (var i = 0; i < this.length; i++) {
        var el = this[i];
        if (el && el.classList) for (var j = 0; j < list.length; j++) el.classList.remove(list[j]);
      }
      return this;
    },
    toggleClass: function(cls, force){
      var list = String(cls || "").split(/\\s+/).filter(Boolean);
      for (var i = 0; i < this.length; i++) {
        if (!this[i] || !this[i].classList) continue;
        for (var j = 0; j < list.length; j++) {
          if (force === undefined) this[i].classList.toggle(list[j]);
          else this[i].classList.toggle(list[j], Boolean(force));
        }
      }
      return this;
    },
    hasClass: function(cls){
      for (var i = 0; i < this.length; i++) if (this[i] && this[i].classList && this[i].classList.contains(cls)) return true;
      return false;
    },
    show: function(){
      for (var i = 0; i < this.length; i++) if (this[i] && this[i].style) this[i].style.display = this[i].__tv3PrevDisplay || "";
      scheduleMeasure();
      return this;
    },
    hide: function(){
      for (var i = 0; i < this.length; i++) {
        if (this[i] && this[i].style) {
          if (this[i].style.display && this[i].style.display !== "none") this[i].__tv3PrevDisplay = this[i].style.display;
          this[i].style.display = "none";
        }
      }
      scheduleMeasure();
      return this;
    },
    toggle: function(force){
      for (var i = 0; i < this.length; i++) {
        var el = this[i];
        if (!el || !el.style) continue;
        var hidden = el.style.display === "none";
        var wantShow = force !== undefined ? Boolean(force) : hidden;
        if (wantShow) el.style.display = el.__tv3PrevDisplay || "";
        else {
          if (el.style.display && el.style.display !== "none") el.__tv3PrevDisplay = el.style.display;
          el.style.display = "none";
        }
      }
      scheduleMeasure();
      return this;
    },
    fadeIn: function(_d, cb){ this.show(); if (typeof cb === "function") cb(); return this; },
    fadeOut: function(_d, cb){ this.hide(); if (typeof cb === "function") cb(); return this; },
    slideDown: function(_d, cb){ this.show(); if (typeof cb === "function") cb(); return this; },
    slideUp: function(_d, cb){ this.hide(); if (typeof cb === "function") cb(); return this; },
    slideToggle: function(_d, cb){ this.toggle(); if (typeof cb === "function") cb(); return this; },
    data: function(k, v){
      if (!jqDataMap) return v === undefined ? undefined : this;
      if (v === undefined && typeof k === "string") {
        var el = this[0]; if (!el) return undefined;
        var bag = jqDataMap.get(el);
        if (bag && k in bag) return bag[k];
        return el.dataset ? el.dataset[k] : undefined;
      }
      for (var i = 0; i < this.length; i++) {
        var bag2 = jqDataMap.get(this[i]) || {};
        bag2[k] = v;
        jqDataMap.set(this[i], bag2);
      }
      return this;
    },
    on: function(events, selOrFn, fn){
      var selector = typeof selOrFn === "string" ? selOrFn : null;
      var handler = typeof selOrFn === "function" ? selOrFn : fn;
      if (typeof handler !== "function") return this;
      var evNames = String(events || "").split(/\\s+/).filter(Boolean);
      for (var i = 0; i < this.length; i++) {
        var el = this[i];
        if (!el || typeof el.addEventListener !== "function") continue;
        var list = jqEventMap ? (jqEventMap.get(el) || []) : [];
        evNames.forEach(function(evFull){
          var ev = evFull.split(".")[0];
          var wrapped = function(e){
            if (selector) {
              var hit = e.target && typeof e.target.closest === "function" ? e.target.closest(selector) : null;
              if (!hit || (el !== document && el !== window && typeof el.contains === "function" && !el.contains(hit))) return;
              handler.call(hit, e);
            } else {
              handler.call(el, e);
            }
          };
          el.addEventListener(ev, wrapped);
          list.push({ ev: ev, evFull: evFull, fn: handler, wrapped: wrapped });
        });
        if (jqEventMap) jqEventMap.set(el, list);
      }
      return this;
    },
    off: function(events, fn){
      var evNames = events ? String(events).split(/\\s+/).filter(Boolean) : null;
      for (var i = 0; i < this.length; i++) {
        var el = this[i];
        if (!el || !jqEventMap) continue;
        var list = jqEventMap.get(el) || [];
        var keep = [];
        for (var j = 0; j < list.length; j++) {
          var rec = list[j];
          var matchEv = !evNames || evNames.some(function(n){ return rec.evFull === n || rec.ev === n || rec.evFull.indexOf(n + ".") === 0; });
          var matchFn = !fn || rec.fn === fn;
          if (matchEv && matchFn) {
            if (typeof el.removeEventListener === "function") el.removeEventListener(rec.ev, rec.wrapped);
          } else {
            keep.push(rec);
          }
        }
        jqEventMap.set(el, keep);
      }
      return this;
    },
    one: function(events, fn){
      var self = this;
      return this.on(events, function(e){ self.off(events); return fn && fn.call(this, e); });
    },
    click: function(fn){ return typeof fn === "function" ? this.on("click", fn) : this.trigger("click"); },
    change: function(fn){ return typeof fn === "function" ? this.on("change", fn) : this.trigger("change"); },
    trigger: function(ev){
      for (var i = 0; i < this.length; i++) {
        if (this[i] && typeof this[i].dispatchEvent === "function" && typeof Event !== "undefined") {
          try { this[i].dispatchEvent(new Event(ev, { bubbles: true, cancelable: true })); } catch (_) {}
        }
      }
      return this;
    },
    ready: function(fn){ subscribeCompatReady(fn); return this; }
  };
  var jq = function(sel, ctx){ return new JQ(sel, ctx); };
  jq.fn = JQ.prototype;
  window.$ = window.jQuery = jq;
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

function sendUserMessage(text, replace){
  var cleaned = String(text || "").trim();
  if (cleaned) postHost({ op: "send", text: cleaned, replace: Boolean(replace) });
}
window.sendUserMessage = sendUserMessage;

// Virtual #send_textarea / #send_but bridge for ST option cards (e.g. Meowssiah)
(function installVirtualComposerBridge(){
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  var origGetById = document.getElementById.bind(document);
  var virtualInput = null;
  var virtualSendBtn = null;
  var pendingSendTimer = 0;

  function ensureVirtualInput(){
    if (virtualInput) return virtualInput;
    try {
      virtualInput = document.createElement("textarea");
      virtualInput.id = "__tv3_virtual_send_textarea";
      virtualInput.style.display = "none";
    } catch (_) {
      virtualInput = {
        value: "",
        focus: function(){},
        setSelectionRange: function(){},
        addEventListener: function(){},
        dispatchEvent: function(){ return true; }
      };
    }
    var scheduleFill = function(){
      if (pendingSendTimer) clearTimeout(pendingSendTimer);
      pendingSendTimer = setTimeout(function(){
        pendingSendTimer = 0;
        var val = String(virtualInput.value || "").trim();
        if (val) sendUserMessage(val, true);
      }, 0);
    };
    if (typeof virtualInput.addEventListener === "function") {
      virtualInput.addEventListener("input", scheduleFill);
      virtualInput.addEventListener("change", scheduleFill);
    }
    return virtualInput;
  }

  function ensureVirtualSendBtn(){
    if (virtualSendBtn) return virtualSendBtn;
    virtualSendBtn = {
      click: function(){
        if (pendingSendTimer) { clearTimeout(pendingSendTimer); pendingSendTimer = 0; }
        var val = virtualInput ? String(virtualInput.value || "").trim() : "";
        if (val) sendUserMessage(val, true);
      }
    };
    return virtualSendBtn;
  }

  try {
    document.getElementById = function(id){
      var real = origGetById(id);
      if (real) return real;
      if (id === "send_textarea") return ensureVirtualInput();
      if (id === "send_but") return ensureVirtualSendBtn();
      return null;
    };
  } catch (_) {}
})();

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
  getLastMessageId: function(){ return 0; },
  getCurrentMessageId: function(){ return 0; },
  substitudeMacros: substituteParams,
  substituteParams: substituteParams
};

// Top-level TavernHelper / ST globals expected directly by ST / MVU / ERA card scripts
window.getAllVariables = window.TavernHelper.getAllVariables;
window.getVariables = window.TavernHelper.getVariables;
window.replaceVariables = window.TavernHelper.replaceVariables;
window.insertOrAssignVariables = window.TavernHelper.insertOrAssignVariables;
window.updateVariablesWith = window.TavernHelper.updateVariablesWith;
window.deleteVariable = window.TavernHelper.deleteVariable;
window.getChatMessages = window.TavernHelper.getChatMessages;
window.getLastMessageId = window.TavernHelper.getLastMessageId;
window.getCurrentMessageId = window.TavernHelper.getCurrentMessageId;
window.substituteParams = substituteParams;
window.substitudeMacros = substituteParams;
window.waitGlobalInitialized = function(name){
  var key = String(name || "").trim();
  if (!key || window[key] !== undefined) return Promise.resolve(window[key]);
  return new Promise(function(resolve){
    var tries = 0;
    var timer = setInterval(function(){
      tries++;
      if (window[key] !== undefined || tries >= 60) {
        clearInterval(timer);
        resolve(window[key]);
      }
    }, 50);
  });
};
window.errorCatched = function(fn){
  if (typeof fn !== "function") return fn;
  return function(){
    try {
      var res = fn.apply(this, arguments);
      if (res && typeof res.catch === "function") {
        return res.catch(function(err){ try { console.warn("[tv3-card]", err); } catch (_) {} });
      }
      return res;
    } catch (err) {
      try { console.warn("[tv3-card]", err); } catch (_) {}
      return undefined;
    }
  };
};
if (!window.toastr) {
  window.toastr = { info: function(){}, success: function(){}, warning: function(){}, error: function(){} };
}
stContext.sendMessageAsUser = function(text){ sendUserMessage(text, false); };
stContext.executeSlashCommandsWithOptions = function(cmd){ return Promise.resolve(triggerSlash(cmd)); };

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

// Receive host live variable pushes & card-internal resizeIframe messages
window.addEventListener("message", function(ev){
  var d = ev && ev.data;
  if (!d || typeof d !== "object") return;
  if (d.type === "resizeIframe" && typeof d.height === "number" && Number.isFinite(d.height) && d.height > 0) {
    postHost({ op: "height", h: Math.ceil(d.height) });
    return;
  }
  if (d.__tvHudHost !== BOOT.uid) return;
  if (d.op === "vars" && isObj(d.vars)) {
    stateStore.stat_data = isObj(d.vars.stat_data) ? clone(d.vars.stat_data) : clone(d.vars);
    chatMessages[0].variables = [clone(stateStore)];
    eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, clone(stateStore));
    eventEmit("era:writeDone", clone(stateStore.stat_data));
    eventEmit(tavernEvents.MESSAGE_UPDATED, 0);
  }
});

// 6. Rewrite min-height:*vh / height:*vh rules so iframe height converges cleanly.
// height:100vh containers otherwise clamp content to the CURRENT iframe height
// (120px initial), so the HUD only ever shows a small segment on slow WebViews.
function rewriteViewportHeights(){
  try {
    var styles = document.querySelectorAll("style");
    for (var i = 0; i < styles.length; i++) {
      var el = styles[i];
      var css = el.textContent || "";
      if (/(^|[^-\\w])height\\s*:\\s*\\d+(?:\\.\\d+)?(?:d|l|s)?vh/i.test(css)) {
        el.textContent = css.replace(/(^|[^-\\w])height\\s*:\\s*\\d+(?:\\.\\d+)?(?:d|l|s)?vh/gi, "$1height:auto");
      }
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

// 6b. Mobile compatibility (ST-style): ensure a device-width viewport meta.
// Width overflow is handled HOST-side (transform scale on the iframe) so that
// absolutely-positioned decorations (date stamps etc.) scale with the card
// instead of being clipped at the iframe edge.
function ensureViewportMeta(){
  try {
    if (!document.querySelector('meta[name="viewport"]')) {
      var m = document.createElement("meta");
      m.name = "viewport";
      m.content = "width=device-width, initial-scale=1";
      (document.head || document.documentElement).appendChild(m);
    }
  } catch (_) {}
}

// 7. Convergent height measurement & reporting
var lastSentH = 0;
var lastSentW = 0;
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
    // Natural layout width (unscaled): host scales the whole frame down when
    // the card is wider than the iframe (fixed-width ST cards, absolute badges).
    var w = Math.max(
      b.scrollWidth || 0,
      d.scrollWidth || 0,
      Math.ceil(b.getBoundingClientRect().width || 0)
    );
    if (h > 0 && (Math.abs(h - lastSentH) >= 1 || Math.abs(w - lastSentW) >= 1)) {
      lastSentH = h;
      lastSentW = w;
      postHost({ op: "height", h: h, w: w });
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
  ensureViewportMeta();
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
  // Late re-measures: slow mobile WebViews finish fonts/sections after first paint.
  window.setTimeout(reportHeight, 1200);
  window.setTimeout(reportHeight, 2800);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
} else {
  onDomReady();
}
window.addEventListener("load", function(){
  ensureViewportMeta();
  rewriteViewportHeights();
  reportHeight();
  eventEmit(mvuEvents.VARIABLE_INITIALIZED, clone(stateStore));
});
window.addEventListener("resize", function(){
  scheduleMeasure();
});
})();</script>`
}

export interface ConvergentHeightState {
  isFloat: boolean
  curHeight: number
  lastSmallDelta: number
  steadyHits: number
  locked: boolean
  /** When the small-delta lock engaged; auto-expires so slow legitimate growth is not stuck. */
  lockedAt?: number
  /** Host-side transform scale applied when the card is wider than the iframe. */
  scale?: number
  frame: { style: { height: string; marginBottom?: string } }
}

/**
 * Convergent height update with (1, 40] repeating-delta lock (permanently fixes issue #18).
 * The lock auto-expires after 1.5 s: viewport feedback loops repeat within milliseconds,
 * while slow mobile WebViews grow content in small steps over seconds — those must not
 * be locked out (HUD "only a small segment" bug on phones).
 */
export function applyConvergentHeight(rec: ConvergentHeightState, rawH: number): void {
  if (rec.isFloat) return
  if (!Number.isFinite(rawH) || rawH <= 0) return
  const want = Math.max(48, Math.min(Math.ceil(rawH), 4000))
  const cur = rec.curHeight
  const delta = want - cur

  const applyHeight = (h: number): void => {
    rec.curHeight = h
    rec.frame.style.height = `${h}px`
    // When the frame is transform-scaled to fit a narrow iframe, its layout box
    // is still the natural height; collapse it to the visual height so the
    // surrounding card doesn't reserve empty space.
    const k = rec.scale
    if (typeof k === 'number' && k > 0 && k < 1) {
      rec.frame.style.marginBottom = `-${Math.round(h * (1 - k))}px`
    } else if (rec.frame.style.marginBottom) {
      rec.frame.style.marginBottom = ''
    }
  }

  if (Math.abs(delta) <= 1) return

  // Always allow shrinking and large structural jumps (> 40px), unlocking steady state
  if (delta < 0 || delta > 40) {
    rec.locked = false
    rec.steadyHits = 0
    rec.lastSmallDelta = 0
    applyHeight(want)
    return
  }

  // Small positive delta in (1, 40]: detect repeating scrollbar/padding offset feedback loop
  if (rec.locked) {
    if (typeof rec.lockedAt === 'number' && Date.now() - rec.lockedAt > 1500) {
      rec.locked = false
      rec.steadyHits = 0
      rec.lastSmallDelta = 0
    } else {
      return
    }
  }
  if (rec.lastSmallDelta > 0 && Math.abs(delta - rec.lastSmallDelta) <= 1) {
    rec.steadyHits += 1
    if (rec.steadyHits >= 2) {
      rec.locked = true
      rec.lockedAt = Date.now()
      return
    }
  } else {
    rec.lastSmallDelta = delta
    rec.steadyHits = 1
  }

  applyHeight(want)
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
