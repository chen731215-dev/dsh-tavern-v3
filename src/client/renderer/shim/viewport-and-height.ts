/**
 * Sandboxed card runtime — host message handler, vh rewrite & convergent height observer.
 */

export const SHIM_VIEWPORT_AND_HEIGHT = `// 5b. Audio autoplay guard (historical turns) + single-active-BGM coordination
var lastUserGestureAt = 0;
var trackedAudios = [];
function markUserGesture(){ lastUserGestureAt = Date.now(); }
try {
  document.addEventListener("pointerdown", markUserGesture, true);
  document.addEventListener("click", markUserGesture, true);
  document.addEventListener("keydown", markUserGesture, true);
  document.addEventListener("touchstart", markUserGesture, true);
} catch (_) {}

function trackAudioEl(el){
  if (!el) return;
  if (trackedAudios.indexOf(el) === -1) {
    trackedAudios.push(el);
    if (trackedAudios.length > 24) trackedAudios.shift();
  }
}

function isAudioAutoplayBlocked(){
  return BOOT.allowAutoplay === false && (Date.now() - lastUserGestureAt > 1200);
}

function pauseAllLocalAudio(){
  try {
    var list = document.querySelectorAll("audio");
    for (var i = 0; i < list.length; i++) {
      try { list[i].pause(); } catch (_) {}
    }
  } catch (_) {}
  for (var j = 0; j < trackedAudios.length; j++) {
    try { trackedAudios[j].pause(); } catch (_) {}
  }
}

try {
  if (typeof HTMLMediaElement !== "undefined" && HTMLMediaElement.prototype && typeof HTMLMediaElement.prototype.play === "function") {
    var origMediaPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function(){
      if (this && this.tagName === "AUDIO") {
        trackAudioEl(this);
        if (isAudioAutoplayBlocked()) {
          try { this.removeAttribute("autoplay"); this.pause(); } catch (_) {}
          return Promise.resolve();
        }
        postHost({ op: "audio-play" });
      }
      return origMediaPlay.apply(this, arguments);
    };
  }
} catch (_) {}

try {
  document.addEventListener("play", function(ev){
    var t = ev && ev.target;
    if (!t || t.tagName !== "AUDIO") return;
    trackAudioEl(t);
    if (isAudioAutoplayBlocked()) {
      try { t.removeAttribute("autoplay"); t.pause(); } catch (_) {}
      return;
    }
    postHost({ op: "audio-play" });
  }, true);
} catch (_) {}

// Receive host live variable pushes & card-internal resizeIframe messages
window.addEventListener("message", function(ev){
  var d = ev && ev.data;
  if (!d || typeof d !== "object") return;
  if (d.type === "resizeIframe" && typeof d.height === "number" && Number.isFinite(d.height) && d.height > 0) {
    postHost({ op: "height", h: Math.ceil(d.height) });
    return;
  }
  if (d.__tvHudHost !== BOOT.uid) return;
  if (d.op === "pause-audio") {
    pauseAllLocalAudio();
    return;
  }
  if (d.op === "vars" && isObj(d.vars)) {
    stateStore.stat_data = isObj(d.vars.stat_data) ? clone(d.vars.stat_data) : clone(d.vars);
    chatMessages[0].variables = [clone(stateStore)];
    eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, clone(stateStore));
    eventEmit("era:writeDone", buildEraWriteDoneDetail());
    eventEmit(tavernEvents.MESSAGE_UPDATED, 0);
    return;
  }
  if (d.op === "measure") {
    lastSentH = 0;
    lastSentW = 0;
    scheduleMeasure();
    window.setTimeout(scheduleMeasure, 80);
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
      var next = css
        .replace(/(^|[^-\\w])height\\s*:\\s*\\d+(?:\\.\\d+)?(?:d|l|s)?vh/gi, "$1height:auto")
        .replace(/(^|[^-\\w])min-height\\s*:\\s*\\d+(?:\\.\\d+)?(?:d|l|s)?vh/gi, "$1min-height:0");
      if (next !== css) {
        el.textContent = next;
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
  eventEmit("era:writeDone", buildEraWriteDoneDetail());
});
window.addEventListener("resize", function(){
  scheduleMeasure();
});`
