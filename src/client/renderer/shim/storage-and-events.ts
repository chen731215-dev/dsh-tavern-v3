/**
 * Sandboxed card runtime — storage shim, host postMessage bridge & event bus.
 */

export const SHIM_STORAGE_SETUP = `function postHost(payload){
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
}`

export const SHIM_EVENT_BUS = `// 3. Event bus (global ST / TavernHelper / Mvu compatible)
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
function buildEraWriteDoneDetail(){
  var raw = (typeof stateStore !== "undefined" && isObj(stateStore.stat_data))
    ? stateStore.stat_data
    : (isObj(BOOT.statData) ? BOOT.statData : {});
  var clean = clone(raw);
  var detail = isObj(clean) ? clone(clean) : {};
  detail.statWithoutMeta = clone(clean);
  detail.stat = clone(clean);
  detail.stat_data = clone(clean);
  return detail;
}
function eventEmit(ev){
  var args = Array.prototype.slice.call(arguments, 1);
  if (ev === "era:requestWriteDone" || ev === "era:forceSync") {
    postHost({ op: "ready" });
    eventEmit("era:writeDone", buildEraWriteDoneDetail());
    return;
  }
  if (ev === "era:getCurrentVars") {
    postHost({ op: "ready" });
    var snap = buildEraWriteDoneDetail();
    eventEmit("era:queryResult", {
      queryType: "getCurrentVars",
      result: { statWithoutMeta: snap.statWithoutMeta, stat: snap.stat }
    });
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
window.eventClearAllEvents = eventClearAllEvents;`
