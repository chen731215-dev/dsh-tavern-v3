/**
 * Sandboxed card runtime — compact Lodash (_) & jQuery ($) compatibility layer.
 */

export const SHIM_LODASH_JQUERY = `// 2b. Compact Lodash (_) shim (only installed if window._ is absent)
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
}`
