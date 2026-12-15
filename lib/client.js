// dsh-tavern v3.6.0 — Client bundle (built from src/client + src/core)
window.__ModuleLoader__.load({
  id: "dsh-tavern",
  factory: function(require) {
    var module = { exports: {} };
    var exports = module.exports;
'use strict';

var jsxRuntime = require('react/jsx-runtime');
var react = require('react');
var reactDom = require('react-dom');

/**
 * Typed HTTP API client over `/api/tavern/...` aligned 100% with `src/host/routes.ts`
 * and `src/core/api-contract.ts`.
 */
const API_BASE = '/api/tavern';
function formatHttpError(status, serverMsg) {
    if (serverMsg && serverMsg.trim())
        return serverMsg.trim();
    if (status === 408)
        return '保存请求超时，请重试';
    if (status === 413)
        return '上传文件体积超出上限，建议压缩图片或分批导入';
    if (status === 404)
        return '未找到对应资源（可能已被删除），请刷新后重试';
    if (status === 502 || status === 504)
        return '上游模型服务响应异常或超时，请检查 API 地址、密钥与网络';
    if (status >= 500)
        return `酒馆本地服务内部错误 (${status})，请查看 plugin.log`;
    return `请求失败 (HTTP ${status})`;
}
const DEFAULT_TIMEOUT_MS = 18_000;
const LONG_TIMEOUT_MS = 90_000;
const IMAGE_GEN_TIMEOUT_MS = 300_000;
const VIDEO_GEN_TIMEOUT_MS = 600_000;
async function request(path, init) {
    const headers = {
        Accept: 'application/json',
    };
    if (init?.body !== undefined) {
        headers['Content-Type'] = 'application/json';
    }
    const isVideoGen = /\/comfyui\/video\b/i.test(path);
    const isImageGen = /\/comfyui\/(?:generate|edit)\b/i.test(path);
    const isLongOp = /\/(?:summarize|compact|import|migrate-legacy|aux-llm|st-extensions\/(?:install\/|[^/]+\/update)|comfyui\/(?:storyboard|save-composite))\b/i.test(path);
    const timeoutMs = isVideoGen
        ? VIDEO_GEN_TIMEOUT_MS
        : isImageGen
            ? IMAGE_GEN_TIMEOUT_MS
            : isLongOp
                ? LONG_TIMEOUT_MS
                : DEFAULT_TIMEOUT_MS;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller && !init?.signal
        ? window.setTimeout(() => controller.abort(), timeoutMs)
        : undefined;
    let res;
    try {
        res = await fetch(`${API_BASE}${path}`, {
            credentials: 'same-origin',
            ...init,
            ...(controller && !init?.signal ? { signal: controller.signal } : {}),
            headers: {
                ...headers,
                ...init?.headers,
            },
        });
    }
    catch (err) {
        if (timer !== undefined)
            window.clearTimeout(timer);
        const raw = err instanceof Error ? err.message : String(err);
        if (/abort/i.test(raw) || (err instanceof DOMException && err.name === 'AbortError')) {
            throw new Error('请求超时，请重试（若持续超时请重启 DSH 或查看 plugin.log）');
        }
        throw new Error('无法连接到 DSH 本地酒馆服务，请确认 DSH 正在运行或刷新页面');
    }
    let text;
    try {
        text = await res.text();
    }
    catch (err) {
        if (timer !== undefined)
            window.clearTimeout(timer);
        const raw = err instanceof Error ? err.message : String(err);
        if (/abort/i.test(raw)) {
            throw new Error('读取服务响应超时，请重试');
        }
        throw new Error('读取酒馆服务响应失败，请重试');
    }
    finally {
        if (timer !== undefined)
            window.clearTimeout(timer);
    }
    let parsed = null;
    try {
        parsed = text ? JSON.parse(text) : null;
    }
    catch {
        throw new Error(formatHttpError(res.status, `接口返回非 JSON 响应 (${res.status})`));
    }
    if (!res.ok || !parsed || !parsed.ok) {
        const serverMsg = parsed && !parsed.ok && parsed.error ? parsed.error : undefined;
        throw new Error(formatHttpError(res.status, serverMsg));
    }
    return parsed.data;
}
function enc(id) {
    return encodeURIComponent(id);
}
const api = {
    // Bootstrap & Environment
    bootstrap() {
        return request('/bootstrap');
    },
    listProviders() {
        return request('/providers');
    },
    listSessions() {
        return request('/sessions');
    },
    getSessionDetail(sid) {
        return request(`/sessions/${enc(sid)}`);
    },
    updateSessionBinding(sid, patch) {
        return request(`/sessions/${enc(sid)}/binding`, {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    // Character Cards
    createCard(card) {
        return request('/cards', {
            method: 'POST',
            body: JSON.stringify(card),
        });
    },
    updateCard(id, patch) {
        return request(`/cards/${enc(id)}`, {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    deleteCard(id) {
        return request(`/cards/${enc(id)}`, {
            method: 'DELETE',
        });
    },
    importCard(req) {
        return request('/cards/import', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    importCardFromUrl(req) {
        return request('/cards/import-url', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    exportCardUrl(id) {
        return `${API_BASE}/cards/${enc(id)}/export?raw=1`;
    },
    // Worldbooks
    createWorldbook(book) {
        return request('/worldbooks', {
            method: 'POST',
            body: JSON.stringify(book),
        });
    },
    updateWorldbook(id, patch) {
        return request(`/worldbooks/${enc(id)}`, {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    updateWorldbookMeta(id, patch) {
        return request(`/worldbooks/${enc(id)}/meta`, {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    updateWorldbookEntry(bookId, entryId, patch) {
        return request(`/worldbooks/${enc(bookId)}/entries/${enc(entryId)}`, {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    deleteWorldbook(id) {
        return request(`/worldbooks/${enc(id)}`, {
            method: 'DELETE',
        });
    },
    importWorldbook(json, name) {
        let body;
        if (typeof json === 'string') {
            try {
                body = { data: JSON.parse(json.replace(/^\uFEFF/, '')), name };
            }
            catch {
                body = { jsonText: json, name };
            }
        }
        else {
            body = { data: json, name };
        }
        return request('/worldbooks/import', {
            method: 'POST',
            body: JSON.stringify(body),
        });
    },
    exportWorldbookUrl(id) {
        return `${API_BASE}/worldbooks/${enc(id)}/export?raw=1`;
    },
    // Writing Presets
    createPreset(preset) {
        return request('/presets', {
            method: 'POST',
            body: JSON.stringify(preset),
        });
    },
    updatePreset(id, patch) {
        return request(`/presets/${enc(id)}`, {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    deletePreset(id) {
        return request(`/presets/${enc(id)}`, {
            method: 'DELETE',
        });
    },
    importPreset(json, name) {
        let body;
        if (typeof json === 'string') {
            try {
                body = { data: JSON.parse(json.replace(/^\uFEFF/, '')), name };
            }
            catch {
                body = { jsonText: json, name };
            }
        }
        else {
            body = { data: json, name };
        }
        return request('/presets/import', {
            method: 'POST',
            body: JSON.stringify(body),
        });
    },
    // Player Personas
    createPersona(persona) {
        return request('/personas', {
            method: 'POST',
            body: JSON.stringify(persona),
        });
    },
    updatePersona(id, patch) {
        return request(`/personas/${enc(id)}`, {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    deletePersona(id) {
        return request(`/personas/${enc(id)}`, {
            method: 'DELETE',
        });
    },
    // Regex Rules
    createRegex(rule) {
        return request('/regex', {
            method: 'POST',
            body: JSON.stringify(rule),
        });
    },
    updateRegex(id, patch) {
        return request(`/regex/${enc(id)}`, {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    deleteRegex(id) {
        return request(`/regex/${enc(id)}`, {
            method: 'DELETE',
        });
    },
    testRegex(rule, sample) {
        const mode = rule.promptOnly && !rule.markdownOnly ? 'prompt' : 'display';
        const placement = Array.isArray(rule.placement) && rule.placement.length > 0 ? rule.placement[0] : 2;
        return request('/regex/test', {
            method: 'POST',
            body: JSON.stringify({
                rule: { ...rule, disabled: false },
                text: sample,
                mode,
                placement,
            }),
        });
    },
    // Global Config, DSH Preset Sync, Migration & Backup
    updateConfig(patch) {
        return request('/config', {
            method: 'POST',
            body: JSON.stringify(patch),
        });
    },
    syncDshPreset(enabled) {
        return request('/dsh-preset/sync', {
            method: 'POST',
            body: JSON.stringify({ enabled }),
        });
    },
    cleanLegacyDshPresets() {
        return request('/dsh-preset/clean-legacy', {
            method: 'POST',
            body: JSON.stringify({}),
        });
    },
    migrateLegacy() {
        return request('/migrate-legacy', {
            method: 'POST',
            body: JSON.stringify({}),
        });
    },
    backupUrl() {
        return `${API_BASE}/backup`;
    },
    getBackup() {
        return request('/backup');
    },
    exportLibraryBundle() {
        return request('/bundle/export');
    },
    importLibraryBundle(req) {
        return request('/bundle/import', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    exportSessionArchive(sid) {
        return request(`/sessions/${enc(sid)}/archive`);
    },
    importSessionArchive(sid, req) {
        return request(`/sessions/${enc(sid)}/archive`, {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    // Session Variables, Memory & Greetings
    editSessionVariables(sid, req) {
        return request(`/sessions/${enc(sid)}/variables`, {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    addMemory(sid, content) {
        return request(`/sessions/${enc(sid)}/memory`, {
            method: 'POST',
            body: JSON.stringify({ content, source: 'manual' }),
        });
    },
    deleteMemory(sid, itemId) {
        return request(`/sessions/${enc(sid)}/memory/${enc(itemId)}`, {
            method: 'DELETE',
        });
    },
    summarizeMemory(sid) {
        return request(`/sessions/${enc(sid)}/memory/summarize`, {
            method: 'POST',
            body: JSON.stringify({}),
        });
    },
    compactMemory(sid, req = {}) {
        return request(`/sessions/${enc(sid)}/memory/compact`, {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    getSessionInspector(sid) {
        return request(`/sessions/${enc(sid)}/inspector`);
    },
    getSessionStreamStatus(sid) {
        return request(`/sessions/${enc(sid)}/stream-status`);
    },
    dismissSessionStreamStatus(sid, diagId) {
        const qs = diagId ? `?id=${encodeURIComponent(diagId)}` : '';
        return request(`/sessions/${enc(sid)}/stream-status${qs}`, { method: 'DELETE' });
    },
    clearSessionInspector(sid) {
        return request(`/sessions/${enc(sid)}/inspector`, {
            method: 'DELETE',
        });
    },
    runInspectorLab(req) {
        return request('/inspector/lab', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    // Local ComfyUI Illustration & Session Gallery
    getComfyUiStatus(baseUrl) {
        const qs = baseUrl ? `?baseUrl=${encodeURIComponent(baseUrl)}` : '';
        return request(`/comfyui/status${qs}`);
    },
    generateComfyUiImage(req) {
        return request('/comfyui/generate', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    editComfyUiImage(req) {
        return request('/comfyui/edit', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    generateComfyUiVideo(req) {
        return request('/comfyui/video', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    buildComfyUiStoryboard(req) {
        return request('/comfyui/storyboard', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    saveComfyUiComposite(req) {
        return request('/comfyui/save-composite', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    getSessionLatestParagraphs(sid) {
        return request(`/sessions/${enc(sid)}/latest-paragraphs`);
    },
    getSessionGallery(sid) {
        return request(`/sessions/${enc(sid)}/gallery`);
    },
    deleteSessionGalleryImage(sid, imageId) {
        return request(`/sessions/${enc(sid)}/gallery/${enc(imageId)}`, { method: 'DELETE' });
    },
    prepareGreeting(sid, req) {
        return request(`/sessions/${enc(sid)}/greeting`, {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    // Macros & Render Preview
    evalMacros(req) {
        return request('/macros/eval', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    renderPreview(req) {
        return request('/render', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    // Extension Compatibility API (`/api/tavern/ext/*`)
    getExtCapabilities() {
        return request('/ext/capabilities');
    },
    getExtSessionContext(sid, maxMessages = 20) {
        return request(`/ext/sessions/${enc(sid)}/context?maxMessages=${encodeURIComponent(String(maxMessages))}`);
    },
    listExtPrompts(sid) {
        return request(`/ext/sessions/${enc(sid)}/prompts`);
    },
    upsertExtPrompt(sid, req) {
        return request(`/ext/sessions/${enc(sid)}/prompts`, {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    deleteExtPrompt(sid, key) {
        return request(`/ext/sessions/${enc(sid)}/prompts/${enc(key)}`, { method: 'DELETE' });
    },
    clearExtPrompts(sid, namespace) {
        const qs = namespace ? `?namespace=${enc(namespace)}` : '';
        return request(`/ext/sessions/${enc(sid)}/prompts${qs}`, { method: 'DELETE' });
    },
    patchExtVariables(sid, req) {
        return request(`/ext/sessions/${enc(sid)}/variables/patch`, {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    getExtSessionData(sid, namespace) {
        return request(`/ext/sessions/${enc(sid)}/data/${enc(namespace)}`);
    },
    setExtSessionData(sid, namespace, data) {
        return request(`/ext/sessions/${enc(sid)}/data/${enc(namespace)}`, {
            method: 'POST',
            body: JSON.stringify({ data }),
        });
    },
    deleteExtSessionData(sid, namespace) {
        return request(`/ext/sessions/${enc(sid)}/data/${enc(namespace)}`, { method: 'DELETE' });
    },
    listExtGlobalNamespaces() {
        return request('/ext/settings');
    },
    getExtGlobalSettings(namespace) {
        return request(`/ext/settings/${enc(namespace)}`);
    },
    setExtGlobalSettings(namespace, data) {
        return request(`/ext/settings/${enc(namespace)}`, {
            method: 'POST',
            body: JSON.stringify({ data }),
        });
    },
    deleteExtGlobalSettings(namespace) {
        return request(`/ext/settings/${enc(namespace)}`, {
            method: 'DELETE',
        });
    },
    callExtAuxLlm(req) {
        return request('/ext/aux-llm', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    listExtWorldbooks(opts) {
        const params = new URLSearchParams();
        if (opts?.sessionId)
            params.set('sessionId', opts.sessionId);
        if (opts?.includeDisabled)
            params.set('includeDisabled', '1');
        const qs = params.toString() ? `?${params.toString()}` : '';
        return request(`/ext/worldbooks${qs}`);
    },
    getExtWorldbookEntries(bookId, includeDisabled = false) {
        const qs = includeDisabled ? '?includeDisabled=1' : '';
        return request(`/ext/worldbooks/${enc(bookId)}/entries${qs}`);
    },
    listExtTables(sid) {
        return request(`/ext/sessions/${enc(sid)}/tables`);
    },
    getExtTable(sid, tableId) {
        return request(`/ext/sessions/${enc(sid)}/tables/${enc(tableId)}`);
    },
    upsertExtTableMeta(sid, tableId, meta) {
        return request(`/ext/sessions/${enc(sid)}/tables/${enc(tableId)}`, {
            method: 'POST',
            body: JSON.stringify(meta),
        });
    },
    insertExtTableRow(sid, tableId, data, opts) {
        return request(`/ext/sessions/${enc(sid)}/tables/${enc(tableId)}/rows`, {
            method: 'POST',
            body: JSON.stringify({ data, ...opts }),
        });
    },
    updateExtTableRow(sid, tableId, rowId, patch, replace = false) {
        return request(`/ext/sessions/${enc(sid)}/tables/${enc(tableId)}/rows/${enc(rowId)}`, {
            method: 'POST',
            body: JSON.stringify({ patch, replace }),
        });
    },
    deleteExtTableRow(sid, tableId, rowId) {
        return request(`/ext/sessions/${enc(sid)}/tables/${enc(tableId)}/rows/${enc(rowId)}`, { method: 'DELETE' });
    },
    deleteExtTable(sid, tableId) {
        return request(`/ext/sessions/${enc(sid)}/tables/${enc(tableId)}`, { method: 'DELETE' });
    },
    // Extension Worldbook Write APIs
    createExtWorldbook(req) {
        return request('/ext/worldbooks', {
            method: 'POST',
            body: JSON.stringify(req),
        });
    },
    upsertExtWorldbookEntries(bookId, entries, replaceAll = false) {
        return request(`/ext/worldbooks/${enc(bookId)}/entries`, {
            method: 'POST',
            body: JSON.stringify({ entries, replaceAll }),
        });
    },
    updateExtWorldbookEntry(bookId, entryId, patch) {
        return request(`/ext/worldbooks/${enc(bookId)}/entries/${enc(entryId)}`, {
            method: 'PUT',
            body: JSON.stringify(patch),
        });
    },
    deleteExtWorldbookEntry(bookId, entryId) {
        return request(`/ext/worldbooks/${enc(bookId)}/entries/${enc(entryId)}`, {
            method: 'DELETE',
        });
    },
    // User-Imported JS-Slash-Runner Scripts
    listUserScripts() {
        return request('/ext/user-scripts');
    },
    importUserScripts(payload) {
        return request('/ext/user-scripts/import', {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    },
    updateUserScript(id, patch) {
        return request(`/ext/user-scripts/${enc(id)}`, {
            method: 'PATCH',
            body: JSON.stringify(patch),
        });
    },
    deleteUserScript(id) {
        return request(`/ext/user-scripts/${enc(id)}`, {
            method: 'DELETE',
        });
    },
    // User-Installed SillyTavern Third-Party Extensions
    listStExtensions() {
        return request('/ext/st-extensions');
    },
    installStExtensionGit(url, branch) {
        return request('/ext/st-extensions/install/git', {
            method: 'POST',
            body: JSON.stringify({ url, branch }),
        });
    },
    installStExtensionLocal(localPath) {
        return request('/ext/st-extensions/install/local', {
            method: 'POST',
            body: JSON.stringify({ path: localPath }),
        });
    },
    installStExtensionZip(filename, base64) {
        return request('/ext/st-extensions/install/zip', {
            method: 'POST',
            body: JSON.stringify({ filename, base64 }),
        });
    },
    updateStExtensionGit(id) {
        return request(`/ext/st-extensions/${enc(id)}/update`, { method: 'POST' });
    },
    setStExtensionEnabled(id, enabled) {
        return request(`/ext/st-extensions/${enc(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ enabled }),
        });
    },
    uninstallStExtension(id) {
        return request(`/ext/st-extensions/${enc(id)}`, { method: 'DELETE' });
    },
};

function base(size = 16, rest) {
    return {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.75,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        ...rest,
    };
}
function IconTavern({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("path", { d: "M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" }), jsxRuntime.jsx("path", { d: "M9 7h6" }), jsxRuntime.jsx("path", { d: "M9 11h4" })] }));
}
function IconCard({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("rect", { x: "4", y: "3", width: "16", height: "18", rx: "2.5" }), jsxRuntime.jsx("circle", { cx: "12", cy: "10", r: "2.75" }), jsxRuntime.jsx("path", { d: "M7.5 17.5c.9-2 2.5-3 4.5-3s3.6 1 4.5 3" })] }));
}
function IconGlobe({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("circle", { cx: "12", cy: "12", r: "9" }), jsxRuntime.jsx("path", { d: "M3.6 9h16.8" }), jsxRuntime.jsx("path", { d: "M3.6 15h16.8" }), jsxRuntime.jsx("path", { d: "M12 3a13.5 13.5 0 0 1 0 18" }), jsxRuntime.jsx("path", { d: "M12 3a13.5 13.5 0 0 0 0 18" })] }));
}
function IconSparkles({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("path", { d: "M12 3l1.7 4.6L18.3 9.3l-4.6 1.7L12 15.6l-1.7-4.6-4.6-1.7 4.6-1.7L12 3z" }), jsxRuntime.jsx("path", { d: "M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" })] }));
}
function IconUser({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("circle", { cx: "12", cy: "8", r: "4" }), jsxRuntime.jsx("path", { d: "M5 20a7 7 0 0 1 14 0" })] }));
}
function IconSliders({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("line", { x1: "4", y1: "6", x2: "20", y2: "6" }), jsxRuntime.jsx("circle", { cx: "9", cy: "6", r: "2" }), jsxRuntime.jsx("line", { x1: "4", y1: "12", x2: "20", y2: "12" }), jsxRuntime.jsx("circle", { cx: "15", cy: "12", r: "2" }), jsxRuntime.jsx("line", { x1: "4", y1: "18", x2: "20", y2: "18" }), jsxRuntime.jsx("circle", { cx: "11", cy: "18", r: "2" })] }));
}
function IconTable({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("rect", { x: "3", y: "4", width: "18", height: "16", rx: "2" }), jsxRuntime.jsx("line", { x1: "3", y1: "10", x2: "21", y2: "10" }), jsxRuntime.jsx("line", { x1: "9", y1: "10", x2: "9", y2: "20" })] }));
}
function IconRefresh({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("path", { d: "M20 11a8 8 0 0 0-14.5-4.6L3 9" }), jsxRuntime.jsx("path", { d: "M3 4v5h5" }), jsxRuntime.jsx("path", { d: "M4 13a8 8 0 0 0 14.5 4.6L21 15" }), jsxRuntime.jsx("path", { d: "M21 20v-5h-5" })] }));
}
function IconPlus({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("line", { x1: "12", y1: "5", x2: "12", y2: "19" }), jsxRuntime.jsx("line", { x1: "5", y1: "12", x2: "19", y2: "12" })] }));
}
function IconTrash({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("polyline", { points: "3 6 5 6 21 6" }), jsxRuntime.jsx("path", { d: "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" }), jsxRuntime.jsx("path", { d: "M10 11v6" }), jsxRuntime.jsx("path", { d: "M14 11v6" }), jsxRuntime.jsx("path", { d: "M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" })] }));
}
function IconUpload({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }), jsxRuntime.jsx("polyline", { points: "17 8 12 3 7 8" }), jsxRuntime.jsx("line", { x1: "12", y1: "3", x2: "12", y2: "15" })] }));
}
function IconDownload({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }), jsxRuntime.jsx("polyline", { points: "7 10 12 15 17 10" }), jsxRuntime.jsx("line", { x1: "12", y1: "15", x2: "12", y2: "3" })] }));
}
function IconPlay({ size = 16, ...rest }) {
    return (jsxRuntime.jsx("svg", { ...base(size, rest), children: jsxRuntime.jsx("polygon", { points: "6 4 20 12 6 20 6 4" }) }));
}
function IconExternal({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("path", { d: "M15 3h6v6" }), jsxRuntime.jsx("path", { d: "M10 14L21 3" }), jsxRuntime.jsx("path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" })] }));
}
function IconChevron({ size = 16, dir = 'right', ...rest }) {
    const rot = dir === 'down' ? 90 : dir === 'left' ? 180 : dir === 'up' ? -90 : 0;
    return (jsxRuntime.jsx("svg", { ...base(size, rest), style: { transform: `rotate(${rot}deg)`, transition: 'transform 0.14s ease', ...rest.style }, children: jsxRuntime.jsx("polyline", { points: "9 6 15 12 9 18" }) }));
}
function IconCheck({ size = 16, ...rest }) {
    return (jsxRuntime.jsx("svg", { ...base(size, rest), children: jsxRuntime.jsx("polyline", { points: "20 6 9 17 4 12" }) }));
}
function IconX({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("line", { x1: "18", y1: "6", x2: "6", y2: "18" }), jsxRuntime.jsx("line", { x1: "6", y1: "6", x2: "18", y2: "18" })] }));
}
function IconAlert({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("circle", { cx: "12", cy: "12", r: "9" }), jsxRuntime.jsx("line", { x1: "12", y1: "8", x2: "12", y2: "12" }), jsxRuntime.jsx("line", { x1: "12", y1: "16", x2: "12.01", y2: "16" })] }));
}
function IconBook({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("path", { d: "M2 5.5A2.5 2.5 0 0 1 4.5 3H12v17H4.5A2.5 2.5 0 0 0 2 22.5v-17z" }), jsxRuntime.jsx("path", { d: "M22 5.5A2.5 2.5 0 0 0 19.5 3H12v17h7.5a2.5 2.5 0 0 1 2.5 2.5v-17z" })] }));
}
function IconInspect({ size = 16, ...rest }) {
    return (jsxRuntime.jsxs("svg", { ...base(size, rest), children: [jsxRuntime.jsx("circle", { cx: "11", cy: "11", r: "7" }), jsxRuntime.jsx("line", { x1: "21", y1: "21", x2: "16.65", y2: "16.65" }), jsxRuntime.jsx("line", { x1: "8", y1: "11", x2: "14", y2: "11" }), jsxRuntime.jsx("line", { x1: "11", y1: "8", x2: "11", y2: "14" })] }));
}

function Button({ variant = 'secondary', size = 'md', iconOnly = false, loading = false, disabled, className = '', children, type = 'button', ...rest }) {
    const cls = [
        'tv3-btn',
        `tv3-btn-${variant}`,
        size === 'sm' ? 'tv3-btn-sm' : '',
        iconOnly ? 'tv3-btn-icon' : '',
        className,
    ]
        .filter(Boolean)
        .join(' ');
    return (jsxRuntime.jsx("button", { type: type, className: cls, disabled: disabled || loading, "aria-busy": loading || undefined, ...rest, children: loading ? (iconOnly ? '…' : '处理中…') : children }));
}
function PillTabs({ items, value, onChange, size = 'md', }) {
    return (jsxRuntime.jsx("div", { className: `tv3-pills ${size === 'sm' ? 'tv3-pills-sm' : ''}`, role: "tablist", children: items.map((item) => {
            const active = item.id === value;
            return (jsxRuntime.jsxs("button", { type: "button", role: "tab", "aria-selected": active, className: `tv3-pill ${active ? 'tv3-pill-active' : ''}`, onClick: () => onChange(item.id), children: [item.icon, jsxRuntime.jsx("span", { children: item.label }), typeof item.count === 'number' && jsxRuntime.jsx("span", { className: "tv3-pill-count", children: item.count })] }, item.id));
        }) }));
}
// ── Badge ────────────────────────────────────────────────────────────────────
function Badge({ tone = 'neutral', children, }) {
    return jsxRuntime.jsx("span", { className: `tv3-badge tv3-badge-${tone}`, children: children });
}
// ── Toggle ───────────────────────────────────────────────────────────────────
function Toggle({ checked, onChange, disabled, label, }) {
    return (jsxRuntime.jsx("button", { type: "button", role: "switch", "aria-checked": checked, "aria-label": label, disabled: disabled, className: "tv3-switch", onClick: (e) => {
            e.stopPropagation();
            if (!disabled)
                onChange(!checked);
        }, children: jsxRuntime.jsx("span", { className: "tv3-switch-thumb" }) }));
}
// ── Field ────────────────────────────────────────────────────────────────────
function Field({ label, hint, extra, children, }) {
    return (jsxRuntime.jsxs("div", { className: "tv3-field", children: [jsxRuntime.jsxs("div", { className: "tv3-field-label", children: [jsxRuntime.jsx("span", { children: label }), extra] }), children, hint && jsxRuntime.jsx("div", { className: "tv3-field-hint", children: hint })] }));
}
// ── CollapsibleCard ──────────────────────────────────────────────────────────
function CollapsibleCard({ title, badge, defaultOpen = false, children, }) {
    const [open, setOpen] = react.useState(defaultOpen);
    return (jsxRuntime.jsxs("div", { className: "tv3-collapsible", children: [jsxRuntime.jsx("button", { type: "button", className: "tv3-collapsible-btn", "aria-expanded": open, onClick: () => setOpen((v) => !v), children: jsxRuntime.jsxs("span", { className: "tv3-row", children: [jsxRuntime.jsx(IconChevron, { size: 15, dir: open ? 'down' : 'right' }), jsxRuntime.jsx("span", { children: title }), badge] }) }), open && jsxRuntime.jsx("div", { className: "tv3-collapsible-body", children: children })] }));
}
// ── Modal (Portaled to document.body to stay outside header/composer clip) ──
function Modal({ open, title, subtitle, badge, size = 'md', onClose, footer, children, }) {
    react.useEffect(() => {
        if (!open)
            return;
        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);
    if (!open)
        return null;
    const sizeCls = size === 'xl' ? 'tv3-modal-xl' : size === 'lg' ? 'tv3-modal-lg' : '';
    const dialog = (jsxRuntime.jsx("div", { className: "tv3-modal-backdrop", role: "presentation", onMouseDown: (e) => {
            if (e.target === e.currentTarget)
                onClose();
        }, children: jsxRuntime.jsxs("div", { className: `tv3-modal ${sizeCls}`, role: "dialog", "aria-modal": "true", "aria-label": title, children: [jsxRuntime.jsxs("div", { className: "tv3-modal-head", children: [jsxRuntime.jsxs("div", { className: "tv3-modal-head-text", children: [jsxRuntime.jsxs("h3", { className: "tv3-modal-title", children: [jsxRuntime.jsx("span", { children: title }), badge] }), subtitle && jsxRuntime.jsx("p", { className: "tv3-modal-subtitle", children: subtitle })] }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u5173\u95ED", onClick: onClose, children: jsxRuntime.jsx(IconX, { size: 16 }) })] }), jsxRuntime.jsx("div", { className: "tv3-modal-body", children: children }), footer && jsxRuntime.jsx("div", { className: "tv3-modal-foot", children: footer })] }) }));
    return typeof document !== 'undefined' && document.body ? reactDom.createPortal(dialog, document.body) : dialog;
}
// ── EmptyState ───────────────────────────────────────────────────────────────
function EmptyState({ icon, title, description, action, }) {
    return (jsxRuntime.jsxs("div", { className: "tv3-empty", children: [icon && jsxRuntime.jsx("div", { className: "tv3-empty-icon", children: icon }), jsxRuntime.jsx("div", { className: "tv3-empty-title", children: title }), description && jsxRuntime.jsx("div", { className: "tv3-empty-desc", children: description }), action] }));
}
// ── DirtyBar ─────────────────────────────────────────────────────────────────
function DirtyBar({ dirty, saving, label = '有未保存的更改', onSave, onReset, }) {
    react.useEffect(() => {
        if (!dirty || saving)
            return;
        const onKeyDown = (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                onSave();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [dirty, saving, onSave]);
    if (!dirty)
        return null;
    return (jsxRuntime.jsxs("div", { className: "tv3-dirty-bar", children: [jsxRuntime.jsx("span", { className: "tv3-dirty-label", children: label }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: onReset, disabled: saving, children: "\u64A4\u9500" }), jsxRuntime.jsx(Button, { variant: "primary", size: "sm", onClick: onSave, loading: saving, title: "\u5FEB\u6377\u952E Ctrl+S", children: "\u4FDD\u5B58\u66F4\u6539 (Ctrl+S)" })] })] }));
}
function ToastHost({ toasts, onDismiss, }) {
    if (toasts.length === 0)
        return null;
    const content = (jsxRuntime.jsx("div", { className: "tv3-toast-host", "aria-live": "polite", children: toasts.map((t) => (jsxRuntime.jsxs("div", { className: `tv3-toast tv3-toast-${t.kind}`, onClick: () => onDismiss(t.id), children: [t.kind === 'ok' ? jsxRuntime.jsx(IconCheck, { size: 14 }) : t.kind === 'err' ? jsxRuntime.jsx(IconAlert, { size: 14 }) : null, jsxRuntime.jsx("span", { children: t.text })] }, t.id))) }));
    return typeof document !== 'undefined' && document.body ? reactDom.createPortal(content, document.body) : content;
}
function readFilePayload(file) {
    const isPng = /\.png$/i.test(file.name) || file.type === 'image/png';
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`));
        if (isPng) {
            reader.onload = () => {
                const res = String(reader.result || '');
                const comma = res.indexOf(',');
                const b64 = comma >= 0 ? res.slice(comma + 1) : res;
                resolve({ fileName: file.name, isPng: true, fileBase64: b64 });
            };
            reader.readAsDataURL(file);
        }
        else {
            reader.onload = () => {
                resolve({ fileName: file.name, isPng: false, jsonText: String(reader.result || '') });
            };
            reader.readAsText(file, 'utf-8');
        }
    });
}
function DropZone({ accept, label, compact = false, disabled = false, multiple = false, onFile, onFiles, onError, }) {
    const inputRef = react.useRef(null);
    const [over, setOver] = react.useState(false);
    const handleFiles = async (files) => {
        const listFiles = files ? Array.from(files) : [];
        if (listFiles.length === 0 || disabled)
            return;
        try {
            if (multiple && onFiles && listFiles.length > 1) {
                const list = [];
                for (const f of listFiles) {
                    list.push(await readFilePayload(f));
                }
                await onFiles(list);
                return;
            }
            const file = listFiles[0];
            if (!file)
                return;
            const payload = await readFilePayload(file);
            await onFile(payload);
        }
        catch (err) {
            onError?.(err instanceof Error ? err : new Error(String(err)));
        }
    };
    const onDrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const dropped = Array.from(e.dataTransfer.files ?? []);
        void handleFiles(dropped);
    };
    return (jsxRuntime.jsxs("div", { role: "button", tabIndex: 0, className: `tv3-dropzone ${compact ? 'tv3-dropzone-compact' : ''} ${over ? 'tv3-dropzone-over' : ''}`, onClick: () => !disabled && inputRef.current?.click(), onKeyDown: (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
                e.preventDefault();
                inputRef.current?.click();
            }
        }, onDragOver: (e) => {
            e.preventDefault();
            if (!disabled)
                setOver(true);
        }, onDragLeave: () => setOver(false), onDrop: onDrop, children: [jsxRuntime.jsx(IconUpload, { size: 15 }), jsxRuntime.jsx("span", { children: label }), jsxRuntime.jsx("input", { ref: inputRef, type: "file", accept: accept, multiple: multiple, className: "tv3-dropzone-input", onChange: (e) => {
                    const picked = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    void handleFiles(picked);
                } })] }));
}
// ── Monogram Gradient Helper (artwork palette) ───────────────────────────────
const MONOGRAM_GRADIENTS = [
    'linear-gradient(135deg, #4f46e5, #7c3aed)',
    'linear-gradient(135deg, #0ea5e9, #2563eb)',
    'linear-gradient(135deg, #10b981, #0d9488)',
    'linear-gradient(135deg, #f59e0b, #ea580c)',
    'linear-gradient(135deg, #ec4899, #9333ea)',
    'linear-gradient(135deg, #6366f1, #0284c7)',
];
function monogramGradient(seed) {
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
        hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
    }
    return MONOGRAM_GRADIENTS[Math.abs(hash) % MONOGRAM_GRADIENTS.length] ?? MONOGRAM_GRADIENTS[0];
}

/**
 * Layer 1 — Pure Tavern Extension & SillyTavern Compatibility Contract (`Tavern Extension API v1`).
 *
 * Zero Node/React dependencies. Shared across Storage, Host, Client, and third-party
 * companion plugins so themes, event directors, RPG dice engines, memory add-ons, and
 * stream middleware can integrate cleanly without modifying `dsh-tavern` core.
 */
const TAVERN_EXT_API_VERSION = 1;
/** Numeric position constants matching SillyTavern's `extension_prompt_types`. */
const ST_EXTENSION_PROMPT_TYPES = {
    NONE: -1,
    IN_PROMPT: 0,
    IN_CHAT: 1,
    BEFORE_PROMPT: 2,
};
/** Numeric role constants matching SillyTavern's `extension_prompt_roles`. */
const ST_EXTENSION_PROMPT_ROLES = {
    SYSTEM: 0,
    USER: 1,
    ASSISTANT: 2,
};
/** Standard event names exposed on both `window.__DSH_TAVERN__.eventSource` and ST compat facade. */
const TAVERN_EXT_EVENT_TYPES = {
    TAVERN_READY: 'tavern_ready',
    CHAT_CHANGED: 'chat_id_changed',
    MESSAGE_RECEIVED: 'message_received',
    MESSAGE_RENDERED: 'character_message_rendered',
    GENERATION_STARTED: 'generation_started',
    GENERATION_ENDED: 'generation_ended',
    VARIABLES_UPDATED: 'variables_updated',
    PROMPT_INJECTIONS_CHANGED: 'prompt_injections_changed',
    WORLDINFO_UPDATED: 'worldinfo_updated',
};
function mapStPositionToTavern(pos) {
    if (pos === 'before-prompt' || pos === 'after-prompt' || pos === 'in-chat')
        return pos;
    if (pos === 'before_prompt' || pos === 'before' || pos === ST_EXTENSION_PROMPT_TYPES.BEFORE_PROMPT) {
        return 'before-prompt';
    }
    if (pos === 'in_chat' || pos === 'depth' || pos === ST_EXTENSION_PROMPT_TYPES.IN_CHAT) {
        return 'in-chat';
    }
    return 'after-prompt';
}
function mapStRoleToTavern(role) {
    if (role === 'system' || role === 'user' || role === 'assistant')
        return role;
    if (role === ST_EXTENSION_PROMPT_ROLES.USER)
        return 'user';
    if (role === ST_EXTENSION_PROMPT_ROLES.ASSISTANT)
        return 'assistant';
    return 'system';
}

/**
 * Layer 4 — Non-Destructive Live SillyTavern Chat DOM & Message Mirror Bridge.
 *
 * Bridges DSH's live React chat DOM to SillyTavern's standard DOM conventions
 * (`#chat`, `#sheld`, `.mes[mesid][is_user][ch_name]`, `.mes_text`, `#send_textarea`, `#send_but`)
 * and mirrors the live `chat[]` message array for ST reader panels, CSS themes,
 * and chat-DOM extensions (e.g. reading panels, message decorators, toolbars).
 *
 * Hard invariants:
 *  - Strictly inert when `binding.enabled === false` OR when no ST extensions/scripts are enabled
 *  - Never mutates React's tree structure (only stamps reversible classes/attributes/vacant IDs)
 *  - Cleanly restores every stamped attribute/class/id when leaving a Tavern session or disposing
 */
const USER_MESSAGE_SELECTORS = [
    '[data-chat-flow-kind="user"]',
    '[data-role="user"]',
    '[data-message-role="user"]',
].join(', ');
const EXCLUDED_USER_ANCESTORS = [
    '[hidden]',
    '[data-chat-steering-batch]',
    '.tv3-workspace',
    '.tv3-sidebar',
    '.tv3-modal',
    '.tv3-hud-host',
    '.tv3-hud-float',
].join(', ');
function findLowestCommonAncestor(els) {
    if (els.length === 0)
        return null;
    if (els.length === 1)
        return els[0].parentElement;
    const firstAncestors = [];
    let cur = els[0].parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
        firstAncestors.push(cur);
        cur = cur.parentElement;
    }
    for (const cand of firstAncestors) {
        if (els.every((el) => cand.contains(el))) {
            return cand;
        }
    }
    return els[0].parentElement;
}
function collectUserMessageTargets(root) {
    if (typeof root.querySelectorAll !== 'function')
        return [];
    const candidates = Array.from(root.querySelectorAll(USER_MESSAGE_SELECTORS));
    const out = [];
    for (const el of candidates) {
        if (el.closest(EXCLUDED_USER_ANCESTORS))
            continue;
        if (out.some((prev) => prev.contains(el)))
            continue;
        out.push(el);
    }
    return out;
}
function extractCleanText(el) {
    // Prefer cloning and dropping our own `.tv3-*` trailer widgets so ST readers see pure story prose
    try {
        const clone = el.cloneNode(true);
        clone
            .querySelectorAll('[data-tv3-trailer="1"], .tv3-hud-host, .tv3-illus-bar, .tv3-collapsed-note')
            .forEach((n) => n.remove());
        return (clone.innerText || clone.textContent || '').trim();
    }
    catch {
        return (el.innerText || el.textContent || '').trim();
    }
}
class StChatDomBridge {
    stampedMesRows = new Set();
    stampedMesTexts = new Set();
    stampedChatEl = null;
    stampedSheldEl = null;
    stampedTextareaEl = null;
    stampedSendBtnEl = null;
    liveChat = [];
    lastSessionId = null;
    lastMessageCount = 0;
    getLiveChat() {
        return this.liveChat;
    }
    /**
     * Merge backend history messages into `liveChat` (useful when DSH virtualizes offscreen rows
     * or before the DOM finishes rendering all historical turns).
     */
    seedFromBackendMessages(sessionId, messages, userName, charName) {
        if (this.lastSessionId && this.lastSessionId !== sessionId) {
            this.liveChat.length = 0;
        }
        if (messages.length >= this.liveChat.length) {
            this.liveChat.length = 0;
            for (const m of messages) {
                const isUser = m.role === 'user';
                this.liveChat.push({
                    name: isUser ? userName : charName,
                    is_user: isUser,
                    is_system: false,
                    mes: m.text,
                    send_date: '',
                    swipe_id: 0,
                    swipes: [m.text],
                    extra: {},
                });
            }
        }
    }
    /**
     * Non-destructively mirror ST DOM attributes/classes onto DSH's live chat DOM
     * and keep `liveChat[]` synchronized.
     */
    sync(assistantTargets, detail, emitEvent, root = document) {
        if (typeof document === 'undefined')
            return;
        const userName = detail.persona?.name || 'User';
        const charName = detail.card?.name || 'Character';
        // 1. Collect user + assistant messages in strict document order
        const userTargets = collectUserMessageTargets(root);
        const combined = [];
        for (const u of userTargets) {
            const rowEl = u.closest('[data-chat-flow-kind="user"]') ?? u;
            combined.push({ isUser: true, rowEl, textEl: u });
        }
        for (const a of assistantTargets) {
            const rowEl = a.closest('[data-chat-flow-kind="assistant-step"]') ?? a;
            combined.push({ isUser: false, rowEl, textEl: a });
        }
        combined.sort((x, y) => {
            if (x.rowEl === y.rowEl)
                return 0;
            const pos = x.rowEl.compareDocumentPosition(y.rowEl);
            if (pos & Node.DOCUMENT_POSITION_FOLLOWING)
                return -1;
            if (pos & Node.DOCUMENT_POSITION_PRECEDING)
                return 1;
            return 0;
        });
        // 2. Stamp #chat and #sheld on the common conversation wrapper (only if IDs are vacant)
        const rows = combined.map((c) => c.rowEl);
        const chatContainer = findLowestCommonAncestor(rows);
        if (chatContainer && chatContainer !== this.stampedChatEl) {
            this.clearContainerIds();
            if (!chatContainer.id && !document.getElementById('chat')) {
                chatContainer.id = 'chat';
                chatContainer.dataset.tv3StChat = '1';
                this.stampedChatEl = chatContainer;
            }
            const sheldCandidate = chatContainer.parentElement;
            if (sheldCandidate &&
                sheldCandidate !== document.body &&
                !sheldCandidate.id &&
                !document.getElementById('sheld')) {
                sheldCandidate.id = 'sheld';
                sheldCandidate.dataset.tv3StSheld = '1';
                this.stampedSheldEl = sheldCandidate;
            }
        }
        // 3. Stamp vacant #send_textarea / #send_but on DSH's live composer controls
        if (!this.stampedTextareaEl || !this.stampedTextareaEl.isConnected) {
            this.clearComposerIds();
            if (!document.getElementById('send_textarea')) {
                const composer = document.querySelector('textarea:not(.tv3-textarea):not(.tv3-input), [contenteditable="true"]:not(.tv3-workspace *)');
                if (composer && !composer.id && !composer.closest('.tv3-workspace, .tv3-modal, .tv3-sidebar')) {
                    composer.id = 'send_textarea';
                    composer.dataset.tv3StComposer = '1';
                    this.stampedTextareaEl = composer;
                }
            }
            if (!document.getElementById('send_but')) {
                const sendBtn = document.querySelector('button[type="submit"]:not(.tv3-btn), button[aria-label*="Send" i]:not(.tv3-btn), button[aria-label*="发送"]:not(.tv3-btn)');
                if (sendBtn && !sendBtn.id && !sendBtn.closest('.tv3-workspace, .tv3-modal, .tv3-sidebar')) {
                    sendBtn.id = 'send_but';
                    sendBtn.dataset.tv3StSend = '1';
                    this.stampedSendBtnEl = sendBtn;
                }
            }
        }
        // 4. Reconcile .mes & .mes_text stamps on every message
        const activeRows = new Set();
        const activeTexts = new Set();
        const nextChat = [];
        for (let i = 0; i < combined.length; i++) {
            const { isUser, rowEl, textEl } = combined[i];
            const speaker = isUser ? userName : charName;
            if (!rowEl.classList.contains('mes'))
                rowEl.classList.add('mes');
            const idxStr = String(i);
            if (rowEl.getAttribute('mesid') !== idxStr)
                rowEl.setAttribute('mesid', idxStr);
            const isUserStr = isUser ? 'true' : 'false';
            if (rowEl.getAttribute('is_user') !== isUserStr)
                rowEl.setAttribute('is_user', isUserStr);
            if (rowEl.getAttribute('ch_name') !== speaker)
                rowEl.setAttribute('ch_name', speaker);
            rowEl.dataset.tv3StMes = '1';
            activeRows.add(rowEl);
            this.stampedMesRows.add(rowEl);
            if (!textEl.classList.contains('mes_text'))
                textEl.classList.add('mes_text');
            textEl.dataset.tv3StMestext = '1';
            activeTexts.add(textEl);
            this.stampedMesTexts.add(textEl);
            const mesText = extractCleanText(textEl);
            nextChat.push({
                name: speaker,
                is_user: isUser,
                is_system: false,
                mes: mesText,
                send_date: '',
                swipe_id: 0,
                swipes: [mesText],
                extra: {},
            });
        }
        // Clean up any stale/disconnected rows
        for (const oldRow of Array.from(this.stampedMesRows)) {
            if (!activeRows.has(oldRow)) {
                this.unmarkRow(oldRow);
                this.stampedMesRows.delete(oldRow);
            }
        }
        for (const oldText of Array.from(this.stampedMesTexts)) {
            if (!activeTexts.has(oldText)) {
                this.unmarkText(oldText);
                this.stampedMesTexts.delete(oldText);
            }
        }
        // Mutate `liveChat` in-place so existing array references (e.g. `const { chat } = SillyTavern.getContext()`) stay live!
        if (nextChat.length > 0 || this.lastSessionId !== detail.sessionId) {
            this.liveChat.splice(0, this.liveChat.length, ...nextChat);
        }
        // 5. Emit ST lifecycle events on session change / new message arrival
        const sessionChanged = this.lastSessionId !== detail.sessionId;
        if (sessionChanged) {
            this.lastSessionId = detail.sessionId;
            this.lastMessageCount = this.liveChat.length;
            emitEvent?.(TAVERN_EXT_EVENT_TYPES.CHAT_CHANGED, detail.sessionId);
        }
        else if (this.liveChat.length > this.lastMessageCount) {
            const lastIdx = this.liveChat.length - 1;
            const lastMsg = this.liveChat[lastIdx];
            this.lastMessageCount = this.liveChat.length;
            if (lastMsg && !lastMsg.is_user) {
                emitEvent?.(TAVERN_EXT_EVENT_TYPES.MESSAGE_RECEIVED, lastIdx);
            }
        }
    }
    unmarkRow(el) {
        try {
            if (el.dataset.tv3StMes === '1') {
                el.classList.remove('mes');
                el.removeAttribute('mesid');
                el.removeAttribute('is_user');
                el.removeAttribute('ch_name');
                delete el.dataset.tv3StMes;
            }
        }
        catch {
            // ignore detached element errors
        }
    }
    unmarkText(el) {
        try {
            if (el.dataset.tv3StMestext === '1') {
                el.classList.remove('mes_text');
                delete el.dataset.tv3StMestext;
            }
        }
        catch {
            // ignore
        }
    }
    clearContainerIds() {
        if (this.stampedChatEl) {
            if (this.stampedChatEl.dataset.tv3StChat === '1') {
                if (this.stampedChatEl.id === 'chat')
                    this.stampedChatEl.removeAttribute('id');
                delete this.stampedChatEl.dataset.tv3StChat;
            }
            this.stampedChatEl = null;
        }
        if (this.stampedSheldEl) {
            if (this.stampedSheldEl.dataset.tv3StSheld === '1') {
                if (this.stampedSheldEl.id === 'sheld')
                    this.stampedSheldEl.removeAttribute('id');
                delete this.stampedSheldEl.dataset.tv3StSheld;
            }
            this.stampedSheldEl = null;
        }
    }
    clearComposerIds() {
        if (this.stampedTextareaEl) {
            if (this.stampedTextareaEl.dataset.tv3StComposer === '1') {
                if (this.stampedTextareaEl.id === 'send_textarea')
                    this.stampedTextareaEl.removeAttribute('id');
                delete this.stampedTextareaEl.dataset.tv3StComposer;
            }
            this.stampedTextareaEl = null;
        }
        if (this.stampedSendBtnEl) {
            if (this.stampedSendBtnEl.dataset.tv3StSend === '1') {
                if (this.stampedSendBtnEl.id === 'send_but')
                    this.stampedSendBtnEl.removeAttribute('id');
                delete this.stampedSendBtnEl.dataset.tv3StSend;
            }
            this.stampedSendBtnEl = null;
        }
    }
    /**
     * Completely remove every stamped ST class/attribute/id (called when leaving Tavern session
     * into a normal coding session or on plugin teardown).
     */
    clear() {
        for (const el of this.stampedMesRows)
            this.unmarkRow(el);
        this.stampedMesRows.clear();
        for (const el of this.stampedMesTexts)
            this.unmarkText(el);
        this.stampedMesTexts.clear();
        this.clearContainerIds();
        this.clearComposerIds();
        this.liveChat.length = 0;
        this.lastSessionId = null;
        this.lastMessageCount = 0;
    }
}
const stChatDomBridge = new StChatDomBridge();

/**
 * Lightweight useSyncExternalStore singleton store for dsh-tavern v3.
 *
 * Session identity flows cleanly from DSH slot props (`sessionId`) —
 * zero fetch/XHR monkey-patching.
 */
class TavernStore {
    state = {
        bootstrap: null,
        loading: false,
        error: null,
        sessions: new Map(),
        sessionLoading: new Set(),
        sessionErrors: new Map(),
        galleries: new Map(),
        activeSessionId: null,
        bindingModalSessionId: null,
        illustrateStudio: null,
        mediaPreview: null,
        workspaceTab: 'cards',
        rulesSubTab: 'regex',
        toasts: [],
    };
    listeners = new Set();
    bootstrapPromise = null;
    sessionPromises = new Map();
    galleryPromises = new Map();
    inputActionsBySession = new Map();
    hostBridge = {};
    toastSeq = 0;
    subscribe = (listener) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };
    getSnapshot = () => this.state;
    emit(patch) {
        this.state = { ...this.state, ...patch };
        for (const fn of this.listeners) {
            try {
                fn();
            }
            catch {
                // Ignore subscriber error
            }
        }
    }
    setHostBridge(bridge) {
        this.hostBridge = { ...this.hostBridge, ...bridge };
    }
    openWorkspaceTab(tab, rulesSub) {
        const patch = {};
        if (tab && this.state.workspaceTab !== tab)
            patch.workspaceTab = tab;
        if (rulesSub && this.state.rulesSubTab !== rulesSub)
            patch.rulesSubTab = rulesSub;
        if (Object.keys(patch).length > 0) {
            this.emit(patch);
        }
        this.hostBridge.openWorkspaceTab?.(tab, rulesSub);
    }
    openConversation() {
        this.hostBridge.openConversation?.();
    }
    openRightSidebar() {
        this.hostBridge.openRightSidebar?.();
    }
    openBindingModal(sessionId) {
        const sid = (sessionId && sessionId.trim()) || this.state.activeSessionId;
        if (!sid)
            return;
        this.emit({ bindingModalSessionId: sid });
        if (!this.state.sessions.has(sid)) {
            void this.loadSession(sid);
        }
    }
    closeBindingModal() {
        if (this.state.bindingModalSessionId !== null) {
            this.emit({ bindingModalSessionId: null });
        }
    }
    openIllustrateStudio(req) {
        if (!req.sessionId)
            return;
        this.emit({ illustrateStudio: req });
        if (!this.state.sessions.has(req.sessionId)) {
            void this.loadSession(req.sessionId);
        }
    }
    closeIllustrateStudio() {
        if (this.state.illustrateStudio !== null) {
            this.emit({ illustrateStudio: null });
        }
    }
    openMediaPreview(req) {
        if (!req.sessionId || !req.item)
            return;
        this.emit({ mediaPreview: req });
    }
    closeMediaPreview() {
        if (this.state.mediaPreview !== null) {
            this.emit({ mediaPreview: null });
        }
    }
    setWorkspaceTab(tab, rulesSub) {
        const patch = {};
        if (this.state.workspaceTab !== tab)
            patch.workspaceTab = tab;
        if (rulesSub && this.state.rulesSubTab !== rulesSub)
            patch.rulesSubTab = rulesSub;
        if (Object.keys(patch).length > 0) {
            this.emit(patch);
        }
    }
    setRulesSubTab(sub) {
        if (this.state.rulesSubTab !== sub) {
            this.emit({ rulesSubTab: sub });
        }
    }
    setActiveSessionId(sessionId) {
        const clean = sessionId && sessionId.trim() ? sessionId.trim() : null;
        if (this.state.activeSessionId !== clean) {
            this.emit({ activeSessionId: clean });
        }
        if (clean && !this.state.sessions.has(clean)) {
            void this.loadSession(clean);
        }
    }
    getActiveSessionDetail() {
        const sid = this.state.activeSessionId;
        return sid ? this.state.sessions.get(sid) ?? null : null;
    }
    registerInputActions(sessionId, actions) {
        if (!sessionId || !actions)
            return () => { };
        this.inputActionsBySession.set(sessionId, actions);
        return () => {
            if (this.inputActionsBySession.get(sessionId) === actions) {
                this.inputActionsBySession.delete(sessionId);
            }
        };
    }
    /**
     * Deliver text into the composer AND submit it immediately (story options /
     * card commands should advance the plot with one tap, not require a second
     * manual send). Returns 'sent' when the host InputActions submitted, 'filled'
     * when only insertion succeeded (host without submit support), else 'failed'.
     */
    deliverTextAndSend(text, sessionId) {
        const ok = this.deliverTextToComposer(text, sessionId, true);
        if (!ok)
            return 'failed';
        const sid = sessionId || this.state.activeSessionId;
        const actions = sid ? this.inputActionsBySession.get(sid) : undefined;
        if (actions && typeof actions.submit === 'function') {
            try {
                actions.submit();
                return 'sent';
            }
            catch {
                return 'filled';
            }
        }
        return 'filled';
    }
    /**
     * Trigger regeneration cleanly:
     *  1. Prefer DSH's native Regenerate / Retry button on the latest assistant turn or error card.
     *  2. Fall back to re-sending the last user message via DSH's official Lexical `inputActions`.
     */
    triggerRegenerate(sessionId, lastUserMessage) {
        if (typeof document !== 'undefined') {
            const excluded = '.tv3-workspace, .tv3-sidebar, .tv3-modal, .tv3-hero, .tv3-hero-compact, .tv3-stream-banner, .tv3-toast-host';
            const buttons = Array.from(document.querySelectorAll('button:not([disabled])'));
            const matchRe = /(?:重新生成|重试|\bregenerate\b|\bretry\b)/i;
            const exactTextRe = /^(?:重新生成|重试|regenerate|retry)$/i;
            let nativeBtn = null;
            for (let i = buttons.length - 1; i >= 0; i--) {
                const btn = buttons[i];
                if (btn.closest(excluded))
                    continue;
                if (btn.offsetParent === null)
                    continue;
                const meta = [
                    btn.getAttribute('aria-label') || '',
                    btn.getAttribute('title') || '',
                    btn.getAttribute('data-action') || '',
                    btn.getAttribute('data-testid') || '',
                ].join(' ');
                const label = (btn.textContent || '').trim();
                if (matchRe.test(meta) || exactTextRe.test(label)) {
                    nativeBtn = btn;
                    break;
                }
            }
            if (nativeBtn) {
                try {
                    nativeBtn.click();
                    return 'native';
                }
                catch {
                    // Fall through to composer re-send
                }
            }
        }
        const prompt = (lastUserMessage || '').trim() || '请重新生成上一轮回复。';
        return this.deliverTextAndSend(prompt, sessionId);
    }
    /** Seamlessly continue a truncated assistant response. */
    triggerContinue(sessionId) {
        return this.deliverTextAndSend('请紧接上文被截断的位置自然继续，不要重复前文内容。', sessionId);
    }
    /**
     * Deliver text cleanly into the active DSH composer (Lexical InputActions first,
     * falling back to focused `[contenteditable="true"]` insertion).
     */
    deliverTextToComposer(text, sessionId, replace = false) {
        const clean = String(text ?? '');
        if (!clean.trim())
            return false;
        const sid = sessionId || this.state.activeSessionId;
        const actions = sid ? this.inputActionsBySession.get(sid) : undefined;
        if (actions) {
            try {
                if (replace && typeof actions.setDraft === 'function') {
                    actions.setDraft(clean);
                    return true;
                }
                if (typeof actions.captureInsertion === 'function' && typeof actions.insertText === 'function') {
                    const span = actions.captureInsertion();
                    if (actions.insertText(clean, span))
                        return true;
                }
                if (typeof actions.setDraft === 'function') {
                    actions.setDraft(clean);
                    return true;
                }
            }
            catch {
                // Fall through to DOM insertion
            }
        }
        if (typeof document === 'undefined')
            return false;
        const editables = Array.from(document.querySelectorAll('[contenteditable="true"]'));
        const target = editables.find((el) => el.offsetParent !== null && !el.closest('.tv3-modal')) ?? editables[0];
        if (target) {
            try {
                target.focus();
                if (replace) {
                    const sel = window.getSelection();
                    const range = document.createRange();
                    range.selectNodeContents(target);
                    sel?.removeAllRanges();
                    sel?.addRange(range);
                }
                if (document.execCommand('insertText', false, clean)) {
                    return true;
                }
                target.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: clean, bubbles: true, cancelable: true }));
                return true;
            }
            catch {
                // Fall through to textarea
            }
        }
        const ta = document.querySelector('textarea:not(.tv3-textarea)');
        if (ta) {
            ta.focus();
            const nextVal = replace ? clean : ta.value ? `${ta.value}\n${clean}` : clean;
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
            if (setter)
                setter.call(ta, nextVal);
            else
                ta.value = nextVal;
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
        }
        return false;
    }
    toast(text, kind = 'info') {
        const id = `tv3-t-${++this.toastSeq}`;
        const next = [...this.state.toasts.slice(-3), { id, text, kind }];
        this.emit({ toasts: next });
        window.setTimeout(() => {
            this.dismissToast(id);
        }, 3400);
    }
    dismissToast(id) {
        if (!this.state.toasts.some((t) => t.id === id))
            return;
        this.emit({ toasts: this.state.toasts.filter((t) => t.id !== id) });
    }
    async loadBootstrap(force = false) {
        if (!force && this.state.bootstrap)
            return this.state.bootstrap;
        if (this.bootstrapPromise)
            return this.bootstrapPromise;
        this.emit({ loading: true, error: null });
        this.bootstrapPromise = api
            .bootstrap()
            .then((data) => {
            this.emit({ bootstrap: data, loading: false, error: null });
            return data;
        })
            .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.emit({ loading: false, error: msg });
            return null;
        })
            .finally(() => {
            this.bootstrapPromise = null;
        });
        return this.bootstrapPromise;
    }
    async refreshAll() {
        await this.loadBootstrap(true);
        const sid = this.state.activeSessionId;
        if (sid) {
            // Refresh active session in background so workspace saves/imports never stall on heavy sessions
            void this.loadSession(sid, true);
        }
    }
    upsertPreset(preset) {
        const cur = this.state.bootstrap;
        if (!cur)
            return;
        const idx = cur.presets.findIndex((p) => p.id === preset.id);
        const nextPresets = idx >= 0
            ? cur.presets.map((p, i) => (i === idx ? preset : p))
            : [...cur.presets, preset];
        this.emit({ bootstrap: { ...cur, presets: nextPresets } });
    }
    upsertWorldbook(book) {
        const cur = this.state.bootstrap;
        if (!cur)
            return;
        const idx = cur.worldbooks.findIndex((w) => w.id === book.id);
        const nextBooks = idx >= 0
            ? cur.worldbooks.map((w, i) => (i === idx ? book : w))
            : [...cur.worldbooks, book];
        this.emit({ bootstrap: { ...cur, worldbooks: nextBooks } });
    }
    patchWorldbookMeta(bookId, patch) {
        const cur = this.state.bootstrap;
        if (!cur)
            return;
        const idx = cur.worldbooks.findIndex((w) => w.id === bookId);
        if (idx < 0)
            return;
        const nextBooks = cur.worldbooks.map((w, i) => (i === idx ? { ...w, ...patch } : w));
        this.emit({ bootstrap: { ...cur, worldbooks: nextBooks } });
    }
    patchWorldbookEntry(bookId, entryId, patch, updatedAt) {
        const cur = this.state.bootstrap;
        if (!cur)
            return;
        const idx = cur.worldbooks.findIndex((w) => w.id === bookId);
        if (idx < 0)
            return;
        const target = cur.worldbooks[idx];
        const nextEntries = target.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e));
        const nextBook = {
            ...target,
            entries: nextEntries,
            ...(typeof updatedAt === 'number' ? { updatedAt } : {}),
        };
        const nextBooks = cur.worldbooks.map((w, i) => (i === idx ? nextBook : w));
        this.emit({ bootstrap: { ...cur, worldbooks: nextBooks } });
    }
    setSessionDetail(detail) {
        const nextMap = new Map(this.state.sessions);
        nextMap.set(detail.sessionId, detail);
        this.emit({ sessions: nextMap });
    }
    setGalleryImages(sessionId, images) {
        const next = new Map(this.state.galleries);
        next.set(sessionId, images);
        this.emit({ galleries: next });
    }
    prependGalleryImage(sessionId, image) {
        const cur = this.state.galleries.get(sessionId) ?? [];
        const nextList = [image, ...cur.filter((i) => i.id !== image.id)];
        this.setGalleryImages(sessionId, nextList);
    }
    async loadGallery(sessionId, force = false) {
        if (!sessionId)
            return [];
        if (!force && this.state.galleries.has(sessionId)) {
            return this.state.galleries.get(sessionId) ?? [];
        }
        const pending = this.galleryPromises.get(sessionId);
        if (pending)
            return pending;
        const p = api
            .getSessionGallery(sessionId)
            .then((res) => {
            this.setGalleryImages(sessionId, res.images);
            return res.images;
        })
            .catch(() => this.state.galleries.get(sessionId) ?? [])
            .finally(() => {
            this.galleryPromises.delete(sessionId);
        });
        this.galleryPromises.set(sessionId, p);
        return p;
    }
    async loadSession(sessionId, force = false) {
        if (!sessionId)
            return null;
        if (!force && this.state.sessions.has(sessionId)) {
            return this.state.sessions.get(sessionId) ?? null;
        }
        const pending = this.sessionPromises.get(sessionId);
        if (pending)
            return pending;
        const loadingSet = new Set(this.state.sessionLoading);
        loadingSet.add(sessionId);
        const clearedErrors = new Map(this.state.sessionErrors);
        clearedErrors.delete(sessionId);
        this.emit({ sessionLoading: loadingSet, sessionErrors: clearedErrors });
        const p = api
            .getSessionDetail(sessionId)
            .then((detail) => {
            const nextMap = new Map(this.state.sessions);
            nextMap.set(sessionId, detail);
            const nextLoading = new Set(this.state.sessionLoading);
            nextLoading.delete(sessionId);
            const nextErrors = new Map(this.state.sessionErrors);
            nextErrors.delete(sessionId);
            this.emit({ sessions: nextMap, sessionLoading: nextLoading, sessionErrors: nextErrors });
            return detail;
        })
            .catch((err) => {
            const nextLoading = new Set(this.state.sessionLoading);
            nextLoading.delete(sessionId);
            const nextErrors = new Map(this.state.sessionErrors);
            nextErrors.set(sessionId, err instanceof Error ? err.message : String(err));
            this.emit({ sessionLoading: nextLoading, sessionErrors: nextErrors });
            return null;
        })
            .finally(() => {
            this.sessionPromises.delete(sessionId);
        });
        this.sessionPromises.set(sessionId, p);
        return p;
    }
}
const tavernStore = new TavernStore();
function useTavernStore() {
    return react.useSyncExternalStore(tavernStore.subscribe, tavernStore.getSnapshot, tavernStore.getSnapshot);
}
function useBootstrap() {
    const state = useTavernStore();
    react.useEffect(() => {
        if (!state.bootstrap && !state.loading && !state.error) {
            void tavernStore.loadBootstrap();
        }
    }, [state.bootstrap, state.loading, state.error]);
    const refresh = react.useCallback(() => tavernStore.loadBootstrap(true), []);
    return {
        bootstrap: state.bootstrap,
        loading: state.loading,
        error: state.error,
        refresh,
    };
}
function useSessionDetail(sessionId) {
    const state = useTavernStore();
    const cleanId = sessionId && sessionId.trim() ? sessionId.trim() : null;
    react.useEffect(() => {
        if (cleanId) {
            tavernStore.setActiveSessionId(cleanId);
            const snap = tavernStore.getSnapshot();
            if (!snap.sessions.has(cleanId) && !snap.sessionLoading.has(cleanId) && !snap.sessionErrors.has(cleanId)) {
                void tavernStore.loadSession(cleanId);
            }
        }
    }, [cleanId]);
    const refresh = react.useCallback(() => (cleanId ? tavernStore.loadSession(cleanId, true) : Promise.resolve(null)), [cleanId]);
    return {
        sessionId: cleanId,
        detail: cleanId ? state.sessions.get(cleanId) ?? null : null,
        loading: cleanId ? state.sessionLoading.has(cleanId) : false,
        error: cleanId ? state.sessionErrors.get(cleanId) ?? null : null,
        refresh,
    };
}

/**
 * Layer 4 — Client Extension SDK (`window.__DSH_TAVERN__`) & SillyTavern Compat Facade.
 *
 * Designed so community reading themes, random event directors, RPG dice engines,
 * and companion DSH client plugins can integrate cleanly without modifying `dsh-tavern` core.
 *
 * Guarantees:
 *  - Zero intervention when active session has `binding.enabled === false`
 *  - Scoped theme `<style>` tags auto-unmount outside Tavern sessions
 *  - All extension callbacks are wrapped in `try/catch`
 *  - Optional `window.SillyTavern` facade is installed non-destructively only when absent
 */
class ClientExtensionRuntime {
    eventListeners = new Map();
    themes = new Map();
    themeStyleEls = new Map();
    messageActions = new Map();
    decorators = new Map();
    sidebarSections = new Map();
    overlayWidgets = new Map();
    slashCommands = new Map();
    uiListeners = new Set();
    extensionSettingsCache = {};
    revision = 0;
    snapshotCache = null;
    lastSessionKey = '';
    lastVarRev = -1;
    eventSource = {
        on: (event, listener) => {
            let set = this.eventListeners.get(event);
            if (!set) {
                set = new Set();
                this.eventListeners.set(event, set);
            }
            set.add(listener);
            return () => {
                set?.delete(listener);
            };
        },
        once: (event, listener) => {
            const wrapped = (...args) => {
                off();
                listener(...args);
            };
            const off = this.eventSource.on(event, wrapped);
            return off;
        },
        off: (event, listener) => {
            this.eventListeners.get(event)?.delete(listener);
        },
        emit: (event, ...args) => {
            const set = this.eventListeners.get(event);
            if (!set || set.size === 0)
                return;
            for (const fn of Array.from(set)) {
                try {
                    fn(...args);
                }
                catch {
                    // Isolate extension listener errors
                }
            }
        },
    };
    bump() {
        this.revision += 1;
        this.snapshotCache = null;
        for (const fn of Array.from(this.uiListeners)) {
            try {
                fn();
            }
            catch {
                // ignore subscriber errors
            }
        }
    }
    subscribeUi = (fn) => {
        this.uiListeners.add(fn);
        return () => {
            this.uiListeners.delete(fn);
        };
    };
    getUiSnapshot = () => {
        if (this.snapshotCache)
            return this.snapshotCache;
        this.snapshotCache = {
            revision: this.revision,
            themes: Array.from(this.themes.values()).map((t) => ({
                id: t.id,
                title: t.title,
                author: t.author,
                enabled: t.enabled,
                scope: t.scope,
                cssLength: t.css.length,
            })),
            messageActions: Array.from(this.messageActions.values())
                .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
                .map((a) => ({ id: a.id, label: a.label, order: a.order ?? 100 })),
            decorators: Array.from(this.decorators.values())
                .sort((a, b) => a.order - b.order)
                .map((d) => d.id),
            sidebarSections: Array.from(this.sidebarSections.values())
                .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
                .map((s) => ({ id: s.id, title: s.title, order: s.order ?? 100 })),
            overlayWidgets: Array.from(this.overlayWidgets.values())
                .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
                .map((w) => ({
                id: w.id,
                title: w.title || w.id,
                scope: w.scope === 'always' ? 'always' : 'tavern-only',
                order: w.order ?? 100,
            })),
            slashCommands: Array.from(this.slashCommands.values())
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((c) => ({ name: c.name, description: c.description, aliases: c.aliases })),
        };
        return this.snapshotCache;
    };
    syncThemeStyles() {
        if (typeof document === 'undefined' || !document.head)
            return;
        const active = tavernStore.getActiveSessionDetail();
        const isTavernActive = Boolean(active?.binding.enabled);
        for (const [id, entry] of this.themes.entries()) {
            const shouldMount = entry.enabled && (entry.scope === 'always' || isTavernActive);
            let el = this.themeStyleEls.get(id) ?? null;
            if (shouldMount) {
                if (!el) {
                    el = document.createElement('style');
                    el.dataset.tv3ExtTheme = id;
                    document.head.appendChild(el);
                    this.themeStyleEls.set(id, el);
                }
                if (el.textContent !== entry.css) {
                    el.textContent = entry.css;
                }
            }
            else if (el) {
                el.remove();
                this.themeStyleEls.delete(id);
            }
        }
        for (const [id, el] of Array.from(this.themeStyleEls.entries())) {
            if (!this.themes.has(id)) {
                el.remove();
                this.themeStyleEls.delete(id);
            }
        }
    }
    onStoreChange() {
        this.syncThemeStyles();
        const active = tavernStore.getActiveSessionDetail();
        const nextKey = active ? `${active.sessionId}:${active.binding.enabled ? '1' : '0'}:${active.card?.id ?? ''}` : '';
        if (nextKey !== this.lastSessionKey) {
            this.lastSessionKey = nextKey;
            this.lastVarRev = active?.variables?.revision ?? -1;
            this.eventSource.emit(TAVERN_EXT_EVENT_TYPES.CHAT_CHANGED, active?.sessionId ?? null, active);
            return;
        }
        const varRev = active?.variables?.revision ?? -1;
        if (active && varRev !== this.lastVarRev) {
            this.lastVarRev = varRev;
            this.eventSource.emit(TAVERN_EXT_EVENT_TYPES.VARIABLES_UPDATED, active.variables.state, active.sessionId);
        }
    }
    resolveSessionId(explicit) {
        const sid = (explicit || tavernStore.getSnapshot().activeSessionId || '').trim();
        if (!sid)
            throw new Error('当前没有活跃的酒馆会话（请传入 sessionId 或先打开会话）');
        return sid;
    }
    registerThemeStyle(id, css, opts) {
        const cleanedId = String(id || '').trim();
        if (!cleanedId)
            throw new Error('registerThemeStyle 需要非空 id');
        const entry = {
            id: cleanedId,
            title: String(opts?.title || cleanedId).trim(),
            author: opts?.author,
            css: String(css || ''),
            enabled: opts?.enabled !== false,
            scope: opts?.scope === 'always' ? 'always' : 'tavern-only',
        };
        this.themes.set(cleanedId, entry);
        this.syncThemeStyles();
        this.bump();
        return () => {
            if (this.themes.get(cleanedId) === entry) {
                this.themes.delete(cleanedId);
                this.syncThemeStyles();
                this.bump();
            }
        };
    }
    setThemeStyleEnabled(id, enabled) {
        const entry = this.themes.get(id);
        if (!entry)
            return;
        entry.enabled = Boolean(enabled);
        this.syncThemeStyles();
        this.bump();
    }
    registerMessageAction(def) {
        const cleanedId = String(def?.id || '').trim();
        if (!cleanedId || typeof def.onClick !== 'function') {
            throw new Error('registerMessageAction 需要非空 id 与 onClick 回调');
        }
        const clean = {
            id: cleanedId,
            label: String(def.label || cleanedId),
            title: def.title,
            order: Number.isFinite(def.order) ? Math.round(def.order) : 100,
            onClick: def.onClick,
        };
        this.messageActions.set(cleanedId, clean);
        this.bump();
        return () => {
            if (this.messageActions.get(cleanedId) === clean) {
                this.messageActions.delete(cleanedId);
                this.bump();
            }
        };
    }
    registerMessageDecorator(id, fn, order = 100) {
        const cleanedId = String(id || '').trim();
        if (!cleanedId || typeof fn !== 'function') {
            throw new Error('registerMessageDecorator 需要非空 id 与回调函数');
        }
        const clean = { id: cleanedId, order: Number.isFinite(order) ? Math.round(order) : 100, fn };
        this.decorators.set(cleanedId, clean);
        this.bump();
        return () => {
            if (this.decorators.get(cleanedId) === clean) {
                this.decorators.delete(cleanedId);
                this.bump();
            }
        };
    }
    registerSidebarSection(def) {
        const cleanedId = String(def?.id || '').trim();
        if (!cleanedId || typeof def.render !== 'function') {
            throw new Error('registerSidebarSection 需要非空 id 与 render(container, ctx)');
        }
        const clean = {
            id: cleanedId,
            title: String(def.title || cleanedId),
            order: Number.isFinite(def.order) ? Math.round(def.order) : 100,
            render: def.render,
        };
        this.sidebarSections.set(cleanedId, clean);
        this.bump();
        return () => {
            if (this.sidebarSections.get(cleanedId) === clean) {
                this.sidebarSections.delete(cleanedId);
                this.bump();
            }
        };
    }
    getOrderedMessageActions() {
        return Array.from(this.messageActions.values()).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    }
    getOrderedDecorators() {
        return Array.from(this.decorators.values()).sort((a, b) => a.order - b.order);
    }
    getOrderedSidebarSections() {
        return Array.from(this.sidebarSections.values()).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    }
    registerOverlayWidget(def) {
        const cleanedId = String(def?.id || '').trim();
        if (!cleanedId || typeof def.render !== 'function') {
            throw new Error('registerOverlayWidget 需要非空 id 与 render(container, ctx)');
        }
        const clean = {
            id: cleanedId,
            title: def.title ? String(def.title) : cleanedId,
            scope: def.scope === 'always' ? 'always' : 'tavern-only',
            order: Number.isFinite(def.order) ? Math.round(def.order) : 100,
            render: def.render,
        };
        this.overlayWidgets.set(cleanedId, clean);
        this.bump();
        return () => {
            if (this.overlayWidgets.get(cleanedId) === clean) {
                this.overlayWidgets.delete(cleanedId);
                this.bump();
            }
        };
    }
    getOrderedOverlayWidgets() {
        return Array.from(this.overlayWidgets.values()).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    }
    registerSlashCommand(name, handler, meta) {
        const cleanName = String(name || '').trim().replace(/^\/+/, '').toLowerCase();
        if (!cleanName || typeof handler !== 'function') {
            throw new Error('registerSlashCommand 需要非空命令名与处理函数');
        }
        const aliases = Array.isArray(meta?.aliases)
            ? meta.aliases.map((a) => String(a || '').trim().replace(/^\/+/, '').toLowerCase()).filter(Boolean)
            : undefined;
        const def = {
            name: cleanName,
            aliases,
            description: meta?.description,
            handler,
        };
        this.slashCommands.set(cleanName, def);
        this.bump();
        return () => {
            if (this.slashCommands.get(cleanName) === def) {
                this.slashCommands.delete(cleanName);
                this.bump();
            }
        };
    }
    async executeSlashCommand(input) {
        const trimmed = String(input || '').trim();
        const withoutSlash = trimmed.startsWith('/') ? trimmed.slice(1).trim() : trimmed;
        if (!withoutSlash)
            return { ok: false, command: '', error: '空命令' };
        const spIdx = withoutSlash.search(/\s/);
        const cmdName = (spIdx >= 0 ? withoutSlash.slice(0, spIdx) : withoutSlash).toLowerCase();
        const rawArgs = spIdx >= 0 ? withoutSlash.slice(spIdx + 1).trim() : '';
        let target = this.slashCommands.get(cmdName);
        if (!target) {
            for (const item of this.slashCommands.values()) {
                if (item.aliases?.includes(cmdName)) {
                    target = item;
                    break;
                }
            }
        }
        if (!target) {
            return { ok: false, command: cmdName, error: `未注册的斜杠命令：/${cmdName}` };
        }
        const namedArgs = {};
        const argParts = rawArgs ? rawArgs.split(/\s+/) : [];
        const unnamedParts = [];
        for (const part of argParts) {
            const eq = part.indexOf('=');
            if (eq > 0) {
                namedArgs[part.slice(0, eq)] = part.slice(eq + 1);
            }
            else {
                unnamedParts.push(part);
            }
        }
        const detail = tavernStore.getActiveSessionDetail();
        try {
            const output = await target.handler({
                command: target.name,
                rawArgs: unnamedParts.join(' '),
                namedArgs,
                sessionId: detail?.sessionId ?? tavernStore.getSnapshot().activeSessionId ?? null,
                detail,
            });
            return { ok: true, command: target.name, output };
        }
        catch (err) {
            return { ok: false, command: target.name, error: err instanceof Error ? err.message : String(err) };
        }
    }
    getExtensionSignaturePart() {
        return `ext:${this.revision}`;
    }
    publicApi = {
        apiVersion: TAVERN_EXT_API_VERSION,
        event_types: TAVERN_EXT_EVENT_TYPES,
        extension_prompt_types: ST_EXTENSION_PROMPT_TYPES,
        extension_prompt_roles: ST_EXTENSION_PROMPT_ROLES,
        eventSource: this.eventSource,
        getActiveSession: () => tavernStore.getActiveSessionDetail(),
        subscribe: (listener) => tavernStore.subscribe(listener),
        getSessionContext: (sessionId, maxMessages) => {
            const sid = this.resolveSessionId(sessionId);
            return api.getExtSessionContext(sid, maxMessages);
        },
        getWorldbooks: async (opts) => {
            const sid = opts?.sessionId ?? tavernStore.getSnapshot().activeSessionId ?? undefined;
            const res = await api.listExtWorldbooks({ sessionId: sid, includeDisabled: opts?.includeDisabled });
            return res.worldbooks;
        },
        getWorldbookEntries: (bookId, includeDisabled) => api.getExtWorldbookEntries(bookId, includeDisabled),
        listExtensionPrompts: async (sessionId) => {
            const sid = this.resolveSessionId(sessionId);
            const res = await api.listExtPrompts(sid);
            return res.injections;
        },
        setExtensionPrompt: async (key, value, positionOrOpts, depth, scan, role) => {
            let opts;
            if (positionOrOpts && typeof positionOrOpts === 'object') {
                opts = positionOrOpts;
            }
            else {
                opts = {
                    position: positionOrOpts !== undefined ? mapStPositionToTavern(positionOrOpts) : 'after-prompt',
                    depth,
                    scan,
                    role: role !== undefined ? mapStRoleToTavern(role) : 'system',
                };
            }
            const sid = this.resolveSessionId(opts.sessionId);
            const res = await api.upsertExtPrompt(sid, {
                key,
                text: value,
                namespace: opts.namespace,
                position: opts.position,
                depth: opts.depth,
                role: opts.role,
                order: opts.order,
                scan: opts.scan,
                ttlTurns: opts.ttlTurns,
                enabled: opts.enabled,
            });
            this.eventSource.emit(TAVERN_EXT_EVENT_TYPES.PROMPT_INJECTIONS_CHANGED, res.injections, sid);
            return res.injections;
        },
        clearExtensionPrompt: async (key, sessionId) => {
            const sid = this.resolveSessionId(sessionId);
            const res = await api.deleteExtPrompt(sid, key);
            this.eventSource.emit(TAVERN_EXT_EVENT_TYPES.PROMPT_INJECTIONS_CHANGED, res.injections, sid);
            return res.injections;
        },
        getVariables: (sessionId) => {
            const snap = tavernStore.getSnapshot();
            const sid = sessionId || snap.activeSessionId || '';
            const detail = sid ? snap.sessions.get(sid) : tavernStore.getActiveSessionDetail();
            return detail?.variables?.state ? { ...detail.variables.state } : {};
        },
        patchVariables: async (patch, opts) => {
            const sid = this.resolveSessionId(opts?.sessionId);
            const res = await api.patchExtVariables(sid, {
                patch,
                mode: opts?.mode,
                source: opts?.source,
            });
            void tavernStore.loadSession(sid, true);
            return res;
        },
        getExtData: async (namespace, sessionId) => {
            const sid = this.resolveSessionId(sessionId);
            const res = await api.getExtSessionData(sid, namespace);
            return res.data;
        },
        setExtData: async (namespace, data, sessionId) => {
            const sid = this.resolveSessionId(sessionId);
            const res = await api.setExtSessionData(sid, namespace, data);
            return res.data;
        },
        deleteExtData: async (namespace, sessionId) => {
            const sid = this.resolveSessionId(sessionId);
            await api.deleteExtSessionData(sid, namespace);
        },
        getGlobalSettings: async (namespace) => {
            const res = await api.getExtGlobalSettings(namespace);
            this.extensionSettingsCache[namespace] = res.data;
            return res.data;
        },
        setGlobalSettings: async (namespace, data) => {
            const res = await api.setExtGlobalSettings(namespace, data);
            this.extensionSettingsCache[namespace] = res.data;
            return res.data;
        },
        tables: {
            list: async (sessionId) => {
                const sid = this.resolveSessionId(sessionId);
                const res = await api.listExtTables(sid);
                return res.tables;
            },
            get: (tableId, sessionId) => api.getExtTable(this.resolveSessionId(sessionId), tableId),
            upsertMeta: (tableId, meta, sessionId) => api.upsertExtTableMeta(this.resolveSessionId(sessionId), tableId, meta),
            insertRow: (tableId, data, opts) => api.insertExtTableRow(this.resolveSessionId(opts?.sessionId), tableId, data, {
                rowId: opts?.rowId,
                title: opts?.title,
                columns: opts?.columns,
            }),
            updateRow: (tableId, rowId, patch, opts) => api.updateExtTableRow(this.resolveSessionId(opts?.sessionId), tableId, rowId, patch, opts?.replace === true),
            deleteRow: (tableId, rowId, sessionId) => api.deleteExtTableRow(this.resolveSessionId(sessionId), tableId, rowId),
            deleteTable: async (tableId, sessionId) => {
                const res = await api.deleteExtTable(this.resolveSessionId(sessionId), tableId);
                return { deleted: res.deleted };
            },
        },
        registerSlashCommand: (name, handler, meta) => this.registerSlashCommand(name, handler, meta),
        executeSlashCommand: (input) => this.executeSlashCommand(input),
        listSlashCommands: () => this.getUiSnapshot().slashCommands,
        SlashCommandParser: {
            addCommandObject: (def) => this.registerSlashCommand(def.name, (ctx) => (typeof def.callback === 'function' ? def.callback(ctx.namedArgs, ctx.rawArgs) : undefined), { aliases: def.aliases, description: def.helpString }),
        },
        registerOverlayWidget: (def) => this.registerOverlayWidget(def),
        callAuxLlm: (req) => api.callExtAuxLlm(req),
        generateQuietPrompt: async (opts) => {
            const req = typeof opts === 'string'
                ? { userPrompt: opts }
                : {
                    userPrompt: opts.quietPrompt ?? opts.prompt ?? '',
                    systemPrompt: opts.systemPrompt,
                    maxTokens: opts.maxTokens,
                    temperature: opts.temperature,
                    model: opts.model,
                };
            const res = await api.callExtAuxLlm(req);
            return res.text;
        },
        deliverTextToComposer: (text, sessionId) => tavernStore.deliverTextToComposer(text, sessionId),
        toast: (message, tone) => tavernStore.toast(message, tone),
        registerThemeStyle: (id, css, opts) => this.registerThemeStyle(id, css, opts),
        setThemeStyleEnabled: (id, enabled) => this.setThemeStyleEnabled(id, enabled),
        listThemeStyles: () => this.getUiSnapshot().themes,
        registerMessageAction: (def) => this.registerMessageAction(def),
        registerMessageDecorator: (id, fn, order) => this.registerMessageDecorator(id, fn, order),
        registerSidebarSection: (def) => this.registerSidebarSection(def),
        getContext: () => {
            const active = tavernStore.getActiveSessionDetail();
            const cards = tavernStore.getSnapshot().bootstrap?.cards ?? [];
            const shim = typeof window !== 'undefined'
                ? window.__DSH_TAVERN_ST_SHIM__
                : undefined;
            const extSettings = typeof shim?.getExtensionSettingsStore === 'function'
                ? (shim.getExtensionSettingsStore() ?? this.extensionSettingsCache)
                : this.extensionSettingsCache;
            const activeCardIdx = active?.card?.id ? cards.findIndex((c) => c.id === active.card.id) : -1;
            const chatMetadata = {
                variables: { stat_data: active?.variables?.state ?? {} },
            };
            return {
                chat: stChatDomBridge.getLiveChat(),
                chatId: active?.sessionId ?? null,
                characterId: activeCardIdx >= 0 ? activeCardIdx : 0,
                characterUid: active?.card?.id ?? null,
                groupId: null,
                name1: active?.persona?.name || '用户',
                name2: active?.card?.name || '角色',
                onlineStatus: 'connected',
                mainApi: 'openai',
                chatMetadata,
                chat_metadata: chatMetadata,
                characters: cards.map((c) => ({
                    id: c.id,
                    name: c.name,
                    avatar: c.avatar || '',
                    description: c.description,
                    personality: c.personality,
                    scenario: c.scenario,
                    first_mes: c.firstMessage,
                    alternate_greetings: c.alternateGreetings,
                    tags: c.tags,
                    data: {
                        name: c.name,
                        description: c.description,
                        personality: c.personality,
                        scenario: c.scenario,
                        first_mes: c.firstMessage,
                        alternate_greetings: c.alternateGreetings,
                        tags: c.tags,
                    },
                })),
                extensionSettings: extSettings,
                eventSource: this.eventSource,
                eventTypes: TAVERN_EXT_EVENT_TYPES,
                event_types: TAVERN_EXT_EVENT_TYPES,
                extension_prompt_types: ST_EXTENSION_PROMPT_TYPES,
                extension_prompt_roles: ST_EXTENSION_PROMPT_ROLES,
                setExtensionPrompt: this.publicApi.setExtensionPrompt,
                clearExtensionPrompt: this.publicApi.clearExtensionPrompt,
                generateQuietPrompt: this.publicApi.generateQuietPrompt,
                generateRaw: shim?.generateRaw,
                callAuxLlm: this.publicApi.callAuxLlm,
                saveSettingsDebounced: shim?.saveSettingsDebounced ?? (() => { }),
                saveMetadataDebounced: shim?.saveMetadataDebounced ?? (() => { }),
                saveChat: () => Promise.resolve(),
                reloadCurrentChat: shim?.reloadCurrentChat ?? (() => Promise.resolve()),
                substituteParams: shim?.substituteParams ?? ((s) => String(s ?? '')),
                sendMessageAsUser: (text) => this.publicApi.deliverTextToComposer(text),
                callGenericPopup: shim?.callGenericPopup,
                loadWorldInfo: shim?.loadWorldInfo,
                saveWorldInfo: shim?.saveWorldInfo,
                registerMacro: shim?.registerMacro,
                unregisterMacro: shim?.unregisterMacro,
                getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
                getVariables: this.publicApi.getVariables,
                patchVariables: this.publicApi.patchVariables,
                getWorldbooks: this.publicApi.getWorldbooks,
                getWorldbookEntries: this.publicApi.getWorldbookEntries,
                tables: this.publicApi.tables,
                SlashCommandParser: this.publicApi.SlashCommandParser,
                executeSlashCommands: this.publicApi.executeSlashCommand,
                registerOverlayWidget: this.publicApi.registerOverlayWidget,
                dshTavern: this.publicApi,
            };
        },
    };
    disposeAll() {
        for (const el of this.themeStyleEls.values()) {
            el.remove();
        }
        this.themeStyleEls.clear();
        this.themes.clear();
        this.messageActions.clear();
        this.decorators.clear();
        this.sidebarSections.clear();
        this.overlayWidgets.clear();
        this.slashCommands.clear();
        this.eventListeners.clear();
        this.bump();
    }
}
const clientExtensionRuntime = new ClientExtensionRuntime();
function useClientExtensionsSnapshot() {
    return react.useSyncExternalStore(clientExtensionRuntime.subscribeUi, clientExtensionRuntime.getUiSnapshot, clientExtensionRuntime.getUiSnapshot);
}
/**
 * Mount extension message actions & run extension message decorators on a decorated message element.
 * Returns a single cleanup disposer.
 */
function runExtensionMessageHooks(el, bottomSlot, ctx) {
    const disposers = [];
    // 1. Custom message action buttons (rendered in a dedicated scoped `.tv3-ext-actions` bar)
    const actions = clientExtensionRuntime.getOrderedMessageActions();
    if (actions.length > 0 && typeof document !== 'undefined') {
        const bar = document.createElement('div');
        bar.className = 'tv3-illus-bar tv3-ext-actions';
        bar.dataset.tv3Trailer = '1';
        for (const action of actions) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tv3-illus-btn';
            btn.textContent = action.label;
            if (action.title)
                btn.title = action.title;
            btn.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                try {
                    void Promise.resolve(action.onClick(ctx)).catch((err) => {
                        tavernStore.toast(err instanceof Error ? err.message : `扩展动作执行失败（${action.id}）`, 'err');
                    });
                }
                catch (err) {
                    tavernStore.toast(err instanceof Error ? err.message : `扩展动作执行失败（${action.id}）`, 'err');
                }
            });
            bar.appendChild(btn);
        }
        bottomSlot.appendChild(bar);
        disposers.push(() => bar.remove());
    }
    // 2. Custom message DOM decorators
    for (const dec of clientExtensionRuntime.getOrderedDecorators()) {
        try {
            const off = dec.fn(el, ctx);
            if (typeof off === 'function')
                disposers.push(off);
        }
        catch {
            // Never let third-party decorator break message rendering
        }
    }
    // 3. Emit MESSAGE_RENDERED event
    clientExtensionRuntime.eventSource.emit(TAVERN_EXT_EVENT_TYPES.MESSAGE_RENDERED, {
        sessionId: ctx.sessionId,
        messageSig: ctx.messageSig,
        messageText: ctx.messageText,
        element: el,
    });
    return () => {
        while (disposers.length > 0) {
            const fn = disposers.pop();
            try {
                fn?.();
            }
            catch {
                // ignore
            }
        }
    };
}
/**
 * Install `window.__DSH_TAVERN__` and non-destructive `window.SillyTavern` facade.
 * Returns a disposer for `ctx.effect`.
 */
function installClientExtensionBridge() {
    const unsubStore = tavernStore.subscribe(() => clientExtensionRuntime.onStoreChange());
    clientExtensionRuntime.onStoreChange();
    let installedGlobal = false;
    let installedStCompat = false;
    const win = typeof window !== 'undefined' ? window : null;
    if (win) {
        win.__DSH_TAVERN__ = clientExtensionRuntime.publicApi;
        installedGlobal = true;
        if (win.SillyTavern === undefined) {
            win.SillyTavern = {
                getContext: () => clientExtensionRuntime.publicApi.getContext(),
                __dshTavernCompat: true,
            };
            installedStCompat = true;
        }
    }
    clientExtensionRuntime.eventSource.emit(TAVERN_EXT_EVENT_TYPES.TAVERN_READY, clientExtensionRuntime.publicApi);
    return () => {
        unsubStore();
        clientExtensionRuntime.disposeAll();
        if (win) {
            if (installedGlobal && win.__DSH_TAVERN__ === clientExtensionRuntime.publicApi) {
                delete win.__DSH_TAVERN__;
            }
            if (installedStCompat &&
                win.SillyTavern &&
                typeof win.SillyTavern === 'object' &&
                win.SillyTavern.__dshTavernCompat === true) {
                delete win.SillyTavern;
            }
        }
    };
}

/**
 * Layer 4 — Clean-Room SillyTavern & JS-Slash-Runner (TavernHelper) Client Runtime.
 *
 * Powers two user-installed compatibility paths with zero bundled third-party code:
 *  1. User-imported JS-Slash-Runner (`.json`) scripts via full `window.TavernHelper` runtime
 *  2. User-installed SillyTavern third-party extensions (e.g. JS-Slash-Runner, LittleWhiteBox,
 *     Random Event Director, independent mini-phones) via `/api/tavern/st-compat/*.js`
 *     virtual ESM shims + virtual ST DOM anchors (`#extensions_settings`, `#extensionsMenu`).
 *
 * Guarantees:
 *  - Zero intervention when no scripts/extensions are enabled or when in non-Tavern coding sessions
 *  - Non-destructive global installation (never overwrites existing host globals)
 *  - Isolated per-script/per-extension error capture & status reporting
 */
const ST_SETTINGS_NS = 'st_extension_settings';
const ST_METADATA_NS = 'st_chat_metadata';
const AUTO_CARD_SCRIPTS_KEY = 'tv3.stCompat.autoCardScripts';
function cloneJson(v) {
    try {
        return JSON.parse(JSON.stringify(v));
    }
    catch {
        return v;
    }
}
function isPlainObject$1(v) {
    return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}
function getByPath$1(root, pathExpr, fallback) {
    const segs = Array.isArray(pathExpr)
        ? pathExpr
        : String(pathExpr || '')
            .replace(/\[(\d+)\]/g, '.$1')
            .split('.')
            .filter(Boolean);
    let cur = root;
    for (const seg of segs) {
        if (cur == null || typeof cur !== 'object')
            return fallback;
        if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype')
            return fallback;
        cur = cur[seg];
    }
    return cur === undefined ? fallback : cur;
}
function setByPath(root, pathExpr, value) {
    const segs = Array.isArray(pathExpr)
        ? pathExpr
        : String(pathExpr || '')
            .replace(/\[(\d+)\]/g, '.$1')
            .split('.')
            .filter(Boolean);
    if (!segs.length)
        return root;
    let cur = root;
    for (let i = 0; i < segs.length - 1; i++) {
        const seg = segs[i];
        if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype')
            return root;
        if (!isPlainObject$1(cur[seg]))
            cur[seg] = {};
        cur = cur[seg];
    }
    const last = segs[segs.length - 1];
    if (last !== '__proto__' && last !== 'constructor' && last !== 'prototype') {
        cur[last] = value;
    }
    return root;
}
function deepMerge(target, ...sources) {
    for (const src of sources) {
        if (!isPlainObject$1(src))
            continue;
        for (const [k, v] of Object.entries(src)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype')
                continue;
            if (isPlainObject$1(v)) {
                if (!isPlainObject$1(target[k]))
                    target[k] = {};
                deepMerge(target[k], v);
            }
            else {
                target[k] = cloneJson(v);
            }
        }
    }
    return target;
}
/** Resolve SillyTavern third-party URLs to our host static file proxy. */
function rewriteStAssetUrl(rawUrl, knownExtIds) {
    const s = String(rawUrl || '');
    const m = /^\/?scripts\/extensions\/third-party\/([^/]+)\/(.+)$/i.exec(s);
    if (!m)
        return s;
    const rawDir = decodeURIComponent(m[1]);
    const rest = m[2];
    const normDir = rawDir.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matched = knownExtIds.find((id) => id.toLowerCase() === rawDir.toLowerCase()) ??
        knownExtIds.find((id) => id.toLowerCase().replace(/[^a-z0-9]/g, '') === normDir) ??
        rawDir;
    return `/api/tavern/ext/st-extensions/${encodeURIComponent(matched)}/files/${rest}`;
}
/** Clean-room minimal lodash facade for JS-Slash-Runner & ST scripts when `window._` is absent. */
function createMiniLodash() {
    return {
        get: getByPath$1,
        set: setByPath,
        has: (obj, p) => getByPath$1(obj, p, Symbol.for('missing')) !== Symbol.for('missing'),
        unset: (obj, p) => {
            const segs = Array.isArray(p) ? p : String(p || '').split('.').filter(Boolean);
            if (!segs.length)
                return false;
            const parent = segs.length === 1 ? obj : getByPath$1(obj, segs.slice(0, -1));
            const last = segs[segs.length - 1];
            if (isPlainObject$1(parent) && last in parent) {
                delete parent[last];
                return true;
            }
            return false;
        },
        cloneDeep: cloneJson,
        merge: (target, ...sources) => deepMerge(target || {}, ...sources),
        assign: Object.assign,
        isPlainObject: isPlainObject$1,
        isObject: (v) => v !== null && (typeof v === 'object' || typeof v === 'function'),
        isArray: Array.isArray,
        isString: (v) => typeof v === 'string',
        isNumber: (v) => typeof v === 'number' && !Number.isNaN(v),
        isBoolean: (v) => typeof v === 'boolean',
        isNil: (v) => v === null || v === undefined,
        isEmpty: (v) => {
            if (v == null)
                return true;
            if (typeof v === 'string' || Array.isArray(v))
                return v.length === 0;
            if (typeof v === 'object')
                return Object.keys(v).length === 0;
            return false;
        },
        isEqual: (a, b) => {
            try {
                return JSON.stringify(a) === JSON.stringify(b);
            }
            catch {
                return a === b;
            }
        },
        debounce: (fn, wait = 200) => {
            let timer = null;
            return (...args) => {
                if (timer)
                    clearTimeout(timer);
                timer = setTimeout(() => fn(...args), wait);
            };
        },
        throttle: (fn, wait = 200) => {
            let last = 0;
            return (...args) => {
                const now = Date.now();
                if (now - last >= wait) {
                    last = now;
                    return fn(...args);
                }
                return undefined;
            };
        },
        uniq: (arr) => (Array.isArray(arr) ? Array.from(new Set(arr)) : []),
        clamp: (n, min, max) => Math.min(max, Math.max(min, n)),
        random: (min = 0, max = 1, floating = false) => {
            const val = min + Math.random() * (max - min);
            return floating ? val : Math.floor(min + Math.random() * (max - min + 1));
        },
        sample: (arr) => (Array.isArray(arr) && arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined),
        pick: (obj, keys) => {
            const out = {};
            if (!isPlainObject$1(obj))
                return out;
            for (const k of keys)
                if (k in obj)
                    out[k] = obj[k];
            return out;
        },
        omit: (obj, keys) => {
            const out = isPlainObject$1(obj) ? { ...obj } : {};
            for (const k of keys)
                delete out[k];
            return out;
        },
    };
}
/** Clean-room minimal jQuery-compatible facade for ST extensions when `window.$` is absent. */
function createMiniJQuery(getKnownExtIds) {
    const parseHtmlToNodes = (html) => {
        const tpl = document.createElement('template');
        tpl.innerHTML = html.trim();
        return Array.from(tpl.content.children);
    };
    class MiniJQ {
        length;
        constructor(els) {
            this.length = els.length;
            for (let i = 0; i < els.length; i++) {
                this[i] = els[i];
            }
        }
        toArray() {
            const arr = [];
            for (let i = 0; i < this.length; i++) {
                if (this[i])
                    arr.push(this[i]);
            }
            return arr;
        }
        forEach(fn) {
            for (let i = 0; i < this.length; i++) {
                fn(this[i], i);
            }
        }
        map(fn) {
            const out = [];
            for (let i = 0; i < this.length; i++) {
                out.push(fn(this[i], i));
            }
            return out;
        }
        some(fn) {
            for (let i = 0; i < this.length; i++) {
                if (fn(this[i], i))
                    return true;
            }
            return false;
        }
        [Symbol.iterator]() {
            return this.toArray()[Symbol.iterator]();
        }
        toNodes(content) {
            if (content == null)
                return [];
            if (content instanceof MiniJQ)
                return content.toArray();
            if (content instanceof Node)
                return [content];
            if (Array.isArray(content))
                return content.flatMap((c) => this.toNodes(c));
            const str = String(content);
            if (str.trim().startsWith('<'))
                return parseHtmlToNodes(str);
            return [document.createTextNode(str)];
        }
        append(content) {
            this.forEach((el, idx) => {
                const nodes = this.toNodes(content);
                nodes.forEach((n) => el.appendChild(idx === 0 ? n : n.cloneNode(true)));
            });
            return this;
        }
        prepend(content) {
            this.forEach((el, idx) => {
                const nodes = this.toNodes(content);
                nodes.reverse().forEach((n) => el.insertBefore(idx === 0 ? n : n.cloneNode(true), el.firstChild));
            });
            return this;
        }
        appendTo(target) {
            const dest = $(target);
            dest.append(this);
            return this;
        }
        after(content) {
            this.forEach((el) => {
                const nodes = this.toNodes(content);
                nodes.forEach((n) => el.parentNode?.insertBefore(n, el.nextSibling));
            });
            return this;
        }
        before(content) {
            this.forEach((el) => {
                const nodes = this.toNodes(content);
                nodes.forEach((n) => el.parentNode?.insertBefore(n, el));
            });
            return this;
        }
        html(val) {
            if (val === undefined)
                return this[0]?.innerHTML ?? '';
            this.forEach((el) => {
                el.innerHTML = String(val);
            });
            return this;
        }
        text(val) {
            if (val === undefined)
                return this.map((el) => el.textContent ?? '').join('');
            this.forEach((el) => {
                el.textContent = String(val);
            });
            return this;
        }
        val(val) {
            if (val === undefined) {
                const first = this[0];
                return first ? first.value : undefined;
            }
            this.forEach((el) => {
                el.value = String(val ?? '');
            });
            return this;
        }
        attr(name, val) {
            if (val === undefined)
                return this[0]?.getAttribute(name) ?? undefined;
            this.forEach((el) => {
                if (val === null)
                    el.removeAttribute(name);
                else
                    el.setAttribute(name, String(val));
            });
            return this;
        }
        removeAttr(name) {
            this.forEach((el) => el.removeAttribute(name));
            return this;
        }
        prop(name, val) {
            if (val === undefined)
                return this[0] ? this[0][name] : undefined;
            this.forEach((el) => {
                el[name] = val;
            });
            return this;
        }
        data(key, val) {
            if (key === undefined)
                return this[0]?.dataset ?? {};
            if (val === undefined)
                return this[0]?.dataset?.[key];
            this.forEach((el) => {
                el.dataset[key] = String(val);
            });
            return this;
        }
        css(prop, val) {
            if (typeof prop === 'string' && val === undefined) {
                return this[0] ? getComputedStyle(this[0]).getPropertyValue(prop) : '';
            }
            this.forEach((el) => {
                const style = el.style;
                if (typeof prop === 'string') {
                    style.setProperty(prop, String(val ?? ''));
                }
                else if (prop && typeof prop === 'object') {
                    for (const [k, v] of Object.entries(prop)) {
                        if (k.includes('-'))
                            style.setProperty(k, String(v));
                        else
                            style[k] = String(v);
                    }
                }
            });
            return this;
        }
        addClass(cls) {
            const parts = String(cls || '').split(/\s+/).filter(Boolean);
            this.forEach((el) => el.classList.add(...parts));
            return this;
        }
        removeClass(cls) {
            if (!cls) {
                this.forEach((el) => {
                    el.className = '';
                });
                return this;
            }
            const parts = String(cls).split(/\s+/).filter(Boolean);
            this.forEach((el) => el.classList.remove(...parts));
            return this;
        }
        toggleClass(cls, force) {
            const parts = String(cls || '').split(/\s+/).filter(Boolean);
            this.forEach((el) => parts.forEach((p) => el.classList.toggle(p, force)));
            return this;
        }
        hasClass(cls) {
            return this.some((el) => el.classList.contains(cls));
        }
        show() {
            this.forEach((el) => {
                el.style.display = '';
            });
            return this;
        }
        hide() {
            this.forEach((el) => {
                el.style.display = 'none';
            });
            return this;
        }
        toggle(force) {
            this.forEach((el) => {
                const h = el;
                const shouldShow = force !== undefined ? Boolean(force) : h.style.display === 'none';
                h.style.display = shouldShow ? '' : 'none';
            });
            return this;
        }
        empty() {
            this.forEach((el) => {
                el.innerHTML = '';
            });
            return this;
        }
        remove() {
            this.forEach((el) => el.remove());
            return this;
        }
        find(sel) {
            const out = [];
            this.forEach((el) => {
                try {
                    out.push(...Array.from(el.querySelectorAll(sel)));
                }
                catch {
                    // ignore invalid selector
                }
            });
            return new MiniJQ(out);
        }
        children(sel) {
            const out = [];
            this.forEach((el) => {
                for (const ch of Array.from(el.children)) {
                    if (!sel || ch.matches(sel))
                        out.push(ch);
                }
            });
            return new MiniJQ(out);
        }
        parent() {
            const out = this.map((el) => el.parentElement).filter((x) => Boolean(x));
            return new MiniJQ(Array.from(new Set(out)));
        }
        closest(sel) {
            const out = this.map((el) => el.closest(sel)).filter((x) => Boolean(x));
            return new MiniJQ(Array.from(new Set(out)));
        }
        is(sel) {
            if (sel === ':checked')
                return this.some((el) => Boolean(el.checked));
            if (sel === ':visible')
                return this.some((el) => el.style.display !== 'none');
            return this.some((el) => {
                try {
                    return el.matches(sel);
                }
                catch {
                    return false;
                }
            });
        }
        each(fn) {
            for (let i = 0; i < this.length; i++) {
                if (fn.call(this[i], i, this[i]) === false)
                    break;
            }
            return this;
        }
        on(events, selectorOrFn, maybeFn) {
            const evNames = String(events || '')
                .split(/\s+/)
                .map((e) => e.split('.')[0])
                .filter(Boolean);
            const delegateSel = typeof selectorOrFn === 'string' ? selectorOrFn : null;
            const handler = typeof selectorOrFn === 'function' ? selectorOrFn : maybeFn;
            if (!handler)
                return this;
            this.forEach((el) => {
                const listener = (ev) => {
                    if (delegateSel) {
                        const target = ev.target?.closest?.(delegateSel);
                        if (target && el.contains(target))
                            handler.call(target, ev);
                    }
                    else {
                        handler.call(el, ev);
                    }
                };
                evNames.forEach((evName) => el.addEventListener(evName, listener));
            });
            return this;
        }
        off() {
            return this;
        }
        one(events, fn) {
            const evNames = String(events || '')
                .split(/\s+/)
                .map((e) => e.split('.')[0])
                .filter(Boolean);
            this.forEach((el) => {
                evNames.forEach((evName) => el.addEventListener(evName, fn, { once: true }));
            });
            return this;
        }
        trigger(evName) {
            this.forEach((el) => {
                el.dispatchEvent(new Event(evName, { bubbles: true }));
            });
            return this;
        }
        click(fn) {
            if (!fn) {
                this.forEach((el) => el.click?.());
                return this;
            }
            return this.on('click', fn);
        }
        change(fn) {
            if (!fn)
                return this.trigger('change');
            return this.on('change', fn);
        }
        input(fn) {
            if (!fn)
                return this.trigger('input');
            return this.on('input', fn);
        }
        get(idx) {
            return idx === undefined ? this.toArray() : this[idx];
        }
        first() {
            return new MiniJQ(this[0] ? [this[0]] : []);
        }
        last() {
            return new MiniJQ(this.length ? [this[this.length - 1]] : []);
        }
        eq(idx) {
            const i = idx < 0 ? this.length + idx : idx;
            return new MiniJQ(this[i] ? [this[i]] : []);
        }
    }
    const $ = ((selector, context) => {
        if (typeof selector === 'function') {
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', () => selector(), { once: true });
            }
            else {
                queueMicrotask(() => {
                    try {
                        ;
                        selector();
                    }
                    catch {
                        // isolate extension ready callback errors
                    }
                });
            }
            return new MiniJQ([document.documentElement]);
        }
        if (!selector)
            return new MiniJQ([]);
        if (selector instanceof MiniJQ)
            return selector;
        if (selector instanceof Element)
            return new MiniJQ([selector]);
        if (selector === document)
            return new MiniJQ([document.documentElement]);
        if (selector === window)
            return new MiniJQ([document.documentElement]);
        if (typeof selector === 'string') {
            const trimmed = selector.trim();
            if (trimmed.startsWith('<'))
                return new MiniJQ(parseHtmlToNodes(trimmed));
            try {
                const root = context && 'querySelectorAll' in context ? context : document;
                return new MiniJQ(Array.from(root.querySelectorAll(trimmed)));
            }
            catch {
                return new MiniJQ([]);
            }
        }
        return new MiniJQ([]);
    });
    $.fn = MiniJQ.prototype;
    $.extend = (deepOrTarget, ...rest) => {
        if (typeof deepOrTarget === 'boolean') {
            const target = (rest[0] && isPlainObject$1(rest[0]) ? rest[0] : {});
            return deepOrTarget ? deepMerge(target, ...rest.slice(1)) : Object.assign(target, ...rest.slice(1));
        }
        const target = (isPlainObject$1(deepOrTarget) ? deepOrTarget : {});
        return Object.assign(target, ...rest);
    };
    $.get = async (url, cb) => {
        const resolved = rewriteStAssetUrl(url, getKnownExtIds());
        const res = await fetch(resolved);
        const text = await res.text();
        if (typeof cb === 'function')
            cb(text);
        return text;
    };
    $.post = async (url, data, cb) => {
        const resolved = rewriteStAssetUrl(url, getKnownExtIds());
        const res = await fetch(resolved, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: typeof data === 'string' ? data : JSON.stringify(data ?? {}),
        });
        const ct = res.headers.get('content-type') || '';
        const out = ct.includes('json') ? await res.json() : await res.text();
        if (typeof cb === 'function')
            cb(out);
        return out;
    };
    $.ajax = async (opts) => {
        try {
            const resolved = rewriteStAssetUrl(opts.url, getKnownExtIds());
            const method = (opts.method || opts.type || 'GET').toUpperCase();
            const init = { method, headers: opts.headers };
            if (method !== 'GET' && opts.data !== undefined) {
                init.body = typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data);
            }
            const res = await fetch(resolved, init);
            const data = opts.dataType === 'json' || (res.headers.get('content-type') || '').includes('json')
                ? await res.json()
                : await res.text();
            opts.success?.(data);
            return data;
        }
        catch (err) {
            opts.error?.(err);
            throw err;
        }
    };
    return $;
}
function wbEntryToStEntry(e, uid) {
    const secKeys = Array.isArray(e.secondaryKeys) ? e.secondaryKeys : [];
    return {
        uid,
        id: e.id,
        key: e.keys,
        keysecondary: secKeys,
        comment: e.comment ?? e.name,
        content: e.content,
        constant: e.constant,
        selective: Boolean(e.selective ?? secKeys.length > 0),
        selectiveLogic: 0,
        order: e.order,
        position: e.position === 'before' ? 0 : 1,
        disable: !e.enabled,
    };
}
function stEntryToWbEntry(raw, idx) {
    const posNum = Number(raw.position ?? 1);
    const pos = posNum === 0 || raw.position === 'before' ? 'before' : 'after';
    const keysRaw = Array.isArray(raw.key)
        ? raw.key
        : Array.isArray(raw.keys)
            ? raw.keys
            : typeof raw.key === 'string'
                ? raw.key.split(',').map((s) => s.trim()).filter(Boolean)
                : [];
    const secRaw = Array.isArray(raw.keysecondary)
        ? raw.keysecondary
        : Array.isArray(raw.secondaryKeys)
            ? raw.secondaryKeys
            : [];
    return {
        id: typeof raw.id === 'string' && raw.id.trim()
            ? raw.id.trim()
            : raw.uid !== undefined
                ? `st_${String(raw.uid)}`
                : `st_${Date.now()}_${idx}`,
        name: String(raw.comment ?? raw.name ?? `词条 #${idx + 1}`),
        comment: typeof raw.comment === 'string' ? raw.comment : undefined,
        keys: keysRaw.map(String),
        secondaryKeys: secRaw.map(String),
        content: String(raw.content ?? ''),
        constant: Boolean(raw.constant),
        selective: Boolean(raw.selective ?? secRaw.length > 0),
        enabled: raw.disable !== undefined ? !Boolean(raw.disable) : raw.enabled !== false,
        order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : 100,
        position: pos,
    };
}
class StCompatRuntime {
    revision = 0;
    drawerOpen = false;
    booted = false;
    installed = false;
    userScripts = [];
    stExtensions = [];
    scriptStatuses = {};
    extensionStatuses = {};
    scriptButtonsMap = new Map();
    runningScriptCleanups = new Map();
    loadedExtensionIds = new Set();
    extSettingsStore = {};
    cachedWorldbooks = [];
    customMacros = new Map();
    settingsSaveTimer = null;
    metadataSaveTimer = null;
    listeners = new Set();
    snapshotCache = null;
    unsubStore = null;
    ownGlobalsInstalled = [];
    subscribe = (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };
    emit() {
        this.revision++;
        this.snapshotCache = null;
        for (const fn of this.listeners) {
            try {
                fn();
            }
            catch {
                // ignore listener failure
            }
        }
    }
    getSnapshot = () => {
        if (this.snapshotCache && this.snapshotCache.revision === this.revision) {
            return this.snapshotCache;
        }
        const buttons = [];
        for (const list of this.scriptButtonsMap.values()) {
            for (const b of list) {
                if (b.visible)
                    buttons.push(b);
            }
        }
        this.snapshotCache = {
            revision: this.revision,
            drawerOpen: this.drawerOpen,
            booted: this.booted,
            userScripts: this.userScripts.slice(),
            stExtensions: this.stExtensions.slice(),
            scriptStatuses: { ...this.scriptStatuses },
            extensionStatuses: { ...this.extensionStatuses },
            scriptButtons: buttons,
        };
        return this.snapshotCache;
    };
    getAutoRunCardScripts() {
        try {
            return window.localStorage.getItem(AUTO_CARD_SCRIPTS_KEY) !== '0';
        }
        catch {
            return true;
        }
    }
    hasActiveCompat() {
        return this.stExtensions.some((e) => e.enabled) || this.userScripts.some((s) => s.enabled);
    }
    setAutoRunCardScripts(enabled) {
        try {
            window.localStorage.setItem(AUTO_CARD_SCRIPTS_KEY, enabled ? '1' : '0');
        }
        catch {
            // ignore storage errors
        }
        this.emit();
    }
    openDrawer() {
        this.drawerOpen = true;
        this.emit();
        void this.syncForCurrentState(true);
    }
    closeDrawer() {
        this.drawerOpen = false;
        this.emit();
    }
    toggleDrawer() {
        if (this.drawerOpen)
            this.closeDrawer();
        else
            this.openDrawer();
    }
    async refreshCatalog() {
        try {
            const [scriptsRes, extsRes] = await Promise.all([
                api.listUserScripts().catch(() => ({ scripts: [] })),
                api.listStExtensions().catch(() => ({ extensions: [] })),
            ]);
            this.userScripts = scriptsRes.scripts;
            this.stExtensions = extsRes.extensions;
            this.emit();
            await this.syncForCurrentState(false);
        }
        catch {
            // Non-fatal on startup
        }
    }
    async hydrateSupportData() {
        try {
            const [settingsRes, wbRes] = await Promise.all([
                api.getExtGlobalSettings(ST_SETTINGS_NS).catch(() => ({ namespace: ST_SETTINGS_NS, data: null })),
                api.listExtWorldbooks({ includeDisabled: true }).catch(() => ({ worldbooks: [] })),
            ]);
            if (isPlainObject$1(settingsRes.data)) {
                deepMerge(this.extSettingsStore, settingsRes.data);
            }
            this.cachedWorldbooks = wbRes.worldbooks;
        }
        catch {
            // Non-fatal
        }
    }
    scheduleSaveExtensionSettings() {
        if (this.settingsSaveTimer)
            clearTimeout(this.settingsSaveTimer);
        this.settingsSaveTimer = setTimeout(() => {
            this.settingsSaveTimer = null;
            void api.setExtGlobalSettings(ST_SETTINGS_NS, cloneJson(this.extSettingsStore)).catch(() => {
                // ignore save error
            });
        }, 350);
    }
    scheduleSaveChatMetadata() {
        if (this.metadataSaveTimer)
            clearTimeout(this.metadataSaveTimer);
        this.metadataSaveTimer = setTimeout(() => {
            this.metadataSaveTimer = null;
            const sid = tavernStore.getSnapshot().activeSessionId;
            if (!sid)
                return;
            const stCtx = clientExtensionRuntime.publicApi.getContext();
            if (stCtx.chatMetadata && typeof stCtx.chatMetadata === 'object') {
                void api.setExtSessionData(sid, ST_METADATA_NS, cloneJson(stCtx.chatMetadata)).catch(() => {
                    // ignore
                });
            }
        }, 400);
    }
    substituteParams(raw, customUser, customChar) {
        const detail = tavernStore.getActiveSessionDetail();
        const user = customUser ?? detail?.persona?.name ?? 'User';
        const char = customChar ?? detail?.card?.name ?? 'Character';
        let out = String(raw ?? '')
            .replace(/\{\{\s*user\s*\}\}/gi, user)
            .replace(/\{\{\s*char\s*\}\}/gi, char);
        for (const [key, val] of this.customMacros.entries()) {
            const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const resolved = typeof val === 'function' ? String(val() ?? '') : String(val ?? '');
            out = out.replace(new RegExp(`\\{\\{\\s*${escaped}\\s*\\}\\}`, 'gi'), resolved);
        }
        return out;
    }
    async renderExtensionTemplateAsync(extPath, templateName, templateData) {
        const cleanPath = String(extPath || '').replace(/^\/+/, '').replace(/^third-party\//i, '');
        const dirName = cleanPath.split('/')[0] || cleanPath;
        const norm = dirName.toLowerCase().replace(/[^a-z0-9]/g, '');
        const ext = this.stExtensions.find((e) => e.id.toLowerCase() === dirName.toLowerCase()) ??
            this.stExtensions.find((e) => e.id.toLowerCase().replace(/[^a-z0-9]/g, '') === norm);
        if (!ext)
            return '';
        const tplFile = templateName.endsWith('.html') ? templateName : `${templateName}.html`;
        const subPrefix = cleanPath.includes('/') ? `${cleanPath.split('/').slice(1).join('/')}/` : '';
        const candidates = [
            `${subPrefix}${tplFile}`,
            `${subPrefix}templates/${tplFile}`,
            tplFile,
            `templates/${tplFile}`,
        ];
        for (const rel of candidates) {
            try {
                const res = await fetch(`/api/tavern/ext/st-extensions/${encodeURIComponent(ext.id)}/files/${rel}`);
                if (res.ok) {
                    let html = await res.text();
                    if (templateData && isPlainObject$1(templateData)) {
                        for (const [k, v] of Object.entries(templateData)) {
                            html = html.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'g'), String(v ?? ''));
                        }
                    }
                    return html;
                }
            }
            catch {
                // try next candidate
            }
        }
        return '';
    }
    async loadWorldInfoByName(nameOrId) {
        const res = await api.listExtWorldbooks({ includeDisabled: true });
        this.cachedWorldbooks = res.worldbooks;
        const book = res.worldbooks.find((w) => w.name === nameOrId || w.id === nameOrId);
        if (!book)
            return { entries: {} };
        const entries = {};
        book.entries.forEach((e, idx) => {
            entries[String(idx)] = wbEntryToStEntry(e, idx);
        });
        return { entries };
    }
    async saveWorldInfoByName(nameOrId, data) {
        const res = await api.listExtWorldbooks({ includeDisabled: true });
        this.cachedWorldbooks = res.worldbooks;
        let book = res.worldbooks.find((w) => w.name === nameOrId || w.id === nameOrId);
        const rawEntries = data && isPlainObject$1(data.entries) ? Object.values(data.entries) : [];
        const converted = rawEntries.map((r, idx) => stEntryToWbEntry(r, idx));
        if (!book) {
            book = await api.createExtWorldbook({ name: nameOrId, entries: converted, enabled: true });
        }
        else {
            book = await api.upsertExtWorldbookEntries(book.id, converted, true);
        }
        const nextRes = await api.listExtWorldbooks({ includeDisabled: true }).catch(() => null);
        if (nextRes)
            this.cachedWorldbooks = nextRes.worldbooks;
        clientExtensionRuntime.publicApi.eventSource.emit(TAVERN_EXT_EVENT_TYPES.WORLDINFO_UPDATED, {
            name: book.name,
            id: book.id,
        });
        return true;
    }
    async callGenericPopup(content, type = 1, inputValue = '') {
        if (typeof document === 'undefined')
            return 1;
        return await new Promise((resolve) => {
            const backdrop = document.createElement('div');
            backdrop.className = 'tv3-modal-backdrop';
            backdrop.style.zIndex = '99999';
            const card = document.createElement('div');
            card.className = 'tv3-modal';
            card.style.maxWidth = '560px';
            card.style.padding = '16px';
            const body = document.createElement('div');
            body.style.maxHeight = '65vh';
            body.style.overflow = 'auto';
            body.style.fontSize = '13px';
            if (content instanceof Element) {
                body.appendChild(content);
            }
            else if (typeof content === 'string' && content.trim().startsWith('<')) {
                body.innerHTML = content;
            }
            else {
                body.textContent = String(content ?? '');
            }
            card.appendChild(body);
            let inputEl = null;
            if (type === 3) {
                inputEl = document.createElement('input');
                inputEl.className = 'tv3-input';
                inputEl.value = String(inputValue ?? '');
                inputEl.style.marginTop = '12px';
                card.appendChild(inputEl);
            }
            const footer = document.createElement('div');
            footer.className = 'tv3-row';
            footer.style.justifyContent = 'flex-end';
            footer.style.gap = '8px';
            footer.style.marginTop = '14px';
            const close = (val) => {
                backdrop.remove();
                resolve(val);
            };
            if (type === 2 || type === 3) {
                const cancelBtn = document.createElement('button');
                cancelBtn.className = 'tv3-btn tv3-btn-ghost';
                cancelBtn.textContent = '取消';
                cancelBtn.onclick = () => close(type === 3 ? null : 0);
                footer.appendChild(cancelBtn);
            }
            const okBtn = document.createElement('button');
            okBtn.className = 'tv3-btn tv3-btn-primary';
            okBtn.textContent = '确定';
            okBtn.onclick = () => close(type === 3 ? (inputEl?.value ?? '') : 1);
            footer.appendChild(okBtn);
            card.appendChild(footer);
            backdrop.appendChild(card);
            document.body.appendChild(backdrop);
        });
    }
    buildTavernHelperFacade(scriptCtx) {
        const extApi = clientExtensionRuntime.publicApi;
        const self = this;
        const scriptId = scriptCtx?.id ?? 'global';
        const scriptName = scriptCtx?.name ?? 'dsh-tavern';
        const getButtonEvent = (name) => `tv3:script-btn:${scriptId}:${name}`;
        const findWorldbook = async (nameOrId) => {
            const res = await api.listExtWorldbooks({ includeDisabled: true });
            self.cachedWorldbooks = res.worldbooks;
            return res.worldbooks.find((w) => w.name === nameOrId || w.id === nameOrId) ?? null;
        };
        return {
            tavern_events: extApi.event_types,
            iframe_events: {
                MESSAGE_IFRAME_RENDER_STARTED: 'message_iframe_render_started',
                MESSAGE_IFRAME_RENDER_ENDED: 'message_iframe_render_ended',
                GENERATION_STARTED: 'generation_started',
                GENERATION_ENDED: 'generation_ended',
                STREAM_TOKEN_RECEIVED_FULLY: 'stream_token_received_fully',
                STREAM_TOKEN_RECEIVED_INCREMENTALLY: 'stream_token_received_incrementally',
            },
            eventOn: (ev, fn) => extApi.eventSource.on(ev, fn),
            eventOnce: (ev, fn) => extApi.eventSource.once(ev, fn),
            eventOff: (ev, fn) => extApi.eventSource.off(ev, fn),
            eventRemoveListener: (ev, fn) => extApi.eventSource.off(ev, fn),
            eventMakeLast: (ev, fn) => extApi.eventSource.on(ev, fn),
            eventMakeFirst: (ev, fn) => extApi.eventSource.on(ev, fn),
            eventEmit: (ev, ...args) => extApi.eventSource.emit(ev, ...args),
            eventEmitAndWait: async (ev, ...args) => extApi.eventSource.emit(ev, ...args),
            triggerSlash: async (cmd) => {
                const res = await extApi.executeSlashCommand(String(cmd || ''));
                return res.output ?? '';
            },
            getVariables: (opts) => {
                if (opts?.type === 'global') {
                    return cloneJson(self.extSettingsStore.__global_vars ?? {});
                }
                return { stat_data: cloneJson(extApi.getVariables()) };
            },
            getAllVariables: () => ({ stat_data: cloneJson(extApi.getVariables()) }),
            replaceVariables: async (next, opts) => {
                if (opts?.type === 'global') {
                    self.extSettingsStore.__global_vars = cloneJson(next);
                    self.scheduleSaveExtensionSettings();
                    return next;
                }
                const inner = isPlainObject$1(next?.stat_data) ? next.stat_data : next;
                await extApi.patchVariables(inner, { mode: 'replace', source: `script:${scriptId}` });
                return { stat_data: inner };
            },
            insertOrAssignVariables: async (patch, opts) => {
                if (opts?.type === 'global') {
                    const cur = isPlainObject$1(self.extSettingsStore.__global_vars)
                        ? self.extSettingsStore.__global_vars
                        : {};
                    deepMerge(cur, patch);
                    self.extSettingsStore.__global_vars = cur;
                    self.scheduleSaveExtensionSettings();
                    return cur;
                }
                const inner = isPlainObject$1(patch?.stat_data) ? patch.stat_data : patch;
                await extApi.patchVariables(inner, { mode: 'merge', source: `script:${scriptId}` });
                return { stat_data: extApi.getVariables() };
            },
            insertVariables: async (patch, opts) => {
                if (opts?.type === 'global') {
                    const cur = isPlainObject$1(self.extSettingsStore.__global_vars)
                        ? self.extSettingsStore.__global_vars
                        : {};
                    for (const [k, v] of Object.entries(patch || {})) {
                        if (!(k in cur))
                            cur[k] = cloneJson(v);
                    }
                    self.extSettingsStore.__global_vars = cur;
                    self.scheduleSaveExtensionSettings();
                    return cur;
                }
                const cur = extApi.getVariables();
                const inner = isPlainObject$1(patch?.stat_data) ? patch.stat_data : patch;
                const toAdd = {};
                for (const [k, v] of Object.entries(inner || {})) {
                    if (!(k in cur))
                        toAdd[k] = v;
                }
                if (Object.keys(toAdd).length > 0) {
                    await extApi.patchVariables(toAdd, { mode: 'merge', source: `script:${scriptId}` });
                }
                return { stat_data: extApi.getVariables() };
            },
            updateVariablesWith: async (updater, opts) => {
                const cur = opts?.type === 'global'
                    ? cloneJson(self.extSettingsStore.__global_vars ?? {})
                    : { stat_data: cloneJson(extApi.getVariables()) };
                const res = updater(cur);
                const finalObj = isPlainObject$1(res) ? res : cur;
                if (opts?.type === 'global') {
                    self.extSettingsStore.__global_vars = finalObj;
                    self.scheduleSaveExtensionSettings();
                    return finalObj;
                }
                const inner = isPlainObject$1(finalObj.stat_data) ? finalObj.stat_data : finalObj;
                await extApi.patchVariables(inner, { mode: 'replace', source: `script:${scriptId}` });
                return { stat_data: inner };
            },
            deleteVariable: async (varPath, opts) => {
                if (opts?.type === 'global') {
                    const cur = isPlainObject$1(self.extSettingsStore.__global_vars)
                        ? self.extSettingsStore.__global_vars
                        : {};
                    const segs = String(varPath || '').split('.').filter(Boolean);
                    if (segs.length === 1)
                        delete cur[segs[0]];
                    self.extSettingsStore.__global_vars = cur;
                    self.scheduleSaveExtensionSettings();
                    return cur;
                }
                const cur = cloneJson(extApi.getVariables());
                const cleaned = String(varPath || '').replace(/^stat_data\.?/i, '');
                const segs = cleaned.split('.').filter(Boolean);
                if (segs.length === 1) {
                    delete cur[segs[0]];
                }
                else if (segs.length > 1) {
                    const parent = getByPath$1(cur, segs.slice(0, -1));
                    if (isPlainObject$1(parent))
                        delete parent[segs[segs.length - 1]];
                }
                await extApi.patchVariables(cur, { mode: 'replace', source: `script:${scriptId}` });
                return { stat_data: cur };
            },
            getChatMessages: async (range) => {
                const ctx = await extApi.getSessionContext(undefined, 50);
                const msgs = ctx.recentMessages.map((m, idx) => ({
                    message_id: idx,
                    name: m.role === 'user' ? ctx.persona?.name ?? 'User' : ctx.card?.name ?? 'Assistant',
                    role: m.role,
                    is_user: m.role === 'user',
                    is_hidden: false,
                    message: m.text,
                    mes: m.text,
                }));
                if (typeof range === 'number') {
                    const idx = range < 0 ? msgs.length + range : range;
                    return msgs[idx] ? [msgs[idx]] : [];
                }
                return msgs;
            },
            getLastMessageId: () => 0,
            getCurrentMessageId: () => 0,
            getWorldbookNames: () => self.cachedWorldbooks.map((w) => w.name),
            getGlobalWorldbookNames: () => self.cachedWorldbooks.filter((w) => w.source === 'global').map((w) => w.name),
            getCharWorldbookNames: () => {
                const detail = tavernStore.getActiveSessionDetail();
                const primary = detail?.binding.worldbookIds?.[0];
                const primaryBook = primary ? self.cachedWorldbooks.find((w) => w.id === primary) : undefined;
                return {
                    primary: primaryBook?.name ?? null,
                    additional: (detail?.binding.worldbookIds ?? [])
                        .slice(1)
                        .map((id) => self.cachedWorldbooks.find((w) => w.id === id)?.name)
                        .filter((x) => Boolean(x)),
                };
            },
            getWorldbook: async (nameOrId) => {
                const book = await findWorldbook(nameOrId);
                if (!book)
                    return [];
                return book.entries.map((e, idx) => wbEntryToStEntry(e, idx));
            },
            createWorldbookEntries: async (nameOrId, entries) => {
                let book = await findWorldbook(nameOrId);
                const converted = (entries || []).map((r, idx) => stEntryToWbEntry(r, idx));
                if (!book) {
                    book = await api.createExtWorldbook({ name: nameOrId, entries: converted, enabled: true });
                }
                else {
                    book = await api.upsertExtWorldbookEntries(book.id, converted, false);
                }
                await self.hydrateSupportData();
                return { worldbook: book.entries.map((e, idx) => wbEntryToStEntry(e, idx)) };
            },
            replaceWorldbook: async (nameOrId, entries) => {
                let book = await findWorldbook(nameOrId);
                const converted = (entries || []).map((r, idx) => stEntryToWbEntry(r, idx));
                if (!book) {
                    book = await api.createExtWorldbook({ name: nameOrId, entries: converted, enabled: true });
                }
                else {
                    book = await api.upsertExtWorldbookEntries(book.id, converted, true);
                }
                await self.hydrateSupportData();
                return book.entries.map((e, idx) => wbEntryToStEntry(e, idx));
            },
            updateWorldbookWith: async (nameOrId, updater) => {
                const book = await findWorldbook(nameOrId);
                if (!book)
                    return [];
                const draft = book.entries.map((e, idx) => wbEntryToStEntry(e, idx));
                const next = updater(draft);
                const finalList = Array.isArray(next) ? next : draft;
                const updated = await api.upsertExtWorldbookEntries(book.id, finalList.map((r, idx) => stEntryToWbEntry(r, idx)), true);
                await self.hydrateSupportData();
                return updated.entries.map((e, idx) => wbEntryToStEntry(e, idx));
            },
            deleteWorldbookEntries: async (nameOrId, predicate) => {
                const book = await findWorldbook(nameOrId);
                if (!book)
                    return { worldbook: [], deleted_entries: [] };
                const stEntries = book.entries.map((e, idx) => wbEntryToStEntry(e, idx));
                const kept = [];
                const deleted = [];
                for (const entry of stEntries) {
                    if (predicate(entry))
                        deleted.push(entry);
                    else
                        kept.push(entry);
                }
                const updated = await api.upsertExtWorldbookEntries(book.id, kept.map((r, idx) => stEntryToWbEntry(r, idx)), true);
                await self.hydrateSupportData();
                return {
                    worldbook: updated.entries.map((e, idx) => wbEntryToStEntry(e, idx)),
                    deleted_entries: deleted,
                };
            },
            injectPrompts: async (prompts) => {
                for (let i = 0; i < (prompts || []).length; i++) {
                    const p = prompts[i];
                    const key = p.id || `${scriptId}:inject:${i}`;
                    const pos = p.position === 'in_chat'
                        ? 'in-chat'
                        : p.position === 'before_prompt'
                            ? 'before-prompt'
                            : 'after-prompt';
                    const role = p.role === 'user' || p.role === 'assistant' ? p.role : 'system';
                    await extApi.setExtensionPrompt(key, String(p.content || ''), {
                        namespace: scriptId,
                        position: pos,
                        depth: typeof p.depth === 'number' ? p.depth : 0,
                        role,
                        scan: Boolean(p.should_scan),
                    });
                }
            },
            uninjectPrompts: async (ids) => {
                for (const key of ids || []) {
                    await extApi.clearExtensionPrompt(key);
                }
            },
            generateRaw: async (opts) => {
                const messages = [];
                if (Array.isArray(opts?.ordered_prompts)) {
                    for (const item of opts.ordered_prompts) {
                        if (typeof item === 'object' && item && typeof item.content === 'string') {
                            const r = item.role === 'system' || item.role === 'assistant' ? item.role : 'user';
                            messages.push({ role: r, content: item.content });
                        }
                    }
                }
                const userText = String(opts?.user_input ?? opts?.prompt ?? '').trim();
                if (userText)
                    messages.push({ role: 'user', content: userText });
                const res = await extApi.callAuxLlm({
                    messages: messages.length ? messages : [{ role: 'user', content: '请继续。' }],
                    model: opts?.custom_api?.model,
                    temperature: opts?.custom_api?.temperature,
                    maxTokens: opts?.custom_api?.max_tokens,
                });
                return res.text;
            },
            generate: async (opts) => {
                const extra = Array.isArray(opts?.injects) ? opts.injects.map((i) => i.content).join('\n') : '';
                const prompt = [extra, opts?.user_input || ''].filter(Boolean).join('\n\n');
                return await extApi.generateQuietPrompt({ quietPrompt: prompt || '请继续剧情。' });
            },
            stopAllGeneration: () => false,
            substitudeMacros: (s) => self.substituteParams(s),
            substituteParams: (s) => self.substituteParams(s),
            registerMacroLike: (regexOrName, fn) => {
                if (typeof regexOrName === 'string') {
                    self.customMacros.set(regexOrName, fn);
                }
            },
            unregisterMacroLike: (name) => {
                self.customMacros.delete(name);
            },
            getScriptId: () => scriptId,
            getScriptName: () => scriptName,
            getIframeName: () => scriptId,
            getButtonEvent,
            getScriptButtons: () => (self.scriptButtonsMap.get(scriptId) ?? []).map((b) => ({ name: b.name, visible: b.visible })),
            replaceScriptButtons: (buttons) => {
                const list = (buttons || [])
                    .filter((b) => b && typeof b.name === 'string' && b.name.trim())
                    .map((b) => ({
                    scriptId,
                    scriptName,
                    name: b.name.trim(),
                    visible: b.visible !== false,
                }));
                self.scriptButtonsMap.set(scriptId, list);
                self.emit();
            },
            appendInexistentScriptButtons: (buttons) => {
                const cur = self.scriptButtonsMap.get(scriptId) ?? [];
                const existingNames = new Set(cur.map((b) => b.name));
                const next = cur.slice();
                for (const b of buttons || []) {
                    if (b && typeof b.name === 'string' && b.name.trim() && !existingNames.has(b.name.trim())) {
                        next.push({
                            scriptId,
                            scriptName,
                            name: b.name.trim(),
                            visible: b.visible !== false,
                        });
                        existingNames.add(b.name.trim());
                    }
                }
                self.scriptButtonsMap.set(scriptId, next);
                self.emit();
            },
        };
    }
    triggerScriptButton(scriptId, buttonName) {
        const evName = `tv3:script-btn:${scriptId}:${buttonName}`;
        clientExtensionRuntime.publicApi.eventSource.emit(evName, { scriptId, name: buttonName });
        clientExtensionRuntime.publicApi.eventSource.emit(buttonName, { scriptId, name: buttonName });
    }
    /** Install non-destructive ST & TavernHelper global shims. */
    install() {
        if (this.installed || typeof window === 'undefined')
            return () => { };
        this.installed = true;
        const win = window;
        // Always mount internal shim bridge consumed by `/api/tavern/st-compat/*.js`
        win.__DSH_TAVERN_ST_SHIM__ = {
            getExtensionSettingsStore: () => this.extSettingsStore,
            saveSettingsDebounced: () => this.scheduleSaveExtensionSettings(),
            saveMetadataDebounced: () => this.scheduleSaveChatMetadata(),
            renderExtensionTemplateAsync: (p, t, d) => this.renderExtensionTemplateAsync(p, t, d),
            loadWorldInfo: (name) => this.loadWorldInfoByName(name),
            saveWorldInfo: (name, data) => this.saveWorldInfoByName(name, data),
            createNewWorldInfo: async (name) => {
                await api.createExtWorldbook({ name, entries: [], enabled: true });
                await this.hydrateSupportData();
                return true;
            },
            createWorldInfoEntry: (_name, data) => {
                const uid = Date.now();
                const entry = {
                    uid,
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
                if (data && isPlainObject$1(data.entries)) {
                    data.entries[String(uid)] = entry;
                }
                return entry;
            },
            getCachedWorldbookNames: () => this.cachedWorldbooks.map((w) => w.name),
            refreshWorldbooksCache: () => this.hydrateSupportData(),
            generateRaw: (opts) => this.buildTavernHelperFacade().generateRaw(opts),
            generate: (opts) => this.buildTavernHelperFacade().generate(opts),
            substituteParams: (s, u, c) => this.substituteParams(s, u, c),
            registerMacro: (name, val) => this.customMacros.set(name, val),
            unregisterMacro: (name) => this.customMacros.delete(name),
            callGenericPopup: (content, type, inputValue) => this.callGenericPopup(content, type, inputValue),
            setExtGlobalKey: (k, v) => {
                this.extSettingsStore[k] = v;
                this.scheduleSaveExtensionSettings();
                return Promise.resolve();
            },
            getVariableByScope: (name, scope) => {
                if (scope === 'global')
                    return getByPath$1(this.extSettingsStore.__global_vars, name);
                return getByPath$1(clientExtensionRuntime.publicApi.getVariables(), name);
            },
            setVariableByScope: (name, value, scope) => {
                if (scope === 'global') {
                    if (!isPlainObject$1(this.extSettingsStore.__global_vars))
                        this.extSettingsStore.__global_vars = {};
                    setByPath(this.extSettingsStore.__global_vars, name, value);
                    this.scheduleSaveExtensionSettings();
                }
                else {
                    void clientExtensionRuntime.publicApi.patchVariables({ [name]: value }, { mode: 'merge', source: 'st-compat' });
                }
            },
            reloadCurrentChat: async () => {
                const sid = tavernStore.getSnapshot().activeSessionId;
                if (sid) {
                    const detail = await api.getSessionDetail(sid).catch(() => null);
                    if (detail)
                        tavernStore.setSessionDetail(detail);
                }
            },
        };
        const installIfAbsent = (key, value) => {
            if (win[key] === undefined) {
                win[key] = value;
                this.ownGlobalsInstalled.push(key);
            }
        };
        installIfAbsent('toastr', {
            success: (msg, title) => tavernStore.toast(title ? `${title}: ${msg}` : String(msg), 'ok'),
            info: (msg, title) => tavernStore.toast(title ? `${title}: ${msg}` : String(msg), 'info'),
            warning: (msg, title) => tavernStore.toast(title ? `${title}: ${msg}` : String(msg), 'info'),
            error: (msg, title) => tavernStore.toast(title ? `${title}: ${msg}` : String(msg), 'err'),
            clear: () => { },
            remove: () => { },
            options: {},
        });
        installIfAbsent('_', createMiniLodash());
        const miniJq = createMiniJQuery(() => this.stExtensions.map((e) => e.id));
        installIfAbsent('jQuery', miniJq);
        installIfAbsent('$', miniJq);
        installIfAbsent('TavernHelper', this.buildTavernHelperFacade());
        // Sync whenever Tavern active session changes
        this.unsubStore = tavernStore.subscribe(() => {
            const activeDetail = tavernStore.getActiveSessionDetail();
            if (activeDetail?.binding.enabled && (this.userScripts.some((s) => s.enabled) || this.stExtensions.some((e) => e.enabled))) {
                void this.syncForCurrentState(false);
            }
        });
        // Initial async catalog hydration (non-blocking; does not execute anything unless enabled + Tavern session)
        void this.hydrateSupportData().then(() => this.refreshCatalog());
        return () => this.dispose();
    }
    stopUserScript(scriptId) {
        const cleanups = this.runningScriptCleanups.get(scriptId);
        if (cleanups) {
            for (const fn of cleanups) {
                try {
                    fn();
                }
                catch {
                    // ignore
                }
            }
            this.runningScriptCleanups.delete(scriptId);
        }
        this.scriptButtonsMap.delete(scriptId);
        delete this.scriptStatuses[scriptId];
    }
    runUserScript(script) {
        this.stopUserScript(script.id);
        const cleanups = [];
        const extApi = clientExtensionRuntime.publicApi;
        // Wrap eventOn so disabling the script cleanly removes its listeners
        const baseHelper = this.buildTavernHelperFacade({ id: script.id, name: script.name });
        const trackedEventOn = (ev, fn) => {
            const off = extApi.eventSource.on(ev, fn);
            cleanups.push(off);
            return off;
        };
        const trackedEventOnce = (ev, fn) => {
            const off = extApi.eventSource.once(ev, fn);
            cleanups.push(off);
            return off;
        };
        const helper = {
            ...baseHelper,
            eventOn: trackedEventOn,
            eventOnce: trackedEventOnce,
            eventMakeLast: trackedEventOn,
            eventMakeFirst: trackedEventOn,
        };
        // Seed script buttons defined in JSON metadata
        if (script.button?.enabled && Array.isArray(script.button.buttons) && script.button.buttons.length > 0) {
            helper.replaceScriptButtons(script.button.buttons);
        }
        this.runningScriptCleanups.set(script.id, cleanups);
        this.scriptStatuses[script.id] = { state: 'running', updatedAt: Date.now() };
        try {
            const win = window;
            const argNames = [
                'TavernHelper',
                'SillyTavern',
                '$',
                'jQuery',
                '_',
                'toastr',
                'eventOn',
                'eventOnce',
                'eventOff',
                'eventRemoveListener',
                'eventEmit',
                'eventMakeLast',
                'eventMakeFirst',
                'tavern_events',
                'iframe_events',
                'triggerSlash',
                'getVariables',
                'getAllVariables',
                'replaceVariables',
                'insertOrAssignVariables',
                'insertVariables',
                'updateVariablesWith',
                'deleteVariable',
                'getChatMessages',
                'getLastMessageId',
                'getCurrentMessageId',
                'getWorldbookNames',
                'getWorldbook',
                'createWorldbookEntries',
                'replaceWorldbook',
                'updateWorldbookWith',
                'deleteWorldbookEntries',
                'getCharWorldbookNames',
                'getGlobalWorldbookNames',
                'generate',
                'generateRaw',
                'injectPrompts',
                'uninjectPrompts',
                'substitudeMacros',
                'substituteParams',
                'getScriptId',
                'getScriptName',
                'getButtonEvent',
                'getScriptButtons',
                'replaceScriptButtons',
                'appendInexistentScriptButtons',
            ];
            const argValues = [
                helper,
                win.SillyTavern,
                win.$,
                win.jQuery,
                win._,
                win.toastr,
                helper.eventOn,
                helper.eventOnce,
                helper.eventOff,
                helper.eventRemoveListener,
                helper.eventEmit,
                helper.eventMakeLast,
                helper.eventMakeFirst,
                helper.tavern_events,
                helper.iframe_events,
                helper.triggerSlash,
                helper.getVariables,
                helper.getAllVariables,
                helper.replaceVariables,
                helper.insertOrAssignVariables,
                helper.insertVariables,
                helper.updateVariablesWith,
                helper.deleteVariable,
                helper.getChatMessages,
                helper.getLastMessageId,
                helper.getCurrentMessageId,
                helper.getWorldbookNames,
                helper.getWorldbook,
                helper.createWorldbookEntries,
                helper.replaceWorldbook,
                helper.updateWorldbookWith,
                helper.deleteWorldbookEntries,
                helper.getCharWorldbookNames,
                helper.getGlobalWorldbookNames,
                helper.generate,
                helper.generateRaw,
                helper.injectPrompts,
                helper.uninjectPrompts,
                helper.substitudeMacros,
                helper.substituteParams,
                helper.getScriptId,
                helper.getScriptName,
                helper.getButtonEvent,
                helper.getScriptButtons,
                helper.replaceScriptButtons,
                helper.appendInexistentScriptButtons,
            ];
            // Execute inside an async IIFE so top-level `await` in JS-Slash-Runner scripts works seamlessly
            const AsyncFn = Object.getPrototypeOf(async function () { }).constructor;
            const runner = new AsyncFn(...argNames, `"use strict";\n${script.content}`);
            void Promise.resolve(runner(...argValues)).catch((err) => {
                this.scriptStatuses[script.id] = {
                    state: 'error',
                    error: err instanceof Error ? err.message : String(err),
                    updatedAt: Date.now(),
                };
                this.emit();
            });
        }
        catch (err) {
            this.scriptStatuses[script.id] = {
                state: 'error',
                error: err instanceof Error ? err.message : String(err),
                updatedAt: Date.now(),
            };
        }
        this.emit();
    }
    async loadStExtension(ext, forceReload = false) {
        if (!ext.enabled)
            return;
        if (!forceReload && this.loadedExtensionIds.has(ext.id))
            return;
        this.loadedExtensionIds.add(ext.id);
        this.extensionStatuses[ext.id] = { state: 'loading', updatedAt: Date.now() };
        this.emit();
        try {
            // 1. Mount extension stylesheet if present
            if (ext.cssUrl && typeof document !== 'undefined') {
                const linkId = `tv3-st-ext-css-${ext.id}`;
                let linkEl = document.getElementById(linkId);
                if (!linkEl) {
                    linkEl = document.createElement('link');
                    linkEl.id = linkId;
                    linkEl.rel = 'stylesheet';
                    linkEl.dataset.tv3StExt = ext.id;
                    document.head.appendChild(linkEl);
                }
                linkEl.href = `${ext.cssUrl}?v=${ext.updatedAt}`;
            }
            // 2. Dynamically import extension ES module (Host rewrites ST core imports in memory!)
            if (ext.jsUrl) {
                const importUrl = `${ext.jsUrl}?v=${ext.updatedAt}${forceReload ? `&r=${Date.now()}` : ''}`;
                await import(/* @vite-ignore */ importUrl);
            }
            this.extensionStatuses[ext.id] = { state: 'running', updatedAt: Date.now() };
        }
        catch (err) {
            this.extensionStatuses[ext.id] = {
                state: 'error',
                error: err instanceof Error ? err.message : String(err),
                updatedAt: Date.now(),
            };
        }
        this.emit();
    }
    unloadStExtensionCss(extId) {
        if (typeof document === 'undefined')
            return;
        const linkEl = document.getElementById(`tv3-st-ext-css-${extId}`);
        linkEl?.remove();
        this.loadedExtensionIds.delete(extId);
        delete this.extensionStatuses[extId];
    }
    /**
     * Boot enabled user scripts & installed ST extensions ONLY when appropriate:
     *  - Active session has `binding.enabled === true`, OR
     *  - User explicitly requested boot (e.g. opened ST Extension Drawer or clicked "立即加载").
     */
    async syncForCurrentState(forceBoot = false) {
        const activeDetail = tavernStore.getActiveSessionDetail();
        const shouldRun = forceBoot || this.drawerOpen || Boolean(activeDetail?.binding.enabled);
        if (!shouldRun)
            return;
        if (!this.booted) {
            this.booted = true;
            await this.hydrateSupportData();
        }
        // Seed live ST `chat[]` from backend session context if active Tavern session is present
        if (activeDetail?.binding.enabled && this.hasActiveCompat()) {
            void api
                .getExtSessionContext(activeDetail.sessionId, 100)
                .then((ctx) => {
                stChatDomBridge.seedFromBackendMessages(activeDetail.sessionId, ctx.recentMessages, ctx.persona?.name || 'User', ctx.card?.name || 'Character');
            })
                .catch(() => {
                // Non-fatal; live DOM sweep still populates chat[]
            });
        }
        // 1. Reconcile User Scripts
        const enabledScriptIds = new Set(this.userScripts.filter((s) => s.enabled).map((s) => s.id));
        for (const runningId of Array.from(this.runningScriptCleanups.keys())) {
            if (!enabledScriptIds.has(runningId)) {
                this.stopUserScript(runningId);
            }
        }
        for (const script of this.userScripts) {
            if (script.enabled && !this.runningScriptCleanups.has(script.id)) {
                this.runUserScript(script);
            }
        }
        // 2. Reconcile Installed ST Extensions
        const enabledExtIds = new Set(this.stExtensions.filter((e) => e.enabled).map((e) => e.id));
        for (const loadedId of Array.from(this.loadedExtensionIds)) {
            if (!enabledExtIds.has(loadedId)) {
                this.unloadStExtensionCss(loadedId);
            }
        }
        for (const ext of this.stExtensions) {
            if (ext.enabled && !this.loadedExtensionIds.has(ext.id)) {
                await this.loadStExtension(ext);
            }
        }
        this.emit();
    }
    async reloadUserScript(id) {
        const script = this.userScripts.find((s) => s.id === id);
        if (!script)
            return;
        if (!script.enabled) {
            this.stopUserScript(id);
            this.emit();
            return;
        }
        this.runUserScript(script);
    }
    async reloadStExtension(id) {
        const ext = this.stExtensions.find((e) => e.id === id);
        if (!ext)
            return;
        if (!ext.enabled) {
            this.unloadStExtensionCss(id);
            this.emit();
            return;
        }
        await this.loadStExtension(ext, true);
    }
    dispose() {
        this.unsubStore?.();
        this.unsubStore = null;
        if (this.settingsSaveTimer)
            clearTimeout(this.settingsSaveTimer);
        if (this.metadataSaveTimer)
            clearTimeout(this.metadataSaveTimer);
        for (const id of Array.from(this.runningScriptCleanups.keys())) {
            this.stopUserScript(id);
        }
        for (const id of Array.from(this.loadedExtensionIds)) {
            this.unloadStExtensionCss(id);
        }
        if (typeof window !== 'undefined') {
            const win = window;
            delete win.__DSH_TAVERN_ST_SHIM__;
            for (const key of this.ownGlobalsInstalled) {
                delete win[key];
            }
        }
        this.ownGlobalsInstalled = [];
        this.installed = false;
        this.booted = false;
    }
}
const stCompatRuntime = new StCompatRuntime();
function useStCompatSnapshot() {
    return react.useSyncExternalStore(stCompatRuntime.subscribe, stCompatRuntime.getSnapshot, stCompatRuntime.getSnapshot);
}

/**
 * Unified macro engine:
 *  - Balanced-brace sequential ST macros:
 *    {{// comment}}, {{persona}}, {{user}}, {{char}}, {{lastUserMessage}}, {{lastCharMessage}},
 *    {{newline}}, {{noop}}, {{trim}}, {{random::...}}, {{roll::...}},
 *    {{setvar::k::v}}, {{addvar::k::v}}, {{incvar::k}}, {{decvar::k}}, {{getvar::k}},
 *    {{setglobalvar::k::v}}, {{addglobalvar::k::v}}, {{incglobalvar::k}}, {{decglobalvar::k}}, {{getglobalvar::k}}
 *  - MUV interactive macros: {[random::a::b]}, {[pick::key::a::b]}, {[roll::2d6+3]}
 *  - Prompt safety: strips residual comments/directives and escapes surviving {{...}} so
 *    DSH systemPrompt never throws `unknown prompt variable`.
 */
const MAX_MACRO_DEPTH = 8;
const TRIM_SENTINEL = '\uE000TV3_TRIM\uE000';
const NUMERIC_LITERAL_RE = /^-?\d+(?:\.\d+)?$/;
/**
 * Evaluate dice notation like `2d6+3`, `d20`, `4d6-1` (bounded safely).
 */
function evaluateDiceRoll(expr, rng = Math.random) {
    const cleaned = String(expr || '').trim().replace(/\s+/g, '');
    const m = /^(\d*)d(\d+)([+-]\d+)?$/i.exec(cleaned);
    if (!m)
        return null;
    const count = Math.min(Math.max(m[1] ? Number(m[1]) : 1, 1), 100);
    const sides = Math.min(Math.max(Number(m[2]), 2), 10000);
    const modifier = m[3] ? Number(m[3]) : 0;
    const rolls = [];
    let sum = 0;
    for (let i = 0; i < count; i++) {
        const val = Math.floor(rng() * sides) + 1;
        rolls.push(val);
        sum += val;
    }
    return {
        expression: cleaned,
        total: sum + modifier,
        rolls,
        modifier,
    };
}
function splitMacroOptions(raw) {
    if (raw.includes('::')) {
        return raw.split('::').map((s) => s.trim()).filter(Boolean);
    }
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
}
/**
 * Scan from `startIdx` (`{{`) tracking `{{` / `}}` nesting depth.
 * Returns the index of the matching closing `}}`, or `-1` if unclosed.
 * Single `{` / `}` characters do not alter nesting depth.
 */
function findBalancedMacroEnd(src, startIdx) {
    let depth = 0;
    let i = startIdx;
    while (i < src.length - 1) {
        if (src[i] === '{' && src[i + 1] === '{') {
            depth++;
            i += 2;
            continue;
        }
        if (src[i] === '}' && src[i + 1] === '}') {
            depth--;
            if (depth === 0)
                return i;
            i += 2;
            continue;
        }
        i++;
    }
    return -1;
}
function findTopLevelDelimiter(src, delimiter, fromIndex = 0) {
    let braceDepth = 0;
    let muvDepth = 0;
    let i = fromIndex;
    while (i < src.length) {
        if (braceDepth === 0 && muvDepth === 0 && src.startsWith(delimiter, i)) {
            return i;
        }
        if (src[i] === '{' && src[i + 1] === '{') {
            braceDepth++;
            i += 2;
            continue;
        }
        if (src[i] === '}' && src[i + 1] === '}') {
            if (braceDepth > 0)
                braceDepth--;
            i += 2;
            continue;
        }
        if (src[i] === '{' && src[i + 1] === '[') {
            muvDepth++;
            i += 2;
            continue;
        }
        if (src[i] === ']' && src[i + 1] === '}') {
            if (muvDepth > 0)
                muvDepth--;
            i += 2;
            continue;
        }
        i++;
    }
    return -1;
}
function splitTopLevel(src, delimiter) {
    const parts = [];
    let start = 0;
    while (start <= src.length) {
        const idx = findTopLevelDelimiter(src, delimiter, start);
        if (idx === -1) {
            parts.push(src.slice(start));
            break;
        }
        parts.push(src.slice(start, idx));
        start = idx + delimiter.length;
    }
    return parts;
}
function collapseTrim(text) {
    if (!text.includes(TRIM_SENTINEL))
        return text;
    return text.replace(/[ \t\r\n]*\uE000TV3_TRIM\uE000[ \t\r\n]*/g, '');
}
function pickRandomItem(items, rng) {
    if (items.length === 0)
        return '';
    const idx = Math.min(Math.max(Math.floor(rng() * items.length), 0), items.length - 1);
    return items[idx] ?? '';
}
function evaluateStMacro(fullToken, inner, state, depth) {
    if (inner.trimStart().startsWith('//')) {
        return '';
    }
    const m = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:(::|:)([\s\S]*))?$/.exec(inner);
    if (!m)
        return fullToken;
    const directive = m[1].toLowerCase();
    const sep = m[2] || '';
    const rest = m[3] ?? '';
    switch (directive) {
        case 'persona':
            return !sep ? expandInternal(state.persona, state, depth + 1) : fullToken;
        case 'user':
            return !sep ? state.user : fullToken;
        case 'char':
            return !sep ? state.char : fullToken;
        case 'lastusermessage':
            return !sep ? state.lastUserMessage : fullToken;
        case 'lastcharmessage':
            return !sep ? state.lastCharMessage : fullToken;
        case 'newline':
            return !sep ? '\n' : fullToken;
        case 'noop':
            return !sep ? '' : fullToken;
        case 'trim':
            return !sep ? TRIM_SENTINEL : fullToken;
        case 'random': {
            if (sep !== '::' && sep !== ':')
                return fullToken;
            const rawOpts = findTopLevelDelimiter(rest, '::') !== -1
                ? splitTopLevel(rest, '::')
                : splitTopLevel(rest, ',');
            const opts = rawOpts
                .map((opt) => collapseTrim(expandInternal(opt, state, depth + 1)).trim())
                .filter(Boolean);
            return pickRandomItem(opts, state.rng);
        }
        case 'roll': {
            if (sep !== '::' && sep !== ':')
                return fullToken;
            const expr = collapseTrim(expandInternal(rest, state, depth + 1)).trim();
            const res = evaluateDiceRoll(expr, state.rng);
            return res ? String(res.total) : fullToken;
        }
        case 'setvar':
        case 'setglobalvar': {
            if (sep !== '::')
                return fullToken;
            const splitIdx = findTopLevelDelimiter(rest, '::');
            if (splitIdx === -1)
                return fullToken;
            const rawName = rest.slice(0, splitIdx);
            const rawValue = rest.slice(splitIdx + 2);
            const key = collapseTrim(expandInternal(rawName, state, depth + 1)).trim();
            if (!key)
                return '';
            const val = collapseTrim(expandInternal(rawValue, state, depth + 1));
            const targetMap = directive === 'setglobalvar' ? state.globalVars : state.vars;
            targetMap.set(key, val);
            return '';
        }
        case 'addvar':
        case 'addglobalvar': {
            if (sep !== '::')
                return fullToken;
            const splitIdx = findTopLevelDelimiter(rest, '::');
            if (splitIdx === -1)
                return fullToken;
            const rawName = rest.slice(0, splitIdx);
            const rawValue = rest.slice(splitIdx + 2);
            const key = collapseTrim(expandInternal(rawName, state, depth + 1)).trim();
            if (!key)
                return '';
            const val = collapseTrim(expandInternal(rawValue, state, depth + 1));
            const targetMap = directive === 'addglobalvar' ? state.globalVars : state.vars;
            const cur = targetMap.get(key) ?? '';
            const curTrimmed = cur.trim();
            const valTrimmed = val.trim();
            if (curTrimmed !== '' &&
                valTrimmed !== '' &&
                NUMERIC_LITERAL_RE.test(curTrimmed) &&
                NUMERIC_LITERAL_RE.test(valTrimmed) &&
                Number.isFinite(Number(curTrimmed)) &&
                Number.isFinite(Number(valTrimmed))) {
                targetMap.set(key, String(Number(curTrimmed) + Number(valTrimmed)));
            }
            else {
                targetMap.set(key, cur + val);
            }
            return '';
        }
        case 'incvar':
        case 'incglobalvar':
        case 'decvar':
        case 'decglobalvar': {
            if (sep !== '::')
                return fullToken;
            const key = collapseTrim(expandInternal(rest, state, depth + 1)).trim();
            if (!key)
                return '';
            const isGlobal = directive === 'incglobalvar' || directive === 'decglobalvar';
            const targetMap = isGlobal ? state.globalVars : state.vars;
            const cur = targetMap.get(key) ?? '';
            const delta = directive === 'incvar' || directive === 'incglobalvar' ? 1 : -1;
            const nextStr = String((Number(cur) || 0) + delta);
            targetMap.set(key, nextStr);
            return nextStr;
        }
        case 'getvar': {
            if (sep !== '::')
                return fullToken;
            const key = collapseTrim(expandInternal(rest, state, depth + 1)).trim();
            if (!key)
                return '';
            return state.vars.get(key) ?? '';
        }
        case 'getglobalvar': {
            if (sep !== '::')
                return fullToken;
            const key = collapseTrim(expandInternal(rest, state, depth + 1)).trim();
            if (!key)
                return '';
            if (state.globalVars.has(key))
                return state.globalVars.get(key) ?? '';
            return state.vars.get(key) ?? '';
        }
        default:
            return fullToken;
    }
}
function expandMuvMacros(text, state) {
    if (!text.includes('{['))
        return text;
    let out = text;
    // {[random::a::b]}
    out = out.replace(/\{\[\s*random::([^\]]+)\]\}/gi, (_m, body) => {
        const opts = splitMacroOptions(body);
        return pickRandomItem(opts, state.rng);
    });
    // {[pick::key::a::b]} (stable per pickStore key)
    out = out.replace(/\{\[\s*pick::([^:\]]+)::([^\]]+)\]\}/gi, (_m, key, body) => {
        const k = key.trim();
        const opts = splitMacroOptions(body);
        if (opts.length === 0)
            return '';
        if (state.pickStore && state.pickStore.has(k)) {
            return state.pickStore.get(k) ?? '';
        }
        const chosen = pickRandomItem(opts, state.rng);
        if (state.pickStore)
            state.pickStore.set(k, chosen);
        return chosen;
    });
    // {[roll::2d6+3]}
    out = out.replace(/\{\[\s*roll::([^\]]+)\]\}/gi, (full, expr) => {
        const res = evaluateDiceRoll(expr, state.rng);
        return res ? String(res.total) : full;
    });
    return out;
}
function expandInternal(src, state, depth) {
    if (!src || depth >= MAX_MACRO_DEPTH)
        return src;
    let out = src;
    if (src.includes('{{')) {
        let acc = '';
        let pos = 0;
        while (pos < src.length) {
            const openIdx = src.indexOf('{{', pos);
            if (openIdx === -1) {
                acc += src.slice(pos);
                break;
            }
            acc += src.slice(pos, openIdx);
            const endIdx = findBalancedMacroEnd(src, openIdx);
            if (endIdx === -1) {
                acc += '{{';
                pos = openIdx + 2;
                continue;
            }
            const fullToken = src.slice(openIdx, endIdx + 2);
            const inner = src.slice(openIdx + 2, endIdx);
            acc += evaluateStMacro(fullToken, inner, state, depth);
            pos = endIdx + 2;
        }
        out = acc;
    }
    out = expandMuvMacros(out, state);
    return depth === 0 ? collapseTrim(out) : out;
}
/**
 * Expand ST & MUV macros sequentially left-to-right with balanced-brace support
 * (nested macros, multi-line setvar/addvar/comments, {{trim}} sentinel, and shared Map vars).
 */
function expandMacros(text, ctx = {}) {
    if (!text)
        return '';
    const vars = ctx.vars ?? new Map();
    const globalVars = ctx.globalVars ?? vars;
    const state = {
        user: (ctx.user || '').trim() || '用户',
        char: (ctx.char || '').trim() || '角色',
        persona: (ctx.persona || '').trim(),
        lastUserMessage: ctx.lastUserMessage ?? '',
        lastCharMessage: ctx.lastCharMessage ?? '',
        vars,
        globalVars,
        pickStore: ctx.pickStore,
        rng: ctx.rng || Math.random,
    };
    return expandInternal(String(text), state, 0);
}
/**
 * Strip `<content>` and `<choice>` envelope tags before inserting a greeting
 * into chat message history, preserving prose, lists, and `<StatusPlaceHolderImpl/>`.
 */
function stripGreetingEnvelopes(text) {
    if (!text)
        return '';
    return String(text)
        .replace(/<\/?(?:content|choice|choices)\b[^>]*>/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Unified ST Regex & Display Rule Engine.
 *
 * Replaces 4 competing regex engines from v2 / muv-engine:
 *  - Uses function-based String.prototype.replace (NEVER corrupts $' / $& in embedded JS)
 *  - NO arbitrary 64 KB cap (supports full 200 KB+ HTML card status skins)
 *  - Supports placement (1=user, 2=AI), markdownOnly, promptOnly, minDepth/maxDepth, trimStrings
 *  - Classifies rendered fragments into safe rendering dialects (document | fragment | media | details | text)
 */
function sanitizeRegexMacro(value) {
    return String(value || '').replace(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/g, (s) => {
        switch (s) {
            case '\n':
                return '\\n';
            case '\r':
                return '\\r';
            case '\t':
                return '\\t';
            case '\v':
                return '\\v';
            case '\f':
                return '\\f';
            case '\0':
                return '\\0';
            default:
                return '\\' + s;
        }
    });
}
function buildFindMacros(macros, escaped) {
    if (!escaped)
        return macros;
    return {
        ...macros,
        user: macros.user !== undefined ? sanitizeRegexMacro(macros.user) : undefined,
        char: macros.char !== undefined ? sanitizeRegexMacro(macros.char) : undefined,
        persona: macros.persona !== undefined ? sanitizeRegexMacro(macros.persona) : undefined,
        lastUserMessage: macros.lastUserMessage !== undefined ? sanitizeRegexMacro(macros.lastUserMessage) : undefined,
        lastCharMessage: macros.lastCharMessage !== undefined ? sanitizeRegexMacro(macros.lastCharMessage) : undefined,
    };
}
/**
 * Parse a regex pattern written either as `/pattern/flags` or bare `pattern`.
 * Supports ST `substituteRegex` (1=RAW, 2=ESCAPED), honors explicit flags on `/pattern/flags`
 * literals (critical: forcing `g` on `/(.*)/s` causes JS double-match corruption!),
 * defaults bare patterns to `g`, and drops invalid patterns safely.
 */
function compileRegexPattern(raw, substituteRegex, macros) {
    const s = String(raw || '').trim();
    if (!s)
        return null;
    try {
        const slashMatch = /^\/([\s\S]*)\/([dgimsuvy]*)$/.exec(s);
        let pattern = slashMatch ? (slashMatch[1] ?? '') : s;
        let flags = slashMatch ? (slashMatch[2] ?? '') : 'g';
        if ((substituteRegex === 1 || substituteRegex === 2) && macros) {
            pattern = expandMacros(pattern, buildFindMacros(macros, substituteRegex === 2));
        }
        return new RegExp(pattern, flags);
    }
    catch {
        return null;
    }
}
function shouldRunRule(rule, opts) {
    if (!rule || rule.disabled)
        return false;
    if (!rule.findRegex || !String(rule.findRegex).trim())
        return false;
    // Placement check (default to [2] AI output if omitted)
    const placements = Array.isArray(rule.placement) && rule.placement.length > 0 ? rule.placement : [2];
    if (!placements.includes(opts.placement))
        return false;
    // Mode check
    if (opts.mode === 'display') {
        if (rule.promptOnly && !rule.markdownOnly)
            return false;
    }
    else {
        if (rule.markdownOnly && !rule.promptOnly)
            return false;
        if (!rule.promptOnly)
            return false;
    }
    // Depth check
    if (typeof opts.depth === 'number') {
        if (typeof rule.minDepth === 'number' && opts.depth < rule.minDepth)
            return false;
        if (typeof rule.maxDepth === 'number' && opts.depth > rule.maxDepth)
            return false;
    }
    return true;
}
function applyTrimStrings(value, trimStrings) {
    if (!Array.isArray(trimStrings) || trimStrings.length === 0)
        return value;
    let out = value;
    for (const t of trimStrings) {
        if (typeof t === 'string' && t.length > 0) {
            out = out.split(t).join('');
        }
    }
    return out;
}
/**
 * Substitute `$&`, `$1..$99`, `$<name>`, `{{match}}` inside `replaceString`
 * WITHOUT interpreting special JS replacement sequences (`$'`, `` $` ``) inside
 * captured groups or embedded JS scripts!
 */
function buildReplacement(template, fullMatch, captures, namedGroups, trimStrings, macros) {
    if (template === '__UNICODE_UNESCAPE__') {
        const hex = captures[0];
        if (hex && /^[0-9a-fA-F]{4}$/.test(hex)) {
            return String.fromCharCode(parseInt(hex, 16));
        }
        return fullMatch;
    }
    const trimmedFull = applyTrimStrings(fullMatch, trimStrings);
    const trimmedCaptures = captures.map((c) => (typeof c === 'string' ? applyTrimStrings(c, trimStrings) : ''));
    // Expand {{match}} and optional macros inside template
    let tpl = template.replace(/\{\{\s*match\s*\}\}/gi, () => trimmedFull);
    if (macros) {
        tpl = expandMacros(tpl, macros);
    }
    // Replace $&, $1..$99, $<name> in a single left-to-right pass so values containing `$` are never re-expanded
    return tpl.replace(/\$(?:\$|&|<([^>]+)>|(\d{1,2}))/g, (token, groupName, digitStr) => {
        if (token === '$$')
            return '$';
        if (token === '$&')
            return trimmedFull;
        if (groupName !== undefined) {
            const val = namedGroups ? namedGroups[groupName] : undefined;
            return typeof val === 'string' ? applyTrimStrings(val, trimStrings) : '';
        }
        if (digitStr !== undefined) {
            const idx = Number(digitStr);
            if (idx >= 1 && idx <= trimmedCaptures.length) {
                return trimmedCaptures[idx - 1] ?? '';
            }
            return '';
        }
        return token;
    });
}
const FENCE_UNWRAP_RE = /^(`{3,})(?:html)?(?:\s*\n|\s+)(?=<|<!)([\s\S]*?)\1$/i;
function unwrapHtmlFence(raw) {
    const s = String(raw || '').trim();
    const m = FENCE_UNWRAP_RE.exec(s);
    return m?.[2] ? m[2].trim() : s;
}
/**
 * Detect whether a string contains a complete HTML document (including fenced ```html,
 * 4-backtick ````html, or bare ``` HTML blocks) suitable for sandboxed HUD rendering.
 */
function extractHtmlDocument(text) {
    if (!text)
        return null;
    const fenceRe = /(`{3,})(?:html)?(?:\s*\n|\s+)(?=<|<!)([\s\S]*?)\1/gi;
    let fence;
    while ((fence = fenceRe.exec(text)) !== null) {
        if (fence[2]) {
            const inner = fence[2].trim();
            if (/<!doctype\s+html|<html\b|<style\b|<script\b/i.test(inner)) {
                return inner;
            }
        }
    }
    const trimmed = text.trim();
    if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed)) {
        return trimmed;
    }
    return null;
}
function classifyArtifactPosition(rule, matchedText) {
    const sig = `${rule.name || ''}\n${rule.findRegex || ''}\n${matchedText.slice(0, 120)}`;
    if (/(?:think_nya|thinking|<\/?think(?=[\s/>])|思维链|思考|draft_notes|\bcot\b)/i.test(sig)) {
        return 'top';
    }
    return 'bottom';
}
/**
 * Apply an ordered list of RegexRules (typically global rules followed by active preset/card scripts).
 */
function applyRegexRules(input, rules, opts) {
    let text = String(input ?? '');
    let appliedCount = 0;
    const appliedIds = [];
    let statusBarHtml = null;
    const renderedArtifacts = [];
    const seenArtifactHtml = new Set();
    const hiddenMatches = [];
    if (!text || !Array.isArray(rules) || rules.length === 0) {
        return { text, appliedCount, appliedIds, statusBarHtml, renderedArtifacts, hiddenMatches };
    }
    for (const rule of rules) {
        if (!shouldRunRule(rule, opts))
            continue;
        const re = compileRegexPattern(rule.findRegex, rule.substituteRegex, opts.macros);
        if (!re)
            continue;
        let matched = false;
        const ruleArtifacts = [];
        const ruleHidden = [];
        const cascadedInsideDocMatches = new Set();
        const runReplace = (source, onMatch) => {
            re.lastIndex = 0;
            return source.replace(re, (...args) => {
                const fullMatch = String(args[0] ?? '');
                const lastArg = args[args.length - 1];
                const hasNamed = lastArg !== null && typeof lastArg === 'object';
                const captureEnd = hasNamed ? args.length - 3 : args.length - 2;
                const captures = [];
                for (let i = 1; i < captureEnd; i++) {
                    const cap = args[i];
                    captures.push(typeof cap === 'string' ? cap : undefined);
                }
                const named = hasNamed ? lastArg : undefined;
                const rep = buildReplacement(String(rule.replaceString ?? ''), fullMatch, captures, named, rule.trimStrings, opts.macros);
                onMatch?.(fullMatch, rep);
                return rep;
            });
        };
        // Cascade subsequent display rules (e.g. <video> / <img> CG replacers) into previously
        // captured document/fragment HTML artifacts (e.g. story-wrapper reader templates) so embedded
        // media tags inside the rendered document get transformed identically to SillyTavern!
        let updatedExistingArtifact = false;
        if (opts.mode === 'display' && renderedArtifacts.length > 0) {
            for (const existingArt of renderedArtifacts) {
                if (existingArt.dialect !== 'document' && existingArt.dialect !== 'fragment')
                    continue;
                const prevHtml = existingArt.html;
                const nextHtml = runReplace(prevHtml, (fullMatch, rep) => {
                    if (rep !== fullMatch) {
                        cascadedInsideDocMatches.add(fullMatch);
                    }
                });
                if (nextHtml !== prevHtml) {
                    existingArt.html = nextHtml;
                    seenArtifactHtml.delete(prevHtml);
                    seenArtifactHtml.add(nextHtml);
                    if (statusBarHtml === prevHtml) {
                        statusBarHtml = nextHtml;
                    }
                    matched = true;
                    updatedExistingArtifact = true;
                }
            }
        }
        const next = runReplace(text, (fullMatch, rep) => {
            matched = true;
            if (fullMatch.trim().length > 0 && rep !== fullMatch) {
                if (cascadedInsideDocMatches.has(fullMatch)) {
                    // Already transformed inside an earlier document/fragment artifact; avoid emitting
                    // a duplicate detached media/fragment block at the bottom of the message.
                    return;
                }
                const dialect = detectHtmlDialect(rep);
                if (dialect !== 'text') {
                    const unwrapped = unwrapHtmlFence(rep);
                    ruleArtifacts.push({
                        ruleId: rule.id,
                        ruleName: rule.name,
                        dialect,
                        html: unwrapped,
                        matchedText: fullMatch,
                        position: classifyArtifactPosition(rule, fullMatch),
                    });
                    ruleHidden.push({ ruleId: rule.id, matchedText: fullMatch });
                }
                else if (rep.trim() === '') {
                    ruleHidden.push({ ruleId: rule.id, matchedText: fullMatch });
                }
            }
        });
        if (matched && (next !== text || updatedExistingArtifact)) {
            text = next;
            appliedCount++;
            appliedIds.push(rule.id);
            for (const art of ruleArtifacts) {
                if (!seenArtifactHtml.has(art.html)) {
                    seenArtifactHtml.add(art.html);
                    renderedArtifacts.push(art);
                }
                if (art.dialect === 'document' || /StatusPlaceHolderImpl/i.test(rule.findRegex)) {
                    statusBarHtml = art.html;
                }
            }
            for (const h of ruleHidden) {
                hiddenMatches.push(h);
            }
            if (!statusBarHtml) {
                const doc = extractHtmlDocument(text);
                if (doc)
                    statusBarHtml = doc;
            }
        }
    }
    return { text, appliedCount, appliedIds, statusBarHtml, renderedArtifacts, hiddenMatches };
}
// ── Rendering Dialect Classification ─────────────────────────────────────────
const MEDIA_MAX_CHARS = 2400;
/**
 * Classify rendered output cleanly so the client routes it to the right surface:
 *  - 'document': full HTML document -> HUD sandbox iframe
 *  - 'media':    short pure media snippet (<video>/<audio>/<img>, no script/style) -> native DOM nodes
 *  - 'details':  simple collapsible <details><summary> block (no script/style) -> native collapsible card
 *  - 'fragment': rich HTML/CSS/JS fragment -> wrapped into HUD sandbox iframe
 *  - 'text':     plain text / Markdown
 */
function detectHtmlDialect(raw) {
    const s = String(raw || '').trim();
    if (!s)
        return 'text';
    // Unwrap optional ```html or bare ``` HTML fence for detection
    const unwrapped = unwrapHtmlFence(s);
    if (/^(?:<!doctype\s+html|<html\b)/i.test(unwrapped)) {
        return 'document';
    }
    const hasScriptOrStyle = /<(?:script|style|link|iframe)\b/i.test(unwrapped);
    if (!hasScriptOrStyle && unwrapped.length <= MEDIA_MAX_CHARS && /<(?:video|audio|img)\b/i.test(unwrapped)) {
        return 'media';
    }
    const hasRichInlineLayout = /\bstyle\s*=/i.test(unwrapped) || /<(?:div|section|article|table|header|main|nav|form|svg)\b/i.test(unwrapped);
    if (!hasScriptOrStyle && !hasRichInlineLayout && /^<details\b[\s\S]*<\/details>$/i.test(unwrapped)) {
        return 'details';
    }
    if (hasScriptOrStyle || hasRichInlineLayout) {
        return 'fragment';
    }
    return 'text';
}
const ALLOWED_MEDIA_PROTOCOLS = /^https?:\/\//i;
const ALLOWED_MEDIA_BOOL_ATTRS = new Set(['autoplay', 'controls', 'loop', 'muted', 'playsinline']);
const ALLOWED_MEDIA_VAL_ATTRS = new Set(['alt', 'poster', 'preload', 'title', 'width', 'height']);
/**
 * Safely parse short card media snippets into whitelisted descriptors (blocks javascript:/data:).
 */
function parseSafeMediaElements(html) {
    const out = [];
    const tagRe = /<(video|audio|img)\b([^>]*)>/gi;
    let m;
    while ((m = tagRe.exec(html)) !== null) {
        const tag = (m[1] || '').toLowerCase();
        const rawAttrs = m[2] || '';
        let src = '';
        const attrs = {};
        // Key="value" or key='value' attributes
        const kvRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
        let am;
        while ((am = kvRe.exec(rawAttrs)) !== null) {
            const k = (am[1] || '').toLowerCase();
            const v = (am[2] ?? am[3] ?? am[4] ?? '').trim();
            if (k === 'src') {
                src = v;
            }
            else if (k === 'poster') {
                if (ALLOWED_MEDIA_PROTOCOLS.test(v))
                    attrs[k] = v;
            }
            else if (ALLOWED_MEDIA_VAL_ATTRS.has(k)) {
                attrs[k] = v;
            }
            else if (ALLOWED_MEDIA_BOOL_ATTRS.has(k)) {
                attrs[k] = v !== 'false';
            }
        }
        // Bare boolean attributes (autoplay muted loop controls playsinline)
        const stripped = rawAttrs.replace(kvRe, ' ');
        for (const token of stripped.split(/\s+/)) {
            const k = token.trim().toLowerCase();
            if (ALLOWED_MEDIA_BOOL_ATTRS.has(k) && !(k in attrs)) {
                attrs[k] = true;
            }
        }
        // Fallback: extract `<source src="https://...">` inside `<video>...</video>` / `<audio>...</audio>`
        if (!src && (tag === 'video' || tag === 'audio')) {
            const afterOpen = html.slice(m.index + m[0].length);
            const closeRe = new RegExp(`<\\/${tag}\\s*>`, 'i');
            const closeMatch = closeRe.exec(afterOpen);
            const inner = closeMatch ? afterOpen.slice(0, closeMatch.index) : afterOpen.slice(0, 600);
            const srcMatch = /<source\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(inner);
            if (srcMatch) {
                src = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim();
            }
        }
        if (src && ALLOWED_MEDIA_PROTOCOLS.test(src)) {
            out.push({ tag, src, attrs });
        }
    }
    return out;
}
/**
 * Detect whether a card's greeting (`firstMessage` / `alternateGreetings[i]`) expands
 * into an interactive HTML startup homepage / character-creation form (e.g. `【主页】`
 * or direct `<!doctype html>` cards).
 */
function resolveInteractiveGreeting(rawGreeting, rules, macros) {
    const raw = String(rawGreeting || '').trim();
    if (!raw)
        return null;
    const tryRules = (placement) => {
        if (!Array.isArray(rules) || rules.length === 0)
            return null;
        const res = applyRegexRules(raw, rules, { placement, mode: 'display', depth: 0, macros });
        const docArt = res.renderedArtifacts.find((a) => a.dialect === 'document' || a.dialect === 'fragment');
        if (docArt) {
            return {
                html: docArt.html,
                title: docArt.ruleName || '开局交互主页',
                ruleName: docArt.ruleName,
            };
        }
        return null;
    };
    const fromAiRule = tryRules(2);
    if (fromAiRule)
        return fromAiRule;
    const fromUserRule = tryRules(1);
    if (fromUserRule)
        return fromUserRule;
    const directDoc = extractHtmlDocument(raw);
    if (directDoc) {
        const dialect = detectHtmlDialect(directDoc);
        if (dialect === 'document' || dialect === 'fragment') {
            return { html: directDoc, title: '开局交互主页' };
        }
    }
    return null;
}

/**
 * Built-in Semantic Tag Extractor for SillyTavern / Tavern-Preset Outputs.
 *
 * Extracts common roleplay markup emitted by presets & character cards
 * (`<think_nya>`, `<thinking>`, `<game>`, `<content>`, `<summary>`, `<recap>`,
 * `<theater>`, `<background>`, `<details>`, `<comment>`, `<options>`, `<UpdateVariable>`,
 * `<tableEdit>`, `<StatusPlaceHolderImpl/>`, etc.) while ignoring fenced code blocks
 * and inline code spans so ordinary coding explanations stay intact.
 */
/**
 * Replace fenced code blocks and inline code spans with spaces of identical length
 * so regex match indices correspond 1:1 to `rawText`.
 */
function maskMarkdownCode(rawText) {
    // Mask fenced ```...``` blocks first, then double-backtick ``...``, then single-backtick `...`
    const step1 = rawText.replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length));
    const step2 = step1.replace(/``(?:(?!``)[^\n])+``/g, (m) => ' '.repeat(m.length));
    return step2.replace(/`[^`\n]+`/g, (m) => ' '.repeat(m.length));
}
function blankSpan(text, start, end) {
    return text.slice(0, start) + ' '.repeat(end - start) + text.slice(end);
}
function insideSpans(start, end, spans) {
    for (const sp of spans) {
        if (start >= sp.start && end <= sp.end)
            return true;
    }
    return false;
}
function stripOuterDetails(inner, defaultTitle) {
    let work = inner.trim();
    const detailsWrap = /^<details\b[^>]*>([\s\S]*?)<\/details>$/i.exec(work);
    if (detailsWrap?.[1] !== undefined) {
        work = detailsWrap[1].trim();
    }
    const sumMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(work);
    const title = (sumMatch?.[1] || '').replace(/<[^>]+>/g, '').trim() || defaultTitle;
    const body = work
        .replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/i, '')
        .trim();
    return { title, body };
}
const COT_RE = /<(think_nya~?|report_nya~?|thinking|think|thought|cot|os|draft_notes|思考|内心独白)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi;
const WRAPPER_CARD_RE = /<(recap|theater|background|小剧场|背景剧情|refine|润色|memory|记忆|meow_FM|parallel_world|time_format)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi;
const DETAILS_RE = /<details(?=[\s/>])[^>]*>((?:(?!<details(?=[\s/>]))[\s\S])*?)<\/details>/gi;
const SUMMARY_RE = /<(summary|小总结|摘要)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi;
const COMMENT_RE = /<(comment|aftertalk|吐槽|作者的话|猫猫留言)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi;
const WRAPPER_TAG_RE = /<\/?(?:game|content|正文|story|maintext|response|gametext|TXT|now_plot|scene|done|finish)(?=[\s/>])[^>]*>/gi;
const pairedDirective = (openTag, closeTag = openTag) => `<${openTag}(?=[\\s/>])[^>]*>(?:(?!<${openTag}(?=[\\s/>]))[\\s\\S])*?<\\/${closeTag}>`;
const SILENT_DIRECTIVE_RE = new RegExp([
    pairedDirective('UpdateVariable(?:variable)?'),
    pairedDirective('update'),
    pairedDirective('VariableInsert'),
    pairedDirective('VariableEdit'),
    pairedDirective('VariableDelete'),
    pairedDirective('VariableCheck'),
    pairedDirective('initvar'),
    pairedDirective('JSONPatch'),
    pairedDirective('tableEdit'),
    pairedDirective('Analysis'),
    pairedDirective('VariableThink'),
    pairedDirective('era_data'),
    pairedDirective('Disclaimer'),
    pairedDirective('core_memory'),
    pairedDirective('math'),
    pairedDirective('Q', 'WF'),
    pairedDirective('Shiosai'),
    pairedDirective('snow'),
    pairedDirective('htm1fenge'),
    pairedDirective('Status_block'),
    pairedDirective('状况'),
    pairedDirective('状态栏'),
    pairedDirective('角色状态'),
    pairedDirective('当前状态'),
    pairedDirective('角色状态面板'),
    pairedDirective('状态面板'),
    pairedDirective('StatusBar'),
    pairedDirective('status'),
    pairedDirective('status_current_variables'),
    '<StatusPlaceHolderImpl\\s*\\/?>',
    pairedDirective('ew'),
    '<!--[\\s\\S]*?-->',
    pairedDirective('options'),
    pairedDirective('choices'),
    pairedDirective('choice'),
    pairedDirective('branches'),
    pairedDirective('SUOT'),
    pairedDirective('行动选项'),
    pairedDirective('剧情选项'),
    pairedDirective('选项'),
].join('|'), 'gi');
/**
 * Extract structured semantic blocks & fold targets from an assistant message.
 */
function extractSemanticTags(rawText) {
    const source = String(rawText || '');
    const cotBlocks = [];
    const detailsBlocks = [];
    const commentBlocks = [];
    const silentDirectiveBlocks = [];
    const wrapperTags = [];
    if (!source) {
        return { cotBlocks, detailsBlocks, commentBlocks, silentDirectiveBlocks, wrapperTags };
    }
    let masked = maskMarkdownCode(source);
    const ownedContainerSpans = [];
    const claimStepSpans = (spans) => {
        for (const sp of spans) {
            ownedContainerSpans.push(sp);
            masked = blankSpan(masked, sp.start, sp.end);
        }
    };
    // 1. CoT / reasoning blocks (<think_nya>, <thinking>, <think>, <thought>, <cot>, <思考>, <内心独白>, ...)
    const cotSpans = [];
    COT_RE.lastIndex = 0;
    let m;
    while ((m = COT_RE.exec(masked)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        const rawMatch = source.slice(start, end);
        const body = source.slice(start + m[0].indexOf('>') + 1, end - (`</${m[1]}>`.length)).trim();
        const tagLower = (m[1] || '').toLowerCase();
        const title = tagLower === 'draft_notes'
            ? '💭 构思草稿'
            : tagLower === '内心独白' || tagLower === 'os'
                ? '💭 内心独白'
                : '💭 思考过程';
        cotSpans.push({ start, end });
        if (body) {
            cotBlocks.push({ title, body, rawMatch, start, end });
        }
        else {
            silentDirectiveBlocks.push(rawMatch);
        }
    }
    claimStepSpans(cotSpans);
    // 1b. Prefill-opened leading CoT (`...思考...</think>` or `</thinking>` without preceding opening tag)
    const orphanThinkMatch = /^(\s*)((?:(?!<think(?:ing)?(?=[\s/>]))[\s\S])*?)<\/(think(?:ing)?)>/i.exec(masked);
    if (orphanThinkMatch) {
        const start = 0;
        const end = orphanThinkMatch[0].length;
        const overlapsExisting = ownedContainerSpans.some((sp) => sp.start < end && sp.end > start);
        const rawMatch = source.slice(start, end);
        const bodyStart = (orphanThinkMatch[1] ?? '').length;
        const bodyEnd = end - (`</${orphanThinkMatch[3]}>`.length);
        const body = source.slice(bodyStart, bodyEnd).trim();
        const containsStoryTag = /<(?:game|content|正文|story|maintext|Status_block|状况|StatusBar)(?=[\s/>])/i.test(body);
        if (!overlapsExisting && !containsStoryTag) {
            claimStepSpans([{ start, end }]);
            if (body) {
                cotBlocks.push({ title: '💭 思考过程', body, rawMatch, start, end });
            }
            else {
                silentDirectiveBlocks.push(rawMatch);
            }
        }
    }
    // 2. <recap> / <theater> / <background> / <小剧场> / <refine> / <memory> cards (skip if inside CoT)
    const cardSpans = [];
    WRAPPER_CARD_RE.lastIndex = 0;
    while ((m = WRAPPER_CARD_RE.exec(masked)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (insideSpans(start, end, ownedContainerSpans))
            continue;
        cardSpans.push({ start, end });
        const rawMatch = source.slice(start, end);
        const rawKind = (m[1] || '').toLowerCase();
        const kind = rawKind === 'recap' || rawKind === 'meow_fm'
            ? 'recap'
            : rawKind === 'theater' || rawKind === '小剧场' || rawKind === 'parallel_world'
                ? 'theater'
                : rawKind === 'background' || rawKind === '背景剧情' || rawKind === 'time_format'
                    ? 'background'
                    : rawKind === 'refine' || rawKind === '润色'
                        ? 'refine'
                        : 'memory';
        const innerStart = start + m[0].indexOf('>') + 1;
        const innerEnd = end - (`</${m[1]}>`.length);
        const inner = source.slice(innerStart, innerEnd);
        const defaultTitle = rawKind === 'parallel_world'
            ? '🎭 平行世界'
            : rawKind === 'time_format'
                ? '⏰ 场景时间'
                : kind === 'recap'
                    ? '📋 本轮场记摘要'
                    : kind === 'theater'
                        ? '🎭 角色小剧场'
                        : kind === 'background'
                            ? '📖 背景剧情'
                            : kind === 'refine'
                                ? '✨ 文本润色'
                                : '🧠 剧情记忆';
        const parsed = stripOuterDetails(inner, defaultTitle);
        if (parsed.body) {
            detailsBlocks.push({
                kind,
                title: parsed.title,
                body: parsed.body,
                rawMatch,
                start,
                end,
            });
        }
        else {
            silentDirectiveBlocks.push(rawMatch);
        }
    }
    claimStepSpans(cardSpans);
    // 3. Standalone <details>...</details> (not inside CoT / recap / theater / background)
    const detailsSpans = [];
    DETAILS_RE.lastIndex = 0;
    while ((m = DETAILS_RE.exec(masked)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (insideSpans(start, end, ownedContainerSpans))
            continue;
        detailsSpans.push({ start, end });
        const rawMatch = source.slice(start, end);
        const parsed = stripOuterDetails(rawMatch, '展开详情');
        if (parsed.body) {
            detailsBlocks.push({
                kind: 'details',
                title: parsed.title,
                body: parsed.body,
                rawMatch,
                start,
                end,
            });
        }
        else {
            silentDirectiveBlocks.push(rawMatch);
        }
    }
    claimStepSpans(detailsSpans);
    // 4. Standalone <summary> / <小总结> / <摘要> (not inside <details> / <recap> / <theater> / CoT)
    const summarySpans = [];
    SUMMARY_RE.lastIndex = 0;
    while ((m = SUMMARY_RE.exec(masked)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (insideSpans(start, end, ownedContainerSpans))
            continue;
        summarySpans.push({ start, end });
        const rawMatch = source.slice(start, end);
        const innerStart = start + m[0].indexOf('>') + 1;
        const innerEnd = end - (`</${m[1]}>`.length);
        const body = source.slice(innerStart, innerEnd).trim();
        if (body) {
            detailsBlocks.push({
                kind: 'summary',
                title: '📋 场记状态摘要',
                body,
                rawMatch,
                start,
                end,
            });
        }
        else {
            silentDirectiveBlocks.push(rawMatch);
        }
    }
    claimStepSpans(summarySpans);
    // 5. <comment> / <吐槽> / <作者的话> / <猫猫留言> (not inside CoT)
    const commentSpans = [];
    COMMENT_RE.lastIndex = 0;
    while ((m = COMMENT_RE.exec(masked)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (insideSpans(start, end, ownedContainerSpans))
            continue;
        commentSpans.push({ start, end });
        const rawMatch = source.slice(start, end);
        const innerStart = start + m[0].indexOf('>') + 1;
        const innerEnd = end - (`</${m[1]}>`.length);
        const body = source.slice(innerStart, innerEnd).trim();
        if (body) {
            commentBlocks.push({
                title: '💬 留言',
                body,
                rawMatch,
                start,
                end,
            });
        }
        else {
            silentDirectiveBlocks.push(rawMatch);
        }
    }
    claimStepSpans(commentSpans);
    // 5b. Unclosed trailing <comment> / <吐槽> fallback when reply truncated cleanly at end
    const unclosedCmt = /<(comment|吐槽|作者的话|猫猫留言)(?=[\s/>])[^>]*>([\s\S]+)$/i.exec(masked);
    if (unclosedCmt &&
        !insideSpans(unclosedCmt.index, unclosedCmt.index + unclosedCmt[0].length, ownedContainerSpans)) {
        const start = unclosedCmt.index;
        const end = start + unclosedCmt[0].length;
        const innerStart = start + unclosedCmt[0].indexOf('>') + 1;
        const tailRaw = source.slice(innerStart, end);
        if (!/<\/?(?:game|content|正文|story|maintext|think_nya|thinking|think|summary|小总结|options|choices|行动选项|UpdateVariable)(?=[\s/>])/i.test(tailRaw)) {
            const rawMatch = source.slice(start, end);
            const body = tailRaw.trim();
            claimStepSpans([{ start, end }]);
            if (body) {
                commentBlocks.push({
                    title: '💬 留言',
                    body,
                    rawMatch,
                    start,
                    end,
                });
            }
            else {
                silentDirectiveBlocks.push(rawMatch);
            }
        }
    }
    // 6. Silent technical directives & option blocks
    const silentSpans = [];
    SILENT_DIRECTIVE_RE.lastIndex = 0;
    while ((m = SILENT_DIRECTIVE_RE.exec(masked)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (insideSpans(start, end, ownedContainerSpans))
            continue;
        silentSpans.push({ start, end });
        silentDirectiveBlocks.push(source.slice(start, end));
    }
    claimStepSpans(silentSpans);
    // 7. Outer story wrapper tags (<game>, </game>, <content>, </content>, etc.)
    WRAPPER_TAG_RE.lastIndex = 0;
    while ((m = WRAPPER_TAG_RE.exec(masked)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (insideSpans(start, end, ownedContainerSpans))
            continue;
        wrapperTags.push(source.slice(start, end));
    }
    return {
        cotBlocks,
        detailsBlocks,
        commentBlocks,
        silentDirectiveBlocks,
        wrapperTags,
    };
}

/**
 * 5-Stage Status Bar Text Fallback & Interactive Options Parser.
 *
 * When a character card does NOT provide an HTML status skin via regex_scripts,
 * extracts structured status fields & clickable plot options cleanly so the React
 * client can render a native themed card with ZERO innerHTML injection.
 */
const MAX_FIELDS = 24;
const MAX_OPTIONS = 8;
/**
 * Extract clickable action options from `<options><option>…</option></options>`
 * or `<choices><choice>…</choice></choices>` blocks cleanly (without cutting ordinary prose!).
 */
function extractInteractiveOptions(text) {
    if (!text)
        return [];
    const options = [];
    const seen = new Set();
    const pushOpt = (raw) => {
        const clean = raw
            .replace(/<[^>]+>/g, '')
            .replace(/^(?:选项\s*)?(?:[A-Ha-h]|\d{1,2})\s*[.、．:：)）]\s*/, '')
            .trim();
        if (!clean || clean.length > 220 || seen.has(clean))
            return;
        seen.add(clean);
        options.push(clean);
    };
    const cleanSource = text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/``(?:(?!``)[^\n])+``/g, ' ')
        .replace(/`[^`\n]+`/g, ' ')
        .replace(/<(think_nya~?|report_nya~?|thinking|think|thought|cot|os|draft_notes|思考|内心独白)(?=[\s/>])[^>]*>(?:(?!<\1(?=[\s/>]))[\s\S])*?<\/\1>/gi, ' ')
        .replace(/^(?![\s\S]*?<think(?:ing)?(?=[\s/>]))[\s\S]*?<\/think(?:ing)?>/i, ' ');
    // 1. Explicit <option> / <choice> tags inside <options>, <choices>, <choice>, <branches>, <SUOT>, <行动选项>, <剧情选项>, <选项>
    const containerRe = /<(options|choices|choice|branches|SUOT|行动选项|剧情选项|选项)(?=[\s/>])[^>]*>((?:(?!<\1(?=[\s/>]))[\s\S])*?)<\/\1>/gi;
    let cm;
    while ((cm = containerRe.exec(cleanSource)) !== null) {
        const body = cm[2] ?? '';
        const itemRe = /<(?:option|choice)(?=[\s/>])[^>]*>([\s\S]*?)<\/(?:option|choice)>/gi;
        let im;
        let foundTag = false;
        while ((im = itemRe.exec(body)) !== null) {
            foundTag = true;
            pushOpt(im[1] ?? '');
        }
        if (!foundTag) {
            for (const line of body.split(/\r?\n/)) {
                const trimmed = line.trim();
                if (/^(?:选项\s*)?(?:[A-Ha-h]|\d{1,2}|[-*•·])\s*[.、．:：)）]?\s*\S/.test(trimmed)) {
                    pushOpt(trimmed.replace(/^[-*•·]\s*/, ''));
                }
            }
        }
    }
    return options.slice(0, MAX_OPTIONS);
}
/**
 * Parse YAML-ish key:value lines inside `<Status_block>` / `<状况>` / `<StatusBar>`.
 */
function parseStructuredLines(body) {
    const fields = [];
    let currentGroup;
    for (const rawLine of body.replace(/\r\n/g, '\n').split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || /^[-=─═]{3,}$/.test(line))
            continue;
        // Section heading: `【角色】` or `[时间]` or `角色:`
        const bracketGroup = /^[【\[]([^】\]]{1,24})[】\]]$/.exec(line);
        if (bracketGroup?.[1]) {
            currentGroup = bracketGroup[1].trim();
            continue;
        }
        const kv = /^([^:：]{1,28})[:：]\s*(.+)$/.exec(line);
        if (kv?.[1] && kv?.[2]) {
            const key = kv[1].replace(/^[-*•·\s]+/, '').trim();
            const value = kv[2].trim();
            if (key && value && fields.length < MAX_FIELDS) {
                fields.push({ key, value, group: currentGroup });
            }
            continue;
        }
        if (line.endsWith(':') || line.endsWith('：')) {
            currentGroup = line.slice(0, -1).trim();
        }
    }
    return fields;
}
/**
 * Parse a status fallback card from an assistant message and optional live variable state.
 */
function parseStatusFallback(messageText, variableState) {
    const text = String(messageText || '');
    const options = extractInteractiveOptions(text);
    // Stage 1: Explicit <Status_block> / <状况> / <状态栏> / <角色状态> / <当前状态> / <角色状态面板> / <状态面板> / <StatusBar>
    const explicitMatch = /<(Status_block|状况|状态栏|角色状态|当前状态|角色状态面板|状态面板|StatusBar|status)(?=[\s/>])[^>]*>([\s\S]*?)<\/\1>/i.exec(text);
    if (explicitMatch?.[2]) {
        const fields = parseStructuredLines(explicitMatch[2]);
        if (fields.length > 0) {
            return { source: 'yaml', title: '当前状态', fields, options };
        }
    }
    // Stage 2: Emoji-led status block (`⏰ 时间: ...` / `📍 地点: ...` / `👤 ...`)
    const emojiLines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => /^[⏰🕒📍🗺️👤❤️💖💰🎒⚡🔥🌤️📅]\s*[^:：]{1,24}[:：]\s*\S/.test(l));
    if (emojiLines.length >= 2) {
        const fields = parseStructuredLines(emojiLines.join('\n'));
        if (fields.length >= 2) {
            return { source: 'free', title: '场景状态', fields, options };
        }
    }
    // Stage 3: `[角色状态]` / `【状态栏】` loose block
    const looseMatch = /(?:【|\[)(?:角色状态|状态栏|当前状态)(?:】|\])\s*\n([\s\S]{10,1200}?)(?:\n\n|$)/.exec(text);
    if (looseMatch?.[1]) {
        const fields = parseStructuredLines(looseMatch[1]);
        if (fields.length >= 2) {
            return { source: 'loose', title: '角色状态', fields, options };
        }
    }
    // Stage 4: Derive compact summary from live MUV/ERA variable state if present
    if (variableState && Object.keys(variableState).length > 0) {
        const fields = [];
        const flatten = (obj, group) => {
            for (const [k, v] of Object.entries(obj)) {
                if (fields.length >= MAX_FIELDS)
                    return;
                if (k.startsWith('$') || k.startsWith('_'))
                    continue;
                if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
                    flatten(v, group ? `${group} · ${k}` : k);
                }
                else {
                    const rendered = Array.isArray(v) ? v.join(', ') : String(v ?? '');
                    if (rendered.trim()) {
                        fields.push({ key: k, value: rendered.slice(0, 120), group });
                    }
                }
            }
        };
        flatten(variableState);
        if (fields.length > 0) {
            return { source: 'variables', title: '会话变量状态', fields, options };
        }
    }
    return null;
}

/**
 * Leaf DOM inspection & predicate helpers for the per-message display pipeline.
 * Pure client DOM + core types only (no host/storage imports, no sibling circular deps).
 */
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const REASONING_SELECTOR = '[data-variant="think"], [data-chat-group-part="reasoning"]';
const NON_REPLY_SELECTOR = [
    '[data-variant="think"]',
    '[data-chat-group-part="reasoning"]',
    '[data-chat-flow-kind="turn-process"]',
    '[data-chat-flow-kind="user"]',
    '[data-chat-steering-batch]',
    '[hidden]',
    '[data-role="user"]',
    '[data-message-role="user"]',
    '[data-variant="user"]',
].join(', ');
const RUNNING_CLASS_RE = /_running\b/;
const BANNER_STOP_TOKENS = new Set([
    'copy',
    'copied',
    'wrap',
    'unwrap',
    '复制',
    '已复制',
    '换行',
    '折叠',
    '展开',
]);
const UNCLOSED_TAG_RE = /<(?:think_nya~?|thinking|think|draft_notes|UpdateVariable(?:variable)?|VariableInsert|VariableEdit|VariableDelete|initvar|JSONPatch|tableEdit|Status_block|状况|StatusBar|options|choices|choice|SUOT|行动选项|summary|recap|theater|comment|details)\b[^>]*$/i;
const RAW_DIRECTIVE_BLOCK_RE = new RegExp([
    '<UpdateVariable(?:variable)?\\b[^>]*>[\\s\\S]*?<\\/UpdateVariable(?:variable)?>',
    '<VariableInsert\\b[^>]*>[\\s\\S]*?<\\/VariableInsert>',
    '<VariableEdit\\b[^>]*>[\\s\\S]*?<\\/VariableEdit>',
    '<VariableDelete\\b[^>]*>[\\s\\S]*?<\\/VariableDelete>',
    '<initvar\\b[^>]*>[\\s\\S]*?<\\/initvar>',
    '<JSONPatch\\b[^>]*>[\\s\\S]*?<\\/JSONPatch>',
    '<tableEdit\\b[^>]*>[\\s\\S]*?<\\/tableEdit>',
    '<Status_block\\b[^>]*>[\\s\\S]*?<\\/Status_block>',
    '<状况\\b[^>]*>[\\s\\S]*?<\\/状况>',
    '<StatusBar\\b[^>]*>[\\s\\S]*?<\\/StatusBar>',
    '<status\\b[^>]*>[\\s\\S]*?<\\/status>',
    '<options\\b[^>]*>[\\s\\S]*?<\\/options>',
    '<choices\\b[^>]*>[\\s\\S]*?<\\/choices>',
    '```html\\s+[\\s\\S]*?```',
].join('|'), 'gi');
const PROTECTED_DESCENDANT_SELECTOR = '[data-variant="think"], [data-chat-group-part="reasoning"], [data-tv3-trailer="1"], .tv3-hud-host';
const trackedTextOriginals = new WeakMap();
function fnv1a(input) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}
function matchesSelector(el, selector) {
    return typeof el.matches === 'function' ? el.matches(selector) : false;
}
function closestSelector(el, selector) {
    return typeof el.closest === 'function' ? el.closest(selector) : null;
}
function isReasoningElement(el) {
    return matchesSelector(el, REASONING_SELECTOR) || Boolean(closestSelector(el, REASONING_SELECTOR));
}
function hasActiveStreamingAttr(node) {
    if (!node || typeof node.getAttribute !== 'function')
        return false;
    const val = node.getAttribute('data-streaming');
    return val !== null && val.trim().toLowerCase() !== 'false';
}
function getElementClassText(el) {
    if (typeof el.getAttribute === 'function') {
        const attr = el.getAttribute('class');
        if (attr)
            return attr;
    }
    const cls = el.className;
    return typeof cls === 'string' ? cls : '';
}
function isElementStreaming(el) {
    let cur = el;
    while (cur) {
        if (hasActiveStreamingAttr(cur))
            return true;
        const cls = getElementClassText(cur);
        if (cls && RUNNING_CLASS_RE.test(cls))
            return true;
        cur = cur.parentElement;
    }
    if (typeof el.querySelectorAll === 'function') {
        const streamingNodes = el.querySelectorAll('[data-streaming]');
        for (let i = 0; i < streamingNodes.length; i++) {
            if (hasActiveStreamingAttr(streamingNodes[i]))
                return true;
        }
    }
    else if (typeof el.querySelector === 'function') {
        if (hasActiveStreamingAttr(el.querySelector('[data-streaming]')))
            return true;
    }
    return false;
}
function isStreamingOrIncomplete(el, rawText) {
    if (isElementStreaming(el))
        return true;
    const trimmed = rawText.trimEnd();
    if (!trimmed)
        return true;
    if (UNCLOSED_TAG_RE.test(trimmed))
        return true;
    const htmlFences = trimmed.match(/```html\b/gi)?.length ?? 0;
    const allFences = trimmed.match(/```/g)?.length ?? 0;
    if (htmlFences > 0 && allFences % 2 === 1)
        return true;
    return false;
}
function isOwnOverlayElement(el) {
    if (el.dataset?.tv3Trailer === '1' || el.getAttribute?.('data-tv3-trailer') === '1')
        return true;
    if (el.classList?.contains('tv3-hud-host') ||
        el.classList?.contains('tv3-status-card') ||
        el.classList?.contains('tv3-options-box') ||
        el.classList?.contains('tv3-media-box') ||
        el.classList?.contains('tv3-details-native') ||
        el.classList?.contains('tv3-cot-card') ||
        el.classList?.contains('tv3-comment-card') ||
        el.classList?.contains('tv3-fold-pill')) {
        return true;
    }
    return false;
}
function isInlineCodeElement(el) {
    if (el.tagName.toUpperCase() !== 'CODE')
        return false;
    if (el.parentElement?.tagName.toUpperCase() === 'PRE')
        return false;
    return !closestSelector(el, 'pre, .md-code-block, [data-code-block-content]');
}
/**
 * Extract original message text excluding any injected `.tv3-*` trailers,
 * `[data-variant="think"]`, and `[data-chat-group-part="reasoning"]` blocks.
 * Preserves inline `<code>` delimiters as markdown backticks so semantic tag
 * extraction can ignore inline-code tag mentions, and reads recorded original
 * text for any Text nodes modified by `applyTextDisplayPass`.
 */
function extractCleanMessageText(root) {
    if (isReasoningElement(root))
        return '';
    const parts = [];
    const walk = (node) => {
        if (node.nodeType === TEXT_NODE) {
            const textNode = node;
            const current = textNode.nodeValue || '';
            const tracked = trackedTextOriginals.get(textNode);
            parts.push(tracked && tracked.applied === current ? tracked.original : current);
            return;
        }
        if (node.nodeType !== ELEMENT_NODE)
            return;
        const el = node;
        if (matchesSelector(el, REASONING_SELECTOR))
            return;
        if (matchesSelector(el, '[data-code-block-banner]'))
            return;
        if (isOwnOverlayElement(el))
            return;
        const inlineCode = isInlineCodeElement(el);
        const fence = inlineCode ? ((el.textContent || '').includes('`') ? '``' : '`') : '';
        if (fence)
            parts.push(fence);
        for (let i = 0; i < el.childNodes.length; i++) {
            walk(el.childNodes[i]);
        }
        if (fence)
            parts.push(fence);
        const tag = el.tagName.toUpperCase();
        if (tag === 'BR' || tag === 'P' || tag === 'DIV' || tag === 'LI') {
            parts.push('\n');
        }
    };
    walk(root);
    return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}
function isPlainTextDisplayRule(r) {
    if (!r || r.disabled)
        return false;
    if (!r.findRegex || !String(r.findRegex).trim())
        return false;
    if (r.promptOnly && !r.markdownOnly)
        return false;
    if (Array.isArray(r.placement) && r.placement.length > 0 && !r.placement.includes(2))
        return false;
    const rep = String(r.replaceString ?? '');
    return rep === '__UNICODE_UNESCAPE__' || (rep.trim().length > 0 && detectHtmlDialect(rep) === 'text');
}
function hasClassToken(el, token) {
    if (el.classList && typeof el.classList.contains === 'function') {
        if (el.classList.contains(token))
            return true;
    }
    const cls = getElementClassText(el);
    if (!cls)
        return false;
    return cls.split(/\s+/).includes(token);
}
function collectBannerText(el) {
    if (el.childNodes && el.childNodes.length > 0) {
        const chunks = [];
        const walk = (node) => {
            if (node.nodeType === TEXT_NODE) {
                const v = (node.nodeValue || '').trim();
                if (v)
                    chunks.push(v);
                return;
            }
            if (node.nodeType !== ELEMENT_NODE)
                return;
            const child = node;
            const tag = child.tagName?.toUpperCase?.() || '';
            if (tag === 'BUTTON' || tag === 'SVG' || child.getAttribute?.('role') === 'button')
                return;
            for (let i = 0; i < child.childNodes.length; i++) {
                walk(child.childNodes[i]);
            }
        };
        walk(el);
        if (chunks.length > 0)
            return chunks.join(' ');
    }
    return el.textContent || '';
}
function parseBannerLang(bannerEl) {
    if (!bannerEl)
        return '';
    const raw = collectBannerText(bannerEl).trim();
    if (!raw)
        return '';
    const cleaned = raw.replace(/(?:copied|copy|unwrap|wrap|已复制|复制|换行)/gi, ' ').trim();
    if (!cleaned)
        return '';
    const token = cleaned.split(/[\s|·,:：]+/)[0]?.toLowerCase() ?? '';
    if (!token || BANNER_STOP_TOKENS.has(token))
        return '';
    return token;
}
function getPreElementLang(preEl) {
    const codeEl = typeof preEl.querySelector === 'function' ? preEl.querySelector('code') : null;
    const cls = `${getElementClassText(preEl)} ${codeEl ? getElementClassText(codeEl) : ''}`;
    const m = /\blang(?:uage)?-([a-z0-9_+-]+)\b/i.exec(cls);
    if (m?.[1])
        return m[1].toLowerCase();
    return (preEl.getAttribute?.('data-language') || codeEl?.getAttribute?.('data-language') || '')
        .trim()
        .toLowerCase();
}
function isDshCodeBlockWrapper(el) {
    if (typeof el.querySelector !== 'function')
        return false;
    if (el.querySelector('.md-code-block'))
        return false;
    const hasContent = Boolean(el.querySelector('[data-code-block-content]'));
    const hasBanner = Boolean(el.querySelector('[data-code-block-banner]'));
    if (!hasContent || !hasBanner)
        return false;
    if (typeof el.querySelectorAll === 'function' &&
        el.querySelectorAll('[data-code-block-content]').length > 1) {
        return false;
    }
    for (let i = 0; i < el.children.length; i++) {
        const child = el.children[i];
        if (!child)
            continue;
        const isContentBranch = matchesSelector(child, '[data-code-block-content]') ||
            (typeof child.querySelector === 'function' && Boolean(child.querySelector('[data-code-block-content]')));
        const isBannerBranch = matchesSelector(child, '[data-code-block-banner]') ||
            (typeof child.querySelector === 'function' && Boolean(child.querySelector('[data-code-block-banner]')));
        if (isContentBranch && isBannerBranch)
            return false;
        if (!isContentBranch && !isBannerBranch && (child.textContent || '').trim().length > 0) {
            return false;
        }
    }
    if (el.childNodes) {
        for (let i = 0; i < el.childNodes.length; i++) {
            const n = el.childNodes[i];
            if (n.nodeType === TEXT_NODE && (n.nodeValue || '').trim().length > 0) {
                return false;
            }
        }
    }
    return true;
}
/**
 * Inspect a DSH 0.2.2-rc.5 `FenceCodeBlock` container (`.md-code-block`, banner+content wrapper,
 * or standalone `[data-code-block-content]`) and extract its normalized banner language & code text.
 */
function inspectDshCodeBlock(el) {
    if (!el || el.nodeType !== ELEMENT_NODE)
        return null;
    if (matchesSelector(el, REASONING_SELECTOR) || isOwnOverlayElement(el))
        return null;
    const isMdCodeBlock = hasClassToken(el, 'md-code-block');
    const isSelfContent = matchesSelector(el, '[data-code-block-content]');
    const isWrapper = !isMdCodeBlock && !isSelfContent && isDshCodeBlockWrapper(el);
    if (!isMdCodeBlock && !isSelfContent && !isWrapper) {
        return null;
    }
    let contentEl = null;
    if (isSelfContent) {
        contentEl = el;
    }
    else if (typeof el.querySelector === 'function') {
        contentEl = el.querySelector('[data-code-block-content]');
    }
    let preEl = null;
    if (contentEl && typeof contentEl.querySelector === 'function') {
        preEl = contentEl.querySelector('pre');
    }
    else if (isMdCodeBlock && typeof el.querySelector === 'function') {
        preEl = el.querySelector('pre');
    }
    const code = (preEl?.textContent ?? contentEl?.textContent ?? '').trim();
    if (!code)
        return null;
    let bannerEl = null;
    if (!isSelfContent && typeof el.querySelector === 'function') {
        bannerEl = el.querySelector('[data-code-block-banner]');
    }
    let lang = parseBannerLang(bannerEl);
    if (!lang && preEl) {
        lang = getPreElementLang(preEl);
    }
    if (!lang) {
        lang = (contentEl?.getAttribute?.('data-language') || el.getAttribute?.('data-language') || '')
            .trim()
            .toLowerCase();
    }
    return { lang, code };
}
function isHtmlHudCodeBlock(code, lang) {
    const trimmed = code.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!trimmed)
        return false;
    if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed))
        return true;
    if (lang === 'html') {
        const dialect = detectHtmlDialect(trimmed);
        if (dialect === 'document' || dialect === 'fragment')
            return true;
    }
    return false;
}
function extractHtmlFromCodeBlocks(root) {
    if (!root || typeof root.querySelectorAll !== 'function')
        return null;
    const seenPres = new Set();
    const skipNode = (node) => isReasoningElement(node) ||
        Boolean(closestSelector(node, '[data-tv3-trailer="1"], .tv3-hud-host, .tv3-status-card'));
    const dshBlocks = root.querySelectorAll('.md-code-block, [data-code-block-content]');
    for (let i = 0; i < dshBlocks.length; i++) {
        const node = dshBlocks[i];
        if (skipNode(node))
            continue;
        let target = node;
        if (!hasClassToken(node, 'md-code-block')) {
            const parentMd = closestSelector(node, '.md-code-block');
            if (parentMd && root.contains(parentMd))
                continue;
            let anc = node.parentElement;
            while (anc && anc !== root && root.contains(anc)) {
                if (isDshCodeBlockWrapper(anc)) {
                    target = anc;
                    break;
                }
                anc = anc.parentElement;
            }
        }
        const info = inspectDshCodeBlock(target);
        if (!info)
            continue;
        const innerPre = target.querySelector('pre');
        if (innerPre)
            seenPres.add(innerPre);
        if (isHtmlHudCodeBlock(info.code, info.lang)) {
            return info.code;
        }
    }
    const pres = root.querySelectorAll('pre');
    for (let i = 0; i < pres.length; i++) {
        const pre = pres[i];
        if (seenPres.has(pre) || skipNode(pre))
            continue;
        const code = (pre.textContent || '').trim();
        if (!code)
            continue;
        const lang = getPreElementLang(pre);
        if (isHtmlHudCodeBlock(code, lang)) {
            return code;
        }
    }
    return null;
}
function isPureRawDirectiveText(rawText) {
    const trimmed = rawText.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!trimmed)
        return false;
    let matchedAny = false;
    RAW_DIRECTIVE_BLOCK_RE.lastIndex = 0;
    const remainder = trimmed.replace(RAW_DIRECTIVE_BLOCK_RE, (full) => {
        if (/^```html/i.test(full)) {
            const inner = full.replace(/^```html\s+/i, '').replace(/```$/, '').trim();
            const dialect = detectHtmlDialect(inner);
            if (dialect === 'document' || dialect === 'fragment') {
                matchedAny = true;
                return '';
            }
            return full;
        }
        matchedAny = true;
        return '';
    });
    return matchedAny && remainder.trim().length === 0;
}
function isPureRawDirectiveBlock(blockEl, rawText) {
    const dshCode = inspectDshCodeBlock(blockEl);
    if (dshCode) {
        return isHtmlHudCodeBlock(dshCode.code, dshCode.lang) || isPureRawDirectiveText(dshCode.code);
    }
    const text = blockEl.textContent ?? '';
    const trimmed = text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!trimmed)
        return false;
    if (blockEl.tagName.toUpperCase() === 'PRE') {
        const lang = getPreElementLang(blockEl);
        if (isHtmlHudCodeBlock(trimmed, lang) || extractHtmlDocument(trimmed))
            return true;
    }
    return isPureRawDirectiveText(trimmed);
}
function hasProtectedDescendant(el) {
    return typeof el.querySelector === 'function' && Boolean(el.querySelector(PROTECTED_DESCENDANT_SELECTOR));
}

/**
 * In-chat per-message illustration trailer (`data-tv3-trailer="1"`).
 *
 * Mounts a compact 1-click "生成本轮插图" action bar and renders persisted
 * ComfyUI illustrations bound to the message signature (`messageSig`).
 * Strictly pure DOM creation (zero `innerHTML`) and never mutates DSH logs.
 */
function isVideoRecord(item) {
    return item.mediaKind === 'video' || /\.(?:mp4|webm)$/i.test(item.fileName);
}
function openMediaPreview(sessionId, img, initialPanel = 'none') {
    tavernStore.openMediaPreview({ sessionId, item: img, initialPanel });
}
function mountIllustrationTrailer(container, opts) {
    const { sessionId, messageText, messageSig } = opts;
    const host = document.createElement('div');
    host.className = 'tv3-illus-host';
    host.dataset.tv3Trailer = '1';
    const galleryWrap = document.createElement('div');
    galleryWrap.className = 'tv3-illus-grid';
    const bar = document.createElement('div');
    bar.className = 'tv3-illus-bar';
    const genBtn = document.createElement('button');
    genBtn.type = 'button';
    genBtn.className = 'tv3-illus-btn';
    const studioBtn = document.createElement('button');
    studioBtn.type = 'button';
    studioBtn.className = 'tv3-illus-btn';
    studioBtn.textContent = '选段 / 批量';
    studioBtn.addEventListener('click', () => {
        tavernStore.openIllustrateStudio({
            sessionId,
            messageText,
            messageSig,
            initialMode: 'single',
        });
    });
    const grid4Btn = document.createElement('button');
    grid4Btn.type = 'button';
    grid4Btn.className = 'tv3-illus-btn';
    grid4Btn.textContent = '四格漫画';
    grid4Btn.addEventListener('click', () => {
        tavernStore.openIllustrateStudio({
            sessionId,
            messageText,
            messageSig,
            initialMode: 'grid4',
        });
    });
    const grid9Btn = document.createElement('button');
    grid9Btn.type = 'button';
    grid9Btn.className = 'tv3-illus-btn';
    grid9Btn.textContent = '九格漫画';
    grid9Btn.addEventListener('click', () => {
        tavernStore.openIllustrateStudio({
            sessionId,
            messageText,
            messageSig,
            initialMode: 'grid9',
        });
    });
    const videoBtn = document.createElement('button');
    videoBtn.type = 'button';
    videoBtn.className = 'tv3-illus-btn';
    videoBtn.textContent = '生成视频';
    const statusSpan = document.createElement('span');
    statusSpan.className = 'tv3-illus-status';
    bar.appendChild(genBtn);
    bar.appendChild(studioBtn);
    bar.appendChild(grid4Btn);
    bar.appendChild(grid9Btn);
    bar.appendChild(videoBtn);
    bar.appendChild(statusSpan);
    host.appendChild(galleryWrap);
    host.appendChild(bar);
    container.appendChild(host);
    let generating = false;
    let generatingVideo = false;
    let disposed = false;
    const renderMatchingImages = () => {
        if (disposed)
            return;
        const all = tavernStore.getSnapshot().galleries.get(sessionId) ?? [];
        const matched = all.filter((item) => item.messageSig === messageSig);
        galleryWrap.replaceChildren();
        galleryWrap.style.display = matched.length > 0 ? 'flex' : 'none';
        for (const img of matched) {
            const isVid = isVideoRecord(img);
            const card = document.createElement('div');
            card.className = 'tv3-illus-card';
            const mediaWrap = document.createElement('div');
            mediaWrap.className = 'tv3-illus-media-wrap';
            if (isVid) {
                const vid = document.createElement('video');
                vid.src = img.url;
                vid.controls = true;
                vid.loop = true;
                vid.playsInline = true;
                vid.preload = 'metadata';
                vid.className = 'tv3-illus-img';
                mediaWrap.appendChild(vid);
                const badge = document.createElement('span');
                badge.className = 'tv3-illus-video-badge';
                badge.textContent = '视频';
                mediaWrap.appendChild(badge);
            }
            else {
                const pic = document.createElement('img');
                pic.src = img.url;
                pic.alt = img.messageSnippet || '本轮剧情插图';
                pic.loading = 'lazy';
                pic.className = 'tv3-illus-img';
                pic.addEventListener('click', () => openMediaPreview(sessionId, img, 'none'));
                mediaWrap.appendChild(pic);
            }
            const caption = document.createElement('div');
            caption.className = 'tv3-illus-caption';
            const info = document.createElement('span');
            info.textContent = isVid
                ? `${img.width}×${img.height}${img.durationSec ? ` · ${img.durationSec.toFixed(1)}s` : ''}`
                : `${img.width}×${img.height} · Seed ${img.seed}`;
            const actions = document.createElement('div');
            actions.className = 'tv3-illus-actions';
            if (!isVid) {
                const editBtn = document.createElement('button');
                editBtn.type = 'button';
                editBtn.className = 'tv3-illus-act';
                editBtn.textContent = '局部修图';
                editBtn.addEventListener('click', () => openMediaPreview(sessionId, img, 'edit'));
                const i2vBtn = document.createElement('button');
                i2vBtn.type = 'button';
                i2vBtn.className = 'tv3-illus-act';
                i2vBtn.textContent = '转视频';
                i2vBtn.addEventListener('click', () => openMediaPreview(sessionId, img, 'video'));
                actions.appendChild(editBtn);
                actions.appendChild(i2vBtn);
            }
            else {
                const zoomBtn = document.createElement('button');
                zoomBtn.type = 'button';
                zoomBtn.className = 'tv3-illus-act';
                zoomBtn.textContent = '放大';
                zoomBtn.addEventListener('click', () => openMediaPreview(sessionId, img, 'none'));
                actions.appendChild(zoomBtn);
            }
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'tv3-illus-del';
            delBtn.textContent = '删除';
            delBtn.addEventListener('click', async () => {
                try {
                    const res = await api.deleteSessionGalleryImage(sessionId, img.id);
                    tavernStore.setGalleryImages(sessionId, res.images);
                }
                catch (err) {
                    tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
                }
            });
            actions.appendChild(delBtn);
            caption.appendChild(info);
            caption.appendChild(actions);
            card.appendChild(mediaWrap);
            card.appendChild(caption);
            galleryWrap.appendChild(card);
        }
        if (!generating) {
            genBtn.disabled = false;
            genBtn.textContent = matched.length > 0 ? '再画一张插图' : '生成本轮插图';
        }
        if (!generatingVideo) {
            videoBtn.disabled = false;
            videoBtn.textContent = '生成视频';
        }
    };
    videoBtn.addEventListener('click', async () => {
        if (generatingVideo || disposed)
            return;
        // If this message already has a static image, open I2V modal directly on the latest image; otherwise run T2V
        const all = tavernStore.getSnapshot().galleries.get(sessionId) ?? [];
        const existingImg = all.find((item) => item.messageSig === messageSig && !isVideoRecord(item));
        if (existingImg) {
            openMediaPreview(sessionId, existingImg, 'video');
            return;
        }
        generatingVideo = true;
        videoBtn.disabled = true;
        videoBtn.textContent = '生成视频中…';
        statusSpan.textContent = 'Wan 2.2 本地视频生成中，请稍候…';
        try {
            const res = await api.generateComfyUiVideo({
                sessionId,
                messageText,
                messageSig,
            });
            tavernStore.prependGalleryImage(sessionId, res.video);
            openMediaPreview(sessionId, res.video, 'none');
            if (!disposed) {
                statusSpan.textContent = `视频已完成（${(res.elapsedMs / 1000).toFixed(1)}s）`;
            }
            tavernStore.toast(`本地视频已生成（${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok');
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : '视频生成失败';
            if (!disposed) {
                statusSpan.textContent = msg;
            }
            tavernStore.toast(msg, 'err');
        }
        finally {
            generatingVideo = false;
            renderMatchingImages();
        }
    });
    genBtn.addEventListener('click', async () => {
        if (generating || disposed)
            return;
        generating = true;
        genBtn.disabled = true;
        genBtn.textContent = '正在本地生图…';
        statusSpan.textContent = 'ComfyUI 绘制中，请稍候…';
        try {
            const res = await api.generateComfyUiImage({
                sessionId,
                messageText,
                messageSig,
            });
            tavernStore.prependGalleryImage(sessionId, res.image);
            if (!disposed) {
                statusSpan.textContent = `已完成（${(res.elapsedMs / 1000).toFixed(1)}s）`;
            }
            tavernStore.toast(`剧情插图已生成（${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok');
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : '生图失败';
            if (!disposed) {
                statusSpan.textContent = msg;
            }
            tavernStore.toast(msg, 'err');
        }
        finally {
            generating = false;
            renderMatchingImages();
        }
    });
    // Ensure session gallery is loaded once so saved images re-attach after reload
    if (!tavernStore.getSnapshot().galleries.has(sessionId)) {
        void tavernStore.loadGallery(sessionId);
    }
    renderMatchingImages();
    const unsub = tavernStore.subscribe(() => {
        renderMatchingImages();
    });
    return () => {
        disposed = true;
        unsub();
        host.remove();
    };
}

/**
 * Safe DOM builders for native media, details, CoT, comment, fallback status cards, and quick options.
 * All host DOM is built strictly with `document.createElement` + `textContent` (zero raw innerHTML).
 */
function renderSafeMedia(container, html) {
    const items = parseSafeMediaElements(html);
    if (items.length === 0)
        return false;
    const box = document.createElement('div');
    box.className = 'tv3-media-box';
    for (const item of items) {
        const el = document.createElement(item.tag);
        el.className = 'tv3-media-el';
        if (item.tag === 'img') {
            el.referrerPolicy = 'no-referrer';
        }
        if (item.tag === 'video' || item.tag === 'audio') {
            el.controls = true;
            if (item.tag === 'video') {
                el.playsInline = true;
            }
        }
        el.src = item.src;
        for (const [k, v] of Object.entries(item.attrs)) {
            if (typeof v === 'boolean') {
                if (v)
                    el.setAttribute(k, '');
            }
            else {
                el.setAttribute(k, v);
            }
        }
        box.appendChild(el);
    }
    container.appendChild(box);
    return true;
}
function stripHtmlSummaryBody(html) {
    const summaryMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(html);
    const title = (summaryMatch?.[1] || '展开详情').replace(/<[^>]+>/g, '').trim() || '展开详情';
    const body = html
        .replace(/<details\b[^>]*>/gi, '')
        .replace(/<\/details>/gi, '')
        .replace(/<summary\b[^>]*>[\s\S]*?<\/summary>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return { title, body };
}
function renderSafeDetails(container, html, customTitle) {
    const parsed = stripHtmlSummaryBody(html);
    if (!parsed.body)
        return false;
    const details = document.createElement('details');
    details.className = 'tv3-details-native';
    const summary = document.createElement('summary');
    summary.textContent = parsed.title;
    const body = document.createElement('div');
    body.className = 'tv3-details-body';
    body.textContent = parsed.body;
    details.appendChild(summary);
    details.appendChild(body);
    container.appendChild(details);
    return true;
}
function renderNativeDetailsCard(container, title, rawBody) {
    const bodyText = rawBody
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (!bodyText)
        return false;
    const details = document.createElement('details');
    details.className = 'tv3-details-native';
    const summary = document.createElement('summary');
    summary.textContent = title || '展开详情';
    const body = document.createElement('div');
    body.className = 'tv3-details-body';
    body.textContent = bodyText;
    details.appendChild(summary);
    details.appendChild(body);
    container.appendChild(details);
    return true;
}
function renderNativeCotCard(container, title, bodyText) {
    const details = document.createElement('details');
    details.className = 'tv3-cot-card';
    const summary = document.createElement('summary');
    summary.textContent = `${title}（${bodyText.length} 字）`;
    const body = document.createElement('div');
    body.className = 'tv3-cot-body';
    body.textContent = bodyText;
    details.appendChild(summary);
    details.appendChild(body);
    container.appendChild(details);
}
function renderNativeCommentCard(container, title, bodyText) {
    const card = document.createElement('div');
    card.className = 'tv3-comment-card';
    const hd = document.createElement('div');
    hd.className = 'tv3-comment-title';
    hd.textContent = title;
    const bd = document.createElement('div');
    bd.className = 'tv3-comment-body';
    bd.textContent = bodyText;
    card.appendChild(hd);
    card.appendChild(bd);
    container.appendChild(card);
}
function renderFallbackStatusCard(container, fallback) {
    const details = document.createElement('details');
    details.className = 'tv3-status-card';
    details.open = fallback.source !== 'variables';
    const summary = document.createElement('summary');
    summary.textContent = `${fallback.title}（${fallback.fields.length} 项）`;
    details.appendChild(summary);
    const body = document.createElement('div');
    body.className = 'tv3-status-body';
    let lastGroup;
    for (const field of fallback.fields) {
        if (field.group && field.group !== lastGroup) {
            lastGroup = field.group;
            const grp = document.createElement('div');
            grp.className = 'tv3-status-group';
            grp.textContent = field.group;
            body.appendChild(grp);
        }
        const line = document.createElement('div');
        line.className = 'tv3-status-line';
        const k = document.createElement('span');
        k.className = 'tv3-status-k';
        k.textContent = `${field.key}：`;
        const v = document.createElement('span');
        v.className = 'tv3-status-v';
        v.textContent = field.value;
        line.appendChild(k);
        line.appendChild(v);
        body.appendChild(line);
    }
    details.appendChild(body);
    container.appendChild(details);
}
function renderInteractiveOptions(container, options, sessionId) {
    if (options.length === 0)
        return;
    const box = document.createElement('div');
    box.className = 'tv3-options-box';
    const title = document.createElement('div');
    title.className = 'tv3-options-title';
    title.textContent = '快捷行动选项';
    box.appendChild(title);
    for (const opt of options) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tv3-option-btn';
        btn.textContent = opt;
        btn.addEventListener('click', () => {
            const result = tavernStore.deliverTextAndSend(opt, sessionId);
            if (result === 'sent') {
                tavernStore.toast('已发送选项，剧情继续', 'ok');
            }
            else if (result === 'filled') {
                tavernStore.toast('已将选项填入输入框，请点发送', 'info');
            }
            else {
                tavernStore.toast('未能写入输入框，请手动输入', 'err');
            }
        });
        box.appendChild(btn);
    }
    container.appendChild(box);
}

/**
 * Unified Variable & Table Engine.
 *
 * Absorbs and unifies:
 *  - dsh-muv-table: initvar-parser, muv-parser (5-tier card extraction), block-generator
 *  - dsh-tavern:    era.js (zero-width strip + strict Insert/Edit/Delete semantics)
 *  - dsh-muv-engine: var-tracker.js (_.set / _.add with [0] & 3-arg old/new + RFC-6902 JSONPatch + diffs)
 *
 * All functions are pure and deterministic (no FS, no DOM).
 */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function isSafeKey(k) {
    return typeof k === 'number' || !FORBIDDEN_KEYS.has(k);
}
function deepClone(val) {
    if (val === null || typeof val !== 'object')
        return val;
    try {
        return structuredClone(val);
    }
    catch {
        return JSON.parse(JSON.stringify(val));
    }
}
function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function sanitizeClone(val) {
    const cloned = deepClone(val);
    const strip = (node) => {
        if (Array.isArray(node)) {
            for (const item of node)
                strip(item);
            return;
        }
        if (isPlainObject(node)) {
            for (const k of Object.keys(node)) {
                if (!isSafeKey(k)) {
                    delete node[k];
                }
                else {
                    strip(node[k]);
                }
            }
        }
    };
    strip(cloned);
    return cloned;
}
/**
 * Round-trip serializer from a plain JS object back to `<initvar>` YAML-ish text.
 */
function serializeInitvar(data, indent = 0) {
    const pad = '  '.repeat(indent);
    const lines = [];
    for (const [key, val] of Object.entries(data)) {
        if (!isSafeKey(key) || (key.startsWith('$') && key === '$meta'))
            continue;
        if (Array.isArray(val)) {
            if (val.length === 0) {
                lines.push(`${pad}${key}: []`);
            }
            else {
                lines.push(`${pad}${key}:`);
                for (const item of val) {
                    if (isPlainObject(item)) {
                        lines.push(`${pad}  - ${JSON.stringify(item)}`);
                    }
                    else {
                        lines.push(`${pad}  - ${String(item ?? '')}`);
                    }
                }
            }
        }
        else if (isPlainObject(val)) {
            const entries = Object.keys(val);
            if (entries.length === 0) {
                lines.push(`${pad}${key}: {}`);
            }
            else {
                lines.push(`${pad}${key}:`);
                lines.push(serializeInitvar(val, indent + 1));
            }
        }
        else if (typeof val === 'string') {
            const needsQuote = val === '' || /[:#\n]/.test(val);
            lines.push(`${pad}${key}: ${needsQuote ? JSON.stringify(val) : val}`);
        }
        else {
            lines.push(`${pad}${key}: ${String(val ?? '')}`);
        }
    }
    return lines.join('\n');
}
// ── 2. Path Utilities (dot + bracket `[0]` + JSON Pointer) ───────────────────
function parsePathSegments(pathStr) {
    const out = [];
    const cleaned = String(pathStr || '').trim().replace(/^stat_data\.?/i, '');
    if (!cleaned)
        return out;
    const re = /[^.[\]]+|\[(\d+|"[^"]*"|'[^']*')\]/g;
    let m;
    while ((m = re.exec(cleaned)) !== null) {
        if (m[1] !== undefined) {
            const inner = m[1];
            if (/^\d+$/.test(inner)) {
                out.push(Number(inner));
            }
            else {
                out.push(inner.slice(1, -1));
            }
        }
        else if (m[0]) {
            out.push(m[0]);
        }
    }
    if (out.some((seg) => !isSafeKey(seg)))
        return [];
    return out;
}
function setAtPath(root, segments, value, diffs) {
    if (segments.length === 0 || segments.some((seg) => !isSafeKey(seg)))
        return false;
    let cur = root;
    for (let i = 0; i < segments.length - 1; i++) {
        const seg = segments[i];
        const nextSeg = segments[i + 1];
        if (cur === null || typeof cur !== 'object')
            return false;
        const container = cur;
        const hasOwn = Object.prototype.hasOwnProperty.call(container, seg);
        if (!hasOwn || container[seg] === undefined || container[seg] === null || typeof container[seg] !== 'object') {
            container[seg] = typeof nextSeg === 'number' ? [] : {};
        }
        cur = container[seg];
    }
    if (cur === null || typeof cur !== 'object')
        return false;
    const last = segments[segments.length - 1];
    const container = cur;
    const existed = Object.prototype.hasOwnProperty.call(container, last);
    const before = existed ? container[last] : undefined;
    const safeVal = sanitizeClone(value);
    if (existed && JSON.stringify(before) === JSON.stringify(safeVal))
        return false;
    container[last] = safeVal;
    return true;
}
/**
 * Normalize to the `{ stat_data }` shape expected by ST/MVU/ERA card iframes.
 */
function toMvuCompatPayload(state) {
    if (isPlainObject(state.stat_data)) {
        return { stat_data: state.stat_data };
    }
    return { stat_data: state };
}

/**
 * Sandboxed card runtime — compact Lodash (_) & jQuery ($) compatibility layer.
 */
const SHIM_LODASH_JQUERY = `// 2b. Compact Lodash (_) shim (only installed if window._ is absent)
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
}`;

/**
 * Sandboxed card runtime — shared variable store, SillyTavern, TavernHelper & Mvu facades.
 */
const SHIM_ST_MVU_API = `// 4. Shared variable state ({ stat_data }) + path helpers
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
};`;

/**
 * Sandboxed card runtime — storage shim, host postMessage bridge & event bus.
 */
const SHIM_STORAGE_SETUP = `function postHost(payload){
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
}`;
const SHIM_EVENT_BUS = `// 3. Event bus (global ST / TavernHelper / Mvu compatible)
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
window.eventClearAllEvents = eventClearAllEvents;`;

/**
 * Sandboxed card runtime — host message handler, vh rewrite & convergent height observer.
 */
const SHIM_VIEWPORT_AND_HEIGHT = `// 5b. Audio autoplay guard (historical turns) + single-active-BGM coordination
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
});`;

/**
 * Card Compatibility Shim for Sandboxed HTML HUD Iframes.
 *
 * Pure document builder that injects an early compatibility runtime into
 * SillyTavern / TavernHelper / MVU / ERA card status bar HTML without breaking
 * `<!doctype html>` or corrupting inline `<script>` / `<!-- -->` blocks.
 */
function safeJsonForScript(value) {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}
/**
 * Find the safe character index right after `<head...>` (or `<html...>` / `<!doctype...>`)
 * while skipping `<!-- ... -->` comments and `<script>` / `<style>` contents.
 */
function findSafeHeadInsertOffset(html) {
    const len = html.length;
    let i = 0;
    let afterDoctype = -1;
    let afterHtml = -1;
    while (i < len) {
        const lt = html.indexOf('<', i);
        if (lt < 0)
            break;
        // Skip HTML comments <!-- ... -->
        if (html.startsWith('<!--', lt)) {
            const end = html.indexOf('-->', lt + 4);
            if (end < 0)
                break;
            i = end + 3;
            continue;
        }
        // Parse tag end respecting quoted attributes
        let j = lt + 1;
        let quote = '';
        while (j < len) {
            const ch = html[j];
            if (quote) {
                if (ch === quote)
                    quote = '';
            }
            else if (ch === '"' || ch === "'") {
                quote = ch;
            }
            else if (ch === '>') {
                break;
            }
            j++;
        }
        if (j >= len)
            break;
        const tagContent = html.slice(lt + 1, j).trim();
        const tagLower = tagContent.toLowerCase();
        const nextPos = j + 1;
        // Skip raw text containers <script> and <style>
        if (/^script(?:\s|$|\/)/.test(tagLower)) {
            const closeIdx = html.toLowerCase().indexOf('</script', nextPos);
            if (closeIdx < 0)
                break;
            const closeEnd = html.indexOf('>', closeIdx + 8);
            i = closeEnd < 0 ? len : closeEnd + 1;
            continue;
        }
        if (/^style(?:\s|$|\/)/.test(tagLower)) {
            const closeIdx = html.toLowerCase().indexOf('</style', nextPos);
            if (closeIdx < 0)
                break;
            const closeEnd = html.indexOf('>', closeIdx + 7);
            i = closeEnd < 0 ? len : closeEnd + 1;
            continue;
        }
        if (/^!doctype\b/.test(tagLower) && afterDoctype < 0) {
            afterDoctype = nextPos;
        }
        else if (/^html(?:\s|$)/.test(tagLower) && afterHtml < 0) {
            afterHtml = nextPos;
        }
        else if (/^head(?:\s|$)/.test(tagLower)) {
            return nextPos;
        }
        else if (/^body(?:\s|$)/.test(tagLower)) {
            return lt;
        }
        i = nextPos;
    }
    if (afterHtml >= 0)
        return afterHtml;
    if (afterDoctype >= 0)
        return afterDoctype;
    return 0;
}
function normalizeToDocument(rawHtml) {
    const trimmed = String(rawHtml || '').trim();
    if (/^(?:<!doctype\s+html|<html\b)/i.test(trimmed)) {
        return trimmed;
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
    ].join('');
}
function buildShimScript(opts) {
    const mvuInit = toMvuCompatPayload(opts.initialVars ?? {});
    const boot = {
        uid: opts.uid,
        charName: opts.charName || '角色',
        userName: opts.userName || '用户',
        sessionId: opts.sessionId || '',
        statData: mvuInit.stat_data,
        kvSeed: opts.kvSeed ?? {},
        messageText: (opts.messageText || '').slice(0, 20000),
        allowAutoplay: opts.allowAutoplay !== false,
    };
    return `<script>(function(){
"use strict";
if (window.__tv3CompatOn) return;
window.__tv3CompatOn = 1;
var BOOT = ${safeJsonForScript(boot)};
var REAL_PARENT = window.parent;
${SHIM_STORAGE_SETUP}
${SHIM_LODASH_JQUERY}
${SHIM_EVENT_BUS}
${SHIM_ST_MVU_API}
${SHIM_VIEWPORT_AND_HEIGHT}
})();</script>`;
}
/**
 * Convergent height update with (1, 40] repeating-delta lock (permanently fixes issue #18).
 * The lock auto-expires after 1.5 s: viewport feedback loops repeat within milliseconds,
 * while slow mobile WebViews grow content in small steps over seconds — those must not
 * be locked out (HUD "only a small segment" bug on phones).
 */
function applyConvergentHeight(rec, rawH) {
    if (rec.isFloat)
        return;
    if (!Number.isFinite(rawH) || rawH <= 0)
        return;
    const want = Math.max(48, Math.min(Math.ceil(rawH), 4000));
    const cur = rec.curHeight;
    const delta = want - cur;
    const applyHeight = (h) => {
        rec.curHeight = h;
        rec.frame.style.height = `${h}px`;
        // When the frame is transform-scaled to fit a narrow iframe, its layout box
        // is still the natural height; collapse it to the visual height so the
        // surrounding card doesn't reserve empty space.
        const k = rec.scale;
        if (typeof k === 'number' && k > 0 && k < 1) {
            rec.frame.style.marginBottom = `-${Math.round(h * (1 - k))}px`;
        }
        else if (rec.frame.style.marginBottom) {
            rec.frame.style.marginBottom = '';
        }
    };
    if (Math.abs(delta) <= 1)
        return;
    // Always allow shrinking and large structural jumps (> 40px), unlocking steady state
    if (delta < 0 || delta > 40) {
        rec.locked = false;
        rec.steadyHits = 0;
        rec.lastSmallDelta = 0;
        applyHeight(want);
        return;
    }
    // Small positive delta in (1, 40]: detect repeating scrollbar/padding offset feedback loop
    if (rec.locked) {
        if (typeof rec.lockedAt === 'number' && Date.now() - rec.lockedAt > 1500) {
            rec.locked = false;
            rec.steadyHits = 0;
            rec.lastSmallDelta = 0;
        }
        else {
            return;
        }
    }
    if (rec.lastSmallDelta > 0 && Math.abs(delta - rec.lastSmallDelta) <= 1) {
        rec.steadyHits += 1;
        if (rec.steadyHits >= 2) {
            rec.locked = true;
            rec.lockedAt = Date.now();
            return;
        }
    }
    else {
        rec.lastSmallDelta = delta;
        rec.steadyHits = 1;
    }
    applyHeight(want);
}
/**
 * Build a complete, safe `srcdoc` HTML string with the SillyTavern/MVU/ERA compatibility shim injected.
 */
function buildCardSandboxDocument(rawHtml, opts) {
    const doc = normalizeToDocument(rawHtml);
    if (doc.includes('__tv3CompatOn'))
        return doc;
    const shim = buildShimScript(opts);
    const idx = findSafeHeadInsertOffset(doc);
    return doc.slice(0, idx) + shim + doc.slice(idx);
}

/**
 * Secure Sandboxed HUD Manager (inline & floating).
 *
 * Hard security & stability invariants:
 *  - Iframe sandbox is strictly `allow-scripts allow-forms` (opaque origin).
 *  - Every postMessage verifies `e.source === record.frame.contentWindow`.
 *  - Convergent offset-delta height lock prevents endless 1..40px resize oscillation.
 *  - All host chrome is constructed strictly with createElement + textContent.
 */
const registry = new Map();
const wrapperRecords = new WeakMap();
let resizeObserver = null;
let uidSeq = 0;
let bridgeInstalled = false;
function kvStorageKey(sessionId) {
    return `tv3.cardkv.${sessionId || 'global'}`;
}
function readKvSeed(sessionId) {
    try {
        const raw = window.localStorage.getItem(kvStorageKey(sessionId));
        if (!raw)
            return {};
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const out = {};
            for (const [k, v] of Object.entries(parsed)) {
                if (typeof v === 'string')
                    out[k] = v;
            }
            return out;
        }
    }
    catch {
        // Ignore storage access errors
    }
    return {};
}
function writeKvAction(sessionId, action, key, value) {
    try {
        const storageKey = kvStorageKey(sessionId);
        if (action === 'clear') {
            window.localStorage.removeItem(storageKey);
            return;
        }
        const cur = readKvSeed(sessionId);
        if (action === 'remove' && typeof key === 'string') {
            delete cur[key];
        }
        else if (action === 'set' && typeof key === 'string' && typeof value === 'string') {
            // Bound per-session card KV store cleanly
            const keys = Object.keys(cur);
            if (keys.length >= 120 && !(key in cur))
                return;
            cur[key] = value.slice(0, 8192);
        }
        window.localStorage.setItem(storageKey, JSON.stringify(cur));
    }
    catch {
        // Ignore quota/security failures
    }
}
function pushVarsToFrame(rec, state) {
    try {
        rec.frame.contentWindow?.postMessage({
            __tvHudHost: rec.uid,
            op: 'vars',
            vars: toMvuCompatPayload(state),
        }, '*');
    }
    catch {
        // Ignore detached iframe
    }
}
/**
 * Broadcast updated session variables to all mounted HUD iframes for a session.
 */
function pushVarsToSessionHuds(sessionId, state) {
    for (const rec of registry.values()) {
        if (rec.sessionId === sessionId) {
            pushVarsToFrame(rec, state);
        }
    }
}
/**
 * Pure helper computing host-side transform scaling when an embedded card's
 * natural layout width exceeds the available wrapper width.
 */
function computeHudScaleLayout(naturalWidth, availWidth, curHeight) {
    if (Number.isFinite(naturalWidth) &&
        Number.isFinite(availWidth) &&
        naturalWidth > 0 &&
        availWidth > 0 &&
        naturalWidth > availWidth + 2) {
        const k = availWidth / naturalWidth;
        const safeH = Number.isFinite(curHeight) && curHeight > 0 ? curHeight : 0;
        return {
            scaled: true,
            scale: k,
            widthCss: `${Math.ceil(naturalWidth)}px`,
            transformCss: `scale(${k})`,
            marginBottomCss: `-${Math.round(safeH * (1 - k))}px`,
        };
    }
    return {
        scaled: false,
        widthCss: '100%',
        transformCss: '',
        marginBottomCss: '',
    };
}
/**
 * Pure convergence guard for host-side HUD width scaling.
 *
 * When an embedded card's width is coupled to the iframe viewport (e.g. `100%` +
 * margin/padding/border/shadow or `100vw` + scrollbar), widening `frame.style.width`
 * to `scrollWidth` triggers `resize` and increases `scrollWidth` again on every tick,
 * causing `transform: scale(avail / naturalWidth)` to shrink the HUD infinitely.
 *
 * Detecting consecutive post-scale growth within 2s breaks the feedback loop and
 * snaps the HUD back to crisp `100%` width while preserving scaling for genuinely
 * fixed-width cards (whose `scrollWidth` stops growing once the iframe reaches it).
 */
function applyConvergentNaturalWidth(rec, rawW, availWidth, now = Date.now()) {
    if (rec.isFloat)
        return;
    if (!Number.isFinite(rawW) || rawW <= 0)
        return;
    if (rec.widthScaleLocked) {
        rec.naturalWidth = 0;
        return;
    }
    const wantW = Math.ceil(rawW);
    // Already scaled: check whether widening the iframe caused the card to overflow AGAIN
    if (rec.appliedScaledWidth > 0) {
        if (wantW > rec.appliedScaledWidth + 2) {
            if (now - rec.lastScaleAppliedAt < 2000) {
                rec.widthFeedbackHits += 1;
                if (rec.widthFeedbackHits >= 2) {
                    rec.widthScaleLocked = true;
                    rec.naturalWidth = 0;
                    rec.appliedScaledWidth = 0;
                    return;
                }
            }
            else {
                rec.widthFeedbackHits = 1;
            }
            rec.naturalWidth = wantW;
            return;
        }
        // Width stabilized at or below appliedScaledWidth: genuinely fixed-width card converged
        rec.widthFeedbackHits = 0;
        if (availWidth > 0 && wantW <= availWidth + 2) {
            rec.naturalWidth = wantW;
        }
        return;
    }
    rec.widthFeedbackHits = 0;
    rec.naturalWidth = wantW;
}
/**
 * Synchronize iframe width, transform scale, and visual bottom-margin collapse
 * using the latest `naturalWidth` and `curHeight`.
 */
function syncHudLayout(rec, now = Date.now()) {
    if (rec.isFloat)
        return;
    const frame = rec.frame;
    if (frame.hidden || frame.style.display === 'none')
        return;
    const avail = frame.parentElement?.clientWidth || frame.clientWidth;
    if (!avail)
        return;
    const layout = rec.widthScaleLocked
        ? computeHudScaleLayout(0, avail, rec.curHeight)
        : computeHudScaleLayout(rec.naturalWidth, avail, rec.curHeight);
    if (layout.scaled) {
        rec.scale = layout.scale;
        const nextWidth = Math.ceil(rec.naturalWidth);
        if (rec.appliedScaledWidth !== nextWidth) {
            rec.appliedScaledWidth = nextWidth;
            rec.lastScaleAppliedAt = now;
        }
        frame.style.width = layout.widthCss;
        frame.style.transformOrigin = 'top left';
        frame.style.transform = layout.transformCss;
        frame.style.marginBottom = layout.marginBottomCss;
    }
    else if (rec.scale || rec.appliedScaledWidth) {
        rec.scale = undefined;
        rec.appliedScaledWidth = 0;
        frame.style.width = layout.widthCss;
        frame.style.transform = layout.transformCss;
        frame.style.marginBottom = layout.marginBottomCss;
    }
}
function getSharedResizeObserver() {
    if (typeof ResizeObserver === 'undefined')
        return null;
    if (!resizeObserver) {
        resizeObserver = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const rec = wrapperRecords.get(entry.target);
                if (rec)
                    syncHudLayout(rec);
            }
        });
    }
    return resizeObserver;
}
function onWindowMessage(e) {
    const data = e.data;
    if (!data || typeof data !== 'object')
        return;
    const uid = typeof data.__tvHud === 'string' ? data.__tvHud : '';
    if (!uid)
        return;
    const rec = registry.get(uid);
    if (!rec)
        return;
    // Hard security invariant: verify message source matches exact iframe contentWindow
    if (!rec.frame.contentWindow || e.source !== rec.frame.contentWindow)
        return;
    const op = String(data.op || '');
    if (op === 'ready') {
        const detail = tavernStore.getSnapshot().sessions.get(rec.sessionId);
        if (detail?.variables?.state) {
            pushVarsToFrame(rec, detail.variables.state);
        }
        return;
    }
    if (op === 'audio-play') {
        // Coordinate single active BGM across all mounted HUD iframes so multiple turns never overlap.
        for (const other of registry.values()) {
            if (other.uid === rec.uid)
                continue;
            try {
                other.frame.contentWindow?.postMessage({ __tvHudHost: other.uid, op: 'pause-audio' }, '*');
            }
            catch {
                // Ignore detached iframe
            }
        }
        return;
    }
    if (op === 'height') {
        const rawW = Number(data.w);
        const avail = rec.frame.parentElement?.clientWidth || rec.frame.clientWidth || 0;
        if (Number.isFinite(rawW) && rawW > 0) {
            applyConvergentNaturalWidth(rec, rawW, avail);
        }
        applyConvergentHeight(rec, Number(data.h));
        syncHudLayout(rec);
        return;
    }
    if (op === 'kv') {
        writeKvAction(rec.sessionId, String(data.action || ''), typeof data.key === 'string' ? data.key : undefined, typeof data.value === 'string' ? data.value : undefined);
        return;
    }
    if (op === 'fill') {
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (text) {
            const ok = tavernStore.deliverTextToComposer(text, rec.sessionId, data.replace !== false);
            tavernStore.toast(ok ? '已将开局设定填入下方输入框，检查后点击发送即可开始' : '未能写入输入框，请检查聊天界面', ok ? 'ok' : 'err');
            if (ok)
                rec.onDelivered?.('fill');
        }
        return;
    }
    if (op === 'send') {
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (text) {
            if (text.startsWith('/')) {
                void clientExtensionRuntime.executeSlashCommand(text).then((res) => {
                    if (res.ok) {
                        rec.onDelivered?.('send');
                        return;
                    }
                    const result = tavernStore.deliverTextAndSend(text, rec.sessionId);
                    tavernStore.toast(result === 'sent'
                        ? '已发送角色卡指令'
                        : result === 'filled'
                            ? '已将角色卡指令填入输入框，请点发送'
                            : '未能写入输入框，请手动输入', result === 'failed' ? 'err' : result === 'sent' ? 'ok' : 'info');
                    if (result !== 'failed')
                        rec.onDelivered?.('send');
                });
                return;
            }
            // 卡内指令（sendMessageAsUser / triggerSlash）语义是「发送」，直接推进剧情；
            // 宿主不支持 submit 时退回填入输入框。
            const result = tavernStore.deliverTextAndSend(text, rec.sessionId);
            tavernStore.toast(result === 'sent'
                ? '已发送角色卡指令'
                : result === 'filled'
                    ? '已将角色卡指令填入输入框，请点发送'
                    : '未能写入输入框，请手动输入', result === 'failed' ? 'err' : result === 'sent' ? 'ok' : 'info');
            if (result !== 'failed')
                rec.onDelivered?.('send');
        }
        return;
    }
    if (op === 'varWrite' && rec.sessionId) {
        const mode = data.mode === 'merge' ? 'merge' : 'replace';
        const patch = data.patch && typeof data.patch === 'object' && !Array.isArray(data.patch)
            ? data.patch
            : undefined;
        const state = data.state && typeof data.state === 'object' && !Array.isArray(data.state)
            ? data.state
            : undefined;
        void api
            .editSessionVariables(rec.sessionId, {
            mode,
            patch,
            state,
            source: 'card-write',
        })
            .then((res) => {
            void tavernStore.loadSession(rec.sessionId, true);
            pushVarsToSessionHuds(rec.sessionId, res.variables.state);
        })
            .catch(() => {
            // Ignore background write error
        });
    }
}
function ensureBridgeInstalled() {
    if (bridgeInstalled || typeof window === 'undefined')
        return;
    window.addEventListener('message', onWindowMessage);
    bridgeInstalled = true;
}
function disposeAllHuds() {
    for (const rec of Array.from(registry.values())) {
        rec.dispose();
    }
    registry.clear();
    if (bridgeInstalled && typeof window !== 'undefined') {
        window.removeEventListener('message', onWindowMessage);
        bridgeInstalled = false;
    }
    if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
    }
}
function createSandboxedFrame(html, opts, isFloat) {
    ensureBridgeInstalled();
    const uid = `tv3-hud-${++uidSeq}-${Math.random().toString(36).slice(2, 6)}`;
    const frame = document.createElement('iframe');
    frame.className = 'tv3-hud-frame';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('loading', 'lazy');
    frame.title = opts.title || `${opts.charName || '角色'} 状态栏`;
    if (!isFloat) {
        frame.style.height = '120px';
    }
    const srcdoc = buildCardSandboxDocument(html, {
        uid,
        charName: opts.charName,
        userName: opts.userName,
        sessionId: opts.sessionId,
        initialVars: opts.initialVars,
        kvSeed: readKvSeed(opts.sessionId),
        messageText: opts.messageText,
        allowAutoplay: opts.allowAutoplay,
    });
    frame.srcdoc = srcdoc;
    const record = {
        uid,
        sessionId: opts.sessionId,
        frame,
        curHeight: 120,
        naturalWidth: 0,
        appliedScaledWidth: 0,
        lastScaleAppliedAt: 0,
        widthFeedbackHits: 0,
        widthScaleLocked: false,
        lastSmallDelta: 0,
        steadyHits: 0,
        locked: false,
        isFloat,
        onDelivered: opts.onDelivered,
        dispose: () => {
            registry.delete(uid);
            frame.remove();
        },
    };
    registry.set(uid, record);
    return { uid, frame, record };
}
/**
 * Open a draggable, resizable floating HUD window.
 */
function openHudFloat(title, html, opts) {
    const isModal = opts.modal === true;
    let backdrop = null;
    const host = document.createElement('div');
    host.className = 'tv3-hud-float';
    if (isModal) {
        backdrop = document.createElement('div');
        backdrop.className = 'tv3-modal-backdrop';
        backdrop.style.zIndex = '9990';
        host.style.position = 'relative';
        host.style.width = `${opts.width ?? 960}px`;
        host.style.height = `${opts.height ?? 740}px`;
        host.style.maxWidth = '92vw';
        host.style.maxHeight = '86vh';
        host.style.right = 'auto';
        host.style.bottom = 'auto';
    }
    else {
        host.style.width = `${opts.width ?? 460}px`;
        host.style.height = `${opts.height ?? 540}px`;
        host.style.right = '28px';
        host.style.bottom = '28px';
    }
    const header = document.createElement('div');
    header.className = 'tv3-hud-float-hd';
    if (isModal) {
        header.style.cursor = 'default';
    }
    const labelWrap = document.createElement('div');
    labelWrap.style.display = 'flex';
    labelWrap.style.alignItems = 'center';
    labelWrap.style.gap = '10px';
    labelWrap.style.minWidth = '0';
    const label = document.createElement('span');
    label.textContent = title || `${opts.charName || '角色'} 状态浮窗`;
    labelWrap.appendChild(label);
    if (opts.subtitle) {
        const sub = document.createElement('span');
        sub.style.fontSize = '11.5px';
        sub.style.fontWeight = '400';
        sub.style.opacity = '0.72';
        sub.textContent = opts.subtitle;
        labelWrap.appendChild(sub);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tv3-btn tv3-btn-ghost tv3-btn-sm';
    closeBtn.textContent = '关闭';
    header.appendChild(labelWrap);
    header.appendChild(closeBtn);
    const body = document.createElement('div');
    body.className = 'tv3-hud-float-bd';
    const { frame, record } = createSandboxedFrame(html, { ...opts, title }, true);
    body.appendChild(frame);
    host.appendChild(header);
    host.appendChild(body);
    if (backdrop) {
        backdrop.appendChild(host);
        document.body.appendChild(backdrop);
    }
    else {
        document.body.appendChild(host);
    }
    // Dragging support on title bar (floating mode only)
    let dragStartX = 0;
    let dragStartY = 0;
    let origLeft = 0;
    let origTop = 0;
    let dragging = false;
    const onMove = (ev) => {
        if (!dragging)
            return;
        const nx = Math.max(8, Math.min(window.innerWidth - 120, origLeft + (ev.clientX - dragStartX)));
        const ny = Math.max(8, Math.min(window.innerHeight - 60, origTop + (ev.clientY - dragStartY)));
        host.style.left = `${nx}px`;
        host.style.top = `${ny}px`;
        host.style.right = 'auto';
        host.style.bottom = 'auto';
    };
    const onUp = () => {
        dragging = false;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
    };
    if (!isModal) {
        header.addEventListener('pointerdown', (ev) => {
            if (ev.target?.closest('button'))
                return;
            const rect = host.getBoundingClientRect();
            dragStartX = ev.clientX;
            dragStartY = ev.clientY;
            origLeft = rect.left;
            origTop = rect.top;
            dragging = true;
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
        });
    }
    const onKeyDown = (ev) => {
        if (ev.key === 'Escape')
            cleanup();
    };
    window.addEventListener('keydown', onKeyDown);
    const baseDispose = record.dispose;
    let cleaned = false;
    const cleanup = () => {
        if (cleaned)
            return;
        cleaned = true;
        dragging = false;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('keydown', onKeyDown);
        baseDispose();
        if (backdrop)
            backdrop.remove();
        else
            host.remove();
    };
    record.dispose = cleanup;
    if (backdrop) {
        backdrop.addEventListener('click', (ev) => {
            if (ev.target === backdrop)
                cleanup();
        });
    }
    closeBtn.addEventListener('click', cleanup);
    return cleanup;
}
/**
 * Mount a sandboxed HTML status card inline inside `container`, with a float-out control.
 */
function mountHudInline(container, html, opts) {
    const wrapper = document.createElement('div');
    wrapper.className = 'tv3-hud-host';
    const bar = document.createElement('div');
    bar.className = 'tv3-hud-bar';
    const left = document.createElement('span');
    left.textContent = opts.title || `${opts.charName || '角色'} · 沙盒状态栏`;
    const floatBtn = document.createElement('button');
    floatBtn.type = 'button';
    floatBtn.className = 'tv3-btn tv3-btn-ghost tv3-btn-sm';
    floatBtn.textContent = '浮窗打开';
    floatBtn.addEventListener('click', () => {
        openHudFloat(opts.title || `${opts.charName || '角色'} 状态栏`, html, opts);
    });
    const { frame, record } = createSandboxedFrame(html, opts, false);
    if (opts.collapsible) {
        // 折叠状态带记忆：同一会话同一标题的 HUD，用户展开过就记住展开；
        // 没有记忆时按 defaultOpen（管线统一传 false，默认收起不挡其他插件）。
        const memoryKey = `tv3.hudopen.${opts.sessionId || 'global'}.${opts.title || 'hud'}`;
        let remembered = null;
        try {
            const raw = window.localStorage.getItem(memoryKey);
            if (raw === '1')
                remembered = true;
            else if (raw === '0')
                remembered = false;
        }
        catch {
            // Ignore storage access errors
        }
        let open = remembered ?? opts.defaultOpen === true;
        frame.hidden = !open;
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'tv3-btn tv3-btn-ghost tv3-btn-sm';
        const syncToggle = () => {
            toggleBtn.textContent = open ? '收起' : '展开';
            toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
            frame.hidden = !open;
            // hidden 属性的 display:none 会被 .tv3-hud-frame{display:block} 覆盖，
            // 显式内联 display 保证折叠真正生效。
            frame.style.display = open ? '' : 'none';
        };
        syncToggle();
        toggleBtn.addEventListener('click', () => {
            open = !open;
            syncToggle();
            if (open) {
                record.locked = false;
                record.steadyHits = 0;
                record.lastSmallDelta = 0;
                syncHudLayout(record);
                window.requestAnimationFrame(() => {
                    try {
                        frame.contentWindow?.postMessage({ __tvHudHost: record.uid, op: 'measure' }, '*');
                    }
                    catch {
                        // Ignore detached iframe
                    }
                });
            }
            try {
                window.localStorage.setItem(memoryKey, open ? '1' : '0');
            }
            catch {
                // Ignore quota/security failures
            }
        });
        const btnGroup = document.createElement('div');
        btnGroup.className = 'tv3-row';
        btnGroup.appendChild(toggleBtn);
        btnGroup.appendChild(floatBtn);
        bar.appendChild(left);
        bar.appendChild(btnGroup);
    }
    else {
        bar.appendChild(left);
        bar.appendChild(floatBtn);
    }
    wrapper.appendChild(bar);
    wrapper.appendChild(frame);
    container.appendChild(wrapper);
    wrapperRecords.set(wrapper, record);
    const ro = getSharedResizeObserver();
    ro?.observe(wrapper);
    const baseDispose = record.dispose;
    let cleaned = false;
    const disposeInline = () => {
        if (cleaned)
            return;
        cleaned = true;
        ro?.unobserve(wrapper);
        wrapperRecords.delete(wrapper);
        baseDispose();
        wrapper.remove();
    };
    record.dispose = disposeInline;
    return disposeInline;
}

/**
 * Safe non-destructive DOM Text-node display regex pass & multi-node directive folding.
 */
const SKIP_TEXT_TAGS = new Set(['PRE', 'CODE', 'SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT']);
const ATOMIC_FOLD_TAGS = new Set(['PRE', 'P', 'BLOCKQUOTE']);
const BLOCK_FOLD_TAGS = new Set([
    'P',
    'DIV',
    'UL',
    'OL',
    'PRE',
    'BLOCKQUOTE',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'TABLE',
    'HR',
]);
const PROTECTED_MEDIA_TAGS = new Set(['IMG', 'VIDEO', 'AUDIO', 'IFRAME', 'BUTTON', 'DETAILS', 'SVG']);
function mergeRanges(ranges) {
    if (ranges.length <= 1)
        return ranges;
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    const out = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
        const cur = sorted[i];
        const prev = out[out.length - 1];
        if (cur[0] <= prev[1]) {
            prev[1] = Math.max(prev[1], cur[1]);
        }
        else {
            out.push([cur[0], cur[1]]);
        }
    }
    return out;
}
function applyHideRanges(original, ranges) {
    const merged = mergeRanges(ranges);
    if (merged.length === 0)
        return original;
    let out = '';
    let cursor = 0;
    for (const [s, e] of merged) {
        if (s > cursor)
            out += original.slice(cursor, s);
        cursor = Math.max(cursor, e);
    }
    if (cursor < original.length)
        out += original.slice(cursor);
    return out;
}
function isAllNonWhitespaceHidden(original, ranges) {
    return applyHideRanges(original, ranges).trim().length === 0;
}
function shouldSkipTextSubtree(el) {
    const tag = el.tagName.toUpperCase();
    if (SKIP_TEXT_TAGS.has(tag))
        return true;
    if (el.dataset?.tv3Folded === '1' || el.getAttribute?.('data-tv3-folded') === '1')
        return true;
    if (hasClassToken(el, 'md-code-block') ||
        matchesSelector(el, '[data-code-block-banner], [data-code-block-content]')) {
        return true;
    }
    if (matchesSelector(el, REASONING_SELECTOR))
        return true;
    if (isOwnOverlayElement(el))
        return true;
    return false;
}
function isCodeContainerElement(el) {
    const tag = el.tagName.toUpperCase();
    if (tag === 'CODE' || tag === 'PRE')
        return true;
    return hasClassToken(el, 'md-code-block') || matchesSelector(el, '[data-code-block-content]');
}
function shouldSkipFoldSubtree(el) {
    const tag = el.tagName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'INPUT') {
        return true;
    }
    if (el.dataset?.tv3Folded === '1' || el.getAttribute?.('data-tv3-folded') === '1')
        return true;
    if (matchesSelector(el, '[data-code-block-banner]'))
        return true;
    if (matchesSelector(el, REASONING_SELECTOR))
        return true;
    if (isOwnOverlayElement(el))
        return true;
    return false;
}
function runTextDisplayPass(root, rules, macros, foldTags, passOpts) {
    if (!root || isReasoningElement(root)) {
        return { foldedCount: 0, setShowRaw: () => { }, dispose: () => { } };
    }
    const textRules = Array.isArray(rules) ? rules.filter(isPlainTextDisplayRule) : [];
    const originals = new Map();
    const appliedRecords = new Map();
    const textSliceEdits = [];
    const foldedBlocks = [];
    let foldedBlockUnits = 0;
    const foldElement = (el) => {
        if (el.dataset.tv3Folded !== '1') {
            el.dataset.tv3Folded = '1';
            foldedBlocks.push(el);
        }
    };
    // 1. Atomic DSH FenceCodeBlock & pure single-block folding first
    if (foldTags) {
        const walkFold = (el) => {
            if (matchesSelector(el, REASONING_SELECTOR) || isOwnOverlayElement(el)) {
                return { folded: false, hasProtected: true };
            }
            const dshCode = inspectDshCodeBlock(el);
            if (dshCode) {
                if (!hasProtectedDescendant(el) &&
                    (isHtmlHudCodeBlock(dshCode.code, dshCode.lang) || isPureRawDirectiveText(dshCode.code))) {
                    foldElement(el);
                    return { folded: true, hasProtected: false };
                }
                return { folded: false, hasProtected: false };
            }
            const tag = el.tagName.toUpperCase();
            if (ATOMIC_FOLD_TAGS.has(tag)) {
                if (!hasProtectedDescendant(el) && isPureRawDirectiveBlock(el)) {
                    foldElement(el);
                    return { folded: true, hasProtected: false };
                }
                return { folded: false, hasProtected: false };
            }
            let anyChildFolded = false;
            let hasProtected = false;
            for (let i = 0; i < el.children.length; i++) {
                const child = el.children[i];
                if (!child)
                    continue;
                const childRes = walkFold(child);
                if (childRes.folded)
                    anyChildFolded = true;
                if (childRes.hasProtected)
                    hasProtected = true;
            }
            if (anyChildFolded) {
                return { folded: true, hasProtected };
            }
            if (tag === 'DIV' && !hasProtected && isPureRawDirectiveBlock(el)) {
                foldElement(el);
                return { folded: true, hasProtected: false };
            }
            return { folded: false, hasProtected };
        };
        for (let i = 0; i < root.children.length; i++) {
            const child = root.children[i];
            if (child)
                walkFold(child);
        }
        foldedBlockUnits += foldedBlocks.length;
    }
    // 2. Multi-node span folding (handles DSH Markdown bare Text nodes & split <p>/<ul> blocks)
    const foldTargets = foldTags ? (passOpts?.foldTargets ?? []).filter((s) => s.trim().length > 0) : [];
    const stripTokens = foldTags ? (passOpts?.stripTagTokens ?? []).filter((s) => s.trim().length > 0) : [];
    if (foldTags && (foldTargets.length > 0 || stripTokens.length > 0)) {
        const entries = [];
        const entryByNode = new Map();
        const hrMarkers = [];
        const collectEntries = (node, inCodeContent = false) => {
            if (node.nodeType === TEXT_NODE) {
                const textNode = node;
                const current = textNode.nodeValue ?? '';
                const prevTracked = trackedTextOriginals.get(textNode);
                const original = originals.get(textNode) ??
                    (prevTracked && prevTracked.applied === current ? prevTracked.original : current);
                if (!originals.has(textNode))
                    originals.set(textNode, original);
                const rec = {
                    node: textNode,
                    original,
                    hideRanges: [],
                    isCodeContent: inCodeContent,
                };
                entries.push(rec);
                entryByNode.set(textNode, rec);
                return;
            }
            if (node.nodeType !== ELEMENT_NODE)
                return;
            const el = node;
            if (shouldSkipFoldSubtree(el))
                return;
            if (el.tagName.toUpperCase() === 'HR') {
                hrMarkers.push({ el, prevEntryIdx: entries.length - 1 });
            }
            const nextInCodeContent = inCodeContent || isCodeContainerElement(el);
            for (let i = 0; i < el.childNodes.length; i++) {
                collectEntries(el.childNodes[i], nextInCodeContent);
            }
        };
        for (let i = 0; i < root.childNodes.length; i++) {
            collectEntries(root.childNodes[i], false);
        }
        // Build whitespace-and-backtick-stripped compact projection mapped back to exact DOM Text offsets
        const compactChars = [];
        const compactMap = [];
        for (let ei = 0; ei < entries.length; ei++) {
            const entry = entries[ei];
            const orig = entry.original;
            for (let off = 0; off < orig.length; off++) {
                const ch = orig[off];
                if (!/\s/.test(ch) && ch !== '`') {
                    compactChars.push(ch);
                    compactMap.push({ entryIdx: ei, offset: off, isCodeContent: entry.isCodeContent });
                }
            }
        }
        const compactText = compactChars.join('');
        const claimedCompact = new Uint8Array(compactText.length);
        const hiddenSpanEntryRanges = [];
        const isRangeClaimed = (start, end) => {
            for (let k = start; k < end; k++) {
                if (claimedCompact[k])
                    return true;
            }
            return false;
        };
        const markHiddenSpan = (rawSpan, countTowardPill) => {
            const compactTarget = rawSpan.replace(/[\s`]+/g, '');
            if (!compactTarget)
                return false;
            let searchFrom = 0;
            while (searchFrom <= compactText.length - compactTarget.length) {
                const pos = compactText.indexOf(compactTarget, searchFrom);
                if (pos < 0)
                    return false;
                const end = pos + compactTarget.length;
                if (isRangeClaimed(pos, end)) {
                    searchFrom = pos + 1;
                    continue;
                }
                // Boundary safety: never start or end a fold/strip match inside inline <code> or <pre> code blocks
                if (compactMap[pos].isCodeContent || compactMap[end - 1].isCodeContent) {
                    searchFrom = pos + 1;
                    continue;
                }
                for (let k = pos; k < end; k++)
                    claimedCompact[k] = 1;
                const startLoc = compactMap[pos];
                const endLoc = compactMap[end - 1];
                if (startLoc.entryIdx === endLoc.entryIdx) {
                    let sliceStart = startLoc.offset;
                    let sliceEnd = endLoc.offset + 1;
                    if (!countTowardPill) {
                        const origText = entries[startLoc.entryIdx].original;
                        if (sliceStart === 0) {
                            if (origText.startsWith('\r\n', sliceEnd))
                                sliceEnd += 2;
                            else if (origText.charAt(sliceEnd) === '\n')
                                sliceEnd += 1;
                        }
                        else if (origText.slice(sliceEnd).trim().length === 0) {
                            if (sliceStart >= 2 && origText.slice(sliceStart - 2, sliceStart) === '\r\n')
                                sliceStart -= 2;
                            else if (sliceStart >= 1 && origText.charAt(sliceStart - 1) === '\n')
                                sliceStart -= 1;
                        }
                    }
                    entries[startLoc.entryIdx].hideRanges.push([sliceStart, sliceEnd]);
                }
                else {
                    const first = entries[startLoc.entryIdx];
                    first.hideRanges.push([startLoc.offset, first.original.length]);
                    for (let ei = startLoc.entryIdx + 1; ei < endLoc.entryIdx; ei++) {
                        const mid = entries[ei];
                        if (mid.original.length > 0)
                            mid.hideRanges.push([0, mid.original.length]);
                    }
                    const last = entries[endLoc.entryIdx];
                    last.hideRanges.push([0, endLoc.offset + 1]);
                }
                if (countTowardPill) {
                    hiddenSpanEntryRanges.push([startLoc.entryIdx, endLoc.entryIdx]);
                    foldedBlockUnits++;
                }
                return true;
            }
            return false;
        };
        // Match longest semantic/regex fold targets first so inner tokens never pre-claim outer spans
        const sortedTargets = [...foldTargets].sort((a, b) => b.length - a.length);
        for (const target of sortedTargets) {
            markHiddenSpan(target, true);
        }
        for (const tok of stripTokens) {
            markHiddenSpan(tok, false);
        }
        // Bottom-up element folding: fold any block element whose non-whitespace content is 100% hidden
        const evaluateBlockFold = (el) => {
            if (matchesSelector(el, '[data-code-block-banner]')) {
                return { hasNonEmpty: false, allHidden: true, hasProtected: false };
            }
            if (shouldSkipFoldSubtree(el)) {
                return { hasNonEmpty: true, allHidden: false, hasProtected: true };
            }
            const tag = el.tagName.toUpperCase();
            if (PROTECTED_MEDIA_TAGS.has(tag)) {
                return { hasNonEmpty: true, allHidden: false, hasProtected: true };
            }
            let hasNonEmpty = false;
            let allHidden = true;
            let hasProtected = false;
            for (let i = 0; i < el.childNodes.length; i++) {
                const ch = el.childNodes[i];
                if (ch.nodeType === TEXT_NODE) {
                    const rec = entryByNode.get(ch);
                    if (!rec || rec.original.trim().length === 0)
                        continue;
                    hasNonEmpty = true;
                    if (!isAllNonWhitespaceHidden(rec.original, rec.hideRanges)) {
                        allHidden = false;
                    }
                }
                else if (ch.nodeType === ELEMENT_NODE) {
                    const sub = evaluateBlockFold(ch);
                    if (sub.hasProtected)
                        hasProtected = true;
                    if (sub.hasNonEmpty) {
                        hasNonEmpty = true;
                        if (!sub.allHidden)
                            allHidden = false;
                    }
                }
            }
            if (BLOCK_FOLD_TAGS.has(tag) && hasNonEmpty && allHidden && !hasProtected) {
                foldElement(el);
            }
            return { hasNonEmpty, allHidden, hasProtected };
        };
        for (let i = 0; i < root.children.length; i++) {
            const child = root.children[i];
            if (child)
                evaluateBlockFold(child);
        }
        // Fold orphan <hr> elements lying strictly inside a folded multi-entry span
        for (const hr of hrMarkers) {
            if (hr.el.dataset.tv3Folded === '1')
                continue;
            const insideFoldedSpan = hiddenSpanEntryRanges.some(([sIdx, eIdx]) => sIdx <= hr.prevEntryIdx && hr.prevEntryIdx + 1 <= eIdx);
            if (insideFoldedSpan) {
                foldElement(hr.el);
            }
        }
        // For Text nodes NOT inside an already-folded element, apply slice removal non-destructively
        for (const entry of entries) {
            if (entry.hideRanges.length === 0)
                continue;
            let insideFolded = false;
            let anc = entry.node.parentElement;
            while (anc && anc !== root) {
                if (anc.dataset?.tv3Folded === '1' || anc.getAttribute?.('data-tv3-folded') === '1') {
                    insideFolded = true;
                    break;
                }
                anc = anc.parentElement;
            }
            if (insideFolded)
                continue;
            const nextVal = applyHideRanges(entry.original, entry.hideRanges);
            if (nextVal !== entry.original) {
                const sliceEdit = {
                    node: entry.node,
                    original: entry.original,
                    hiddenVal: nextVal,
                    appliedVal: nextVal,
                };
                textSliceEdits.push(sliceEdit);
                const tracked = { original: entry.original, applied: nextVal };
                appliedRecords.set(entry.node, tracked);
                trackedTextOriginals.set(entry.node, tracked);
                entry.node.nodeValue = nextVal;
            }
        }
    }
    // 3. Safe pure-text regex pass on remaining visible Text nodes
    if (textRules.length > 0) {
        const sliceEditByNode = new Map();
        for (const se of textSliceEdits)
            sliceEditByNode.set(se.node, se);
        const walkText = (node) => {
            if (node.nodeType === TEXT_NODE) {
                const textNode = node;
                const sliceEdit = sliceEditByNode.get(textNode);
                const current = textNode.nodeValue ?? '';
                const prevTracked = trackedTextOriginals.get(textNode);
                const original = originals.get(textNode) ??
                    (prevTracked && prevTracked.applied === current ? prevTracked.original : current);
                const sourceForRules = sliceEdit ? sliceEdit.hiddenVal : original;
                if (!sourceForRules)
                    return;
                if (!originals.has(textNode))
                    originals.set(textNode, original);
                const res = applyRegexRules(sourceForRules, textRules, {
                    placement: 2,
                    mode: 'display',
                    macros,
                });
                if (res.appliedCount > 0 && res.text !== sourceForRules) {
                    if (sliceEdit)
                        sliceEdit.appliedVal = res.text;
                    const rec = { original, applied: res.text };
                    appliedRecords.set(textNode, rec);
                    trackedTextOriginals.set(textNode, rec);
                    textNode.nodeValue = res.text;
                }
                return;
            }
            if (node.nodeType !== ELEMENT_NODE)
                return;
            const el = node;
            if (shouldSkipTextSubtree(el))
                return;
            for (let i = 0; i < el.childNodes.length; i++) {
                walkText(el.childNodes[i]);
            }
        };
        for (let i = 0; i < root.childNodes.length; i++) {
            walkText(root.childNodes[i]);
        }
    }
    const setShowRaw = (show) => {
        for (const se of textSliceEdits) {
            se.node.nodeValue = show ? se.original : se.appliedVal;
        }
    };
    let disposed = false;
    const dispose = () => {
        if (disposed)
            return;
        disposed = true;
        for (const [textNode, rec] of appliedRecords.entries()) {
            if (textNode.nodeValue === rec.applied ||
                textSliceEdits.some((se) => se.node === textNode && textNode.nodeValue === se.original)) {
                textNode.nodeValue = rec.original;
            }
            if (trackedTextOriginals.get(textNode) === rec) {
                trackedTextOriginals.delete(textNode);
            }
        }
        appliedRecords.clear();
        originals.clear();
        textSliceEdits.length = 0;
        for (const block of foldedBlocks) {
            delete block.dataset.tv3Folded;
        }
        foldedBlocks.length = 0;
        delete root.dataset.tv3ShowRaw;
    };
    return { foldedCount: foldedBlockUnits, setShowRaw, dispose };
}
function renderFoldTogglePill(container, root, foldedCount, onToggleRaw) {
    if (foldedCount <= 0)
        return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tv3-fold-pill';
    const syncLabel = () => {
        const shown = root.dataset.tv3ShowRaw === '1';
        btn.setAttribute('aria-expanded', shown ? 'true' : 'false');
        btn.textContent = shown
            ? `已展开 ${foldedCount} 处原始指令块 · 隐藏原文`
            : `已折叠 ${foldedCount} 处原始指令块 · 显示原文`;
    };
    syncLabel();
    btn.addEventListener('click', () => {
        const nextShow = root.dataset.tv3ShowRaw !== '1';
        if (nextShow) {
            root.dataset.tv3ShowRaw = '1';
        }
        else {
            delete root.dataset.tv3ShowRaw;
        }
        onToggleRaw?.(nextShow);
        syncLabel();
    });
    container.appendChild(btn);
}

/**
 * Unified Per-Message Display Pipeline (thin orchestrator).
 *
 * Guarantees:
 *  - NEVER touches `[data-variant="think"]` or `[data-chat-group-part="reasoning"]` blocks.
 *  - Skips while streaming (boolean `[data-streaming]` unless `"false"`, or ancestor `/_running\b/` class)
 *    or when output ends mid-tag / mid-fence.
 *  - Idempotent via FNV-1a signature (`data-tv3-sig`) computed over original unmodified text.
 *  - Silently extracts MVU/ERA/JSONPatch variable directives once per message signature.
 *  - Safe non-destructive pure-text display regex pass on Text nodes (zero raw HTML injection).
 *  - Non-destructive multi-node span & block folding via `data-tv3-folded="1"` + tracked Text node slices.
 *  - Routes ST regex HTML artifacts & built-in semantic tags (`<think_nya>`, `<game>`, `<options>`,
 *    `<summary>`, `<recap>`, `<theater>`, `<comment>`) safely into top/bottom native cards & sandbox HUDs.
 */
const VAR_DIRECTIVE_RE = /<(?:VariableInsert|VariableEdit|VariableDelete|initvar|JSONPatch|UpdateVariable(?:variable)?)\b|_\.(?:set|add)\s*\(/i;
const extractedVarSigs = new Set();
const elementDisposers = new WeakMap();
const decoratedElements = new Set();
function disposeMessageDecoration(el) {
    const prev = elementDisposers.get(el);
    if (prev) {
        elementDisposers.delete(el);
        prev();
    }
    decoratedElements.delete(el);
    delete el.dataset.tv3ShowRaw;
    delete el.dataset.tv3Sig;
}
function disposeAllMessageDecorations() {
    for (const el of Array.from(decoratedElements)) {
        disposeMessageDecoration(el);
    }
    decoratedElements.clear();
}
function pruneDisconnectedDecorations() {
    for (const el of Array.from(decoratedElements)) {
        if (!el.isConnected) {
            disposeMessageDecoration(el);
        }
    }
}
function isSpanClaimedByMatches(rawSpan, claimedNorms) {
    if (claimedNorms.length === 0)
        return false;
    const norm = rawSpan.replace(/\s+/g, '');
    if (!norm)
        return false;
    for (const c of claimedNorms) {
        if (c === norm || c.includes(norm) || norm.includes(c))
            return true;
    }
    return false;
}
function hasNonMetaVariables(state) {
    if (!state)
        return false;
    return Object.keys(state).some((k) => !k.startsWith('$') && !k.startsWith('_'));
}
/**
 * Decorate a single assistant message element deterministically and idempotently.
 */
function decorateMessageElement(el, detail, depth = 0) {
    if (!detail.binding.enabled)
        return;
    // Hard invariant: NEVER touch reasoning / thinking or non-reply blocks
    if (matchesSelector(el, NON_REPLY_SELECTOR) || closestSelector(el, NON_REPLY_SELECTOR))
        return;
    const rawText = extractCleanMessageText(el);
    if (!rawText || rawText.length < 4)
        return;
    if (isStreamingOrIncomplete(el, rawText))
        return;
    const config = tavernStore.getSnapshot().bootstrap?.config;
    const enableSandbox = config ? config.enableCardHtmlSandbox : true;
    const enableFallback = config ? config.enableStatusFallback : true;
    const enableRegex = config ? config.enableDisplayRegex : true;
    const enableComfyBtn = Boolean(config?.comfyui?.enabled && config.comfyui.showMessageButton !== false);
    const hasDepthRules = enableRegex &&
        detail.activeRegexRules.some((r) => !r.disabled && (typeof r.minDepth === 'number' || typeof r.maxDepth === 'number'));
    const depthKey = hasDepthRules ? String(depth) : depth === 0 ? 'latest' : 'hist';
    const rulesSig = enableRegex
        ? fnv1a(detail.activeRegexRules
            .filter((r) => !r.disabled)
            .map((r) => `${r.id}:${r.findRegex}:${r.replaceString}:${(r.placement || []).join(',')}:${r.markdownOnly ? 1 : 0}:${r.promptOnly ? 1 : 0}:${r.minDepth ?? ''}:${r.maxDepth ?? ''}`)
            .join('|'))
        : 'off';
    const msgHash = fnv1a(rawText);
    const sig = [
        detail.sessionId,
        detail.card?.id ?? 'none',
        String(detail.variables?.revision ?? 0),
        enableSandbox ? '1' : '0',
        enableFallback ? '1' : '0',
        enableRegex ? '1' : '0',
        enableComfyBtn ? '1' : '0',
        clientExtensionRuntime.getExtensionSignaturePart(),
        depthKey,
        rulesSig,
        String(rawText.length),
        msgHash,
    ].join(':');
    if (el.dataset.tv3Sig === sig)
        return;
    disposeMessageDecoration(el);
    el.dataset.tv3Sig = sig;
    // 1. Silent one-shot variable extraction when message carries MVU/ERA/JSONPatch directives
    const hasVarDirectives = VAR_DIRECTIVE_RE.test(rawText);
    if (hasVarDirectives) {
        const varSig = `${detail.sessionId}:${fnv1a(rawText)}`;
        if (!extractedVarSigs.has(varSig)) {
            if (extractedVarSigs.size > 400)
                extractedVarSigs.clear();
            extractedVarSigs.add(varSig);
            void api
                .editSessionVariables(detail.sessionId, {
                mode: 'extract',
                messageText: rawText,
                source: 'message',
            })
                .then((res) => {
                void tavernStore.loadSession(detail.sessionId, true);
                pushVarsToSessionHuds(detail.sessionId, res.variables.state);
            })
                .catch(() => {
                // Non-fatal
            });
        }
    }
    const topSlot = document.createElement('div');
    topSlot.dataset.tv3Trailer = '1';
    topSlot.dataset.tv3Slot = 'top';
    topSlot.className = 'tv3-slot-top';
    const bottomSlot = document.createElement('div');
    bottomSlot.dataset.tv3Trailer = '1';
    bottomSlot.dataset.tv3Slot = 'bottom';
    bottomSlot.className = 'tv3-slot-bottom';
    const disposers = [];
    const charName = detail.card?.name || '角色';
    const userName = detail.persona?.name || '用户';
    const macros = {
        char: charName,
        user: userName,
        persona: detail.persona?.description || '',
    };
    // 2. Unified ST regex pass (display mode, placement 2, depth-aware)
    // Keep `minDepth` strictly respected, but relax `maxDepth: 0` on non-status-bar media & story-wrapper
    // display rules so Turn 1's videos/CG/story beautifier do NOT vanish the instant Turn 2 arrives.
    const displayRules = detail.activeRegexRules.map((r) => {
        if (r.disabled || r.promptOnly || r.maxDepth !== 0)
            return r;
        const sigText = `${r.name || ''}\n${r.findRegex || ''}`;
        if (/StatusPlaceHolderImpl|状态栏/i.test(sigText))
            return r;
        const dialect = detectHtmlDialect(r.replaceString || '');
        if (dialect === 'media') {
            return { ...r, maxDepth: undefined };
        }
        if (/<(?:content|TXT|正文|response|gametext|geme|maincontent|now_plot)\b/i.test(r.findRegex || '') ||
            /正文美化|阅读器/.test(r.name || '')) {
            return { ...r, maxDepth: 10 };
        }
        return r;
    });
    const applied = enableRegex && displayRules.length > 0
        ? applyRegexRules(rawText, displayRules, {
            placement: 2,
            mode: 'display',
            depth,
            macros,
        })
        : { renderedArtifacts: [], hiddenMatches: [] };
    const claimedArtifactNorms = [];
    let renderedAnyHud = false;
    let renderedStatusHud = false;
    const renderArtifact = (art) => {
        const targetSlot = art.position === 'top' ? topSlot : bottomSlot;
        if ((art.dialect === 'document' || art.dialect === 'fragment') && enableSandbox) {
            // 状态栏类内嵌 HUD 默认收起（带记忆），避免挡住正文和其他插件；
            // 替换正文的阅读器/主页类卡片（如“正文美化”“主页”）默认展开，避免正文被折叠后一片空白。
            const isStoryWrapper = /<(?:content|TXT|正文|response|gametext|geme|maincontent|now_plot)\b/i.test(art.matchedText) ||
                /正文美化|主页|开场/.test(art.ruleName || '');
            const disposeHud = mountHudInline(targetSlot, art.html, {
                title: `${charName} · ${art.ruleName || '界面'}`,
                sessionId: detail.sessionId,
                charName,
                userName,
                initialVars: detail.variables?.state ?? null,
                messageText: rawText,
                collapsible: true,
                defaultOpen: isStoryWrapper,
                allowAutoplay: depth === 0,
            });
            disposers.push(disposeHud);
            renderedAnyHud = true;
            if (/StatusPlaceHolderImpl/i.test(art.matchedText) || /状态栏/i.test(art.ruleName)) {
                renderedStatusHud = true;
            }
            return true;
        }
        if (art.dialect === 'media') {
            return renderSafeMedia(targetSlot, art.html);
        }
        if (art.dialect === 'details') {
            return renderSafeDetails(targetSlot, art.html);
        }
        return false;
    };
    for (const art of applied.renderedArtifacts) {
        if (renderArtifact(art)) {
            claimedArtifactNorms.push(art.matchedText.replace(/\s+/g, ''));
        }
    }
    // Also detect direct fenced ```html / ```<!doctype document emitted in message or DOM code block
    if (!renderedAnyHud && enableSandbox) {
        const directDoc = extractHtmlDocument(rawText) ?? extractHtmlFromCodeBlocks(el);
        if (directDoc) {
            const dialect = detectHtmlDialect(directDoc);
            if (dialect === 'document' || dialect === 'fragment') {
                const disposeHud = mountHudInline(bottomSlot, directDoc, {
                    title: `${charName} · 状态栏`,
                    sessionId: detail.sessionId,
                    charName,
                    userName,
                    initialVars: detail.variables?.state ?? null,
                    messageText: rawText,
                    collapsible: true,
                    defaultOpen: false,
                    allowAutoplay: depth === 0,
                });
                disposers.push(disposeHud);
                renderedAnyHud = true;
                renderedStatusHud = true;
            }
            else if (dialect === 'media') {
                renderedAnyHud = renderSafeMedia(bottomSlot, directDoc);
            }
            else if (dialect === 'details') {
                renderedAnyHud = renderSafeDetails(bottomSlot, directDoc);
            }
        }
    }
    // 3. Built-in semantic tag beautification (CoT, recap/theater/summary/details, comments)
    const semantic = extractSemanticTags(rawText);
    for (const cot of semantic.cotBlocks) {
        if (!isSpanClaimedByMatches(cot.rawMatch, claimedArtifactNorms)) {
            renderNativeCotCard(topSlot, cot.title, cot.body);
        }
    }
    for (const det of semantic.detailsBlocks) {
        if (!isSpanClaimedByMatches(det.rawMatch, claimedArtifactNorms)) {
            renderNativeDetailsCard(bottomSlot, det.title, det.body);
        }
    }
    for (const cmt of semantic.commentBlocks) {
        if (!isSpanClaimedByMatches(cmt.rawMatch, claimedArtifactNorms)) {
            renderNativeCommentCard(bottomSlot, cmt.title, cmt.body);
        }
    }
    // 4. Interactive <options> / <choices> / <choice> / <SUOT>
    const options = extractInteractiveOptions(rawText);
    const optionsClaimedByHtml = claimedArtifactNorms.some((norm) => /<(?:options|choices|choice|branches|SUOT|行动选项|剧情选项|选项)(?=[\s/>])/i.test(norm));
    const renderedOptions = options.length > 0 && !optionsClaimedByHtml;
    if (renderedOptions) {
        renderInteractiveOptions(bottomSlot, options, detail.sessionId);
    }
    // 5. Latest-turn auto StatusBar HUD when card provides <StatusPlaceHolderImpl/> script & live variables exist
    if (depth === 0 &&
        enableSandbox &&
        !renderedStatusHud &&
        !/StatusPlaceHolderImpl/i.test(rawText) &&
        hasNonMetaVariables(detail.variables?.state)) {
        const statusRules = detail.activeRegexRules.filter((r) => !r.disabled &&
            !r.promptOnly &&
            /StatusPlaceHolderImpl/i.test(r.findRegex) &&
            detectHtmlDialect(r.replaceString) !== 'text');
        if (statusRules.length > 0) {
            const synth = applyRegexRules('<StatusPlaceHolderImpl/>', statusRules, {
                placement: 2,
                mode: 'display',
                depth: 0,
                macros,
            });
            for (const art of synth.renderedArtifacts) {
                if (art.dialect === 'document' || art.dialect === 'fragment') {
                    const disposeHud = mountHudInline(bottomSlot, art.html, {
                        title: `${charName} · ${art.ruleName || '状态栏'}`,
                        sessionId: detail.sessionId,
                        charName,
                        userName,
                        initialVars: detail.variables?.state ?? null,
                        messageText: rawText,
                        collapsible: true,
                        defaultOpen: false,
                    });
                    disposers.push(disposeHud);
                    renderedAnyHud = true;
                    renderedStatusHud = true;
                }
            }
        }
    }
    // 6. Native fallback status card (when card has no HTML status skin)
    let renderedFallback = false;
    if (!renderedStatusHud && enableFallback) {
        const hasStatusHint = /<(?:Status_block|状况|状态栏|角色状态|当前状态|角色状态面板|状态面板|StatusBar|status)(?=[\s/>])/i.test(rawText) ||
            /[⏰🕒📍🗺️👤❤️💖💰🎒⚡🔥🌤️📅]\s*[^:：\n]{1,20}[:：]/.test(rawText) ||
            /(?:【|\[)(?:角色状态|状态栏|当前状态)(?:】|\])/.test(rawText) ||
            hasVarDirectives;
        if (hasStatusHint) {
            const fallback = parseStatusFallback(rawText, detail.variables?.state ?? null);
            if (fallback && fallback.fields.length > 0) {
                renderFallbackStatusCard(bottomSlot, fallback);
                renderedFallback = true;
            }
        }
    }
    // 7. Non-destructive multi-node DOM span folding + plain-text regex pass
    const foldTargets = [
        ...applied.renderedArtifacts.map((a) => a.matchedText),
        ...applied.hiddenMatches.map((m) => m.matchedText),
        ...semantic.cotBlocks.map((b) => b.rawMatch),
        ...semantic.detailsBlocks.map((b) => b.rawMatch),
        ...semantic.commentBlocks.map((b) => b.rawMatch),
        ...semantic.silentDirectiveBlocks,
    ];
    const stripTagTokens = [...semantic.wrapperTags];
    const hasSemanticBlocks = foldTargets.length > 0 ||
        stripTagTokens.length > 0 ||
        hasVarDirectives ||
        renderedAnyHud ||
        renderedOptions ||
        renderedFallback;
    const textPass = runTextDisplayPass(el, enableRegex ? detail.activeRegexRules : [], macros, hasSemanticBlocks, { foldTargets, stripTagTokens });
    disposers.push(textPass.dispose);
    if (textPass.foldedCount > 0) {
        renderFoldTogglePill(bottomSlot, el, textPass.foldedCount, textPass.setShowRaw);
    }
    // 8. Optional local ComfyUI 1-click illustration trailer (strictly opt-in & Tavern-only)
    if (enableComfyBtn) {
        const disposeIllus = mountIllustrationTrailer(bottomSlot, {
            sessionId: detail.sessionId,
            messageText: rawText,
            messageSig: `${detail.sessionId}:${msgHash}`,
        });
        disposers.push(disposeIllus);
    }
    // 9. Client Extension message actions, DOM decorators & MESSAGE_RENDERED event
    const disposeExtHooks = runExtensionMessageHooks(el, bottomSlot, {
        sessionId: detail.sessionId,
        messageText: rawText,
        messageSig: `${detail.sessionId}:${msgHash}`,
        element: el,
        detail,
    });
    disposers.push(disposeExtHooks);
    const hasTop = topSlot.childElementCount > 0;
    const hasBottom = bottomSlot.childElementCount > 0;
    if (hasTop) {
        el.insertBefore(topSlot, el.firstChild);
    }
    if (hasBottom) {
        el.appendChild(bottomSlot);
    }
    decoratedElements.add(el);
    elementDisposers.set(el, () => {
        for (const fn of disposers)
            fn();
        if (hasTop)
            topSlot.remove();
        if (hasBottom)
            bottomSlot.remove();
    });
}

/**
 * Single rAF-coalesced MutationObserver for Tavern message decoration.
 *
 * Strictly inert when the active session has `binding.enabled === false`.
 * Uses verified DSH 0.2.2-rc.5 chat DOM selectors first, with legacy fallbacks,
 * and strictly excludes reasoning/thinking, turn-process, user, steering, hidden,
 * and Tavern UI containers. Disposes cleanly inside `ctx.effect`.
 */
const ASSISTANT_SELECTORS = [
    // Verified DSH 0.2.2-rc.5 assistant response selectors (first priority)
    '[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"]',
    '[data-chat-group-part="response"]',
    '[data-chat-flow-kind="assistant-step"]:not([data-chat-group-part="reasoning"])',
    // Legacy fallback selectors
    '[data-role="assistant"] .markdown-body',
    '[data-role="assistant"] [data-markdown]',
    '[data-message-role="assistant"]',
    '[data-variant="assistant"]',
].join(', ');
const EXCLUDED_ANCESTOR_SELECTORS = [
    '[data-chat-group-part="reasoning"]',
    '[data-variant="think"]',
    '[data-chat-flow-kind="turn-process"]',
    '[data-chat-flow-kind="user"]',
    '[data-chat-steering-batch]',
    '[hidden]',
    '[data-role="user"]',
    '[data-message-role="user"]',
    '[data-variant="user"]',
    '[contenteditable="true"]',
    '.tv3-workspace',
    '.tv3-sidebar',
    '.tv3-modal',
    '.tv3-hud-host',
    '.tv3-hud-float',
    '[data-tv3-trailer="1"]',
].join(', ');
const OWN_MUTATION_CONTAINERS = [
    '[data-tv3-trailer="1"]',
    '.tv3-workspace',
    '.tv3-sidebar',
    '.tv3-modal',
    '.tv3-modal-backdrop',
    '.tv3-toast-host',
    '.tv3-hud-host',
    '.tv3-hud-float',
].join(', ');
function isOnlyOwnTrailerNodes(nodes) {
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (!(n instanceof HTMLElement) || n.dataset.tv3Trailer !== '1') {
            return false;
        }
    }
    return true;
}
function collectMessageTargets(root = typeof document !== 'undefined' ? document : null) {
    if (!root || typeof root.querySelectorAll !== 'function')
        return [];
    const candidates = Array.from(root.querySelectorAll(ASSISTANT_SELECTORS));
    const seen = new Set();
    const out = [];
    for (const el of candidates) {
        if (seen.has(el))
            continue;
        if (el.closest(EXCLUDED_ANCESTOR_SELECTORS))
            continue;
        // If an outer assistant-step wraps a dedicated response part, prefer the inner response part
        if (!el.matches('[data-chat-group-part="response"]') &&
            el.querySelector('[data-chat-group-part="response"]')) {
            continue;
        }
        // Skip nested containers if an ancestor is already selected
        let nested = false;
        for (const prev of out) {
            if (prev.contains(el)) {
                nested = true;
                break;
            }
        }
        if (nested)
            continue;
        seen.add(el);
        out.push(el);
    }
    return out;
}
/**
 * Start the single unified DOM observer. Returns a disposer for `ctx.effect`.
 */
function startTavernObserver() {
    if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') {
        return () => { };
    }
    let rafId = 0;
    let disposed = false;
    let lastSessionKey = '';
    const sweep = () => {
        rafId = 0;
        if (disposed)
            return;
        const detail = tavernStore.getActiveSessionDetail();
        if (!detail || !detail.binding.enabled) {
            if (lastSessionKey) {
                lastSessionKey = '';
                disposeAllMessageDecorations();
            }
            stChatDomBridge.clear();
            return;
        }
        const snap = tavernStore.getSnapshot();
        if (!snap.bootstrap && !snap.loading) {
            void tavernStore.loadBootstrap();
        }
        pruneDisconnectedDecorations();
        const targets = collectMessageTargets(document);
        for (let i = 0; i < targets.length; i++) {
            const depth = (targets.length - 1 - i) * 2;
            decorateMessageElement(targets[i], detail, depth);
        }
        if (stCompatRuntime.hasActiveCompat()) {
            stChatDomBridge.sync(targets, detail, (ev, payload) => clientExtensionRuntime.publicApi.eventSource.emit(ev, payload));
        }
        else {
            stChatDomBridge.clear();
        }
    };
    const scheduleSweep = () => {
        if (disposed || rafId)
            return;
        const detail = tavernStore.getActiveSessionDetail();
        if (!detail || !detail.binding.enabled)
            return;
        rafId = window.requestAnimationFrame(sweep);
    };
    const syncWithStore = () => {
        if (disposed)
            return;
        const detail = tavernStore.getActiveSessionDetail();
        if (!detail || !detail.binding.enabled) {
            if (lastSessionKey) {
                lastSessionKey = '';
                disposeAllMessageDecorations();
            }
            stChatDomBridge.clear();
            return;
        }
        const snap = tavernStore.getSnapshot();
        if (!snap.bootstrap && !snap.loading) {
            void tavernStore.loadBootstrap();
        }
        const nextKey = `${detail.sessionId}:${detail.card?.id ?? ''}`;
        if (lastSessionKey && lastSessionKey !== nextKey) {
            disposeAllMessageDecorations();
        }
        lastSessionKey = nextKey;
        scheduleSweep();
    };
    const observer = new MutationObserver((mutations) => {
        if (disposed)
            return;
        const detail = tavernStore.getActiveSessionDetail();
        if (!detail || !detail.binding.enabled)
            return;
        // Ignore mutations coming exclusively from our own UI & trailers
        let relevant = false;
        for (const m of mutations) {
            const target = m.target instanceof HTMLElement ? m.target : m.target.parentElement;
            if (target && target.closest(OWN_MUTATION_CONTAINERS)) {
                continue;
            }
            if (m.type === 'childList' &&
                (m.addedNodes.length > 0 || m.removedNodes.length > 0) &&
                isOnlyOwnTrailerNodes(m.addedNodes) &&
                isOnlyOwnTrailerNodes(m.removedNodes)) {
                continue;
            }
            relevant = true;
            break;
        }
        if (relevant)
            scheduleSweep();
    });
    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-streaming', 'class', 'hidden', 'data-turn-process-hidden'],
    });
    const unsubStore = tavernStore.subscribe(() => {
        syncWithStore();
    });
    const unsubStCompat = stCompatRuntime.subscribe(() => {
        scheduleSweep();
    });
    // Initial pass if already on an enabled session
    syncWithStore();
    const onVisibilityChange = () => {
        if (!disposed && !document.hidden) {
            scheduleSweep();
        }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    // Heartbeat: on web reload the message DOM may render AFTER the initial sweep
    // and no further mutations arrive, leaving messages undecorated. Skip when
    // hidden/backgrounded to avoid wasting CPU/battery.
    const heartbeat = window.setInterval(() => {
        if (!disposed && !document.hidden)
            scheduleSweep();
    }, 4000);
    return () => {
        disposed = true;
        window.clearInterval(heartbeat);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
        }
        observer.disconnect();
        unsubStore();
        unsubStCompat();
        stChatDomBridge.clear();
        disposeAllMessageDecorations();
        disposeAllHuds();
    };
}

const EDIT_PRESETS = [
    {
        label: '修左/右脚解剖',
        prompt: '保持人物面部、发型、姿势、服装、光影和背景完全不变，只修正她的脚部，改为解剖结构自然正确的左脚与右脚，大脚趾在内侧，五趾数量和透视自然准确',
    },
    {
        label: '修正手指细节',
        prompt: '保持人物面部、服装、构图和背景完全不变，只修正手部与手指，改为自然准确的五指解剖结构，消除多余或畸形手指',
    },
    {
        label: '微调神态表情',
        prompt: '保持人物服装、姿势、发型和背景完全不变，将她的表情改为温柔含蓄的浅笑，眼神柔和自然',
    },
    {
        label: '修改服饰/配饰',
        prompt: '保持人物面部、发型、姿势和背景完全不变，将她身上的主要配饰改为精致的红宝石与鎏金材质',
    },
];
const VIDEO_MOTION_PRESETS = [
    {
        label: '眨眼呼吸+发丝飘动',
        prompt: '人物微微眨眼、自然轻缓呼吸，长发与衣袂随微风轻轻晃动，周围暖色光影柔和摇曳，电影级平滑镜头运动',
    },
    {
        label: '微笑+缓慢推镜',
        prompt: '人物露出一抹温柔浅笑，目光自然看向镜头，镜头缓慢平稳向前推进，光影质感细腻流畅',
    },
    {
        label: '回眸转身+氛围光',
        prompt: '人物优雅地轻轻侧身回眸，披风与发丝随之飘动，背景灯火与尘埃粒子轻柔浮动',
    },
];
const VIDEO_QUALITY_PRESETS = [
    { label: '512×512 · 33帧 (极速)', width: 512, height: 512, frames: 33, steps: 12 },
    { label: '512×512 · 49帧 (推荐)', width: 512, height: 512, frames: 49, steps: 16 },
    { label: '640×640 · 49帧 (清晰)', width: 640, height: 640, frames: 49, steps: 16 },
];
function isVideoGalleryItem(item) {
    return item.mediaKind === 'video' || /\.(?:mp4|webm)$/i.test(item.fileName);
}
function GalleryMediaPreviewModal({ sessionId, item, initialPanel = 'none', comfy, busy, onClose, onSelectItem, onDelete, onReroll, }) {
    const [panelMode, setPanelMode] = react.useState(initialPanel);
    const [editPrompt, setEditPrompt] = react.useState('');
    const [editRes, setEditRes] = react.useState(comfy?.editResolution ?? 768);
    const [editing, setEditing] = react.useState(false);
    const [videoPrompt, setVideoPrompt] = react.useState(VIDEO_MOTION_PRESETS[0].prompt);
    const [videoPresetIdx, setVideoPresetIdx] = react.useState(0);
    const [renderingVideo, setRenderingVideo] = react.useState(false);
    react.useEffect(() => {
        setPanelMode(initialPanel);
        setEditRes(comfy?.editResolution ?? 768);
    }, [item?.id, initialPanel, comfy?.editResolution]);
    const isVideo = item ? isVideoGalleryItem(item) : false;
    const anyWorking = Boolean(busy || editing || renderingVideo);
    const handleRunEdit = async () => {
        if (!item || isVideo)
            return;
        if (!editPrompt.trim()) {
            tavernStore.toast('请输入局部修改指令（也可点上方快捷预设）', 'err');
            return;
        }
        setEditing(true);
        try {
            const res = await api.editComfyUiImage({
                sessionId,
                sourceImageId: item.id,
                prompt: editPrompt.trim(),
                resolution: editRes,
            });
            tavernStore.prependGalleryImage(sessionId, res.image);
            onSelectItem(res.image);
            setPanelMode('none');
            tavernStore.toast(`局部修图完成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '局部修图失败', 'err');
        }
        finally {
            setEditing(false);
        }
    };
    const handleRunI2v = async () => {
        if (!item || isVideo)
            return;
        const preset = VIDEO_QUALITY_PRESETS[videoPresetIdx] ?? VIDEO_QUALITY_PRESETS[0];
        setRenderingVideo(true);
        try {
            const res = await api.generateComfyUiVideo({
                sessionId,
                sourceImageId: item.id,
                prompt: videoPrompt.trim() || VIDEO_MOTION_PRESETS[0].prompt,
                width: preset.width,
                height: preset.height,
                frames: preset.frames,
                steps: preset.steps,
                fps: comfy?.videoFps ?? 24,
            });
            tavernStore.prependGalleryImage(sessionId, res.video);
            onSelectItem(res.video);
            setPanelMode('none');
            tavernStore.toast(`动态视频已生成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '图生视频失败', 'err');
        }
        finally {
            setRenderingVideo(false);
        }
    };
    return (jsxRuntime.jsx(Modal, { open: Boolean(item), title: isVideo ? '动态视频预览' : '插图详情预览', subtitle: item
            ? `${item.width}×${item.height}${item.durationSec ? ` · ${item.durationSec.toFixed(1)}s` : ''} · Seed ${item.seed}`
            : undefined, size: "lg", onClose: onClose, footer: item && (jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { width: '100%', flexWrap: 'wrap', gap: 6 }, children: [jsxRuntime.jsxs(Button, { variant: "danger", size: "sm", disabled: anyWorking, onClick: () => void onDelete(item), children: [jsxRuntime.jsx(IconTrash, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5220\u9664" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [!isVideo && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx(Button, { variant: panelMode === 'edit' ? 'primary' : 'secondary', size: "sm", disabled: anyWorking, onClick: () => setPanelMode((m) => (m === 'edit' ? 'none' : 'edit')), children: jsxRuntime.jsx("span", { children: "\u5C40\u90E8\u4FEE\u56FE" }) }), jsxRuntime.jsx(Button, { variant: panelMode === 'video' ? 'primary' : 'secondary', size: "sm", disabled: anyWorking, onClick: () => setPanelMode((m) => (m === 'video' ? 'none' : 'video')), children: jsxRuntime.jsx("span", { children: "\u8F6C\u52A8\u6001\u89C6\u9891" }) }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", loading: busy, disabled: editing || renderingVideo, onClick: () => onReroll(item), children: jsxRuntime.jsx("span", { children: "\u6362\u79CD\u5B50\u91CD\u753B" }) })] })), jsxRuntime.jsx(Button, { variant: "primary", size: "sm", onClick: onClose, children: "\u5173\u95ED" })] })] })), children: item && (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [isVideo ? (jsxRuntime.jsx("video", { src: item.url, controls: true, loop: true, playsInline: true, className: "tv3-comfy-img" }, item.id)) : (jsxRuntime.jsx("img", { src: item.url, alt: "\u63D2\u56FE\u5927\u56FE", className: "tv3-comfy-img" })), jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6 }, children: [jsxRuntime.jsxs(Badge, { tone: "brand", children: [item.width, "\u00D7", item.height] }), isVideo && jsxRuntime.jsx(Badge, { tone: "success", children: "Wan 2.2 \u89C6\u9891" }), item.workflowMode && !isVideo && jsxRuntime.jsx(Badge, { children: item.workflowMode }), item.durationSec && jsxRuntime.jsxs(Badge, { children: [item.durationSec.toFixed(1), "s"] }), jsxRuntime.jsxs(Badge, { children: ["Seed ", item.seed] })] }), panelMode === 'edit' && !isVideo && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("strong", { style: { fontSize: 12.5 }, children: "Qwen-Image 2.1 Turbo \u5C40\u90E8\u4FEE\u56FE\uFF08\u4FEE\u624B\u4FEE\u811A / \u6539\u7EC6\u8282\uFF09" }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 4 }, children: [jsxRuntime.jsx(Button, { size: "sm", variant: editRes === 768 ? 'primary' : 'ghost', onClick: () => setEditRes(768), children: "768 \u6781\u901F" }), jsxRuntime.jsx(Button, { size: "sm", variant: editRes === 1024 ? 'primary' : 'ghost', onClick: () => setEditRes(1024), children: "1024 \u539F\u6E05" })] })] }), jsxRuntime.jsx("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 5 }, children: EDIT_PRESETS.map((p) => (jsxRuntime.jsx(Button, { size: "sm", variant: "secondary", onClick: () => setEditPrompt(p.prompt), children: p.label }, p.label))) }), jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 3, placeholder: "\u7528\u4E2D\u6587\u63CF\u8FF0\u8981\u4FEE\u6539\u7684\u5C40\u90E8\uFF0C\u4F8B\u5982\uFF1A\u4FDD\u6301\u9762\u90E8\u3001\u670D\u88C5\u548C\u80CC\u666F\u5B8C\u5168\u4E0D\u53D8\uFF0C\u53EA\u628A\u753B\u53CD\u7684\u5DE6\u811A\u4FEE\u6B63\u4E3A\u6B63\u786E\u7684\u5DE6\u811A\u2026", value: editPrompt, onChange: (e) => setEditPrompt(e.target.value) }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { justifyContent: 'flex-end', gap: 6 }, children: [jsxRuntime.jsx(Button, { size: "sm", variant: "ghost", disabled: editing, onClick: () => setPanelMode('none'), children: "\u53D6\u6D88" }), jsxRuntime.jsxs(Button, { size: "sm", variant: "primary", loading: editing, onClick: () => void handleRunEdit(), children: [jsxRuntime.jsx(IconPlay, { size: 13 }), jsxRuntime.jsx("span", { children: editing ? '修图中（约 1~2 分钟）…' : '立即局部修图' })] })] })] })), panelMode === 'video' && !isVideo && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 12.5 }, children: "Wan 2.2 TI2V-5B \u56FE\u751F\u89C6\u9891\uFF08\u8BA9\u5F53\u524D\u63D2\u56FE\u52A8\u8D77\u6765\uFF09" }), jsxRuntime.jsx("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 5 }, children: VIDEO_QUALITY_PRESETS.map((p, idx) => (jsxRuntime.jsx(Button, { size: "sm", variant: videoPresetIdx === idx ? 'primary' : 'secondary', onClick: () => setVideoPresetIdx(idx), children: p.label }, p.label))) }), jsxRuntime.jsx("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 5 }, children: VIDEO_MOTION_PRESETS.map((p) => (jsxRuntime.jsx(Button, { size: "sm", variant: "ghost", onClick: () => setVideoPrompt(p.prompt), children: p.label }, p.label))) }), jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 2, placeholder: "\u63CF\u8FF0\u753B\u9762\u4E2D\u7684\u52A8\u6001\u52A8\u4F5C\u3001\u8868\u60C5\u53D8\u5316\u548C\u8FD0\u955C\u2026", value: videoPrompt, onChange: (e) => setVideoPrompt(e.target.value) }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { justifyContent: 'flex-end', gap: 6 }, children: [jsxRuntime.jsx(Button, { size: "sm", variant: "ghost", disabled: renderingVideo, onClick: () => setPanelMode('none'), children: "\u53D6\u6D88" }), jsxRuntime.jsxs(Button, { size: "sm", variant: "primary", loading: renderingVideo, onClick: () => void handleRunI2v(), children: [jsxRuntime.jsx(IconPlay, { size: 13 }), jsxRuntime.jsx("span", { children: renderingVideo ? '视频生成中（约 2~5 分钟）…' : '生成动态视频' })] })] })] })), jsxRuntime.jsx(Field, { label: "\u4F7F\u7528\u63D0\u793A\u8BCD", children: jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { whiteSpace: 'pre-wrap', userSelect: 'text' }, children: item.prompt }) })] })) }));
}

const KIND_BADGE_META = {
    ok: { label: '正常', tone: 'neutral' },
    'user-aborted': { label: '已中止', tone: 'neutral' },
    'max-tokens': { label: 'max_tokens 截断', tone: 'warn' },
    'content-filter': { label: '上游过滤拦截', tone: 'danger' },
    timeout: { label: '响应超时', tone: 'danger' },
    'rate-limit': { label: '限流 / 额度', tone: 'warn' },
    'context-overflow': { label: '上下文超长', tone: 'danger' },
    'auth-error': { label: '鉴权失败', tone: 'danger' },
    'network-error': { label: '连接中断', tone: 'danger' },
    'incomplete-stream': { label: '流式中断', tone: 'warn' },
    'empty-output': { label: '空回复', tone: 'warn' },
    aborted: { label: '异常中止', tone: 'danger' },
    'upstream-error': { label: '上游异常', tone: 'danger' },
};
function StreamStatusBannerBody({ sessionId, enabled, running, initialDiagnostic, }) {
    const [diagnostic, setDiagnostic] = react.useState(initialDiagnostic?.isAbnormal ? initialDiagnostic : null);
    const [lastUserMessage, setLastUserMessage] = react.useState('');
    const [busyAction, setBusyAction] = react.useState(null);
    const prevRunningRef = react.useRef(running);
    const dismissedIdRef = react.useRef(null);
    const fetchStatus = react.useCallback(async () => {
        if (!sessionId || !enabled)
            return;
        try {
            const res = await api.getSessionStreamStatus(sessionId);
            setLastUserMessage(res.lastUserMessage || '');
            if (res.diagnostic && res.diagnostic.isAbnormal && res.diagnostic.id !== dismissedIdRef.current) {
                setDiagnostic(res.diagnostic);
            }
            else {
                setDiagnostic(null);
            }
        }
        catch {
            // Non-fatal: keep UI quiet if status endpoint is briefly unreachable
        }
    }, [sessionId, enabled]);
    // Sync on session switch / initial detail load
    react.useEffect(() => {
        dismissedIdRef.current = null;
        if (!enabled) {
            setDiagnostic(null);
            return;
        }
        if (initialDiagnostic?.isAbnormal) {
            setDiagnostic(initialDiagnostic);
        }
        if (!running) {
            void fetchStatus();
        }
    }, [sessionId, enabled, initialDiagnostic, fetchStatus]);
    // Hide immediately when generation starts; fetch exact outcome right after generation stops
    react.useEffect(() => {
        const wasRunning = prevRunningRef.current;
        prevRunningRef.current = running;
        if (!enabled)
            return;
        if (running) {
            setDiagnostic(null);
            setBusyAction(null);
            return;
        }
        if (wasRunning && !running) {
            const timer = window.setTimeout(() => {
                void fetchStatus();
            }, 220);
            return () => window.clearTimeout(timer);
        }
        return undefined;
    }, [running, enabled, fetchStatus]);
    if (!enabled || running || !diagnostic || !diagnostic.isAbnormal) {
        return null;
    }
    const meta = KIND_BADGE_META[diagnostic.kind] ?? KIND_BADGE_META['upstream-error'];
    const isDanger = meta.tone === 'danger';
    const handleDismiss = () => {
        const id = diagnostic.id;
        dismissedIdRef.current = id;
        setDiagnostic(null);
        void api.dismissSessionStreamStatus(sessionId, id).catch(() => { });
    };
    const handleRegenerate = async () => {
        setBusyAction('regen');
        const id = diagnostic.id;
        let userMsg = lastUserMessage;
        try {
            if (!userMsg) {
                const fresh = await api.getSessionStreamStatus(sessionId).catch(() => null);
                if (fresh?.lastUserMessage)
                    userMsg = fresh.lastUserMessage;
            }
            dismissedIdRef.current = id;
            setDiagnostic(null);
            void api.dismissSessionStreamStatus(sessionId, id).catch(() => { });
            const outcome = tavernStore.triggerRegenerate(sessionId, userMsg);
            if (outcome === 'native') {
                tavernStore.toast('已触发重新生成', 'ok');
            }
            else if (outcome === 'sent') {
                tavernStore.toast('已重新发起上一轮请求', 'ok');
            }
            else if (outcome === 'filled') {
                tavernStore.toast('已将上一轮消息填入输入框，请按回车发送', 'info');
            }
            else {
                tavernStore.toast('未能自动触发重新生成，请手动点击发送', 'err');
            }
        }
        finally {
            setBusyAction(null);
        }
    };
    const handleContinue = () => {
        setBusyAction('continue');
        const id = diagnostic.id;
        dismissedIdRef.current = id;
        setDiagnostic(null);
        void api.dismissSessionStreamStatus(sessionId, id).catch(() => { });
        const outcome = tavernStore.triggerContinue(sessionId);
        if (outcome === 'sent') {
            tavernStore.toast('已发送续写指令', 'ok');
        }
        else if (outcome === 'filled') {
            tavernStore.toast('已将续写指令填入输入框，请按回车发送', 'info');
        }
        else {
            tavernStore.toast('未能自动写入输入框，请手动输入「继续」', 'err');
        }
        setBusyAction(null);
    };
    return (jsxRuntime.jsxs("div", { className: `tv3-stream-banner ${isDanger ? 'tv3-stream-banner-danger' : 'tv3-stream-banner-warn'}`, role: "status", "aria-live": "polite", children: [jsxRuntime.jsxs("div", { className: "tv3-stream-banner-main", children: [jsxRuntime.jsxs("div", { className: "tv3-stream-banner-head", children: [jsxRuntime.jsx(IconAlert, { size: 15, style: { flexShrink: 0 } }), jsxRuntime.jsx("strong", { className: "tv3-stream-banner-title", children: diagnostic.title }), jsxRuntime.jsx(Badge, { tone: meta.tone, children: meta.label }), diagnostic.model && jsxRuntime.jsx(Badge, { tone: "neutral", children: diagnostic.model }), diagnostic.emittedChars > 0 && (jsxRuntime.jsxs(Badge, { tone: "neutral", children: ["\u5DF2\u8F93\u51FA ", diagnostic.emittedChars, " \u5B57"] })), diagnostic.rawCode && jsxRuntime.jsx(Badge, { tone: "neutral", children: diagnostic.rawCode })] }), jsxRuntime.jsxs("div", { className: "tv3-stream-banner-desc", children: [jsxRuntime.jsx("span", { children: diagnostic.detail }), diagnostic.suggestion && (jsxRuntime.jsxs("span", { className: "tv3-stream-banner-hint", children: [" ", diagnostic.suggestion] }))] })] }), jsxRuntime.jsxs("div", { className: "tv3-stream-banner-actions", children: [diagnostic.canContinue && (jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", loading: busyAction === 'continue', onClick: handleContinue, children: [jsxRuntime.jsx(IconPlay, { size: 12 }), jsxRuntime.jsx("span", { children: "\u7EE7\u7EED\u751F\u6210" })] })), diagnostic.canRegenerate && (jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: busyAction === 'regen', onClick: () => void handleRegenerate(), children: [jsxRuntime.jsx(IconRefresh, { size: 12 }), jsxRuntime.jsx("span", { children: "\u91CD\u65B0\u751F\u6210" })] })), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, title: "\u6253\u5F00\u900F\u89C6\u5B9E\u9A8C\u5BA4\u67E5\u770B\u8BE6\u60C5", "aria-label": "\u6253\u5F00\u900F\u89C6\u5B9E\u9A8C\u5BA4", onClick: () => tavernStore.openWorkspaceTab('inspector'), children: jsxRuntime.jsx(IconInspect, { size: 13 }) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u5173\u95ED\u63D0\u793A", onClick: handleDismiss, children: jsxRuntime.jsx(IconX, { size: 13 }) })] })] }));
}
function StreamStatusBannerWithHook({ useSession, ...rest }) {
    const running = useSession((s) => Boolean(s?.running));
    return jsxRuntime.jsx(StreamStatusBannerBody, { ...rest, running: running });
}
function StreamStatusBanner(props) {
    if (!props.sessionId || !props.enabled)
        return null;
    if (props.useSession) {
        return jsxRuntime.jsx(StreamStatusBannerWithHook, { ...props, useSession: props.useSession });
    }
    return jsxRuntime.jsx(StreamStatusBannerBody, { ...props, running: false });
}

function BlankStateGate({ useConversation, useSession, children, }) {
    if (useSession && useConversation) {
        return (jsxRuntime.jsx(BothHooksGate, { useSession: useSession, useConversation: useConversation, children: children }));
    }
    if (useSession) {
        return jsxRuntime.jsx(SessionHookGate, { useSession: useSession, children: children });
    }
    if (useConversation) {
        return jsxRuntime.jsx(ConvHookGate, { useConversation: useConversation, children: children });
    }
    return jsxRuntime.jsx(jsxRuntime.Fragment, { children: children(true) });
}
function BothHooksGate({ useSession, useConversation, children, }) {
    const sessionBlank = useSession((s) => Boolean(s?.blank || s?.awaitingFirstTurn) && !s?.running);
    const noTargets = useConversation((c) => (c?.activeTargets?.size ?? 0) === 0);
    return jsxRuntime.jsx(jsxRuntime.Fragment, { children: children(sessionBlank && noTargets) });
}
function SessionHookGate({ useSession, children, }) {
    const sessionBlank = useSession((s) => Boolean(s?.blank || s?.awaitingFirstTurn) && !s?.running);
    return jsxRuntime.jsx(jsxRuntime.Fragment, { children: children(sessionBlank) });
}
function ConvHookGate({ useConversation, children, }) {
    const noTargets = useConversation((c) => (c?.activeTargets?.size ?? 0) === 0);
    return jsxRuntime.jsx(jsxRuntime.Fragment, { children: children(noTargets) });
}
function HeroLauncher({ sessionId, inputActions, useConversation, useSession, }) {
    const { bootstrap } = useBootstrap();
    const { detail } = useSessionDetail(sessionId);
    const [greetingIdx, setGreetingIdx] = react.useState(0);
    const [dismissed, setDismissed] = react.useState(false);
    const [preparing, setPreparing] = react.useState(false);
    react.useEffect(() => {
        if (!sessionId || !inputActions)
            return;
        return tavernStore.registerInputActions(sessionId, inputActions);
    }, [sessionId, inputActions]);
    react.useEffect(() => {
        setDismissed(false);
        if (detail) {
            setGreetingIdx(detail.binding.greetingIndex ?? detail.defaultGreetingIndex ?? 0);
        }
    }, [sessionId, detail?.card?.id, detail?.binding.greetingIndex, detail?.defaultGreetingIndex]);
    const greetingsList = detail?.greetings ?? [];
    const safeGreetingIdx = greetingsList.length > 0
        ? ((greetingIdx % greetingsList.length) + greetingsList.length) % greetingsList.length
        : 0;
    const currentGreetingRaw = greetingsList[safeGreetingIdx] ?? '';
    const interactiveGreeting = react.useMemo(() => {
        if (!detail?.binding.enabled || !currentGreetingRaw)
            return null;
        return resolveInteractiveGreeting(currentGreetingRaw, detail.activeRegexRules, {
            char: detail.card?.name || '角色',
            user: detail.persona?.name || '用户',
            persona: detail.persona?.description || '',
        });
    }, [
        detail?.binding.enabled,
        detail?.activeRegexRules,
        detail?.card?.name,
        detail?.persona?.name,
        detail?.persona?.description,
        currentGreetingRaw,
    ]);
    if (!sessionId) {
        return null;
    }
    const streamBanner = (jsxRuntime.jsx(StreamStatusBanner, { sessionId: sessionId, enabled: Boolean(detail?.binding.enabled), initialDiagnostic: detail?.lastStreamDiagnostic ?? null, useSession: useSession }));
    if (dismissed) {
        return streamBanner;
    }
    // Blank-session opt-in starter bar when Tavern is not yet enabled on this session
    if (!detail?.binding.enabled || !detail.card) {
        const hasCards = (bootstrap?.cards?.length ?? 0) > 0;
        return (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [streamBanner, jsxRuntime.jsx(BlankStateGate, { useConversation: useConversation, useSession: useSession, children: (isBlank) => {
                        if (!isBlank)
                            return null;
                        return (jsxRuntime.jsxs("div", { className: "tv3-hero-compact", children: [jsxRuntime.jsx("span", { children: hasCards
                                        ? `酒馆就绪（共 ${bootstrap?.cards.length} 张角色卡）— 想在当前会话开启角色扮演？`
                                        : '酒馆工作台就绪 — 导入角色卡即可开启角色扮演' }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [hasCards ? (jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openBindingModal(sessionId), children: "\u9009\u62E9\u89D2\u8272\u5E76\u542F\u7528\u9152\u9986" })) : (jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openWorkspaceTab('cards'), children: "\u6253\u5F00\u9152\u9986\u5DE5\u4F5C\u53F0" })), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u672C\u6B21\u9690\u85CF", onClick: () => setDismissed(true), children: jsxRuntime.jsx(IconX, { size: 13 }) })] })] }));
                    } })] }));
    }
    const greetings = greetingsList;
    if (!greetings || greetings.length === 0)
        return streamBanner;
    const safeIdx = safeGreetingIdx;
    const currentRaw = currentGreetingRaw;
    const snippet = stripGreetingEnvelopes(currentRaw).replace(/\s+/g, ' ').slice(0, 140);
    const handleOpenInteractiveGreeting = async () => {
        if (!interactiveGreeting)
            return;
        setPreparing(true);
        try {
            // Seed initial <VariableInsert> / <initvar> from greeting into session variables first
            await api.prepareGreeting(sessionId, { index: safeIdx, replace: false }).catch(() => null);
            const latestDetail = (await tavernStore.loadSession(sessionId, true).catch(() => null)) || detail;
            let closeModal = null;
            closeModal = openHudFloat(`${detail.card?.name || '角色'} · ${interactiveGreeting.title}`, interactiveGreeting.html, {
                sessionId,
                charName: detail.card?.name || '角色',
                userName: detail.persona?.name || '用户',
                initialVars: latestDetail?.variables?.state ?? detail.variables?.state ?? null,
                messageText: currentRaw,
                modal: true,
                subtitle: '填写开局设定并点击确认后，将自动填入下方输入框',
                onDelivered: () => {
                    closeModal?.();
                    setDismissed(true);
                },
            });
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '打开开局界面失败', 'err');
        }
        finally {
            setPreparing(false);
        }
    };
    const handleInsertGreeting = async () => {
        setPreparing(true);
        try {
            const res = await api.prepareGreeting(sessionId, { index: safeIdx, replace: false });
            const text = res.text || stripGreetingEnvelopes(currentRaw);
            const ok = tavernStore.deliverTextToComposer(text, sessionId, false);
            tavernStore.toast(ok ? `已填充第 ${safeIdx + 1} 段开场白到输入框` : '未能自动写入输入框，请检查光标位置', ok ? 'ok' : 'info');
            if (ok)
                setDismissed(true);
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '准备开场白失败', 'err');
        }
        finally {
            setPreparing(false);
        }
    };
    const card = detail.card;
    return (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [streamBanner, jsxRuntime.jsx(BlankStateGate, { useConversation: useConversation, useSession: useSession, children: (isBlank) => {
                    if (!isBlank)
                        return null;
                    return (jsxRuntime.jsxs("div", { className: "tv3-hero", children: [jsxRuntime.jsx("div", { className: "tv3-hero-avatar", children: card.avatar ? (jsxRuntime.jsx("img", { src: card.avatar, alt: card.name })) : (jsxRuntime.jsx("div", { className: "tv3-char-monogram", style: { fontSize: 18, background: monogramGradient(card.name) }, children: (card.name[0] || '?').toUpperCase() })) }), jsxRuntime.jsxs("div", { className: "tv3-hero-main", children: [jsxRuntime.jsxs("div", { className: "tv3-hero-top", children: [jsxRuntime.jsx("span", { className: "tv3-hero-name", children: card.name }), greetings.length > 1 ? (jsxRuntime.jsx("select", { className: "tv3-select", style: { width: 'auto', maxWidth: 210, padding: '2px 8px', fontSize: 11.5 }, "aria-label": "\u5207\u6362\u5F00\u573A\u767D", value: safeIdx, onChange: (e) => {
                                                    const next = Number(e.target.value) || 0;
                                                    setGreetingIdx(next);
                                                    void api
                                                        .updateSessionBinding(sessionId, { greetingIndex: next })
                                                        .then((updated) => tavernStore.setSessionDetail(updated))
                                                        .catch(() => { });
                                                }, children: greetings.map((raw, idx) => {
                                                    const brief = stripGreetingEnvelopes(raw).replace(/\s+/g, ' ').trim().slice(0, 18);
                                                    return (jsxRuntime.jsxs("option", { value: idx, children: [idx === 0 ? '开场 #1 主开场' : `开场 #${idx + 1} 备选`, brief ? ` · ${brief}` : ''] }, idx));
                                                }) })) : (jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u5F00\u573A\u767D ", safeIdx + 1, " / ", greetings.length] })), interactiveGreeting && jsxRuntime.jsx(Badge, { tone: "success", children: "\u4EA4\u4E92\u5F00\u5C40\u9875" })] }), jsxRuntime.jsx("div", { className: "tv3-hero-snippet", children: interactiveGreeting
                                            ? `检测到开局交互界面（${interactiveGreeting.title}），点击右侧「打开开局界面」可先填写设定/预览视频再开局`
                                            : snippet || '（空白开场白）' })] }), jsxRuntime.jsxs("div", { className: "tv3-hero-actions", children: [greetings.length > 1 && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u4E0A\u4E00\u6BB5\u5F00\u573A\u767D", onClick: () => setGreetingIdx((i) => (i - 1 + greetings.length) % greetings.length), children: jsxRuntime.jsx(IconChevron, { size: 14, dir: "left" }) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u4E0B\u4E00\u6BB5\u5F00\u573A\u767D", onClick: () => setGreetingIdx((i) => (i + 1) % greetings.length), children: jsxRuntime.jsx(IconChevron, { size: 14, dir: "right" }) })] })), interactiveGreeting ? (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: preparing, onClick: () => void handleOpenInteractiveGreeting(), children: [jsxRuntime.jsx(IconSparkles, { size: 12 }), jsxRuntime.jsx("span", { children: "\u6253\u5F00\u5F00\u5C40\u754C\u9762" })] }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", loading: preparing, onClick: () => void handleInsertGreeting(), children: jsxRuntime.jsx("span", { children: "\u586B\u5145\u539F\u6587" }) })] })) : (jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: preparing, onClick: () => void handleInsertGreeting(), children: [jsxRuntime.jsx(IconPlay, { size: 12 }), jsxRuntime.jsx("span", { children: "\u586B\u5145\u5F00\u573A\u767D" })] })), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openBindingModal(sessionId), children: "\u66F4\u6362\u89D2\u8272" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u9690\u85CF", onClick: () => setDismissed(true), children: jsxRuntime.jsx(IconX, { size: 14 }) })] })] }));
                } })] }));
}

/**
 * Layer 1 (Pure) — ComfyUI API Workflow Builder & Scene Prompt Composer.
 *
 * Ships with a built-in 13-node workflow for `Qwen-Image 2.1 Turbo (int8)` (which
 * natively understands Chinese & English natural-language scene prompts in 8 steps)
 * and also supports arbitrary user-supplied ComfyUI API workflow JSON templates.
 */
/**
 * Strip non-story markup (think blocks, HTML/MVU directives, code fences) and split
 * an assistant message into clean selectable story paragraphs.
 */
function splitStoryIntoParagraphs(rawMessage) {
    const cleaned = String(rawMessage || '')
        .replace(/<(?:think|thinking|think_nya~?|analysis|cot)\b[^>]*>[\s\S]*?<\/(?:think|thinking|think_nya~?|analysis|cot)>/gi, '')
        .replace(/<(?:UpdateVariable|VariableInsert|VariableEdit|VariableDelete|JSONPatch|initvar|options|summary|recap|comment|status|Status_block|details|style|script)\b[^>]*>[\s\S]*?<\/(?:UpdateVariable|VariableInsert|VariableEdit|VariableDelete|JSONPatch|initvar|options|summary|recap|comment|status|Status_block|details|style|script)>/gi, '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/<[^>]+>/g, '\n')
        .replace(/\{\{[^}]+\}\}/g, '')
        .replace(/\r\n/g, '\n');
    const rawBlocks = cleaned
        .split(/\n{1,}/)
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .filter((line) => line.length >= 6);
    if (rawBlocks.length === 0) {
        const fallback = cleaned.replace(/\s+/g, ' ').trim();
        return fallback ? [fallback] : [];
    }
    // Merge ultra-short standalone lines (<16 chars) with the next paragraph if there are many lines
    if (rawBlocks.length > 12) {
        const merged = [];
        for (const block of rawBlocks) {
            if (merged.length > 0 && merged[merged.length - 1].length < 18) {
                merged[merged.length - 1] = `${merged[merged.length - 1]} ${block}`;
            }
            else {
                merged.push(block);
            }
        }
        return merged.slice(0, 40);
    }
    return rawBlocks;
}
/**
 * Split story text into exactly `panelCount` (4 or 9) storyboard panels for comic grids.
 */
function buildStoryboardPanels(rawText, panelCount) {
    const paragraphs = splitStoryIntoParagraphs(rawText);
    // Also break into sentences if we have fewer paragraphs than panels
    let units = [];
    if (paragraphs.length >= panelCount) {
        units = paragraphs;
    }
    else {
        for (const p of paragraphs) {
            const sents = p
                .split(/(?<=[。！？!?…])/)
                .map((s) => s.trim())
                .filter((s) => s.length >= 4);
            if (sents.length > 1)
                units.push(...sents);
            else
                units.push(p);
        }
    }
    if (units.length === 0) {
        units = ['场景全景交代环境与氛围', '主角登场与细微神态', '剧情互动与情绪推进', '特写定格留白'];
    }
    const shotCues4 = ['远景建立场景氛围', '中景展现人物动作与互动', '近景捕捉表情与关键细节', '特写定格情绪高潮'];
    const shotCues9 = [
        '大远景环境开场',
        '中景人物入画',
        '半身对话神态',
        '动作推进镜头',
        '核心冲突/互动中景',
        '局部细节特写',
        '人物情绪反应近景',
        '戏剧转折动态镜头',
        '尾声定格余韵特写',
    ];
    const cues = panelCount === 9 ? shotCues9 : shotCues4;
    const panels = [];
    for (let i = 0; i < panelCount; i++) {
        let text = '';
        if (units.length >= panelCount) {
            const start = Math.floor((i * units.length) / panelCount);
            const end = Math.max(start + 1, Math.floor(((i + 1) * units.length) / panelCount));
            text = units.slice(start, end).join(' ').trim();
        }
        else {
            const srcIdx = Math.min(units.length - 1, Math.floor((i * units.length) / panelCount));
            text = units[srcIdx] || units[0];
        }
        const cleanPrompt = text.length > 220 ? `${text.slice(0, 220)}…` : text;
        const caption = text.length > 34 ? `${text.slice(0, 34)}…` : text;
        panels.push({
            index: i + 1,
            prompt: `${cues[i]}：${cleanPrompt}`,
            caption,
        });
    }
    return panels;
}
/**
 * Build a single-shot 2x2 (4-panel) or 3x3 (9-panel) manga page prompt for fast 1-pass rendering.
 */
function buildSingleShotComicGridPrompt(panels, panelCount) {
    const layout = panelCount === 9
        ? '九格漫画页（严格 3×3 等分九宫格分镜排版，白色分格线与清晰黑色画框，无多余文字乱码）'
        : '四格漫画页（严格 2×2 等分四宫格分镜排版，白色分格线与清晰黑色画框，无多余文字乱码）';
    const lines = panels.map((p) => `第${p.index}格：${p.prompt.slice(0, 90)}`);
    return `${layout}。统一角色外貌与精致日式漫画彩插画风。${lines.join('；')}`;
}

/**
 * Pure Browser Canvas 2D Manga Page Compositor (2x2 四格 / 3x3 九格).
 *
 * Stitches 4 or 9 individually rendered ComfyUI panel images into a single crisp
 * manga page PNG with clean gutters, borders, optional panel number badges, and
 * CJK-aware caption bars.
 */
function loadImage(url) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`加载分镜图失败：${url}`));
        img.src = url;
    });
}
function wrapCjkLines(ctx, text, maxWidth, maxLines) {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean)
        return [];
    const lines = [];
    let current = '';
    for (const ch of Array.from(clean)) {
        const candidate = current + ch;
        if (ctx.measureText(candidate).width > maxWidth && current) {
            lines.push(current);
            current = ch;
            if (lines.length >= maxLines)
                break;
        }
        else {
            current = candidate;
        }
    }
    if (current && lines.length < maxLines) {
        lines.push(current);
    }
    else if (lines.length === maxLines && clean.length > lines.join('').length) {
        const last = lines[maxLines - 1];
        lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : '…';
    }
    return lines;
}
function drawCoverImage(ctx, img, dx, dy, dw, dh) {
    const sw = img.naturalWidth || img.width || 1;
    const sh = img.naturalHeight || img.height || 1;
    const srcRatio = sw / sh;
    const dstRatio = dw / dh;
    let sx = 0;
    let sy = 0;
    let cw = sw;
    let ch = sh;
    if (srcRatio > dstRatio) {
        cw = sh * dstRatio;
        sx = (sw - cw) / 2;
    }
    else {
        ch = sw / dstRatio;
        sy = (sh - ch) / 2;
    }
    ctx.drawImage(img, sx, sy, cw, ch, dx, dy, dw, dh);
}
async function composeComicSheetPng(opts) {
    const cols = opts.grid === 9 ? 3 : 2;
    const rows = cols;
    const loaded = await Promise.all(opts.panels.slice(0, opts.grid).map((p) => loadImage(p.imageUrl)));
    const first = loaded[0];
    const aspect = first && first.naturalWidth > 0 && first.naturalHeight > 0
        ? Math.max(0.65, Math.min(1.5, first.naturalWidth / first.naturalHeight))
        : 1;
    const cellW = opts.grid === 9 ? 620 : 760;
    const cellH = Math.round(cellW / aspect);
    const pad = opts.grid === 9 ? 28 : 34;
    const gutter = opts.grid === 9 ? 20 : 26;
    const titleH = opts.title?.trim() ? 54 : 0;
    const borderW = 3;
    const width = pad * 2 + cols * cellW + (cols - 1) * gutter;
    const height = pad * 2 + titleH + rows * cellH + (rows - 1) * gutter;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error('当前环境无法创建 Canvas 2D 画布');
    }
    const isDark = opts.theme === 'dark';
    ctx.fillStyle = isDark ? '#111318' : '#fafaf8';
    ctx.fillRect(0, 0, width, height);
    const fontStack = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
    if (titleH > 0 && opts.title?.trim()) {
        ctx.fillStyle = isDark ? '#f3f4f6' : '#18181b';
        ctx.font = `700 26px ${fontStack}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(opts.title.trim().slice(0, 36), width / 2, pad + titleH / 2 - 4);
    }
    for (let i = 0; i < loaded.length; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = pad + col * (cellW + gutter);
        const y = pad + titleH + row * (cellH + gutter);
        const panel = opts.panels[i];
        const img = loaded[i];
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, cellW, cellH);
        ctx.clip();
        drawCoverImage(ctx, img, x, y, cellW, cellH);
        // Optional Chinese caption bar at the bottom of the panel
        if (opts.showCaptions !== false && panel.caption?.trim()) {
            const fontSize = opts.grid === 9 ? 20 : 22;
            ctx.font = `600 ${fontSize}px ${fontStack}`;
            const lines = wrapCjkLines(ctx, panel.caption, cellW - 28, 2);
            if (lines.length > 0) {
                const lineH = fontSize + 8;
                const boxH = lines.length * lineH + 16;
                const boxY = y + cellH - boxH;
                ctx.fillStyle = isDark ? 'rgba(10, 12, 16, 0.82)' : 'rgba(255, 255, 255, 0.9)';
                ctx.fillRect(x, boxY, cellW, boxH);
                ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(24, 24, 27, 0.16)';
                ctx.fillRect(x, boxY, cellW, 1.5);
                ctx.fillStyle = isDark ? '#f9fafb' : '#111827';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                for (let li = 0; li < lines.length; li++) {
                    ctx.fillText(lines[li], x + 14, boxY + 9 + li * lineH);
                }
            }
        }
        // Optional panel number badge at top-left
        if (opts.showNumbers !== false) {
            const badgeSize = opts.grid === 9 ? 34 : 38;
            ctx.fillStyle = isDark ? 'rgba(250, 250, 248, 0.92)' : 'rgba(17, 24, 39, 0.88)';
            ctx.fillRect(x + 10, y + 10, badgeSize, badgeSize);
            ctx.fillStyle = isDark ? '#111827' : '#ffffff';
            ctx.font = `700 ${opts.grid === 9 ? 17 : 19}px ${fontStack}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(panel.index || i + 1), x + 10 + badgeSize / 2, y + 10 + badgeSize / 2 + 1);
        }
        ctx.restore();
        // Crisp manga panel border
        ctx.strokeStyle = isDark ? '#e5e7eb' : '#18181b';
        ctx.lineWidth = borderW;
        ctx.strokeRect(x + borderW / 2, y + borderW / 2, cellW - borderW, cellH - borderW);
    }
    const dataUrl = canvas.toDataURL('image/png');
    const comma = dataUrl.indexOf(',');
    return {
        fileBase64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
        width,
        height,
    };
}

const STUDIO_SIZES = [
    { label: '768×768 轻快', width: 768, height: 768 },
    { label: '1024×1024 方形', width: 1024, height: 1024 },
    { label: '832×1216 竖版', width: 832, height: 1216 },
    { label: '1216×832 横版', width: 1216, height: 832 },
];
function IllustrationStudioModal({ request, onClose, }) {
    const { bootstrap } = useBootstrap();
    const comfy = bootstrap?.config.comfyui;
    const [mode, setMode] = react.useState(request.initialMode ?? 'single');
    const [sourceText, setSourceText] = react.useState(request.messageText ?? '');
    const [loadingSource, setLoadingSource] = react.useState(false);
    const paragraphs = react.useMemo(() => splitStoryIntoParagraphs(sourceText), [sourceText]);
    const [selectedIdx, setSelectedIdx] = react.useState([]);
    const [customPrompt, setCustomPrompt] = react.useState('');
    const [sizeIdx, setSizeIdx] = react.useState(1);
    // Batch controls
    const [batchCount, setBatchCount] = react.useState(4);
    const [batchStrategy, setBatchStrategy] = react.useState('variations');
    // Comic 4/9-panel controls
    const [comicRenderMode, setComicRenderMode] = react.useState('stitch');
    const [panels, setPanels] = react.useState([]);
    const [comicTheme, setComicTheme] = react.useState('light');
    const [showCaptions, setShowCaptions] = react.useState(true);
    const [showNumbers, setShowNumbers] = react.useState(true);
    const [keepSinglePanels, setKeepSinglePanels] = react.useState(false);
    const [comicTitle, setComicTitle] = react.useState('');
    const [splittingLlm, setSplittingLlm] = react.useState(false);
    // Execution state
    const [running, setRunning] = react.useState(false);
    const [progressText, setProgressText] = react.useState('');
    const [progressDone, setProgressDone] = react.useState(0);
    const [progressTotal, setProgressTotal] = react.useState(0);
    const [results, setResults] = react.useState([]);
    const cancelRef = react.useRef(false);
    // Load latest assistant reply paragraphs when opened from sidebar without messageText
    react.useEffect(() => {
        if (request.messageText && request.messageText.trim()) {
            setSourceText(request.messageText);
            return;
        }
        setLoadingSource(true);
        void api
            .getSessionLatestParagraphs(request.sessionId)
            .then((res) => {
            if (res.rawText)
                setSourceText(res.rawText);
        })
            .catch(() => { })
            .finally(() => setLoadingSource(false));
    }, [request.sessionId, request.messageText]);
    // Select all paragraphs by default once sourceText loads
    react.useEffect(() => {
        if (paragraphs.length > 0) {
            setSelectedIdx(paragraphs.map((_, i) => i));
        }
        else {
            setSelectedIdx([]);
        }
    }, [paragraphs.length, sourceText]);
    const selectedParagraphTexts = react.useMemo(() => {
        const picked = selectedIdx
            .filter((i) => i >= 0 && i < paragraphs.length)
            .sort((a, b) => a - b)
            .map((i) => paragraphs[i]);
        return picked;
    }, [paragraphs, selectedIdx]);
    const joinedSelectedText = react.useMemo(() => {
        if (customPrompt.trim())
            return customPrompt.trim();
        if (selectedParagraphTexts.length > 0)
            return selectedParagraphTexts.join('\n');
        return sourceText.trim();
    }, [customPrompt, selectedParagraphTexts, sourceText]);
    // Auto-populate 4 or 9 storyboard panels when entering grid mode
    const panelCount = mode === 'grid9' ? 9 : 4;
    react.useEffect(() => {
        if (mode === 'grid4' || mode === 'grid9') {
            const base = joinedSelectedText || sourceText;
            setPanels(buildStoryboardPanels(base, panelCount));
            // For 9-panel stitch, default to lighter 768x768 cells so 9 images finish fast
            if (mode === 'grid9' && sizeIdx === 1) {
                setSizeIdx(0);
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode]);
    const toggleParagraph = (idx) => {
        setSelectedIdx((prev) => prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx].sort((a, b) => a - b));
    };
    const handleRebuildStoryboard = async (useLlm) => {
        const base = joinedSelectedText || sourceText;
        if (!base.trim()) {
            tavernStore.toast('请先勾选至少一段剧情或输入画面描述', 'err');
            return;
        }
        if (!useLlm) {
            setPanels(buildStoryboardPanels(base, panelCount));
            tavernStore.toast(`已按所选剧情拆分为 ${panelCount} 格分镜`, 'ok');
            return;
        }
        setSplittingLlm(true);
        try {
            const res = await api.buildComfyUiStoryboard({
                sessionId: request.sessionId,
                text: base,
                panelCount,
                useLlm: true,
            });
            setPanels(res.panels);
            tavernStore.toast(res.refinedByLlm
                ? `AI 已生成 ${panelCount} 格漫画分镜与字幕`
                : `未配置记忆总结模型，已使用本地规则拆分为 ${panelCount} 格`, res.refinedByLlm ? 'ok' : 'info');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '拆分分镜失败', 'err');
        }
        finally {
            setSplittingLlm(false);
        }
    };
    const chosenSize = STUDIO_SIZES[sizeIdx] ?? {
        width: comfy?.width ?? 1024,
        height: comfy?.height ?? 1024,
    };
    const handleRun = async () => {
        if (running)
            return;
        cancelRef.current = false;
        setRunning(true);
        setResults([]);
        setProgressDone(0);
        try {
            // ── Mode 1: Single selected excerpt ───────────────────────────────────
            if (mode === 'single') {
                const text = joinedSelectedText;
                if (!text) {
                    tavernStore.toast('请先勾选段落或填写画面描述', 'err');
                    return;
                }
                setProgressTotal(1);
                setProgressText('正在根据所选段落生成插图…');
                const res = await api.generateComfyUiImage({
                    sessionId: request.sessionId,
                    prompt: customPrompt.trim() || undefined,
                    messageText: customPrompt.trim() ? undefined : text,
                    messageSig: request.messageSig,
                    width: chosenSize.width,
                    height: chosenSize.height,
                });
                tavernStore.prependGalleryImage(request.sessionId, res.image);
                setResults([res.image]);
                setProgressDone(1);
                setProgressText(`生成完成（${(res.elapsedMs / 1000).toFixed(1)}s）`);
                tavernStore.toast(`选段插图已生成（${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok');
                return;
            }
            // ── Mode 2: Multi-batch generation ────────────────────────────────────
            if (mode === 'batch') {
                const queue = [];
                if (batchStrategy === 'per-paragraph' && selectedParagraphTexts.length > 0) {
                    for (let i = 0; i < selectedParagraphTexts.length; i++) {
                        queue.push({
                            label: `第 ${i + 1} 选中段`,
                            messageText: selectedParagraphTexts[i],
                        });
                    }
                }
                else {
                    const text = joinedSelectedText;
                    if (!text) {
                        tavernStore.toast('请先勾选段落或填写画面描述', 'err');
                        return;
                    }
                    const count = Math.max(2, Math.min(9, batchCount));
                    for (let i = 0; i < count; i++) {
                        queue.push({
                            label: `第 ${i + 1}/${count} 张抽卡`,
                            prompt: customPrompt.trim() || undefined,
                            messageText: customPrompt.trim() ? undefined : text,
                        });
                    }
                }
                setProgressTotal(queue.length);
                const produced = [];
                for (let i = 0; i < queue.length; i++) {
                    if (cancelRef.current)
                        break;
                    const item = queue[i];
                    setProgressText(`正在绘制 ${i + 1} / ${queue.length}（${item.label}）…`);
                    const res = await api.generateComfyUiImage({
                        sessionId: request.sessionId,
                        prompt: item.prompt,
                        messageText: item.messageText,
                        messageSig: request.messageSig,
                        width: chosenSize.width,
                        height: chosenSize.height,
                    });
                    tavernStore.prependGalleryImage(request.sessionId, res.image);
                    produced.push(res.image);
                    setResults([...produced]);
                    setProgressDone(i + 1);
                }
                const stopped = cancelRef.current;
                setProgressText(stopped
                    ? `已停止，共完成 ${produced.length} / ${queue.length} 张`
                    : `批量出图完成（共 ${produced.length} 张）`);
                tavernStore.toast(stopped ? `已停止，已保存 ${produced.length} 张插图` : `批量生成完成，共 ${produced.length} 张`, 'ok');
                return;
            }
            // ── Mode 3 & 4: 4-Panel / 9-Panel Comic Grid ──────────────────────────
            const activePanels = panels.length === panelCount
                ? panels
                : buildStoryboardPanels(joinedSelectedText || sourceText, panelCount);
            if (comicRenderMode === 'single-shot') {
                setProgressTotal(1);
                setProgressText(`正在单图极速绘制 ${panelCount} 格漫画页…`);
                const singlePrompt = buildSingleShotComicGridPrompt(activePanels, panelCount);
                const res = await api.generateComfyUiImage({
                    sessionId: request.sessionId,
                    prompt: singlePrompt,
                    messageSig: request.messageSig,
                    width: chosenSize.width,
                    height: chosenSize.height,
                });
                tavernStore.prependGalleryImage(request.sessionId, res.image);
                setResults([res.image]);
                setProgressDone(1);
                setProgressText(`${panelCount} 格漫画单图生成完成（${(res.elapsedMs / 1000).toFixed(1)}s）`);
                tavernStore.toast(`${panelCount} 格漫画页已生成`, 'ok');
                return;
            }
            // High-res stitch mode: render each panel sequentially, then stitch into manga sheet
            setProgressTotal(panelCount + 1);
            const panelImages = [];
            for (let i = 0; i < panelCount; i++) {
                if (cancelRef.current)
                    break;
                const p = activePanels[i];
                setProgressText(`正在绘制第 ${i + 1} / ${panelCount} 格分镜…`);
                const res = await api.generateComfyUiImage({
                    sessionId: request.sessionId,
                    prompt: p.prompt,
                    width: chosenSize.width,
                    height: chosenSize.height,
                });
                panelImages.push(res.image);
                if (keepSinglePanels) {
                    tavernStore.prependGalleryImage(request.sessionId, res.image);
                }
                setResults([...panelImages]);
                setProgressDone(i + 1);
            }
            if (cancelRef.current || panelImages.length < panelCount) {
                setProgressText(`已停止，共绘出 ${panelImages.length} / ${panelCount} 格`);
                tavernStore.toast(`已取消拼版（保留了已完成分镜）`, 'info');
                return;
            }
            setProgressText(`正在排版合成高清 ${panelCount} 格漫画页…`);
            const composed = await composeComicSheetPng({
                grid: panelCount,
                theme: comicTheme,
                showCaptions,
                showNumbers,
                title: comicTitle.trim() || undefined,
                panels: panelImages.map((img, i) => ({
                    imageUrl: img.url,
                    index: i + 1,
                    caption: activePanels[i]?.caption,
                })),
            });
            const savedComposite = await api.saveComfyUiComposite({
                sessionId: request.sessionId,
                fileBase64: composed.fileBase64,
                prompt: `${panelCount}格漫画拼版页：${activePanels.map((p) => `[${p.index}]${p.caption || p.prompt.slice(0, 24)}`).join(' / ')}`,
                width: composed.width,
                height: composed.height,
                messageSig: request.messageSig,
                messageSnippet: `${panelCount}格漫画页 · ${comicTitle.trim() || activePanels[0]?.caption || ''}`.slice(0, 120),
            });
            // Clean up intermediate single panels if user only wants the stitched comic sheet
            if (!keepSinglePanels) {
                for (const pImg of panelImages) {
                    try {
                        await api.deleteSessionGalleryImage(request.sessionId, pImg.id);
                    }
                    catch {
                        // ignore cleanup failure
                    }
                }
            }
            const freshGallery = await tavernStore.loadGallery(request.sessionId, true);
            if (!freshGallery.some((x) => x.id === savedComposite.image.id)) {
                tavernStore.prependGalleryImage(request.sessionId, savedComposite.image);
            }
            setResults([savedComposite.image, ...(keepSinglePanels ? panelImages : [])]);
            setProgressDone(panelCount + 1);
            setProgressText(`${panelCount} 格漫画整页已合成并保存到本楼层与画廊！`);
            tavernStore.toast(`高清 ${panelCount} 格漫画页已生成！`, 'ok');
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : '生图失败';
            setProgressText(`出错：${msg}`);
            tavernStore.toast(msg, 'err');
        }
        finally {
            setRunning(false);
        }
    };
    return (jsxRuntime.jsx(Modal, { open: true, title: "ComfyUI \u9009\u6BB5 \u00B7 \u6279\u91CF \u00B7 \u6F2B\u753B\u5206\u955C\u5DE5\u574A", subtitle: "\u652F\u6301\u6309\u6BB5\u843D\u7CBE\u51C6\u9009\u6BB5\u751F\u56FE\u3001\u591A\u6279\u6B21\u62BD\u5361/\u9010\u6BB5\u751F\u56FE\u3001\u4EE5\u53CA\u9AD8\u6E05\u56DB\u683C (2\u00D72) / \u4E5D\u683C (3\u00D73) \u6F2B\u753B\u81EA\u52A8\u62FC\u7248", size: "xl", onClose: () => {
            if (running) {
                cancelRef.current = true;
            }
            onClose();
        }, footer: jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { width: '100%' }, children: [jsxRuntime.jsx("div", { className: "tv3-row", style: { gap: 8 }, children: STUDIO_SIZES.map((s, idx) => (jsxRuntime.jsx(Button, { variant: sizeIdx === idx ? 'primary' : 'ghost', size: "sm", disabled: running, onClick: () => setSizeIdx(idx), children: s.label }, s.label))) }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [running && (jsxRuntime.jsx(Button, { variant: "danger", size: "sm", onClick: () => {
                                cancelRef.current = true;
                                setProgressText('正在等待当前单张完成后停止…');
                            }, children: "\u505C\u6B62\u5269\u4F59\u4EFB\u52A1" })), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: onClose, children: "\u5173\u95ED" }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: running, onClick: () => void handleRun(), children: [jsxRuntime.jsx(IconPlay, { size: 13 }), jsxRuntime.jsx("span", { children: mode === 'single'
                                        ? '生成选段插图'
                                        : mode === 'batch'
                                            ? batchStrategy === 'per-paragraph'
                                                ? `按 ${selectedParagraphTexts.length} 段逐段生图`
                                                : `批量生成 ${batchCount} 张`
                                            : comicRenderMode === 'stitch'
                                                ? `逐格精绘并拼成 ${panelCount} 格漫画`
                                                : `极速生成 ${panelCount} 格单图` })] })] })] }), children: jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsx(PillTabs, { size: "sm", value: mode, onChange: (next) => !running && setMode(next), items: [
                        { id: 'single', label: '选段单图' },
                        { id: 'batch', label: '多批次生图' },
                        { id: 'grid4', label: '四格漫画 (2×2)' },
                        { id: 'grid9', label: '九格漫画 (3×3)' },
                    ] }), jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 13 }, children: "\u9009\u62E9\u6587\u7AE0\u6BB5\u843D" }), jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u5DF2\u9009 ", selectedParagraphTexts.length, " / ", paragraphs.length, " \u6BB5"] })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 4 }, children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", disabled: running || paragraphs.length === 0, onClick: () => setSelectedIdx(paragraphs.map((_, i) => i)), children: "\u5168\u9009" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", disabled: running || paragraphs.length === 0, onClick: () => setSelectedIdx(paragraphs.length > 0 ? [0] : []), children: "\u4EC5\u9996\u6BB5" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", disabled: running || selectedIdx.length === 0, onClick: () => setSelectedIdx([]), children: "\u6E05\u7A7A" })] })] }), loadingSource ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u6B63\u5728\u8BFB\u53D6\u6700\u65B0\u5267\u60C5\u56DE\u590D\u6BB5\u843D\u2026" })) : paragraphs.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u672A\u68C0\u6D4B\u5230\u53EF\u62C6\u5206\u6BB5\u843D\uFF0C\u53EF\u5728\u4E0B\u65B9\u76F4\u63A5\u624B\u5199\u753B\u9762\u63CF\u8FF0\u3002" })) : (jsxRuntime.jsx("div", { className: "tv3-comfy-para-list", children: paragraphs.map((p, idx) => {
                                const checked = selectedIdx.includes(idx);
                                return (jsxRuntime.jsxs("label", { className: `tv3-comfy-para-item ${checked ? 'tv3-comfy-para-picked' : ''}`, children: [jsxRuntime.jsx("input", { type: "checkbox", checked: checked, disabled: running, onChange: () => toggleParagraph(idx) }), jsxRuntime.jsxs("span", { className: "tv3-comfy-para-num", children: ["#", idx + 1] }), jsxRuntime.jsx("span", { className: "tv3-comfy-para-text", children: p })] }, idx));
                            }) })), (mode === 'single' || mode === 'batch') && (jsxRuntime.jsx(Field, { label: "\u81EA\u5B9A\u4E49\u8865\u5145 / \u8986\u76D6\u753B\u9762\u8BCD\uFF08\u7559\u7A7A\u5219\u76F4\u63A5\u4F7F\u7528\u4E0A\u9762\u52FE\u9009\u7684\u6BB5\u843D\uFF09", hint: "\u63D0\u793A\uFF1A\u5728\u89D2\u8272\u5361\u8BE6\u60C5\u9875\u586B\u597D\u300C\u5916\u8C8C\u951A\u70B9\u300D\u540E\u4F1A\u81EA\u52A8\u62FC\u63A5\uFF0C\u65E0\u9700\u6BCF\u5F20\u91CD\u590D\u5199\u5916\u8C8C\u3002", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 2, disabled: running, placeholder: "\u53EF\u9009\uFF1A\u7559\u7A7A\u5373\u6309\u52FE\u9009\u6BB5\u843D\u76F4\u51FA\uFF0C\u6216\u624B\u52A8\u6539\u5199\u955C\u5934\u4E0E\u7EC6\u8282\u2026", value: customPrompt, onChange: (e) => setCustomPrompt(e.target.value) }) }))] }), mode === 'batch' && (jsxRuntime.jsx("div", { className: "tv3-card", style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }, children: jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u6279\u6B21\u6A21\u5F0F", children: jsxRuntime.jsxs("select", { className: "tv3-select", disabled: running, value: batchStrategy, onChange: (e) => setBatchStrategy(e.target.value === 'per-paragraph' ? 'per-paragraph' : 'variations'), children: [jsxRuntime.jsx("option", { value: "variations", children: "\u540C\u6BB5\u591A\u6279\u6B21\u62BD\u5361\uFF08\u76F8\u540C\u753B\u9762\u8BCD \u00B7 \u4E0D\u540C\u968F\u673A\u79CD\u5B50\uFF09" }), jsxRuntime.jsx("option", { value: "per-paragraph", children: "\u6309\u9009\u4E2D\u6BB5\u843D\u9010\u6BB5\u51FA\u56FE\uFF08\u6BCF\u52FE\u9009 1 \u6BB5\u751F\u6210 1 \u5F20\uFF09" })] }) }), batchStrategy === 'variations' && (jsxRuntime.jsx(Field, { label: "\u751F\u6210\u5F20\u6570", children: jsxRuntime.jsx("div", { className: "tv3-row", style: { gap: 6 }, children: [2, 4, 6, 9].map((n) => (jsxRuntime.jsxs(Button, { variant: batchCount === n ? 'primary' : 'secondary', size: "sm", disabled: running, onClick: () => setBatchCount(n), children: [n, " \u5F20"] }, n))) }) }))] }) })), (mode === 'grid4' || mode === 'grid9') && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { flexWrap: 'wrap', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsxs("strong", { style: { fontSize: 13 }, children: [panelCount, " \u683C\u6F2B\u753B\u5206\u955C\u7F16\u8F91"] }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", disabled: running, onClick: () => void handleRebuildStoryboard(false), children: ["\u6309\u52FE\u9009\u6BB5\u843D\u81EA\u52A8\u62C6 ", panelCount, " \u683C"] }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", loading: splittingLlm, disabled: running, onClick: () => void handleRebuildStoryboard(true), children: [jsxRuntime.jsx(IconSparkles, { size: 13 }), jsxRuntime.jsx("span", { children: "AI \u62C6\u6F2B\u753B\u5206\u955C" })] })] }), jsxRuntime.jsxs("select", { className: "tv3-select", style: { width: 'auto' }, disabled: running, value: comicRenderMode, onChange: (e) => setComicRenderMode(e.target.value === 'single-shot' ? 'single-shot' : 'stitch'), children: [jsxRuntime.jsx("option", { value: "stitch", children: "\u9AD8\u6E05\u9010\u683C\u7CBE\u7ED8 + \u81EA\u52A8\u6392\u7248\u62FC\u9875\uFF08\u63A8\u8350 \u00B7 \u6700\u6E05\u6670\uFF09" }), jsxRuntime.jsxs("option", { value: "single-shot", children: ["\u6781\u901F\u5355\u56FE\u76F4\u51FA ", panelCount, " \u683C\uFF081 \u6B21\u51FA\u56FE\u6700\u5FEB\uFF09"] })] })] }), comicRenderMode === 'stitch' && (jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 14, fontSize: 12.5 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx(Toggle, { checked: showCaptions, disabled: running, onChange: setShowCaptions }), jsxRuntime.jsx("span", { children: "\u6BCF\u683C\u4E2D\u6587\u5B57\u5E55" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx(Toggle, { checked: showNumbers, disabled: running, onChange: setShowNumbers }), jsxRuntime.jsx("span", { children: "\u663E\u793A\u683C\u53F7" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx(Toggle, { checked: keepSinglePanels, disabled: running, onChange: setKeepSinglePanels }), jsxRuntime.jsx("span", { children: "\u540C\u65F6\u4FDD\u7559\u5355\u683C\u539F\u56FE" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx("span", { children: "\u7EB8\u9762\uFF1A" }), jsxRuntime.jsx(Button, { variant: comicTheme === 'light' ? 'primary' : 'ghost', size: "sm", disabled: running, onClick: () => setComicTheme('light'), children: "\u6F2B\u753B\u767D\u5E95" }), jsxRuntime.jsx(Button, { variant: comicTheme === 'dark' ? 'primary' : 'ghost', size: "sm", disabled: running, onClick: () => setComicTheme('dark'), children: "\u6697\u9ED1\u6620\u753B" })] }), jsxRuntime.jsx("input", { className: "tv3-input", style: { width: 200 }, disabled: running, placeholder: "\u6F2B\u753B\u9875\u9876\u6807\u9898\uFF08\u53EF\u9009\uFF09", value: comicTitle, onChange: (e) => setComicTitle(e.target.value) })] })), jsxRuntime.jsx("div", { className: mode === 'grid9' ? 'tv3-comfy-panel-grid-3' : 'tv3-comfy-panel-grid-2', children: panels.map((p, idx) => (jsxRuntime.jsxs("div", { className: "tv3-comfy-panel-box", children: [jsxRuntime.jsx("div", { className: "tv3-row-between", children: jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u7B2C ", idx + 1, " \u683C"] }) }), jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 3, disabled: running, value: p.prompt, placeholder: "\u8BE5\u683C\u753B\u9762\u63CF\u8FF0\u2026", onChange: (e) => {
                                            const val = e.target.value;
                                            setPanels((prev) => prev.map((item, i) => (i === idx ? { ...item, prompt: val } : item)));
                                        } }), comicRenderMode === 'stitch' && showCaptions && (jsxRuntime.jsx("input", { className: "tv3-input", disabled: running, value: p.caption, placeholder: "\u8BE5\u683C\u4E2D\u6587\u5B57\u5E55\uFF08\u7559\u7A7A\u5219\u4E0D\u663E\u793A\uFF09", onChange: (e) => {
                                            const val = e.target.value;
                                            setPanels((prev) => prev.map((item, i) => (i === idx ? { ...item, caption: val } : item)));
                                        } }))] }, idx))) })] })), (progressText || results.length > 0) && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }, children: [progressText && (jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("span", { style: { fontSize: 12.5, fontWeight: 500 }, children: progressText }), progressTotal > 0 && (jsxRuntime.jsxs(Badge, { tone: running ? 'brand' : 'success', children: [progressDone, " / ", progressTotal] }))] })), results.length > 0 && (jsxRuntime.jsx("div", { className: "tv3-comfy-result-grid", children: results.map((img) => (jsxRuntime.jsxs("div", { className: "tv3-comfy-result-item", children: [jsxRuntime.jsx("img", { src: img.url, alt: "\u751F\u6210\u7ED3\u679C", className: "tv3-comfy-result-img" }), jsxRuntime.jsxs("div", { className: "tv3-field-hint", style: { padding: '4px 6px' }, children: [img.width, "\u00D7", img.height, img.seed ? ` · Seed ${img.seed}` : ' · 拼版整页'] })] }, img.id))) }))] }))] }) }));
}

/**
 * Safe Zero-Eval ST-Prompt-Template / TavernHelper EJS Evaluator.
 *
 * Evaluates `<%_ ... _%>`, `<% ... %>`, `<%= ... %>`, `<%- ... %>`, and `<%# ... %>`
 * blocks commonly embedded inside Chinese ST MVU character cards & worldbook entries
 * (such as `*_分阶段人设` using `getvar(...)`, `getwi(...)`, and `if / else if / else`).
 *
 * Hard security guarantee:
 *  - ZERO `eval`, ZERO `new Function`, ZERO `node:vm` — runs safely in both Node & Browser
 *    and passes every static security audit.
 *  - Bounded recursion (`MAX_INCLUDE_DEPTH = 5`) prevents circular `getwi()` loops.
 */
const MAX_INCLUDE_DEPTH = 5;
const MAX_TOKENS = 4096;
function isPlainObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function getByPath(root, rawPath) {
    if (!isPlainObj(root) || !rawPath)
        return undefined;
    // Support `a.b.c`, `a['b'][0].c`, `a["b"]`
    const parts = [];
    let i = 0;
    while (i < rawPath.length) {
        if (rawPath[i] === '.') {
            i++;
            continue;
        }
        if (rawPath[i] === '[') {
            const close = rawPath.indexOf(']', i + 1);
            if (close < 0)
                break;
            let key = rawPath.slice(i + 1, close).trim();
            if ((key.startsWith("'") && key.endsWith("'")) || (key.startsWith('"') && key.endsWith('"'))) {
                key = key.slice(1, -1);
            }
            if (key)
                parts.push(key);
            i = close + 1;
            continue;
        }
        let j = i;
        while (j < rawPath.length && rawPath[j] !== '.' && rawPath[j] !== '[')
            j++;
        const seg = rawPath.slice(i, j).trim();
        if (seg)
            parts.push(seg);
        i = j;
    }
    let cur = root;
    for (const seg of parts) {
        if (cur === null || cur === undefined)
            return undefined;
        if (Array.isArray(cur)) {
            const idx = Number(seg);
            if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length)
                return undefined;
            cur = cur[idx];
        }
        else if (typeof cur === 'object') {
            if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype')
                return undefined;
            cur = cur[seg];
        }
        else {
            return undefined;
        }
    }
    return cur;
}
function resolveGetVar(rawPath, defaultVal, localScope, ctx) {
    const path = String(rawPath ?? '').trim();
    if (!path)
        return defaultVal;
    // 1. Local EJS scope
    if (Object.prototype.hasOwnProperty.call(localScope, path)) {
        return localScope[path];
    }
    const fromLocal = getByPath(localScope, path);
    if (fromLocal !== undefined)
        return fromLocal;
    // 2. Session variables (try exact path, stripped `stat_data.` prefix, and added `stat_data.` prefix)
    const vars = ctx.variables;
    if (vars) {
        const direct = getByPath(vars, path);
        if (direct !== undefined)
            return direct;
        if (path.startsWith('stat_data.')) {
            const stripped = getByPath(vars, path.slice('stat_data.'.length));
            if (stripped !== undefined)
                return stripped;
        }
        else if (path === 'stat_data') {
            return isPlainObj(vars.stat_data) ? vars.stat_data : vars;
        }
        else {
            const nested = getByPath(vars, `stat_data.${path}`);
            if (nested !== undefined)
                return nested;
        }
    }
    // 3. Macro variables (`{{setvar}}`)
    if (ctx.macroVars) {
        const mv = ctx.macroVars.get(path);
        if (mv !== undefined)
            return mv;
    }
    return defaultVal;
}
function resolveGetWi(bookArg, entryArg, ctx, depth) {
    if (depth >= MAX_INCLUDE_DEPTH)
        return '';
    const books = ctx.worldbooks;
    if (!books || books.length === 0)
        return '';
    // Support both `getwi(bookName, entryName)` and single-arg `getwi(entryName)`
    let bookFilter = '';
    let entryName = '';
    if (entryArg === undefined) {
        entryName = String(bookArg ?? '').trim();
    }
    else {
        bookFilter = bookArg === null || bookArg === undefined ? '' : String(bookArg).trim();
        entryName = String(entryArg ?? '').trim();
    }
    if (!entryName)
        return '';
    const findIn = (candidates) => {
        const lowerTarget = entryName.toLowerCase();
        for (const b of candidates) {
            for (const e of b.entries) {
                if (e.name.trim() === entryName || e.name.trim().toLowerCase() === lowerTarget) {
                    return evaluateEjsTemplateInternal(e.content, ctx, depth + 1);
                }
            }
        }
        return null;
    };
    if (bookFilter) {
        const lowerBook = bookFilter.toLowerCase();
        const matchingBooks = books.filter((b) => b.name.trim().toLowerCase() === lowerBook || b.name.toLowerCase().includes(lowerBook));
        const hit = findIn(matchingBooks);
        if (hit !== null)
            return hit;
    }
    return findIn(books) ?? '';
}
const MULTI_OPS = ['===', '!==', '==', '!=', '>=', '<=', '&&', '||', '??', '?.'];
function tokenizeExpr(src) {
    const out = [];
    let i = 0;
    while (i < src.length && out.length < MAX_TOKENS) {
        const ch = src[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        // Line comment
        if (ch === '/' && src[i + 1] === '/') {
            const nl = src.indexOf('\n', i + 2);
            i = nl < 0 ? src.length : nl + 1;
            continue;
        }
        // Block comment
        if (ch === '/' && src[i + 1] === '*') {
            const end = src.indexOf('*/', i + 2);
            i = end < 0 ? src.length : end + 2;
            continue;
        }
        // String literal ('...', "...", `...`)
        if (ch === "'" || ch === '"' || ch === '`') {
            const quote = ch;
            let j = i + 1;
            let buf = '';
            while (j < src.length) {
                const c = src[j];
                if (c === '\\' && j + 1 < src.length) {
                    const nx = src[j + 1];
                    if (nx === 'n')
                        buf += '\n';
                    else if (nx === 'r')
                        buf += '\r';
                    else if (nx === 't')
                        buf += '\t';
                    else
                        buf += nx;
                    j += 2;
                    continue;
                }
                if (c === quote) {
                    j++;
                    break;
                }
                buf += c;
                j++;
            }
            out.push({ kind: 'str', val: buf });
            i = j;
            continue;
        }
        // Number literal
        if (/\d/.test(ch) || (ch === '.' && /\d/.test(src[i + 1] || ''))) {
            let j = i;
            while (j < src.length && /[\d.]/.test(src[j]))
                j++;
            out.push({ kind: 'num', val: src.slice(i, j) });
            i = j;
            continue;
        }
        // Multi-char operators
        let matchedMulti = '';
        for (const op of MULTI_OPS) {
            if (src.startsWith(op, i)) {
                matchedMulti = op;
                break;
            }
        }
        if (matchedMulti) {
            out.push({ kind: 'op', val: matchedMulti });
            i += matchedMulti.length;
            continue;
        }
        // Single-char operators & punctuation
        if ('+-*/%><!?:='.includes(ch)) {
            out.push({ kind: 'op', val: ch });
            i++;
            continue;
        }
        if ('()[]{},.;'.includes(ch)) {
            out.push({ kind: 'punc', val: ch });
            i++;
            continue;
        }
        // Identifier (supports ASCII + CJK + `_` + `$`)
        let j = i;
        while (j < src.length &&
            !/[\s+\-*/%><!?:=()[\]{},.;'"`&|]/.test(src[j])) {
            j++;
        }
        if (j > i) {
            out.push({ kind: 'id', val: src.slice(i, j) });
            i = j;
        }
        else {
            i++;
        }
    }
    out.push({ kind: 'eof', val: '' });
    return out;
}
function evalExpression(src, rt) {
    const toks = tokenizeExpr(src);
    let pos = 0;
    const peek = () => toks[pos] ?? { kind: 'eof', val: '' };
    const next = () => toks[pos++] ?? { kind: 'eof', val: '' };
    const match = (kind, val) => {
        const t = peek();
        if (t.kind === kind && (val === undefined || t.val === val)) {
            pos++;
            return true;
        }
        return false;
    };
    const parseTernary = () => {
        const cond = parseNullish();
        if (match('op', '?')) {
            const whenTrue = parseTernary();
            match('op', ':');
            const whenFalse = parseTernary();
            return cond ? whenTrue : whenFalse;
        }
        return cond;
    };
    const parseNullish = () => {
        let left = parseOr();
        while (match('op', '??')) {
            const right = parseOr();
            left = left !== null && left !== undefined ? left : right;
        }
        return left;
    };
    const parseOr = () => {
        let left = parseAnd();
        while (match('op', '||')) {
            const right = parseAnd();
            left = left || right;
        }
        return left;
    };
    const parseAnd = () => {
        let left = parseEq();
        while (match('op', '&&')) {
            const right = parseEq();
            left = left && right;
        }
        return left;
    };
    const parseEq = () => {
        let left = parseRel();
        while (peek().kind === 'op' && ['===', '!==', '==', '!='].includes(peek().val)) {
            const op = next().val;
            const right = parseRel();
            if (op === '===')
                left = left === right;
            else if (op === '!==')
                left = left !== right;
            // eslint-disable-next-line eqeqeq
            else if (op === '==')
                left = left == right;
            // eslint-disable-next-line eqeqeq
            else
                left = left != right;
        }
        return left;
    };
    const parseRel = () => {
        let left = parseAdd();
        while (peek().kind === 'op' && ['>=', '<=', '>', '<'].includes(peek().val)) {
            const op = next().val;
            const right = parseAdd();
            const l = Number(left);
            const r = Number(right);
            if (op === '>=')
                left = l >= r;
            else if (op === '<=')
                left = l <= r;
            else if (op === '>')
                left = l > r;
            else
                left = l < r;
        }
        return left;
    };
    const parseAdd = () => {
        let left = parseMul();
        while (peek().kind === 'op' && (peek().val === '+' || peek().val === '-')) {
            const op = next().val;
            const right = parseMul();
            if (op === '+') {
                left = typeof left === 'string' || typeof right === 'string'
                    ? `${String(left ?? '')}${String(right ?? '')}`
                    : Number(left) + Number(right);
            }
            else {
                left = Number(left) - Number(right);
            }
        }
        return left;
    };
    const parseMul = () => {
        let left = parseUnary();
        while (peek().kind === 'op' && (peek().val === '*' || peek().val === '/' || peek().val === '%')) {
            const op = next().val;
            const right = parseUnary();
            if (op === '*')
                left = Number(left) * Number(right);
            else if (op === '/')
                left = Number(right) === 0 ? 0 : Number(left) / Number(right);
            else
                left = Number(right) === 0 ? 0 : Number(left) % Number(right);
        }
        return left;
    };
    const parseUnary = () => {
        if (match('op', '!'))
            return !parseUnary();
        if (match('op', '-'))
            return -Number(parseUnary());
        if (match('op', '+'))
            return Number(parseUnary());
        if (match('id', 'typeof'))
            return typeof parseUnary();
        return parsePostfix();
    };
    const callSafeMethod = (recv, method, args) => {
        if (typeof recv === 'string') {
            if (method === 'includes')
                return recv.includes(String(args[0] ?? ''));
            if (method === 'startsWith')
                return recv.startsWith(String(args[0] ?? ''));
            if (method === 'endsWith')
                return recv.endsWith(String(args[0] ?? ''));
            if (method === 'trim')
                return recv.trim();
            if (method === 'toLowerCase')
                return recv.toLowerCase();
            if (method === 'toUpperCase')
                return recv.toUpperCase();
            if (method === 'indexOf')
                return recv.indexOf(String(args[0] ?? ''));
            if (method === 'slice')
                return recv.slice(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1]));
            if (method === 'split')
                return recv.split(String(args[0] ?? ''));
        }
        if (Array.isArray(recv)) {
            if (method === 'includes')
                return recv.includes(args[0]);
            if (method === 'join')
                return recv.join(args[0] === undefined ? ',' : String(args[0]));
            if (method === 'slice')
                return recv.slice(Number(args[0] ?? 0), args[1] === undefined ? undefined : Number(args[1]));
            if (method === 'indexOf')
                return recv.indexOf(args[0]);
        }
        if (recv === Math) {
            const nums = args.map(Number);
            if (method === 'floor')
                return Math.floor(nums[0] ?? 0);
            if (method === 'ceil')
                return Math.ceil(nums[0] ?? 0);
            if (method === 'round')
                return Math.round(nums[0] ?? 0);
            if (method === 'abs')
                return Math.abs(nums[0] ?? 0);
            if (method === 'min')
                return Math.min(...nums);
            if (method === 'max')
                return Math.max(...nums);
        }
        return undefined;
    };
    const parseArgs = () => {
        const args = [];
        if (!match('punc', ')')) {
            while (peek().kind !== 'eof') {
                args.push(parseTernary());
                if (!match('punc', ','))
                    break;
            }
            match('punc', ')');
        }
        return args;
    };
    const parsePostfix = () => {
        let val = parsePrimary();
        let parent = undefined;
        let lastProp = '';
        while (true) {
            if (match('punc', '.') || match('op', '?.')) {
                const propTok = next();
                const prop = propTok.val;
                if (prop === '__proto__' || prop === 'constructor' || prop === 'prototype') {
                    val = undefined;
                    parent = undefined;
                    lastProp = '';
                    continue;
                }
                parent = val;
                lastProp = prop;
                if (val === null || val === undefined) {
                    val = undefined;
                }
                else if (typeof val === 'string' && prop === 'length') {
                    val = val.length;
                }
                else if (Array.isArray(val) && prop === 'length') {
                    val = val.length;
                }
                else if (typeof val === 'object') {
                    val = val[prop];
                }
                else {
                    val = undefined;
                }
                continue;
            }
            if (match('punc', '[')) {
                const key = parseTernary();
                match('punc', ']');
                parent = val;
                lastProp = String(key ?? '');
                if (lastProp === '__proto__' || lastProp === 'constructor' || lastProp === 'prototype') {
                    val = undefined;
                }
                else if (Array.isArray(val)) {
                    val = val[Number(key)];
                }
                else if (isPlainObj(val)) {
                    val = val[lastProp];
                }
                else {
                    val = undefined;
                }
                continue;
            }
            if (match('punc', '(')) {
                const args = parseArgs();
                if (typeof val === 'function') {
                    val = val(...args);
                }
                else if (parent !== undefined && lastProp) {
                    val = callSafeMethod(parent, lastProp, args);
                }
                else {
                    val = undefined;
                }
                parent = undefined;
                lastProp = '';
                continue;
            }
            break;
        }
        return val;
    };
    const parsePrimary = () => {
        const t = peek();
        if (t.kind === 'num') {
            next();
            return Number(t.val);
        }
        if (t.kind === 'str') {
            next();
            return t.val;
        }
        if (t.kind === 'id') {
            next();
            if (t.val === 'true')
                return true;
            if (t.val === 'false')
                return false;
            if (t.val === 'null')
                return null;
            if (t.val === 'undefined')
                return undefined;
            if (t.val === 'Math')
                return Math;
            if (t.val === 'Number')
                return (x) => Number(x);
            if (t.val === 'String')
                return (x) => String(x ?? '');
            if (t.val === 'Boolean')
                return (x) => Boolean(x);
            if (t.val === 'parseInt')
                return (x, r) => parseInt(String(x ?? ''), r === undefined ? 10 : Number(r));
            if (t.val === 'parseFloat')
                return (x) => parseFloat(String(x ?? ''));
            if (t.val === 'getvar' || t.val === 'getVar') {
                return (p, def) => resolveGetVar(p, def, rt.localScope, rt.ctx);
            }
            if (t.val === 'hasvar' || t.val === 'hasVar') {
                return (p) => resolveGetVar(p, undefined, rt.localScope, rt.ctx) !== undefined;
            }
            if (t.val === 'setvar' || t.val === 'setVar') {
                return (k, v) => {
                    const key = String(k ?? '').trim();
                    if (key) {
                        rt.localScope[key] = v;
                        if (rt.ctx.macroVars && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
                            rt.ctx.macroVars.set(key, String(v));
                        }
                    }
                    return '';
                };
            }
            if (t.val === 'getwi' || t.val === 'getWi') {
                return (book, entry) => resolveGetWi(book, entry, rt.ctx, rt.depth);
            }
            if (Object.prototype.hasOwnProperty.call(rt.localScope, t.val)) {
                return rt.localScope[t.val];
            }
            if (t.val === 'stat_data') {
                return resolveGetVar('stat_data', {}, rt.localScope, rt.ctx);
            }
            if (t.val === 'char')
                return rt.ctx.charName ?? '';
            if (t.val === 'user')
                return rt.ctx.userName ?? '';
            return resolveGetVar(t.val, undefined, rt.localScope, rt.ctx);
        }
        if (match('punc', '(')) {
            const inner = parseTernary();
            match('punc', ')');
            return inner;
        }
        if (match('punc', '[')) {
            const arr = [];
            if (!match('punc', ']')) {
                while (peek().kind !== 'eof') {
                    arr.push(parseTernary());
                    if (!match('punc', ','))
                        break;
                }
                match('punc', ']');
            }
            return arr;
        }
        next();
        return undefined;
    };
    return parseTernary();
}
function stripJsComments(code) {
    let out = '';
    let i = 0;
    let quote = '';
    while (i < code.length) {
        const ch = code[i];
        if (quote) {
            out += ch;
            if (ch === '\\' && i + 1 < code.length) {
                out += code[i + 1];
                i += 2;
                continue;
            }
            if (ch === quote)
                quote = '';
            i++;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            quote = ch;
            out += ch;
            i++;
            continue;
        }
        if (ch === '/' && code[i + 1] === '/') {
            const nl = code.indexOf('\n', i + 2);
            i = nl < 0 ? code.length : nl;
            continue;
        }
        if (ch === '/' && code[i + 1] === '*') {
            const end = code.indexOf('*/', i + 2);
            i = end < 0 ? code.length : end + 2;
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}
function extractParenExpr(s, openIdx) {
    if (s[openIdx] !== '(')
        return null;
    let depth = 0;
    let quote = '';
    for (let i = openIdx; i < s.length; i++) {
        const ch = s[i];
        if (quote) {
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === quote)
                quote = '';
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            quote = ch;
            continue;
        }
        if (ch === '(')
            depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0) {
                return { expr: s.slice(openIdx + 1, i), endIdx: i };
            }
        }
    }
    return null;
}
function isActive(stack) {
    return stack.length === 0 ? true : stack[stack.length - 1].currentActive;
}
function execCodeBlock(rawCode, stack, rt, output) {
    const code = stripJsComments(rawCode).trim();
    if (!code)
        return;
    let i = 0;
    while (i < code.length) {
        while (i < code.length && /[\s;]/.test(code[i]))
            i++;
        if (i >= code.length)
            break;
        const rest = code.slice(i);
        // 1. `} else if (...) {`
        const elseIfLead = /^\}\s*else\s+if\s*\(/.exec(rest);
        if (elseIfLead) {
            const openIdx = i + elseIfLead[0].length - 1;
            const paren = extractParenExpr(code, openIdx);
            if (paren) {
                const frame = stack[stack.length - 1];
                if (frame) {
                    if (frame.parentActive && !frame.branchMatched) {
                        const cond = Boolean(evalExpression(paren.expr, rt));
                        frame.currentActive = cond;
                        if (cond)
                            frame.branchMatched = true;
                    }
                    else {
                        frame.currentActive = false;
                    }
                }
                i = paren.endIdx + 1;
                while (i < code.length && /\s/.test(code[i]))
                    i++;
                if (code[i] === '{')
                    i++;
                continue;
            }
        }
        // 2. `} else {`
        const elseLead = /^\}\s*else\s*\{/.exec(rest);
        if (elseLead) {
            const frame = stack[stack.length - 1];
            if (frame) {
                frame.currentActive = frame.parentActive && !frame.branchMatched;
                frame.branchMatched = true;
            }
            i += elseLead[0].length;
            continue;
        }
        // 3. Closing `}`
        if (rest[0] === '}') {
            if (stack.length > 0)
                stack.pop();
            i++;
            continue;
        }
        // 4. `if (...) {`
        const ifLead = /^if\s*\(/.exec(rest);
        if (ifLead) {
            const openIdx = i + ifLead[0].length - 1;
            const paren = extractParenExpr(code, openIdx);
            if (paren) {
                const parentActive = isActive(stack);
                const cond = parentActive ? Boolean(evalExpression(paren.expr, rt)) : false;
                stack.push({
                    parentActive,
                    branchMatched: cond,
                    currentActive: cond,
                });
                i = paren.endIdx + 1;
                while (i < code.length && /\s/.test(code[i]))
                    i++;
                if (code[i] === '{')
                    i++;
                continue;
            }
        }
        // 5. Regular statement up to `;`, newline, or `}`
        let j = i;
        let quote = '';
        let pDepth = 0;
        let bDepth = 0;
        while (j < code.length) {
            const ch = code[j];
            if (quote) {
                if (ch === '\\') {
                    j += 2;
                    continue;
                }
                if (ch === quote)
                    quote = '';
                j++;
                continue;
            }
            if (ch === "'" || ch === '"' || ch === '`') {
                quote = ch;
                j++;
                continue;
            }
            if (ch === '(')
                pDepth++;
            else if (ch === ')')
                pDepth = Math.max(0, pDepth - 1);
            else if (ch === '[')
                bDepth++;
            else if (ch === ']')
                bDepth = Math.max(0, bDepth - 1);
            else if (pDepth === 0 && bDepth === 0 && (ch === ';' || ch === '\n' || ch === '}')) {
                break;
            }
            j++;
        }
        const stmt = code.slice(i, j).trim();
        i = code[j] === '}' ? j : j + 1;
        if (!stmt || !isActive(stack))
            continue;
        // Variable declaration: `const/let/var name = expr`
        const decl = /^(?:const|let|var)\s+([A-Za-z_$\u4e00-\u9fff][A-Za-z0-9_$\u4e00-\u9fff]*)\s*=\s*([\s\S]+)$/.exec(stmt);
        if (decl?.[1] && decl[2]) {
            rt.localScope[decl[1]] = evalExpression(decl[2], rt);
            continue;
        }
        // Assignment: `name = expr` (exclude `==`, `!=`, `<=`, `>=`)
        const assign = /^([A-Za-z_$\u4e00-\u9fff][A-Za-z0-9_$\u4e00-\u9fff]*)\s*=(?!=)\s*([\s\S]+)$/.exec(stmt);
        if (assign?.[1] && assign[2]) {
            rt.localScope[assign[1]] = evalExpression(assign[2], rt);
            continue;
        }
        // `print(...)` / `echo(...)` / `setvar(...)` / `getwi(...)` expression statement
        const printCall = /^(?:print|echo)\s*\(([\s\S]+)\)$/.exec(stmt);
        if (printCall?.[1]) {
            const val = evalExpression(printCall[1], rt);
            if (val !== null && val !== undefined)
                output.push(String(val));
            continue;
        }
        // Evaluate standalone expression for side effects (e.g. `setvar(...)`)
        evalExpression(stmt, rt);
    }
}
const EJS_TAG_RE = /<%([_=\-#]?)\s*([\s\S]*?)([_-]?)%>/g;
function evaluateEjsTemplateInternal(text, ctx, depth) {
    const src = String(text ?? '');
    if (!src.includes('<%'))
        return src;
    const rt = {
        localScope: {},
        ctx,
        depth,
    };
    const stack = [];
    const output = [];
    EJS_TAG_RE.lastIndex = 0;
    let cursor = 0;
    let trimNextLeadingNewline = false;
    let m;
    while ((m = EJS_TAG_RE.exec(src)) !== null) {
        let literal = src.slice(cursor, m.index);
        const openFlag = m[1] ?? '';
        const inner = m[2] ?? '';
        const closeFlag = m[3] ?? '';
        if (trimNextLeadingNewline) {
            literal = literal.replace(/^[ \t]*\r?\n/, '');
            trimNextLeadingNewline = false;
        }
        if (openFlag === '_') {
            literal = literal.replace(/[ \t]+$/, '');
        }
        if (literal && isActive(stack)) {
            output.push(literal);
        }
        if (openFlag === '#') ;
        else if (openFlag === '=' || openFlag === '-') {
            if (isActive(stack)) {
                const val = evalExpression(inner.trim(), rt);
                if (val !== null && val !== undefined) {
                    output.push(String(val));
                }
            }
        }
        else {
            // Code block (`<%` or `<%_`): also handle `<%_= expr _%>` / `<%_- expr _%>`
            const exprPrefix = /^([=-])\s*([\s\S]+)$/.exec(inner.trim());
            if (exprPrefix?.[2]) {
                if (isActive(stack)) {
                    const val = evalExpression(exprPrefix[2].trim(), rt);
                    if (val !== null && val !== undefined) {
                        output.push(String(val));
                    }
                }
            }
            else {
                execCodeBlock(inner, stack, rt, output);
            }
        }
        if (closeFlag === '_' || closeFlag === '-') {
            trimNextLeadingNewline = true;
        }
        cursor = m.index + m[0].length;
    }
    let tail = src.slice(cursor);
    if (trimNextLeadingNewline) {
        tail = tail.replace(/^[ \t]*\r?\n/, '');
    }
    if (tail && isActive(stack)) {
        output.push(tail);
    }
    return output.join('').replace(/\n{3,}/g, '\n\n');
}
/**
 * Evaluate SillyTavern Prompt-Template / TavernHelper EJS blocks (`<%_ ... _%>`,
 * `<%= ... %>`, `<%- ... %>`, `<% ... %>`) safely with zero `eval`.
 * Returns the original string untouched if no `<%` tags exist.
 */
function evaluateEjsTemplate(text, ctx = {}) {
    return evaluateEjsTemplateInternal(text, ctx, 0);
}

/**
 * Unified Worldbook (Lorebook) v2 Engine.
 *
 * Handles:
 *  - Normalization of ST character_book (map or array entries), legacy tavern-v2 groups, and v3 Worldbook objects
 *  - Entry selection: constant entries + keys ∪ keywords union matching + selective secondaryKeys + order sorting
 *  - Single, unambiguous trigger mode ('keyword' | 'full')
 */
/** Inline chain-of-thought / hidden-scratchpad blocks that must never trigger lore or leak back to AI. */
const HIDDEN_BLOCK_RE = /<(think_nya~?|report_nya~?|think|thinking|thought|cot|analysis|reasoning|scratchpad|inner|VariableThink|draft_notes|思考|内心独白)(?=[\s/>])[^>]*>[\s\S]*?<\/\1>/gi;
/** Prefill-opened thinking prefix (no opening `<think>`, ends with `</think>` / `</thinking>`). */
const ORPHAN_PREFILL_THINK_RE = /^(?![\s\S]*?<think(?:ing)?(?=[\s/>]))[\s\S]*?<\/think(?:ing)?>/i;
/**
 * ST SPreset / CatGodML / Clewd internal control markers that are meant to be
 * consumed by ST extensions and must NEVER leak raw into plain-text prompts or lore scans.
 *
 * Matches:
 *  - `<<<|catgodml|...>>>` (including directives containing `|` or `<tag>` inside)
 *  - `<|sep|>`, `<|merge|>`, `<|no-trans|>` and similar `<|...|>` short control tokens
 *  - `<run_tool_replacement>`
 *  - `<regex order=N>"/...":"..."</regex>` Clewd/SPreset prompt-level regex directives
 */
const PRESET_CONTROL_MARKUP_RE = /<<<\|[\s\S]*?>>>|<\|[^|>\n]{1,40}\|>|<run_tool_replacement>|<regex(?:\s+[^>]*)?>[\s\S]*?<\/regex>/gi;
/**
 * Strip hidden reasoning and ST markup from a message before keyword matching or history replay.
 * Also handles prefill-opened `...思考...</think>` prefixes and trailing `<!--</think>-->` markers.
 */
function stripScanNoise(text) {
    return String(text || '')
        .replace(HIDDEN_BLOCK_RE, ' ')
        .replace(ORPHAN_PREFILL_THINK_RE, ' ')
        .replace(/<!--\s*<\/think>\s*-->/gi, ' ')
        .replace(PRESET_CONTROL_MARKUP_RE, ' ')
        .replace(/\u0000/g, ' ');
}

/**
 * Unified System Prompt Builder.
 *
 * Single deterministic assembly point for `tavern:core` and `tavern:nsfw`.
 * Guarantees:
 *  - Every output string passes through `sanitizePromptText` (zero bare `{{user}}` crashes)
 *  - Clear section separation and exact character + token breakdown for UI diagnostics
 *  - NSFW prompt slot is strictly OFF unless user explicitly enables AND supplies text
 *  - Persona splicing respects `none` | `before` | `after` | `depth` (0..4)
 */
/** Rough mixed CJK/Latin token estimate (~1.8 chars/token for Chinese-heavy RP). */
function estimateTokens(text) {
    if (!text)
        return 0;
    let cjk = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0x4e00 && code <= 0x9fff)
            cjk++;
    }
    const other = text.length - cjk;
    return Math.ceil(cjk * 0.65 + other * 0.28);
}

const QUICK_SNIPPETS = [
    {
        label: '慢节奏细节',
        text: '放慢叙事节奏，重点刻画角色微表情、肢体动作、环境光影与对话留白，不要急于跳过当前场景。',
    },
    {
        label: '推进剧情',
        text: '本回合主动推进剧情发展，引入一个自然的新变数、伏笔或角色互动契机，避免原地踏步。',
    },
    {
        label: '强性格口吻',
        text: '严格贴合 {{char}} 的固有性格、说话习惯与立场反应，避免温和讨好或偏离人设。',
    },
    {
        label: '紧凑对话',
        text: '以自然干练的对白与简短动作描写为主，减少冗长心理独白与重复总结。',
    },
];
const QUICK_DEPTHS = [0, 1, 2, 4, 6];
const POSITION_LABELS$1 = {
    'post-history': '文末（对话后）',
    'in-chat': '对话内深度',
    'before-prompt': '前置（设定开头）',
};
function SidebarAuthorNotePanel({ binding, experimentalRequestRewrite, saving, onSave, }) {
    const baseText = binding.authorNote || '';
    const baseEnabled = binding.authorNoteEnabled !== false;
    const basePos = binding.authorNotePosition === 'in-chat' || binding.authorNotePosition === 'before-prompt'
        ? binding.authorNotePosition
        : 'post-history';
    const baseDepth = typeof binding.authorNoteDepth === 'number' && Number.isFinite(binding.authorNoteDepth)
        ? Math.min(Math.max(Math.round(binding.authorNoteDepth), 0), 20)
        : 2;
    const baseRole = binding.authorNoteRole === 'user' || binding.authorNoteRole === 'assistant'
        ? binding.authorNoteRole
        : 'system';
    const [text, setText] = react.useState(baseText);
    const [enabled, setEnabled] = react.useState(baseEnabled);
    const [position, setPosition] = react.useState(basePos);
    const [depth, setDepth] = react.useState(baseDepth);
    const [role, setRole] = react.useState(baseRole);
    react.useEffect(() => {
        setText(baseText);
        setEnabled(baseEnabled);
        setPosition(basePos);
        setDepth(baseDepth);
        setRole(baseRole);
    }, [binding.sessionId, binding.updatedAt, baseText, baseEnabled, basePos, baseDepth, baseRole]);
    const dirty = text !== baseText ||
        enabled !== baseEnabled ||
        position !== basePos ||
        depth !== baseDepth ||
        role !== baseRole;
    const isActive = enabled && text.trim().length > 0;
    const tokens = estimateTokens(text);
    const handleSave = () => {
        void onSave({
            authorNote: text,
            authorNoteEnabled: enabled,
            authorNotePosition: position,
            authorNoteDepth: Math.min(Math.max(Math.round(depth), 0), 20),
            authorNoteRole: role,
        });
    };
    const handleReset = () => {
        setText(baseText);
        setEnabled(baseEnabled);
        setPosition(basePos);
        setDepth(baseDepth);
        setRole(baseRole);
    };
    const appendSnippet = (snippet) => {
        setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${snippet}` : snippet));
        if (!enabled)
            setEnabled(true);
    };
    return (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx("span", { style: { fontSize: 12.5, fontWeight: 650 }, children: "\u4F5C\u8005\u6CE8\u91CA (Author's Note)" }), jsxRuntime.jsx(Badge, { tone: isActive ? 'success' : text.trim() ? 'warn' : 'neutral', children: isActive
                                            ? position === 'in-chat'
                                                ? `深度 ${depth}`
                                                : POSITION_LABELS$1[position]
                                            : text.trim()
                                                ? '已暂停'
                                                : '未填写' })] }), jsxRuntime.jsx(Toggle, { label: "\u542F\u7528\u4F5C\u8005\u6CE8\u91CA", checked: enabled, onChange: (next) => setEnabled(next) })] }), jsxRuntime.jsxs("div", { className: "tv3-field-hint", style: { margin: 0 }, children: ["\u4EC5\u5BF9\u5F53\u524D\u4F1A\u8BDD\u751F\u6548\uFF0C\u53EF\u968F\u65F6\u6682\u505C\u800C\u4E0D\u4E22\u6B63\u6587\uFF1B\u652F\u6301 ", jsxRuntime.jsx("code", { children: '{{char}}' }), "\u3001", jsxRuntime.jsx("code", { children: '{{user}}' }), " \u4E0E EJS \u6A21\u677F\u3002"] })] }), jsxRuntime.jsx(Field, { label: "\u5F53\u524D\u573A\u666F\u6307\u5BFC / \u6587\u98CE\u4E0E\u8282\u594F\u8981\u6C42", hint: text.trim() ? `约 ${text.length} 字 · ~${tokens} tokens · Ctrl+Enter 立即保存` : '留空则不注入任何作者注释', children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 5, placeholder: "\u4F8B\uFF1A\u5F53\u524D\u5904\u4E8E\u96E8\u591C\u9152\u9986\u5BF9\u5CD9\u573A\u666F\uFF0C\u4FDD\u6301\u514B\u5236\u60AC\u7591\u6C1B\u56F4\uFF0C\u591A\u5199\u73AF\u5883\u7EC6\u8282\u4E0E\u89D2\u8272\u5FAE\u8868\u60C5\u2026", value: text, onChange: (e) => setText(e.target.value), onKeyDown: (e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && dirty && !saving) {
                            e.preventDefault();
                            handleSave();
                        }
                    } }) }), jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 6 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("span", { className: "tv3-section-label", style: { margin: 0 }, children: "\u5FEB\u6377\u8FFD\u52A0\u7247\u6BB5" }), text.trim().length > 0 && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => setText(''), children: "\u6E05\u7A7A\u6B63\u6587" }))] }), jsxRuntime.jsx("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6 }, children: QUICK_SNIPPETS.map((item) => (jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => appendSnippet(item.text), children: ["+ ", item.label] }, item.label))) })] }), jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsx("span", { style: { fontSize: 12.5, fontWeight: 600 }, children: "\u6CE8\u5165\u4F4D\u7F6E\u4E0E\u6DF1\u5EA6" }), jsxRuntime.jsx(Field, { label: "\u6CE8\u5165\u4F4D\u7F6E", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: position, onChange: (e) => setPosition(e.target.value), children: [jsxRuntime.jsx("option", { value: "post-history", children: "\u6587\u672B\uFF08\u5BF9\u8BDD\u4E4B\u540E\uFF0C\u7D27\u90BB\u751F\u6210\uFF09" }), jsxRuntime.jsx("option", { value: "in-chat", children: "\u5BF9\u8BDD\u5185\u6DF1\u5EA6\u6CE8\u5165\uFF08SillyTavern @D\uFF09" }), jsxRuntime.jsx("option", { value: "before-prompt", children: "\u524D\u7F6E\uFF08\u7CFB\u7EDF\u8BBE\u5B9A\u6700\u5F00\u5934\uFF09" })] }) }), position === 'in-chat' && (jsxRuntime.jsx(Field, { label: `注入深度：${depth}（0 = 最新消息之后，数值越大越靠前）`, hint: experimentalRequestRewrite
                            ? '已开启请求改写：将在发送请求时精准插入聊天历史倒数第 N 条位置。'
                            : '提示：未开启「实验性请求改写」时，深度注释仍会自动附于系统提示词尾部生效；如需精准插进历史轮次，请在工作台「写作预设」开启请求改写。', children: jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx("input", { type: "number", className: "tv3-input", style: { width: 72 }, min: 0, max: 20, value: depth, onChange: (e) => {
                                        const val = Number(e.target.value);
                                        setDepth(Number.isFinite(val) ? Math.min(Math.max(Math.round(val), 0), 20) : 0);
                                    } }), QUICK_DEPTHS.map((d) => (jsxRuntime.jsxs(Button, { variant: depth === d ? 'primary' : 'ghost', size: "sm", onClick: () => setDepth(d), children: ["D", d] }, d)))] }) })), jsxRuntime.jsx(Field, { label: "\u6D88\u606F\u89D2\u8272 (Role)", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: role, onChange: (e) => setRole(e.target.value), children: [jsxRuntime.jsx("option", { value: "system", children: "system\uFF08\u7CFB\u7EDF\u6307\u4EE4\uFF0C\u63A8\u8350\uFF09" }), jsxRuntime.jsx("option", { value: "user", children: "user\uFF08\u7528\u6237\u53E3\u543B\u63D0\u793A\uFF09" }), jsxRuntime.jsx("option", { value: "assistant", children: "assistant\uFF08\u52A9\u624B\u89C6\u89D2\u8865\u5145\uFF09" })] }) })] }), jsxRuntime.jsx(DirtyBar, { dirty: dirty, saving: saving, onSave: handleSave, onReset: handleReset })] }));
}

const QUICK_SIZES = [
    { label: '1:1', width: 1024, height: 1024 },
    { label: '竖版', width: 832, height: 1216 },
    { label: '横版', width: 1216, height: 832 },
];
function SidebarGalleryPanel({ sessionId, cardName, cardAppearance, comfy, }) {
    const store = useTavernStore();
    const images = store.galleries.get(sessionId) ?? [];
    const [prompt, setPrompt] = react.useState('');
    const [sizeIdx, setSizeIdx] = react.useState(0);
    const [qualityMode, setQualityMode] = react.useState(comfy?.workflowMode === 'qwen-image-2.1-standard' ? 'standard' : 'turbo');
    const [generating, setGenerating] = react.useState(false);
    const [generatingVideo, setGeneratingVideo] = react.useState(false);
    const [loadingList, setLoadingList] = react.useState(false);
    const [preview, setPreview] = react.useState(null);
    const [previewPanel, setPreviewPanel] = react.useState('none');
    const openPreview = (item, panel = 'none') => {
        setPreview(item);
        setPreviewPanel(panel);
    };
    react.useEffect(() => {
        setLoadingList(true);
        void tavernStore.loadGallery(sessionId, false).finally(() => setLoadingList(false));
    }, [sessionId]);
    const selectedSize = QUICK_SIZES[sizeIdx] ?? {
        width: comfy?.width ?? 1024,
        height: comfy?.height ?? 1024,
    };
    const resolvedWorkflowMode = comfy?.workflowMode === 'custom'
        ? 'custom'
        : qualityMode === 'standard'
            ? 'qwen-image-2.1-standard'
            : 'qwen-image-2.1-turbo';
    const runGenerate = async (mode, customPrompt) => {
        if (mode === 'manual' && !(customPrompt ?? prompt).trim()) {
            tavernStore.toast('请输入画面描述，或点击「按最新剧情生图」', 'err');
            return;
        }
        setGenerating(true);
        try {
            const res = await api.generateComfyUiImage({
                sessionId,
                prompt: mode === 'manual' ? (customPrompt ?? prompt).trim() : undefined,
                workflowMode: resolvedWorkflowMode,
                width: selectedSize.width,
                height: selectedSize.height,
            });
            tavernStore.prependGalleryImage(sessionId, res.image);
            tavernStore.toast(`插图已生成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : 'ComfyUI 生图失败', 'err');
        }
        finally {
            setGenerating(false);
        }
    };
    const runTextToVideo = async () => {
        setGeneratingVideo(true);
        try {
            const res = await api.generateComfyUiVideo({
                sessionId,
                prompt: prompt.trim() || undefined,
                width: comfy?.videoWidth ?? 512,
                height: comfy?.videoHeight ?? 512,
                frames: comfy?.videoFrames ?? 49,
                steps: comfy?.videoSteps ?? 16,
                fps: comfy?.videoFps ?? 24,
            });
            tavernStore.prependGalleryImage(sessionId, res.video);
            setPreview(res.video);
            tavernStore.toast(`视频已生成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : 'ComfyUI 视频生成失败', 'err');
        }
        finally {
            setGeneratingVideo(false);
        }
    };
    const handleDelete = async (img) => {
        try {
            const res = await api.deleteSessionGalleryImage(sessionId, img.id);
            tavernStore.setGalleryImages(sessionId, res.images);
            if (preview?.id === img.id)
                setPreview(null);
            tavernStore.toast('已删除插图', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
        }
    };
    const enabled = comfy?.enabled === true;
    return (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [!enabled && (jsxRuntime.jsx("div", { className: "tv3-banner tv3-banner-warn", children: jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }, children: [jsxRuntime.jsx("span", { children: "\u5C1A\u672A\u542F\u7528\u672C\u5730 ComfyUI \u751F\u56FE\u5F00\u5173\uFF08\u4ECD\u53EF\u5148\u53BB\u5DE5\u4F5C\u53F0\u6D4B\u8BD5\u8FDE\u63A5\u5E76\u5F00\u542F\uFF09\u3002" }), jsxRuntime.jsx("div", { children: jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openWorkspaceTab('rules', 'comfyui'), children: [jsxRuntime.jsx(IconExternal, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6253\u5F00 ComfyUI \u914D\u7F6E" })] }) })] }) })), jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { flexWrap: 'wrap', gap: 6 }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 12.5 }, children: "\u672C\u5730 ComfyUI \u751F\u56FE / \u89C6\u9891" }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 4 }, children: [comfy?.workflowMode !== 'custom' && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx(Button, { variant: qualityMode === 'turbo' ? 'primary' : 'ghost', size: "sm", onClick: () => setQualityMode('turbo'), children: "8\u6B65\u6781\u901F" }), jsxRuntime.jsx(Button, { variant: qualityMode === 'standard' ? 'primary' : 'ghost', size: "sm", onClick: () => setQualityMode('standard'), children: "25\u6B65\u9AD8\u7CBE" })] })), QUICK_SIZES.map((s, idx) => (jsxRuntime.jsx(Button, { variant: sizeIdx === idx ? 'primary' : 'ghost', size: "sm", onClick: () => setSizeIdx(idx), children: s.label }, s.label)))] })] }), jsxRuntime.jsx(Field, { label: "\u81EA\u5B9A\u4E49\u753B\u9762\u63CF\u8FF0\uFF08\u4E2D\u6587\u76F4\u51FA\uFF09", hint: cardAppearance
                            ? `已自动关联「${cardName || '角色'}」外貌锚点`
                            : '可在角色卡编辑页填写「角色外貌锚点」锁定人物形象', children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 3, placeholder: "\u7559\u7A7A\u70B9\u51FB\u4E0B\u65B9\u300C\u6309\u6700\u65B0\u5267\u60C5\u751F\u56FE\u300D\uFF0C\u6216\u76F4\u63A5\u5199\u573A\u666F/\u6784\u56FE\u63CF\u8FF0\u2026", value: prompt, onChange: (e) => setPrompt(e.target.value) }) }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6 }, children: [jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: generating, onClick: () => void runGenerate(prompt.trim() ? 'manual' : 'latest'), children: [jsxRuntime.jsx(IconPlay, { size: 13 }), jsxRuntime.jsx("span", { children: prompt.trim() ? '按描述生图' : '按最新剧情生图' })] }), prompt.trim() && (jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", loading: generating, onClick: () => void runGenerate('latest'), children: jsxRuntime.jsx("span", { children: "\u6309\u6700\u65B0\u5267\u60C5\u751F\u56FE" }) })), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", disabled: generating, onClick: () => tavernStore.openIllustrateStudio({
                                    sessionId,
                                    initialMode: 'single',
                                }), children: jsxRuntime.jsx("span", { children: "\u9009\u6BB5 / \u6279\u91CF" }) }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", disabled: generating, onClick: () => tavernStore.openIllustrateStudio({
                                    sessionId,
                                    initialMode: 'grid4',
                                }), children: jsxRuntime.jsx("span", { children: "\u56DB\u683C\u6F2B\u753B" }) }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", disabled: generating, onClick: () => tavernStore.openIllustrateStudio({
                                    sessionId,
                                    initialMode: 'grid9',
                                }), children: jsxRuntime.jsx("span", { children: "\u4E5D\u683C\u6F2B\u753B" }) }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", loading: generatingVideo, disabled: generating, onClick: () => void runTextToVideo(), children: jsxRuntime.jsx("span", { children: generatingVideo ? '生成视频中…' : '文生视频' }) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => tavernStore.openWorkspaceTab('rules', 'comfyui'), children: jsxRuntime.jsx("span", { children: "\u914D\u7F6E" }) })] })] }), jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("span", { className: "tv3-section-label", style: { margin: 0 }, children: ["\u672C\u5C40\u63D2\u753B\u753B\u5ECA\uFF08", images.length, "\uFF09"] }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, loading: loadingList, title: "\u5237\u65B0\u753B\u5ECA", onClick: () => {
                            setLoadingList(true);
                            void tavernStore.loadGallery(sessionId, true).finally(() => setLoadingList(false));
                        }, children: jsxRuntime.jsx(IconRefresh, { size: 13 }) })] }), images.length === 0 ? (jsxRuntime.jsx(EmptyState, { title: "\u6682\u65E0\u63D2\u56FE", description: "\u70B9\u51FB\u4E0A\u65B9\u300C\u6309\u6700\u65B0\u5267\u60C5\u751F\u56FE\u300D\uFF0C\u6216\u5728\u804A\u5929\u56DE\u590D\u4E0B\u65B9\u70B9\u51FB\u300C\u751F\u6210\u672C\u8F6E\u63D2\u56FE\u300D\u3002" })) : (jsxRuntime.jsx("div", { className: "tv3-comfy-sidebar-grid", children: images.map((img) => {
                    const isVid = isVideoGalleryItem(img);
                    return (jsxRuntime.jsxs("div", { className: "tv3-comfy-thumb", children: [jsxRuntime.jsxs("div", { className: "tv3-comfy-thumb-wrap", onClick: () => openPreview(img, 'none'), children: [isVid ? (jsxRuntime.jsx("video", { src: img.url, muted: true, preload: "metadata", playsInline: true, className: "tv3-comfy-thumb-img" })) : (jsxRuntime.jsx("img", { src: img.url, alt: img.messageSnippet || '剧情插图', loading: "lazy", className: "tv3-comfy-thumb-img" })), isVid && jsxRuntime.jsx("span", { className: "tv3-comfy-video-tag", children: "\u89C6\u9891" })] }), jsxRuntime.jsxs("div", { className: "tv3-comfy-thumb-foot", children: [jsxRuntime.jsxs("span", { className: "tv3-comfy-thumb-meta", children: [img.width, "\u00D7", img.height, img.durationSec ? ` · ${img.durationSec.toFixed(1)}s` : ''] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 2 }, children: [!isVid && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", title: "\u5C40\u90E8\u4FEE\u56FE\uFF08\u4FEE\u624B\u4FEE\u811A/\u6539\u7EC6\u8282\uFF09", onClick: () => openPreview(img, 'edit'), children: "\u4FEE\u56FE" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", title: "Wan 2.2 \u56FE\u751F\u89C6\u9891", onClick: () => openPreview(img, 'video'), children: "\u8F6C\u89C6\u9891" })] })), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u5220\u9664", onClick: () => void handleDelete(img), children: jsxRuntime.jsx(IconTrash, { size: 12 }) })] })] })] }, img.id));
                }) })), jsxRuntime.jsx(GalleryMediaPreviewModal, { sessionId: sessionId, item: preview, initialPanel: previewPanel, comfy: comfy, busy: generating, onClose: () => {
                    setPreview(null);
                    setPreviewPanel('none');
                }, onSelectItem: (next) => {
                    setPreview(next);
                    setPreviewPanel('none');
                }, onDelete: handleDelete, onReroll: (item) => {
                    const text = item.messageSnippet || item.prompt;
                    setPreview(null);
                    setPreviewPanel('none');
                    void runGenerate('manual', text);
                } })] }));
}

function SidebarMemoryPanel({ greetings, safeGreetingIndex, hasInteractiveGreeting, onOpenInteractiveGreeting, onChangeGreetingIndex, onInsertGreeting, memoryItems, newMem, onChangeNewMem, onAddMemory, onDeleteMemory, summarizing, compacting, onSummarize, onCompactMemory, }) {
    return (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [greetings.length > 0 && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("span", { style: { fontSize: 12.5, fontWeight: 600 }, children: ["\u5F00\u573A\u767D\u5207\u6362\uFF08", safeGreetingIndex + 1, " / ", greetings.length, "\uFF09"] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [greetings.length > 1 && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u4E0A\u4E00\u6BB5\u5F00\u573A\u767D", title: "\u4E0A\u4E00\u6BB5\u5F00\u573A\u767D", onClick: () => onChangeGreetingIndex((safeGreetingIndex - 1 + greetings.length) % greetings.length), children: jsxRuntime.jsx(IconChevron, { size: 13, dir: "left" }) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u4E0B\u4E00\u6BB5\u5F00\u573A\u767D", title: "\u4E0B\u4E00\u6BB5\u5F00\u573A\u767D", onClick: () => onChangeGreetingIndex((safeGreetingIndex + 1) % greetings.length), children: jsxRuntime.jsx(IconChevron, { size: 13, dir: "right" }) })] })), hasInteractiveGreeting && onOpenInteractiveGreeting && (jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: onOpenInteractiveGreeting, children: [jsxRuntime.jsx(IconSparkles, { size: 12 }), jsxRuntime.jsx("span", { children: "\u4EA4\u4E92\u4E3B\u9875" })] })), jsxRuntime.jsxs(Button, { variant: hasInteractiveGreeting ? 'secondary' : 'primary', size: "sm", onClick: onInsertGreeting, children: [jsxRuntime.jsx(IconPlay, { size: 12 }), jsxRuntime.jsx("span", { children: "\u586B\u5165" })] })] })] }), greetings.length > 1 && (jsxRuntime.jsx("select", { className: "tv3-select", value: safeGreetingIndex, "aria-label": "\u76F4\u63A5\u9009\u62E9\u5F00\u573A\u767D", onChange: (e) => onChangeGreetingIndex(Number(e.target.value) || 0), children: greetings.map((raw, idx) => {
                            const preview = stripGreetingEnvelopes(raw).replace(/\s+/g, ' ').trim().slice(0, 28);
                            return (jsxRuntime.jsxs("option", { value: idx, children: [idx === 0 ? '#1 主开场' : `#${idx + 1} 备选`, preview ? ` · ${preview}` : ''] }, idx));
                        }) })), jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { maxHeight: 72, overflow: 'hidden' }, children: stripGreetingEnvelopes(greetings[safeGreetingIndex] ?? '').slice(0, 180) })] })), jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { flexWrap: 'wrap', gap: 6 }, children: [jsxRuntime.jsxs("span", { className: "tv3-section-label", style: { margin: 0 }, children: ["\u4F1A\u8BDD\u8BB0\u5FC6\uFF08", memoryItems.length, "\uFF09"] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [memoryItems.length >= 4 && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", loading: compacting, onClick: onCompactMemory, children: jsxRuntime.jsx("span", { children: "\u5408\u5E76\u65E7\u8BB0\u5FC6" }) })), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", loading: summarizing, onClick: onSummarize, children: [jsxRuntime.jsx(IconSparkles, { size: 13 }), jsxRuntime.jsx("span", { children: "AI \u603B\u7ED3\u5F53\u524D\u5267\u60C5" })] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx("input", { className: "tv3-input", style: { flex: 1 }, placeholder: "\u624B\u52A8\u8865\u5145\u4E00\u6761\u5267\u60C5\u8BB0\u5FC6\u2026", value: newMem, onChange: (e) => onChangeNewMem(e.target.value), onKeyDown: (e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                onAddMemory();
                            }
                        } }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: onAddMemory, children: [jsxRuntime.jsx(IconPlus, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6DFB\u52A0" })] })] }), memoryItems.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u6682\u65E0\u5267\u60C5\u8BB0\u5FC6\u3002" })) : (jsxRuntime.jsx("div", { className: "tv3-list", children: memoryItems.map((item) => (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '10px 12px' }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { marginBottom: 4 }, children: [jsxRuntime.jsx(Badge, { tone: item.source === 'summary' ? 'brand' : 'neutral', children: item.source === 'summary' ? 'AI 总结' : '手动记录' }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u5220\u9664\u8BB0\u5FC6", onClick: () => onDeleteMemory(item.id), children: jsxRuntime.jsx(IconTrash, { size: 13 }) })] }), jsxRuntime.jsx("div", { style: { fontSize: 12.5, lineHeight: 1.5, whiteSpace: 'pre-wrap' }, children: item.content })] }, item.id))) }))] }));
}

function SidebarPresetModulesPanel({ preset, disabledModuleIds, saving, onChangeDisabledIds, }) {
    const [expanded, setExpanded] = react.useState(false);
    const [query, setQuery] = react.useState('');
    const [previewId, setPreviewId] = react.useState(null);
    const disabledSet = react.useMemo(() => new Set(disabledModuleIds), [disabledModuleIds]);
    const filtered = react.useMemo(() => {
        if (!preset)
            return [];
        const q = query.trim().toLowerCase();
        if (!q)
            return preset.modules;
        return preset.modules.filter((m) => m.name.toLowerCase().includes(q) || m.content.toLowerCase().includes(q));
    }, [preset, query]);
    if (!preset) {
        return (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '10px 12px' }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("span", { style: { fontSize: 12.5, fontWeight: 600 }, children: "\u9884\u8BBE\u6761\u76EE\u7CBE\u7EC6\u5F00\u5173" }), jsxRuntime.jsx(Badge, { tone: "neutral", children: "\u672A\u7ED1\u5B9A\u9884\u8BBE" })] }), jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { marginTop: 4 }, children: "\u5728\u300C\u672C\u5BF9\u8BDD\u914D\u7F6E\u300D\u7ED1\u5B9A\u5199\u4F5C\u9884\u8BBE\u540E\uFF0C\u53EF\u5728\u6B64\u9010\u6761\u52FE\u9009/\u53D6\u6D88\u5355\u4E2A\u9884\u8BBE\u6761\u76EE\uFF0C\u65E0\u9700\u590D\u5236\u9884\u8BBE\u3002" })] }));
    }
    const libEnabledCount = preset.modules.filter((m) => m.enabled).length;
    const activeCount = preset.modules.filter((m) => m.enabled && !disabledSet.has(m.id)).length;
    const overriddenCount = preset.modules.filter((m) => m.enabled && disabledSet.has(m.id)).length;
    const handleToggle = (modId) => {
        if (saving)
            return;
        const exists = disabledSet.has(modId);
        const next = exists
            ? disabledModuleIds.filter((id) => id !== modId)
            : [...disabledModuleIds, modId];
        void onChangeDisabledIds(next);
    };
    const handleResetAll = () => {
        if (saving || disabledModuleIds.length === 0)
            return;
        void onChangeDisabledIds([]);
    };
    const handleDisableAll = () => {
        if (saving)
            return;
        const allEnabledIds = preset.modules.filter((m) => m.enabled).map((m) => m.id);
        void onChangeDisabledIds(allEnabledIds);
    };
    return (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { cursor: 'pointer' }, onClick: () => setExpanded((v) => !v), children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, minWidth: 0 }, children: [jsxRuntime.jsx(IconChevron, { size: 13, dir: expanded ? 'down' : 'right' }), jsxRuntime.jsxs("span", { style: { fontSize: 12.5, fontWeight: 650, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: ["\u9884\u8BBE\u6761\u76EE\uFF1A", preset.name] })] }), jsxRuntime.jsx("div", { className: "tv3-row", style: { gap: 4, flexShrink: 0 }, children: jsxRuntime.jsxs(Badge, { tone: overriddenCount > 0 ? 'warn' : 'brand', children: [activeCount, "/", libEnabledCount] }) })] }), expanded && (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx("input", { className: "tv3-input", style: { flex: 1, minWidth: 0 }, placeholder: `筛选 ${preset.modules.length} 条预设模块…`, value: query, onChange: (e) => setQuery(e.target.value) }), overriddenCount > 0 && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", disabled: saving, onClick: handleResetAll, children: "\u6062\u590D\u9ED8\u8BA4" })), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", disabled: saving, onClick: handleDisableAll, children: "\u5168\u505C" })] }), jsxRuntime.jsx("div", { className: "tv3-entry-checklist tv3-scroll", style: { maxHeight: 280 }, children: filtered.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { padding: '6px 4px' }, children: "\u672A\u627E\u5230\u5339\u914D\u7684\u9884\u8BBE\u6761\u76EE\u3002" })) : (filtered.map((mod) => {
                            const libDisabled = !mod.enabled;
                            const checked = mod.enabled && !disabledSet.has(mod.id);
                            const isPreview = previewId === mod.id;
                            return (jsxRuntime.jsxs("div", { children: [jsxRuntime.jsxs("div", { className: `tv3-entry-check-item ${libDisabled ? 'tv3-entry-check-disabled' : ''}`, children: [jsxRuntime.jsx("input", { type: "checkbox", className: "tv3-checkbox", checked: checked, disabled: libDisabled || saving, "aria-label": `本会话启用模块 ${mod.name || '未命名'}`, onChange: () => !libDisabled && handleToggle(mod.id) }), jsxRuntime.jsxs("span", { className: "tv3-entry-check-main", style: { cursor: 'pointer' }, onClick: () => setPreviewId(isPreview ? null : mod.id), children: [jsxRuntime.jsx("span", { className: "tv3-entry-check-name", children: mod.name || '未命名模块' }), mod.content.trim() && (jsxRuntime.jsx("span", { className: "tv3-entry-check-meta", children: mod.content.replace(/\s+/g, ' ').trim().slice(0, 44) }))] }), jsxRuntime.jsxs("span", { className: "tv3-entry-check-tags", children: [jsxRuntime.jsx(Badge, { tone: "neutral", children: mod.role }), libDisabled && jsxRuntime.jsx(Badge, { tone: "neutral", children: "\u5E93\u505C" })] })] }), isPreview && mod.content.trim() && (jsxRuntime.jsx("div", { className: "tv3-mod-preview-box tv3-scroll", children: mod.content }))] }, mod.id));
                        })) })] }))] }));
}

function formatShortVal(val) {
    if (val === undefined)
        return '∅';
    if (val === null)
        return 'null';
    if (typeof val === 'string')
        return val.length > 48 ? `${val.slice(0, 48)}…` : val;
    if (typeof val === 'number' || typeof val === 'boolean')
        return String(val);
    try {
        const s = JSON.stringify(val);
        return s.length > 56 ? `${s.slice(0, 56)}…` : s;
    }
    catch {
        return String(val);
    }
}
function JsonArrayInput({ value, disabled, onCommit, }) {
    const serialized = JSON.stringify(value);
    const [text, setText] = react.useState(serialized);
    const [invalid, setInvalid] = react.useState(false);
    react.useEffect(() => {
        setText(serialized);
        setInvalid(false);
    }, [serialized]);
    return (jsxRuntime.jsx("input", { disabled: disabled, className: "tv3-input tv3-var-input tv3-mono", title: invalid ? '请输入有效的 JSON 数组格式' : '编辑 JSON 数组，失焦生效', style: invalid ? { borderColor: 'var(--dsw-alias-state-error-primary)' } : undefined, value: text, onChange: (e) => {
            setText(e.target.value);
            try {
                JSON.parse(e.target.value);
                setInvalid(false);
            }
            catch {
                setInvalid(true);
            }
        }, onBlur: () => {
            try {
                const parsed = JSON.parse(text);
                setInvalid(false);
                if (JSON.stringify(parsed) !== serialized) {
                    onCommit(parsed);
                }
            }
            catch {
                setInvalid(true);
            }
        } }));
}
function VariableTreeNode({ obj, prefix, query, readOnly, onChangeLeaf, }) {
    const [collapsed, setCollapsed] = react.useState({});
    const entries = Object.entries(obj).filter(([k]) => !k.startsWith('$'));
    if (entries.length === 0) {
        return jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\uFF08\u7A7A\u5BF9\u8C61\uFF09" });
    }
    return (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 6 }, children: entries.map(([key, val]) => {
            const path = prefix ? `${prefix}.${key}` : key;
            const isPlain = val !== null && typeof val === 'object' && !Array.isArray(val);
            if (isPlain) {
                const childObj = val;
                if (query) {
                    const matchSelf = path.toLowerCase().includes(query);
                    const matchChild = JSON.stringify(childObj).toLowerCase().includes(query);
                    if (!matchSelf && !matchChild)
                        return null;
                }
                const isClosed = Boolean(collapsed[path]);
                return (jsxRuntime.jsxs("div", { className: "tv3-var-group", children: [jsxRuntime.jsxs("button", { type: "button", className: "tv3-var-group-hd", onClick: () => setCollapsed((prev) => ({ ...prev, [path]: !prev[path] })), children: [jsxRuntime.jsxs("span", { className: "tv3-row", style: { gap: 5 }, children: [jsxRuntime.jsx(IconChevron, { size: 13, dir: isClosed ? 'right' : 'down' }), jsxRuntime.jsx("span", { children: key })] }), jsxRuntime.jsx(Badge, { children: Object.keys(childObj).length })] }), !isClosed && (jsxRuntime.jsx("div", { className: "tv3-var-group-bd", children: jsxRuntime.jsx(VariableTreeNode, { obj: childObj, prefix: path, query: query, readOnly: readOnly, onChangeLeaf: onChangeLeaf }) }))] }, path));
            }
            if (query) {
                const hay = `${path} ${formatShortVal(val)}`.toLowerCase();
                if (!hay.includes(query))
                    return null;
            }
            return (jsxRuntime.jsxs("div", { className: "tv3-var-leaf", children: [jsxRuntime.jsx("span", { className: "tv3-var-key", title: path, children: key }), typeof val === 'boolean' ? (jsxRuntime.jsx(Toggle, { checked: val, disabled: readOnly, label: path, onChange: (next) => onChangeLeaf(path, next) })) : typeof val === 'number' ? (jsxRuntime.jsx("input", { type: "number", disabled: readOnly, className: "tv3-input tv3-var-input tv3-var-num", value: Number.isFinite(val) ? val : 0, onChange: (e) => {
                            const n = Number(e.target.value);
                            if (Number.isFinite(n))
                                onChangeLeaf(path, n);
                        } })) : Array.isArray(val) ? (jsxRuntime.jsx(JsonArrayInput, { value: val, disabled: readOnly, onCommit: (next) => onChangeLeaf(path, next) })) : (jsxRuntime.jsx("input", { disabled: readOnly, className: "tv3-input tv3-var-input tv3-var-str", value: String(val ?? ''), onChange: (e) => onChangeLeaf(path, e.target.value) }))] }, path));
        }) }));
}

function ExtensionSidebarSectionCard({ section, sessionId, detail, }) {
    const hostRef = react.useRef(null);
    react.useEffect(() => {
        const el = hostRef.current;
        if (!el)
            return;
        el.innerHTML = '';
        let dispose;
        try {
            dispose = section.render(el, { sessionId, detail });
        }
        catch (err) {
            el.textContent = `扩展面板渲染失败：${err instanceof Error ? err.message : String(err)}`;
        }
        return () => {
            try {
                if (typeof dispose === 'function')
                    dispose();
            }
            catch {
                // ignore
            }
            el.innerHTML = '';
        };
    }, [section, sessionId, detail]);
    return (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 10 }, children: [jsxRuntime.jsx("div", { className: "tv3-section-label", style: { marginTop: 0, marginBottom: 6 }, children: section.title }), jsxRuntime.jsx("div", { ref: hostRef })] }));
}
function RightSidebarTab({ sessionId }) {
    const { bootstrap } = useBootstrap();
    const { detail, loading, error, refresh } = useSessionDetail(sessionId);
    const extSnap = useClientExtensionsSnapshot();
    const stSnap = useStCompatSnapshot();
    const [tab, setTab] = react.useState('vars');
    const [enabling, setEnabling] = react.useState(false);
    // Variables state
    const [varQuery, setVarQuery] = react.useState('');
    const [snapshotId, setSnapshotId] = react.useState('live');
    const [varDraft, setVarDraft] = react.useState({});
    const [varDirty, setVarDirty] = react.useState(false);
    const [varSaving, setVarSaving] = react.useState(false);
    // Memory, rollback, archive & greeting state
    const [newMem, setNewMem] = react.useState('');
    const [summarizing, setSummarizing] = react.useState(false);
    const [compacting, setCompacting] = react.useState(false);
    const [rollingBack, setRollingBack] = react.useState(false);
    const [archiving, setArchiving] = react.useState(false);
    const [savingNote, setSavingNote] = react.useState(false);
    const [savingModules, setSavingModules] = react.useState(false);
    const [greetingIdx, setGreetingIdx] = react.useState(0);
    const archiveFileRef = react.useRef(null);
    react.useEffect(() => {
        if (detail?.variables?.state) {
            setVarDraft(deepClone(detail.variables.state));
            setVarDirty(false);
        }
    }, [detail?.sessionId, detail?.variables?.revision]);
    react.useEffect(() => {
        if (detail) {
            setGreetingIdx(detail.binding.greetingIndex ?? detail.defaultGreetingIndex ?? 0);
        }
    }, [detail?.sessionId, detail?.binding.greetingIndex, detail?.defaultGreetingIndex]);
    const snapshots = detail?.variables?.snapshots ?? [];
    const viewingSnapshot = react.useMemo(() => (snapshotId === 'live' ? null : snapshots.find((s) => s.id === snapshotId) ?? null), [snapshotId, snapshots]);
    const displayedVars = viewingSnapshot ? viewingSnapshot.state : varDraft;
    const displayedDiffs = viewingSnapshot
        ? viewingSnapshot.diffs
        : detail?.variables?.lastDiffs ?? [];
    const greetings = detail?.greetings ?? [];
    const safeGIdx = greetings.length > 0 ? ((greetingIdx % greetings.length) + greetings.length) % greetings.length : 0;
    const currentGreetingRaw = greetings[safeGIdx] ?? '';
    const interactiveGreeting = react.useMemo(() => {
        if (!detail?.binding.enabled || !currentGreetingRaw)
            return null;
        return resolveInteractiveGreeting(currentGreetingRaw, detail.activeRegexRules, {
            char: detail.card?.name || '角色',
            user: detail.persona?.name || '用户',
            persona: detail.persona?.description || '',
        });
    }, [
        detail?.binding.enabled,
        detail?.activeRegexRules,
        detail?.card?.name,
        detail?.persona?.name,
        detail?.persona?.description,
        currentGreetingRaw,
    ]);
    if (!sessionId) {
        return (jsxRuntime.jsx("div", { className: "tv3-sidebar", style: { padding: 16 }, children: jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconTavern, { size: 26 }), title: "\u672A\u9009\u62E9\u4F1A\u8BDD", description: "\u8FDB\u5165\u4EFB\u610F\u5BF9\u8BDD\u4F1A\u8BDD\u540E\uFF0C\u53EF\u5728\u6B64\u5B9E\u65F6\u67E5\u770B\u4E0E\u7F16\u8F91\u672C\u4F1A\u8BDD\u7684\u9152\u9986\u72B6\u6001\u4E0E\u53D8\u91CF\u8868\u3002" }) }));
    }
    const handleEnableSession = async () => {
        setEnabling(true);
        try {
            const updated = await api.updateSessionBinding(sessionId, {
                enabled: true,
                cardId: bootstrap?.config.defaultCardId ?? bootstrap?.cards[0]?.id ?? null,
                writingPresetId: bootstrap?.config.defaultWritingPresetId ?? null,
                personaId: bootstrap?.config.defaultPersonaId ?? null,
            });
            tavernStore.setSessionDetail(updated);
            tavernStore.toast('已在本会话启用酒馆模式', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '启用失败', 'err');
        }
        finally {
            setEnabling(false);
        }
    };
    if (!detail && loading) {
        return (jsxRuntime.jsx("div", { className: "tv3-sidebar", style: { padding: 16 }, children: jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconTavern, { size: 26 }), title: "\u6B63\u5728\u52A0\u8F7D\u9152\u9986\u72B6\u6001\u2026" }) }));
    }
    if (!detail && error) {
        return (jsxRuntime.jsx("div", { className: "tv3-sidebar", style: { padding: 16 }, children: jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconTavern, { size: 26 }), title: "\u8BFB\u53D6\u4F1A\u8BDD\u72B6\u6001\u5931\u8D25", description: error, action: jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => void refresh(), children: "\u91CD\u8BD5" }) }) }));
    }
    if (!detail?.binding.enabled) {
        return (jsxRuntime.jsx("div", { className: "tv3-sidebar", style: { padding: 16 }, children: jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconTavern, { size: 28 }), title: "\u672C\u4F1A\u8BDD\u5C1A\u672A\u542F\u7528\u9152\u9986", description: "\u542F\u7528\u540E\u5C06\u81EA\u52A8\u8DDF\u8E2A\u672C\u4F1A\u8BDD\u7684 MUV/ERA \u53D8\u91CF\u8868\u3001\u5F00\u573A\u767D\u3001\u8BB0\u5FC6\u603B\u7ED3\u4E0E\u72B6\u6001\u680F\u6E32\u67D3\u3002", action: jsxRuntime.jsxs("div", { className: "tv3-row", style: { justifyContent: 'center' }, children: [jsxRuntime.jsx(Button, { variant: "primary", size: "sm", loading: enabling, onClick: () => void handleEnableSession(), children: "\u5FEB\u6377\u542F\u7528" }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openBindingModal(sessionId), children: "\u9009\u62E9\u89D2\u8272\u5E76\u914D\u7F6E" })] }) }) }));
    }
    const handleLeafChange = (path, nextVal) => {
        setVarDraft((prev) => {
            const cloned = deepClone(prev);
            setAtPath(cloned, parsePathSegments(path), nextVal);
            return cloned;
        });
        setVarDirty(true);
    };
    const handleSaveVars = async () => {
        setVarSaving(true);
        try {
            const res = await api.editSessionVariables(sessionId, {
                mode: 'replace',
                state: varDraft,
                source: 'manual',
            });
            await refresh();
            pushVarsToSessionHuds(sessionId, res.variables.state);
            setVarDirty(false);
            tavernStore.toast('变量表已保存并同步到状态栏', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存变量失败', 'err');
        }
        finally {
            setVarSaving(false);
        }
    };
    const handleGenerateBlock = async () => {
        try {
            const res = await api.editSessionVariables(sessionId, { mode: 'generate', state: varDraft });
            const block = res.generatedBlock || '';
            if (!block) {
                tavernStore.toast('当前没有可生成的变量内容', 'info');
                return;
            }
            const inserted = tavernStore.deliverTextToComposer(block, sessionId);
            if (!inserted && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(block);
                tavernStore.toast('已复制 <UpdateVariable> 块到剪贴板', 'ok');
            }
            else {
                tavernStore.toast('已将 <UpdateVariable> 块填入输入框', 'ok');
            }
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '生成块失败', 'err');
        }
    };
    const handleResetVars = async () => {
        if (!window.confirm('确定将当前会话变量重置为角色卡初值？'))
            return;
        try {
            const res = await api.editSessionVariables(sessionId, { mode: 'reset' });
            await refresh();
            pushVarsToSessionHuds(sessionId, res.variables.state);
            setSnapshotId('live');
            tavernStore.toast('已重置为角色卡初值', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '重置失败', 'err');
        }
    };
    const handleRollbackSnapshot = async (targetId, floor) => {
        if (!window.confirm(`确定将当前会话变量回滚至「第 ${floor} 轮」检查点？（保留历史快照，可随时再次撤销）`)) {
            return;
        }
        setRollingBack(true);
        try {
            const res = await api.editSessionVariables(sessionId, { mode: 'rollback', snapshotId: targetId });
            await refresh();
            pushVarsToSessionHuds(sessionId, res.variables.state);
            setSnapshotId('live');
            tavernStore.toast(`已回滚变量至第 ${floor} 轮检查点`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '变量回滚失败', 'err');
        }
        finally {
            setRollingBack(false);
        }
    };
    const handleCompactMemory = async () => {
        if (!window.confirm('将较早的历史记忆合并压缩为 1 条总览（保留最新 2 条不动）？'))
            return;
        setCompacting(true);
        try {
            const res = await api.compactMemory(sessionId, { keepLatest: 2 });
            await refresh();
            tavernStore.toast(`已将 ${res.compactedCount} 条旧记忆合并为 1 条总览`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '合并旧记忆失败', 'err');
        }
        finally {
            setCompacting(false);
        }
    };
    const handleExportArchive = async () => {
        setArchiving(true);
        try {
            const archive = await api.exportSessionArchive(sessionId);
            const blob = new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `tavern-session-${sessionId.slice(0, 12)}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            tavernStore.toast('已导出本会话存档（绑定 + 变量 + 记忆）', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '导出会话存档失败', 'err');
        }
        finally {
            setArchiving(false);
        }
    };
    const handleImportArchive = async (file) => {
        setArchiving(true);
        try {
            const parsed = JSON.parse(await file.text());
            const res = await api.importSessionArchive(sessionId, { archive: parsed });
            tavernStore.setSessionDetail(res.detail);
            pushVarsToSessionHuds(sessionId, res.detail.variables.state);
            tavernStore.toast(res.warnings.length > 0
                ? `存档已恢复（提示：${res.warnings.join('；')}）`
                : '会话存档已完整恢复', res.warnings.length > 0 ? 'info' : 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '导入会话存档失败', 'err');
        }
        finally {
            setArchiving(false);
        }
    };
    const handleAddMemory = async () => {
        const content = newMem.trim();
        if (!content)
            return;
        try {
            await api.addMemory(sessionId, content);
            setNewMem('');
            await refresh();
            tavernStore.toast('已添加剧情记忆', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '添加记忆失败', 'err');
        }
    };
    const handleDeleteMemory = async (itemId) => {
        if (!window.confirm('确定删除这条剧情记忆？删除后不可恢复。'))
            return;
        try {
            await api.deleteMemory(sessionId, itemId);
            await refresh();
            tavernStore.toast('已删除剧情记忆', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除记忆失败', 'err');
        }
    };
    const handleSummarize = async () => {
        setSummarizing(true);
        try {
            await api.summarizeMemory(sessionId);
            await refresh();
            tavernStore.toast('AI 剧情记忆总结已生成', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : 'AI 总结失败', 'err');
        }
        finally {
            setSummarizing(false);
        }
    };
    const handleSaveAuthorNote = async (patch) => {
        setSavingNote(true);
        try {
            const updated = await api.updateSessionBinding(sessionId, patch);
            tavernStore.setSessionDetail(updated);
            tavernStore.toast('作者注释与注入设置已保存', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存作者注释失败', 'err');
        }
        finally {
            setSavingNote(false);
        }
    };
    const handleSavePresetModules = async (nextDisabledIds) => {
        setSavingModules(true);
        try {
            const updated = await api.updateSessionBinding(sessionId, {
                disabledWritingModuleIds: Array.from(new Set(nextDisabledIds)),
            });
            tavernStore.setSessionDetail(updated);
            tavernStore.toast('本会话预设条目已更新', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '更新预设条目失败', 'err');
        }
        finally {
            setSavingModules(false);
        }
    };
    const handleSelectGreetingIndex = async (nextIndex) => {
        setGreetingIdx(nextIndex);
        try {
            const updated = await api.updateSessionBinding(sessionId, { greetingIndex: nextIndex });
            tavernStore.setSessionDetail(updated);
        }
        catch {
            // keep local selection even if persistence fails transiently
        }
    };
    const handleOpenInteractiveGreeting = async () => {
        if (!interactiveGreeting)
            return;
        try {
            await api.prepareGreeting(sessionId, { index: safeGIdx, replace: false }).catch(() => null);
            const latestDetail = (await tavernStore.loadSession(sessionId, true).catch(() => null)) || detail;
            let closeModal = null;
            closeModal = openHudFloat(`${detail.card?.name || '角色'} · ${interactiveGreeting.title}`, interactiveGreeting.html, {
                sessionId,
                charName: detail.card?.name || '角色',
                userName: detail.persona?.name || '用户',
                initialVars: latestDetail?.variables?.state ?? detail.variables?.state ?? null,
                messageText: currentGreetingRaw,
                modal: true,
                subtitle: '填写开局设定并点击确认后，将自动填入下方输入框',
                onDelivered: () => {
                    closeModal?.();
                },
            });
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '打开交互主页失败', 'err');
        }
    };
    const handleInsertGreeting = async () => {
        try {
            const res = await api.prepareGreeting(sessionId, { index: safeGIdx, replace: false });
            const ok = tavernStore.deliverTextToComposer(res.text, sessionId);
            tavernStore.toast(ok ? `已填入第 ${safeGIdx + 1} 段开场白` : '填入失败', ok ? 'ok' : 'err');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '获取开场白失败', 'err');
        }
    };
    const stats = detail.promptPreview.stats;
    return (jsxRuntime.jsxs("div", { className: "tv3-sidebar", children: [jsxRuntime.jsxs("div", { className: "tv3-sidebar-head", children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { minWidth: 0 }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: detail.card?.name || '酒馆会话' }), jsxRuntime.jsx(Badge, { tone: "success", children: "\u5B9E\u65F6\u72B6\u6001" })] }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, loading: loading, title: "\u5237\u65B0", onClick: () => void refresh(), children: jsxRuntime.jsx(IconRefresh, { size: 14 }) })] }), jsxRuntime.jsx(PillTabs, { size: "sm", value: tab, onChange: setTab, items: [
                            { id: 'vars', label: '变量', icon: jsxRuntime.jsx(IconTable, { size: 13 }) },
                            {
                                id: 'note',
                                label: '调校',
                                icon: jsxRuntime.jsx(IconSparkles, { size: 13 }),
                                count: (detail.binding.authorNoteEnabled !== false && detail.binding.authorNote.trim()
                                    ? 1
                                    : 0) + (detail.binding.disabledWritingModuleIds?.length ? 1 : 0) || undefined,
                            },
                            { id: 'memory', label: '记忆', count: detail.memory.items.length },
                            { id: 'gallery', label: '插画/视频' },
                            { id: 'diag', label: '诊断' },
                        ] })] }), jsxRuntime.jsxs("div", { className: "tv3-sidebar-body", children: [tab === 'vars' && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx("input", { className: "tv3-input", style: { flex: 1, minWidth: 110 }, placeholder: "\u7B5B\u9009\u53D8\u91CF\u8DEF\u5F84\u6216\u503C\u2026", value: varQuery, onChange: (e) => setVarQuery(e.target.value) }), jsxRuntime.jsxs("select", { className: "tv3-select", style: { width: 'auto', maxWidth: 150 }, value: snapshotId, onChange: (e) => setSnapshotId(e.target.value), children: [jsxRuntime.jsxs("option", { value: "live", children: ["\u5F53\u524D\u5B9E\u65F6 (r", detail.variables.revision, ")"] }), snapshots
                                                .slice()
                                                .reverse()
                                                .map((snap) => (jsxRuntime.jsxs("option", { value: snap.id, children: ["\u7B2C ", snap.floor, " \u8F6E \u00B7 ", snap.source] }, snap.id)))] })] }), displayedDiffs.length > 0 && (jsxRuntime.jsxs("div", { className: "tv3-diff-box", children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("span", { style: { fontSize: 11.5, fontWeight: 650 }, children: viewingSnapshot ? `第 ${viewingSnapshot.floor} 轮变化` : '本轮变量变化' }), jsxRuntime.jsxs(Badge, { tone: "brand", children: [displayedDiffs.length, " \u9879"] })] }), displayedDiffs.slice(0, 12).map((d, i) => (jsxRuntime.jsxs("div", { className: "tv3-diff-item", children: [jsxRuntime.jsx(Badge, { tone: d.op === 'add' ? 'success' : d.op === 'remove' ? 'danger' : 'warn', children: d.op === 'add' ? '新增' : d.op === 'remove' ? '移除' : '变更' }), jsxRuntime.jsx("span", { className: "tv3-diff-path", children: d.path }), d.op !== 'add' && jsxRuntime.jsx("span", { className: "tv3-diff-before", children: formatShortVal(d.before) }), d.op === 'replace' && jsxRuntime.jsx("span", { children: "\u2192" }), d.op !== 'remove' && jsxRuntime.jsx("span", { className: "tv3-diff-after", children: formatShortVal(d.after) })] }, `${d.path}-${i}`)))] })), Object.keys(displayedVars).length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconTable, { size: 24 }), title: "\u6682\u65E0\u53D8\u91CF\u6570\u636E", description: "\u5F53\u89D2\u8272\u5361\u5305\u542B <initvar> \u6216\u56DE\u590D\u4E2D\u5305\u542B MVU/ERA/JSONPatch \u6307\u4EE4\u65F6\uFF0C\u53D8\u91CF\u5C06\u81EA\u52A8\u540C\u6B65\u81F3\u6B64\u3002" })) : (jsxRuntime.jsx(VariableTreeNode, { obj: displayedVars, prefix: "", query: varQuery.trim().toLowerCase(), readOnly: viewingSnapshot !== null, onChangeLeaf: handleLeafChange })), viewingSnapshot !== null && (jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-brand tv3-row-between", style: { marginTop: 4 }, children: [jsxRuntime.jsxs("span", { style: { fontSize: 12 }, children: ["\u6B63\u5728\u9884\u89C8\u7B2C ", viewingSnapshot.floor, " \u8F6E\u5FEB\u7167\uFF08", viewingSnapshot.source, "\uFF09"] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx(Button, { variant: "primary", size: "sm", loading: rollingBack, onClick: () => void handleRollbackSnapshot(viewingSnapshot.id, viewingSnapshot.floor), children: "\u56DE\u6EDA\u81F3\u6B64\u68C0\u67E5\u70B9" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => setSnapshotId('live'), children: "\u8FD4\u56DE\u5B9E\u65F6" })] })] })), viewingSnapshot === null && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { paddingTop: 4 }, children: [jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => void handleGenerateBlock(), children: "\u751F\u6210 <UpdateVariable> \u5757" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => void handleResetVars(), children: "\u91CD\u7F6E\u521D\u503C" })] }), jsxRuntime.jsx(DirtyBar, { dirty: varDirty, saving: varSaving, onSave: () => void handleSaveVars(), onReset: () => {
                                            if (detail?.variables?.state) {
                                                setVarDraft(deepClone(detail.variables.state));
                                            }
                                            setVarDirty(false);
                                        } })] }))] })), tab === 'note' && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx(SidebarAuthorNotePanel, { binding: detail.binding, experimentalRequestRewrite: bootstrap?.config.experimentalRequestRewrite === true, saving: savingNote, onSave: handleSaveAuthorNote }), jsxRuntime.jsx(SidebarPresetModulesPanel, { preset: detail.binding.writingPresetId
                                    ? (bootstrap?.presets ?? []).find((p) => p.id === detail.binding.writingPresetId) ??
                                        detail.writingPreset
                                    : null, disabledModuleIds: detail.binding.disabledWritingModuleIds ?? [], saving: savingModules, onChangeDisabledIds: handleSavePresetModules })] })), tab === 'memory' && (jsxRuntime.jsx(SidebarMemoryPanel, { greetings: greetings, safeGreetingIndex: safeGIdx, hasInteractiveGreeting: Boolean(interactiveGreeting), onOpenInteractiveGreeting: () => void handleOpenInteractiveGreeting(), onChangeGreetingIndex: (idx) => void handleSelectGreetingIndex(idx), onInsertGreeting: () => void handleInsertGreeting(), memoryItems: detail.memory.items, newMem: newMem, onChangeNewMem: setNewMem, onAddMemory: () => void handleAddMemory(), onDeleteMemory: (id) => void handleDeleteMemory(id), summarizing: summarizing, compacting: compacting, onSummarize: () => void handleSummarize(), onCompactMemory: () => void handleCompactMemory() })), tab === 'gallery' && (jsxRuntime.jsx(SidebarGalleryPanel, { sessionId: sessionId, cardName: detail.card?.name, cardAppearance: detail.card?.appearancePrompt, comfy: bootstrap?.config.comfyui })), tab === 'diag' && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { marginBottom: 4 }, children: [jsxRuntime.jsx("span", { style: { fontSize: 12.5, fontWeight: 600 }, children: "\u672C\u4F1A\u8BDD\u88C5\u914D" }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openBindingModal(sessionId), children: "\u66F4\u6539\u7ED1\u5B9A" })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u89D2\u8272\u5361" }), jsxRuntime.jsx("span", { className: "tv3-meter-val", children: detail.card?.name || '未绑定' })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u5199\u4F5C\u9884\u8BBE" }), jsxRuntime.jsx("span", { className: "tv3-meter-val", children: detail.writingPreset?.name || '未绑定' })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u73A9\u5BB6\u4EBA\u8BBE" }), jsxRuntime.jsx("span", { className: "tv3-meter-val", children: detail.persona?.name || '默认用户' })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u751F\u6548\u4E16\u754C\u4E66" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [detail.worldbooks.length, " \u672C"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u751F\u6548\u6B63\u5219\u811A\u672C" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [detail.activeRegexRules.length, " \u6761"] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { marginBottom: 8 }, children: [jsxRuntime.jsx("span", { style: { fontSize: 12.5, fontWeight: 600 }, children: "\u7CFB\u7EDF\u63D0\u793A\u8BCD\u9884\u7B97" }), jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u7EA6 ", stats.estimatedTokens, " tokens"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-rows", children: [jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u89D2\u8272\u8BBE\u5B9A" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.card, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u4E16\u754C\u4E66" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.worldbook, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u5199\u4F5C\u9884\u8BBE" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.writingPreset, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u53D8\u91CF + \u8BB0\u5FC6" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.variables + stats.memory, " \u5B57"] })] }), stats.authorNote > 0 && (jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u4F5C\u8005\u6CE8\u91CA" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.authorNote, " \u5B57"] })] })), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u603B\u8BA1" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.totalChars, " \u5B57"] })] })] })] }), jsxRuntime.jsx(Field, { label: "\u5FEB\u901F\u5BFC\u822A\u4E0E\u8DE8\u7AEF\u4F1A\u8BDD\u5B58\u6863", children: jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6 }, children: [jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openWorkspaceTab('inspector'), children: [jsxRuntime.jsx(IconInspect, { size: 13 }), jsxRuntime.jsx("span", { children: "\u8BF7\u6C42\u900F\u89C6\u53F0" })] }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openWorkspaceTab('cards'), children: [jsxRuntime.jsx(IconExternal, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6253\u5F00\u5DE5\u4F5C\u53F0" })] }), jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", loading: archiving, onClick: () => void handleExportArchive(), children: [jsxRuntime.jsx(IconDownload, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5BFC\u51FA\u5B58\u6863" })] }), jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", loading: archiving, onClick: () => archiveFileRef.current?.click(), children: [jsxRuntime.jsx(IconUpload, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5BFC\u5165\u5B58\u6863" })] }), jsxRuntime.jsx("input", { ref: archiveFileRef, type: "file", accept: ".json,application/json", style: { display: 'none' }, onChange: (e) => {
                                                const file = e.target.files?.[0];
                                                e.target.value = '';
                                                if (file)
                                                    void handleImportArchive(file);
                                            } })] }) })] })), (stSnap.stExtensions.some((e) => e.enabled) || stSnap.scriptButtons.length > 0) && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { marginTop: 10 }, children: [jsxRuntime.jsxs("div", { className: "tv3-card-head", children: [jsxRuntime.jsx("span", { className: "tv3-card-title", children: "ST \u6269\u5C55\u4E0E\u811A\u672C\u5FEB\u6377\u680F" }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => stCompatRuntime.openDrawer(), children: "\u6253\u5F00\u6269\u5C55\u9762\u677F" })] }), stSnap.scriptButtons.length > 0 && (jsxRuntime.jsx("div", { className: "tv3-card-body", style: { display: 'flex', flexWrap: 'wrap', gap: 6 }, children: stSnap.scriptButtons.map((btn) => (jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", title: `脚本：${btn.scriptName}`, onClick: () => stCompatRuntime.triggerScriptButton(btn.scriptId, btn.name), children: btn.name }, `${btn.scriptId}:${btn.name}`))) }))] })), extSnap.sidebarSections.length > 0 && (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }, children: clientExtensionRuntime.getOrderedSidebarSections().map((sec) => (jsxRuntime.jsx(ExtensionSidebarSectionCard, { section: sec, sessionId: sessionId, detail: detail }, sec.id))) }))] })] }));
}

function SessionContextDiagnostics({ detail, enabled, isDraftDirty, }) {
    const stats = detail.promptPreview.stats;
    const tokenPct = stats ? Math.min(100, Math.round((stats.estimatedTokens / 16000) * 100)) : 0;
    return (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("span", { className: "tv3-card-title", children: "\u672C\u8F6E\u4E0A\u4E0B\u6587\u8BCA\u65AD" }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [isDraftDirty && jsxRuntime.jsx(Badge, { tone: "warn", children: "\u6539\u52A8\u672A\u4FDD\u5B58\uFF0C\u4FDD\u5B58\u540E\u5237\u65B0\u8BCA\u65AD" }), jsxRuntime.jsx(Badge, { tone: enabled ? 'success' : 'neutral', children: enabled ? '生效中' : '未启用' })] })] }), jsxRuntime.jsx("div", { className: "tv3-meter-bar", children: jsxRuntime.jsx("div", { className: "tv3-meter-fill", style: { width: `${tokenPct}%` } }) }), jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { fontSize: 12, marginBottom: 10 }, children: [jsxRuntime.jsxs("span", { children: ["\u603B\u5B57\u7B26\uFF1A", stats?.totalChars ?? 0] }), jsxRuntime.jsxs("strong", { children: ["\u7EA6 ", stats?.estimatedTokens ?? 0, " tokens"] })] }), stats && (jsxRuntime.jsxs("div", { className: "tv3-meter-rows", children: [jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u89D2\u8272\u5361" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.card, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u73A9\u5BB6\u4EBA\u8BBE" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.persona, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u4E16\u754C\u4E66" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.worldbook, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u5199\u4F5C\u9884\u8BBE" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.writingPreset, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u8BB0\u5FC6\u603B\u7ED3" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.memory, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u5B9E\u65F6\u53D8\u91CF" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.variables, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u98CE\u683C\u4E0E\u7EA6\u675F" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.style, " \u5B57"] })] }), jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u4F5C\u8005\u6CE8\u91CA" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.authorNote, " \u5B57"] })] }), stats.nsfw > 0 && (jsxRuntime.jsxs("div", { className: "tv3-meter-row", children: [jsxRuntime.jsx("span", { children: "\u81EA\u5B9A\u4E49\u63D0\u793A\u6BB5" }), jsxRuntime.jsxs("span", { className: "tv3-meter-val", children: [stats.nsfw, " \u5B57"] })] }))] })), stats && stats.matchedWorldbookEntries.length > 0 && (jsxRuntime.jsxs("div", { style: { marginTop: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-field-hint", style: { marginBottom: 6 }, children: ["\u5DF2\u547D\u4E2D\u7684\u4E16\u754C\u4E66\u8BCD\u6761\uFF08", stats.matchedWorldbookEntries.length, "\uFF09"] }), jsxRuntime.jsx("div", { className: "tv3-chip-list", children: stats.matchedWorldbookEntries.slice(0, 16).map((name, i) => (jsxRuntime.jsx(Badge, { tone: "neutral", children: name }, `${name}-${i}`))) })] }))] }), detail.promptPreview.cardSection && (jsxRuntime.jsx(CollapsibleCard, { title: "\u539F\u59CB\u7CFB\u7EDF\u63D0\u793A\u8BCD\u9884\u89C8", children: jsxRuntime.jsxs("pre", { className: "tv3-code-pre", children: [detail.promptPreview.cardSection, detail.promptPreview.nsfwSection
                            ? `\n\n--- [自定义提示段] ---\n\n${detail.promptPreview.nsfwSection}`
                            : ''] }) }))] }));
}

function PresetModulePickerCard({ preset, disabledModSet, onToggleModule, onSetAllModules, }) {
    const [expanded, setExpanded] = react.useState(false);
    const [modSearch, setModSearch] = react.useState('');
    const [previewModId, setPreviewModId] = react.useState(null);
    const filteredModules = react.useMemo(() => {
        const q = modSearch.trim().toLowerCase();
        if (!q)
            return preset.modules;
        return preset.modules.filter((m) => m.name.toLowerCase().includes(q) || m.content.toLowerCase().includes(q));
    }, [preset, modSearch]);
    const activeModuleCount = preset.modules.filter((m) => m.enabled && !disabledModSet.has(m.id)).length;
    return (jsxRuntime.jsxs("div", { className: "tv3-picker-card tv3-picker-card-on", children: [jsxRuntime.jsxs("div", { className: "tv3-picker-head", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, minWidth: 0 }, children: [jsxRuntime.jsx("span", { className: "tv3-picker-title", children: preset.name }), jsxRuntime.jsx(Badge, { tone: "brand", children: "\u5199\u4F5C\u9884\u8BBE" })] }), jsxRuntime.jsxs("button", { type: "button", className: "tv3-picker-expand-btn", "aria-expanded": expanded, onClick: () => setExpanded((v) => !v), children: [jsxRuntime.jsxs("span", { children: ["\u8C03\u6574\u672C\u5BF9\u8BDD\u6A21\u5757 (\u542F\u7528 ", activeModuleCount, " / \u603B ", preset.modules.length, ")"] }), jsxRuntime.jsx(IconChevron, { size: 13, dir: expanded ? 'down' : 'right' })] })] }), expanded && (jsxRuntime.jsx("div", { className: "tv3-picker-body", children: preset.modules.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { padding: '4px 2px' }, children: "\u6B64\u5199\u4F5C\u9884\u8BBE\u6682\u65E0\u63D0\u793A\u8BCD\u6A21\u5757\u3002" })) : (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-picker-toolbar", children: [preset.modules.length > 8 ? (jsxRuntime.jsx("input", { className: "tv3-input tv3-picker-search", placeholder: `筛选 ${preset.modules.length} 条模块…`, value: modSearch, onChange: (e) => setModSearch(e.target.value) })) : (jsxRuntime.jsx("span", { className: "tv3-field-hint", children: "\u9010\u6761\u52FE\u9009\u672C\u5BF9\u8BDD\u542F\u7528\u7684\u6A21\u5757\uFF08\u4E0D\u4FEE\u6539\u5168\u5C40\u7D20\u6750\u5E93\uFF09" })), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 4, flexShrink: 0 }, children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => onSetAllModules(preset, true), children: "\u5168\u9009" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => onSetAllModules(preset, false), children: "\u5168\u4E0D\u9009" })] })] }), jsxRuntime.jsx("div", { className: "tv3-entry-checklist tv3-scroll", children: filteredModules.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { padding: '6px 4px' }, children: "\u672A\u627E\u5230\u5339\u914D\u7684\u6A21\u5757\u3002" })) : (filteredModules.map((mod) => {
                                const libDisabled = !mod.enabled;
                                const modChecked = mod.enabled && !disabledModSet.has(mod.id);
                                const isPreviewing = previewModId === mod.id;
                                return (jsxRuntime.jsxs("div", { children: [jsxRuntime.jsxs("div", { className: `tv3-entry-check-item ${libDisabled ? 'tv3-entry-check-disabled' : ''}`, children: [jsxRuntime.jsx("input", { type: "checkbox", className: "tv3-checkbox", checked: modChecked, disabled: libDisabled, "aria-label": `启用模块 ${mod.name || '未命名模块'}`, onChange: () => !libDisabled && onToggleModule(mod.id) }), jsxRuntime.jsxs("span", { className: "tv3-entry-check-main", style: { cursor: 'pointer' }, onClick: () => setPreviewModId(isPreviewing ? null : mod.id), children: [jsxRuntime.jsx("span", { className: "tv3-entry-check-name", children: mod.name || '未命名模块' }), mod.content.trim() && (jsxRuntime.jsx("span", { className: "tv3-entry-check-meta", children: mod.content.replace(/\s+/g, ' ').trim().slice(0, 52) }))] }), jsxRuntime.jsxs("span", { className: "tv3-entry-check-tags", children: [jsxRuntime.jsx(Badge, { tone: "neutral", children: mod.role }), libDisabled && jsxRuntime.jsx(Badge, { tone: "neutral", children: "\u5E93\u5185\u505C\u7528" }), mod.content.trim() && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => setPreviewModId(isPreviewing ? null : mod.id), children: isPreviewing ? '收起' : '查看' }))] })] }), isPreviewing && mod.content.trim() && (jsxRuntime.jsx("div", { className: "tv3-mod-preview-box tv3-scroll", children: mod.content }))] }, mod.id));
                            })) })] })) }))] }));
}
function WorldbookPickerSection({ worldbooks, selectedWorldbookIds, activeCard, isEntryDisabled, onToggleWorldbook, onToggleEntry, onSetAllEntries, }) {
    const [expandedWbIds, setExpandedWbIds] = react.useState({});
    const [wbSearch, setWbSearch] = react.useState({});
    return (jsxRuntime.jsx(Field, { label: "\u4E16\u754C\u4E66\u4E0E\u6761\u76EE\u9009\u62E9", hint: "\u52FE\u9009\u672C\u5BF9\u8BDD\u8981\u6302\u8F7D\u7684\u4E16\u754C\u4E66\uFF08\u652F\u6301\u72EC\u7ACB\u5E93\u4E0E\u89D2\u8272\u5185\u5D4C\uFF09\uFF1B\u5C55\u5F00\u53EF\u63A7\u5236\u5355\u6761\u6761\u76EE\u5728\u672C\u5BF9\u8BDD\u5185\u7684\u542F\u505C\u3002", extra: jsxRuntime.jsxs(Badge, { tone: "neutral", children: ["\u5DF2\u9009 ", selectedWorldbookIds.length, " / ", worldbooks.length, " \u672C"] }), children: worldbooks.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u7D20\u6750\u5E93\u6682\u65E0\u4E16\u754C\u4E66\uFF0C\u53EF\u5728\u300C\u9152\u9986\u5DE5\u4F5C\u53F0 \u2192 \u4E16\u754C\u4E66\u300D\u4E2D\u5BFC\u5165\u6216\u65B0\u5EFA\u3002" })) : (jsxRuntime.jsx("div", { className: "tv3-picker-list", children: worldbooks.map((wb) => {
                const checked = selectedWorldbookIds.includes(wb.id);
                const isActiveEmb = Boolean(activeCard?.embeddedWorldbookId && wb.id === activeCard.embeddedWorldbookId);
                const expanded = Boolean(expandedWbIds[wb.id]);
                const totalEntryCount = wb.entries.length;
                const activeEntryCount = wb.entries.filter((e) => e.enabled && !isEntryDisabled(wb.id, e.id)).length;
                const query = (wbSearch[wb.id] || '').trim().toLowerCase();
                const filteredEntries = query
                    ? wb.entries.filter((e) => e.name.toLowerCase().includes(query) ||
                        e.keys.some((k) => k.toLowerCase().includes(query)))
                    : wb.entries;
                return (jsxRuntime.jsxs("div", { className: `tv3-picker-card ${checked ? 'tv3-picker-card-on' : ''}`, children: [jsxRuntime.jsxs("div", { className: "tv3-picker-head", children: [jsxRuntime.jsxs("label", { className: "tv3-picker-check-label", children: [jsxRuntime.jsx("input", { type: "checkbox", className: "tv3-checkbox", checked: checked, onChange: () => onToggleWorldbook(wb.id) }), jsxRuntime.jsx("span", { className: "tv3-picker-title", children: wb.name }), isActiveEmb ? (jsxRuntime.jsx(Badge, { tone: "brand", children: "\u5185\u5D4C" })) : wb.source === 'embedded' ? (jsxRuntime.jsx(Badge, { tone: "neutral", children: "\u5185\u5D4C" })) : (jsxRuntime.jsx(Badge, { tone: "neutral", children: "\u5E93" }))] }), checked ? (jsxRuntime.jsxs("button", { type: "button", className: "tv3-picker-expand-btn", "aria-expanded": expanded, onClick: () => setExpandedWbIds((prev) => ({ ...prev, [wb.id]: !prev[wb.id] })), children: [jsxRuntime.jsxs("span", { children: [expanded ? '收起条目' : '展开条目', " (\u542F\u7528 ", activeEntryCount, " / \u603B ", totalEntryCount, ")"] }), jsxRuntime.jsx(IconChevron, { size: 13, dir: expanded ? 'down' : 'right' })] })) : (jsxRuntime.jsxs("span", { className: "tv3-field-hint", style: { flexShrink: 0 }, children: [totalEntryCount, " \u6761"] }))] }), checked && expanded && (jsxRuntime.jsx("div", { className: "tv3-picker-body", children: totalEntryCount === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { padding: '4px 2px' }, children: "\u6B64\u4E16\u754C\u4E66\u6682\u65E0\u6761\u76EE\u3002" })) : (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-picker-toolbar", children: [totalEntryCount > 8 ? (jsxRuntime.jsx("input", { className: "tv3-input tv3-picker-search", placeholder: `筛选 ${totalEntryCount} 条词条（名称或关键词）…`, value: wbSearch[wb.id] || '', onChange: (e) => setWbSearch((prev) => ({ ...prev, [wb.id]: e.target.value })) })) : (jsxRuntime.jsx("span", { className: "tv3-field-hint", children: "\u9010\u6761\u52FE\u9009\u672C\u5BF9\u8BDD\u542F\u7528\u7684\u8BCD\u6761\uFF08\u4E0D\u4FEE\u6539\u5168\u5C40\u7D20\u6750\u5E93\uFF09" })), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 4, flexShrink: 0 }, children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => onSetAllEntries(wb, true), children: "\u5168\u9009" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => onSetAllEntries(wb, false), children: "\u5168\u4E0D\u9009" })] })] }), jsxRuntime.jsx("div", { className: "tv3-entry-checklist tv3-scroll", children: filteredEntries.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { padding: '6px 4px' }, children: "\u672A\u627E\u5230\u5339\u914D\u7684\u8BCD\u6761\u3002" })) : (filteredEntries.map((entry) => {
                                            const libDisabled = !entry.enabled;
                                            const entryChecked = entry.enabled && !isEntryDisabled(wb.id, entry.id);
                                            return (jsxRuntime.jsxs("label", { className: `tv3-entry-check-item ${libDisabled ? 'tv3-entry-check-disabled' : ''}`, title: libDisabled
                                                    ? '该词条在世界书素材库中已关闭，如需启用请前往素材库开启'
                                                    : entry.keys.length > 0
                                                        ? `关键词：${entry.keys.join('、')}`
                                                        : entry.constant
                                                            ? '常驻词条'
                                                            : entry.name, children: [jsxRuntime.jsx("input", { type: "checkbox", className: "tv3-checkbox", checked: entryChecked, disabled: libDisabled, onChange: () => !libDisabled && onToggleEntry(wb.id, entry.id) }), jsxRuntime.jsxs("span", { className: "tv3-entry-check-main", children: [jsxRuntime.jsx("span", { className: "tv3-entry-check-name", children: entry.name || '未命名词条' }), entry.keys.length > 0 && (jsxRuntime.jsxs("span", { className: "tv3-entry-check-meta", children: [entry.keys.slice(0, 3).join('、'), entry.keys.length > 3 ? ` +${entry.keys.length - 3}` : ''] }))] }), jsxRuntime.jsxs("span", { className: "tv3-entry-check-tags", children: [entry.constant && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u5E38\u9A7B" }), libDisabled && jsxRuntime.jsx(Badge, { tone: "neutral", children: "\u5E93\u5185\u505C\u7528" })] })] }, entry.id));
                                        })) })] })) }))] }, wb.id));
            }) })) }));
}

const EMPTY_DRAFT = {
    enabled: false,
    cardId: null,
    writingPresetId: null,
    disabledWritingModuleIds: [],
    personaId: null,
    worldbookIds: [],
    disabledWorldbookEntryIds: [],
    worldbookMode: 'inherit',
    authorNote: '',
    authorNoteEnabled: true,
    authorNotePosition: 'post-history',
    authorNoteDepth: 2,
    authorNoteRole: 'system',
};
function sameStringSet(a, b) {
    const sa = new Set(a);
    const sb = new Set(b);
    if (sa.size !== sb.size)
        return false;
    for (const item of sa) {
        if (!sb.has(item))
            return false;
    }
    return true;
}
function isSameDraft(a, b) {
    return (a.enabled === b.enabled &&
        (a.cardId || null) === (b.cardId || null) &&
        (a.writingPresetId || null) === (b.writingPresetId || null) &&
        (a.personaId || null) === (b.personaId || null) &&
        a.worldbookMode === b.worldbookMode &&
        a.authorNote === b.authorNote &&
        a.authorNoteEnabled === b.authorNoteEnabled &&
        a.authorNotePosition === b.authorNotePosition &&
        a.authorNoteDepth === b.authorNoteDepth &&
        a.authorNoteRole === b.authorNoteRole &&
        sameStringSet(a.worldbookIds, b.worldbookIds) &&
        sameStringSet(a.disabledWorldbookEntryIds, b.disabledWorldbookEntryIds) &&
        sameStringSet(a.disabledWritingModuleIds, b.disabledWritingModuleIds));
}
function buildDraftFromDetail(detail, bootstrap) {
    const b = detail.binding;
    const isUnconfigured = !b.enabled && !b.updatedAt;
    const cardId = isUnconfigured
        ? (b.cardId ?? bootstrap?.config.defaultCardId ?? bootstrap?.cards[0]?.id ?? null)
        : (b.cardId ?? null);
    const writingPresetId = isUnconfigured
        ? (b.writingPresetId ?? bootstrap?.config.defaultWritingPresetId ?? null)
        : (b.writingPresetId ?? null);
    const personaId = isUnconfigured
        ? (b.personaId ?? bootstrap?.config.defaultPersonaId ?? null)
        : (b.personaId ?? null);
    const activeCard = cardId
        ? ((bootstrap?.cards ?? []).find((c) => c.id === cardId) ?? detail.card)
        : detail.card;
    let worldbookIds = [...(b.worldbookIds || [])];
    if (!b.worldbookSelectionExplicit && activeCard?.embeddedWorldbookId) {
        const embId = activeCard.embeddedWorldbookId;
        const existsInLib = !bootstrap || bootstrap.worldbooks.some((w) => w.id === embId);
        if (existsInLib && !worldbookIds.includes(embId)) {
            worldbookIds = [embId, ...worldbookIds];
        }
    }
    return {
        enabled: b.enabled,
        cardId,
        writingPresetId,
        disabledWritingModuleIds: [...(b.disabledWritingModuleIds || [])],
        personaId,
        worldbookIds,
        disabledWorldbookEntryIds: [...(b.disabledWorldbookEntryIds || [])],
        worldbookMode: b.worldbookMode ?? 'inherit',
        authorNote: b.authorNote || '',
        authorNoteEnabled: b.authorNoteEnabled !== false,
        authorNotePosition: b.authorNotePosition === 'in-chat' || b.authorNotePosition === 'before-prompt'
            ? b.authorNotePosition
            : 'post-history',
        authorNoteDepth: typeof b.authorNoteDepth === 'number' && Number.isFinite(b.authorNoteDepth)
            ? Math.min(Math.max(Math.round(b.authorNoteDepth), 0), 20)
            : 2,
        authorNoteRole: b.authorNoteRole === 'user' || b.authorNoteRole === 'assistant'
            ? b.authorNoteRole
            : 'system',
    };
}
function SessionHeaderChip({ sessionId }) {
    const { detail } = useSessionDetail(sessionId);
    const greetingIdx = detail?.binding.greetingIndex ?? detail?.defaultGreetingIndex ?? 0;
    const greetings = detail?.greetings ?? [];
    const safeIdx = greetings.length > 0 ? ((greetingIdx % greetings.length) + greetings.length) % greetings.length : 0;
    const currentGreetingRaw = greetings[safeIdx] ?? '';
    const interactiveGreeting = react.useMemo(() => {
        if (!detail?.binding.enabled || !currentGreetingRaw)
            return null;
        return resolveInteractiveGreeting(currentGreetingRaw, detail.activeRegexRules, {
            char: detail.card?.name || '角色',
            user: detail.persona?.name || '用户',
            persona: detail.persona?.description || '',
        });
    }, [
        detail?.binding.enabled,
        detail?.activeRegexRules,
        detail?.card?.name,
        detail?.persona?.name,
        detail?.persona?.description,
        currentGreetingRaw,
    ]);
    if (!sessionId)
        return null;
    if (typeof window !== 'undefined' && window.self !== window.top)
        return null;
    const enabled = Boolean(detail?.binding.enabled);
    const activeCardName = detail?.card?.name || (enabled ? '酒馆已开启' : '酒馆');
    const handleOpenHomepage = () => {
        if (!interactiveGreeting || !detail)
            return;
        let closeModal = null;
        closeModal = openHudFloat(`${detail.card?.name || '角色'} · ${interactiveGreeting.title}`, interactiveGreeting.html, {
            sessionId,
            charName: detail.card?.name || '角色',
            userName: detail.persona?.name || '用户',
            initialVars: detail.variables?.state ?? null,
            messageText: currentGreetingRaw,
            modal: true,
            subtitle: '角色名册 / 视频展示 / 开局设定（提交后将自动填入聊天输入框）',
            onDelivered: () => {
                closeModal?.();
            },
        });
    };
    return (jsxRuntime.jsxs("div", { className: "tv3-chip-wrap", children: [jsxRuntime.jsxs("button", { type: "button", className: `tv3-header-chip ${enabled ? 'tv3-header-chip-on' : ''}`, title: enabled ? `酒馆模式：${activeCardName}（点击配置）` : '为当前对话配置酒馆角色卡与设定', onClick: () => tavernStore.openBindingModal(sessionId), children: [jsxRuntime.jsx(IconTavern, { size: 14 }), jsxRuntime.jsx("span", { className: "tv3-header-chip-name", children: activeCardName })] }), enabled && interactiveGreeting && (jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", title: `打开「${interactiveGreeting.title}」交互界面 / 角色视频名册`, onClick: handleOpenHomepage, children: [jsxRuntime.jsx(IconSparkles, { size: 13 }), jsxRuntime.jsx("span", { children: "\u4E3B\u9875" })] })), enabled && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, title: "\u6253\u5F00\u53F3\u4FA7\u8FB9\u680F \u00B7 \u9152\u9986\u72B6\u6001\u4E0E\u53D8\u91CF", "aria-label": "\u6253\u5F00\u9152\u9986\u72B6\u6001\u4E0E\u53D8\u91CF", onClick: () => tavernStore.openRightSidebar(), children: jsxRuntime.jsx(IconTable, { size: 14 }) }))] }));
}
function SessionBindingModal({ sessionId, onClose, }) {
    const { bootstrap } = useBootstrap();
    const { detail, loading, error, refresh } = useSessionDetail(sessionId);
    const [saving, setSaving] = react.useState(false);
    const [draft, setDraft] = react.useState(EMPTY_DRAFT);
    const [baseline, setBaseline] = react.useState(null);
    const initKeyRef = react.useRef('');
    const userExplicitlyToggledRef = react.useRef(false);
    react.useEffect(() => {
        if (!detail)
            return;
        const key = `${detail.sessionId}:${detail.binding.updatedAt}:${bootstrap ? 1 : 0}`;
        if (initKeyRef.current === key)
            return;
        const sessionOrRevChanged = !initKeyRef.current.startsWith(`${detail.sessionId}:${detail.binding.updatedAt}:`);
        if (!sessionOrRevChanged && baseline && !isSameDraft(draft, baseline)) {
            initKeyRef.current = key;
            return;
        }
        if (!initKeyRef.current.startsWith(`${detail.sessionId}:`)) {
            userExplicitlyToggledRef.current = false;
        }
        const next = buildDraftFromDetail(detail, bootstrap);
        initKeyRef.current = key;
        setDraft(next);
        setBaseline(next);
    }, [detail, bootstrap, draft, baseline]);
    const activeCard = react.useMemo(() => (draft.cardId ? (bootstrap?.cards ?? []).find((c) => c.id === draft.cardId) ?? null : null), [bootstrap?.cards, draft.cardId]);
    const selectedWritingPreset = react.useMemo(() => draft.writingPresetId
        ? (bootstrap?.presets ?? []).find((p) => p.id === draft.writingPresetId) ?? null
        : null, [bootstrap?.presets, draft.writingPresetId]);
    const sortedWorldbooks = react.useMemo(() => {
        const all = bootstrap?.worldbooks ?? [];
        const activeEmbId = activeCard?.embeddedWorldbookId;
        const priority = (wb) => {
            if (activeEmbId && wb.id === activeEmbId)
                return 0;
            if (wb.source !== 'embedded')
                return 1;
            return 2;
        };
        return [...all].sort((a, b) => priority(a) - priority(b));
    }, [bootstrap?.worldbooks, activeCard?.embeddedWorldbookId]);
    const disabledEntrySet = react.useMemo(() => new Set(draft.disabledWorldbookEntryIds), [draft.disabledWorldbookEntryIds]);
    const disabledModSet = react.useMemo(() => new Set(draft.disabledWritingModuleIds), [draft.disabledWritingModuleIds]);
    const isDraftDirty = react.useMemo(() => {
        if (!baseline)
            return false;
        return !isSameDraft(draft, baseline);
    }, [draft, baseline]);
    const enabled = Boolean(detail?.binding.enabled);
    const isUnconfiguredSession = Boolean(detail && !detail.binding.enabled && !detail.binding.updatedAt);
    const shouldAutoEnable = () => isUnconfiguredSession && !userExplicitlyToggledRef.current;
    const handleCardChange = (nextCardId) => {
        setDraft((prev) => {
            const nextCard = nextCardId
                ? (bootstrap?.cards ?? []).find((c) => c.id === nextCardId) ?? null
                : null;
            const embId = nextCard?.embeddedWorldbookId;
            const embExists = embId ? (bootstrap?.worldbooks ?? []).some((w) => w.id === embId) : false;
            let nextWbIds = prev.worldbookIds;
            if (embId && embExists && !prev.worldbookIds.includes(embId)) {
                nextWbIds = [embId, ...prev.worldbookIds];
            }
            return {
                ...prev,
                enabled: nextCardId && shouldAutoEnable() ? true : prev.enabled,
                cardId: nextCardId,
                worldbookIds: nextWbIds,
            };
        });
    };
    const handleWritingPresetChange = (nextPresetId) => {
        setDraft((prev) => ({
            ...prev,
            enabled: nextPresetId && shouldAutoEnable() ? true : prev.enabled,
            writingPresetId: nextPresetId,
            disabledWritingModuleIds: prev.writingPresetId === nextPresetId ? prev.disabledWritingModuleIds : [],
        }));
    };
    const toggleWorldbook = (wbId) => {
        setDraft((prev) => {
            const exists = prev.worldbookIds.includes(wbId);
            return {
                ...prev,
                enabled: !exists && shouldAutoEnable() ? true : prev.enabled,
                worldbookIds: exists
                    ? prev.worldbookIds.filter((id) => id !== wbId)
                    : [...prev.worldbookIds, wbId],
            };
        });
    };
    const scopedEntryKey = (wbId, entryId) => `${wbId}:${entryId}`;
    const isEntryDisabled = (wbId, entryId) => disabledEntrySet.has(scopedEntryKey(wbId, entryId)) || disabledEntrySet.has(entryId);
    const toggleWorldbookEntry = (wbId, entryId) => {
        const scoped = scopedEntryKey(wbId, entryId);
        setDraft((prev) => {
            const exists = prev.disabledWorldbookEntryIds.includes(scoped) ||
                prev.disabledWorldbookEntryIds.includes(entryId);
            return {
                ...prev,
                disabledWorldbookEntryIds: exists
                    ? prev.disabledWorldbookEntryIds.filter((id) => id !== scoped && id !== entryId)
                    : [...prev.disabledWorldbookEntryIds, scoped],
            };
        });
    };
    const setAllBookEntries = (wb, selectAll) => {
        const scopedSet = new Set(wb.entries.map((e) => scopedEntryKey(wb.id, e.id)));
        const enableableScoped = wb.entries
            .filter((e) => e.enabled)
            .map((e) => scopedEntryKey(wb.id, e.id));
        setDraft((prev) => {
            const rest = prev.disabledWorldbookEntryIds.filter((id) => !scopedSet.has(id));
            return {
                ...prev,
                disabledWorldbookEntryIds: selectAll ? rest : [...rest, ...enableableScoped],
            };
        });
    };
    const toggleWritingModule = (modId) => {
        setDraft((prev) => {
            const exists = prev.disabledWritingModuleIds.includes(modId);
            return {
                ...prev,
                disabledWritingModuleIds: exists
                    ? prev.disabledWritingModuleIds.filter((id) => id !== modId)
                    : [...prev.disabledWritingModuleIds, modId],
            };
        });
    };
    const setAllPresetModules = (preset, selectAll) => {
        const modIds = new Set(preset.modules.map((m) => m.id));
        const enableableIds = preset.modules.filter((m) => m.enabled).map((m) => m.id);
        setDraft((prev) => {
            const rest = prev.disabledWritingModuleIds.filter((id) => !modIds.has(id));
            return {
                ...prev,
                disabledWritingModuleIds: selectAll ? rest : [...rest, ...enableableIds],
            };
        });
    };
    const handleSave = async () => {
        if (!detail)
            return;
        setSaving(true);
        try {
            const patch = {
                enabled: draft.enabled,
                cardId: draft.cardId || null,
                writingPresetId: draft.writingPresetId || null,
                disabledWritingModuleIds: Array.from(new Set(draft.disabledWritingModuleIds)),
                personaId: draft.personaId || null,
                worldbookSelectionExplicit: true,
                worldbookIds: Array.from(new Set(draft.worldbookIds)),
                disabledWorldbookEntryIds: Array.from(new Set(draft.disabledWorldbookEntryIds)),
                worldbookMode: draft.worldbookMode,
                authorNote: draft.authorNote,
                authorNoteEnabled: draft.authorNoteEnabled,
                authorNotePosition: draft.authorNotePosition,
                authorNoteDepth: draft.authorNoteDepth,
                authorNoteRole: draft.authorNoteRole,
            };
            const updated = await api.updateSessionBinding(sessionId, patch);
            tavernStore.setSessionDetail(updated);
            onClose();
            tavernStore.toast(updated.binding.enabled
                ? `本对话已保存配置：${updated.card?.name || '酒馆模式'}`
                : '已关闭本对话酒馆注入', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存本对话配置失败', 'err');
        }
        finally {
            setSaving(false);
        }
    };
    return (jsxRuntime.jsx(Modal, { open: true, size: "lg", title: "\u672C\u5BF9\u8BDD\u914D\u7F6E", badge: jsxRuntime.jsx(Badge, { tone: "brand", children: "\u4EC5\u672C\u5BF9\u8BDD\u72EC\u7ACB\u4FDD\u5B58" }), subtitle: "\u6BCF\u4E2A\u5BF9\u8BDD\u72EC\u7ACB\u4FDD\u5B58\u81EA\u5DF1\u7684\u89D2\u8272\u5361\u3001\u4E16\u754C\u4E66\uFF08\u542B\u5355\u6761\u6761\u76EE\u542F\u505C\uFF09\u3001\u5199\u4F5C\u9884\u8BBE\uFF08\u542B\u5355\u6761\u6A21\u5757\u542F\u505C\uFF09\u4E0E\u73A9\u5BB6\u4EBA\u8BBE\uFF0C\u4FEE\u6539\u4E0D\u4F1A\u5F71\u54CD\u5168\u5C40\u5E93\u6216\u5176\u4ED6\u5BF9\u8BDD\u3002", onClose: () => !saving && onClose(), footer: jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => {
                        onClose();
                        tavernStore.openWorkspaceTab('cards');
                    }, children: [jsxRuntime.jsx(IconExternal, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6253\u5F00\u7D20\u6750\u5E93" })] }), jsxRuntime.jsx("div", { style: { flex: 1 } }), jsxRuntime.jsx(Button, { variant: "ghost", onClick: onClose, disabled: saving, children: "\u53D6\u6D88" }), jsxRuntime.jsx(Button, { variant: "primary", loading: saving, disabled: !detail, onClick: () => void handleSave(), children: "\u4FDD\u5B58\u5E76\u5E94\u7528" })] }), children: !detail ? (jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-warn tv3-row-between", children: [jsxRuntime.jsx("span", { children: loading ? '正在加载本对话配置…' : `加载失败：${error || '无法读取当前对话'}` }), !loading && (jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => void refresh(), children: "\u91CD\u8BD5" }))] })) : (jsxRuntime.jsxs("div", { className: "tv3-session-modal-grid", children: [jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsx("div", { className: "tv3-card", style: { padding: '10px 14px' }, children: jsxRuntime.jsxs("div", { className: "tv3-toggle-row", style: { padding: 0 }, children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u5728\u672C\u5BF9\u8BDD\u542F\u7528\u9152\u9986\u6CE8\u5165\u4E0E\u7F8E\u5316" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u5173\u95ED\u540E\u5BF9\u666E\u901A\u7F16\u7A0B/\u65E5\u5E38\u5BF9\u8BDD\u96F6\u63D0\u793A\u8BCD\u6CE8\u5165\u3001\u96F6 DOM \u5E72\u9884\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u5728\u672C\u5BF9\u8BDD\u542F\u7528\u9152\u9986\u6CE8\u5165\u4E0E\u7F8E\u5316", checked: draft.enabled, onChange: (next) => {
                                            userExplicitlyToggledRef.current = true;
                                            setDraft((prev) => ({ ...prev, enabled: next }));
                                        } })] }) }), jsxRuntime.jsx(Field, { label: "\u89D2\u8272\u5361", hint: "\u5207\u6362\u5E26\u6709\u5185\u5D4C\u4E16\u754C\u4E66\u7684\u89D2\u8272\u5361\u65F6\u4F1A\u81EA\u52A8\u52FE\u9009\u5BF9\u5E94\u4E16\u754C\u4E66\uFF0C\u53EF\u5728\u4E0B\u65B9\u968F\u65F6\u53D6\u6D88\u3002", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: draft.cardId ?? '', onChange: (e) => handleCardChange(e.target.value || null), children: [jsxRuntime.jsx("option", { value: "", children: "\uFF08\u4E0D\u7ED1\u5B9A\u89D2\u8272\u5361\uFF09" }), (bootstrap?.cards ?? []).map((c) => (jsxRuntime.jsx("option", { value: c.id, children: c.name }, c.id)))] }) }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u5199\u4F5C\u9884\u8BBE", hint: "\u72EC\u7ACB\u4E8E DSH \u7CFB\u7EDF\u9884\u8BBE\uFF0C\u4EC5\u63A7\u5236\u672C\u5BF9\u8BDD\u63D0\u793A\u8BCD\u4E0E\u6587\u98CE", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: draft.writingPresetId ?? '', onChange: (e) => handleWritingPresetChange(e.target.value || null), children: [jsxRuntime.jsx("option", { value: "", children: "\uFF08\u4E0D\u7ED1\u5B9A\u5199\u4F5C\u9884\u8BBE\uFF09" }), (bootstrap?.presets ?? []).map((p) => (jsxRuntime.jsx("option", { value: p.id, children: p.name }, p.id)))] }) }), jsxRuntime.jsx(Field, { label: "\u73A9\u5BB6\u4EBA\u8BBE ({{user}})", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: draft.personaId ?? '', onChange: (e) => {
                                            const val = e.target.value || null;
                                            setDraft((prev) => ({
                                                ...prev,
                                                enabled: val && shouldAutoEnable() ? true : prev.enabled,
                                                personaId: val,
                                            }));
                                        }, children: [jsxRuntime.jsx("option", { value: "", children: "\uFF08\u9ED8\u8BA4\u7528\u6237\uFF09" }), (bootstrap?.personas ?? []).map((p) => (jsxRuntime.jsxs("option", { value: p.id, children: [p.name, p.title ? ` · ${p.title}` : ''] }, p.id)))] }) })] }), selectedWritingPreset && (jsxRuntime.jsx(PresetModulePickerCard, { preset: selectedWritingPreset, disabledModSet: disabledModSet, onToggleModule: toggleWritingModule, onSetAllModules: setAllPresetModules }, selectedWritingPreset.id)), jsxRuntime.jsx(WorldbookPickerSection, { worldbooks: sortedWorldbooks, selectedWorldbookIds: draft.worldbookIds, activeCard: activeCard, isEntryDisabled: isEntryDisabled, onToggleWorldbook: toggleWorldbook, onToggleEntry: toggleWorldbookEntry, onSetAllEntries: setAllBookEntries }), jsxRuntime.jsx(Field, { label: "\u672C\u5BF9\u8BDD\u4E16\u754C\u4E66\u89E6\u53D1\u6A21\u5F0F", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: draft.worldbookMode, onChange: (e) => setDraft((prev) => ({
                                    ...prev,
                                    worldbookMode: e.target.value,
                                })), children: [jsxRuntime.jsx("option", { value: "inherit", children: "\u8DDF\u968F\u5404\u4E16\u754C\u4E66\u81EA\u8EAB\u8BBE\u7F6E" }), jsxRuntime.jsx("option", { value: "keyword", children: "\u5F3A\u5236\u5173\u952E\u8BCD\u89E6\u53D1" }), jsxRuntime.jsx("option", { value: "full", children: "\u5F3A\u5236\u5168\u91CF\u6CE8\u5165" })] }) }), jsxRuntime.jsx(Field, { label: "\u672C\u5BF9\u8BDD\u4F5C\u8005\u6CE8\u91CA / \u5267\u60C5\u6307\u4EE4 (Author's Note)", hint: "\u4E5F\u53EF\u76F4\u63A5\u5728\u804A\u5929\u53F3\u4FA7\u8FB9\u680F\u300C\u6CE8\u91CA\u300D\u9875\u7B7E\u5B9E\u65F6\u7F16\u8F91\u4E0E\u5207\u6362\u6DF1\u5EA6\u3002", children: jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("span", { style: { fontSize: 12, color: 'var(--dsw-alias-text-secondary, #6b7280)' }, children: "\u542F\u7528\u6CE8\u5165\uFF08\u5173\u95ED\u65F6\u4FDD\u7559\u6B63\u6587\u4F46\u4E0D\u751F\u6548\uFF09" }), jsxRuntime.jsx(Toggle, { label: "\u542F\u7528\u4F5C\u8005\u6CE8\u91CA", checked: draft.authorNoteEnabled, onChange: (next) => setDraft((prev) => ({ ...prev, authorNoteEnabled: next })) })] }), jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 3, placeholder: "\u4EC5\u5BF9\u5F53\u524D\u5BF9\u8BDD\u751F\u6548\u7684\u4E34\u65F6\u5267\u60C5\u6307\u5BFC\u6216\u573A\u666F\u8865\u5145\u2026", value: draft.authorNote, onChange: (e) => setDraft((prev) => ({ ...prev, authorNote: e.target.value })) }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsxs("select", { className: "tv3-select", value: draft.authorNotePosition, onChange: (e) => setDraft((prev) => ({
                                                    ...prev,
                                                    authorNotePosition: e.target.value,
                                                })), children: [jsxRuntime.jsx("option", { value: "post-history", children: "\u4F4D\u7F6E\uFF1A\u6587\u672B\uFF08\u5BF9\u8BDD\u540E\uFF09" }), jsxRuntime.jsx("option", { value: "in-chat", children: "\u4F4D\u7F6E\uFF1A\u5BF9\u8BDD\u5185\u6DF1\u5EA6\u6CE8\u5165" }), jsxRuntime.jsx("option", { value: "before-prompt", children: "\u4F4D\u7F6E\uFF1A\u524D\u7F6E\uFF08\u8BBE\u5B9A\u5F00\u5934\uFF09" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [draft.authorNotePosition === 'in-chat' && (jsxRuntime.jsx("input", { type: "number", className: "tv3-input", style: { width: 76 }, min: 0, max: 20, title: "\u6CE8\u5165\u6DF1\u5EA6\uFF080 = \u6700\u65B0\u6D88\u606F\u4E4B\u540E\uFF09", value: draft.authorNoteDepth, onChange: (e) => {
                                                            const v = Number(e.target.value);
                                                            setDraft((prev) => ({
                                                                ...prev,
                                                                authorNoteDepth: Number.isFinite(v)
                                                                    ? Math.min(Math.max(Math.round(v), 0), 20)
                                                                    : 2,
                                                            }));
                                                        } })), jsxRuntime.jsxs("select", { className: "tv3-select", style: { flex: 1 }, value: draft.authorNoteRole, onChange: (e) => setDraft((prev) => ({
                                                            ...prev,
                                                            authorNoteRole: e.target.value,
                                                        })), children: [jsxRuntime.jsx("option", { value: "system", children: "\u89D2\u8272\uFF1Asystem" }), jsxRuntime.jsx("option", { value: "user", children: "\u89D2\u8272\uFF1Auser" }), jsxRuntime.jsx("option", { value: "assistant", children: "\u89D2\u8272\uFF1Aassistant" })] })] })] })] }) })] }), jsxRuntime.jsx(SessionContextDiagnostics, { detail: detail, enabled: enabled, isDraftDirty: isDraftDirty })] })) }));
}

var baseCss = "/* dsh-tavern v3.0.0 — Scoped DSH-native stylesheet (.tv3-* only, zero host overrides) */\n\n.tv3-root,\n.tv3-workspace,\n.tv3-settings-entry,\n.tv3-modal-backdrop,\n.tv3-sidebar,\n.tv3-hero,\n.tv3-chip-wrap,\n.tv3-hud-host,\n.tv3-hud-float,\n.tv3-status-card,\n.tv3-options-box,\n.tv3-media-box,\n.tv3-toast-host {\n  box-sizing: border-box;\n  font-family: inherit;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  -webkit-font-smoothing: antialiased;\n}\n\n.tv3-root *,\n.tv3-workspace *,\n.tv3-settings-entry *,\n.tv3-modal-backdrop *,\n.tv3-sidebar *,\n.tv3-hero *,\n.tv3-hud-host *,\n.tv3-hud-float *,\n.tv3-status-card *,\n.tv3-options-box *,\n.tv3-toast-host * {\n  box-sizing: border-box;\n}\n\n/* ── Scrollbar ──────────────────────────────────────────────────────────── */\n\n.tv3-ws-body::-webkit-scrollbar,\n.tv3-sidebar-body::-webkit-scrollbar,\n.tv3-modal-body::-webkit-scrollbar,\n.tv3-scroll::-webkit-scrollbar {\n  width: 6px;\n  height: 6px;\n}\n\n.tv3-ws-body::-webkit-scrollbar-thumb,\n.tv3-sidebar-body::-webkit-scrollbar-thumb,\n.tv3-modal-body::-webkit-scrollbar-thumb,\n.tv3-scroll::-webkit-scrollbar-thumb {\n  background: var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.25));\n  border-radius: 999px;\n}\n\n.tv3-ws-body::-webkit-scrollbar-track,\n.tv3-sidebar-body::-webkit-scrollbar-track,\n.tv3-modal-body::-webkit-scrollbar-track,\n.tv3-scroll::-webkit-scrollbar-track {\n  background: transparent;\n}\n\n/* ── Buttons ────────────────────────────────────────────────────────────── */\n\n.tv3-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  border-radius: 8px;\n  border: 1px solid transparent;\n  font-size: 13px;\n  font-weight: 500;\n  line-height: 1.25;\n  padding: 7px 12px;\n  cursor: pointer;\n  white-space: nowrap;\n  user-select: none;\n  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease, opacity 0.14s ease;\n  background: transparent;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-btn:focus-visible,\n.tv3-pill:focus-visible,\n.tv3-collapsible-btn:focus-visible,\n.tv3-header-chip:focus-visible,\n.tv3-dropzone:focus-visible,\n.tv3-var-group-hd:focus-visible {\n  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));\n  outline-offset: 1px;\n}\n\n.tv3-btn:disabled {\n  opacity: 0.48;\n  cursor: not-allowed;\n}\n\n.tv3-btn-sm {\n  font-size: 12px;\n  padding: 5px 9px;\n  border-radius: 7px;\n  gap: 5px;\n}\n\n.tv3-btn-icon {\n  padding: 6px;\n  width: 30px;\n  height: 30px;\n}\n\n.tv3-btn-icon.tv3-btn-sm {\n  padding: 4px;\n  width: 26px;\n  height: 26px;\n}\n\n.tv3-btn-primary {\n  background: var(--dsw-alias-button-primary-fill, #4d6bfe);\n  color: var(--dsw-alias-label-primary-foreground, #ffffff);\n  border-color: transparent;\n}\n\n.tv3-btn-primary:hover:not(:disabled) {\n  background: var(--dsw-alias-button-primary-hover, #3b58e8);\n}\n\n.tv3-btn-secondary {\n  background: var(--dsw-alias-button-elevated-fill, var(--dsw-alias-card-fill, rgba(127, 127, 127, 0.08)));\n  border-color: var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22));\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-btn-secondary:hover:not(:disabled) {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.14));\n  border-color: var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.32));\n}\n\n.tv3-btn-ghost {\n  background: transparent;\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n.tv3-btn-ghost:hover:not(:disabled) {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.1));\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-btn-danger {\n  background: transparent;\n  border-color: var(--dsw-alias-state-error-secondary, rgba(220, 38, 38, 0.28));\n  color: var(--dsw-alias-state-error-primary, #dc2626);\n}\n\n.tv3-btn-danger:hover:not(:disabled) {\n  background: var(--dsw-alias-interactive-bg-hover-danger, rgba(220, 38, 38, 0.1));\n}\n\n/* ── Pill Tabs ──────────────────────────────────────────────────────────── */\n\n.tv3-pills {\n  display: inline-flex;\n  align-items: center;\n  gap: 3px;\n  padding: 3px;\n  border-radius: 10px;\n  background: var(--dsw-alias-interactive-bg-active, rgba(127, 127, 127, 0.1));\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.14));\n  max-width: 100%;\n  overflow-x: auto;\n}\n\n.tv3-pill {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  /* 滚动容器内禁止压缩：否则白底盒被压小、nowrap 文字溢出，\n     看起来就是「选中白块与文字不居中」。横向放不下时容器滚动。 */\n  flex: none;\n  border: none;\n  background: transparent;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  font-size: 13px;\n  font-weight: 500;\n  /* 固定行盒高度：中文字形在固定 line-height 内垂直居中，\n     且不随字重 500→600 变化漂移（选中白块与文字始终居中）。 */\n  line-height: 20px;\n  padding: 4px 12px;\n  border-radius: 7px;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;\n}\n\n.tv3-pill:hover {\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-pill-active {\n  background: var(--dsw-alias-bg-base, #ffffff);\n  color: var(--dsw-alias-label-primary, #1f2328);\n  font-weight: 600;\n  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);\n}\n\n.tv3-pills-sm .tv3-pill {\n  font-size: 12px;\n  line-height: 18px;\n  padding: 3px 10px;\n}\n\n.tv3-pill-count {\n  font-size: 11px;\n  font-weight: 600;\n  line-height: 16px;\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.14));\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n}\n\n.tv3-pill-active .tv3-pill-count {\n  background: var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.14));\n  color: var(--dsw-alias-state-business-primary, #4d6bfe);\n}\n\n/* ── Badges ─────────────────────────────────────────────────────────────── */\n\n.tv3-badge {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  font-size: 11px;\n  font-weight: 550;\n  line-height: 1.3;\n  padding: 2px 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  white-space: nowrap;\n  border: 1px solid transparent;\n}\n\n.tv3-badge-neutral {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12));\n  color: var(--dsw-alias-label-secondary, #57606a);\n  border-color: var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n}\n\n.tv3-badge-brand {\n  background: var(--dsw-alias-state-business-tertiary, rgba(77, 107, 254, 0.14));\n  color: var(--dsw-alias-state-business-primary, #4d6bfe);\n  border-color: var(--dsw-alias-border-l2, rgba(77, 107, 254, 0.24));\n}\n\n.tv3-badge-success {\n  background: var(--dsw-alias-state-success-tertiary, rgba(16, 185, 129, 0.14));\n  color: var(--dsw-alias-state-success-primary, #10b981);\n}\n\n.tv3-badge-warn {\n  background: var(--dsw-alias-state-warn-tertiary, rgba(245, 158, 11, 0.14));\n  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, #d97706));\n}\n\n.tv3-badge-danger {\n  background: var(--dsw-alias-code-diff-deleted, rgba(220, 38, 38, 0.14));\n  color: var(--dsw-alias-state-error-primary, #dc2626);\n}\n\n/* ── Toggle Switch ──────────────────────────────────────────────────────── */\n\n.tv3-switch {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  width: 36px;\n  height: 20px;\n  padding: 2px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));\n  background: var(--dsw-alias-interactive-bg-active, rgba(127, 127, 127, 0.22));\n  cursor: pointer;\n  flex-shrink: 0;\n  transition: background-color 0.16s ease, border-color 0.16s ease;\n}\n\n.tv3-switch:focus-visible {\n  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));\n  outline-offset: 2px;\n}\n\n.tv3-switch[aria-checked='true'] {\n  background: var(--dsw-alias-state-business-primary, #4d6bfe);\n  border-color: transparent;\n}\n\n.tv3-switch:disabled {\n  opacity: 0.48;\n  cursor: not-allowed;\n}\n\n.tv3-switch-thumb {\n  width: 14px;\n  height: 14px;\n  border-radius: 50%;\n  corner-shape: round;\n  background: var(--dsw-alias-label-on-color, #ffffff);\n  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);\n  transform: translateX(0);\n  transition: transform 0.16s ease;\n}\n\n.tv3-switch[aria-checked='true'] .tv3-switch-thumb {\n  transform: translateX(16px);\n}\n\n/* ── Form Controls & Cards ──────────────────────────────────────────────── */\n\n.tv3-card {\n  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-card-fill, rgba(127, 127, 127, 0.04)));\n  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18)));\n  border-radius: 12px;\n  padding: 16px;\n}\n\n.tv3-card-hover:hover {\n  background: var(--dsw-alias-card-fill-hover, var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.07)));\n  border-color: var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));\n}\n\n.tv3-card-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  margin-bottom: 12px;\n}\n\n.tv3-card-title {\n  margin: 0;\n  font-size: 14px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  display: inline-flex;\n  align-items: center;\n  gap: 7px;\n}\n\n.tv3-card-sub {\n  margin: 2px 0 0;\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n.tv3-collapsible {\n  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-card-fill, rgba(127, 127, 127, 0.04)));\n  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18)));\n  border-radius: 12px;\n  overflow: hidden;\n}\n\n.tv3-collapsible-btn {\n  width: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 13px 16px;\n  border: none;\n  background: transparent;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  cursor: pointer;\n  text-align: left;\n  font-size: 14px;\n  font-weight: 600;\n}\n\n.tv3-collapsible-btn:hover {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.06));\n}\n\n.tv3-collapsible-body {\n  padding: 0 16px 16px;\n  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.12));\n  padding-top: 14px;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n}\n\n.tv3-banner {\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  padding: 11px 14px;\n  border-radius: 10px;\n  font-size: 12.5px;\n  line-height: 1.5;\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.06));\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n.tv3-banner-warn {\n  background: var(--dsw-alias-state-warn-tertiary, rgba(245, 158, 11, 0.12));\n  border-color: var(--dsw-alias-state-warn-primary, rgba(217, 119, 6, 0.3));\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-banner-brand {\n  background: var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.08));\n  border-color: var(--dsw-alias-border-selected, rgba(77, 107, 254, 0.25));\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-field {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n}\n\n.tv3-field-label {\n  font-size: 12.5px;\n  font-weight: 550;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.tv3-field-hint {\n  font-size: 11.5px;\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  line-height: 1.45;\n}\n\n.tv3-input,\n.tv3-select,\n.tv3-textarea {\n  width: 100%;\n  border-radius: 8px;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.24));\n  background: var(--dsw-alias-bg-base, transparent);\n  color: var(--dsw-alias-label-primary, #1f2328);\n  font-family: inherit;\n  font-size: 13px;\n  line-height: 1.45;\n  padding: 7px 10px;\n  transition: border-color 0.14s ease, box-shadow 0.14s ease;\n}\n\n.tv3-input:focus,\n.tv3-select:focus,\n.tv3-textarea:focus {\n  outline: none;\n  border-color: var(--dsw-alias-border-selected, #4d6bfe);\n  box-shadow: 0 0 0 2px var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.18));\n}\n\n.tv3-textarea {\n  resize: vertical;\n  min-height: 82px;\n}\n\n.tv3-mono {\n  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;\n  font-size: 12px;\n}\n\n.tv3-row {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.tv3-row-between {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  flex-wrap: wrap;\n}\n\n.tv3-grid-2 {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 12px;\n}\n\n.tv3-grid-3 {\n  display: grid;\n  grid-template-columns: repeat(3, minmax(0, 1fr));\n  gap: 12px;\n}\n\n@container tv3-ws (max-width: 680px) {\n  .tv3-grid-2,\n  .tv3-grid-3 {\n    grid-template-columns: minmax(0, 1fr);\n  }\n}\n\n.tv3-toggle-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 8px 0;\n}\n\n.tv3-toggle-row + .tv3-toggle-row {\n  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.12));\n}\n\n.tv3-toggle-text {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  min-width: 0;\n}\n\n.tv3-toggle-title {\n  font-size: 13px;\n  font-weight: 550;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-toggle-desc {\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  line-height: 1.4;\n}\n\n/* ── Toolbar & Search ───────────────────────────────────────────────────── */\n\n.tv3-toolbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  flex-wrap: wrap;\n}\n\n.tv3-search-wrap {\n  position: relative;\n  flex: 1 1 220px;\n  max-width: 360px;\n}\n\n.tv3-search-input {\n  width: 100%;\n  padding-left: 11px;\n  padding-right: 28px;\n}\n\n/* ── DropZone ───────────────────────────────────────────────────────────── */\n\n.tv3-dropzone {\n  position: relative;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  gap: 8px;\n  padding: 12px 16px;\n  border-radius: 10px;\n  border: 1.5px dashed var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03));\n  color: var(--dsw-alias-label-secondary, #57606a);\n  font-size: 12.5px;\n  cursor: pointer;\n  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;\n}\n\n.tv3-dropzone:hover,\n.tv3-dropzone-over {\n  border-color: var(--dsw-alias-state-business-primary, #4d6bfe);\n  background: var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.08));\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-dropzone-compact {\n  padding: 7px 12px;\n  border-style: dashed;\n  border-width: 1px;\n}\n\n.tv3-dropzone-input {\n  display: none;\n}\n\n/* ── Tags / Chips ───────────────────────────────────────────────────────── */\n\n.tv3-chip-list {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 6px;\n}\n\n.tv3-tag-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  padding: 3px 9px;\n  border-radius: 999px;\n  font-size: 12px;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22));\n  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.08));\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-tag-chip-btn {\n  cursor: pointer;\n  transition: background-color 0.14s ease, border-color 0.14s ease;\n}\n\n.tv3-tag-chip-btn:hover {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.14));\n}\n\n.tv3-tag-chip-selected {\n  background: var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.14));\n  border-color: var(--dsw-alias-border-selected, #4d6bfe);\n  color: var(--dsw-alias-state-business-primary, #4d6bfe);\n}\n\n.tv3-tag-remove {\n  border: none;\n  background: transparent;\n  color: inherit;\n  cursor: pointer;\n  padding: 0;\n  display: inline-flex;\n  align-items: center;\n  opacity: 0.7;\n}\n\n.tv3-tag-remove:hover {\n  opacity: 1;\n}\n\n/* ── Empty State & Dirty Bar ────────────────────────────────────────────── */\n\n.tv3-empty {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  text-align: center;\n  gap: 8px;\n  padding: 32px 20px;\n  border-radius: 12px;\n  border: 1px dashed var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.24));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.02));\n}\n\n.tv3-empty-icon {\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  opacity: 0.8;\n}\n\n.tv3-empty-title {\n  font-size: 14px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-empty-desc {\n  font-size: 12.5px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  max-width: 380px;\n  line-height: 1.5;\n}\n\n.tv3-dirty-bar {\n  position: sticky;\n  bottom: 12px;\n  z-index: 20;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 10px 14px;\n  border-radius: 11px;\n  background: var(--dsw-alias-bg-layer-2, #1f2328);\n  border: 1px solid var(--dsw-alias-border-selected, #4d6bfe);\n  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);\n}\n\n.tv3-dirty-label {\n  font-size: 12.5px;\n  font-weight: 550;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n/* ── Modal (Portaled to document.body) ──────────────────────────────────── */\n\n.tv3-modal-backdrop {\n  position: fixed;\n  top: var(--dsh-frame-chrome-top, 0px);\n  right: 0;\n  bottom: 0;\n  left: 0;\n  z-index: 9500;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: max(20px, var(--dsh-frame-overlay-top, 20px)) 20px 20px;\n  background: var(--dsw-alias-bg-mask-3, rgba(0, 0, 0, 0.48));\n}\n\n.tv3-modal {\n  width: 100%;\n  max-width: 680px;\n  max-height: calc(100vh - 48px);\n  display: flex;\n  flex-direction: column;\n  border-radius: 14px;\n  background: var(--dsw-alias-bg-base, #ffffff);\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.24));\n  box-shadow: 0 20px 54px rgba(0, 0, 0, 0.26);\n  overflow: hidden;\n}\n\n.tv3-modal-lg {\n  max-width: 920px;\n}\n\n.tv3-modal-xl {\n  max-width: 1120px;\n  height: min(86vh, 880px);\n}\n\n.tv3-modal-xl .tv3-modal-body {\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n}\n\n.tv3-modal-head {\n  flex: none;\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 14px 18px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n}\n\n.tv3-modal-head-text {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  min-width: 0;\n}\n\n.tv3-modal-title {\n  margin: 0;\n  font-size: 15px;\n  font-weight: 650;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.tv3-modal-subtitle {\n  margin: 0;\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  line-height: 1.45;\n}\n\n.tv3-modal-body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow-y: auto;\n  padding: 16px 18px;\n}\n\n.tv3-modal-foot {\n  flex: none;\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 8px;\n  padding: 12px 18px;\n  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03));\n}\n\n/* ── Toast Stack ────────────────────────────────────────────────────────── */\n\n.tv3-toast-host {\n  position: fixed;\n  right: 20px;\n  bottom: 20px;\n  z-index: 9800;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  pointer-events: none;\n  max-width: 360px;\n}\n\n.tv3-toast {\n  pointer-events: auto;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 9px 13px;\n  border-radius: 10px;\n  font-size: 12.5px;\n  font-weight: 500;\n  background: var(--dsw-alias-toast-bg, #1f2328);\n  color: var(--dsw-alias-toast-label, #ffffff);\n  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);\n  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));\n}\n\n.tv3-toast-ok {\n  border-left: 3px solid var(--dsw-alias-state-success-primary, #10b981);\n}\n\n.tv3-toast-err {\n  border-left: 3px solid var(--dsw-alias-state-error-primary, #ef4444);\n}\n\n.tv3-toast-info {\n  border-left: 3px solid var(--dsw-alias-state-business-primary, #4d6bfe);\n}\n\n.tv3-code-pre {\n  margin: 0;\n  padding: 10px 12px;\n  border-radius: 9px;\n  background: var(--dsw-alias-markdown-code-block, rgba(127, 127, 127, 0.08));\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;\n  font-size: 11.5px;\n  line-height: 1.5;\n  white-space: pre-wrap;\n  word-break: break-word;\n  max-height: 320px;\n  overflow: auto;\n}\n\n.tv3-inline-code {\n  padding: 1px 5px;\n  border-radius: 5px;\n  background: var(--dsw-alias-markdown-inline-code, rgba(127, 127, 127, 0.14));\n  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;\n  font-size: 11.5px;\n}\n";

var workspaceCss = "/* ── Main Workspace Layout ──────────────────────────────────────────────── */\n\n.tv3-workspace {\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  width: 100%;\n  min-height: 0;\n  overflow: hidden;\n  background: var(--dsw-alias-bg-base, transparent);\n  container-type: inline-size;\n  container-name: tv3-ws;\n}\n\n/* dsh-go App 的「网页版手机布局」会自己为原生顶栏预留空间，\n   插件不要再叠加 padding-top（叠加会出现双倍空白）。桌面 macOS 宿主按变量预留。 */\nhtml[data-platform='darwin'] .tv3-workspace {\n  padding-top: var(--dsh-frame-top-clearance, 0px);\n}\n\n.tv3-ws-header {\n  flex: none;\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 18px 24px 12px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  background: var(--dsw-alias-bg-base, transparent);\n}\n\n.tv3-ws-title-col {\n  display: flex;\n  flex-direction: column;\n  gap: 3px;\n  /* basis 0：不让长副标题的 max-content 宽度把操作区挤到下一行 */\n  flex: 1 1 0;\n  min-width: 0;\n}\n\n.tv3-ws-title-group {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-width: 0;\n  flex-wrap: wrap;\n}\n\n.tv3-ws-subtitle {\n  margin: 0;\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  line-height: 1.4;\n}\n\n.tv3-ws-title {\n  margin: 0;\n  font-size: 18px;\n  font-weight: 650;\n  letter-spacing: -0.01em;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.tv3-ws-actions {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex: none;\n  /* 操作区常驻标题行右侧（符合页头操作习惯）；极窄换行时也靠右 */\n  margin-left: auto;\n  align-self: flex-start;\n}\n\n.tv3-ws-tabs-row {\n  flex: none;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 10px 24px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.14));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03));\n  overflow-x: auto;\n}\n\n.tv3-ws-body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow-y: auto;\n  padding: 20px 24px 40px;\n}\n\n.tv3-ws-inner {\n  max-width: 1180px;\n  margin: 0 auto;\n  display: flex;\n  flex-direction: column;\n  gap: 16px;\n}\n\n/* ── 4:5 Portrait Character Card Gallery ────────────────────────────────── */\n\n.tv3-card-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));\n  gap: 14px;\n}\n\n@container tv3-ws (max-width: 520px) {\n  .tv3-card-grid {\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n    gap: 10px;\n  }\n}\n\n.tv3-char-tile {\n  position: relative;\n  display: flex;\n  flex-direction: column;\n  border-radius: 13px;\n  overflow: hidden;\n  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2)));\n  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04)));\n  cursor: pointer;\n  transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;\n  text-align: left;\n  padding: 0;\n}\n\n.tv3-char-tile:hover {\n  transform: translateY(-2px);\n  border-color: var(--dsw-alias-border-selected, #4d6bfe);\n  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.1);\n}\n\n.tv3-char-tile-default {\n  border-color: var(--dsw-alias-border-selected, #4d6bfe);\n}\n\n.tv3-char-poster {\n  position: relative;\n  width: 100%;\n  aspect-ratio: 4 / 5;\n  overflow: hidden;\n  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));\n  display: flex;\n  align-items: center;\n  justify-content: center;\n}\n\n.tv3-char-poster img {\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n  display: block;\n}\n\n.tv3-char-monogram {\n  width: 100%;\n  height: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  font-size: 46px;\n  font-weight: 700;\n  color: var(--dsw-alias-label-on-color, #ffffff);\n  letter-spacing: -0.02em;\n  user-select: none;\n}\n\n.tv3-char-poster-top {\n  position: absolute;\n  top: 8px;\n  left: 8px;\n  right: 8px;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  pointer-events: none;\n}\n\n.tv3-char-meta {\n  padding: 10px 11px 11px;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  flex: 1;\n}\n\n.tv3-char-name {\n  font-size: 13.5px;\n  font-weight: 650;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.tv3-char-desc {\n  font-size: 11.5px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  display: -webkit-box;\n  -webkit-line-clamp: 2;\n  -webkit-box-orient: vertical;\n  overflow: hidden;\n  line-height: 1.4;\n  min-height: 32px;\n}\n\n.tv3-char-badges {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n  margin-top: auto;\n}\n\n/* ── Horizontal List Rows (Worldbooks / Presets / Personas / Regex) ─────── */\n\n.tv3-list {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.tv3-list-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 12px 14px;\n  border-radius: 11px;\n  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18)));\n  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-card-fill, rgba(127, 127, 127, 0.04)));\n  transition: background-color 0.14s ease, border-color 0.14s ease;\n}\n\n.tv3-list-row-click {\n  cursor: pointer;\n}\n\n.tv3-list-row-click:hover {\n  background: var(--dsw-alias-card-fill-hover, var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.08)));\n  border-color: var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));\n}\n\n.tv3-list-main {\n  min-width: 0;\n  flex: 1 1 auto;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.tv3-list-title {\n  font-size: 13.5px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  display: flex;\n  align-items: center;\n  gap: 7px;\n  flex-wrap: wrap;\n}\n\n.tv3-list-sub {\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.tv3-section-label {\n  font-size: 12px;\n  font-weight: 650;\n  text-transform: uppercase;\n  letter-spacing: 0.04em;\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  margin: 4px 0 6px;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n}\n\n/* ── Settings Summary Entry ─────────────────────────────────────────────── */\n\n.tv3-settings-entry {\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n  max-width: 780px;\n}\n\n.tv3-stat-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));\n  gap: 10px;\n}\n\n.tv3-stat-box {\n  padding: 12px 14px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03));\n  display: flex;\n  flex-direction: column;\n  gap: 3px;\n}\n\n.tv3-stat-num {\n  font-size: 20px;\n  font-weight: 700;\n  font-variant-numeric: tabular-nums;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-stat-label {\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n/* ── Master-Detail Prompt Module Workbench (PromptsTab) ─────────────────── */\n\n.tv3-mod-workbench {\n  display: grid;\n  grid-template-columns: 310px minmax(0, 1fr);\n  min-height: 540px;\n  height: calc(100vh - 280px);\n  max-height: 820px;\n  border-radius: 12px;\n  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2)));\n  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-card-fill, transparent));\n  overflow: hidden;\n}\n\n.tv3-mod-rail {\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n  border-right: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03));\n}\n\n.tv3-mod-rail-top {\n  flex: none;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 12px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.14));\n}\n\n.tv3-mod-rail-list {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow-y: auto;\n  padding: 6px;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.tv3-mod-inline-reader {\n  padding: 12px 14px;\n  border-radius: 9px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  background: var(--dsw-alias-bg-base, transparent);\n  font-size: 13.5px;\n  line-height: 1.75;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  cursor: text;\n}\n\n.tv3-mod-item {\n  position: relative;\n  flex: 0 0 auto;\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  padding: 9px 10px;\n  border-radius: 9px;\n  border: 1px solid transparent;\n  background: transparent;\n  cursor: pointer;\n  text-align: left;\n  transition: background-color 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;\n}\n\n.tv3-mod-item:hover {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.08));\n}\n\n.tv3-mod-item:focus-visible {\n  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));\n  outline-offset: -2px;\n}\n\n.tv3-mod-item-active {\n  background: var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.1));\n  border-color: var(--dsw-alias-border-selected, rgba(77, 107, 254, 0.34));\n  box-shadow: inset 3px 0 0 var(--dsw-alias-state-business-primary, #4d6bfe);\n}\n\n.tv3-mod-item-disabled {\n  opacity: 0.58;\n}\n\n.tv3-mod-item-active.tv3-mod-item-disabled {\n  opacity: 0.85;\n}\n\n.tv3-mod-item-body {\n  flex: 1 1 auto;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 3px;\n}\n\n.tv3-mod-item-head {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n\n.tv3-mod-idx {\n  font-size: 11px;\n  font-variant-numeric: tabular-nums;\n  font-weight: 600;\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  flex-shrink: 0;\n}\n\n.tv3-mod-name {\n  font-size: 13px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.tv3-mod-excerpt {\n  font-size: 11.5px;\n  line-height: 1.4;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.tv3-mod-meta {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  font-size: 11px;\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  font-variant-numeric: tabular-nums;\n}\n\n.tv3-mod-pane {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n  min-height: 0;\n  background: var(--dsw-alias-bg-base, transparent);\n}\n\n.tv3-mod-pane-head {\n  flex: none;\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  padding: 12px 16px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.14));\n}\n\n.tv3-mod-pane-bar {\n  flex: none;\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 8px 16px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.12));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03));\n}\n\n.tv3-mod-reader {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow-y: auto;\n  padding: 20px 26px 28px;\n  font-size: 14px;\n  line-height: 1.8;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  cursor: text;\n}\n\n.tv3-mod-reader-inner {\n  max-width: 76ch;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.tv3-mod-line {\n  white-space: pre-wrap;\n  word-break: break-word;\n  margin: 0;\n}\n\n.tv3-mod-line-heading {\n  font-weight: 650;\n  font-size: 14.5px;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  margin-top: 8px;\n  padding-bottom: 3px;\n  border-bottom: 1px dashed var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n}\n\n.tv3-mod-line-empty {\n  height: 8px;\n}\n\n.tv3-mod-token-macro {\n  display: inline;\n  padding: 1px 5px;\n  border-radius: 5px;\n  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;\n  font-size: 12.5px;\n  background: var(--dsw-alias-state-business-tertiary, rgba(77, 107, 254, 0.14));\n  color: var(--dsw-alias-state-business-primary, #4d6bfe);\n}\n\n.tv3-mod-token-tag {\n  display: inline;\n  padding: 1px 4px;\n  border-radius: 4px;\n  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;\n  font-size: 12.5px;\n  background: var(--dsw-alias-markdown-inline-code, rgba(127, 127, 127, 0.14));\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n.tv3-mod-editor-wrap {\n  flex: 1 1 auto;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  padding: 14px 16px;\n}\n\n.tv3-mod-editor {\n  flex: 1 1 auto;\n  min-height: 360px;\n  width: 100%;\n  resize: none;\n  font-size: 13.5px;\n  line-height: 1.72;\n  padding: 14px 16px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22));\n  background: var(--dsw-alias-bg-base, transparent);\n  color: var(--dsw-alias-label-primary, #1f2328);\n  font-family: inherit;\n}\n\n.tv3-mod-editor:focus {\n  outline: none;\n  border-color: var(--dsw-alias-border-selected, #4d6bfe);\n  box-shadow: 0 0 0 2px var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.16));\n}\n\n.tv3-mod-preview-box {\n  margin: 4px 0 4px 24px;\n  padding: 10px 12px;\n  border-radius: 8px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  background: var(--dsw-alias-bg-base, transparent);\n  font-size: 12.5px;\n  line-height: 1.65;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  white-space: pre-wrap;\n  word-break: break-word;\n  max-height: 220px;\n  overflow-y: auto;\n}\n\n@container tv3-ws (max-width: 820px) {\n  .tv3-mod-workbench {\n    grid-template-columns: minmax(0, 1fr);\n    height: auto;\n    max-height: none;\n  }\n\n  .tv3-mod-rail {\n    border-right: none;\n    border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n    max-height: 250px;\n  }\n\n  .tv3-mod-pane {\n    min-height: 420px;\n  }\n}\n\n/* ── Worldbook Trigger Heatmap & Batch Card Toolbar (v3.4.0) ───────────── */\n\n.tv3-hm-legend {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n.tv3-hm-dot {\n  width: 9px;\n  height: 9px;\n  border-radius: 999px;\n  display: inline-block;\n}\n\n.tv3-hm-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(152px, 1fr));\n  gap: 8px;\n}\n\n.tv3-hm-cell {\n  display: flex;\n  flex-direction: column;\n  align-items: flex-start;\n  gap: 3px;\n  padding: 8px 10px;\n  border-radius: 8px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n  color: var(--dsw-alias-label-primary, #1f2328);\n  text-align: left;\n  cursor: pointer;\n  transition: transform 0.12s ease, border-color 0.12s ease;\n  font-family: inherit;\n}\n\n.tv3-hm-cell:hover {\n  transform: translateY(-1px);\n  border-color: var(--dsw-alias-border-selected, #4d6bfe);\n}\n\n.tv3-hm-cell-name {\n  font-size: 12px;\n  font-weight: 600;\n  width: 100%;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.tv3-hm-cell-meta {\n  font-size: 11px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  width: 100%;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.tv3-hm-constant {\n  background: rgba(77, 107, 254, 0.13);\n  border-color: rgba(77, 107, 254, 0.36);\n}\n\n.tv3-hm-hit {\n  background: rgba(16, 185, 129, 0.14);\n  border-color: rgba(16, 185, 129, 0.42);\n}\n\n.tv3-hm-evicted {\n  background: rgba(245, 158, 11, 0.15);\n  border-color: rgba(245, 158, 11, 0.45);\n}\n\n.tv3-hm-idle {\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n}\n\n.tv3-hm-disabled {\n  opacity: 0.52;\n}\n\n.tv3-hm-risk,\n.tv3-hm-cell-issue {\n  box-shadow: inset 0 0 0 1.5px rgba(239, 68, 68, 0.58);\n}\n\n.tv3-hm-dot.tv3-hm-risk {\n  background: rgba(239, 68, 68, 0.8);\n  box-shadow: none;\n}\n\n.tv3-batch-bar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 10px 14px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-selected, rgba(77, 107, 254, 0.4));\n  background: var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.08));\n}\n\n.tv3-char-tile-picked {\n  border-color: var(--dsw-alias-border-selected, #4d6bfe);\n  box-shadow: 0 0 0 2px var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.2));\n}\n\n@container tv3-ws (max-width: 640px) {\n  .tv3-ws-header {\n    padding: 12px 14px 10px;\n  }\n\n  .tv3-ws-tabs-row {\n    padding: 8px 14px;\n  }\n\n  .tv3-ws-body {\n    padding: 14px 14px 32px;\n  }\n\n  .tv3-hm-grid {\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n  }\n}\n\n/* ── ComfyUI Workspace Preview & Sidebar Gallery ──────────────────────────── */\n.tv3-comfy-preview {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  align-items: flex-start;\n}\n\n.tv3-comfy-img {\n  display: block;\n  max-width: 100%;\n  max-height: 460px;\n  object-fit: contain;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));\n}\n\n.tv3-comfy-sidebar-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 8px;\n}\n\n.tv3-comfy-thumb {\n  border-radius: 9px;\n  overflow: hidden;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n  display: flex;\n  flex-direction: column;\n}\n\n.tv3-comfy-thumb-wrap {\n  position: relative;\n  cursor: zoom-in;\n}\n\n.tv3-comfy-thumb-img {\n  display: block;\n  width: 100%;\n  aspect-ratio: 1 / 1;\n  object-fit: cover;\n  cursor: zoom-in;\n}\n\n.tv3-comfy-video-tag {\n  position: absolute;\n  top: 6px;\n  left: 6px;\n  padding: 2px 6px;\n  border-radius: 999px;\n  font-size: 10.5px;\n  font-weight: 600;\n  color: #fff;\n  background: rgba(15, 23, 42, 0.78);\n  pointer-events: none;\n}\n\n.tv3-comfy-thumb-foot {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  padding: 4px 6px;\n  gap: 4px;\n}\n\n.tv3-comfy-thumb-meta {\n  font-size: 11px;\n  color: var(--dsw-alias-label-secondary, #6b7280);\n}\n\n/* ── Illustration Studio Modal (Paragraph Picker, Batch & 4/9 Comic Grid) ── */\n.tv3-comfy-para-list {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  max-height: 210px;\n  overflow-y: auto;\n  padding-right: 4px;\n}\n\n.tv3-comfy-para-item {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  padding: 7px 10px;\n  border-radius: 8px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03));\n  cursor: pointer;\n  font-size: 12.5px;\n  line-height: 1.5;\n}\n\n.tv3-comfy-para-picked {\n  border-color: var(--dsw-alias-state-business-primary, #4d6bfe);\n  background: rgba(77, 107, 254, 0.08);\n}\n\n.tv3-comfy-para-num {\n  flex: none;\n  font-weight: 600;\n  font-size: 11.5px;\n  color: var(--dsw-alias-state-business-primary, #4d6bfe);\n}\n\n.tv3-comfy-para-text {\n  flex: 1 1 auto;\n  min-width: 0;\n  display: -webkit-box;\n  -webkit-line-clamp: 3;\n  -webkit-box-orient: vertical;\n  overflow: hidden;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-comfy-panel-grid-2 {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 10px;\n}\n\n.tv3-comfy-panel-grid-3 {\n  display: grid;\n  grid-template-columns: repeat(3, minmax(0, 1fr));\n  gap: 8px;\n}\n\n.tv3-comfy-panel-box {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  padding: 8px;\n  border-radius: 9px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03));\n}\n\n.tv3-comfy-result-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));\n  gap: 10px;\n}\n\n.tv3-comfy-result-item {\n  border-radius: 9px;\n  overflow: hidden;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n}\n\n.tv3-comfy-result-img {\n  display: block;\n  width: 100%;\n  max-height: 260px;\n  object-fit: cover;\n}\n";

var sessionCss = "/* ── Session Header Chip ────────────────────────────────────────────────── */\n\n.tv3-chip-wrap {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n}\n\n.tv3-header-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  height: 28px;\n  padding: 0 10px;\n  border-radius: 999px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));\n  background: transparent;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  font-size: 12px;\n  font-weight: 550;\n  cursor: pointer;\n  max-width: 180px;\n  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;\n}\n\n.tv3-header-chip:hover {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.1));\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-header-chip-on {\n  background: var(--dsw-alias-interactive-bg-active, rgba(77, 107, 254, 0.12));\n  border-color: var(--dsw-alias-border-selected, rgba(77, 107, 254, 0.35));\n  color: var(--dsw-alias-state-business-primary, #4d6bfe);\n}\n\n.tv3-header-chip-name {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.tv3-session-modal-grid {\n  display: grid;\n  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);\n  gap: 18px;\n}\n\n/* ── Per-Session Worldbook / Module Pickers ─────────────────────────────── */\n\n.tv3-picker-list {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.tv3-picker-card {\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.03)));\n  overflow: hidden;\n  transition: border-color 0.14s ease, background-color 0.14s ease;\n}\n\n.tv3-picker-card-on {\n  border-color: var(--dsw-alias-border-selected, rgba(77, 107, 254, 0.36));\n  background: var(--dsw-alias-bg-layer-1, rgba(77, 107, 254, 0.04));\n}\n\n.tv3-picker-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 8px 10px;\n  flex-wrap: wrap;\n}\n\n.tv3-picker-check-label {\n  display: inline-flex;\n  align-items: center;\n  gap: 7px;\n  min-width: 0;\n  flex: 1 1 160px;\n  cursor: pointer;\n  user-select: none;\n}\n\n.tv3-checkbox {\n  width: 15px;\n  height: 15px;\n  margin: 0;\n  flex-shrink: 0;\n  accent-color: var(--dsw-alias-state-business-primary, #4d6bfe);\n  cursor: pointer;\n}\n\n.tv3-checkbox:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.tv3-picker-title {\n  font-size: 12.5px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.tv3-picker-expand-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding: 3px 8px;\n  border-radius: 7px;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22));\n  background: var(--dsw-alias-bg-base, transparent);\n  color: var(--dsw-alias-label-secondary, #57606a);\n  font-family: inherit;\n  font-size: 11.5px;\n  font-weight: 550;\n  line-height: 1.3;\n  cursor: pointer;\n  white-space: nowrap;\n  flex-shrink: 0;\n  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;\n}\n\n.tv3-picker-expand-btn:hover {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.1));\n  color: var(--dsw-alias-label-primary, #1f2328);\n  border-color: var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.32));\n}\n\n.tv3-picker-expand-btn:focus-visible {\n  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));\n  outline-offset: 1px;\n}\n\n.tv3-picker-body {\n  padding: 8px 10px 10px;\n  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.14));\n  background: var(--dsw-alias-bg-base, transparent);\n  display: flex;\n  flex-direction: column;\n  gap: 7px;\n}\n\n.tv3-picker-toolbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.tv3-picker-search {\n  flex: 1 1 150px;\n  padding: 4px 8px;\n  font-size: 12px;\n  border-radius: 7px;\n}\n\n.tv3-entry-checklist {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  max-height: 210px;\n  overflow-y: auto;\n  padding-right: 2px;\n}\n\n.tv3-entry-check-item {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 5px 7px;\n  border-radius: 7px;\n  cursor: pointer;\n  user-select: none;\n  transition: background-color 0.12s ease;\n}\n\n.tv3-entry-check-item:hover {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.08));\n}\n\n.tv3-entry-check-disabled {\n  opacity: 0.56;\n  cursor: not-allowed;\n}\n\n.tv3-entry-check-disabled:hover {\n  background: transparent;\n}\n\n.tv3-entry-check-main {\n  min-width: 0;\n  flex: 1 1 auto;\n  display: flex;\n  flex-direction: column;\n  gap: 1px;\n}\n\n.tv3-entry-check-name {\n  font-size: 12px;\n  font-weight: 550;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.tv3-entry-check-meta {\n  font-size: 11px;\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.tv3-entry-check-tags {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  flex-shrink: 0;\n}\n\n/* ── Context Meter ──────────────────────────────────────────────────────── */\n\n.tv3-meter-bar {\n  height: 7px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--dsw-alias-interactive-bg-active, rgba(127, 127, 127, 0.16));\n  overflow: hidden;\n  margin: 6px 0 10px;\n}\n\n.tv3-meter-fill {\n  height: 100%;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--dsw-alias-state-business-primary, #4d6bfe);\n  transition: width 0.2s ease;\n}\n\n.tv3-meter-rows {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n}\n\n.tv3-meter-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n.tv3-meter-val {\n  font-variant-numeric: tabular-nums;\n  font-weight: 550;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n/* ── Hero Launcher (conversation.input.dock) ────────────────────────────── */\n\n.tv3-hero {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 10px 12px;\n  padding: 10px 12px;\n  border-radius: 12px;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-card-fill, rgba(127, 127, 127, 0.04)));\n  margin-bottom: 6px;\n}\n\n.tv3-hero-compact {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  text-align: center;\n  gap: 8px;\n  padding: 10px 12px;\n  border-radius: 10px;\n  border: 1px dashed var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22));\n  background: var(--dsw-alias-settings-card-fill, transparent);\n  margin-bottom: 6px;\n  font-size: 12.5px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n@container tv3-sb (max-width: 340px) {\n  .tv3-var-leaf {\n    flex-direction: column;\n    align-items: stretch;\n  }\n}\n\n.tv3-hero-avatar {\n  width: 44px;\n  height: 54px;\n  border-radius: 8px;\n  overflow: hidden;\n  flex-shrink: 0;\n  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.15));\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  font-weight: 700;\n  color: var(--dsw-alias-label-on-color, #ffffff);\n}\n\n.tv3-hero-avatar img {\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n  display: block;\n}\n\n.tv3-hero-main {\n  flex: 1 1 auto;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 3px;\n}\n\n.tv3-hero-top {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.tv3-hero-name {\n  font-size: 13px;\n  font-weight: 650;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-hero-snippet {\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.tv3-hero-actions {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  flex-shrink: 0;\n  flex-wrap: wrap;\n}\n\n/* ── Right Sidebar Inspector ────────────────────────────────────────────── */\n\n.tv3-sidebar {\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  min-height: 0;\n  overflow: hidden;\n  container-type: inline-size;\n  container-name: tv3-sb;\n}\n\n.tv3-sidebar-head {\n  flex: none;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 12px 14px 10px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n}\n\n.tv3-sidebar-body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow-y: auto;\n  padding: 12px 14px 24px;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n}\n\n/* ── Variable Tree & Diff Badges ────────────────────────────────────────── */\n\n.tv3-diff-box {\n  border-radius: 10px;\n  padding: 9px 11px;\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.05));\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.tv3-diff-item {\n  display: flex;\n  align-items: baseline;\n  gap: 6px;\n  flex-wrap: wrap;\n  font-size: 12px;\n  line-height: 1.45;\n}\n\n.tv3-diff-path {\n  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;\n  font-size: 11.5px;\n  color: var(--dsw-alias-json-tree-property, #0550ae);\n  font-weight: 600;\n}\n\n.tv3-diff-before {\n  text-decoration: line-through;\n  color: var(--dsw-alias-state-error-primary, #dc2626);\n  opacity: 0.85;\n  font-size: 11.5px;\n}\n\n.tv3-diff-after {\n  color: var(--dsw-alias-state-success-primary, #10b981);\n  font-weight: 600;\n  font-size: 11.5px;\n}\n\n.tv3-var-group {\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  border-radius: 10px;\n  overflow: hidden;\n  background: var(--dsw-alias-settings-card-fill, transparent);\n}\n\n.tv3-var-group-hd {\n  width: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 7px 10px;\n  border: none;\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.05));\n  color: var(--dsw-alias-json-tree-property, var(--dsw-alias-label-primary, #1f2328));\n  font-size: 12px;\n  font-weight: 600;\n  cursor: pointer;\n  text-align: left;\n}\n\n.tv3-var-group-bd {\n  padding: 6px 10px 8px;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.tv3-var-leaf {\n  display: grid;\n  grid-template-columns: minmax(76px, 0.42fr) minmax(0, 1fr);\n  align-items: center;\n  gap: 8px;\n  font-size: 12px;\n}\n\n.tv3-var-key {\n  color: var(--dsw-alias-json-tree-property, var(--dsw-alias-label-secondary, #57606a));\n  font-weight: 550;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.tv3-var-input {\n  padding: 4px 8px;\n  font-size: 12px;\n  border-radius: 6px;\n}\n\n.tv3-var-num {\n  color: var(--dsw-alias-json-tree-number, #0550ae);\n}\n\n.tv3-var-str {\n  color: var(--dsw-alias-json-tree-string, var(--dsw-alias-label-primary, #1f2328));\n}\n\n/* ── Stream Truncation & Anomaly Diagnostic Banner ──────────────────────── */\n\n.tv3-stream-banner {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 10px 12px;\n  margin-bottom: 8px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.06));\n  font-size: 12.5px;\n  line-height: 1.45;\n  flex-wrap: wrap;\n}\n\n.tv3-stream-banner-warn {\n  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 42%, transparent);\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 9%, var(--dsw-alias-bg-base, transparent));\n}\n\n.tv3-stream-banner-danger {\n  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 44%, transparent);\n  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 9%, var(--dsw-alias-bg-base, transparent));\n}\n\n.tv3-stream-banner-main {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  min-width: 0;\n  flex: 1 1 260px;\n}\n\n.tv3-stream-banner-head {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  flex-wrap: wrap;\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-stream-banner-warn .tv3-stream-banner-head svg {\n  color: var(--dsw-alias-state-warn-primary, #d97706);\n}\n\n.tv3-stream-banner-danger .tv3-stream-banner-head svg {\n  color: var(--dsw-alias-state-error-primary, #dc2626);\n}\n\n.tv3-stream-banner-title {\n  font-size: 13px;\n  font-weight: 600;\n}\n\n.tv3-stream-banner-desc {\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  word-break: break-word;\n}\n\n.tv3-stream-banner-hint {\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-stream-banner-actions {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  flex-shrink: 0;\n  flex-wrap: wrap;\n}\n";

var rendererCss = "/* ── Sandboxed HUD Inline & Floating Chrome ─────────────────────────────── */\n\n.tv3-hud-host {\n  margin: 10px 0 6px;\n  border-radius: 12px;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-bg-layer-1, transparent);\n  overflow: hidden;\n}\n\n.tv3-hud-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 6px 10px;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.14));\n  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06));\n  font-size: 11.5px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n.tv3-hud-frame {\n  display: block;\n  width: 100%;\n  border: none;\n  background: transparent;\n  min-height: 48px;\n}\n\n/* hidden 属性默认 display:none 会被上面的 display:block 覆盖，\n   导致「展开/收起」点了没反应、默认收起也收不起来。显式补回。 */\n.tv3-hud-frame[hidden] {\n  display: none;\n}\n\n.tv3-hud-float {\n  position: fixed;\n  z-index: 9400;\n  display: flex;\n  flex-direction: column;\n  border-radius: 13px;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));\n  background: var(--dsw-alias-bg-base, #ffffff);\n  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.28);\n  overflow: hidden;\n  resize: both;\n  min-width: 300px;\n  min-height: 200px;\n  max-width: 92vw;\n  max-height: 88vh;\n}\n\n.tv3-hud-float-hd {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 8px 12px;\n  cursor: move;\n  user-select: none;\n  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.08));\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  font-size: 12.5px;\n  font-weight: 600;\n}\n\n.tv3-hud-float-bd {\n  flex: 1 1 auto;\n  min-height: 0;\n  display: flex;\n}\n\n.tv3-hud-float-bd .tv3-hud-frame {\n  height: 100%;\n  flex: 1;\n}\n\n/* ── Native Fallback Status Card, Options & Safe Media ──────────────────── */\n\n.tv3-status-card {\n  margin: 10px 0 6px;\n  border-radius: 12px;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04)));\n  overflow: hidden;\n  font-size: 12.5px;\n}\n\n.tv3-status-card summary {\n  cursor: pointer;\n  padding: 9px 13px;\n  font-weight: 600;\n  font-size: 12.5px;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.06));\n  user-select: none;\n}\n\n.tv3-status-body {\n  padding: 10px 13px 12px;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.tv3-status-group {\n  margin-top: 6px;\n  font-size: 11px;\n  font-weight: 650;\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  letter-spacing: 0.03em;\n}\n\n.tv3-status-line {\n  display: flex;\n  align-items: baseline;\n  gap: 8px;\n  line-height: 1.5;\n  word-break: break-word;\n}\n\n.tv3-status-k {\n  font-weight: 600;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  flex-shrink: 0;\n}\n\n.tv3-status-v {\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-options-box {\n  margin: 8px 0 4px;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.tv3-options-title {\n  font-size: 11.5px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n}\n\n.tv3-option-btn {\n  text-align: left;\n  font: inherit;\n  font-size: 12.5px;\n  padding: 8px 12px;\n  border-radius: 9px;\n  cursor: pointer;\n  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22));\n  background: var(--dsw-alias-card-fill, rgba(127, 127, 127, 0.06));\n  color: var(--dsw-alias-label-primary, #1f2328);\n  transition: border-color 0.14s ease, background-color 0.14s ease;\n}\n\n.tv3-option-btn:hover {\n  border-color: var(--dsw-alias-border-selected, #4d6bfe);\n  background: var(--dsw-alias-interactive-bg-hover, rgba(77, 107, 254, 0.08));\n}\n\n.tv3-media-box {\n  margin: 8px 0;\n  display: flex;\n  flex-wrap: wrap;\n  gap: 10px;\n}\n\n.tv3-media-el {\n  max-width: 100%;\n  max-height: 420px;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n  display: block;\n}\n\n.tv3-details-native {\n  margin: 8px 0;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n  padding: 8px 12px;\n}\n\n.tv3-details-native summary {\n  cursor: pointer;\n  font-size: 12.5px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-secondary, #57606a);\n}\n\n.tv3-details-body {\n  margin-top: 8px;\n  font-size: 12.5px;\n  line-height: 1.55;\n  white-space: pre-wrap;\n  word-break: break-word;\n}\n\n.tv3-slot-top {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-bottom: 10px;\n}\n\n.tv3-slot-bottom {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-top: 10px;\n}\n\n.tv3-cot-card {\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n  padding: 7px 12px;\n  font-size: 12.5px;\n}\n\n.tv3-cot-card summary {\n  cursor: pointer;\n  font-weight: 600;\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  user-select: none;\n}\n\n.tv3-cot-body {\n  margin-top: 8px;\n  padding-top: 8px;\n  border-top: 1px dashed var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  font-size: 12px;\n  line-height: 1.6;\n  color: var(--dsw-alias-label-secondary, #57606a);\n  white-space: pre-wrap;\n  word-break: break-word;\n}\n\n.tv3-comment-card {\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n  padding: 9px 12px;\n}\n\n.tv3-comment-title {\n  font-size: 11.5px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  margin-bottom: 4px;\n}\n\n.tv3-comment-body {\n  font-size: 12.5px;\n  line-height: 1.55;\n  color: var(--dsw-alias-label-primary, #1f2328);\n  white-space: pre-wrap;\n  word-break: break-word;\n}\n\n/* ── Folded Raw Directive Blocks & Toggle Pill ──────────────────────────── */\n\n[data-tv3-folded='1'],\n[data-tv3-sig] [data-tv3-folded='1'] {\n  display: none;\n}\n\n[data-tv3-show-raw='1'] [data-tv3-folded='1'],\n[data-tv3-sig][data-tv3-show-raw='1'] [data-tv3-folded='1'] {\n  display: block;\n  margin: 6px 0;\n  padding: 8px 10px;\n  border-radius: 8px;\n  border: 1px dashed var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n  color: var(--dsw-alias-label-secondary, #57606a);\n  font-size: 12px;\n}\n\n.tv3-fold-pill {\n  box-sizing: border-box;\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  margin: 6px 0 2px;\n  padding: 3px 10px;\n  border-radius: 999px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.05));\n  color: var(--dsw-alias-label-tertiary, #6e7781);\n  font-family: inherit;\n  font-size: 11.5px;\n  font-weight: 500;\n  line-height: 1.4;\n  cursor: pointer;\n  user-select: none;\n  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;\n}\n\n.tv3-fold-pill:hover {\n  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.12));\n  border-color: var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.3));\n  color: var(--dsw-alias-label-primary, #1f2328);\n}\n\n.tv3-fold-pill:focus-visible {\n  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));\n  outline-offset: 1px;\n}\n\n/* ── Local ComfyUI In-Chat Illustration Trailer ───────────────────────────── */\n.tv3-illus-host {\n  margin-top: 8px;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.tv3-illus-grid {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 10px;\n}\n\n.tv3-illus-card {\n  max-width: 340px;\n  border-radius: 10px;\n  overflow: hidden;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.2));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.04));\n}\n\n.tv3-illus-img {\n  display: block;\n  width: 100%;\n  max-height: 380px;\n  object-fit: cover;\n  cursor: zoom-in;\n}\n\n.tv3-illus-caption {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 6px 10px;\n  font-size: 11.5px;\n  color: var(--dsw-alias-label-secondary, #6b7280);\n}\n\n.tv3-illus-media-wrap {\n  position: relative;\n}\n\n.tv3-illus-video-badge {\n  position: absolute;\n  top: 8px;\n  left: 8px;\n  padding: 2px 7px;\n  border-radius: 999px;\n  font-size: 11px;\n  font-weight: 600;\n  color: #fff;\n  background: rgba(15, 23, 42, 0.78);\n  pointer-events: none;\n}\n\n.tv3-illus-actions {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  flex-shrink: 0;\n}\n\n.tv3-illus-act {\n  border: none;\n  background: transparent;\n  color: var(--dsw-alias-state-business-primary, #4d6bfe);\n  font-size: 11.5px;\n  font-weight: 500;\n  cursor: pointer;\n  padding: 2px 6px;\n  border-radius: 6px;\n}\n\n.tv3-illus-act:hover {\n  background: rgba(77, 107, 254, 0.12);\n}\n\n.tv3-illus-del {\n  border: none;\n  background: transparent;\n  color: var(--dsw-alias-state-error-primary, #dc2626);\n  font-size: 11.5px;\n  cursor: pointer;\n  padding: 2px 6px;\n  border-radius: 6px;\n}\n\n.tv3-illus-del:hover {\n  background: rgba(220, 38, 38, 0.1);\n}\n\n.tv3-illus-bar {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.tv3-illus-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  padding: 4px 10px;\n  border-radius: 999px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));\n  background: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.05));\n  color: var(--dsw-alias-label-primary, #1f2328);\n  font-size: 12px;\n  cursor: pointer;\n  transition: background-color 0.14s ease, border-color 0.14s ease;\n}\n\n.tv3-illus-btn:hover:not(:disabled) {\n  border-color: var(--dsw-alias-state-business-primary, #4d6bfe);\n  background: rgba(77, 107, 254, 0.09);\n}\n\n.tv3-illus-btn:disabled {\n  opacity: 0.6;\n  cursor: wait;\n}\n\n.tv3-illus-status {\n  font-size: 11.5px;\n  color: var(--dsw-alias-label-secondary, #6b7280);\n}\n\n.tv3-illus-lightbox {\n  position: fixed;\n  inset: 0;\n  z-index: 9999;\n  background: rgba(0, 0, 0, 0.72);\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 24px;\n}\n\n.tv3-illus-lightbox-box {\n  max-width: min(92vw, 960px);\n  max-height: 90vh;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: 14px;\n  border-radius: 12px;\n  background: var(--dsw-alias-bg-base, #ffffff);\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.25));\n}\n\n.tv3-illus-lightbox-img {\n  display: block;\n  max-width: 100%;\n  max-height: 75vh;\n  object-fit: contain;\n  border-radius: 8px;\n}\n\n.tv3-illus-lightbox-meta {\n  font-size: 12px;\n  color: var(--dsw-alias-label-secondary, #6b7280);\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n";

var mobileCss = "/* dsh-tavern — Responsive & Mobile WebView Media Queries */\n\n/* 手机（dsh-go 网页模式）：App 的返回键/菜单键是悬浮在 WebView 之上的原生控件，\n   网页 DOM 无法盖住它们。弹层改为从原生键下方开始的全宽薄页，\n   原生键落在遮罩上，不再与弹层内容重叠。128px ≈ 原生键下缘(120dp)+8dp 余量。 */\n@media (pointer: coarse) and (max-width: 900px) {\n  .tv3-modal-backdrop {\n    align-items: flex-end;\n    padding: calc(env(safe-area-inset-top, 0px) + 128px) 0 0;\n  }\n  .tv3-modal {\n    max-width: 100%;\n    max-height: calc(100vh - env(safe-area-inset-top, 0px) - 128px);\n    border-radius: 16px 16px 0 0;\n  }\n  .tv3-modal-xl {\n    height: auto;\n  }\n}\n\n/* 手机会话顶栏空间窄：胶囊缩小并保证完整显示（不被裁切），\n   辅助的「酒馆状态」按钮在窄屏隐藏（侧栏仍可从工作台/原生面板进入）。\n   900px 与 dsh-go 网页手机布局的实际视口对齐（740px 实测不生效）。 */\n@media (max-width: 900px) {\n  .tv3-chip-wrap {\n    min-width: 0;\n    max-width: 100%;\n  }\n  .tv3-chip-wrap > .tv3-btn {\n    display: none;\n  }\n  .tv3-header-chip {\n    max-width: 110px;\n    height: 24px;\n    padding: 0 8px;\n    font-size: 11px;\n    gap: 4px;\n    flex-shrink: 1;\n    min-width: 0;\n  }\n  /* 名字 span 作为 flex 子项默认 min-width:auto=内容宽，不会收缩，\n     导致胶囊溢出被裁；置 0 才能真正省略号收进窄顶栏。 */\n  .tv3-header-chip-name {\n    min-width: 0;\n    flex: 0 1 auto;\n  }\n  .tv3-header-chip > svg {\n    flex-shrink: 0;\n  }\n}\n\n@media (max-width: 740px) {\n  .tv3-session-modal-grid {\n    grid-template-columns: minmax(0, 1fr);\n  }\n}\n";

const tavernCss = [baseCss, workspaceCss, sessionCss, rendererCss, mobileCss].join('\n\n');

/**
 * Unified SillyTavern Character Card Parser (PNG + JSON v1/v2/v3).
 *
 * Fixes historical asymmetry between dsh-tavern and dsh-muv-table:
 *  - Supports ALL 3 PNG text chunks: tEXt, zTXt (compressed), AND iTXt (uncompressed & compressed)
 *  - Prefers `ccv3`, falls back to `chara`
 *  - Preserves `extensions.regex_scripts` verbatim (zero macro stripping!)
 *  - Extracts `extensions.tavern_helper.scripts` metadata (handling both object & array shapes)
 *  - Merges `alternate_greetings` + `alternates` + `alternateGreetings` without dropping any variants
 *  - Extracts `character_book` into a linked Worldbook and extracts initial MVU/ERA variables
 */
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
function readUInt32BE(buf, offset) {
    return (((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0);
}
function decodeUtf8(bytes) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}
function decodeLatin1(bytes) {
    if (bytes.length === 0)
        return '';
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
    }
    if (typeof TextDecoder !== 'undefined') {
        try {
            return new TextDecoder('latin1').decode(bytes);
        }
        catch {
            // Fall through to chunked String.fromCharCode
        }
    }
    const chunks = [];
    const CHUNK = 32768;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
        chunks.push(String.fromCharCode(...slice));
    }
    return chunks.join('');
}
function decodeBase64Utf8(b64) {
    const cleaned = b64.replace(/\s+/g, '');
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(cleaned, 'base64').toString('utf8');
    }
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
        bytes[i] = bin.charCodeAt(i);
    return decodeUtf8(bytes);
}
function isPngBytes(bytes) {
    if (bytes.length < 8)
        return false;
    for (let i = 0; i < 8; i++) {
        if (bytes[i] !== PNG_SIGNATURE[i])
            return false;
    }
    return true;
}
/**
 * Extract raw SillyTavern JSON object from a PNG file buffer.
 * Supports tEXt, zTXt (requires inflateFn), and iTXt (uncompressed or compressed).
 */
function extractPngCardJson(bytes, inflateFn) {
    if (!isPngBytes(bytes)) {
        throw new Error('不是有效的 PNG 文件（文件头校验失败）');
    }
    const found = new Map();
    let offset = 8;
    while (offset + 8 <= bytes.length) {
        const length = readUInt32BE(bytes, offset);
        const type = decodeLatin1(bytes.subarray(offset + 4, offset + 8));
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd > bytes.length)
            break;
        const chunk = bytes.subarray(dataStart, dataEnd);
        if (type === 'tEXt') {
            const nul = chunk.indexOf(0);
            if (nul > 0) {
                const keyword = decodeLatin1(chunk.subarray(0, nul)).toLowerCase();
                if (keyword === 'chara' || keyword === 'ccv3') {
                    found.set(keyword, decodeLatin1(chunk.subarray(nul + 1)));
                }
            }
        }
        else if (type === 'iTXt') {
            const nul1 = chunk.indexOf(0);
            if (nul1 > 0 && nul1 + 3 <= chunk.length) {
                const keyword = decodeLatin1(chunk.subarray(0, nul1)).toLowerCase();
                if (keyword === 'chara' || keyword === 'ccv3') {
                    const compressionFlag = chunk[nul1 + 1];
                    let pos = nul1 + 3; // skip compressionFlag + compressionMethod
                    const nul2 = chunk.indexOf(0, pos); // end of languageTag
                    if (nul2 >= 0) {
                        pos = nul2 + 1;
                        const nul3 = chunk.indexOf(0, pos); // end of translatedKeyword
                        if (nul3 >= 0) {
                            const payloadBytes = chunk.subarray(nul3 + 1);
                            if (compressionFlag === 0) {
                                found.set(keyword, decodeUtf8(payloadBytes));
                            }
                        }
                    }
                }
            }
        }
        else if (type === 'IEND') {
            break;
        }
        offset = dataEnd + 4; // skip CRC
    }
    const rawPayload = found.get('ccv3') ?? found.get('chara');
    if (!rawPayload) {
        throw new Error('PNG 图片中未包含 SillyTavern 角色卡数据（缺少 chara / ccv3 元数据块；请上传原始 PNG 而非截图/JPG）');
    }
    // Payload is usually base64-encoded UTF-8 JSON, occasionally raw JSON
    const trimmed = rawPayload.trim();
    let jsonText = trimmed;
    if (!trimmed.startsWith('{')) {
        jsonText = decodeBase64Utf8(trimmed);
    }
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('角色卡 JSON 格式无效');
    }
    return parsed;
}
function parseStRegexScripts(rawList, scope = 'card', idPrefix = 'card-rx') {
    if (!Array.isArray(rawList))
        return [];
    const out = [];
    rawList.forEach((item, idx) => {
        if (!item || typeof item !== 'object')
            return;
        const r = item;
        const findRegex = typeof r.findRegex === 'string' ? r.findRegex : '';
        if (!findRegex.trim())
            return;
        const placement = Array.isArray(r.placement)
            ? r.placement.map(Number).filter((n) => n === 1 || n === 2)
            : [2];
        const subNum = Number(r.substituteRegex);
        out.push({
            id: String(r.id || `${idPrefix}-${idx + 1}`),
            name: String(r.scriptName || r.name || `${scope === 'preset' ? '预设' : '卡'}正则 ${idx + 1}`).trim(),
            findRegex,
            replaceString: typeof r.replaceString === 'string' ? r.replaceString : '',
            trimStrings: Array.isArray(r.trimStrings) ? r.trimStrings.map(String) : undefined,
            placement: placement.length > 0 ? placement : [2],
            disabled: r.disabled === true,
            markdownOnly: r.markdownOnly === true,
            promptOnly: r.promptOnly === true,
            minDepth: typeof r.minDepth === 'number' ? r.minDepth : null,
            maxDepth: typeof r.maxDepth === 'number' ? r.maxDepth : null,
            ...(Number.isFinite(subNum) && (subNum === 0 || subNum === 1 || subNum === 2)
                ? { substituteRegex: subNum }
                : {}),
            scope,
        });
    });
    return out;
}

function decodeBase64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
        out[i] = bin.charCodeAt(i);
    return out;
}
/** Downsample a PNG data URL into a compact portrait thumbnail (<= ~60 KB) for fast upload & storage. */
async function buildCompactAvatarThumbnail(pngBase64) {
    if (typeof document === 'undefined' || typeof Image === 'undefined')
        return undefined;
    return await new Promise((resolve) => {
        const img = new Image();
        const timer = window.setTimeout(() => resolve(undefined), 3000);
        img.onload = () => {
            window.clearTimeout(timer);
            try {
                const maxSide = 360;
                const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
                const w = Math.max(1, Math.round((img.naturalWidth || maxSide) * scale));
                const h = Math.max(1, Math.round((img.naturalHeight || maxSide) * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx)
                    return resolve(undefined);
                ctx.drawImage(img, 0, 0, w, h);
                const webp = canvas.toDataURL('image/webp', 0.82);
                if (webp.startsWith('data:image/webp;base64,') && webp.length < 320_000) {
                    return resolve(webp);
                }
                const jpeg = canvas.toDataURL('image/jpeg', 0.82);
                return resolve(jpeg.length < 320_000 ? jpeg : undefined);
            }
            catch {
                resolve(undefined);
            }
        };
        img.onerror = () => {
            window.clearTimeout(timer);
            resolve(undefined);
        };
        img.src = `data:image/png;base64,${pngBase64}`;
    });
}
/**
 * Fast-path client-side PNG metadata extraction:
 * For standard uncompressed `tEXt`/`iTXt` SillyTavern PNG cards (the vast majority),
 * extracts compact JSON + downsampled portrait thumbnail locally so we upload ~150 KB
 * instead of 15–30 MB base64 pixels twice. Falls back to full `fileBase64` for compressed `zTXt`.
 */
async function prepareCardImportRequest(payload) {
    if (payload.isPng && payload.fileBase64) {
        try {
            const bytes = decodeBase64ToBytes(payload.fileBase64);
            const parsed = extractPngCardJson(bytes);
            const avatarDataUrl = await buildCompactAvatarThumbnail(payload.fileBase64);
            return {
                fileName: payload.fileName,
                jsonText: JSON.stringify(parsed),
                ...(avatarDataUrl ? { avatarDataUrl } : {}),
            };
        }
        catch {
            // Compressed zTXt / iTXt chunk or non-standard PNG: fall back to Host inflateSync
        }
    }
    return {
        fileName: payload.fileName,
        fileBase64: payload.fileBase64,
        jsonText: payload.jsonText,
    };
}
const GREETING_TEMPLATES = [
    {
        label: '初遇切入',
        text: '细雨打在窗檐上，{{char}}抬眼看向推门而入的{{user}}，目光略作停顿后放下了手中的物件。\n\n“比约定时间早到了一会儿。先坐吧，外头风大。”',
    },
    {
        label: '日常互动',
        text: '午后的阳光斜斜洒在桌面上，{{char}}一边整理手头的琐事，一边随口朝{{user}}偏了偏头。\n\n“正好你也在——帮我拿个主意？”',
    },
    {
        label: '冲突转折',
        text: '空气骤然绷紧，{{char}}一步挡在门廊前，神色比平日冷静得多，低声向{{user}}示意。\n\n“别出声，情况有变。我们只有三分钟决定往哪边走。”',
    },
    {
        label: '久别重逢',
        text: '人群散去后的长街安静得出奇，{{char}}在路灯下站定，望着迎面走来的{{user}}，唇角终于露出一点真切的笑意。\n\n“好久不见，{{user}}。没想到会在这里碰上。”',
    },
];
function CardsTab() {
    const { bootstrap } = useBootstrap();
    const cards = bootstrap?.cards ?? [];
    const defaultCardId = bootstrap?.config.defaultCardId ?? null;
    const [query, setQuery] = react.useState('');
    const [selectedId, setSelectedId] = react.useState(null);
    const [draft, setDraft] = react.useState(null);
    const [dirty, setDirty] = react.useState(false);
    const [saving, setSaving] = react.useState(false);
    const [pendingImport, setPendingImport] = react.useState(null);
    const [importing, setImporting] = react.useState(false);
    const [urlImportOpen, setUrlImportOpen] = react.useState(false);
    const [importUrlText, setImportUrlText] = react.useState('');
    const [batchMode, setBatchMode] = react.useState(false);
    const [batchSelectedIds, setBatchSelectedIds] = react.useState([]);
    const selectedCard = react.useMemo(() => (selectedId ? cards.find((c) => c.id === selectedId) ?? null : null), [cards, selectedId]);
    react.useEffect(() => {
        if (selectedCard) {
            setDraft(JSON.parse(JSON.stringify(selectedCard)));
            setDirty(false);
        }
        else {
            setDraft(null);
            setDirty(false);
        }
    }, [selectedCard]);
    const filteredCards = react.useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q)
            return cards;
        return cards.filter((c) => c.name.toLowerCase().includes(q) ||
            c.description.toLowerCase().includes(q) ||
            c.tags.some((t) => t.toLowerCase().includes(q)));
    }, [cards, query]);
    const patchDraft = (patch) => {
        setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
        setDirty(true);
    };
    const handleInspectFile = async (payload) => {
        setImporting(true);
        try {
            const prepared = await prepareCardImportRequest(payload);
            const preview = await api.importCard({
                ...prepared,
                dryRun: true,
            });
            setPendingImport({
                request: prepared,
                preview,
                importEmbeddedWorldbook: Boolean(preview.inspection.embeddedWorldbook),
            });
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '解析角色卡失败', 'err');
        }
        finally {
            setImporting(false);
        }
    };
    const handleBatchImport = async (payloads) => {
        setImporting(true);
        let okCount = 0;
        const errors = [];
        try {
            for (const payload of payloads) {
                try {
                    const prepared = await prepareCardImportRequest(payload);
                    await api.importCard({
                        ...prepared,
                        dryRun: false,
                        importEmbeddedWorldbook: true,
                    });
                    okCount++;
                }
                catch (err) {
                    errors.push(`${payload.fileName}: ${err instanceof Error ? err.message : '解析失败'}`);
                }
            }
            await tavernStore.refreshAll();
            if (errors.length === 0) {
                tavernStore.toast(`批量导入完成：成功导入 ${okCount} 张角色卡（含内嵌世界书）`, 'ok');
            }
            else {
                tavernStore.toast(`批量导入完成：成功 ${okCount} 张，失败 ${errors.length} 张（${errors[0]}）`, okCount > 0 ? 'info' : 'err');
            }
        }
        finally {
            setImporting(false);
        }
    };
    const toggleBatchSelect = (cardId) => {
        setBatchSelectedIds((prev) => prev.includes(cardId) ? prev.filter((id) => id !== cardId) : [...prev, cardId]);
    };
    const handleBatchExport = () => {
        const picked = cards.filter((c) => batchSelectedIds.includes(c.id));
        if (picked.length === 0) {
            tavernStore.toast('请先勾选至少 1 张角色卡', 'info');
            return;
        }
        const embIds = new Set(picked.map((c) => c.embeddedWorldbookId).filter((id) => Boolean(id)));
        const linkedBooks = (bootstrap?.worldbooks ?? []).filter((w) => embIds.has(w.id));
        const bundle = {
            format: 'dsh-tavern-library-bundle',
            version: 1,
            exportedAt: Date.now(),
            appVersion: bootstrap?.version || '3.4.0',
            cards: picked,
            worldbooks: linkedBooks,
            presets: [],
            personas: [],
            regexRules: [],
        };
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tavern-cards-batch-${picked.length}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        tavernStore.toast(`已批量导出 ${picked.length} 张角色卡${linkedBooks.length > 0 ? `及 ${linkedBooks.length} 本内嵌世界书` : ''}（可在「正则与设置」一键导入）`, 'ok');
    };
    const handleImportFromUrl = async (directSave) => {
        const cleanUrl = importUrlText.trim();
        if (!cleanUrl) {
            tavernStore.toast('请粘贴角色卡下载链接（支持 Discord / SillyTavern 快速导入 URL）', 'info');
            return;
        }
        setImporting(true);
        try {
            const res = await api.importCardFromUrl({
                url: cleanUrl,
                dryRun: !directSave,
                importEmbeddedWorldbook: true,
            });
            if (directSave) {
                setImportUrlText('');
                setUrlImportOpen(false);
                await tavernStore.refreshAll();
                tavernStore.toast(`已从链接导入角色卡「${res.card?.name || res.inspection.card.name}」`, 'ok');
                if (res.card?.id)
                    setSelectedId(res.card.id);
            }
            else {
                setPendingImport({
                    request: {
                        fileName: cleanUrl.split('?')[0]?.split('/').pop() || 'remote-card.png',
                        jsonText: undefined,
                        fileBase64: undefined,
                    },
                    sourceUrl: cleanUrl,
                    preview: res,
                    importEmbeddedWorldbook: Boolean(res.inspection.embeddedWorldbook),
                });
            }
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '从链接导入角色卡失败', 'err');
        }
        finally {
            setImporting(false);
        }
    };
    const handleConfirmImport = async () => {
        if (!pendingImport)
            return;
        setImporting(true);
        try {
            const res = pendingImport.sourceUrl
                ? await api.importCardFromUrl({
                    url: pendingImport.sourceUrl,
                    dryRun: false,
                    importEmbeddedWorldbook: pendingImport.importEmbeddedWorldbook,
                })
                : await api.importCard({
                    ...pendingImport.request,
                    dryRun: false,
                    importEmbeddedWorldbook: pendingImport.importEmbeddedWorldbook,
                });
            setPendingImport(null);
            if (pendingImport.sourceUrl) {
                setImportUrlText('');
                setUrlImportOpen(false);
            }
            await tavernStore.refreshAll();
            tavernStore.toast(`已导入角色卡「${res.card?.name || res.inspection.card.name}」`, 'ok');
            if (res.card?.id)
                setSelectedId(res.card.id);
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '导入角色卡失败', 'err');
        }
        finally {
            setImporting(false);
        }
    };
    const handleCreateBlank = async () => {
        try {
            const created = await api.createCard({
                name: '新角色',
                description: '',
                personality: '',
                scenario: '',
                firstMessage: '',
                alternateGreetings: [],
                tags: [],
            });
            await tavernStore.refreshAll();
            setSelectedId(created.id);
            tavernStore.toast('已新建空白角色卡', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '新建失败', 'err');
        }
    };
    const handleSave = async () => {
        if (!draft)
            return;
        setSaving(true);
        try {
            await api.updateCard(draft.id, {
                name: draft.name.trim() || '未命名角色',
                creator: draft.creator,
                tags: draft.tags,
                description: draft.description,
                personality: draft.personality,
                scenario: draft.scenario,
                firstMessage: draft.firstMessage,
                alternateGreetings: draft.alternateGreetings,
                systemPrompt: draft.systemPrompt,
                postHistoryInstructions: draft.postHistoryInstructions,
                appearancePrompt: draft.appearancePrompt,
                regexScripts: draft.regexScripts,
            });
            await tavernStore.refreshAll();
            setDirty(false);
            tavernStore.toast('角色卡已保存', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err');
        }
        finally {
            setSaving(false);
        }
    };
    const handleSetDefault = async (cardId) => {
        try {
            await api.updateConfig({ defaultCardId: cardId });
            await tavernStore.refreshAll();
            tavernStore.toast('已设为新会话默认角色卡', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '设置失败', 'err');
        }
    };
    const handleDelete = async (card) => {
        if (!window.confirm(`确定删除角色卡「${card.name}」？此操作不可撤销。`))
            return;
        try {
            await api.deleteCard(card.id);
            setSelectedId(null);
            await tavernStore.refreshAll();
            tavernStore.toast(`已删除「${card.name}」`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
        }
    };
    // ── Detail Editor View ───────────────────────────────────────────────────
    if (draft && selectedCard) {
        const isDefault = defaultCardId === draft.id;
        return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => {
                                        if (dirty && !window.confirm('当前存在未保存更改，确定放弃并返回列表？'))
                                            return;
                                        setSelectedId(null);
                                    }, children: [jsxRuntime.jsx(IconChevron, { size: 15, dir: "left" }), jsxRuntime.jsx("span", { children: "\u8FD4\u56DE\u5217\u8868" })] }), jsxRuntime.jsx("strong", { style: { fontSize: 15 }, children: draft.name || '未命名角色' }), isDefault && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u9ED8\u8BA4\u5361" }), draft.compatSummary.hasHtmlStatusBar && jsxRuntime.jsx(Badge, { tone: "success", children: "HTML\u72B6\u6001\u680F" }), draft.compatSummary.hasVariables && jsxRuntime.jsx(Badge, { tone: "warn", children: "\u53D8\u91CF\u7CFB\u7EDF" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [!isDefault && (jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => void handleSetDefault(draft.id), children: [jsxRuntime.jsx(IconCheck, { size: 14 }), jsxRuntime.jsx("span", { children: "\u8BBE\u4E3A\u9ED8\u8BA4\u5361" })] })), jsxRuntime.jsxs("a", { href: api.exportCardUrl(draft.id), download: `${draft.name || 'card'}.json`, className: "tv3-btn tv3-btn-secondary tv3-btn-sm", style: { textDecoration: 'none' }, children: [jsxRuntime.jsx(IconDownload, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5BFC\u51FA ST V2 JSON" })] }), jsxRuntime.jsxs(Button, { variant: "danger", size: "sm", onClick: () => void handleDelete(selectedCard), children: [jsxRuntime.jsx(IconTrash, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5220\u9664" })] })] })] }), jsxRuntime.jsx("div", { className: "tv3-card", children: jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u89D2\u8272\u540D ({{char}})", children: jsxRuntime.jsx("input", { className: "tv3-input", value: draft.name, onChange: (e) => patchDraft({ name: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u6807\u7B7E\uFF08\u9017\u53F7\u5206\u9694\uFF09", children: jsxRuntime.jsx("input", { className: "tv3-input", defaultValue: draft.tags.join(', '), placeholder: "\u4F8B\u5982\uFF1A\u5947\u5E7B, \u60AC\u7591, \u73B0\u4EE3", onBlur: (e) => patchDraft({
                                        tags: e.target.value
                                            .split(/[,，]/)
                                            .map((s) => s.trim())
                                            .filter(Boolean),
                                    }) }, `tags-${draft.id}`) })] }) }), jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsx(Field, { label: "\u89D2\u8272\u8BBE\u5B9A (Description)", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 6, value: draft.description, onChange: (e) => patchDraft({ description: e.target.value }) }) }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u6027\u683C\u7279\u5F81 (Personality)", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 4, value: draft.personality, onChange: (e) => patchDraft({ personality: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u573A\u666F\u80CC\u666F (Scenario)", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 4, value: draft.scenario, onChange: (e) => patchDraft({ scenario: e.target.value }) }) })] }), jsxRuntime.jsx(Field, { label: "\u4E3B\u5F00\u573A\u767D (First Message)", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 5, value: draft.firstMessage, onChange: (e) => patchDraft({ firstMessage: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u89D2\u8272\u5916\u8C8C\u951A\u70B9\uFF08\u672C\u5730 ComfyUI \u751F\u56FE\u4E13\u7528 \u00B7 \u53EF\u9009\uFF09", hint: "\u586B\u5199\u89D2\u8272\u56FA\u5B9A\u53D1\u8272\u3001\u77B3\u8272\u3001\u4F53\u578B\u3001\u6807\u5FD7\u6027\u670D\u9970\uFF0C\u5F00\u542F ComfyUI \u5267\u60C5\u63D2\u56FE\u65F6\u4F1A\u81EA\u52A8\u62FC\u63A5\u4EE5\u4FDD\u6301\u753B\u98CE\u4E0E\u4EBA\u7269\u4E00\u81F4\u3002", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 2, placeholder: "\u4F8B\u5982\uFF1A\u94F6\u8272\u957F\u53D1\u9AD8\u9A6C\u5C3E\uFF0C\u7425\u73C0\u8272\u773C\u7738\uFF0C\u8EAB\u7740\u6DF1\u84DD\u6EDA\u91D1\u8FB9\u65C5\u884C\u6597\u7BF7\u4E0E\u767D\u8272\u886C\u886B", value: draft.appearancePrompt ?? '', onChange: (e) => patchDraft({ appearancePrompt: e.target.value }) }) })] }), jsxRuntime.jsxs(CollapsibleCard, { title: "\u5907\u7528\u5F00\u573A\u767D (Alternate Greetings)", badge: jsxRuntime.jsxs(Badge, { children: [draft.alternateGreetings.length, " \u6BB5"] }), defaultOpen: draft.alternateGreetings.length > 0, children: [draft.alternateGreetings.map((greeting, idx) => (jsxRuntime.jsxs("div", { className: "tv3-field", children: [jsxRuntime.jsxs("div", { className: "tv3-field-label", children: [jsxRuntime.jsxs("span", { children: ["\u5907\u7528\u5F00\u573A\u767D #", idx + 1, "\uFF08", greeting.length, " \u5B57\uFF09"] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 4 }, children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", title: "\u4E0E\u4E3B\u5F00\u573A\u767D\u4E92\u6362", onClick: () => {
                                                        const prevFirst = draft.firstMessage;
                                                        const next = draft.alternateGreetings.slice();
                                                        next[idx] = prevFirst;
                                                        patchDraft({ firstMessage: greeting, alternateGreetings: next });
                                                        tavernStore.toast(`已将备用开场白 #${idx + 1} 设为主开场白`, 'info');
                                                    }, children: "\u8BBE\u4E3A\u4E3B\u5F00\u573A" }), idx > 0 && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, title: "\u4E0A\u79FB", "aria-label": "\u4E0A\u79FB", onClick: () => {
                                                        const next = draft.alternateGreetings.slice();
                                                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                                        patchDraft({ alternateGreetings: next });
                                                    }, children: jsxRuntime.jsx(IconChevron, { size: 13, dir: "up" }) })), idx < draft.alternateGreetings.length - 1 && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, title: "\u4E0B\u79FB", "aria-label": "\u4E0B\u79FB", onClick: () => {
                                                        const next = draft.alternateGreetings.slice();
                                                        [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                                        patchDraft({ alternateGreetings: next });
                                                    }, children: jsxRuntime.jsx(IconChevron, { size: 13, dir: "down" }) })), jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => {
                                                        const next = draft.alternateGreetings.filter((_, i) => i !== idx);
                                                        patchDraft({ alternateGreetings: next });
                                                    }, children: [jsxRuntime.jsx(IconTrash, { size: 13 }), jsxRuntime.jsx("span", { children: "\u79FB\u9664" })] })] })] }), jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 4, value: greeting, onChange: (e) => {
                                        const next = draft.alternateGreetings.slice();
                                        next[idx] = e.target.value;
                                        patchDraft({ alternateGreetings: next });
                                    } })] }, idx))), jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6 }, children: [jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => patchDraft({ alternateGreetings: [...draft.alternateGreetings, ''] }), children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u589E\u7A7A\u767D\u5F00\u573A\u767D" })] }), GREETING_TEMPLATES.map((tpl) => (jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => patchDraft({ alternateGreetings: [...draft.alternateGreetings, tpl.text] }), children: ["+ \u6A21\u677F\uFF1A", tpl.label] }, tpl.label)))] })] }), jsxRuntime.jsx(CollapsibleCard, { title: "\u5361\u5185\u5D4C\u6B63\u5219\u811A\u672C (Card Regex Scripts)", badge: jsxRuntime.jsxs(Badge, { children: [draft.regexScripts.length, " \u6761"] }), children: draft.regexScripts.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u8BE5\u89D2\u8272\u5361\u672A\u643A\u5E26\u5185\u5D4C\u6B63\u5219\u811A\u672C\u3002" })) : (jsxRuntime.jsx("div", { className: "tv3-list", children: draft.regexScripts.map((rx, idx) => (jsxRuntime.jsxs("div", { className: "tv3-list-row", children: [jsxRuntime.jsxs("div", { className: "tv3-list-main", children: [jsxRuntime.jsxs("div", { className: "tv3-list-title", children: [jsxRuntime.jsx("span", { children: rx.name || `脚本 ${idx + 1}` }), rx.markdownOnly && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u4EC5\u663E\u793A" }), rx.promptOnly && jsxRuntime.jsx(Badge, { tone: "warn", children: "\u4EC5\u63D0\u793A\u8BCD" })] }), jsxRuntime.jsx("div", { className: "tv3-list-sub tv3-mono", children: rx.findRegex })] }), jsxRuntime.jsx(Toggle, { checked: !rx.disabled, label: `切换 ${rx.name}`, onChange: (enabled) => {
                                        const next = draft.regexScripts.slice();
                                        next[idx] = { ...rx, disabled: !enabled };
                                        patchDraft({ regexScripts: next });
                                    } })] }, rx.id || idx))) })) }), jsxRuntime.jsx(CollapsibleCard, { title: "\u63D0\u53D6\u7684\u53D8\u91CF\u521D\u503C\u9884\u89C8 (Initvar)", badge: jsxRuntime.jsx(Badge, { tone: draft.initvarData ? 'success' : 'neutral', children: draft.initvarData ? `${Object.keys(draft.initvarData).length} 个顶层键` : '无' }), children: draft.initvarData ? (jsxRuntime.jsx("pre", { className: "tv3-code-pre", children: serializeInitvar(draft.initvarData) })) : (jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u672A\u68C0\u6D4B\u5230 <initvar> \u6216 <VariableInsert> \u521D\u59CB\u53D8\u91CF\u5B9A\u4E49\u3002" })) }), jsxRuntime.jsx(DirtyBar, { dirty: dirty, saving: saving, onSave: () => void handleSave(), onReset: () => {
                        setDraft(JSON.parse(JSON.stringify(selectedCard)));
                        setDirty(false);
                    } })] }));
    }
    // ── Gallery View ─────────────────────────────────────────────────────────
    return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsx("div", { className: "tv3-search-wrap", children: jsxRuntime.jsx("input", { className: "tv3-input tv3-search-input", placeholder: "\u641C\u7D22\u89D2\u8272\u540D\u3001\u6807\u7B7E\u6216\u7B80\u4ECB\uFF08\u6309 / \u5FEB\u901F\u805A\u7126\uFF09\u2026", value: query, onChange: (e) => setQuery(e.target.value) }) }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap' }, children: [jsxRuntime.jsx(DropZone, { compact: true, multiple: true, accept: ".png,.json,image/png,application/json", label: importing ? '正在解析角色卡…' : '拖拽/批量导入 (PNG/JSON)', disabled: importing, onFile: handleInspectFile, onFiles: handleBatchImport, onError: (err) => tavernStore.toast(err.message, 'err') }), jsxRuntime.jsxs(Button, { variant: urlImportOpen ? 'primary' : 'secondary', size: "sm", disabled: importing, onClick: () => setUrlImportOpen((v) => !v), children: [jsxRuntime.jsx(IconDownload, { size: 14 }), jsxRuntime.jsx("span", { children: "URL \u5BFC\u5165" })] }), cards.length > 0 && (jsxRuntime.jsx(Button, { variant: batchMode ? 'primary' : 'secondary', size: "sm", onClick: () => {
                                    setBatchMode((v) => !v);
                                    setBatchSelectedIds([]);
                                }, children: jsxRuntime.jsx("span", { children: batchMode ? '退出批量' : '批量导出' }) })), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: () => void handleCreateBlank(), children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u5EFA\u7A7A\u767D\u5361" })] })] })] }), urlImportOpen && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("strong", { style: { fontSize: 13 }, children: "\u901A\u8FC7 SillyTavern \u5FEB\u901F\u5BFC\u5165 URL \u5BFC\u5165\u89D2\u8272\u5361" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => setUrlImportOpen(false), children: "\u6536\u8D77" })] }), jsxRuntime.jsxs("div", { style: { fontSize: 12, color: 'var(--tv3-text-2)' }, children: ["\u652F\u6301\u76F4\u63A5\u7C98\u8D34 Discord \u9644\u4EF6\u94FE\u63A5\uFF08", jsxRuntime.jsx("code", { children: "cdn.discordapp.com/attachments/.../*.png?..." }), "\uFF09\u6216\u4EFB\u610F PNG/JSON \u89D2\u8272\u5361\u76F4\u94FE\uFF0C\u81EA\u52A8\u4E0B\u8F7D\u5E76\u89E3\u6790\u5185\u5D4C\u4E16\u754C\u4E66\u3001\u6B63\u5219\u4E0E\u521D\u59CB\u53D8\u91CF\u3002"] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8, flexWrap: 'wrap' }, children: [jsxRuntime.jsx("input", { className: "tv3-input", style: { flex: '1 1 320px' }, value: importUrlText, onChange: (e) => setImportUrlText(e.target.value), placeholder: "\u7C98\u8D34\u89D2\u8272\u5361 URL\uFF08\u4F8B\u5982 https://cdn.discordapp.com/attachments/.../xxx.png?...\uFF09", onKeyDown: (e) => {
                                    if (e.key === 'Enter' && !importing)
                                        void handleImportFromUrl(true);
                                } }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", loading: importing, onClick: () => void handleImportFromUrl(false), children: "\u9884\u68C0" }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: importing, onClick: () => void handleImportFromUrl(true), children: [jsxRuntime.jsx(IconDownload, { size: 13 }), jsxRuntime.jsx("span", { children: "\u76F4\u63A5\u5BFC\u5165" })] })] })] })), batchMode && (jsxRuntime.jsxs("div", { className: "tv3-batch-bar", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u5DF2\u9009 ", batchSelectedIds.length, " / ", filteredCards.length, " \u5F20"] }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => setBatchSelectedIds(batchSelectedIds.length === filteredCards.length
                                    ? []
                                    : filteredCards.map((c) => c.id)), children: batchSelectedIds.length === filteredCards.length ? '取消全选' : '全选当前列表' })] }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", disabled: batchSelectedIds.length === 0, onClick: handleBatchExport, children: [jsxRuntime.jsx(IconDownload, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5BFC\u51FA\u9009\u4E2D\u89D2\u8272\u5361\u5305" })] })] })), filteredCards.length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconCard, { size: 30 }), title: cards.length === 0 ? '还没有角色卡' : '未找到匹配的角色卡', description: cards.length === 0
                    ? '支持拖拽导入 SillyTavern V2/V3 角色卡（PNG / JSON），自动保留 HTML 状态栏、内嵌世界书与初始变量。'
                    : '尝试更换搜索关键词。', action: cards.length === 0 ? (jsxRuntime.jsxs("div", { className: "tv3-row", style: { justifyContent: 'center' }, children: [jsxRuntime.jsx(DropZone, { compact: true, accept: ".png,.json,image/png,application/json", label: importing ? '正在解析…' : '导入角色卡 (PNG/JSON)', disabled: importing, onFile: handleInspectFile, onError: (err) => tavernStore.toast(err.message, 'err') }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: () => void handleCreateBlank(), children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u5EFA\u7A7A\u767D\u5361" })] })] })) : undefined })) : (jsxRuntime.jsx("div", { className: "tv3-card-grid", children: filteredCards.map((card) => {
                    const isDefault = defaultCardId === card.id;
                    const isBatchPicked = batchMode && batchSelectedIds.includes(card.id);
                    const initial = (card.name.trim()[0] || '?').toUpperCase();
                    const cs = card.compatSummary;
                    return (jsxRuntime.jsxs("button", { type: "button", className: `tv3-char-tile ${isDefault ? 'tv3-char-tile-default' : ''} ${isBatchPicked ? 'tv3-char-tile-picked' : ''}`, onClick: () => (batchMode ? toggleBatchSelect(card.id) : setSelectedId(card.id)), children: [jsxRuntime.jsxs("div", { className: "tv3-char-poster", children: [card.avatar ? (jsxRuntime.jsx("img", { src: card.avatar, alt: card.name, loading: "lazy" })) : (jsxRuntime.jsx("div", { className: "tv3-char-monogram", style: { background: monogramGradient(card.name) }, children: initial })), jsxRuntime.jsxs("div", { className: "tv3-char-poster-top", children: [batchMode ? (jsxRuntime.jsx(Badge, { tone: isBatchPicked ? 'brand' : 'neutral', children: isBatchPicked ? '✓ 已选' : '点选' })) : isDefault ? (jsxRuntime.jsx(Badge, { tone: "brand", children: "\u9ED8\u8BA4" })) : (jsxRuntime.jsx("span", {})), cs.worldbookEntries > 0 && jsxRuntime.jsxs(Badge, { tone: "neutral", children: ["\u4E16\u754C\u4E66 ", cs.worldbookEntries] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-char-meta", children: [jsxRuntime.jsx("div", { className: "tv3-char-name", children: card.name }), jsxRuntime.jsx("div", { className: "tv3-char-desc", children: card.description.trim() || card.scenario.trim() || '点击查看与编辑角色设定' }), jsxRuntime.jsxs("div", { className: "tv3-char-badges", children: [cs.hasHtmlStatusBar && jsxRuntime.jsx(Badge, { tone: "success", children: "HTML\u72B6\u6001\u680F" }), cs.hasVariables && jsxRuntime.jsx(Badge, { tone: "warn", children: "\u53D8\u91CF" }), cs.greetingCount > 0 && jsxRuntime.jsxs(Badge, { children: ["\u5F00\u573A\u767D\u00D7", cs.greetingCount] }), cs.regexCount > 0 && jsxRuntime.jsxs(Badge, { children: ["\u6B63\u5219\u00D7", cs.regexCount] })] })] })] }, card.id));
                }) })), jsxRuntime.jsx(Modal, { open: pendingImport !== null, title: "\u5BFC\u5165\u89D2\u8272\u5361 \u00B7 \u517C\u5BB9\u6027\u9884\u68C0", badge: jsxRuntime.jsx(Badge, { tone: "brand", children: "\u5168\u5C40\u5E93" }), onClose: () => !importing && setPendingImport(null), footer: jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx(Button, { variant: "ghost", onClick: () => setPendingImport(null), disabled: importing, children: "\u53D6\u6D88" }), jsxRuntime.jsx(Button, { variant: "primary", loading: importing, onClick: () => void handleConfirmImport(), children: "\u786E\u8BA4\u5BFC\u5165" })] }), children: pendingImport && (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { alignItems: 'flex-start', gap: 14 }, children: [jsxRuntime.jsx("div", { className: "tv3-hero-avatar", style: { width: 64, height: 80, borderRadius: 10 }, children: pendingImport.preview.inspection.card.avatar ? (jsxRuntime.jsx("img", { src: pendingImport.preview.inspection.card.avatar, alt: pendingImport.preview.inspection.card.name })) : (jsxRuntime.jsx("div", { className: "tv3-char-monogram", style: {
                                            fontSize: 24,
                                            background: monogramGradient(pendingImport.preview.inspection.card.name),
                                        }, children: (pendingImport.preview.inspection.card.name[0] || '?').toUpperCase() })) }), jsxRuntime.jsxs("div", { style: { flex: 1, minWidth: 0 }, children: [jsxRuntime.jsx("div", { style: { fontSize: 16, fontWeight: 650 }, children: pendingImport.preview.inspection.card.name }), jsxRuntime.jsxs("div", { className: "tv3-field-hint", style: { marginTop: 4 }, children: ["\u6587\u4EF6\uFF1A", pendingImport.request.fileName] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { marginTop: 8 }, children: [jsxRuntime.jsxs(Badge, { children: ["\u5F00\u573A\u767D \u00D7 ", pendingImport.preview.inspection.summary.greetingCount] }), jsxRuntime.jsxs(Badge, { children: ["\u6B63\u5219 \u00D7 ", pendingImport.preview.inspection.summary.regexCount] }), jsxRuntime.jsxs(Badge, { children: ["\u4E16\u754C\u4E66 \u00D7 ", pendingImport.preview.inspection.summary.worldbookEntries] }), pendingImport.preview.inspection.summary.hasHtmlStatusBar && (jsxRuntime.jsx(Badge, { tone: "success", children: "\u542B HTML \u72B6\u6001\u680F" })), pendingImport.preview.inspection.summary.hasVariables && (jsxRuntime.jsx(Badge, { tone: "warn", children: "\u542B\u521D\u59CB\u53D8\u91CF" }))] })] })] }), pendingImport.preview.inspection.warnings.length > 0 && (jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-warn", children: [jsxRuntime.jsx(IconAlert, { size: 16, style: { flexShrink: 0, marginTop: 2 } }), jsxRuntime.jsx("div", { children: pendingImport.preview.inspection.warnings.map((w, i) => (jsxRuntime.jsx("div", { children: w }, i))) })] })), pendingImport.preview.inspection.embeddedWorldbook && (jsxRuntime.jsxs("label", { className: "tv3-toggle-row", style: { cursor: 'pointer' }, children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsxs("span", { className: "tv3-toggle-title", children: ["\u540C\u65F6\u5BFC\u5165\u5185\u5D4C\u4E16\u754C\u4E66\u300C", pendingImport.preview.inspection.embeddedWorldbook.name, "\u300D"] }), jsxRuntime.jsxs("span", { className: "tv3-toggle-desc", children: ["\u5305\u542B ", pendingImport.preview.inspection.embeddedWorldbook.entries.length, " \u6761\u8BBE\u5B9A\u8BCD\u6761\uFF0C\u5E76\u81EA\u52A8\u5173\u8054\u5230\u6B64\u89D2\u8272\u5361\u3002"] })] }), jsxRuntime.jsx(Toggle, { checked: pendingImport.importEmbeddedWorldbook, onChange: (next) => setPendingImport((prev) => (prev ? { ...prev, importEmbeddedWorldbook: next } : prev)) })] })), pendingImport.preview.inspection.card.initvarData && (jsxRuntime.jsx(Field, { label: "\u68C0\u6D4B\u5230\u7684\u521D\u59CB\u53D8\u91CF\u9884\u89C8", children: jsxRuntime.jsx("pre", { className: "tv3-code-pre", children: serializeInitvar(pendingImport.preview.inspection.card.initvarData).slice(0, 1200) }) }))] })) })] }));
}

function GuideTab() {
    const { bootstrap } = useBootstrap();
    const cfg = bootstrap?.config;
    return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner tv3-stack", children: [jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsxs("h3", { className: "tv3-card-title", children: [jsxRuntime.jsx(IconBook, { size: 16 }), jsxRuntime.jsx("span", { children: "\u4E09\u5206\u949F\u4E0A\u624B\u6307\u5357" }), bootstrap?.version && jsxRuntime.jsxs(Badge, { tone: "brand", children: ["v", bootstrap.version] })] }), jsxRuntime.jsx("p", { className: "tv3-card-sub", style: { marginTop: 4 }, children: "\u4E09\u5408\u4E00\u5355\u5305\u7248\u672C\uFF08\u5DF2\u5185\u7F6E\u539F dsh-muv-engine \u72B6\u6001\u680F\u6C99\u76D2\u4E0E dsh-muv-table \u53D8\u91CF\u8868\uFF0C\u65E0\u9700\u518D\u88C5\u65E7\u4F34\u751F\u63D2\u4EF6\uFF09\u3002\u672A\u542F\u7528\u9152\u9986\u7ED1\u5B9A\u7684\u666E\u901A\u7F16\u7A0B\u4F1A\u8BDD\u96F6\u6CE8\u5165\u3001\u96F6\u5E72\u6270\u3002" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap' }, children: [jsxRuntime.jsxs(Button, { size: "sm", variant: "secondary", onClick: () => tavernStore.setWorkspaceTab('cards'), children: [jsxRuntime.jsx(IconCard, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5BFC\u5165\u89D2\u8272\u5361" })] }), jsxRuntime.jsxs(Button, { size: "sm", variant: "secondary", onClick: () => tavernStore.setWorkspaceTab('presets'), children: [jsxRuntime.jsx(IconSparkles, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5BFC\u5165\u9884\u8BBE" })] }), jsxRuntime.jsxs(Button, { size: "sm", variant: "secondary", onClick: () => tavernStore.setWorkspaceTab('rules'), children: [jsxRuntime.jsx(IconSliders, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6B63\u5219\u4E0E\u8BBE\u7F6E" })] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-stack-sm", style: { marginTop: 12, fontSize: 13, lineHeight: 1.65 }, children: [jsxRuntime.jsxs("div", { children: ["1. ", jsxRuntime.jsx("strong", { children: "\u5BFC\u5165\u7D20\u6750" }), "\uFF1A\u5728\u300C\u89D2\u8272\u5361\u300D\u62D6\u5165 SillyTavern `.png` / `.json`\uFF08\u81EA\u52A8\u63D0\u53D6\u5185\u5D4C\u4E16\u754C\u4E66\u3001\u6B63\u5219\u4E0E\u521D\u59CB\u53D8\u91CF\uFF09\uFF1B\u6309\u9700\u5728\u300C\u4E16\u754C\u4E66\u300D\u300C\u5199\u4F5C\u9884\u8BBE\u300D\u300C\u73A9\u5BB6\u4EBA\u8BBE\u300D\u5BFC\u5165\u5176\u4F59\u7D20\u6750\u3002"] }), jsxRuntime.jsxs("div", { children: ["2. ", jsxRuntime.jsx("strong", { children: "\u65B0\u5EFA\u4F1A\u8BDD\u5E76\u7ED1\u5B9A" }), "\uFF1A\u65B0\u5EFA\u804A\u5929\uFF08\u63A8\u8350\u76F4\u63A5\u9009\u300C\u9152\u9986\u6A21\u5F0F\u300DAgent \u9884\u8BBE\uFF09\uFF0C\u70B9\u5BF9\u8BDD\u9876\u680F\u7684 ", jsxRuntime.jsx("strong", { children: "\u300C\u9152\u9986\u300D\u80F6\u56CA" }), "\uFF0C\u5F00\u542F\u9152\u9986\u5E76\u9009\u62E9\u672C\u4F1A\u8BDD\u8981\u7528\u7684\u89D2\u8272\u5361\u3001\u9884\u8BBE\u3001\u4EBA\u8BBE\u4E0E\u4E16\u754C\u4E66\u3002"] }), jsxRuntime.jsxs("div", { children: ["3. ", jsxRuntime.jsx("strong", { children: "\u5F00\u59CB\u4E92\u52A8" }), "\uFF1A\u6B63\u5E38\u53D1\u6D88\u606F\u5373\u53EF\uFF1B\u53F3\u4FA7\u8FB9\u680F\u300C\u9152\u9986\u72B6\u6001\u300D\u53EF\u5B9E\u65F6\u67E5\u770B MUV/ERA \u53D8\u91CF\u6811\u3001\u672C\u8F6E\u5DEE\u5F02\u3001\u697C\u5C42\u5FEB\u7167\u3001\u5F00\u573A\u767D\u5207\u6362\u4E0E\u5267\u60C5\u8BB0\u5FC6\u603B\u7ED3\u3002"] }), jsxRuntime.jsxs("div", { children: ["4. ", jsxRuntime.jsx("strong", { children: "\u63D0\u793A" }), "\uFF1A\u66F4\u65B0\u6216\u65B0\u88C5\u63D2\u4EF6\u540E\u52A1\u5FC5", jsxRuntime.jsx("strong", { children: "\u5B8C\u5168\u91CD\u542F DSH" }), "\uFF08\u624B\u673A\u7AEF\u5728\u300C\u5F15\u64CE\u300D\u9875\u70B9\u300C\u91CD\u542F\u5185\u6838\u300D\uFF09\uFF0C\u670D\u52A1\u7AEF\u94A9\u5B50\u624D\u4F1A\u91CD\u65B0\u52A0\u8F7D\u3002"] })] })] }), cfg && (jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("h3", { className: "tv3-card-title", children: "\u5F53\u524D\u5173\u952E\u5F00\u5173\u72B6\u6001" }), jsxRuntime.jsx("p", { className: "tv3-card-sub", style: { marginTop: 2 }, children: "\u4EE5\u4E0B\u51E0\u9879\u4E3A\u9632\u7B2C 2 \u8F6E\u62D2\u7B54\u4E0E\u517C\u5BB9\u4E3B\u6D41 ST \u9884\u8BBE\u7684\u6838\u5FC3\u5F00\u5173\uFF08v3.3.5 \u8D77\u5F00\u7BB1\u9ED8\u8BA4\u542F\u7528\uFF0C\u53EF\u5728\u300C\u5199\u4F5C\u9884\u8BBE \u2192 \u5168\u5C40\u63D0\u793A\u8BCD\u914D\u7F6E\u300D\u8C03\u6574\uFF09\u3002" })] }), jsxRuntime.jsx(Button, { size: "sm", variant: "ghost", onClick: () => tavernStore.setWorkspaceTab('presets'), children: "\u53BB\u8C03\u6574\u914D\u7F6E" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 8, marginTop: 10 }, children: [jsxRuntime.jsxs(Badge, { tone: cfg.tavernPromptIsolation ? 'success' : 'warn', children: ["\u63D0\u793A\u8BCD\u9694\u79BB\uFF1A", cfg.tavernPromptIsolation ? '已开启' : '未开启'] }), jsxRuntime.jsxs(Badge, { tone: cfg.experimentalRequestRewrite ? 'success' : 'warn', children: ["\u8BF7\u6C42\u671F\u6539\u5199\uFF1A", cfg.experimentalRequestRewrite ? '已开启' : '未开启'] }), jsxRuntime.jsxs(Badge, { tone: cfg.spresetAutoCompat ? 'success' : 'warn', children: ["SPreset \u81EA\u52A8\u517C\u5BB9\uFF1A", cfg.spresetAutoCompat ? '已开启' : '未开启'] }), jsxRuntime.jsxs(Badge, { tone: cfg.worldbookScanUserOnly ? 'success' : 'brand', children: ["\u4E16\u754C\u4E66\u4EC5\u626B\u7528\u6237\u8F93\u5165\uFF1A", cfg.worldbookScanUserOnly ? '已开启（推荐）' : '扫双方消息'] }), jsxRuntime.jsxs(Badge, { tone: cfg.requestRewriteAllowPrefill ? 'brand' : 'neutral', children: ["\u672B\u5C3E\u52A9\u624B\u9884\u586B\uFF1A", cfg.requestRewriteAllowPrefill ? '保留（仅限支持预填通道）' : '默认关闭（防 400）'] })] })] })), jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("h3", { className: "tv3-card-title", children: [jsxRuntime.jsx(IconSparkles, { size: 15 }), jsxRuntime.jsx("span", { children: "\u4E3B\u6D41 SillyTavern \u9884\u8BBE\u9002\u914D\u8BF4\u660E" })] }), jsxRuntime.jsxs("div", { className: "tv3-stack-sm", style: { marginTop: 10, fontSize: 13, lineHeight: 1.65 }, children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 Meowssiah\uFF08\u5C0F\u732B\u4E4B\u795E 2.1.7 / 2.1.9-3\uFF09" }), "\uFF1A\u5BFC\u5165\u540E\u81EA\u52A8\u8BC6\u522B ", jsxRuntime.jsx("code", { children: "SPreset" }), " \u5143\u6570\u636E\uFF0C\u8BF7\u6C42\u671F\u81EA\u52A8\u542F\u7528 ", jsxRuntime.jsx("code", { children: "context" }), " + ", jsxRuntime.jsx("code", { children: "soliumbra_reply" }), " \u5DE5\u5177\u6D41\u901A\u9053\u3001\u81EA\u52A8\u538B\u4F4E\u539F\u751F\u601D\u8003\u5F3A\u5EA6\u3001\u81EA\u52A8\u4E3A Gemini \u8DEF\u7531\u6CE8\u5165 ", jsxRuntime.jsx("code", { children: "thoughtSignature" }), "\u3001\u81EA\u52A8\u5265\u9664\u91CE\u751F ", jsxRuntime.jsx("code", { children: "<think>" }), " \u4E0E\u5386\u53F2 ", jsxRuntime.jsx("code", { children: "<think_nya>" }), "\u3002", jsxRuntime.jsxs("div", { className: "tv3-card-sub", style: { marginTop: 2 }, children: ["\u5C0F\u63D0\u793A\uFF1A2.1.9-3 \u539F\u7248\u91CC\u300C\u4FEE\u526A\u5C0F\u603B\u7ED3\u300D\u6B63\u5219\u5199\u91CD\u4E86\u53CC\u53CD\u659C\u6760\uFF0C\u5982\u9700 24 \u697C\u5916\u81EA\u52A8\u88C1\u6B63\u6587\uFF0C\u53EF\u5728\u6B63\u5219\u5217\u8868\u91CC\u628A ", jsxRuntime.jsx("code", { children: "\\\\s" }), " / ", jsxRuntime.jsx("code", { children: "\\\\S" }), " / ", jsxRuntime.jsx("code", { children: "\\\\/" }), " \u6539\u4E3A\u5355\u659C\u6760\u3002"] })] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 Kemini Aether\uFF083.72 \u7B49\u538B\u5E73\u578B\u9884\u8BBE\uFF09" }), "\uFF1A\u81EA\u52A8\u8BC6\u522B ", jsxRuntime.jsx("code", { children: "SPreset.ChatSquash" }), " \u4E0E ", jsxRuntime.jsx("code", { children: "<regex order=N>" }), " Clewd \u6B63\u5219\uFF0C\u81EA\u52A8\u6309 ", jsxRuntime.jsx("code", { children: "<|no-trans|>" }), " \u5206\u6BB5\u5E76\u6309\u5E8F\u6267\u884C\u5168\u90E8 Clewd \u66FF\u6362\uFF08\u5982 ", jsxRuntime.jsx("code", { children: "Human:" }), " \u2192 ", jsxRuntime.jsx("code", { children: "User:" }), "\uFF09\uFF0C\u4E14\u4FDD\u7559\u663E\u5F0F\u6B63\u5219 flags \u4E0D\u518D\u53CC\u500D\u5339\u914D\u3002\u82E5\u53CD\u4EE3\u660E\u786E\u652F\u6301 assistant prefill\uFF0C\u53EF\u6309\u9700\u5F00\u542F\u300C\u4FDD\u7559\u672B\u5C3E\u52A9\u624B\u9884\u586B\u300D\u3002"] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u4E09\u4EBA\u9006\u884C\uFF08v10.0\uFF09\u4E0E\u591A\u89D2\u8272\u9884\u8BBE" }), "\uFF1A\u4FDD\u7559\u5386\u53F2\u524D\u591A\u89D2\u8272\u63E1\u624B\u7ED3\u6784\uFF0C\u652F\u6301 4 \u53CD\u5F15\u53F7 ", jsxRuntime.jsx("code", { children: "````html" }), " \u76AE\u80A4\u89E3\u5305\u3001\u5BCC\u6837\u5F0F ", jsxRuntime.jsx("code", { children: "<details style=\"...\">" }), " \u6C99\u76D2 HUD \u6E32\u67D3\uFF0C\u4EE5\u53CA ", jsxRuntime.jsx("code", { children: "<branches>" }), "\u3001", jsxRuntime.jsx("code", { children: "<meow_FM>" }), "\u3001", jsxRuntime.jsx("code", { children: "<aftertalk>" }), "\u3001", jsxRuntime.jsx("code", { children: "<parallel_world>" }), "\u3001", jsxRuntime.jsx("code", { children: "<time_format>" }), "\u3001", jsxRuntime.jsx("code", { children: "<os>" }), " \u7B49\u4E3B\u6D41\u4E2D\u6587/\u82F1\u6587\u8BED\u4E49\u6807\u7B7E\u515C\u5E95\u5361\u7247\u3002"] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u4ECE\u65E7\u7248\u5347\u7EA7\u540E" }), "\uFF1A\u5982\u679C\u67D0\u4E9B\u9884\u8BBE\u662F\u5728 3.3.2 \u4E4B\u524D\u5BFC\u5165\u7684\uFF0C\u5EFA\u8BAE\u5220\u9664\u65E7\u6761\u76EE\u540E", jsxRuntime.jsx("strong", { children: "\u91CD\u65B0\u5BFC\u5165\u4E00\u6B21\u9884\u8BBE JSON" }), "\uFF0C\u4EE5\u8865\u5168 ", jsxRuntime.jsx("code", { children: "SPreset" }), " \u4E0E\u91C7\u6837\u5143\u6570\u636E\u3002"] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("h3", { className: "tv3-card-title", children: [jsxRuntime.jsx(IconGlobe, { size: 15 }), jsxRuntime.jsx("span", { children: "\u4E16\u754C\u4E66\u3001EJS \u5206\u9636\u6BB5\u4EBA\u8BBE\u4E0E\u603B\u7ED3\u600E\u4E48\u9009" })] }), jsxRuntime.jsx(Button, { size: "sm", variant: "ghost", onClick: () => tavernStore.setWorkspaceTab('worldbooks'), children: "\u6253\u5F00\u4E16\u754C\u4E66" })] }), jsxRuntime.jsxs("div", { className: "tv3-stack-sm", style: { marginTop: 10, fontSize: 13, lineHeight: 1.65 }, children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u4E16\u754C\u4E66\u5E38\u9A7B\u4F18\u5148 & \u9632\u66B4\u589E" }), "\uFF1A\u5355\u6B21\u6761\u76EE\u4E0A\u9650\u9ED8\u8BA4 12 \u6761\uFF0C", jsxRuntime.jsx("strong", { children: "\u84DD\u706F\u5E38\u9A7B\u6761\u76EE\u4E25\u683C\u4F18\u5148\u4FDD\u7559" }), "\uFF0C\u7B2C 2 \u8F6E\u5173\u952E\u8BCD\u547D\u4E2D\u53EA\u4F1A\u586B\u5145\u5269\u4F59\u914D\u989D\uFF0C\u7EDD\u4E0D\u4F1A\u628A\u5E38\u9A7B\u4E16\u754C\u89C2/\u603B\u7EB2\u9876\u6389\uFF1B\u5F00\u542F\u300C\u4EC5\u626B\u63CF\u7528\u6237\u8F93\u5165\u300D\u53EF\u907F\u514D\u4E0A\u8F6E AI \u957F\u6587\u53CD\u89E6\u53D1\u5927\u6279\u89D2\u8272\u6863\u6848\u3002"] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u89D2\u8272\u5361 EJS \u5206\u9636\u6BB5\u4EBA\u8BBE" }), "\uFF1A\u5185\u7F6E\u96F6 ", jsxRuntime.jsx("code", { children: "eval" }), " \u7684 ST EJS \u89E3\u6790\u5668\uFF0C\u539F\u751F\u652F\u6301\u4E16\u754C\u4E66\u4E0E\u89D2\u8272\u5361\u4E2D\u7684 ", jsxRuntime.jsx("code", { children: "<%_ getvar(...) getwi(...) _%>" }), " \u4E0E ", jsxRuntime.jsx("code", { children: "if / else if / else" }), " \u6761\u4EF6\u5206\u652F\uFF0C\u53EA\u6CE8\u5165\u5F53\u524D\u597D\u611F/\u8FDB\u5EA6\u5BF9\u5E94\u7684\u5355\u9636\u6BB5\u4EBA\u8BBE\uFF0C\u4E0D\u518D\u6CC4\u6F0F\u539F\u59CB\u811A\u672C\u3002"] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsxs("strong", { children: ["\u2022 \u9884\u8BBE\u5C0F\u603B\u7ED3 vs \u9152\u9986\u8BB0\u5FC6 vs DSH ", jsxRuntime.jsx("code", { children: "/compact" })] }), "\uFF1A", jsxRuntime.jsxs("div", { className: "tv3-card-sub", style: { marginTop: 4, lineHeight: 1.65 }, children: ["1) ", jsxRuntime.jsx("strong", { children: "\u65E5\u5E38 5\uFF5E50 \u8F6E\uFF08\u63A8\u8350\u4E3B\u529B\uFF09" }), "\uFF1A\u76F4\u63A5\u7528\u9884\u8BBE\u81EA\u5E26\u5C0F\u603B\u7ED3\uFF08", jsxRuntime.jsx("code", { children: "<summary>" }), " / ", jsxRuntime.jsx("code", { children: "<meow_FM>" }), "\uFF09+ ", jsxRuntime.jsx("code", { children: "promptOnly" }), " \u6DF1\u5EA6\u88C1\u526A\uFF0C\u96F6\u989D\u5916\u8BF7\u6C42\u3001\u8FD1\u697C\u5C42\u4FDD\u7559\u539F\u6587\u6587\u98CE\u3001\u8FDC\u697C\u5C42\u81EA\u52A8\u7626\u8EAB\uFF0C\u4E14\u4E0D\u89E6\u53D1\u989D\u5916\u62D2\u7B54\u3002", jsxRuntime.jsx("br", {}), "2) ", jsxRuntime.jsx("strong", { children: "\u8D85\u957F\u7EBF 50 \u8F6E\u4EE5\u4E0A" }), "\uFF1A\u5728\u300C\u6B63\u5219\u4E0E\u8BBE\u7F6E \u2192 \u8BB0\u5FC6\u603B\u7ED3\u6A21\u578B\u300D\u914D\u7F6E\u72EC\u7ACB\u6458\u8981\u6A21\u578B\uFF0C\u5F00\u542F\u624B\u52A8/\u81EA\u52A8\u5267\u60C5\u8BB0\u5FC6\u603B\u7ED3\uFF08\u4E13\u4E3A RP \u8BBE\u8BA1\u7684\u4E2D\u6587\u63D0\u8981\uFF0C\u4FDD\u7559\u4EBA\u7269\u5173\u7CFB\u3001\u7EA6\u5B9A\u4E0E\u4F0F\u7B14\uFF09\u3002", jsxRuntime.jsx("br", {}), "3) ", jsxRuntime.jsxs("strong", { children: ["DSH \u539F\u751F ", jsxRuntime.jsx("code", { children: "/compact" })] }), "\uFF1A\u91C7\u7528\u7F16\u7A0B Agent \u82F1\u6587\u538B\u7F29\u6A21\u677F\u4E14\u4F1A\u8DF3\u8FC7\u9152\u9986\u6539\u5199\u62E6\u622A\u5668\uFF0C\u5BB9\u6613\u4E22\u5931 RP \u7EC6\u8282\u6216\u5728\u654F\u611F\u5267\u60C5\u4E0B\u88AB\u62D2\u7B54\uFF1B\u4EC5\u5EFA\u8BAE\u5728\u4E0A\u4E0B\u6587\u786E\u5B9E\u5FEB\u9876\u6EE1\u65F6\u5E94\u6025\u4F7F\u7528\uFF08\u538B\u7F29\u524D\u5148\u70B9\u4E00\u6B21\u9152\u9986\u8BB0\u5FC6\u7559\u5E95\uFF09\u3002"] })] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsx("h3", { className: "tv3-card-title", children: "\u624B\u673A\u7AEF dsh-go \u4E0E\u5E38\u89C1\u95EE\u9898\u6392\u67E5" }), jsxRuntime.jsxs("div", { className: "tv3-stack-sm", style: { marginTop: 10, fontSize: 13, lineHeight: 1.65 }, children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u624B\u673A\u7AEF dsh-go \u5B89\u88C5 / \u5347\u7EA7" }), "\uFF1A\u5728\u624B\u673A App \u63D2\u4EF6\u5E02\u573A\u5207\u5230", jsxRuntime.jsx("strong", { children: "\u300C\u5168\u90E8\u300D" }), "\u5206\u533A\u641C\u7D22 ", jsxRuntime.jsx("code", { children: "dsh-tavern" }), " \u5B89\u88C5\uFF1B\u6216\u6253\u5F00 App \u5185\u7F6E\u7EC8\u7AEF\u6267\u884C ", jsxRuntime.jsx("code", { children: "dsh plugin --profile web add dsh-tavern@latest" }), "\uFF0C\u5B8C\u6210\u540E\u53BB\u300C\u5F15\u64CE\u300D\u9875\u70B9", jsxRuntime.jsx("strong", { children: "\u300C\u91CD\u542F\u5185\u6838\u300D" }), "\u3002", jsxRuntime.jsx("div", { className: "tv3-card-sub", style: { marginTop: 2 }, children: "\u6CE8\uFF1A\u539F\u751F\u72B6\u6001\u6761\u4E0E 4 \u4E2A\u539F\u751F\u9762\u677F\u4EC5\u5728\u624B\u673A\u672C\u673A\u8FD0\u884C\u65F6\u751F\u6548\uFF08SSH/\u4E2D\u8F6C\u8FDE\u7535\u8111\u8D70\u7F51\u9875\u6A21\u5F0F\uFF09\uFF1B\u624B\u673A\u4E0E\u7535\u8111\u7D20\u6750\u5E93\u72EC\u7ACB\uFF0C\u9700\u5148\u5728\u624B\u673A\u7F51\u9875\u5DE5\u4F5C\u53F0\u5BFC\u5165\u89D2\u8272\u5361\u4E0E\u9884\u8BBE\u3002" })] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u600E\u4E48\u786E\u8BA4\u8BF7\u6C42\u671F\u6539\u5199\u5DF2\u751F\u6548\uFF1F" }), "\u67E5\u770B ", jsxRuntime.jsx("code", { children: "<DSH_HOME>/tavern-v3/plugin.log" }), "\uFF0C\u770B\u5230 ", jsxRuntime.jsx("code", { children: "Request rewrite active for ... [spreset-channel(soliumbra_reply)]" }), "\uFF08\u6216 ", jsxRuntime.jsx("code", { children: "spreset-squash" }), " / ", jsxRuntime.jsx("code", { children: "st-split" }), "\uFF09\u5373\u8BF4\u660E\u62E6\u622A\u6539\u5199\u6B63\u5E38\u751F\u6548\u3002"] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u907F\u514D\u4E2D\u9014\u5207\u6362\u6A21\u578B" }), "\uFF1A\u540C\u4E00\u4F1A\u8BDD\u4E0D\u8981\u5728\u666E\u901A\u6A21\u578B\u4E0E\u9AD8\u601D\u8003\u6A21\u578B\u4E4B\u95F4\u6765\u56DE\u5207\u6362\uFF08\u4E2D\u9014\u5207\u6A21\u578B\u4F1A\u5F15\u5165 ", jsxRuntime.jsx("code", { children: "[model changed]" }), " \u6807\u8BB0\u5E76\u5BB9\u6613\u5728\u539F\u751F\u601D\u8003\u9636\u6BB5\u89E6\u53D1\u62D2\u7B54\uFF09\u3002"] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u9047\u5230\u63A5\u53E3\u62A5 HTTP 400" }), "\uFF1A\u5148\u786E\u8BA4\u300C\u4FDD\u7559\u672B\u5C3E\u52A9\u624B\u9884\u586B\u300D\u5904\u4E8E\u5173\u95ED\u72B6\u6001\uFF1B\u82E5\u4EE3\u7406\u4E0D\u652F\u6301\u81EA\u5B9A\u4E49\u8D85\u957F ", jsxRuntime.jsx("code", { children: "max_tokens" }), "\uFF0C\u63D2\u4EF6\u5DF2\u81EA\u52A8\u6309\u5F53\u524D\u6A21\u578B\u4E0A\u9650\u94B3\u4F4D\uFF0C\u4E5F\u53EF\u5728\u300C\u5199\u4F5C\u9884\u8BBE \u2192 \u5168\u5C40\u914D\u7F6E\u300D\u6682\u65F6\u5173\u95ED\u300C\u5E94\u7528\u9884\u8BBE\u91C7\u6837\u53C2\u6570\u300D\u6392\u67E5\u3002"] }), jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("strong", { children: "\u2022 \u6570\u636E\u76EE\u5F55\u4E0E\u5907\u4EFD" }), "\uFF1A\u6240\u6709\u6570\u636E\u5747\u4FDD\u5B58\u5728\u672C\u673A ", jsxRuntime.jsx("code", { children: "<DSH_HOME>/tavern-v3/" }), "\uFF08", jsxRuntime.jsx("code", { children: "library/" }), " \u5B58\u7D20\u6750\u5E93\uFF0C", jsxRuntime.jsx("code", { children: "sessions/" }), " \u5B58\u5355\u4F1A\u8BDD\u72B6\u6001\uFF09\uFF0C\u63D2\u4EF6\u7EDD\u4E0D\u6539\u5199 DSH \u539F\u751F\u4F1A\u8BDD\u65E5\u5FD7\uFF1B\u968F\u65F6\u53EF\u5728\u300C\u6B63\u5219\u4E0E\u8BBE\u7F6E \u2192 DSH \u96C6\u6210\u4E0E\u8FC1\u79FB\u300D\u4E00\u952E\u5BFC\u51FA\u5168\u91CF\u5907\u4EFD\u3002"] })] })] })] }));
}

const WB_STATUS_META = {
    constant: { label: '蓝灯常驻', tone: 'brand' },
    keyword: { label: '绿灯命中', tone: 'success' },
    full: { label: '全量注入', tone: 'brand' },
    'evicted-max': { label: '超条数淘汰', tone: 'warn' },
    'evicted-chars': { label: '超字数淘汰', tone: 'warn' },
    missed: { label: '未命中', tone: 'neutral' },
    disabled: { label: '已禁用', tone: 'neutral' },
    'skipped-initvar': { label: '跳过 [initvar]', tone: 'neutral' },
};
function InspectorTab() {
    const store = useTavernStore();
    const [subView, setSubView] = react.useState('traces');
    const [sessions, setSessions] = react.useState([]);
    const [selectedSid, setSelectedSid] = react.useState(store.activeSessionId ?? '');
    const [inspector, setInspector] = react.useState(null);
    const [loading, setLoading] = react.useState(false);
    const [expandedTraceId, setExpandedTraceId] = react.useState(null);
    const [expandedMsgKey, setExpandedMsgKey] = react.useState(null);
    const [wbFilter, setWbFilter] = react.useState('all');
    // Interactive Lab state
    const [labSample, setLabSample] = react.useState('');
    const [labMode, setLabMode] = react.useState('display');
    const [labPlacement, setLabPlacement] = react.useState(2);
    const [labDepth, setLabDepth] = react.useState('0');
    const [labEjs, setLabEjs] = react.useState('');
    const [labWbInput, setLabWbInput] = react.useState('');
    const [labRunning, setLabRunning] = react.useState(false);
    const [labResult, setLabResult] = react.useState(null);
    const loadSessions = async () => {
        try {
            const list = await api.listSessions();
            setSessions(list);
            if (!selectedSid) {
                const preferred = (store.activeSessionId && list.find((s) => s.id === store.activeSessionId)?.id) ||
                    list.find((s) => s.tavernEnabled)?.id ||
                    list[0]?.id ||
                    '';
                if (preferred)
                    setSelectedSid(preferred);
            }
        }
        catch {
            // ignore session listing errors
        }
    };
    const loadInspector = async (sid) => {
        if (!sid) {
            setInspector(null);
            return;
        }
        setLoading(true);
        try {
            const data = await api.getSessionInspector(sid);
            setInspector(data);
            if (data.traces.length > 0 && !expandedTraceId) {
                setExpandedTraceId(data.traces[0].id);
            }
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '加载透视数据失败', 'err');
        }
        finally {
            setLoading(false);
        }
    };
    react.useEffect(() => {
        void loadSessions();
    }, []);
    react.useEffect(() => {
        if (selectedSid)
            void loadInspector(selectedSid);
    }, [selectedSid]);
    const handleClearTraces = async () => {
        if (!selectedSid)
            return;
        try {
            await api.clearSessionInspector(selectedSid);
            await loadInspector(selectedSid);
            tavernStore.toast('已清空该会话的内存请求抓包记录', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '清空失败', 'err');
        }
    };
    const handleRunLab = async () => {
        setLabRunning(true);
        try {
            const depthNum = labDepth.trim() === '' ? undefined : Number(labDepth);
            const res = await api.runInspectorLab({
                sessionId: selectedSid || undefined,
                sampleText: labSample,
                mode: labMode,
                placement: labPlacement,
                depth: Number.isFinite(depthNum) ? depthNum : undefined,
                testEjs: labEjs.trim() ? labEjs : undefined,
                testWorldbookInput: labWbInput.trim() ? labWbInput : undefined,
            });
            setLabResult(res);
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '调试运行失败', 'err');
        }
        finally {
            setLabRunning(false);
        }
    };
    const filteredWbItems = react.useMemo(() => {
        const items = inspector?.worldbookTrace.items ?? [];
        if (wbFilter === 'included') {
            return items.filter((i) => i.status === 'constant' || i.status === 'keyword' || i.status === 'full');
        }
        if (wbFilter === 'evicted') {
            return items.filter((i) => i.status === 'evicted-max' || i.status === 'evicted-chars');
        }
        if (wbFilter === 'missed') {
            return items.filter((i) => i.status === 'missed' || i.status === 'disabled' || i.status === 'skipped-initvar');
        }
        return items;
    }, [inspector, wbFilter]);
    return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { flexWrap: 'wrap', gap: 10 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8, flex: '1 1 280px' }, children: [jsxRuntime.jsx(IconInspect, { size: 16 }), jsxRuntime.jsx("strong", { children: "\u8BF7\u6C42\u900F\u89C6 & \u8C03\u8BD5\u5B9E\u9A8C\u5BA4" }), jsxRuntime.jsx(Badge, { tone: "brand", children: "\u7EAF\u5185\u5B58 \u00B7 \u96F6\u843D\u76D8" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8, flexWrap: 'wrap' }, children: [jsxRuntime.jsxs("select", { className: "tv3-select", style: { width: 'auto', minWidth: 200, maxWidth: 320 }, value: selectedSid, onChange: (e) => {
                                            setSelectedSid(e.target.value);
                                            setExpandedTraceId(null);
                                        }, children: [jsxRuntime.jsx("option", { value: "", children: "\uFF08\u5168\u5C40\u89C4\u5219 / \u672A\u9009\u4F1A\u8BDD\uFF09" }), sessions.map((s) => (jsxRuntime.jsxs("option", { value: s.id, children: [s.tavernEnabled ? '● ' : '○ ', s.cardName ? `[${s.cardName}] ` : '', s.title || s.id] }, s.id)))] }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", loading: loading, disabled: !selectedSid, onClick: () => void loadInspector(selectedSid), children: [jsxRuntime.jsx(IconRefresh, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5237\u65B0" })] })] })] }), jsxRuntime.jsx(PillTabs, { size: "sm", value: subView, onChange: setSubView, items: [
                            {
                                id: 'traces',
                                label: '实时请求抓包',
                                icon: jsxRuntime.jsx(IconInspect, { size: 13 }),
                                count: inspector?.traces.length ?? 0,
                            },
                            {
                                id: 'worldbook',
                                label: '世界书 & EJS 追踪',
                                icon: jsxRuntime.jsx(IconGlobe, { size: 13 }),
                                count: inspector?.worldbookTrace.includedCount ?? 0,
                            },
                            {
                                id: 'lab',
                                label: '正则 / 语义 / EJS 试验场',
                                icon: jsxRuntime.jsx(IconSliders, { size: 13 }),
                            },
                        ] })] }), subView === 'traces' && (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: !selectedSid ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconInspect, { size: 26 }), title: "\u8BF7\u5148\u5728\u9876\u90E8\u9009\u62E9\u4E00\u4E2A\u9152\u9986\u4F1A\u8BDD", description: "\u9009\u62E9\u4EFB\u610F\u5DF2\u542F\u7528\u9152\u9986\u6A21\u5F0F\u7684\u4F1A\u8BDD\u540E\uFF0C\u8FD9\u91CC\u4F1A\u81EA\u52A8\u5C55\u793A\u6700\u8FD1\u53D1\u5F80\u6A21\u578B\u7684\u5B8C\u6574\u6539\u5199\u7ED3\u679C\u4E0E Token \u4F30\u7B97\u3002" })) : !inspector || (inspector.traces.length === 0 && !(inspector.diagnostics?.length)) ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconInspect, { size: 26 }), title: "\u6682\u65E0\u8BF7\u6C42\u6293\u5305\u8BB0\u5F55", description: "\u5728\u8BE5\u4F1A\u8BDD\u53D1\u9001\u4E00\u6761\u6D88\u606F\u89E6\u53D1\u6A21\u578B\u8C03\u7528\u540E\uFF0C\u70B9\u51FB\u53F3\u4E0A\u89D2\u300C\u5237\u65B0\u300D\u5373\u53EF\u67E5\u770B\u771F\u5B9E\u53D1\u51FA\u7684\u6D88\u606F\u5206\u6BB5\u3001SPreset/ChatSquash \u901A\u9053\u4E0E\u5265\u79BB\u7EDF\u8BA1\u3002" })) : (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("span", { className: "tv3-field-hint", children: ["\u4FDD\u7559\u6700\u8FD1 ", inspector.traces.length, " \u8F6E\u53D1\u5F80 LLM \u7684\u5B9E\u51B5\u5FEB\u7167\uFF08\u4EC5\u9A7B\u7559\u5185\u5B58\uFF0C\u91CD\u542F\u540E\u81EA\u52A8\u6E05\u7A7A\uFF09"] }), jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => void handleClearTraces(), children: [jsxRuntime.jsx(IconTrash, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6E05\u7A7A\u6293\u5305" })] })] }), inspector.diagnostics && inspector.diagnostics.length > 0 && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("strong", { style: { fontSize: 13 }, children: "\u6700\u8FD1\u6D41\u5F0F\u7ED3\u675F\u4E0E\u5F02\u5E38\u8BCA\u65AD" }), jsxRuntime.jsxs(Badge, { tone: "neutral", children: [inspector.diagnostics.length, " \u6761\u8BB0\u5F55"] })] }), jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 6 }, children: inspector.diagnostics.slice(0, 6).map((d) => (jsxRuntime.jsxs("div", { className: "tv3-row-between", style: {
                                            padding: '6px 8px',
                                            borderRadius: 8,
                                            background: 'var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.05))',
                                            flexWrap: 'wrap',
                                            gap: 6,
                                        }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx(Badge, { tone: d.isAbnormal ? (d.kind === 'max-tokens' ? 'warn' : 'danger') : 'success', children: d.kind }), jsxRuntime.jsx("span", { style: { fontSize: 12.5, fontWeight: 550 }, children: d.title }), d.emittedChars > 0 && jsxRuntime.jsxs(Badge, { tone: "neutral", children: [d.emittedChars, " \u5B57"] }), d.durationMs > 0 && (jsxRuntime.jsxs(Badge, { tone: "neutral", children: [(d.durationMs / 1000).toFixed(1), "s"] })), d.rawCode && jsxRuntime.jsx(Badge, { tone: "neutral", children: d.rawCode })] }), jsxRuntime.jsxs("span", { className: "tv3-field-hint", children: [new Date(d.timestamp).toLocaleTimeString(), " \u00B7 ", d.source] })] }, d.id))) })] })), inspector.traces.map((tr) => {
                            const open = expandedTraceId === tr.id;
                            return (jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { cursor: 'pointer', flexWrap: 'wrap', gap: 8 }, onClick: () => setExpandedTraceId(open ? null : tr.id), children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx(Badge, { tone: tr.rewriteActive ? 'brand' : 'neutral', children: tr.mode }), jsxRuntime.jsxs("strong", { children: [tr.provider, "/", tr.model] }), jsxRuntime.jsxs(Badge, { tone: "success", children: ["\u7EA6 ", tr.estimatedTokens, " tokens"] }), jsxRuntime.jsxs(Badge, { children: [tr.totalChars, " \u5B57"] }), jsxRuntime.jsxs(Badge, { children: [tr.originalMessageCount, " \u2192 ", tr.finalMessageCount, " \u6761\u6D88\u606F"] })] }), jsxRuntime.jsxs("span", { className: "tv3-field-hint", children: [new Date(tr.timestamp).toLocaleTimeString(), " \u00B7 ", open ? '收起' : '展开详情'] })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [tr.droppedContextCount > 0 && (jsxRuntime.jsxs(Badge, { tone: "warn", children: ["\u5DF2\u9694\u79BB DSH \u4E0A\u4E0B\u6587 ", tr.droppedContextCount, " \u6761"] })), tr.strippedBlocks > 0 && (jsxRuntime.jsxs(Badge, { tone: "warn", children: ["\u5DF2\u5265\u79BB\u9690\u85CF\u601D\u8003/\u63A8\u7406\u5757 ", tr.strippedBlocks, " \u5904"] })), tr.suppressedReasoning && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u5DF2\u538B\u4F4E\u539F\u751F\u601D\u8003" }), typeof tr.clampedMaxTokens === 'number' && (jsxRuntime.jsxs(Badge, { tone: "warn", children: ["maxTokens \u94B3\u4F4D\u81F3 ", tr.clampedMaxTokens] })), tr.appliedPromptRuleIds.length > 0 && (jsxRuntime.jsxs(Badge, { tone: "success", children: ["promptOnly \u6B63\u5219\u547D\u4E2D ", tr.appliedPromptRuleIds.length, " \u6761"] })), tr.toolNames.length > 0 && jsxRuntime.jsxs(Badge, { children: ["\u5DE5\u5177\uFF1A", tr.toolNames.join(', ')] })] }), open && (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }, children: tr.messages.map((m) => {
                                            const msgKey = `${tr.id}-${m.index}`;
                                            const msgOpen = expandedMsgKey === msgKey;
                                            return (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { cursor: 'pointer', gap: 8 }, onClick: () => setExpandedMsgKey(msgOpen ? null : msgKey), children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, minWidth: 0 }, children: [jsxRuntime.jsxs(Badge, { tone: m.role === 'system'
                                                                            ? 'brand'
                                                                            : m.role === 'assistant'
                                                                                ? 'success'
                                                                                : m.role === 'tool'
                                                                                    ? 'warn'
                                                                                    : 'neutral', children: ["#", m.index, " ", m.role] }), m.toolCalls && jsxRuntime.jsxs(Badge, { children: ["call:", m.toolCalls.join(',')] }), m.toolCallId && jsxRuntime.jsxs(Badge, { children: ["id:", m.toolCallId] }), jsxRuntime.jsx("span", { className: "tv3-field-hint", style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: m.preview || '（空）' })] }), jsxRuntime.jsxs("span", { className: "tv3-field-hint", style: { flexShrink: 0 }, children: [m.chars, " \u5B57 \u00B7 ~", m.estimatedTokens, "t"] })] }), msgOpen && (jsxRuntime.jsx("pre", { className: "tv3-code-pre", style: { maxHeight: 320, overflow: 'auto' }, children: m.content }))] }, msgKey));
                                        }) }))] }, tr.id));
                        })] })) })), subView === 'worldbook' && (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: !selectedSid || !inspector ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconGlobe, { size: 26 }), title: "\u8BF7\u5148\u9009\u62E9\u4E00\u4E2A\u4F1A\u8BDD\u67E5\u770B\u4E16\u754C\u4E66\u547D\u4E2D\u62A5\u544A", description: "\u5C55\u793A\u6BCF\u6761\u4E16\u754C\u4E66\u6761\u76EE\u7684\u547D\u4E2D\u539F\u56E0\uFF08\u84DD\u706F\u5E38\u9A7B / \u7EFF\u706F\u5173\u952E\u8BCD / \u8D85\u6761\u6570\u6DD8\u6C70 / \u672A\u547D\u4E2D\uFF09\u4EE5\u53CA EJS \u6A21\u677F\u6C42\u503C\u72B6\u6001\u3002" })) : (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { flexWrap: 'wrap', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u751F\u6548 ", inspector.worldbookTrace.includedCount, " / ", inspector.worldbookTrace.totalEntries, " \u6761"] }), jsxRuntime.jsxs(Badge, { children: ["\u626B\u63CF\u6DF1\u5EA6\uFF1A", inspector.worldbookTrace.scanDepth || '全部'] }), jsxRuntime.jsx(Badge, { children: inspector.worldbookTrace.userOnly ? '仅扫描用户输入' : '扫描双方消息' }), jsxRuntime.jsxs(Badge, { children: ["\u4E0A\u9650\uFF1A", inspector.worldbookTrace.maxEntries || '不限', " \u6761"] }), jsxRuntime.jsxs(Badge, { children: ["\u626B\u63CF\u7A97\u53E3\uFF1A", inspector.worldbookTrace.haystackChars, " \u5B57"] })] }), jsxRuntime.jsx("div", { className: "tv3-row", style: { gap: 4 }, children: ['all', 'included', 'evicted', 'missed'].map((k) => (jsxRuntime.jsx(Button, { variant: wbFilter === k ? 'primary' : 'ghost', size: "sm", onClick: () => setWbFilter(k), children: k === 'all' ? '全部' : k === 'included' ? '已注入' : k === 'evicted' ? '被淘汰' : '未命中' }, k))) })] }), inspector.worldbookTrace.haystackPreview && (jsxRuntime.jsxs("div", { className: "tv3-field-hint", children: ["\u5F53\u524D\u626B\u63CF\u6587\u672C\u9884\u89C8\uFF1A", inspector.worldbookTrace.haystackPreview] }))] }), filteredWbItems.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-card tv3-field-hint", children: "\u5F53\u524D\u7B5B\u9009\u6761\u4EF6\u4E0B\u65E0\u4E16\u754C\u4E66\u6761\u76EE\u3002" })) : (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: filteredWbItems.map((item) => {
                                const meta = WB_STATUS_META[item.status] ?? { label: item.status, tone: 'neutral' };
                                return (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '10px 12px' }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { gap: 8, flexWrap: 'wrap' }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx(Badge, { tone: meta.tone, children: meta.label }), jsxRuntime.jsx("strong", { children: item.entryName }), jsxRuntime.jsx(Badge, { children: item.bookName }), jsxRuntime.jsxs(Badge, { children: ["order:", item.order] }), jsxRuntime.jsx(Badge, { children: item.position === 'before' ? '前插' : '后插' }), item.hasEjs && (jsxRuntime.jsx(Badge, { tone: item.ejsChanged ? 'success' : 'brand', children: item.ejsChanged ? 'EJS 已动态求值' : '含 EJS' }))] }), jsxRuntime.jsxs("span", { className: "tv3-field-hint", children: [item.chars, " \u5B57"] })] }), item.matchedKeys.length > 0 && (jsxRuntime.jsxs("div", { className: "tv3-field-hint", style: { marginTop: 4 }, children: ["\u547D\u4E2D\u5173\u952E\u8BCD\uFF1A", item.matchedKeys.join('、')] })), item.preview && (jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { marginTop: 4 }, children: item.preview }))] }, `${item.bookId}-${item.entryId}`));
                            }) }))] })) })), subView === 'lab' && (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u6D4B\u8BD5\u6A21\u5F0F", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: labMode, onChange: (e) => setLabMode(e.target.value === 'prompt' ? 'prompt' : 'display'), children: [jsxRuntime.jsx("option", { value: "display", children: "display\uFF08\u524D\u7AEF\u7F8E\u5316\u663E\u793A\u6B63\u5219\uFF09" }), jsxRuntime.jsx("option", { value: "prompt", children: "prompt\uFF08\u8BF7\u6C42\u671F promptOnly \u6B63\u5219\uFF09" })] }) }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u6D88\u606F\u89D2\u8272 (placement)", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: labPlacement, onChange: (e) => setLabPlacement(Number(e.target.value) === 1 ? 1 : 2), children: [jsxRuntime.jsx("option", { value: 2, children: "2 = AI \u56DE\u590D" }), jsxRuntime.jsx("option", { value: 1, children: "1 = \u73A9\u5BB6\u8F93\u5165" })] }) }), jsxRuntime.jsx(Field, { label: "\u5BF9\u8BDD\u6DF1\u5EA6 (depth)", children: jsxRuntime.jsx("input", { className: "tv3-input", type: "number", min: 0, value: labDepth, onChange: (e) => setLabDepth(e.target.value) }) })] })] }), jsxRuntime.jsx(Field, { label: "\u5F85\u6D4B\u56DE\u590D / \u6837\u672C\u6587\u672C", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea tv3-mono", rows: 5, placeholder: "\u7C98\u8D34\u4E00\u6BB5 AI \u56DE\u590D\uFF08\u53EF\u542B <think_nya> / <options> / \u72B6\u6001\u680F\u6807\u7B7E / HTML \u76AE\u80A4\u89E6\u53D1\u7B26\uFF09\u2026", value: labSample, onChange: (e) => setLabSample(e.target.value) }) }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u53EF\u9009\uFF1AEJS \u6A21\u677F\u6D4B\u8BD5\uFF08\u57FA\u4E8E\u5F53\u524D\u4F1A\u8BDD\u53D8\u91CF\u4E0E\u4E16\u754C\u4E66\uFF09", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea tv3-mono", rows: 3, placeholder: "\u4F8B\u5982\uFF1A<%_ if (getvar('\u597D\u611F\u5EA6') >= 50) { _%>\u4EB2\u5BC6\u9636\u6BB5<%_ } else { _%>\u521D\u8BC6\u9636\u6BB5<%_ } _%>", value: labEjs, onChange: (e) => setLabEjs(e.target.value) }) }), jsxRuntime.jsx(Field, { label: "\u53EF\u9009\uFF1A\u6A21\u62DF\u7528\u6237\u8F93\u5165\uFF08\u6D4B\u8BD5\u4E16\u754C\u4E66\u89E6\u53D1\u547D\u4E2D\uFF09", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 3, placeholder: "\u8F93\u5165\u4E00\u53E5\u89E6\u53D1\u8BCD\u6D4B\u8BD5\u54EA\u4E9B\u4E16\u754C\u4E66\u6761\u76EE\u4F1A\u88AB\u6FC0\u6D3B\u2026", value: labWbInput, onChange: (e) => setLabWbInput(e.target.value) }) })] }), jsxRuntime.jsx("div", { className: "tv3-row", children: jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: labRunning, onClick: () => void handleRunLab(), children: [jsxRuntime.jsx(IconPlay, { size: 13 }), jsxRuntime.jsx("span", { children: "\u8FD0\u884C\u9010\u6761\u8BCA\u65AD" })] }) })] }), labResult && (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u547D\u4E2D\u6B63\u5219 ", labResult.appliedCount, " / ", labResult.regexSteps.length, " \u6761"] }), jsxRuntime.jsxs(Badge, { children: ["\u601D\u8003\u5757 ", labResult.semanticSummary.thinkingCount] }), jsxRuntime.jsxs(Badge, { children: ["\u6458\u8981/\u7EC6\u8282\u5361 ", labResult.semanticSummary.summaryCount] }), jsxRuntime.jsxs(Badge, { children: ["\u7559\u8A00\u5361 ", labResult.semanticSummary.commentCount] }), jsxRuntime.jsxs(Badge, { children: ["\u5FEB\u6377\u9009\u9879 ", labResult.semanticSummary.optionCount] }), labResult.statusBarHtml && (jsxRuntime.jsxs(Badge, { tone: "success", children: ["\u63D0\u53D6\u5230\u6C99\u76D2 HUD (", labResult.statusBarHtml.length, " \u5B57)"] })), labResult.renderedArtifacts.length > 0 && (jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u5BCC\u6E32\u67D3\u4EA7\u7269 ", labResult.renderedArtifacts.length, " \u4E2A"] }))] }), labResult.ejsOutput !== undefined && (jsxRuntime.jsx(Field, { label: "EJS + \u5B8F\u6C42\u503C\u7ED3\u679C", children: jsxRuntime.jsx("pre", { className: "tv3-code-pre", children: labResult.ejsOutput || '（空输出）' }) })), labResult.worldbookTrace && (jsxRuntime.jsx(Field, { label: `模拟世界书命中（${labResult.worldbookTrace.includedCount}/${labResult.worldbookTrace.totalEntries}）`, children: jsxRuntime.jsx("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: labResult.worldbookTrace.items
                                            .filter((i) => i.status === 'constant' || i.status === 'keyword' || i.status === 'full')
                                            .map((i) => {
                                            const m = WB_STATUS_META[i.status] ?? { label: i.status, tone: 'neutral' };
                                            return (jsxRuntime.jsxs(Badge, { tone: m.tone, children: [i.entryName, i.matchedKeys.length > 0 ? ` (${i.matchedKeys[0]})` : ''] }, `${i.bookId}-${i.entryId}`));
                                        }) }) })), jsxRuntime.jsx(Field, { label: "\u6B63\u5219\u9010\u6761\u6267\u884C\u8F68\u8FF9", children: jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 6 }, children: labResult.regexSteps.map((st, idx) => (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '8px 10px' }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { gap: 8, flexWrap: 'wrap' }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx(Badge, { tone: st.matched ? 'success' : st.skippedReason ? 'neutral' : 'warn', children: st.matched ? '命中' : st.skippedReason ? '跳过' : '未匹配' }), jsxRuntime.jsx("strong", { children: st.ruleName }), jsxRuntime.jsx(Badge, { children: st.scope }), st.artifactDialects.map((d, di) => (jsxRuntime.jsx(Badge, { tone: "brand", children: d }, di)))] }), jsxRuntime.jsx("span", { className: "tv3-field-hint", children: st.skippedReason || `${st.beforeChars} → ${st.afterChars} 字` })] }), st.matchPreview && (jsxRuntime.jsxs("div", { className: "tv3-field-hint", style: { marginTop: 4 }, children: ["\u5339\u914D\u7247\u6BB5\uFF1A", st.matchPreview] }))] }, `${st.ruleId}-${idx}`))) }) }), jsxRuntime.jsx(Field, { label: "\u6700\u7EC8\u8F93\u51FA\u6587\u672C", children: jsxRuntime.jsx("pre", { className: "tv3-code-pre", style: { maxHeight: 260, overflow: 'auto' }, children: labResult.finalText }) })] }) }))] }))] }));
}

const POSITION_LABELS = {
    none: '不注入',
    before: '角色设定前',
    after: '角色设定后',
    depth: '按深度插入',
};
const PERSONA_TEMPLATES = [
    {
        label: '异界旅人',
        name: '旅人',
        title: '游历四方的记录者',
        description: '性格沉稳好奇，善于倾听与观察细节，随身携带一本记录风土人情的旧笔记，遇事习惯先衡量局势再行动。',
        position: 'after',
    },
    {
        label: '都市调查员',
        name: '林深',
        title: '独立调查员',
        description: '思维缜密、言辞克制，擅长从零碎线索中梳理关联，面对异常事件保持冷静务实的态度。',
        position: 'after',
    },
    {
        label: '学院搭档',
        name: '阿澈',
        title: '同级搭档',
        description: '随和直率、反应敏锐，与同伴相处自然默契，既能接住轻松玩笑，也能在关键时刻并肩应对难题。',
        position: 'after',
    },
    {
        label: '纯粹旁观者',
        name: '过客',
        title: '低存在感路人',
        description: '不自带特殊背景或超凡能力，以普通人视角参与事件，把叙事重心更多留给角色与世界本身。',
        position: 'after',
    },
];
function PersonasTab() {
    const { bootstrap } = useBootstrap();
    const personas = bootstrap?.personas ?? [];
    const defaultPersonaId = bootstrap?.config.defaultPersonaId ?? null;
    const [selectedId, setSelectedId] = react.useState(null);
    const [draft, setDraft] = react.useState(null);
    const [dirty, setDirty] = react.useState(false);
    const [saving, setSaving] = react.useState(false);
    const selectedPersona = react.useMemo(() => (selectedId ? personas.find((p) => p.id === selectedId) ?? null : null), [personas, selectedId]);
    react.useEffect(() => {
        if (selectedPersona) {
            setDraft({ ...selectedPersona });
            setDirty(false);
        }
        else {
            setDraft(null);
            setDirty(false);
        }
    }, [selectedPersona]);
    const patchDraft = (patch) => {
        setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
        setDirty(true);
    };
    const handleCreate = async (template) => {
        try {
            const created = await api.createPersona({
                name: template?.name ?? '旅人',
                title: template?.title ?? '',
                description: template?.description ?? '',
                position: template?.position ?? 'after',
                depth: 1,
                role: 'system',
            });
            await tavernStore.refreshAll();
            setSelectedId(created.id);
            tavernStore.toast(template ? `已按「${template.label}」模板创建人设` : '已新建玩家人设', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '新建失败', 'err');
        }
    };
    const handleSave = async () => {
        if (!draft)
            return;
        setSaving(true);
        try {
            await api.updatePersona(draft.id, {
                name: draft.name.trim() || '用户',
                title: draft.title,
                description: draft.description,
                position: draft.position,
                depth: draft.depth,
                role: draft.role,
            });
            await tavernStore.refreshAll();
            setDirty(false);
            tavernStore.toast('玩家人设已保存', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err');
        }
        finally {
            setSaving(false);
        }
    };
    const handleSetDefault = async (id) => {
        try {
            await api.updateConfig({ defaultPersonaId: id });
            await tavernStore.refreshAll();
            tavernStore.toast('已设为默认玩家人设', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '设置失败', 'err');
        }
    };
    const handleDelete = async (persona) => {
        if (!window.confirm(`确定删除玩家人设「${persona.name}」？`))
            return;
        try {
            await api.deletePersona(persona.id);
            setSelectedId(null);
            await tavernStore.refreshAll();
            tavernStore.toast(`已删除「${persona.name}」`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
        }
    };
    // ── Editor View ──────────────────────────────────────────────────────────
    if (draft && selectedPersona) {
        const isDefault = defaultPersonaId === draft.id;
        return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => {
                                        if (dirty && !window.confirm('当前存在未保存更改，确定放弃并返回列表？'))
                                            return;
                                        setSelectedId(null);
                                    }, children: [jsxRuntime.jsx(IconChevron, { size: 15, dir: "left" }), jsxRuntime.jsx("span", { children: "\u8FD4\u56DE\u5217\u8868" })] }), jsxRuntime.jsx("strong", { style: { fontSize: 15 }, children: draft.name || '未命名人设' }), isDefault && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u9ED8\u8BA4\u4EBA\u8BBE" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [!isDefault && (jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => void handleSetDefault(draft.id), children: [jsxRuntime.jsx(IconCheck, { size: 14 }), jsxRuntime.jsx("span", { children: "\u8BBE\u4E3A\u9ED8\u8BA4\u4EBA\u8BBE" })] })), jsxRuntime.jsxs(Button, { variant: "danger", size: "sm", onClick: () => void handleDelete(selectedPersona), children: [jsxRuntime.jsx(IconTrash, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5220\u9664" })] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u73A9\u5BB6\u540D\u79F0 ({{user}})", hint: "\u5C06\u66FF\u6362\u89D2\u8272\u5361\u4E0E\u4E16\u754C\u4E66\u4E2D\u7684 {{user}} \u5B8F\u3002", children: jsxRuntime.jsx("input", { className: "tv3-input", value: draft.name, onChange: (e) => patchDraft({ name: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u8EAB\u4EFD / \u79F0\u8C13\uFF08\u53EF\u9009\uFF09", hint: "\u4F8B\u5982\uFF1A\u8C03\u67E5\u5458\u3001\u6D41\u6D6A\u5251\u58EB\u3001\u65B0\u4EFB\u5E97\u957F", children: jsxRuntime.jsx("input", { className: "tv3-input", value: draft.title || '', onChange: (e) => patchDraft({ title: e.target.value }) }) })] }), jsxRuntime.jsx(Field, { label: "\u4EBA\u8BBE\u63CF\u8FF0 ({{persona}})", hint: "\u63CF\u8FF0\u4F60\u7684\u5916\u8C8C\u3001\u6027\u683C\u3001\u80CC\u666F\u6216\u80FD\u529B\uFF0C\u5728\u89D2\u8272\u5361\u4E2D\u53EF\u7528 {{persona}} \u5F15\u7528\u3002", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 5, value: draft.description, onChange: (e) => patchDraft({ description: e.target.value }) }) }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u63D0\u793A\u8BCD\u6CE8\u5165\u4F4D\u7F6E", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: draft.position, onChange: (e) => patchDraft({ position: e.target.value }), children: [jsxRuntime.jsxs("option", { value: "none", children: ["\u4E0D\u6CE8\u5165\uFF08\u4EC5\u7528\u4E8E\u66FF\u6362 ", '{{user}}', " \u5B8F\uFF09"] }), jsxRuntime.jsx("option", { value: "before", children: "\u89D2\u8272\u8BBE\u5B9A\u524D" }), jsxRuntime.jsx("option", { value: "after", children: "\u89D2\u8272\u8BBE\u5B9A\u540E" }), jsxRuntime.jsx("option", { value: "depth", children: "\u6309\u6DF1\u5EA6\u63D2\u5165" })] }) }), jsxRuntime.jsx(Field, { label: "\u6D88\u606F\u89D2\u8272 (Role)", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: draft.role, onChange: (e) => patchDraft({ role: e.target.value }), children: [jsxRuntime.jsx("option", { value: "system", children: "system" }), jsxRuntime.jsx("option", { value: "user", children: "user" }), jsxRuntime.jsx("option", { value: "assistant", children: "assistant" })] }) })] }), draft.position === 'depth' && (jsxRuntime.jsx(Field, { label: `插入深度：${draft.depth}`, hint: "0 \u8868\u793A\u9760\u8FD1\u63D0\u793A\u8BCD\u9876\u90E8\uFF0C4 \u8868\u793A\u9760\u8FD1\u63D0\u793A\u8BCD\u672B\u5C3E\u3002", children: jsxRuntime.jsx("input", { type: "range", min: 0, max: 4, step: 1, value: draft.depth, onChange: (e) => patchDraft({ depth: Number(e.target.value) }) }) }))] }), jsxRuntime.jsx(DirtyBar, { dirty: dirty, saving: saving, onSave: () => void handleSave(), onReset: () => {
                        setDraft({ ...selectedPersona });
                        setDirty(false);
                    } })] }));
    }
    // ── List View ────────────────────────────────────────────────────────────
    return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx(Badge, { tone: "brand", children: "\u5168\u5C40\u5E93" }), jsxRuntime.jsx("span", { className: "tv3-field-hint", children: "\u521B\u5EFA\u53EF\u590D\u7528\u7684\u73A9\u5BB6\u8EAB\u4EFD\u6863\u6848\uFF0C\u4E0D\u540C\u4F1A\u8BDD\u53EF\u81EA\u7531\u7ED1\u5B9A\u4E0D\u540C\u4EBA\u8BBE\u3002" })] }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: () => void handleCreate(), children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u5EFA\u4EBA\u8BBE" })] })] }), jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsx("span", { style: { fontSize: 12.5, fontWeight: 600 }, children: "\u4E00\u952E\u5957\u7528\u5FEB\u901F\u4EBA\u8BBE\u6A21\u677F" }), jsxRuntime.jsx("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6 }, children: PERSONA_TEMPLATES.map((tpl) => (jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => void handleCreate(tpl), children: ["+ ", tpl.label, "\uFF08", tpl.title, "\uFF09"] }, tpl.label))) })] }), personas.length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconUser, { size: 28 }), title: "\u8FD8\u6CA1\u6709\u73A9\u5BB6\u4EBA\u8BBE", description: "\u65B0\u5EFA\u73A9\u5BB6\u4EBA\u8BBE\u4EE5\u5B9A\u4E49 {{user}} \u4E0E {{persona}}\uFF0C\u8BA9\u89D2\u8272\u8BB0\u4F4F\u4F60\u7684\u8EAB\u4EFD\u4E0E\u5916\u8C8C\u8BBE\u5B9A\u3002", action: jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: () => void handleCreate(), children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u5EFA\u4EBA\u8BBE" })] }) })) : (jsxRuntime.jsx("div", { className: "tv3-list", children: personas.map((p) => {
                    const isDefault = defaultPersonaId === p.id;
                    return (jsxRuntime.jsxs("div", { className: "tv3-list-row tv3-list-row-click", onClick: () => setSelectedId(p.id), children: [jsxRuntime.jsxs("div", { className: "tv3-list-main", children: [jsxRuntime.jsxs("div", { className: "tv3-list-title", children: [jsxRuntime.jsx(IconUser, { size: 15 }), jsxRuntime.jsx("span", { children: p.name }), p.title && jsxRuntime.jsx(Badge, { tone: "neutral", children: p.title }), isDefault && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u9ED8\u8BA4" }), jsxRuntime.jsxs(Badge, { children: [POSITION_LABELS[p.position], p.position === 'depth' ? ` (${p.depth})` : ''] })] }), jsxRuntime.jsx("div", { className: "tv3-list-sub", children: p.description.trim() || '暂无详细人设描述' })] }), jsxRuntime.jsx(IconChevron, { size: 15, dir: "right" })] }, p.id));
                }) }))] }));
}

/**
 * SillyTavern Chat Completion Preset -> v3 WritingPreset converter.
 *
 * Clear concept: WritingPreset holds prompt modules (style, rules, formatting),
 * completely separate from DSH Agent Presets.
 *
 * Fidelity rules (v3.3.1):
 *  - NEVER drop a prompt that carries real text. `jailbreak` / `enhanceDefinitions`
 *    are NOT structural placeholders — they are ordinary injectable prompts in ST
 *    (e.g. 小猫之神's `（不要关）召唤术` and `继续游戏`).
 *  - Separator skipping is content-aware: only pure decoration (`-----`, `=====`,
 *    `----角色控制----` with nothing else) is skipped, never a divider-named module
 *    that actually contains 衔接台词 / 规则文本.
 *  - ST `injection_depth` / `injection_position` survive the import so the builder
 *    can place "recent turn" instructions at the tail instead of the top.
 *  - ST sampling scalars (temperature / max_tokens / stop) survive as `sampling`.
 *  - Unsupported ST extensions (`SPreset`, `tavern_helper`) are recorded so the UI can
 *    tell the user why a preset will behave differently than in SillyTavern.
 */
const PRESERVED_SLOTS = new Set([
    'worldInfoBefore',
    'worldInfoAfter',
    'personaDescription',
    'charDescription',
    'charPersonality',
    'scenario',
    'chatHistory',
]);
/**
 * ST marker identifiers that are pure structural placeholders AND carry no text of
 * their own. Anything else (notably `jailbreak` / `enhanceDefinitions`) is a real
 * prompt and must be kept.
 */
const STRUCTURAL_PLACEHOLDERS = new Set([
    ...PRESERVED_SLOTS,
    'dialogueExamples',
]);
/** ST extensions this plugin executes natively. Everything else is inert. */
const SUPPORTED_EXTENSIONS = new Set([
    'regex_scripts',
    'regexScripts',
    'world',
    'depth_prompt',
    'character_book',
]);
/** ST extensions that actively rewrite the outgoing request and cannot run here. */
const REQUEST_REWRITING_EXTENSIONS = new Set(['SPreset', 'tavern_helper', 'quick_replies']);
/** True when a string holds nothing but decoration / whitespace. */
function isPureDecoration(text) {
    const trimmed = text.trim();
    if (!trimmed)
        return true;
    // Strip decoration characters; whatever remains must be empty for this to be a divider.
    return trimmed.replace(/[-=_*~─═·•#|<>/\\[\]()（）【】\s]/g, '').length === 0;
}
/**
 * A module name is a real separator only when the name itself is decoration AND the
 * body is decoration too. `----角色控制----` with 300 chars of rules under it keeps it.
 */
function isSeparatorItem(name, content) {
    return isPureDecoration(name) && isPureDecoration(content);
}
function extractPresetRegexScripts(obj) {
    const ext = obj.extensions && typeof obj.extensions === 'object' && !Array.isArray(obj.extensions)
        ? obj.extensions
        : null;
    const spreset = ext?.SPreset && typeof ext.SPreset === 'object' && !Array.isArray(ext.SPreset)
        ? ext.SPreset
        : null;
    const spRegexBinding = spreset?.RegexBinding && typeof spreset.RegexBinding === 'object'
        ? spreset.RegexBinding
        : null;
    const raw = ext?.regex_scripts ??
        ext?.regexScripts ??
        spRegexBinding?.regexes ??
        obj.regex_scripts ??
        obj.regexScripts;
    return parseStRegexScripts(raw, 'preset', 'preset-rx');
}
function extractSampling(obj) {
    const num = (value) => {
        const n = Number(value);
        return Number.isFinite(n) ? n : undefined;
    };
    const temperature = num(obj.temperature);
    const maxTokensRaw = num(obj.openai_max_tokens) ?? num(obj.max_tokens);
    const stop = Array.isArray(obj.stop)
        ? obj.stop.map((s) => String(s ?? '')).filter((s) => s.length > 0).slice(0, 4)
        : Array.isArray(obj.stop_sequence)
            ? obj.stop_sequence.map((s) => String(s ?? '')).filter((s) => s.length > 0).slice(0, 4)
            : [];
    const sampling = {
        ...(temperature !== undefined ? { temperature } : {}),
        // ST writes 65535 for "no limit"; forwarding that as a real cap is meaningless.
        ...(maxTokensRaw !== undefined && maxTokensRaw > 0 && maxTokensRaw < 60000
            ? { maxTokens: Math.round(maxTokensRaw) }
            : {}),
        ...(stop.length > 0 ? { stop } : {}),
        ...(num(obj.top_p) !== undefined ? { topP: num(obj.top_p) } : {}),
        ...(num(obj.top_k) !== undefined ? { topK: num(obj.top_k) } : {}),
    };
    return Object.keys(sampling).length > 0 ? sampling : undefined;
}
function extractUnsupportedExtensions(obj) {
    const ext = obj.extensions;
    if (!ext || typeof ext !== 'object' || Array.isArray(ext))
        return [];
    const record = ext;
    const out = [];
    for (const key of Object.keys(record)) {
        if (SUPPORTED_EXTENSIONS.has(key))
            continue;
        if (!REQUEST_REWRITING_EXTENSIONS.has(key))
            continue;
        const value = record[key];
        const size = value === undefined ? 0 : (JSON.stringify(value) ?? '').length;
        // Only worth warning about when the payload really carries logic.
        if (size > 500)
            out.push(key);
    }
    return out;
}
function extractSpresetMeta(obj) {
    const ext = obj.extensions;
    if (!ext || typeof ext !== 'object' || Array.isArray(ext))
        return undefined;
    const spreset = ext.SPreset;
    if (!spreset || typeof spreset !== 'object' || Array.isArray(spreset))
        return undefined;
    const sp = spreset;
    const frp = sp.FinalRequestProcessing && typeof sp.FinalRequestProcessing === 'object'
        ? sp.FinalRequestProcessing
        : null;
    const frpScript = typeof frp?.script === 'string' ? frp.script : '';
    const hasFinalRequestProcessing = frp?.enabled === true && frpScript.length > 0;
    let replyToolName;
    const toolBindings = sp.ToolBindings && typeof sp.ToolBindings === 'object' && !Array.isArray(sp.ToolBindings)
        ? sp.ToolBindings
        : null;
    if (toolBindings) {
        for (const entry of Object.values(toolBindings)) {
            if (!entry || typeof entry !== 'object')
                continue;
            const rec = entry;
            if (rec.enabled === false)
                continue;
            const resolved = typeof rec.resolvedName === 'string' ? rec.resolvedName.trim() : '';
            const formName = rec.form && typeof rec.form === 'object' && typeof rec.form.name === 'string'
                ? String(rec.form.name).trim()
                : '';
            const candidate = resolved || formName;
            if (candidate && /^[A-Za-z0-9_-]{1,64}$/.test(candidate)) {
                replyToolName = candidate;
                break;
            }
        }
    }
    if (!replyToolName && frpScript) {
        const m = /name\s*:\s*['"]([A-Za-z0-9_-]*reply[A-Za-z0-9_-]*)['"]/i.exec(frpScript);
        if (m?.[1])
            replyToolName = m[1];
    }
    const suppressNativeReasoning = /EFFORT LEVEL:\s*0/i.test(frpScript) || /delete\s+request\.reasoning_effort/.test(frpScript);
    let chatSquash;
    const cs = sp.ChatSquash && typeof sp.ChatSquash === 'object' && !Array.isArray(sp.ChatSquash)
        ? sp.ChatSquash
        : null;
    if (cs && cs.enabled === true) {
        const roleRaw = typeof cs.role === 'string' ? cs.role : 'follow';
        chatSquash = {
            enabled: true,
            parseClewd: cs.parse_clewd === true,
            role: roleRaw === 'user' || roleRaw === 'system' ? roleRaw : 'follow',
            userPrefix: typeof cs.user_prefix === 'string' ? cs.user_prefix : '\n\nHuman: ',
            userSuffix: typeof cs.user_suffix === 'string' ? cs.user_suffix : '',
            charPrefix: typeof cs.char_prefix === 'string' ? cs.char_prefix : '\n\nAssistant: ',
            charSuffix: typeof cs.char_suffix === 'string' ? cs.char_suffix : '',
            prefixSystem: typeof cs.prefix_system === 'string' ? cs.prefix_system : '',
            suffixSystem: typeof cs.suffix_system === 'string' ? cs.suffix_system : '',
            enableSquashedSeparator: cs.enable_squashed_separator === true,
            squashedSeparatorRegex: cs.squashed_separator_regex === true,
            squashedSeparatorString: typeof cs.squashed_separator_string === 'string' ? cs.squashed_separator_string : '',
            ...(typeof cs.squashed_post_history === 'string' && cs.squashed_post_history.trim()
                ? { squashedPostHistory: cs.squashed_post_history }
                : {}),
        };
    }
    if (!hasFinalRequestProcessing && !replyToolName && !chatSquash)
        return undefined;
    return {
        hasFinalRequestProcessing,
        ...(replyToolName ? { replyToolName } : {}),
        ...(suppressNativeReasoning ? { suppressNativeReasoning: true } : {}),
        ...(chatSquash ? { chatSquash } : {}),
    };
}
/**
 * Convert an ST Chat Completion Preset JSON (or tavern-v2 preset pack JSON)
 * into a clean WritingPreset.
 */
function convertStPreset(raw, fallbackName = '导入写作预设') {
    const now = Date.now();
    const id = `wp-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (!raw || typeof raw !== 'object') {
        return { id, name: fallbackName, modules: [], updatedAt: now };
    }
    // Unwrap single-item array or `{ preset: ... }` / `{ data: ... }` envelopes
    let root = raw;
    if (Array.isArray(root) && root.length > 0 && root[0] && typeof root[0] === 'object') {
        root = root[0];
    }
    let obj = root;
    if (!obj.prompts && !obj.modules) {
        if (obj.preset && typeof obj.preset === 'object' && !Array.isArray(obj.preset)) {
            obj = obj.preset;
        }
        else if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
            obj = obj.data;
        }
    }
    const presetName = String(obj.name || fallbackName).trim() || fallbackName;
    const regexScripts = extractPresetRegexScripts(obj);
    const sampling = extractSampling(obj);
    const unsupportedExtensions = extractUnsupportedExtensions(obj);
    const spresetMeta = extractSpresetMeta(obj);
    // Native v3 / tavern-v2 pack shape: { name, modules: [...] }
    if (Array.isArray(obj.modules)) {
        const modules = obj.modules
            .filter((m) => Boolean(m && typeof m === 'object'))
            .map((m, idx) => ({
            id: String(m.id || `mod-${idx + 1}`),
            name: String(m.name || `模块 ${idx + 1}`).trim(),
            content: String(m.content || ''),
            enabled: m.enabled !== false,
            role: (m.role === 'user' || m.role === 'assistant' ? m.role : 'system'),
            order: typeof m.order === 'number' ? m.order : idx,
            ...(typeof m.injectionDepth === 'number' ? { injectionDepth: m.injectionDepth } : {}),
        }))
            .filter((m) => m.content.trim().length > 0);
        const slotOrder = Array.isArray(obj.slotOrder)
            ? obj.slotOrder.map((s) => String(s || '').trim()).filter(Boolean)
            : undefined;
        return {
            id,
            name: presetName,
            modules,
            ...(slotOrder && slotOrder.length > 0 ? { slotOrder } : {}),
            ...(regexScripts.length > 0 ? { regexScripts } : {}),
            ...(sampling ? { sampling } : {}),
            ...(unsupportedExtensions.length > 0 ? { unsupportedExtensions } : {}),
            ...(spresetMeta ? { spresetMeta } : {}),
            updatedAt: now,
        };
    }
    // SillyTavern Chat Completion Preset shape: { prompts: [...] | {...}, prompt_order?: [...] }
    const prompts = Array.isArray(obj.prompts)
        ? obj.prompts
        : obj.prompts && typeof obj.prompts === 'object'
            ? Object.values(obj.prompts).filter((v) => Boolean(v && typeof v === 'object'))
            : [];
    const byId = new Map();
    for (const p of prompts) {
        if (p && typeof p.identifier === 'string') {
            byId.set(p.identifier, p);
        }
    }
    // Pick the prompt_order block with the most entries (matches ST & tavern-v2 convention)
    let chosenOrder = null;
    if (Array.isArray(obj.prompt_order)) {
        for (const block of obj.prompt_order) {
            if (block && Array.isArray(block.order)) {
                if (!chosenOrder || block.order.length > chosenOrder.length) {
                    chosenOrder = block.order;
                }
            }
        }
    }
    const modules = [];
    const slotOrder = [];
    const seenSlots = new Set();
    const seen = new Set();
    const maxModules = 1000;
    const recordSlot = (ident) => {
        if (!PRESERVED_SLOTS.has(ident))
            return;
        const token = `@slot:${ident}`;
        if (seenSlots.has(token))
            return;
        seenSlots.add(token);
        slotOrder.push(token);
    };
    const addPrompt = (item, enabledOverride, orderIdent) => {
        const ident = String(item?.identifier || orderIdent || '');
        if (ident && PRESERVED_SLOTS.has(ident)) {
            recordSlot(ident);
            return;
        }
        if (!item || modules.length >= maxModules)
            return;
        if (item.marker === true)
            return;
        if (ident && STRUCTURAL_PLACEHOLDERS.has(ident))
            return;
        const content = String(item.content || '').trim();
        // Real prompts sometimes import with empty text — nothing to inject, so skip silently.
        if (!content)
            return;
        const name = String(item.name || ident || `模块 ${modules.length + 1}`).trim();
        if (isSeparatorItem(name, content))
            return;
        const dedupeKey = `${name}::${content}`;
        if (seen.has(dedupeKey))
            return;
        seen.add(dedupeKey);
        const role = item.role === 'user' || item.role === 'assistant' ? item.role : 'system';
        const enabled = enabledOverride !== undefined ? enabledOverride : item.enabled !== false;
        const modId = ident || `mod-${modules.length + 1}`;
        const injectionDepthRaw = Number(item.injection_depth);
        const injectionDepth = Number.isFinite(injectionDepthRaw) && injectionDepthRaw > 0 ? Math.round(injectionDepthRaw) : undefined;
        const injectionPositionRaw = Number(item.injection_position);
        modules.push({
            id: modId,
            name,
            content,
            enabled,
            role,
            order: modules.length,
            ...(injectionDepth !== undefined ? { injectionDepth } : {}),
            ...(Number.isFinite(injectionPositionRaw) ? { injectionPosition: Math.round(injectionPositionRaw) } : {}),
        });
        slotOrder.push(modId);
    };
    if (chosenOrder && chosenOrder.length > 0) {
        for (const row of chosenOrder) {
            if (!row || !row.identifier)
                continue;
            const item = byId.get(row.identifier);
            addPrompt(item, row.enabled, row.identifier);
        }
        // If prompt_order referenced only empty/missing identifiers, fall back to raw prompts array
        if (modules.length === 0 && prompts.length > 0) {
            for (const p of prompts) {
                addPrompt(p, p.enabled, p.identifier);
            }
        }
    }
    else {
        for (const p of prompts) {
            addPrompt(p, p.enabled, p.identifier);
        }
    }
    // Fallback for legacy OpenAI / Instruct / System Prompt presets without `prompts[]`
    if (modules.length === 0) {
        const legacyFields = [
            { key: 'main_prompt', label: '主提示词 (Main Prompt)', role: 'system' },
            { key: 'system_prompt', label: '系统提示词 (System Prompt)', role: 'system' },
            { key: 'content', label: '预设正文', role: 'system' },
            { key: 'enhance_definitions', label: '角色设定强化', role: 'system' },
            { key: 'jailbreak_prompt', label: '后置指令 (Post-History)', role: 'system' },
            { key: 'post_history_instructions', label: '后置指令 (Post-History)', role: 'system' },
            { key: 'impersonation_prompt', label: '续写/扮演提示', role: 'system' },
        ];
        for (const field of legacyFields) {
            const val = obj[field.key];
            if (typeof val === 'string' && val.trim().length > 0) {
                const text = val.trim();
                const dedupeKey = `${field.label}::${text}`;
                if (seen.has(dedupeKey))
                    continue;
                seen.add(dedupeKey);
                modules.push({
                    id: `legacy-${field.key}`,
                    name: field.label,
                    content: text,
                    enabled: true,
                    role: field.role,
                    order: modules.length,
                });
            }
        }
    }
    const rxNote = regexScripts.length > 0 ? `，正则 ${regexScripts.length} 条` : '';
    const extNote = unsupportedExtensions.length > 0
        ? spresetMeta?.hasFinalRequestProcessing
            ? `；含 ST 扩展：${unsupportedExtensions.join('、')}（已识别${spresetMeta.replyToolName ? ` ${spresetMeta.replyToolName} ` : ' '}工具通道，开启「请求期改写」后可自动兼容）`
            : spresetMeta?.chatSquash?.enabled
                ? `；含 ST 扩展：${unsupportedExtensions.join('、')}（已识别 ChatSquash${spresetMeta.chatSquash.parseClewd ? ' + Clewd 正则' : ''}，开启「请求期改写」后可自动兼容）`
                : `；含无法原生执行的 ST 扩展：${unsupportedExtensions.join('、')}`
        : '';
    return {
        id,
        name: presetName,
        description: `导入自 ST 预设（共 ${modules.length} 条模块，${modules.filter((m) => m.enabled).length} 条启用${rxNote}${extNote}）`,
        modules,
        ...(seenSlots.size > 0 ? { slotOrder } : {}),
        ...(regexScripts.length > 0 ? { regexScripts } : {}),
        ...(sampling ? { sampling } : {}),
        ...(unsupportedExtensions.length > 0 ? { unsupportedExtensions } : {}),
        ...(spresetMeta ? { spresetMeta } : {}),
        updatedAt: now,
    };
}

function GlobalWritingConfigCards({ cfgDraft, cfgDirty, cfgSaving, onPatchCfg, onSaveCfg, onResetCfg, }) {
    const [newBannedWord, setNewBannedWord] = react.useState('');
    const addBannedWord = () => {
        const w = newBannedWord.trim();
        if (!w)
            return;
        if (!cfgDraft.bannedWords.includes(w)) {
            onPatchCfg({ bannedWords: [...cfgDraft.bannedWords, w] });
        }
        setNewBannedWord('');
    };
    return (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx("div", { className: "tv3-section-label", style: { marginTop: 8 }, children: jsxRuntime.jsx("span", { children: "\u5168\u5C40\u5199\u4F5C\u4E0E\u884C\u4E3A\u63A7\u5236\uFF08\u4F5C\u7528\u4E8E\u6240\u6709\u542F\u7528\u9152\u9986\u7684\u4F1A\u8BDD\uFF09" }) }), jsxRuntime.jsxs(CollapsibleCard, { title: "\u5199\u4F5C\u98CE\u683C\u4E0E\u9632\u516B\u80A1", defaultOpen: true, children: [jsxRuntime.jsx(Field, { label: "\u5168\u5C40\u9644\u52A0\u5199\u4F5C\u8981\u6C42", hint: "\u4F1A\u8FFD\u52A0\u5230\u6240\u6709\u542F\u7528\u9152\u9986\u7684\u4F1A\u8BDD\u7CFB\u7EDF\u63D0\u793A\u8BCD\u4E2D\uFF0C\u652F\u6301 {{char}} / {{user}} \u5B8F\u3002", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 4, value: cfgDraft.extraPrompt, onChange: (e) => onPatchCfg({ extraPrompt: e.target.value }) }) }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u542F\u7528\u9632\u516B\u80A1\u6587\u98CE\u7EA6\u675F" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u51CF\u5C11\u201C\u5634\u89D2\u52FE\u8D77\u5F27\u5EA6 / \u7A7A\u6C14\u51DD\u56FA\u201D\u7B49\u5957\u8BDD\uFF0C\u7981\u6B62\u4EE3\u5199\u73A9\u5BB6\u5FC3\u7406\u4E0E\u53D1\u8A00\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u542F\u7528\u9632\u516B\u80A1\u6587\u98CE\u7EA6\u675F", checked: cfgDraft.antiClicheEnabled, onChange: (antiClicheEnabled) => onPatchCfg({ antiClicheEnabled }) })] }), jsxRuntime.jsxs(Field, { label: "\u7981\u7528\u8BCD / \u907F\u514D\u8868\u8FBE", children: [jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx("input", { className: "tv3-input", style: { maxWidth: 260 }, placeholder: "\u8F93\u5165\u7981\u7528\u8BCD\u540E\u56DE\u8F66\u6216\u70B9\u51FB\u6DFB\u52A0", value: newBannedWord, onChange: (e) => setNewBannedWord(e.target.value), onKeyDown: (e) => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                addBannedWord();
                                            }
                                        } }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: addBannedWord, children: "\u6DFB\u52A0" })] }), cfgDraft.bannedWords.length > 0 && (jsxRuntime.jsx("div", { className: "tv3-chip-list", style: { marginTop: 6 }, children: cfgDraft.bannedWords.map((w) => (jsxRuntime.jsxs("span", { className: "tv3-tag-chip", children: [jsxRuntime.jsx("span", { children: w }), jsxRuntime.jsx("button", { type: "button", className: "tv3-tag-remove", "aria-label": `移除 ${w}`, onClick: () => onPatchCfg({ bannedWords: cfgDraft.bannedWords.filter((x) => x !== w) }), children: jsxRuntime.jsx(IconX, { size: 11 }) })] }, w))) }))] })] }), jsxRuntime.jsxs(CollapsibleCard, { title: "\u6A21\u578B\u884C\u4E3A\u7EA6\u675F", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u7EAF\u626E\u6F14\u6A21\u5F0F\uFF08\u5F15\u5BFC\u6A21\u578B\u4E0D\u4E3B\u52A8\u8C03\u7528\u4EE3\u7801\u5DE5\u5177\uFF09" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u9632\u6B62\u6A21\u578B\u5728\u5267\u60C5\u6F14\u7ECE\u65F6\u8BEF\u8C03\u7EC8\u7AEF\u6216\u6587\u4EF6\u5DE5\u5177\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u7EAF\u626E\u6F14\u6A21\u5F0F", checked: cfgDraft.restrictCodingTools, onChange: (restrictCodingTools) => onPatchCfg({ restrictCodingTools }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u5141\u8BB8\u8054\u7F51\u8D44\u6599\u6838\u5B9E\u63D0\u793A" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u63D0\u793A\u6A21\u578B\u5728\u6D89\u53CA\u73B0\u5B9E\u8D44\u6599\u65F6\u53EF\u6309\u9700\u8C03\u7528\u641C\u7D22\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u5141\u8BB8\u8054\u7F51\u8D44\u6599\u6838\u5B9E\u63D0\u793A", checked: cfgDraft.allowWebSearchHint, onChange: (allowWebSearchHint) => onPatchCfg({ allowWebSearchHint }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u5C06\u5B9E\u65F6 MUV/ERA \u53D8\u91CF\u8868\u6CE8\u5165\u7CFB\u7EDF\u63D0\u793A\u8BCD" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u4EE5\u7D27\u51D1 YAML \u6458\u8981\u6CE8\u5165\u5F53\u524D\u53D8\u91CF\uFF0C\u4FDD\u8BC1\u5267\u60C5\u4E0E\u6570\u503C\u4E00\u81F4\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u5C06\u5B9E\u65F6\u53D8\u91CF\u8868\u6CE8\u5165\u7CFB\u7EDF\u63D0\u793A\u8BCD", checked: cfgDraft.injectVariablesToPrompt, onChange: (injectVariablesToPrompt) => onPatchCfg({ injectVariablesToPrompt }) })] })] }), jsxRuntime.jsxs(CollapsibleCard, { title: "\u7B2C\u4E8C\u8F6E\u9632\u66B4\u589E\uFF08\u4E16\u754C\u4E66\u89E6\u53D1\u8303\u56F4\uFF09", defaultOpen: true, children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u53EA\u7528\u7528\u6237\u8F93\u5165\u89E6\u53D1\u4E16\u754C\u4E66" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u5F00\u542F\u540E\u5386\u53F2 AI \u6B63\u6587\u5B8C\u5168\u4E0D\u518D\u89E6\u53D1\u8BCD\u6761\uFF1B\u5173\u95ED\u65F6\u4ECD\u4F1A\u626B\u63CF\u6700\u8FD1\u7A97\u53E3\u5185\u7684 AI \u6458\u5F55\uFF08\u63A8\u8350\u5173\u95ED\u4EE5\u9632\u8BBE\u5B9A\u6F02\u79FB\uFF09\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u53EA\u7528\u7528\u6237\u8F93\u5165\u89E6\u53D1\u4E16\u754C\u4E66", checked: cfgDraft.worldbookScanUserOnly, onChange: (worldbookScanUserOnly) => onPatchCfg({ worldbookScanUserOnly }) })] }), jsxRuntime.jsx(Field, { label: "\u626B\u63CF\u6DF1\u5EA6\uFF08\u6700\u8FD1\u6D88\u606F\u6761\u6570\uFF09", hint: "0 = \u626B\u63CF\u5168\u90E8\u5386\u53F2\uFF1B\u9ED8\u8BA4 2 \u53EA\u626B\u63CF\u6700\u8FD1\u4E00\u8F6E\uFF0C\u907F\u514D\u4E0A\u4E00\u8F6E\u957F\u6587\u628A\u6574\u4E2A\u4E16\u754C\u4E66\u91CD\u65B0\u89E6\u53D1\u3002", children: jsxRuntime.jsx("input", { className: "tv3-input", type: "number", min: 0, max: 40, style: { maxWidth: 120 }, value: cfgDraft.worldbookScanDepth, onChange: (e) => onPatchCfg({
                                worldbookScanDepth: Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : 2,
                            }) }) }), jsxRuntime.jsx(Field, { label: "\u5386\u53F2 AI \u6D88\u606F\u53C2\u4E0E\u626B\u63CF\u7684\u5B57\u6570\u4E0A\u9650", hint: "\u53EA\u53D6\u8BE5\u6761\u6D88\u606F\u7684\u5F00\u5934\u4E0E\u7ED3\u5C3E\uFF1B0 = \u4E0D\u622A\u65AD\u3002\u8BBE\u4E3A 400 \u53EF\u663E\u8457\u964D\u4F4E\u5173\u952E\u8BCD\u8BEF\u89E6\u53D1\u3002", children: jsxRuntime.jsx("input", { className: "tv3-input", type: "number", min: 0, max: 8000, style: { maxWidth: 120 }, value: cfgDraft.worldbookScanAssistantChars, onChange: (e) => onPatchCfg({
                                worldbookScanAssistantChars: Number.isFinite(Number(e.target.value))
                                    ? Number(e.target.value)
                                    : 400,
                            }) }) }), jsxRuntime.jsx(Field, { label: "\u5355\u6B21\u8BF7\u6C42\u6700\u591A\u6CE8\u5165\u6761\u76EE\u6570", hint: "0 = \u4E0D\u9650\uFF1B\u9ED8\u8BA4 12\uFF0C\u9632\u6B62\u524D\u51E0\u8F6E\u5C31\u628A\u6574\u4E2A\u4E16\u754C\u4E66\u704C\u8FDB\u7CFB\u7EDF\u63D0\u793A\u8BCD\u3002", children: jsxRuntime.jsx("input", { className: "tv3-input", type: "number", min: 0, max: 200, style: { maxWidth: 120 }, value: cfgDraft.worldbookMaxEntries, onChange: (e) => onPatchCfg({
                                worldbookMaxEntries: Number.isFinite(Number(e.target.value))
                                    ? Number(e.target.value)
                                    : 12,
                            }) }) })] }), jsxRuntime.jsxs(CollapsibleCard, { title: "\u9152\u9986\u6A21\u5F0F\u63D0\u793A\u8BCD\u9694\u79BB", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u5C4F\u853D DSH \u7F16\u7A0B\u8EAB\u4EFD\u4E0E AGENTS.md / \u6280\u80FD\u76EE\u5F55" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u9152\u9986\u4F1A\u8BDD\u4E2D\u6E05\u7A7A\u201C\u7F16\u7A0B\u667A\u80FD\u4F53\u201D\u8EAB\u4EFD\u3001\u5DE5\u5177\u8BF4\u660E\u4E0E\u5DE5\u4F5C\u533A\u6307\u4EE4\uFF0C\u53EA\u4FDD\u7559\u89D2\u8272\u5361 / \u4E16\u754C\u4E66 / \u5199\u4F5C\u9884\u8BBE\uFF0C\u907F\u514D\u6A21\u578B\u4EE5\u201C\u7F16\u7801\u52A9\u624B\u201D\u53E3\u543B\u62D2\u7B54\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u5C4F\u853D\u7F16\u7A0B\u8EAB\u4EFD\u4E0E\u5DE5\u4F5C\u533A\u6307\u4EE4", checked: cfgDraft.tavernPromptIsolation, onChange: (tavernPromptIsolation) => onPatchCfg({ tavernPromptIsolation }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u5E94\u7528\u9884\u8BBE\u5BFC\u5165\u7684\u91C7\u6837\u53C2\u6570" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u4F7F\u7528 ST \u9884\u8BBE\u91CC\u7684 temperature / \u6700\u5927\u8F93\u51FA / \u505C\u6B62\u4E32\uFF08DSH \u4E0D\u63D0\u4F9B top_p\u3001top_k \u8986\u76D6\uFF09\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u5E94\u7528\u9884\u8BBE\u91C7\u6837\u53C2\u6570", checked: cfgDraft.presetSamplingEnabled, onChange: (presetSamplingEnabled) => onPatchCfg({ presetSamplingEnabled }) })] })] }), jsxRuntime.jsxs(CollapsibleCard, { title: "\u5B9E\u9A8C\uFF1A\u8BF7\u6C42\u671F\u6539\u5199\uFF08\u7B49\u4EF7 ST \u7684 SPreset / promptOnly\uFF09", badge: jsxRuntime.jsx(Badge, { tone: cfgDraft.experimentalRequestRewrite ? 'warn' : 'neutral', children: cfgDraft.experimentalRequestRewrite ? '已启用' : '默认关闭' }), children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u542F\u7528\u8BF7\u6C42\u671F\u5386\u53F2\u6E05\u6D17" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u53D1\u5305\u524D\u91CD\u5199 messages\uFF1A\u5265\u79BB\u5386\u53F2\u91CC\u7684 think \u9690\u85CF\u601D\u8003\u3001\u6309 placement/depth \u5957\u7528\u9884\u8BBE promptOnly \u6B63\u5219\u3002 \u6CE8\u610F\uFF1A\u5F00\u542F\u540E\u53D1\u51FA\u7684\u8BF7\u6C42\u4E0D\u518D\u7B49\u4E8E\u4F1A\u8BDD\u65E5\u5FD7\uFF08DSH \u7684\u300C\u53EF\u91CD\u5EFA\u300D\u4FDD\u8BC1\u5931\u6548\uFF09\uFF0C\u51FA\u95EE\u9898\u8BF7\u5173\u6389\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u542F\u7528\u8BF7\u6C42\u671F\u5386\u53F2\u6E05\u6D17", checked: cfgDraft.experimentalRequestRewrite, onChange: (experimentalRequestRewrite) => onPatchCfg({ experimentalRequestRewrite }) })] }), cfgDraft.experimentalRequestRewrite && (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u81EA\u52A8\u517C\u5BB9 SPreset\uFF08\u5C0F\u732B\u4E4B\u795E\u5DE5\u5177\u6D41 / ChatSquash + Clewd \u6B63\u5219\uFF09" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u81EA\u52A8\u8BC6\u522B\u5C0F\u732B\u4E4B\u795E\u7B49\u5DE5\u5177\u6D41\u9884\u8BBE\uFF08context + soliumbra_reply\uFF09\uFF0C\u4EE5\u53CA Kemini Aether \u7B49 ChatSquash \u9884\u8BBE\uFF08\u81EA\u52A8\u62FC\u63A5\u5386\u53F2\u3001\u6309\u5206\u9694\u7B26\u5207\u5206\u5E76\u6267\u884C Clewd regex\uFF09\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u81EA\u52A8\u517C\u5BB9 SPreset", checked: cfgDraft.spresetAutoCompat, onChange: (spresetAutoCompat) => onPatchCfg({ spresetAutoCompat }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u4FDD\u7559\u672B\u5C3E assistant \u9884\u586B\uFF08\u5361\u601D\u7EF4\u94FE\uFF09" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u90E8\u5206\u9884\u8BBE\u672B\u5C3E\u5E26 role:assistant \u9884\u586B\uFF08\u5982 <think>\uFF09\u3002\u4EC5 Claude \u6216\u652F\u6301 prefill \u7684\u53CD\u4EE3\u5EFA\u8BAE\u5F00\u542F\uFF1B\u9ED8\u8BA4\u5173\u95ED\u4EE5\u9632 OpenAI / Gemini / DeepSeek \u62A5 400 \u6216\u7A7A\u56DE\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u4FDD\u7559\u672B\u5C3E assistant \u9884\u586B", checked: cfgDraft.requestRewriteAllowPrefill, onChange: (requestRewriteAllowPrefill) => onPatchCfg({ requestRewriteAllowPrefill }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u6309 ST \u5386\u53F2\u69FD\u4F4D\u62C6\u5206\u524D\u540E\u6587\u4E0E\u6DF1\u5EA6\u6CE8\u5165" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u628A @slot:chatHistory \u4E4B\u540E\u7684\u7EED\u5199\u89C4\u5219\uFF08jailbreak / \u6587\u98CE / \u683C\u5F0F / \u4F5C\u8005\u6CE8\u91CA\uFF09\u653E\u56DE\u6700\u65B0\u6D88\u606F\u672B\u5C3E\uFF0C\u4E0D\u518D\u5168\u538B\u5728\u9876\u90E8\u7CFB\u7EDF\u63D0\u793A\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u6309 ST \u5386\u53F2\u69FD\u4F4D\u62C6\u5206\u524D\u540E\u6587", checked: cfgDraft.requestRewriteSplitHistory, onChange: (requestRewriteSplitHistory) => onPatchCfg({ requestRewriteSplitHistory }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u81EA\u52A8\u538B\u4F4E\u6A21\u578B\u539F\u751F\u601D\u8003\u5F3A\u5EA6" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u53D1\u5305\u65F6\u5C06\u6A21\u578B\u539F\u751F reasoningEffort \u538B\u81F3 off \u6216\u6700\u4F4E\u652F\u6301\u6863\u4F4D\uFF08\u907F\u514D Gemini \u7B49\u6A21\u578B\u5728\u539F\u751F\u601D\u8003\u9636\u6BB5\u63D0\u524D\u62D2\u7B54\uFF0C\u4EA4\u7531\u9884\u8BBE\u81EA\u8EAB think_nya \u601D\u8003\uFF09\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u81EA\u52A8\u538B\u4F4E\u6A21\u578B\u539F\u751F\u601D\u8003\u5F3A\u5EA6", checked: cfgDraft.requestRewriteSuppressReasoning, onChange: (requestRewriteSuppressReasoning) => onPatchCfg({ requestRewriteSuppressReasoning }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u5265\u79BB\u9690\u85CF\u601D\u8003\u5757" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u79FB\u9664\u5386\u53F2\u4E2D\u7684 think_nya / think / thinking / analysis \u7B49\u6807\u7B7E\uFF0C\u601D\u8003\u5185\u5BB9\u4E0D\u518D\u56DE\u4F20\u7ED9\u6A21\u578B\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u5265\u79BB\u9690\u85CF\u601D\u8003\u5757", checked: cfgDraft.requestRewriteStripCot, onChange: (requestRewriteStripCot) => onPatchCfg({ requestRewriteStripCot }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u5E94\u7528\u9884\u8BBE promptOnly \u6B63\u5219" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u6309 ST \u7684 placement / minDepth / maxDepth \u89C4\u5219\uFF08\u4EC5\u8BA1\u804A\u5929\u697C\u5C42\u6DF1\u5EA6\uFF09\u6E05\u6D17\u53D1\u7ED9\u6A21\u578B\u7684\u5386\u53F2\uFF0C\u4E0D\u6539\u52A8\u804A\u5929\u8BB0\u5F55\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u5E94\u7528\u9884\u8BBE promptOnly \u6B63\u5219", checked: cfgDraft.requestRewritePromptOnly, onChange: (requestRewritePromptOnly) => onPatchCfg({ requestRewritePromptOnly }) })] }), jsxRuntime.jsx(Field, { label: "\u81EA\u5B9A\u4E49\u4F2A\u56DE\u590D\u5DE5\u5177\u540D\uFF08\u7559\u7A7A = \u81EA\u52A8/\u5173\u95ED\uFF09", hint: "SPreset \u9884\u8BBE\u5F00\u542F\u81EA\u52A8\u517C\u5BB9\u65F6\u4F1A\u81EA\u52A8\u4F7F\u7528 soliumbra_reply\uFF1B\u975E SPreset \u9884\u8BBE\u53EF\u5728\u6B64\u624B\u52A8\u6307\u5B9A\u5DE5\u5177\u540D\u3002\u6A21\u578B\u4E0D\u8C03\u7528\u65F6\u6B63\u6587\u7167\u5E38\u8F93\u51FA\u3002", children: jsxRuntime.jsx("input", { className: "tv3-input", style: { maxWidth: 260 }, placeholder: "\u7559\u7A7A\u6216\u586B soliumbra_reply", value: cfgDraft.pseudoReplyTool, onChange: (e) => onPatchCfg({ pseudoReplyTool: e.target.value }) }) })] }))] }), jsxRuntime.jsxs(CollapsibleCard, { title: "\u81EA\u5B9A\u4E49\u63D0\u793A\u6BB5", badge: jsxRuntime.jsx(Badge, { tone: cfgDraft.nsfwEnabled ? 'warn' : 'neutral', children: cfgDraft.nsfwEnabled ? '已启用' : '默认关闭' }), children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u542F\u7528\u81EA\u5B9A\u4E49\u63D0\u793A\u69FD\u4F4D" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u9ED8\u8BA4\u5173\u95ED\u4E14\u6B63\u6587\u4E3A\u7A7A\uFF1B\u4EC5\u5728\u60A8\u624B\u52A8\u52FE\u9009\u5E76\u586B\u5199\u6B63\u6587\u540E\uFF0C\u624D\u4F1A\u5728\u7CFB\u7EDF\u63D0\u793A\u8BCD\u672B\u5C3E\u7684\u72EC\u7ACB\u6BB5\u843D\u6CE8\u5165\u60A8\u586B\u5199\u7684\u6587\u672C\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u542F\u7528\u81EA\u5B9A\u4E49\u63D0\u793A\u69FD\u4F4D", checked: cfgDraft.nsfwEnabled, onChange: (nsfwEnabled) => onPatchCfg({ nsfwEnabled }) })] }), cfgDraft.nsfwEnabled && (jsxRuntime.jsx(Field, { label: "\u81EA\u5B9A\u4E49\u63D0\u793A\u6B63\u6587", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 6, placeholder: "\u6B64\u5904\u7531\u7528\u6237\u81EA\u884C\u586B\u5199\u2026", value: cfgDraft.nsfwPrompt, onChange: (e) => onPatchCfg({ nsfwPrompt: e.target.value }) }) }))] }), jsxRuntime.jsx(DirtyBar, { dirty: cfgDirty, saving: cfgSaving, label: "\u5168\u5C40\u5199\u4F5C\u4E0E\u884C\u4E3A\u914D\u7F6E\u6709\u672A\u4FDD\u5B58\u7684\u66F4\u6539", onSave: onSaveCfg, onReset: onResetCfg })] }));
}

function formatChars(n) {
    if (n >= 1000)
        return `${(n / 1000).toFixed(1)}k 字`;
    return `${n} 字`;
}
function PromptContentReader({ content }) {
    const lines = react.useMemo(() => String(content || '').replace(/\r\n/g, '\n').split('\n'), [content]);
    if (!content.trim()) {
        return (jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { padding: '12px 0' }, children: "\uFF08\u6B64\u6A21\u5757\u6B63\u6587\u4E3A\u7A7A\uFF0C\u53EF\u5207\u6362\u5230\u300C\u7F16\u8F91\u6B63\u6587\u300D\u586B\u5199\u63D0\u793A\u8BCD\u8981\u6C42\uFF09" }));
    }
    const renderInline = (line) => {
        const tokenRe = /(\{\{[^}]+\}\}|\{\[[^\]]+\]\}|<\/?[a-zA-Z_][\w:-]*(?:\s[^<>]{0,80})?\/?>)/g;
        const nodes = [];
        let lastIdx = 0;
        let m;
        let key = 0;
        while ((m = tokenRe.exec(line)) !== null) {
            if (m.index > lastIdx) {
                nodes.push(line.slice(lastIdx, m.index));
            }
            const tok = m[0];
            const isMacro = tok.startsWith('{{') || tok.startsWith('{[');
            nodes.push(jsxRuntime.jsx("span", { className: isMacro ? 'tv3-mod-token-macro' : 'tv3-mod-token-tag', children: tok }, key++));
            lastIdx = m.index + tok.length;
        }
        if (lastIdx < line.length) {
            nodes.push(line.slice(lastIdx));
        }
        return nodes;
    };
    return (jsxRuntime.jsx("div", { className: "tv3-mod-reader-inner", children: lines.map((line, idx) => {
            const trimmed = line.trim();
            if (!trimmed) {
                return jsxRuntime.jsx("div", { className: "tv3-mod-line-empty" }, idx);
            }
            const isHeading = /^#{1,4}\s+\S/.test(trimmed) || /^【[^】]{1,36}】$/.test(trimmed);
            return (jsxRuntime.jsx("p", { className: `tv3-mod-line ${isHeading ? 'tv3-mod-line-heading' : ''}`, children: renderInline(line) }, idx));
        }) }));
}

function PresetDetailWorkbench({ draft, isDefault, dirty, saving, activeModId, viewMode, onSetActiveModId, onSetViewMode, onBack, onSetDefault, onDeletePreset, onPatchDraft, onUpdateModule, onMoveModule, onAddModule, onDeleteModule, onImportPresetRegex, onTogglePresetRegex, onCopyContent, onSave, onReset, }) {
    const [modSearch, setModSearch] = react.useState('');
    const [modFilter, setModFilter] = react.useState('all');
    const [metaExpanded, setMetaExpanded] = react.useState(false);
    const [fullscreenOpen, setFullscreenOpen] = react.useState(false);
    const enabledMods = draft.modules.filter((m) => m.enabled);
    const enabledChars = enabledMods.reduce((sum, m) => sum + m.content.length, 0);
    const enabledTokens = enabledMods.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    const q = modSearch.trim().toLowerCase();
    const visibleModules = draft.modules.filter((m) => {
        if (modFilter === 'enabled' && !m.enabled)
            return false;
        if (modFilter === 'disabled' && m.enabled)
            return false;
        if (!q)
            return true;
        return m.name.toLowerCase().includes(q) || m.content.toLowerCase().includes(q);
    });
    const activeMod = activeModId
        ? draft.modules.find((m) => m.id === activeModId) ?? null
        : null;
    const activeOrderIdx = activeMod ? draft.modules.findIndex((m) => m.id === activeMod.id) : -1;
    const activeVisIdx = activeMod ? visibleModules.findIndex((m) => m.id === activeMod.id) : -1;
    const activeTokens = activeMod ? estimateTokens(activeMod.content) : 0;
    const goSiblingMod = (step) => {
        if (visibleModules.length <= 1 || activeVisIdx < 0)
            return;
        const next = visibleModules[(activeVisIdx + step + visibleModules.length) % visibleModules.length];
        if (next)
            onSetActiveModId(next.id);
    };
    return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: onBack, children: [jsxRuntime.jsx(IconChevron, { size: 14, dir: "left" }), jsxRuntime.jsx("span", { children: "\u8FD4\u56DE\u5217\u8868" })] }), jsxRuntime.jsx("strong", { style: { fontSize: 15 }, children: draft.name || '未命名写作预设' }), isDefault && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u9ED8\u8BA4\u5199\u4F5C\u9884\u8BBE" }), jsxRuntime.jsxs(Badge, { tone: "neutral", children: ["\u542F\u7528 ", enabledMods.length, " / ", draft.modules.length, " \u6761 \u00B7 ", formatChars(enabledChars), " \u00B7 \u7EA6", ' ', enabledTokens, " tokens"] }), (draft.regexScripts?.length ?? 0) > 0 && (jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u6B63\u5219 ", draft.regexScripts.length, " \u6761"] }))] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => setMetaExpanded((v) => !v), children: [jsxRuntime.jsx("span", { children: metaExpanded ? '收起预设简介' : '编辑名称与说明' }), jsxRuntime.jsx(IconChevron, { size: 13, dir: metaExpanded ? 'down' : 'right' })] }), !isDefault && (jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: onSetDefault, children: [jsxRuntime.jsx(IconCheck, { size: 14 }), jsxRuntime.jsx("span", { children: "\u8BBE\u4E3A\u9ED8\u8BA4" })] })), jsxRuntime.jsxs(Button, { variant: "danger", size: "sm", onClick: onDeletePreset, children: [jsxRuntime.jsx(IconTrash, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5220\u9664" })] })] })] }), metaExpanded ? (jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsx(Field, { label: "\u5199\u4F5C\u9884\u8BBE\u540D\u79F0", children: jsxRuntime.jsx("input", { className: "tv3-input", value: draft.name, onChange: (e) => onPatchDraft({ name: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u9884\u8BBE\u8BF4\u660E / \u4F5C\u8005\u5907\u6CE8", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 3, placeholder: "\u8BB0\u5F55\u8FD9\u5957\u5199\u4F5C\u9884\u8BBE\u7684\u6587\u98CE\u7279\u70B9\u3001\u9002\u7528\u9898\u6750\u6216\u4F7F\u7528\u6CE8\u610F\u4E8B\u9879\u2026", value: draft.description ?? '', onChange: (e) => onPatchDraft({ description: e.target.value }) }) })] })) : (draft.description?.trim() && (jsxRuntime.jsx("div", { className: "tv3-banner", style: { padding: '8px 12px' }, children: jsxRuntime.jsx("span", { style: { whiteSpace: 'pre-wrap' }, children: draft.description }) }))), jsxRuntime.jsxs("div", { className: "tv3-toolbar", style: { gap: 8, flexWrap: 'wrap' }, children: [jsxRuntime.jsx("div", { className: "tv3-search-wrap", style: { flex: '1 1 200px' }, children: jsxRuntime.jsx("input", { className: "tv3-input", placeholder: `搜索 ${draft.modules.length} 条模块名或正文…`, value: modSearch, onChange: (e) => setModSearch(e.target.value) }) }), jsxRuntime.jsx(PillTabs, { size: "sm", value: modFilter, onChange: setModFilter, items: [
                            { id: 'all', label: '全部', count: draft.modules.length },
                            { id: 'enabled', label: '启用', count: enabledMods.length },
                            { id: 'disabled', label: '停用', count: draft.modules.length - enabledMods.length },
                        ] }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: onAddModule, children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u589E\u6A21\u5757" })] })] }), jsxRuntime.jsx("div", { className: "tv3-list", children: draft.modules.length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconSparkles, { size: 26 }), title: "\u6682\u65E0\u63D0\u793A\u8BCD\u6A21\u5757", description: "\u70B9\u51FB\u4E0A\u65B9\u300C\u65B0\u589E\u6A21\u5757\u300D\u65B0\u5EFA\u6A21\u5757\uFF0C\u6216\u5BFC\u5165 SillyTavern Chat Completion \u9884\u8BBE\u3002", action: jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: onAddModule, children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u589E\u6A21\u5757" })] }) })) : visibleModules.length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconSparkles, { size: 26 }), title: "\u672A\u627E\u5230\u5339\u914D\u7684\u63D0\u793A\u8BCD\u6A21\u5757", description: "\u5C1D\u8BD5\u6E05\u7A7A\u641C\u7D22\u5173\u952E\u8BCD\u6216\u5207\u6362\u7B5B\u9009\u72B6\u6001\u3002" })) : (visibleModules.map((mod) => {
                    const orderIdx = draft.modules.findIndex((m) => m.id === mod.id);
                    const expanded = activeModId === mod.id;
                    const excerpt = mod.content.replace(/\s+/g, ' ').trim();
                    const modTokens = estimateTokens(mod.content);
                    return (jsxRuntime.jsxs("div", { className: "tv3-collapsible", style: !mod.enabled && !expanded ? { opacity: 0.68 } : undefined, children: [jsxRuntime.jsxs("div", { className: "tv3-list-row tv3-list-row-click", style: { border: 'none', borderRadius: 0 }, onClick: () => onSetActiveModId(expanded ? null : mod.id), children: [jsxRuntime.jsxs("div", { className: "tv3-list-main", children: [jsxRuntime.jsxs("div", { className: "tv3-list-title", children: [jsxRuntime.jsx(IconChevron, { size: 14, dir: expanded ? 'down' : 'right' }), jsxRuntime.jsxs(Badge, { tone: "neutral", children: ["#", String(orderIdx + 1).padStart(2, '0')] }), jsxRuntime.jsx("span", { children: mod.name || '未命名模块' }), jsxRuntime.jsx(Badge, { tone: mod.role === 'system' ? 'neutral' : 'brand', children: mod.role }), jsxRuntime.jsx(Badge, { tone: "neutral", children: formatChars(mod.content.length) })] }), jsxRuntime.jsx("div", { className: "tv3-list-sub", children: excerpt ? excerpt.slice(0, 80) : '（空模块）' })] }), jsxRuntime.jsxs("div", { className: "tv3-row", onClick: (e) => e.stopPropagation(), children: [jsxRuntime.jsx(Toggle, { checked: mod.enabled, label: `启用模块 ${mod.name}`, onChange: (enabled) => onUpdateModule(mod.id, { enabled }) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u5220\u9664\u6A21\u5757", onClick: () => onDeleteModule(mod), children: jsxRuntime.jsx(IconTrash, { size: 14 }) })] })] }), expanded && (jsxRuntime.jsxs("div", { className: "tv3-collapsible-body", children: [jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u6A21\u5757\u540D\u79F0", children: jsxRuntime.jsx("input", { className: "tv3-input", placeholder: "\u6A21\u5757\u540D\u79F0", value: mod.name, onChange: (e) => onUpdateModule(mod.id, { name: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u89D2\u8272\u4E0E\u987A\u5E8F", children: jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsxs("select", { className: "tv3-select", "aria-label": "\u63D0\u793A\u8BCD\u89D2\u8272", style: { flex: '1 1 110px', minWidth: 100 }, value: mod.role, onChange: (e) => onUpdateModule(mod.id, {
                                                                role: e.target.value,
                                                            }), children: [jsxRuntime.jsx("option", { value: "system", children: "system" }), jsxRuntime.jsx("option", { value: "user", children: "user" }), jsxRuntime.jsx("option", { value: "assistant", children: "assistant" })] }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", iconOnly: true, disabled: orderIdx <= 0, title: "\u4E0A\u79FB\u6CE8\u5165\u987A\u5E8F", "aria-label": "\u4E0A\u79FB\u6A21\u5757", onClick: () => onMoveModule(mod.id, -1), children: jsxRuntime.jsx(IconChevron, { size: 14, dir: "up" }) }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", iconOnly: true, disabled: orderIdx < 0 || orderIdx >= draft.modules.length - 1, title: "\u4E0B\u79FB\u6CE8\u5165\u987A\u5E8F", "aria-label": "\u4E0B\u79FB\u6A21\u5757", onClick: () => onMoveModule(mod.id, 1), children: jsxRuntime.jsx(IconChevron, { size: 14, dir: "down" }) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => onCopyContent(mod.content), children: "\u590D\u5236" }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => setFullscreenOpen(true), children: [jsxRuntime.jsx(IconExternal, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5927\u5C4F" })] })] }) })] }), jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { gap: 8, flexWrap: 'wrap' }, children: [jsxRuntime.jsx(PillTabs, { size: "sm", value: viewMode, onChange: onSetViewMode, items: [
                                                    { id: 'read', label: '舒适阅读' },
                                                    { id: 'edit', label: '编辑正文' },
                                                ] }), jsxRuntime.jsxs("span", { className: "tv3-field-hint", children: ["\u7B2C ", orderIdx + 1, " / ", draft.modules.length, " \u9879 \u00B7 ", mod.content.length, " \u5B57\uFF08\u7EA6 ", modTokens, " tokens\uFF09"] })] }), viewMode === 'read' ? (jsxRuntime.jsx("div", { className: "tv3-mod-inline-reader", onDoubleClick: () => onSetViewMode('edit'), children: jsxRuntime.jsx(PromptContentReader, { content: mod.content }) })) : (jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 10, placeholder: "\u8F93\u5165\u6B64\u63D0\u793A\u8BCD\u6A21\u5757\u7684\u5199\u4F5C\u8981\u6C42\u3001\u683C\u5F0F\u89C4\u8303\u6216\u6587\u98CE\u5F15\u5BFC\u2026", value: mod.content, onChange: (e) => onUpdateModule(mod.id, { content: e.target.value }) }))] }))] }, mod.id));
                })) }), jsxRuntime.jsxs(CollapsibleCard, { title: `预设内置前端正则（${draft.regexScripts?.length ?? 0} 条）`, badge: (draft.regexScripts?.length ?? 0) > 0 ? (jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u542F\u7528 ", (draft.regexScripts ?? []).filter((r) => !r.disabled).length, " / ", draft.regexScripts.length] })) : (jsxRuntime.jsx(Badge, { children: "\u672A\u914D\u7F6E" })), children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { gap: 8, flexWrap: 'wrap' }, children: [jsxRuntime.jsx("span", { className: "tv3-field-hint", children: "\u7528\u4E8E\u524D\u7AEF\u7F8E\u5316\u601D\u7EF4\u94FE\u3001\u884C\u52A8\u9009\u9879\u3001\u6298\u53E0\u6458\u8981\u7B49\uFF08\u6309 ST \u5168\u5C40 \u2192 \u9884\u8BBE \u2192 \u89D2\u8272\u5361\u987A\u5E8F\u6267\u884C\uFF09\u3002" }), jsxRuntime.jsx(DropZone, { compact: true, accept: ".json,application/json", label: "\u4ECE ST \u9884\u8BBE JSON \u5BFC\u5165/\u540C\u6B65\u6B63\u5219", onFile: onImportPresetRegex })] }), (draft.regexScripts?.length ?? 0) === 0 ? (jsxRuntime.jsxs("div", { className: "tv3-field-hint", children: ["\u5F53\u524D\u5199\u4F5C\u9884\u8BBE\u6682\u672A\u9644\u5E26\u5185\u7F6E\u6B63\u5219\u3002\u82E5\u539F\u59CB ST \u9884\u8BBE\u5305\u542B ", jsxRuntime.jsx("code", { children: "extensions.regex_scripts" }), "\uFF0C\u53EF\u70B9\u51FB\u53F3\u4FA7\u91CD\u65B0\u5BFC\u5165\u6B63\u5219\uFF08\u4E0D\u4F1A\u8986\u76D6\u5DF2\u7F16\u8F91\u6A21\u5757\uFF09\u3002"] })) : (jsxRuntime.jsx("div", { className: "tv3-list", children: (draft.regexScripts ?? []).map((rule) => (jsxRuntime.jsxs("div", { className: "tv3-list-row", style: { padding: '8px 10px' }, children: [jsxRuntime.jsxs("div", { className: "tv3-list-main", children: [jsxRuntime.jsxs("div", { className: "tv3-list-title", style: { gap: 6 }, children: [jsxRuntime.jsx("span", { children: rule.name }), rule.markdownOnly && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u663E\u793A" }), rule.promptOnly && jsxRuntime.jsx(Badge, { tone: "warn", children: "\u63D0\u793A\u8BCD" }), (typeof rule.minDepth === 'number' || typeof rule.maxDepth === 'number') && (jsxRuntime.jsxs(Badge, { children: ["\u6DF1\u5EA6 ", rule.minDepth ?? 0, "..", rule.maxDepth ?? '∞'] }))] }), jsxRuntime.jsx("div", { className: "tv3-list-sub tv3-mono", style: { fontSize: 11 }, children: rule.findRegex.slice(0, 120) })] }), jsxRuntime.jsx(Toggle, { checked: !rule.disabled, label: `启用预设正则 ${rule.name}`, onChange: (enabled) => onTogglePresetRegex(rule.id, enabled) })] }, rule.id))) }))] }), activeMod && (jsxRuntime.jsx(Modal, { open: fullscreenOpen, size: "xl", title: activeMod.name || '未命名模块', subtitle: `写作预设「${draft.name}」 · 第 ${activeOrderIdx + 1} / ${draft.modules.length} 项 · ${activeMod.role} · ${activeMod.content.length} 字（约 ${activeTokens} tokens）`, badge: jsxRuntime.jsx(Badge, { tone: activeMod.enabled ? 'success' : 'neutral', children: activeMod.enabled ? '已启用' : '已停用' }), onClose: () => setFullscreenOpen(false), footer: jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", disabled: visibleModules.length <= 1, onClick: () => goSiblingMod(-1), children: [jsxRuntime.jsx(IconChevron, { size: 13, dir: "left" }), jsxRuntime.jsx("span", { children: "\u4E0A\u4E00\u6A21\u5757" })] }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", disabled: visibleModules.length <= 1, onClick: () => goSiblingMod(1), children: [jsxRuntime.jsx("span", { children: "\u4E0B\u4E00\u6A21\u5757" }), jsxRuntime.jsx(IconChevron, { size: 13, dir: "right" })] })] }), jsxRuntime.jsx("div", { style: { flex: 1 } }), jsxRuntime.jsx(PillTabs, { size: "sm", value: viewMode, onChange: onSetViewMode, items: [
                                { id: 'read', label: '舒适阅读' },
                                { id: 'edit', label: '编辑正文' },
                            ] }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => onCopyContent(activeMod.content), children: "\u590D\u5236\u6B63\u6587" }), jsxRuntime.jsx(Button, { variant: "primary", size: "sm", onClick: () => setFullscreenOpen(false), children: "\u5B8C\u6210" })] }), children: viewMode === 'read' ? (jsxRuntime.jsx("div", { className: "tv3-mod-reader tv3-scroll", style: { padding: '12px 18px' }, onDoubleClick: () => onSetViewMode('edit'), children: jsxRuntime.jsx(PromptContentReader, { content: activeMod.content }) })) : (jsxRuntime.jsx("textarea", { className: "tv3-mod-editor tv3-scroll", style: { minHeight: '100%' }, value: activeMod.content, onChange: (e) => onUpdateModule(activeMod.id, { content: e.target.value }) })) })), jsxRuntime.jsx(DirtyBar, { dirty: dirty, saving: saving, onSave: onSave, onReset: onReset })] }));
}

function PromptsTab() {
    const { bootstrap } = useBootstrap();
    const presets = bootstrap?.presets ?? [];
    const config = bootstrap?.config ?? null;
    const [selectedId, setSelectedId] = react.useState(null);
    const [draft, setDraft] = react.useState(null);
    const [dirty, setDirty] = react.useState(false);
    const [saving, setSaving] = react.useState(false);
    const [importing, setImporting] = react.useState(false);
    const [activeModId, setActiveModId] = react.useState(null);
    const [viewMode, setViewMode] = react.useState('read');
    // Global writing config state
    const [cfgDraft, setCfgDraft] = react.useState(null);
    const [cfgDirty, setCfgDirty] = react.useState(false);
    const [cfgSaving, setCfgSaving] = react.useState(false);
    const selectedPreset = react.useMemo(() => (selectedId ? presets.find((p) => p.id === selectedId) ?? null : null), [presets, selectedId]);
    react.useEffect(() => {
        if (selectedPreset) {
            setDraft(JSON.parse(JSON.stringify(selectedPreset)));
            setDirty(false);
            setActiveModId(null);
            setViewMode('read');
        }
        else {
            setDraft(null);
            setDirty(false);
            setActiveModId(null);
        }
    }, [selectedPreset]);
    react.useEffect(() => {
        if (config && !cfgDirty) {
            setCfgDraft(JSON.parse(JSON.stringify(config)));
        }
    }, [config, cfgDirty]);
    const patchDraft = (patch) => {
        setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
        setDirty(true);
    };
    const updateModule = (modId, patch) => {
        setDraft((prev) => {
            if (!prev)
                return prev;
            return {
                ...prev,
                modules: prev.modules.map((m) => (m.id === modId ? { ...m, ...patch } : m)),
            };
        });
        setDirty(true);
    };
    const moveModule = (modId, delta) => {
        setDraft((prev) => {
            if (!prev)
                return prev;
            const idx = prev.modules.findIndex((m) => m.id === modId);
            const nextIdx = idx + delta;
            if (idx < 0 || nextIdx < 0 || nextIdx >= prev.modules.length)
                return prev;
            const list = [...prev.modules];
            const [moved] = list.splice(idx, 1);
            list.splice(nextIdx, 0, moved);
            return {
                ...prev,
                modules: list.map((m, i) => ({ ...m, order: i })),
            };
        });
        setDirty(true);
    };
    const patchCfg = (patch) => {
        setCfgDraft((prev) => (prev ? { ...prev, ...patch } : prev));
        setCfgDirty(true);
    };
    const handleImportPreset = async (payload) => {
        if (!payload.jsonText || !payload.jsonText.trim()) {
            tavernStore.toast('请选择 SillyTavern Chat Completion 预设 JSON 文件', 'err');
            return;
        }
        setImporting(true);
        try {
            const created = await api.importPreset(payload.jsonText, payload.fileName.replace(/\.json$/i, ''));
            tavernStore.upsertPreset(created);
            setSelectedId(created.id);
            const rxCount = created.regexScripts?.length ?? 0;
            if (created.modules.length === 0 && rxCount === 0) {
                tavernStore.toast(`已导入「${created.name}」，但未识别到提示词模块（请确认文件为 ST 预设而非角色卡/世界书）`, 'info');
            }
            else {
                tavernStore.toast(`已导入写作预设「${created.name}」（${created.modules.length} 条模块${rxCount > 0 ? `，${rxCount} 条正则` : ''}）`, 'ok');
            }
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '导入写作预设失败', 'err');
        }
        finally {
            setImporting(false);
        }
    };
    const handleImportPresetRegex = (payload) => {
        if (!draft || !payload.jsonText) {
            tavernStore.toast('请选择 SillyTavern Chat Completion 预设 JSON 文件', 'err');
            return;
        }
        try {
            const parsed = JSON.parse(payload.jsonText);
            const converted = convertStPreset(parsed, draft.name);
            const rules = converted.regexScripts ?? [];
            if (rules.length === 0) {
                tavernStore.toast('该 ST 预设文件中未包含 extensions.regex_scripts', 'info');
                return;
            }
            patchDraft({ regexScripts: rules });
            tavernStore.toast(`已加载 ${rules.length} 条预设正则（点击底部保存生效）`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '解析预设正则失败', 'err');
        }
    };
    const togglePresetRegex = (ruleId, enabled) => {
        if (!draft)
            return;
        const next = (draft.regexScripts ?? []).map((r) => r.id === ruleId ? { ...r, disabled: !enabled } : r);
        patchDraft({ regexScripts: next });
    };
    const handleCreatePreset = async () => {
        try {
            const created = await api.createPreset({
                name: '新写作预设',
                description: '',
                modules: [
                    {
                        id: `mod-${Date.now().toString(36)}`,
                        name: '叙事基调',
                        role: 'system',
                        enabled: true,
                        order: 0,
                        content: '请用细腻自然的文学笔法推进剧情，注重环境氛围、肢体细节与人物潜台词。',
                    },
                ],
            });
            await tavernStore.refreshAll();
            setSelectedId(created.id);
            tavernStore.toast('已创建写作预设', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '创建失败', 'err');
        }
    };
    const handleSavePreset = async () => {
        if (!draft)
            return;
        setSaving(true);
        try {
            await api.updatePreset(draft.id, draft);
            await tavernStore.refreshAll();
            setDirty(false);
            tavernStore.toast(`已保存写作预设「${draft.name}」`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err');
        }
        finally {
            setSaving(false);
        }
    };
    const handleDeletePreset = async (preset) => {
        if (!window.confirm(`确定删除写作预设「${preset.name}」？`))
            return;
        try {
            await api.deletePreset(preset.id);
            setSelectedId(null);
            await tavernStore.refreshAll();
            tavernStore.toast(`已删除写作预设「${preset.name}」`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
        }
    };
    const handleSetDefault = async (presetId) => {
        try {
            await api.updateConfig({ defaultWritingPresetId: presetId });
            await tavernStore.refreshAll();
            tavernStore.toast('已设为新会话默认写作预设', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '设置默认失败', 'err');
        }
    };
    const handleAddModule = () => {
        if (!draft)
            return;
        const next = {
            id: `mod-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            name: `新模块 ${draft.modules.length + 1}`,
            role: 'system',
            enabled: true,
            order: draft.modules.length,
            content: '',
        };
        patchDraft({ modules: [...draft.modules, next] });
        setActiveModId(next.id);
        setViewMode('edit');
    };
    const handleDeleteModule = (mod) => {
        if (!draft)
            return;
        if (!window.confirm(`确定删除提示词模块「${mod.name || '未命名模块'}」？`))
            return;
        const idx = draft.modules.findIndex((m) => m.id === mod.id);
        const nextList = draft.modules.filter((m) => m.id !== mod.id);
        patchDraft({ modules: nextList });
        if (activeModId === mod.id) {
            const fallback = nextList[Math.min(idx, nextList.length - 1)] ?? null;
            setActiveModId(fallback?.id ?? null);
        }
    };
    const handleCopyContent = async (text) => {
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                tavernStore.toast('已复制模块正文到剪贴板', 'ok');
            }
        }
        catch {
            tavernStore.toast('复制失败，请手动选中复制', 'err');
        }
    };
    const handleSaveCfg = async () => {
        if (!cfgDraft)
            return;
        setCfgSaving(true);
        try {
            await api.updateConfig({
                extraPrompt: cfgDraft.extraPrompt,
                antiClicheEnabled: cfgDraft.antiClicheEnabled,
                bannedWords: cfgDraft.bannedWords,
                restrictCodingTools: cfgDraft.restrictCodingTools,
                allowWebSearchHint: cfgDraft.allowWebSearchHint,
                injectVariablesToPrompt: cfgDraft.injectVariablesToPrompt,
                worldbookScanDepth: cfgDraft.worldbookScanDepth,
                worldbookScanUserOnly: cfgDraft.worldbookScanUserOnly,
                worldbookScanAssistantChars: cfgDraft.worldbookScanAssistantChars,
                worldbookMaxEntries: cfgDraft.worldbookMaxEntries,
                presetSamplingEnabled: cfgDraft.presetSamplingEnabled,
                tavernPromptIsolation: cfgDraft.tavernPromptIsolation,
                experimentalRequestRewrite: cfgDraft.experimentalRequestRewrite,
                requestRewriteStripCot: cfgDraft.requestRewriteStripCot,
                requestRewritePromptOnly: cfgDraft.requestRewritePromptOnly,
                requestRewriteSplitHistory: cfgDraft.requestRewriteSplitHistory,
                requestRewriteSuppressReasoning: cfgDraft.requestRewriteSuppressReasoning,
                spresetAutoCompat: cfgDraft.spresetAutoCompat,
                requestRewriteAllowPrefill: cfgDraft.requestRewriteAllowPrefill,
                pseudoReplyTool: cfgDraft.pseudoReplyTool,
                nsfwEnabled: cfgDraft.nsfwEnabled,
                nsfwPrompt: cfgDraft.nsfwPrompt,
            });
            await tavernStore.refreshAll();
            setCfgDirty(false);
            tavernStore.toast('全局写作与行为配置已保存', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存配置失败', 'err');
        }
        finally {
            setCfgSaving(false);
        }
    };
    if (selectedPreset && draft) {
        return (jsxRuntime.jsx(PresetDetailWorkbench, { selectedPreset: selectedPreset, draft: draft, isDefault: config?.defaultWritingPresetId === selectedPreset.id, dirty: dirty, saving: saving, activeModId: activeModId, viewMode: viewMode, onSetActiveModId: setActiveModId, onSetViewMode: setViewMode, onBack: () => {
                if (dirty && !window.confirm('当前写作预设存在未保存更改，确定返回列表？'))
                    return;
                setSelectedId(null);
            }, onSetDefault: () => void handleSetDefault(selectedPreset.id), onDeletePreset: () => void handleDeletePreset(selectedPreset), onPatchDraft: patchDraft, onUpdateModule: updateModule, onMoveModule: moveModule, onAddModule: handleAddModule, onDeleteModule: handleDeleteModule, onImportPresetRegex: handleImportPresetRegex, onTogglePresetRegex: togglePresetRegex, onCopyContent: (text) => void handleCopyContent(text), onSave: () => void handleSavePreset(), onReset: () => {
                setDraft(JSON.parse(JSON.stringify(selectedPreset)));
                setDirty(false);
            } }));
    }
    return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-brand", children: [jsxRuntime.jsx(IconSparkles, { size: 16, style: { flexShrink: 0, marginTop: 2 } }), jsxRuntime.jsx("div", { children: "\u5199\u4F5C\u9884\u8BBE\u5B8C\u5168\u72EC\u7ACB\u4E8E DSH \u7CFB\u7EDF\u9884\u8BBE\uFF08\u5378\u8F7D\u63D2\u4EF6\u4E0D\u4F1A\u5728 DSH \u7559\u4E0B\u6B8B\u7559\uFF09\uFF1B\u6B64\u5904\u4EC5\u4F5C\u7D20\u6750\u5E93\u7BA1\u7406\uFF0C\u5177\u4F53\u542F\u7528\u54EA\u5957\u9884\u8BBE\u4E0E\u5176\u4E2D\u54EA\u4E9B\u6A21\u5757\u7531\u6BCF\u4E2A\u5BF9\u8BDD\u72EC\u7ACB\u914D\u7F6E\u3002" })] }), jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsxs("span", { className: "tv3-section-label", style: { margin: 0 }, children: ["\u5199\u4F5C\u9884\u8BBE\u5E93\uFF08", presets.length, "\uFF09"] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx(DropZone, { compact: true, disabled: importing, accept: ".json,application/json", label: importing ? '正在导入写作预设…' : '导入 ST Chat Completion 预设', onFile: handleImportPreset }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: () => void handleCreatePreset(), children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u5EFA\u5199\u4F5C\u9884\u8BBE" })] })] })] }), presets.length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconSparkles, { size: 28 }), title: "\u8FD8\u6CA1\u6709\u5199\u4F5C\u9884\u8BBE", description: "\u53EF\u5BFC\u5165\u5E38\u89C1 SillyTavern Chat Completion \u9884\u8BBE JSON\uFF0C\u81EA\u52A8\u8FC7\u6EE4\u5360\u4F4D\u7B26\u5E76\u8F6C\u6362\u4E3A\u53EF\u9010\u6761\u5F00\u5173\u7684\u5199\u4F5C\u6A21\u5757\u3002" })) : (jsxRuntime.jsx("div", { className: "tv3-list", children: presets.map((preset) => {
                    const isDefault = config?.defaultWritingPresetId === preset.id;
                    const enabledCount = preset.modules.filter((m) => m.enabled).length;
                    const totalChars = preset.modules
                        .filter((m) => m.enabled)
                        .reduce((s, m) => s + m.content.length, 0);
                    return (jsxRuntime.jsxs("div", { role: "button", tabIndex: 0, className: "tv3-list-row tv3-list-row-click", onClick: () => setSelectedId(preset.id), onKeyDown: (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedId(preset.id);
                            }
                        }, children: [jsxRuntime.jsxs("div", { className: "tv3-list-main", children: [jsxRuntime.jsxs("div", { className: "tv3-list-title", children: [jsxRuntime.jsx(IconSparkles, { size: 15 }), jsxRuntime.jsx("span", { children: preset.name }), isDefault && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u9ED8\u8BA4" }), jsxRuntime.jsxs(Badge, { children: [enabledCount, " / ", preset.modules.length, " \u6A21\u5757\u542F\u7528 \u00B7 ", formatChars(totalChars)] }), (preset.regexScripts?.length ?? 0) > 0 && (jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u6B63\u5219 ", preset.regexScripts.length, " \u6761"] })), preset.spresetMeta?.hasFinalRequestProcessing && (jsxRuntime.jsx(Badge, { tone: "warn", children: "SPreset \u5DE5\u5177\u6D41" })), !preset.spresetMeta?.hasFinalRequestProcessing && preset.spresetMeta?.chatSquash?.enabled && (jsxRuntime.jsx(Badge, { tone: "warn", children: "SPreset ChatSquash" }))] }), preset.description && jsxRuntime.jsx("div", { className: "tv3-list-sub", children: preset.description })] }), jsxRuntime.jsx(IconChevron, { size: 15, dir: "right" })] }, preset.id));
                }) })), cfgDraft && (jsxRuntime.jsx(GlobalWritingConfigCards, { cfgDraft: cfgDraft, cfgDirty: cfgDirty, cfgSaving: cfgSaving, onPatchCfg: patchCfg, onSaveCfg: () => void handleSaveCfg(), onResetCfg: () => {
                    if (config)
                        setCfgDraft(JSON.parse(JSON.stringify(config)));
                    setCfgDirty(false);
                } }))] }));
}

function summarizeCounts(label, c) {
    const parts = [];
    if (c.added > 0)
        parts.push(`+${c.added} 新增`);
    if (c.overwritten > 0)
        parts.push(`${c.overwritten} 覆盖`);
    if (c.renamed > 0)
        parts.push(`${c.renamed} 重命名`);
    if (c.skipped > 0)
        parts.push(`${c.skipped} 跳过`);
    return parts.length > 0 ? `${label}：${parts.join(' / ')}` : `${label}：无变化`;
}
function BundleSyncCard() {
    const fileRef = react.useRef(null);
    const [exporting, setExporting] = react.useState(false);
    const [importing, setImporting] = react.useState(false);
    const [strategy, setStrategy] = react.useState('skip');
    const [includeConfig, setIncludeConfig] = react.useState(false);
    const [pendingBundle, setPendingBundle] = react.useState(null);
    const [pendingFileName, setPendingFileName] = react.useState('');
    const [preview, setPreview] = react.useState(null);
    const handleExportBundle = async () => {
        setExporting(true);
        try {
            const bundle = await api.exportLibraryBundle();
            const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `dsh-tavern-bundle-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            tavernStore.toast('已导出跨端素材库打包文件（已自动脱敏 API 密钥）', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '导出失败', 'err');
        }
        finally {
            setExporting(false);
        }
    };
    const runDryRun = async (rawBundle, nextStrategy, nextIncludeCfg) => {
        setImporting(true);
        try {
            const report = await api.importLibraryBundle({
                bundle: rawBundle,
                strategy: nextStrategy,
                includeConfig: nextIncludeCfg,
                dryRun: true,
            });
            setPreview(report);
        }
        catch (err) {
            setPreview(null);
            tavernStore.toast(err instanceof Error ? err.message : '解析导入包失败', 'err');
        }
        finally {
            setImporting(false);
        }
    };
    const handlePickFile = async (file) => {
        try {
            const text = await file.text();
            const parsed = JSON.parse(text);
            setPendingBundle(parsed);
            setPendingFileName(file.name);
            await runDryRun(parsed, strategy, includeConfig);
        }
        catch {
            tavernStore.toast('读取 JSON 文件失败，请确认是有效的酒馆素材包或备份文件', 'err');
        }
    };
    const handleConfirmImport = async () => {
        if (!pendingBundle)
            return;
        setImporting(true);
        try {
            const report = await api.importLibraryBundle({
                bundle: pendingBundle,
                strategy,
                includeConfig,
                dryRun: false,
            });
            await tavernStore.refreshAll();
            setPreview(report);
            setPendingBundle(null);
            tavernStore.toast('素材包导入完成，素材库已刷新', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '导入素材包失败', 'err');
        }
        finally {
            setImporting(false);
        }
    };
    return (jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { flexWrap: 'wrap', gap: 10 }, children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsxs("h4", { className: "tv3-card-title", children: [jsxRuntime.jsx("span", { children: "\u8DE8\u8BBE\u5907\u7D20\u6750\u5E93\u6253\u5305 & \u51B2\u7A81\u5408\u5E76\u5BFC\u5165" }), jsxRuntime.jsx(Badge, { tone: "brand", children: "\u7535\u8111 \u2194 \u624B\u673A dsh-go" })] }), jsxRuntime.jsx("p", { className: "tv3-card-sub", style: { marginTop: 4 }, children: "\u5BFC\u51FA\u5305\u542B\u5168\u90E8\u89D2\u8272\u5361\uFF08\u542B\u5934\u50CF\uFF09\u3001\u4E16\u754C\u4E66\u3001\u5199\u4F5C\u9884\u8BBE\u3001\u73A9\u5BB6\u4EBA\u8BBE\u4E0E\u6B63\u5219\u7684\u4FBF\u643A\u5305\uFF08\u81EA\u52A8\u5254\u9664 API Key\uFF09\uFF1B\u5BFC\u5165\u65F6\u5148\u9884\u89C8\u5DEE\u5F02\u518D\u5408\u5E76\u3002" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", loading: exporting, onClick: () => void handleExportBundle(), children: [jsxRuntime.jsx(IconDownload, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5BFC\u51FA\u8DE8\u7AEF\u7D20\u6750\u5305" })] }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: importing, onClick: () => fileRef.current?.click(), children: [jsxRuntime.jsx(IconUpload, { size: 14 }), jsxRuntime.jsx("span", { children: "\u9009\u62E9\u7D20\u6750\u5305\u5BFC\u5165" })] }), jsxRuntime.jsx("input", { ref: fileRef, type: "file", accept: ".json,application/json", style: { display: 'none' }, onChange: (e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (file)
                                        void handlePickFile(file);
                                } })] })] }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u540C\u540D/\u540C ID \u51B2\u7A81\u7B56\u7565", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: strategy, onChange: (e) => {
                                const next = e.target.value;
                                setStrategy(next);
                                if (pendingBundle)
                                    void runDryRun(pendingBundle, next, includeConfig);
                            }, children: [jsxRuntime.jsx("option", { value: "skip", children: "\u8DF3\u8FC7\u5DF2\u6709\uFF08\u6700\u5B89\u5168\uFF0C\u4EC5\u589E\u91CF\u8865\u5168\uFF09" }), jsxRuntime.jsx("option", { value: "rename", children: "\u4FDD\u7559\u4E24\u8005\uFF08\u5BFC\u5165\u9879\u81EA\u52A8\u8FFD\u52A0\u300C(\u5BFC\u5165)\u300D\u540E\u7F00\uFF09" }), jsxRuntime.jsx("option", { value: "overwrite", children: "\u8986\u76D6\u672C\u5730\u540C\u540D\u9879" })] }) }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", style: { alignSelf: 'end' }, children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u540C\u65F6\u540C\u6B65\u5168\u5C40\u504F\u597D\u5F00\u5173" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u7EDD\u4E0D\u8986\u76D6\u672C\u673A\u6458\u8981 API Key" })] }), jsxRuntime.jsx(Toggle, { checked: includeConfig, onChange: (next) => {
                                    setIncludeConfig(next);
                                    if (pendingBundle)
                                        void runDryRun(pendingBundle, strategy, next);
                                } })] })] }), preview && (jsxRuntime.jsx("div", { className: `tv3-banner ${preview.dryRun ? 'tv3-banner-brand' : 'tv3-banner-ok'}`, children: jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsx("strong", { children: preview.dryRun ? `导入预览：${pendingFileName}` : '导入完成' }), preview.dryRun && pendingBundle !== null && (jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx(Button, { variant: "primary", size: "sm", loading: importing, onClick: () => void handleConfirmImport(), children: "\u786E\u8BA4\u5199\u5165\u7D20\u6750\u5E93" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => {
                                                setPendingBundle(null);
                                                setPreview(null);
                                            }, children: "\u53D6\u6D88" })] }))] }), jsxRuntime.jsxs("div", { style: { fontSize: 12.5, lineHeight: 1.6 }, children: [jsxRuntime.jsx("div", { children: summarizeCounts('角色卡', preview.counts.cards) }), jsxRuntime.jsx("div", { children: summarizeCounts('世界书', preview.counts.worldbooks) }), jsxRuntime.jsx("div", { children: summarizeCounts('写作预设', preview.counts.presets) }), jsxRuntime.jsx("div", { children: summarizeCounts('玩家人设', preview.counts.personas) }), jsxRuntime.jsx("div", { children: summarizeCounts('全局正则', preview.counts.regexRules) }), preview.configUpdated && jsxRuntime.jsx("div", { children: "\u5168\u5C40\u5F00\u5173\u914D\u7F6E\uFF1A\u5C06\u5408\u5E76\u66F4\u65B0\uFF08\u4FDD\u7559\u672C\u673A API Key\uFF09" }), preview.warnings.length > 0 && (jsxRuntime.jsxs("div", { style: { marginTop: 4 }, children: ["\u63D0\u793A\uFF1A", preview.warnings.join('；')] }))] })] }) }))] }));
}

const SIZE_PRESETS = [
    { label: '1024×1024 方形', width: 1024, height: 1024 },
    { label: '832×1216 竖版立绘', width: 832, height: 1216 },
    { label: '1216×832 横版剧照', width: 1216, height: 832 },
    { label: '768×1024 轻快竖版', width: 768, height: 1024 },
];
function ComfyUiSettingsPanel({ comfy, onPatch, onSaveNow, dirty, }) {
    const [status, setStatus] = react.useState(null);
    const [probing, setProbing] = react.useState(false);
    const [testPrompt, setTestPrompt] = react.useState('暖色灯光下的奇幻酒馆木桌旁，一位银发女冒险者端着琥珀色麦酒微笑回眸，电影级光影，精致二次元厚涂插画');
    const [testing, setTesting] = react.useState(false);
    const [testImage, setTestImage] = react.useState(null);
    const handleProbe = async () => {
        setProbing(true);
        try {
            const res = await api.getComfyUiStatus(comfy.baseUrl);
            setStatus(res);
            if (res.connected) {
                const gpu = res.devices[0];
                tavernStore.toast(`已连接 ComfyUI ${res.comfyuiVersion || ''}${gpu ? ` · ${gpu.name}` : ''}`, 'ok');
            }
            else {
                tavernStore.toast(res.error || '未能连接到本地 ComfyUI', 'err');
            }
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '连接检测失败', 'err');
        }
        finally {
            setProbing(false);
        }
    };
    const handleTestRender = async () => {
        if (!testPrompt.trim()) {
            tavernStore.toast('请输入测试画面描述', 'err');
            return;
        }
        setTesting(true);
        try {
            if (dirty && onSaveNow) {
                await onSaveNow();
            }
            const res = await api.generateComfyUiImage({
                sessionId: '__test__',
                prompt: testPrompt.trim(),
                negativePrompt: comfy.negativePrompt,
                width: comfy.width,
                height: comfy.height,
                useLlmRefine: false,
            });
            setTestImage({ image: res.image, elapsedMs: res.elapsedMs });
            tavernStore.toast(`测试出图完成（耗时 ${(res.elapsedMs / 1000).toFixed(1)} 秒）`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '测试出图失败', 'err');
        }
        finally {
            setTesting(false);
        }
    };
    return (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("h4", { className: "tv3-card-title", children: "\u672C\u5730 ComfyUI \u751F\u56FE / \u4FEE\u56FE / \u89C6\u9891\u5BF9\u63A5" }), jsxRuntime.jsx("p", { className: "tv3-card-sub", children: "\u76F4\u63A5\u8C03\u7528\u672C\u673A ComfyUI API\uFF08\u5185\u7F6E Qwen-Image 2.1 \u6781\u901F 8 \u6B65 / \u6807\u51C6 25 \u6B65 / \u5C40\u90E8\u4FEE\u56FE\uFF0C\u4EE5\u53CA Wan 2.2 TI2V-5B \u672C\u5730\u6587\u751F\u4E0E\u56FE\u751F\u89C6\u9891\uFF09\uFF0C\u901A\u8FC7\u540C\u6E90\u4EE3\u7406\u5C55\u793A\u5E76\u7F13\u5B58\uFF0C\u4E0D\u4FEE\u6539 DSH \u539F\u59CB\u4F1A\u8BDD\u65E5\u5FD7\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: comfy.enabled, label: "\u542F\u7528\u672C\u5730 ComfyUI \u751F\u56FE", onChange: (enabled) => onPatch({ enabled }) })] }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "ComfyUI \u670D\u52A1\u5730\u5740", hint: "\u9ED8\u8BA4\u672C\u673A http://127.0.0.1:8188", children: jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsx("input", { className: "tv3-input", style: { flex: 1 }, value: comfy.baseUrl, onChange: (e) => onPatch({ baseUrl: e.target.value }), placeholder: "http://127.0.0.1:8188" }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", loading: probing, onClick: () => void handleProbe(), children: [jsxRuntime.jsx(IconRefresh, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6D4B\u8BD5\u8FDE\u63A5" })] })] }) }), jsxRuntime.jsx(Field, { label: "\u5DE5\u4F5C\u6D41\u6A21\u5F0F", hint: "\u652F\u6301 8 \u6B65\u6781\u901F Turbo\u300125 \u6B65\u9AD8\u7CBE\u6807\u51C6\u7248\u53CA\u81EA\u5B9A\u4E49 JSON", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: comfy.workflowMode, onChange: (e) => {
                                        const v = e.target.value;
                                        onPatch({
                                            workflowMode: v === 'custom'
                                                ? 'custom'
                                                : v === 'qwen-image-2.1-standard'
                                                    ? 'qwen-image-2.1-standard'
                                                    : 'qwen-image-2.1-turbo',
                                        });
                                    }, children: [jsxRuntime.jsx("option", { value: "qwen-image-2.1-turbo", children: "\u5185\u7F6E Qwen-Image 2.1 Turbo\uFF08\u63A8\u8350 \u00B7 8 \u6B65\u6781\u901F\u4E2D\u6587\uFF09" }), jsxRuntime.jsx("option", { value: "qwen-image-2.1-standard", children: "\u5185\u7F6E Qwen-Image 2.1 \u6807\u51C6\u9AD8\u7CBE\u7248\uFF0825 \u6B65 \u00B7 \u624B\u811A\u89E3\u5256\u66F4\u7A33\uFF09" }), jsxRuntime.jsx("option", { value: "custom", children: "\u81EA\u5B9A\u4E49 ComfyUI API \u5DE5\u4F5C\u6D41 JSON\uFF08\u6269\u5C55 Flux / SDXL / LoRA\uFF09" })] }) })] }), status && (jsxRuntime.jsx("div", { className: `tv3-banner ${status.connected ? 'tv3-banner-brand' : 'tv3-banner-warn'}`, children: jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 4 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6 }, children: [jsxRuntime.jsx(Badge, { tone: status.connected ? 'success' : 'danger', children: status.connected ? '已连接' : '未连接' }), status.comfyuiVersion && jsxRuntime.jsxs(Badge, { children: ["ComfyUI ", status.comfyuiVersion] }), status.pytorchVersion && jsxRuntime.jsx(Badge, { children: status.pytorchVersion }), status.devices[0] && (jsxRuntime.jsxs(Badge, { tone: "brand", children: [status.devices[0].name, " \u00B7 ", Math.round(status.devices[0].vramTotalMb / 1024), "GB VRAM"] }))] }), status.error && jsxRuntime.jsx("span", { style: { fontSize: 12 }, children: status.error })] }) })), jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("div", { style: { fontSize: 13, fontWeight: 500 }, children: "\u5728\u9152\u9986\u5267\u60C5\u56DE\u590D\u4E0B\u65B9\u663E\u793A\u300C\u751F\u6210\u63D2\u56FE\u300D\u6309\u94AE" }), jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u4EC5\u5728\u5F00\u542F\u9152\u9986\u7684\u4F1A\u8BDD\u4E2D\u663E\u793A\uFF1B\u666E\u901A/\u7F16\u7A0B\u4F1A\u8BDD\u96F6\u5E72\u6270\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: comfy.showMessageButton, label: "\u663E\u793A\u6D88\u606F\u5185\u751F\u56FE\u6309\u94AE", onChange: (showMessageButton) => onPatch({ showMessageButton }) })] }), jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("div", { style: { fontSize: 13, fontWeight: 500 }, children: "\u81EA\u52A8\u9644\u52A0\u89D2\u8272\u5361\u300C\u5916\u8C8C\u951A\u70B9\u300D\u8BCD" }), jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u5728\u89D2\u8272\u5361\u8BE6\u60C5\u9875\u586B\u5199\u89D2\u8272\u53D1\u8272/\u77B3\u8272/\u7A7F\u642D\uFF0C\u591A\u5F20\u5267\u60C5\u63D2\u56FE\u4EBA\u7269\u66F4\u7A33\u5B9A\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: comfy.includeCardAppearance, label: "\u9644\u52A0\u89D2\u8272\u5361\u5916\u8C8C\u951A\u70B9", onChange: (includeCardAppearance) => onPatch({ includeCardAppearance }) })] }), jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("div", { style: { fontSize: 13, fontWeight: 500 }, children: "\u7528\u8BB0\u5FC6\u603B\u7ED3\u6A21\u578B\u81EA\u52A8\u63D0\u70BC\u5206\u955C\u753B\u9762\u8BCD\uFF08\u53EF\u9009\uFF09" }), jsxRuntime.jsx("div", { className: "tv3-field-hint", children: "\u5173\u95ED\u65F6\u76F4\u63A5\u7528\u4E2D\u6587\u5267\u60C5 + \u5916\u8C8C\u8BCD\u51FA\u56FE\uFF08\u96F6\u989D\u5916 API \u8D39\u7528\uFF09\uFF1B\u5F00\u542F\u540E\u590D\u7528\u300C\u8BB0\u5FC6\u603B\u7ED3\u6A21\u578B\u300D\u6DA6\u8272\u6784\u56FE\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: comfy.useLlmPromptRefine, label: "LLM \u6DA6\u8272\u753B\u9762\u63D0\u793A\u8BCD", onChange: (useLlmPromptRefine) => onPatch({ useLlmPromptRefine }) })] })] }), jsxRuntime.jsxs(Field, { label: "\u9ED8\u8BA4\u753B\u5E45\u5C3A\u5BF8", children: [jsxRuntime.jsx("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6, marginBottom: 8 }, children: SIZE_PRESETS.map((p) => {
                                    const active = comfy.width === p.width && comfy.height === p.height;
                                    return (jsxRuntime.jsx(Button, { variant: active ? 'primary' : 'secondary', size: "sm", onClick: () => onPatch({ width: p.width, height: p.height }), children: p.label }, p.label));
                                }) }), jsxRuntime.jsxs("div", { className: "tv3-grid-3", children: [jsxRuntime.jsx(Field, { label: "\u5BBD\u5EA6 (px)", children: jsxRuntime.jsx("input", { type: "number", step: 64, min: 512, max: 2048, className: "tv3-input", value: comfy.width, onChange: (e) => onPatch({ width: Number(e.target.value) || 1024 }) }) }), jsxRuntime.jsx(Field, { label: "\u9AD8\u5EA6 (px)", children: jsxRuntime.jsx("input", { type: "number", step: 64, min: 512, max: 2048, className: "tv3-input", value: comfy.height, onChange: (e) => onPatch({ height: Number(e.target.value) || 1024 }) }) }), jsxRuntime.jsx(Field, { label: "\u7B49\u5F85\u8D85\u65F6 (\u79D2)", children: jsxRuntime.jsx("input", { type: "number", min: 15, max: 600, className: "tv3-input", value: comfy.timeoutSec, onChange: (e) => onPatch({ timeoutSec: Number(e.target.value) || 120 }) }) })] })] }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u5168\u5C40\u753B\u98CE\u524D\u7F00", hint: "\u4F1A\u62FC\u63A5\u5728\u6BCF\u6B21\u751F\u56FE\u63D0\u793A\u8BCD\u6700\u524D\u65B9", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 3, value: comfy.stylePrefix, onChange: (e) => onPatch({ stylePrefix: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u5168\u5C40\u8D1F\u9762\u63D0\u793A\u8BCD", hint: "\u907F\u514D\u7578\u5F62\u3001\u4F4E\u753B\u8D28\u6216\u6C34\u5370", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 3, value: comfy.negativePrompt, onChange: (e) => onPatch({ negativePrompt: e.target.value }) }) })] }), comfy.workflowMode !== 'custom' ? (jsxRuntime.jsx(CollapsibleCard, { title: "\u9AD8\u7EA7\uFF1AQwen-Image 2.1\uFF08\u6781\u901F/\u6807\u51C6/\u4FEE\u56FE\uFF09\u4E0E Wan 2.2 \u89C6\u9891\u6A21\u578B\u914D\u7F6E", defaultOpen: false, children: jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-grid-3", children: [jsxRuntime.jsx(Field, { label: "Turbo 8\u6B65 UNET \u6A21\u578B", children: jsxRuntime.jsx("input", { className: "tv3-input", value: comfy.unetName, onChange: (e) => onPatch({ unetName: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u6807\u51C6\u9AD8\u7CBE UNET \u6A21\u578B", children: jsxRuntime.jsx("input", { className: "tv3-input", value: comfy.standardUnetName, onChange: (e) => onPatch({ standardUnetName: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "Text Encoder (CLIP)", children: jsxRuntime.jsx("input", { className: "tv3-input", value: comfy.clipName, onChange: (e) => onPatch({ clipName: e.target.value }) }) })] }), jsxRuntime.jsxs("div", { className: "tv3-grid-3", children: [jsxRuntime.jsx(Field, { label: "VAE \u6A21\u578B", children: jsxRuntime.jsx("input", { className: "tv3-input", value: comfy.vaeName, onChange: (e) => onPatch({ vaeName: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u6807\u51C6\u7248\u91C7\u6837\u6B65\u6570", hint: "\u63A8\u8350 25 \u6B65", children: jsxRuntime.jsx("input", { type: "number", min: 8, max: 50, className: "tv3-input", value: comfy.standardSteps, onChange: (e) => onPatch({ standardSteps: Number(e.target.value) || 25 }) }) }), jsxRuntime.jsx(Field, { label: "\u5C40\u90E8\u4FEE\u56FE\u53C2\u8003\u5206\u8FA8\u7387", hint: "768 \u63A8\u8350\u5FEB \u00B7 0 \u539F\u5C3A\u5BF8", children: jsxRuntime.jsx("input", { type: "number", step: 32, min: 0, max: 1536, className: "tv3-input", value: comfy.editResolution, onChange: (e) => onPatch({ editResolution: Number(e.target.value) }) }) })] }), jsxRuntime.jsx("div", { className: "tv3-section-label", style: { margin: '4px 0 0' }, children: "Wan 2.2 TI2V-5B \u672C\u5730\u89C6\u9891\u6A21\u578B\uFF08\u56FE\u751F\u89C6\u9891 / \u6587\u751F\u89C6\u9891\uFF09" }), jsxRuntime.jsxs("div", { className: "tv3-grid-3", children: [jsxRuntime.jsx(Field, { label: "Wan 2.2 UNET", children: jsxRuntime.jsx("input", { className: "tv3-input", value: comfy.videoUnetName, onChange: (e) => onPatch({ videoUnetName: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "Wan Text Encoder", children: jsxRuntime.jsx("input", { className: "tv3-input", value: comfy.videoClipName, onChange: (e) => onPatch({ videoClipName: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "Wan 2.2 VAE", children: jsxRuntime.jsx("input", { className: "tv3-input", value: comfy.videoVaeName, onChange: (e) => onPatch({ videoVaeName: e.target.value }) }) })] }), jsxRuntime.jsxs("div", { className: "tv3-grid-3", children: [jsxRuntime.jsx(Field, { label: "\u6743\u91CD\u7CBE\u5EA6", hint: "16GB \u663E\u5B58\u63A8\u8350 fp8_e4m3fn", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: comfy.videoWeightDtype, onChange: (e) => onPatch({
                                                    videoWeightDtype: e.target.value === 'default' ? 'default' : 'fp8_e4m3fn',
                                                }), children: [jsxRuntime.jsx("option", { value: "fp8_e4m3fn", children: "fp8_e4m3fn\uFF0816GB \u663E\u5B58\u63A8\u8350 \u00B7 \u5FEB 3 \u500D\uFF09" }), jsxRuntime.jsx("option", { value: "default", children: "default\uFF08FP16 \u539F\u7CBE\u5EA6 \u00B7 \u9700\u66F4\u5927\u663E\u5B58\uFF09" })] }) }), jsxRuntime.jsx(Field, { label: "\u89C6\u9891\u5C3A\u5BF8 (\u5BBD\u00D7\u9AD8)", hint: "\u9ED8\u8BA4 512\u00D7512", children: jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx("input", { type: "number", step: 32, min: 384, max: 1280, className: "tv3-input", value: comfy.videoWidth, onChange: (e) => onPatch({ videoWidth: Number(e.target.value) || 512 }) }), jsxRuntime.jsx("input", { type: "number", step: 32, min: 384, max: 1280, className: "tv3-input", value: comfy.videoHeight, onChange: (e) => onPatch({ videoHeight: Number(e.target.value) || 512 }) })] }) }), jsxRuntime.jsx(Field, { label: "\u5E27\u6570 / \u6B65\u6570 / FPS", hint: "\u5E27\u6570\u6309 4k+1 \u5BF9\u9F50\uFF0833/49/81\uFF09", children: jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx("input", { type: "number", step: 4, min: 17, max: 121, className: "tv3-input", value: comfy.videoFrames, onChange: (e) => onPatch({ videoFrames: Number(e.target.value) || 49 }) }), jsxRuntime.jsx("input", { type: "number", min: 6, max: 40, className: "tv3-input", value: comfy.videoSteps, onChange: (e) => onPatch({ videoSteps: Number(e.target.value) || 16 }) }), jsxRuntime.jsx("input", { type: "number", min: 8, max: 30, className: "tv3-input", value: comfy.videoFps, onChange: (e) => onPatch({ videoFps: Number(e.target.value) || 24 }) })] }) })] })] }) })) : (jsxRuntime.jsx(Field, { label: "\u81EA\u5B9A\u4E49 ComfyUI API \u5DE5\u4F5C\u6D41 JSON", hint: "\u5728 ComfyUI \u4E2D\u70B9\u51FB Workflow \u2192 Export (API) \u5BFC\u51FA\u540E\u7C98\u8D34\uFF1B\u652F\u6301 {{prompt}}\u3001{{negative_prompt}}\u3001{{width}}\u3001{{height}}\u3001{{seed}} \u5360\u4F4D\u7B26\uFF08\u672A\u5199\u5360\u4F4D\u7B26\u65F6\u4F1A\u81EA\u52A8\u6CE8\u5165\u4E3B\u63D0\u793A\u8BCD\u4E0E\u79CD\u5B50\u8282\u70B9\uFF09\u3002", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea tv3-code", rows: 10, placeholder: '{"1": {"class_type": "...", "inputs": {...}}}', value: comfy.customWorkflowJson, onChange: (e) => onPatch({ customWorkflowJson: e.target.value }) }) }))] }), jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("h4", { className: "tv3-card-title", children: "\u5FEB\u901F\u6D4B\u8BD5\u51FA\u56FE" }), jsxRuntime.jsx("p", { className: "tv3-card-sub", children: "\u9A8C\u8BC1\u672C\u5730 ComfyUI \u4E0E\u540C\u6E90\u56FE\u7247\u4EE3\u7406\u94FE\u8DEF\u662F\u5426\u7545\u901A\uFF08\u9996\u6B21\u52A0\u8F7D\u6A21\u578B\u7EA6\u9700 10\u201330 \u79D2\uFF09\u3002" })] }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: testing, onClick: () => void handleTestRender(), children: [jsxRuntime.jsx(IconPlay, { size: 13 }), jsxRuntime.jsx("span", { children: "\u7ACB\u5373\u6D4B\u8BD5\u751F\u56FE" })] })] }), jsxRuntime.jsx(Field, { label: "\u6D4B\u8BD5\u753B\u9762\u63CF\u8FF0", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 2, value: testPrompt, onChange: (e) => setTestPrompt(e.target.value) }) }), testImage && (jsxRuntime.jsxs("div", { className: "tv3-comfy-preview", children: [jsxRuntime.jsx("img", { src: testImage.image.url, alt: "ComfyUI \u6D4B\u8BD5\u51FA\u56FE", className: "tv3-comfy-img" }), jsxRuntime.jsxs("div", { className: "tv3-field-hint", children: ["\u751F\u6210\u6210\u529F \u00B7 ", testImage.image.width, "\u00D7", testImage.image.height, " \u00B7 Seed ", testImage.image.seed, " \u00B7 \u8017\u65F6", ' ', (testImage.elapsedMs / 1000).toFixed(1), "s"] })] }))] })] }));
}

function fileToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsDataURL(file);
    });
}
function StCompatManagerCards() {
    const stSnap = useStCompatSnapshot();
    // ST extension installation states
    const [gitUrl, setGitUrl] = react.useState('');
    const [gitBranch, setGitBranch] = react.useState('');
    const [localPath, setLocalPath] = react.useState('');
    const [installMode, setInstallMode] = react.useState('git');
    const [busyExt, setBusyExt] = react.useState(false);
    const [busyScript, setBusyScript] = react.useState(false);
    const zipInputRef = react.useRef(null);
    const scriptInputRef = react.useRef(null);
    const handleInstallGit = async () => {
        const url = gitUrl.trim();
        if (!url) {
            tavernStore.toast('请输入 Git 仓库地址（例如 https://github.com/owner/repo）', 'info');
            return;
        }
        if (/(?:cdn\.discordapp\.com|\.(?:png|webp|jpg|jpeg|json)(?:\?|$))/i.test(url)) {
            tavernStore.toast('这是角色卡图片/JSON 链接（非 ST 扩展 Git 仓库），请到「角色卡 → URL 导入」粘贴导入', 'info');
            return;
        }
        setBusyExt(true);
        try {
            const res = await api.installStExtensionGit(url, gitBranch.trim() || undefined);
            setGitUrl('');
            setGitBranch('');
            await stCompatRuntime.refreshCatalog();
            await stCompatRuntime.syncForCurrentState(true);
            tavernStore.toast(`已安装 ST 扩展：${res.extension.displayName}`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : 'Git 安装失败', 'err');
        }
        finally {
            setBusyExt(false);
        }
    };
    const handleInstallLocal = async () => {
        const p = localPath.trim();
        if (!p) {
            tavernStore.toast('请输入本机 ST 扩展目录路径', 'info');
            return;
        }
        setBusyExt(true);
        try {
            const res = await api.installStExtensionLocal(p);
            setLocalPath('');
            await stCompatRuntime.refreshCatalog();
            await stCompatRuntime.syncForCurrentState(true);
            tavernStore.toast(`已挂载本地扩展：${res.extension.displayName}`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '挂载本地目录失败', 'err');
        }
        finally {
            setBusyExt(false);
        }
    };
    const handleInstallZipFile = async (file) => {
        setBusyExt(true);
        try {
            const b64 = await fileToBase64(file);
            const res = await api.installStExtensionZip(file.name, b64);
            await stCompatRuntime.refreshCatalog();
            await stCompatRuntime.syncForCurrentState(true);
            tavernStore.toast(`已解压安装扩展：${res.extension.displayName}`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : 'ZIP 安装失败', 'err');
        }
        finally {
            setBusyExt(false);
        }
    };
    const handleToggleExt = async (id, enabled) => {
        try {
            await api.setStExtensionEnabled(id, enabled);
            await stCompatRuntime.refreshCatalog();
            if (enabled)
                await stCompatRuntime.syncForCurrentState(true);
            tavernStore.toast(enabled ? '已启用扩展' : '已停用扩展（完整卸载其已执行逻辑可刷新页面）', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '切换失败', 'err');
        }
    };
    const handleUpdateExt = async (id) => {
        setBusyExt(true);
        try {
            const res = await api.updateStExtensionGit(id);
            await stCompatRuntime.refreshCatalog();
            await stCompatRuntime.reloadStExtension(id);
            tavernStore.toast(`已更新扩展：${res.extension.displayName}`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '更新失败', 'err');
        }
        finally {
            setBusyExt(false);
        }
    };
    const handleUninstallExt = async (id, name) => {
        try {
            await api.uninstallStExtension(id);
            await stCompatRuntime.refreshCatalog();
            tavernStore.toast(`已移除扩展：${name}`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '移除失败', 'err');
        }
    };
    const handleImportScripts = async (files) => {
        setBusyScript(true);
        let totalImported = 0;
        const errors = [];
        try {
            for (const file of Array.from(files)) {
                try {
                    const text = await file.text();
                    const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
                    const res = await api.importUserScripts(parsed);
                    totalImported += res.imported.length;
                }
                catch (err) {
                    errors.push(`${file.name}: ${err instanceof Error ? err.message : '解析失败'}`);
                }
            }
            await stCompatRuntime.refreshCatalog();
            if (totalImported > 0) {
                await stCompatRuntime.syncForCurrentState(true);
                tavernStore.toast(errors.length
                    ? `成功导入 ${totalImported} 个脚本（${errors.length} 个文件失败）`
                    : `成功导入 ${totalImported} 个酒馆助手脚本`, errors.length ? 'info' : 'ok');
            }
            else if (errors.length) {
                tavernStore.toast(errors[0], 'err');
            }
        }
        finally {
            setBusyScript(false);
        }
    };
    const handleToggleScript = async (id, enabled) => {
        try {
            await api.updateUserScript(id, { enabled });
            await stCompatRuntime.refreshCatalog();
            await stCompatRuntime.reloadUserScript(id);
            tavernStore.toast(enabled ? '脚本已启用并运行' : '脚本已停用', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '切换脚本状态失败', 'err');
        }
    };
    const handleDeleteScript = async (id, name) => {
        try {
            await api.deleteUserScript(id);
            await stCompatRuntime.refreshCatalog();
            tavernStore.toast(`已删除脚本：${name}`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除脚本失败', 'err');
        }
    };
    const renderStatusBadge = (st) => {
        if (!st || st.state === 'idle')
            return jsxRuntime.jsx(Badge, { children: "\u5F85\u6FC0\u6D3B" });
        if (st.state === 'loading')
            return jsxRuntime.jsx(Badge, { tone: "warn", children: "\u52A0\u8F7D\u4E2D" });
        if (st.state === 'running')
            return jsxRuntime.jsx(Badge, { tone: "success", children: "\u8FD0\u884C\u4E2D" });
        return (jsxRuntime.jsx("span", { title: st.error, children: jsxRuntime.jsx(Badge, { tone: "danger", children: "\u5F02\u5E38" }) }));
    };
    return (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-card-head", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsx("span", { className: "tv3-card-title", children: "SillyTavern \u7B2C\u4E09\u65B9\u6269\u5C55\u517C\u5BB9\u52A0\u8F7D\u5668" }), jsxRuntime.jsxs(Badge, { children: [stSnap.stExtensions.length, " \u4E2A\u5DF2\u5B89\u88C5"] })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => stCompatRuntime.openDrawer(), children: [jsxRuntime.jsx(IconExternal, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6253\u5F00 ST \u6269\u5C55\u8BBE\u7F6E\u62BD\u5C49" })] }), jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => void stCompatRuntime.syncForCurrentState(true), title: "\u7ACB\u5373\u6FC0\u6D3B\u5DF2\u542F\u7528\u7684\u517C\u5BB9\u6269\u5C55\u4E0E\u811A\u672C", children: [jsxRuntime.jsx(IconRefresh, { size: 13 }), jsxRuntime.jsx("span", { children: "\u7ACB\u5373\u52A0\u8F7D" })] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-card-body", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { style: { fontSize: 12.5, color: 'var(--tv3-text-2)', lineHeight: 1.6 }, children: ["\u652F\u6301\u7528\u6237\u81EA\u884C\u5B89\u88C5\u6807\u51C6 SillyTavern \u7B2C\u4E09\u65B9\u6269\u5C55\uFF08\u5982\u9152\u9986\u52A9\u624B ", jsxRuntime.jsx("code", { children: "JS-Slash-Runner" }), "\u3001\u5C0F\u767D\u5DE5\u5177\u7BB1", ' ', jsxRuntime.jsx("code", { children: "LittleWhiteBox" }), "\u3001\u9605\u8BFB\u9762\u677F\u3001\u968F\u673A\u4E8B\u4EF6\u5BFC\u6F14\u3001\u72EC\u7ACB\u5C0F\u624B\u673A\u7B49\uFF09\u3002\u517C\u5BB9\u5C42\u4F1A\u5728\u5185\u5B58\u4E2D\u81EA\u52A8\u628A", ' ', jsxRuntime.jsx("code", { children: "script.js" }), " / ", jsxRuntime.jsx("code", { children: "extensions.js" }), " / ", jsxRuntime.jsx("code", { children: "world-info.js" }), " \u7B49 ST \u6838\u5FC3\u5BFC\u5165\u6620\u5C04\u5230", jsxRuntime.jsx("code", { children: "/api/tavern/st-compat/*" }), "\uFF0C\u5728\u9152\u9986\u4F1A\u8BDD\u4E2D\u5B9E\u65F6\u955C\u50CF ", jsxRuntime.jsx("code", { children: "#chat > .mes > .mes_text" }), ' ', "\u4E0E ", jsxRuntime.jsx("code", { children: "SillyTavern.getContext().chat" }), "\uFF0C\u5E76\u63D0\u4F9B ", jsxRuntime.jsx("code", { children: "#extensions_settings" }), " /", ' ', jsxRuntime.jsx("code", { children: "#extensionsMenu" }), " \u62BD\u5C49\u5BB9\u5668\uFF1B", jsxRuntime.jsx("strong", { children: "\u672C\u63D2\u4EF6\u4E0D\u5185\u7F6E\u6216\u5206\u53D1\u4EFB\u4F55\u7B2C\u4E09\u65B9\u6269\u5C55\u6E90\u7801" }), "\u3002"] }), jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, background: 'var(--tv3-bg-2)' }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx(Button, { variant: installMode === 'git' ? 'primary' : 'ghost', size: "sm", onClick: () => setInstallMode('git'), children: "Git \u4ED3\u5E93\u5B89\u88C5" }), jsxRuntime.jsx(Button, { variant: installMode === 'zip' ? 'primary' : 'ghost', size: "sm", onClick: () => setInstallMode('zip'), children: "\u4E0A\u4F20 ZIP \u5305" }), jsxRuntime.jsx(Button, { variant: installMode === 'local' ? 'primary' : 'ghost', size: "sm", onClick: () => setInstallMode('local'), children: "\u6302\u8F7D\u672C\u5730\u76EE\u5F55" })] }), installMode === 'git' && (jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }, children: [jsxRuntime.jsx("div", { style: { flex: '1 1 260px' }, children: jsxRuntime.jsx(Field, { label: "GitHub / Gitee \u4ED3\u5E93\u5730\u5740\uFF08https://\uFF09", children: jsxRuntime.jsx("input", { className: "tv3-input", value: gitUrl, onChange: (e) => setGitUrl(e.target.value), placeholder: "\u4F8B\u5982\uFF1Ahttps://github.com/N0VI028/JS-Slash-Runner \u6216 https://github.com/RT15548/LittleWhiteBox" }) }) }), jsxRuntime.jsx("div", { style: { width: 120 }, children: jsxRuntime.jsx(Field, { label: "\u5206\u652F\uFF08\u53EF\u9009\uFF09", children: jsxRuntime.jsx("input", { className: "tv3-input", value: gitBranch, onChange: (e) => setGitBranch(e.target.value), placeholder: "\u9ED8\u8BA4\u5206\u652F" }) }) }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: busyExt, onClick: () => void handleInstallGit(), children: [jsxRuntime.jsx(IconDownload, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5B89\u88C5\u6269\u5C55" })] })] })), installMode === 'zip' && (jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8, alignItems: 'center' }, children: [jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: busyExt, onClick: () => zipInputRef.current?.click(), children: [jsxRuntime.jsx(IconUpload, { size: 13 }), jsxRuntime.jsx("span", { children: "\u9009\u62E9\u6269\u5C55 .zip \u538B\u7F29\u5305" })] }), jsxRuntime.jsx("span", { style: { fontSize: 12, color: 'var(--tv3-text-3)' }, children: "\u652F\u6301\u76F4\u63A5\u4E0A\u4F20 GitHub Download ZIP\uFF08\u81EA\u52A8\u5265\u79BB\u9876\u5C42\u6587\u4EF6\u5939\uFF0C\u542B manifest.json \u6216 index.js\uFF09" }), jsxRuntime.jsx("input", { ref: zipInputRef, type: "file", accept: ".zip,application/zip", style: { display: 'none' }, onChange: (e) => {
                                                    const f = e.target.files?.[0];
                                                    e.target.value = '';
                                                    if (f)
                                                        void handleInstallZipFile(f);
                                                } })] })), installMode === 'local' && (jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8, alignItems: 'flex-end' }, children: [jsxRuntime.jsx("div", { style: { flex: 1 }, children: jsxRuntime.jsx(Field, { label: "\u672C\u673A\u5DF2\u89E3\u538B/\u514B\u9686\u7684\u6269\u5C55\u76EE\u5F55\u7EDD\u5BF9\u8DEF\u5F84\uFF08\u5378\u8F7D\u65F6\u4E0D\u4F1A\u5220\u9664\u539F\u76EE\u5F55\uFF09", children: jsxRuntime.jsx("input", { className: "tv3-input", value: localPath, onChange: (e) => setLocalPath(e.target.value), placeholder: "\u4F8B\u5982\uFF1AE:\\\\extensions\\\\LittleWhiteBox" }) }) }), jsxRuntime.jsx(Button, { variant: "primary", size: "sm", loading: busyExt, onClick: () => void handleInstallLocal(), children: jsxRuntime.jsx("span", { children: "\u6302\u8F7D\u76EE\u5F55" }) })] }))] }), stSnap.stExtensions.length === 0 ? (jsxRuntime.jsx(EmptyState, { title: "\u5C1A\u672A\u5B89\u88C5\u4EFB\u4F55\u7B2C\u4E09\u65B9 ST \u6269\u5C55", description: "\u5728\u4E0A\u65B9\u7C98\u8D34 GitHub \u4ED3\u5E93\u94FE\u63A5\u3001\u4E0A\u4F20 ZIP \u6216\u6302\u8F7D\u672C\u673A\u76EE\u5F55\uFF0C\u5373\u53EF\u514D\u6539\u6E90\u7801\u8FD0\u884C\u517C\u5BB9\u7684 ST \u6269\u5C55\u3002" })) : (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: stSnap.stExtensions.map((ext) => {
                                    const st = stSnap.extensionStatuses[ext.id];
                                    return (jsxRuntime.jsxs("div", { style: {
                                            padding: '8px 10px',
                                            borderRadius: 8,
                                            background: 'var(--tv3-bg-2)',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: 4,
                                        }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 12.5 }, children: ext.displayName }), ext.version && jsxRuntime.jsxs(Badge, { children: ["v", ext.version] }), jsxRuntime.jsx(Badge, { children: ext.sourceType.toUpperCase() }), renderStatusBadge(st)] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [ext.sourceType === 'git' && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", disabled: busyExt, title: "\u62C9\u53D6\u6700\u65B0\u63D0\u4EA4 (git pull)", onClick: () => void handleUpdateExt(ext.id), children: "\u66F4\u65B0" })), jsxRuntime.jsx(Toggle, { checked: ext.enabled, onChange: (next) => void handleToggleExt(ext.id, next) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, title: ext.sourceType === 'local' ? '取消挂载（不删本地文件）' : '卸载扩展', onClick: () => void handleUninstallExt(ext.id, ext.displayName), children: jsxRuntime.jsx(IconTrash, { size: 13 }) })] })] }), jsxRuntime.jsxs("div", { style: { fontSize: 11.5, color: 'var(--tv3-text-3)', wordBreak: 'break-all' }, children: ["ID: ", ext.id, ext.author ? ` · 作者: ${ext.author}` : '', ` · 来源: ${ext.sourceRef}`] }), st?.state === 'error' && st.error && (jsxRuntime.jsxs("div", { style: { fontSize: 11.5, color: 'var(--tv3-danger)' }, children: ["\u52A0\u8F7D\u62A5\u9519\uFF1A", st.error] }))] }, ext.id));
                                }) }))] })] }), jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-card-head", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsx("span", { className: "tv3-card-title", children: "\u9152\u9986\u52A9\u624B\u811A\u672C\u8FD0\u884C\u5668\uFF08JS-Slash-Runner `.json` \u517C\u5BB9\uFF09" }), jsxRuntime.jsxs(Badge, { children: [stSnap.userScripts.length, " \u4E2A\u811A\u672C"] })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: busyScript, onClick: () => scriptInputRef.current?.click(), children: [jsxRuntime.jsx(IconUpload, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6279\u91CF\u5BFC\u5165 .json \u811A\u672C" })] }), jsxRuntime.jsx("input", { ref: scriptInputRef, type: "file", accept: ".json,application/json", multiple: true, style: { display: 'none' }, onChange: (e) => {
                                            const files = e.target.files;
                                            if (files && files.length > 0)
                                                void handleImportScripts(files);
                                            e.target.value = '';
                                        } })] })] }), jsxRuntime.jsxs("div", { className: "tv3-card-body", style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsxs("div", { style: { fontSize: 12.5, color: 'var(--tv3-text-2)', lineHeight: 1.6 }, children: ["\u76F4\u63A5\u6279\u91CF\u62D6\u5165/\u9009\u62E9\u7C7B\u8111\u793E\u533A\u5BFC\u51FA\u7684\u9152\u9986\u52A9\u624B\u811A\u672C ", jsxRuntime.jsx("code", { children: ".json" }), "\uFF08\u652F\u6301\u5355\u811A\u672C\u3001\u811A\u672C\u6570\u7EC4\u53CA\u89D2\u8272\u5361\u5185\u5D4C", ' ', jsxRuntime.jsx("code", { children: "tavern_helper.scripts" }), "\uFF09\uFF0C\u5185\u7F6E\u5B8C\u6574 ", jsxRuntime.jsx("code", { children: "TavernHelper" }), " \u5168\u5C40 API\uFF08\u53D8\u91CF\u3001\u4E16\u754C\u4E66\u8BFB\u5199\u3001", jsxRuntime.jsx("code", { children: "injectPrompts" }), "\u3001", jsxRuntime.jsx("code", { children: "generateRaw" }), " \u526F\u6A21\u578B\u3001\u5FEB\u6377\u6309\u94AE\u3001", jsxRuntime.jsx("code", { children: "eventOn" }), "\u3001", jsxRuntime.jsx("code", { children: "triggerSlash" }), "\u3001", jsxRuntime.jsx("code", { children: "$" }), " / ", jsxRuntime.jsx("code", { children: "_" }), " / ", jsxRuntime.jsx("code", { children: "toastr" }), "\uFF09\u3002"] }), stSnap.userScripts.length === 0 ? (jsxRuntime.jsx(EmptyState, { title: "\u5C1A\u672A\u5BFC\u5165\u9152\u9986\u52A9\u624B\u811A\u672C", description: "\u70B9\u51FB\u53F3\u4E0A\u89D2\u300C\u6279\u91CF\u5BFC\u5165 .json \u811A\u672C\u300D\uFF0C\u9009\u62E9\u4F60\u4E0B\u8F7D\u7684\u9152\u9986\u52A9\u624B\u811A\u672C\u6587\u4EF6\u5373\u53EF\u5728\u9152\u9986\u4F1A\u8BDD\u4E2D\u76F4\u63A5\u8FD0\u884C\u3002" })) : (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: stSnap.userScripts.map((s) => {
                                    const st = stSnap.scriptStatuses[s.id];
                                    const btnCount = s.button?.buttons?.length ?? 0;
                                    return (jsxRuntime.jsxs("div", { style: {
                                            padding: '8px 10px',
                                            borderRadius: 8,
                                            background: 'var(--tv3-bg-2)',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: 4,
                                        }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 12.5 }, children: s.name }), jsxRuntime.jsxs(Badge, { children: [Math.max(1, Math.round(s.content.length / 1024)), " KB"] }), btnCount > 0 && jsxRuntime.jsxs(Badge, { children: [btnCount, " \u5FEB\u6377\u6309\u94AE"] }), renderStatusBadge(st)] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", title: "\u91CD\u65B0\u6267\u884C\u6B64\u811A\u672C", onClick: () => void stCompatRuntime.reloadUserScript(s.id), children: "\u91CD\u8F7D" }), jsxRuntime.jsx(Toggle, { checked: s.enabled, onChange: (next) => void handleToggleScript(s.id, next) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, title: "\u5220\u9664\u811A\u672C", onClick: () => void handleDeleteScript(s.id, s.name), children: jsxRuntime.jsx(IconTrash, { size: 13 }) })] })] }), s.info && (jsxRuntime.jsxs("div", { style: { fontSize: 11.5, color: 'var(--tv3-text-2)' }, children: [s.info.slice(0, 160), s.info.length > 160 ? '…' : ''] })), st?.state === 'error' && st.error && (jsxRuntime.jsxs("div", { style: { fontSize: 11.5, color: 'var(--tv3-danger)' }, children: ["\u8FD0\u884C\u62A5\u9519\uFF1A", st.error] }))] }, s.id));
                                }) }))] })] })] }));
}

function ExtensionsPanel() {
    const store = useTavernStore();
    const activeSid = store.activeSessionId;
    const clientSnap = useClientExtensionsSnapshot();
    const [caps, setCaps] = react.useState(null);
    const [injections, setInjections] = react.useState([]);
    const [loading, setLoading] = react.useState(false);
    // Quick test injection form
    const [testKey, setTestKey] = react.useState('custom:director-note');
    const [testText, setTestText] = react.useState('');
    const [testPos, setTestPos] = react.useState('after-prompt');
    const [testDepth, setTestDepth] = react.useState(2);
    const [testTtl, setTestTtl] = react.useState('1');
    const [saving, setSaving] = react.useState(false);
    const refresh = react.useCallback(async () => {
        setLoading(true);
        try {
            const [c, p] = await Promise.all([
                api.getExtCapabilities(),
                activeSid ? api.listExtPrompts(activeSid) : Promise.resolve(null),
            ]);
            setCaps(c);
            setInjections(p ? p.injections : []);
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '读取扩展接口状态失败', 'err');
        }
        finally {
            setLoading(false);
        }
    }, [activeSid]);
    react.useEffect(() => {
        void refresh();
    }, [refresh]);
    const handleAddInjection = async () => {
        if (!activeSid) {
            tavernStore.toast('请先打开一个会话再添加动态提示词注入', 'info');
            return;
        }
        if (!testKey.trim() || !testText.trim()) {
            tavernStore.toast('请填写注入 Key 与内容', 'info');
            return;
        }
        setSaving(true);
        try {
            const ttlNum = testTtl.trim() ? Number(testTtl.trim()) : null;
            const res = await api.upsertExtPrompt(activeSid, {
                key: testKey.trim(),
                text: testText.trim(),
                position: testPos,
                depth: testDepth,
                ttlTurns: ttlNum && Number.isFinite(ttlNum) && ttlNum > 0 ? ttlNum : null,
            });
            setInjections(res.injections);
            setTestText('');
            tavernStore.toast('已写入动态提示词注入（下一轮生效）', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '写入失败', 'err');
        }
        finally {
            setSaving(false);
        }
    };
    const handleDeleteInjection = async (key) => {
        if (!activeSid)
            return;
        try {
            const res = await api.deleteExtPrompt(activeSid, key);
            setInjections(res.injections);
            tavernStore.toast(`已移除注入：${key}`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
        }
    };
    const handleCopySnippet = async () => {
        const snippet = [
            '// 前端扩展 / 类脑兼容脚本示例（window.__DSH_TAVERN__ 或 window.SillyTavern.getContext()）',
            'const tavern = window.__DSH_TAVERN__',
            'const st = window.SillyTavern?.getContext()',
            '',
            '// 1. 写入单次事件导演提示词（下 1 轮生效后自动清除）',
            "await tavern.setExtensionPrompt('director:event', '【偶发事件】门外突然传来急促的敲门声。', {",
            "  position: 'in-chat', depth: 1, ttlTurns: 1",
            '})',
            '',
            '// 2. 调用酒馆副 AI（复用已配置的副模型，不暴露 API Key）',
            "const { text } = await tavern.callAuxLlm({ userPrompt: '生成一条奇幻酒馆偶发事件' })",
            '',
            '// 3. 注册仅酒馆会话生效的阅读主题样式',
            "tavern.registerThemeStyle('my-reader-theme', '.tv3-story { line-height: 1.9; }', { title: '自定义阅读排版' })",
        ].join('\n');
        try {
            await navigator.clipboard?.writeText(snippet);
            tavernStore.toast('已复制接口调用示例代码', 'ok');
        }
        catch {
            tavernStore.toast('复制失败，请查看插件内置 EXTENSIONS.md', 'err');
        }
    };
    return (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsx(StCompatManagerCards, {}), jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-card-head", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsxs("span", { className: "tv3-card-title", children: ["\u9152\u9986\u6269\u5C55\u517C\u5BB9\u5E95\u5EA7\uFF08Tavern Extension API v", caps?.apiVersion ?? 1, "\uFF09"] }), jsxRuntime.jsx(Badge, { tone: "success", children: "\u5DF2\u5C31\u7EEA" })] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => void handleCopySnippet(), children: "\u590D\u5236\u63A5\u5165\u793A\u4F8B" }), jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", loading: loading, onClick: () => void refresh(), children: [jsxRuntime.jsx(IconRefresh, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5237\u65B0" })] })] })] }), jsxRuntime.jsxs("div", { className: "tv3-card-body", style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsxs("div", { style: { fontSize: 12.5, color: 'var(--tv3-text-2)', lineHeight: 1.6 }, children: ["\u5916\u90E8\u9605\u8BFB\u4E3B\u9898\u3001\u968F\u673A\u4E8B\u4EF6\u5BFC\u6F14\u3001\u9AB0\u5B50/RPG \u72B6\u6001\u6269\u5C55\u53CA\u4F34\u751F DSH \u63D2\u4EF6\uFF0C\u5747\u53EF\u901A\u8FC7", jsxRuntime.jsx("code", { children: "ctx.inject(['tavern'])" }), "\u3001", jsxRuntime.jsx("code", { children: "/api/tavern/ext/*" }), " \u6216\u6D4F\u89C8\u5668", jsxRuntime.jsx("code", { children: "window.__DSH_TAVERN__" }), "\uFF08\u542B\u8F7B\u91CF ", jsxRuntime.jsx("code", { children: "window.SillyTavern.getContext()" }), " \u517C\u5BB9\u522B\u540D\uFF09\u63A5\u5165\uFF0C \u65E0\u9700\u4FEE\u6539 ", jsxRuntime.jsx("code", { children: "dsh-tavern" }), " \u4E3B\u4F53\u6E90\u7801\uFF1B\u6240\u6709\u6269\u5C55\u5728\u672A\u542F\u7528\u9152\u9986\u7684\u666E\u901A\u7F16\u7A0B\u4F1A\u8BDD\u4E2D\u81EA\u52A8\u96F6\u5E72\u9884\u3002"] }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 8 }, children: [jsxRuntime.jsxs(Badge, { children: ["Host \u6269\u5C55 ", caps?.hostExtensions.length ?? 0] }), jsxRuntime.jsxs(Badge, { children: ["\u63D0\u793A\u8BCD\u63D0\u4F9B\u65B9 ", caps?.middlewareCounts.promptProviders ?? 0] }), jsxRuntime.jsxs(Badge, { children: ["\u8BF7\u6C42\u4E2D\u95F4\u4EF6 ", caps?.middlewareCounts.requestTransformers ?? 0] }), jsxRuntime.jsxs(Badge, { children: ["\u6D41\u5F0F\u4E2D\u95F4\u4EF6 ", caps?.middlewareCounts.streamTransformers ?? 0] }), jsxRuntime.jsxs(Badge, { children: ["\u5BA2\u6237\u7AEF\u4E3B\u9898 ", clientSnap.themes.length] }), jsxRuntime.jsxs(Badge, { children: ["\u6D88\u606F\u52A8\u4F5C ", clientSnap.messageActions.length] }), jsxRuntime.jsxs(Badge, { children: ["\u6D88\u606F\u88C5\u9970\u5668 ", clientSnap.decorators.length] }), jsxRuntime.jsxs(Badge, { children: ["\u4FA7\u680F\u6269\u5C55\u533A ", clientSnap.sidebarSections.length] }), jsxRuntime.jsxs(Badge, { children: ["\u60AC\u6D6E\u7EC4\u4EF6 ", clientSnap.overlayWidgets.length] }), jsxRuntime.jsxs(Badge, { children: ["\u659C\u6760\u547D\u4EE4 ", clientSnap.slashCommands.length] })] }), caps && caps.hostExtensions.length > 0 && (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }, children: [jsxRuntime.jsx("div", { className: "tv3-section-label", style: { margin: 0 }, children: "\u5DF2\u6CE8\u518C Host \u4F34\u751F\u6269\u5C55" }), caps.hostExtensions.map((ext) => (jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { padding: '6px 10px', borderRadius: 8, background: 'var(--tv3-bg-2)' }, children: [jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 2 }, children: [jsxRuntime.jsxs("strong", { style: { fontSize: 12.5 }, children: [ext.name, " ", ext.version ? jsxRuntime.jsxs("span", { style: { fontWeight: 400, color: 'var(--tv3-text-3)' }, children: ["v", ext.version] }) : null] }), ext.description && jsxRuntime.jsx("span", { style: { fontSize: 11.5, color: 'var(--tv3-text-2)' }, children: ext.description })] }), jsxRuntime.jsx(Badge, { children: ext.id })] }, ext.id)))] }))] })] }), jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-card-head", children: [jsxRuntime.jsx("span", { className: "tv3-card-title", children: "\u5DF2\u6CE8\u518C\u524D\u7AEF\u4E3B\u9898 / \u9605\u8BFB\u6837\u5F0F" }), jsxRuntime.jsxs(Badge, { children: [clientSnap.themes.length, " \u4E2A"] })] }), jsxRuntime.jsx("div", { className: "tv3-card-body", children: clientSnap.themes.length === 0 ? (jsxRuntime.jsx(EmptyState, { title: "\u6682\u65E0\u5916\u90E8\u4E3B\u9898\u6837\u5F0F", description: "\u5916\u90E8\u9605\u8BFB\u9762\u677F\u6216\u7F8E\u5316\u811A\u672C\u8C03\u7528 window.__DSH_TAVERN__.registerThemeStyle(...) \u540E\uFF0C\u5C06\u663E\u793A\u5728\u6B64\u5904\uFF0C\u53EF\u4E00\u952E\u5F00\u5173\u5E76\u81EA\u52A8\u4EC5\u5BF9\u9152\u9986\u4F1A\u8BDD\u751F\u6548\u3002" })) : (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: clientSnap.themes.map((t) => (jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { padding: '8px 10px', borderRadius: 8, background: 'var(--tv3-bg-2)' }, children: [jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 2 }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 12.5 }, children: t.title }), jsxRuntime.jsxs("span", { style: { fontSize: 11.5, color: 'var(--tv3-text-3)' }, children: ["ID: ", t.id, " \u00B7 ", t.scope === 'tavern-only' ? '仅酒馆会话生效' : '全局生效', " \u00B7 ", t.cssLength, " \u5B57\u7B26"] })] }), jsxRuntime.jsx(Toggle, { checked: t.enabled, onChange: (next) => clientExtensionRuntime.setThemeStyleEnabled(t.id, next) })] }, t.id))) })) })] }), jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-card-head", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 8 }, children: [jsxRuntime.jsx("span", { className: "tv3-card-title", children: "\u5F53\u524D\u4F1A\u8BDD\u52A8\u6001\u63D0\u793A\u8BCD\u6CE8\u5165\uFF08setExtensionPrompt\uFF09" }), jsxRuntime.jsxs(Badge, { children: [injections.length, " \u6761"] })] }), activeSid && jsxRuntime.jsxs("span", { style: { fontSize: 11.5, color: 'var(--tv3-text-3)' }, children: ["\u4F1A\u8BDD\uFF1A", activeSid.slice(0, 20)] })] }), jsxRuntime.jsx("div", { className: "tv3-card-body", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: !activeSid ? (jsxRuntime.jsx(EmptyState, { title: "\u672A\u9009\u4E2D\u4F1A\u8BDD", description: "\u6253\u5F00\u4EFB\u610F\u5BF9\u8BDD\u4F1A\u8BDD\u540E\uFF0C\u53EF\u5728\u6B64\u67E5\u770B\u6216\u8C03\u8BD5\u8BE5\u4F1A\u8BDD\u7684\u6269\u5C55\u63D0\u793A\u8BCD\u6CE8\u5165\u3002" })) : (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [injections.length === 0 ? (jsxRuntime.jsxs("div", { style: { fontSize: 12, color: 'var(--tv3-text-3)' }, children: ["\u5F53\u524D\u4F1A\u8BDD\u6682\u65E0\u52A8\u6001\u6269\u5C55\u6CE8\u5165\u3002\u4E8B\u4EF6\u5BFC\u6F14\u3001\u9AB0\u5B50\u7CFB\u7EDF\u7B49\u6269\u5C55\u53EF\u901A\u8FC7 ", jsxRuntime.jsx("code", { children: "setExtensionPrompt" }), " \u6216\u4E0B\u65B9\u6D4B\u8BD5\u8868\u5355\u6DFB\u52A0\u3002"] })) : (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 8 }, children: injections.map((item) => (jsxRuntime.jsxs("div", { style: {
                                            padding: '8px 10px',
                                            borderRadius: 8,
                                            background: 'var(--tv3-bg-2)',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: 4,
                                        }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6, flexWrap: 'wrap' }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 12.5 }, children: item.key }), jsxRuntime.jsx(Badge, { children: item.position === 'in-chat' ? `对话内 @D${item.depth}` : item.position }), jsxRuntime.jsx(Badge, { children: item.role }), jsxRuntime.jsx(Badge, { tone: item.ttlTurns ? 'warn' : 'neutral', children: item.ttlTurns ? `剩余 ${item.ttlTurns} 轮` : '持续生效' })] }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, title: "\u79FB\u9664\u6B64\u6CE8\u5165", onClick: () => void handleDeleteInjection(item.key), children: jsxRuntime.jsx(IconTrash, { size: 13 }) })] }), jsxRuntime.jsxs("div", { style: { fontSize: 12, color: 'var(--tv3-text-2)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }, children: [item.text.slice(0, 260), item.text.length > 260 ? '…' : ''] })] }, item.key))) })), jsxRuntime.jsxs("div", { style: { borderTop: '1px solid var(--tv3-border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }, children: [jsxRuntime.jsx("div", { className: "tv3-section-label", style: { margin: 0 }, children: "\u5FEB\u901F\u8C03\u8BD5 / \u624B\u52A8\u6DFB\u52A0\u52A8\u6001\u6CE8\u5165" }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", style: { gap: 8 }, children: [jsxRuntime.jsx(Field, { label: "\u6CE8\u5165 Key", children: jsxRuntime.jsx("input", { className: "tv3-input", value: testKey, onChange: (e) => setTestKey(e.target.value), placeholder: "\u5982 director:event" }) }), jsxRuntime.jsx(Field, { label: "\u4F4D\u7F6E\u4E0E\u6709\u6548\u671F", children: jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsxs("select", { className: "tv3-select", value: testPos, onChange: (e) => setTestPos(e.target.value), children: [jsxRuntime.jsx("option", { value: "after-prompt", children: "\u540E\u7F6E (after-prompt)" }), jsxRuntime.jsx("option", { value: "in-chat", children: "\u5BF9\u8BDD\u5185\u6DF1\u5EA6 (in-chat)" }), jsxRuntime.jsx("option", { value: "before-prompt", children: "\u524D\u7F6E (before-prompt)" })] }), testPos === 'in-chat' && (jsxRuntime.jsx("input", { className: "tv3-input", type: "number", min: 0, max: 20, style: { width: 64 }, value: testDepth, onChange: (e) => setTestDepth(Number(e.target.value) || 0), title: "\u6DF1\u5EA6 @D" })), jsxRuntime.jsx("input", { className: "tv3-input", type: "number", min: 0, max: 100, style: { width: 78 }, value: testTtl, onChange: (e) => setTestTtl(e.target.value), placeholder: "\u7559\u7A7A\u5E38\u9A7B", title: "\u5269\u4F59\u56DE\u5408 TTL\uFF081=\u4EC5\u4E0B\u8F6E\uFF0C\u7559\u7A7A=\u5E38\u9A7B\uFF09" })] }) })] }), jsxRuntime.jsx(Field, { label: "\u6CE8\u5165\u5185\u5BB9\uFF08\u652F\u6301 {{user}} / {{char}} \u5B8F\uFF09", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 2, value: testText, onChange: (e) => setTestText(e.target.value), placeholder: "\u4F8B\u5982\uFF1A\u3010\u672C\u8F6E\u5076\u53D1\u4E8B\u4EF6\u3011\u9152\u9986\u5916\u5FFD\u7136\u4E0B\u8D77\u66B4\u96E8\uFF0C\u4E00\u540D\u964C\u751F\u65C5\u4EBA\u63A8\u95E8\u800C\u5165\u3002" }) }), jsxRuntime.jsx("div", { className: "tv3-row", style: { justifyContent: 'flex-end' }, children: jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: saving, onClick: () => void handleAddInjection(), children: [jsxRuntime.jsx(IconPlus, { size: 13 }), jsxRuntime.jsx("span", { children: "\u5199\u5165\u6CE8\u5165" })] }) })] })] })) })] })] }));
}

function RulesAndSettingsTab() {
    const { bootstrap } = useBootstrap();
    const store = useTavernStore();
    const config = bootstrap?.config ?? null;
    const regexRules = bootstrap?.regexRules ?? [];
    const legacyDshPresetCount = bootstrap?.legacyDshPresetCount ?? 0;
    const legacySkillNames = bootstrap?.legacySkillNames ?? [];
    const hasLegacyResidue = legacyDshPresetCount > 0 || legacySkillNames.length > 0;
    const subTab = store.rulesSubTab;
    const [cfgDraft, setCfgDraft] = react.useState(null);
    const [cfgDirty, setCfgDirty] = react.useState(false);
    const [cfgSaving, setCfgSaving] = react.useState(false);
    // Regex editor & live tester
    const [editingRule, setEditingRule] = react.useState(null);
    const [rxSample, setRxSample] = react.useState('测试文本：\\u4f60\\u597d，{{char}} 对 {{user}} 笑了笑。');
    const [rxOutput, setRxOutput] = react.useState(null);
    const [rxTesting, setRxTesting] = react.useState(false);
    // Macro & Dice tester
    const [macroInput, setMacroInput] = react.useState('角色 {{char}} 对 {{user}} 发起检定：{[roll::2d6+3]}，结果：{[random::大成功::险胜::失手]}');
    const [macroOutput, setMacroOutput] = react.useState(null);
    // DSH providers for summary LLM
    const [providers, setProviders] = react.useState([]);
    const [providersLoading, setProvidersLoading] = react.useState(false);
    // Integration actions
    const [providersLoaded, setProvidersLoaded] = react.useState(false);
    const [cleaningLegacyPresets, setCleaningLegacyPresets] = react.useState(false);
    const [recheckingLegacy, setRecheckingLegacy] = react.useState(false);
    const [migrating, setMigrating] = react.useState(false);
    const [migrateResult, setMigrateResult] = react.useState(null);
    react.useEffect(() => {
        if (config && !cfgDirty) {
            setCfgDraft(JSON.parse(JSON.stringify(config)));
        }
    }, [config, cfgDirty]);
    react.useEffect(() => {
        if (subTab === 'summary' && !providersLoaded && !providersLoading) {
            setProvidersLoading(true);
            void api
                .listProviders()
                .then((list) => setProviders(list))
                .catch(() => setProviders([]))
                .finally(() => {
                setProvidersLoaded(true);
                setProvidersLoading(false);
            });
        }
    }, [subTab, providersLoaded, providersLoading]);
    const patchCfg = (patch) => {
        setCfgDraft((prev) => (prev ? { ...prev, ...patch } : prev));
        setCfgDirty(true);
    };
    const patchSummary = (patch) => {
        setCfgDraft((prev) => (prev ? { ...prev, summaryLlm: { ...prev.summaryLlm, ...patch } } : prev));
        setCfgDirty(true);
    };
    const patchComfy = (patch) => {
        setCfgDraft((prev) => (prev ? { ...prev, comfyui: { ...prev.comfyui, ...patch } } : prev));
        setCfgDirty(true);
    };
    const handleSaveCfg = async () => {
        if (!cfgDraft)
            return;
        setCfgSaving(true);
        try {
            await api.updateConfig({
                enableCardHtmlSandbox: cfgDraft.enableCardHtmlSandbox,
                enableStatusFallback: cfgDraft.enableStatusFallback,
                enableDisplayRegex: cfgDraft.enableDisplayRegex,
                summaryLlm: cfgDraft.summaryLlm,
                comfyui: cfgDraft.comfyui,
            });
            await tavernStore.refreshAll();
            setCfgDirty(false);
            tavernStore.toast('设置已保存', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存设置失败', 'err');
        }
        finally {
            setCfgSaving(false);
        }
    };
    const handleNewRule = () => {
        setEditingRule({
            id: '',
            name: '新正则规则',
            findRegex: '',
            replaceString: '',
            placement: [2],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            scope: 'display',
        });
        setRxOutput(null);
    };
    const handleSaveRule = async () => {
        if (!editingRule || !editingRule.findRegex.trim()) {
            tavernStore.toast('请填写查找正则 (findRegex)', 'err');
            return;
        }
        try {
            if (editingRule.id) {
                await api.updateRegex(editingRule.id, editingRule);
            }
            else {
                await api.createRegex(editingRule);
            }
            setEditingRule(null);
            await tavernStore.refreshAll();
            tavernStore.toast('正则规则已保存', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存正则失败', 'err');
        }
    };
    const handleToggleRule = async (rule, enabled) => {
        try {
            await api.updateRegex(rule.id, { disabled: !enabled });
            await tavernStore.refreshAll();
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '更新失败', 'err');
        }
    };
    const handleDeleteRule = async (rule) => {
        if (!window.confirm(`确定删除正则规则「${rule.name}」？`))
            return;
        try {
            await api.deleteRegex(rule.id);
            if (editingRule?.id === rule.id)
                setEditingRule(null);
            await tavernStore.refreshAll();
            tavernStore.toast('已删除规则', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
        }
    };
    const handleTestRule = async (rule) => {
        setRxTesting(true);
        try {
            const res = await api.testRegex(rule, rxSample);
            setRxOutput(`命中 ${res.appliedCount} 次：\n${res.text}`);
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '测试失败', 'err');
        }
        finally {
            setRxTesting(false);
        }
    };
    const handleEvalMacro = async () => {
        try {
            const res = await api.evalMacros({
                text: macroInput,
                char: '酒馆角色',
                user: '旅人',
            });
            setMacroOutput(res.output);
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '宏求值失败', 'err');
        }
    };
    const handleCleanLegacyDshPresets = async () => {
        setCleaningLegacyPresets(true);
        try {
            const res = await api.cleanLegacyDshPresets();
            await tavernStore.refreshAll();
            const cleaned = res.cleanedBlocks ?? legacyDshPresetCount;
            tavernStore.toast(res.note || `已清理 ${cleaned} 处旧版 DSH 预设残留`, (res.legacyRemaining ?? 0) === 0 ? 'ok' : 'info');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '清理旧版 DSH 预设残留失败', 'err');
        }
        finally {
            setCleaningLegacyPresets(false);
        }
    };
    const handleRecheckLegacyPresets = async () => {
        setRecheckingLegacy(true);
        try {
            const fresh = await tavernStore.loadBootstrap(true);
            const count = (fresh?.legacyDshPresetCount ?? 0) + (fresh?.legacySkillNames?.length ?? 0);
            tavernStore.toast(count > 0 ? `检测到 ${count} 项旧版 v2 残留（预设/Skill），可点击清理` : '检测完成：无旧版预设或 Skill 残留', count > 0 ? 'info' : 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '重新检测失败', 'err');
        }
        finally {
            setRecheckingLegacy(false);
        }
    };
    const handleMigrateLegacy = async () => {
        setMigrating(true);
        try {
            const res = await api.migrateLegacy();
            setMigrateResult(res);
            await tavernStore.refreshAll();
            tavernStore.toast(`迁移完成：角色卡 ${res.cardsImported} 张 · 世界书 ${res.worldbooksImported} 本 · 写作预设 ${res.presetsImported} 套 · 人设 ${res.personasImported} 个 · 正则 ${res.regexImported} 条`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '迁移失败', 'err');
        }
        finally {
            setMigrating(false);
        }
    };
    const handleDownloadBackup = async () => {
        try {
            const data = await api.getBackup();
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `dsh-tavern-v3-backup-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            URL.revokeObjectURL(url);
            tavernStore.toast('已导出全量备份 JSON', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '导出备份失败', 'err');
        }
    };
    const selectedProvider = providers.find((p) => p.id === cfgDraft?.summaryLlm.providerId);
    return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsx("div", { className: "tv3-row-between", children: jsxRuntime.jsx(PillTabs, { size: "sm", value: subTab, onChange: (next) => tavernStore.setRulesSubTab(next), items: [
                        { id: 'regex', label: '正则与宏', count: regexRules.length },
                        { id: 'render', label: '渲染与安全' },
                        { id: 'summary', label: '记忆总结模型' },
                        { id: 'comfyui', label: '生图与视频' },
                        { id: 'extensions', label: '扩展接口' },
                        { id: 'integration', label: 'DSH 集成与迁移' },
                    ] }) }), subTab === 'regex' && (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsx("span", { className: "tv3-section-label", style: { margin: 0 }, children: "\u5168\u5C40\u4E0E\u663E\u793A\u6B63\u5219\u89C4\u5219\uFF08\u5355\u5F15\u64CE\u7EDF\u4E00\u6267\u884C\uFF09" }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: handleNewRule, children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u589E\u6B63\u5219\u89C4\u5219" })] })] }), editingRule && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-card-head", style: { marginBottom: 0 }, children: [jsxRuntime.jsx("h4", { className: "tv3-card-title", children: editingRule.id ? '编辑正则规则' : '新建正则规则' }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => setEditingRule(null), children: "\u53D6\u6D88" })] }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u89C4\u5219\u540D\u79F0", children: jsxRuntime.jsx("input", { className: "tv3-input", value: editingRule.name, onChange: (e) => setEditingRule({ ...editingRule, name: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u4F5C\u7528\u57DF", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: editingRule.promptOnly ? 'prompt' : 'display', onChange: (e) => {
                                                const isPrompt = e.target.value === 'prompt';
                                                setEditingRule({
                                                    ...editingRule,
                                                    markdownOnly: !isPrompt,
                                                    promptOnly: isPrompt,
                                                    scope: isPrompt ? 'global' : 'display',
                                                });
                                            }, children: [jsxRuntime.jsx("option", { value: "display", children: "\u4EC5\u663E\u793A\u5C42\u7F8E\u5316\uFF08\u4E0D\u4FEE\u6539\u539F\u59CB\u8BB0\u5F55\uFF09" }), jsxRuntime.jsx("option", { value: "prompt", children: "\u4EC5\u63D0\u793A\u8BCD\u5C42\u66FF\u6362" })] }) })] }), jsxRuntime.jsx(Field, { label: "\u67E5\u627E\u6B63\u5219 (\u652F\u6301 /pattern/flags \u6216\u7EAF\u8868\u8FBE\u5F0F)", children: jsxRuntime.jsx("input", { className: "tv3-input tv3-mono", placeholder: "/<tag>([\\\\s\\\\S]*?)<\\\\/tag>/gi", value: editingRule.findRegex, onChange: (e) => setEditingRule({ ...editingRule, findRegex: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u66FF\u6362\u6A21\u677F (\u652F\u6301 $1..$9 / $& / {{match}} / {{char}} / {{user}})", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea tv3-mono", rows: 4, value: editingRule.replaceString, onChange: (e) => setEditingRule({ ...editingRule, replaceString: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u5B9E\u65F6\u6D4B\u8BD5\u6837\u672C\u6587\u672C", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 2, value: rxSample, onChange: (e) => setRxSample(e.target.value) }) }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx(Button, { variant: "primary", size: "sm", onClick: () => void handleSaveRule(), children: "\u4FDD\u5B58\u89C4\u5219" }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", loading: rxTesting, onClick: () => void handleTestRule(editingRule), children: [jsxRuntime.jsx(IconPlay, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6D4B\u8BD5\u66FF\u6362" })] })] }), rxOutput !== null && jsxRuntime.jsx("pre", { className: "tv3-code-pre", children: rxOutput })] })), regexRules.length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconSliders, { size: 26 }), title: "\u6682\u65E0\u81EA\u5B9A\u4E49\u5168\u5C40\u6B63\u5219", description: "\u89D2\u8272\u5361\u81EA\u5E26\u7684 regex_scripts \u4F1A\u5728\u7ED1\u5B9A\u8BE5\u89D2\u8272\u65F6\u81EA\u52A8\u751F\u6548\uFF1B\u6B64\u5904\u53EF\u8865\u5145\u8DE8\u89D2\u8272\u901A\u7528\u7684\u663E\u793A\u6216\u6E05\u7406\u6B63\u5219\u3002" })) : (jsxRuntime.jsx("div", { className: "tv3-list", children: regexRules.map((rule) => (jsxRuntime.jsxs("div", { className: "tv3-list-row", children: [jsxRuntime.jsxs("div", { className: "tv3-list-main", children: [jsxRuntime.jsxs("div", { className: "tv3-list-title", children: [jsxRuntime.jsx("span", { children: rule.name }), jsxRuntime.jsx(Badge, { tone: rule.promptOnly ? 'warn' : 'brand', children: rule.promptOnly ? '提示词' : '显示层' })] }), jsxRuntime.jsx("div", { className: "tv3-list-sub tv3-mono", children: rule.findRegex })] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx(Toggle, { checked: !rule.disabled, label: `启用 ${rule.name}`, onChange: (enabled) => void handleToggleRule(rule, enabled) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => setEditingRule({ ...rule }), children: "\u7F16\u8F91" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u5220\u9664", onClick: () => void handleDeleteRule(rule), children: jsxRuntime.jsx(IconTrash, { size: 14 }) })] })] }, rule.id))) })), jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 10 }, children: [jsxRuntime.jsxs("div", { className: "tv3-card-head", style: { marginBottom: 0 }, children: [jsxRuntime.jsx("h4", { className: "tv3-card-title", children: "\u5B8F\u4E0E\u9AB0\u5B50\u8868\u8FBE\u5F0F\u6D4B\u8BD5\u5668" }), jsxRuntime.jsxs(Badge, { children: ["\u652F\u6301 ", '{[roll::2d6+3]}', " / ", '{[random::甲::乙]}'] })] }), jsxRuntime.jsx("textarea", { className: "tv3-textarea tv3-mono", rows: 2, value: macroInput, onChange: (e) => setMacroInput(e.target.value) }), jsxRuntime.jsx("div", { className: "tv3-row", children: jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => void handleEvalMacro(), children: [jsxRuntime.jsx(IconPlay, { size: 13 }), jsxRuntime.jsx("span", { children: "\u6267\u884C\u6C42\u503C" })] }) }), macroOutput !== null && jsxRuntime.jsx("pre", { className: "tv3-code-pre", children: macroOutput })] })] })), subTab === 'render' && cfgDraft && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 4 }, children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u542F\u7528\u89D2\u8272\u5361 HTML \u6C99\u76D2\u72B6\u6001\u680F" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u5728\u9694\u79BB\u6C99\u76D2 iframe\uFF08\u4E25\u683C\u7981\u7528\u540C\u6E90\u6743\u9650\u3001\u6821\u9A8C\u6D88\u606F\u6765\u6E90\uFF09\u4E2D\u5B89\u5168\u6E32\u67D3 SillyTavern / MVU / ERA \u89D2\u8272\u5361\u72B6\u6001\u76AE\u80A4\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: cfgDraft.enableCardHtmlSandbox, onChange: (enableCardHtmlSandbox) => patchCfg({ enableCardHtmlSandbox }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u65E0\u76AE\u80A4\u5361\u81EA\u52A8\u72B6\u6001\u680F\u515C\u5E95" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u5F53\u89D2\u8272\u5361\u672A\u81EA\u5E26 HTML \u72B6\u6001\u680F\u65F6\uFF0C\u81EA\u52A8\u4ECE\u6D88\u606F\u72B6\u6001\u6BB5\u6216\u5B9E\u65F6\u53D8\u91CF\u6811\u6E32\u67D3\u539F\u751F\u6298\u53E0\u72B6\u6001\u5361\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: cfgDraft.enableStatusFallback, onChange: (enableStatusFallback) => patchCfg({ enableStatusFallback }) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u542F\u7528\u663E\u793A\u6B63\u5219\u7BA1\u7EBF" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u5BF9 AI \u8F93\u51FA\u6309\u987A\u5E8F\u8FD0\u884C\u5168\u5C40\u663E\u793A\u6B63\u5219\u4E0E\u89D2\u8272\u5361 regex_scripts\uFF0C\u4E14\u81EA\u52A8\u8DF3\u8FC7\u601D\u8003\u94FE\uFF08Reasoning\uFF09\u533A\u5757\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: cfgDraft.enableDisplayRegex, onChange: (enableDisplayRegex) => patchCfg({ enableDisplayRegex }) })] })] })), subTab === 'summary' && cfgDraft && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 14 }, children: [jsxRuntime.jsx(Field, { label: "\u6A21\u578B\u6765\u6E90", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: cfgDraft.summaryLlm.mode, onChange: (e) => patchSummary({ mode: e.target.value === 'custom' ? 'custom' : 'dsh' }), children: [jsxRuntime.jsx("option", { value: "dsh", children: "\u590D\u7528 DSH \u5DF2\u914D\u7F6E\u6A21\u578B" }), jsxRuntime.jsx("option", { value: "custom", children: "\u81EA\u5B9A\u4E49 OpenAI \u517C\u5BB9\u63A5\u53E3" })] }) }), cfgDraft.summaryLlm.mode === 'dsh' ? (jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "DSH \u6A21\u578B\u63D0\u4F9B\u5546", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: cfgDraft.summaryLlm.providerId, onChange: (e) => {
                                        const pid = e.target.value;
                                        const found = providers.find((p) => p.id === pid);
                                        patchSummary({
                                            providerId: pid,
                                            model: found?.models[0] || cfgDraft.summaryLlm.model,
                                        });
                                    }, children: [jsxRuntime.jsx("option", { value: "", children: "\u81EA\u52A8\u9009\u62E9\u9996\u4E2A\u53EF\u7528\u63D0\u4F9B\u5546" }), providers.map((p) => (jsxRuntime.jsxs("option", { value: p.id, children: [p.name, " ", p.hasKey ? '✓' : '(未配密钥)'] }, p.id)))] }) }), jsxRuntime.jsx(Field, { label: "\u6A21\u578B\u540D\u79F0", children: selectedProvider && selectedProvider.models.length > 0 ? (jsxRuntime.jsx("select", { className: "tv3-select", value: cfgDraft.summaryLlm.model, onChange: (e) => patchSummary({ model: e.target.value }), children: selectedProvider.models.map((m) => (jsxRuntime.jsx("option", { value: m, children: m }, m))) })) : (jsxRuntime.jsx("input", { className: "tv3-input", placeholder: "\u4F8B\u5982\uFF1Adeepseek-chat", value: cfgDraft.summaryLlm.model, onChange: (e) => patchSummary({ model: e.target.value }) })) })] })) : (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsx(Field, { label: "Base URL (OpenAI \u517C\u5BB9)", children: jsxRuntime.jsx("input", { className: "tv3-input", placeholder: "https://api.deepseek.com/v1", value: cfgDraft.summaryLlm.baseUrl, onChange: (e) => patchSummary({ baseUrl: e.target.value }) }) }), jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "API Key", hint: "\u7559\u7A7A\u6E05\u7A7A\u5BC6\u94A5\uFF0C\u4FDD\u6301\u539F\u63A9\u7801\u4E0D\u53D8\u5219\u4FDD\u7559\u5DF2\u4FDD\u5B58\u5BC6\u94A5\u3002", children: jsxRuntime.jsx("input", { type: "password", className: "tv3-input", value: cfgDraft.summaryLlm.apiKey, onChange: (e) => patchSummary({ apiKey: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u6A21\u578B\u540D", children: jsxRuntime.jsx("input", { className: "tv3-input", placeholder: "deepseek-chat", value: cfgDraft.summaryLlm.model, onChange: (e) => patchSummary({ model: e.target.value }) }) })] })] })), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u81EA\u52A8\u9636\u6BB5\u6027\u603B\u7ED3\u5267\u60C5\u8BB0\u5FC6" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u6BCF\u9694\u56FA\u5B9A\u8F6E\u6570\u81EA\u52A8\u63D0\u70BC\u5267\u60C5\u8981\u70B9\uFF0C\u4E5F\u53EF\u5728\u53F3\u4FA7\u8FB9\u680F\u624B\u52A8\u89E6\u53D1\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: cfgDraft.summaryLlm.autoSummary, onChange: (autoSummary) => patchSummary({ autoSummary }) })] }), cfgDraft.summaryLlm.autoSummary && (jsxRuntime.jsx(Field, { label: "\u81EA\u52A8\u603B\u7ED3\u95F4\u9694\uFF08\u5BF9\u8BDD\u8F6E\u6570\uFF09", children: jsxRuntime.jsx("input", { type: "number", min: 4, max: 60, className: "tv3-input", style: { width: 140 }, value: cfgDraft.summaryLlm.autoSummaryInterval, onChange: (e) => patchSummary({ autoSummaryInterval: Math.max(4, Number(e.target.value) || 12) }) }) })), jsxRuntime.jsx(Field, { label: "\u81EA\u5B9A\u4E49\u603B\u7ED3\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF08\u53EF\u9009\uFF09", hint: "\u7559\u7A7A\u5219\u4F7F\u7528\u5185\u7F6E RP \u524D\u60C5\u63D0\u8981\u6A21\u677F\uFF1B\u53EF\u81EA\u5B9A\u4E49\u6458\u8981\u98CE\u683C\u3001\u5B57\u6570\u6216\u91CD\u70B9\u5173\u6CE8\u7684\u5267\u60C5\u8981\u7D20\u3002", children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 4, placeholder: "\u7559\u7A7A\u4F7F\u7528\u9ED8\u8BA4\u63D0\u793A\u8BCD\u2026", value: cfgDraft.summaryLlm.customPrompt ?? '', onChange: (e) => patchSummary({ customPrompt: e.target.value }) }) })] })), subTab === 'comfyui' && cfgDraft && (jsxRuntime.jsx(ComfyUiSettingsPanel, { comfy: cfgDraft.comfyui, onPatch: patchComfy, dirty: cfgDirty, onSaveNow: handleSaveCfg })), subTab === 'extensions' && jsxRuntime.jsx(ExtensionsPanel, {}), subTab === 'integration' && (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-card", style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { style: { minWidth: 0, flex: '1 1 320px' }, children: [jsxRuntime.jsxs("h4", { className: "tv3-card-title", children: [jsxRuntime.jsx("span", { children: "DSH\u300C\u9152\u9986\u6A21\u5F0F\u300DAgent \u9884\u8BBE" }), jsxRuntime.jsx(Badge, { tone: "success", children: "\u5DF2\u968F\u63D2\u4EF6\u5185\u7F6E\uFF08\u5378\u8F7D\u96F6\u6B8B\u7559\uFF09" })] }), jsxRuntime.jsx("p", { className: "tv3-card-sub", style: { marginTop: 6, lineHeight: 1.55 }, children: "v3 \u7684\u9152\u9986\u6A21\u5F0F\u9884\u8BBE\u76F4\u63A5\u58F0\u660E\u5728\u63D2\u4EF6\u5305\u81EA\u8EAB\u5185\uFF08\u5E76\u81EA\u52A8\u5C4F\u853D\u5197\u4F59\u8FD0\u884C\u65F6\u4E0A\u4E0B\u6587\u4E0E\u5DE5\u5177\uFF09\uFF0C\u505C\u7528\u6216\u5378\u8F7D\u63D2\u4EF6\u65F6\u4F1A\u81EA\u52A8\u4ECE DSH \u9884\u8BBE\u754C\u9762\u5B8C\u5168\u79FB\u9664\uFF1B\u5199\u4F5C\u9884\u8BBE\u59CB\u7EC8\u72EC\u7ACB\u7BA1\u7406\u5728\u9152\u9986\u5185\u90E8\u3002" })] }), jsxRuntime.jsx("div", { className: "tv3-row", style: { flexShrink: 0 }, children: hasLegacyResidue ? (jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", loading: cleaningLegacyPresets, onClick: () => void handleCleanLegacyDshPresets(), children: ["\u6E05\u7406\u65E7\u7248 v2 \u6B8B\u7559\uFF08", legacyDshPresetCount + legacySkillNames.length, " \u9879\uFF09"] })) : (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [jsxRuntime.jsx(Badge, { tone: "neutral", children: "\u65E0\u65E7\u7248\u6B8B\u7559" }), jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", loading: recheckingLegacy, onClick: () => void handleRecheckLegacyPresets(), children: [jsxRuntime.jsx(IconRefresh, { size: 13 }), jsxRuntime.jsx("span", { children: "\u91CD\u65B0\u68C0\u6D4B" })] })] })) })] }), hasLegacyResidue && (jsxRuntime.jsx("div", { className: "tv3-banner tv3-banner-warn", children: jsxRuntime.jsxs("span", { children: ["\u68C0\u6D4B\u5230\u65E7\u7248 v2 \u6B8B\u7559\uFF1A", [
                                            legacyDshPresetCount > 0 ? `DSH profile 预设受管块 ${legacyDshPresetCount} 处` : '',
                                            legacySkillNames.length > 0 ? `旧版 Skill（${legacySkillNames.join('、')}）` : '',
                                        ]
                                            .filter(Boolean)
                                            .join('；'), "\u3002\u5378\u8F7D\u65E7\u63D2\u4EF6\u4E0D\u4F1A\u81EA\u52A8\u5220\u9664\uFF0C\u70B9\u51FB\u4E0A\u65B9\u6309\u94AE\u5373\u53EF\u81EA\u52A8\u5907\u4EFD\u5E76\u5B89\u5168\u6E05\u7406\u3002"] }) }))] }), jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsxs("h4", { className: "tv3-card-title", children: [jsxRuntime.jsx("span", { children: "\u4ECE\u65E7\u7248 dsh-tavern / muv \u4E00\u952E\u8FC1\u79FB\u6570\u636E" }), bootstrap?.config.legacyImportedAt ? (jsxRuntime.jsx(Badge, { tone: "success", children: "\u5DF2\u5904\u7406" })) : bootstrap?.legacyDetected ? (jsxRuntime.jsx(Badge, { tone: "warn", children: "\u68C0\u6D4B\u5230\u65E7\u7248\u6570\u636E" })) : null] }), jsxRuntime.jsx("p", { className: "tv3-card-sub", children: "\u53EA\u8BFB\u5BFC\u5165\u65E7\u7248\u89D2\u8272\u5361\u3001\u4E16\u754C\u4E66\u3001\u5199\u4F5C\u6A21\u5757\u4E0E\u663E\u793A\u6B63\u5219\u5230 v3 \u7EDF\u4E00\u76EE\u5F55\uFF0C\u4E0D\u5220\u9664\u539F\u76EE\u5F55\u6570\u636E\u3002" })] }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", loading: migrating, onClick: () => void handleMigrateLegacy(), children: [jsxRuntime.jsx(IconRefresh, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5F00\u59CB\u8FC1\u79FB" })] })] }), migrateResult && (jsxRuntime.jsx("div", { className: "tv3-banner tv3-banner-brand", style: { marginTop: 12 }, children: jsxRuntime.jsxs("div", { children: ["\u8FC1\u79FB\u5B8C\u6210\uFF1A\u89D2\u8272\u5361 ", migrateResult.cardsImported, " \u5F20 \u00B7 \u4E16\u754C\u4E66", ' ', migrateResult.worldbooksImported, " \u672C \u00B7 \u5199\u4F5C\u9884\u8BBE ", migrateResult.presetsImported, " \u5957 \u00B7 \u73A9\u5BB6\u4EBA\u8BBE ", migrateResult.personasImported, " \u4E2A \u00B7 \u6B63\u5219 ", migrateResult.regexImported, " \u6761\u3002", migrateResult.notes.length > 0 && (jsxRuntime.jsx("div", { style: { marginTop: 4 }, children: migrateResult.notes.join('；') }))] }) }))] }), jsxRuntime.jsx(BundleSyncCard, {}), jsxRuntime.jsx("div", { className: "tv3-card", children: jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsx("h4", { className: "tv3-card-title", children: "\u517C\u5BB9\u65E7\u7248\u5168\u91CF\u5907\u4EFD" }), jsxRuntime.jsx("p", { className: "tv3-card-sub", children: "\u5FEB\u901F\u4E0B\u8F7D\u539F\u59CB JSON \u5907\u4EFD\u5FEB\u7167\uFF08\u4E0E\u4E0A\u65B9\u8DE8\u7AEF\u7D20\u6750\u5305\u683C\u5F0F\u5B8C\u5168\u4E92\u901A\uFF09\u3002" })] }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => void handleDownloadBackup(), children: [jsxRuntime.jsx(IconDownload, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5BFC\u51FA\u5168\u91CF\u5907\u4EFD JSON" })] })] }) })] })), jsxRuntime.jsx(DirtyBar, { dirty: cfgDirty, saving: cfgSaving, onSave: () => void handleSaveCfg(), onReset: () => {
                    if (config)
                        setCfgDraft(JSON.parse(JSON.stringify(config)));
                    setCfgDirty(false);
                } })] }));
}

/**
 * Layer 1 — Pure Inspector & Diagnostics Engine (zero Node FS / zero DOM).
 *
 * Powers the v3.4.0 Request, Worldbook, EJS & Regex Debugging Lab:
 *  - `summarizeRewriteRequest`: compacts live rewritten LLM requests into bounded traces
 *  - `traceWorldbookSelection`: explains why every lore entry was kept, evicted, or missed
 *  - `traceRegexRules`: step-by-step regex hit/skip/diff/artifact tracer
 */
/**
 * Trace every worldbook entry's fate (constant, keyword, full, evicted-max, evicted-chars, missed,
 * disabled, skipped-initvar) plus EJS evaluation impact, mirroring `selectWorldbookEntries()`.
 */
function traceWorldbookSelection(books, recentText, overrideMode = 'inherit', maxChars = 96_000, options = {}, ejsCtx) {
    const haystackRaw = stripScanNoise(String(recentText || ''));
    const haystack = haystackRaw.toLowerCase();
    const maxEntries = Number.isFinite(options.maxEntries)
        ? Math.max(0, Math.round(options.maxEntries))
        : 12;
    const scanDepth = Number.isFinite(options.depth) ? Math.max(0, Math.round(options.depth)) : 2;
    const userOnly = options.userOnly === true;
    const constantCandidates = [];
    const keywordCandidates = [];
    const staticItems = [];
    let totalEntries = 0;
    const makeItem = (book, entry, status, matchedKeys) => {
        const rawContent = entry.content || '';
        const hasEjs = /<%[\s\S]*?%>/.test(rawContent);
        const rendered = hasEjs && ejsCtx ? evaluateEjsTemplate(rawContent, ejsCtx) : rawContent;
        const ejsChanged = hasEjs && rendered !== rawContent;
        const singleLine = rendered.replace(/\s+/g, ' ').trim();
        return {
            bookId: book.id,
            bookName: book.name,
            entryId: entry.id,
            entryName: entry.name,
            order: entry.order,
            position: entry.position === 'before' ? 'before' : 'after',
            constant: entry.constant,
            status,
            matchedKeys,
            chars: rendered.length,
            hasEjs,
            ejsChanged,
            preview: singleLine.length > 160 ? `${singleLine.slice(0, 160)}…` : singleLine,
        };
    };
    for (const book of books) {
        if (!book)
            continue;
        const effectiveMode = overrideMode === 'inherit' ? book.triggerMode : overrideMode;
        for (const entry of book.entries) {
            totalEntries++;
            if (!book.enabled || !entry.enabled || !entry.content.trim()) {
                staticItems.push(makeItem(book, entry, 'disabled', []));
                continue;
            }
            if (/^\[initvar\]/i.test(entry.name.trim())) {
                staticItems.push(makeItem(book, entry, 'skipped-initvar', []));
                continue;
            }
            if (effectiveMode === 'full') {
                constantCandidates.push({ book, entry, kind: 'full', matchedKeys: [] });
            }
            else if (entry.constant) {
                constantCandidates.push({ book, entry, kind: 'constant', matchedKeys: [] });
            }
            else if (entry.keys.length > 0 && haystack.length > 0) {
                const matchedPrimary = entry.keys.filter((kw) => kw && haystack.includes(kw.toLowerCase()));
                if (matchedPrimary.length > 0) {
                    if (entry.selective && entry.secondaryKeys && entry.secondaryKeys.length > 0) {
                        const matchedSecondary = entry.secondaryKeys.filter((kw) => kw && haystack.includes(kw.toLowerCase()));
                        if (matchedSecondary.length > 0) {
                            keywordCandidates.push({
                                book,
                                entry,
                                kind: 'keyword',
                                matchedKeys: [...matchedPrimary, ...matchedSecondary],
                            });
                        }
                        else {
                            staticItems.push(makeItem(book, entry, 'missed', matchedPrimary));
                        }
                    }
                    else {
                        keywordCandidates.push({ book, entry, kind: 'keyword', matchedKeys: matchedPrimary });
                    }
                }
                else {
                    staticItems.push(makeItem(book, entry, 'missed', []));
                }
            }
            else {
                staticItems.push(makeItem(book, entry, 'missed', []));
            }
        }
    }
    constantCandidates.sort((a, b) => a.entry.order - b.entry.order);
    keywordCandidates.sort((a, b) => a.entry.order - b.entry.order);
    let kept;
    const evictedMax = [];
    if (maxEntries > 0) {
        const keptConst = constantCandidates;
        const remaining = constantCandidates.length < maxEntries
            ? maxEntries - constantCandidates.length
            : Math.min(maxEntries, 6);
        const keptKw = remaining > 0 ? keywordCandidates.slice(0, remaining) : [];
        evictedMax.push(...keywordCandidates.slice(remaining));
        kept = [...keptConst, ...keptKw].sort((a, b) => a.entry.order - b.entry.order);
    }
    else {
        kept = [...constantCandidates, ...keywordCandidates].sort((a, b) => a.entry.order - b.entry.order);
    }
    // Allocate `maxChars` budget to embedded card worldbooks first, mirroring `selectWorldbookEntries()`
    const budgetQueue = [
        ...kept.filter((c) => c.book.source === 'embedded').sort((a, b) => a.entry.order - b.entry.order),
        ...kept.filter((c) => c.book.source !== 'embedded').sort((a, b) => a.entry.order - b.entry.order),
    ];
    const finalItems = [];
    let usedChars = 0;
    let includedCount = 0;
    for (const cand of budgetQueue) {
        if (usedChars + cand.entry.content.length <= maxChars || includedCount === 0) {
            usedChars += cand.entry.content.length;
            includedCount++;
            finalItems.push(makeItem(cand.book, cand.entry, cand.kind, cand.matchedKeys));
        }
        else {
            finalItems.push(makeItem(cand.book, cand.entry, 'evicted-chars', cand.matchedKeys));
        }
    }
    for (const cand of evictedMax) {
        finalItems.push(makeItem(cand.book, cand.entry, 'evicted-max', cand.matchedKeys));
    }
    finalItems.push(...staticItems);
    const compactHaystack = haystackRaw.replace(/\s+/g, ' ').trim();
    return {
        haystackChars: haystackRaw.length,
        haystackPreview: compactHaystack.length > 260 ? `${compactHaystack.slice(0, 260)}…` : compactHaystack,
        scanDepth,
        userOnly,
        maxEntries,
        includedCount,
        totalEntries,
        items: finalItems,
    };
}

/**
 * Layer 1 — Pure Worldbook Conflict & Trigger Heatmap Analyzer.
 *
 * Zero Node / DOM dependencies. Analyzes a Worldbook (single or multi-book) for:
 *  - Exact duplicate keywords shared across enabled entries
 *  - Dead entries (enabled, non-constant, zero keys — unreachable in keyword mode)
 *  - Overly broad single-character keywords prone to accidental triggers
 *  - Constant-entry quota pressure against `maxEntries`
 *  - Live trigger heatmap classification (constant / keyword / full / evicted / missed / disabled)
 */
const INITVAR_NAME_RE = /^\[initvar\]/i;
function analyzeWorldbookHealth(book, options = {}) {
    const maxEntries = typeof options.maxEntries === 'number' && Number.isFinite(options.maxEntries) && options.maxEntries > 0
        ? Math.round(options.maxEntries)
        : 12;
    const testText = typeof options.testText === 'string' ? options.testText : '';
    const entries = Array.isArray(book.entries) ? book.entries : [];
    const enabledList = entries.filter((e) => e.enabled && !INITVAR_NAME_RE.test(e.name.trim()));
    const constantList = enabledList.filter((e) => e.constant);
    const keywordList = enabledList.filter((e) => !e.constant);
    // 1. Keyword conflict map & dead/broad checks
    const keyOwners = new Map();
    const deadIds = new Set();
    const broadEntryIds = new Set();
    const broadKeysSeen = new Set();
    for (const entry of enabledList) {
        const cleanKeys = (entry.keys || []).map((k) => k.trim()).filter(Boolean);
        if (!entry.constant && cleanKeys.length === 0) {
            deadIds.add(entry.id);
        }
        const seenInEntry = new Set();
        for (const rawKey of cleanKeys) {
            const norm = rawKey.toLowerCase();
            if (seenInEntry.has(norm))
                continue;
            seenInEntry.add(norm);
            const existing = keyOwners.get(norm);
            if (existing) {
                existing.entries.push({ id: entry.id, name: entry.name || entry.id });
            }
            else {
                keyOwners.set(norm, { display: rawKey, entries: [{ id: entry.id, name: entry.name || entry.id }] });
            }
            if (rawKey.length === 1 && !broadKeysSeen.has(norm)) {
                broadKeysSeen.add(norm);
                broadEntryIds.add(entry.id);
            }
        }
    }
    const conflicts = [];
    const conflictedEntryIds = new Set();
    for (const owner of keyOwners.values()) {
        if (owner.entries.length >= 2) {
            conflicts.push({ keyword: owner.display, entries: owner.entries });
            for (const e of owner.entries)
                conflictedEntryIds.add(e.id);
        }
    }
    const risks = [];
    if (constantList.length > maxEntries) {
        risks.push({
            kind: 'constant-quota',
            severity: 'warn',
            message: `常驻蓝灯词条（${constantList.length} 条）超过默认单次上限（${maxEntries} 条）；插件会自动全量保留蓝灯词条并额外保底 ${Math.min(maxEntries, 6)} 条绿灯槽位，若需更多绿灯可调大世界书单次上限。`,
            entryIds: constantList.map((e) => e.id),
        });
    }
    else if (constantList.length >= Math.ceil(maxEntries * 0.75) && keywordList.length > 0) {
        risks.push({
            kind: 'constant-quota',
            severity: 'info',
            message: `常驻蓝灯词条已占满 ${constantList.length}/${maxEntries} 配额，剩余绿灯触发空间仅 ${maxEntries - constantList.length} 条。`,
            entryIds: constantList.map((e) => e.id),
        });
    }
    if (deadIds.size > 0 && book.triggerMode === 'keyword') {
        const deadNames = entries
            .filter((e) => deadIds.has(e.id))
            .slice(0, 4)
            .map((e) => e.name || e.id);
        risks.push({
            kind: 'dead-entry',
            severity: 'warn',
            message: `有 ${deadIds.size} 条已启用词条既非常驻又未填关键词（${deadNames.join('、')}${deadIds.size > 4 ? '…' : ''}），在关键词模式下永远不会被触发。`,
            entryIds: Array.from(deadIds),
        });
    }
    for (const conflict of conflicts.slice(0, 8)) {
        risks.push({
            kind: 'duplicate-key',
            severity: 'warn',
            message: `关键词「${conflict.keyword}」同时命中 ${conflict.entries.length} 条词条（${conflict.entries.map((e) => e.name).join(' / ')}），可能争抢注入配额。`,
            entryIds: conflict.entries.map((e) => e.id),
        });
    }
    if (broadKeysSeen.size > 0) {
        risks.push({
            kind: 'broad-key',
            severity: 'info',
            message: `存在 ${broadKeysSeen.size} 个单字关键词（${Array.from(broadKeysSeen).slice(0, 6).join('、')}），容易在无关对话中误触发。`,
            entryIds: Array.from(broadEntryIds),
        });
    }
    // 2. Live trigger trace for heatmap
    const virtualBook = { ...book, enabled: true };
    const trace = traceWorldbookSelection([virtualBook], testText, 'inherit', 96000, { maxEntries, depth: 2, userOnly: false });
    const traceById = new Map(trace.items.map((item) => [item.entryId, item]));
    const totalChars = enabledList.reduce((sum, e) => sum + (e.content || '').length, 0);
    const cells = entries.map((entry) => {
        const traced = traceById.get(entry.id);
        const chars = (entry.content || '').length;
        return {
            entryId: entry.id,
            entryName: entry.name || '未命名词条',
            order: entry.order,
            position: entry.position === 'before' ? 'before' : 'after',
            enabled: entry.enabled,
            constant: entry.constant,
            keysCount: (entry.keys || []).filter((k) => k.trim()).length,
            chars,
            charSharePct: totalChars > 0 && entry.enabled ? Math.round((chars / totalChars) * 100) : 0,
            status: traced?.status ?? (entry.enabled ? 'missed' : 'disabled'),
            matchedKeys: traced?.matchedKeys ?? [],
            hasConflict: conflictedEntryIds.has(entry.id),
            isDead: deadIds.has(entry.id),
        };
    });
    const evictedCount = cells.filter((c) => c.status === 'evicted-max' || c.status === 'evicted-chars').length;
    return {
        totalEntries: entries.length,
        enabledEntries: enabledList.length,
        constantEntries: constantList.length,
        keywordEntries: keywordList.length,
        deadEntries: deadIds.size,
        totalChars,
        estimatedTokens: estimateTokens(enabledList.map((e) => e.content).join('\n')),
        maxEntries,
        constantQuotaPct: Math.min(100, Math.round((constantList.length / maxEntries) * 100)),
        conflicts,
        risks,
        cells,
        triggeredCount: trace.includedCount,
        evictedCount,
    };
}

const CELL_STATUS_META = {
    constant: { label: '蓝灯常驻', cls: 'tv3-hm-constant' },
    keyword: { label: '绿灯命中', cls: 'tv3-hm-hit' },
    full: { label: '全量注入', cls: 'tv3-hm-hit' },
    'evicted-max': { label: '超条数淘汰', cls: 'tv3-hm-evicted' },
    'evicted-chars': { label: '超字数淘汰', cls: 'tv3-hm-evicted' },
    missed: { label: '待触发', cls: 'tv3-hm-idle' },
    disabled: { label: '已停用', cls: 'tv3-hm-disabled' },
    'skipped-initvar': { label: '初始变量', cls: 'tv3-hm-disabled' },
};
function WorldbookHeatmapPanel({ book, maxEntries, onSelectEntry, onFilterKeyword, }) {
    const [testText, setTestText] = react.useState('');
    const report = react.useMemo(() => analyzeWorldbookHealth(book, { maxEntries, testText }), [book, maxEntries, testText]);
    const warnCount = report.risks.filter((r) => r.severity === 'warn').length;
    return (jsxRuntime.jsx(CollapsibleCard, { title: "\u89E6\u53D1\u70ED\u529B\u56FE\u4E0E\u51B2\u7A81\u4F53\u68C0", defaultOpen: warnCount > 0, badge: jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsxs(Badge, { tone: "brand", children: ["\u84DD\u706F ", report.constantEntries] }), jsxRuntime.jsxs(Badge, { tone: "neutral", children: ["\u7EFF\u706F ", report.keywordEntries] }), jsxRuntime.jsxs(Badge, { tone: "neutral", children: ["~", report.estimatedTokens, " tokens"] }), warnCount > 0 ? (jsxRuntime.jsxs(Badge, { tone: "warn", children: [warnCount, " \u9879\u51B2\u7A81/\u98CE\u9669"] })) : (jsxRuntime.jsx(Badge, { tone: "success", children: "\u4F53\u68C0\u5065\u5EB7" }))] }), children: jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: { flexWrap: 'wrap', gap: 8 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 8, fontSize: 12 }, children: [jsxRuntime.jsxs("span", { className: "tv3-hm-legend", children: [jsxRuntime.jsx("span", { className: "tv3-hm-dot tv3-hm-constant" }), "\u5E38\u9A7B (", report.constantEntries, ")"] }), jsxRuntime.jsxs("span", { className: "tv3-hm-legend", children: [jsxRuntime.jsx("span", { className: "tv3-hm-dot tv3-hm-hit" }), "\u547D\u4E2D (", report.triggeredCount, ")"] }), jsxRuntime.jsxs("span", { className: "tv3-hm-legend", children: [jsxRuntime.jsx("span", { className: "tv3-hm-dot tv3-hm-evicted" }), "\u914D\u989D\u6DD8\u6C70 (", report.evictedCount, ")"] }), jsxRuntime.jsxs("span", { className: "tv3-hm-legend", children: [jsxRuntime.jsx("span", { className: "tv3-hm-dot tv3-hm-risk" }), "\u51B2\u7A81/\u6B7B\u8BCD\u6761"] })] }), jsxRuntime.jsxs("span", { className: "tv3-field-hint", style: { margin: 0 }, children: ["\u5E38\u9A7B\u914D\u989D\u5360\u7528 ", report.constantEntries, "/", report.maxEntries, "\uFF08", report.constantQuotaPct, "%\uFF09\u00B7 \u70B9\u51FB\u4EFB\u610F\u70ED\u529B\u683C\u76F4\u8FBE\u8BCD\u6761"] })] }), jsxRuntime.jsx(Field, { label: "\u5B9E\u65F6\u89E6\u53D1\u6A21\u62DF", hint: "\u8F93\u5165\u4E00\u53E5\u73A9\u5BB6\u5BF9\u8BDD\u6216\u5173\u952E\u8BCD\uFF0C\u70ED\u529B\u56FE\u5373\u65F6\u9AD8\u4EAE\u5C06\u547D\u4E2D\u7684\u7EFF\u706F\u8BCD\u6761\u4E0E\u88AB\u914D\u989D\u6DD8\u6C70\u7684\u8BCD\u6761\u3002", children: jsxRuntime.jsxs("div", { className: "tv3-row", style: { gap: 6 }, children: [jsxRuntime.jsx("input", { className: "tv3-input", style: { flex: 1 }, placeholder: "\u8F93\u5165\u6D4B\u8BD5\u5BF9\u8BDD\u6587\u672C\uFF08\u5982\uFF1A\u4E3B\u89D2\u6765\u5230\u9752\u4E91\u5B97\u5927\u6BBF\uFF0C\u53D6\u51FA\u7075\u77F3\u2026\uFF09", value: testText, onChange: (e) => setTestText(e.target.value) }), testText && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => setTestText(''), children: "\u6E05\u7A7A" }))] }) }), report.cells.length > 0 && (jsxRuntime.jsx("div", { className: "tv3-hm-grid", children: report.cells.map((cell) => {
                        const meta = CELL_STATUS_META[cell.status] ?? CELL_STATUS_META.missed;
                        const hasIssue = cell.hasConflict || cell.isDead;
                        const titleLines = [
                            `${cell.entryName}（#${cell.order} · ${cell.position === 'before' ? '前置' : '后置'}）`,
                            `状态：${meta.label}`,
                            `字数：${cell.chars} 字（占启用总字数 ${cell.charSharePct}%）`,
                            cell.matchedKeys.length > 0 ? `命中关键词：${cell.matchedKeys.join('、')}` : '',
                            cell.hasConflict ? '⚠ 含重复关键词冲突' : '',
                            cell.isDead ? '⚠ 死词条：未填关键词且非常驻' : '',
                        ]
                            .filter(Boolean)
                            .join('\n');
                        return (jsxRuntime.jsxs("button", { type: "button", className: `tv3-hm-cell ${meta.cls} ${hasIssue ? 'tv3-hm-cell-issue' : ''}`, title: titleLines, onClick: () => onSelectEntry(cell.entryId), children: [jsxRuntime.jsx("span", { className: "tv3-hm-cell-name", children: cell.entryName }), jsxRuntime.jsxs("span", { className: "tv3-hm-cell-meta", children: ["#", cell.order, " \u00B7 ", cell.chars, "\u5B57", cell.matchedKeys.length > 0 ? ` · 命中:${cell.matchedKeys[0]}` : ''] })] }, cell.entryId));
                    }) })), report.risks.length > 0 && (jsxRuntime.jsx("div", { style: { display: 'flex', flexDirection: 'column', gap: 6 }, children: report.risks.map((risk, idx) => (jsxRuntime.jsxs("div", { className: `tv3-banner ${risk.severity === 'warn' ? 'tv3-banner-warn' : 'tv3-banner-brand'} tv3-row-between`, style: { padding: '8px 10px', fontSize: 12 }, children: [jsxRuntime.jsxs("div", { className: "tv3-row", style: { alignItems: 'flex-start', gap: 6 }, children: [jsxRuntime.jsx(IconAlert, { size: 14, style: { flexShrink: 0, marginTop: 2 } }), jsxRuntime.jsx("span", { children: risk.message })] }), risk.kind === 'duplicate-key' && (jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", onClick: () => {
                                    const match = risk.message.match(/「([^」]+)」/);
                                    if (match?.[1])
                                        onFilterKeyword(match[1]);
                                }, children: "\u7B5B\u9009\u51B2\u7A81\u8BCD\u6761" }))] }, `${risk.kind}-${idx}`))) }))] }) }));
}

function WorldbooksTab() {
    const { bootstrap } = useBootstrap();
    const books = bootstrap?.worldbooks ?? [];
    const [selectedId, setSelectedId] = react.useState(null);
    const [draft, setDraft] = react.useState(null);
    const [entryQuery, setEntryQuery] = react.useState('');
    const [editingEntryId, setEditingEntryId] = react.useState(null);
    const [dirty, setDirty] = react.useState(false);
    const [saving, setSaving] = react.useState(false);
    const [togglingIds, setTogglingIds] = react.useState({});
    const [togglingEntryIds, setTogglingEntryIds] = react.useState({});
    const selectedBook = react.useMemo(() => (selectedId ? books.find((b) => b.id === selectedId) ?? null : null), [books, selectedId]);
    react.useEffect(() => {
        if (!selectedId) {
            setDraft(null);
            setDirty(false);
            setEditingEntryId(null);
            return;
        }
        const found = books.find((b) => b.id === selectedId) ?? null;
        if (found) {
            setDraft(JSON.parse(JSON.stringify(found)));
            setDirty(false);
            setEntryQuery('');
            setEditingEntryId(null);
        }
        else {
            setDraft(null);
            setDirty(false);
            setEditingEntryId(null);
        }
        // Only reset draft/search when switching which worldbook is opened
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedId]);
    const globalBooks = react.useMemo(() => books.filter((b) => b.source !== 'embedded'), [books]);
    const embeddedBooks = react.useMemo(() => books.filter((b) => b.source === 'embedded'), [books]);
    const patchDraft = (patch) => {
        setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
        setDirty(true);
    };
    const updateEntry = (entryId, patch) => {
        setDraft((prev) => {
            if (!prev)
                return prev;
            return {
                ...prev,
                entries: prev.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e)),
            };
        });
        setDirty(true);
    };
    const handleAddEntry = () => {
        if (!draft)
            return;
        const newEntry = {
            id: `wb-e-${Date.now().toString(36)}`,
            name: `新词条 ${draft.entries.length + 1}`,
            keys: [],
            secondaryKeys: [],
            content: '',
            enabled: true,
            constant: false,
            order: draft.entries.length * 10,
            position: 'after',
        };
        patchDraft({ entries: [newEntry, ...draft.entries] });
        setEditingEntryId(newEntry.id);
    };
    const handleDeleteEntry = (entryId) => {
        if (!draft)
            return;
        patchDraft({ entries: draft.entries.filter((e) => e.id !== entryId) });
        if (editingEntryId === entryId)
            setEditingEntryId(null);
    };
    const handleImport = async (payload) => {
        if (!payload.jsonText) {
            tavernStore.toast('请选择 SillyTavern 世界书 JSON 文件', 'err');
            return;
        }
        try {
            const imported = await api.importWorldbook(payload.jsonText, payload.fileName.replace(/\.json$/i, ''));
            await tavernStore.refreshAll();
            tavernStore.toast(`已导入 ${imported.length} 本世界书`, 'ok');
            if (imported[0]?.id)
                setSelectedId(imported[0].id);
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '导入世界书失败', 'err');
        }
    };
    const handleCreate = async () => {
        try {
            const created = await api.createWorldbook({
                name: '新世界书',
                enabled: true,
                triggerMode: 'keyword',
                source: 'global',
                entries: [],
            });
            await tavernStore.refreshAll();
            setSelectedId(created.id);
            tavernStore.toast('已新建世界书', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '新建失败', 'err');
        }
    };
    const handleToggleQuick = async (book, enabled) => {
        if (togglingIds[book.id])
            return;
        const prevEnabled = book.enabled;
        setTogglingIds((prev) => ({ ...prev, [book.id]: true }));
        tavernStore.patchWorldbookMeta(book.id, { enabled });
        setDraft((prev) => (prev && prev.id === book.id ? { ...prev, enabled } : prev));
        try {
            const updated = await api.updateWorldbookMeta(book.id, { enabled });
            tavernStore.patchWorldbookMeta(updated.id, {
                name: updated.name,
                description: updated.description,
                enabled: updated.enabled,
                triggerMode: updated.triggerMode,
                updatedAt: updated.updatedAt,
            });
            setDraft((prev) => prev && prev.id === updated.id
                ? { ...prev, enabled: updated.enabled, updatedAt: updated.updatedAt }
                : prev);
            tavernStore.toast(updated.enabled ? `已启用世界书「${updated.name}」` : `已关闭世界书「${updated.name}」`, 'ok');
        }
        catch (err) {
            tavernStore.patchWorldbookMeta(book.id, { enabled: prevEnabled });
            setDraft((prev) => (prev && prev.id === book.id ? { ...prev, enabled: prevEnabled } : prev));
            tavernStore.toast(err instanceof Error ? err.message : '更新世界书状态失败', 'err');
        }
        finally {
            setTogglingIds((prev) => {
                const next = { ...prev };
                delete next[book.id];
                return next;
            });
        }
    };
    const handleChangeTriggerMode = async (mode) => {
        if (!draft)
            return;
        if (dirty) {
            patchDraft({ triggerMode: mode });
            return;
        }
        const bookId = draft.id;
        const prevMode = draft.triggerMode;
        setDraft((prev) => (prev && prev.id === bookId ? { ...prev, triggerMode: mode } : prev));
        tavernStore.patchWorldbookMeta(bookId, { triggerMode: mode });
        try {
            const updated = await api.updateWorldbookMeta(bookId, { triggerMode: mode });
            tavernStore.patchWorldbookMeta(updated.id, {
                triggerMode: updated.triggerMode,
                updatedAt: updated.updatedAt,
            });
            tavernStore.toast(updated.triggerMode === 'full' ? '已切换为全量注入模式' : '已切换为关键词触发模式', 'ok');
        }
        catch (err) {
            setDraft((prev) => (prev && prev.id === bookId ? { ...prev, triggerMode: prevMode } : prev));
            tavernStore.patchWorldbookMeta(bookId, { triggerMode: prevMode });
            tavernStore.toast(err instanceof Error ? err.message : '切换触发模式失败', 'err');
        }
    };
    const handleToggleEntryFlag = async (entry, patch) => {
        if (!draft || !selectedBook)
            return;
        const existsOnServer = selectedBook.entries.some((e) => e.id === entry.id);
        if (!existsOnServer) {
            updateEntry(entry.id, patch);
            return;
        }
        const key = `${draft.id}:${entry.id}`;
        if (togglingEntryIds[key])
            return;
        const bookId = draft.id;
        const rollback = {};
        if (patch.enabled !== undefined)
            rollback.enabled = entry.enabled;
        if (patch.constant !== undefined)
            rollback.constant = entry.constant;
        setTogglingEntryIds((prev) => ({ ...prev, [key]: true }));
        setDraft((prev) => prev && prev.id === bookId
            ? { ...prev, entries: prev.entries.map((e) => (e.id === entry.id ? { ...e, ...patch } : e)) }
            : prev);
        tavernStore.patchWorldbookEntry(bookId, entry.id, patch);
        try {
            const res = await api.updateWorldbookEntry(bookId, entry.id, patch);
            tavernStore.patchWorldbookEntry(res.worldbookId, res.entry.id, res.entry, res.updatedAt);
            setDraft((prev) => prev && prev.id === res.worldbookId
                ? {
                    ...prev,
                    updatedAt: res.updatedAt,
                    entries: prev.entries.map((e) => e.id === res.entry.id
                        ? {
                            ...e,
                            ...(patch.enabled !== undefined ? { enabled: res.entry.enabled } : {}),
                            ...(patch.constant !== undefined ? { constant: res.entry.constant } : {}),
                        }
                        : e),
                }
                : prev);
        }
        catch (err) {
            setDraft((prev) => prev && prev.id === bookId
                ? {
                    ...prev,
                    entries: prev.entries.map((e) => (e.id === entry.id ? { ...e, ...rollback } : e)),
                }
                : prev);
            tavernStore.patchWorldbookEntry(bookId, entry.id, rollback);
            tavernStore.toast(err instanceof Error ? err.message : '更新词条状态失败', 'err');
        }
        finally {
            setTogglingEntryIds((prev) => {
                const next = { ...prev };
                delete next[key];
                return next;
            });
        }
    };
    const handleSave = async () => {
        if (!draft)
            return;
        setSaving(true);
        try {
            const updated = await api.updateWorldbook(draft.id, {
                name: draft.name.trim() || '未命名世界书',
                description: draft.description,
                enabled: draft.enabled,
                triggerMode: draft.triggerMode,
                entries: draft.entries,
            });
            tavernStore.upsertWorldbook(updated);
            setDraft(JSON.parse(JSON.stringify(updated)));
            setDirty(false);
            tavernStore.toast('世界书已保存', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存失败', 'err');
        }
        finally {
            setSaving(false);
        }
    };
    const handleDeleteBook = async (book) => {
        if (!window.confirm(`确定删除世界书「${book.name}」？`))
            return;
        try {
            await api.deleteWorldbook(book.id);
            setSelectedId(null);
            await tavernStore.refreshAll();
            tavernStore.toast(`已删除「${book.name}」`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
        }
    };
    // ── Drill-in Entry Editor ────────────────────────────────────────────────
    if (draft && selectedBook) {
        const q = entryQuery.trim().toLowerCase();
        const visibleEntries = q
            ? draft.entries.filter((e) => e.name.toLowerCase().includes(q) ||
                e.keys.some((k) => k.toLowerCase().includes(q)) ||
                e.content.toLowerCase().includes(q))
            : draft.entries;
        return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", onClick: () => {
                                        if (dirty && !window.confirm('当前存在未保存更改，确定放弃并返回列表？'))
                                            return;
                                        setSelectedId(null);
                                    }, children: [jsxRuntime.jsx(IconChevron, { size: 15, dir: "left" }), jsxRuntime.jsx("span", { children: "\u8FD4\u56DE\u5217\u8868" })] }), jsxRuntime.jsx("strong", { style: { fontSize: 15 }, children: draft.name }), jsxRuntime.jsx(Badge, { tone: draft.source === 'embedded' ? 'brand' : 'neutral', children: draft.source === 'embedded' ? '角色内嵌' : '全局世界书' })] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsxs("a", { href: api.exportWorldbookUrl(draft.id), download: `${draft.name || 'worldbook'}.json`, className: "tv3-btn tv3-btn-secondary tv3-btn-sm", style: { textDecoration: 'none' }, children: [jsxRuntime.jsx(IconDownload, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5BFC\u51FA ST JSON" })] }), jsxRuntime.jsxs(Button, { variant: "danger", size: "sm", onClick: () => void handleDeleteBook(selectedBook), children: [jsxRuntime.jsx(IconTrash, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5220\u9664\u4E16\u754C\u4E66" })] })] })] }), jsxRuntime.jsx("div", { className: "tv3-card", children: jsxRuntime.jsxs("div", { className: "tv3-grid-3", children: [jsxRuntime.jsx(Field, { label: "\u4E16\u754C\u4E66\u540D\u79F0", children: jsxRuntime.jsx("input", { className: "tv3-input", value: draft.name, onChange: (e) => patchDraft({ name: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u89E6\u53D1\u6A21\u5F0F", hint: "\u5207\u6362\u540E\u7ACB\u5373\u751F\u6548\uFF0C\u65E0\u9700\u989D\u5916\u70B9\u4FDD\u5B58", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: draft.triggerMode, onChange: (e) => void handleChangeTriggerMode(e.target.value), children: [jsxRuntime.jsx("option", { value: "keyword", children: "\u5173\u952E\u8BCD\u89E6\u53D1\uFF08\u5339\u914D\u4E0A\u4E0B\u6587\u5173\u952E\u8BCD + \u5E38\u9A7B\u8BCD\u6761\uFF09" }), jsxRuntime.jsx("option", { value: "full", children: "\u5168\u91CF\u6CE8\u5165\uFF08\u6CE8\u5165\u5168\u90E8\u5DF2\u542F\u7528\u8BCD\u6761\uFF09" })] }) }), jsxRuntime.jsx(Field, { label: "\u542F\u7528\u72B6\u6001", hint: "\u70B9\u51FB\u5F00\u5173\u5373\u523B\u751F\u6548", children: jsxRuntime.jsx("div", { style: { paddingTop: 6 }, children: jsxRuntime.jsx(Toggle, { checked: draft.enabled, disabled: Boolean(togglingIds[draft.id]), label: "\u542F\u7528\u6B64\u4E16\u754C\u4E66", onChange: (enabled) => void handleToggleQuick(draft, enabled) }) }) })] }) }), jsxRuntime.jsx(WorldbookHeatmapPanel, { book: draft, maxEntries: bootstrap?.config.worldbookMaxEntries ?? 12, onSelectEntry: (entryId) => {
                        setEntryQuery('');
                        setEditingEntryId(entryId);
                    }, onFilterKeyword: (kw) => setEntryQuery(kw) }), jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsx("div", { className: "tv3-search-wrap", children: jsxRuntime.jsx("input", { className: "tv3-input tv3-search-input", placeholder: `搜索 ${draft.entries.length} 条词条（按 / 快速聚焦）…`, value: entryQuery, onChange: (e) => setEntryQuery(e.target.value) }) }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: handleAddEntry, children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u589E\u8BCD\u6761" })] })] }), jsxRuntime.jsx("div", { className: "tv3-list", children: visibleEntries.length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconGlobe, { size: 26 }), title: "\u6682\u65E0\u8BCD\u6761", description: "\u70B9\u51FB\u4E0A\u65B9\u300C\u65B0\u589E\u8BCD\u6761\u300D\u6DFB\u52A0\u8BBE\u5B9A\u6761\u76EE\u3002" })) : (visibleEntries.map((entry) => {
                        const expanded = editingEntryId === entry.id;
                        return (jsxRuntime.jsxs("div", { className: "tv3-collapsible", children: [jsxRuntime.jsxs("div", { className: "tv3-list-row tv3-list-row-click", style: { border: 'none', borderRadius: 0 }, onClick: () => setEditingEntryId(expanded ? null : entry.id), children: [jsxRuntime.jsxs("div", { className: "tv3-list-main", children: [jsxRuntime.jsxs("div", { className: "tv3-list-title", children: [jsxRuntime.jsx(IconChevron, { size: 14, dir: expanded ? 'down' : 'right' }), jsxRuntime.jsx("span", { children: entry.name || '未命名词条' }), entry.constant && jsxRuntime.jsx(Badge, { tone: "brand", children: "\u5E38\u9A7B" }), jsxRuntime.jsxs(Badge, { tone: "neutral", children: [entry.position === 'before' ? '前置' : '后置', " \u00B7 #", entry.order] })] }), jsxRuntime.jsxs("div", { className: "tv3-list-sub", children: [entry.keys.length > 0 ? `关键词：${entry.keys.join('、')}` : '无关键词', entry.content ? ` · ${entry.content.slice(0, 64)}` : ''] })] }), jsxRuntime.jsxs("div", { className: "tv3-row", onClick: (e) => e.stopPropagation(), children: [jsxRuntime.jsx(Toggle, { checked: entry.enabled, disabled: Boolean(togglingEntryIds[`${draft.id}:${entry.id}`]), label: `启用 ${entry.name}`, onChange: (enabled) => void handleToggleEntryFlag(entry, { enabled }) }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", iconOnly: true, "aria-label": "\u5220\u9664\u8BCD\u6761", onClick: () => handleDeleteEntry(entry.id), children: jsxRuntime.jsx(IconTrash, { size: 14 }) })] })] }), expanded && (jsxRuntime.jsxs("div", { className: "tv3-collapsible-body", children: [jsxRuntime.jsxs("div", { className: "tv3-grid-2", children: [jsxRuntime.jsx(Field, { label: "\u8BCD\u6761\u540D\u79F0", children: jsxRuntime.jsx("input", { className: "tv3-input", value: entry.name, onChange: (e) => updateEntry(entry.id, { name: e.target.value }) }) }), jsxRuntime.jsx(Field, { label: "\u4E3B\u5173\u952E\u8BCD\uFF08\u9017\u53F7\u5206\u9694\uFF09", children: jsxRuntime.jsx("input", { className: "tv3-input", defaultValue: entry.keys.join(', '), onBlur: (e) => updateEntry(entry.id, {
                                                            keys: e.target.value
                                                                .split(/[,，]/)
                                                                .map((s) => s.trim())
                                                                .filter(Boolean),
                                                        }) }, `keys-${entry.id}`) })] }), jsxRuntime.jsxs("div", { className: "tv3-grid-3", children: [jsxRuntime.jsx(Field, { label: "\u6B21\u7EA7\u5173\u952E\u8BCD\uFF08\u53EF\u9009\uFF09", children: jsxRuntime.jsx("input", { className: "tv3-input", defaultValue: (entry.secondaryKeys ?? []).join(', '), onBlur: (e) => updateEntry(entry.id, {
                                                            secondaryKeys: e.target.value
                                                                .split(/[,，]/)
                                                                .map((s) => s.trim())
                                                                .filter(Boolean),
                                                        }) }, `skeys-${entry.id}`) }), jsxRuntime.jsx(Field, { label: "\u63D2\u5165\u4F4D\u7F6E", children: jsxRuntime.jsxs("select", { className: "tv3-select", value: entry.position ?? 'after', onChange: (e) => updateEntry(entry.id, {
                                                            position: e.target.value === 'before' ? 'before' : 'after',
                                                        }), children: [jsxRuntime.jsx("option", { value: "before", children: "\u89D2\u8272\u8BBE\u5B9A\u524D" }), jsxRuntime.jsx("option", { value: "after", children: "\u89D2\u8272\u8BBE\u5B9A\u540E" })] }) }), jsxRuntime.jsx(Field, { label: "\u6392\u5E8F\u6743\u91CD & \u5E38\u9A7B", children: jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx("input", { type: "number", className: "tv3-input", style: { width: 90 }, value: entry.order, onChange: (e) => updateEntry(entry.id, { order: Number(e.target.value) || 0 }) }), jsxRuntime.jsx(Toggle, { checked: entry.constant, disabled: Boolean(togglingEntryIds[`${draft.id}:${entry.id}`]), label: "\u5E38\u9A7B\u6CE8\u5165", onChange: (constant) => void handleToggleEntryFlag(entry, { constant }) }), jsxRuntime.jsx("span", { style: { fontSize: 12 }, children: "\u5E38\u9A7B" })] }) })] }), jsxRuntime.jsx(Field, { label: `词条正文（${entry.content.length} 字）`, children: jsxRuntime.jsx("textarea", { className: "tv3-textarea", rows: 9, style: { minHeight: 180, lineHeight: 1.65 }, value: entry.content, onChange: (e) => updateEntry(entry.id, { content: e.target.value }) }) })] }))] }, entry.id));
                    })) }), jsxRuntime.jsx(DirtyBar, { dirty: dirty, saving: saving, onSave: () => void handleSave(), onReset: () => {
                        setDraft(JSON.parse(JSON.stringify(selectedBook)));
                        setDirty(false);
                    } })] }));
    }
    // ── Library Overview ─────────────────────────────────────────────────────
    const renderBookGroup = (title, items, emptyMsg) => (jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 6 }, children: [jsxRuntime.jsxs("div", { className: "tv3-section-label", children: [jsxRuntime.jsx("span", { children: title }), jsxRuntime.jsxs("span", { children: [items.length, " \u672C"] })] }), items.length === 0 ? (jsxRuntime.jsx("div", { className: "tv3-field-hint", style: { padding: '6px 2px' }, children: emptyMsg })) : (jsxRuntime.jsx("div", { className: "tv3-list", children: items.map((book) => {
                    const enabledCount = book.entries.filter((e) => e.enabled).length;
                    return (jsxRuntime.jsxs("div", { className: "tv3-list-row tv3-list-row-click", onClick: () => setSelectedId(book.id), children: [jsxRuntime.jsxs("div", { className: "tv3-list-main", children: [jsxRuntime.jsxs("div", { className: "tv3-list-title", children: [jsxRuntime.jsx(IconGlobe, { size: 15 }), jsxRuntime.jsx("span", { children: book.name }), jsxRuntime.jsx(Badge, { tone: book.triggerMode === 'full' ? 'warn' : 'brand', children: book.triggerMode === 'full' ? '全量注入' : '关键词触发' }), jsxRuntime.jsxs(Badge, { children: [enabledCount, " / ", book.entries.length, " \u6761\u542F\u7528"] })] }), book.description && jsxRuntime.jsx("div", { className: "tv3-list-sub", children: book.description })] }), jsxRuntime.jsxs("div", { className: "tv3-row", onClick: (e) => e.stopPropagation(), children: [jsxRuntime.jsx(Toggle, { checked: book.enabled, disabled: Boolean(togglingIds[book.id]), label: `启用 ${book.name}`, onChange: (enabled) => void handleToggleQuick(book, enabled) }), jsxRuntime.jsx(IconChevron, { size: 15, dir: "right" })] })] }, book.id));
                }) }))] }));
    return (jsxRuntime.jsxs("div", { className: "tv3-ws-inner", children: [jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-brand", children: [jsxRuntime.jsx(IconGlobe, { size: 16, style: { flexShrink: 0, marginTop: 2 } }), jsxRuntime.jsx("div", { children: "\u4E16\u754C\u4E66\u5E93\u4EC5\u4F5C\u72EC\u7ACB\u7D20\u6750\u4ED3\u5E93\uFF0C\u4E0D\u4F1A\u5F3A\u884C\u6CE8\u5165\u6240\u6709\u5BF9\u8BDD\uFF1B\u8BF7\u5728\u5177\u4F53\u5BF9\u8BDD\u7684\u300C\u672C\u5BF9\u8BDD\u914D\u7F6E\u300D\u4E2D\u81EA\u7531\u52FE\u9009\u8981\u6302\u8F7D\u7684\u4E16\u754C\u4E66\u548C\u5355\u4E2A\u6761\u76EE\u3002" })] }), jsxRuntime.jsxs("div", { className: "tv3-toolbar", children: [jsxRuntime.jsxs("span", { className: "tv3-section-label", style: { margin: 0 }, children: ["\u4E16\u754C\u4E66\u7D20\u6750\u5E93\uFF08", books.length, "\uFF09"] }), jsxRuntime.jsxs("div", { className: "tv3-row", children: [jsxRuntime.jsx(DropZone, { compact: true, accept: ".json,application/json", label: "\u5BFC\u5165 ST \u4E16\u754C\u4E66 JSON", onFile: handleImport }), jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: () => void handleCreate(), children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u5EFA\u4E16\u754C\u4E66" })] })] })] }), books.length === 0 ? (jsxRuntime.jsx(EmptyState, { icon: jsxRuntime.jsx(IconGlobe, { size: 30 }), title: "\u8FD8\u6CA1\u6709\u4E16\u754C\u4E66", description: "\u53EF\u5BFC\u5165 SillyTavern Lorebook JSON \u6216\u5728\u5BFC\u5165\u89D2\u8272\u5361\u65F6\u81EA\u52A8\u63D0\u53D6\u5185\u5D4C\u4E16\u754C\u4E66\u3002", action: jsxRuntime.jsxs(Button, { variant: "primary", size: "sm", onClick: () => void handleCreate(), children: [jsxRuntime.jsx(IconPlus, { size: 14 }), jsxRuntime.jsx("span", { children: "\u65B0\u5EFA\u4E16\u754C\u4E66" })] }) })) : (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [renderBookGroup('全局世界书', globalBooks, '暂无全局世界书，可点击右上角新建或导入。'), renderBookGroup('角色内嵌世界书', embeddedBooks, '暂无随角色卡提取的内嵌世界书。')] }))] }));
}

function TavernWorkspace() {
    const { bootstrap, loading, error, refresh } = useBootstrap();
    const store = useTavernStore();
    const activeTab = store.workspaceTab;
    const [migratingLegacy, setMigratingLegacy] = react.useState(false);
    const [ignoringLegacy, setIgnoringLegacy] = react.useState(false);
    const [cleaningLegacyPresets, setCleaningLegacyPresets] = react.useState(false);
    react.useEffect(() => {
        const TAB_ORDER = [
            'cards',
            'worldbooks',
            'presets',
            'personas',
            'rules',
            'inspector',
            'guide',
        ];
        const onKeyDown = (e) => {
            const target = e.target;
            const inEditable = target &&
                (target.tagName === 'INPUT' ||
                    target.tagName === 'TEXTAREA' ||
                    target.tagName === 'SELECT' ||
                    target.isContentEditable);
            if (!inEditable && e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                const searchEl = document.querySelector('.tv3-workspace .tv3-search-input');
                if (searchEl) {
                    e.preventDefault();
                    searchEl.focus();
                    searchEl.select();
                }
                return;
            }
            if (e.altKey && !e.ctrlKey && !e.metaKey && e.key >= '1' && e.key <= '7') {
                const idx = Number(e.key) - 1;
                const nextTab = TAB_ORDER[idx];
                if (nextTab) {
                    e.preventDefault();
                    tavernStore.setWorkspaceTab(nextTab);
                }
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);
    const showLegacyBanner = Boolean(bootstrap?.legacyDetected && !bootstrap?.config.legacyImportedAt);
    const legacyDshPresetCount = bootstrap?.legacyDshPresetCount ?? 0;
    const legacySkillNames = bootstrap?.legacySkillNames ?? [];
    const hasLegacyResidue = legacyDshPresetCount > 0 || legacySkillNames.length > 0;
    const handleMigrateLegacy = async () => {
        setMigratingLegacy(true);
        try {
            const res = await api.migrateLegacy();
            await tavernStore.refreshAll();
            tavernStore.toast(`迁移完成：角色卡 ${res.cardsImported} 张 · 世界书 ${res.worldbooksImported} 本 · 写作预设 ${res.presetsImported} 套 · 人设 ${res.personasImported} 个 · 正则 ${res.regexImported} 条`, 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '迁移旧版数据失败', 'err');
        }
        finally {
            setMigratingLegacy(false);
        }
    };
    const handleIgnoreLegacy = async () => {
        setIgnoringLegacy(true);
        try {
            await api.updateConfig({ legacyImportedAt: Date.now() });
            await tavernStore.refreshAll();
            tavernStore.toast('已忽略旧版数据迁移提示（随时可在「正则与设置 → DSH 集成与迁移」中手动执行）', 'info');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '保存设置失败', 'err');
        }
        finally {
            setIgnoringLegacy(false);
        }
    };
    const handleCleanLegacyDshPresets = async () => {
        setCleaningLegacyPresets(true);
        try {
            const res = await api.cleanLegacyDshPresets();
            await tavernStore.refreshAll();
            const cleaned = res.cleanedBlocks ?? legacyDshPresetCount;
            tavernStore.toast(res.note || `已清理 ${cleaned} 处旧版 DSH 预设残留`, (res.legacyRemaining ?? 0) === 0 ? 'ok' : 'info');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '清理旧版 DSH 预设残留失败', 'err');
        }
        finally {
            setCleaningLegacyPresets(false);
        }
    };
    return (jsxRuntime.jsxs("div", { className: "tv3-workspace", children: [jsxRuntime.jsxs("div", { className: "tv3-ws-header", children: [jsxRuntime.jsxs("div", { className: "tv3-ws-title-col", children: [jsxRuntime.jsxs("div", { className: "tv3-ws-title-group", children: [jsxRuntime.jsxs("h2", { className: "tv3-ws-title", children: [jsxRuntime.jsx(IconTavern, { size: 20 }), jsxRuntime.jsx("span", { children: "\u9152\u9986\u5DE5\u4F5C\u53F0" })] }), jsxRuntime.jsx(Badge, { tone: "brand", children: "\u7D20\u6750\u5E93" }), bootstrap?.version && jsxRuntime.jsxs(Badge, { children: ["v", bootstrap.version] })] }), jsxRuntime.jsxs("p", { className: "tv3-ws-subtitle", children: ["\u7D20\u6750\u5E93\uFF08\u5404\u8D44\u6E90\u72EC\u7ACB\u5B58\u653E\uFF0C\u4EC5\u5355\u5BF9\u8BDD\u88C5\u914D\u914D\u7F6E\u4E0E\u5177\u4F53\u5BF9\u8BDD\u7ED1\u5B9A\uFF09\u00B7 \u5FEB\u6377\u952E\uFF1A", jsxRuntime.jsx("code", { children: "/" }), " \u641C\u7D22 \u00B7 ", jsxRuntime.jsx("code", { children: "Ctrl+S" }), " \u4FDD\u5B58 \u00B7 ", jsxRuntime.jsx("code", { children: "Alt+1~7" }), " \u5207\u9875"] })] }), jsxRuntime.jsxs("div", { className: "tv3-ws-actions", children: [jsxRuntime.jsxs(Button, { variant: "ghost", size: "sm", loading: loading, onClick: () => void refresh(), children: [jsxRuntime.jsx(IconRefresh, { size: 14 }), jsxRuntime.jsx("span", { children: "\u5237\u65B0" })] }), jsxRuntime.jsxs(Button, { variant: "secondary", size: "sm", onClick: () => tavernStore.openConversation(), children: [jsxRuntime.jsx(IconChevron, { size: 14, dir: "left" }), jsxRuntime.jsx("span", { children: "\u8FD4\u56DE\u5BF9\u8BDD" })] })] })] }), jsxRuntime.jsx("div", { className: "tv3-ws-tabs-row", children: jsxRuntime.jsx(PillTabs, { value: activeTab, onChange: (tab) => tavernStore.setWorkspaceTab(tab), items: [
                        {
                            id: 'cards',
                            label: '角色卡',
                            icon: jsxRuntime.jsx(IconCard, { size: 14 }),
                            count: bootstrap?.cards.length,
                        },
                        {
                            id: 'worldbooks',
                            label: '世界书',
                            icon: jsxRuntime.jsx(IconGlobe, { size: 14 }),
                            count: bootstrap?.worldbooks.length,
                        },
                        {
                            id: 'presets',
                            label: '写作预设',
                            icon: jsxRuntime.jsx(IconSparkles, { size: 14 }),
                            count: bootstrap?.presets.length,
                        },
                        {
                            id: 'personas',
                            label: '玩家人设',
                            icon: jsxRuntime.jsx(IconUser, { size: 14 }),
                            count: bootstrap?.personas.length,
                        },
                        {
                            id: 'rules',
                            label: '正则与设置',
                            icon: jsxRuntime.jsx(IconSliders, { size: 14 }),
                        },
                        {
                            id: 'inspector',
                            label: '透视实验室',
                            icon: jsxRuntime.jsx(IconInspect, { size: 14 }),
                        },
                        {
                            id: 'guide',
                            label: '使用说明',
                            icon: jsxRuntime.jsx(IconBook, { size: 14 }),
                        },
                    ] }) }), jsxRuntime.jsxs("div", { className: "tv3-ws-body", children: [error && (jsxRuntime.jsx("div", { className: "tv3-ws-inner", style: { marginBottom: 14 }, children: jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-warn tv3-row-between", children: [jsxRuntime.jsxs("span", { children: ["\u52A0\u8F7D\u9152\u9986\u6570\u636E\u5931\u8D25\uFF1A", error] }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => void refresh(), children: "\u91CD\u8BD5" })] }) })), showLegacyBanner && (jsxRuntime.jsx("div", { className: "tv3-ws-inner", style: { marginBottom: 14 }, children: jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-brand tv3-row-between", children: [jsxRuntime.jsx("span", { children: "\u68C0\u6D4B\u5230\u65E7\u7248 dsh-tavern / muv \u6570\u636E\uFF0C\u53EF\u4E00\u952E\u65E0\u635F\u5BFC\u5165\u5168\u90E8\u89D2\u8272\u5361\u3001\u4E16\u754C\u4E66\u3001\u5199\u4F5C\u6A21\u5757\u4E0E\u6B63\u5219\u3002" }), jsxRuntime.jsxs("div", { className: "tv3-row", style: { flexShrink: 0 }, children: [jsxRuntime.jsx(Button, { variant: "primary", size: "sm", loading: migratingLegacy, disabled: ignoringLegacy, onClick: () => void handleMigrateLegacy(), children: "\u7ACB\u5373\u4E00\u952E\u8FC1\u79FB" }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", loading: ignoringLegacy, disabled: migratingLegacy, onClick: () => void handleIgnoreLegacy(), children: "\u6682\u4E0D\u8FC1\u79FB\uFF08\u5FFD\u7565\uFF09" }), jsxRuntime.jsx(Button, { variant: "ghost", size: "sm", disabled: migratingLegacy || ignoringLegacy, onClick: () => tavernStore.setWorkspaceTab('rules', 'integration'), children: "\u67E5\u770B\u8BE6\u60C5" })] })] }) })), hasLegacyResidue && (jsxRuntime.jsx("div", { className: "tv3-ws-inner", style: { marginBottom: 14 }, children: jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-warn tv3-row-between", children: [jsxRuntime.jsxs("span", { children: ["\u68C0\u6D4B\u5230\u65E7\u7248 v2 \u6B8B\u7559\uFF08", [
                                            legacyDshPresetCount > 0 ? `DSH 预设声明 ${legacyDshPresetCount} 处` : '',
                                            legacySkillNames.length > 0 ? `旧版 Skill：${legacySkillNames.join('、')}` : '',
                                        ]
                                            .filter(Boolean)
                                            .join('；'), "\uFF09\uFF0C\u5378\u8F7D\u65E7\u63D2\u4EF6\u4E0D\u4F1A\u81EA\u52A8\u6E05\u9664\u5E76\u4F1A\u6C61\u67D3\u65E5\u5E38\u4F1A\u8BDD\u3002"] }), jsxRuntime.jsx(Button, { variant: "primary", size: "sm", loading: cleaningLegacyPresets, onClick: () => void handleCleanLegacyDshPresets(), children: "\u4E00\u952E\u5907\u4EFD\u5E76\u6E05\u7406\u6B8B\u7559" })] }) })), !bootstrap && loading ? (jsxRuntime.jsx("div", { className: "tv3-ws-inner", children: jsxRuntime.jsx("div", { className: "tv3-card", style: { textAlign: 'center', padding: 32 }, children: jsxRuntime.jsx("span", { className: "tv3-card-sub", children: "\u6B63\u5728\u52A0\u8F7D\u9152\u9986\u8D44\u6E90\u5E93\u2026" }) }) })) : (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [activeTab === 'cards' && jsxRuntime.jsx(CardsTab, {}), activeTab === 'worldbooks' && jsxRuntime.jsx(WorldbooksTab, {}), activeTab === 'presets' && jsxRuntime.jsx(PromptsTab, {}), activeTab === 'personas' && jsxRuntime.jsx(PersonasTab, {}), activeTab === 'rules' && jsxRuntime.jsx(RulesAndSettingsTab, {}), activeTab === 'inspector' && jsxRuntime.jsx(InspectorTab, {}), activeTab === 'guide' && jsxRuntime.jsx(GuideTab, {})] }))] })] }));
}
/**
 * Compact Settings Page Entry (`settings.section`, id: 'tavern').
 * Shows live library stats, quick global toggles, and a 1-click jump to the full workspace.
 */
function TavernSettingsEntry({ close }) {
    const { bootstrap, loading, error, refresh } = useBootstrap();
    const cfg = bootstrap?.config;
    const openWorkspace = (tab = 'cards') => {
        try {
            close?.();
        }
        catch {
            // ignore
        }
        tavernStore.openWorkspaceTab(tab);
    };
    const quickToggle = async (key, value) => {
        try {
            await api.updateConfig({ [key]: value });
            await tavernStore.refreshAll();
            tavernStore.toast('设置已更新', 'ok');
        }
        catch (err) {
            tavernStore.toast(err instanceof Error ? err.message : '更新失败', 'err');
        }
    };
    return (jsxRuntime.jsxs("div", { className: "tv3-settings-entry", children: [jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", children: [jsxRuntime.jsxs("div", { children: [jsxRuntime.jsxs("h3", { className: "tv3-card-title", style: { fontSize: 16 }, children: [jsxRuntime.jsx(IconTavern, { size: 18 }), jsxRuntime.jsx("span", { children: "\u9152\u9986\u5957\u4EF6\uFF08All-in-One\uFF09" }), bootstrap?.version && jsxRuntime.jsxs(Badge, { tone: "brand", children: ["v", bootstrap.version] })] }), jsxRuntime.jsx("p", { className: "tv3-card-sub", style: { marginTop: 4 }, children: "\u7EDF\u4E00\u7BA1\u7406\u89D2\u8272\u5361\u3001\u4E16\u754C\u4E66\u3001\u5199\u4F5C\u9884\u8BBE\u3001\u73A9\u5BB6\u4EBA\u8BBE\u3001\u5B89\u5168\u6C99\u76D2\u72B6\u6001\u680F\u4E0E\u5B9E\u65F6 MUV/ERA \u53D8\u91CF\u8868\u3002" })] }), jsxRuntime.jsxs(Button, { variant: "primary", onClick: () => openWorkspace('cards'), children: [jsxRuntime.jsx(IconExternal, { size: 14 }), jsxRuntime.jsx("span", { children: "\u6253\u5F00\u9152\u9986\u5DE5\u4F5C\u53F0" })] })] }), jsxRuntime.jsxs("div", { className: "tv3-stat-grid", style: { marginTop: 14 }, children: [jsxRuntime.jsxs("div", { className: "tv3-stat-box", children: [jsxRuntime.jsx("span", { className: "tv3-stat-num", children: bootstrap?.cards.length ?? (loading ? '…' : 0) }), jsxRuntime.jsx("span", { className: "tv3-stat-label", children: "\u89D2\u8272\u5361" })] }), jsxRuntime.jsxs("div", { className: "tv3-stat-box", children: [jsxRuntime.jsx("span", { className: "tv3-stat-num", children: bootstrap?.worldbooks.length ?? (loading ? '…' : 0) }), jsxRuntime.jsx("span", { className: "tv3-stat-label", children: "\u4E16\u754C\u4E66" })] }), jsxRuntime.jsxs("div", { className: "tv3-stat-box", children: [jsxRuntime.jsx("span", { className: "tv3-stat-num", children: bootstrap?.presets.length ?? (loading ? '…' : 0) }), jsxRuntime.jsx("span", { className: "tv3-stat-label", children: "\u5199\u4F5C\u9884\u8BBE" })] }), jsxRuntime.jsxs("div", { className: "tv3-stat-box", children: [jsxRuntime.jsx("span", { className: "tv3-stat-num", children: bootstrap?.personas.length ?? (loading ? '…' : 0) }), jsxRuntime.jsx("span", { className: "tv3-stat-label", children: "\u73A9\u5BB6\u4EBA\u8BBE" })] }), jsxRuntime.jsxs("div", { className: "tv3-stat-box", children: [jsxRuntime.jsx("span", { className: "tv3-stat-num", children: bootstrap?.regexRules.length ?? (loading ? '…' : 0) }), jsxRuntime.jsx("span", { className: "tv3-stat-label", children: "\u5168\u5C40\u6B63\u5219" })] })] })] }), cfg && (jsxRuntime.jsxs("div", { className: "tv3-card", children: [jsxRuntime.jsx("h4", { className: "tv3-card-title", style: { marginBottom: 8 }, children: "\u5FEB\u6377\u5F00\u5173" }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u542F\u7528\u89D2\u8272\u5361 HTML \u6C99\u76D2\u72B6\u6001\u680F" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u5B89\u5168\u6E32\u67D3 ST/MVU/ERA \u5361\u5185\u5D4C\u72B6\u6001\u76AE\u80A4\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: cfg.enableCardHtmlSandbox, onChange: (v) => void quickToggle('enableCardHtmlSandbox', v) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u65E0\u76AE\u80A4\u5361\u81EA\u52A8\u72B6\u6001\u680F\u515C\u5E95" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u81EA\u52A8\u628A\u7EAF\u6587\u672C\u72B6\u6001\u6BB5\u6216\u53D8\u91CF\u6E32\u67D3\u6210\u539F\u751F\u6298\u53E0\u72B6\u6001\u5361\u3002" })] }), jsxRuntime.jsx(Toggle, { checked: cfg.enableStatusFallback, onChange: (v) => void quickToggle('enableStatusFallback', v) })] }), jsxRuntime.jsxs("div", { className: "tv3-toggle-row", children: [jsxRuntime.jsxs("div", { className: "tv3-toggle-text", children: [jsxRuntime.jsx("span", { className: "tv3-toggle-title", children: "\u5C06\u5B9E\u65F6\u53D8\u91CF\u8868\u6CE8\u5165\u63D0\u793A\u8BCD" }), jsxRuntime.jsx("span", { className: "tv3-toggle-desc", children: "\u786E\u4FDD\u6A21\u578B\u6301\u7EED\u611F\u77E5 MUV/ERA \u53D8\u91CF\u6811\u5F53\u524D\u6570\u503C\u3002" })] }), jsxRuntime.jsx(Toggle, { label: "\u5C06\u5B9E\u65F6\u53D8\u91CF\u8868\u6CE8\u5165\u63D0\u793A\u8BCD", checked: cfg.injectVariablesToPrompt, onChange: (v) => void quickToggle('injectVariablesToPrompt', v) })] })] })), error && (jsxRuntime.jsxs("div", { className: "tv3-banner tv3-banner-warn", style: { justifyContent: 'space-between', alignItems: 'center' }, children: [jsxRuntime.jsxs("span", { children: ["\u65E0\u6CD5\u8BFB\u53D6\u9152\u9986\u670D\u52A1\uFF1A", error] }), jsxRuntime.jsx(Button, { variant: "secondary", size: "sm", onClick: () => void refresh(), children: "\u91CD\u8BD5" })] }))] }));
}

const STYLE_ID = 'dsh-tavern-v3-style';
const PANEL_ID = 'tavern';
const RIGHT_TAB_ID = 'dsh-tavern/inspector';
const RIGHT_TAB_KIND = 'tavern';
class SlotBoundary extends react.Component {
    state = { error: null };
    static getDerivedStateFromError(err) {
        return { error: err instanceof Error ? err.message : String(err) };
    }
    render() {
        if (this.state.error) {
            return (jsxRuntime.jsx("div", { className: "tv3-banner tv3-banner-warn", style: { margin: 8 }, children: jsxRuntime.jsxs("span", { children: ["\u9152\u9986\u6A21\u5757 (", this.props.label, ") \u6E32\u67D3\u5F02\u5E38\uFF1A", this.state.error] }) }));
        }
        return this.props.children;
    }
}
function guard(Comp, label) {
    return function GuardedSlot(props) {
        return (jsxRuntime.jsx(SlotBoundary, { label: label, children: jsxRuntime.jsx(Comp, { ...props }) }));
    };
}
const TavernNavIcon = ({ size = 18 }) => jsxRuntime.jsx(IconTavern, { size: size });
const TavernGuideIcon = ({ size = 20 }) => jsxRuntime.jsx(IconTavern, { size: size });
function ExtensionOverlayWidgetHost({ widget, sessionId, detail, }) {
    const hostRef = react.useRef(null);
    react.useEffect(() => {
        const el = hostRef.current;
        if (!el)
            return;
        el.innerHTML = '';
        let dispose;
        try {
            dispose = widget.render(el, { sessionId, detail });
        }
        catch {
            // Isolate overlay widget render errors
        }
        return () => {
            try {
                if (typeof dispose === 'function')
                    dispose();
            }
            catch {
                // ignore
            }
            el.innerHTML = '';
        };
    }, [widget, sessionId, detail]);
    return jsxRuntime.jsx("div", { ref: hostRef, "data-tv3-ext-overlay": widget.id });
}
function StCompatDrawerHost() {
    const stSnap = useStCompatSnapshot();
    const hasEnabled = stSnap.stExtensions.some((e) => e.enabled) ||
        stSnap.userScripts.some((s) => s.enabled) ||
        stSnap.drawerOpen;
    if (!hasEnabled)
        return null;
    return (jsxRuntime.jsx("div", { className: "tv3-modal-backdrop", style: {
            display: stSnap.drawerOpen ? 'flex' : 'none',
            justifyContent: 'flex-end',
            padding: 0,
            zIndex: 9500,
        }, onClick: (e) => {
            if (e.target === e.currentTarget)
                stCompatRuntime.closeDrawer();
        }, children: jsxRuntime.jsxs("div", { className: "tv3-modal", style: {
                width: 'min(520px, 92vw)',
                maxWidth: '92vw',
                height: '100vh',
                maxHeight: '100vh',
                borderRadius: '12px 0 0 12px',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
            }, children: [jsxRuntime.jsxs("div", { className: "tv3-row-between", style: {
                        padding: '12px 16px',
                        borderBottom: '1px solid var(--tv3-border)',
                        flexShrink: 0,
                    }, children: [jsxRuntime.jsxs("div", { style: { display: 'flex', flexDirection: 'column', gap: 2 }, children: [jsxRuntime.jsx("strong", { style: { fontSize: 14 }, children: "ST \u6269\u5C55\u8BBE\u7F6E\u4E0E\u811A\u672C\u5FEB\u6377\u680F\uFF08\u517C\u5BB9\u5BB9\u5668\uFF09" }), jsxRuntime.jsx("span", { style: { fontSize: 11.5, color: 'var(--tv3-text-3)' }, children: "\u6302\u8F7D #extensions_settings / #extensions_settings2 / #extensionsMenu" })] }), jsxRuntime.jsx("button", { type: "button", className: "tv3-btn tv3-btn-ghost tv3-btn-sm", onClick: () => stCompatRuntime.closeDrawer(), children: "\u5173\u95ED" })] }), jsxRuntime.jsxs("div", { style: { flex: 1, overflow: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }, children: [stSnap.scriptButtons.length > 0 && (jsxRuntime.jsxs("div", { className: "tv3-card", style: { padding: 10 }, children: [jsxRuntime.jsx("div", { className: "tv3-section-label", style: { marginTop: 0 }, children: "\u9152\u9986\u52A9\u624B\u811A\u672C\u5FEB\u6377\u6309\u94AE" }), jsxRuntime.jsx("div", { className: "tv3-row", style: { flexWrap: 'wrap', gap: 6 }, children: stSnap.scriptButtons.map((btn) => (jsxRuntime.jsx("button", { type: "button", className: "tv3-btn tv3-btn-secondary tv3-btn-sm", title: `来自脚本：${btn.scriptName}`, onClick: () => stCompatRuntime.triggerScriptButton(btn.scriptId, btn.name), children: btn.name }, `${btn.scriptId}:${btn.name}`))) })] })), jsxRuntime.jsx("div", { id: "extensionsMenu", style: { display: 'flex', flexWrap: 'wrap', gap: 6 } }), jsxRuntime.jsxs("div", { id: "rm_extensions_block", children: [jsxRuntime.jsx("div", { id: "extensions_settings", style: { display: 'flex', flexDirection: 'column', gap: 10 } }), jsxRuntime.jsx("div", { id: "extensions_settings2", style: { display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 } })] })] })] }) }));
}
function TavernRootOverlay() {
    const store = useTavernStore();
    const extSnap = useClientExtensionsSnapshot();
    const [rerolling, setRerolling] = react.useState(false);
    const preview = store.mediaPreview;
    const activeDetail = store.activeSessionId ? store.sessions.get(store.activeSessionId) ?? null : null;
    const isTavernEnabled = Boolean(activeDetail?.binding.enabled);
    const visibleOverlayWidgets = extSnap.overlayWidgets.length > 0
        ? clientExtensionRuntime
            .getOrderedOverlayWidgets()
            .filter((w) => w.scope === 'always' || isTavernEnabled)
        : [];
    return (jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [store.bindingModalSessionId && (jsxRuntime.jsx(SessionBindingModal, { sessionId: store.bindingModalSessionId, onClose: () => tavernStore.closeBindingModal() })), store.illustrateStudio && (jsxRuntime.jsx(IllustrationStudioModal, { request: store.illustrateStudio, onClose: () => tavernStore.closeIllustrateStudio() })), preview && (jsxRuntime.jsx(GalleryMediaPreviewModal, { sessionId: preview.sessionId, item: preview.item, initialPanel: preview.initialPanel ?? 'none', comfy: store.bootstrap?.config.comfyui, busy: rerolling, onClose: () => tavernStore.closeMediaPreview(), onSelectItem: (next) => tavernStore.openMediaPreview({
                    sessionId: preview.sessionId,
                    item: next,
                    initialPanel: 'none',
                }), onDelete: async (item) => {
                    try {
                        const res = await api.deleteSessionGalleryImage(preview.sessionId, item.id);
                        tavernStore.setGalleryImages(preview.sessionId, res.images);
                        tavernStore.closeMediaPreview();
                        tavernStore.toast('已删除', 'ok');
                    }
                    catch (err) {
                        tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err');
                    }
                }, onReroll: (item) => {
                    setRerolling(true);
                    void api
                        .generateComfyUiImage({
                        sessionId: preview.sessionId,
                        prompt: item.messageSnippet || item.prompt,
                        messageSig: item.messageSig,
                        width: item.width,
                        height: item.height,
                    })
                        .then((res) => {
                        tavernStore.prependGalleryImage(preview.sessionId, res.image);
                        tavernStore.openMediaPreview({
                            sessionId: preview.sessionId,
                            item: res.image,
                            initialPanel: 'none',
                        });
                        tavernStore.toast(`重画完成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok');
                    })
                        .catch((err) => {
                        tavernStore.toast(err instanceof Error ? err.message : '重画失败', 'err');
                    })
                        .finally(() => setRerolling(false));
                } })), visibleOverlayWidgets.map((w) => (jsxRuntime.jsx(ExtensionOverlayWidgetHost, { widget: w, sessionId: store.activeSessionId, detail: activeDetail }, w.id))), jsxRuntime.jsx(StCompatDrawerHost, {}), jsxRuntime.jsx(ToastHost, { toasts: store.toasts, onDismiss: (id) => tavernStore.dismissToast(id) })] }));
}
const name = 'dsh-tavern';
const inject = ['slots'];
function apply(ctx) {
    const safeGet = (svc) => {
        try {
            return typeof ctx.get === 'function' ? ctx.get(svc) : undefined;
        }
        catch {
            return undefined;
        }
    };
    tavernStore.setHostBridge({
        openWorkspaceTab: (tab, rulesSub) => {
            if (tab)
                tavernStore.setWorkspaceTab(tab, rulesSub);
            else if (rulesSub)
                tavernStore.setRulesSubTab(rulesSub);
            try {
                safeGet('layout')?.selectPanel?.(PANEL_ID);
            }
            catch {
                // Optional service
            }
        },
        openConversation: () => {
            try {
                safeGet('layout')?.selectPanel?.(null);
            }
            catch {
                // Optional service
            }
        },
        openRightSidebar: () => {
            try {
                safeGet('sidebarRight')?.openTab?.(RIGHT_TAB_KIND);
            }
            catch {
                // Optional service
            }
        },
    });
    // Inject scoped stylesheet into <head> with clean teardown
    ctx.effect(() => {
        if (typeof document === 'undefined' || !document.head)
            return;
        let styleEl = document.getElementById(STYLE_ID);
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = STYLE_ID;
            document.head.appendChild(styleEl);
        }
        styleEl.textContent = tavernCss;
        return () => {
            styleEl?.remove();
        };
    }, 'dsh-tavern: stylesheet');
    const GuardedNavIcon = guard(TavernNavIcon, 'NavIcon');
    const GuardedWorkspace = guard(TavernWorkspace, 'Workspace');
    const GuardedSettings = guard(TavernSettingsEntry, 'Settings');
    const GuardedChip = guard(SessionHeaderChip, 'SessionHeaderChip');
    const GuardedHero = guard(HeroLauncher, 'HeroLauncher');
    const GuardedRightTab = guard(RightSidebarTab, 'RightSidebarTab');
    const GuardedOverlay = guard(TavernRootOverlay, 'Overlay');
    // 0. Root overlay: single ToastHost + SessionBindingModal reachable from any slot
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'tavern-overlay', order: 50 }, GuardedOverlay));
    // 1. Left sidebar entry + Full-page Workspace
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, GuardedWorkspace));
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 25, label: () => '酒馆' }, GuardedNavIcon));
    // 2. Settings summary card + icon
    ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: PANEL_ID, order: 50, label: () => '酒馆' }, GuardedSettings));
    ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: PANEL_ID }, GuardedNavIcon));
    // 3. Conversation header chip & 4. Blank-session greeting launcher
    // 这两个聊天页槽位会被 dsh-go 原生「插件」弹层拉去构建网页岛（首岛 ~200MB、
    // 冷开 1–3 秒）。弹层提速不改这里（网页版需要它们），而是在主机侧
    // `$DSH_HOME/dsh-go/ui.json` 的 plugins.seats 把 dsh-tavern 的这些槽位设为
    // hidden——只影响 App 弹层是否建岛，不影响网页版本身渲染胶囊/启动条。
    ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({ name: 'conversation.session.header.actions', id: 'tavern-chip', order: 10 }, GuardedChip));
    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'tavern-hero', order: 5 }, GuardedHero));
    // 5. Optional Right Sidebar Inspector tab
    const registerRightTab = (subCtx) => {
        const tabsSvc = subCtx.get?.('sidebarRightTabs');
        if (tabsSvc?.register) {
            subCtx.effect(() => tabsSvc.register?.({
                id: RIGHT_TAB_ID,
                kind: RIGHT_TAB_KIND,
                priority: 'extension',
                title: () => '酒馆状态',
                guide: [
                    {
                        id: 'tavern-inspector',
                        order: 60,
                        title: () => '酒馆状态与变量',
                        description: () => '实时查看与编辑本会话的 MUV/ERA 变量表、本轮变化、开场白与记忆总结。',
                        icon: TavernGuideIcon,
                    },
                ],
            }), 'dsh-tavern: right-sidebar-tab-type');
        }
        subCtx.slots.inject('sidebar.right.pane.tab', () => subCtx.slots.register({ name: 'sidebar.right.pane.tab', key: RIGHT_TAB_ID }, GuardedRightTab));
    };
    if (typeof ctx.inject === 'function') {
        ctx.inject(['sidebarRightTabs'], registerRightTab);
    }
    else if (safeGet('sidebarRightTabs')) {
        registerRightTab(ctx);
    }
    // Client Extension Compatibility Bridge (`window.__DSH_TAVERN__`, optional `window.SillyTavern`, `window.TavernHelper`, Cordis `tavernClient`)
    ctx.effect(() => {
        const disposeBridge = installClientExtensionBridge();
        const disposeStCompat = stCompatRuntime.install();
        let disposeSvc;
        try {
            disposeSvc = ctx.reflect?.provide?.('tavernClient', clientExtensionRuntime.publicApi);
        }
        catch {
            // Optional service provide
        }
        return () => {
            try {
                if (typeof disposeSvc === 'function')
                    disposeSvc();
            }
            catch {
                // ignore
            }
            disposeStCompat();
            disposeBridge();
        };
    }, 'dsh-tavern: extension-bridge');
    // Single rAF-coalesced message observer
    ctx.effect(() => startTavernObserver(), 'dsh-tavern: message-observer');
}

exports.apply = apply;
exports.inject = inject;
exports.name = name;

    return module.exports;
  }
});
