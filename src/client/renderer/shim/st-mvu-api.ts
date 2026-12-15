/**
 * Sandboxed card runtime — shared variable store, SillyTavern, TavernHelper & Mvu facades.
 */

export const SHIM_ST_MVU_API = `// 4. Shared variable state ({ stat_data }) + path helpers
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

function fillUserMessage(text, replace){
  var cleaned = String(text || "").trim();
  if (cleaned) postHost({ op: "fill", text: cleaned, replace: replace !== false });
}

// Virtual #send_textarea / #send_but bridge for ST option cards & interactive startup homepages
(function installVirtualComposerBridge(){
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  var origGetById = document.getElementById.bind(document);
  var origQuerySelector = typeof document.querySelector === "function" ? document.querySelector.bind(document) : null;
  var virtualInput = null;
  var virtualSendBtn = null;
  var pendingFillTimer = 0;

  function ensureVirtualInput(){
    if (virtualInput) return virtualInput;
    try {
      virtualInput = document.createElement("textarea");
      virtualInput.id = "__tv3_virtual_send_textarea";
      virtualInput.style.display = "none";
    } catch (_) {
      virtualInput = {
        tagName: "TEXTAREA",
        value: "",
        focus: function(){},
        setSelectionRange: function(){},
        addEventListener: function(){},
        dispatchEvent: function(){ return true; }
      };
    }
    var scheduleFill = function(){
      if (pendingFillTimer) clearTimeout(pendingFillTimer);
      pendingFillTimer = setTimeout(function(){
        pendingFillTimer = 0;
        var val = String(virtualInput.value || "").trim();
        if (val) fillUserMessage(val, true);
      }, 60);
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
      tagName: "BUTTON",
      click: function(){
        if (pendingFillTimer) { clearTimeout(pendingFillTimer); pendingFillTimer = 0; }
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
      if (id === "send_but" || id === "send_button") return ensureVirtualSendBtn();
      return null;
    };
  } catch (_) {}

  if (origQuerySelector) {
    try {
      document.querySelector = function(sel){
        var real = origQuerySelector(sel);
        if (real) return real;
        var s = String(sel || "").trim();
        if (
          s === "#send_textarea" ||
          s === "textarea#send_textarea" ||
          s === "textarea.mdHotkeys"
        ) {
          return ensureVirtualInput();
        }
        if (
          s === "#send_but" ||
          s === "#send_button" ||
          s === "div#send_but" ||
          s === "button#send_but"
        ) {
          return ensureVirtualSendBtn();
        }
        return null;
      };
    } catch (_) {}
  }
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
};`
