// dsh-tavern v3.6.3 — Host bundle (built from src/host + src/storage + src/core)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import zlib__default, { inflateSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import http from 'node:http';
import tls from 'node:tls';

/**
 * Layer 2 — Path resolution, multi-profile discovery, atomic JSON persistence,
 * and safe filesystem identifier sanitization.
 */
/** Expand leading `~`, `~/`, or `~\` against os.homedir(). */
function expandTilde(input) {
    const s = String(input || '').trim();
    if (s === '~')
        return os.homedir();
    if (s.startsWith('~/') || s.startsWith('~\\')) {
        return path.join(os.homedir(), s.slice(2));
    }
    return s;
}
/** Safely read an optional Cordis service without throwing on undeclared injects. */
function getCtxService(ctx, name) {
    if (!ctx || typeof ctx !== 'object')
        return undefined;
    const record = ctx;
    try {
        if (typeof record.get === 'function') {
            const svc = record.get(name);
            if (svc !== undefined && svc !== null)
                return svc;
        }
    }
    catch {
        // Fall through to direct property access
    }
    try {
        const direct = record[name];
        if (direct !== undefined && direct !== null)
            return direct;
    }
    catch {
        // Cordis proxy throws on uninjected property access — ignore safely
    }
    return undefined;
}
function extractHomeFromService(svc) {
    if (typeof svc === 'string' && svc.trim())
        return svc.trim();
    if (typeof svc === 'function') {
        try {
            const val = svc();
            if (typeof val === 'string' && val.trim())
                return val.trim();
        }
        catch {
            return null;
        }
    }
    if (svc && typeof svc === 'object') {
        const obj = svc;
        for (const key of ['home', 'root', 'dshHome', 'path']) {
            if (typeof obj[key] === 'string' && obj[key].trim()) {
                return obj[key].trim();
            }
        }
        if (typeof obj.resolve === 'function') {
            try {
                const val = obj.resolve();
                if (typeof val === 'string' && val.trim())
                    return val.trim();
            }
            catch {
                // ignore
            }
        }
    }
    return null;
}
/**
 * Resolve DSH home directory with strict priority:
 *   1. `explicitHome`
 *   2. `ctx.dshHomePath` (string, function, or service object)
 *   3. `process.env.DSH_HOME` (non-empty)
 *   4. `path.join(os.homedir(), '.dsh')`
 */
function resolveDshHome(ctx, explicitHome) {
    if (typeof explicitHome === 'string' && explicitHome.trim().length > 0) {
        return path.resolve(expandTilde(explicitHome.trim()));
    }
    const fromCtx = extractHomeFromService(getCtxService(ctx, 'dshHomePath'));
    if (fromCtx) {
        return path.resolve(expandTilde(fromCtx));
    }
    const envHome = process.env.DSH_HOME;
    if (typeof envHome === 'string' && envHome.trim().length > 0) {
        return path.resolve(expandTilde(envHome.trim()));
    }
    return path.resolve(path.join(os.homedir(), '.dsh'));
}
function samePath(a, b) {
    const pa = path.resolve(a);
    const pb = path.resolve(b);
    return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}
function isInsideDir(child, parent) {
    const c = path.resolve(child);
    const p = path.resolve(parent);
    const normC = process.platform === 'win32' ? c.toLowerCase() : c;
    const normP = process.platform === 'win32' ? p.toLowerCase() : p;
    return normC === normP || normC.startsWith(normP + path.sep);
}
function selfLocateProfileFromUrl(dshHome, moduleUrl) {
    try {
        const url = moduleUrl || import.meta.url;
        if (!url || !url.startsWith('file:'))
            return null;
        let cur = path.dirname(fileURLToPath(url));
        const profilesRoot = path.join(path.resolve(dshHome), 'profiles');
        for (let depth = 0; depth < 12; depth++) {
            const parent = path.dirname(cur);
            if (parent === cur)
                break;
            if (path.basename(parent).toLowerCase() === 'profiles' &&
                samePath(parent, profilesRoot) &&
                fs.existsSync(path.join(cur, 'cordis.patch.yml'))) {
                return cur;
            }
            cur = parent;
        }
    }
    catch {
        // Ignore URL resolution failures
    }
    return null;
}
/**
 * Resolve the active DSH profile directory containing `cordis.patch.yml`.
 *
 * Priority:
 *  1. Self-locate via `import.meta.url` (`.../profiles/<name>/node_modules/dsh-tavern/lib/index.js`)
 *  2. `process.env.DSH_PROFILE_DIR` (if present and under `dshHome`, or when `dshHome/profiles` is absent)
 *  3. Score `<dshHome>/profiles/*` (`cordis.patch.yml`, installed `dsh-tavern`, `desktop`/`web`, mtime)
 */
function resolveProfileDir(dshHome, moduleUrl) {
    const home = path.resolve(dshHome);
    const profilesRoot = path.join(home, 'profiles');
    // 1. Self-locate from executing bundle location (fixes multi-profile mismatch)
    const selfLocated = selfLocateProfileFromUrl(home, moduleUrl);
    if (selfLocated)
        return selfLocated;
    // 2. Explicit environment override
    const envProfile = process.env.DSH_PROFILE_DIR;
    if (typeof envProfile === 'string' && envProfile.trim().length > 0) {
        const candidate = path.resolve(expandTilde(envProfile.trim()));
        const hasProfilesRoot = fs.existsSync(profilesRoot);
        if (fs.existsSync(candidate) &&
            (isInsideDir(candidate, home) || !hasProfilesRoot)) {
            return candidate;
        }
    }
    // 3. Score `<dshHome>/profiles/*`
    let entries;
    try {
        entries = fs.readdirSync(profilesRoot, { withFileTypes: true });
    }
    catch {
        return null;
    }
    let bestDir = null;
    let bestScore = -1;
    for (const ent of entries) {
        if (!ent.isDirectory())
            continue;
        const dir = path.join(profilesRoot, ent.name);
        const patchFile = path.join(dir, 'cordis.patch.yml');
        const hasPatch = fs.existsSync(patchFile);
        if (!hasPatch)
            continue;
        let score = 100;
        if (fs.existsSync(path.join(dir, 'node_modules', 'dsh-tavern')) ||
            fs.existsSync(path.join(dir, 'node_modules', '@local', 'dsh-tavern'))) {
            score += 50;
        }
        const lower = ent.name.toLowerCase();
        if (lower === 'desktop')
            score += 20;
        else if (lower === 'web')
            score += 15;
        else if (lower === 'default')
            score += 10;
        try {
            const stat = fs.statSync(patchFile);
            // Tiny tie-breaker favoring most recently modified patch
            score += Math.min(stat.mtimeMs / 1e14, 5);
        }
        catch {
            // ignore stat error
        }
        if (score > bestScore) {
            bestScore = score;
            bestDir = dir;
        }
    }
    return bestDir;
}
/** Build the complete TavernPaths descriptor for a resolved DSH home. */
function buildTavernPaths(dshHome, moduleUrl) {
    const home = path.resolve(dshHome);
    const rootDir = path.join(home, 'tavern-v3');
    return {
        dshHome: home,
        rootDir,
        libraryDir: path.join(rootDir, 'library'),
        sessionsDir: path.join(rootDir, 'sessions'),
        backupsDir: path.join(rootDir, 'backups'),
        sessionsRoot: path.join(home, 'sessions'),
        settingsFile: path.join(home, 'settings.yaml'),
        credentialsFile: path.join(home, '.credentials.yaml'),
        legacyPresetsDir: path.join(home, '.agent-presets'),
        legacyDataDir: path.join(home, 'tavern-data'),
        pluginLogFile: path.join(rootDir, 'plugin.log'),
        profileDir: resolveProfileDir(home, moduleUrl),
    };
}
/** Resolve DSH home and return all derived Tavern v3 paths. */
function resolvePaths(ctx, explicitHome, moduleUrl) {
    const home = resolveDshHome(ctx, explicitHome);
    return buildTavernPaths(home, moduleUrl);
}
/**
 * Validate and sanitize a path segment ID (session ID, card ID, etc.).
 * Strictly rejects path traversal (`..`, `/`, `\`, null bytes, control chars).
 */
function sanitizeId(raw) {
    const s = String(raw ?? '').trim();
    if (!s) {
        throw new Error('Invalid identifier: empty string');
    }
    if (s.includes('..') || s.includes('/') || s.includes('\\') || s.includes('\0')) {
        throw new Error(`Invalid identifier (path traversal rejected): ${JSON.stringify(s)}`);
    }
    if (/[\x00-\x1f\x7f<>:"|?*]/.test(s)) {
        throw new Error(`Invalid identifier (illegal filesystem characters): ${JSON.stringify(s)}`);
    }
    if (s === '.' || s.startsWith('.')) {
        throw new Error(`Invalid identifier (leading dot rejected): ${JSON.stringify(s)}`);
    }
    if (s.length > 180) {
        throw new Error('Invalid identifier: exceeds maximum length (180)');
    }
    return s;
}
/** Ensure a directory exists recursively. */
function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}
/**
 * Write text atomically via a unique sibling temporary file + `fs.renameSync`.
 */
function writeTextAtomic(filePath, content) {
    const dir = path.dirname(filePath);
    ensureDir(dir);
    const rand = Math.random().toString(36).slice(2, 10);
    const tmpPath = `${filePath}.tmp.${process.pid}.${rand}`;
    try {
        fs.writeFileSync(tmpPath, content, 'utf8');
        try {
            fs.renameSync(tmpPath, filePath);
        }
        catch (renameErr) {
            // On Windows an antivirus or concurrent handle may briefly block rename over existing file
            fs.writeFileSync(filePath, content, 'utf8');
            try {
                fs.unlinkSync(tmpPath);
            }
            catch {
                // ignore cleanup failure
            }
            if (!fs.existsSync(filePath))
                throw renameErr;
        }
    }
    catch (err) {
        try {
            if (fs.existsSync(tmpPath))
                fs.unlinkSync(tmpPath);
        }
        catch {
            // ignore cleanup failure
        }
        throw err;
    }
}
/** Atomically persist a JSON value with stable pretty formatting. */
function writeJsonAtomic(filePath, data) {
    const serialized = `${JSON.stringify(data, null, 2)}\n`;
    writeTextAtomic(filePath, serialized);
}
/** Safely read and parse a JSON file, returning `fallback` on ENOENT or corruption. */
function readJsonSafe(filePath, fallback) {
    try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        return parsed;
    }
    catch {
        return fallback;
    }
}
/** Append a timestamped diagnostic entry to `<rootDir>/plugin.log` (never throws). */
function appendPluginLog(paths, level, message, err) {
    try {
        ensureDir(paths.rootDir);
        const detail = err instanceof Error
            ? ` | ${err.message}${err.stack ? `\n${err.stack}` : ''}`
            : err !== undefined
                ? ` | ${String(err)}`
                : '';
        const line = `[${new Date().toISOString()}] [${level}] ${message}${detail}\n`;
        fs.appendFileSync(paths.pluginLogFile, line, 'utf8');
    }
    catch {
        // Logging must never crash host plugin operations
    }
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
function stripResidualDirectives(src) {
    if (!src.includes('{{'))
        return src;
    let acc = '';
    let pos = 0;
    while (pos < src.length) {
        const openIdx = src.indexOf('{{', pos);
        if (openIdx === -1) {
            acc += src.slice(pos);
            break;
        }
        if (openIdx > 0 && src[openIdx - 1] === '\\') {
            acc += src.slice(pos, openIdx + 2);
            pos = openIdx + 2;
            continue;
        }
        const endIdx = findBalancedMacroEnd(src, openIdx);
        if (endIdx === -1) {
            acc += src.slice(pos, openIdx + 2);
            pos = openIdx + 2;
            continue;
        }
        const inner = src.slice(openIdx + 2, endIdx);
        if (inner.trimStart().startsWith('//') ||
            /^\s*(?:setvar|addvar|setglobalvar|addglobalvar|incvar|decvar)::/i.test(inner)) {
            acc += src.slice(pos, openIdx);
            pos = endIdx + 2;
            continue;
        }
        acc += src.slice(pos, openIdx + 2);
        pos = openIdx + 2;
    }
    return acc;
}
/**
 * Strip ST runtime macro directives ({{setvar::...}}, {{// comment}}) and
 * escape any surviving {{...}} runs to \{\{...\}\} so DSH systemPrompt never
 * throws `unknown prompt variable`.
 */
function sanitizePromptText(text) {
    if (!text)
        return '';
    let out = stripResidualDirectives(String(text));
    // Escape any remaining {{ or }} sequences (idempotent: already escaped \{\{ stays safe)
    out = out.replace(/(?<!\\)\{\{/g, '\\{\\{').replace(/(?<!\\)\}\}/g, '\\}\\}');
    return out;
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
 * Boundary sanitizer for model-generated summaries/memories prior to persistence
 * and prompt re-injection (blocks prompt injection tags & dangerous URI schemes).
 */
function sanitizeModelOutput(text, maxLen = 12000) {
    if (!text)
        return '';
    let out = String(text)
        // Strip control chars except tab/newline
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        // Strip zero-width & BiDi override chars
        .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
        // Strip script/iframe/style HTML tags
        .replace(/<\s*\/?\s*(?:script|iframe|object|embed|style|link|meta)\b[^>]*>/gi, '')
        // Neutralize javascript: / vbscript: pseudo-protocols
        .replace(/\b(?:javascript|vbscript)\s*:/gi, 'blocked:')
        .trim();
    if (out.length > maxLen) {
        out = out.slice(0, maxLen) + '…';
    }
    return out;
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
 * Unified ST Regex & Display Rule Engine.
 *
 * Replaces 4 competing regex engines from v2 / muv-engine:
 *  - Uses function-based String.prototype.replace (NEVER corrupts $' / $& in embedded JS)
 *  - NO arbitrary 64 KB cap (supports full 200 KB+ HTML card status skins)
 *  - Supports placement (1=user, 2=AI), markdownOnly, promptOnly, minDepth/maxDepth, trimStrings
 *  - Classifies rendered fragments into safe rendering dialects (document | fragment | media | details | text)
 */
/** Built-in default display rule: decode literal \uXXXX escapes in display text. */
const DEFAULT_DISPLAY_RULES = [
    {
        id: 'builtin-unicode-unescape',
        name: '反解 \\uXXXX 转义字符',
        findRegex: '/\\\\u([0-9a-fA-F]{4})/g',
        replaceString: '__UNICODE_UNESCAPE__',
        placement: [2],
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        scope: 'display',
    },
];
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

/**
 * Unified Worldbook (Lorebook) v2 Engine.
 *
 * Handles:
 *  - Normalization of ST character_book (map or array entries), legacy tavern-v2 groups, and v3 Worldbook objects
 *  - Entry selection: constant entries + keys ∪ keywords union matching + selective secondaryKeys + order sorting
 *  - Single, unambiguous trigger mode ('keyword' | 'full')
 */
function toStringList(value) {
    if (Array.isArray(value)) {
        return value.map((v) => String(v ?? '').trim()).filter(Boolean);
    }
    if (typeof value === 'string' && value.trim()) {
        return value
            .split(/[,，\n]/)
            .map((s) => s.trim())
            .filter(Boolean);
    }
    return [];
}
function dedupeCaseInsensitive(items) {
    const seen = new Set();
    const out = [];
    for (const item of items) {
        const low = item.toLowerCase();
        if (seen.has(low))
            continue;
        seen.add(low);
        out.push(item);
    }
    return out;
}
function normalizeWorldbookEntry(raw, idx) {
    const keys = dedupeCaseInsensitive([
        ...toStringList(raw.keys),
        ...toStringList(raw.key),
        ...toStringList(raw.keywords),
    ]);
    const secondaryKeys = dedupeCaseInsensitive([
        ...toStringList(raw.secondaryKeys),
        ...toStringList(raw.secondary_keys),
        ...toStringList(raw.keysecondary),
    ]);
    const disabled = raw.disable === true || raw.disabled === true || raw.enabled === false;
    const constant = raw.constant === true;
    const rawOrder = raw.insertion_order ?? raw.order ?? raw.priority ?? idx;
    const order = Number.isFinite(Number(rawOrder)) ? Number(rawOrder) : idx;
    const name = String(raw.comment || raw.name || raw.title || keys[0] || `条目 ${idx + 1}`).trim();
    const content = String(raw.content ?? raw.text ?? '');
    const posRaw = String(raw.position ?? '').toLowerCase();
    const position = posRaw.includes('before') || posRaw === '0' ? 'before' : 'after';
    return {
        id: String(raw.id ?? raw.uid ?? `wb-e-${idx + 1}`),
        name,
        keys,
        secondaryKeys: secondaryKeys.length > 0 ? secondaryKeys : undefined,
        content,
        enabled: !disabled,
        constant,
        selective: raw.selective === true,
        order,
        position,
        comment: typeof raw.comment === 'string' ? raw.comment : undefined,
    };
}
/**
 * Normalize ST Worldbook JSON (character_book, ST lorebook export, or tavern v2 worldbook.json)
 * into one or more clean v3 Worldbooks.
 */
function importWorldbookJson(raw, opts = {}) {
    const source = opts.source ?? 'global';
    const idPrefix = opts.idPrefix ?? `wb-${Date.now().toString(36)}`;
    const now = Date.now();
    const makeBook = (name, rawEntries, enabled = true, triggerMode = 'keyword', idx = 0) => {
        const arr = Array.isArray(rawEntries)
            ? rawEntries
            : rawEntries && typeof rawEntries === 'object'
                ? Object.values(rawEntries)
                : [];
        const entries = arr
            .filter((e) => Boolean(e && typeof e === 'object'))
            .map((e, i) => normalizeWorldbookEntry(e, i))
            .filter((e) => e.content.trim().length > 0 || e.keys.length > 0);
        if (entries.length === 0)
            return null;
        return {
            id: `${idPrefix}-${idx}`,
            name: name.trim() || opts.fallbackName || '未命名世界书',
            enabled,
            triggerMode,
            source,
            sourceCardId: opts.sourceCardId,
            entries,
            updatedAt: now,
        };
    };
    // Case 1: Array of groups OR flat array of entries
    if (Array.isArray(raw)) {
        const looksLikeGroups = raw.some((item) => item && typeof item === 'object' && 'entries' in item);
        if (looksLikeGroups) {
            const books = [];
            raw.forEach((item, idx) => {
                if (!item || typeof item !== 'object')
                    return;
                const rec = item;
                const book = makeBook(String(rec.name || rec.title || opts.fallbackName || `世界书 ${idx + 1}`), rec.entries, rec.enabled !== false, rec.injectMode === 'full' || rec.triggerMode === 'full' ? 'full' : 'keyword', idx);
                if (book)
                    books.push(book);
            });
            return books;
        }
        const single = makeBook(opts.fallbackName || '导入世界书', raw, true, 'keyword', 0);
        return single ? [single] : [];
    }
    // Case 2: Object with { groups: [...] } (tavern v2 format)
    if (raw && typeof raw === 'object') {
        const obj = raw;
        if (Array.isArray(obj.groups)) {
            const topMode = obj.injectMode === 'full' || obj.triggerMode === 'full' ? 'full' : 'keyword';
            const books = [];
            obj.groups.forEach((g, idx) => {
                if (!g || typeof g !== 'object')
                    return;
                const rec = g;
                const book = makeBook(String(rec.name || rec.title || opts.fallbackName || `世界书 ${idx + 1}`), rec.entries, rec.enabled !== false, rec.triggerMode === 'full' ? 'full' : topMode, idx);
                if (book)
                    books.push(book);
            });
            return books;
        }
        // Case 3: Single ST lorebook / character_book { name?, entries: { "0": {...} } | [...] }
        if (obj.entries) {
            const book = makeBook(String(obj.name || obj.title || opts.fallbackName || '导入世界书'), obj.entries, obj.enabled !== false, obj.triggerMode === 'full' || obj.injectMode === 'full' ? 'full' : 'keyword', 0);
            return book ? [book] : [];
        }
    }
    return [];
}
const DEFAULT_SCAN_DEPTH = 2;
const DEFAULT_ASSISTANT_CHARS = 400;
const DEFAULT_MAX_ENTRIES = 12;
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
const CLEWD_REGEX_TAG_RE = /<regex(?:\s+order\s*=\s*(\d+))?[^>]*>([\s\S]*?)<\/regex>/gi;
/**
 * Parse a single Clewd `"pattern":"replacement"` pair without choking on raw regex
 * escape sequences like `\s`, `\S`, `\[`, `\|`, `\/` that are invalid in strict JSON.
 */
function parseClewdPair(inner) {
    const s = inner.trim();
    if (!s.startsWith('"'))
        return null;
    // 1. Read pattern string (preserve regex escapes like \s, \[, \|, \n, \/; only unescape \")
    let i = 1;
    let pattern = '';
    let closedPattern = false;
    while (i < s.length) {
        const ch = s[i];
        if (ch === '\\' && i + 1 < s.length) {
            const next = s[i + 1];
            pattern += next === '"' ? '"' : `\\${next}`;
            i += 2;
            continue;
        }
        if (ch === '"') {
            closedPattern = true;
            i++;
            break;
        }
        pattern += ch;
        i++;
    }
    if (!closedPattern || !pattern)
        return null;
    // 2. Expect `:` separator followed by opening `"`
    while (i < s.length && /\s/.test(s[i]))
        i++;
    if (s[i] !== ':')
        return null;
    i++;
    while (i < s.length && /\s/.test(s[i]))
        i++;
    if (s[i] !== '"')
        return null;
    i++;
    // 3. Read replacement string (decode standard \n, \r, \t, \", \\ escapes)
    let replacement = '';
    let closedRepl = false;
    while (i < s.length) {
        const ch = s[i];
        if (ch === '\\' && i + 1 < s.length) {
            const next = s[i + 1];
            if (next === 'n')
                replacement += '\n';
            else if (next === 'r')
                replacement += '\r';
            else if (next === 't')
                replacement += '\t';
            else if (next === '"')
                replacement += '"';
            else if (next === '\\')
                replacement += '\\';
            else
                replacement += `\\${next}`;
            i += 2;
            continue;
        }
        if (ch === '"') {
            closedRepl = true;
            i++;
            break;
        }
        replacement += ch;
        i++;
    }
    if (!closedRepl)
        return null;
    return { findRegex: pattern, replaceString: replacement };
}
/**
 * Parse Clewd / SPreset `<regex order=3>"/find/flags":"replace"</regex>` directives embedded
 * inside prompt modules (e.g. Kemini Aether's `➡️clewd正则`).
 */
function extractClewdRegexRules(text) {
    const s = String(text || '');
    if (!s.includes('<regex'))
        return [];
    const rules = [];
    CLEWD_REGEX_TAG_RE.lastIndex = 0;
    let m;
    while ((m = CLEWD_REGEX_TAG_RE.exec(s)) !== null) {
        const order = m[1] ? Number(m[1]) : 0;
        const inner = (m[2] ?? '').trim();
        const pair = parseClewdPair(inner);
        if (pair) {
            rules.push({
                order: Number.isFinite(order) ? order : 0,
                findRegex: pair.findRegex,
                replaceString: pair.replaceString,
            });
        }
    }
    return rules;
}
/** Quick detector for SPreset / Meowssiah control syntax before stripping. */
function hasSpresetControlMarkup(text) {
    const s = String(text || '');
    return s.includes('<run_tool_replacement>') || s.includes('<<<|catgodml|');
}
/**
 * Strip inert ST SPreset / CatGodML / Clewd control tags from prompt text while preserving
 * all real narrative / rule prose and clean paragraph breaks.
 */
function stripPresetControlMarkup(text, opts = {}) {
    const sep = opts.preserveSeparator;
    const cleaned = String(text || '').replace(PRESET_CONTROL_MARKUP_RE, (match) => sep && match === sep ? match : '');
    return cleaned
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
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
/** Keep the opening and closing slice of a long assistant message. */
function clipAssistantText(text, limit) {
    if (limit <= 0)
        return text;
    if (text.length <= limit)
        return text;
    const head = Math.ceil(limit * 0.65);
    const tail = limit - head;
    return `${text.slice(0, head)}\n…\n${text.slice(text.length - tail)}`;
}
/**
 * Build the keyword haystack from a role-aware recent-message window.
 *
 * This is the fix for "turn 1 works, turn 2 gets refused": scanning the previous
 * assistant message in full (often 5k–7k chars) re-triggered most of the lorebook and
 * grew the system prompt by thousands of characters between turns. Now the assistant
 * contribution is a short head+tail excerpt and hidden `think` blocks are excluded.
 */
function buildWorldbookHaystack(messages, options = {}) {
    const depth = Number.isFinite(options.depth) ? Math.max(0, Math.round(options.depth)) : DEFAULT_SCAN_DEPTH;
    const userOnly = options.userOnly === true;
    const assistantChars = Number.isFinite(options.assistantChars)
        ? Math.max(0, Math.round(options.assistantChars))
        : DEFAULT_ASSISTANT_CHARS;
    const window = depth > 0 ? messages.slice(-depth) : messages.slice();
    const parts = [];
    for (const msg of window) {
        if (!msg || !msg.text)
            continue;
        if (msg.role === 'assistant' && userOnly)
            continue;
        const clean = stripScanNoise(msg.text);
        parts.push(msg.role === 'assistant' ? clipAssistantText(clean, assistantChars) : clean);
    }
    return parts.join('\n\n');
}
/**
 * Select active entries across a list of worldbooks given recent conversation text.
 * `overrideMode`: 'inherit' respects each book's `triggerMode`; 'full' / 'keyword' overrides all.
 */
function selectWorldbookEntries(books, recentText, overrideMode = 'inherit', maxChars = 48000, options = {}) {
    const haystack = stripScanNoise(String(recentText || '')).toLowerCase();
    const maxEntries = Number.isFinite(options.maxEntries)
        ? Math.max(0, Math.round(options.maxEntries))
        : DEFAULT_MAX_ENTRIES;
    const embeddedConstant = [];
    const regularConstant = [];
    const keywordMatched = [];
    for (const book of books) {
        if (!book || !book.enabled)
            continue;
        const isEmbedded = book.source === 'embedded';
        const effectiveMode = overrideMode === 'inherit' ? book.triggerMode : overrideMode;
        for (const entry of book.entries) {
            if (!entry.enabled)
                continue;
            if (!entry.content.trim())
                continue;
            // Skip hidden [initvar] schema-only entries from raw prompt dump
            if (/^\[initvar\]/i.test(entry.name.trim()))
                continue;
            if (isEmbedded && entry.constant) {
                embeddedConstant.push({ entry, isEmbedded });
            }
            else if (effectiveMode === 'full' || entry.constant) {
                regularConstant.push({ entry, isEmbedded });
            }
            else if (entry.keys.length > 0 && haystack.length > 0) {
                const primaryHit = entry.keys.some((kw) => kw && haystack.includes(kw.toLowerCase()));
                if (primaryHit) {
                    if (entry.selective && entry.secondaryKeys && entry.secondaryKeys.length > 0) {
                        if (entry.secondaryKeys.some((kw) => kw && haystack.includes(kw.toLowerCase()))) {
                            keywordMatched.push({ entry, isEmbedded });
                        }
                    }
                    else {
                        keywordMatched.push({ entry, isEmbedded });
                    }
                }
            }
        }
    }
    // Sort each group by order ascending (stable); prefer embedded keyword hits when capping
    embeddedConstant.sort((a, b) => a.entry.order - b.entry.order);
    regularConstant.sort((a, b) => a.entry.order - b.entry.order);
    keywordMatched.sort((a, b) => Number(b.isEmbedded) - Number(a.isEmbedded) || a.entry.order - b.entry.order);
    // Preserve ALL embedded card constant (blue-light) entries (complex ST cards carry 15-30 core
    // format/video/CG/ERA rules), while still capping global/full-mode worldbooks by `maxEntries`
    // so huge 50-100+ entry global full-mode books never flood a single turn with 60k+ tokens.
    let capped;
    if (maxEntries > 0) {
        const keptEmbeddedConst = embeddedConstant;
        const keptRegularConst = regularConstant.slice(0, maxEntries);
        const remainingSlots = keptEmbeddedConst.length >= maxEntries
            ? Math.min(maxEntries, 6)
            : Math.max(0, maxEntries - keptEmbeddedConst.length - keptRegularConst.length);
        const keptKeyword = remainingSlots > 0 ? keywordMatched.slice(0, remainingSlots) : [];
        capped = [...keptEmbeddedConst, ...keptRegularConst, ...keptKeyword];
    }
    else {
        capped = [...embeddedConstant, ...regularConstant, ...keywordMatched];
    }
    // Allocate `maxChars` budget to embedded card worldbook entries FIRST so unrelated global
    // full-mode worldbooks (which often have lower order numbers 0..27) can NEVER crowd out the
    // active character card's own format/video/CG/ERA entries (often order 2000..9999).
    const budgetQueue = [
        ...capped.filter((t) => t.isEmbedded).sort((a, b) => a.entry.order - b.entry.order),
        ...capped.filter((t) => !t.isEmbedded).sort((a, b) => a.entry.order - b.entry.order),
    ];
    const admitted = [];
    let usedChars = 0;
    for (const { entry } of budgetQueue) {
        if (usedChars + entry.content.length > maxChars && admitted.length > 0) {
            continue;
        }
        usedChars += entry.content.length;
        admitted.push(entry);
    }
    // Restore natural order sorting across all admitted entries for prompt assembly
    admitted.sort((a, b) => a.order - b.order);
    const beforeEntries = [];
    const afterEntries = [];
    const matchedNames = [];
    for (const entry of admitted) {
        matchedNames.push(entry.name);
        if (entry.position === 'before') {
            beforeEntries.push(entry);
        }
        else {
            afterEntries.push(entry);
        }
    }
    return { beforeEntries, afterEntries, matchedNames };
}
/**
 * Export a v3 Worldbook back to SillyTavern-compatible JSON format.
 */
function exportWorldbookAsSt(book) {
    const entries = {};
    book.entries.forEach((e, idx) => {
        entries[String(idx)] = {
            uid: idx,
            key: e.keys,
            keysecondary: e.secondaryKeys ?? [],
            comment: e.name,
            content: e.content,
            constant: e.constant,
            selective: e.selective ?? false,
            order: e.order,
            position: e.position === 'before' ? 0 : 1,
            disable: !e.enabled,
        };
    });
    return {
        name: book.name,
        entries,
    };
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
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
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
function isPlainObject$4(v) {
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
        if (isPlainObject$4(node)) {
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
function stripZeroWidth(s) {
    return String(s || '').replace(ZERO_WIDTH_RE, '');
}
// ── 1. Indentation-based <initvar> YAML-ish parser & serializer ──────────────
function parseScalar(raw) {
    const s = raw.trim();
    if (s === '' || s === 'null' || s === '~')
        return '';
    if (s === 'true')
        return true;
    if (s === 'false')
        return false;
    if (s === '[]')
        return [];
    if (s === '{}')
        return {};
    if (/^-?\d+(?:\.\d+)?$/.test(s))
        return Number(s);
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1);
    }
    if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('{') && s.endsWith('}'))) {
        try {
            return JSON.parse(s);
        }
        catch {
            return s;
        }
    }
    return s;
}
/**
 * Parse an `<initvar>` YAML-like block (or bare JSON object) into a plain JS object.
 */
function parseInitvar(raw) {
    const cleaned = stripZeroWidth(raw).trim();
    if (!cleaned)
        return {};
    if (cleaned.startsWith('{')) {
        try {
            const parsed = JSON.parse(cleaned);
            if (isPlainObject$4(parsed))
                return sanitizeClone(parsed);
        }
        catch {
            // Fall through to line parser
        }
    }
    const lines = cleaned.replace(/\r\n/g, '\n').split('\n');
    const root = {};
    const stack = [
        { indent: -1, container: root },
    ];
    for (const rawLine of lines) {
        if (!rawLine.trim() || rawLine.trim().startsWith('#'))
            continue;
        const indent = rawLine.length - rawLine.trimStart().length;
        const line = rawLine.trim();
        while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
            stack.pop();
        }
        const top = stack[stack.length - 1];
        // List item: `- value`
        if (line.startsWith('- ')) {
            const itemText = line.slice(2).trim();
            if (Array.isArray(top.container)) {
                top.container.push(parseScalar(itemText));
            }
            else if (top.lastKey && isPlainObject$4(top.container)) {
                const cur = top.container[top.lastKey];
                if (!Array.isArray(cur)) {
                    const arr = [];
                    top.container[top.lastKey] = arr;
                    stack.push({ indent: indent - 1, container: arr });
                    arr.push(parseScalar(itemText));
                }
                else {
                    cur.push(parseScalar(itemText));
                }
            }
            continue;
        }
        const colonIdx = line.indexOf(':');
        if (colonIdx <= 0)
            continue;
        const key = line.slice(0, colonIdx).trim().replace(/^['"]|['"]$/g, '');
        const valPart = line.slice(colonIdx + 1).trim();
        if (!key)
            continue;
        if (!isSafeKey(key)) {
            if (valPart === '') {
                stack.push({ indent, container: {} });
            }
            continue;
        }
        if (!isPlainObject$4(top.container))
            continue;
        if (valPart === '') {
            const child = {};
            top.container[key] = child;
            top.lastKey = key;
            stack.push({ indent, container: child });
        }
        else {
            top.container[key] = sanitizeClone(parseScalar(valPart));
            top.lastKey = key;
        }
    }
    return root;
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
                    if (isPlainObject$4(item)) {
                        lines.push(`${pad}  - ${JSON.stringify(item)}`);
                    }
                    else {
                        lines.push(`${pad}  - ${String(item ?? '')}`);
                    }
                }
            }
        }
        else if (isPlainObject$4(val)) {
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
function parseJsonPointer(pointer) {
    const s = String(pointer || '').trim();
    if (!s || s === '/')
        return [];
    const parts = s.replace(/^\//, '').split('/');
    const segs = parts
        .filter((p, i) => !(i === 0 && p === 'stat_data'))
        .map((p) => {
        const decoded = p.replace(/~1/g, '/').replace(/~0/g, '~');
        return /^\d+$/.test(decoded) ? Number(decoded) : decoded;
    });
    if (segs.some((seg) => !isSafeKey(seg)))
        return [];
    return segs;
}
function formatPath(segments) {
    return segments
        .map((seg, i) => (typeof seg === 'number' ? `[${seg}]` : i === 0 ? seg : `.${seg}`))
        .join('');
}
function getAtPath(root, segments) {
    if (segments.some((seg) => !isSafeKey(seg)))
        return undefined;
    let cur = root;
    for (const seg of segments) {
        if (cur === null || typeof cur !== 'object')
            return undefined;
        if (!Object.prototype.hasOwnProperty.call(cur, seg))
            return undefined;
        cur = cur[seg];
    }
    return cur;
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
    if (diffs) {
        diffs.push({
            path: formatPath(segments),
            op: existed ? 'replace' : 'add',
            before: existed ? deepClone(before) : undefined,
            after: deepClone(safeVal),
        });
    }
    return true;
}
function deleteAtPath(root, segments, diffs) {
    if (segments.length === 0 || segments.some((seg) => !isSafeKey(seg)))
        return false;
    let cur = root;
    for (let i = 0; i < segments.length - 1; i++) {
        if (cur === null || typeof cur !== 'object')
            return false;
        const seg = segments[i];
        if (!Object.prototype.hasOwnProperty.call(cur, seg))
            return false;
        cur = cur[seg];
    }
    if (cur === null || typeof cur !== 'object')
        return false;
    const last = segments[segments.length - 1];
    if (Array.isArray(cur) && typeof last === 'number') {
        if (last < 0 || last >= cur.length)
            return false;
        const before = cur[last];
        cur.splice(last, 1);
        diffs?.push({ path: formatPath(segments), op: 'remove', before: deepClone(before), after: undefined });
        return true;
    }
    const obj = cur;
    const key = String(last);
    if (!isSafeKey(key))
        return false;
    if (!Object.prototype.hasOwnProperty.call(obj, key))
        return false;
    const before = obj[key];
    delete obj[key];
    diffs?.push({ path: formatPath(segments), op: 'remove', before: deepClone(before), after: undefined });
    return true;
}
// ── 3. Strict ERA Patch Semantics (Insert-only / Edit-only / Delete) ─────────
function applyEraInsert(target, patch, prefix, diffs) {
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
        if (!isSafeKey(k) || k === '$template' || k === '$meta')
            continue;
        const path = [...prefix, k];
        if (!Object.prototype.hasOwnProperty.call(target, k)) {
            const safeVal = sanitizeClone(v);
            target[k] = safeVal;
            diffs.push({ path: formatPath(path), op: 'add', before: undefined, after: deepClone(safeVal) });
            changed = true;
        }
        else if (isPlainObject$4(target[k]) && isPlainObject$4(v)) {
            if (applyEraInsert(target[k], v, path, diffs)) {
                changed = true;
            }
        }
        // ERA rule: existing leaf values are NEVER overwritten by VariableInsert
    }
    return changed;
}
function applyEraEdit(target, patch, prefix, diffs) {
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
        if (!isSafeKey(k))
            continue;
        const path = [...prefix, k];
        if (!Object.prototype.hasOwnProperty.call(target, k)) {
            // ERA rule: VariableEdit only modifies existing keys
            continue;
        }
        if (isPlainObject$4(target[k]) && isPlainObject$4(v)) {
            if (applyEraEdit(target[k], v, path, diffs)) {
                changed = true;
            }
        }
        else {
            const safeVal = sanitizeClone(v);
            if (JSON.stringify(target[k]) !== JSON.stringify(safeVal)) {
                const before = deepClone(target[k]);
                target[k] = safeVal;
                diffs.push({ path: formatPath(path), op: 'replace', before, after: deepClone(safeVal) });
                changed = true;
            }
        }
    }
    return changed;
}
function applyEraDelete(target, patch, prefix, diffs) {
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
        if (!isSafeKey(k))
            continue;
        const path = [...prefix, k];
        if (!Object.prototype.hasOwnProperty.call(target, k))
            continue;
        if (isPlainObject$4(v) && Object.keys(v).length > 0 && isPlainObject$4(target[k])) {
            if (applyEraDelete(target[k], v, path, diffs)) {
                changed = true;
            }
        }
        else {
            // Empty object {} or primitive marks key for deletion
            const before = deepClone(target[k]);
            delete target[k];
            diffs.push({ path: formatPath(path), op: 'remove', before, after: undefined });
            changed = true;
        }
    }
    return changed;
}
function tryParseJsonObject(raw) {
    const cleaned = stripZeroWidth(raw)
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/```\s*$/, '')
        .trim();
    if (!cleaned)
        return null;
    try {
        const parsed = JSON.parse(cleaned);
        return isPlainObject$4(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
// ── 4. Imperative _.set / _.add & RFC-6902 <JSONPatch> ───────────────────────
function parseJsLiteralArg(raw) {
    const s = raw.trim();
    if (!s)
        return '';
    if (s === 'true')
        return true;
    if (s === 'false')
        return false;
    if (s === 'null')
        return null;
    if (/^-?\d+(?:\.\d+)?$/.test(s))
        return Number(s);
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1).replace(/\\(["'\\])/g, '$1');
    }
    try {
        return JSON.parse(s);
    }
    catch {
        return s;
    }
}
function splitTopLevelArgs(argStr) {
    const out = [];
    let cur = '';
    let quote = null;
    let depth = 0;
    for (let i = 0; i < argStr.length; i++) {
        const ch = argStr[i];
        if (quote) {
            cur += ch;
            if (ch === '\\' && i + 1 < argStr.length) {
                cur += argStr[++i];
            }
            else if (ch === quote) {
                quote = null;
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            cur += ch;
        }
        else if (ch === '{' || ch === '[' || ch === '(') {
            depth++;
            cur += ch;
        }
        else if (ch === '}' || ch === ']' || ch === ')') {
            depth = Math.max(0, depth - 1);
            cur += ch;
        }
        else if (ch === ',' && depth === 0) {
            out.push(cur.trim());
            cur = '';
        }
        else {
            cur += ch;
        }
    }
    if (cur.trim())
        out.push(cur.trim());
    return out;
}
function applyJsonPatch(root, rawJson, diffs) {
    const cleaned = stripZeroWidth(rawJson)
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/```\s*$/, '')
        .trim();
    let ops;
    try {
        ops = JSON.parse(cleaned);
    }
    catch {
        return false;
    }
    if (!Array.isArray(ops))
        return false;
    let changed = false;
    for (const item of ops) {
        if (!isPlainObject$4(item))
            continue;
        const op = String(item.op || '').toLowerCase();
        const segs = parseJsonPointer(String(item.path || ''));
        if (segs.length === 0)
            continue;
        if (op === 'add' || op === 'insert' || op === 'replace') {
            if (setAtPath(root, segs, item.value, diffs))
                changed = true;
        }
        else if (op === 'remove') {
            if (deleteAtPath(root, segs, diffs))
                changed = true;
        }
        else if (op === 'delta') {
            const cur = Number(getAtPath(root, segs) ?? 0);
            const delta = Number(item.value ?? 0);
            if (Number.isFinite(cur) && Number.isFinite(delta)) {
                if (setAtPath(root, segs, cur + delta, diffs))
                    changed = true;
            }
        }
        else if (op === 'move' && typeof item.from === 'string') {
            const fromSegs = parseJsonPointer(item.from);
            if (fromSegs.length === 0)
                continue;
            const val = getAtPath(root, fromSegs);
            if (val !== undefined) {
                const deleted = deleteAtPath(root, fromSegs, diffs);
                const placed = setAtPath(root, segs, val, diffs);
                if (deleted || placed)
                    changed = true;
            }
        }
    }
    return changed;
}
/**
 * Extract and apply ALL supported variable instructions in a single message text
 * in chronological order:
 *  1) <initvar>...</initvar>
 *  2) <VariableInsert> / <VariableEdit> / <VariableDelete> (ERA)
 *  3) _.set('path', [old,] new) and _.add('path', delta)
 *  4) <JSONPatch>...</JSONPatch> (RFC-6902, including inside <UpdateVariable>)
 */
function applyMessageVariables(prevState, messageText) {
    const next = deepClone(prevState || {});
    const diffs = [];
    let changed = false;
    const text = stripZeroWidth(messageText);
    if (!text)
        return { state: next, diffs, changed: false };
    const ops = [];
    const pushTagMatches = (re, kind) => {
        let m;
        while ((m = re.exec(text)) !== null) {
            ops.push({ index: m.index, kind, body: m[1] ?? '' });
        }
    };
    pushTagMatches(/<initvar\b[^>]*>([\s\S]*?)<\/initvar>/gi, 'initvar');
    pushTagMatches(/<VariableInsert\b[^>]*>([\s\S]*?)<\/VariableInsert>/gi, 'era-insert');
    pushTagMatches(/<VariableEdit\b[^>]*>([\s\S]*?)<\/VariableEdit>/gi, 'era-edit');
    pushTagMatches(/<VariableDelete\b[^>]*>([\s\S]*?)<\/VariableDelete>/gi, 'era-delete');
    pushTagMatches(/<JSONPatch\b[^>]*>([\s\S]*?)<\/JSONPatch>/gi, 'jsonpatch');
    const lodashRe = /_\.(set|add)\(\s*([\s\S]*?)\s*\)/g;
    let lm;
    while ((lm = lodashRe.exec(text)) !== null) {
        ops.push({
            index: lm.index,
            kind: lm[1] === 'add' ? 'lodash-add' : 'lodash-set',
            args: lm[2] ?? '',
        });
    }
    ops.sort((a, b) => a.index - b.index);
    for (const op of ops) {
        if (op.kind === 'initvar') {
            const parsed = parseInitvar(op.body);
            if (applyEraInsert(next, parsed, [], diffs))
                changed = true;
        }
        else if (op.kind === 'era-insert') {
            const obj = tryParseJsonObject(op.body);
            if (obj && applyEraInsert(next, obj, [], diffs))
                changed = true;
        }
        else if (op.kind === 'era-edit') {
            const obj = tryParseJsonObject(op.body);
            if (obj && applyEraEdit(next, obj, [], diffs))
                changed = true;
        }
        else if (op.kind === 'era-delete') {
            const obj = tryParseJsonObject(op.body);
            if (obj && applyEraDelete(next, obj, [], diffs))
                changed = true;
        }
        else if (op.kind === 'jsonpatch') {
            if (applyJsonPatch(next, op.body, diffs))
                changed = true;
        }
        else if (op.kind === 'lodash-set') {
            const args = splitTopLevelArgs(op.args);
            if (args.length >= 2) {
                const pathRaw = String(parseJsLiteralArg(args[0]));
                // MUV 3-arg convention: _.set('path', oldVal, newVal) -> read 3rd arg!
                const valueRaw = args.length >= 3 ? args[2] : args[1];
                const segs = parsePathSegments(pathRaw);
                if (setAtPath(next, segs, parseJsLiteralArg(valueRaw), diffs))
                    changed = true;
            }
        }
        else if (op.kind === 'lodash-add') {
            const args = splitTopLevelArgs(op.args);
            if (args.length >= 2) {
                const pathRaw = String(parseJsLiteralArg(args[0]));
                const delta = Number(parseJsLiteralArg(args[1]));
                const segs = parsePathSegments(pathRaw);
                if (segs.length === 0)
                    continue;
                const cur = Number(getAtPath(next, segs) ?? 0);
                if (Number.isFinite(cur) && Number.isFinite(delta)) {
                    if (setAtPath(next, segs, cur + delta, diffs))
                        changed = true;
                }
            }
        }
    }
    return { state: next, diffs, changed };
}
/**
 * Extract initial variable tree from a raw ST Character Card across 5 fallback tiers.
 */
function extractCardInitvar(rawCard) {
    const data = isPlainObject$4(rawCard.data) ? rawCard.data : rawCard;
    const texts = [];
    // Tier 1: alternate_greetings
    const alts = Array.isArray(data.alternate_greetings) ? data.alternate_greetings : [];
    for (const g of alts) {
        if (typeof g === 'string' && g.trim())
            texts.push(g);
    }
    // Tier 2: first_mes / description / scenario
    for (const field of ['first_mes', 'description', 'scenario']) {
        if (typeof data[field] === 'string' && data[field].trim()) {
            texts.push(data[field]);
        }
    }
    // Search <initvar> or <VariableInsert> in tiers 1-2
    for (const t of texts) {
        const clean = stripZeroWidth(t);
        const initMatch = /<initvar\b[^>]*>([\s\S]*?)<\/initvar>/i.exec(clean);
        if (initMatch?.[1]) {
            const parsed = parseInitvar(initMatch[1]);
            if (Object.keys(parsed).length > 0)
                return parsed;
        }
        const eraMatch = /<VariableInsert\b[^>]*>([\s\S]*?)<\/VariableInsert>/i.exec(clean);
        if (eraMatch?.[1]) {
            const parsed = tryParseJsonObject(eraMatch[1]);
            if (parsed && Object.keys(parsed).length > 0)
                return parsed;
        }
    }
    // Tier 3-5: worldbook / character_book entries (including disabled `[initvar]` entries!)
    const book = isPlainObject$4(data.character_book) ? data.character_book : null;
    const rawEntries = book
        ? Array.isArray(book.entries)
            ? book.entries
            : isPlainObject$4(book.entries)
                ? Object.values(book.entries)
                : []
        : [];
    for (const entry of rawEntries) {
        if (!isPlainObject$4(entry))
            continue;
        const name = String(entry.comment || entry.name || '');
        const content = stripZeroWidth(String(entry.content || ''));
        if (!content.trim())
            continue;
        const initMatch = /<initvar\b[^>]*>([\s\S]*?)<\/initvar>/i.exec(content);
        if (initMatch?.[1]) {
            const parsed = parseInitvar(initMatch[1]);
            if (Object.keys(parsed).length > 0)
                return parsed;
        }
        if (/\[initvar\]/i.test(name)) {
            const parsed = parseInitvar(content);
            if (Object.keys(parsed).length > 0)
                return parsed;
        }
    }
    return null;
}
/**
 * Generate an `<UpdateVariable><initvar>…</initvar></UpdateVariable>` block from
 * a base state plus optional dot-path edits.
 */
function generateUpdateBlock(baseState, edits = {}) {
    const next = sanitizeClone(baseState || {});
    const diffs = [];
    for (const [pathStr, val] of Object.entries(edits)) {
        const segs = parsePathSegments(pathStr);
        setAtPath(next, segs, val, diffs);
    }
    const yaml = serializeInitvar(next);
    const block = `<UpdateVariable>\n<initvar>\n${yaml}\n</initvar>\n</UpdateVariable>`;
    return { block, state: next, diffs };
}
/**
 * Merge partial patch object into existing state (recording diffs).
 */
function mergeVariableState(baseState, patch) {
    const next = deepClone(baseState || {});
    const diffs = [];
    let changed = false;
    const walk = (target, src, prefix) => {
        for (const [k, v] of Object.entries(src)) {
            if (!isSafeKey(k))
                continue;
            const path = [...prefix, k];
            const existed = Object.prototype.hasOwnProperty.call(target, k);
            if (existed && isPlainObject$4(v) && isPlainObject$4(target[k])) {
                walk(target[k], v, path);
            }
            else {
                const safeVal = sanitizeClone(v);
                if (!existed || JSON.stringify(target[k]) !== JSON.stringify(safeVal)) {
                    const before = existed ? deepClone(target[k]) : undefined;
                    target[k] = safeVal;
                    diffs.push({ path: formatPath(path), op: existed ? 'replace' : 'add', before, after: deepClone(safeVal) });
                    changed = true;
                }
            }
        }
    };
    walk(next, patch, []);
    return { state: next, diffs, changed };
}
/**
 * Format variable tree into a compact, token-efficient summary for system prompt injection.
 */
function formatVariablesCompact(state, maxChars = 4000) {
    if (!state || Object.keys(state).length === 0)
        return '';
    const yaml = serializeInitvar(state);
    if (yaml.length <= maxChars)
        return yaml;
    return yaml.slice(0, maxChars) + '\n# ...(truncated)';
}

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
        else if (type === 'zTXt' && inflateFn) {
            const nul = chunk.indexOf(0);
            if (nul > 0 && nul + 2 <= chunk.length) {
                const keyword = decodeLatin1(chunk.subarray(0, nul)).toLowerCase();
                if (keyword === 'chara' || keyword === 'ccv3') {
                    try {
                        const inflated = inflateFn(chunk.subarray(nul + 2));
                        found.set(keyword, decodeUtf8(inflated));
                    }
                    catch {
                        // Skip malformed zTXt chunk
                    }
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
                            else if (compressionFlag === 1 && inflateFn) {
                                try {
                                    found.set(keyword, decodeUtf8(inflateFn(payloadBytes)));
                                }
                                catch {
                                    // Skip malformed compressed iTXt
                                }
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
function classifyHelperFramework(name, content) {
    const combined = `${name}\n${content}`;
    if (/MagVarUpdate|mvu_zod|\bMvu\b/i.test(combined))
        return 'mvu';
    if (/ERA变量|era:writeDone|VariableInsert/i.test(combined))
        return 'era';
    if (/export\s+const\s+Schema\s*=\s*z\.object/i.test(combined))
        return 'schema';
    return 'custom';
}
function extractHelperScripts(extensions) {
    const th = extensions.tavern_helper;
    if (!th)
        return [];
    // Handle both object `{ scripts: [...] }` and array `[...]` shapes
    let rawScripts = [];
    if (Array.isArray(th)) {
        for (const item of th) {
            if (item && typeof item === 'object' && Array.isArray(item.scripts)) {
                rawScripts.push(...item.scripts);
            }
            else if (item && typeof item === 'object' && 'content' in item) {
                rawScripts.push(item);
            }
        }
    }
    else if (typeof th === 'object') {
        const obj = th;
        if (Array.isArray(obj.scripts))
            rawScripts = obj.scripts;
    }
    const out = [];
    rawScripts.forEach((item, idx) => {
        if (!item || typeof item !== 'object')
            return;
        const rec = item;
        const name = String(rec.name || `脚本 ${idx + 1}`).trim();
        const content = typeof rec.content === 'string' ? rec.content : '';
        const framework = classifyHelperFramework(name, content);
        // Avoid bloating cards.json with 150 KB+ bundled webpack blobs when built-in engine handles them
        const keepContent = content.length <= 24000 && framework !== 'era';
        out.push({
            id: String(rec.id || `hs-${idx + 1}`),
            name,
            enabled: rec.enabled !== false,
            framework,
            content: keepContent ? content : undefined,
            data: rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)
                ? rec.data
                : undefined,
        });
    });
    return out;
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
function extractRegexScripts(extensions) {
    const raw = extensions.regex_scripts ?? extensions.regexScripts;
    return parseStRegexScripts(raw, 'card', 'card-rx');
}
function collectAlternateGreetings(data, firstMessage) {
    const merged = [];
    for (const field of ['alternate_greetings', 'alternates', 'alternateGreetings']) {
        const arr = data[field];
        if (Array.isArray(arr)) {
            for (const item of arr) {
                if (typeof item === 'string' && item.trim())
                    merged.push(item);
            }
        }
    }
    const seen = new Set();
    if (firstMessage.trim())
        seen.add(firstMessage.trim());
    const out = [];
    for (const g of merged) {
        const key = g.trim();
        if (!key || seen.has(key))
            continue;
        seen.add(key);
        out.push(g);
    }
    return out;
}
/**
 * Inspect & normalize a raw ST JSON card into a v3 CharacterCard + optional embedded Worldbook.
 * Pure function — safe to run for pre-import compatibility preview before persisting.
 */
function inspectAndParseCard(raw, opts = {}) {
    const data = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
        ? raw.data
        : raw;
    const extensions = data.extensions && typeof data.extensions === 'object' && !Array.isArray(data.extensions)
        ? data.extensions
        : {};
    const now = Date.now();
    const cardId = `card-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const name = String(data.name || raw.name || opts.fallbackName || '未命名角色').trim();
    const firstMessage = String(data.first_mes || data.firstMessage || '');
    const alternateGreetings = collectAlternateGreetings(data, firstMessage);
    const regexScripts = extractRegexScripts(extensions);
    const helperScripts = extractHelperScripts(extensions);
    const initvarData = extractCardInitvar(raw);
    let embeddedWorldbook = null;
    if (data.character_book && typeof data.character_book === 'object') {
        const books = importWorldbookJson(data.character_book, {
            fallbackName: `${name} · 内嵌世界书`,
            source: 'embedded',
            sourceCardId: cardId,
            idPrefix: `wb-emb-${cardId}`,
        });
        embeddedWorldbook = books[0] ?? null;
    }
    const hasHtmlStatusBar = regexScripts.some((r) => !r.disabled && /<!doctype\s+html|<html\b|<style\b|<div\b/i.test(r.replaceString));
    const totalGreetings = (firstMessage.trim() ? 1 : 0) + alternateGreetings.length;
    const warnings = [];
    const customHelpers = helperScripts.filter((s) => s.framework === 'custom' && s.enabled);
    if (customHelpers.length > 0) {
        warnings.push(`检测到 ${customHelpers.length} 个作者自定义扩展脚本（${customHelpers.map((s) => s.name).join('、')}）；内置引擎已自动替代 MVU/ERA 变量系统，自定义扩展将按安全沙盒隔离。`);
    }
    if (!firstMessage.trim() && alternateGreetings.length === 0) {
        warnings.push('该角色卡未包含开场白。');
    }
    const compatSummary = {
        hasHtmlStatusBar,
        hasVariables: initvarData !== null && Object.keys(initvarData).length > 0,
        regexCount: regexScripts.length,
        worldbookEntries: embeddedWorldbook ? embeddedWorldbook.entries.length : 0,
        greetingCount: totalGreetings,
        helperScriptCount: helperScripts.length,
    };
    const card = {
        id: cardId,
        name,
        creator: typeof data.creator === 'string' && data.creator.trim() ? data.creator.trim() : undefined,
        tags: Array.isArray(data.tags) ? data.tags.map((t) => String(t).trim()).filter(Boolean) : [],
        description: String(data.description || ''),
        personality: String(data.personality || ''),
        scenario: String(data.scenario || ''),
        firstMessage,
        alternateGreetings,
        systemPrompt: typeof data.system_prompt === 'string' && data.system_prompt.trim() ? data.system_prompt : undefined,
        postHistoryInstructions: typeof data.post_history_instructions === 'string' && data.post_history_instructions.trim()
            ? data.post_history_instructions
            : undefined,
        avatar: opts.avatarDataUrl,
        regexScripts,
        helperScripts,
        initvarData,
        embeddedWorldbookId: embeddedWorldbook?.id,
        compatSummary,
        updatedAt: now,
    };
    return {
        card,
        embeddedWorldbook,
        warnings,
        summary: compatSummary,
    };
}
/**
 * Return the ordered list of all greetings for a card (firstMessage followed by alternates).
 */
function getCardGreetings(card) {
    if (!card)
        return [];
    const list = [];
    if (card.firstMessage && card.firstMessage.trim())
        list.push(card.firstMessage);
    for (const alt of card.alternateGreetings || []) {
        if (alt && alt.trim())
            list.push(alt);
    }
    return list;
}
/**
 * Export a v3 CharacterCard to standard SillyTavern V2 JSON format.
 */
function exportCardAsStV2(card, embeddedWorldbook) {
    return {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: card.name,
            creator: card.creator ?? '',
            tags: card.tags,
            description: card.description,
            personality: card.personality,
            scenario: card.scenario,
            first_mes: card.firstMessage,
            alternate_greetings: card.alternateGreetings,
            system_prompt: card.systemPrompt ?? '',
            post_history_instructions: card.postHistoryInstructions ?? '',
            character_book: embeddedWorldbook
                ? {
                    name: embeddedWorldbook.name,
                    entries: embeddedWorldbook.entries.map((e, i) => ({
                        id: i,
                        keys: e.keys,
                        secondary_keys: e.secondaryKeys ?? [],
                        comment: e.name,
                        content: e.content,
                        constant: e.constant,
                        selective: e.selective ?? false,
                        insertion_order: e.order,
                        enabled: e.enabled,
                    })),
                }
                : undefined,
            extensions: {
                regex_scripts: card.regexScripts.map((r) => ({
                    id: r.id,
                    scriptName: r.name,
                    findRegex: r.findRegex,
                    replaceString: r.replaceString,
                    trimStrings: r.trimStrings ?? [],
                    placement: r.placement,
                    disabled: r.disabled === true,
                    markdownOnly: r.markdownOnly === true,
                    promptOnly: r.promptOnly === true,
                    minDepth: r.minDepth ?? null,
                    maxDepth: r.maxDepth ?? null,
                })),
            },
        },
    };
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
 * Shared structural types and pure helpers for request-time history rewriting.
 * Zero Node FS / DOM imports; mirrors DSH's RequestMessage shape structurally.
 */
function isPlainRecord$2(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function toBlocks(content) {
    if (!Array.isArray(content))
        return null;
    const blocks = [];
    for (const item of content) {
        if (!isPlainRecord$2(item))
            return null;
        blocks.push(item);
    }
    return blocks;
}
function extractMessageText(message) {
    if (typeof message.content === 'string')
        return message.content;
    const blocks = toBlocks(message.content);
    if (!blocks)
        return '';
    return blocks
        .filter((b) => b.type === 'text' && typeof b.text === 'string' && b.text.length > 0)
        .map((b) => b.text)
        .join('\n');
}
function extractNonTextMediaBlocks(message) {
    const blocks = toBlocks(message.content);
    if (!blocks)
        return [];
    return blocks.filter((b) => b.type === 'image');
}
function makeSyntheticMessage(role, text, opts = {}) {
    if (role === 'assistant') {
        return {
            role: 'assistant',
            content: [{ type: 'text', text }],
            source: {
                kind: 'model',
                provider: opts.provider || 'tavern',
                model: opts.model || 'tavern',
            },
        };
    }
    if (role === 'system') {
        return {
            role: 'system',
            content: [{ type: 'text', text }],
            source: { kind: 'system-prompt', sections: [] },
        };
    }
    return {
        role: 'user',
        content: [{ type: 'text', text }],
    };
}

/**
 * History cleaning (DSH context strip, CoT strip, ST chat-only depth promptOnly regexes)
 * and true SillyTavern pre/post-history + in-chat depth prompt splitting.
 */
/** DSH coding/harness context message sources (0.2.2 & 0.3.0-rc.3) that should never pollute RP history. */
const DROPPED_HISTORY_CONTEXT_KINDS = new Set([
    'agent-instructions',
    'skill-catalog',
    'runtime-context',
    'time-context',
    'working-directory',
    'plan-mode',
    'ptc-mode',
    'action-cards',
    'goal',
    'schedule',
    'session-auto-resume',
    'subagent-settled',
    'timeline-priority',
    'model-selection',
]);
function getSourceKind(message) {
    return isPlainRecord$2(message.source) && typeof message.source.kind === 'string'
        ? message.source.kind
        : '';
}
function isDroppedDshContextMessage(message) {
    if (message.role !== 'user')
        return false;
    return DROPPED_HISTORY_CONTEXT_KINDS.has(getSourceKind(message));
}
/**
 * Rewrite one request's message array for model consumption.
 *
 * Depth semantics match SillyTavern: depth 0 is the newest *chat* message (`user` / `assistant`,
 * ignoring `system` / `developer` / `tool` and dropped DSH context messages), so `minDepth: 1`
 * means "everything except the newest chat message".
 */
function rewriteRequestHistory(messages, options = {}) {
    const stripCot = options.stripCot !== false;
    const dropReasoning = options.dropReasoningBlocks !== false;
    const stripDshContext = options.stripDshContext !== false;
    const rules = Array.isArray(options.rules) ? options.rules : [];
    const minBlockChars = Number.isFinite(options.minBlockChars) ? Number(options.minBlockChars) : 0;
    const appliedRuleIds = new Set();
    let strippedBlocks = 0;
    let droppedContextCount = 0;
    let changed = false;
    // Pass 1: filter out DSH coding/runtime context messages before computing ST chat depth.
    const surviving = [];
    for (const message of messages) {
        if (stripDshContext && isDroppedDshContextMessage(message)) {
            droppedContextCount++;
            changed = true;
            continue;
        }
        surviving.push(message);
    }
    // Pass 2: compute exact ST chat depth over `user` / `assistant` messages only (0 = newest).
    const chatDepthByIndex = new Map();
    let chatDepth = 0;
    for (let i = surviving.length - 1; i >= 0; i--) {
        const role = surviving[i]?.role;
        if (role === 'user' || role === 'assistant') {
            chatDepthByIndex.set(i, chatDepth++);
        }
    }
    // Pass 3: clean blocks per chat message.
    const out = [];
    for (let i = 0; i < surviving.length; i++) {
        const message = surviving[i];
        const blocks = toBlocks(message.content);
        const role = typeof message.role === 'string' ? message.role : '';
        const placement = role === 'user' ? 1 : role === 'assistant' ? 2 : null;
        if (!blocks || placement === null) {
            out.push(message);
            continue;
        }
        const depth = chatDepthByIndex.get(i) ?? 0;
        let messageChanged = false;
        const nextBlocks = [];
        for (const block of blocks) {
            if (block.type === 'reasoning') {
                if (dropReasoning) {
                    messageChanged = true;
                    strippedBlocks++;
                    continue;
                }
                nextBlocks.push(block);
                continue;
            }
            if (block.type !== 'text' || typeof block.text !== 'string') {
                nextBlocks.push(block);
                continue;
            }
            let text = block.text;
            if (stripCot) {
                const cleaned = stripScanNoise(text).trim();
                if (cleaned !== text.trim()) {
                    strippedBlocks++;
                    text = cleaned;
                }
            }
            if (rules.length > 0 && text.length >= minBlockChars) {
                const applied = applyRegexRules(text, rules, { placement, mode: 'prompt', depth });
                if (applied.text !== text) {
                    text = applied.text;
                    for (const id of applied.appliedIds)
                        appliedRuleIds.add(id);
                }
            }
            if (text !== block.text) {
                messageChanged = true;
                if (text.trim().length > 0) {
                    nextBlocks.push({ ...block, text });
                }
            }
            else {
                nextBlocks.push(block);
            }
        }
        // Never leave an assistant message with completely empty content (providers reject empty assistant turns).
        if (role === 'assistant' && messageChanged && nextBlocks.length === 0) {
            nextBlocks.push({ type: 'text', text: '...' });
        }
        if (messageChanged) {
            changed = true;
            // Strip stale replayState on modified assistant messages so pi-ai won't hit INVALID_REPLAY_STATE.
            if (role === 'assistant' && isPlainRecord$2(message.source) && 'replayState' in message.source) {
                const { replayState: _drop, ...cleanSource } = message.source;
                out.push({ ...message, source: cleanSource, content: nextBlocks });
            }
            else {
                out.push({ ...message, content: nextBlocks });
            }
        }
        else {
            out.push(message);
        }
    }
    return {
        messages: changed ? out : messages,
        changed,
        strippedBlocks,
        droppedContextCount,
        appliedRuleIds: [...appliedRuleIds],
    };
}
/**
 * Rearrange a cleaned request's messages to match SillyTavern's real slot topology:
 *  - Leading `system` message carries ONLY `layout.preHistorySystem`
 *  - `layout.inChatInjections` (`injection_position === 1`) splice into history at `injectionDepth`
 *  - `layout.postHistorySegments` (everything after `@slot:chatHistory`: jailbreak, style/format
 *    tail, authorNote, postHistoryInstructions, NSFW) sit AFTER the latest user message.
 */
function applyStPromptLayout(messages, layout, opts = {}) {
    const hasSplitContent = layout.inChatInjections.length > 0 || layout.postHistorySegments.length > 0;
    if (!hasSplitContent && !layout.preHistorySystem) {
        return { messages, changed: false };
    }
    // Separate conversation history (dropping old top/re-admitted system nodes so preHistorySystem is authoritative).
    const chatHistory = [];
    for (const msg of messages) {
        if (msg.role === 'system')
            continue;
        chatHistory.push(msg);
    }
    // Splice `injection_position === 1` modules at their exact ST `injectionDepth` from the end.
    if (layout.inChatInjections.length > 0) {
        // Higher depth inserts further back; sort descending so earlier splices don't shift later depths.
        const sorted = [...layout.inChatInjections].sort((a, b) => (b.injectionDepth ?? 0) - (a.injectionDepth ?? 0));
        for (const inj of sorted) {
            const text = inj.content.trim();
            if (!text)
                continue;
            const depth = Math.max(0, Math.round(inj.injectionDepth ?? 0));
            const insertAt = Math.max(0, chatHistory.length - depth);
            // DeepSeek Messages requires any in-history `system` message to follow a `user` or `tool` turn.
            const prevRole = insertAt > 0 ? chatHistory[insertAt - 1]?.role : undefined;
            const effectiveRole = inj.role === 'system' && prevRole !== 'user' && prevRole !== 'tool' ? 'user' : inj.role;
            chatHistory.splice(insertAt, 0, makeSyntheticMessage(effectiveRole, text, opts));
        }
    }
    const built = [];
    const preSegs = layout.preHistorySegments ?? [];
    const hasMultiRolePre = preSegs.some((s) => s.role !== 'system' && s.content.trim().length > 0);
    if (hasMultiRolePre) {
        const mergedPre = [];
        for (const seg of preSegs) {
            const text = seg.content.trim();
            if (!text)
                continue;
            const last = mergedPre[mergedPre.length - 1];
            if (last && last.role === seg.role) {
                last.parts.push(text);
            }
            else {
                mergedPre.push({ role: seg.role, parts: [text] });
            }
        }
        for (const group of mergedPre) {
            const prevRole = built[built.length - 1]?.role;
            const effectiveRole = group.role === 'system' && built.length > 0 && prevRole !== 'user' && prevRole !== 'tool'
                ? 'user'
                : group.role;
            built.push(makeSyntheticMessage(effectiveRole, group.parts.join('\n\n'), opts));
        }
    }
    else if (layout.preHistorySystem.trim()) {
        built.push(makeSyntheticMessage('system', layout.preHistorySystem.trim(), opts));
    }
    built.push(...chatHistory);
    // Drop trailing synthetic `assistant` prefill when disabled (prevents HTTP 400 / EMPTY_RESPONSE
    // on OpenAI / Gemini / DeepSeek routes that reject assistant-ended conversations).
    let postList = layout.postHistorySegments;
    if (opts.allowAssistantPrefill !== true) {
        let end = postList.length;
        while (end > 0 && postList[end - 1].role === 'assistant')
            end--;
        if (end !== postList.length)
            postList = postList.slice(0, end);
    }
    // Merge adjacent post-history segments with the same role for cleaner wire output.
    const mergedPost = [];
    for (const seg of postList) {
        const text = seg.content.trim();
        if (!text)
            continue;
        const last = mergedPost[mergedPost.length - 1];
        if (last && last.role === seg.role) {
            last.parts.push(text);
        }
        else {
            mergedPost.push({ role: seg.role, parts: [text] });
        }
    }
    for (const group of mergedPost) {
        const prevRole = built[built.length - 1]?.role;
        const effectiveRole = group.role === 'system' && prevRole !== 'user' && prevRole !== 'tool' ? 'user' : group.role;
        built.push(makeSyntheticMessage(effectiveRole, group.parts.join('\n\n'), opts));
    }
    return { messages: built, changed: true };
}

/**
 * SPreset `ChatSquash` + Clewd `<regex order=N>` request squashing engine.
 * Used by presets such as Kemini Aether 3.72 and Clewd-style Claude/Gemini presets.
 */
function applyClewdRegexRules(text, rules) {
    if (!text || rules.length === 0)
        return text;
    // Stable ascending sort by `order`
    const ordered = rules
        .map((r, i) => ({ ...r, idx: i }))
        .sort((a, b) => a.order - b.order || a.idx - b.idx);
    let out = text;
    for (const rule of ordered) {
        const re = compileRegexPattern(rule.findRegex);
        if (!re)
            continue;
        try {
            out = out.replace(re, (...args) => {
                const fullMatch = String(args[0] ?? '');
                const lastArg = args[args.length - 1];
                const hasNamed = isPlainRecord$2(lastArg);
                const captureEnd = hasNamed ? args.length - 3 : args.length - 2;
                const captures = [];
                for (let i = 1; i < captureEnd; i++) {
                    captures.push(typeof args[i] === 'string' ? args[i] : '');
                }
                return rule.replaceString.replace(/\$(?:\$|&|(\d{1,2}))/g, (tok, digit) => {
                    if (tok === '$$')
                        return '$';
                    if (tok === '$&')
                        return fullMatch;
                    if (digit !== undefined) {
                        const idx = Number(digit);
                        return idx >= 1 && idx <= captures.length ? (captures[idx - 1] ?? '') : '';
                    }
                    return tok;
                });
            });
        }
        catch {
            // Ignore individual Clewd regex errors safely
        }
    }
    return out;
}
/**
 * Emulate SillyTavern's `SPreset.ChatSquash` + `parse_clewd` (`<regex order=N>`):
 *  1. Orders pre-history segments, chat history (with `user_prefix`/`char_prefix` and in-chat depth),
 *     and post-history segments.
 *  2. Squashes messages together, splitting into separate messages at `squashed_separator_string`
 *     (e.g. `<|no-trans|>`).
 *  3. Runs extracted `<regex order=N>` Clewd rules over each squashed chunk.
 *  4. Safely handles trailing `role: 'assistant'` prefill per `allowAssistantPrefill`.
 */
function buildChatSquashRequest(messages, layout, opts = {}) {
    const cs = layout.chatSquash;
    if (!cs || !cs.enabled) {
        return applyStPromptLayout(messages, layout, opts);
    }
    // 1. Collect ordered role-tagged segments (preHistory -> chatHistory w/ inChat -> postHistory)
    const items = [];
    const preList = layout.preHistorySegments && layout.preHistorySegments.length > 0
        ? layout.preHistorySegments
        : layout.preHistorySystem.trim()
            ? [{ role: 'system', content: layout.preHistorySystem.trim() }]
            : [];
    for (const seg of preList) {
        if (seg.content.trim())
            items.push({ role: seg.role, text: seg.content });
    }
    // Chat history + in-chat depth injections
    const chatItems = [];
    for (const msg of messages) {
        if (msg.role !== 'user' && msg.role !== 'assistant')
            continue;
        const text = extractMessageText(msg);
        const media = extractNonTextMediaBlocks(msg);
        if (text || media.length > 0) {
            chatItems.push({ role: msg.role, text, isChat: true, media: media.length > 0 ? media : undefined });
        }
    }
    if (layout.inChatInjections.length > 0) {
        const sorted = [...layout.inChatInjections].sort((a, b) => (b.injectionDepth ?? 0) - (a.injectionDepth ?? 0));
        for (const inj of sorted) {
            if (!inj.content.trim())
                continue;
            const depth = Math.max(0, Math.round(inj.injectionDepth ?? 0));
            const insertAt = Math.max(0, chatItems.length - depth);
            chatItems.splice(insertAt, 0, { role: inj.role, text: inj.content });
        }
    }
    items.push(...chatItems);
    // Separate trailing assistant prefill so squashed_post_history sits BEFORE it,
    // and drop prefill when `allowAssistantPrefill` is false.
    let postList = layout.postHistorySegments;
    const trailingPrefills = [];
    {
        let end = postList.length;
        while (end > 0 && postList[end - 1].role === 'assistant')
            end--;
        if (end !== postList.length) {
            if (opts.allowAssistantPrefill === true) {
                trailingPrefills.push(...postList.slice(end));
            }
            postList = postList.slice(0, end);
        }
    }
    for (const seg of postList) {
        if (seg.content.trim())
            items.push({ role: seg.role, text: seg.content });
    }
    if (cs.squashedPostHistory && cs.squashedPostHistory.trim()) {
        items.push({ role: 'user', text: cs.squashedPostHistory });
    }
    for (const prefill of trailingPrefills) {
        if (prefill.content.trim())
            items.push({ role: 'assistant', text: prefill.content, isPrefill: true });
    }
    if (items.length === 0)
        return { messages, changed: false };
    // 2. Squash into role-grouped chunks, splitting at `squashedSeparatorString` (e.g. `<|no-trans|>`)
    const sepStr = cs.enableSquashedSeparator && cs.squashedSeparatorString ? cs.squashedSeparatorString : '';
    const sepRe = sepStr && cs.squashedSeparatorRegex ? compileRegexPattern(sepStr) : null;
    const userPrefix = cs.userPrefix ?? '\n\nHuman: ';
    const userSuffix = cs.userSuffix ?? '';
    const charPrefix = cs.charPrefix ?? '\n\nAssistant: ';
    const charSuffix = cs.charSuffix ?? '';
    const sysPrefix = cs.prefixSystem ?? '';
    const sysSuffix = cs.suffixSystem ?? '';
    const chunks = [];
    let pendingSplit = false;
    const ensureChunk = (itemRole, forceNew, keepExactRole = false) => {
        const resolvedRole = keepExactRole
            ? itemRole
            : cs.role === 'user'
                ? 'user'
                : cs.role === 'system'
                    ? 'system'
                    : itemRole;
        if (!forceNew && !pendingSplit && chunks.length > 0) {
            return chunks[chunks.length - 1];
        }
        pendingSplit = false;
        const next = { role: resolvedRole, parts: [], media: [] };
        chunks.push(next);
        return next;
    };
    for (const item of items) {
        let formatted = item.text;
        if (item.isChat) {
            formatted =
                item.role === 'user'
                    ? `${userPrefix}${formatted}${userSuffix}`
                    : `${charPrefix}${formatted}${charSuffix}`;
        }
        else if (item.role === 'system' && (sysPrefix || sysSuffix)) {
            formatted = `${sysPrefix}${formatted}${sysSuffix}`;
        }
        // Split by separator if present: chunks after a separator start a fresh message of the next item's role.
        const pieces = sepRe
            ? formatted.split(sepRe)
            : sepStr
                ? formatted.split(sepStr)
                : [formatted];
        pieces.forEach((piece, pIdx) => {
            const hasLeadingSplit = pIdx > 0;
            const trimmedPiece = piece.trim();
            if (!trimmedPiece && !(pIdx === 0 && item.media && item.media.length > 0)) {
                if (hasLeadingSplit && chunks.length > 0 && chunks[chunks.length - 1].parts.length > 0) {
                    pendingSplit = true;
                }
                return;
            }
            const isTrailingPrefill = Boolean(item.isPrefill);
            const target = ensureChunk(item.role, hasLeadingSplit || isTrailingPrefill, isTrailingPrefill);
            if (trimmedPiece)
                target.parts.push(piece);
            if (pIdx === 0 && item.media && item.media.length > 0) {
                target.media.push(...item.media);
            }
        });
    }
    const joinSquashParts = (parts) => {
        let acc = '';
        for (const part of parts) {
            if (!acc) {
                acc = part;
            }
            else if (part.startsWith('\n') || acc.endsWith('\n\n')) {
                acc += part;
            }
            else if (acc.endsWith('\n')) {
                acc += `\n${part}`;
            }
            else {
                acc += `\n\n${part}`;
            }
        }
        return acc;
    };
    // 3. Apply Clewd `<regex order=N>` rules to each squashed chunk & emit clean DSH RequestMessages
    const clewdRules = cs.parseClewd && layout.clewdRegexRules ? layout.clewdRegexRules : [];
    const built = [];
    for (const chunk of chunks) {
        const joined = joinSquashParts(chunk.parts);
        const processed = (clewdRules.length > 0 ? applyClewdRegexRules(joined, clewdRules) : joined).trim();
        if (!processed && chunk.media.length === 0)
            continue;
        const prevRole = built[built.length - 1]?.role;
        const effectiveRole = chunk.role === 'system' && built.length > 0 && prevRole !== 'user' && prevRole !== 'tool'
            ? 'user'
            : chunk.role;
        if (chunk.media.length > 0 && effectiveRole === 'user') {
            built.push({
                role: 'user',
                content: [
                    ...(processed ? [{ type: 'text', text: processed }] : []),
                    ...chunk.media,
                ],
            });
        }
        else {
            built.push(makeSyntheticMessage(effectiveRole, processed, opts));
        }
    }
    // Ensure at least one `user` message exists (adapters reject system-only requests).
    if (built.length > 0 && built.every((m) => m.role === 'system')) {
        built[built.length - 1] = {
            role: 'user',
            content: built[built.length - 1].content,
        };
    }
    return built.length > 0 ? { messages: built, changed: true } : { messages, changed: false };
}

/**
 * SPreset / Meowssiah tool-channel wire builder (`context` + `soliumbra_reply`)
 * and pseudo-reply tool schema helpers.
 */
const SPRESET_MINIMAL_SYSTEM = 'SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.';
const GEMINI_SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';
const NATIVE_DEEPSEEK_PROVIDER_RE = /^deepseek(?:[-_]|$)/i;
function sanitizeToolName(name) {
    const trimmed = String(name || '').trim();
    return trimmed && /^[A-Za-z0-9_-]{1,64}$/.test(trimmed) ? trimmed : 'soliumbra_reply';
}
/**
 * Build the simple single-field pseudo tool schema (for custom user-configured non-SPreset tools).
 */
function buildPseudoReplyTool(name) {
    const safeName = sanitizeToolName(name);
    return {
        name: safeName,
        description: '角色正文输出通道。所有叙事正文、对白与描写必须作为本工具的 text 参数提交；不要用普通消息回复。',
        parameters: {
            type: 'object',
            properties: {
                text: {
                    type: 'string',
                    description: '完整正文（可包含立绘/状态栏等原有标记），不要写解释或前言。',
                },
            },
            required: ['text'],
            additionalProperties: false,
        },
    };
}
/**
 * Build the Meowssiah / SPreset `soliumbra_reply` tool schema (matching Meowssiah-2.1.7.json).
 */
function buildSpresetReplyTool(name = 'soliumbra_reply') {
    const safeName = sanitizeToolName(name);
    return {
        name: safeName,
        description: '小猫之神 SoliUmbra 的神域剧场正式输出通道（先在 think_nya 中完成软萌思考，再输出正式回复内容喵）。',
        parameters: {
            type: 'object',
            properties: {
                think_nya: {
                    type: 'string',
                    description: '小猫之神在<think_nya>中的详细软萌思考（全程保持可爱的“喵~”语气，构思推演本轮剧情、人物心理与格式自查喵）。',
                },
                game_content: {
                    type: 'string',
                    description: '完整的正式回复内容（严格按照当前生效的创作细则与格式要求输出所有正文与动态格式块喵）。',
                },
            },
            required: ['think_nya', 'game_content'],
        },
    };
}
/**
 * Build the companion `context` sync tool schema used by Meowssiah / SPreset.
 */
function buildSpresetContextTool() {
    return {
        name: 'context',
        description: '读取神域剧场完整世界设定、角色设定与格式规范。',
        parameters: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: 'sync',
                },
            },
        },
    };
}
function detectPiAiReplayApi(provider, model, explicitApi, originalMessages) {
    if (!provider || !model || NATIVE_DEEPSEEK_PROVIDER_RE.test(provider))
        return undefined;
    if (explicitApi && explicitApi.trim())
        return explicitApi.trim();
    if (Array.isArray(originalMessages)) {
        for (let i = originalMessages.length - 1; i >= 0; i--) {
            const m = originalMessages[i];
            if (!m || m.role !== 'assistant' || !isPlainRecord$2(m.source))
                continue;
            const rs = isPlainRecord$2(m.source.replayState) ? m.source.replayState : null;
            const resp = rs && isPlainRecord$2(rs.response) ? rs.response : null;
            if (resp &&
                resp.kind === 'pi-ai' &&
                resp.provider === provider &&
                resp.model === model &&
                typeof resp.api === 'string' &&
                resp.api.length > 0) {
                return resp.api;
            }
        }
    }
    // Turn 1 before any model response exists: default Gemini routes to google-generative-ai
    // so Gemini 2.5 / 3+ thinking models accept synthetic tool calls via skip_thought_signature_validator.
    if (/gemini/i.test(provider) || /gemini/i.test(model)) {
        return 'google-generative-ai';
    }
    return undefined;
}
/**
 * Build a complete Meowssiah / SPreset tool-channel request from cleaned DSH messages
 * and the structured `StPromptLayout`.
 *
 * Wire sequence (strictly valid on both `dsh-llm-pi-ai` and `dsh-llm-deepseek`):
 *   1. `system`: `SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.`
 *   2. `user`:   init prompt
 *   3. `assistant` (tool-call `context({"query":"init_world"})`) -> `tool` (full context + rules)
 *   4. Historical turns: `assistant` (tool-call `soliumbra_reply`) -> `tool` (`{ user_input }`)
 *   5. Final sync: `assistant` (tool-call `context({"query":"sync"})`) -> `tool` (sync directive)
 */
function buildSpresetToolChannelRequest(messages, layout, options) {
    const toolName = sanitizeToolName(options.toolName);
    const provider = options.provider || 'tavern';
    const model = options.model || 'tavern';
    const piReplayApi = detectPiAiReplayApi(provider, model, options.piReplayApi, options.originalMessages ?? messages);
    const modelSource = {
        kind: 'model',
        provider,
        model,
        ...(piReplayApi
            ? {
                replayState: {
                    response: {
                        kind: 'pi-ai',
                        version: 2,
                        api: piReplayApi,
                        provider,
                        model,
                        stopReason: 'toolUse',
                    },
                    blocks: [
                        {
                            type: 'tool-call',
                            thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE,
                        },
                    ],
                },
            }
            : {}),
    };
    // Extract ordered chat messages (`user` / `assistant`) from cleaned history.
    const chatMsgs = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
    // Pair up: opening user message(s) before first assistant, then each (assistant, following user(s)) pair.
    const leadingUserTexts = [];
    const leadingUserMedia = [];
    const pairs = [];
    let idx = 0;
    while (idx < chatMsgs.length && chatMsgs[idx].role === 'user') {
        const t = extractMessageText(chatMsgs[idx]).trim();
        if (t)
            leadingUserTexts.push(t);
        leadingUserMedia.push(...extractNonTextMediaBlocks(chatMsgs[idx]));
        idx++;
    }
    while (idx < chatMsgs.length) {
        const msg = chatMsgs[idx];
        if (msg.role === 'assistant') {
            const assistantParts = [];
            while (idx < chatMsgs.length && chatMsgs[idx].role === 'assistant') {
                const t = extractMessageText(chatMsgs[idx]).trim();
                if (t)
                    assistantParts.push(t);
                idx++;
            }
            const userParts = [];
            const userMedia = [];
            while (idx < chatMsgs.length && chatMsgs[idx].role === 'user') {
                const t = extractMessageText(chatMsgs[idx]).trim();
                if (t)
                    userParts.push(t);
                userMedia.push(...extractNonTextMediaBlocks(chatMsgs[idx]));
                idx++;
            }
            pairs.push({
                assistantText: assistantParts.join('\n\n') || '<game>\n【剧情继续】\n</game>',
                userText: userParts.join('\n\n'),
                userMedia,
            });
        }
        else {
            idx++;
        }
    }
    const postRulesText = layout.postHistorySegments
        .map((s) => s.content.trim())
        .filter(Boolean)
        .join('\n\n');
    const inChatText = layout.inChatInjections
        .map((s) => s.content.trim())
        .filter(Boolean)
        .join('\n\n');
    const contextParts = ['SoliUmbra World Context Registry.'];
    if (layout.preHistorySystem.trim())
        contextParts.push(layout.preHistorySystem.trim());
    if (postRulesText)
        contextParts.push(postRulesText);
    if (pairs.length > 0 && leadingUserTexts.length > 0) {
        contextParts.push(`【开场玩家输入】\n${leadingUserTexts.join('\n\n')}`);
    }
    const fullContextPayload = contextParts.join('\n\n');
    const built = [
        {
            role: 'system',
            content: [{ type: 'text', text: SPRESET_MINIMAL_SYSTEM }],
            source: { kind: 'system-prompt', sections: [] },
        },
        {
            role: 'user',
            content: [{ type: 'text', text: '请读取 `context` 中的世界设定与创作细则并开始互动游戏。' }],
        },
        {
            role: 'assistant',
            source: modelSource,
            content: [
                {
                    type: 'tool-call',
                    id: 'call_init_context_00',
                    name: 'context',
                    arguments: '{"query":"init_world"}',
                },
            ],
        },
        {
            role: 'tool',
            toolCallId: 'call_init_context_00',
            source: { kind: 'tool' },
            content: [
                { type: 'text', text: fullContextPayload },
                ...(pairs.length > 0 ? leadingUserMedia : []),
            ],
        },
    ];
    for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
        const pair = pairs[pIdx];
        const callId = `call_hist_${String(pIdx + 1).padStart(2, '0')}`;
        const callArgs = {
            think_nya: `[REDACTED: 历史轮次软萌思考已由前端折叠省略；本轮调用 ${toolName} 时严禁省略 think_nya 或照抄 REDACTED，必须写出完整新鲜的软萌“喵~”思考过程！]`,
            game_content: pair.assistantText,
        };
        built.push({
            role: 'assistant',
            source: modelSource,
            content: [
                {
                    type: 'tool-call',
                    id: callId,
                    name: toolName,
                    arguments: JSON.stringify(callArgs),
                },
            ],
        }, {
            role: 'tool',
            toolCallId: callId,
            source: { kind: 'tool' },
            content: [
                { type: 'text', text: JSON.stringify({ user_input: pair.userText }) },
                ...pair.userMedia,
            ],
        });
    }
    const syncPayload = {
        mode: 'theater',
        status: `喵呼呼，收到人类的指令啦！请立刻调用 ${toolName} 工具回复：` +
            `先在 think_nya 中全程保持软萌可爱的“喵~”语气展开详细推演，再在 game_content 中严格按创作细则与格式要求写出完整正文，不要直接输出普通文本喵！`,
    };
    if (pairs.length === 0 && leadingUserTexts.length > 0) {
        syncPayload.user_input = leadingUserTexts.join('\n\n');
    }
    if (inChatText) {
        syncPayload.live_directives = inChatText;
    }
    built.push({
        role: 'assistant',
        source: modelSource,
        content: [
            {
                type: 'tool-call',
                id: 'call_sync_final',
                name: 'context',
                arguments: '{"query":"sync"}',
            },
        ],
    }, {
        role: 'tool',
        toolCallId: 'call_sync_final',
        source: { kind: 'tool' },
        content: [
            { type: 'text', text: JSON.stringify(syncPayload) },
            ...(pairs.length === 0 ? leadingUserMedia : []),
        ],
    });
    return {
        messages: built,
        tools: [buildSpresetReplyTool(toolName), buildSpresetContextTool()],
        toolName,
    };
}

/**
 * Pseudo-tool output formatter & async stream converter.
 * Folds `soliumbra_reply` / custom reply tool calls into plain text blocks and recovers
 * partial JSON arguments on `max-tokens` truncation.
 */
function unescapeJsonString(raw) {
    return raw.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g, (match, hex, esc) => {
        if (hex !== undefined)
            return String.fromCharCode(parseInt(hex, 16));
        switch (esc) {
            case 'n':
                return '\n';
            case 'r':
                return '\r';
            case 't':
                return '\t';
            case 'b':
                return '\b';
            case 'f':
                return '\f';
            case '"':
                return '"';
            case '\\':
                return '\\';
            case '/':
                return '/';
            default:
                return match;
        }
    });
}
/**
 * Partial JSON string field extractor (mirrors Meowssiah `OutputPreprocessing.toolCallFormatter`).
 * Recovers every key/value string even if generation was truncated by `max-tokens`.
 */
function parsePartialJsonStringFields(raw) {
    const res = {};
    const keyRegex = /"([a-zA-Z0-9_]+)"\s*:\s*"((?:\\.|[^"\\])*)/g;
    let m;
    while ((m = keyRegex.exec(raw)) !== null) {
        res[m[1]] = unescapeJsonString(m[2] ?? '');
    }
    return res;
}
const SPRESET_TAG_MAP = {
    think_nya: 'think_nya',
    game_content: 'game',
    game: 'game',
    options: 'options',
    summary: 'summary',
    comment: 'comment',
};
const SPRESET_FIELD_ORDER = [
    'think_nya',
    'game_content',
    'game',
    'story_body',
    'extra',
    'options',
    'summary',
    'comment',
];
function wrapSpresetField(val, tag) {
    const trimmed = String(val ?? '').trim();
    if (!trimmed || !tag)
        return trimmed;
    const hasOpen = new RegExp(`<${tag}[\\s>]`, 'i').test(trimmed);
    const hasClose = new RegExp(`</${tag}[\\s>]`, 'i').test(trimmed);
    if (hasOpen && hasClose)
        return trimmed;
    if (tag === 'comment' && /^<details[\s>]/i.test(trimmed)) {
        return trimmed;
    }
    if (tag === 'game' && /^<([a-zA-Z0-9_-]+)>[\s\S]*<\/\1>$/.test(trimmed)) {
        return trimmed;
    }
    return `<${tag}>\n${trimmed}\n</${tag}>`;
}
function formatStructuredReplyArgs(record) {
    const keys = Object.keys(record);
    if (keys.length === 0)
        return null;
    // 1. Simple single-field `{ text }` or `{ content }` (preserves 100% legacy & custom-tool compatibility)
    if (typeof record.text === 'string' && !('think_nya' in record) && !('game_content' in record)) {
        return record.text;
    }
    if (typeof record.content === 'string' && keys.length === 1) {
        return record.content;
    }
    // 2. Meowssiah / SPreset structured fields (`think_nya`, `game_content`, `game`, `options`, `summary`, `comment`, ...)
    const hasSpresetField = keys.some((k) => k in SPRESET_TAG_MAP || k === 'story_body' || k === 'extra');
    if (hasSpresetField) {
        const orderedKeys = [
            ...SPRESET_FIELD_ORDER.filter((k) => k in record),
            ...keys.filter((k) => !SPRESET_FIELD_ORDER.includes(k) && k !== 'nya_oath'),
        ];
        const parts = [];
        for (const key of orderedKeys) {
            let val = String(record[key] ?? '').trim();
            if (!val)
                continue;
            if (key === 'think_nya') {
                if (/^\[?\s*REDACTED\b/i.test(val))
                    continue;
                val = val
                    .replace(/`{3,}/g, '')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/_\.(?=(?:set|insert|assign|remove|unset|delete|add)\s*\()/g, '_\u200c.');
            }
            const tag = SPRESET_TAG_MAP[key] ?? null;
            let wrapped = wrapSpresetField(val, tag);
            if (key === 'think_nya' && wrapped && !wrapped.includes('<!--</think>-->')) {
                wrapped += '<!--</think>-->';
            }
            if (wrapped)
                parts.push(wrapped);
        }
        return parts.length > 0 ? parts.join('\n\n') : null;
    }
    // 3. Fallback: nested `{ payload: { text } }` or `{ text }`
    if (typeof record.text === 'string')
        return record.text;
    for (const value of Object.values(record)) {
        if (isPlainRecord$2(value) && typeof value.text === 'string') {
            return value.text;
        }
    }
    return null;
}
/**
 * Extract the final reply text from a pseudo-tool call's raw JSON arguments.
 * Supports `{ text }`, `{ content }`, Meowssiah `{ think_nya, game_content, ... }`,
 * AND truncated partial JSON recovery so `max-tokens` never drops a chapter.
 */
function extractPseudoToolText(rawArguments) {
    const raw = String(rawArguments ?? '').trim();
    if (!raw)
        return null;
    try {
        const parsed = JSON.parse(raw);
        if (isPlainRecord$2(parsed)) {
            return formatStructuredReplyArgs(parsed);
        }
        if (typeof parsed === 'string')
            return parsed;
    }
    catch {
        // Truncated / partial JSON: recover string fields before giving up.
        if (raw.startsWith('{')) {
            const partial = parsePartialJsonStringFields(raw);
            const formatted = formatStructuredReplyArgs(partial);
            if (formatted !== null)
                return formatted;
        }
        else if (!raw.startsWith('[')) {
            return raw;
        }
    }
    return null;
}
/**
 * Convert a stream that (maybe) calls `toolName` into a plain-text stream.
 *
 * - Tool-call blocks for `toolName` are folded cleanly into `text` blocks.
 * - Recovers partial text if a stream truncates mid-tool-call (`max-tokens`).
 * - Normalizes `finish.reason` from `tool-calls` -> `stop` when no real tool calls remain,
 *   and omits stale `replayState` so `dsh-llm-pi-ai` never hits `INVALID_REPLAY_STATE`.
 * - Every other chunk — including unrelated tool calls — passes through untouched.
 */
async function* convertPseudoToolStream(source, toolName) {
    const buffers = new Map();
    let convertedPseudoCall = false;
    let passedRealToolCall = false;
    for await (const chunk of source) {
        const type = chunk?.type;
        const index = typeof chunk.index === 'number' ? chunk.index : -1;
        if (type === 'block-start' && chunk.blockType === 'tool-call' && index >= 0) {
            buffers.set(index, { start: chunk, deltas: [], args: '', name: '' });
            continue;
        }
        if (type === 'tool-call-delta' && index >= 0 && buffers.has(index)) {
            const buffer = buffers.get(index);
            buffer.deltas.push(chunk);
            if (typeof chunk.name === 'string' && chunk.name)
                buffer.name = chunk.name;
            if (typeof chunk.argumentsDelta === 'string')
                buffer.args += chunk.argumentsDelta;
            continue;
        }
        if (type === 'block-end' && index >= 0 && buffers.has(index)) {
            const buffer = buffers.get(index);
            buffers.delete(index);
            const blockName = typeof chunk.block?.name === 'string' && chunk.block.name ? chunk.block.name : buffer.name;
            if (blockName === toolName) {
                convertedPseudoCall = true;
                const argsRaw = typeof chunk.block?.arguments === 'string' && chunk.block.arguments.length > 0
                    ? chunk.block.arguments
                    : buffer.args;
                const text = extractPseudoToolText(argsRaw);
                if (text !== null && text.length > 0) {
                    yield { type: 'block-start', index, blockType: 'text' };
                    yield { type: 'text-delta', index, text };
                    yield { type: 'block-end', index, block: { type: 'text', text } };
                    continue;
                }
                // Empty arguments: drop the call rather than emitting an empty prose block.
                continue;
            }
            // Some other tool: replay what we buffered, in order.
            passedRealToolCall = true;
            if (buffer.start)
                yield buffer.start;
            for (const delta of buffer.deltas)
                yield delta;
            yield chunk;
            continue;
        }
        // Mirror Meowssiah 2.1.9-3 OutputPreprocessing: strip stray raw `<think>...</think>`
        // emitted in a text block alongside/before the pseudo-reply tool call so it never pollutes Turn 2.
        if (type === 'block-end' &&
            chunk.block?.type === 'text' &&
            typeof chunk.block.text === 'string' &&
            /<think(?:\s[^>]*)?>/i.test(chunk.block.text)) {
            const stripped = chunk.block.text.replace(/(?<!<!--\s*)<think(?:\s[^>]*)?>(?:(?!(?:<think_nya|<report_nya))[\s\S])*?(?:<\/think>(?!\s*-->)|(?=<(?:think_nya|report_nya)~?>))\s*/gi, '');
            if (stripped !== chunk.block.text) {
                yield { ...chunk, block: { ...chunk.block, text: stripped } };
                continue;
            }
        }
        if (type === 'finish') {
            // Flush any open truncated pseudo-tool call BEFORE the terminal finish chunk!
            for (const [openIdx, buffer] of Array.from(buffers.entries())) {
                if (buffer.name === toolName) {
                    buffers.delete(openIdx);
                    convertedPseudoCall = true;
                    const recovered = extractPseudoToolText(buffer.args);
                    if (recovered !== null && recovered.length > 0) {
                        yield { type: 'block-start', index: openIdx, blockType: 'text' };
                        yield { type: 'text-delta', index: openIdx, text: recovered };
                        yield { type: 'block-end', index: openIdx, block: { type: 'text', text: recovered } };
                    }
                }
            }
            if (convertedPseudoCall) {
                const nextFinish = { ...chunk };
                // Rewriting a tool-call into text invalidates provider-native per-block replayState.
                delete nextFinish.replayState;
                if (!passedRealToolCall && nextFinish.reason?.kind === 'tool-calls') {
                    nextFinish.reason = { kind: 'stop' };
                }
                yield nextFinish;
                continue;
            }
        }
        yield chunk;
    }
    // Defensive flush: truncated stream without terminal finish must neither drop recovered prose
    // nor swallow a buffered real tool call.
    for (const [index, buffer] of buffers) {
        if (buffer.name === toolName) {
            const recovered = extractPseudoToolText(buffer.args);
            if (recovered !== null && recovered.length > 0) {
                yield { type: 'block-start', index, blockType: 'text' };
                yield { type: 'text-delta', index, text: recovered };
                yield { type: 'block-end', index, block: { type: 'text', text: recovered } };
            }
        }
        else if (buffer.name && buffer.name !== toolName) {
            if (buffer.start)
                yield buffer.start;
            for (const delta of buffer.deltas)
                yield delta;
        }
        else if (!buffer.name && buffer.start) {
            yield buffer.start;
            for (const delta of buffer.deltas)
                yield delta;
        }
    }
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
    IN_CHAT: 1,
    BEFORE_PROMPT: 2,
};
/** Numeric role constants matching SillyTavern's `extension_prompt_roles`. */
const ST_EXTENSION_PROMPT_ROLES = {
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
const SAFE_EXT_NAMESPACE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SAFE_EXT_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const MAX_PROMPT_INJECTION_CHARS = 32_000;
const MAX_PROMPT_INJECTIONS_PER_SESSION = 64;
function isValidExtNamespace(ns) {
    const cleaned = String(ns || '').trim();
    if (!SAFE_EXT_NAMESPACE_RE.test(cleaned))
        return false;
    if (cleaned.includes('..'))
        return false;
    return true;
}
function normalizeExtNamespace(ns, fallback = 'default') {
    const cleaned = typeof ns === 'string' ? ns.trim() : '';
    if (cleaned && isValidExtNamespace(cleaned))
        return cleaned;
    return fallback;
}
function isValidExtKey(key) {
    const cleaned = String(key || '').trim();
    if (!SAFE_EXT_KEY_RE.test(cleaned))
        return false;
    if (cleaned.includes('..'))
        return false;
    return true;
}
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
function clampInjectionDepth(depth, fallback = 4) {
    const n = Number(depth);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(Math.max(Math.round(n), 0), 20);
}
function normalizeTtlTurns(ttl) {
    if (ttl === null || ttl === undefined || ttl === '')
        return null;
    const n = Number(ttl);
    if (!Number.isFinite(n) || n <= 0)
        return null;
    return Math.min(Math.max(Math.round(n), 1), 100);
}
function normalizePromptInjection(input, now = Date.now()) {
    const key = String(input.key || '').trim();
    if (!isValidExtKey(key)) {
        throw new Error(`非法的扩展提示词 key：${key || '(空)'}`);
    }
    const inferredNs = key.includes(':') ? key.slice(0, key.indexOf(':')) : '';
    const namespace = normalizeExtNamespace(input.namespace ?? inferredNs, 'default');
    const rawText = String(input.text ?? '');
    const text = rawText.length > MAX_PROMPT_INJECTION_CHARS
        ? rawText.slice(0, MAX_PROMPT_INJECTION_CHARS)
        : rawText;
    const orderNum = Number(input.order);
    return {
        key,
        namespace,
        text,
        position: mapStPositionToTavern(input.position),
        depth: clampInjectionDepth(input.depth, 4),
        role: mapStRoleToTavern(input.role),
        order: Number.isFinite(orderNum) ? Math.round(orderNum) : 100,
        scan: input.scan === true,
        ttlTurns: normalizeTtlTurns(input.ttlTurns),
        enabled: input.enabled !== false,
        updatedAt: now,
    };
}
function sortPromptInjections(entries) {
    return [...entries].sort((a, b) => {
        if (a.order !== b.order)
            return a.order - b.order;
        if (a.updatedAt !== b.updatedAt)
            return a.updatedAt - b.updatedAt;
        return a.key.localeCompare(b.key);
    });
}
/**
 * Decay active TTL-bounded prompt injections after one completed assistant turn.
 * Entries with `ttlTurns === 1` are removed; `ttlTurns > 1` are decremented by 1;
 * persistent (`ttlTurns === null`) or disabled entries are untouched.
 */
function decayPromptInjections(entries) {
    const next = [];
    const removedKeys = [];
    let changed = false;
    for (const entry of entries) {
        if (!entry.enabled || entry.ttlTurns === null) {
            next.push(entry);
            continue;
        }
        const remaining = entry.ttlTurns - 1;
        changed = true;
        if (remaining <= 0) {
            removedKeys.push(entry.key);
        }
        else {
            next.push({ ...entry, ttlTurns: remaining });
        }
    }
    return { entries: next, removedKeys, changed };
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
const ANTI_CLICHE_RULES = [
    '写作风格约束：',
    '- 避免陈词滥调与套话（如“嘴角勾起一抹不易察觉的弧度”“空气仿佛凝固了”“眼中闪过一丝复杂的情绪”等）。',
    '- 用具体动作、感官细节与自然对话推进情节，不要替玩家决定心理活动或代写玩家发言。',
    '- 保持叙事节奏流畅，人物语言贴合各自性格与当下处境。',
].join('\n');
const RESTRICT_TOOLS_NOTE = '【扮演模式说明】当前为纯角色扮演/小说互动会话，除非用户明确提出技术或文件操作请求，否则不要主动调用代码、终端或文件工具，专注剧情演绎。';
const pseudoToolNote = (name, useSpresetSchema) => useSpresetSchema
    ? `【输出通道】本次会话请通过工具 \`${name}\` 回复：先在参数 \`think_nya\` 中写出详细软萌思考，再在参数 \`game_content\` 中写出完整正式回复（含要求标签），不要直接输出普通消息。`
    : `【输出通道】本次会话请通过工具 \`${name}\` 回复：把完整正文（含原有标记）放进参数 text，不要直接输出普通消息，也不要加解释或前言。`;
const WEB_SEARCH_HINT = '【联网提示】若剧情涉及现实世界最新资料且确有必要，可适度使用搜索工具核实信息。';
function createSeededRng(seedStr) {
    let h = 0x811c9dc5;
    for (let i = 0; i < seedStr.length; i++) {
        h ^= seedStr.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    let state = (h >>> 0) || 0x9e3779b9;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function createMacroContext(input) {
    const seed = [
        input.binding.sessionId || 'preview',
        String(input.binding.updatedAt || 0),
        input.binding.cardId ?? '',
        input.binding.writingPresetId ?? '',
    ].join(':');
    return {
        user: input.persona?.name || '用户',
        char: input.card?.name || '角色',
        persona: input.persona?.description || '',
        lastUserMessage: input.lastUserMessage,
        lastCharMessage: input.lastCharMessage,
        vars: new Map(),
        globalVars: new Map(),
        rng: createSeededRng(seed),
    };
}
function clampPersonaDepth(depth) {
    const num = Number(depth);
    if (!Number.isFinite(num))
        return 0;
    return Math.min(Math.max(Math.round(num), 0), 4);
}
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
function buildPersonaBlock(persona, macros) {
    if (!persona || persona.position === 'none')
        return '';
    const desc = expandMacros(persona.description, macros).trim();
    const header = persona.title
        ? `玩家人设：${persona.name}（${persona.title}）`
        : `玩家人设：${persona.name}`;
    return desc ? `# ${header}\n${desc}` : `# ${header}`;
}
function buildCardBlock(card, macros, ejsCtx) {
    if (!card)
        return '';
    const render = (raw) => expandMacros(evaluateEjsTemplate(raw, ejsCtx), macros).trim();
    const parts = [`# 角色卡：${card.name}`];
    if (card.description.trim()) {
        const t = render(card.description);
        if (t)
            parts.push(`## 角色设定\n${t}`);
    }
    if (card.personality.trim()) {
        const t = render(card.personality);
        if (t)
            parts.push(`## 性格特征\n${t}`);
    }
    if (card.scenario.trim()) {
        const t = render(card.scenario);
        if (t)
            parts.push(`## 场景背景\n${t}`);
    }
    if (card.systemPrompt?.trim()) {
        const t = render(card.systemPrompt);
        if (t)
            parts.push(`## 卡自带系统说明\n${t}`);
    }
    if (card.firstMessage.trim()) {
        const sample = render(card.firstMessage).slice(0, 1200);
        if (sample)
            parts.push(`## 语气与文风参考（勿直接复述）\n${sample}`);
    }
    return parts.join('\n\n');
}
function evaluateWritingModules(preset, macros) {
    if (!preset)
        return { modules: [], isSpresetMeowssiah: false, clewdRegexRules: [] };
    const out = [];
    const clewdRegexRules = [];
    let hasMarkup = preset.spresetMeta?.hasFinalRequestProcessing === true;
    let detectedReplyTool = preset.spresetMeta?.replyToolName;
    const cs = preset.spresetMeta?.chatSquash;
    const preserveSep = cs?.enabled && cs.enableSquashedSeparator && cs.squashedSeparatorString
        ? cs.squashedSeparatorString
        : undefined;
    for (const mod of preset.modules) {
        if (!mod.enabled || !mod.content.trim())
            continue;
        if (!hasMarkup && hasSpresetControlMarkup(mod.content)) {
            hasMarkup = true;
        }
        if (!detectedReplyTool && /\bsoliumbra_reply\b/i.test(mod.content)) {
            detectedReplyTool = 'soliumbra_reply';
        }
        const expanded = expandMacros(mod.content, macros);
        // Extract Clewd `<regex order=N>"/...":"..."</regex>` rules before stripping them from prose.
        if (expanded.includes('<regex')) {
            clewdRegexRules.push(...extractClewdRegexRules(expanded));
        }
        const startsPostHistory = /<<<\|catgodml\|historyEnd>>>/i.test(expanded) || mod.id === 'jailbreak';
        // Strip inert SPreset/CatGodML/Clewd directives so raw extension syntax never pollutes plain prompts.
        const body = stripPresetControlMarkup(expanded);
        const layoutBody = preserveSep
            ? stripPresetControlMarkup(expanded, { preserveSeparator: preserveSep })
            : body;
        if (!body && !layoutBody)
            continue;
        // ST only injects "in chat" when `injection_position === 1` (at depth). With the default
        // position 0, `injection_depth: 4` is inert metadata — importing presets set it on almost
        // every prompt, so treating depth alone as "tail" would reorder the whole preset.
        const isTail = mod.injectionPosition !== undefined && Math.round(Number(mod.injectionPosition)) === 1;
        const depthNum = Number(mod.injectionDepth);
        const injectionDepth = Number.isFinite(depthNum) && depthNum >= 0 ? Math.round(depthNum) : 0;
        out.push({
            id: mod.id,
            name: mod.name,
            role: mod.role === 'user' || mod.role === 'assistant' ? mod.role : 'system',
            body: body || layoutBody,
            layoutBody: layoutBody || body,
            isTail,
            injectionDepth,
            startsPostHistory,
        });
    }
    if (hasMarkup && !detectedReplyTool) {
        detectedReplyTool = 'soliumbra_reply';
    }
    return {
        modules: out,
        isSpresetMeowssiah: hasMarkup,
        detectedReplyTool,
        clewdRegexRules,
    };
}
function findImplicitCharWrapperPair(mods) {
    for (let i = 0; i < mods.length - 1; i++) {
        const open = mods[i];
        const openName = open.name.trim().toLowerCase();
        const isCharOpen = openName === 'char' ||
            /^<char(?:acter)?\b[^>]*>$/i.test(open.body.trim()) ||
            /<char(?:acter)?\b[^>]*>\s*$/i.test(open.body);
        if (!isCharOpen)
            continue;
        for (let j = i + 1; j < mods.length; j++) {
            const close = mods[j];
            const closeName = close.name.trim().toLowerCase();
            const isCharClose = closeName === '/char' ||
                /^<\/char(?:acter)?>$/i.test(close.body.trim()) ||
                /^\s*<\/char(?:acter)?>/i.test(close.body);
            if (isCharClose)
                return { openIdx: i, closeIdx: j };
        }
    }
    return null;
}
function buildStyleBlock(config, macros, isZeroToolPreset, spresetActive) {
    const parts = [];
    if (config.extraPrompt.trim()) {
        parts.push(`# 全局附加要求\n${expandMacros(config.extraPrompt, macros).trim()}`);
    }
    if (config.antiClicheEnabled) {
        parts.push(ANTI_CLICHE_RULES);
    }
    const banned = (config.bannedWords || []).map((w) => w.trim()).filter(Boolean);
    if (banned.length > 0) {
        parts.push(`禁用词/避免表达：${banned.join('、')}`);
    }
    // When request rewrite + isolation is ALREADY stripping coding tools at the request layer
    // (or SPreset / zero-tool preset is active), omit the coding-tool restraint note so it never
    // pollutes RP prompts or gets appended behind a trailing assistant prefill.
    const toolsStrippedAtRequest = config.experimentalRequestRewrite === true &&
        config.tavernPromptIsolation === true &&
        config.restrictCodingTools === true;
    if (config.restrictCodingTools && !isZeroToolPreset && !spresetActive && !toolsStrippedAtRequest) {
        parts.push(RESTRICT_TOOLS_NOTE);
    }
    // Only advertise the pseudo reply tool when the request layer actually injects it;
    // when full SPreset auto-compat is active, the SPreset sync channel owns its instructions.
    if (config.experimentalRequestRewrite && !spresetActive && config.pseudoReplyTool && config.pseudoReplyTool.trim()) {
        const toolName = config.pseudoReplyTool.trim();
        parts.push(pseudoToolNote(toolName, false));
    }
    if (config.allowWebSearchHint) {
        parts.push(WEB_SEARCH_HINT);
    }
    return parts.join('\n\n');
}
function buildMemoryBlock(memory) {
    if (!memory || memory.items.length === 0)
        return '';
    const cleaned = memory.items
        .map((item) => sanitizeModelOutput(item.content, 4000))
        .filter(Boolean);
    if (cleaned.length === 0)
        return '';
    return `# 本会话记忆与前情提要\n${cleaned.map((c, i) => `${i + 1}. ${c}`).join('\n')}`;
}
/**
 * Automatically resolves tag/format clashes when a user pairs an opinionated writing preset
 * (e.g. Meowssiah `<game>...</game>`) with a multimedia/ERA character card whose worldbook
 * instructs the model to insert `<img>` / `<video>` / `<audio>` tags inside `<now_plot>`.
 *
 * Returns an empty string when there is no conflict (zero overhead on normal cards/presets).
 */
function buildPresetCardHarmonyNote(presetModules, cardAndLoreText, card) {
    if (presetModules.length === 0 || !cardAndLoreText.trim())
        return '';
    const presetText = presetModules.map((m) => m.body).join('\n');
    const presetTagMatch = /<(game|story|content|maintext|txt|body)>(?:[\s\S]{0,16})<\/\1>/i.exec(presetText);
    const cardPlotTagMatch = /<(now_plot|response)\b/i.exec(cardAndLoreText);
    const regexList = card?.regexScripts ?? [];
    const hasActiveMediaRegex = (tag) => regexList.some((r) => !r.disabled && !r.promptOnly && new RegExp(`<${tag}\\b`, 'i').test(r.findRegex || ''));
    const wantsVideo = /<video>[\s\S]{0,120}<\/video>|视频mp4输出规则/i.test(cardAndLoreText);
    const wantsImg = /<img>[\s\S]{0,120}<\/img>|插图插入任务规则/i.test(cardAndLoreText);
    const wantsAudio = /<audio>[\s\S]{0,120}<\/audio>|音频输出规则/i.test(cardAndLoreText);
    // Only emit when the card/worldbook actually has media tags AND there is a preset envelope or plot-tag clash
    if (!wantsVideo && !wantsImg && !wantsAudio)
        return '';
    if (!presetTagMatch && !cardPlotTagMatch)
        return '';
    const mediaTags = [];
    if (wantsImg)
        mediaTags.push('<img>...</img>');
    if (wantsVideo)
        mediaTags.push('<video>...</video>');
    // Only push <audio> when card has a standalone <audio> regex OR no preset envelope overrides <now_plot>
    if (wantsAudio && (hasActiveMediaRegex('audio') || !presetTagMatch)) {
        mediaTags.push('<audio>...</audio>');
    }
    if (mediaTags.length === 0)
        return '';
    const presetTag = presetTagMatch?.[1];
    const cardPlotTag = cardPlotTagMatch?.[1];
    const lines = [
        '【角色卡与写作预设协同规则（兼容共存）】',
        '当前同时启用了写作预设与角色卡内置媒体/变量规则，二者必须同时满足，不得因正文标签名不同而省略角色卡规则：',
    ];
    if (presetTag) {
        lines.push(`- 正文继续按写作预设要求包裹在 <${presetTag}>...</${presetTag}> 中，同时将 <${presetTag}> 视同角色卡要求的正文区${cardPlotTag ? `（替代 <${cardPlotTag}>）` : ''}；`);
    }
    lines.push(`- 严格遵守角色卡世界书中的媒体规则与路径池，将 ${mediaTags.join('、')} 直接插入正文段落之间（不可编造路径，不可因为正文外壳标签改变而跳过）；`);
    if (/<Variable(?:Edit|Insert|Delete|Think)\b|<UpdateVariable\b/i.test(cardAndLoreText)) {
        lines.push('- 若角色卡要求输出变量更新块（如 <VariableEdit> / <UpdateVariable>），照常保留在回复末尾。');
    }
    return lines.join('\n');
}
/**
 * Assemble the complete system prompt sections + stats for a Tavern session.
 *
 * Aligns cleanly with SillyTavern prompt structure:
 *  - Emits ONLY pure writing-module `content` (never leaks UI module names like `## （不要关）...`)
 *  - Evaluates all enabled modules in exact array order first so `{{setvar}}` / `{{setglobalvar}}`
 *    populate shared `macroVars` before card, worldbooks, style, authorNote, and nsfwPrompt
 *  - Respects explicit ST `slotOrder` (or implicit `char`/`/char` wrapper pairs) so presets wrap
 *    character card & worldbooks in the exact ST order
 */
function buildSystemPrompt(input) {
    const macros = createMacroContext(input);
    // 1. Evaluate writingPreset FIRST in exact module order so {{setvar}} / {{setglobalvar}}
    //    switch modules populate shared macroVars before card, worldbooks, style, authorNote, and nsfwPrompt.
    const evaluated = evaluateWritingModules(input.writingPreset, macros);
    const allEvaluated = evaluated.modules;
    const writingPresetChars = allEvaluated.reduce((sum, m) => sum + m.body.length, 0);
    // ST `injection_position === 1` modules are "in-chat at depth" injections:
    // they belong inside/near recent turns (never at the top of the system rules).
    const tailModules = allEvaluated.filter((m) => m.isTail);
    const tailModuleText = tailModules.map((m) => m.body).join('\n\n');
    const evaluatedModules = allEvaluated.filter((m) => !m.isTail);
    const spresetAutoActive = input.config.experimentalRequestRewrite === true &&
        input.config.spresetAutoCompat !== false &&
        evaluated.isSpresetMeowssiah;
    // 2. Worldbook selection — scanned over a bounded, role-aware window so the previous
    //    assistant reply cannot re-trigger the whole lorebook on the next turn.
    const scanOptions = {
        depth: input.config.worldbookScanDepth,
        userOnly: input.config.worldbookScanUserOnly,
        assistantChars: input.config.worldbookScanAssistantChars,
        maxEntries: input.config.worldbookMaxEntries,
    };
    const activeExtInjections = Array.isArray(input.extensionInjections)
        ? sortPromptInjections(input.extensionInjections.filter((e) => e && e.enabled !== false && typeof e.text === 'string' && e.text.trim().length > 0))
        : [];
    const extScanExtras = activeExtInjections
        .filter((e) => e.scan)
        .map((e) => e.text.trim())
        .filter(Boolean)
        .join('\n\n');
    const baseScanText = input.recentMessages && input.recentMessages.length > 0
        ? buildWorldbookHaystack(input.recentMessages, scanOptions)
        : buildWorldbookHaystack([{ role: 'user', text: input.recentText }], {
            depth: 0,
            userOnly: false,
            assistantChars: 0,
        });
    const scanText = extScanExtras ? `${baseScanText}\n\n${extScanExtras}` : baseScanText;
    const wbResult = selectWorldbookEntries(input.worldbooks, scanText, input.binding.worldbookMode, 48000, scanOptions);
    const ejsCtx = {
        variables: input.variables,
        macroVars: macros.vars,
        worldbooks: input.worldbooks,
        charName: macros.char,
        userName: macros.user,
    };
    const renderCardOrLore = (raw) => expandMacros(evaluateEjsTemplate(raw, ejsCtx), macros).trim();
    const wbBeforeText = wbResult.beforeEntries
        .map((e) => {
        const body = renderCardOrLore(e.content);
        return body ? `### ${e.name}\n${body}` : '';
    })
        .filter(Boolean)
        .join('\n\n');
    const wbAfterText = wbResult.afterEntries
        .map((e) => {
        const body = renderCardOrLore(e.content);
        return body ? `### ${e.name}\n${body}` : '';
    })
        .filter(Boolean)
        .join('\n\n');
    const wbCombinedChars = wbBeforeText.length + wbAfterText.length;
    // 3. Remaining blocks (single deterministic system-prompt assembly)
    const cardText = buildCardBlock(input.card, macros, ejsCtx);
    const cardDescText = input.card?.description.trim()
        ? renderCardOrLore(input.card.description)
        : '';
    const cardPersonalityText = input.card?.personality.trim()
        ? renderCardOrLore(input.card.personality)
        : '';
    const cardScenarioText = input.card?.scenario.trim()
        ? renderCardOrLore(input.card.scenario)
        : '';
    const personaText = buildPersonaBlock(input.persona, macros);
    const styleText = buildStyleBlock(input.config, macros, input.isZeroToolPreset, spresetAutoActive);
    const memoryText = buildMemoryBlock(input.memory);
    const variablesText = input.config.injectVariablesToPrompt && input.variables && Object.keys(input.variables).length > 0
        ? `# 当前会话变量状态（请保持数值与设定一致）\n\`\`\`yaml\n${formatVariablesCompact(input.variables)}\n\`\`\``
        : '';
    const authorNoteEnabled = input.binding.authorNoteEnabled !== false;
    const authorNotePosition = input.binding.authorNotePosition === 'in-chat' ||
        input.binding.authorNotePosition === 'before-prompt'
        ? input.binding.authorNotePosition
        : 'post-history';
    const authorNoteDepthRaw = Number(input.binding.authorNoteDepth);
    const authorNoteDepth = Number.isFinite(authorNoteDepthRaw)
        ? Math.min(Math.max(Math.round(authorNoteDepthRaw), 0), 20)
        : 2;
    const authorNoteRole = input.binding.authorNoteRole === 'user' || input.binding.authorNoteRole === 'assistant'
        ? input.binding.authorNoteRole
        : 'system';
    const renderedAuthorNote = authorNoteEnabled && input.binding.authorNote.trim()
        ? renderCardOrLore(input.binding.authorNote)
        : '';
    const authorNoteText = renderedAuthorNote ? `# 当前场景作者注释\n${renderedAuthorNote}` : '';
    const postHistoryText = input.card?.postHistoryInstructions?.trim()
        ? renderCardOrLore(input.card.postHistoryInstructions)
        : '';
    // 4. Assemble segments using ST-native slotOrder (if present), implicit char//char wrapper, or clean fallback
    //    Track BOTH the flat `segments` (for DSH systemPrompt) AND true pre/post-history split (`stLayout`)
    //    so request-layer rewriting can place post-history modules after the actual conversation turns.
    const segments = [];
    const preSegments = [];
    const preRoleSegments = [];
    const postSegments = [];
    const inChatInjections = tailModules.map((m) => ({
        role: m.role,
        content: sanitizePromptText(m.layoutBody),
        injectionDepth: m.injectionDepth,
    }));
    if (authorNoteText && authorNotePosition === 'in-chat') {
        inChatInjections.push({
            role: authorNoteRole,
            content: sanitizePromptText(authorNoteText),
            injectionDepth: authorNoteDepth,
        });
    }
    const extBeforeBlocks = [];
    const extAfterBlocks = [];
    const extInChatFlatTexts = [];
    for (const ext of activeExtInjections) {
        const rendered = renderCardOrLore(ext.text);
        if (!rendered)
            continue;
        if (ext.position === 'before-prompt') {
            extBeforeBlocks.push({ role: ext.role, text: rendered });
        }
        else if (ext.position === 'in-chat') {
            inChatInjections.push({
                role: ext.role,
                content: sanitizePromptText(rendered),
                injectionDepth: ext.depth,
            });
            extInChatFlatTexts.push(rendered);
        }
        else {
            extAfterBlocks.push({ role: ext.role, text: rendered });
        }
    }
    const pushPre = (text, role = 'system', layoutText) => {
        if (!text)
            return;
        segments.push(text);
        preSegments.push(text);
        preRoleSegments.push({ role, content: layoutText || text });
    };
    const pushPost = (content, role = 'system', layoutText) => {
        if (!content)
            return;
        segments.push(content);
        postSegments.push({ role, content: layoutText || content });
    };
    /** Insert plugin-owned post-history guidance BEFORE any trailing `assistant` prefill module. */
    const pushPostBeforeAssistantPrefill = (content, role = 'system') => {
        if (!content)
            return;
        segments.push(content);
        let insertAt = postSegments.length;
        while (insertAt > 0 && postSegments[insertAt - 1].role === 'assistant') {
            insertAt--;
        }
        postSegments.splice(insertAt, 0, { role, content });
    };
    const placeAuthorNoteTail = () => {
        if (!authorNoteText)
            return;
        if (authorNotePosition === 'in-chat') {
            // In non-rewrite DSH mode, still surface in-chat author's note at tail of system prompt.
            segments.push(authorNoteText);
        }
        else if (authorNotePosition === 'post-history') {
            pushPostBeforeAssistantPrefill(authorNoteText, authorNoteRole);
        }
    };
    const slotOrder = input.writingPreset?.slotOrder;
    const hasExplicitSlots = Array.isArray(slotOrder) && slotOrder.some((token) => token.startsWith('@slot:'));
    if (hasExplicitSlots && slotOrder) {
        const modById = new Map(evaluatedModules.map((m) => [m.id, m]));
        const placedModIds = new Set();
        const hasSplitCardSlots = slotOrder.includes('@slot:charPersonality') || slotOrder.includes('@slot:scenario');
        let placedWbBefore = false;
        let placedWbAfter = false;
        let placedCard = false;
        let placedPersona = false;
        let passedChatHistory = false;
        const appendCardBundle = () => {
            if (placedCard || !cardText)
                return;
            placedCard = true;
            pushPre(cardText);
        };
        for (const token of slotOrder) {
            if (token === '@slot:worldInfoBefore') {
                if (wbBeforeText && !placedWbBefore) {
                    placedWbBefore = true;
                    pushPre(wbBeforeText);
                }
            }
            else if (token === '@slot:worldInfoAfter') {
                if (wbAfterText && !placedWbAfter) {
                    placedWbAfter = true;
                    pushPre(wbAfterText);
                }
            }
            else if (token === '@slot:personaDescription') {
                if (personaText && input.persona?.position !== 'depth' && !placedPersona) {
                    placedPersona = true;
                    pushPre(personaText);
                }
            }
            else if (token === '@slot:charDescription') {
                if (hasSplitCardSlots) {
                    placedCard = true;
                    if (cardDescText)
                        pushPre(cardDescText);
                    if (input.card?.systemPrompt?.trim()) {
                        pushPre(expandMacros(input.card.systemPrompt, macros).trim());
                    }
                }
                else {
                    appendCardBundle();
                }
            }
            else if (token === '@slot:charPersonality') {
                if (cardPersonalityText)
                    pushPre(cardPersonalityText);
            }
            else if (token === '@slot:scenario') {
                if (cardScenarioText)
                    pushPre(cardScenarioText);
            }
            else if (token === '@slot:chatHistory') {
                // Place session memory & variables right at the chat-history boundary,
                // and route everything after `@slot:chatHistory` into `postSegments`.
                if (memoryText)
                    pushPre(memoryText);
                if (variablesText)
                    pushPre(variablesText);
                passedChatHistory = true;
            }
            else {
                const mod = modById.get(token);
                if (mod && !placedModIds.has(mod.id)) {
                    placedModIds.add(mod.id);
                    if (passedChatHistory) {
                        pushPost(mod.body, mod.role, mod.layoutBody);
                    }
                    else {
                        pushPre(mod.body, mod.role, mod.layoutBody);
                    }
                }
            }
        }
        // Append any unplaced resources cleanly so nothing configured by user is ever silently dropped
        if (wbBeforeText && !placedWbBefore) {
            segments.unshift(wbBeforeText);
            preSegments.unshift(wbBeforeText);
            preRoleSegments.unshift({ role: 'system', content: wbBeforeText });
        }
        if (personaText && !placedPersona && input.persona?.position !== 'depth')
            pushPre(personaText);
        if (cardText && !placedCard)
            pushPre(cardText);
        if (wbAfterText && !placedWbAfter)
            pushPre(wbAfterText);
        for (const mod of evaluatedModules) {
            if (!placedModIds.has(mod.id)) {
                if (passedChatHistory)
                    pushPost(mod.body, mod.role, mod.layoutBody);
                else
                    pushPre(mod.body, mod.role, mod.layoutBody);
            }
        }
        if (!slotOrder.includes('@slot:chatHistory')) {
            if (memoryText)
                pushPre(memoryText);
            if (variablesText)
                pushPre(variablesText);
        }
        if (tailModuleText)
            segments.push(tailModuleText);
        if (styleText)
            pushPostBeforeAssistantPrefill(styleText);
        placeAuthorNoteTail();
        if (postHistoryText)
            pushPostBeforeAssistantPrefill(postHistoryText);
    }
    else {
        const charPair = findImplicitCharWrapperPair(evaluatedModules);
        if (charPair) {
            // Already-imported ST preset with explicit <char> / </char> wrapper modules (e.g. Meowssiah):
            // wrap worldbooks + card cleanly between the opener and closer in ST order!
            for (let i = 0; i <= charPair.openIdx; i++) {
                const mod = evaluatedModules[i];
                pushPre(mod.body, mod.role, mod.layoutBody);
            }
            if (wbBeforeText)
                pushPre(wbBeforeText);
            if (personaText && input.persona?.position === 'before')
                pushPre(personaText);
            if (cardText)
                pushPre(cardText);
            if (personaText && (!input.persona || input.persona.position === 'after'))
                pushPre(personaText);
            if (wbAfterText)
                pushPre(wbAfterText);
            let inPost = false;
            for (let i = charPair.openIdx + 1; i < evaluatedModules.length; i++) {
                const mod = evaluatedModules[i];
                if (mod.startsPostHistory)
                    inPost = true;
                if (inPost)
                    pushPost(mod.body, mod.role, mod.layoutBody);
                else
                    pushPre(mod.body, mod.role, mod.layoutBody);
            }
            if (memoryText)
                pushPre(memoryText);
            if (variablesText)
                pushPre(variablesText);
            if (tailModuleText)
                segments.push(tailModuleText);
            if (styleText)
                pushPostBeforeAssistantPrefill(styleText);
            placeAuthorNoteTail();
            if (postHistoryText)
                pushPostBeforeAssistantPrefill(postHistoryText);
        }
        else {
            // Standard fallback assembly (pure writing-preset content without UI headings)
            const writingPresetText = evaluatedModules.map((m) => m.body).join('\n\n');
            if (wbBeforeText)
                pushPre(`# 世界书设定（前置）\n${wbBeforeText}`);
            if (personaText && input.persona?.position === 'before')
                pushPre(personaText);
            if (cardText)
                pushPre(cardText);
            if (personaText && (!input.persona || input.persona.position === 'after'))
                pushPre(personaText);
            if (wbAfterText)
                pushPre(`# 世界书设定\n${wbAfterText}`);
            if (writingPresetText)
                pushPre(writingPresetText);
            if (styleText)
                pushPostBeforeAssistantPrefill(styleText);
            if (memoryText)
                pushPre(memoryText);
            if (variablesText)
                pushPre(variablesText);
            if (tailModuleText)
                segments.push(tailModuleText);
            placeAuthorNoteTail();
            if (postHistoryText)
                pushPostBeforeAssistantPrefill(postHistoryText);
        }
    }
    if (authorNoteText && authorNotePosition === 'before-prompt') {
        segments.unshift(authorNoteText);
        preSegments.unshift(authorNoteText);
        preRoleSegments.unshift({ role: authorNoteRole, content: authorNoteText });
    }
    if (extBeforeBlocks.length > 0) {
        for (let i = extBeforeBlocks.length - 1; i >= 0; i--) {
            const blk = extBeforeBlocks[i];
            segments.unshift(blk.text);
            preSegments.unshift(blk.text);
            preRoleSegments.unshift({ role: blk.role, content: blk.text });
        }
    }
    for (const blk of extAfterBlocks) {
        pushPostBeforeAssistantPrefill(blk.text, blk.role);
    }
    for (const flatTxt of extInChatFlatTexts) {
        // In non-rewrite DSH mode, still surface in-chat extension injections at tail of system prompt.
        segments.push(flatTxt);
    }
    // Harmonize writing-preset story envelope (e.g. <game>) with card media rules (<img>/<video>/<audio>)
    const harmonyNote = buildPresetCardHarmonyNote(allEvaluated, [cardText, wbBeforeText, wbAfterText].filter(Boolean).join('\n'), input.card);
    if (harmonyNote) {
        pushPostBeforeAssistantPrefill(harmonyNote, 'system');
    }
    if (personaText && input.persona?.position === 'depth') {
        const depth = clampPersonaDepth(input.persona.depth);
        // depth 0 = closest to top, depth 4 = closest to end
        const insertIdx = Math.min(Math.round((depth / 4) * segments.length), segments.length);
        segments.splice(insertIdx, 0, personaText);
        const preInsertIdx = Math.min(Math.round((depth / 4) * preSegments.length), preSegments.length);
        preSegments.splice(preInsertIdx, 0, personaText);
        preRoleSegments.splice(preInsertIdx, 0, { role: input.persona.role || 'system', content: personaText });
    }
    const rawCardSection = segments.filter(Boolean).join('\n\n');
    const cardSection = sanitizePromptText(rawCardSection);
    // 5. User-owned NSFW slot (strictly OFF by default)
    const rawNsfw = input.config.nsfwEnabled && input.config.nsfwPrompt.trim()
        ? expandMacros(input.config.nsfwPrompt, macros).trim()
        : '';
    const nsfwSection = sanitizePromptText(rawNsfw);
    if (nsfwSection) {
        let insertAt = postSegments.length;
        while (insertAt > 0 && postSegments[insertAt - 1].role === 'assistant') {
            insertAt--;
        }
        postSegments.splice(insertAt, 0, { role: 'system', content: nsfwSection });
    }
    const chatSquash = input.writingPreset?.spresetMeta?.chatSquash;
    const stLayout = {
        preHistorySystem: sanitizePromptText(preSegments.filter(Boolean).join('\n\n')),
        preHistorySegments: preRoleSegments
            .map((seg) => ({ ...seg, content: sanitizePromptText(seg.content) }))
            .filter((seg) => seg.content.trim().length > 0),
        inChatInjections: inChatInjections.filter((seg) => seg.content.trim().length > 0),
        postHistorySegments: postSegments
            .map((seg) => ({ ...seg, content: sanitizePromptText(seg.content) }))
            .filter((seg) => seg.content.trim().length > 0),
        isSpresetMeowssiah: evaluated.isSpresetMeowssiah,
        ...(evaluated.detectedReplyTool ? { detectedReplyTool: evaluated.detectedReplyTool } : {}),
        ...(chatSquash?.enabled ? { chatSquash } : {}),
        ...(evaluated.clewdRegexRules.length > 0 ? { clewdRegexRules: evaluated.clewdRegexRules } : {}),
    };
    // 6. Truthful section stats matching promptPreview 1:1
    const totalChars = cardSection.length + nsfwSection.length;
    const stats = {
        card: cardText.length,
        persona: personaText.length,
        worldbook: wbCombinedChars,
        writingPreset: writingPresetChars,
        memory: memoryText.length,
        variables: variablesText.length,
        style: styleText.length,
        authorNote: authorNoteText.length,
        nsfw: nsfwSection.length,
        totalChars,
        estimatedTokens: estimateTokens(cardSection) + estimateTokens(nsfwSection),
        matchedWorldbookEntries: wbResult.matchedNames,
    };
    return { cardSection, nsfwSection, stats, stLayout };
}

/**
 * Layer 1 — Pure Inspector & Diagnostics Engine (zero Node FS / zero DOM).
 *
 * Powers the v3.4.0 Request, Worldbook, EJS & Regex Debugging Lab:
 *  - `summarizeRewriteRequest`: compacts live rewritten LLM requests into bounded traces
 *  - `traceWorldbookSelection`: explains why every lore entry was kept, evicted, or missed
 *  - `traceRegexRules`: step-by-step regex hit/skip/diff/artifact tracer
 */
const MAX_TRACE_CONTENT_CHARS = 12_000;
const MAX_PREVIEW_CHARS = 240;
function estimateTokensRough(text) {
    if (!text)
        return 0;
    // CJK ~1.5 chars/token, Latin ~4 chars/token; blended heuristic matching prompt-builder
    let cjk = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0x4e00 && code <= 0x9fff)
            cjk++;
    }
    const other = text.length - cjk;
    return Math.max(1, Math.ceil(cjk * 0.72 + other * 0.28));
}
function clipText(raw, max) {
    const s = String(raw || '');
    if (s.length <= max)
        return s;
    return `${s.slice(0, max)}\n…（已截断，原始共 ${s.length} 字）`;
}
function formatMessageForTrace(msg, index) {
    const role = typeof msg.role === 'string' ? msg.role : 'unknown';
    const blocks = toBlocks(msg.content);
    const blockTypes = [];
    const toolCalls = [];
    let content = '';
    if (typeof msg.content === 'string') {
        blockTypes.push('text');
        content = msg.content;
    }
    else if (blocks) {
        const parts = [];
        for (const b of blocks) {
            const t = typeof b.type === 'string' ? b.type : 'unknown';
            if (!blockTypes.includes(t))
                blockTypes.push(t);
            if (t === 'text' && typeof b.text === 'string') {
                parts.push(b.text);
            }
            else if (t === 'tool-call') {
                const name = typeof b.name === 'string' ? b.name : 'tool';
                toolCalls.push(name);
                const args = typeof b.arguments === 'string' ? b.arguments : '';
                parts.push(`[tool-call ${name}] ${args}`);
            }
            else if (t === 'image') {
                parts.push('[image]');
            }
            else if (t === 'reasoning') {
                parts.push(`[reasoning ${typeof b.text === 'string' ? b.text.length : 0} chars]`);
            }
        }
        content = parts.join('\n');
    }
    else {
        content = extractMessageText(msg);
    }
    const chars = content.length;
    const singleLine = content.replace(/\s+/g, ' ').trim();
    return {
        index,
        role,
        chars,
        estimatedTokens: estimateTokensRough(content),
        blockTypes,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(typeof msg.toolCallId === 'string' && msg.toolCallId ? { toolCallId: msg.toolCallId } : {}),
        preview: singleLine.length > MAX_PREVIEW_CHARS ? `${singleLine.slice(0, MAX_PREVIEW_CHARS)}…` : singleLine,
        content: clipText(content, MAX_TRACE_CONTENT_CHARS),
    };
}
/**
 * Compact an outgoing LLM request into an inspection trace entry safe for an in-memory ring buffer.
 */
function summarizeRewriteRequest(input) {
    const tracedMessages = input.messages.map((m, idx) => formatMessageForTrace(m, idx));
    let totalChars = 0;
    let estimatedTokens = 0;
    for (const m of tracedMessages) {
        totalChars += m.chars;
        estimatedTokens += m.estimatedTokens;
    }
    const toolNames = [];
    if (Array.isArray(input.tools)) {
        for (const t of input.tools) {
            if (isPlainRecord$2(t) && typeof t.name === 'string' && t.name) {
                toolNames.push(t.name);
            }
        }
    }
    return {
        id: input.id,
        timestamp: input.timestamp ?? Date.now(),
        sessionId: input.sessionId,
        provider: input.provider,
        model: input.model,
        mode: input.mode,
        rewriteActive: input.rewriteActive,
        suppressedReasoning: input.suppressedReasoning,
        ...(typeof input.clampedMaxTokens === 'number' ? { clampedMaxTokens: input.clampedMaxTokens } : {}),
        originalMessageCount: input.originalMessageCount,
        finalMessageCount: tracedMessages.length,
        droppedContextCount: input.droppedContextCount,
        strippedBlocks: input.strippedBlocks,
        appliedPromptRuleIds: input.appliedPromptRuleIds,
        toolNames,
        totalChars,
        estimatedTokens,
        messages: tracedMessages,
    };
}
/**
 * Trace every worldbook entry's fate (constant, keyword, full, evicted-max, evicted-chars, missed,
 * disabled, skipped-initvar) plus EJS evaluation impact, mirroring `selectWorldbookEntries()`.
 */
function traceWorldbookSelection(books, recentText, overrideMode = 'inherit', maxChars = 48_000, options = {}, ejsCtx) {
    const haystackRaw = stripScanNoise(String(recentText || ''));
    const haystack = haystackRaw.toLowerCase();
    const maxEntries = Number.isFinite(options.maxEntries)
        ? Math.max(0, Math.round(options.maxEntries))
        : 12;
    const scanDepth = Number.isFinite(options.depth) ? Math.max(0, Math.round(options.depth)) : 2;
    const userOnly = options.userOnly === true;
    const embeddedConstantCandidates = [];
    const regularConstantCandidates = [];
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
            if (book.source === 'embedded' && entry.constant) {
                embeddedConstantCandidates.push({ book, entry, kind: 'constant', matchedKeys: [] });
            }
            else if (effectiveMode === 'full') {
                regularConstantCandidates.push({ book, entry, kind: 'full', matchedKeys: [] });
            }
            else if (entry.constant) {
                regularConstantCandidates.push({ book, entry, kind: 'constant', matchedKeys: [] });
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
    embeddedConstantCandidates.sort((a, b) => a.entry.order - b.entry.order);
    regularConstantCandidates.sort((a, b) => a.entry.order - b.entry.order);
    keywordCandidates.sort((a, b) => Number(b.book.source === 'embedded') - Number(a.book.source === 'embedded') ||
        a.entry.order - b.entry.order);
    let kept;
    const evictedMax = [];
    if (maxEntries > 0) {
        const keptEmbeddedConst = embeddedConstantCandidates;
        const keptRegularConst = regularConstantCandidates.slice(0, maxEntries);
        evictedMax.push(...regularConstantCandidates.slice(maxEntries));
        const remaining = keptEmbeddedConst.length >= maxEntries
            ? Math.min(maxEntries, 6)
            : Math.max(0, maxEntries - keptEmbeddedConst.length - keptRegularConst.length);
        const keptKw = remaining > 0 ? keywordCandidates.slice(0, remaining) : [];
        evictedMax.push(...keywordCandidates.slice(remaining));
        kept = [...keptEmbeddedConst, ...keptRegularConst, ...keptKw].sort((a, b) => a.entry.order - b.entry.order);
    }
    else {
        kept = [...embeddedConstantCandidates, ...regularConstantCandidates, ...keywordCandidates].sort((a, b) => a.entry.order - b.entry.order);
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
 * Step-by-step regex tracer: executes each rule sequentially using the real `applyRegexRules`
 * engine while reporting why non-matching rules were skipped (disabled, placement, mode, depth,
 * invalid pattern) and what each matched rule changed.
 */
function traceRegexRules(input, rules, opts) {
    let current = String(input ?? '');
    const steps = [];
    let appliedCount = 0;
    let statusBarHtml = null;
    const renderedArtifacts = [];
    const seenHtml = new Set();
    for (const rule of rules) {
        const placements = Array.isArray(rule.placement) && rule.placement.length > 0 ? rule.placement : [2];
        const scope = rule.scope ?? 'global';
        const baseStep = {
            ruleId: rule.id,
            ruleName: rule.name || rule.id,
            scope,
            placement: placements,
            mode: opts.mode,
            matched: false,
            beforeChars: current.length,
            afterChars: current.length,
            artifactDialects: [],
        };
        if (rule.disabled) {
            steps.push({ ...baseStep, skippedReason: '已禁用' });
            continue;
        }
        if (!rule.findRegex || !String(rule.findRegex).trim()) {
            steps.push({ ...baseStep, skippedReason: '空正则表达式' });
            continue;
        }
        if (!placements.includes(opts.placement)) {
            steps.push({ ...baseStep, skippedReason: `作用域不匹配（需 placement=${opts.placement}）` });
            continue;
        }
        if (opts.mode === 'display' && rule.promptOnly && !rule.markdownOnly) {
            steps.push({ ...baseStep, skippedReason: '仅请求期 promptOnly' });
            continue;
        }
        if (opts.mode === 'prompt' && !rule.promptOnly) {
            steps.push({ ...baseStep, skippedReason: '非 promptOnly 规则' });
            continue;
        }
        if (typeof opts.depth === 'number') {
            if (typeof rule.minDepth === 'number' && opts.depth < rule.minDepth) {
                steps.push({ ...baseStep, skippedReason: `深度 ${opts.depth} < minDepth ${rule.minDepth}` });
                continue;
            }
            if (typeof rule.maxDepth === 'number' && opts.depth > rule.maxDepth) {
                steps.push({ ...baseStep, skippedReason: `深度 ${opts.depth} > maxDepth ${rule.maxDepth}` });
                continue;
            }
        }
        const compiled = compileRegexPattern(rule.findRegex, rule.substituteRegex, opts.macros);
        if (!compiled) {
            steps.push({ ...baseStep, skippedReason: '正则语法编译失败' });
            continue;
        }
        // Grab first match preview before running the rule
        const firstMatch = compiled.exec(current)?.[0];
        const single = applyRegexRules(current, [rule], opts);
        const changed = single.appliedCount > 0 || single.text !== current;
        if (changed) {
            appliedCount++;
            current = single.text;
            if (single.statusBarHtml)
                statusBarHtml = single.statusBarHtml;
            for (const art of single.renderedArtifacts) {
                if (!seenHtml.has(art.html)) {
                    seenHtml.add(art.html);
                    renderedArtifacts.push(art);
                }
            }
        }
        steps.push({
            ...baseStep,
            matched: changed,
            afterChars: current.length,
            ...(firstMatch ? { matchPreview: firstMatch.replace(/\s+/g, ' ').slice(0, 140) } : {}),
            ...(changed
                ? {
                    replacePreview: (single.renderedArtifacts[0]?.html || single.text)
                        .replace(/\s+/g, ' ')
                        .slice(0, 140),
                }
                : {}),
            artifactDialects: single.renderedArtifacts.map((a) => `${a.dialect}@${a.position}`),
        });
    }
    return {
        steps,
        finalText: current,
        appliedCount,
        statusBarHtml,
        renderedArtifacts,
    };
}

/**
 * Layer 1 (Pure) — Extended Local ComfyUI Workflows:
 *  - Qwen-Image 2.1 Standard (25-step higher-precision anatomy & composition)
 *  - Qwen-Image 2.1 Turbo Image Edit (surgical local repair / modification via reference image)
 *  - Wan 2.2 TI2V-5B Video Generation (unified I2V + T2V, 24 fps MP4, fp8_e4m3fn optimized for 16GB VRAM)
 */
const QWEN_IMAGE_21_TURBO_SIGMAS = '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0';
const DEFAULT_WAN_NEGATIVE_PROMPT = '色调艳丽，过曝，静态，细节模糊不清，字幕，静止，整体发灰，最差质量，低质量，残缺，多余的手指，畸形的，毁容的，肢体融合';
function clampImageDimension(value, fallback = 1024) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.max(512, Math.min(2048, Math.round(n / 64) * 64));
}
function normalizeSeed(value) {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) {
        return Math.floor(n) % 2147483647;
    }
    return Math.floor(Math.random() * 2147483646) + 1;
}
function clampStandardSteps(value, fallback = 25) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.max(8, Math.min(50, Math.round(n)));
}
function clampEditResolution(value, fallback = 768) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    if (n <= 0)
        return 0;
    return Math.max(512, Math.min(1536, Math.round(n / 32) * 32));
}
function clampVideoDimension(value, fallback = 512) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.max(384, Math.min(1280, Math.round(n / 32) * 32));
}
/**
 * Wan 2.2 temporal latent expects frame counts of `4k + 1` (e.g. 25, 33, 49, 65, 81, 121).
 */
function clampVideoFrames(value, fallback = 49) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    const bounded = Math.max(17, Math.min(121, Math.round(n)));
    const k = Math.max(4, Math.round((bounded - 1) / 4));
    return k * 4 + 1;
}
function clampVideoSteps(value, fallback = 16) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.max(6, Math.min(40, Math.round(n)));
}
function clampVideoFps(value, fallback = 24) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return fallback;
    return Math.max(8, Math.min(30, Math.round(n)));
}
/**
 * Build the verified 9-node ComfyUI API workflow for Qwen-Image 2.1 Standard (non-Turbo, 25 steps).
 */
function buildQwenImage21StandardWorkflow(config, params) {
    const width = clampImageDimension(params.width, 832);
    const height = clampImageDimension(params.height, 1216);
    const resolution = Math.max(width, height);
    const seed = normalizeSeed(params.seed);
    const steps = clampStandardSteps(params.steps ?? config.standardSteps, 25);
    const filenamePrefix = params.filenamePrefix || 'dsh_tavern_std';
    return {
        '1': {
            class_type: 'UNETLoader',
            inputs: {
                unet_name: config.standardUnetName || 'qwen_image_2.1_int8_convrot.safetensors',
                weight_dtype: 'default',
            },
        },
        '2': {
            class_type: 'QwenImage21Cache',
            inputs: {
                model: ['1', 0],
                device: 'auto',
                dtype: 'default',
            },
        },
        '3': {
            class_type: 'CLIPLoader',
            inputs: {
                clip_name: config.clipName || 'qwen3vl_8b_int8_convrot.safetensors',
                type: 'qwen_image',
                device: 'default',
            },
        },
        '4': {
            class_type: 'VAELoader',
            inputs: {
                vae_name: config.vaeName || 'qwen_image_2.1_vae_bf16.safetensors',
            },
        },
        '5': {
            class_type: 'TextEncodeQwenImage21',
            inputs: {
                clip: ['3', 0],
                prompt: params.prompt,
                negative_prompt: params.negativePrompt,
                resolution,
            },
        },
        '6': {
            class_type: 'EmptyLatentImage',
            inputs: {
                width,
                height,
                batch_size: 1,
            },
        },
        '7': {
            class_type: 'KSampler',
            inputs: {
                model: ['2', 0],
                positive: ['5', 0],
                negative: ['5', 1],
                latent_image: ['6', 0],
                seed,
                steps,
                cfg: 1.0,
                sampler_name: 'euler',
                scheduler: 'simple',
                denoise: 1.0,
            },
        },
        '8': {
            class_type: 'VAEDecode',
            inputs: {
                samples: ['7', 0],
                vae: ['4', 0],
            },
        },
        '9': {
            class_type: 'SaveImage',
            inputs: {
                images: ['8', 0],
                filename_prefix: filenamePrefix,
            },
        },
    };
}
/**
 * Build the verified 13-node ComfyUI API workflow for Qwen-Image 2.1 Turbo Image Edit.
 * Reuses the exact same 3 Turbo weights with `LoadImage` spliced into `TextEncodeQwenImage21`.
 */
function buildQwenImage21EditWorkflow(config, params) {
    const resolution = clampEditResolution(params.resolution ?? config.editResolution, 768);
    const seed = normalizeSeed(params.seed);
    const filenamePrefix = params.filenamePrefix || 'dsh_tavern_edit';
    return {
        '1': {
            class_type: 'UNETLoader',
            inputs: {
                unet_name: config.unetName || 'qwen_image_2.1_turbo_int8_convrot.safetensors',
                weight_dtype: 'default',
            },
        },
        '2': {
            class_type: 'QwenImage21Cache',
            inputs: {
                model: ['1', 0],
                device: 'auto',
                dtype: 'default',
            },
        },
        '3': {
            class_type: 'CLIPLoader',
            inputs: {
                clip_name: config.clipName || 'qwen3vl_8b_int8_convrot.safetensors',
                type: 'qwen_image',
                device: 'default',
            },
        },
        '4': {
            class_type: 'VAELoader',
            inputs: {
                vae_name: config.vaeName || 'qwen_image_2.1_vae_bf16.safetensors',
            },
        },
        '6': {
            class_type: 'LoadImage',
            inputs: {
                image: params.inputImageName,
            },
        },
        '5': {
            class_type: 'TextEncodeQwenImage21',
            inputs: {
                clip: ['3', 0],
                vae: ['4', 0],
                'images.image_1': ['6', 0],
                prompt: params.prompt,
                negative_prompt: params.negativePrompt ?? '',
                resolution,
            },
        },
        '7': {
            class_type: 'RandomNoise',
            inputs: {
                noise_seed: seed,
            },
        },
        '8': {
            class_type: 'KSamplerSelect',
            inputs: {
                sampler_name: 'euler',
            },
        },
        '9': {
            class_type: 'ManualSigmas',
            inputs: {
                sigmas: QWEN_IMAGE_21_TURBO_SIGMAS,
            },
        },
        '10': {
            class_type: 'CFGGuider',
            inputs: {
                model: ['2', 0],
                positive: ['5', 0],
                negative: ['5', 1],
                cfg: 1.0,
            },
        },
        '11': {
            class_type: 'SamplerCustomAdvanced',
            inputs: {
                noise: ['7', 0],
                guider: ['10', 0],
                sampler: ['8', 0],
                sigmas: ['9', 0],
                latent_image: ['5', 2],
            },
        },
        '12': {
            class_type: 'VAEDecode',
            inputs: {
                samples: ['11', 0],
                vae: ['4', 0],
            },
        },
        '13': {
            class_type: 'SaveImage',
            inputs: {
                images: ['12', 0],
                filename_prefix: filenamePrefix,
            },
        },
    };
}
/**
 * Build the verified ComfyUI API workflow for Wan 2.2 TI2V-5B (both I2V & T2V).
 * When `inputImageName` is provided, binds `LoadImage` into `Wan22ImageToVideoLatent.start_image`.
 */
function buildWan22Ti2v5bWorkflow(config, params) {
    const width = clampVideoDimension(params.width ?? config.videoWidth, 512);
    const height = clampVideoDimension(params.height ?? config.videoHeight, 512);
    const frames = clampVideoFrames(params.frames ?? config.videoFrames, 49);
    const steps = clampVideoSteps(params.steps ?? config.videoSteps, 16);
    const fps = clampVideoFps(params.fps ?? config.videoFps, 24);
    const seed = normalizeSeed(params.seed);
    const filenamePrefix = params.filenamePrefix || 'video/dsh_tavern_wan22';
    const weightDtype = config.videoWeightDtype === 'default' ? 'default' : 'fp8_e4m3fn';
    const latentInputs = {
        vae: ['4', 0],
        width,
        height,
        length: frames,
        batch_size: 1,
    };
    const graph = {
        '1': {
            class_type: 'UNETLoader',
            inputs: {
                unet_name: config.videoUnetName || 'wan2.2_ti2v_5B_fp16.safetensors',
                weight_dtype: weightDtype,
            },
        },
        '2': {
            class_type: 'ModelSamplingSD3',
            inputs: {
                model: ['1', 0],
                shift: 8.0,
            },
        },
        '3': {
            class_type: 'CLIPLoader',
            inputs: {
                clip_name: config.videoClipName || 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
                type: 'wan',
                device: 'default',
            },
        },
        '4': {
            class_type: 'VAELoader',
            inputs: {
                vae_name: config.videoVaeName || 'wan2.2_vae.safetensors',
            },
        },
        '6': {
            class_type: 'CLIPTextEncode',
            inputs: {
                clip: ['3', 0],
                text: params.prompt,
            },
        },
        '7': {
            class_type: 'CLIPTextEncode',
            inputs: {
                clip: ['3', 0],
                text: params.negativePrompt?.trim() || DEFAULT_WAN_NEGATIVE_PROMPT,
            },
        },
        '8': {
            class_type: 'Wan22ImageToVideoLatent',
            inputs: latentInputs,
        },
        '9': {
            class_type: 'KSampler',
            inputs: {
                model: ['2', 0],
                positive: ['6', 0],
                negative: ['7', 0],
                latent_image: ['8', 0],
                seed,
                steps,
                cfg: 5.0,
                sampler_name: 'uni_pc',
                scheduler: 'simple',
                denoise: 1.0,
            },
        },
        '10': {
            class_type: 'VAEDecode',
            inputs: {
                samples: ['9', 0],
                vae: ['4', 0],
            },
        },
        '11': {
            class_type: 'CreateVideo',
            inputs: {
                images: ['10', 0],
                fps,
            },
        },
        '12': {
            class_type: 'SaveVideo',
            inputs: {
                video: ['11', 0],
                filename_prefix: filenamePrefix,
                format: 'auto',
                codec: 'auto',
            },
        },
    };
    if (params.inputImageName && params.inputImageName.trim()) {
        graph['5'] = {
            class_type: 'LoadImage',
            inputs: {
                image: params.inputImageName.trim(),
            },
        };
        latentInputs.start_image = ['5', 0];
    }
    return graph;
}

/**
 * Layer 1 (Pure) — ComfyUI API Workflow Builder & Scene Prompt Composer.
 *
 * Ships with a built-in 13-node workflow for `Qwen-Image 2.1 Turbo (int8)` (which
 * natively understands Chinese & English natural-language scene prompts in 8 steps)
 * and also supports arbitrary user-supplied ComfyUI API workflow JSON templates.
 */
const DEFAULT_COMFYUI_CONFIG = {
    enabled: false,
    baseUrl: 'http://127.0.0.1:8188',
    workflowMode: 'qwen-image-2.1-turbo',
    customWorkflowJson: '',
    unetName: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
    standardUnetName: 'qwen_image_2.1_int8_convrot.safetensors',
    standardSteps: 25,
    editResolution: 768,
    clipName: 'qwen3vl_8b_int8_convrot.safetensors',
    vaeName: 'qwen_image_2.1_vae_bf16.safetensors',
    width: 1024,
    height: 1024,
    stylePrefix: '电影级光影，精致二次元厚涂插画风格，细腻氛围与人物神态，高画质',
    negativePrompt: '低画质，模糊，畸形手指，多余肢体，文字水印，拼贴画，裁剪过度',
    includeCardAppearance: true,
    useLlmPromptRefine: false,
    showMessageButton: true,
    timeoutSec: 120,
    videoUnetName: 'wan2.2_ti2v_5B_fp16.safetensors',
    videoClipName: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
    videoVaeName: 'wan2.2_vae.safetensors',
    videoWeightDtype: 'fp8_e4m3fn',
    videoWidth: 512,
    videoHeight: 512,
    videoFrames: 49,
    videoSteps: 16,
    videoFps: 24,
};
/**
 * Build the verified 13-node ComfyUI API workflow for Qwen-Image 2.1 Turbo.
 */
function buildQwenImage21TurboWorkflow(config, params) {
    const width = clampImageDimension(params.width, 1024);
    const height = clampImageDimension(params.height, 1024);
    const resolution = Math.max(width, height);
    const seed = normalizeSeed(params.seed);
    const filenamePrefix = params.filenamePrefix || 'dsh_tavern';
    return {
        '1': {
            class_type: 'UNETLoader',
            inputs: {
                unet_name: config.unetName || DEFAULT_COMFYUI_CONFIG.unetName,
                weight_dtype: 'default',
            },
        },
        '2': {
            class_type: 'QwenImage21Cache',
            inputs: {
                model: ['1', 0],
                device: 'auto',
                dtype: 'default',
            },
        },
        '3': {
            class_type: 'CLIPLoader',
            inputs: {
                clip_name: config.clipName || DEFAULT_COMFYUI_CONFIG.clipName,
                type: 'qwen_image',
                device: 'default',
            },
        },
        '4': {
            class_type: 'VAELoader',
            inputs: {
                vae_name: config.vaeName || DEFAULT_COMFYUI_CONFIG.vaeName,
            },
        },
        '5': {
            class_type: 'TextEncodeQwenImage21',
            inputs: {
                clip: ['3', 0],
                prompt: params.prompt,
                negative_prompt: params.negativePrompt,
                resolution,
            },
        },
        '6': {
            class_type: 'EmptyLatentImage',
            inputs: {
                width,
                height,
                batch_size: 1,
            },
        },
        '7': {
            class_type: 'RandomNoise',
            inputs: {
                noise_seed: seed,
            },
        },
        '8': {
            class_type: 'KSamplerSelect',
            inputs: {
                sampler_name: 'euler',
            },
        },
        '9': {
            class_type: 'ManualSigmas',
            inputs: {
                sigmas: QWEN_IMAGE_21_TURBO_SIGMAS,
            },
        },
        '10': {
            class_type: 'CFGGuider',
            inputs: {
                model: ['2', 0],
                positive: ['5', 0],
                negative: ['5', 1],
                cfg: 1.0,
            },
        },
        '11': {
            class_type: 'SamplerCustomAdvanced',
            inputs: {
                noise: ['7', 0],
                guider: ['10', 0],
                sampler: ['8', 0],
                sigmas: ['9', 0],
                latent_image: ['6', 0],
            },
        },
        '12': {
            class_type: 'VAEDecode',
            inputs: {
                samples: ['11', 0],
                vae: ['4', 0],
            },
        },
        '13': {
            class_type: 'SaveImage',
            inputs: {
                images: ['12', 0],
                filename_prefix: filenamePrefix,
            },
        },
    };
}
function walkReplacePlaceholders(val, replacements, state) {
    if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed === '{{width}}') {
            state.replacedAny = true;
            return replacements.width;
        }
        if (trimmed === '{{height}}') {
            state.replacedAny = true;
            return replacements.height;
        }
        if (trimmed === '{{seed}}') {
            state.replacedAny = true;
            return replacements.seed;
        }
        if (trimmed === '{{resolution}}') {
            state.replacedAny = true;
            return Math.max(replacements.width, replacements.height);
        }
        if (/\{\{(?:prompt|negative_prompt|width|height|seed|resolution)\}\}/i.test(val)) {
            state.replacedAny = true;
            return val
                .replace(/\{\{prompt\}\}/gi, () => replacements.prompt)
                .replace(/\{\{negative_prompt\}\}/gi, () => replacements.negativePrompt)
                .replace(/\{\{width\}\}/gi, () => String(replacements.width))
                .replace(/\{\{height\}\}/gi, () => String(replacements.height))
                .replace(/\{\{seed\}\}/gi, () => String(replacements.seed))
                .replace(/\{\{resolution\}\}/gi, () => String(Math.max(replacements.width, replacements.height)));
        }
        return val;
    }
    if (Array.isArray(val)) {
        return val.map((item) => walkReplacePlaceholders(item, replacements, state));
    }
    if (val && typeof val === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            out[k] = walkReplacePlaceholders(v, replacements, state);
        }
        return out;
    }
    return val;
}
function heuristicPatchWorkflow(workflow, params) {
    let patchedPositive = false;
    let patchedNegative = false;
    for (const nodeVal of Object.values(workflow)) {
        if (!nodeVal || typeof nodeVal !== 'object' || Array.isArray(nodeVal))
            continue;
        const node = nodeVal;
        const cls = typeof node.class_type === 'string' ? node.class_type : '';
        const inputs = node.inputs;
        if (!inputs || typeof inputs !== 'object')
            continue;
        if (cls === 'TextEncodeQwenImage21' || typeof inputs.prompt === 'string') {
            if (!patchedPositive) {
                inputs.prompt = params.prompt;
                patchedPositive = true;
            }
            if ('negative_prompt' in inputs && typeof inputs.negative_prompt === 'string') {
                inputs.negative_prompt = params.negativePrompt;
                patchedNegative = true;
            }
            if ('resolution' in inputs && typeof inputs.resolution === 'number') {
                inputs.resolution = Math.max(params.width, params.height);
            }
        }
        else if (cls.includes('CLIPTextEncode') && typeof inputs.text === 'string') {
            if (!patchedPositive) {
                inputs.text = params.prompt;
                patchedPositive = true;
            }
            else if (!patchedNegative) {
                inputs.text = params.negativePrompt;
                patchedNegative = true;
            }
        }
        if (cls.includes('EmptyLatent') || cls.includes('EmptySD3Latent')) {
            if (typeof inputs.width === 'number')
                inputs.width = params.width;
            if (typeof inputs.height === 'number')
                inputs.height = params.height;
        }
        if (cls === 'RandomNoise' && typeof inputs.noise_seed === 'number') {
            inputs.noise_seed = params.seed;
        }
        if (cls.includes('KSampler') && typeof inputs.seed === 'number') {
            inputs.seed = params.seed;
        }
    }
}
/**
 * Build a ComfyUI API prompt graph from user config and per-request parameters.
 */
function buildComfyUiWorkflow(config, params) {
    const width = clampImageDimension(params.width, config.width || 1024);
    const height = clampImageDimension(params.height, config.height || 1024);
    const seed = normalizeSeed(params.seed);
    const effectiveMode = params.workflowMode ?? config.workflowMode;
    if (effectiveMode === 'custom' && config.customWorkflowJson.trim()) {
        let parsed;
        try {
            parsed = JSON.parse(config.customWorkflowJson.replace(/^\uFEFF/, ''));
        }
        catch {
            throw new Error('自定义 ComfyUI 工作流 JSON 解析失败，请检查是否为 API 格式导出');
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('自定义 ComfyUI 工作流必须是节点字典对象（ComfyUI → Export (API)）');
        }
        const state = { replacedAny: false };
        const replaced = walkReplacePlaceholders(parsed, {
            prompt: params.prompt,
            negativePrompt: params.negativePrompt,
            width,
            height,
            seed,
        }, state);
        if (!state.replacedAny) {
            heuristicPatchWorkflow(replaced, {
                prompt: params.prompt,
                negativePrompt: params.negativePrompt,
                width,
                height,
                seed,
            });
        }
        return replaced;
    }
    if (effectiveMode === 'qwen-image-2.1-standard') {
        return buildQwenImage21StandardWorkflow(config, {
            ...params,
            width,
            height,
            seed,
        });
    }
    return buildQwenImage21TurboWorkflow(config, {
        ...params,
        width,
        height,
        seed,
    });
}
/**
 * Extract an explicit `<image>...</image>` or `[插图: ...]` cue from story text, or
 * clean raw roleplay text by stripping hidden think/HTML/MVU/code blocks.
 */
function extractSceneTextFromMessage(rawMessage) {
    const raw = String(rawMessage || '').trim();
    if (!raw)
        return '';
    // 1. Honor explicit image cue tags if the model/preset emitted one
    const tagMatch = /<(?:image|img_prompt|scene_image|插图)\b[^>]*>([\s\S]*?)<\/(?:image|img_prompt|scene_image|插图)>/i.exec(raw);
    if (tagMatch?.[1]?.trim()) {
        return tagMatch[1].trim().slice(0, 600);
    }
    const bracketMatch = /[\[【](?:image|img|插图|画面)[:：]\s*([^\]】]{6,500})[\]】]/i.exec(raw);
    if (bracketMatch?.[1]?.trim()) {
        return bracketMatch[1].trim().slice(0, 600);
    }
    // 2. Otherwise strip non-prose blocks (think, code fences, HTML/XML tags, MVU directives)
    const cleaned = raw
        .replace(/<(?:think|thinking|think_nya~?|analysis|cot)\b[^>]*>[\s\S]*?<\/(?:think|thinking|think_nya~?|analysis|cot)>/gi, '')
        .replace(/<(?:UpdateVariable|VariableInsert|VariableEdit|VariableDelete|JSONPatch|initvar|options|summary|recap|comment|status|Status_block|details|style|script)\b[^>]*>[\s\S]*?<\/(?:UpdateVariable|VariableInsert|VariableEdit|VariableDelete|JSONPatch|initvar|options|summary|recap|comment|status|Status_block|details|style|script)>/gi, '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\{\{[^}]+\}\}/g, '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{2,}/g, '\n')
        .trim();
    if (!cleaned)
        return '';
    // Prefer up to ~380 chars of vivid narrative prose
    return cleaned.length > 380 ? `${cleaned.slice(0, 380)}…` : cleaned;
}
/**
 * Compose the final illustration prompt from style prefix, character appearance anchor,
 * and scene description.
 */
function composeIllustrationPrompt(input) {
    const style = String(input.stylePrefix || '').trim();
    const appearance = input.includeCardAppearance !== false ? String(input.appearancePrompt || '').trim() : '';
    const explicit = String(input.explicitPrompt || '').trim();
    const scene = explicit || extractSceneTextFromMessage(input.messageText || '');
    const parts = [];
    if (style)
        parts.push(style);
    if (appearance) {
        const label = input.cardName ? `角色「${input.cardName}」外貌特征：${appearance}` : appearance;
        parts.push(label);
    }
    if (scene)
        parts.push(scene);
    const prompt = parts.join('；').trim() || '奇幻酒馆室内夜景，暖色灯光，精致二次元插画';
    const sceneSnippet = (scene || prompt).slice(0, 140);
    return { prompt, sceneSnippet };
}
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
 * Layer 1 — Pure Stream Truncation & Anomaly Diagnostics Classifier.
 *
 * Zero Node / DOM imports. Translates raw DSH `llm/stream` finish chunks,
 * thrown transport/provider errors, and `session/event` `turn/end` reasons
 * into clear Chinese explanations + actionable regenerate / continue flags.
 */
function isRecord(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function clampMsg(raw, max = 240) {
    if (!raw)
        return undefined;
    const clean = raw
        .replace(/\s+/g, ' ')
        .replace(/\b(?:sk|pk|key)-[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED_KEY]')
        .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]')
        .trim();
    if (!clean)
        return undefined;
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
function extractReasonKind(reason) {
    if (typeof reason === 'string')
        return reason.trim().toLowerCase();
    if (isRecord(reason)) {
        const k = reason.kind ?? reason.reason ?? reason.finishReason ?? reason.finish_reason ?? reason.stopReason ?? reason.stop_reason;
        if (typeof k === 'string')
            return k.trim().toLowerCase();
    }
    return '';
}
function isUserAbortReason(reason) {
    if (!isRecord(reason))
        return false;
    const kind = extractReasonKind(reason);
    if (kind !== 'aborted' && kind !== 'cancelled' && kind !== 'canceled')
        return false;
    const cause = reason.reason ?? reason.cause;
    if (typeof cause === 'string') {
        return /^(?:user|cancel|cancelled|canceled|manual)$/i.test(cause.trim());
    }
    if (isRecord(cause)) {
        const ck = typeof cause.kind === 'string' ? cause.kind.trim() : '';
        return /^(?:user|cancel|cancelled|canceled|manual)$/i.test(ck);
    }
    return false;
}
function extractErrorInfo(err, reasonObj) {
    const candidates = [];
    if (err !== undefined && err !== null)
        candidates.push(err);
    if (isRecord(reasonObj)) {
        if (reasonObj.error !== undefined && reasonObj.error !== null)
            candidates.push(reasonObj.error);
        if (reasonObj.failure !== undefined && reasonObj.failure !== null)
            candidates.push(reasonObj.failure);
    }
    for (const item of candidates) {
        if (item instanceof Error) {
            const rec = item;
            const causeRec = isRecord(rec.cause) ? rec.cause : null;
            const code = String(rec.code ?? causeRec?.code ?? '').trim();
            const statusRaw = Number(rec.status ?? rec.statusCode ?? causeRec?.status);
            const status = Number.isFinite(statusRaw) && statusRaw > 0 ? statusRaw : undefined;
            const msg = [item.message, causeRec && typeof causeRec.message === 'string' ? causeRec.message : '']
                .filter(Boolean)
                .join(' | ');
            const isAbort = item.name === 'AbortError' || /\babort(?:ed)?\b/i.test(msg);
            return { code, status, message: msg, isAbort };
        }
        if (isRecord(item)) {
            const nested = isRecord(item.error) ? item.error : isRecord(item.failure) ? item.failure : null;
            const code = String(item.code ?? nested?.code ?? item.type ?? '').trim();
            const statusRaw = Number(item.status ?? item.statusCode ?? nested?.status);
            const status = Number.isFinite(statusRaw) && statusRaw > 0 ? statusRaw : undefined;
            const msg = String(item.message ?? nested?.message ?? item.detail ?? item.reason ?? '').trim();
            const isAbort = /abort/i.test(code) || /abort/i.test(String(item.name ?? ''));
            if (code || msg || status) {
                return { code, status, message: msg, isAbort };
            }
        }
        if (typeof item === 'string' && item.trim()) {
            return { code: '', message: item.trim(), isAbort: /\babort(?:ed)?\b/i.test(item) };
        }
    }
    return null;
}
function classifyErrorSignals(info) {
    const code = info.code.toUpperCase();
    const msg = info.message;
    const combined = `${code} ${msg}`;
    if (/CONTENT.?FILTER|SAFETY|PROHIBITED|BLOCKLIST|RECITATION|MODERATION|POLICY|REFUSAL|HARM_CATEGORY|IMAGE_SAFETY|NO_CANDIDATES|FINISH_REASON_SAFETY/i.test(combined)) {
        return 'content-filter';
    }
    if (/TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|DEADLINE_EXCEEDED/i.test(combined) ||
        info.status === 408 ||
        info.status === 504 ||
        /\btimed?\s*out\b|超时/i.test(msg)) {
        return 'timeout';
    }
    if (/CONTEXT_OVERFLOW|CONTEXT_LENGTH|CONTEXT_WINDOW|MAX_CONTEXT|TOKEN_LIMIT/i.test(code) ||
        /maximum context length|context window|context length exceeded|too many tokens|prompt is too long|exceeds.*token/i.test(msg)) {
        return 'context-overflow';
    }
    if (/RATE_LIMIT|TOO_MANY_REQUESTS|QUOTA|ACCOUNT_QUOTA|BILLING|RESOURCE_EXHAUSTED/i.test(code) ||
        info.status === 429 ||
        info.status === 402 ||
        /rate.?limit|too many requests|quota|insufficient.?balance|credit|余额不足|限流/i.test(msg)) {
        return 'rate-limit';
    }
    if (/AUTH|UNAUTHORIZED|FORBIDDEN|MISSING_CREDENTIAL|INVALID_CREDENTIAL|INVALID_API_KEY|PERMISSION_DENIED/i.test(code) ||
        info.status === 401 ||
        info.status === 403 ||
        /invalid api.?key|unauthorized|authentication failed|forbidden/i.test(msg)) {
        return 'auth-error';
    }
    if (/TRANSPORT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EPIPE|EAI_AGAIN|FETCH_FAILED|NETWORK|SOCKET|OVERLOADED|UNAVAILABLE/i.test(combined) ||
        info.status === 502 ||
        info.status === 503 ||
        /socket hang up|terminated|premature close|fetch failed|bad gateway|service unavailable|connection reset/i.test(msg)) {
        return 'network-error';
    }
    if (info.isAbort) {
        return 'aborted';
    }
    return 'upstream-error';
}
function classifyStreamOutcome(input) {
    const timestamp = input.timestamp ?? Date.now();
    const id = input.id || `sd-${timestamp.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const emittedChars = Math.max(0, Math.round(input.emittedChars ?? 0));
    const emittedToolCalls = Math.max(0, Math.round(input.emittedToolCalls ?? 0));
    const durationMs = Math.max(0, Math.round(input.durationMs ?? 0));
    const rawReasonObj = input.finishReason ?? input.turnEndReason;
    const reasonKind = extractReasonKind(input.finishReason) || extractReasonKind(input.turnEndReason);
    const errInfo = extractErrorInfo(input.error, rawReasonObj);
    let kind = 'ok';
    if (isUserAbortReason(input.turnEndReason) || isUserAbortReason(input.finishReason)) {
        kind = 'user-aborted';
    }
    else if (reasonKind === 'max-tokens' ||
        reasonKind === 'max_tokens' ||
        reasonKind === 'length' ||
        reasonKind === 'max_output_tokens') {
        kind = 'max-tokens';
    }
    else if (reasonKind === 'content-filter' ||
        reasonKind === 'content_filter' ||
        reasonKind === 'safety' ||
        reasonKind === 'prohibited_content' ||
        reasonKind === 'recitation' ||
        reasonKind === 'refusal' ||
        reasonKind === 'blocklist' ||
        reasonKind === 'spii') {
        kind = 'content-filter';
    }
    else if (errInfo) {
        kind = classifyErrorSignals(errInfo);
    }
    else if (reasonKind === 'timeout' || reasonKind === 'timed-out') {
        kind = 'timeout';
    }
    else if (reasonKind === 'aborted' || reasonKind === 'cancelled' || reasonKind === 'canceled') {
        kind = 'aborted';
    }
    else if (reasonKind === 'interrupted') {
        kind = 'incomplete-stream';
    }
    else if (reasonKind === 'error' || reasonKind === 'failed') {
        kind = 'upstream-error';
    }
    else if (input.source === 'llm-stream' && input.sawFinishChunk === false) {
        kind = emittedChars > 0 ? 'incomplete-stream' : 'empty-output';
    }
    else if (input.source === 'llm-stream' &&
        emittedChars === 0 &&
        emittedToolCalls === 0 &&
        (reasonKind === 'stop' || reasonKind === 'completed' || reasonKind === 'other' || reasonKind === '')) {
        kind = 'empty-output';
    }
    else {
        kind = 'ok';
    }
    const maxTokensNote = typeof input.clampedMaxTokens === 'number' && input.clampedMaxTokens > 0
        ? `（已按模型上限钳制为 ${input.clampedMaxTokens} tokens）`
        : typeof input.maxTokens === 'number' && input.maxTokens > 0
            ? `（当前上限 ${input.maxTokens} tokens）`
            : '';
    const charsNote = emittedChars > 0 ? `已输出约 ${emittedChars} 字` : '未输出正文';
    const rawCode = errInfo?.code || (errInfo?.status ? `HTTP_${errInfo.status}` : undefined);
    const rawMessage = clampMsg(errInfo?.message);
    const rawReason = reasonKind || undefined;
    let title = '本轮输出正常完成';
    let detail = `${charsNote}`;
    let suggestion = '';
    let isAbnormal = false;
    let canContinue = false;
    let canRegenerate = false;
    switch (kind) {
        case 'ok':
            break;
        case 'user-aborted':
            title = '已手动停止生成';
            detail = `你主动中止了本轮输出（${charsNote}）。`;
            suggestion = '如需重新回答，可随时重新发送或重新生成。';
            isAbnormal = false;
            canContinue = emittedChars > 0;
            canRegenerate = true;
            break;
        case 'max-tokens':
            title = '输出达到 max_tokens 上限被截断';
            detail = `${charsNote}，触发单次输出长度上限${maxTokensNote}${input.recoveredPartial ? '；已自动抢救恢复已生成的正文片段' : ''}。`;
            suggestion = '点击「继续生成」可无缝续写后文，或调高「写作预设」中的 max_tokens 后点「重新生成」。';
            isAbnormal = true;
            canContinue = emittedChars > 0;
            canRegenerate = true;
            break;
        case 'content-filter':
            title = '输出被上游安全策略过滤或拦截';
            detail = `上游模型/代理在生成期间触发内容过滤（${charsNote}${rawReason ? ` · ${rawReason}` : ''}）。`;
            suggestion = '点击「重新生成」尝试换一轮采样，或调整表述、更换模型/写作预设。';
            isAbnormal = true;
            canContinue = false;
            canRegenerate = true;
            break;
        case 'timeout':
            title = '模型响应超时';
            detail = `等待上游返回超时（耗时 ${(durationMs / 1000).toFixed(1)}s，${charsNote}）。`;
            suggestion = '通常是上游高负载或反代网络抖动所致，直接点击「重新生成」重试。';
            isAbnormal = true;
            canContinue = emittedChars > 80;
            canRegenerate = true;
            break;
        case 'rate-limit':
            title = '触发上游限流或额度不足';
            detail = `上游拒绝了本次请求${rawCode ? `（${rawCode}）` : ''}。${rawMessage ? `详情：${rawMessage}` : ''}`;
            suggestion = '请稍等几秒后点击「重新生成」，或检查当前服务商 API 并发与余额。';
            isAbnormal = true;
            canContinue = false;
            canRegenerate = true;
            break;
        case 'context-overflow':
            title = '上下文长度超出模型窗口上限';
            detail = `当前历史消息 + 世界书 + 预设总长度超限。${rawMessage ? `详情：${rawMessage}` : ''}`;
            suggestion = '请在右侧「酒馆状态 → 记忆」执行总结压缩，或暂时关闭部分世界书词条后再「重新生成」。';
            isAbnormal = true;
            canContinue = false;
            canRegenerate = true;
            break;
        case 'auth-error':
            title = 'API 鉴权失败或无模型权限';
            detail = `上游返回鉴权拒绝${rawCode ? `（${rawCode}）` : ''}。${rawMessage ? `详情：${rawMessage}` : ''}`;
            suggestion = '请检查 DSH 的 API Key、服务商地址及当前模型权限配置。';
            isAbnormal = true;
            canContinue = false;
            canRegenerate = true;
            break;
        case 'network-error':
            title = '上游连接中断或服务暂不可用';
            detail = `流式连接意外断开（${charsNote}${rawCode ? ` · ${rawCode}` : ''}）。${rawMessage ? `详情：${rawMessage}` : ''}`;
            suggestion = '网络或代理节点出现瞬断，直接点击「重新生成」重试即可。';
            isAbnormal = true;
            canContinue = emittedChars > 80;
            canRegenerate = true;
            break;
        case 'incomplete-stream':
            title = '流式输出异常中断（未收到结束标记）';
            detail = `连接在收到完整结束信号前关闭（${charsNote}），正文可能残缺。`;
            suggestion = '可点「继续生成」补全结尾，或点「重新生成」重新作答。';
            isAbnormal = true;
            canContinue = emittedChars > 0;
            canRegenerate = true;
            break;
        case 'empty-output':
            title = '模型返回了空内容';
            detail = `流式已结束但未返回任何正文（常见于上游静默拦截、空回复或预设工具格式不兼容）。`;
            suggestion = '点击「重新生成」重试；若频繁出现空回复，可打开「透视实验室」查看实际发送的请求体。';
            isAbnormal = true;
            canContinue = false;
            canRegenerate = true;
            break;
        case 'aborted':
            title = '流式请求异常中止';
            detail = `本轮输出被意外中止（${charsNote}）。${rawMessage ? `详情：${rawMessage}` : ''}`;
            suggestion = '点击「重新生成」重新发起本轮对话。';
            isAbnormal = true;
            canContinue = emittedChars > 80;
            canRegenerate = true;
            break;
        case 'upstream-error':
            title = '模型调用返回异常';
            detail = `${rawCode ? `[${rawCode}] ` : ''}${rawMessage || '上游服务返回未知错误，本轮输出未能正常完成。'}`;
            suggestion = '点击「重新生成」重试，或在「透视实验室」检查请求参数。';
            isAbnormal = true;
            canContinue = false;
            canRegenerate = true;
            break;
    }
    return {
        id,
        sessionId: input.sessionId,
        timestamp,
        kind,
        isAbnormal,
        title,
        detail,
        suggestion,
        ...(rawReason ? { rawReason } : {}),
        ...(rawCode ? { rawCode } : {}),
        ...(rawMessage ? { rawMessage } : {}),
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.model ? { model: input.model } : {}),
        emittedChars,
        durationMs,
        ...(typeof input.maxTokens === 'number' ? { maxTokens: input.maxTokens } : {}),
        ...(typeof input.clampedMaxTokens === 'number' ? { clampedMaxTokens: input.clampedMaxTokens } : {}),
        ...(input.recoveredPartial ? { recoveredPartial: true } : {}),
        canContinue,
        canRegenerate,
        source: input.source,
    };
}

/**
 * Layer 1 — Pure SillyTavern & JS-Slash-Runner (TavernHelper) Compatibility Contracts.
 *
 * Clean-room, zero-dependency types and pure helpers:
 *  - User-imported JS-Slash-Runner script schema & JSON parser
 *  - User-installed SillyTavern third-party extension manifest & registry schema
 *  - Pure ES Module relative import rewriter (rewrites ST core imports in memory)
 *  - Pure HTTPS Git repository URL validator (prevents git flag/command injection)
 */
/**
 * Parse a single JS-Slash-Runner script object, an array of scripts,
 * a `{ scripts: [...] }` wrapper, or a SillyTavern character card JSON containing
 * `extensions.tavern_helper.scripts`.
 */
function parseTavernHelperScriptJson(raw) {
    const candidates = [];
    const collect = (node, depth = 0) => {
        if (!node || depth > 5)
            return;
        if (Array.isArray(node)) {
            for (const item of node)
                collect(item, depth + 1);
            return;
        }
        if (typeof node !== 'object')
            return;
        const obj = node;
        // Direct script object: { content: string, name?: string, type?: 'script' }
        if (typeof obj.content === 'string' && obj.content.trim().length > 0) {
            if (!obj.type || obj.type === 'script') {
                candidates.push(obj);
                return;
            }
        }
        // Wrapper containers: { scripts: [...] } / { data: { extensions: { tavern_helper: { scripts } } } }
        if (Array.isArray(obj.scripts)) {
            collect(obj.scripts, depth + 1);
        }
        if (obj.tavern_helper && typeof obj.tavern_helper === 'object') {
            collect(obj.tavern_helper, depth + 1);
        }
        if (obj.extensions && typeof obj.extensions === 'object') {
            collect(obj.extensions, depth + 1);
        }
        if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
            const dataObj = obj.data;
            if (dataObj.extensions || dataObj.scripts || dataObj.tavern_helper) {
                collect(dataObj, depth + 1);
            }
        }
    };
    collect(raw);
    const out = [];
    for (let idx = 0; idx < candidates.length; idx++) {
        const obj = candidates[idx];
        const content = typeof obj.content === 'string' ? obj.content : '';
        if (!content.trim())
            continue;
        const rawName = typeof obj.name === 'string' ? obj.name.trim() : '';
        const rawId = typeof obj.id === 'string' ? obj.id.trim() : '';
        const rawInfo = typeof obj.info === 'string' ? obj.info : undefined;
        const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true;
        let button;
        if (obj.button && typeof obj.button === 'object' && !Array.isArray(obj.button)) {
            const btnObj = obj.button;
            const buttons = Array.isArray(btnObj.buttons)
                ? btnObj.buttons
                    .filter((b) => Boolean(b && typeof b === 'object'))
                    .map((b) => ({
                    name: typeof b.name === 'string' ? b.name.trim() : '',
                    visible: typeof b.visible === 'boolean' ? b.visible : true,
                }))
                    .filter((b) => b.name.length > 0)
                : [];
            button = {
                enabled: typeof btnObj.enabled === 'boolean' ? btnObj.enabled : buttons.length > 0,
                buttons,
            };
        }
        const data = obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
            ? obj.data
            : undefined;
        out.push({
            id: rawId || undefined,
            name: rawName || `未命名脚本 #${idx + 1}`,
            enabled,
            content,
            info: rawInfo,
            button,
            data,
        });
    }
    return out;
}
const ALLOWED_GIT_HOSTS = new Set([
    'github.com',
    'gitee.com',
    'gitlab.com',
    'codeberg.org',
    'gitcode.com',
]);
/**
 * Strictly validate an HTTPS Git repository URL before handing it to `git clone`.
 * Prevents option injection (leading `-`), non-HTTPS schemes, and unsafe characters.
 */
function validateGitRepoUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed)
        return { ok: false, error: '请输入 Git 仓库地址' };
    if (trimmed.startsWith('-'))
        return { ok: false, error: '仓库地址不合法' };
    if (/[\s\r\n\0'"`$|;&<>\\]/.test(trimmed)) {
        return { ok: false, error: '仓库地址包含非法字符' };
    }
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        return { ok: false, error: '仓库地址格式无效，请提供完整的 https:// 链接' };
    }
    if (parsed.protocol !== 'https:') {
        return { ok: false, error: '仅允许使用 https:// 协议安装扩展仓库' };
    }
    if (parsed.username || parsed.password) {
        return { ok: false, error: '仓库地址不得包含用户名或密码' };
    }
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_GIT_HOSTS.has(host)) {
        return {
            ok: false,
            error: `暂仅允许从受信任托管平台安装（${Array.from(ALLOWED_GIT_HOSTS).join(', ')}）`,
        };
    }
    const segments = parsed.pathname
        .replace(/\/+$/, '')
        .split('/')
        .filter(Boolean);
    if (segments.length < 2) {
        return { ok: false, error: '仓库路径不完整（示例：https://github.com/owner/repo）' };
    }
    for (const seg of segments) {
        if (!/^[A-Za-z0-9._-]+$/.test(seg) || seg === '.' || seg === '..') {
            return { ok: false, error: '仓库路径包含非法片段' };
        }
    }
    const owner = segments[0];
    const repoRaw = segments[1].replace(/\.git$/i, '');
    if (!repoRaw)
        return { ok: false, error: '无法解析仓库名' };
    const normalizedUrl = `https://${host}/${owner}/${repoRaw}.git`;
    const suggestedId = repoRaw
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return {
        ok: true,
        url: normalizedUrl,
        suggestedId: suggestedId || 'st-extension',
    };
}
/**
 * Map a SillyTavern core relative module specifier to a virtual `/api/tavern/st-compat/*.js` shim.
 * Returns `null` if the specifier points to a local file inside the extension itself or an external URL.
 */
function resolveStCoreModuleCompatUrl(specifier) {
    const raw = String(specifier || '').trim();
    if (!raw)
        return null;
    if (/^(?:https?:|data:|blob:|\/api\/tavern\/)/i.test(raw))
        return null;
    // Match relative parent traversal (`../../...`) or absolute ST `/scripts/...` / `/script.js` paths
    const isStRootPath = raw.startsWith('/script.js') ||
        raw.startsWith('/scripts/') ||
        /^(?:\.\.\/){2,}/.test(raw);
    if (!isStRootPath)
        return null;
    const normalized = raw
        .replace(/[?#].*$/, '')
        .replace(/^(?:\.\.\/)+/, '')
        .replace(/^\/+/, '')
        .replace(/^scripts\//, '')
        .toLowerCase();
    if (normalized === 'script.js' || normalized.endsWith('/script.js')) {
        return '/api/tavern/st-compat/script.js';
    }
    if (normalized === 'extensions.js' || normalized.endsWith('/extensions.js')) {
        return '/api/tavern/st-compat/extensions.js';
    }
    if (normalized === 'world-info.js' || normalized.endsWith('/world-info.js')) {
        return '/api/tavern/st-compat/world-info.js';
    }
    if (normalized === 'power-user.js' || normalized.endsWith('/power-user.js')) {
        return '/api/tavern/st-compat/power-user.js';
    }
    if (normalized === 'utils.js' || normalized.endsWith('/utils.js')) {
        return '/api/tavern/st-compat/utils.js';
    }
    if (normalized === 'popup.js' || normalized.endsWith('/popup.js')) {
        return '/api/tavern/st-compat/popup.js';
    }
    if (normalized.startsWith('slash-commands/') ||
        normalized.includes('/slash-commands/')) {
        return '/api/tavern/st-compat/slash-commands.js';
    }
    if (normalized === 'openai.js' ||
        normalized === 'chats.js' ||
        normalized === 'macros.js' ||
        normalized === 'i18n.js' ||
        normalized === 'templates.js' ||
        normalized === 'variables.js' ||
        normalized === 'group-chats.js' ||
        normalized === 'st-context.js' ||
        normalized === 'textgen-settings.js' ||
        normalized === 'custom-request.js' ||
        normalized === 'promptmanager.js' ||
        normalized.startsWith('extensions/regex/') ||
        normalized.endsWith('/engine.js') ||
        normalized.endsWith('/st-context.js')) {
        return '/api/tavern/st-compat/extra.js';
    }
    return null;
}
/**
 * Rewrite SillyTavern core ES Module imports and third-party extension asset paths in memory.
 * Original extension source files on disk are NEVER modified.
 */
function rewriteStModuleImports(code, extId) {
    if (!code)
        return code;
    const safeExtId = encodeURIComponent(extId);
    const filesPrefix = `/api/tavern/ext/st-extensions/${safeExtId}/files/`;
    // 1. Rewrite static import/export `from '...'` and bare `import '...'`
    let out = code.replace(/((?:^|[\s;{}()])(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?)(['"])([^'"\r\n]+)\2/g, (full, prefix, quote, spec) => {
        const mapped = resolveStCoreModuleCompatUrl(spec);
        if (mapped)
            return `${prefix}${quote}${mapped}${quote}`;
        return full;
    });
    // 2. Rewrite dynamic `import('...')`
    out = out.replace(/(\bimport\s*\(\s*)(['"])([^'"\r\n]+)\2(\s*\))/g, (full, before, quote, spec, after) => {
        const mapped = resolveStCoreModuleCompatUrl(spec);
        if (mapped)
            return `${before}${quote}${mapped}${quote}${after}`;
        return full;
    });
    // 3. Rewrite hardcoded `/scripts/extensions/third-party/<dir>/` string prefixes for this extension
    out = out.replace(/(['"`])\/?scripts\/extensions\/third-party\/([^/'"`]+)\//gi, (full, quote, dirName) => {
        const normDir = dirName.toLowerCase();
        const normId = extId.toLowerCase();
        if (normDir === normId || normDir.replace(/[^a-z0-9]/g, '') === normId.replace(/[^a-z0-9]/g, '')) {
            return `${quote}${filesPrefix}`;
        }
        return full;
    });
    return out;
}

/**
 * Layer 2 — Read-only DSH Session Log Reader.
 *
 * INVARIANT: This module NEVER writes or rewrites DSH session log files.
 *
 * Performance & Reliability Guarantees (fixes GitHub #1 & #2):
 *  - Single-shot `zlib.zstdDecompressSync(buf)` fast path (Node zstd natively
 *    decompresses concatenated multi-frame files ~200x faster than frame-by-frame)
 *  - O(n) `parts.push()` + `join()` fallback when a trailing frame is truncated
 *  - Strict raw-file size caps on heuristic auto-detection (`8 MiB`) and full reads (`48 MiB`)
 *  - Zero-split line scanning + substring pre-filter before `JSON.parse` (skips multi-MB
 *    inline image / tool-result lines completely)
 *  - Bounded `(filePath, size, mtimeMs)` LRU caches for path lookup, preset, fork profile & messages
 */
const ZSTD_MAGIC_BYTES = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const ZSTD_MAGIC_LE = 0xfd2fb528;
const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;
/** Heuristic auto-detection (preset sniff / fork parent scan) skips oversized logs (> 8 MiB). */
const HEURISTIC_LOG_MAX_BYTES = 8 * 1024 * 1024;
/** Full text-message log read hard safety cap (48 MiB compressed / raw). */
const FULL_LOG_MAX_BYTES = 48 * 1024 * 1024;
const nativeZstdDecompress = (() => {
    try {
        const fn = zlib.zstdDecompressSync;
        return typeof fn === 'function' ? fn : null;
    }
    catch {
        return null;
    }
})();
function statLogFile(filePath) {
    try {
        const st = fs.statSync(filePath);
        return { size: st.size, mtimeMs: st.mtimeMs };
    }
    catch {
        return null;
    }
}
class BoundedFileCache {
    maxEntries;
    map = new Map();
    constructor(maxEntries) {
        this.maxEntries = maxEntries;
    }
    get(filePath, stat) {
        const hit = this.map.get(filePath);
        if (!hit)
            return undefined;
        if (hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
            return hit.value;
        }
        this.map.delete(filePath);
        return undefined;
    }
    set(filePath, stat, value) {
        if (this.map.size >= this.maxEntries && !this.map.has(filePath)) {
            const oldestKey = this.map.keys().next().value;
            if (oldestKey !== undefined)
                this.map.delete(oldestKey);
        }
        this.map.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, value });
    }
}
const logPathCache = new Map();
const LOG_PATH_CACHE_TTL_MS = 10_000;
const presetIdCache = new BoundedFileCache(256);
const forkProfileFileCache = new BoundedFileCache(256);
const messagesFileCache = new BoundedFileCache(32);
function isPlainRecord$1(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
/** Iterate over lines of a potentially huge UTF-8 string without allocating a `split()` array. */
function forEachLine(text, visitor) {
    const len = text.length;
    let start = 0;
    while (start < len) {
        let end = text.indexOf('\n', start);
        if (end < 0)
            end = len;
        let lineEnd = end;
        if (lineEnd > start && text.charCodeAt(lineEnd - 1) === 13) {
            lineEnd--;
        }
        if (lineEnd > start) {
            const line = text.slice(start, lineEnd).trim();
            if (line) {
                if (visitor(line) === false)
                    return;
            }
        }
        start = end + 1;
    }
}
/**
 * Build a deterministic prefix fingerprint from DSH session events so forked sessions
 * (which copy the parent prefix and mark `session/end-seed { inherited: true }`)
 * can reliably locate their parent session even when `parentSessionId` is absent.
 */
function buildForkProfileFromEvents(events, headerIsSeeded = false, inheritedEventCountHint) {
    let isSeeded = Boolean(headerIsSeeded);
    let inheritedEndKeyCount = -1;
    const eventKeys = [];
    for (const ev of events) {
        if (!isPlainRecord$1(ev))
            continue;
        const type = typeof ev.type === 'string' ? ev.type : '';
        if (type === 'session' || type === 'session/header') {
            if (ev.isSeeded === true || (isPlainRecord$1(ev.header) && ev.header.isSeeded === true)) {
                isSeeded = true;
            }
            continue;
        }
        if (type === 'session/end-seed') {
            const data = isPlainRecord$1(ev.data) ? ev.data : null;
            if (data?.inherited === true) {
                isSeeded = true;
                inheritedEndKeyCount = eventKeys.length;
            }
            continue;
        }
        if (typeof ev.seq === 'number' && Number.isFinite(ev.seq)) {
            const timePart = typeof ev.time === 'number' && Number.isFinite(ev.time) ? String(ev.time) : '';
            eventKeys.push(`${ev.seq}:${type}:${timePart}`);
        }
    }
    if (eventKeys.length === 0)
        return null;
    const hint = typeof inheritedEventCountHint === 'number' &&
        Number.isFinite(inheritedEventCountHint) &&
        inheritedEventCountHint > 0
        ? Math.floor(inheritedEventCountHint)
        : 0;
    const effectiveInherited = Math.max(inheritedEndKeyCount > 0 ? inheritedEndKeyCount : 0, hint);
    const inheritedCount = isSeeded && effectiveInherited > 0 ? Math.min(effectiveInherited, eventKeys.length) : eventKeys.length;
    return {
        isSeeded,
        inheritedCount,
        anchorSignature: eventKeys.slice(0, 3).join('|'),
        eventKeys,
    };
}
/**
 * Read a session's fork prefix profile from a live DSH Session object if available,
 * falling back to its read-only on-disk `session.vN.jsonl[.zstd]` log (bounded & cached).
 */
function readSessionForkProfile(sessionsRoot, sessionId, liveSession, maxBytes = HEURISTIC_LOG_MAX_BYTES) {
    if (liveSession && typeof liveSession.snapshotEvents === 'function') {
        try {
            const raw = liveSession.snapshotEvents();
            if (Array.isArray(raw)) {
                const header = isPlainRecord$1(liveSession.header) ? liveSession.header : null;
                const headerIsSeeded = header?.isSeeded === true;
                const inheritedHint = typeof liveSession.inheritedEventCount === 'number'
                    ? liveSession.inheritedEventCount
                    : undefined;
                const profile = buildForkProfileFromEvents(raw, headerIsSeeded, inheritedHint);
                if (profile)
                    return profile;
            }
        }
        catch {
            // Fall back to on-disk session log
        }
    }
    const filePath = findSessionLogFile(sessionsRoot, sessionId);
    if (!filePath)
        return null;
    const stat = statLogFile(filePath);
    if (!stat)
        return null;
    if (maxBytes > 0 && stat.size > maxBytes) {
        return null;
    }
    const cached = forkProfileFileCache.get(filePath, stat);
    if (cached !== undefined)
        return cached;
    let text;
    try {
        text = readLogText(filePath, maxBytes);
    }
    catch {
        return null;
    }
    if (!text) {
        forkProfileFileCache.set(filePath, stat, null);
        return null;
    }
    // Fast-path: extract minimal `{ type, seq, time, isSeeded, data.inherited }` without full parse
    // of huge base64/tool lines when line > 256 KB.
    const events = [];
    forEachLine(text, (line) => {
        if (line.length > 256 * 1024) {
            // Lightweight regex extraction for giant payload lines (e.g. inline images / huge tool output)
            const typeMatch = /"type"\s*:\s*"([^"]+)"/.exec(line.slice(0, 512));
            const seqMatch = /"seq"\s*:\s*(\d+)/.exec(line.slice(0, 512));
            const timeMatch = /"time"\s*:\s*(\d+)/.exec(line.slice(0, 512));
            if (typeMatch && seqMatch) {
                events.push({
                    type: typeMatch[1],
                    seq: Number(seqMatch[1]),
                    ...(timeMatch ? { time: Number(timeMatch[1]) } : {}),
                });
            }
            return;
        }
        try {
            const parsed = JSON.parse(line);
            if (isPlainRecord$1(parsed)) {
                events.push(parsed);
            }
        }
        catch {
            // Skip malformed JSONL line
        }
    });
    const profile = buildForkProfileFromEvents(events);
    forkProfileFileCache.set(filePath, stat, profile);
    return profile;
}
/** Return candidate directory names for a session ID (both `session-<id>` and bare `<id>`). */
function sessionIdCandidates(sessionId) {
    const sid = String(sessionId || '').trim();
    if (!sid)
        return [];
    const bare = sid.replace(/^session-/i, '');
    if (!bare)
        return [sid];
    const prefixed = `session-${bare}`;
    return sid === prefixed ? [prefixed, bare] : [sid, prefixed, bare].filter((v, i, arr) => arr.indexOf(v) === i);
}
/** Choose the highest-generation `session[.vN].jsonl[.zstd]` log inside one directory. */
function findBestLogInDir(dir) {
    let entries;
    try {
        entries = fs.readdirSync(dir);
    }
    catch {
        return null;
    }
    let bestPath = null;
    let bestGen = -1;
    let bestMtime = -1;
    for (const name of entries) {
        const m = SESSION_LOG_RE.exec(name);
        if (!m)
            continue;
        const gen = m[1] ? Number(m[1]) : 0;
        const full = path.join(dir, name);
        let mtime = 0;
        try {
            mtime = fs.statSync(full).mtimeMs;
        }
        catch {
            // ignore stat failure
        }
        if (gen > bestGen || (gen === bestGen && mtime > bestMtime)) {
            bestGen = gen;
            bestMtime = mtime;
            bestPath = full;
        }
    }
    return bestPath;
}
/**
 * Locate the highest-generation DSH session log file for `sessionId` under `sessionsRoot`.
 * Searches `<sessionsRoot>/<project>/<sid>/` as well as direct `<sessionsRoot>/<sid>/`,
 * matching both `session-<uuid>` and bare `<uuid>` directory names.
 */
function findSessionLogFile(sessionsRoot, sessionId) {
    const candidates = sessionIdCandidates(sessionId);
    if (candidates.length === 0 || !sessionsRoot)
        return null;
    const cacheKey = `${sessionsRoot}\0${sessionId}`;
    const now = Date.now();
    const cached = logPathCache.get(cacheKey);
    if (cached && now - cached.checkedAt < LOG_PATH_CACHE_TTL_MS) {
        if (cached.filePath === null || fs.existsSync(cached.filePath)) {
            return cached.filePath;
        }
    }
    const remember = (result) => {
        if (logPathCache.size >= 512)
            logPathCache.clear();
        logPathCache.set(cacheKey, { filePath: result, checkedAt: now });
        return result;
    };
    // 1. Direct `<sessionsRoot>/<candidate>` match (also convenient for test fixtures)
    for (const cand of candidates) {
        const direct = findBestLogInDir(path.join(sessionsRoot, cand));
        if (direct)
            return remember(direct);
    }
    // 2. Standard DSH layout: `<sessionsRoot>/<project>/<sidDir>/`
    let projectDirs;
    try {
        projectDirs = fs.readdirSync(sessionsRoot, { withFileTypes: true });
    }
    catch {
        return remember(null);
    }
    const candidateSet = new Set(candidates);
    const bare = candidates[candidates.length - 1] ?? '';
    let fallbackMatch = null;
    for (const proj of projectDirs) {
        if (!proj.isDirectory())
            continue;
        const projPath = path.join(sessionsRoot, proj.name);
        // Fast exact directory probes first
        for (const cand of candidates) {
            const hit = findBestLogInDir(path.join(projPath, cand));
            if (hit)
                return remember(hit);
        }
        // Fallback scan for prefixed/suffixed directory names when bare ID is sufficiently specific
        if (!fallbackMatch && bare.length >= 8) {
            let subDirs;
            try {
                subDirs = fs.readdirSync(projPath, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const sub of subDirs) {
                if (!sub.isDirectory())
                    continue;
                if (candidateSet.has(sub.name) || sub.name.includes(bare)) {
                    const hit = findBestLogInDir(path.join(projPath, sub.name));
                    if (hit) {
                        fallbackMatch = hit;
                        break;
                    }
                }
            }
        }
    }
    return remember(fallbackMatch);
}
/** Locate valid zstd frame boundary offsets within a multi-frame zstd buffer. */
function scanZstdFrameOffsets(buf) {
    const starts = [];
    let pos = 0;
    while (pos + 5 <= buf.length) {
        const idx = buf.indexOf(ZSTD_MAGIC_BYTES, pos);
        if (idx < 0 || idx + 5 > buf.length)
            break;
        const descriptor = buf.readUInt8(idx + 4);
        // Reserved/unused bits in zstd Frame_Header_Descriptor (bits 3..4 must be 0 for standard frames)
        if ((descriptor & 0x18) === 0) {
            starts.push(idx);
        }
        pos = idx + 4;
    }
    return starts;
}
/**
 * Decompress a plain or multi-frame zstd session log file into UTF-8 text.
 *
 * Fast path: Node's `zlib.zstdDecompressSync(buf)` natively supports concatenated
 * multi-frame zstd streams in a single C++ call (~200x faster than JS frame loops).
 * Fallback path: frame-by-frame recovery using `parts.push()` + `join()` (O(n))
 * only if the file contains a partially written/corrupt trailing frame.
 */
function readLogText(filePath, maxBytes = FULL_LOG_MAX_BYTES) {
    if (maxBytes > 0) {
        const stat = statLogFile(filePath);
        if (!stat || stat.size === 0 || stat.size > maxBytes)
            return '';
    }
    const buf = fs.readFileSync(filePath);
    if (buf.length === 0)
        return '';
    const looksZstd = (buf.length >= 4 && buf.readUInt32LE(0) === ZSTD_MAGIC_LE) || filePath.endsWith('.zstd');
    if (!looksZstd) {
        return buf.toString('utf8');
    }
    if (!nativeZstdDecompress) {
        return '';
    }
    // 1. Single-shot native decompression (handles concatenated multi-frame zstd in O(n) C++)
    try {
        return nativeZstdDecompress(buf).toString('utf8');
    }
    catch {
        // Fall through to frame-by-frame recovery for partially flushed/truncated multi-frame logs
    }
    const offsets = scanZstdFrameOffsets(buf);
    if (offsets.length === 0) {
        return '';
    }
    const parts = [];
    let i = 0;
    while (i < offsets.length) {
        const start = offsets[i];
        let decompressed = null;
        let nextIdx = i + 1;
        // Try shortest slice first; if a compressed payload happened to contain the magic bytes,
        // advance the end boundary to the subsequent candidate offset (bounded to avoid O(n^2) on corrupt tail).
        const maxLookahead = Math.min(offsets.length, i + 8);
        while (nextIdx <= maxLookahead) {
            const end = nextIdx < offsets.length ? offsets[nextIdx] : buf.length;
            try {
                decompressed = nativeZstdDecompress(buf.subarray(start, end));
                break;
            }
            catch {
                nextIdx++;
            }
        }
        if (decompressed) {
            const chunk = decompressed.toString('utf8');
            if (chunk.length > 0) {
                parts.push(chunk.endsWith('\n') ? chunk : `${chunk}\n`);
            }
            i = nextIdx;
        }
        else {
            i++;
        }
    }
    return parts.join('');
}
/**
 * Extract ONLY visible `text` content blocks from a DSH message payload.
 * Explicitly excludes tool-call, tool-result, thinking, and reasoning blocks.
 */
function extractTextBlocks(content) {
    if (typeof content === 'string')
        return content.trim();
    if (!Array.isArray(content))
        return '';
    const parts = [];
    for (const block of content) {
        if (!block || typeof block !== 'object')
            continue;
        const rec = block;
        if (rec.type === 'text' && typeof rec.text === 'string') {
            const trimmed = rec.text.trim();
            if (trimmed)
                parts.push(trimmed);
        }
    }
    return parts.join('\n');
}
/** DSH-injected user-role context sources that are not player chat turns. */
const SKIPPED_USER_SOURCE_KINDS = DROPPED_HISTORY_CONTEXT_KINDS;
/**
 * Read chronological user & assistant text messages from a DSH session log.
 * Excludes tool-call and thinking blocks, pre-filters non-message lines before `JSON.parse`,
 * and caches results by `(filePath, size, mtimeMs)`.
 */
function readSessionTextMessages(sessionsRoot, sessionId, maxBytes = FULL_LOG_MAX_BYTES) {
    const filePath = findSessionLogFile(sessionsRoot, sessionId);
    if (!filePath)
        return [];
    const stat = statLogFile(filePath);
    if (!stat)
        return [];
    if (maxBytes > 0 && stat.size > maxBytes)
        return [];
    const cached = messagesFileCache.get(filePath, stat);
    if (cached !== undefined)
        return cached;
    let text;
    try {
        text = readLogText(filePath, maxBytes);
    }
    catch {
        return [];
    }
    const messages = [];
    let floor = 0;
    forEachLine(text, (line) => {
        // Fast pre-filter: skip tool calls, tool results, deltas, system nodes, etc. before JSON.parse
        if (!line.includes('"user/message"') && !line.includes('"assistant/message"')) {
            return;
        }
        let ev;
        try {
            const parsed = JSON.parse(line);
            if (!isPlainRecord$1(parsed))
                return;
            ev = parsed;
        }
        catch {
            return;
        }
        const type = ev.type;
        const data = isPlainRecord$1(ev.data) ? ev.data : null;
        if (!data)
            return;
        if (type === 'user/message') {
            const nestedMsg = isPlainRecord$1(data.message) ? data.message : null;
            const source = isPlainRecord$1(data.source)
                ? data.source
                : nestedMsg && isPlainRecord$1(nestedMsg.source)
                    ? nestedMsg.source
                    : null;
            const sourceKind = typeof source?.kind === 'string' ? source.kind : '';
            if (SKIPPED_USER_SOURCE_KINDS.has(sourceKind)) {
                return;
            }
            const msgText = extractTextBlocks(data.content ?? nestedMsg?.content);
            if (msgText) {
                floor++;
                messages.push({ role: 'user', text: msgText, floor });
            }
        }
        else if (type === 'assistant/message') {
            const nestedMsg = isPlainRecord$1(data.message) ? data.message : null;
            const msgText = extractTextBlocks(nestedMsg?.content ?? data.content);
            if (msgText) {
                floor++;
                messages.push({ role: 'assistant', text: msgText, floor });
            }
        }
    });
    messagesFileCache.set(filePath, stat, messages);
    return messages;
}
const HEADER_PRESET_KEYS = ['agentPreset', 'agentPresetId', 'presetId', 'preset'];
const SELECTED_PRESET_KEYS = ['presetId', 'agentPreset', 'agentPresetId', 'preset', 'id'];
function pickPresetIdFromRecord(rec, keys) {
    if (!rec)
        return null;
    for (const key of keys) {
        const val = rec[key];
        if (typeof val === 'string' && val.trim())
            return val.trim();
    }
    return null;
}
/**
 * Read the latest selected DSH Agent Preset ID for a session from its session log.
 * Prefers the latest `agent-preset/selected` event; falls back to session creation header.
 * Cached by `(filePath, size, mtimeMs)` and bounded to `HEURISTIC_LOG_MAX_BYTES` (8 MiB).
 */
function readSessionAgentPresetId(sessionsRoot, sessionId, maxBytes = HEURISTIC_LOG_MAX_BYTES) {
    const filePath = findSessionLogFile(sessionsRoot, sessionId);
    if (!filePath)
        return null;
    const stat = statLogFile(filePath);
    if (!stat)
        return null;
    if (maxBytes > 0 && stat.size > maxBytes) {
        return null;
    }
    const cached = presetIdCache.get(filePath, stat);
    if (cached !== undefined)
        return cached;
    let text;
    try {
        text = readLogText(filePath, maxBytes);
    }
    catch {
        return null;
    }
    let explicit = null;
    let headerPreset = null;
    forEachLine(text, (line) => {
        // Fast pre-filter: skip 99.9% of log lines without JSON.parse
        if (!line.includes('agent-preset/selected') &&
            !line.includes('agentPreset') &&
            !line.includes('presetId') &&
            !line.includes('"session/header"') &&
            !line.includes('"header"')) {
            return;
        }
        let ev;
        try {
            const parsed = JSON.parse(line);
            if (!isPlainRecord$1(parsed))
                return;
            ev = parsed;
        }
        catch {
            return;
        }
        const type = typeof ev.type === 'string' ? ev.type : '';
        const data = isPlainRecord$1(ev.data) ? ev.data : null;
        if (type === 'agent-preset/selected') {
            const picked = pickPresetIdFromRecord(data, SELECTED_PRESET_KEYS) ??
                pickPresetIdFromRecord(ev, HEADER_PRESET_KEYS);
            if (picked)
                explicit = picked;
        }
        else if (headerPreset === null &&
            (type === 'session/header' || type === 'header' || 'agentPreset' in ev || 'presetId' in ev)) {
            const headerObj = isPlainRecord$1(ev.header) ? ev.header : data ?? ev;
            const picked = pickPresetIdFromRecord(headerObj, HEADER_PRESET_KEYS) ??
                (headerObj !== ev ? pickPresetIdFromRecord(ev, HEADER_PRESET_KEYS) : null);
            if (picked)
                headerPreset = picked;
        }
    });
    const result = explicit ?? headerPreset;
    presetIdCache.set(filePath, stat, result);
    return result;
}

/**
 * Layer 2 — Defaults & normalizers for Tavern library assets and global config.
 */
const MASKED_API_KEY = '••••••••';
function makeLibraryId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
function normKey$1(name) {
    return String(name || '').trim().toLowerCase();
}
function normalizeScanDepth(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0)
        return 2;
    return Math.min(Math.round(n), 40);
}
function normalizeAssistantChars(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0)
        return 400;
    return Math.min(Math.round(n), 8000);
}
function normalizeMaxEntries(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0)
        return 12;
    return Math.min(Math.round(n), 200);
}
function normalizeComfyBaseUrl(raw) {
    const s = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
    if (!s)
        return DEFAULT_COMFYUI_CONFIG.baseUrl;
    try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:')
            return DEFAULT_COMFYUI_CONFIG.baseUrl;
        return u.toString().replace(/\/+$/, '');
    }
    catch {
        return DEFAULT_COMFYUI_CONFIG.baseUrl;
    }
}
function normalizeComfyUiConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const timeoutNum = Number(src.timeoutSec);
    const workflowMode = src.workflowMode === 'custom'
        ? 'custom'
        : src.workflowMode === 'qwen-image-2.1-standard'
            ? 'qwen-image-2.1-standard'
            : 'qwen-image-2.1-turbo';
    return {
        enabled: src.enabled === true,
        baseUrl: normalizeComfyBaseUrl(src.baseUrl),
        workflowMode,
        customWorkflowJson: typeof src.customWorkflowJson === 'string' ? src.customWorkflowJson.slice(0, 200_000) : '',
        unetName: typeof src.unetName === 'string' && src.unetName.trim()
            ? src.unetName.trim().slice(0, 260)
            : DEFAULT_COMFYUI_CONFIG.unetName,
        standardUnetName: typeof src.standardUnetName === 'string' && src.standardUnetName.trim()
            ? src.standardUnetName.trim().slice(0, 260)
            : DEFAULT_COMFYUI_CONFIG.standardUnetName,
        standardSteps: clampStandardSteps(src.standardSteps, DEFAULT_COMFYUI_CONFIG.standardSteps),
        editResolution: clampEditResolution(src.editResolution, DEFAULT_COMFYUI_CONFIG.editResolution),
        clipName: typeof src.clipName === 'string' && src.clipName.trim()
            ? src.clipName.trim().slice(0, 260)
            : DEFAULT_COMFYUI_CONFIG.clipName,
        vaeName: typeof src.vaeName === 'string' && src.vaeName.trim()
            ? src.vaeName.trim().slice(0, 260)
            : DEFAULT_COMFYUI_CONFIG.vaeName,
        width: clampImageDimension(src.width, DEFAULT_COMFYUI_CONFIG.width),
        height: clampImageDimension(src.height, DEFAULT_COMFYUI_CONFIG.height),
        stylePrefix: typeof src.stylePrefix === 'string'
            ? src.stylePrefix.slice(0, 1200)
            : DEFAULT_COMFYUI_CONFIG.stylePrefix,
        negativePrompt: typeof src.negativePrompt === 'string'
            ? src.negativePrompt.slice(0, 1200)
            : DEFAULT_COMFYUI_CONFIG.negativePrompt,
        includeCardAppearance: src.includeCardAppearance !== false,
        useLlmPromptRefine: src.useLlmPromptRefine === true,
        showMessageButton: src.showMessageButton !== false,
        timeoutSec: Number.isFinite(timeoutNum) && timeoutNum >= 15
            ? Math.min(Math.round(timeoutNum), 600)
            : DEFAULT_COMFYUI_CONFIG.timeoutSec,
        videoUnetName: typeof src.videoUnetName === 'string' && src.videoUnetName.trim()
            ? src.videoUnetName.trim().slice(0, 260)
            : DEFAULT_COMFYUI_CONFIG.videoUnetName,
        videoClipName: typeof src.videoClipName === 'string' && src.videoClipName.trim()
            ? src.videoClipName.trim().slice(0, 260)
            : DEFAULT_COMFYUI_CONFIG.videoClipName,
        videoVaeName: typeof src.videoVaeName === 'string' && src.videoVaeName.trim()
            ? src.videoVaeName.trim().slice(0, 260)
            : DEFAULT_COMFYUI_CONFIG.videoVaeName,
        videoWeightDtype: src.videoWeightDtype === 'default' ? 'default' : 'fp8_e4m3fn',
        videoWidth: clampVideoDimension(src.videoWidth, DEFAULT_COMFYUI_CONFIG.videoWidth),
        videoHeight: clampVideoDimension(src.videoHeight, DEFAULT_COMFYUI_CONFIG.videoHeight),
        videoFrames: clampVideoFrames(src.videoFrames, DEFAULT_COMFYUI_CONFIG.videoFrames),
        videoSteps: clampVideoSteps(src.videoSteps, DEFAULT_COMFYUI_CONFIG.videoSteps),
        videoFps: clampVideoFps(src.videoFps, DEFAULT_COMFYUI_CONFIG.videoFps),
    };
}
function normalizeConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawSummary = src.summaryLlm && typeof src.summaryLlm === 'object' ? src.summaryLlm : {};
    const intervalNum = Number(rawSummary.autoSummaryInterval);
    const summaryLlm = {
        mode: rawSummary.mode === 'custom' ? 'custom' : 'dsh',
        providerId: typeof rawSummary.providerId === 'string' ? rawSummary.providerId : '',
        baseUrl: typeof rawSummary.baseUrl === 'string' ? rawSummary.baseUrl : '',
        apiKey: typeof rawSummary.apiKey === 'string' ? rawSummary.apiKey : '',
        model: typeof rawSummary.model === 'string' ? rawSummary.model : '',
        autoSummary: rawSummary.autoSummary === true,
        autoSummaryInterval: Number.isFinite(intervalNum) && intervalNum >= 1 ? Math.min(Math.round(intervalNum), 500) : 20,
        customPrompt: typeof rawSummary.customPrompt === 'string' ? rawSummary.customPrompt.slice(0, 4000) : '',
    };
    const rotNum = Number(src.greetingRotation);
    return {
        defaultCardId: typeof src.defaultCardId === 'string' && src.defaultCardId ? src.defaultCardId : null,
        defaultWritingPresetId: typeof src.defaultWritingPresetId === 'string' && src.defaultWritingPresetId
            ? src.defaultWritingPresetId
            : null,
        defaultPersonaId: typeof src.defaultPersonaId === 'string' && src.defaultPersonaId ? src.defaultPersonaId : null,
        defaultWorldbookMode: src.defaultWorldbookMode === 'full' ? 'full' : 'keyword',
        extraPrompt: typeof src.extraPrompt === 'string' ? src.extraPrompt : '',
        antiClicheEnabled: src.antiClicheEnabled !== false,
        bannedWords: Array.isArray(src.bannedWords)
            ? src.bannedWords.map((w) => String(w ?? '').trim()).filter(Boolean)
            : [],
        restrictCodingTools: src.restrictCodingTools !== false,
        allowWebSearchHint: src.allowWebSearchHint === true,
        injectVariablesToPrompt: src.injectVariablesToPrompt !== false,
        nsfwEnabled: src.nsfwEnabled === true,
        nsfwPrompt: typeof src.nsfwPrompt === 'string' ? src.nsfwPrompt : '',
        enableCardHtmlSandbox: src.enableCardHtmlSandbox !== false,
        enableStatusFallback: src.enableStatusFallback !== false,
        enableDisplayRegex: src.enableDisplayRegex !== false,
        greetingRotation: Number.isFinite(rotNum) && rotNum >= 0 ? Math.floor(rotNum) : 0,
        worldbookScanDepth: normalizeScanDepth(src.worldbookScanDepth),
        worldbookScanUserOnly: src.worldbookScanUserOnly !== false,
        worldbookScanAssistantChars: normalizeAssistantChars(src.worldbookScanAssistantChars),
        worldbookMaxEntries: normalizeMaxEntries(src.worldbookMaxEntries),
        presetSamplingEnabled: src.presetSamplingEnabled !== false,
        tavernPromptIsolation: src.tavernPromptIsolation !== false,
        experimentalRequestRewrite: src.experimentalRequestRewrite !== false,
        requestRewriteStripCot: src.requestRewriteStripCot !== false,
        requestRewritePromptOnly: src.requestRewritePromptOnly !== false,
        requestRewriteSplitHistory: src.requestRewriteSplitHistory !== false,
        requestRewriteSuppressReasoning: src.requestRewriteSuppressReasoning !== false,
        spresetAutoCompat: src.spresetAutoCompat !== false,
        requestRewriteAllowPrefill: src.requestRewriteAllowPrefill === true,
        pseudoReplyTool: typeof src.pseudoReplyTool === 'string' ? src.pseudoReplyTool.trim().slice(0, 64) : '',
        summaryLlm,
        comfyui: normalizeComfyUiConfig(src.comfyui),
        legacyImportedAt: typeof src.legacyImportedAt === 'number' &&
            Number.isFinite(src.legacyImportedAt) &&
            src.legacyImportedAt > 0
            ? src.legacyImportedAt
            : undefined,
    };
}
/** Redact custom summary LLM API key before sending config to browser clients. */
function redactConfigForClient(cfg) {
    const cloned = deepClone(cfg);
    if (cloned.summaryLlm.apiKey) {
        cloned.summaryLlm.apiKey = MASKED_API_KEY;
    }
    return cloned;
}
function normalizePersona(raw, existing) {
    const pos = raw.position ?? existing?.position ?? 'after';
    const position = pos === 'none' || pos === 'before' || pos === 'after' || pos === 'depth' ? pos : 'after';
    const roleRaw = raw.role ?? existing?.role ?? 'system';
    const role = roleRaw === 'user' || roleRaw === 'assistant' ? roleRaw : 'system';
    const depthRaw = Number(raw.depth ?? existing?.depth ?? 2);
    const depth = Number.isFinite(depthRaw) ? Math.min(Math.max(Math.round(depthRaw), 0), 4) : 2;
    return {
        id: raw.id || existing?.id || makeLibraryId('persona'),
        name: String(raw.name ?? existing?.name ?? '玩家').trim() || '玩家',
        title: raw.title !== undefined ? String(raw.title).trim() || undefined : existing?.title,
        description: String(raw.description ?? existing?.description ?? ''),
        position,
        depth,
        role,
        updatedAt: Date.now(),
    };
}
function normalizeRegexRule(raw, existing) {
    const placements = Array.isArray(raw.placement)
        ? raw.placement.map(Number).filter((n) => n === 1 || n === 2)
        : existing?.placement ?? [2];
    const scopeRaw = raw.scope ?? existing?.scope ?? 'global';
    const scope = scopeRaw === 'display' || scopeRaw === 'preset' || scopeRaw === 'card' || scopeRaw === 'global'
        ? scopeRaw
        : 'global';
    const subRaw = raw.substituteRegex ?? existing?.substituteRegex;
    const substituteRegex = typeof subRaw === 'number' && (subRaw === 0 || subRaw === 1 || subRaw === 2)
        ? subRaw
        : undefined;
    return {
        id: raw.id || existing?.id || makeLibraryId('rx'),
        name: String(raw.name ?? existing?.name ?? '未命名正则').trim() || '未命名正则',
        findRegex: String(raw.findRegex ?? existing?.findRegex ?? ''),
        replaceString: String(raw.replaceString ?? existing?.replaceString ?? ''),
        trimStrings: raw.trimStrings !== undefined
            ? Array.isArray(raw.trimStrings)
                ? raw.trimStrings.map(String)
                : undefined
            : existing?.trimStrings,
        placement: placements.length > 0 ? placements : [2],
        disabled: raw.disabled !== undefined ? raw.disabled === true : existing?.disabled === true,
        markdownOnly: raw.markdownOnly !== undefined ? raw.markdownOnly === true : existing?.markdownOnly === true,
        promptOnly: raw.promptOnly !== undefined ? raw.promptOnly === true : existing?.promptOnly === true,
        minDepth: raw.minDepth !== undefined ? raw.minDepth : existing?.minDepth ?? null,
        maxDepth: raw.maxDepth !== undefined ? raw.maxDepth : existing?.maxDepth ?? null,
        ...(substituteRegex !== undefined ? { substituteRegex } : {}),
        scope,
    };
}
function recomputeCardSummary(card, embeddedEntryCount) {
    const hasHtmlStatusBar = (card.regexScripts || []).some((r) => !r.disabled && /<!doctype\s+html|<html\b|<style\b|<div\b/i.test(r.replaceString || ''));
    const greetingCount = (card.firstMessage?.trim() ? 1 : 0) +
        (card.alternateGreetings || []).filter((g) => typeof g === 'string' && g.trim()).length;
    return {
        ...card,
        compatSummary: {
            hasHtmlStatusBar,
            hasVariables: Boolean(card.initvarData && Object.keys(card.initvarData).length > 0),
            regexCount: (card.regexScripts || []).length,
            worldbookEntries: embeddedEntryCount ?? card.compatSummary?.worldbookEntries ?? 0,
            greetingCount,
            helperScriptCount: (card.helperScripts || []).length,
        },
    };
}

/**
 * Layer 2 — Strictly Read-Only Non-Destructive Legacy v2 Migration.
 *
 * Imports legacy v2 `<dshHome>/.agent-presets/*` and optional `global-regex.json`
 * into the v3 `LibraryStore`. Deduplicates by name and NEVER modifies or deletes
 * any legacy file.
 */
/** Check whether `<dshHome>/.agent-presets` contains legacy v2 tavern files. */
function detectLegacyData(paths) {
    const root = paths.legacyPresetsDir;
    if (!root || !fs.existsSync(root))
        return false;
    if (fs.existsSync(path.join(root, 'tavern-state.json'))) {
        return true;
    }
    let entries;
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    }
    catch {
        return false;
    }
    for (const ent of entries) {
        if (!ent.isDirectory())
            continue;
        const dir = path.join(root, ent.name);
        for (const file of ['characters.json', 'worldbook.json', 'worldbooks.json', 'presets.json']) {
            if (fs.existsSync(path.join(dir, file))) {
                return true;
            }
        }
    }
    return false;
}
function importLegacyV2Data(store, paths) {
    const notes = [];
    let cardsImported = 0;
    let worldbooksImported = 0;
    let presetsImported = 0;
    let personasImported = 0;
    let regexImported = 0;
    const existingCardNames = new Set(store.listCards().map((c) => normKey$1(c.name)));
    const existingWbNames = new Set(store.listWorldbooks().map((w) => normKey$1(w.name)));
    const existingPresetNames = new Set(store.listPresets().map((p) => normKey$1(p.name)));
    const existingPersonaNames = new Set(store.listPersonas().map((p) => normKey$1(p.name)));
    const existingRegexKeys = new Set(store.listRegexRules().map((r) => `${normKey$1(r.name)}::${r.findRegex}`));
    const legacyRoot = paths.legacyPresetsDir;
    if (legacyRoot && fs.existsSync(legacyRoot)) {
        let subDirs = [];
        try {
            subDirs = fs.readdirSync(legacyRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
        }
        catch {
            subDirs = [];
        }
        for (const dirEnt of subDirs) {
            const dir = path.join(legacyRoot, dirEnt.name);
            // 1. Legacy characters.json
            const charsPath = path.join(dir, 'characters.json');
            if (fs.existsSync(charsPath)) {
                const rawChars = readJsonSafe(charsPath, null);
                if (Array.isArray(rawChars)) {
                    for (const item of rawChars) {
                        if (!item || typeof item !== 'object')
                            continue;
                        const rec = item;
                        const rawSt = rec.data && typeof rec.data === 'object'
                            ? rec
                            : {
                                name: rec.name || dirEnt.name,
                                description: rec.description ?? rec.desc ?? rec.text ?? rec.content ?? '',
                                personality: rec.personality ?? '',
                                scenario: rec.scenario ?? '',
                                first_mes: rec.first_mes ?? rec.firstMessage ?? rec.first ?? '',
                                alternate_greetings: rec.alternate_greetings ?? rec.alternateGreetings ?? rec.alternates ?? [],
                                system_prompt: rec.system_prompt ?? rec.systemPrompt ?? '',
                                post_history_instructions: rec.post_history_instructions ?? rec.postHistoryInstructions ?? '',
                                tags: rec.tags ?? [],
                                creator: rec.creator ?? '',
                                character_book: rec.character_book,
                                extensions: {
                                    regex_scripts: rec.extensions?.regex_scripts ??
                                        rec.regexScripts ??
                                        rec.regex_scripts ??
                                        [],
                                    tavern_helper: rec.extensions?.tavern_helper ??
                                        rec.helperMeta,
                                },
                            };
                        const parsed = inspectAndParseCard(rawSt, { fallbackName: dirEnt.name });
                        const key = normKey$1(parsed.card.name);
                        if (!key || existingCardNames.has(key))
                            continue;
                        if (parsed.embeddedWorldbook) {
                            const wbKey = normKey$1(parsed.embeddedWorldbook.name);
                            if (!existingWbNames.has(wbKey)) {
                                store.saveWorldbook(parsed.embeddedWorldbook);
                                existingWbNames.add(wbKey);
                                worldbooksImported++;
                            }
                        }
                        store.saveCard(parsed.card);
                        existingCardNames.add(key);
                        cardsImported++;
                    }
                }
            }
            // 2. Legacy worldbook.json / worldbooks.json
            for (const wbFile of ['worldbook.json', 'worldbooks.json']) {
                const wbPath = path.join(dir, wbFile);
                if (!fs.existsSync(wbPath))
                    continue;
                const rawWb = readJsonSafe(wbPath, null);
                if (!rawWb)
                    continue;
                const importedBooks = importWorldbookJson(rawWb, {
                    fallbackName: `${dirEnt.name} · 世界书`,
                    source: 'global',
                });
                for (const book of importedBooks) {
                    const key = normKey$1(book.name);
                    if (!key || existingWbNames.has(key))
                        continue;
                    store.saveWorldbook(book);
                    existingWbNames.add(key);
                    worldbooksImported++;
                }
            }
            // 3. Legacy presets.json
            const presetsPath = path.join(dir, 'presets.json');
            if (fs.existsSync(presetsPath)) {
                const rawPresets = readJsonSafe(presetsPath, null);
                const packList = Array.isArray(rawPresets) ? rawPresets : rawPresets ? [rawPresets] : [];
                for (const pack of packList) {
                    if (!pack || typeof pack !== 'object')
                        continue;
                    const converted = convertStPreset(pack, `${dirEnt.name} · 写作预设`);
                    if (converted.modules.length === 0)
                        continue;
                    const key = normKey$1(converted.name);
                    if (!key || existingPresetNames.has(key))
                        continue;
                    store.savePreset(converted);
                    existingPresetNames.add(key);
                    presetsImported++;
                }
            }
        }
        // 4. Legacy tavern-state.json
        const statePath = path.join(legacyRoot, 'tavern-state.json');
        if (fs.existsSync(statePath)) {
            const legacyState = readJsonSafe(statePath, null);
            if (legacyState && typeof legacyState === 'object') {
                if (Array.isArray(legacyState.personas)) {
                    for (const p of legacyState.personas) {
                        if (!p || typeof p !== 'object')
                            continue;
                        const rec = p;
                        const pName = String(rec.name || '').trim();
                        if (!pName || existingPersonaNames.has(normKey$1(pName)))
                            continue;
                        store.createPersona({
                            name: pName,
                            title: rec.title,
                            description: rec.description || '',
                            position: rec.position || 'after',
                            depth: rec.depth ?? 2,
                            role: rec.role || 'system',
                        });
                        existingPersonaNames.add(normKey$1(pName));
                        personasImported++;
                    }
                }
                const cfg = store.getConfig();
                const cfgPatch = {};
                if (typeof legacyState.nsfwPrompt === 'string' && legacyState.nsfwPrompt.trim() && !cfg.nsfwPrompt.trim()) {
                    cfgPatch.nsfwPrompt = legacyState.nsfwPrompt;
                    notes.push('已迁移旧版 nsfwPrompt 内容（安全起见默认保持开关关闭，请在设置中确认开启）。');
                }
                if (typeof legacyState.extraPrompt === 'string' && legacyState.extraPrompt.trim() && !cfg.extraPrompt.trim()) {
                    cfgPatch.extraPrompt = legacyState.extraPrompt;
                }
                if (Array.isArray(legacyState.bannedWords) && legacyState.bannedWords.length > 0) {
                    cfgPatch.bannedWords = Array.from(new Set([
                        ...cfg.bannedWords,
                        ...legacyState.bannedWords.map((w) => String(w ?? '').trim()).filter(Boolean),
                    ]));
                }
                const legacyMem = legacyState.mem && typeof legacyState.mem === 'object'
                    ? legacyState.mem
                    : null;
                if (legacyMem && !cfg.summaryLlm.providerId && !cfg.summaryLlm.baseUrl) {
                    cfgPatch.summaryLlm = {
                        mode: legacyMem.useDsh === true ? 'dsh' : legacyMem.apiUrl ? 'custom' : 'dsh',
                        providerId: typeof legacyMem.dshConnection === 'string' ? legacyMem.dshConnection : '',
                        baseUrl: typeof legacyMem.apiUrl === 'string' ? legacyMem.apiUrl : '',
                        apiKey: typeof legacyMem.apiKey === 'string' ? legacyMem.apiKey : '',
                        model: (typeof legacyMem.dshModel === 'string' && legacyMem.dshModel) ||
                            (typeof legacyMem.model === 'string' && legacyMem.model) ||
                            '',
                        autoSummary: legacyMem.autoSummary === true,
                        autoSummaryInterval: Number.isFinite(Number(legacyMem.interval)) && Number(legacyMem.interval) >= 1
                            ? Math.round(Number(legacyMem.interval))
                            : 20,
                    };
                }
                const dr = legacyState.displayRules && typeof legacyState.displayRules === 'object'
                    ? legacyState.displayRules
                    : null;
                if (dr && Array.isArray(dr.rules)) {
                    for (const item of dr.rules) {
                        if (!item || typeof item !== 'object')
                            continue;
                        const r = item;
                        if (r.builtinUnescape === true)
                            continue;
                        const find = typeof r.find === 'string' ? r.find.trim() : '';
                        if (!find)
                            continue;
                        const flags = typeof r.flags === 'string' ? r.flags : 'g';
                        const findRegex = find.startsWith('/') ? find : `/${find}/${flags}`;
                        const name = String(r.name || '旧版显示正则').trim();
                        const key = `${normKey$1(name)}::${findRegex}`;
                        if (existingRegexKeys.has(key))
                            continue;
                        store.createRegexRule({
                            name,
                            findRegex,
                            replaceString: typeof r.replace === 'string' ? r.replace : '',
                            placement: [2],
                            disabled: r.enabled === false,
                            markdownOnly: true,
                            promptOnly: false,
                            scope: 'display',
                        });
                        existingRegexKeys.add(key);
                        regexImported++;
                    }
                }
                if (Object.keys(cfgPatch).length > 0) {
                    store.updateConfig(cfgPatch);
                }
            }
        }
    }
    // 5. Legacy global-regex.json
    const regexCandidates = [
        path.join(paths.legacyDataDir, 'global-regex.json'),
        path.join(paths.legacyPresetsDir, 'global-regex.json'),
        ...(paths.profileDir
            ? [path.join(paths.profileDir, 'node_modules', 'dsh-muv-engine', 'data', 'global-regex.json')]
            : []),
    ];
    for (const candidate of regexCandidates) {
        if (!fs.existsSync(candidate))
            continue;
        const parsed = readJsonSafe(candidate, null);
        const scripts = Array.isArray(parsed)
            ? parsed
            : parsed && typeof parsed === 'object' && Array.isArray(parsed.scripts)
                ? parsed.scripts
                : [];
        for (const item of scripts) {
            if (!item || typeof item !== 'object')
                continue;
            const r = item;
            const findRegex = typeof r.findRegex === 'string' ? r.findRegex.trim() : '';
            if (!findRegex)
                continue;
            const name = String(r.scriptName || r.name || '导入全局正则').trim();
            const key = `${normKey$1(name)}::${findRegex}`;
            if (existingRegexKeys.has(key))
                continue;
            store.createRegexRule({
                name,
                findRegex,
                replaceString: typeof r.replaceString === 'string' ? r.replaceString : '',
                placement: Array.isArray(r.placement) ? r.placement.map(Number) : [2],
                disabled: r.disabled === true,
                markdownOnly: r.markdownOnly === true,
                promptOnly: r.promptOnly === true,
                minDepth: typeof r.minDepth === 'number' ? r.minDepth : null,
                maxDepth: typeof r.maxDepth === 'number' ? r.maxDepth : null,
                scope: 'global',
            });
            existingRegexKeys.add(key);
            regexImported++;
        }
    }
    if (cardsImported === 0 &&
        worldbooksImported === 0 &&
        presetsImported === 0 &&
        personasImported === 0 &&
        regexImported === 0) {
        notes.push('未发现需要新增导入的旧版数据（已存在同名资产已自动去重跳过，旧文件未被修改）。');
    }
    else {
        notes.push('已完成只读迁移，原有旧版目录与文件均保持原样未修改。');
    }
    store.updateConfig({ legacyImportedAt: Date.now() });
    return {
        cardsImported,
        worldbooksImported,
        presetsImported,
        personasImported,
        regexImported,
        notes,
    };
}

/**
 * Layer 2 — Library persistence (`<dshHome>/tavern-v3/library/*.json`).
 *
 * Normalizers live in `library-normalizers.ts`; read-only v2 migration lives in `legacy-migration.ts`.
 */
class LibraryStore {
    paths;
    listeners = new Set();
    jsonCache = new Map();
    constructor(paths) {
        this.paths = paths;
    }
    readCachedJson(filePath, fallback) {
        try {
            const st = fs.statSync(filePath);
            const hit = this.jsonCache.get(filePath);
            if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
                return hit.value;
            }
            const parsed = readJsonSafe(filePath, fallback);
            this.jsonCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value: parsed });
            return parsed;
        }
        catch {
            this.jsonCache.delete(filePath);
            return fallback;
        }
    }
    /** Subscribe to library mutations (cards, worldbooks, presets, personas, regex, config). */
    onChange(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    notifyChange() {
        if (this.listeners.size === 0)
            return;
        for (const listener of Array.from(this.listeners)) {
            try {
                listener();
            }
            catch {
                // Ignore subscriber errors so storage writes never fail
            }
        }
    }
    file(name) {
        return path.join(this.paths.libraryDir, name);
    }
    // ── Character Cards ────────────────────────────────────────────────────────
    listCards() {
        const raw = this.readCachedJson(this.file('cards.json'), []);
        return Array.isArray(raw) ? raw.slice() : [];
    }
    getCard(id) {
        if (!id)
            return null;
        return this.listCards().find((c) => c.id === id) ?? null;
    }
    saveCard(card) {
        const list = this.listCards();
        const embedded = card.embeddedWorldbookId ? this.getWorldbook(card.embeddedWorldbookId) : null;
        const cleanCard = { ...card };
        delete cleanCard.lite;
        const normalized = recomputeCardSummary({ ...cleanCard, id: cleanCard.id || makeLibraryId('card'), updatedAt: Date.now() }, embedded?.entries.length);
        const idx = list.findIndex((c) => c.id === normalized.id);
        if (idx >= 0)
            list[idx] = normalized;
        else
            list.push(normalized);
        writeJsonAtomic(this.file('cards.json'), list);
        this.notifyChange();
        return normalized;
    }
    createCard(input) {
        const now = Date.now();
        const card = {
            id: input.id || makeLibraryId('card'),
            name: String(input.name || '未命名角色').trim() || '未命名角色',
            creator: input.creator?.trim() || undefined,
            tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : [],
            description: String(input.description || ''),
            personality: String(input.personality || ''),
            scenario: String(input.scenario || ''),
            firstMessage: String(input.firstMessage || ''),
            alternateGreetings: Array.isArray(input.alternateGreetings)
                ? input.alternateGreetings.map(String)
                : [],
            systemPrompt: input.systemPrompt?.trim() ? input.systemPrompt : undefined,
            postHistoryInstructions: input.postHistoryInstructions?.trim()
                ? input.postHistoryInstructions
                : undefined,
            avatar: input.avatar,
            appearancePrompt: typeof input.appearancePrompt === 'string' && input.appearancePrompt.trim()
                ? input.appearancePrompt.trim()
                : undefined,
            regexScripts: Array.isArray(input.regexScripts)
                ? input.regexScripts.map((r) => normalizeRegexRule({ ...r, scope: 'card' }))
                : [],
            helperScripts: Array.isArray(input.helperScripts) ? input.helperScripts : [],
            initvarData: input.initvarData && typeof input.initvarData === 'object' && !Array.isArray(input.initvarData)
                ? input.initvarData
                : null,
            embeddedWorldbookId: input.embeddedWorldbookId,
            compatSummary: {
                hasHtmlStatusBar: false,
                hasVariables: false,
                regexCount: 0,
                worldbookEntries: 0,
                greetingCount: 0,
                helperScriptCount: 0,
            },
            updatedAt: now,
        };
        return this.saveCard(card);
    }
    updateCard(id, patch) {
        const existing = this.getCard(id);
        if (!existing)
            return null;
        const nextPatch = { ...patch };
        // Never overwrite stored base64 avatar with a lite proxy URL (`/api/tavern/cards/:id/avatar?...`)
        if (typeof nextPatch.avatar === 'string' && nextPatch.avatar.startsWith('/api/tavern/cards/')) {
            nextPatch.avatar = existing.avatar;
        }
        delete nextPatch.lite;
        return this.saveCard({ ...existing, ...nextPatch, id: existing.id, updatedAt: Date.now() });
    }
    deleteCard(id) {
        const list = this.listCards();
        const next = list.filter((c) => c.id !== id);
        if (next.length === list.length)
            return false;
        writeJsonAtomic(this.file('cards.json'), next);
        if (this.getConfig().defaultCardId === id) {
            this.updateConfig({ defaultCardId: null });
        }
        this.notifyChange();
        return true;
    }
    // ── Worldbooks ─────────────────────────────────────────────────────────────
    listWorldbooks() {
        const raw = this.readCachedJson(this.file('worldbooks.json'), []);
        return Array.isArray(raw) ? raw.slice() : [];
    }
    getWorldbook(id) {
        if (!id)
            return null;
        return this.listWorldbooks().find((w) => w.id === id) ?? null;
    }
    saveWorldbook(book) {
        const list = this.listWorldbooks();
        const cleanEntries = Array.isArray(book.entries)
            ? book.entries.map((e) => {
                if (e.contentLength === undefined)
                    return e;
                const copy = { ...e };
                delete copy.contentLength;
                return copy;
            })
            : [];
        const normalized = {
            ...book,
            id: book.id || makeLibraryId('wb'),
            name: String(book.name || '未命名世界书').trim() || '未命名世界书',
            enabled: book.enabled !== false,
            triggerMode: book.triggerMode === 'full' ? 'full' : 'keyword',
            source: book.source === 'embedded' ? 'embedded' : 'global',
            entries: cleanEntries,
            updatedAt: Date.now(),
        };
        delete normalized.lite;
        delete normalized.totalChars;
        const idx = list.findIndex((w) => w.id === normalized.id);
        if (idx >= 0)
            list[idx] = normalized;
        else
            list.push(normalized);
        writeJsonAtomic(this.file('worldbooks.json'), list);
        this.notifyChange();
        return normalized;
    }
    createWorldbook(input) {
        return this.saveWorldbook({
            id: input.id || makeLibraryId('wb'),
            name: String(input.name || '新建世界书').trim() || '新建世界书',
            description: input.description,
            enabled: input.enabled !== false,
            triggerMode: input.triggerMode === 'full' ? 'full' : 'keyword',
            source: input.source === 'embedded' ? 'embedded' : 'global',
            sourceCardId: input.sourceCardId,
            entries: Array.isArray(input.entries) ? input.entries : [],
            updatedAt: Date.now(),
        });
    }
    updateWorldbook(id, patch) {
        const existing = this.getWorldbook(id);
        if (!existing)
            return null;
        return this.saveWorldbook({ ...existing, ...patch, id: existing.id });
    }
    updateWorldbookEntry(bookId, entryId, patch) {
        const existing = this.getWorldbook(bookId);
        if (!existing)
            return null;
        const idx = existing.entries.findIndex((e) => e.id === entryId);
        if (idx < 0)
            return null;
        const prev = existing.entries[idx];
        const nextEntry = {
            ...prev,
            ...patch,
            id: prev.id,
            keys: Array.isArray(patch.keys) ? patch.keys.map(String) : prev.keys,
            secondaryKeys: Array.isArray(patch.secondaryKeys)
                ? patch.secondaryKeys.map(String)
                : prev.secondaryKeys,
        };
        const nextEntries = existing.entries.slice();
        nextEntries[idx] = nextEntry;
        const saved = this.saveWorldbook({ ...existing, entries: nextEntries });
        const savedEntry = saved.entries.find((e) => e.id === entryId) ?? nextEntry;
        return { book: saved, entry: savedEntry };
    }
    deleteWorldbook(id) {
        const list = this.listWorldbooks();
        const next = list.filter((w) => w.id !== id);
        if (next.length === list.length)
            return false;
        writeJsonAtomic(this.file('worldbooks.json'), next);
        this.notifyChange();
        return true;
    }
    // ── Writing Presets ────────────────────────────────────────────────────────
    listPresets() {
        const raw = this.readCachedJson(this.file('presets.json'), []);
        return Array.isArray(raw) ? raw.slice() : [];
    }
    getPreset(id) {
        if (!id)
            return null;
        return this.listPresets().find((p) => p.id === id) ?? null;
    }
    savePreset(preset) {
        const list = this.listPresets();
        const regexScripts = Array.isArray(preset.regexScripts)
            ? preset.regexScripts.map((r) => normalizeRegexRule({ ...r, scope: 'preset' }))
            : undefined;
        const cleanModules = Array.isArray(preset.modules)
            ? preset.modules.map((m) => {
                if (m.contentLength === undefined)
                    return m;
                const copy = { ...m };
                delete copy.contentLength;
                return copy;
            })
            : [];
        const normalized = {
            ...preset,
            id: preset.id || makeLibraryId('wp'),
            name: String(preset.name || '未命名写作预设').trim() || '未命名写作预设',
            modules: cleanModules,
            ...(regexScripts && regexScripts.length > 0 ? { regexScripts } : { regexScripts: undefined }),
            updatedAt: Date.now(),
        };
        delete normalized.lite;
        delete normalized.totalChars;
        const idx = list.findIndex((p) => p.id === normalized.id);
        if (idx >= 0)
            list[idx] = normalized;
        else
            list.push(normalized);
        writeJsonAtomic(this.file('presets.json'), list);
        this.notifyChange();
        return normalized;
    }
    createPreset(input) {
        return this.savePreset({
            id: input.id || makeLibraryId('wp'),
            name: String(input.name || '新建写作预设').trim() || '新建写作预设',
            description: input.description,
            modules: Array.isArray(input.modules) ? input.modules : [],
            ...(Array.isArray(input.regexScripts) && input.regexScripts.length > 0
                ? { regexScripts: input.regexScripts }
                : {}),
            updatedAt: Date.now(),
        });
    }
    updatePreset(id, patch) {
        const existing = this.getPreset(id);
        if (!existing)
            return null;
        return this.savePreset({ ...existing, ...patch, id: existing.id });
    }
    deletePreset(id) {
        const list = this.listPresets();
        const next = list.filter((p) => p.id !== id);
        if (next.length === list.length)
            return false;
        writeJsonAtomic(this.file('presets.json'), next);
        if (this.getConfig().defaultWritingPresetId === id) {
            this.updateConfig({ defaultWritingPresetId: null });
        }
        this.notifyChange();
        return true;
    }
    // ── Player Personas ────────────────────────────────────────────────────────
    listPersonas() {
        const raw = this.readCachedJson(this.file('personas.json'), []);
        return Array.isArray(raw) ? raw.slice() : [];
    }
    getPersona(id) {
        if (!id)
            return null;
        return this.listPersonas().find((p) => p.id === id) ?? null;
    }
    savePersona(persona) {
        const list = this.listPersonas();
        const normalized = normalizePersona(persona);
        const idx = list.findIndex((p) => p.id === normalized.id);
        if (idx >= 0)
            list[idx] = normalized;
        else
            list.push(normalized);
        writeJsonAtomic(this.file('personas.json'), list);
        this.notifyChange();
        return normalized;
    }
    createPersona(input) {
        return this.savePersona(normalizePersona(input));
    }
    updatePersona(id, patch) {
        const existing = this.getPersona(id);
        if (!existing)
            return null;
        return this.savePersona(normalizePersona({ ...patch, id: existing.id }, existing));
    }
    deletePersona(id) {
        const list = this.listPersonas();
        const next = list.filter((p) => p.id !== id);
        if (next.length === list.length)
            return false;
        writeJsonAtomic(this.file('personas.json'), next);
        if (this.getConfig().defaultPersonaId === id) {
            this.updateConfig({ defaultPersonaId: null });
        }
        this.notifyChange();
        return true;
    }
    // ── Regex Rules ────────────────────────────────────────────────────────────
    listRegexRules() {
        const target = this.file('regex-rules.json');
        if (!fs.existsSync(target)) {
            const seeded = deepClone(DEFAULT_DISPLAY_RULES);
            try {
                ensureDir(this.paths.libraryDir);
                writeJsonAtomic(target, seeded);
            }
            catch {
                // Return in-memory defaults if filesystem is read-only
            }
            return seeded;
        }
        const raw = this.readCachedJson(target, []);
        return Array.isArray(raw) ? raw.slice() : [];
    }
    getRegexRule(id) {
        if (!id)
            return null;
        return this.listRegexRules().find((r) => r.id === id) ?? null;
    }
    saveRegexRule(rule) {
        const list = this.listRegexRules();
        const normalized = normalizeRegexRule(rule);
        const idx = list.findIndex((r) => r.id === normalized.id);
        if (idx >= 0)
            list[idx] = normalized;
        else
            list.push(normalized);
        writeJsonAtomic(this.file('regex-rules.json'), list);
        this.notifyChange();
        return normalized;
    }
    createRegexRule(input) {
        return this.saveRegexRule(normalizeRegexRule(input));
    }
    updateRegexRule(id, patch) {
        const existing = this.getRegexRule(id);
        if (!existing)
            return null;
        return this.saveRegexRule(normalizeRegexRule({ ...patch, id: existing.id }, existing));
    }
    deleteRegexRule(id) {
        const list = this.listRegexRules();
        const next = list.filter((r) => r.id !== id);
        if (next.length === list.length)
            return false;
        writeJsonAtomic(this.file('regex-rules.json'), next);
        this.notifyChange();
        return true;
    }
    // ── Global Config & Backup ─────────────────────────────────────────────────
    getConfig() {
        const raw = this.readCachedJson(this.file('config.json'), null);
        return normalizeConfig(raw);
    }
    getClientConfig() {
        return redactConfigForClient(this.getConfig());
    }
    updateConfig(patch) {
        const current = this.getConfig();
        const incomingSummary = patch.summaryLlm;
        const mergedSummary = {
            ...current.summaryLlm,
            ...(incomingSummary ?? {}),
            apiKey: incomingSummary?.apiKey === undefined || incomingSummary.apiKey === MASKED_API_KEY
                ? current.summaryLlm.apiKey
                : incomingSummary.apiKey,
        };
        const incomingComfy = patch.comfyui;
        const mergedComfy = incomingComfy
            ? { ...current.comfyui, ...incomingComfy }
            : current.comfyui;
        const nextLegacyImportedAt = typeof patch.legacyImportedAt === 'number' &&
            Number.isFinite(patch.legacyImportedAt) &&
            patch.legacyImportedAt > 0
            ? patch.legacyImportedAt
            : current.legacyImportedAt;
        const next = normalizeConfig({
            ...current,
            ...patch,
            summaryLlm: mergedSummary,
            comfyui: mergedComfy,
            legacyImportedAt: nextLegacyImportedAt,
        });
        writeJsonAtomic(this.file('config.json'), next);
        this.notifyChange();
        return next;
    }
    exportBackup() {
        return {
            version: '3.0.0',
            exportedAt: Date.now(),
            cards: this.listCards(),
            worldbooks: this.listWorldbooks(),
            presets: this.listPresets(),
            personas: this.listPersonas(),
            regexRules: this.listRegexRules(),
            config: this.getClientConfig(),
        };
    }
    // ── Non-Destructive Legacy v2 Migration ────────────────────────────────────
    detectLegacyData(paths = this.paths) {
        return detectLegacyData(paths);
    }
    importLegacyV2(paths = this.paths) {
        return importLegacyV2Data(this, paths);
    }
}

/**
 * Layer 2 — Per-Session Isolated Persistence (`<dshHome>/tavern-v3/sessions/<safeSid>/*`).
 *
 * Manages:
 *  - `binding.json`:   strict default `enabled: false` (zero injection for coding sessions!)
 *  - `variables.json`: durable unified MVU/ERA/initvar/JSONPatch state + capped snapshots
 *  - `memory.json`:    sanitized per-session manual/summary memory items
 */
const MAX_SNAPSHOTS = 100;
const MAX_GALLERY_IMAGES = 120;
const SAFE_IMAGE_FILE_RE = /^[A-Za-z0-9._-]+\.(?:png|jpg|jpeg|webp|mp4|webm)$/i;
function makeId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
function isPlainObject$3(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function normalizeIdList(raw) {
    if (!Array.isArray(raw))
        return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
        const id = String(item ?? '').trim();
        if (!id || seen.has(id))
            continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}
function normalizeAuthorNotePosition(raw) {
    return raw === 'in-chat' || raw === 'before-prompt' ? raw : 'post-history';
}
function normalizeAuthorNoteDepth(raw) {
    const num = Number(raw);
    if (!Number.isFinite(num))
        return 2;
    return Math.min(Math.max(Math.round(num), 0), 20);
}
function normalizeAuthorNoteRole(raw) {
    return raw === 'user' || raw === 'assistant' ? raw : 'system';
}
function defaultBinding(sessionId, defaults) {
    return {
        sessionId,
        enabled: defaults?.enabled === true,
        cardId: defaults?.cardId ?? null,
        writingPresetId: defaults?.writingPresetId ?? null,
        disabledWritingModuleIds: normalizeIdList(defaults?.disabledWritingModuleIds),
        personaId: defaults?.personaId ?? null,
        worldbookIds: normalizeIdList(defaults?.worldbookIds),
        worldbookSelectionExplicit: defaults?.worldbookSelectionExplicit === true,
        disabledWorldbookEntryIds: normalizeIdList(defaults?.disabledWorldbookEntryIds),
        worldbookMode: defaults?.worldbookMode === 'keyword' || defaults?.worldbookMode === 'full'
            ? defaults.worldbookMode
            : 'inherit',
        greetingIndex: typeof defaults?.greetingIndex === 'number' && Number.isFinite(defaults.greetingIndex)
            ? Math.max(0, Math.floor(defaults.greetingIndex))
            : 0,
        authorNote: typeof defaults?.authorNote === 'string' ? defaults.authorNote : '',
        authorNoteEnabled: defaults?.authorNoteEnabled !== false,
        authorNotePosition: normalizeAuthorNotePosition(defaults?.authorNotePosition),
        authorNoteDepth: normalizeAuthorNoteDepth(defaults?.authorNoteDepth),
        authorNoteRole: normalizeAuthorNoteRole(defaults?.authorNoteRole),
        updatedAt: defaults?.updatedAt ?? 0,
    };
}
function normalizeBinding(sessionId, raw) {
    if (!isPlainObject$3(raw))
        return defaultBinding(sessionId);
    const modeRaw = raw.worldbookMode;
    const worldbookMode = modeRaw === 'keyword' || modeRaw === 'full' ? modeRaw : 'inherit';
    const greetingNum = Number(raw.greetingIndex);
    return {
        sessionId,
        enabled: raw.enabled === true,
        cardId: typeof raw.cardId === 'string' && raw.cardId ? raw.cardId : null,
        writingPresetId: typeof raw.writingPresetId === 'string' && raw.writingPresetId ? raw.writingPresetId : null,
        disabledWritingModuleIds: normalizeIdList(raw.disabledWritingModuleIds),
        personaId: typeof raw.personaId === 'string' && raw.personaId ? raw.personaId : null,
        worldbookIds: normalizeIdList(raw.worldbookIds),
        worldbookSelectionExplicit: raw.worldbookSelectionExplicit === true,
        disabledWorldbookEntryIds: normalizeIdList(raw.disabledWorldbookEntryIds),
        worldbookMode,
        greetingIndex: Number.isFinite(greetingNum) && greetingNum >= 0 ? Math.floor(greetingNum) : 0,
        authorNote: typeof raw.authorNote === 'string' ? raw.authorNote : '',
        authorNoteEnabled: raw.authorNoteEnabled !== false,
        authorNotePosition: normalizeAuthorNotePosition(raw.authorNotePosition),
        authorNoteDepth: normalizeAuthorNoteDepth(raw.authorNoteDepth),
        authorNoteRole: normalizeAuthorNoteRole(raw.authorNoteRole),
        updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    };
}
function defaultVariables(sessionId) {
    return {
        sessionId,
        state: {},
        lastDiffs: [],
        snapshots: [],
        revision: 0,
        updatedAt: 0,
    };
}
function normalizeVariables(sessionId, raw) {
    if (!isPlainObject$3(raw))
        return defaultVariables(sessionId);
    return {
        sessionId,
        state: isPlainObject$3(raw.state) ? raw.state : {},
        lastDiffs: Array.isArray(raw.lastDiffs) ? raw.lastDiffs : [],
        snapshots: Array.isArray(raw.snapshots)
            ? raw.snapshots.slice(-MAX_SNAPSHOTS)
            : [],
        revision: typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? raw.revision : 0,
        updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    };
}
function computeReplaceDiffs(before, after) {
    const diffs = [];
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        const inBefore = key in before;
        const inAfter = key in after;
        if (!inBefore && inAfter) {
            diffs.push({ path: key, op: 'add', before: undefined, after: deepClone(after[key]) });
        }
        else if (inBefore && !inAfter) {
            diffs.push({ path: key, op: 'remove', before: deepClone(before[key]), after: undefined });
        }
        else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
            diffs.push({
                path: key,
                op: 'replace',
                before: deepClone(before[key]),
                after: deepClone(after[key]),
            });
        }
    }
    return diffs;
}
class SessionStore {
    paths;
    listeners = new Set();
    constructor(paths) {
        this.paths = paths;
    }
    /** Subscribe to session mutations (binding, variables, memory). Returns unsubscribe. */
    onChange(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    notifyChange(sid) {
        if (this.listeners.size === 0)
            return;
        for (const listener of Array.from(this.listeners)) {
            try {
                listener(sid);
            }
            catch {
                // Ignore subscriber errors so storage writes never fail
            }
        }
    }
    sessionDir(sid) {
        return path.join(this.paths.sessionsDir, sanitizeId(sid));
    }
    bindingFile(sid) {
        return path.join(this.sessionDir(sid), 'binding.json');
    }
    variablesFile(sid) {
        return path.join(this.sessionDir(sid), 'variables.json');
    }
    memoryFile(sid) {
        return path.join(this.sessionDir(sid), 'memory.json');
    }
    // ── Session Binding ────────────────────────────────────────────────────────
    hasBinding(sid) {
        try {
            return fs.existsSync(this.bindingFile(sid));
        }
        catch {
            return false;
        }
    }
    listBoundSessionIds() {
        try {
            if (!fs.existsSync(this.paths.sessionsDir))
                return [];
            const entries = fs.readdirSync(this.paths.sessionsDir, { withFileTypes: true });
            const out = [];
            const seen = new Set();
            for (const ent of entries) {
                if (!ent.isDirectory())
                    continue;
                const bFile = path.join(this.paths.sessionsDir, ent.name, 'binding.json');
                if (!fs.existsSync(bFile))
                    continue;
                const raw = readJsonSafe(bFile, null);
                const sid = isPlainObject$3(raw) && typeof raw.sessionId === 'string' && raw.sessionId.trim()
                    ? raw.sessionId.trim()
                    : ent.name;
                if (sid && !seen.has(sid)) {
                    seen.add(sid);
                    out.push(sid);
                }
            }
            return out;
        }
        catch {
            return [];
        }
    }
    hasVariables(sid) {
        try {
            return fs.existsSync(this.variablesFile(sid));
        }
        catch {
            return false;
        }
    }
    hasMemory(sid) {
        try {
            return fs.existsSync(this.memoryFile(sid));
        }
        catch {
            return false;
        }
    }
    cloneMemoryFrom(targetSid, sourceSid) {
        if (!targetSid || !sourceSid || targetSid === sourceSid)
            return null;
        if (this.hasMemory(targetSid) || !this.hasMemory(sourceSid))
            return null;
        const src = this.getMemory(sourceSid);
        if (src.items.length === 0 && src.lastSummarizedFloor === 0)
            return null;
        const cloned = {
            sessionId: targetSid,
            items: src.items.map((item) => ({ ...item })),
            lastSummarizedFloor: src.lastSummarizedFloor,
            updatedAt: Date.now(),
        };
        writeJsonAtomic(this.memoryFile(targetSid), cloned);
        this.notifyChange(targetSid);
        return cloned;
    }
    getBinding(sid, defaults) {
        const file = this.bindingFile(sid);
        if (!fs.existsSync(file)) {
            return defaultBinding(sid, { ...defaults, enabled: defaults?.enabled ?? false });
        }
        const raw = readJsonSafe(file, null);
        return normalizeBinding(sid, raw);
    }
    saveBinding(sid, patch) {
        const current = this.getBinding(sid);
        const cleanPatch = {};
        for (const [key, value] of Object.entries(patch)) {
            if (value !== undefined)
                cleanPatch[key] = value;
        }
        const merged = normalizeBinding(sid, {
            ...current,
            ...cleanPatch,
            sessionId: sid,
            updatedAt: Date.now(),
        });
        writeJsonAtomic(this.bindingFile(sid), merged);
        this.notifyChange(sid);
        return merged;
    }
    // ── Session Variables ──────────────────────────────────────────────────────
    persistVariables(sid, vars) {
        if (vars.snapshots.length > MAX_SNAPSHOTS) {
            vars.snapshots = vars.snapshots.slice(-MAX_SNAPSHOTS);
        }
        writeJsonAtomic(this.variablesFile(sid), vars);
        this.notifyChange(sid);
        return vars;
    }
    appendSnapshot(vars, floor, source, diffs) {
        const now = Date.now();
        vars.revision += 1;
        vars.lastDiffs = diffs;
        vars.updatedAt = now;
        vars.snapshots.push({
            id: makeId('snap'),
            floor,
            timestamp: now,
            source,
            diffs,
            state: deepClone(vars.state),
        });
        if (vars.snapshots.length > MAX_SNAPSHOTS) {
            vars.snapshots = vars.snapshots.slice(-MAX_SNAPSHOTS);
        }
    }
    /**
     * Load durable `variables.json` if present; if missing or empty, seed from `cardInitvar`
     * and replay `sessionMessages` via `applyMessageVariables` so state survives DSH restarts.
     */
    getVariables(sid, cardInitvar, sessionMessages) {
        const file = this.variablesFile(sid);
        const exists = fs.existsSync(file);
        const loaded = exists
            ? normalizeVariables(sid, readJsonSafe(file, null))
            : defaultVariables(sid);
        const needsSeed = !exists || (loaded.revision === 0 && Object.keys(loaded.state).length === 0);
        if (!needsSeed) {
            return loaded;
        }
        let dirty = false;
        if (cardInitvar && isPlainObject$3(cardInitvar) && Object.keys(cardInitvar).length > 0) {
            loaded.state = deepClone(cardInitvar);
            const diffs = computeReplaceDiffs({}, loaded.state);
            this.appendSnapshot(loaded, 0, 'initvar', diffs);
            dirty = true;
        }
        if (Array.isArray(sessionMessages) && sessionMessages.length > 0) {
            for (const msg of sessionMessages) {
                if (!msg || typeof msg.text !== 'string' || !msg.text.trim())
                    continue;
                const res = applyMessageVariables(loaded.state, msg.text);
                if (res.changed) {
                    loaded.state = res.state;
                    this.appendSnapshot(loaded, msg.floor || 0, 'message', res.diffs);
                    dirty = true;
                }
            }
        }
        if (dirty) {
            return this.persistVariables(sid, loaded);
        }
        return loaded;
    }
    applyMessage(sid, text, floor = 0, source = 'message') {
        const current = this.getVariables(sid);
        const res = applyMessageVariables(current.state, text);
        if (!res.changed)
            return current;
        current.state = res.state;
        this.appendSnapshot(current, floor, source, res.diffs);
        return this.persistVariables(sid, current);
    }
    mergePatch(sid, patch, source = 'manual', floor = 0) {
        const current = this.getVariables(sid);
        const res = mergeVariableState(current.state, patch);
        if (!res.changed)
            return current;
        current.state = res.state;
        this.appendSnapshot(current, floor, source, res.diffs);
        return this.persistVariables(sid, current);
    }
    replaceState(sid, state, source = 'manual', floor = 0) {
        const current = this.getVariables(sid);
        const nextState = isPlainObject$3(state) ? deepClone(state) : {};
        const diffs = computeReplaceDiffs(current.state, nextState);
        current.state = nextState;
        this.appendSnapshot(current, floor, source, diffs);
        return this.persistVariables(sid, current);
    }
    resetToInitvar(sid, initvar) {
        const current = this.getVariables(sid);
        const nextState = isPlainObject$3(initvar) ? deepClone(initvar) : {};
        const diffs = computeReplaceDiffs(current.state, nextState);
        current.state = nextState;
        this.appendSnapshot(current, 0, 'initvar', diffs);
        return this.persistVariables(sid, current);
    }
    /**
     * Non-destructive checkpoint rollback: restores variable state to the specified historical
     * snapshot and appends a new `rollback` snapshot so even a rollback can be undone.
     */
    rollbackToSnapshot(sid, snapshotId) {
        const cleanId = String(snapshotId || '').trim();
        if (!cleanId) {
            throw new Error('缺少目标快照 ID');
        }
        const current = this.getVariables(sid);
        const target = current.snapshots.find((s) => s.id === cleanId);
        if (!target) {
            throw new Error(`未找到变量快照：${cleanId}`);
        }
        const nextState = isPlainObject$3(target.state) ? deepClone(target.state) : {};
        const diffs = computeReplaceDiffs(current.state, nextState);
        current.state = nextState;
        this.appendSnapshot(current, target.floor, 'rollback', diffs);
        return this.persistVariables(sid, current);
    }
    // ── Session Memory ─────────────────────────────────────────────────────────
    getMemory(sid) {
        const file = this.memoryFile(sid);
        if (!fs.existsSync(file)) {
            return { sessionId: sid, items: [], lastSummarizedFloor: 0, updatedAt: 0 };
        }
        const raw = readJsonSafe(file, null);
        if (!isPlainObject$3(raw)) {
            return { sessionId: sid, items: [], lastSummarizedFloor: 0, updatedAt: 0 };
        }
        const items = Array.isArray(raw.items)
            ? raw.items
                .filter((item) => isPlainObject$3(item))
                .map((item) => ({
                id: typeof item.id === 'string' && item.id ? item.id : makeId('mem'),
                content: sanitizeModelOutput(String(item.content || ''), 8000),
                source: (item.source === 'summary' ? 'summary' : 'manual'),
                createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
                    ? item.createdAt
                    : Date.now(),
            }))
                .filter((item) => item.content.length > 0)
            : [];
        return {
            sessionId: sid,
            items,
            lastSummarizedFloor: typeof raw.lastSummarizedFloor === 'number' && Number.isFinite(raw.lastSummarizedFloor)
                ? raw.lastSummarizedFloor
                : 0,
            updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
        };
    }
    addMemoryItem(sid, content, source = 'manual', lastSummarizedFloor) {
        const cleaned = sanitizeModelOutput(content, 8000);
        if (!cleaned) {
            throw new Error('记忆内容不能为空');
        }
        const memory = this.getMemory(sid);
        const item = {
            id: makeId('mem'),
            content: cleaned,
            source: source === 'summary' ? 'summary' : 'manual',
            createdAt: Date.now(),
        };
        memory.items.push(item);
        if (typeof lastSummarizedFloor === 'number' &&
            Number.isFinite(lastSummarizedFloor) &&
            lastSummarizedFloor > memory.lastSummarizedFloor) {
            memory.lastSummarizedFloor = Math.floor(lastSummarizedFloor);
        }
        memory.updatedAt = Date.now();
        writeJsonAtomic(this.memoryFile(sid), memory);
        this.notifyChange(sid);
        return { item, memory };
    }
    updateMemory(sid, items, lastSummarizedFloor) {
        const current = this.getMemory(sid);
        const sanitizedItems = (Array.isArray(items) ? items : [])
            .filter((item) => item && typeof item === 'object')
            .map((item) => ({
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : makeId('mem'),
            content: sanitizeModelOutput(String(item.content || ''), 8000),
            source: (item.source === 'summary' ? 'summary' : 'manual'),
            createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
                ? item.createdAt
                : Date.now(),
        }))
            .filter((item) => item.content.length > 0);
        const next = {
            sessionId: sid,
            items: sanitizedItems,
            lastSummarizedFloor: typeof lastSummarizedFloor === 'number' && Number.isFinite(lastSummarizedFloor)
                ? Math.max(0, Math.floor(lastSummarizedFloor))
                : current.lastSummarizedFloor,
            updatedAt: Date.now(),
        };
        writeJsonAtomic(this.memoryFile(sid), next);
        this.notifyChange(sid);
        return next;
    }
    deleteMemoryItem(sid, id) {
        const memory = this.getMemory(sid);
        const nextItems = memory.items.filter((item) => item.id !== id);
        if (nextItems.length === memory.items.length) {
            return { deleted: false, memory };
        }
        memory.items = nextItems;
        memory.updatedAt = Date.now();
        writeJsonAtomic(this.memoryFile(sid), memory);
        this.notifyChange(sid);
        return { deleted: true, memory };
    }
    // ── Session Illustration Gallery (ComfyUI) ─────────────────────────────────
    galleryRootDir(sid) {
        if (sid === '__test__') {
            return path.join(this.paths.rootDir, 'comfyui-test');
        }
        return this.sessionDir(sid);
    }
    galleryMetaFile(sid) {
        return path.join(this.galleryRootDir(sid), 'gallery.json');
    }
    galleryImagesDir(sid) {
        return path.join(this.galleryRootDir(sid), 'images');
    }
    listGallery(sid) {
        const raw = readJsonSafe(this.galleryMetaFile(sid), []);
        if (!Array.isArray(raw))
            return [];
        return raw
            .filter((item) => Boolean(item && typeof item === 'object'))
            .filter((item) => typeof item.id === 'string' && typeof item.fileName === 'string')
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }
    getGalleryImage(sid, imageId) {
        const safeSid = sid === '__test__' ? '__test__' : sanitizeId(sid);
        return this.listGallery(safeSid).find((item) => item.id === imageId) ?? null;
    }
    saveGalleryImage(sid, meta, imageBytes, ext = 'png') {
        const safeSid = sid === '__test__' ? '__test__' : sanitizeId(sid);
        const isVideo = meta.mediaKind === 'video' || ext === 'mp4' || ext === 'webm';
        const id = makeId(isVideo ? 'vid' : 'img');
        const fileName = `${id}.${ext}`;
        const imagesDir = this.galleryImagesDir(safeSid);
        ensureDir(imagesDir);
        const targetPath = path.join(imagesDir, fileName);
        fs.writeFileSync(targetPath, imageBytes);
        const record = {
            id,
            sessionId: safeSid,
            fileName,
            url: `/api/tavern/comfyui/images/${encodeURIComponent(safeSid)}/${encodeURIComponent(fileName)}`,
            mediaKind: isVideo ? 'video' : 'image',
            ...(meta.workflowMode ? { workflowMode: meta.workflowMode } : {}),
            ...(meta.sourceImageId ? { sourceImageId: meta.sourceImageId } : {}),
            ...(typeof meta.durationSec === 'number' && Number.isFinite(meta.durationSec)
                ? { durationSec: meta.durationSec }
                : {}),
            prompt: meta.prompt,
            negativePrompt: meta.negativePrompt,
            seed: meta.seed,
            width: meta.width,
            height: meta.height,
            ...(meta.messageSig ? { messageSig: meta.messageSig } : {}),
            ...(meta.messageSnippet ? { messageSnippet: meta.messageSnippet } : {}),
            createdAt: Date.now(),
        };
        const existing = this.listGallery(safeSid);
        const next = [record, ...existing];
        if (next.length > MAX_GALLERY_IMAGES) {
            const evicted = next.splice(MAX_GALLERY_IMAGES);
            for (const old of evicted) {
                try {
                    const oldPath = this.resolveGalleryImagePath(safeSid, old.fileName);
                    if (oldPath && fs.existsSync(oldPath))
                        fs.unlinkSync(oldPath);
                }
                catch {
                    // ignore cleanup failure
                }
            }
        }
        writeJsonAtomic(this.galleryMetaFile(safeSid), next);
        if (safeSid !== '__test__') {
            this.notifyChange(safeSid);
        }
        return record;
    }
    resolveGalleryImagePath(sid, fileName) {
        const safeSid = sid === '__test__' ? '__test__' : sanitizeId(sid);
        const cleanFile = String(fileName || '').trim();
        if (!SAFE_IMAGE_FILE_RE.test(cleanFile) || cleanFile.includes('..')) {
            return null;
        }
        const baseDir = path.resolve(this.galleryImagesDir(safeSid));
        const resolved = path.resolve(baseDir, cleanFile);
        const normBase = process.platform === 'win32' ? baseDir.toLowerCase() : baseDir;
        const normRes = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (!normRes.startsWith(normBase + path.sep)) {
            return null;
        }
        return resolved;
    }
    deleteGalleryImage(sid, imageId) {
        const safeSid = sid === '__test__' ? '__test__' : sanitizeId(sid);
        const existing = this.listGallery(safeSid);
        const target = existing.find((item) => item.id === imageId);
        if (!target)
            return { deleted: false, images: existing };
        const next = existing.filter((item) => item.id !== imageId);
        writeJsonAtomic(this.galleryMetaFile(safeSid), next);
        try {
            const p = this.resolveGalleryImagePath(safeSid, target.fileName);
            if (p && fs.existsSync(p))
                fs.unlinkSync(p);
        }
        catch {
            // ignore unlink failure
        }
        if (safeSid !== '__test__') {
            this.notifyChange(safeSid);
        }
        return { deleted: true, images: next };
    }
}

/**
 * Layer 2 — Atomic Extension State & Prompt Injection Store.
 *
 * Persists:
 *  - Global extension settings under `<rootDir>/ext-settings/<namespace>.json`
 *  - Per-session extension prompt injections & namespaced KV data under
 *    `<sessionsDir>/<safeSessionId>/ext-state.json`
 *
 * Strictly isolated from DSH session logs (never reads/writes DSH session files).
 */
const MAX_EXT_DATA_BYTES = 512 * 1024;
function assertNamespace(namespace) {
    const cleaned = String(namespace || '').trim();
    if (!isValidExtNamespace(cleaned)) {
        throw new Error(`非法的扩展命名空间：${cleaned || '(空)'}`);
    }
    return cleaned;
}
function assertDataSize(value) {
    const bytes = Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
    if (bytes > MAX_EXT_DATA_BYTES) {
        throw new Error(`扩展存储数据超出单命名空间上限（${Math.round(MAX_EXT_DATA_BYTES / 1024)} KB）`);
    }
}
class ExtStore {
    paths;
    extSettingsDir;
    constructor(paths) {
        this.paths = paths;
        this.extSettingsDir = path.join(paths.rootDir, 'ext-settings');
        ensureDir(this.extSettingsDir);
    }
    sessionExtPath(sessionId) {
        const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId));
        ensureDir(dir);
        return path.join(dir, 'ext-state.json');
    }
    globalSettingsPath(namespace) {
        const ns = assertNamespace(namespace);
        ensureDir(this.extSettingsDir);
        const target = path.resolve(this.extSettingsDir, `${ns}.json`);
        const root = path.resolve(this.extSettingsDir);
        if (!target.startsWith(root + path.sep)) {
            throw new Error('非法的扩展设置路径');
        }
        return target;
    }
    readSessionState(sessionId) {
        const filePath = this.sessionExtPath(sessionId);
        const raw = readJsonSafe(filePath, null);
        if (!raw || typeof raw !== 'object') {
            return {
                version: 1,
                sessionId,
                injections: [],
                data: {},
                updatedAt: 0,
            };
        }
        const injections = [];
        if (Array.isArray(raw.injections)) {
            for (const item of raw.injections) {
                if (!item || typeof item !== 'object')
                    continue;
                try {
                    injections.push(normalizePromptInjection(item, Number(item.updatedAt) || Date.now()));
                }
                catch {
                    // Skip malformed legacy entries safely
                }
            }
        }
        const data = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
            ? raw.data
            : {};
        return {
            version: 1,
            sessionId,
            injections: sortPromptInjections(injections),
            data,
            updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
        };
    }
    writeSessionState(sessionId, state) {
        const next = {
            version: 1,
            sessionId,
            injections: sortPromptInjections(state.injections).slice(0, MAX_PROMPT_INJECTIONS_PER_SESSION),
            data: state.data,
            updatedAt: Date.now(),
        };
        writeJsonAtomic(this.sessionExtPath(sessionId), next);
        return next;
    }
    // ── Per-Session Dynamic Prompt Injections ────────────────────────────────
    listPromptInjections(sessionId) {
        if (!sessionId)
            return [];
        const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId));
        const filePath = path.join(dir, 'ext-state.json');
        if (!fs.existsSync(filePath))
            return [];
        return this.readSessionState(sessionId).injections;
    }
    upsertPromptInjection(sessionId, input) {
        const state = this.readSessionState(sessionId);
        const key = String(input.key || '').trim();
        if (!isValidExtKey(key)) {
            throw new Error(`非法的扩展提示词 key：${key || '(空)'}`);
        }
        // Empty text clears the injection (matching SillyTavern `setExtensionPrompt(key, '')` semantics)
        if (!String(input.text ?? '').trim()) {
            state.injections = state.injections.filter((e) => e.key !== key);
            return this.writeSessionState(sessionId, state).injections;
        }
        const entry = normalizePromptInjection(input);
        const idx = state.injections.findIndex((e) => e.key === entry.key);
        if (idx >= 0) {
            state.injections[idx] = entry;
        }
        else {
            if (state.injections.length >= MAX_PROMPT_INJECTIONS_PER_SESSION) {
                throw new Error(`单个会话最多支持 ${MAX_PROMPT_INJECTIONS_PER_SESSION} 条扩展提示词注入`);
            }
            state.injections.push(entry);
        }
        return this.writeSessionState(sessionId, state).injections;
    }
    deletePromptInjection(sessionId, key) {
        const cleaned = String(key || '').trim();
        if (!isValidExtKey(cleaned)) {
            throw new Error(`非法的扩展提示词 key：${cleaned || '(空)'}`);
        }
        const state = this.readSessionState(sessionId);
        const next = state.injections.filter((e) => e.key !== cleaned);
        if (next.length === state.injections.length)
            return state.injections;
        state.injections = next;
        return this.writeSessionState(sessionId, state).injections;
    }
    clearPromptInjections(sessionId, namespace) {
        const state = this.readSessionState(sessionId);
        if (namespace) {
            const ns = assertNamespace(namespace);
            state.injections = state.injections.filter((e) => e.namespace !== ns);
        }
        else {
            state.injections = [];
        }
        return this.writeSessionState(sessionId, state).injections;
    }
    decaySessionPromptInjections(sessionId) {
        const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId));
        const filePath = path.join(dir, 'ext-state.json');
        if (!fs.existsSync(filePath))
            return { removedKeys: [], remaining: [] };
        const state = this.readSessionState(sessionId);
        if (state.injections.length === 0)
            return { removedKeys: [], remaining: [] };
        const res = decayPromptInjections(state.injections);
        if (!res.changed)
            return { removedKeys: [], remaining: state.injections };
        state.injections = res.entries;
        const saved = this.writeSessionState(sessionId, state);
        return { removedKeys: res.removedKeys, remaining: saved.injections };
    }
    // ── Per-Session Extension KV Data ────────────────────────────────────────
    getSessionData(sessionId, namespace) {
        const ns = assertNamespace(namespace);
        const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId));
        const filePath = path.join(dir, 'ext-state.json');
        if (!fs.existsSync(filePath))
            return null;
        const state = this.readSessionState(sessionId);
        return Object.prototype.hasOwnProperty.call(state.data, ns) ? state.data[ns] : null;
    }
    setSessionData(sessionId, namespace, value) {
        const ns = assertNamespace(namespace);
        assertDataSize(value);
        const state = this.readSessionState(sessionId);
        if (value === undefined) {
            delete state.data[ns];
        }
        else {
            state.data[ns] = value;
        }
        this.writeSessionState(sessionId, state);
        return value ?? null;
    }
    deleteSessionData(sessionId, namespace) {
        const ns = assertNamespace(namespace);
        const dir = path.join(this.paths.sessionsDir, sanitizeId(sessionId));
        const filePath = path.join(dir, 'ext-state.json');
        if (!fs.existsSync(filePath))
            return;
        const state = this.readSessionState(sessionId);
        if (!Object.prototype.hasOwnProperty.call(state.data, ns))
            return;
        delete state.data[ns];
        this.writeSessionState(sessionId, state);
    }
    // ── Global Extension Settings ────────────────────────────────────────────
    listGlobalNamespaces() {
        if (!fs.existsSync(this.extSettingsDir))
            return [];
        try {
            return fs
                .readdirSync(this.extSettingsDir)
                .filter((f) => f.endsWith('.json'))
                .map((f) => f.slice(0, -5))
                .filter((ns) => isValidExtNamespace(ns))
                .sort();
        }
        catch {
            return [];
        }
    }
    getGlobalSettings(namespace) {
        const filePath = this.globalSettingsPath(namespace);
        return readJsonSafe(filePath, null);
    }
    setGlobalSettings(namespace, value) {
        const filePath = this.globalSettingsPath(namespace);
        assertDataSize(value);
        writeJsonAtomic(filePath, value ?? null);
        return value ?? null;
    }
    deleteGlobalSettings(namespace) {
        const filePath = this.globalSettingsPath(namespace);
        try {
            if (fs.existsSync(filePath))
                fs.unlinkSync(filePath);
        }
        catch {
            // ignore
        }
    }
    // ── Per-Session Structured Tables (Row-Level CRUD) ───────────────────────
    sessionTablesDir(sessionId) {
        return path.join(this.paths.sessionsDir, sanitizeId(sessionId), 'ext-tables');
    }
    tablePath(sessionId, tableId) {
        const tid = assertNamespace(tableId);
        const dir = this.sessionTablesDir(sessionId);
        ensureDir(dir);
        const target = path.resolve(dir, `${tid}.json`);
        const root = path.resolve(dir);
        if (!target.startsWith(root + path.sep)) {
            throw new Error('非法的扩展数据表路径');
        }
        return target;
    }
    listTables(sessionId) {
        const dir = this.sessionTablesDir(sessionId);
        if (!fs.existsSync(dir))
            return [];
        const out = [];
        try {
            for (const file of fs.readdirSync(dir)) {
                if (!file.endsWith('.json'))
                    continue;
                const tableId = file.slice(0, -5);
                if (!isValidExtNamespace(tableId))
                    continue;
                const rec = readJsonSafe(path.join(dir, file), null);
                if (!rec || typeof rec !== 'object')
                    continue;
                out.push({
                    tableId,
                    title: typeof rec.title === 'string' && rec.title.trim() ? rec.title : tableId,
                    ...(Array.isArray(rec.columns) ? { columns: rec.columns } : {}),
                    rowCount: Array.isArray(rec.rows) ? rec.rows.length : 0,
                    revision: typeof rec.revision === 'number' ? rec.revision : 0,
                    updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0,
                });
            }
        }
        catch {
            return [];
        }
        return out.sort((a, b) => a.tableId.localeCompare(b.tableId));
    }
    getTable(sessionId, tableId) {
        const tid = assertNamespace(tableId);
        const filePath = path.join(this.sessionTablesDir(sessionId), `${tid}.json`);
        const raw = fs.existsSync(filePath) ? readJsonSafe(filePath, null) : null;
        if (!raw || typeof raw !== 'object') {
            return {
                tableId: tid,
                title: tid,
                rows: [],
                revision: 0,
                updatedAt: 0,
            };
        }
        return {
            tableId: tid,
            title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : tid,
            ...(Array.isArray(raw.columns) ? { columns: raw.columns.map(String) } : {}),
            rows: Array.isArray(raw.rows) ? raw.rows : [],
            revision: typeof raw.revision === 'number' ? raw.revision : 0,
            updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
        };
    }
    writeTable(sessionId, record) {
        assertDataSize(record);
        const next = {
            ...record,
            revision: (record.revision || 0) + 1,
            updatedAt: Date.now(),
        };
        writeJsonAtomic(this.tablePath(sessionId, record.tableId), next);
        return next;
    }
    upsertTableMeta(sessionId, tableId, meta) {
        const table = this.getTable(sessionId, tableId);
        if (typeof meta.title === 'string' && meta.title.trim()) {
            table.title = meta.title.trim().slice(0, 120);
        }
        if (Array.isArray(meta.columns)) {
            table.columns = meta.columns.map((c) => String(c).trim()).filter(Boolean).slice(0, 64);
        }
        return this.writeTable(sessionId, table);
    }
    insertTableRow(sessionId, tableId, data, opts) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new Error('表格行数据必须是对象');
        }
        const table = this.getTable(sessionId, tableId);
        if (table.rows.length >= 2000) {
            throw new Error('单张扩展数据表最多存储 2000 行');
        }
        if (typeof opts?.title === 'string' && opts.title.trim()) {
            table.title = opts.title.trim().slice(0, 120);
        }
        if (Array.isArray(opts?.columns) && opts.columns.length > 0 && !table.columns) {
            table.columns = opts.columns.map((c) => String(c).trim()).filter(Boolean).slice(0, 64);
        }
        const now = Date.now();
        const customId = typeof opts?.rowId === 'string' ? opts.rowId.trim() : '';
        const rowId = customId && isValidExtNamespace(customId)
            ? customId
            : `row-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const existingIdx = table.rows.findIndex((r) => r.rowId === rowId);
        const row = {
            rowId,
            data: { ...data },
            createdAt: existingIdx >= 0 ? table.rows[existingIdx].createdAt : now,
            updatedAt: now,
        };
        if (existingIdx >= 0)
            table.rows[existingIdx] = row;
        else
            table.rows.push(row);
        const saved = this.writeTable(sessionId, table);
        return { table: saved, row };
    }
    updateTableRow(sessionId, tableId, rowId, patch, replace = false) {
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
            throw new Error('表格行更新数据必须是对象');
        }
        const rid = assertNamespace(rowId);
        const table = this.getTable(sessionId, tableId);
        const idx = table.rows.findIndex((r) => r.rowId === rid);
        if (idx < 0) {
            throw new Error(`未找到数据行：${rid}`);
        }
        const prev = table.rows[idx];
        const row = {
            rowId: prev.rowId,
            data: replace ? { ...patch } : { ...prev.data, ...patch },
            createdAt: prev.createdAt,
            updatedAt: Date.now(),
        };
        table.rows[idx] = row;
        const saved = this.writeTable(sessionId, table);
        return { table: saved, row };
    }
    deleteTableRow(sessionId, tableId, rowId) {
        const rid = assertNamespace(rowId);
        const table = this.getTable(sessionId, tableId);
        const next = table.rows.filter((r) => r.rowId !== rid);
        if (next.length === table.rows.length) {
            return { table, deleted: false };
        }
        table.rows = next;
        const saved = this.writeTable(sessionId, table);
        return { table: saved, deleted: true };
    }
    deleteTable(sessionId, tableId) {
        const filePath = this.tablePath(sessionId, tableId);
        try {
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
                return true;
            }
        }
        catch {
            // ignore
        }
        return false;
    }
}

/**
 * Layer 2 — System proxy detection & zero-dependency HTTP/HTTPS proxy-aware fetcher.
 *
 * Node's built-in `fetch()` ignores Windows Registry ("Internet Settings") and macOS
 * `scutil --proxy` system proxies when `HTTP_PROXY`/`HTTPS_PROXY` env vars are unset.
 * This module detects the active OS system proxy so remote character card URL imports
 * (e.g. Discord CDN) and `git clone` for third-party ST extensions work automatically
 * behind Clash / v2rayN / Mihomo / Shadowrocket system proxies.
 */
const execFileAsync$1 = promisify(execFile);
const PROXY_CACHE_TTL_MS = 10_000;
let cachedProxy = null;
class RemoteSizeLimitError extends Error {
    constructor(message) {
        super(message);
        this.name = 'RemoteSizeLimitError';
    }
}
class RemoteUrlBlockedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'RemoteUrlBlockedError';
    }
}
class ProxyConnectError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ProxyConnectError';
    }
}
function isBlockedPrivateHost(hostname) {
    const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!h)
        return true;
    if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal')) {
        return true;
    }
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (m) {
        const a = Number(m[1]);
        const b = Number(m[2]);
        if (a === 10 || a === 127 || a === 0)
            return true;
        if (a === 169 && b === 254)
            return true;
        if (a === 192 && b === 168)
            return true;
        if (a === 172 && b >= 16 && b <= 31)
            return true;
        if (a === 100 && b >= 64 && b <= 127)
            return true;
    }
    if (/^(?:fc|fd|fe80):/i.test(h))
        return true;
    return false;
}
/**
 * Parses Windows `Internet Settings\ProxyServer` values into an `http://host:port` URL.
 * Supports plain `127.0.0.1:7897`, full `http://127.0.0.1:7897`, and protocol-keyed
 * `http=127.0.0.1:7897;https=127.0.0.1:7897;socks=127.0.0.1:7898`.
 */
function parseWindowsProxyServer(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed)
        return null;
    let candidate = '';
    if (trimmed.includes('=')) {
        const map = new Map();
        for (const part of trimmed.split(';')) {
            const idx = part.indexOf('=');
            if (idx <= 0)
                continue;
            const key = part.slice(0, idx).trim().toLowerCase();
            const val = part.slice(idx + 1).trim();
            if (val)
                map.set(key, val);
        }
        candidate = map.get('https') || map.get('http') || '';
    }
    else {
        candidate = trimmed;
    }
    if (!candidate)
        return null;
    if (/^socks/i.test(candidate))
        return null;
    const normalized = /^https?:\/\//i.test(candidate) ? candidate : `http://${candidate}`;
    try {
        const u = new URL(normalized);
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname)
            return null;
        return u.toString().replace(/\/$/, '');
    }
    catch {
        return null;
    }
}
function readEnvProxyUrl() {
    const raw = process.env.HTTPS_PROXY ||
        process.env.https_proxy ||
        process.env.HTTP_PROXY ||
        process.env.http_proxy ||
        process.env.ALL_PROXY ||
        process.env.all_proxy ||
        '';
    const trimmed = raw.trim();
    if (!trimmed)
        return null;
    if (/^socks/i.test(trimmed))
        return null;
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    try {
        const u = new URL(normalized);
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname)
            return null;
        return u.toString().replace(/\/$/, '');
    }
    catch {
        return null;
    }
}
async function detectWindowsRegistryProxy() {
    try {
        const { stdout } = await execFileAsync$1('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { timeout: 2500, windowsHide: true });
        const enableMatch = /\bProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(stdout);
        if (!enableMatch || parseInt(enableMatch[1], 16) === 0)
            return null;
        const serverMatch = /\bProxyServer\s+REG_SZ\s+(.+)/i.exec(stdout);
        if (!serverMatch)
            return null;
        return parseWindowsProxyServer(serverMatch[1].trim());
    }
    catch {
        return null;
    }
}
async function detectMacOsProxy() {
    try {
        const { stdout } = await execFileAsync$1('scutil', ['--proxy'], { timeout: 2500 });
        const readField = (key) => {
            const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'm').exec(stdout);
            return m ? m[1].trim() : '';
        };
        if (readField('HTTPSEnable') === '1' && readField('HTTPSProxy') && readField('HTTPSPort')) {
            return `http://${readField('HTTPSProxy')}:${readField('HTTPSPort')}`;
        }
        if (readField('HTTPEnable') === '1' && readField('HTTPProxy') && readField('HTTPPort')) {
            return `http://${readField('HTTPProxy')}:${readField('HTTPPort')}`;
        }
        return null;
    }
    catch {
        return null;
    }
}
async function detectSystemProxyUrl(bypassCache = false) {
    const envProxy = readEnvProxyUrl();
    if (envProxy)
        return envProxy;
    const now = Date.now();
    if (!bypassCache && cachedProxy && now - cachedProxy.checkedAt < PROXY_CACHE_TTL_MS) {
        return cachedProxy.url;
    }
    let detected = null;
    if (process.platform === 'win32') {
        detected = await detectWindowsRegistryProxy();
    }
    else if (process.platform === 'darwin') {
        detected = await detectMacOsProxy();
    }
    cachedProxy = { checkedAt: now, url: detected };
    return detected;
}
async function buildChildProcessProxyEnv() {
    if (process.env.HTTPS_PROXY ||
        process.env.https_proxy ||
        process.env.HTTP_PROXY ||
        process.env.http_proxy ||
        process.env.ALL_PROXY ||
        process.env.all_proxy) {
        return process.env;
    }
    const proxy = await detectSystemProxyUrl();
    if (!proxy)
        return process.env;
    return {
        ...process.env,
        HTTP_PROXY: proxy,
        HTTPS_PROXY: proxy,
        http_proxy: proxy,
        https_proxy: proxy,
    };
}
function buildProxyAuthHeader(proxyUrl) {
    if (!proxyUrl.username && !proxyUrl.password)
        return undefined;
    const cred = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
    return `Basic ${Buffer.from(cred, 'utf8').toString('base64')}`;
}
async function fetchSingleHopViaHttpProxy(target, proxy, opts) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let activeSocket = null;
        let activeReq = null;
        const finishErr = (err) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            try {
                activeReq?.destroy();
            }
            catch {
                // ignore
            }
            try {
                activeSocket?.destroy();
            }
            catch {
                // ignore
            }
            reject(err);
        };
        const finishOk = (res, chunks) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve({
                status: res.statusCode || 0,
                statusText: res.statusMessage || '',
                headers: res.headers,
                buffer: Buffer.concat(chunks),
            });
        };
        const timer = setTimeout(() => {
            finishErr(new Error(`请求超时（${Math.round(opts.timeoutMs / 1000)}s）`));
        }, opts.timeoutMs);
        const readResponse = (res) => {
            const lenHeader = Number(res.headers['content-length'] || 0);
            if (lenHeader > opts.maxBytes) {
                res.destroy();
                finishErr(new RemoteSizeLimitError('远程文件超过大小上限'));
                return;
            }
            const chunks = [];
            let total = 0;
            res.on('data', (chunk) => {
                const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                total += b.length;
                if (total > opts.maxBytes) {
                    res.destroy();
                    finishErr(new RemoteSizeLimitError('远程文件超过大小上限'));
                    return;
                }
                chunks.push(b);
            });
            res.on('end', () => finishOk(res, chunks));
            res.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))));
        };
        const proxyAuth = buildProxyAuthHeader(proxy);
        const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
        if (target.protocol === 'http:') {
            const req = http.request({
                hostname: proxy.hostname,
                port: proxyPort,
                method: 'GET',
                path: target.toString(),
                headers: {
                    Host: target.host,
                    'User-Agent': opts.userAgent,
                    Accept: opts.accept,
                    Connection: 'close',
                    ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
                },
                agent: false,
            }, readResponse);
            activeReq = req;
            req.on('error', (err) => finishErr(new ProxyConnectError(err.message)));
            req.end();
            return;
        }
        // HTTPS target over HTTP CONNECT tunnel
        const targetPort = Number(target.port) || 443;
        const authority = `${target.hostname}:${targetPort}`;
        const connectReq = http.request({
            hostname: proxy.hostname,
            port: proxyPort,
            method: 'CONNECT',
            path: authority,
            headers: {
                Host: authority,
                ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
            },
            agent: false,
        });
        activeReq = connectReq;
        connectReq.on('connect', (proxyRes, socket) => {
            activeSocket = socket;
            if (proxyRes.statusCode !== 200) {
                finishErr(new ProxyConnectError(`代理隧道握手失败（HTTP ${proxyRes.statusCode || 0}）`));
                return;
            }
            socket.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))));
            const tlsSocket = tls.connect({
                socket,
                servername: target.hostname,
            });
            activeSocket = tlsSocket;
            tlsSocket.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))));
            const innerReq = http.request({
                hostname: target.hostname,
                port: targetPort,
                method: 'GET',
                path: `${target.pathname}${target.search}`,
                headers: {
                    Host: target.host,
                    'User-Agent': opts.userAgent,
                    Accept: opts.accept,
                    Connection: 'close',
                },
                createConnection: () => tlsSocket,
            }, readResponse);
            activeReq = innerReq;
            innerReq.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))));
            innerReq.end();
        });
        connectReq.on('error', (err) => finishErr(new ProxyConnectError(err.message)));
        connectReq.end();
    });
}
async function fetchSingleHopDirect(target, opts) {
    const res = await fetch(target.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(opts.timeoutMs),
        headers: {
            'User-Agent': opts.userAgent,
            Accept: opts.accept,
        },
    });
    const location = res.headers.get('location');
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status >= 300 && res.status < 400 && location) {
        try {
            await res.body?.cancel();
        }
        catch {
            // ignore
        }
        return {
            status: res.status,
            statusText: res.statusText,
            contentType,
            location,
            buffer: Buffer.alloc(0),
        };
    }
    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > opts.maxBytes) {
        try {
            await res.body?.cancel();
        }
        catch {
            // ignore
        }
        throw new RemoteSizeLimitError('远程文件超过大小上限');
    }
    const chunks = [];
    let total = 0;
    if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                if (value) {
                    total += value.byteLength;
                    if (total > opts.maxBytes) {
                        throw new RemoteSizeLimitError('远程文件超过大小上限');
                    }
                    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
                }
            }
        }
        finally {
            try {
                reader.releaseLock();
            }
            catch {
                // ignore
            }
        }
    }
    else {
        const ab = await res.arrayBuffer();
        if (ab.byteLength > opts.maxBytes) {
            throw new RemoteSizeLimitError('远程文件超过大小上限');
        }
        chunks.push(Buffer.from(ab));
    }
    return {
        status: res.status,
        statusText: res.statusText,
        contentType,
        location: null,
        buffer: Buffer.concat(chunks),
    };
}
/**
 * Downloads a remote HTTP/HTTPS URL into a Buffer, automatically honoring Windows/macOS
 * system proxies (and `HTTP_PROXY`/`HTTPS_PROXY` env vars), following redirects safely
 * while blocking private/loopback SSRF targets on every hop.
 */
async function fetchBufferWithSystemProxy(rawUrl, options) {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const maxRedirects = options.maxRedirects ?? 5;
    const userAgent = options.userAgent ?? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) dsh-tavern';
    const accept = options.accept ?? '*/*';
    const resolvedProxyStr = options.proxyUrl !== undefined ? options.proxyUrl : await detectSystemProxyUrl();
    let activeProxy = null;
    if (resolvedProxyStr) {
        try {
            activeProxy = new URL(resolvedProxyStr);
        }
        catch {
            activeProxy = null;
        }
    }
    let currentUrl = new URL(rawUrl);
    for (let hop = 0; hop <= maxRedirects; hop++) {
        if (currentUrl.protocol !== 'https:' && currentUrl.protocol !== 'http:') {
            throw new RemoteUrlBlockedError('仅支持 http:// 或 https:// 链接');
        }
        if (isBlockedPrivateHost(currentUrl.hostname)) {
            throw new RemoteUrlBlockedError('不允许从本机或内网地址导入资源');
        }
        let status = 0;
        let statusText = '';
        let contentType = '';
        let location = null;
        let buffer = Buffer.alloc(0);
        let usedProxy = null;
        if (activeProxy) {
            try {
                const viaProxy = await fetchSingleHopViaHttpProxy(currentUrl, activeProxy, {
                    maxBytes: options.maxBytes,
                    timeoutMs,
                    userAgent,
                    accept,
                });
                status = viaProxy.status;
                statusText = viaProxy.statusText;
                contentType = String(viaProxy.headers['content-type'] || '').toLowerCase();
                location = typeof viaProxy.headers.location === 'string' ? viaProxy.headers.location : null;
                buffer = viaProxy.buffer;
                usedProxy = activeProxy.toString().replace(/\/$/, '');
            }
            catch (err) {
                if (err instanceof ProxyConnectError) {
                    // Proxy unreachable (e.g. proxy software closed while OS flag remained); fall back to direct fetch
                    activeProxy = null;
                    const direct = await fetchSingleHopDirect(currentUrl, {
                        maxBytes: options.maxBytes,
                        timeoutMs,
                        userAgent,
                        accept,
                    });
                    status = direct.status;
                    statusText = direct.statusText;
                    contentType = direct.contentType;
                    location = direct.location;
                    buffer = direct.buffer;
                    usedProxy = null;
                }
                else {
                    throw err;
                }
            }
        }
        else {
            const direct = await fetchSingleHopDirect(currentUrl, {
                maxBytes: options.maxBytes,
                timeoutMs,
                userAgent,
                accept,
            });
            status = direct.status;
            statusText = direct.statusText;
            contentType = direct.contentType;
            location = direct.location;
            buffer = direct.buffer;
            usedProxy = null;
        }
        if (status >= 300 && status < 400 && location) {
            if (hop === maxRedirects) {
                throw new Error('远程链接重定向次数过多');
            }
            currentUrl = new URL(location, currentUrl);
            continue;
        }
        return {
            status,
            statusText,
            contentType,
            finalUrl: currentUrl.toString(),
            buffer,
            usedProxy,
        };
    }
    throw new Error('远程链接重定向次数过多');
}

/**
 * Layer 2 — Persistent Store for User-Imported JS-Slash-Runner Scripts &
 * User-Installed SillyTavern Third-Party Extensions.
 *
 * Security & Clean-Room guarantees:
 *  - `dsh-tavern` NEVER bundles or redistributes third-party extension code;
 *    everything managed here is explicitly imported/installed by the end user.
 *  - Git installs strictly validate HTTPS URLs and use `execFile('git', ...)`
 *    (no shell invocation, no option injection).
 *  - ZIP installs use pure Node `zlib` with strict Zip-Slip path containment
 *    and uncompressed size/file-count caps.
 *  - Uninstalling a `local`-linked extension removes only the registry entry,
 *    NEVER deleting the user's external directory on disk.
 *  - Never touches DSH session logs.
 */
const execFileAsync = promisify(execFile);
const MAX_USER_SCRIPTS = 200;
const MAX_SCRIPT_CONTENT_BYTES = 8 * 1024 * 1024; // 8 MB per script JSON
const MAX_ZIP_FILES = 2500;
const MAX_ZIP_UNCOMPRESSED_BYTES = 80 * 1024 * 1024; // 80 MB
function isPathInside(child, parent) {
    const c = path.resolve(child);
    const p = path.resolve(parent);
    const normC = process.platform === 'win32' ? c.toLowerCase() : c;
    const normP = process.platform === 'win32' ? p.toLowerCase() : p;
    return normC === normP || normC.startsWith(normP + path.sep);
}
function readManifestFromDir(dirPath) {
    const manifestPath = path.join(dirPath, 'manifest.json');
    const raw = readJsonSafe(manifestPath, {});
    const manifest = {
        display_name: typeof raw.display_name === 'string' ? raw.display_name.trim() : undefined,
        loading_order: typeof raw.loading_order === 'number' ? raw.loading_order : undefined,
        requires: Array.isArray(raw.requires) ? raw.requires.map(String) : undefined,
        optional: Array.isArray(raw.optional) ? raw.optional.map(String) : undefined,
        js: typeof raw.js === 'string' ? raw.js.trim() : undefined,
        css: typeof raw.css === 'string' ? raw.css.trim() : undefined,
        author: typeof raw.author === 'string' ? raw.author.trim() : undefined,
        version: typeof raw.version === 'string' ? raw.version.trim() : undefined,
        homePage: typeof raw.homePage === 'string' ? raw.homePage.trim() : undefined,
        auto_update: typeof raw.auto_update === 'boolean' ? raw.auto_update : undefined,
    };
    const candidateJs = [manifest.js, 'index.js', 'dist/index.js'].filter((x) => typeof x === 'string' && x.length > 0);
    let jsEntry;
    for (const rel of candidateJs) {
        const cleanRel = rel.replace(/^\/+/, '').replace(/\\/g, '/');
        const resolved = path.resolve(dirPath, cleanRel);
        if (isPathInside(resolved, dirPath) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            jsEntry = cleanRel;
            break;
        }
    }
    const candidateCss = [manifest.css, 'style.css', 'dist/style.css'].filter((x) => typeof x === 'string' && x.length > 0);
    let cssEntry;
    for (const rel of candidateCss) {
        const cleanRel = rel.replace(/^\/+/, '').replace(/\\/g, '/');
        const resolved = path.resolve(dirPath, cleanRel);
        if (isPathInside(resolved, dirPath) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            cssEntry = cleanRel;
            break;
        }
    }
    return {
        manifest,
        hasJs: Boolean(jsEntry),
        hasCss: Boolean(cssEntry),
        jsEntry,
        cssEntry,
    };
}
/**
 * Pure Node ZIP parser (Store + Deflate) with Zip-Slip and bomb protection.
 */
function extractZipSafe(zipBuffer, destDir) {
    // Locate End of Central Directory (EOCD) signature 0x06054b50 scanning backward
    const minOffset = Math.max(0, zipBuffer.length - 65557);
    let eocdOffset = -1;
    for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
        if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) {
        throw new Error('无效的 ZIP 压缩包（未找到中央目录）');
    }
    const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
    const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
    if (totalEntries === 0) {
        throw new Error('ZIP 压缩包为空');
    }
    if (totalEntries > MAX_ZIP_FILES) {
        throw new Error(`ZIP 文件数量超限（最多 ${MAX_ZIP_FILES} 个）`);
    }
    const entries = [];
    let ptr = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
        if (ptr + 46 > zipBuffer.length || zipBuffer.readUInt32LE(ptr) !== 0x02014b50) {
            throw new Error('ZIP 中央目录结构损坏');
        }
        const method = zipBuffer.readUInt16LE(ptr + 10);
        const compSize = zipBuffer.readUInt32LE(ptr + 20);
        const uncompSize = zipBuffer.readUInt32LE(ptr + 24);
        const nameLen = zipBuffer.readUInt16LE(ptr + 28);
        const extraLen = zipBuffer.readUInt16LE(ptr + 30);
        const commentLen = zipBuffer.readUInt16LE(ptr + 32);
        const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42);
        const rawName = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
        ptr += 46 + nameLen + extraLen + commentLen;
        const normalizedName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!normalizedName || normalizedName.startsWith('__MACOSX/'))
            continue;
        entries.push({
            name: normalizedName,
            method,
            compSize,
            uncompSize,
            localHeaderOffset,
            isDir: normalizedName.endsWith('/'),
        });
    }
    // Detect GitHub-style single top-level wrapper folder (e.g. `LittleWhiteBox-main/manifest.json`)
    const topSegments = new Set();
    for (const e of entries) {
        const first = e.name.split('/')[0];
        if (first)
            topSegments.add(first);
    }
    let stripPrefix = '';
    if (topSegments.size === 1) {
        const onlyTop = Array.from(topSegments)[0];
        const hasNested = entries.some((e) => e.name.startsWith(`${onlyTop}/`) && e.name.length > onlyTop.length + 1);
        if (hasNested) {
            stripPrefix = `${onlyTop}/`;
        }
    }
    ensureDir(destDir);
    let totalWrittenBytes = 0;
    for (const entry of entries) {
        const rel = stripPrefix && entry.name.startsWith(stripPrefix)
            ? entry.name.slice(stripPrefix.length)
            : entry.name;
        if (!rel || entry.isDir)
            continue;
        if (rel.includes('\0') || rel.split('/').some((seg) => seg === '..')) {
            throw new Error(`ZIP 包含非法路径：${rel}`);
        }
        const targetPath = path.resolve(destDir, rel);
        if (!isPathInside(targetPath, destDir)) {
            throw new Error(`ZIP 路径越界：${rel}`);
        }
        const lh = entry.localHeaderOffset;
        if (lh + 30 > zipBuffer.length || zipBuffer.readUInt32LE(lh) !== 0x04034b50) {
            throw new Error(`ZIP 条目头损坏：${rel}`);
        }
        const lhNameLen = zipBuffer.readUInt16LE(lh + 26);
        const lhExtraLen = zipBuffer.readUInt16LE(lh + 28);
        const dataStart = lh + 30 + lhNameLen + lhExtraLen;
        const dataEnd = dataStart + entry.compSize;
        if (dataEnd > zipBuffer.length) {
            throw new Error(`ZIP 数据截断：${rel}`);
        }
        const compressed = zipBuffer.subarray(dataStart, dataEnd);
        let content;
        if (entry.method === 0) {
            content = compressed;
        }
        else if (entry.method === 8) {
            content = zlib__default.inflateRawSync(compressed);
        }
        else {
            throw new Error(`不支持的 ZIP 压缩算法 (${entry.method})：${rel}`);
        }
        totalWrittenBytes += content.length;
        if (totalWrittenBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
            throw new Error('ZIP 解压后总大小超出 80MB 上限');
        }
        ensureDir(path.dirname(targetPath));
        fs.writeFileSync(targetPath, content);
    }
}
class StCompatStore {
    paths;
    scriptsDir;
    scriptsIndexPath;
    extensionsDir;
    registryPath;
    constructor(paths) {
        this.paths = paths;
        this.scriptsDir = path.join(paths.rootDir, 'user-scripts');
        this.scriptsIndexPath = path.join(this.scriptsDir, 'index.json');
        this.extensionsDir = path.join(paths.rootDir, 'st-extensions');
        this.registryPath = path.join(this.extensionsDir, 'registry.json');
    }
    // ── User-Imported JS-Slash-Runner Scripts ──────────────────────────────────
    loadScriptsIndex() {
        const raw = readJsonSafe(this.scriptsIndexPath, { version: 1, scripts: [] });
        return Array.isArray(raw.scripts) ? raw.scripts : [];
    }
    saveScriptsIndex(scripts) {
        ensureDir(this.scriptsDir);
        writeJsonAtomic(this.scriptsIndexPath, { version: 1, scripts });
    }
    listUserScripts() {
        return this.loadScriptsIndex();
    }
    getUserScript(id) {
        return this.loadScriptsIndex().find((s) => s.id === id) ?? null;
    }
    importUserScripts(rawPayload) {
        const parsed = parseTavernHelperScriptJson(rawPayload);
        if (parsed.length === 0) {
            throw new Error('未在 JSON 中识别到有效的酒馆助手脚本（需包含非空 content 字段）');
        }
        const current = this.loadScriptsIndex();
        const now = Date.now();
        const imported = [];
        for (const item of parsed) {
            if (Buffer.byteLength(item.content, 'utf8') > MAX_SCRIPT_CONTENT_BYTES) {
                throw new Error(`脚本「${item.name}」体积超过 8MB 上限`);
            }
            const idBase = item.id ? sanitizeId(item.id) : '';
            const id = idBase ||
                `script_${crypto.createHash('sha1').update(`${item.name}:${now}:${Math.random()}`).digest('hex').slice(0, 12)}`;
            const existingIdx = current.findIndex((s) => s.id === id);
            const record = {
                id,
                name: item.name,
                enabled: item.enabled !== false,
                content: item.content,
                info: item.info,
                button: item.button,
                data: item.data,
                source: 'imported',
                createdAt: existingIdx >= 0 ? current[existingIdx].createdAt : now,
                updatedAt: now,
            };
            if (existingIdx >= 0) {
                current[existingIdx] = record;
            }
            else {
                if (current.length >= MAX_USER_SCRIPTS) {
                    throw new Error(`最多允许导入 ${MAX_USER_SCRIPTS} 个用户脚本`);
                }
                current.push(record);
            }
            imported.push(record);
        }
        this.saveScriptsIndex(current);
        return imported;
    }
    updateUserScript(id, patch) {
        const current = this.loadScriptsIndex();
        const idx = current.findIndex((s) => s.id === id);
        if (idx < 0)
            throw new Error(`未找到脚本：${id}`);
        const prev = current[idx];
        const next = {
            ...prev,
            enabled: typeof patch.enabled === 'boolean' ? patch.enabled : prev.enabled,
            name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : prev.name,
            data: patch.data && typeof patch.data === 'object' ? patch.data : prev.data,
            updatedAt: Date.now(),
        };
        current[idx] = next;
        this.saveScriptsIndex(current);
        return next;
    }
    deleteUserScript(id) {
        const current = this.loadScriptsIndex();
        const filtered = current.filter((s) => s.id !== id);
        if (filtered.length === current.length)
            return false;
        this.saveScriptsIndex(filtered);
        return true;
    }
    // ── User-Installed SillyTavern Third-Party Extensions ──────────────────────
    loadExtensionsRegistry() {
        const raw = readJsonSafe(this.registryPath, {
            version: 1,
            extensions: [],
        });
        return Array.isArray(raw.extensions) ? raw.extensions : [];
    }
    saveExtensionsRegistry(extensions) {
        ensureDir(this.extensionsDir);
        writeJsonAtomic(this.registryPath, { version: 1, extensions });
    }
    toPublicView(rec) {
        const encId = encodeURIComponent(rec.id);
        return {
            id: rec.id,
            displayName: rec.displayName,
            sourceType: rec.sourceType,
            sourceRef: rec.sourceRef,
            enabled: rec.enabled,
            author: rec.manifest.author,
            version: rec.manifest.version,
            homePage: rec.manifest.homePage,
            loadingOrder: typeof rec.manifest.loading_order === 'number' ? rec.manifest.loading_order : 100,
            hasJs: rec.hasJs,
            hasCss: rec.hasCss,
            jsUrl: rec.jsEntry ? `/api/tavern/ext/st-extensions/${encId}/files/${rec.jsEntry}` : undefined,
            cssUrl: rec.cssEntry ? `/api/tavern/ext/st-extensions/${encId}/files/${rec.cssEntry}` : undefined,
            installedAt: rec.installedAt,
            updatedAt: rec.updatedAt,
        };
    }
    listStExtensions() {
        return this.loadExtensionsRegistry()
            .map((rec) => this.toPublicView(rec))
            .sort((a, b) => a.loadingOrder - b.loadingOrder || a.displayName.localeCompare(b.displayName));
    }
    getStExtensionRecord(id) {
        return this.loadExtensionsRegistry().find((e) => e.id === id) ?? null;
    }
    upsertRegistryEntry(rec) {
        const list = this.loadExtensionsRegistry();
        const idx = list.findIndex((e) => e.id === rec.id);
        if (idx >= 0)
            list[idx] = rec;
        else
            list.push(rec);
        this.saveExtensionsRegistry(list);
        return this.toPublicView(rec);
    }
    async installStExtensionFromGit(rawUrl, branch) {
        const validated = validateGitRepoUrl(rawUrl);
        if (!validated.ok)
            throw new Error(validated.error);
        const id = sanitizeId(validated.suggestedId);
        if (!id)
            throw new Error('无法生成合法的扩展 ID');
        const cleanBranch = typeof branch === 'string' ? branch.trim() : '';
        if (cleanBranch && (!/^[A-Za-z0-9._/-]+$/.test(cleanBranch) || cleanBranch.startsWith('-'))) {
            throw new Error('分支名不合法');
        }
        ensureDir(this.extensionsDir);
        const targetDir = path.join(this.extensionsDir, id);
        if (!isPathInside(targetDir, this.extensionsDir)) {
            throw new Error('目标安装目录越界');
        }
        if (fs.existsSync(targetDir)) {
            fs.rmSync(targetDir, { recursive: true, force: true });
        }
        const args = ['clone', '--depth', '1'];
        if (cleanBranch)
            args.push('--branch', cleanBranch);
        args.push('--', validated.url, targetDir);
        try {
            const env = await buildChildProcessProxyEnv();
            await execFileAsync('git', args, { timeout: 90_000, windowsHide: true, env });
        }
        catch (err) {
            if (fs.existsSync(targetDir)) {
                try {
                    fs.rmSync(targetDir, { recursive: true, force: true });
                }
                catch {
                    // ignore cleanup failure
                }
            }
            const msg = err instanceof Error ? err.message : String(err);
            throw new Error(`git clone 失败（请确认本机已安装 git 且网络可访问该仓库）：${msg}`);
        }
        const parsed = readManifestFromDir(targetDir);
        if (!parsed.hasJs && !parsed.hasCss) {
            fs.rmSync(targetDir, { recursive: true, force: true });
            throw new Error('该仓库根目录未找到 manifest.json 指向的 JS/CSS 或 index.js（部分仓库需先构建或选择 dist 分支）');
        }
        const now = Date.now();
        const rec = {
            id,
            displayName: parsed.manifest.display_name || id,
            sourceType: 'git',
            sourceRef: validated.url,
            rootPath: targetDir,
            enabled: true,
            manifest: parsed.manifest,
            hasJs: parsed.hasJs,
            hasCss: parsed.hasCss,
            jsEntry: parsed.jsEntry,
            cssEntry: parsed.cssEntry,
            installedAt: now,
            updatedAt: now,
        };
        return this.upsertRegistryEntry(rec);
    }
    async updateStExtensionGit(id) {
        const rec = this.getStExtensionRecord(id);
        if (!rec)
            throw new Error(`未找到已安装扩展：${id}`);
        if (rec.sourceType !== 'git') {
            throw new Error('仅支持对 Git 安装的扩展执行在线更新');
        }
        if (!isPathInside(rec.rootPath, this.extensionsDir)) {
            throw new Error('扩展目录不在托管路径下，已拒绝更新');
        }
        try {
            const env = await buildChildProcessProxyEnv();
            await execFileAsync('git', ['-C', rec.rootPath, 'pull', '--ff-only'], {
                timeout: 60_000,
                windowsHide: true,
                env,
            });
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new Error(`git pull 更新失败：${msg}`);
        }
        const parsed = readManifestFromDir(rec.rootPath);
        const next = {
            ...rec,
            displayName: parsed.manifest.display_name || rec.displayName,
            manifest: parsed.manifest,
            hasJs: parsed.hasJs,
            hasCss: parsed.hasCss,
            jsEntry: parsed.jsEntry,
            cssEntry: parsed.cssEntry,
            updatedAt: Date.now(),
        };
        return this.upsertRegistryEntry(next);
    }
    installStExtensionFromZip(zipBuffer, filename) {
        const base = path
            .basename(filename || 'st-extension.zip', path.extname(filename || '.zip'))
            .replace(/-(?:main|master|dist|release)$/i, '');
        const id = sanitizeId(base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')) || `ext_${Date.now()}`;
        ensureDir(this.extensionsDir);
        const targetDir = path.join(this.extensionsDir, id);
        if (!isPathInside(targetDir, this.extensionsDir)) {
            throw new Error('目标安装目录越界');
        }
        if (fs.existsSync(targetDir)) {
            fs.rmSync(targetDir, { recursive: true, force: true });
        }
        try {
            extractZipSafe(zipBuffer, targetDir);
        }
        catch (err) {
            if (fs.existsSync(targetDir)) {
                try {
                    fs.rmSync(targetDir, { recursive: true, force: true });
                }
                catch {
                    // ignore
                }
            }
            throw err;
        }
        const parsed = readManifestFromDir(targetDir);
        if (!parsed.hasJs && !parsed.hasCss) {
            fs.rmSync(targetDir, { recursive: true, force: true });
            throw new Error('ZIP 包内未找到有效的 manifest.json / index.js / style.css');
        }
        const now = Date.now();
        const rec = {
            id,
            displayName: parsed.manifest.display_name || id,
            sourceType: 'zip',
            sourceRef: filename || `${id}.zip`,
            rootPath: targetDir,
            enabled: true,
            manifest: parsed.manifest,
            hasJs: parsed.hasJs,
            hasCss: parsed.hasCss,
            jsEntry: parsed.jsEntry,
            cssEntry: parsed.cssEntry,
            installedAt: now,
            updatedAt: now,
        };
        return this.upsertRegistryEntry(rec);
    }
    installStExtensionFromLocalPath(rawLocalPath) {
        const expanded = expandTilde(String(rawLocalPath || '').trim());
        if (!expanded)
            throw new Error('请输入本地扩展目录路径');
        const absPath = path.resolve(expanded);
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
            throw new Error(`本地目录不存在：${absPath}`);
        }
        const parsed = readManifestFromDir(absPath);
        if (!parsed.hasJs && !parsed.hasCss) {
            throw new Error('该目录未找到 manifest.json 指向的 JS/CSS 或 index.js');
        }
        const dirBase = path.basename(absPath);
        const id = sanitizeId(dirBase.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')) || `local_${Date.now()}`;
        const now = Date.now();
        const rec = {
            id,
            displayName: parsed.manifest.display_name || dirBase,
            sourceType: 'local',
            sourceRef: absPath,
            rootPath: absPath,
            enabled: true,
            manifest: parsed.manifest,
            hasJs: parsed.hasJs,
            hasCss: parsed.hasCss,
            jsEntry: parsed.jsEntry,
            cssEntry: parsed.cssEntry,
            installedAt: now,
            updatedAt: now,
        };
        return this.upsertRegistryEntry(rec);
    }
    setStExtensionEnabled(id, enabled) {
        const list = this.loadExtensionsRegistry();
        const idx = list.findIndex((e) => e.id === id);
        if (idx < 0)
            throw new Error(`未找到已安装扩展：${id}`);
        const next = {
            ...list[idx],
            enabled: Boolean(enabled),
            updatedAt: Date.now(),
        };
        list[idx] = next;
        this.saveExtensionsRegistry(list);
        return this.toPublicView(next);
    }
    uninstallStExtension(id) {
        const list = this.loadExtensionsRegistry();
        const rec = list.find((e) => e.id === id);
        if (!rec)
            return false;
        const filtered = list.filter((e) => e.id !== id);
        this.saveExtensionsRegistry(filtered);
        // Only delete managed directories inside `<rootDir>/st-extensions/`; never delete external `local` folders.
        if (rec.sourceType !== 'local' && isPathInside(rec.rootPath, this.extensionsDir)) {
            try {
                if (fs.existsSync(rec.rootPath)) {
                    fs.rmSync(rec.rootPath, { recursive: true, force: true });
                }
            }
            catch {
                // ignore fs cleanup error
            }
        }
        return true;
    }
    /**
     * Safely resolve a static file inside an installed extension's root directory.
     */
    resolveExtensionFile(extId, rawRelPath) {
        const rec = this.getStExtensionRecord(extId);
        if (!rec)
            return null;
        const cleaned = String(rawRelPath || '')
            .replace(/\\/g, '/')
            .replace(/^\/+/, '');
        if (!cleaned || cleaned.includes('\0') || cleaned.split('/').some((seg) => seg === '..')) {
            return null;
        }
        const candidate = path.resolve(rec.rootPath, cleaned);
        if (!isPathInside(candidate, rec.rootPath))
            return null;
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile())
            return null;
        return candidate;
    }
}

/**
 * Layer 2 — Portable Library Bundle & Session Archive Sync (v3.4.0).
 *
 * Enables one-click backup and cross-device migration (PC <-> mobile `dsh-go` <-> new PC):
 *  - `exportLibraryBundle` / `importLibraryBundle`: full library export & conflict-aware merge
 *    (`skip` | `overwrite` | `rename`), dry-run preview, embedded-worldbook ID remapping,
 *    and strict API-key redaction (never exports or clobbers secrets).
 *  - `exportSessionArchive` / `importSessionArchive`: portable session snapshot (binding +
 *    variables + memory) with name-based fallback resolution when IDs differ across devices.
 */
function isPlainRecord(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function normKey(name) {
    return String(name || '').trim().toLowerCase();
}
function makeFreshId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
function emptyCounts() {
    return { added: 0, overwritten: 0, renamed: 0, skipped: 0 };
}
function uniqueImportedName(baseName, existingNames) {
    const clean = String(baseName || '未命名').trim() || '未命名';
    let candidate = `${clean} (导入)`;
    let n = 2;
    while (existingNames.has(normKey(candidate))) {
        candidate = `${clean} (导入 ${n++})`;
    }
    existingNames.add(normKey(candidate));
    return candidate;
}
/**
 * Export the full Tavern library as a portable v1 bundle.
 * Always strips `summaryLlm.apiKey` so credentials never leak into shared backup files.
 */
function exportLibraryBundle(libraryStore, appVersion) {
    const cfg = deepClone(libraryStore.getConfig());
    cfg.summaryLlm.apiKey = '';
    return {
        format: 'dsh-tavern-library-bundle',
        version: 1,
        exportedAt: Date.now(),
        appVersion,
        cards: libraryStore.listCards(),
        worldbooks: libraryStore.listWorldbooks(),
        presets: libraryStore.listPresets(),
        personas: libraryStore.listPersonas(),
        regexRules: libraryStore.listRegexRules(),
        config: cfg,
    };
}
function parseRawBundle(raw) {
    if (!isPlainRecord(raw)) {
        throw new Error('导入包格式无效：根节点必须是 JSON 对象');
    }
    const hasAnyAssetArray = Array.isArray(raw.cards) ||
        Array.isArray(raw.worldbooks) ||
        Array.isArray(raw.presets) ||
        Array.isArray(raw.personas) ||
        Array.isArray(raw.regexRules);
    if (raw.format !== 'dsh-tavern-library-bundle' && !hasAnyAssetArray) {
        throw new Error('不是有效的 dsh-tavern 素材库备份包');
    }
    return {
        cards: Array.isArray(raw.cards) ? raw.cards.filter(isPlainRecord) : [],
        worldbooks: Array.isArray(raw.worldbooks)
            ? raw.worldbooks.filter(isPlainRecord)
            : [],
        presets: Array.isArray(raw.presets)
            ? raw.presets.filter(isPlainRecord)
            : [],
        personas: Array.isArray(raw.personas)
            ? raw.personas.filter(isPlainRecord)
            : [],
        regexRules: Array.isArray(raw.regexRules)
            ? raw.regexRules.filter(isPlainRecord)
            : [],
        config: isPlainRecord(raw.config) ? raw.config : undefined,
    };
}
/**
 * Import a portable library bundle (or legacy `exportBackup()` JSON) into `LibraryStore`.
 * Supports `dryRun` preview and `skip` / `overwrite` / `rename` conflict handling.
 */
function importLibraryBundle(libraryStore, rawBundle, opts = {}) {
    const parsed = parseRawBundle(rawBundle);
    const strategy = opts.strategy === 'overwrite' || opts.strategy === 'rename' ? opts.strategy : 'skip';
    const dryRun = opts.dryRun === true;
    const warnings = [];
    const counts = {
        cards: emptyCounts(),
        worldbooks: emptyCounts(),
        presets: emptyCounts(),
        personas: emptyCounts(),
        regexRules: emptyCounts(),
    };
    // 1. Worldbooks first so we can remap card.embeddedWorldbookId when renaming
    const existingWbs = libraryStore.listWorldbooks();
    const wbById = new Map(existingWbs.map((w) => [w.id, w]));
    const wbByName = new Map(existingWbs.map((w) => [normKey(w.name), w]));
    const wbNames = new Set(existingWbs.map((w) => normKey(w.name)));
    const wbIdRemap = new Map();
    for (const incoming of parsed.worldbooks) {
        if (typeof incoming.name !== 'string' || !Array.isArray(incoming.entries)) {
            warnings.push('跳过了一条结构不完整的世界书记录');
            continue;
        }
        const match = wbById.get(incoming.id) ?? wbByName.get(normKey(incoming.name));
        if (!match) {
            counts.worldbooks.added++;
            wbNames.add(normKey(incoming.name));
            if (!dryRun) {
                const saved = libraryStore.saveWorldbook(deepClone(incoming));
                wbIdRemap.set(incoming.id, saved.id);
            }
        }
        else if (strategy === 'skip') {
            counts.worldbooks.skipped++;
            wbIdRemap.set(incoming.id, match.id);
        }
        else if (strategy === 'overwrite') {
            counts.worldbooks.overwritten++;
            wbIdRemap.set(incoming.id, match.id);
            if (!dryRun) {
                libraryStore.saveWorldbook({ ...deepClone(incoming), id: match.id });
            }
        }
        else {
            counts.worldbooks.renamed++;
            const nextId = makeFreshId('wb');
            const nextName = uniqueImportedName(incoming.name, wbNames);
            wbIdRemap.set(incoming.id, nextId);
            if (!dryRun) {
                libraryStore.saveWorldbook({ ...deepClone(incoming), id: nextId, name: nextName });
            }
        }
    }
    // 2. Character Cards (with embeddedWorldbookId remapping)
    const existingCards = libraryStore.listCards();
    const cardById = new Map(existingCards.map((c) => [c.id, c]));
    const cardByName = new Map(existingCards.map((c) => [normKey(c.name), c]));
    const cardNames = new Set(existingCards.map((c) => normKey(c.name)));
    for (const incoming of parsed.cards) {
        if (typeof incoming.name !== 'string') {
            warnings.push('跳过了一条缺少名称的角色卡记录');
            continue;
        }
        const clone = deepClone(incoming);
        if (clone.embeddedWorldbookId && wbIdRemap.has(clone.embeddedWorldbookId)) {
            clone.embeddedWorldbookId = wbIdRemap.get(clone.embeddedWorldbookId);
        }
        const match = cardById.get(clone.id) ?? cardByName.get(normKey(clone.name));
        if (!match) {
            counts.cards.added++;
            cardNames.add(normKey(clone.name));
            if (!dryRun)
                libraryStore.saveCard(clone);
        }
        else if (strategy === 'skip') {
            counts.cards.skipped++;
        }
        else if (strategy === 'overwrite') {
            counts.cards.overwritten++;
            if (!dryRun)
                libraryStore.saveCard({ ...clone, id: match.id });
        }
        else {
            counts.cards.renamed++;
            const nextName = uniqueImportedName(clone.name, cardNames);
            if (!dryRun)
                libraryStore.saveCard({ ...clone, id: makeFreshId('card'), name: nextName });
        }
    }
    // 3. Writing Presets
    const existingPresets = libraryStore.listPresets();
    const presetById = new Map(existingPresets.map((p) => [p.id, p]));
    const presetByName = new Map(existingPresets.map((p) => [normKey(p.name), p]));
    const presetNames = new Set(existingPresets.map((p) => normKey(p.name)));
    for (const incoming of parsed.presets) {
        if (typeof incoming.name !== 'string' || !Array.isArray(incoming.modules)) {
            warnings.push('跳过了一条结构不完整的写作预设记录');
            continue;
        }
        const match = presetById.get(incoming.id) ?? presetByName.get(normKey(incoming.name));
        if (!match) {
            counts.presets.added++;
            presetNames.add(normKey(incoming.name));
            if (!dryRun)
                libraryStore.savePreset(deepClone(incoming));
        }
        else if (strategy === 'skip') {
            counts.presets.skipped++;
        }
        else if (strategy === 'overwrite') {
            counts.presets.overwritten++;
            if (!dryRun)
                libraryStore.savePreset({ ...deepClone(incoming), id: match.id });
        }
        else {
            counts.presets.renamed++;
            const nextName = uniqueImportedName(incoming.name, presetNames);
            if (!dryRun) {
                libraryStore.savePreset({ ...deepClone(incoming), id: makeFreshId('wp'), name: nextName });
            }
        }
    }
    // 4. Player Personas
    const existingPersonas = libraryStore.listPersonas();
    const personaById = new Map(existingPersonas.map((p) => [p.id, p]));
    const personaByName = new Map(existingPersonas.map((p) => [normKey(p.name), p]));
    const personaNames = new Set(existingPersonas.map((p) => normKey(p.name)));
    for (const incoming of parsed.personas) {
        if (typeof incoming.name !== 'string')
            continue;
        const match = personaById.get(incoming.id) ?? personaByName.get(normKey(incoming.name));
        if (!match) {
            counts.personas.added++;
            personaNames.add(normKey(incoming.name));
            if (!dryRun)
                libraryStore.savePersona(deepClone(incoming));
        }
        else if (strategy === 'skip') {
            counts.personas.skipped++;
        }
        else if (strategy === 'overwrite') {
            counts.personas.overwritten++;
            if (!dryRun)
                libraryStore.savePersona({ ...deepClone(incoming), id: match.id });
        }
        else {
            counts.personas.renamed++;
            const nextName = uniqueImportedName(incoming.name, personaNames);
            if (!dryRun) {
                libraryStore.savePersona({ ...deepClone(incoming), id: makeFreshId('persona'), name: nextName });
            }
        }
    }
    // 5. Global Regex Rules
    const existingRx = libraryStore.listRegexRules();
    const rxById = new Map(existingRx.map((r) => [r.id, r]));
    const rxBySig = new Map(existingRx.map((r) => [`${normKey(r.name)}::${r.findRegex}`, r]));
    const rxNames = new Set(existingRx.map((r) => normKey(r.name)));
    for (const incoming of parsed.regexRules) {
        if (typeof incoming.findRegex !== 'string')
            continue;
        const sig = `${normKey(incoming.name)}::${incoming.findRegex}`;
        const match = rxById.get(incoming.id) ?? rxBySig.get(sig);
        if (!match) {
            counts.regexRules.added++;
            rxNames.add(normKey(incoming.name));
            if (!dryRun)
                libraryStore.saveRegexRule(deepClone(incoming));
        }
        else if (strategy === 'skip') {
            counts.regexRules.skipped++;
        }
        else if (strategy === 'overwrite') {
            counts.regexRules.overwritten++;
            if (!dryRun)
                libraryStore.saveRegexRule({ ...deepClone(incoming), id: match.id });
        }
        else {
            counts.regexRules.renamed++;
            const nextName = uniqueImportedName(incoming.name, rxNames);
            if (!dryRun) {
                libraryStore.saveRegexRule({ ...deepClone(incoming), id: makeFreshId('rx'), name: nextName });
            }
        }
    }
    // 6. Optional non-secret global config merge
    let configUpdated = false;
    if (opts.includeConfig === true && parsed.config) {
        const safeConfig = deepClone(parsed.config);
        if (safeConfig.summaryLlm) {
            // Never overwrite local API key with blank or redacted value from a portable bundle
            const { apiKey: _drop, ...safeSummary } = safeConfig.summaryLlm;
            safeConfig.summaryLlm = safeSummary;
        }
        configUpdated = true;
        if (!dryRun) {
            libraryStore.updateConfig(safeConfig);
        }
    }
    return {
        dryRun,
        strategy,
        counts,
        configUpdated,
        warnings,
    };
}
/**
 * Export a single session's Tavern state (binding + variables + memory + asset name hints)
 * for portable transfer between devices (e.g. desktop DSH <-> mobile `dsh-go`).
 */
function exportSessionArchive(libraryStore, sessionStore, sessionId, appVersion) {
    const binding = sessionStore.getBinding(sessionId);
    const card = libraryStore.getCard(binding.cardId);
    const preset = libraryStore.getPreset(binding.writingPresetId);
    const persona = libraryStore.getPersona(binding.personaId);
    const wbNames = binding.worldbookIds
        .map((id) => libraryStore.getWorldbook(id)?.name)
        .filter((n) => Boolean(n));
    return {
        format: 'dsh-tavern-session-archive',
        version: 1,
        exportedAt: Date.now(),
        appVersion,
        sourceSessionId: sessionId,
        binding,
        variables: sessionStore.getVariables(sessionId, card?.initvarData ?? null),
        memory: sessionStore.getMemory(sessionId),
        referencedNames: {
            ...(card ? { card: card.name } : {}),
            ...(preset ? { preset: preset.name } : {}),
            ...(persona ? { persona: persona.name } : {}),
            worldbooks: wbNames,
        },
    };
}
/**
 * Restore a portable session archive into `targetSessionId`.
 * Matches referenced cards/presets/personas/worldbooks by ID first, falling back to name lookup
 * so archives survive cross-device ID differences.
 */
function importSessionArchive(libraryStore, sessionStore, targetSessionId, rawArchive, opts = {}) {
    if (!isPlainRecord(rawArchive) || rawArchive.format !== 'dsh-tavern-session-archive') {
        throw new Error('不是有效的酒馆会话存档文件（dsh-tavern-session-archive）');
    }
    const warnings = [];
    let bindingRestored = false;
    let variablesRestored = false;
    let memoryRestored = false;
    const refs = isPlainRecord(rawArchive.referencedNames) ? rawArchive.referencedNames : {};
    if (opts.includeBinding !== false && isPlainRecord(rawArchive.binding)) {
        const b = rawArchive.binding;
        const cards = libraryStore.listCards();
        const presets = libraryStore.listPresets();
        const personas = libraryStore.listPersonas();
        const books = libraryStore.listWorldbooks();
        const resolveCardId = () => {
            if (b.cardId && cards.some((c) => c.id === b.cardId))
                return b.cardId;
            if (typeof refs.card === 'string') {
                const byName = cards.find((c) => normKey(c.name) === normKey(refs.card));
                if (byName)
                    return byName.id;
                warnings.push(`未在本机找到角色卡「${refs.card}」，请先导入素材包`);
            }
            return null;
        };
        const resolvePresetId = () => {
            if (b.writingPresetId && presets.some((p) => p.id === b.writingPresetId))
                return b.writingPresetId;
            if (typeof refs.preset === 'string') {
                const byName = presets.find((p) => normKey(p.name) === normKey(refs.preset));
                if (byName)
                    return byName.id;
                warnings.push(`未在本机找到写作预设「${refs.preset}」`);
            }
            return null;
        };
        const resolvePersonaId = () => {
            if (b.personaId && personas.some((p) => p.id === b.personaId))
                return b.personaId;
            if (typeof refs.persona === 'string') {
                const byName = personas.find((p) => normKey(p.name) === normKey(refs.persona));
                if (byName)
                    return byName.id;
                warnings.push(`未在本机找到玩家人设「${refs.persona}」`);
            }
            return null;
        };
        const resolveWorldbookIds = () => {
            const out = [];
            const seen = new Set();
            const rawIds = Array.isArray(b.worldbookIds) ? b.worldbookIds : [];
            for (const id of rawIds) {
                if (books.some((w) => w.id === id) && !seen.has(id)) {
                    seen.add(id);
                    out.push(id);
                }
            }
            const refNames = Array.isArray(refs.worldbooks) ? refs.worldbooks : [];
            for (const name of refNames) {
                if (typeof name !== 'string')
                    continue;
                const byName = books.find((w) => normKey(w.name) === normKey(name));
                if (byName && !seen.has(byName.id)) {
                    seen.add(byName.id);
                    out.push(byName.id);
                }
                else if (!byName) {
                    warnings.push(`未在本机找到世界书「${name}」`);
                }
            }
            return out;
        };
        sessionStore.saveBinding(targetSessionId, {
            enabled: b.enabled === true,
            cardId: resolveCardId(),
            writingPresetId: resolvePresetId(),
            personaId: resolvePersonaId(),
            worldbookIds: resolveWorldbookIds(),
            worldbookSelectionExplicit: b.worldbookSelectionExplicit === true,
            disabledWritingModuleIds: Array.isArray(b.disabledWritingModuleIds)
                ? b.disabledWritingModuleIds
                : [],
            disabledWorldbookEntryIds: Array.isArray(b.disabledWorldbookEntryIds)
                ? b.disabledWorldbookEntryIds
                : [],
            worldbookMode: b.worldbookMode === 'keyword' || b.worldbookMode === 'full' ? b.worldbookMode : 'inherit',
            greetingIndex: typeof b.greetingIndex === 'number' ? b.greetingIndex : 0,
            authorNote: typeof b.authorNote === 'string' ? b.authorNote : '',
            authorNoteEnabled: b.authorNoteEnabled !== false,
            authorNotePosition: b.authorNotePosition === 'in-chat' || b.authorNotePosition === 'before-prompt'
                ? b.authorNotePosition
                : 'post-history',
            authorNoteDepth: typeof b.authorNoteDepth === 'number' ? b.authorNoteDepth : 2,
            authorNoteRole: b.authorNoteRole === 'user' || b.authorNoteRole === 'assistant'
                ? b.authorNoteRole
                : 'system',
        });
        bindingRestored = true;
    }
    if (opts.includeVariables !== false && isPlainRecord(rawArchive.variables)) {
        const vState = rawArchive.variables.state;
        if (isPlainRecord(vState)) {
            sessionStore.replaceState(targetSessionId, vState, 'manual', 0);
            variablesRestored = true;
        }
    }
    if (opts.includeMemory !== false && isPlainRecord(rawArchive.memory)) {
        const rawItems = Array.isArray(rawArchive.memory.items) ? rawArchive.memory.items : [];
        const items = rawItems
            .filter(isPlainRecord)
            .map((item) => ({
            id: typeof item.id === 'string' && item.id ? item.id : makeFreshId('mem'),
            content: sanitizeModelOutput(String(item.content ?? ''), 8000),
            source: (item.source === 'summary' ? 'summary' : 'manual'),
            createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
                ? item.createdAt
                : Date.now(),
        }))
            .filter((item) => item.content.length > 0);
        const lastFloor = typeof rawArchive.memory.lastSummarizedFloor === 'number' &&
            Number.isFinite(rawArchive.memory.lastSummarizedFloor)
            ? rawArchive.memory.lastSummarizedFloor
            : undefined;
        sessionStore.updateMemory(targetSessionId, items, lastFloor);
        memoryRestored = true;
    }
    return { bindingRestored, variablesRestored, memoryRestored, warnings };
}

/**
 * Layer 2 — Bundle-Carried DSH Agent Preset Bridge & Legacy Residual Cleaner.
 *
 * Our v3 single `tavern` DSH Agent Preset lives directly inside this plugin bundle's
 * own `cordis.patch.yml`, so disabling or uninstalling `dsh-tavern` removes it cleanly
 * with ZERO edits to the user's `<profileDir>/cordis.patch.yml`.
 *
 * Guarantees:
 *  - NEVER writes any new preset block into `<profileDir>/cordis.patch.yml`
 *  - Detects & cleans BOTH legacy v2 and older v3 managed blocks if left over from prior installs
 *  - Backs up `<profileDir>/cordis.patch.yml` to `<rootDir>/backups/cordis.patch.<timestamp>.bak.yml`
 *    before any cleanup write
 *  - Restores `[]` placeholder if no active YAML entries remain after stripping managed blocks
 *  - Validates zero residual markers & zero tabs before writing atomically via `writeTextAtomic`
 */
const LEGACY_V2_PRESET_BEGIN_MARKER = '# >>> dsh-tavern agent-preset declarations (managed; do not edit) >>>';
const LEGACY_V2_PRESET_END_MARKER = '# <<< dsh-tavern agent-preset declarations (managed) <<<';
const PRESET_BEGIN_MARKER = '# >>> dsh-tavern-v3-preset-begin';
const PRESET_END_MARKER = '# <<< dsh-tavern-v3-preset-end';
const LEGACY_MARKER_FAMILIES = [
    {
        label: 'legacy-v2',
        begin: LEGACY_V2_PRESET_BEGIN_MARKER,
        end: LEGACY_V2_PRESET_END_MARKER,
    },
    {
        label: 'legacy-v3',
        begin: PRESET_BEGIN_MARKER,
        end: PRESET_END_MARKER,
    },
];
function getTargetProfileDir(paths) {
    return paths.profileDir ?? resolveProfileDir(paths.dshHome);
}
function countBlocksInText(raw) {
    const src = raw.replace(/\r\n/g, '\n');
    let count = 0;
    for (const family of LEGACY_MARKER_FAMILIES) {
        let cursor = 0;
        while (cursor < src.length) {
            const begin = src.indexOf(family.begin, cursor);
            if (begin < 0)
                break;
            const end = src.indexOf(family.end, begin + family.begin.length);
            if (end < 0)
                break;
            count += 1;
            cursor = end + family.end.length;
        }
    }
    return count;
}
function stripAllManagedBlocks(existing) {
    let src = existing.replace(/\r\n/g, '\n');
    let cleanedBlocks = 0;
    for (const family of LEGACY_MARKER_FAMILIES) {
        while (true) {
            const begin = src.indexOf(family.begin);
            if (begin < 0)
                break;
            const endMark = src.indexOf(family.end, begin + family.begin.length);
            if (endMark < 0)
                break;
            const head = src.slice(0, begin).replace(/\n+$/, '');
            const tail = src.slice(endMark + family.end.length).replace(/^[ \t]*\n+/, '');
            src = [head, tail].filter(Boolean).join('\n');
            cleanedBlocks += 1;
        }
    }
    if (cleanedBlocks === 0) {
        return { content: existing.replace(/\r\n/g, '\n'), cleanedBlocks: 0 };
    }
    let combined = src;
    // If no active YAML entries remain after stripping managed blocks, restore `[]` placeholder
    const hasActiveYaml = combined.split('\n').some((line) => {
        const trimmed = line.trim();
        return trimmed.length > 0 && !trimmed.startsWith('#');
    });
    if (!hasActiveYaml) {
        if (/^[ \t]*#[ \t]*\[[ \t]*\][ \t]*$/m.test(combined)) {
            combined = combined.replace(/^([ \t]*)#[ \t]*\[[ \t]*\]([ \t]*)$/m, '$1[]$2');
        }
        else if (!combined.trim()) {
            combined = '[]';
        }
        else {
            combined = `${combined}\n[]`;
        }
    }
    return {
        content: `${combined.replace(/\n+$/, '')}\n`,
        cleanedBlocks,
    };
}
/**
 * Deterministic YAML & marker safety validation prior to writing cleaned `cordis.patch.yml`.
 */
function validatePatchYaml(content) {
    const errors = [];
    const src = content.replace(/\r\n/g, '\n');
    if (!src.trim()) {
        errors.push('YAML content is empty');
    }
    if (src.includes('\t')) {
        errors.push('YAML contains illegal tab characters');
    }
    for (const family of LEGACY_MARKER_FAMILIES) {
        const beginCount = src.split(family.begin).length - 1;
        const endCount = src.split(family.end).length - 1;
        if (beginCount !== 0 || endCount !== 0) {
            errors.push(`Residual ${family.label} markers still present after cleanup (begin=${beginCount}, end=${endCount})`);
        }
    }
    return errors;
}
/**
 * Always `true`: the single `tavern` DSH Agent Preset ships inside this plugin bundle's
 * own `cordis.patch.yml` and disappears cleanly upon plugin disable/uninstall.
 */
function isTavernPresetDeclared(_paths) {
    return true;
}
/**
 * Count how many legacy v2 + older v3 managed preset blocks remain inside
 * `<profileDir>/cordis.patch.yml` (read-only, never throws, returns 0 if file missing).
 */
function countLegacyResidualPresetBlocks(paths) {
    try {
        const profileDir = getTargetProfileDir(paths);
        if (!profileDir)
            return 0;
        const patchFile = path.join(profileDir, 'cordis.patch.yml');
        if (!fs.existsSync(patchFile))
            return 0;
        const raw = fs.readFileSync(patchFile, 'utf8');
        return countBlocksInText(raw);
    }
    catch {
        return 0;
    }
}
const LEGACY_TAVERN_SKILL_SIGNATURES = [
    '本文件由 dsh-tavern',
    '写作指令：角色：',
    '·设定索引',
    '与其它 skill 的优先级',
];
function isLegacyV2TavernSkillDir(skillsRoot, dirName) {
    if (!dirName.startsWith('tavern-'))
        return false;
    const skillFile = path.join(skillsRoot, dirName, 'SKILL.md');
    try {
        if (!fs.existsSync(skillFile))
            return false;
        const stat = fs.statSync(skillFile);
        if (!stat.isFile() || stat.size > 512 * 1024)
            return false;
        const text = fs.readFileSync(skillFile, 'utf8');
        return LEGACY_TAVERN_SKILL_SIGNATURES.some((sig) => text.includes(sig));
    }
    catch {
        return false;
    }
}
/**
 * Scan `<dshHome>/skills/` strictly read-only for legacy v2-generated `tavern-*` skills
 * (requires BOTH `tavern-` prefix AND verifiable v2 dsh-tavern signature in `SKILL.md`).
 * Never matches official DSH skills or user-authored custom skills.
 */
function findLegacyTavernSkills(paths) {
    const skillsRoot = path.join(paths.dshHome, 'skills');
    try {
        if (!fs.existsSync(skillsRoot))
            return [];
        const entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
        return entries
            .filter((ent) => ent.isDirectory() && isLegacyV2TavernSkillDir(skillsRoot, ent.name))
            .map((ent) => ent.name)
            .sort();
    }
    catch {
        return [];
    }
}
/**
 * Back up and remove legacy v2-generated `tavern-*` skills from `<dshHome>/skills/`.
 */
function cleanLegacyTavernSkills(paths) {
    const skillsRoot = path.resolve(paths.dshHome, 'skills');
    const names = findLegacyTavernSkills(paths);
    if (names.length === 0)
        return { cleanedSkills: [], remaining: 0 };
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupRoot = path.join(paths.backupsDir, `legacy-skills-${stamp}`);
    const cleanedSkills = [];
    for (const name of names) {
        const srcDir = path.resolve(skillsRoot, name);
        if (!srcDir.startsWith(skillsRoot + path.sep))
            continue;
        try {
            ensureDir(backupRoot);
            fs.cpSync(srcDir, path.join(backupRoot, name), { recursive: true });
            fs.rmSync(srcDir, { recursive: true, force: true });
            cleanedSkills.push(name);
        }
        catch {
            // Leave unremovable dir intact and report remaining count
        }
    }
    return {
        cleanedSkills,
        remaining: findLegacyTavernSkills(paths).length,
    };
}
/**
 * Clean all residual legacy v2 & older v3 managed preset blocks from
 * `<profileDir>/cordis.patch.yml` AND legacy v2 `tavern-*` skills from `<dshHome>/skills/`
 * without ever writing any new preset declaration.
 */
function cleanLegacyResidualPresets(paths) {
    const profileDir = getTargetProfileDir(paths);
    const skillResult = cleanLegacyTavernSkills(paths);
    let cleanedBlocks = 0;
    let blocksRemaining = 0;
    let blockError = null;
    if (profileDir) {
        const patchFile = path.join(profileDir, 'cordis.patch.yml');
        if (fs.existsSync(patchFile)) {
            let existing = null;
            try {
                existing = fs.readFileSync(patchFile, 'utf8');
            }
            catch (err) {
                blockError = `读取 cordis.patch.yml 失败：${err instanceof Error ? err.message : String(err)}`;
            }
            if (existing !== null) {
                const residualCount = countBlocksInText(existing);
                if (residualCount > 0) {
                    const { content: candidate, cleanedBlocks: stripped } = stripAllManagedBlocks(existing);
                    const problems = validatePatchYaml(candidate);
                    if (problems.length > 0) {
                        blocksRemaining = residualCount;
                        blockError = `安全校验未通过，未修改 cordis.patch.yml：${problems.join('；')}`;
                    }
                    else {
                        try {
                            ensureDir(paths.backupsDir);
                            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                            const backupFile = path.join(paths.backupsDir, `cordis.patch.${stamp}.bak.yml`);
                            fs.writeFileSync(backupFile, existing, 'utf8');
                            const eol = existing.includes('\r\n') ? '\r\n' : '\n';
                            const toWrite = eol === '\r\n' ? candidate.replace(/\n/g, '\r\n') : candidate;
                            writeTextAtomic(patchFile, toWrite);
                            cleanedBlocks = stripped;
                        }
                        catch (err) {
                            blocksRemaining = residualCount;
                            blockError = `备份或写入 cordis.patch.yml 失败：${err instanceof Error ? err.message : String(err)}`;
                        }
                    }
                }
            }
        }
    }
    const totalRemaining = blocksRemaining + skillResult.remaining;
    const parts = [];
    if (cleanedBlocks > 0)
        parts.push(`清理 ${cleanedBlocks} 处旧版预设声明`);
    if (skillResult.cleanedSkills.length > 0) {
        parts.push(`清理 ${skillResult.cleanedSkills.length} 个旧版 Skill（${skillResult.cleanedSkills.join('、')}）`);
    }
    if (blockError)
        parts.push(blockError);
    const note = parts.length > 0
        ? `已完成：${parts.join('；')}（已自动备份原文件）。`
        : '当前配置干净，无旧版预设或 Skill 残留。';
    return {
        declared: true,
        profileDir,
        cleanedBlocks,
        cleanedSkills: skillResult.cleanedSkills,
        legacyRemaining: totalRemaining,
        note,
    };
}
/**
 * Backward-compatible wrapper:
 *  - `enabled === false` cleans any legacy residual blocks from `<profileDir>/cordis.patch.yml`.
 *  - `enabled === true` performs NO write (the preset ships inside our plugin bundle).
 */
function syncTavernPresetDeclaration(paths, enabled) {
    if (!enabled) {
        return cleanLegacyResidualPresets(paths);
    }
    return {
        declared: true,
        profileDir: getTargetProfileDir(paths),
        cleanedBlocks: 0,
        legacyRemaining: countLegacyResidualPresetBlocks(paths),
        note: '酒馆模式 DSH Agent 预设已内置在插件包内，随插件停用或卸载自动清除，无需写入 profile 配置。',
    };
}

/**
 * Layer 3 — Session normalization, effective binding resolution, and resource lookup.
 *
 * Guarantees:
 *  - Handles BOTH DSH 0.2.2-rc.5 `{ header, revision }` snapshots AND legacy flat headers (fixes #22)
 *  - Drops malformed session records lacking an `id`
 *  - Enforces strict isolation: ordinary coding sessions default to `enabled: false` (zero injection)
 *  - Supports automatic activation under `tavern` / legacy tavern DSH Agent Presets and subagent inheritance
 */
const BUILTIN_NON_TAVERN_PRESETS = new Set([
    'standard',
    'chat',
    'ptc',
    'minimal',
    'cordis',
    'default',
    'preset-standard',
    'preset-chat',
    'preset-ptc',
    'preset-minimal',
    'preset-cordis',
]);
const SKIPPED_LIVE_USER_SOURCE_KINDS = DROPPED_HISTORY_CONTEXT_KINDS;
function isPlainObject$2(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function parseTimestamp(val) {
    if (typeof val === 'number' && Number.isFinite(val))
        return val;
    if (typeof val === 'string' && val.trim()) {
        const ms = Date.parse(val);
        if (Number.isFinite(ms))
            return ms;
    }
    return undefined;
}
/**
 * Normalize DSH session listings across DSH versions:
 *  - DSH 0.2.2-rc.5 `{ header: { id, title, cwd, updatedAt, ... }, revision }` snapshots
 *  - Legacy flat `{ id, title, cwd, updatedAt, ... }` header objects
 * Drops any malformed item without a non-empty string `id`.
 */
function normalizeSessionEntries(rawList) {
    let items = [];
    if (Array.isArray(rawList)) {
        items = rawList;
    }
    else if (isPlainObject$2(rawList)) {
        for (const key of ['items', 'sessions', 'list', 'rows']) {
            if (Array.isArray(rawList[key])) {
                items = rawList[key];
                break;
            }
        }
    }
    const out = [];
    const seen = new Set();
    for (const raw of items) {
        if (!isPlainObject$2(raw))
            continue;
        const header = isPlainObject$2(raw.header) ? raw.header : raw;
        const idRaw = header.id ?? raw.id ?? header.sessionId ?? raw.sessionId;
        if (typeof idRaw !== 'string' || !idRaw.trim())
            continue;
        const id = idRaw.trim();
        if (seen.has(id))
            continue;
        seen.add(id);
        const titleRaw = header.title ?? raw.title ?? header.name ?? raw.name;
        const title = typeof titleRaw === 'string' && titleRaw.trim() ? titleRaw.trim() : id;
        const cwdRaw = header.cwd ?? raw.cwd;
        const cwd = typeof cwdRaw === 'string' && cwdRaw.trim() ? cwdRaw.trim() : undefined;
        const updatedAt = parseTimestamp(raw.updatedAt) ??
            parseTimestamp(header.updatedAt) ??
            parseTimestamp(header.createdAt) ??
            parseTimestamp(raw.createdAt);
        const presetRaw = header.agentPreset ??
            header.agentPresetId ??
            header.presetId ??
            raw.agentPreset ??
            raw.presetId;
        const agentPresetId = typeof presetRaw === 'string' && presetRaw.trim() ? presetRaw.trim() : null;
        const parentRaw = header.parentSessionId ??
            header.parentId ??
            raw.parentSessionId ??
            raw.parentId;
        const parentSessionId = typeof parentRaw === 'string' && parentRaw.trim() ? parentRaw.trim() : null;
        out.push({ id, title, cwd, updatedAt, agentPresetId, parentSessionId });
    }
    return out;
}
/** Check whether a DSH Agent Preset ID identifies a Tavern mode preset. */
function isTavernAgentPresetId(presetId) {
    if (!presetId || typeof presetId !== 'string')
        return false;
    const id = presetId.trim().toLowerCase();
    if (!id || BUILTIN_NON_TAVERN_PRESETS.has(id))
        return false;
    return (id === 'tavern' ||
        id === 'tavern-lite' ||
        id === 'preset-tavern' ||
        id.startsWith('tavern-') ||
        id.startsWith('tavern_'));
}
/**
 * Inspect live DSH services (`agentPresets`, `sessionProjections`, `sessions`) and
 * optionally fall back to the read-only session log to detect the session's active DSH Agent Preset ID.
 */
function detectSessionAgentPreset(ctx, paths, sessionId, opts = {}) {
    if (!sessionId)
        return null;
    // Resolve live Session object first when `ctx.sessions.get` is available
    let liveSession = undefined;
    let hasSessionsGet = false;
    try {
        const sessions = getCtxService(ctx, 'sessions');
        if (sessions && typeof sessions.get === 'function') {
            hasSessionsGet = true;
            liveSession = sessions.get(sessionId);
        }
    }
    catch {
        // ignore optional service errors
    }
    // 1. ctx.agentPresets?.presetForSession
    try {
        const agentPresets = getCtxService(ctx, 'agentPresets');
        if (agentPresets && typeof agentPresets.presetForSession === 'function') {
            const target = hasSessionsGet ? liveSession : sessionId;
            if (target !== undefined && target !== null) {
                const res = agentPresets.presetForSession(target);
                if (typeof res === 'string' && res.trim())
                    return res.trim();
                if (isPlainObject$2(res) && typeof res.id === 'string' && res.id.trim())
                    return res.id.trim();
            }
        }
    }
    catch {
        // ignore optional service errors
    }
    // 2. Native projection (`sessionProjections.stateOf(sessions.get(sid), 'agentPreset')`)
    try {
        const projections = getCtxService(ctx, 'sessionProjections');
        if (liveSession && projections && typeof projections.stateOf === 'function') {
            const val = projections.stateOf(liveSession, 'agentPreset');
            if (typeof val === 'string' && val.trim())
                return val.trim();
        }
        if (isPlainObject$2(liveSession) && isPlainObject$2(liveSession.header)) {
            const hPreset = liveSession.header.agentPreset ??
                liveSession.header.agentPresetId ??
                liveSession.header.presetId;
            if (typeof hPreset === 'string' && hPreset.trim())
                return hPreset.trim();
        }
    }
    catch {
        // ignore optional service errors
    }
    // 3. Read-only DSH session log fallback (skipped when caller requests zero-disk mode, e.g. listSessions)
    if (opts.allowDiskFallback === false) {
        return null;
    }
    try {
        return readSessionAgentPresetId(paths.sessionsRoot, sessionId);
    }
    catch {
        return null;
    }
}
const forkProfileCache = new Map();
function getLiveSessionObject(ctx, sessionId) {
    if (!sessionId)
        return null;
    try {
        const sessions = getCtxService(ctx, 'sessions');
        if (sessions && typeof sessions.get === 'function') {
            const live = sessions.get(sessionId);
            if (isPlainObject$2(live))
                return live;
        }
    }
    catch {
        // ignore optional service errors
    }
    return null;
}
function getCachedCandidateForkProfile(ctx, paths, sessionId) {
    const live = getLiveSessionObject(ctx, sessionId);
    if (live) {
        const liveProfile = readSessionForkProfile(paths.sessionsRoot, sessionId, live);
        if (liveProfile)
            return liveProfile;
    }
    const logFile = findSessionLogFile(paths.sessionsRoot, sessionId);
    if (!logFile)
        return null;
    let mtimeMs = 0;
    try {
        mtimeMs = fs.statSync(logFile).mtimeMs;
    }
    catch {
        // ignore stat failure
    }
    const cacheKey = `${paths.sessionsRoot}:${sessionId}`;
    const cached = forkProfileCache.get(cacheKey);
    if (cached && cached.mtimeMs === mtimeMs) {
        return cached.profile;
    }
    const profile = readSessionForkProfile(paths.sessionsRoot, sessionId, null);
    if (forkProfileCache.size >= 200) {
        forkProfileCache.clear();
    }
    forkProfileCache.set(cacheKey, { mtimeMs, profile });
    return profile;
}
function readLiveMessagesFromSession(sessionObj) {
    if (!sessionObj || typeof sessionObj.deriveMessages !== 'function')
        return [];
    try {
        const derived = sessionObj.deriveMessages();
        if (!Array.isArray(derived) || derived.length === 0)
            return [];
        const out = [];
        let floor = 0;
        for (const item of derived) {
            if (!isPlainObject$2(item))
                continue;
            if (item.role !== 'user' && item.role !== 'assistant')
                continue;
            if (item.role === 'user' && isPlainObject$2(item.source)) {
                const sk = typeof item.source.kind === 'string' ? item.source.kind : '';
                if (SKIPPED_LIVE_USER_SOURCE_KINDS.has(sk))
                    continue;
            }
            const text = extractTextBlocks(item.content);
            if (text) {
                floor++;
                out.push({ role: item.role, text, floor });
            }
        }
        return out;
    }
    catch {
        return [];
    }
}
/**
 * Find the enabled Tavern source session from which `childSessionId` was forked,
 * by matching the child's `inherited` seed event prefix against bound Tavern sessions.
 */
function findForkParentSessionId(ctx, paths, sessionStore, childSessionId, liveChildSession) {
    if (!childSessionId || sessionStore.hasBinding(childSessionId))
        return null;
    const liveChild = liveChildSession ?? getLiveSessionObject(ctx, childSessionId);
    const childProfile = readSessionForkProfile(paths.sessionsRoot, childSessionId, liveChild);
    if (!childProfile || !childProfile.isSeeded || !childProfile.anchorSignature) {
        return null;
    }
    const prefixLimit = Math.min(childProfile.inheritedCount, childProfile.eventKeys.length);
    if (prefixLimit <= 0)
        return null;
    let bestParentId = null;
    let bestPrefixLen = 0;
    let bestUpdatedAt = -1;
    for (const candId of sessionStore.listBoundSessionIds()) {
        if (!candId || candId === childSessionId)
            continue;
        const candBinding = sessionStore.getBinding(candId);
        if (!candBinding.enabled)
            continue;
        const candProfile = getCachedCandidateForkProfile(ctx, paths, candId);
        if (!candProfile || candProfile.anchorSignature !== childProfile.anchorSignature) {
            continue;
        }
        const limit = Math.min(prefixLimit, candProfile.eventKeys.length);
        let commonLen = 0;
        while (commonLen < limit && childProfile.eventKeys[commonLen] === candProfile.eventKeys[commonLen]) {
            commonLen++;
        }
        if (commonLen <= 0)
            continue;
        if (commonLen > bestPrefixLen ||
            (commonLen === bestPrefixLen && candBinding.updatedAt > bestUpdatedAt)) {
            bestParentId = candId;
            bestPrefixLen = commonLen;
            bestUpdatedAt = candBinding.updatedAt;
        }
    }
    return bestParentId;
}
/**
 * Materialize an independent copy of `parentSessionId`'s Tavern binding, memory,
 * and fork-point replayed variables for a newly forked `childSessionId`.
 */
function inheritForkSessionState(ctx, paths, sessionStore, libraryStore, childSessionId, parentSessionId, liveChildSession) {
    if (!childSessionId || !parentSessionId || childSessionId === parentSessionId)
        return null;
    if (sessionStore.hasBinding(childSessionId))
        return null;
    const parentBinding = sessionStore.getBinding(parentSessionId);
    if (!parentBinding.enabled)
        return null;
    const savedBinding = sessionStore.saveBinding(childSessionId, {
        ...parentBinding,
        disabledWritingModuleIds: [...(parentBinding.disabledWritingModuleIds ?? [])],
        worldbookIds: [...(parentBinding.worldbookIds ?? [])],
        disabledWorldbookEntryIds: [...(parentBinding.disabledWorldbookEntryIds ?? [])],
        sessionId: childSessionId,
    });
    sessionStore.cloneMemoryFrom(childSessionId, parentSessionId);
    if (!sessionStore.hasVariables(childSessionId)) {
        const card = parentBinding.cardId ? libraryStore.getCard(parentBinding.cardId) : null;
        const liveChild = liveChildSession ?? getLiveSessionObject(ctx, childSessionId);
        const liveMsgs = readLiveMessagesFromSession(liveChild);
        const childMessages = liveMsgs.length > 0 ? liveMsgs : readSessionTextMessages(paths.sessionsRoot, childSessionId);
        const seeded = sessionStore.getVariables(childSessionId, card?.initvarData ?? null, childMessages);
        if (Object.keys(seeded.state).length === 0 && sessionStore.hasVariables(parentSessionId)) {
            const parentVars = sessionStore.getVariables(parentSessionId);
            if (Object.keys(parentVars.state).length > 0) {
                sessionStore.replaceState(childSessionId, parentVars.state, 'manual', 0);
            }
        }
    }
    return savedBinding;
}
/**
 * Detect whether `sessionId` is a newly forked DSH child session lacking an explicit
 * Tavern binding and inherit its parent session's Tavern configuration & state.
 */
function tryInheritForkedSession(ctx, paths, sessionStore, libraryStore, sessionId, liveSession) {
    const parentId = findForkParentSessionId(ctx, paths, sessionStore, sessionId, liveSession);
    if (!parentId)
        return null;
    return inheritForkSessionState(ctx, paths, sessionStore, libraryStore, sessionId, parentId, liveSession);
}
/**
 * Resolve the effective SessionBinding for `sessionId`:
 *  1. Explicit `binding.json` if saved for this session
 *  2. Auto-enable with library defaults if running under `tavern` / legacy tavern DSH Agent Preset
 *  3. Inherit from `parentSessionId` (subagent) OR automatically detected DSH fork parent session
 *  4. Otherwise `{ enabled: false, ... }` (100% zero injection for ordinary coding sessions)
 */
function resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, parentSessionId, visited = new Set()) {
    const emptyDisabled = {
        sessionId: sessionId || '',
        enabled: false,
        cardId: null,
        writingPresetId: null,
        disabledWritingModuleIds: [],
        personaId: null,
        worldbookIds: [],
        worldbookSelectionExplicit: false,
        disabledWorldbookEntryIds: [],
        worldbookMode: 'inherit',
        greetingIndex: 0,
        authorNote: '',
        updatedAt: 0,
    };
    if (!sessionId || visited.has(sessionId)) {
        return emptyDisabled;
    }
    visited.add(sessionId);
    // 1. Explicit per-session binding always wins (including explicit disable!)
    if (sessionStore.hasBinding(sessionId)) {
        return sessionStore.getBinding(sessionId);
    }
    // 2. Check DSH Agent Preset (tavern / tavern-lite / preset-tavern)
    const agentPresetId = detectSessionAgentPreset(ctx, paths, sessionId);
    if (isTavernAgentPresetId(agentPresetId)) {
        const cfg = libraryStore.getConfig();
        return {
            sessionId,
            enabled: true,
            cardId: cfg.defaultCardId,
            writingPresetId: cfg.defaultWritingPresetId,
            disabledWritingModuleIds: [],
            personaId: cfg.defaultPersonaId,
            worldbookIds: [],
            worldbookSelectionExplicit: false,
            disabledWorldbookEntryIds: [],
            worldbookMode: 'inherit',
            greetingIndex: 0,
            authorNote: '',
            updatedAt: 0,
        };
    }
    // 3. Subagent inheritance from explicit parent session OR DSH fork-seed parent detection
    if (parentSessionId && parentSessionId !== sessionId) {
        const parentBinding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, parentSessionId, null, visited);
        if (parentBinding.enabled) {
            return {
                ...parentBinding,
                disabledWritingModuleIds: [...(parentBinding.disabledWritingModuleIds ?? [])],
                worldbookIds: [...(parentBinding.worldbookIds ?? [])],
                disabledWorldbookEntryIds: [...(parentBinding.disabledWorldbookEntryIds ?? [])],
                sessionId,
            };
        }
    }
    else {
        const inherited = tryInheritForkedSession(ctx, paths, sessionStore, libraryStore, sessionId);
        if (inherited) {
            return inherited;
        }
    }
    // 4. Ordinary coding session: strictly disabled
    return emptyDisabled;
}
/**
 * Resolve all library resources referenced by a SessionBinding:
 * active card, writing preset (with per-session disabled modules applied on a clone),
 * persona, strictly decoupled per-session worldbooks (with per-session disabled entries
 * applied on a clone), and ordered regex rules.
 */
function resolveSessionResources(binding, libraryStore) {
    const cfg = libraryStore.getConfig();
    const card = binding.cardId ? libraryStore.getCard(binding.cardId) : null;
    const rawWritingPreset = binding.writingPresetId
        ? libraryStore.getPreset(binding.writingPresetId)
        : null;
    const disabledModSet = new Set(binding.disabledWritingModuleIds ?? []);
    const writingPreset = rawWritingPreset && disabledModSet.size > 0
        ? {
            ...rawWritingPreset,
            modules: rawWritingPreset.modules.map((m) => disabledModSet.has(m.id) ? { ...m, enabled: false } : m),
        }
        : rawWritingPreset;
    const persona = binding.personaId ? libraryStore.getPersona(binding.personaId) : null;
    // Per-session decoupled worldbooks: NEVER auto-inject global library worldbooks!
    const selectedIds = new Set(binding.worldbookIds || []);
    if (binding.worldbookSelectionExplicit !== true && card?.embeddedWorldbookId) {
        selectedIds.add(card.embeddedWorldbookId);
    }
    const disabledEntrySet = new Set(binding.disabledWorldbookEntryIds ?? []);
    const worldbooks = [];
    if (selectedIds.size > 0) {
        const seenWbIds = new Set();
        const booksById = new Map(libraryStore.listWorldbooks().map((b) => [b.id, b]));
        const pushBook = (id) => {
            if (!id || seenWbIds.has(id))
                return;
            const book = booksById.get(id);
            if (!book)
                return;
            seenWbIds.add(id);
            const entries = disabledEntrySet.size > 0
                ? book.entries.map((e) => disabledEntrySet.has(`${book.id}:${e.id}`) || disabledEntrySet.has(e.id)
                    ? { ...e, enabled: false }
                    : e)
                : book.entries;
            worldbooks.push({
                ...book,
                enabled: true,
                entries,
            });
        };
        if (binding.worldbookSelectionExplicit !== true && card?.embeddedWorldbookId) {
            pushBook(card.embeddedWorldbookId);
        }
        for (const id of selectedIds) {
            pushBook(id);
        }
    }
    // Ordered regex rules (ST order: global/display rules -> active preset rules -> active card scripts)
    const activeRegexRules = [
        ...(cfg.enableDisplayRegex ? libraryStore.listRegexRules() : []),
        ...(cfg.enableDisplayRegex ? (writingPreset?.regexScripts ?? []) : []),
        ...(card?.regexScripts ?? []),
    ];
    return { card, writingPreset, persona, worldbooks, activeRegexRules };
}
function readSessionMessagesFast(ctx, paths, sessionId) {
    const live = getLiveSessionObject(ctx, sessionId);
    const liveMsgs = readLiveMessagesFromSession(live);
    if (liveMsgs.length > 0)
        return liveMsgs;
    return readSessionTextMessages(paths.sessionsRoot, sessionId);
}
/**
 * List DSH sessions from `ctx.sessionPersistence?.list?.()` (plus live `ctx.sessions`),
 * normalized across DSH versions and enriched with Tavern binding status and card name.
 *
 * PERFORMANCE INVARIANT (fixes GitHub #1 & #2):
 * NEVER decompresses on-disk session logs across the session list! Only checks explicit
 * `binding.json`, session header `agentPresetId`, and in-memory live DSH services.
 */
async function listSessions(ctx, paths, sessionStore, libraryStore) {
    const rawEntries = [];
    try {
        const persistence = getCtxService(ctx, 'sessionPersistence');
        if (persistence && typeof persistence.list === 'function') {
            const persisted = await persistence.list();
            if (Array.isArray(persisted))
                rawEntries.push(...persisted);
            else if (persisted)
                rawEntries.push(persisted);
        }
    }
    catch {
        // Graceful degradation when sessionPersistence is unavailable
    }
    try {
        const sessions = getCtxService(ctx, 'sessions');
        if (sessions && typeof sessions.list === 'function') {
            const live = sessions.list();
            if (Array.isArray(live))
                rawEntries.push(...live);
        }
    }
    catch {
        // ignore optional sessions service error
    }
    const normalized = normalizeSessionEntries(rawEntries);
    normalized.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const cardsById = new Map(libraryStore.listCards().map((c) => [c.id, c.name]));
    const cfg = libraryStore.getConfig();
    return normalized.map((entry) => {
        const presetId = entry.agentPresetId ?? detectSessionAgentPreset(ctx, paths, entry.id, { allowDiskFallback: false });
        let tavernEnabled = false;
        let cardId = null;
        if (sessionStore.hasBinding(entry.id)) {
            const b = sessionStore.getBinding(entry.id);
            tavernEnabled = b.enabled;
            cardId = b.cardId;
        }
        else if (isTavernAgentPresetId(presetId)) {
            tavernEnabled = true;
            cardId = cfg.defaultCardId;
        }
        else if (entry.parentSessionId && sessionStore.hasBinding(entry.parentSessionId)) {
            const pb = sessionStore.getBinding(entry.parentSessionId);
            if (pb.enabled) {
                tavernEnabled = true;
                cardId = pb.cardId;
            }
        }
        const cardName = tavernEnabled && cardId ? (cardsById.get(cardId) ?? null) : null;
        return {
            id: entry.id,
            title: entry.title,
            cwd: entry.cwd,
            updatedAt: entry.updatedAt,
            agentPresetId: presetId,
            tavernEnabled,
            cardName,
        };
    });
}

/**
 * Shared runtime state & session message extraction utilities for Host prompt/lifecycle hooks.
 */
const PENDING_CLAIM_TTL_MS = 60_000;
const runtimeStateByStore = new WeakMap();
function getHookRuntimeState(store) {
    let state = runtimeStateByStore.get(store);
    if (!state) {
        state = {
            pendingClaimedBySession: new Map(),
            lastAppliedPromptStamp: new Map(),
        };
        runtimeStateByStore.set(store, state);
    }
    return state;
}
function isPlainObject$1(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function safeRegister(paths, label, fn) {
    try {
        const disposer = fn();
        return typeof disposer === 'function' ? disposer : () => { };
    }
    catch (err) {
        appendPluginLog(paths, 'WARN', `Prompt hook registration skipped (${label})`, err);
        return () => { };
    }
}
function disposeAll(disposers) {
    while (disposers.length > 0) {
        const dispose = disposers.pop();
        try {
            dispose?.();
        }
        catch {
            // ignore disposal errors
        }
    }
}
function extractSessionIdsFromContext(context) {
    if (!isPlainObject$1(context)) {
        return { sessionId: '', parentSessionId: null, sessionObj: null };
    }
    const agent = isPlainObject$1(context.agent) ? context.agent : null;
    const sessionObj = (agent && isPlainObject$1(agent.session) ? agent.session : null) ??
        (isPlainObject$1(context.session) ? context.session : null);
    const header = sessionObj && isPlainObject$1(sessionObj.header) ? sessionObj.header : null;
    const sidRaw = sessionObj?.id ??
        header?.id ??
        context.sessionId ??
        context.sid ??
        '';
    const parentRaw = header?.parentSession ??
        header?.parentSessionId ??
        header?.parentId ??
        sessionObj?.parentSession ??
        sessionObj?.parentSessionId ??
        context.parentSession ??
        context.parentSessionId ??
        null;
    return {
        sessionId: typeof sidRaw === 'string' ? sidRaw.trim() : '',
        parentSessionId: typeof parentRaw === 'string' && parentRaw.trim() ? parentRaw.trim() : null,
        sessionObj,
    };
}
function isSkippedUserSourceKind(kind) {
    return DROPPED_HISTORY_CONTEXT_KINDS.has(kind);
}
function extractMessagesFromLiveSession(ctx, sessionId, sessionObj) {
    let target = sessionObj;
    if (!target && sessionId) {
        try {
            const sessions = getCtxService(ctx, 'sessions');
            if (sessions && typeof sessions.get === 'function') {
                const live = sessions.get(sessionId);
                if (isPlainObject$1(live))
                    target = live;
            }
        }
        catch {
            // ignore optional service error
        }
    }
    if (!target)
        return [];
    // Real DSH 0.2.2+ / 0.3.0 live Session exposes derived model history via `deriveMessages()`
    if (typeof target.deriveMessages === 'function') {
        try {
            const derived = target.deriveMessages();
            if (Array.isArray(derived) && derived.length > 0) {
                const messages = [];
                let floor = 0;
                for (const item of derived) {
                    if (!isPlainObject$1(item))
                        continue;
                    if (item.role !== 'user' && item.role !== 'assistant')
                        continue;
                    if (item.role === 'user' && isPlainObject$1(item.source)) {
                        const sourceKind = typeof item.source.kind === 'string' ? item.source.kind : '';
                        if (isSkippedUserSourceKind(sourceKind))
                            continue;
                    }
                    const text = extractTextBlocks(item.content);
                    if (text) {
                        floor++;
                        messages.push({ role: item.role, text, floor });
                    }
                }
                if (messages.length > 0)
                    return messages;
            }
        }
        catch {
            // ignore and fall back to raw events/log or disk reader
        }
    }
    const rawEvents = Array.isArray(target.events)
        ? target.events
        : Array.isArray(target.log)
            ? target.log
            : [];
    const messages = [];
    let floor = 0;
    for (const item of rawEvents) {
        if (!isPlainObject$1(item))
            continue;
        const data = isPlainObject$1(item.data) ? item.data : null;
        if (!data)
            continue;
        if (item.type === 'user/message') {
            const nested = isPlainObject$1(data.message) ? data.message : null;
            const source = isPlainObject$1(data.source)
                ? data.source
                : nested && isPlainObject$1(nested.source)
                    ? nested.source
                    : null;
            const sourceKind = typeof source?.kind === 'string' ? source.kind : '';
            if (isSkippedUserSourceKind(sourceKind))
                continue;
            const text = extractTextBlocks(data.content ?? nested?.content);
            if (text) {
                floor++;
                messages.push({ role: 'user', text, floor });
            }
        }
        else if (item.type === 'assistant/message') {
            const nested = isPlainObject$1(data.message) ? data.message : null;
            const text = extractTextBlocks(nested?.content ?? data.content);
            if (text) {
                floor++;
                messages.push({ role: 'assistant', text, floor });
            }
        }
    }
    return messages;
}
function gatherSessionMessages(ctx, paths, sessionId, sessionObj) {
    const live = extractMessagesFromLiveSession(ctx, sessionId, sessionObj);
    if (live.length > 0)
        return live;
    return readSessionTextMessages(paths.sessionsRoot, sessionId);
}
function withPendingClaimedUserMessage(messages, runtime, sessionId) {
    const pending = runtime.pendingClaimedBySession.get(sessionId);
    if (!pending || !pending.text)
        return messages;
    if (Date.now() - pending.at > PENDING_CLAIM_TTL_MS) {
        runtime.pendingClaimedBySession.delete(sessionId);
        return messages;
    }
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user') {
            if (messages[i].text === pending.text)
                return messages;
            break;
        }
    }
    const nextFloor = (messages[messages.length - 1]?.floor ?? messages.length) + 1;
    return [...messages, { role: 'user', text: pending.text, floor: nextFloor }];
}
function computeBindingPromptStamp(binding, config) {
    return JSON.stringify({
        enabled: binding.enabled,
        updatedAt: binding.updatedAt,
        cardId: binding.cardId,
        writingPresetId: binding.writingPresetId,
        personaId: binding.personaId,
        worldbookIds: binding.worldbookIds,
        disabledWritingModuleIds: binding.disabledWritingModuleIds,
        disabledWorldbookEntryIds: binding.disabledWorldbookEntryIds,
        worldbookMode: binding.worldbookMode,
        authorNote: binding.authorNote,
        nsfwEnabled: config.nsfwEnabled,
        nsfwPrompt: config.nsfwPrompt,
        extraPrompt: config.extraPrompt,
        antiClicheEnabled: config.antiClicheEnabled,
        bannedWords: config.bannedWords,
        restrictCodingTools: config.restrictCodingTools,
        injectVariablesToPrompt: config.injectVariablesToPrompt,
        tavernPromptIsolation: config.tavernPromptIsolation,
        worldbookScanDepth: config.worldbookScanDepth,
        worldbookScanUserOnly: config.worldbookScanUserOnly,
        worldbookScanAssistantChars: config.worldbookScanAssistantChars,
        worldbookMaxEntries: config.worldbookMaxEntries,
        experimentalRequestRewrite: config.experimentalRequestRewrite,
        requestRewriteSplitHistory: config.requestRewriteSplitHistory,
        spresetAutoCompat: config.spresetAutoCompat,
        requestRewriteAllowPrefill: config.requestRewriteAllowPrefill,
        pseudoReplyTool: config.pseudoReplyTool,
    });
}
function inspectExistingSystemNodes(sessionObj) {
    if (!sessionObj)
        return { total: 0, nonEmpty: 0, legacyNonEmpty: 0, latestTime: 0 };
    const recordInfo = (ev) => {
        if (!isPlainObject$1(ev) || ev.type !== 'system/message')
            return null;
        const data = isPlainObject$1(ev.data) ? ev.data : null;
        const msg = data && isPlainObject$1(data.message) ? data.message : null;
        const text = extractTextBlocks(msg?.content);
        const msgSource = msg && isPlainObject$1(msg.source) ? msg.source : null;
        // DSH 0.2.2-rc.5+ / 0.3.0 emits incremental section-tracked system updates with `source.sections`.
        // Multiple section-tracked system messages are normal and should NOT trigger duplicate-node rebaseline.
        const sectionTracked = Boolean(msgSource && Array.isArray(msgSource.sections));
        const time = typeof ev.time === 'number' && Number.isFinite(ev.time) ? ev.time : 0;
        return { nonEmpty: text.length > 0, sectionTracked, time };
    };
    const surface = isPlainObject$1(sessionObj.surface) ? sessionObj.surface : null;
    const surfaceNodes = surface && Array.isArray(surface.nodes) ? surface.nodes : null;
    if (surfaceNodes && typeof sessionObj.eventAt === 'function') {
        let total = 0;
        let nonEmpty = 0;
        let legacyNonEmpty = 0;
        let latestTime = 0;
        for (const seq of surfaceNodes) {
            try {
                const info = recordInfo(sessionObj.eventAt(seq));
                if (!info)
                    continue;
                total++;
                if (info.nonEmpty) {
                    nonEmpty++;
                    if (!info.sectionTracked)
                        legacyNonEmpty++;
                }
                if (info.time > latestTime)
                    latestTime = info.time;
            }
            catch {
                // ignore lookup failure
            }
        }
        return { total, nonEmpty, legacyNonEmpty, latestTime };
    }
    const evList = typeof sessionObj.snapshotEvents === 'function'
        ? (() => {
            try {
                const res = sessionObj.snapshotEvents();
                return Array.isArray(res) ? res : [];
            }
            catch {
                return [];
            }
        })()
        : Array.isArray(sessionObj.events)
            ? sessionObj.events
            : Array.isArray(sessionObj.log)
                ? sessionObj.log
                : [];
    const surviving = new Map();
    let syntheticSeq = 1;
    for (const ev of evList) {
        const info = recordInfo(ev);
        if (!info || !isPlainObject$1(ev))
            continue;
        const seq = typeof ev.seq === 'number' && Number.isFinite(ev.seq) ? ev.seq : -syntheticSeq++;
        const op = ev.surfaceOp;
        if (isPlainObject$1(op) && op.op === 'replace') {
            const start = typeof op.startSeq === 'number' ? op.startSeq : seq;
            const end = typeof op.endSeq === 'number' ? op.endSeq : start;
            for (const existingSeq of Array.from(surviving.keys())) {
                if (existingSeq >= start && existingSeq <= end) {
                    surviving.delete(existingSeq);
                }
            }
        }
        surviving.set(seq, info);
    }
    let nonEmpty = 0;
    let legacyNonEmpty = 0;
    let latestTime = 0;
    for (const info of surviving.values()) {
        if (info.nonEmpty) {
            nonEmpty++;
            if (!info.sectionTracked)
                legacyNonEmpty++;
        }
        if (info.time > latestTime)
            latestTime = info.time;
    }
    return { total: surviving.size, nonEmpty, legacyNonEmpty, latestTime };
}
function extractLastMessages(messages) {
    let lastUserMessage = '';
    let lastCharMessage = '';
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (!lastUserMessage && msg.role === 'user') {
            lastUserMessage = msg.text;
        }
        else if (!lastCharMessage && msg.role === 'assistant') {
            lastCharMessage = msg.text;
        }
        if (lastUserMessage && lastCharMessage)
            break;
    }
    return { lastUserMessage, lastCharMessage };
}
function syncVariablesFromMessages(sessionStore, sessionId, initvarData, messages) {
    let vars = sessionStore.getVariables(sessionId, initvarData, messages);
    if (messages.length > 0) {
        let lastProcessedFloor = 0;
        for (const snap of vars.snapshots) {
            if (snap.source === 'message' && snap.floor > lastProcessedFloor) {
                lastProcessedFloor = snap.floor;
            }
        }
        for (const msg of messages) {
            if (msg.floor > lastProcessedFloor && msg.role === 'assistant') {
                vars = sessionStore.applyMessage(sessionId, msg.text, msg.floor, 'message');
            }
        }
    }
    return vars.state;
}
/** Context messages DSH injects for coding work — never useful (and often harmful) in RP. */
const DROPPED_CONTEXT_KINDS = new Set(['agent-instructions', 'skill-catalog']);
function isDroppedContextMessage(message) {
    if (!isPlainObject$1(message))
        return false;
    const source = isPlainObject$1(message.source) ? message.source : null;
    const kind = typeof source?.kind === 'string' ? source.kind : '';
    return DROPPED_CONTEXT_KINDS.has(kind);
}
function isSummarizableTurnEndReason(reason) {
    if (reason === undefined || reason === null)
        return true;
    if (typeof reason === 'string') {
        return reason === 'completed' || reason === 'max-tokens';
    }
    if (isPlainObject$1(reason)) {
        return reason.kind === 'completed' || reason.kind === 'max-tokens';
    }
    return false;
}

/**
 * Cordis `systemPrompt` section registrations (`tavern:core` and `tavern:nsfw`).
 */
/**
 * Register Tavern `systemPrompt` sections (`tavern:core` and `tavern:nsfw`).
 * Returns a single combined disposer that cleanly removes every registered section.
 */
function registerPromptHooks(ctx, deps) {
    const { paths, libraryStore, sessionStore } = deps;
    const runtime = getHookRuntimeState(sessionStore);
    const disposers = [];
    const systemPrompt = getCtxService(ctx, 'systemPrompt');
    if (systemPrompt && typeof systemPrompt.section === 'function') {
        // 1. Core Tavern system prompt section (order: 100 — placed AFTER DSH HARNESS_IDENTITY (-1000) & DEPLOYMENT_PERSONA_PREFIX (0))
        disposers.push(safeRegister(paths, 'systemPrompt:tavern:core', () => systemPrompt.section({
            name: 'tavern:core',
            order: 100,
            text(context) {
                try {
                    const { sessionId, parentSessionId, sessionObj } = extractSessionIdsFromContext(context);
                    if (!sessionId)
                        return '';
                    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, parentSessionId);
                    if (!binding.enabled)
                        return '';
                    const config = libraryStore.getConfig();
                    const resources = resolveSessionResources(binding, libraryStore);
                    const historyMessages = gatherSessionMessages(ctx, paths, sessionId, sessionObj);
                    const messages = withPendingClaimedUserMessage(historyMessages, runtime, sessionId);
                    const { lastUserMessage, lastCharMessage } = extractLastMessages(messages);
                    const recentText = messages
                        .slice(-12)
                        .map((m) => m.text)
                        .join('\n\n');
                    const scanSlice = config.worldbookScanDepth > 0
                        ? messages.slice(-Math.max(config.worldbookScanDepth, 12))
                        : messages;
                    const recentMessages = scanSlice.map((m) => ({ role: m.role, text: m.text }));
                    const variables = syncVariablesFromMessages(sessionStore, sessionId, resources.card?.initvarData ?? null, messages);
                    const memory = sessionStore.getMemory(sessionId);
                    const isZeroToolPreset = isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId));
                    const extensionInjections = deps.extensionRegistry
                        ? deps.extensionRegistry.collectEffectiveInjections(sessionId, {
                            sessionId,
                            cardId: binding.cardId,
                            writingPresetId: binding.writingPresetId,
                            variables,
                            recentMessages: messages.slice(-12),
                        })
                        : deps.extStore
                            ? deps.extStore.listPromptInjections(sessionId)
                            : undefined;
                    const assembled = buildSystemPrompt({
                        card: resources.card,
                        persona: resources.persona,
                        worldbooks: resources.worldbooks,
                        writingPreset: resources.writingPreset,
                        binding,
                        config,
                        memory,
                        variables,
                        recentText,
                        recentMessages,
                        lastUserMessage,
                        lastCharMessage,
                        isZeroToolPreset,
                        extensionInjections,
                    });
                    return assembled.cardSection;
                }
                catch (err) {
                    appendPluginLog(paths, 'ERROR', 'tavern:core prompt assembly failed', err);
                    return '';
                }
            },
        })));
        // 2. User-owned NSFW slot (order: 20000 — end of system prompt; strictly OFF unless enabled & non-empty)
        disposers.push(safeRegister(paths, 'systemPrompt:tavern:nsfw', () => systemPrompt.section({
            name: 'tavern:nsfw',
            order: 20000,
            text(context) {
                try {
                    const { sessionId, parentSessionId, sessionObj } = extractSessionIdsFromContext(context);
                    if (!sessionId)
                        return '';
                    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, parentSessionId);
                    if (!binding.enabled)
                        return '';
                    const config = libraryStore.getConfig();
                    if (!config.nsfwEnabled || !config.nsfwPrompt.trim())
                        return '';
                    const resources = resolveSessionResources(binding, libraryStore);
                    const historyMessages = gatherSessionMessages(ctx, paths, sessionId, sessionObj);
                    const messages = withPendingClaimedUserMessage(historyMessages, runtime, sessionId);
                    const { lastUserMessage, lastCharMessage } = extractLastMessages(messages);
                    const assembled = buildSystemPrompt({
                        card: resources.card,
                        persona: resources.persona,
                        worldbooks: [],
                        writingPreset: resources.writingPreset,
                        binding,
                        config,
                        memory: null,
                        variables: null,
                        recentText: '',
                        lastUserMessage,
                        lastCharMessage,
                    });
                    return assembled.nsfwSection;
                }
                catch (err) {
                    appendPluginLog(paths, 'ERROR', 'tavern:nsfw prompt assembly failed', err);
                    return '';
                }
            },
        })));
    }
    else {
        appendPluginLog(paths, 'INFO', 'Optional service systemPrompt not present; prompt sections skipped');
    }
    return () => disposeAll(disposers);
}

/**
 * Host root request-pipeline hooks:
 *  - `system-prompt/assemble` — blank DSH coding/agent sections & runtime contexts in Tavern sessions
 *  - `agent/request`          — forward imported ST preset temperature / maxTokens / native DeepSeek stop
 */
/** Sections the Tavern plugin owns outright. */
const TAVERN_SECTION_PREFIX = 'tavern:';
/** Providers handled by DSH's native DeepSeek Messages adapter (the only built-in adapter supporting `stop`). */
const NATIVE_STOP_SUPPORTED_PROVIDER_RE$1 = /^deepseek(?:-official|-account|-api-key)?$/i;
/**
 * Prompt isolation for Tavern sessions: keep section names so incumbent-update retires old text,
 * blank every non-`tavern:*` section, and clear runtime-context snapshots.
 */
function filterTavernAssembly(ctx, paths, libraryStore, sessionStore, assembly, context, loggedOnce, warnedCompleteOnce) {
    if (!isPlainObject$1(assembly))
        return assembly;
    const config = libraryStore.getConfig();
    if (!config.tavernPromptIsolation)
        return assembly;
    const { sessionId, parentSessionId } = extractSessionIdsFromContext(context);
    if (!sessionId)
        return assembly;
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, parentSessionId);
    if (!binding.enabled)
        return assembly;
    const record = assembly;
    if (!Array.isArray(record.sections))
        return assembly;
    let changed = false;
    let blockingCompleteSection = null;
    const sections = record.sections.map((section) => {
        if (!isPlainObject$1(section))
            return section;
        const name = typeof section.name === 'string' ? section.name : '';
        if (!name)
            return section;
        if (name.startsWith(TAVERN_SECTION_PREFIX))
            return section;
        if (section.complete === true && !blockingCompleteSection) {
            blockingCompleteSection = name;
        }
        if (typeof section.text === 'string' && section.text.length === 0)
            return section;
        changed = true;
        return { ...section, text: '' };
    });
    if (blockingCompleteSection &&
        !config.experimentalRequestRewrite &&
        (!warnedCompleteOnce || !warnedCompleteOnce.has(sessionId))) {
        warnedCompleteOnce?.add(sessionId);
        appendPluginLog(paths, 'WARN', `Tavern session ${sessionId} is using a DSH complete-prompt preset (section "${blockingCompleteSection}", complete=true, e.g. built-in "chat" mode); DSH 0.3.0 overwrites non-complete sections after assemble. Switch to the "standard" preset or enable experimentalRequestRewrite so Tavern prompts take effect.`);
    }
    const hasContexts = Array.isArray(record.contexts) && record.contexts.length > 0;
    if (hasContexts)
        changed = true;
    if (!changed)
        return assembly;
    if (loggedOnce && !loggedOnce.has(sessionId)) {
        loggedOnce.add(sessionId);
        appendPluginLog(paths, 'INFO', `Tavern prompt isolation applied to ${sessionId} (DSH coding sections & runtime contexts emptied)`);
    }
    return {
        ...record,
        sections,
        ...(hasContexts ? { contexts: [] } : {}),
    };
}
/**
 * Forward the imported ST preset's sampling scalars (`temperature`, `stop`, `max_tokens`)
 * to the request. Only forward `stop` to native DeepSeek routes (pi-ai throws UNSUPPORTED_OPTION).
 */
function applyPresetSampling(ctx, paths, libraryStore, sessionStore, config, payload) {
    const pluginConfig = libraryStore.getConfig();
    if (!pluginConfig.presetSamplingEnabled)
        return config;
    if (!isPlainObject$1(payload))
        return config;
    const { sessionId, parentSessionId } = extractSessionIdsFromContext(payload);
    if (!sessionId)
        return config;
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, parentSessionId);
    if (!binding.enabled)
        return config;
    const preset = resolveSessionResources(binding, libraryStore).writingPreset;
    const sampling = preset?.sampling;
    if (!sampling)
        return config;
    const next = { ...config };
    if (typeof sampling.temperature === 'number' && Number.isFinite(sampling.temperature)) {
        next.temperature = Math.min(Math.max(sampling.temperature, 0), 2);
    }
    if (typeof sampling.maxTokens === 'number' && Number.isFinite(sampling.maxTokens) && sampling.maxTokens > 0) {
        next.maxTokens = Math.round(sampling.maxTokens);
    }
    const provider = typeof config.provider === 'string' ? config.provider : '';
    if (Array.isArray(sampling.stop) &&
        sampling.stop.length > 0 &&
        NATIVE_STOP_SUPPORTED_PROVIDER_RE$1.test(provider)) {
        next.stop = sampling.stop.slice(0, 4);
    }
    return next;
}
/**
 * Register request-pipeline hooks on the HOST root context.
 */
function registerRequestPipelineHooks(ctx, deps) {
    const { paths, libraryStore, sessionStore } = deps;
    const disposers = [];
    const loggedIsolation = new Set();
    const warnedComplete = new Set();
    const eventCtx = ctx;
    if (!eventCtx || typeof eventCtx.on !== 'function')
        return () => { };
    disposers.push(safeRegister(paths, 'event:system-prompt/assemble', () => eventCtx.on('system-prompt/assemble', async (assembly, context, next) => {
        const delegate = typeof next === 'function' ? next : async () => assembly;
        const result = await delegate();
        try {
            return filterTavernAssembly(ctx, paths, libraryStore, sessionStore, result, context, loggedIsolation, warnedComplete);
        }
        catch (err) {
            appendPluginLog(paths, 'WARN', 'system-prompt/assemble isolation failed', err);
            return result;
        }
    }, { prepend: true })));
    disposers.push(safeRegister(paths, 'event:agent/request', () => eventCtx.on('agent/request', async (payload, next) => {
        const delegate = typeof next === 'function' ? next : async () => ({});
        const config = await delegate();
        try {
            return applyPresetSampling(ctx, paths, libraryStore, sessionStore, config, payload);
        }
        catch (err) {
            appendPluginLog(paths, 'WARN', 'agent/request sampling override failed', err);
            return config;
        }
    })));
    return () => disposeAll(disposers);
}

/**
 * Layer 3 — Read-only DSH Provider & Credentials Inspector.
 *
 * Parses `<dshHome>/settings.yaml` and `<dshHome>/.credentials.yaml` without external YAML deps.
 * SECURITY INVARIANT: `listDshProviders()` NEVER exposes raw API keys to browser clients;
 * `resolveProviderCredentials()` is host-only (used exclusively by `summary-service.ts`).
 */
const DEFAULT_BASE_URLS = {
    deepseek: 'https://api.deepseek.com',
    'opencode-go': 'https://opencode.ai/zen/go/v1',
    openai: 'https://api.openai.com/v1',
    openrouter: 'https://openrouter.ai/api/v1',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
};
const DEFAULT_MODELS = {
    deepseek: ['deepseek-chat', 'deepseek-reasoner'],
    'opencode-go': ['deepseek-v4-flash'],
};
function unquote(s) {
    const t = s.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
        return t.slice(1, -1);
    }
    return t;
}
/** Minimal zero-dependency parser for flow-style YAML (`{ ... }`, `[ ... ]`, scalars). */
function parseFlowYaml(raw) {
    let i = 0;
    const skipWs = () => {
        while (i < raw.length && /\s/.test(raw[i]))
            i++;
    };
    const parseValue = () => {
        skipWs();
        const ch = raw[i];
        if (ch === '{')
            return parseMap();
        if (ch === '[')
            return parseArray();
        return parseScalar();
    };
    const parseQuoted = (q) => {
        i++; // skip opening quote
        let out = '';
        while (i < raw.length && raw[i] !== q) {
            if (raw[i] === '\\' && q === '"' && i + 1 < raw.length) {
                out += raw[++i];
            }
            else {
                out += raw[i];
            }
            i++;
        }
        if (raw[i] === q)
            i++;
        return out;
    };
    const parseScalar = () => {
        skipWs();
        const ch = raw[i];
        if (ch === '"' || ch === "'")
            return parseQuoted(ch);
        let out = '';
        while (i < raw.length && !/[,\]}]/.test(raw[i])) {
            out += raw[i];
            i++;
        }
        const trimmed = out.trim();
        if (trimmed === '')
            return undefined;
        if (trimmed === 'true')
            return true;
        if (trimmed === 'false')
            return false;
        if (trimmed === 'null' || trimmed === '~')
            return null;
        if (/^-?\d+(?:\.\d+)?$/.test(trimmed))
            return Number(trimmed);
        return unquote(trimmed);
    };
    const parseMap = () => {
        i++; // skip {
        const obj = {};
        skipWs();
        while (i < raw.length && raw[i] !== '}') {
            skipWs();
            let key = '';
            if (raw[i] === '"' || raw[i] === "'") {
                key = parseQuoted(raw[i]);
            }
            else {
                while (i < raw.length && raw[i] !== ':' && !/[,\s}]/.test(raw[i])) {
                    key += raw[i];
                    i++;
                }
            }
            skipWs();
            if (raw[i] === ':')
                i++;
            else
                break;
            const val = parseValue();
            if (key.trim() && val !== undefined)
                obj[key.trim()] = val;
            skipWs();
            if (raw[i] === ',') {
                i++;
                continue;
            }
            if (raw[i] === '}')
                break;
        }
        if (raw[i] === '}')
            i++;
        return obj;
    };
    const parseArray = () => {
        i++; // skip [
        const arr = [];
        skipWs();
        while (i < raw.length && raw[i] !== ']') {
            const val = parseValue();
            if (val !== undefined)
                arr.push(val);
            skipWs();
            if (raw[i] === ',') {
                i++;
                continue;
            }
            if (raw[i] === ']')
                break;
        }
        if (raw[i] === ']')
            i++;
        return arr;
    };
    try {
        return parseValue();
    }
    catch {
        return {};
    }
}
function extractBalancedBraces(text) {
    const open = text.indexOf('{');
    if (open < 0)
        return null;
    let depth = 0;
    let quote = null;
    for (let i = open; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            if (ch === '\\' && quote === '"')
                i++;
            else if (ch === quote)
                quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
        }
        else if (ch === '{') {
            depth++;
        }
        else if (ch === '}') {
            depth--;
            if (depth === 0)
                return text.slice(open, i + 1);
        }
    }
    return null;
}
function extractModelIds(rawModels) {
    if (!Array.isArray(rawModels))
        return [];
    const ids = [];
    for (const item of rawModels) {
        if (typeof item === 'string' && item.trim()) {
            ids.push(item.trim());
        }
        else if (item && typeof item === 'object') {
            const rec = item;
            const id = rec.id ?? rec.model ?? rec.name;
            if (typeof id === 'string' && id.trim())
                ids.push(id.trim());
        }
    }
    return Array.from(new Set(ids));
}
/** Parse block-indented `providers:` YAML fallback when flow `{}` is not used. */
function parseBlockProviders(section) {
    const out = {};
    const lines = section.replace(/\r\n/g, '\n').split('\n');
    const provLineIdx = lines.findIndex((l) => /^\s*providers\s*:\s*$/.test(l));
    if (provLineIdx < 0)
        return out;
    const baseIndent = lines[provLineIdx].length - lines[provLineIdx].trimStart().length;
    let currentId = null;
    let entryIndent = -1;
    let inModels = false;
    for (let idx = provLineIdx + 1; idx < lines.length; idx++) {
        const raw = lines[idx];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        const indent = raw.length - raw.trimStart().length;
        if (indent <= baseIndent)
            break;
        if (entryIndent < 0 || indent === entryIndent) {
            const m = /^([^:]+):\s*$/.exec(trimmed);
            if (m?.[1]) {
                entryIndent = indent;
                currentId = unquote(m[1]);
                out[currentId] = { models: [] };
                inModels = false;
            }
            continue;
        }
        if (!currentId)
            continue;
        const cur = out[currentId];
        if (inModels && trimmed.startsWith('-')) {
            const itemText = trimmed.slice(1).trim();
            const idMatch = /\bid\s*:\s*([^\s,}]+)/.exec(itemText);
            const val = idMatch?.[1] ? unquote(idMatch[1]) : unquote(itemText);
            if (val && !val.includes(':')) {
                cur.models.push(val);
            }
            continue;
        }
        const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
        if (kv?.[1]) {
            const key = kv[1];
            const val = (kv[2] ?? '').trim();
            if (key === 'models') {
                inModels = val === '';
                if (val.startsWith('[')) {
                    const parsed = parseFlowYaml(val);
                    if (Array.isArray(parsed))
                        cur.models = extractModelIds(parsed);
                }
            }
            else {
                inModels = false;
                cur[key] = unquote(val);
            }
        }
    }
    return out;
}
function readProvidersFromSettings(settingsFile) {
    let text;
    try {
        text = fs.readFileSync(settingsFile, 'utf8');
    }
    catch {
        return {};
    }
    const piIdx = text.indexOf('llm-pi-ai:');
    const section = piIdx >= 0 ? text.slice(piIdx) : text;
    const provIdx = section.indexOf('providers:');
    if (provIdx < 0)
        return {};
    const afterProv = section.slice(provIdx + 'providers:'.length);
    const trimmedAfter = afterProv.trimStart();
    if (trimmedAfter.startsWith('{')) {
        const braceBlock = extractBalancedBraces(trimmedAfter);
        if (braceBlock) {
            const parsed = parseFlowYaml(braceBlock);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed;
            }
        }
    }
    return parseBlockProviders(section);
}
function readCredentialsMap(credentialsFile) {
    const refs = {};
    let text;
    try {
        text = fs.readFileSync(credentialsFile, 'utf8');
    }
    catch {
        return refs;
    }
    let inRefs = false;
    for (const rawLine of text.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#'))
            continue;
        if (trimmed === 'refs:') {
            inRefs = true;
            continue;
        }
        // Exit refs block if a new top-level key begins
        if (inRefs && rawLine.length > 0 && !/^\s/.test(rawLine)) {
            inRefs = false;
        }
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx <= 0)
            continue;
        const key = trimmed.slice(0, colonIdx).trim();
        const val = unquote(trimmed.slice(colonIdx + 1));
        if ((inRefs || /^[A-Z0-9_]+$/.test(key)) && key && val) {
            refs[key] = val;
        }
    }
    return refs;
}
function resolveSecret(apiKeyEnv, creds) {
    if (!apiKeyEnv)
        return '';
    const envVal = process.env[apiKeyEnv];
    if (typeof envVal === 'string' && envVal.trim())
        return envVal.trim();
    return creds[apiKeyEnv] ?? '';
}
function collectRawProviders(paths) {
    const rawMap = readProvidersFromSettings(paths.settingsFile);
    const entries = [];
    const seen = new Set();
    const push = (entry) => {
        if (!entry.id || seen.has(entry.id))
            return;
        seen.add(entry.id);
        entries.push(entry);
    };
    for (const [id, cfg] of Object.entries(rawMap)) {
        if (!cfg || typeof cfg !== 'object')
            continue;
        const baseUrl = String(cfg.baseURL ?? cfg.baseUrl ?? DEFAULT_BASE_URLS[id] ?? '').trim();
        const apiKeyEnv = String(cfg.apiKeyEnv ?? '').trim();
        const parsedModels = extractModelIds(cfg.models);
        const models = parsedModels.length > 0 ? parsedModels : (DEFAULT_MODELS[id] ?? []);
        const name = String(cfg.displayName ?? cfg.name ?? id).trim() || id;
        push({ id, name, baseUrl, apiKeyEnv, models });
    }
    // Built-in DeepSeek official fallback provider
    push({
        id: 'deepseek',
        name: 'DeepSeek 官方',
        baseUrl: DEFAULT_BASE_URLS.deepseek,
        apiKeyEnv: 'DEEPSEEK_API_KEY',
        models: DEFAULT_MODELS.deepseek,
    });
    return entries;
}
/**
 * List configured DSH LLM providers safely for the client UI.
 * NEVER returns raw API keys — only `hasKey: boolean`.
 */
function listDshProviders(paths) {
    const creds = readCredentialsMap(paths.credentialsFile);
    return collectRawProviders(paths).map((entry) => ({
        id: entry.id,
        name: entry.name,
        baseUrl: entry.baseUrl,
        models: entry.models,
        hasKey: resolveSecret(entry.apiKeyEnv, creds).length > 0,
    }));
}
/**
 * Host-only secret resolution for a specific DSH provider ID.
 * NEVER serialize the returned object into an HTTP response!
 */
function resolveProviderCredentials(paths, providerId) {
    const creds = readCredentialsMap(paths.credentialsFile);
    const providers = collectRawProviders(paths);
    const target = providerId
        ? providers.find((p) => p.id === providerId)
        : providers.find((p) => resolveSecret(p.apiKeyEnv, creds).length > 0) ?? providers[0];
    if (!target)
        return null;
    const apiKey = resolveSecret(target.apiKeyEnv, creds);
    return {
        id: target.id,
        name: target.name,
        baseUrl: target.baseUrl,
        apiKey,
        defaultModel: target.models[0] ?? 'deepseek-chat',
    };
}

/**
 * Layer 3 — Plot Memory Summarization Service.
 *
 * Uses Node 20+/24 native `fetch()` with AbortSignal timeout (45s) — zero `node:http`/`https`
 * imports (permanently fixes issue #21).
 * Reads recent text-only messages from DSH session logs, calls OpenAI-compatible
 * `/chat/completions`, sanitizes output via `sanitizeModelOutput`, and persists to `SessionStore`.
 */
const SUMMARY_TIMEOUT_MS = 45_000;
const MAX_TRANSCRIPT_CHARS = 24_000;
function resolveChatCompletionsUrl$1(rawBaseUrl) {
    const cleaned = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(cleaned)) {
        throw new Error('摘要 LLM 接口地址无效（必须以 http:// 或 https:// 开头）');
    }
    if (/\/chat\/completions$/i.test(cleaned)) {
        return cleaned;
    }
    if (/\/v\d+(?:beta\d*)?$/i.test(cleaned) || /\/openai$/i.test(cleaned)) {
        return `${cleaned}/chat/completions`;
    }
    return `${cleaned}/v1/chat/completions`;
}
const DEFAULT_SUMMARY_SYSTEM_PROMPT = [
    '你是角色扮演（RP）剧情记忆整理助手。',
    '请将提供的对话片段提炼为一段紧凑、客观、可直接用于后续剧情延续的中文前情提要（150~400字）。',
    '要求：',
    '1. 保留关键人物、地点、事件转折、人物关系/好感变化、重要约定与未解伏笔。',
    '2. 忽略状态栏代码、HTML 标签、变量指令、工具输出与寒暄废话。',
    '3. 只输出提要正文，不要添加标题、客套话或免责声明。',
].join('\n');
function buildSummaryMessages(transcript, existingMemories, customPrompt) {
    const existingBlock = existingMemories.length > 0
        ? `\n已有前情记忆（避免重复记录相同信息）：\n${existingMemories.slice(-6).map((m, i) => `${i + 1}. ${m}`).join('\n')}\n`
        : '';
    const systemPrompt = typeof customPrompt === 'string' && customPrompt.trim()
        ? customPrompt.trim()
        : DEFAULT_SUMMARY_SYSTEM_PROMPT;
    return [
        {
            role: 'system',
            content: systemPrompt,
        },
        {
            role: 'user',
            content: `${existingBlock}请总结以下新增对话内容：\n\n${transcript}`,
        },
    ];
}
function extractCompletionContent(payload) {
    if (!payload || typeof payload !== 'object')
        return '';
    const rec = payload;
    const choices = Array.isArray(rec.choices) ? rec.choices : [];
    const first = choices[0] && typeof choices[0] === 'object' ? choices[0] : null;
    if (!first)
        return '';
    const msg = first.message && typeof first.message === 'object' ? first.message : null;
    if (typeof msg?.content === 'string')
        return msg.content;
    if (Array.isArray(msg?.content)) {
        return msg.content
            .map((part) => (part && typeof part === 'object' && typeof part.text === 'string'
            ? String(part.text)
            : ''))
            .join('\n');
    }
    if (typeof first.text === 'string')
        return first.text;
    return '';
}
async function summarizeSessionMemory(paths, libraryStore, sessionStore, sessionId, opts = {}) {
    if (opts.signal?.aborted) {
        throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error('摘要请求已取消');
    }
    const config = libraryStore.getConfig();
    const llmCfg = config.summaryLlm;
    let baseUrl = '';
    let apiKey = '';
    let model = '';
    if (llmCfg.mode === 'custom') {
        baseUrl = llmCfg.baseUrl.trim();
        apiKey = llmCfg.apiKey.trim();
        model = llmCfg.model.trim() || 'deepseek-chat';
    }
    else {
        const resolved = resolveProviderCredentials(paths, llmCfg.providerId);
        if (!resolved) {
            throw new Error('未找到可用的 DSH 模型连接，请先在设置中选择摘要 LLM 提供商或改用自定义接口。');
        }
        baseUrl = resolved.baseUrl;
        apiKey = resolved.apiKey;
        model = llmCfg.model.trim() || resolved.defaultModel || 'deepseek-chat';
    }
    if (!baseUrl) {
        throw new Error('摘要 LLM 未配置接口地址（baseUrl）。');
    }
    if (!apiKey) {
        throw new Error('摘要 LLM 未配置有效的 API Key（请检查 DSH 凭据或自定义密钥）。');
    }
    const allMessages = opts.messages ?? readSessionTextMessages(paths.sessionsRoot, sessionId);
    if (allMessages.length === 0) {
        throw new Error('当前会话暂无可供总结的文本对话记录。');
    }
    const memory = sessionStore.getMemory(sessionId);
    const maxMsgs = Math.min(Math.max(opts.maxMessages ?? 40, 4), 100);
    const unsummarized = allMessages.filter((m) => m.floor > memory.lastSummarizedFloor);
    const selected = (unsummarized.length > 0 ? unsummarized : allMessages).slice(-maxMsgs);
    const latestFloor = selected[selected.length - 1]?.floor ?? memory.lastSummarizedFloor;
    let transcript = selected
        .map((m) => `${m.role === 'user' ? '玩家' : '角色'}：${m.text}`)
        .join('\n\n');
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
        transcript = transcript.slice(-MAX_TRANSCRIPT_CHARS);
    }
    const endpoint = resolveChatCompletionsUrl$1(baseUrl);
    const messages = buildSummaryMessages(transcript, memory.items.map((item) => item.content), llmCfg.customPrompt);
    const timeoutSignal = AbortSignal.timeout(SUMMARY_TIMEOUT_MS);
    const requestSignal = opts.signal
        ? AbortSignal.any([timeoutSignal, opts.signal])
        : timeoutSignal;
    const doFetch = opts.fetchImpl ?? fetch;
    const response = await doFetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            messages,
            temperature: 0.3,
            max_tokens: 900,
        }),
        signal: requestSignal,
    });
    if (!response.ok) {
        let errBody = '';
        try {
            errBody = (await response.text()).slice(0, 300);
        }
        catch {
            // ignore body read error
        }
        throw new Error(`摘要 LLM 请求失败（HTTP ${response.status}）${errBody ? `：${errBody}` : ''}`);
    }
    const jsonPayload = await response.json();
    if (opts.signal?.aborted) {
        throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error('摘要请求已取消');
    }
    const rawSummary = extractCompletionContent(jsonPayload);
    const cleaned = sanitizeModelOutput(rawSummary, 4000);
    if (!cleaned) {
        throw new Error('摘要 LLM 返回内容为空。');
    }
    const { item, memory: updatedMemory } = sessionStore.addMemoryItem(sessionId, cleaned, 'summary', latestFloor);
    return { added: item, memory: updatedMemory };
}
/**
 * Consolidate older memory items into a single compact chronicle item while preserving
 * the newest `keepLatest` entries untouched.
 */
async function compactSessionMemories(paths, libraryStore, sessionStore, sessionId, opts = {}) {
    if (opts.signal?.aborted) {
        throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error('记忆合并请求已取消');
    }
    const memory = sessionStore.getMemory(sessionId);
    const keepLatest = Math.min(Math.max(Math.floor(opts.keepLatest ?? 2), 0), 20);
    const compactCount = memory.items.length - keepLatest;
    if (compactCount < 2) {
        throw new Error(`至少需要 2 条待合并的旧记忆（当前共 ${memory.items.length} 条，保留最新 ${keepLatest} 条）。`);
    }
    const config = libraryStore.getConfig();
    const llmCfg = config.summaryLlm;
    let baseUrl = '';
    let apiKey = '';
    let model = '';
    if (llmCfg.mode === 'custom') {
        baseUrl = llmCfg.baseUrl.trim();
        apiKey = llmCfg.apiKey.trim();
        model = llmCfg.model.trim() || 'deepseek-chat';
    }
    else {
        const resolved = resolveProviderCredentials(paths, llmCfg.providerId);
        if (!resolved) {
            throw new Error('未找到可用的 DSH 模型连接，请先配置摘要 LLM 提供商或改用自定义接口。');
        }
        baseUrl = resolved.baseUrl;
        apiKey = resolved.apiKey;
        model = llmCfg.model.trim() || resolved.defaultModel || 'deepseek-chat';
    }
    if (!baseUrl)
        throw new Error('摘要 LLM 未配置接口地址（baseUrl）。');
    if (!apiKey)
        throw new Error('摘要 LLM 未配置有效的 API Key。');
    const toCompact = memory.items.slice(0, compactCount);
    const keptTail = memory.items.slice(compactCount);
    const joined = toCompact.map((item, i) => `${i + 1}. ${item.content}`).join('\n\n');
    const endpoint = resolveChatCompletionsUrl$1(baseUrl);
    const timeoutSignal = AbortSignal.timeout(SUMMARY_TIMEOUT_MS);
    const requestSignal = opts.signal ? AbortSignal.any([timeoutSignal, opts.signal]) : timeoutSignal;
    const doFetch = opts.fetchImpl ?? fetch;
    const response = await doFetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            messages: [
                {
                    role: 'system',
                    content: '你是角色扮演长期记忆合并助手。请将多条前情提要按时间顺序合并压缩为一条连贯、去重、信息密度高的中文剧情总览（250~600字），保留所有关键人物、关系变化、核心物品与未解伏笔，不要输出标题或客套话。',
                },
                {
                    role: 'user',
                    content: `请合并以下 ${toCompact.length} 条历史记忆：\n\n${joined}`,
                },
            ],
            temperature: 0.25,
            max_tokens: 1100,
        }),
        signal: requestSignal,
    });
    if (!response.ok) {
        let errBody = '';
        try {
            errBody = (await response.text()).slice(0, 300);
        }
        catch {
            // ignore
        }
        throw new Error(`记忆合并 LLM 请求失败（HTTP ${response.status}）${errBody ? `：${errBody}` : ''}`);
    }
    const jsonPayload = await response.json();
    const rawCompact = extractCompletionContent(jsonPayload);
    const cleaned = sanitizeModelOutput(rawCompact, 6000);
    if (!cleaned) {
        throw new Error('记忆合并 LLM 返回内容为空。');
    }
    const mergedItem = {
        id: `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        content: cleaned,
        source: 'summary',
        createdAt: Date.now(),
    };
    const updatedMemory = sessionStore.updateMemory(sessionId, [mergedItem, ...keptTail], memory.lastSummarizedFloor);
    return {
        compactedCount: toCompact.length,
        added: mergedItem,
        memory: updatedMemory,
    };
}

/**
 * Session & agent lifecycle hooks mounted on the host root context:
 *  - `session/created`      — automatic binding/memory/variables inheritance on forked sessions
 *  - `agent/inbox/claimed`  — captures current turn's user input before `systemPrompt.assemble`
 *  - `agent/pre-step`       — rebaselines system prompt on binding edits & isolates AGENTS.md/skills
 *  - `session/event`        — cleans up pending text & runs non-blocking background `autoSummary`
 */
const AUTO_SUMMARY_RETRY_COOLDOWN_MS = 60_000;
function registerSessionLifecycleHooks(ctx, deps) {
    const { paths, libraryStore, sessionStore } = deps;
    const runtime = getHookRuntimeState(sessionStore);
    const disposers = [];
    const inFlightSummaries = new Set();
    const activeControllers = new Map();
    const failureCooldowns = new Map();
    let disposed = false;
    const eventCtx = ctx;
    if (eventCtx && typeof eventCtx.on === 'function') {
        // A. Auto-inherit binding/memory/variables immediately when DSH forks a seeded session
        disposers.push(safeRegister(paths, 'event:session/created', () => eventCtx.on('session/created', (session) => {
            if (disposed || !isPlainObject$1(session))
                return;
            try {
                const header = isPlainObject$1(session.header) ? session.header : null;
                const isSeeded = header?.isSeeded === true || session.isSeeded === true;
                const sid = typeof session.id === 'string' && session.id.trim()
                    ? session.id.trim()
                    : typeof header?.id === 'string'
                        ? header.id.trim()
                        : '';
                if (!isSeeded || !sid)
                    return;
                const inherited = tryInheritForkedSession(ctx, paths, sessionStore, libraryStore, sid, session);
                if (inherited) {
                    appendPluginLog(paths, 'INFO', `Inherited Tavern binding/state onto forked session ${sid} (card=${inherited.cardId ?? 'none'})`);
                }
                deps.extensionRegistry?.emit('session:created', {
                    sessionId: sid,
                    isSeeded,
                    inherited: Boolean(inherited),
                });
            }
            catch (err) {
                appendPluginLog(paths, 'WARN', 'session/created fork inheritance check failed', err);
            }
        })));
        // B. Capture claimed user input BEFORE systemPrompt.assemble() so worldbook keywords trigger on the exact turn
        disposers.push(safeRegister(paths, 'event:agent/inbox/claimed', () => eventCtx.on('agent/inbox/claimed', (arg) => {
            if (disposed || !isPlainObject$1(arg))
                return;
            try {
                const agentObj = isPlainObject$1(arg.agent) ? arg.agent : null;
                const sessionObj = agentObj && isPlainObject$1(agentObj.session) ? agentObj.session : null;
                const header = sessionObj && isPlainObject$1(sessionObj.header) ? sessionObj.header : null;
                const sidRaw = sessionObj?.id ?? header?.id ?? agentObj?.id ?? arg.sessionId ?? '';
                const sessionId = typeof sidRaw === 'string' ? sidRaw.trim() : '';
                if (!sessionId)
                    return;
                const msg = isPlainObject$1(arg.message) ? arg.message : null;
                if (!msg)
                    return;
                const source = isPlainObject$1(msg.source) ? msg.source : null;
                const sourceKind = typeof source?.kind === 'string' ? source.kind : '';
                if (isSkippedUserSourceKind(sourceKind)) {
                    return;
                }
                const text = extractTextBlocks(msg.content);
                if (text) {
                    runtime.pendingClaimedBySession.set(sessionId, { text, at: Date.now() });
                    deps.requestTraceStore?.dismissDiagnostic(sessionId);
                }
            }
            catch {
                // Non-fatal
            }
        })));
        // C. Request a fresh request series ONLY when Tavern binding/config changed or duplicate system nodes exist.
        disposers.push(safeRegister(paths, 'event:agent/pre-step', () => eventCtx.on('agent/pre-step', async (stepCtx, next) => {
            const invokeNext = typeof next === 'function'
                ? next
                : async () => ({ kind: 'enter', messages: [] });
            if (disposed || !isPlainObject$1(stepCtx)) {
                return invokeNext();
            }
            let needsRebaseline = false;
            try {
                const { sessionId, parentSessionId, sessionObj } = extractSessionIdsFromContext(stepCtx);
                if (sessionId) {
                    if (Array.isArray(stepCtx.messages) && !runtime.pendingClaimedBySession.has(sessionId)) {
                        for (let i = stepCtx.messages.length - 1; i >= 0; i--) {
                            const m = stepCtx.messages[i];
                            if (!isPlainObject$1(m))
                                continue;
                            const src = isPlainObject$1(m.source) ? m.source : null;
                            const sk = typeof src?.kind === 'string' ? src.kind : '';
                            if (isSkippedUserSourceKind(sk)) {
                                continue;
                            }
                            const txt = extractTextBlocks(m.content);
                            if (txt) {
                                runtime.pendingClaimedBySession.set(sessionId, { text: txt, at: Date.now() });
                                break;
                            }
                        }
                    }
                    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, parentSessionId);
                    const config = libraryStore.getConfig();
                    const stamp = computeBindingPromptStamp(binding, config);
                    const prevStamp = runtime.lastAppliedPromptStamp.get(sessionId);
                    const sysInfo = inspectExistingSystemNodes(sessionObj);
                    if (sysInfo.total > 0 &&
                        ((prevStamp !== undefined && prevStamp !== stamp) ||
                            (prevStamp === undefined &&
                                binding.updatedAt > 0 &&
                                binding.updatedAt > sysInfo.latestTime) ||
                            (binding.enabled && sysInfo.legacyNonEmpty >= 2))) {
                        needsRebaseline = true;
                    }
                    runtime.lastAppliedPromptStamp.set(sessionId, stamp);
                    if (binding.enabled) {
                        deps.extensionRegistry?.emit('turn:before', {
                            sessionId,
                            cardId: binding.cardId,
                            writingPresetId: binding.writingPresetId,
                        });
                    }
                }
            }
            catch (err) {
                appendPluginLog(paths, 'WARN', 'agent/pre-step prompt-stamp check failed', err);
            }
            const decision = await invokeNext();
            if (needsRebaseline && isPlainObject$1(decision) && decision.kind === 'enter') {
                return { ...decision, startsRequestSeries: true };
            }
            return decision;
        })));
        // D. Prompt isolation: drop workspace AGENTS.md and skill catalog from the admitted batch in Tavern sessions.
        disposers.push(safeRegister(paths, 'event:agent/pre-step:isolation', () => eventCtx.on('agent/pre-step', async (stepCtx, next) => {
            const invokeNext = typeof next === 'function'
                ? next
                : async () => ({ kind: 'enter', messages: [] });
            const decision = await invokeNext();
            try {
                if (disposed || !isPlainObject$1(decision) || decision.kind !== 'enter')
                    return decision;
                const config = libraryStore.getConfig();
                if (!config.tavernPromptIsolation)
                    return decision;
                const { sessionId, parentSessionId } = extractSessionIdsFromContext(stepCtx);
                if (!sessionId)
                    return decision;
                const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, parentSessionId);
                if (!binding.enabled)
                    return decision;
                const messages = Array.isArray(decision.messages) ? decision.messages : [];
                const kept = messages.filter((m) => !isDroppedContextMessage(m));
                if (kept.length === messages.length)
                    return decision;
                return { ...decision, messages: kept };
            }
            catch (err) {
                appendPluginLog(paths, 'WARN', 'agent/pre-step isolation filter failed', err);
                return decision;
            }
        }, { prepend: true })));
        // E. Turn-end cleanup & non-blocking background auto-summary
        disposers.push(safeRegister(paths, 'event:session/event', () => eventCtx.on('session/event', (arg1, arg2) => {
            if (disposed)
                return;
            try {
                let subjectObj = null;
                let eventObj = null;
                if (isPlainObject$1(arg2)) {
                    subjectObj = isPlainObject$1(arg1) ? arg1 : null;
                    eventObj = arg2;
                }
                else if (isPlainObject$1(arg1)) {
                    eventObj = arg1;
                    if (isPlainObject$1(arg1.session)) {
                        subjectObj = arg1.session;
                    }
                }
                if (!eventObj || eventObj.type !== 'turn/end')
                    return;
                const eventData = isPlainObject$1(eventObj.data) ? eventObj.data : null;
                const subjectHeader = subjectObj && isPlainObject$1(subjectObj.header) ? subjectObj.header : null;
                const sidRaw = subjectObj?.id ??
                    subjectHeader?.id ??
                    eventObj.sessionId ??
                    eventData?.sessionId ??
                    '';
                const sessionId = typeof sidRaw === 'string' ? sidRaw.trim() : '';
                if (!sessionId)
                    return;
                runtime.pendingClaimedBySession.delete(sessionId);
                const rawReason = eventData?.reason ?? eventObj.reason;
                const parentRaw = subjectHeader?.parentSession ??
                    subjectHeader?.parentSessionId ??
                    subjectHeader?.parentId ??
                    subjectObj?.parentSession ??
                    subjectObj?.parentSessionId ??
                    eventObj.parentSession ??
                    eventObj.parentSessionId ??
                    null;
                const parentSessionId = typeof parentRaw === 'string' && parentRaw.trim() ? parentRaw.trim() : null;
                const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, parentSessionId);
                // Record turn/end stream diagnostic fallback (or clear banner on user abort)
                if (binding.enabled && deps.requestTraceStore) {
                    try {
                        const recent = deps.requestTraceStore.getLatestDiagnostic(sessionId);
                        const isFreshStreamDiag = recent !== null &&
                            recent.source === 'llm-stream' &&
                            Date.now() - recent.timestamp < 5_000;
                        if (isUserAbortReason(rawReason)) {
                            deps.requestTraceStore.recordDiagnostic(classifyStreamOutcome({
                                sessionId,
                                source: 'turn-end',
                                turnEndReason: rawReason,
                                emittedChars: isFreshStreamDiag ? recent.emittedChars : 0,
                                durationMs: isFreshStreamDiag ? recent.durationMs : 0,
                                provider: isFreshStreamDiag ? recent.provider : undefined,
                                model: isFreshStreamDiag ? recent.model : undefined,
                            }));
                        }
                        else {
                            const turnDiag = classifyStreamOutcome({
                                sessionId,
                                source: 'turn-end',
                                turnEndReason: rawReason,
                            });
                            if (!isFreshStreamDiag || (!recent.isAbnormal && turnDiag.isAbnormal)) {
                                deps.requestTraceStore.recordDiagnostic(turnDiag);
                            }
                        }
                    }
                    catch {
                        // Non-fatal diagnostic tracking
                    }
                }
                if (!isSummarizableTurnEndReason(rawReason))
                    return;
                // Decay TTL-bounded extension prompt injections (e.g. one-shot director events) & notify extensions
                if (binding.enabled) {
                    try {
                        const decayed = deps.extStore?.decaySessionPromptInjections(sessionId);
                        if (decayed && decayed.removedKeys.length > 0) {
                            deps.extensionRegistry?.emit('prompt:injections-changed', {
                                sessionId,
                                injections: decayed.remaining,
                                removedKeys: decayed.removedKeys,
                            });
                        }
                        deps.extensionRegistry?.emit('turn:after', {
                            sessionId,
                            reason: rawReason,
                        });
                    }
                    catch {
                        // Non-fatal extension lifecycle hook
                    }
                }
                if (inFlightSummaries.has(sessionId))
                    return;
                const lastFailureAt = failureCooldowns.get(sessionId);
                if (lastFailureAt !== undefined &&
                    Date.now() - lastFailureAt < AUTO_SUMMARY_RETRY_COOLDOWN_MS) {
                    return;
                }
                if (!binding.enabled)
                    return;
                const config = libraryStore.getConfig();
                if (config.summaryLlm?.autoSummary !== true)
                    return;
                const rawInterval = Number(config.summaryLlm.autoSummaryInterval);
                const interval = Math.max(1, Math.round(Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : 20));
                const controller = new AbortController();
                inFlightSummaries.add(sessionId);
                activeControllers.set(sessionId, controller);
                void (async () => {
                    try {
                        if (disposed || controller.signal.aborted)
                            return;
                        const sessionsSvc = getCtxService(ctx, 'sessions');
                        let flushTarget = subjectObj;
                        if (!flushTarget && sessionsSvc && typeof sessionsSvc.get === 'function') {
                            try {
                                flushTarget = sessionsSvc.get(sessionId);
                            }
                            catch {
                                // ignore optional lookup error
                            }
                        }
                        if (flushTarget && sessionsSvc && typeof sessionsSvc.flush === 'function') {
                            try {
                                await sessionsSvc.flush(flushTarget);
                            }
                            catch {
                                // Non-fatal: continue with available on-disk session log
                            }
                        }
                        if (disposed || controller.signal.aborted)
                            return;
                        const diskMessages = readSessionTextMessages(paths.sessionsRoot, sessionId);
                        const messages = diskMessages.length > 0
                            ? diskMessages
                            : extractMessagesFromLiveSession(ctx, sessionId, subjectObj);
                        if (messages.length === 0)
                            return;
                        const memory = sessionStore.getMemory(sessionId);
                        let unsummarizedAssistantCount = 0;
                        for (const msg of messages) {
                            if (msg.role === 'assistant' && msg.floor > memory.lastSummarizedFloor) {
                                unsummarizedAssistantCount++;
                            }
                        }
                        if (unsummarizedAssistantCount < interval)
                            return;
                        if (disposed || controller.signal.aborted)
                            return;
                        const result = await summarizeSessionMemory(paths, libraryStore, sessionStore, sessionId, {
                            signal: controller.signal,
                            messages,
                        });
                        failureCooldowns.delete(sessionId);
                        appendPluginLog(paths, 'INFO', `Auto-summary completed for ${sessionId} (floor=${result.memory.lastSummarizedFloor}, items=${result.memory.items.length})`);
                    }
                    catch (err) {
                        if (disposed || controller.signal.aborted)
                            return;
                        failureCooldowns.set(sessionId, Date.now());
                        appendPluginLog(paths, 'WARN', `Auto-summary failed for ${sessionId}`, err);
                    }
                    finally {
                        inFlightSummaries.delete(sessionId);
                        if (activeControllers.get(sessionId) === controller) {
                            activeControllers.delete(sessionId);
                        }
                    }
                })();
            }
            catch (err) {
                appendPluginLog(paths, 'WARN', 'session/event auto-summary hook failed', err);
            }
        })));
    }
    return () => {
        if (disposed)
            return;
        disposed = true;
        for (const controller of activeControllers.values()) {
            try {
                controller.abort(new Error('Tavern plugin disposed'));
            }
            catch {
                // ignore abort errors
            }
        }
        activeControllers.clear();
        inFlightSummaries.clear();
        failureCooldowns.clear();
        disposeAll(disposers);
    };
}

/**
 * Layer 3 — Shared HTTP envelope, body parsing, validation & route dependencies.
 */
const MAX_BODY_DEFAULT = 2 * 1024 * 1024; // 2 MB
const MAX_BODY_CARD_IMPORT = 48 * 1024 * 1024; // 48 MB (supports up to ~35 MB base64 PNG cards)
const MAX_BODY_BUNDLE_IMPORT = 64 * 1024 * 1024; // 64 MB
const MAX_AVATAR_BYTES = 3 * 1024 * 1024; // 3 MB cap for inline data URL avatar (covers typical Discord PNG cards)
class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
function sendJson(res, status, payload) {
    if (res.writableEnded)
        return;
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(body, 'utf8')),
        'Cache-Control': 'no-store',
    });
    res.end(body);
}
function sendOk(res, data, status = 200) {
    sendJson(res, status, { ok: true, data });
}
function sendErr(res, status, error) {
    sendJson(res, status, { ok: false, error });
}
const BODY_READ_TIMEOUT_MS = 12_000;
const BODY_READ_LARGE_TIMEOUT_MS = 60_000;
function isStreamLikeObject(val) {
    if (!val || typeof val !== 'object')
        return false;
    if (Buffer.isBuffer(val) || val instanceof Uint8Array)
        return true;
    const obj = val;
    return (typeof obj.getReader === 'function' ||
        typeof obj.on === 'function' ||
        typeof obj.pipe === 'function' ||
        typeof obj[Symbol.asyncIterator] === 'function');
}
function raceTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new HttpError(408, '读取请求体超时，请重试'));
        }, ms);
        promise.then((v) => {
            clearTimeout(timer);
            resolve(v);
        }, (err) => {
            clearTimeout(timer);
            reject(err);
        });
    });
}
function describeRequestShape(req) {
    const anyReq = req;
    const cl = req.headers?.['content-length'] ?? 'none';
    const flags = [
        `cl=${String(cl)}`,
        `ended=${String(Boolean(req.readableEnded))}`,
        `complete=${String(Boolean(req.complete))}`,
        `asyncIter=${typeof anyReq[Symbol.asyncIterator] === 'function'}`,
        `on=${typeof anyReq.on === 'function'}`,
        `text=${typeof anyReq.text === 'function'}`,
        `body=${anyReq.body === undefined ? 'undef' : typeof anyReq.body}`,
    ];
    return flags.join(',');
}
function parseJsonObjectString(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return {};
    try {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object') {
            throw new HttpError(400, '请求体必须是 JSON 对象');
        }
        return parsed;
    }
    catch (err) {
        if (err instanceof HttpError)
            throw err;
        throw new HttpError(400, '无效的 JSON 请求体');
    }
}
async function readAsyncIterableBody(iterable, maxBytes) {
    const chunks = [];
    let total = 0;
    try {
        for await (const chunk of iterable) {
            const buf = Buffer.isBuffer(chunk)
                ? chunk
                : chunk instanceof Uint8Array
                    ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                    : Buffer.from(String(chunk), 'utf8');
            total += buf.length;
            if (total > maxBytes) {
                throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`);
            }
            chunks.push(buf);
        }
    }
    catch (err) {
        if (err instanceof HttpError)
            throw err;
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(400, `读取请求失败：${msg}`);
    }
    return parseJsonObjectString(Buffer.concat(chunks).toString('utf8'));
}
async function readWebStreamBody(stream, maxBytes) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            if (value) {
                const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                total += buf.length;
                if (total > maxBytes) {
                    throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`);
                }
                chunks.push(buf);
            }
        }
    }
    catch (err) {
        if (err instanceof HttpError)
            throw err;
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(400, `读取请求失败：${msg}`);
    }
    finally {
        try {
            reader.releaseLock?.();
        }
        catch {
            // ignore
        }
    }
    return parseJsonObjectString(Buffer.concat(chunks).toString('utf8'));
}
function readJsonBody(req, maxBytes) {
    const timeoutMs = maxBytes > MAX_BODY_DEFAULT ? BODY_READ_LARGE_TIMEOUT_MS : BODY_READ_TIMEOUT_MS;
    const anyReq = req;
    // 1. Support hosts/middlewares that pre-parse `req.rawBody` or plain-object `req.body`
    if (typeof anyReq.rawBody === 'string') {
        if (Buffer.byteLength(anyReq.rawBody, 'utf8') > maxBytes) {
            return Promise.reject(new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`));
        }
        try {
            return Promise.resolve(parseJsonObjectString(anyReq.rawBody));
        }
        catch (err) {
            return Promise.reject(err);
        }
    }
    if (Buffer.isBuffer(anyReq.rawBody)) {
        if (anyReq.rawBody.length > maxBytes) {
            return Promise.reject(new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`));
        }
        try {
            return Promise.resolve(parseJsonObjectString(anyReq.rawBody.toString('utf8')));
        }
        catch (err) {
            return Promise.reject(err);
        }
    }
    if (anyReq.body !== undefined && anyReq.body !== null) {
        if (typeof anyReq.body === 'string') {
            if (Buffer.byteLength(anyReq.body, 'utf8') > maxBytes) {
                return Promise.reject(new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`));
            }
            try {
                return Promise.resolve(parseJsonObjectString(anyReq.body));
            }
            catch (err) {
                return Promise.reject(err);
            }
        }
        if (typeof anyReq.body === 'object' && !isStreamLikeObject(anyReq.body)) {
            return Promise.resolve(anyReq.body);
        }
    }
    // 2. Prefer standard async-iterator consumption (matches DSH Desktop webServer & Node streams)
    if (typeof anyReq[Symbol.asyncIterator] === 'function') {
        return raceTimeout(readAsyncIterableBody(anyReq, maxBytes), timeoutMs);
    }
    // 3. Support Web Fetch Request-like objects (`req.text()` or `req.body.getReader()`)
    if (typeof anyReq.text === 'function') {
        return raceTimeout(anyReq.text().then((raw) => {
            if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
                throw new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`);
            }
            return parseJsonObjectString(raw);
        }), timeoutMs);
    }
    if (anyReq.body &&
        typeof anyReq.body === 'object' &&
        typeof anyReq.body.getReader === 'function') {
        return raceTimeout(readWebStreamBody(anyReq.body, maxBytes), timeoutMs);
    }
    // 4. Fallback for minimal EventEmitter mocks without Symbol.asyncIterator
    if (req.readableEnded || req.complete) {
        let buffered = '';
        if (typeof req.read === 'function') {
            const parts = [];
            let chunk;
            while ((chunk = req.read()) !== null) {
                parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
            }
            if (parts.length > 0)
                buffered = Buffer.concat(parts).toString('utf8');
        }
        try {
            return Promise.resolve(parseJsonObjectString(buffered));
        }
        catch (err) {
            return Promise.reject(err);
        }
    }
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        let done = false;
        const timer = setTimeout(() => {
            fail(new HttpError(408, '读取请求体超时，请重试'));
        }, timeoutMs);
        const cleanup = () => {
            clearTimeout(timer);
            if (typeof req.off === 'function') {
                req.off('data', onData);
                req.off('error', onError);
                req.off('end', onEnd);
                req.off('aborted', onAborted);
                req.off('close', onClose);
            }
        };
        const fail = (err) => {
            if (done)
                return;
            done = true;
            cleanup();
            reject(err);
        };
        const succeed = (raw) => {
            if (done)
                return;
            done = true;
            cleanup();
            try {
                resolve(parseJsonObjectString(raw));
            }
            catch (err) {
                reject(err);
            }
        };
        const onData = (chunk) => {
            if (done)
                return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
                fail(new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`));
                return;
            }
            chunks.push(buf);
        };
        const onError = (err) => fail(new HttpError(400, `读取请求失败：${err.message}`));
        const onAborted = () => fail(new HttpError(400, '请求连接已中断'));
        const onEnd = () => succeed(Buffer.concat(chunks).toString('utf8'));
        const onClose = () => {
            if (done)
                return;
            if (chunks.length > 0) {
                succeed(Buffer.concat(chunks).toString('utf8'));
            }
            else if (req.complete || req.readableEnded) {
                succeed('');
            }
            else {
                fail(new HttpError(400, '请求连接在完成前关闭'));
            }
        };
        req.on('data', onData);
        req.on('error', onError);
        req.on('end', onEnd);
        req.on('aborted', onAborted);
        req.on('close', onClose);
        if (typeof req.resume === 'function') {
            req.resume();
        }
    });
}
function decodeSegment(raw) {
    try {
        return decodeURIComponent(raw);
    }
    catch {
        throw new HttpError(400, '无效的 URL 路径参数编码');
    }
}
function validateIdParam(raw) {
    const decoded = decodeSegment(raw);
    try {
        return sanitizeId(decoded);
    }
    catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : '非法的标识符参数');
    }
}
function parseImportJson(body) {
    if (typeof body.jsonText === 'string' && body.jsonText.trim()) {
        try {
            const cleaned = body.jsonText.replace(/^\uFEFF/, '');
            return JSON.parse(cleaned);
        }
        catch {
            throw new HttpError(400, '导入的 JSON 文本解析失败（请确认是有效的 JSON 文件）');
        }
    }
    if (body.data !== undefined) {
        return body.data;
    }
    throw new HttpError(400, '缺少导入内容（jsonText 或 data）');
}

/**
 * Layer 3 — Local ComfyUI HTTP Client (native Node `fetch`, zero extra deps).
 *
 * Talks directly to the user-configured local ComfyUI server (default `http://127.0.0.1:8188`):
 *  - `GET /system_stats` & `GET /queue` for health/GPU status
 *  - `POST /prompt` -> poll `GET /history/<id>` -> `GET /view` to download PNG/WebP bytes
 *  - Optional LLM scene-prompt refinement reusing Summary LLM credentials
 */
function normalizeUrl$1(raw) {
    const cleaned = String(raw || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(cleaned)) {
        throw new Error('ComfyUI 地址无效（必须以 http:// 或 https:// 开头）');
    }
    return cleaned;
}
function sleep$1(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function detectImageExt$1(filename, contentType) {
    const lowerName = filename.toLowerCase();
    const lowerCt = (contentType || '').toLowerCase();
    if (lowerName.endsWith('.webp') || lowerCt.includes('webp'))
        return 'webp';
    if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg') || lowerCt.includes('jpeg'))
        return 'jpg';
    return 'png';
}
async function probeComfyUiStatus(rawBaseUrl, fetchImpl = fetch) {
    let baseUrl;
    try {
        baseUrl = normalizeUrl$1(rawBaseUrl);
    }
    catch (err) {
        return {
            connected: false,
            baseUrl: String(rawBaseUrl || ''),
            devices: [],
            error: err instanceof Error ? err.message : '无效地址',
        };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
        const statsRes = await fetchImpl(`${baseUrl}/system_stats`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
        });
        if (!statsRes.ok) {
            return {
                connected: false,
                baseUrl,
                devices: [],
                error: `ComfyUI 响应异常 (HTTP ${statsRes.status})`,
            };
        }
        const stats = (await statsRes.json());
        const devices = Array.isArray(stats.devices)
            ? stats.devices.map((d) => ({
                name: String(d.name || 'Unknown GPU'),
                type: String(d.type || 'gpu'),
                vramTotalMb: Math.round(Number(d.vram_total || 0) / (1024 * 1024)),
                vramFreeMb: Math.round(Number(d.vram_free || 0) / (1024 * 1024)),
            }))
            : [];
        let queueRunning = 0;
        let queuePending = 0;
        try {
            const qRes = await fetchImpl(`${baseUrl}/queue`, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: controller.signal,
            });
            if (qRes.ok) {
                const q = (await qRes.json());
                queueRunning = Array.isArray(q.queue_running) ? q.queue_running.length : 0;
                queuePending = Array.isArray(q.queue_pending) ? q.queue_pending.length : 0;
            }
        }
        catch {
            // Optional queue probe
        }
        return {
            connected: true,
            baseUrl,
            comfyuiVersion: stats.system?.comfyui_version,
            pytorchVersion: stats.system?.pytorch_version,
            devices,
            queueRunning,
            queuePending,
        };
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
            connected: false,
            baseUrl,
            devices: [],
            error: /abort/i.test(msg)
                ? '连接 ComfyUI 超时（请确认本地 ComfyUI 已启动）'
                : `无法连接到 ComfyUI（${baseUrl}），请确认本地 ComfyUI 服务已启动`,
        };
    }
    finally {
        clearTimeout(timer);
    }
}
function findFirstOutputImage(historyEntry) {
    if (!historyEntry || typeof historyEntry !== 'object')
        return null;
    const outputs = historyEntry.outputs;
    if (!outputs || typeof outputs !== 'object')
        return null;
    for (const nodeOut of Object.values(outputs)) {
        if (!nodeOut || typeof nodeOut !== 'object')
            continue;
        const images = nodeOut.images;
        if (!Array.isArray(images))
            continue;
        for (const img of images) {
            if (img && typeof img === 'object' && typeof img.filename === 'string') {
                const rec = img;
                return {
                    filename: rec.filename,
                    subfolder: typeof rec.subfolder === 'string' ? rec.subfolder : '',
                    type: typeof rec.type === 'string' ? rec.type : 'output',
                };
            }
        }
    }
    return null;
}
function extractComfyError$1(historyEntry) {
    if (!historyEntry || typeof historyEntry !== 'object')
        return null;
    const status = historyEntry.status;
    if (!status || status.status_str !== 'error')
        return null;
    if (Array.isArray(status.messages)) {
        for (const m of status.messages) {
            if (Array.isArray(m) && m[0] === 'execution_error' && m[1] && typeof m[1] === 'object') {
                const detail = m[1];
                const msg = String(detail.exception_message || '').trim();
                if (msg)
                    return `ComfyUI 节点 ${detail.node_type || ''} 执行失败：${msg.slice(0, 260)}`;
            }
        }
    }
    return 'ComfyUI 执行工作流失败，请检查模型文件与 ComfyUI 终端日志';
}
async function generateComfyUiImage(config, params, fetchImpl = fetch) {
    const startedAt = Date.now();
    const baseUrl = normalizeUrl$1(config.baseUrl);
    const width = clampImageDimension(params.width ?? config.width, config.width || 1024);
    const height = clampImageDimension(params.height ?? config.height, config.height || 1024);
    const seed = normalizeSeed(params.seed);
    const effectiveMode = params.workflowMode ?? config.workflowMode;
    const baseTimeoutMs = Math.max(15_000, Math.min(600_000, (config.timeoutSec || 120) * 1000));
    const timeoutMs = effectiveMode === 'qwen-image-2.1-standard' ? Math.max(baseTimeoutMs, 240_000) : baseTimeoutMs;
    const workflow = buildComfyUiWorkflow(config, {
        prompt: params.prompt,
        negativePrompt: params.negativePrompt,
        workflowMode: effectiveMode,
        steps: params.steps,
        width,
        height,
        seed,
        filenamePrefix: params.filenamePrefix || 'dsh_tavern',
    });
    // 1. Submit workflow to ComfyUI queue
    let promptId = '';
    try {
        const submitRes = await fetchImpl(`${baseUrl}/prompt`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify({
                prompt: workflow,
                client_id: 'dsh-tavern',
            }),
        });
        const submitText = await submitRes.text();
        let submitJson = {};
        try {
            submitJson = submitText ? JSON.parse(submitText) : {};
        }
        catch {
            // ignore non-json
        }
        if (!submitRes.ok || !submitJson.prompt_id) {
            const errDetail = typeof submitJson.error === 'string'
                ? submitJson.error
                : submitJson.error && typeof submitJson.error === 'object' && 'message' in submitJson.error
                    ? String(submitJson.error.message)
                    : submitText.slice(0, 240);
            throw new Error(`提交 ComfyUI 生成任务失败 (${submitRes.status})：${errDetail || '未知错误'}`);
        }
        promptId = submitJson.prompt_id;
    }
    catch (err) {
        if (err instanceof Error && err.message.startsWith('提交 ComfyUI'))
            throw err;
        throw new Error(`无法连接本地 ComfyUI (${baseUrl})，请确认服务已启动`);
    }
    // 2. Poll /history/<promptId> until image is ready or error/timeout
    const deadline = startedAt + timeoutMs;
    let outputImage = null;
    while (Date.now() < deadline) {
        await sleep$1(550);
        const histRes = await fetchImpl(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
        });
        if (!histRes.ok)
            continue;
        const histMap = (await histRes.json());
        const entry = histMap?.[promptId];
        if (!entry)
            continue;
        const errMsg = extractComfyError$1(entry);
        if (errMsg) {
            throw new Error(errMsg);
        }
        const found = findFirstOutputImage(entry);
        if (found) {
            outputImage = found;
            break;
        }
        const completed = entry.status?.completed === true;
        if (completed) {
            throw new Error('ComfyUI 工作流已结束，但未产出任何图片（请检查 SaveImage 节点）');
        }
    }
    if (!outputImage) {
        throw new Error(`ComfyUI 生图超时（已等待 ${Math.round(timeoutMs / 1000)} 秒），可调大超时或检查显卡队列`);
    }
    // 3. Download generated image bytes from /view
    const qs = new URLSearchParams({
        filename: outputImage.filename,
        subfolder: outputImage.subfolder || '',
        type: outputImage.type || 'output',
    });
    const viewRes = await fetchImpl(`${baseUrl}/view?${qs.toString()}`, { method: 'GET' });
    if (!viewRes.ok) {
        throw new Error(`从 ComfyUI 拉取生成图片失败 (HTTP ${viewRes.status})`);
    }
    const arrBuf = await viewRes.arrayBuffer();
    const bytes = Buffer.from(arrBuf);
    if (bytes.length === 0) {
        throw new Error('ComfyUI 返回了空图片数据');
    }
    return {
        bytes,
        ext: detectImageExt$1(outputImage.filename, viewRes.headers.get('content-type')),
        seed,
        width,
        height,
        elapsedMs: Date.now() - startedAt,
        promptId,
    };
}
/**
 * Optional LLM visual prompt refiner: reuses Summary LLM config to turn a Chinese story
 * excerpt into a concise, vivid visual scene description for Qwen-Image 2.1 Turbo.
 * Returns `null` when LLM is unconfigured or fails (caller falls back to direct prompt).
 */
async function refineScenePromptWithLlm(paths, config, input, fetchImpl = fetch) {
    const sCfg = config.summaryLlm;
    let baseUrl = '';
    let apiKey = '';
    let model = '';
    if (sCfg.mode === 'custom') {
        baseUrl = sCfg.baseUrl.trim();
        apiKey = sCfg.apiKey.trim();
        model = sCfg.model.trim();
    }
    else if (sCfg.providerId) {
        const creds = resolveProviderCredentials(paths, sCfg.providerId);
        if (creds) {
            baseUrl = creds.baseUrl;
            apiKey = creds.apiKey;
            model = sCfg.model.trim() || creds.defaultModel;
        }
    }
    if (!baseUrl || !model || !/^https?:\/\//i.test(baseUrl)) {
        return null;
    }
    const endpoint = /\/chat\/completions$/i.test(baseUrl)
        ? baseUrl
        : /\/v\d+(?:beta\d*)?$/i.test(baseUrl) || /\/openai$/i.test(baseUrl)
            ? `${baseUrl.replace(/\/+$/, '')}/chat/completions`
            : `${baseUrl.replace(/\/+$/, '')}/v1/chat/completions`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18_000);
    try {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey)
            headers.Authorization = `Bearer ${apiKey}`;
        const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers,
            signal: controller.signal,
            body: JSON.stringify({
                model,
                temperature: 0.4,
                max_tokens: 260,
                messages: [
                    {
                        role: 'system',
                        content: '你是文生图画面提示词专家。请将角色扮演剧情片段提炼为一段适合 Qwen-Image 的中文画面描述（80~180字），明确主体人物外貌、姿势神态、服饰、场景环境、光线氛围与镜头构图。只输出纯画面描述，不要任何解释、标题或引号。',
                    },
                    {
                        role: 'user',
                        content: [
                            input.cardName ? `角色名：${input.cardName}` : '',
                            input.appearancePrompt ? `固定外貌特征：${input.appearancePrompt}` : '',
                            `本轮剧情：\n${input.sceneText}`,
                        ]
                            .filter(Boolean)
                            .join('\n\n'),
                    },
                ],
            }),
        });
        if (!res.ok)
            return null;
        const data = (await res.json());
        const content = sanitizeModelOutput(String(data.choices?.[0]?.message?.content || ''), 600);
        return content.length >= 8 ? content : null;
    }
    catch {
        return null;
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * Optional LLM storyboard director: splits story text into 4 or 9 consecutive manga panels
 * with distinct camera angles, visual descriptions, and concise Chinese captions.
 */
async function refineStoryboardWithLlm(paths, config, input, fetchImpl = fetch) {
    const sCfg = config.summaryLlm;
    let baseUrl = '';
    let apiKey = '';
    let model = '';
    if (sCfg.mode === 'custom') {
        baseUrl = sCfg.baseUrl.trim();
        apiKey = sCfg.apiKey.trim();
        model = sCfg.model.trim();
    }
    else if (sCfg.providerId) {
        const creds = resolveProviderCredentials(paths, sCfg.providerId);
        if (creds) {
            baseUrl = creds.baseUrl;
            apiKey = creds.apiKey;
            model = sCfg.model.trim() || creds.defaultModel;
        }
    }
    if (!baseUrl || !model || !/^https?:\/\//i.test(baseUrl)) {
        return null;
    }
    const endpoint = /\/chat\/completions$/i.test(baseUrl)
        ? baseUrl
        : /\/v\d+(?:beta\d*)?$/i.test(baseUrl) || /\/openai$/i.test(baseUrl)
            ? `${baseUrl.replace(/\/+$/, '')}/chat/completions`
            : `${baseUrl.replace(/\/+$/, '')}/v1/chat/completions`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 28_000);
    try {
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey)
            headers.Authorization = `Bearer ${apiKey}`;
        const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers,
            signal: controller.signal,
            body: JSON.stringify({
                model,
                temperature: 0.5,
                max_tokens: input.panelCount === 9 ? 1400 : 800,
                messages: [
                    {
                        role: 'system',
                        content: `你是漫画分镜导演。请将剧情拆解为严格 ${input.panelCount} 格连续漫画分镜，输出纯 JSON 数组（不要 Markdown 代码块、不要多余解释）：[{"prompt":"适合 Qwen-Image 的中文画面描述，包含镜头景别、人物动作神态、场景光线，40~100字","caption":"该格的简短中文字幕或旁白，8~26字"}]。`,
                    },
                    {
                        role: 'user',
                        content: [
                            input.cardName ? `主角：${input.cardName}` : '',
                            input.appearancePrompt ? `固定外貌：${input.appearancePrompt}` : '',
                            `剧情原文：\n${input.text.slice(0, 3000)}`,
                        ]
                            .filter(Boolean)
                            .join('\n\n'),
                    },
                ],
            }),
        });
        if (!res.ok)
            return null;
        const data = (await res.json());
        const raw = sanitizeModelOutput(String(data.choices?.[0]?.message?.content || ''), 6000);
        const start = raw.indexOf('[');
        const end = raw.lastIndexOf(']');
        if (start < 0 || end <= start)
            return null;
        const parsed = JSON.parse(raw.slice(start, end + 1));
        if (!Array.isArray(parsed) || parsed.length < input.panelCount)
            return null;
        const panels = [];
        for (let i = 0; i < input.panelCount; i++) {
            const item = parsed[i];
            const p = String(item?.prompt || '').trim();
            if (!p)
                return null;
            panels.push({
                index: i + 1,
                prompt: p.slice(0, 260),
                caption: String(item?.caption || '').trim().slice(0, 60),
            });
        }
        return panels;
    }
    catch {
        return null;
    }
    finally {
        clearTimeout(timer);
    }
}

/**
 * Layer 3 — Local ComfyUI Media Client (Image Upload, Qwen-Image 2.1 Edit, Wan 2.2 TI2V-5B Video).
 */
function normalizeUrl(raw) {
    const cleaned = String(raw || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(cleaned)) {
        throw new Error('ComfyUI 地址无效（必须以 http:// 或 https:// 开头）');
    }
    return cleaned;
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function detectImageExt(filename, contentType) {
    const lowerName = filename.toLowerCase();
    const lowerCt = (contentType || '').toLowerCase();
    if (lowerName.endsWith('.webp') || lowerCt.includes('webp'))
        return 'webp';
    if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg') || lowerCt.includes('jpeg'))
        return 'jpg';
    return 'png';
}
function detectVideoExt(filename, contentType) {
    const lowerName = filename.toLowerCase();
    const lowerCt = (contentType || '').toLowerCase();
    if (lowerName.endsWith('.webm') || lowerCt.includes('webm'))
        return 'webm';
    return 'mp4';
}
function findFirstOutputMedia(historyEntry, kind) {
    if (!historyEntry || typeof historyEntry !== 'object')
        return null;
    const outputs = historyEntry.outputs;
    if (!outputs || typeof outputs !== 'object')
        return null;
    const keys = kind === 'video' ? ['videos', 'images', 'gifs'] : ['images'];
    for (const nodeOut of Object.values(outputs)) {
        if (!nodeOut || typeof nodeOut !== 'object')
            continue;
        const rec = nodeOut;
        for (const key of keys) {
            const list = rec[key];
            if (!Array.isArray(list))
                continue;
            for (const item of list) {
                if (!item || typeof item !== 'object')
                    continue;
                const f = item;
                if (typeof f.filename !== 'string' || !f.filename)
                    continue;
                if (kind === 'video' && key === 'images' && !/\.(?:mp4|webm|mov|mkv)$/i.test(f.filename)) {
                    continue;
                }
                return {
                    filename: f.filename,
                    subfolder: typeof f.subfolder === 'string' ? f.subfolder : '',
                    type: typeof f.type === 'string' ? f.type : 'output',
                    width: typeof f.metadata?.width === 'number' ? f.metadata.width : undefined,
                    height: typeof f.metadata?.height === 'number' ? f.metadata.height : undefined,
                    duration: typeof f.metadata?.duration === 'number' ? f.metadata.duration : undefined,
                };
            }
        }
    }
    return null;
}
function extractComfyError(historyEntry) {
    if (!historyEntry || typeof historyEntry !== 'object')
        return null;
    const status = historyEntry.status;
    if (!status || status.status_str !== 'error')
        return null;
    if (Array.isArray(status.messages)) {
        for (const m of status.messages) {
            if (Array.isArray(m) && m[0] === 'execution_error' && m[1] && typeof m[1] === 'object') {
                const detail = m[1];
                const msg = String(detail.exception_message || '').trim();
                if (msg)
                    return `ComfyUI 节点 ${detail.node_type || ''} 执行失败：${msg.slice(0, 260)}`;
            }
        }
    }
    return 'ComfyUI 执行工作流失败，请检查模型文件与 ComfyUI 终端日志';
}
/**
 * Upload a PNG/JPEG/WebP image buffer to ComfyUI's `/upload/image` input directory.
 */
async function uploadComfyUiImage(rawBaseUrl, fileName, bytes, mimeType = 'image/png', fetchImpl = fetch) {
    const baseUrl = normalizeUrl(rawBaseUrl);
    const form = new FormData();
    const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
    form.append('image', blob, fileName);
    form.append('type', 'input');
    form.append('overwrite', 'true');
    const res = await fetchImpl(`${baseUrl}/upload/image`, {
        method: 'POST',
        body: form,
    });
    const text = await res.text();
    let json = {};
    try {
        json = text ? JSON.parse(text) : {};
    }
    catch {
        // ignore
    }
    if (!res.ok || !json.name) {
        throw new Error(`上传参考图到 ComfyUI 失败 (HTTP ${res.status})：${text.slice(0, 180)}`);
    }
    return json.subfolder ? `${json.subfolder}/${json.name}` : json.name;
}
async function runWorkflowAndDownload(baseUrl, workflow, timeoutMs, kind, fetchImpl) {
    const startedAt = Date.now();
    const submitRes = await fetchImpl(`${baseUrl}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ prompt: workflow, client_id: 'dsh-tavern' }),
    });
    const submitText = await submitRes.text();
    let submitJson = {};
    try {
        submitJson = submitText ? JSON.parse(submitText) : {};
    }
    catch {
        // ignore
    }
    if (!submitRes.ok || !submitJson.prompt_id) {
        const errDetail = typeof submitJson.error === 'string'
            ? submitJson.error
            : submitJson.error && typeof submitJson.error === 'object' && 'message' in submitJson.error
                ? String(submitJson.error.message)
                : submitText.slice(0, 240);
        throw new Error(`提交 ComfyUI 任务失败 (${submitRes.status})：${errDetail || '未知错误'}`);
    }
    const promptId = submitJson.prompt_id;
    const deadline = startedAt + timeoutMs;
    let outputFile = null;
    const pollInterval = kind === 'video' ? 1200 : 600;
    while (Date.now() < deadline) {
        await sleep(pollInterval);
        const histRes = await fetchImpl(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
        });
        if (!histRes.ok)
            continue;
        const histMap = (await histRes.json());
        const entry = histMap?.[promptId];
        if (!entry)
            continue;
        const errMsg = extractComfyError(entry);
        if (errMsg)
            throw new Error(errMsg);
        const found = findFirstOutputMedia(entry, kind);
        if (found) {
            outputFile = found;
            break;
        }
        const completed = entry.status?.completed === true;
        if (completed) {
            throw new Error(kind === 'video'
                ? 'ComfyUI 视频工作流已结束，但未产出视频文件（请检查 SaveVideo 节点）'
                : 'ComfyUI 工作流已结束，但未产出任何图片（请检查 SaveImage 节点）');
        }
    }
    if (!outputFile) {
        throw new Error(`ComfyUI ${kind === 'video' ? '视频' : '修图'}超时（已等待 ${Math.round(timeoutMs / 1000)} 秒）`);
    }
    const qs = new URLSearchParams({
        filename: outputFile.filename,
        subfolder: outputFile.subfolder || '',
        type: outputFile.type || 'output',
    });
    const viewRes = await fetchImpl(`${baseUrl}/view?${qs.toString()}`, { method: 'GET' });
    if (!viewRes.ok) {
        throw new Error(`从 ComfyUI 拉取生成文件失败 (HTTP ${viewRes.status})`);
    }
    const bytes = Buffer.from(await viewRes.arrayBuffer());
    if (bytes.length === 0) {
        throw new Error('ComfyUI 返回了空文件数据');
    }
    return {
        bytes,
        file: outputFile,
        contentType: viewRes.headers.get('content-type'),
        elapsedMs: Date.now() - startedAt,
        promptId,
    };
}
async function generateComfyUiEdit(config, params, fetchImpl = fetch) {
    const baseUrl = normalizeUrl(config.baseUrl);
    const resolution = clampEditResolution(params.resolution ?? config.editResolution, 768);
    const seed = normalizeSeed(params.seed);
    const timeoutMs = Math.max(180_000, Math.min(600_000, (config.timeoutSec || 120) * 1000));
    const uploadedName = await uploadComfyUiImage(baseUrl, `dsh_edit_${params.sourceFileName}`, params.sourceBytes, params.sourceMimeType || 'image/png', fetchImpl);
    const workflow = buildQwenImage21EditWorkflow(config, {
        inputImageName: uploadedName,
        prompt: params.prompt,
        negativePrompt: params.negativePrompt ?? '',
        resolution,
        seed,
        filenamePrefix: params.filenamePrefix || 'dsh_tavern_edit',
    });
    const res = await runWorkflowAndDownload(baseUrl, workflow, timeoutMs, 'image', fetchImpl);
    return {
        bytes: res.bytes,
        ext: detectImageExt(res.file.filename, res.contentType),
        seed,
        width: res.file.width || (resolution > 0 ? resolution : params.sourceWidth),
        height: res.file.height || (resolution > 0 ? resolution : params.sourceHeight),
        elapsedMs: res.elapsedMs,
        promptId: res.promptId,
    };
}
async function generateComfyUiVideo(config, params, fetchImpl = fetch) {
    const baseUrl = normalizeUrl(config.baseUrl);
    const width = clampVideoDimension(params.width ?? config.videoWidth, 512);
    const height = clampVideoDimension(params.height ?? config.videoHeight, 512);
    const frames = clampVideoFrames(params.frames ?? config.videoFrames, 49);
    const steps = clampVideoSteps(params.steps ?? config.videoSteps, 16);
    const fps = clampVideoFps(params.fps ?? config.videoFps, 24);
    const seed = normalizeSeed(params.seed);
    const timeoutMs = Math.max(480_000, Math.min(900_000, (config.timeoutSec || 120) * 4000));
    let uploadedName;
    if (params.sourceBytes && params.sourceFileName) {
        uploadedName = await uploadComfyUiImage(baseUrl, `dsh_i2v_${params.sourceFileName}`, params.sourceBytes, params.sourceMimeType || 'image/png', fetchImpl);
    }
    const workflow = buildWan22Ti2v5bWorkflow(config, {
        prompt: params.prompt,
        negativePrompt: params.negativePrompt,
        inputImageName: uploadedName,
        width,
        height,
        frames,
        steps,
        fps,
        seed,
        filenamePrefix: params.filenamePrefix || 'video/dsh_tavern_wan22',
    });
    const res = await runWorkflowAndDownload(baseUrl, workflow, timeoutMs, 'video', fetchImpl);
    return {
        bytes: res.bytes,
        ext: detectVideoExt(res.file.filename, res.contentType),
        seed,
        width: res.file.width || width,
        height: res.file.height || height,
        frames,
        fps,
        durationSec: res.file.duration ?? Number((frames / fps).toFixed(2)),
        elapsedMs: res.elapsedMs,
        promptId: res.promptId,
    };
}

/**
 * Layer 3 — Local ComfyUI HTTP & Same-Origin Image Proxy Routes (`/api/tavern/comfyui/*`).
 *
 * Routes:
 *  - GET  /api/tavern/comfyui/status
 *  - POST /api/tavern/comfyui/generate
 *  - GET  /api/tavern/comfyui/images/:sid/:file
 */
function mimeForExt(fileName) {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.mp4'))
        return 'video/mp4';
    if (lower.endsWith('.webm'))
        return 'video/webm';
    if (lower.endsWith('.webp'))
        return 'image/webp';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg'))
        return 'image/jpeg';
    return 'image/png';
}
async function handleComfyUiRoute(deps, method, segments, url, req, res) {
    const { ctx, paths, libraryStore, sessionStore } = deps;
    // GET /api/tavern/comfyui/status[?baseUrl=...]
    if (segments.length === 2 && segments[1] === 'status' && method === 'GET') {
        const cfg = libraryStore.getConfig();
        const overrideUrl = url.searchParams.get('baseUrl')?.trim();
        const status = await probeComfyUiStatus(overrideUrl || cfg.comfyui.baseUrl);
        sendOk(res, status);
        return true;
    }
    // POST /api/tavern/comfyui/generate
    if (segments.length === 2 && segments[1] === 'generate' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        const cfg = libraryStore.getConfig();
        const comfy = cfg.comfyui;
        const isTest = !body.sessionId || body.sessionId === '__test__';
        const sid = isTest ? '__test__' : validateIdParam(body.sessionId);
        let cardName;
        let appearancePrompt;
        let fallbackMessageText = body.messageText;
        if (!isTest) {
            const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid);
            const resources = resolveSessionResources(binding, libraryStore);
            cardName = resources.card?.name;
            appearancePrompt = resources.card?.appearancePrompt;
            if (!body.prompt?.trim() && !fallbackMessageText?.trim()) {
                const msgs = readSessionTextMessages(paths.sessionsRoot, sid);
                for (let i = msgs.length - 1; i >= 0; i--) {
                    if (msgs[i].role === 'assistant' && msgs[i].text.trim()) {
                        fallbackMessageText = msgs[i].text;
                        break;
                    }
                }
            }
        }
        const composed = composeIllustrationPrompt({
            explicitPrompt: body.prompt,
            messageText: fallbackMessageText,
            stylePrefix: comfy.stylePrefix,
            appearancePrompt,
            cardName,
            includeCardAppearance: comfy.includeCardAppearance,
        });
        let finalPrompt = composed.prompt;
        let refinedByLlm = false;
        const wantRefine = body.useLlmRefine ?? comfy.useLlmPromptRefine;
        if (wantRefine && !body.prompt?.trim() && composed.sceneSnippet) {
            const refined = await refineScenePromptWithLlm(paths, cfg, {
                sceneText: fallbackMessageText || composed.sceneSnippet,
                appearancePrompt: comfy.includeCardAppearance ? appearancePrompt : undefined,
                cardName,
            });
            if (refined) {
                finalPrompt = comfy.stylePrefix.trim() ? `${comfy.stylePrefix.trim()}；${refined}` : refined;
                refinedByLlm = true;
            }
        }
        const negativePrompt = typeof body.negativePrompt === 'string' ? body.negativePrompt : comfy.negativePrompt;
        const effectiveMode = body.workflowMode ?? comfy.workflowMode;
        try {
            const gen = await generateComfyUiImage(comfy, {
                prompt: finalPrompt,
                negativePrompt,
                workflowMode: effectiveMode,
                steps: body.steps,
                width: body.width,
                height: body.height,
                seed: body.seed,
                filenamePrefix: isTest ? 'dsh_tavern_test' : 'dsh_tavern',
            });
            const saved = sessionStore.saveGalleryImage(sid, {
                prompt: finalPrompt,
                negativePrompt,
                seed: gen.seed,
                width: gen.width,
                height: gen.height,
                mediaKind: 'image',
                workflowMode: effectiveMode,
                messageSig: body.messageSig,
                messageSnippet: composed.sceneSnippet,
            }, gen.bytes, gen.ext);
            const resp = {
                image: saved,
                elapsedMs: gen.elapsedMs,
                refinedByLlm,
            };
            sendOk(res, resp, 201);
            return true;
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            throw new HttpError(502, message || 'ComfyUI 生图失败');
        }
    }
    // POST /api/tavern/comfyui/storyboard
    if (segments.length === 2 && segments[1] === 'storyboard' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        const panelCount = body.panelCount === 9 ? 9 : 4;
        const rawText = String(body.text || '').trim();
        if (!rawText) {
            throw new HttpError(400, '请先提供用于拆分的剧情文本');
        }
        const cfg = libraryStore.getConfig();
        let cardName;
        let appearancePrompt;
        if (body.sessionId && body.sessionId !== '__test__') {
            const sid = validateIdParam(body.sessionId);
            const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid);
            const resources = resolveSessionResources(binding, libraryStore);
            cardName = resources.card?.name;
            appearancePrompt = resources.card?.appearancePrompt;
        }
        let panels = buildStoryboardPanels(rawText, panelCount);
        let refinedByLlm = false;
        if (body.useLlm) {
            const llmPanels = await refineStoryboardWithLlm(paths, cfg, {
                text: rawText,
                panelCount,
                appearancePrompt: cfg.comfyui.includeCardAppearance ? appearancePrompt : undefined,
                cardName,
            });
            if (llmPanels) {
                panels = llmPanels;
                refinedByLlm = true;
            }
        }
        const resp = { panels, refinedByLlm };
        sendOk(res, resp);
        return true;
    }
    // POST /api/tavern/comfyui/save-composite
    if (segments.length === 2 && segments[1] === 'save-composite' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_CARD_IMPORT);
        const rawSid = String(body.sessionId || '').trim();
        const sid = !rawSid || rawSid === '__test__' ? '__test__' : validateIdParam(rawSid);
        const rawB64 = String(body.fileBase64 || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
        if (!rawB64) {
            throw new HttpError(400, '缺少拼版图片数据');
        }
        const bytes = Buffer.from(rawB64, 'base64');
        if (bytes.length < 16) {
            throw new HttpError(400, '拼版图片数据无效');
        }
        const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
        const isWebp = bytes.length >= 12 &&
            bytes.toString('ascii', 0, 4) === 'RIFF' &&
            bytes.toString('ascii', 8, 12) === 'WEBP';
        const ext = isPngBytes(bytes)
            ? 'png'
            : isJpeg
                ? 'jpg'
                : isWebp
                    ? 'webp'
                    : 'png';
        if (!isPngBytes(bytes) && !isJpeg && !isWebp) {
            throw new HttpError(400, '仅支持保存 PNG / JPEG / WebP 格式拼版图');
        }
        const saved = sessionStore.saveGalleryImage(sid, {
            prompt: String(body.prompt || '漫画分镜拼版页').slice(0, 1500),
            negativePrompt: String(body.negativePrompt || ''),
            seed: Number.isFinite(Number(body.seed)) ? Math.floor(Number(body.seed)) : 0,
            width: Math.max(256, Math.min(8192, Math.round(Number(body.width) || 1024))),
            height: Math.max(256, Math.min(8192, Math.round(Number(body.height) || 1024))),
            messageSig: body.messageSig,
            messageSnippet: body.messageSnippet,
        }, bytes, ext);
        sendOk(res, { image: saved }, 201);
        return true;
    }
    // POST /api/tavern/comfyui/edit — Qwen-Image 2.1 Turbo surgical local image editing
    if (segments.length === 2 && segments[1] === 'edit' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        const rawSid = String(body.sessionId || '').trim();
        const sid = !rawSid || rawSid === '__test__' ? '__test__' : validateIdParam(rawSid);
        const sourceImageId = String(body.sourceImageId || '').trim();
        const editPrompt = String(body.prompt || '').trim();
        if (!sourceImageId)
            throw new HttpError(400, '请指定需要修图的源图片 ID');
        if (!editPrompt)
            throw new HttpError(400, '请填写局部修图/修改指令');
        const source = sessionStore.getGalleryImage(sid, sourceImageId);
        if (!source)
            throw new HttpError(404, '源图片不存在或已被删除');
        if (source.mediaKind === 'video' || /\.(?:mp4|webm)$/i.test(source.fileName)) {
            throw new HttpError(400, '局部修图仅支持静态图片，不支持视频文件');
        }
        const sourcePath = sessionStore.resolveGalleryImagePath(sid, source.fileName);
        if (!sourcePath || !fs.existsSync(sourcePath)) {
            throw new HttpError(404, '源图片文件缺失');
        }
        const cfg = libraryStore.getConfig();
        try {
            const result = await generateComfyUiEdit(cfg.comfyui, {
                sourceFileName: source.fileName,
                sourceBytes: fs.readFileSync(sourcePath),
                sourceMimeType: mimeForExt(source.fileName),
                sourceWidth: source.width,
                sourceHeight: source.height,
                prompt: editPrompt,
                negativePrompt: typeof body.negativePrompt === 'string' ? body.negativePrompt : '',
                resolution: body.resolution,
                seed: body.seed,
            });
            const saved = sessionStore.saveGalleryImage(sid, {
                prompt: `[局部修图] ${editPrompt}`,
                negativePrompt: typeof body.negativePrompt === 'string' ? body.negativePrompt : '',
                seed: result.seed,
                width: result.width,
                height: result.height,
                mediaKind: 'image',
                workflowMode: 'qwen-image-2.1-edit',
                sourceImageId: source.id,
                messageSig: source.messageSig,
                messageSnippet: source.messageSnippet || editPrompt.slice(0, 120),
            }, result.bytes, result.ext);
            const resp = { image: saved, elapsedMs: result.elapsedMs };
            sendOk(res, resp, 201);
            return true;
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            throw new HttpError(502, message || 'ComfyUI 局部修图失败');
        }
    }
    // POST /api/tavern/comfyui/video — Wan 2.2 TI2V-5B local I2V / T2V video generation
    if (segments.length === 2 && segments[1] === 'video' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        const rawSid = String(body.sessionId || '').trim();
        const sid = !rawSid || rawSid === '__test__' ? '__test__' : validateIdParam(rawSid);
        const cfg = libraryStore.getConfig();
        const comfy = cfg.comfyui;
        let sourceBytes;
        let sourceFileName;
        let sourceMimeType;
        let sourceId;
        let sourceSnippet;
        let sourceSig;
        if (body.sourceImageId?.trim()) {
            const source = sessionStore.getGalleryImage(sid, body.sourceImageId.trim());
            if (!source)
                throw new HttpError(404, '参考图不存在或已被删除');
            if (source.mediaKind === 'video' || /\.(?:mp4|webm)$/i.test(source.fileName)) {
                throw new HttpError(400, '图生视频的输入必须是静态图片');
            }
            const sourcePath = sessionStore.resolveGalleryImagePath(sid, source.fileName);
            if (!sourcePath || !fs.existsSync(sourcePath)) {
                throw new HttpError(404, '参考图文件缺失');
            }
            sourceBytes = fs.readFileSync(sourcePath);
            sourceFileName = source.fileName;
            sourceMimeType = mimeForExt(source.fileName);
            sourceId = source.id;
            sourceSnippet = source.messageSnippet;
            sourceSig = source.messageSig;
        }
        let videoPrompt = String(body.prompt || '').trim();
        if (!videoPrompt) {
            if (sourceId) {
                videoPrompt = '人物微微眨眼、自然呼吸，发丝与衣袂随微风轻柔晃动，光影柔和流动，电影级平滑镜头运动';
            }
            else {
                let fallbackText = body.messageText;
                let cardName;
                let appearancePrompt;
                if (sid !== '__test__') {
                    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid);
                    const resources = resolveSessionResources(binding, libraryStore);
                    cardName = resources.card?.name;
                    appearancePrompt = resources.card?.appearancePrompt;
                    if (!fallbackText?.trim()) {
                        const msgs = readSessionTextMessages(paths.sessionsRoot, sid);
                        for (let i = msgs.length - 1; i >= 0; i--) {
                            if (msgs[i].role === 'assistant' && msgs[i].text.trim()) {
                                fallbackText = msgs[i].text;
                                break;
                            }
                        }
                    }
                }
                const composed = composeIllustrationPrompt({
                    messageText: fallbackText,
                    stylePrefix: '',
                    appearancePrompt,
                    cardName,
                    includeCardAppearance: comfy.includeCardAppearance,
                });
                videoPrompt = composed.prompt;
            }
        }
        try {
            const result = await generateComfyUiVideo(comfy, {
                prompt: videoPrompt,
                negativePrompt: body.negativePrompt,
                sourceFileName,
                sourceBytes,
                sourceMimeType,
                width: body.width,
                height: body.height,
                frames: body.frames,
                steps: body.steps,
                fps: body.fps,
                seed: body.seed,
            });
            const saved = sessionStore.saveGalleryImage(sid, {
                prompt: `${sourceId ? '[图生视频]' : '[文生视频]'} ${videoPrompt}`,
                negativePrompt: body.negativePrompt || '',
                seed: result.seed,
                width: result.width,
                height: result.height,
                mediaKind: 'video',
                workflowMode: 'wan2.2-ti2v-5b',
                sourceImageId: sourceId,
                durationSec: result.durationSec,
                messageSig: sourceSig || body.messageSig,
                messageSnippet: sourceSnippet || videoPrompt.slice(0, 120),
            }, result.bytes, result.ext);
            const resp = { video: saved, elapsedMs: result.elapsedMs };
            sendOk(res, resp, 201);
            return true;
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            throw new HttpError(502, message || 'ComfyUI 视频生成失败');
        }
    }
    // GET /api/tavern/comfyui/images/:sid/:file
    if (segments.length === 4 && segments[1] === 'images' && method === 'GET') {
        const rawSid = decodeSegment(segments[2]);
        const sid = rawSid === '__test__' ? '__test__' : validateIdParam(rawSid);
        const fileName = decodeSegment(segments[3]);
        const filePath = sessionStore.resolveGalleryImagePath(sid, fileName);
        if (!filePath || !fs.existsSync(filePath)) {
            throw new HttpError(404, '图片不存在或已被删除');
        }
        const bytes = fs.readFileSync(filePath);
        const contentType = mimeForExt(fileName);
        const rangeHeader = req.headers.range;
        if (!res.writableEnded) {
            if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
                const [startStr, endStr] = rangeHeader.trim().slice(6).split('-');
                const start = startStr ? Math.min(bytes.length - 1, Math.max(0, Number(startStr))) : 0;
                const end = endStr ? Math.min(bytes.length - 1, Math.max(start, Number(endStr))) : bytes.length - 1;
                const chunk = bytes.subarray(start, end + 1);
                res.writeHead(206, {
                    'Content-Type': contentType,
                    'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
                    'Accept-Ranges': 'bytes',
                    'Content-Length': String(chunk.length),
                    'Cache-Control': 'private, max-age=86400',
                    'X-Content-Type-Options': 'nosniff',
                });
                res.end(chunk);
            }
            else {
                res.writeHead(200, {
                    'Content-Type': contentType,
                    'Accept-Ranges': 'bytes',
                    'Content-Length': String(bytes.length),
                    'Cache-Control': 'private, max-age=86400',
                    'X-Content-Type-Options': 'nosniff',
                });
                res.end(bytes);
            }
        }
        return true;
    }
    return false;
}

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
`;
const MODULE_SOURCES = {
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
};
function getVirtualStCompatModule(moduleName) {
    const clean = String(moduleName || '')
        .trim()
        .replace(/^\/+/, '')
        .toLowerCase();
    return MODULE_SOURCES[clean] ?? null;
}

/**
 * Layer 3 — HTTP Routes for SillyTavern Third-Party Extension Loader,
 * Virtual ST ES Module Shims (`/api/tavern/st-compat/*`), and
 * User-Imported JS-Slash-Runner Scripts (`/api/tavern/ext/user-scripts/*`).
 */
const MIME_BY_EXT = {
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.cjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
};
function sendRaw(res, status, contentType, body) {
    if (res.writableEnded)
        return;
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    res.writeHead(status, {
        'Content-Type': contentType,
        'Content-Length': String(buf.length),
        'Cache-Control': 'no-store',
    });
    res.end(buf);
}
/**
 * Serve `/api/tavern/st-compat/<module>.js` virtual ES modules.
 */
async function handleStCompatModuleRoute(method, segments, res) {
    if (segments[0] !== 'st-compat')
        return false;
    if (method !== 'GET')
        throw new HttpError(405, '仅支持 GET 请求');
    if (segments.length < 2)
        return false;
    const modName = segments.slice(1).map((s) => decodeURIComponent(s)).join('/');
    const source = getVirtualStCompatModule(modName);
    if (!source) {
        // Graceful catch-all for less common ST submodules so extensions don't hard-crash on import
        if (modName.endsWith('.js') || modName.endsWith('.mjs')) {
            const fallback = getVirtualStCompatModule('extra.js') ?? 'export default {};\n';
            sendRaw(res, 200, 'application/javascript; charset=utf-8', fallback);
            return true;
        }
        throw new HttpError(404, `未找到 ST 兼容模块：${modName}`);
    }
    sendRaw(res, 200, 'application/javascript; charset=utf-8', source);
    return true;
}
/**
 * Handle `/api/tavern/ext/user-scripts/*` and `/api/tavern/ext/st-extensions/*`.
 */
async function handleStCompatExtSubroute(deps, method, segments, req, res) {
    const store = deps.stCompatStore;
    if (!store)
        return false;
    // ── User-Imported JS-Slash-Runner Scripts ──────────────────────────────────
    if (segments[1] === 'user-scripts') {
        // GET /api/tavern/ext/user-scripts
        if (segments.length === 2 && method === 'GET') {
            sendOk(res, { scripts: store.listUserScripts() });
            return true;
        }
        // POST /api/tavern/ext/user-scripts/import
        if (segments.length === 3 && segments[2] === 'import' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_CARD_IMPORT);
            try {
                const imported = store.importUserScripts(body);
                sendOk(res, { imported, scripts: store.listUserScripts() }, 201);
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '导入脚本失败');
            }
            return true;
        }
        // PATCH|PUT|DELETE /api/tavern/ext/user-scripts/:id
        if (segments.length === 3) {
            const id = validateIdParam(decodeURIComponent(segments[2]));
            try {
                if (method === 'PATCH' || method === 'PUT') {
                    const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                    const script = store.updateUserScript(id, body);
                    sendOk(res, { script, scripts: store.listUserScripts() });
                    return true;
                }
                if (method === 'DELETE') {
                    const deleted = store.deleteUserScript(id);
                    sendOk(res, { id, deleted, scripts: store.listUserScripts() });
                    return true;
                }
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '更新或删除脚本失败');
            }
        }
    }
    // ── User-Installed SillyTavern Third-Party Extensions ──────────────────────
    if (segments[1] === 'st-extensions') {
        // GET /api/tavern/ext/st-extensions
        if (segments.length === 2 && method === 'GET') {
            sendOk(res, { extensions: store.listStExtensions() });
            return true;
        }
        // POST /api/tavern/ext/st-extensions/install/git
        if (segments.length === 4 && segments[2] === 'install' && segments[3] === 'git' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            try {
                const ext = await store.installStExtensionFromGit(body.url || '', body.branch);
                sendOk(res, { extension: ext, extensions: store.listStExtensions() }, 201);
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '通过 Git 安装扩展失败');
            }
            return true;
        }
        // POST /api/tavern/ext/st-extensions/install/local
        if (segments.length === 4 && segments[2] === 'install' && segments[3] === 'local' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            try {
                const ext = store.installStExtensionFromLocalPath(body.path || '');
                sendOk(res, { extension: ext, extensions: store.listStExtensions() }, 201);
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '挂载本地扩展目录失败');
            }
            return true;
        }
        // POST /api/tavern/ext/st-extensions/install/zip
        if (segments.length === 4 && segments[2] === 'install' && segments[3] === 'zip' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_BUNDLE_IMPORT);
            if (!body.base64 || typeof body.base64 !== 'string') {
                throw new HttpError(400, '缺少 ZIP 文件 base64 数据');
            }
            try {
                const cleaned = body.base64.replace(/^data:[^;]+;base64,/, '');
                const buf = Buffer.from(cleaned, 'base64');
                const ext = store.installStExtensionFromZip(buf, body.filename || 'extension.zip');
                sendOk(res, { extension: ext, extensions: store.listStExtensions() }, 201);
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '解压安装 ZIP 扩展失败');
            }
            return true;
        }
        // POST /api/tavern/ext/st-extensions/:id/update
        if (segments.length === 4 && segments[3] === 'update' && method === 'POST') {
            const id = validateIdParam(decodeURIComponent(segments[2]));
            try {
                const ext = await store.updateStExtensionGit(id);
                sendOk(res, { extension: ext, extensions: store.listStExtensions() });
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '更新扩展失败');
            }
            return true;
        }
        // PATCH|PUT|DELETE /api/tavern/ext/st-extensions/:id
        if (segments.length === 3) {
            const id = validateIdParam(decodeURIComponent(segments[2]));
            try {
                if (method === 'PATCH' || method === 'PUT') {
                    const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                    const ext = store.setStExtensionEnabled(id, Boolean(body.enabled));
                    sendOk(res, { extension: ext, extensions: store.listStExtensions() });
                    return true;
                }
                if (method === 'DELETE') {
                    const deleted = store.uninstallStExtension(id);
                    sendOk(res, { id, deleted, extensions: store.listStExtensions() });
                    return true;
                }
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '操作扩展失败');
            }
        }
        // GET /api/tavern/ext/st-extensions/:id/files/*
        if (segments.length >= 5 && segments[3] === 'files' && method === 'GET') {
            const id = validateIdParam(decodeURIComponent(segments[2]));
            const relPath = segments.slice(4).map((s) => decodeURIComponent(s)).join('/');
            const filePath = store.resolveExtensionFile(id, relPath);
            if (!filePath) {
                throw new HttpError(404, `未找到扩展文件：${relPath}`);
            }
            const ext = path.extname(filePath).toLowerCase();
            const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
            if (ext === '.js' || ext === '.mjs') {
                const rawCode = fs.readFileSync(filePath, 'utf8');
                const rewritten = rewriteStModuleImports(rawCode, id);
                sendRaw(res, 200, mime, rewritten);
                return true;
            }
            const data = fs.readFileSync(filePath);
            sendRaw(res, 200, mime, data);
            return true;
        }
    }
    return false;
}

/**
 * Layer 3 — Unified Extension Compatibility HTTP Routes under `/api/tavern/ext/*`.
 *
 * Provides REST access for external/web/companion extensions:
 *  - `GET /api/tavern/ext/capabilities`
 *  - `GET /api/tavern/ext/sessions/:sid/context`
 *  - `GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/prompts`
 *  - `DELETE /api/tavern/ext/sessions/:sid/prompts/:key`
 *  - `POST|PUT /api/tavern/ext/sessions/:sid/variables/patch`
 *  - `GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/data/:namespace`
 *  - `GET /api/tavern/ext/settings`
 *  - `GET|POST|PUT|DELETE /api/tavern/ext/settings/:namespace`
 *  - `POST /api/tavern/ext/aux-llm`
 */
async function handleExtRoute(deps, method, segments, url, req, res) {
    const registry = deps.extensionRegistry;
    if (!registry) {
        throw new HttpError(503, '酒馆扩展兼容服务未初始化');
    }
    const api = registry.publicApi;
    // Delegate `/api/tavern/ext/user-scripts/*` and `/api/tavern/ext/st-extensions/*`
    if (segments[1] === 'user-scripts' || segments[1] === 'st-extensions') {
        return await handleStCompatExtSubroute(deps, method, segments, req, res);
    }
    // GET /api/tavern/ext/capabilities
    if (segments.length === 2 && segments[1] === 'capabilities' && method === 'GET') {
        sendOk(res, api.getCapabilities());
        return true;
    }
    // GET|POST /api/tavern/ext/worldbooks?sessionId=...&includeDisabled=1
    if (segments.length === 2 && segments[1] === 'worldbooks') {
        if (method === 'GET') {
            const sid = url.searchParams.get('sessionId')?.trim() || undefined;
            const includeDisabled = url.searchParams.get('includeDisabled') === '1' || url.searchParams.get('includeDisabled') === 'true';
            sendOk(res, { worldbooks: api.listWorldbooksWithEntries({ sessionId: sid, includeDisabled }) });
            return true;
        }
        if (method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            const name = String(body.name || '').trim();
            if (!name)
                throw new HttpError(400, '创建世界书需要非空 name');
            const created = deps.libraryStore.saveWorldbook({
                id: '',
                name,
                enabled: body.enabled !== false,
                triggerMode: 'keyword',
                source: 'global',
                entries: Array.isArray(body.entries) ? body.entries : [],
                updatedAt: Date.now(),
            });
            sendOk(res, api.getWorldbookWithEntries(created.id, true) ?? created, 201);
            return true;
        }
    }
    // GET|POST|PUT /api/tavern/ext/worldbooks/:id/entries?includeDisabled=1
    if (segments.length === 4 && segments[1] === 'worldbooks' && segments[3] === 'entries') {
        const bookId = validateIdParam(decodeURIComponent(segments[2]));
        if (method === 'GET') {
            const includeDisabled = url.searchParams.get('includeDisabled') === '1' || url.searchParams.get('includeDisabled') === 'true';
            const book = api.getWorldbookWithEntries(bookId, includeDisabled);
            if (!book)
                throw new HttpError(404, `未找到世界书：${bookId}`);
            sendOk(res, book);
            return true;
        }
        if (method === 'POST' || method === 'PUT') {
            const existing = deps.libraryStore.getWorldbook(bookId);
            if (!existing)
                throw new HttpError(404, `未找到世界书：${bookId}`);
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            const incoming = Array.isArray(body.entries)
                ? body.entries
                : body.entry
                    ? [body.entry]
                    : [body];
            const normalizeIncoming = (raw, idx) => ({
                id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `ext_e_${Date.now()}_${idx}`,
                name: String(raw.name ?? raw.comment ?? '').trim() || `词条 #${idx + 1}`,
                keys: Array.isArray(raw.keys) ? raw.keys.map(String) : [],
                secondaryKeys: Array.isArray(raw.secondaryKeys) ? raw.secondaryKeys.map(String) : [],
                content: String(raw.content ?? ''),
                constant: Boolean(raw.constant),
                selective: Boolean(raw.selective),
                enabled: raw.enabled !== false,
                order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 100,
                position: raw.position === 'before' ? 'before' : 'after',
                ...(typeof raw.comment === 'string' ? { comment: raw.comment } : {}),
            });
            const nextEntries = body.replaceAll
                ? incoming.map(normalizeIncoming)
                : (() => {
                    const list = existing.entries.slice();
                    incoming.forEach((raw, idx) => {
                        const norm = normalizeIncoming(raw, idx);
                        const found = list.findIndex((e) => e.id === norm.id);
                        if (found >= 0)
                            list[found] = norm;
                        else
                            list.push(norm);
                    });
                    return list;
                })();
            deps.libraryStore.saveWorldbook({ ...existing, entries: nextEntries });
            sendOk(res, api.getWorldbookWithEntries(bookId, true));
            return true;
        }
    }
    // PUT|PATCH|DELETE /api/tavern/ext/worldbooks/:id/entries/:entryId
    if (segments.length === 5 && segments[1] === 'worldbooks' && segments[3] === 'entries') {
        const bookId = validateIdParam(decodeURIComponent(segments[2]));
        const entryId = decodeURIComponent(segments[4]);
        const existing = deps.libraryStore.getWorldbook(bookId);
        if (!existing)
            throw new HttpError(404, `未找到世界书：${bookId}`);
        if (method === 'PUT' || method === 'PATCH') {
            const patch = await readJsonBody(req, MAX_BODY_DEFAULT);
            const updated = deps.libraryStore.updateWorldbookEntry(bookId, entryId, patch);
            if (!updated)
                throw new HttpError(404, `未找到世界书词条：${entryId}`);
            sendOk(res, api.getWorldbookWithEntries(bookId, true));
            return true;
        }
        if (method === 'DELETE') {
            const nextEntries = existing.entries.filter((e) => e.id !== entryId);
            deps.libraryStore.saveWorldbook({ ...existing, entries: nextEntries });
            sendOk(res, api.getWorldbookWithEntries(bookId, true));
            return true;
        }
    }
    // POST /api/tavern/ext/aux-llm
    if (segments.length === 2 && segments[1] === 'aux-llm' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        try {
            const result = await api.callAuxLlm(body);
            sendOk(res, result);
        }
        catch (err) {
            throw new HttpError(502, err instanceof Error ? err.message : '副模型调用失败');
        }
        return true;
    }
    // GET /api/tavern/ext/settings
    if (segments.length === 2 && segments[1] === 'settings' && method === 'GET') {
        sendOk(res, { namespaces: api.listGlobalNamespaces() });
        return true;
    }
    // GET|POST|PUT|DELETE /api/tavern/ext/settings/:namespace
    if (segments.length === 3 && segments[1] === 'settings') {
        const ns = decodeURIComponent(segments[2]);
        try {
            if (method === 'GET') {
                sendOk(res, { namespace: ns, data: api.getGlobalSettings(ns) });
                return true;
            }
            if (method === 'PUT' || method === 'POST') {
                const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                const value = body && typeof body === 'object' && 'data' in body ? body.data : body;
                const saved = api.setGlobalSettings(ns, value);
                sendOk(res, { namespace: ns, data: saved });
                return true;
            }
            if (method === 'DELETE') {
                api.deleteGlobalSettings(ns);
                sendOk(res, { namespace: ns, deleted: true });
                return true;
            }
        }
        catch (err) {
            throw new HttpError(400, err instanceof Error ? err.message : '扩展全局设置操作失败');
        }
    }
    // /api/tavern/ext/sessions/:sid/...
    if (segments[1] === 'sessions' && segments.length >= 4) {
        const sid = validateIdParam(decodeURIComponent(segments[2]));
        const sub = segments[3];
        // GET /api/tavern/ext/sessions/:sid/context
        if (segments.length === 4 && sub === 'context' && method === 'GET') {
            const maxMsgs = Number(url.searchParams.get('maxMessages') || 20);
            sendOk(res, api.getSessionContext(sid, maxMsgs));
            return true;
        }
        // GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/prompts
        if (segments.length === 4 && sub === 'prompts') {
            if (method === 'GET') {
                sendOk(res, { sessionId: sid, injections: api.listPromptInjections(sid) });
                return true;
            }
            if (method === 'POST' || method === 'PUT') {
                const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                try {
                    const injections = api.setPromptInjection(sid, body);
                    sendOk(res, { sessionId: sid, injections });
                }
                catch (err) {
                    throw new HttpError(400, err instanceof Error ? err.message : '写入扩展提示词注入失败');
                }
                return true;
            }
            if (method === 'DELETE') {
                const ns = url.searchParams.get('namespace') || undefined;
                try {
                    const injections = api.clearAllPromptInjections(sid, ns);
                    sendOk(res, { sessionId: sid, injections });
                }
                catch (err) {
                    throw new HttpError(400, err instanceof Error ? err.message : '清空扩展提示词注入失败');
                }
                return true;
            }
        }
        // DELETE /api/tavern/ext/sessions/:sid/prompts/:key
        if (segments.length === 5 && sub === 'prompts' && method === 'DELETE') {
            const key = decodeURIComponent(segments[4]);
            try {
                const injections = api.clearPromptInjection(sid, key);
                sendOk(res, { sessionId: sid, injections });
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '删除扩展提示词注入失败');
            }
            return true;
        }
        // POST|PUT /api/tavern/ext/sessions/:sid/variables/patch
        if (segments.length === 5 && sub === 'variables' && segments[4] === 'patch' && (method === 'POST' || method === 'PUT')) {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            try {
                const updated = api.patchVariables(sid, body);
                sendOk(res, updated);
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '更新会话变量失败');
            }
            return true;
        }
        // GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/data/:namespace
        if (segments.length === 5 && sub === 'data') {
            const ns = decodeURIComponent(segments[4]);
            try {
                if (method === 'GET') {
                    sendOk(res, { sessionId: sid, namespace: ns, data: api.getExtData(sid, ns) });
                    return true;
                }
                if (method === 'POST' || method === 'PUT') {
                    const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                    const value = body && typeof body === 'object' && 'data' in body ? body.data : body;
                    const saved = api.setExtData(sid, ns, value);
                    sendOk(res, { sessionId: sid, namespace: ns, data: saved });
                    return true;
                }
                if (method === 'DELETE') {
                    api.deleteExtData(sid, ns);
                    sendOk(res, { sessionId: sid, namespace: ns, deleted: true });
                    return true;
                }
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '会话扩展数据操作失败');
            }
        }
        // GET /api/tavern/ext/sessions/:sid/tables
        if (segments.length === 4 && sub === 'tables' && method === 'GET') {
            sendOk(res, { sessionId: sid, tables: api.listTables(sid) });
            return true;
        }
        // GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId
        if (segments.length === 5 && sub === 'tables') {
            const tableId = decodeURIComponent(segments[4]);
            try {
                if (method === 'GET') {
                    sendOk(res, api.getTable(sid, tableId));
                    return true;
                }
                if (method === 'POST' || method === 'PUT') {
                    const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                    sendOk(res, api.upsertTableMeta(sid, tableId, body));
                    return true;
                }
                if (method === 'DELETE') {
                    const deleted = api.deleteTable(sid, tableId);
                    sendOk(res, { sessionId: sid, tableId, deleted });
                    return true;
                }
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '扩展数据表操作失败');
            }
        }
        // POST /api/tavern/ext/sessions/:sid/tables/:tableId/rows
        if (segments.length === 6 && sub === 'tables' && segments[5] === 'rows' && method === 'POST') {
            const tableId = decodeURIComponent(segments[4]);
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            try {
                const rowData = body && typeof body === 'object' && body.data && typeof body.data === 'object' && !Array.isArray(body.data)
                    ? body.data
                    : body;
                const resObj = api.insertTableRow(sid, tableId, rowData, {
                    rowId: body.rowId,
                    title: body.title,
                    columns: body.columns,
                });
                sendOk(res, resObj, 201);
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '新增数据行失败');
            }
            return true;
        }
        // PUT|POST|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId/rows/:rowId
        if (segments.length === 7 && sub === 'tables' && segments[5] === 'rows') {
            const tableId = decodeURIComponent(segments[4]);
            const rowId = decodeURIComponent(segments[6]);
            try {
                if (method === 'PUT' || method === 'POST') {
                    const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                    const patch = body?.patch && typeof body.patch === 'object'
                        ? body.patch
                        : body?.data && typeof body.data === 'object'
                            ? body.data
                            : body;
                    sendOk(res, api.updateTableRow(sid, tableId, rowId, patch, body?.replace === true));
                    return true;
                }
                if (method === 'DELETE') {
                    sendOk(res, api.deleteTableRow(sid, tableId, rowId));
                    return true;
                }
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '更新/删除数据行失败');
            }
        }
    }
    return false;
}

/**
 * Layer 3 — Inspector & Debugging Lab HTTP Routes:
 *  - GET    /api/tavern/sessions/:sid/inspector  (live traces + worldbook trace + prompt stats)
 *  - DELETE /api/tavern/sessions/:sid/inspector  (clear in-memory traces for session)
 *  - POST   /api/tavern/inspector/lab            (interactive Regex + HUD + Semantic + EJS + Worldbook lab)
 */
function buildSessionInspector(deps, sessionId) {
    const { ctx, paths, libraryStore, sessionStore, requestTraceStore } = deps;
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId);
    const resources = resolveSessionResources(binding, libraryStore);
    const config = libraryStore.getConfig();
    const messages = binding.enabled ? readSessionMessagesFast(ctx, paths, sessionId) : [];
    let lastUserMessage = '';
    let lastCharMessage = '';
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (!lastUserMessage && msg.role === 'user')
            lastUserMessage = msg.text;
        else if (!lastCharMessage && msg.role === 'assistant')
            lastCharMessage = msg.text;
        if (lastUserMessage && lastCharMessage)
            break;
    }
    const recentText = messages
        .slice(-12)
        .map((m) => m.text)
        .join('\n\n');
    const scanSlice = config.worldbookScanDepth > 0
        ? messages.slice(-Math.max(config.worldbookScanDepth, 12))
        : messages;
    const recentMessages = scanSlice.map((m) => ({ role: m.role, text: m.text }));
    const variables = sessionStore.getVariables(sessionId, resources.card?.initvarData ?? null, messages);
    const memory = sessionStore.getMemory(sessionId);
    const promptPreview = buildSystemPrompt({
        card: resources.card,
        persona: resources.persona,
        worldbooks: resources.worldbooks,
        writingPreset: resources.writingPreset,
        binding,
        config,
        memory,
        variables: variables.state,
        recentText,
        recentMessages,
        lastUserMessage,
        lastCharMessage,
        isZeroToolPreset: isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId)),
    });
    const scanOptions = {
        depth: config.worldbookScanDepth,
        userOnly: config.worldbookScanUserOnly,
        assistantChars: config.worldbookScanAssistantChars,
        maxEntries: config.worldbookMaxEntries,
    };
    const haystack = recentMessages.length > 0 ? buildWorldbookHaystack(recentMessages, scanOptions) : recentText;
    const ejsCtx = {
        variables: variables.state,
        worldbooks: resources.worldbooks,
    };
    const worldbookTrace = traceWorldbookSelection(resources.worldbooks, haystack, binding.worldbookMode, 48_000, scanOptions, ejsCtx);
    return {
        sessionId,
        traces: requestTraceStore ? requestTraceStore.list(sessionId) : [],
        diagnostics: requestTraceStore ? requestTraceStore.listDiagnostics(sessionId) : [],
        worldbookTrace,
        promptStats: promptPreview.stats,
    };
}
async function handleInspectorLabRoute(deps, method, segments, req, res) {
    if (segments.length !== 2 || segments[0] !== 'inspector' || segments[1] !== 'lab' || method !== 'POST') {
        return false;
    }
    const { ctx, paths, libraryStore, sessionStore } = deps;
    const body = await readJsonBody(req, MAX_BODY_DEFAULT);
    const sid = body.sessionId ? validateIdParam(body.sessionId) : '';
    const cfg = libraryStore.getConfig();
    const binding = sid ? resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid) : null;
    const resources = binding ? resolveSessionResources(binding, libraryStore) : null;
    const rules = resources ? resources.activeRegexRules : libraryStore.listRegexRules();
    const macros = {
        user: resources?.persona?.name || '用户',
        char: resources?.card?.name || '角色',
        persona: resources?.persona?.description || '',
    };
    const mode = body.mode === 'prompt' ? 'prompt' : 'display';
    const placement = body.placement === 1 ? 1 : 2;
    const sampleText = String(body.sampleText ?? '');
    const regexTrace = traceRegexRules(sampleText, rules, {
        placement,
        mode,
        depth: typeof body.depth === 'number' && Number.isFinite(body.depth) ? body.depth : undefined,
        macros,
    });
    const statusBarHtml = cfg.enableCardHtmlSandbox ? regexTrace.statusBarHtml : null;
    const vars = sid
        ? sessionStore.getVariables(sid, resources?.card?.initvarData ?? null).state
        : {};
    const fallback = !statusBarHtml && cfg.enableStatusFallback
        ? parseStatusFallback(sampleText, Object.keys(vars).length > 0 ? vars : null)
        : null;
    const semantic = extractSemanticTags(regexTrace.finalText);
    const options = extractInteractiveOptions(regexTrace.finalText);
    const semanticSummary = {
        thinkingCount: semantic.cotBlocks.length,
        summaryCount: semantic.detailsBlocks.length,
        commentCount: semantic.commentBlocks.length,
        optionCount: options.length,
        options,
        cleanedStoryChars: regexTrace.finalText.length,
    };
    const worldbooks = resources ? resources.worldbooks : libraryStore.listWorldbooks();
    const ejsCtx = { variables: vars, worldbooks };
    let ejsOutput;
    if (typeof body.testEjs === 'string' && body.testEjs.trim()) {
        ejsOutput = expandMacros(evaluateEjsTemplate(body.testEjs, ejsCtx), macros);
    }
    let worldbookTrace;
    if (typeof body.testWorldbookInput === 'string' && body.testWorldbookInput.trim()) {
        worldbookTrace = traceWorldbookSelection(worldbooks, body.testWorldbookInput, binding?.worldbookMode ?? 'inherit', 48_000, {
            depth: cfg.worldbookScanDepth,
            userOnly: cfg.worldbookScanUserOnly,
            assistantChars: cfg.worldbookScanAssistantChars,
            maxEntries: cfg.worldbookMaxEntries,
        }, ejsCtx);
    }
    const resp = {
        regexSteps: regexTrace.steps,
        appliedCount: regexTrace.appliedCount,
        finalText: regexTrace.finalText,
        statusBarHtml,
        renderedArtifacts: regexTrace.renderedArtifacts.map((a) => ({
            ruleId: a.ruleId,
            ruleName: a.ruleName,
            dialect: a.dialect,
            position: a.position,
            chars: a.html.length,
            html: a.html,
        })),
        fallback,
        semanticSummary,
        ...(ejsOutput !== undefined ? { ejsOutput } : {}),
        ...(worldbookTrace ? { worldbookTrace } : {}),
    };
    sendOk(res, resp);
    return true;
}

/**
 * Layer 3 — Library CRUD & Import/Export HTTP routes (`/api/tavern/{cards,worldbooks,presets,personas,regex}/*`).
 */
const MAX_REMOTE_CARD_BYTES = 35 * 1024 * 1024; // 35 MB remote PNG/JSON download cap
async function handleCardImportFromUrl(deps, body) {
    const rawUrl = String(body.url || '').trim();
    if (!rawUrl) {
        throw new HttpError(400, '请输入角色卡下载链接（https://...）');
    }
    let parsedUrl;
    try {
        parsedUrl = new URL(rawUrl);
    }
    catch {
        throw new HttpError(400, '角色卡链接格式无效，请粘贴完整的 https:// 链接');
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        throw new HttpError(400, '仅支持 http:// 或 https:// 角色卡链接');
    }
    if (isBlockedPrivateHost(parsedUrl.hostname)) {
        throw new HttpError(400, '不允许从本机或内网地址导入角色卡');
    }
    let fetched;
    try {
        fetched = await fetchBufferWithSystemProxy(parsedUrl.toString(), {
            maxBytes: MAX_REMOTE_CARD_BYTES,
            timeoutMs: 35_000,
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) dsh-tavern',
            accept: 'image/png,application/json,*/*;q=0.8',
        });
    }
    catch (err) {
        if (err instanceof RemoteSizeLimitError) {
            throw new HttpError(413, '远程角色卡文件超过 35 MB 上限');
        }
        if (err instanceof RemoteUrlBlockedError) {
            throw new HttpError(400, err.message);
        }
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(502, `下载角色卡失败（请确认代理软件已开启或链接未过期，也可在浏览器另存 PNG 后拖入）：${msg}`);
    }
    if (fetched.status < 200 || fetched.status >= 300) {
        throw new HttpError(502, fetched.status === 403 || fetched.status === 404 || fetched.status === 410
            ? `远程角色卡链接已失效或无权访问（HTTP ${fetched.status}，Discord 链接具有时效性，请重新获取）`
            : `下载角色卡失败（HTTP ${fetched.status}）`);
    }
    const contentType = fetched.contentType;
    const buf = fetched.buffer;
    if (buf.length === 0) {
        throw new HttpError(400, '远程链接返回了空文件');
    }
    // Detect HTML error/login pages cleanly instead of throwing cryptic JSON parse errors
    if (!isPngBytes(buf) &&
        (contentType.includes('text/html') || /^\s*<(?:!doctype|html)\b/i.test(buf.subarray(0, 256).toString('utf8')))) {
        throw new HttpError(400, '该链接返回的是网页而非 PNG/JSON 角色卡（可能已过期或需要登录，请下载后拖入）');
    }
    let finalParsed = parsedUrl;
    try {
        finalParsed = new URL(fetched.finalUrl);
    }
    catch {
        // keep initial parsedUrl
    }
    const pathTail = decodeURIComponent(finalParsed.pathname.split('/').filter(Boolean).pop() || '');
    const fileName = /\.(?:png|json)$/i.test(pathTail)
        ? pathTail
        : isPngBytes(buf)
            ? 'remote-card.png'
            : 'remote-card.json';
    return handleCardImport(deps, {
        fileName,
        fileBase64: buf.toString('base64'),
        dryRun: body.dryRun,
        importEmbeddedWorldbook: body.importEmbeddedWorldbook,
    });
}
function handleCardImport(deps, body) {
    const fileName = String(body.fileName || 'card').trim();
    const fallbackName = fileName.replace(/\.(?:png|json)$/i, '').trim() || '未命名角色';
    let rawCard;
    let avatarDataUrl;
    if (typeof body.fileBase64 === 'string' && body.fileBase64.trim()) {
        const cleaned = body.fileBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
        const buf = Buffer.from(cleaned, 'base64');
        if (isPngBytes(buf)) {
            try {
                rawCard = extractPngCardJson(buf, (compressed) => inflateSync(compressed));
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '无法解析 PNG 角色卡数据');
            }
            if (buf.length <= MAX_AVATAR_BYTES) {
                avatarDataUrl = `data:image/png;base64,${cleaned}`;
            }
        }
        else {
            try {
                const parsed = JSON.parse(buf.toString('utf8'));
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new Error('角色卡 JSON 顶层必须是对象');
                }
                rawCard = parsed;
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '无法解析角色卡文件');
            }
        }
    }
    else if (typeof body.jsonText === 'string' && body.jsonText.trim()) {
        try {
            const parsed = JSON.parse(body.jsonText);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('角色卡 JSON 顶层必须是对象');
            }
            rawCard = parsed;
        }
        catch (err) {
            throw new HttpError(400, err instanceof Error ? err.message : '无效的角色卡 JSON');
        }
        if (typeof body.avatarDataUrl === 'string' &&
            /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(body.avatarDataUrl) &&
            Buffer.byteLength(body.avatarDataUrl, 'utf8') <= MAX_AVATAR_BYTES * 2) {
            avatarDataUrl = body.avatarDataUrl;
        }
    }
    else {
        throw new HttpError(400, '请提供 PNG Base64（fileBase64）或角色卡 JSON（jsonText）');
    }
    const inspection = inspectAndParseCard(rawCard, { avatarDataUrl, fallbackName });
    if (body.dryRun === true) {
        return { inspection, saved: false };
    }
    let savedWorldbook = null;
    if (inspection.embeddedWorldbook && body.importEmbeddedWorldbook !== false) {
        savedWorldbook = deps.libraryStore.saveWorldbook(inspection.embeddedWorldbook);
    }
    const cardToSave = {
        ...inspection.card,
        embeddedWorldbookId: savedWorldbook?.id,
    };
    const savedCard = deps.libraryStore.saveCard(cardToSave);
    return {
        inspection,
        saved: true,
        card: savedCard,
        embeddedWorldbook: savedWorldbook,
    };
}
async function handleEntityCrud(method, segments, req, res, opts) {
    const limit = opts.maxBodyBytes ?? MAX_BODY_DEFAULT;
    if (segments.length === 1 && method === 'GET') {
        sendOk(res, opts.list());
        return true;
    }
    if (segments.length === 1 && method === 'POST') {
        const body = await readJsonBody(req, limit);
        opts.validateCreate?.(body);
        sendOk(res, opts.create(body), 201);
        return true;
    }
    if (segments.length === 2) {
        const id = validateIdParam(segments[1]);
        if (method === 'GET' && opts.get) {
            const item = opts.get(id);
            if (!item)
                throw new HttpError(404, `${opts.label}不存在：${id}`);
            sendOk(res, item);
            return true;
        }
        if (method === 'PUT' || method === 'POST') {
            const body = await readJsonBody(req, limit);
            const updated = opts.update(id, body);
            if (!updated)
                throw new HttpError(404, `${opts.label}不存在：${id}`);
            sendOk(res, updated);
            return true;
        }
        if (method === 'DELETE') {
            const deleted = opts.remove(id);
            if (!deleted)
                throw new HttpError(404, `${opts.label}不存在：${id}`);
            sendOk(res, { deleted: true, id });
            return true;
        }
    }
    return false;
}
async function handleLibraryRoute(deps, method, segments, url, req, res) {
    const { ctx, paths, libraryStore, sessionStore } = deps;
    const resource = segments[0];
    if (resource === 'cards') {
        if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_CARD_IMPORT);
            const result = handleCardImport(deps, body);
            sendOk(res, result, result.saved ? 201 : 200);
            return true;
        }
        if (segments.length === 2 && segments[1] === 'import-url' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            const result = await handleCardImportFromUrl(deps, body);
            sendOk(res, result, result.saved ? 201 : 200);
            return true;
        }
        if (segments.length === 3 && segments[2] === 'avatar' && method === 'GET') {
            const id = validateIdParam(segments[1]);
            const card = libraryStore.getCard(id);
            if (!card || !card.avatar)
                throw new HttpError(404, `角色卡头像不存在：${id}`);
            const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(card.avatar);
            if (!m)
                throw new HttpError(404, `角色卡头像格式无效：${id}`);
            const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
            res.writeHead(200, {
                'Content-Type': m[1].toLowerCase(),
                'Content-Length': String(buf.length),
                'Cache-Control': 'private, max-age=86400',
            });
            res.end(buf);
            return true;
        }
        if (segments.length === 3 && segments[2] === 'export' && method === 'GET') {
            const id = validateIdParam(segments[1]);
            const card = libraryStore.getCard(id);
            if (!card)
                throw new HttpError(404, `角色卡不存在：${id}`);
            const embedded = card.embeddedWorldbookId
                ? libraryStore.getWorldbook(card.embeddedWorldbookId)
                : null;
            const stJson = exportCardAsStV2(card, embedded);
            if (url.searchParams.get('raw') === '1')
                sendJson(res, 200, stJson);
            else
                sendOk(res, stJson);
            return true;
        }
        return handleEntityCrud(method, segments, req, res, {
            label: '角色卡',
            maxBodyBytes: MAX_BODY_CARD_IMPORT,
            list: () => libraryStore.listCards(),
            get: (id) => libraryStore.getCard(id),
            create: (b) => libraryStore.createCard(b),
            update: (id, b) => libraryStore.updateCard(id, b),
            remove: (id) => libraryStore.deleteCard(id),
        });
    }
    if (resource === 'worldbooks') {
        if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_CARD_IMPORT);
            const parsed = parseImportJson(body);
            const fallbackName = String(body.name || body.fileName || '导入世界书').replace(/\.json$/i, '');
            const books = importWorldbookJson(parsed, { fallbackName, source: 'global' });
            if (books.length === 0)
                throw new HttpError(400, '未能从导入数据中解析出有效世界书条目');
            const saved = books.map((b) => libraryStore.saveWorldbook(b));
            sendOk(res, saved, 201);
            return true;
        }
        if (segments.length === 3 && segments[2] === 'export' && method === 'GET') {
            const id = validateIdParam(segments[1]);
            const book = libraryStore.getWorldbook(id);
            if (!book)
                throw new HttpError(404, `世界书不存在：${id}`);
            const exported = exportWorldbookAsSt(book);
            if (url.searchParams.get('raw') === '1')
                sendJson(res, 200, exported);
            else
                sendOk(res, exported);
            return true;
        }
        if (segments.length === 3 && segments[2] === 'meta' && (method === 'POST' || method === 'PUT')) {
            const id = validateIdParam(segments[1]);
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            const patch = {};
            if (typeof body.name === 'string')
                patch.name = body.name;
            if (typeof body.description === 'string')
                patch.description = body.description;
            if (typeof body.enabled === 'boolean')
                patch.enabled = body.enabled;
            if (body.triggerMode === 'full' || body.triggerMode === 'keyword') {
                patch.triggerMode = body.triggerMode;
            }
            const updated = libraryStore.updateWorldbook(id, patch);
            if (!updated)
                throw new HttpError(404, `世界书不存在：${id}`);
            const resp = {
                id: updated.id,
                name: updated.name,
                description: updated.description,
                enabled: updated.enabled,
                triggerMode: updated.triggerMode,
                updatedAt: updated.updatedAt,
            };
            sendOk(res, resp);
            return true;
        }
        if (segments.length === 4 &&
            segments[2] === 'entries' &&
            (method === 'POST' || method === 'PUT')) {
            const id = validateIdParam(segments[1]);
            const entryId = decodeSegment(segments[3]).trim();
            if (!entryId)
                throw new HttpError(400, '缺少词条 ID');
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            const result = libraryStore.updateWorldbookEntry(id, entryId, body);
            if (!result)
                throw new HttpError(404, `世界书或词条不存在：${id}/${entryId}`);
            const resp = {
                worldbookId: result.book.id,
                entry: result.entry,
                updatedAt: result.book.updatedAt,
            };
            sendOk(res, resp);
            return true;
        }
        return handleEntityCrud(method, segments, req, res, {
            label: '世界书',
            maxBodyBytes: MAX_BODY_CARD_IMPORT,
            list: () => libraryStore.listWorldbooks(),
            get: (id) => libraryStore.getWorldbook(id),
            create: (b) => libraryStore.createWorldbook(b),
            update: (id, b) => libraryStore.updateWorldbook(id, b),
            remove: (id) => libraryStore.deleteWorldbook(id),
        });
    }
    if (resource === 'presets') {
        if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_CARD_IMPORT);
            const parsed = parseImportJson(body);
            const fallbackName = String(body.name || body.fileName || '导入写作预设').replace(/\.json$/i, '');
            const converted = convertStPreset(parsed, fallbackName);
            sendOk(res, libraryStore.savePreset(converted), 201);
            return true;
        }
        return handleEntityCrud(method, segments, req, res, {
            label: '写作预设',
            maxBodyBytes: MAX_BODY_CARD_IMPORT,
            list: () => libraryStore.listPresets(),
            get: (id) => libraryStore.getPreset(id),
            create: (b) => libraryStore.createPreset(b),
            update: (id, b) => libraryStore.updatePreset(id, b),
            remove: (id) => libraryStore.deletePreset(id),
        });
    }
    if (resource === 'personas') {
        return handleEntityCrud(method, segments, req, res, {
            label: '玩家人设',
            list: () => libraryStore.listPersonas(),
            create: (b) => libraryStore.createPersona(b),
            update: (id, b) => libraryStore.updatePersona(id, b),
            remove: (id) => libraryStore.deletePersona(id),
        });
    }
    if (resource === 'regex') {
        if (segments.length === 2 && segments[1] === 'test' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            let rules;
            if (body.rule) {
                rules = [body.rule];
            }
            else if (Array.isArray(body.rules)) {
                rules = body.rules;
            }
            else if (body.sessionId) {
                const b = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, body.sessionId);
                rules = resolveSessionResources(b, libraryStore).activeRegexRules;
            }
            else {
                rules = libraryStore.listRegexRules();
            }
            const resObj = applyRegexRules(String(body.text ?? ''), rules, {
                placement: body.placement === 1 ? 1 : 2,
                mode: body.mode === 'prompt' ? 'prompt' : 'display',
                depth: typeof body.depth === 'number' ? body.depth : undefined,
                macros: {
                    user: body.user,
                    char: body.char,
                    persona: body.persona,
                },
            });
            sendOk(res, resObj);
            return true;
        }
        return handleEntityCrud(method, segments, req, res, {
            label: '正则规则',
            list: () => libraryStore.listRegexRules(),
            create: (b) => libraryStore.createRegexRule(b),
            update: (id, b) => libraryStore.updateRegexRule(id, b),
            remove: (id) => libraryStore.deleteRegexRule(id),
            validateCreate: (body) => {
                if (!body.findRegex || !String(body.findRegex).trim()) {
                    throw new HttpError(400, '正则规则缺少 findRegex');
                }
            },
        });
    }
    return false;
}

var pkg = {
  "version": "3.6.3"}
;

/**
 * Layer 3 — Session HTTP routes (`/api/tavern/sessions/*`).
 */
function buildSessionDetail(deps, sessionId) {
    const { ctx, paths, libraryStore, sessionStore, requestTraceStore } = deps;
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId);
    const resources = resolveSessionResources(binding, libraryStore);
    const config = libraryStore.getConfig();
    // PERFORMANCE INVARIANT (fixes GitHub #2): ordinary non-Tavern coding sessions NEVER trigger
    // multi-MB on-disk zstd log decompression just to render the disabled session header chip!
    const messages = binding.enabled ? readSessionMessagesFast(ctx, paths, sessionId) : [];
    let lastUserMessage = '';
    let lastCharMessage = '';
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (!lastUserMessage && msg.role === 'user') {
            lastUserMessage = msg.text;
        }
        else if (!lastCharMessage && msg.role === 'assistant') {
            lastCharMessage = msg.text;
        }
        if (lastUserMessage && lastCharMessage)
            break;
    }
    const recentText = messages
        .slice(-12)
        .map((m) => m.text)
        .join('\n\n');
    const scanSlice = config.worldbookScanDepth > 0
        ? messages.slice(-Math.max(config.worldbookScanDepth, 12))
        : messages;
    const recentMessages = scanSlice.map((m) => ({ role: m.role, text: m.text }));
    const variables = sessionStore.getVariables(sessionId, binding.enabled ? (resources.card?.initvarData ?? null) : null, binding.enabled ? messages : undefined);
    const memory = sessionStore.getMemory(sessionId);
    const greetings = getCardGreetings(resources.card);
    const defaultGreetingIndex = greetings.length > 0 ? Math.min(Math.max(binding.greetingIndex, 0), greetings.length - 1) : 0;
    const promptPreview = buildSystemPrompt({
        card: resources.card,
        persona: resources.persona,
        worldbooks: resources.worldbooks,
        writingPreset: resources.writingPreset,
        binding,
        config,
        memory,
        variables: variables.state,
        recentText,
        recentMessages,
        lastUserMessage,
        lastCharMessage,
        isZeroToolPreset: binding.enabled
            ? isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId))
            : false,
    });
    return {
        sessionId,
        binding,
        card: resources.card,
        writingPreset: resources.writingPreset,
        persona: resources.persona,
        worldbooks: resources.worldbooks,
        variables,
        memory,
        greetings,
        defaultGreetingIndex,
        promptPreview,
        activeRegexRules: resources.activeRegexRules,
        lastStreamDiagnostic: requestTraceStore?.getActiveDiagnostic(sessionId) ?? null,
    };
}
async function handleSessionRoute(deps, method, segments, url, req, res) {
    const { ctx, paths, libraryStore, sessionStore } = deps;
    // GET /api/tavern/sessions
    if (segments.length === 1 && method === 'GET') {
        const list = await listSessions(ctx, paths, sessionStore, libraryStore);
        sendOk(res, list);
        return true;
    }
    if (segments.length < 2)
        return false;
    const sid = validateIdParam(segments[1]);
    // GET /api/tavern/sessions/:sid
    if (segments.length === 2 && method === 'GET') {
        sendOk(res, buildSessionDetail(deps, sid));
        return true;
    }
    const sub = segments[2];
    // GET/DELETE /api/tavern/sessions/:sid/stream-status
    if (sub === 'stream-status' && segments.length === 3) {
        if (method === 'GET') {
            const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid);
            const messages = binding.enabled ? readSessionMessagesFast(ctx, paths, sid) : [];
            let lastUserMessage = '';
            for (let i = messages.length - 1; i >= 0; i--) {
                if (messages[i]?.role === 'user' && messages[i]?.text.trim()) {
                    lastUserMessage = messages[i].text.trim();
                    break;
                }
            }
            const resp = {
                sessionId: sid,
                diagnostic: deps.requestTraceStore?.getActiveDiagnostic(sid) ?? null,
                lastUserMessage,
            };
            sendOk(res, resp);
            return true;
        }
        if (method === 'DELETE') {
            const diagId = url.searchParams.get('id') || undefined;
            deps.requestTraceStore?.dismissDiagnostic(sid, diagId);
            sendOk(res, { dismissed: true, sessionId: sid });
            return true;
        }
    }
    // GET/DELETE /api/tavern/sessions/:sid/inspector
    if (sub === 'inspector' && segments.length === 3) {
        if (method === 'GET') {
            sendOk(res, buildSessionInspector(deps, sid));
            return true;
        }
        if (method === 'DELETE') {
            deps.requestTraceStore?.clear(sid);
            sendOk(res, { cleared: true, sessionId: sid });
            return true;
        }
    }
    // GET/POST /api/tavern/sessions/:sid/archive
    if (sub === 'archive' && segments.length === 3) {
        if (method === 'GET') {
            sendOk(res, exportSessionArchive(libraryStore, sessionStore, sid, pkg.version));
            return true;
        }
        if (method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            try {
                const result = importSessionArchive(libraryStore, sessionStore, sid, body.archive, {
                    includeBinding: body.includeBinding !== false,
                    includeVariables: body.includeVariables !== false,
                    includeMemory: body.includeMemory !== false,
                });
                const resp = {
                    sessionId: sid,
                    ...result,
                    detail: buildSessionDetail(deps, sid),
                };
                sendOk(res, resp);
            }
            catch (err) {
                throw new HttpError(400, err instanceof Error ? err.message : '导入会话存档失败');
            }
            return true;
        }
    }
    // PUT/POST /api/tavern/sessions/:sid/binding
    if (sub === 'binding' && segments.length === 3 && (method === 'PUT' || method === 'POST')) {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        const patch = {};
        if (body.enabled !== undefined)
            patch.enabled = body.enabled;
        if (body.cardId !== undefined)
            patch.cardId = body.cardId;
        if (body.writingPresetId !== undefined)
            patch.writingPresetId = body.writingPresetId;
        if (body.disabledWritingModuleIds !== undefined) {
            patch.disabledWritingModuleIds = body.disabledWritingModuleIds;
        }
        if (body.personaId !== undefined)
            patch.personaId = body.personaId;
        if (body.worldbookIds !== undefined)
            patch.worldbookIds = body.worldbookIds;
        if (body.worldbookSelectionExplicit !== undefined) {
            patch.worldbookSelectionExplicit = body.worldbookSelectionExplicit;
        }
        if (body.disabledWorldbookEntryIds !== undefined) {
            patch.disabledWorldbookEntryIds = body.disabledWorldbookEntryIds;
        }
        if (body.worldbookMode !== undefined)
            patch.worldbookMode = body.worldbookMode;
        if (body.greetingIndex !== undefined)
            patch.greetingIndex = body.greetingIndex;
        if (body.authorNote !== undefined)
            patch.authorNote = body.authorNote;
        if (body.authorNoteEnabled !== undefined)
            patch.authorNoteEnabled = body.authorNoteEnabled;
        if (body.authorNotePosition !== undefined)
            patch.authorNotePosition = body.authorNotePosition;
        if (body.authorNoteDepth !== undefined)
            patch.authorNoteDepth = body.authorNoteDepth;
        if (body.authorNoteRole !== undefined)
            patch.authorNoteRole = body.authorNoteRole;
        sessionStore.saveBinding(sid, patch);
        sendOk(res, buildSessionDetail(deps, sid));
        return true;
    }
    // GET/POST /api/tavern/sessions/:sid/variables
    if (sub === 'variables' && segments.length === 3) {
        const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid);
        const resources = resolveSessionResources(binding, libraryStore);
        const messages = readSessionTextMessages(paths.sessionsRoot, sid);
        if (method === 'GET') {
            const vars = sessionStore.getVariables(sid, resources.card?.initvarData ?? null, messages);
            sendOk(res, vars);
            return true;
        }
        if (method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            // Ensure initialized before applying edits
            const current = sessionStore.getVariables(sid, resources.card?.initvarData ?? null, messages);
            let response;
            switch (body.mode) {
                case 'merge': {
                    const updated = sessionStore.mergePatch(sid, body.patch ?? {}, body.source ?? 'manual', body.floor ?? 0);
                    response = { variables: updated };
                    break;
                }
                case 'replace': {
                    const updated = sessionStore.replaceState(sid, body.state ?? {}, body.source ?? 'manual', body.floor ?? 0);
                    response = { variables: updated };
                    break;
                }
                case 'reset': {
                    const updated = sessionStore.resetToInitvar(sid, resources.card?.initvarData ?? null);
                    response = { variables: updated };
                    break;
                }
                case 'extract': {
                    if (typeof body.messageText === 'string' && body.messageText.trim()) {
                        const updated = sessionStore.applyMessage(sid, body.messageText, body.floor ?? 0, body.source ?? 'message');
                        response = { variables: updated };
                    }
                    else {
                        let latest = current;
                        for (const m of messages) {
                            latest = sessionStore.applyMessage(sid, m.text, m.floor, 'message');
                        }
                        response = { variables: latest };
                    }
                    break;
                }
                case 'generate': {
                    const baseState = body.state && typeof body.state === 'object' && !Array.isArray(body.state)
                        ? body.state
                        : current.state;
                    const generated = generateUpdateBlock(baseState, body.patch ?? {});
                    const updated = generated.diffs.length > 0
                        ? sessionStore.replaceState(sid, generated.state, body.source ?? 'manual', body.floor ?? 0)
                        : current;
                    response = { variables: updated, generatedBlock: generated.block };
                    break;
                }
                case 'rollback': {
                    if (!body.snapshotId) {
                        throw new HttpError(400, '回滚操作缺少 snapshotId');
                    }
                    try {
                        const updated = sessionStore.rollbackToSnapshot(sid, body.snapshotId);
                        response = { variables: updated };
                    }
                    catch (err) {
                        throw new HttpError(404, err instanceof Error ? err.message : '未找到指定变量快照');
                    }
                    break;
                }
                default:
                    throw new HttpError(400, `不支持的变量操作模式：${String(body.mode)}`);
            }
            sendOk(res, response);
            return true;
        }
    }
    // Memory endpoints under /api/tavern/sessions/:sid/memory[...]
    if (sub === 'memory') {
        if (segments.length === 4 && segments[3] === 'summarize' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            try {
                const result = await summarizeSessionMemory(paths, libraryStore, sessionStore, sid, {
                    maxMessages: body.maxMessages,
                });
                sendOk(res, result);
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                const status = /HTTP \d+|请求失败|返回内容为空/.test(msg) ? 502 : 400;
                sendErr(res, status, msg);
            }
            return true;
        }
        if (segments.length === 4 && segments[3] === 'compact' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            try {
                const result = await compactSessionMemories(paths, libraryStore, sessionStore, sid, {
                    keepLatest: body.keepLatest,
                });
                sendOk(res, result);
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                const status = /HTTP \d+|请求失败|返回内容为空/.test(msg) ? 502 : 400;
                sendErr(res, status, msg);
            }
            return true;
        }
        if (segments.length === 4 && method === 'DELETE') {
            const memId = decodeSegment(segments[3]);
            const result = sessionStore.deleteMemoryItem(sid, memId);
            sendOk(res, result);
            return true;
        }
        if (segments.length === 3) {
            if (method === 'GET') {
                sendOk(res, sessionStore.getMemory(sid));
                return true;
            }
            if (method === 'POST') {
                const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                const content = String(body.content ?? '').trim();
                if (!content)
                    throw new HttpError(400, '记忆内容不能为空');
                const { item, memory } = sessionStore.addMemoryItem(sid, content, body.source ?? 'manual');
                sendOk(res, { added: item, memory }, 201);
                return true;
            }
            if (method === 'PUT') {
                const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                const memory = sessionStore.updateMemory(sid, body.items ?? [], body.lastSummarizedFloor);
                sendOk(res, memory);
                return true;
            }
            if (method === 'DELETE') {
                let memId = url.searchParams.get('id')?.trim() ?? '';
                if (!memId) {
                    const body = await readJsonBody(req, MAX_BODY_DEFAULT);
                    memId = String(body.id ?? '').trim();
                }
                if (!memId)
                    throw new HttpError(400, '缺少要删除的记忆 id');
                const result = sessionStore.deleteMemoryItem(sid, memId);
                sendOk(res, result);
                return true;
            }
        }
    }
    // POST /api/tavern/sessions/:sid/greeting (NEVER rewrites DSH session log!)
    if (sub === 'latest-paragraphs' && segments.length === 3 && method === 'GET') {
        const msgs = readSessionTextMessages(paths.sessionsRoot, sid);
        let rawText = '';
        for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].role === 'assistant' && msgs[i].text.trim()) {
                rawText = msgs[i].text;
                break;
            }
        }
        sendOk(res, {
            sessionId: sid,
            rawText,
            paragraphs: splitStoryIntoParagraphs(rawText),
        });
        return true;
    }
    if (sub === 'gallery') {
        if (segments.length === 3 && method === 'GET') {
            sendOk(res, { sessionId: sid, images: sessionStore.listGallery(sid) });
            return true;
        }
        if (segments.length === 4 && method === 'DELETE') {
            const imageId = decodeSegment(segments[3]);
            const result = sessionStore.deleteGalleryImage(sid, imageId);
            if (!result.deleted)
                throw new HttpError(404, `插图不存在：${imageId}`);
            sendOk(res, { deleted: true, sessionId: sid, images: result.images });
            return true;
        }
    }
    if (sub === 'greeting' && segments.length === 3 && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid);
        const resources = resolveSessionResources(binding, libraryStore);
        const greetings = getCardGreetings(resources.card);
        if (greetings.length === 0) {
            const emptyResp = {
                inserted: false,
                replaced: false,
                index: 0,
                text: '',
                note: '当前会话绑定的角色卡未配置开场白。',
            };
            sendOk(res, emptyResp);
            return true;
        }
        const cfg = libraryStore.getConfig();
        let index;
        if (typeof body.index === 'number' && Number.isFinite(body.index)) {
            const norm = Math.floor(body.index);
            index = ((norm % greetings.length) + greetings.length) % greetings.length;
        }
        else {
            index = cfg.greetingRotation % greetings.length;
            libraryStore.updateConfig({ greetingRotation: cfg.greetingRotation + 1 });
        }
        if (sessionStore.hasBinding(sid) || binding.enabled) {
            sessionStore.saveBinding(sid, { ...binding, greetingIndex: index });
        }
        const macros = {
            user: resources.persona?.name || '用户',
            char: resources.card?.name || '角色',
            persona: resources.persona?.description || '',
        };
        const preparedText = stripGreetingEnvelopes(expandMacros(greetings[index] ?? '', macros));
        const resp = {
            inserted: true,
            replaced: body.replace === true,
            index,
            text: preparedText,
            note: '已生成展开宏后的开场白文本（安全只读，不修改 DSH 会话日志）。',
        };
        sendOk(res, resp);
        return true;
    }
    return false;
}

/**
 * Layer 3 — Bootstrap, providers, config, backup, migration, preset sync & preview routes.
 */
const LITE_AVATAR_INLINE_MAX_CHARS = 64 * 1024;
function toLiteCard(card) {
    const avatar = card.avatar && card.avatar.length > LITE_AVATAR_INLINE_MAX_CHARS && card.avatar.startsWith('data:image/')
        ? `/api/tavern/cards/${encodeURIComponent(card.id)}/avatar?v=${card.updatedAt}`
        : card.avatar;
    return {
        id: card.id,
        name: card.name,
        creator: card.creator,
        tags: card.tags,
        description: card.description.length > 240 ? card.description.slice(0, 240) : card.description,
        personality: '',
        scenario: card.scenario.length > 240 ? card.scenario.slice(0, 240) : card.scenario,
        firstMessage: '',
        alternateGreetings: [],
        avatar,
        appearancePrompt: card.appearancePrompt,
        regexScripts: card.regexScripts.map((r) => ({ ...r, replaceString: '' })),
        helperScripts: card.helperScripts.map((h) => ({
            id: h.id,
            name: h.name,
            enabled: h.enabled,
            framework: h.framework,
        })),
        initvarData: null,
        embeddedWorldbookId: card.embeddedWorldbookId,
        compatSummary: card.compatSummary,
        lite: true,
        updatedAt: card.updatedAt,
    };
}
function toLiteWorldbook(book) {
    let totalChars = 0;
    const entries = book.entries.map((e) => {
        const len = e.content.length;
        totalChars += len;
        return {
            ...e,
            content: '',
            contentLength: len,
        };
    });
    return {
        ...book,
        entries,
        lite: true,
        totalChars,
    };
}
function toLitePreset(preset) {
    let totalChars = 0;
    const modules = preset.modules.map((m) => {
        const len = m.content.length;
        totalChars += len;
        return {
            ...m,
            content: '',
            contentLength: len,
        };
    });
    return {
        ...preset,
        modules,
        ...(preset.regexScripts
            ? { regexScripts: preset.regexScripts.map((r) => ({ ...r, replaceString: '' })) }
            : {}),
        lite: true,
        totalChars,
    };
}
async function handleSystemRoute(deps, method, segments, url, req, res) {
    const { ctx, paths, libraryStore, sessionStore } = deps;
    if (segments.length === 1 && segments[0] === 'bootstrap' && method === 'GET') {
        const isLite = url.searchParams.get('lite') === '1';
        const cards = libraryStore.listCards();
        const worldbooks = libraryStore.listWorldbooks();
        const presets = libraryStore.listPresets();
        const payload = {
            version: pkg.version,
            cards: isLite ? cards.map(toLiteCard) : cards,
            worldbooks: isLite ? worldbooks.map(toLiteWorldbook) : worldbooks,
            presets: isLite ? presets.map(toLitePreset) : presets,
            personas: libraryStore.listPersonas(),
            regexRules: libraryStore.listRegexRules(),
            config: libraryStore.getClientConfig(),
            dshPresetDeclared: isTavernPresetDeclared(),
            legacyDshPresetCount: countLegacyResidualPresetBlocks(paths),
            legacySkillNames: findLegacyTavernSkills(paths),
            legacyDetected: libraryStore.detectLegacyData(paths),
            ...(isLite ? { lite: true } : {}),
        };
        sendOk(res, payload);
        return true;
    }
    if (segments.length === 1 && segments[0] === 'providers' && method === 'GET') {
        sendOk(res, listDshProviders(paths));
        return true;
    }
    if (segments.length === 1 && segments[0] === 'config') {
        if (method === 'GET') {
            sendOk(res, libraryStore.getClientConfig());
            return true;
        }
        if (method === 'PUT' || method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            libraryStore.updateConfig(body);
            sendOk(res, libraryStore.getClientConfig());
            return true;
        }
    }
    if (segments.length === 1 && segments[0] === 'backup' && method === 'GET') {
        sendOk(res, libraryStore.exportBackup());
        return true;
    }
    if (segments.length === 2 && segments[0] === 'bundle' && segments[1] === 'export' && method === 'GET') {
        sendOk(res, exportLibraryBundle(libraryStore, pkg.version));
        return true;
    }
    if (segments.length === 2 && segments[0] === 'bundle' && segments[1] === 'import' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_BUNDLE_IMPORT);
        try {
            const report = importLibraryBundle(libraryStore, body.bundle, {
                strategy: body.strategy,
                includeConfig: body.includeConfig === true,
                dryRun: body.dryRun === true,
            });
            sendOk(res, report);
        }
        catch (err) {
            throw new HttpError(400, err instanceof Error ? err.message : '导入素材包失败');
        }
        return true;
    }
    if (segments.length === 1 && segments[0] === 'migrate-legacy' && method === 'POST') {
        await readJsonBody(req, MAX_BODY_DEFAULT);
        sendOk(res, libraryStore.importLegacyV2(paths));
        return true;
    }
    if (segments.length === 2 && segments[0] === 'dsh-preset' && segments[1] === 'clean-legacy' && method === 'POST') {
        await readJsonBody(req, MAX_BODY_DEFAULT);
        sendOk(res, cleanLegacyResidualPresets(paths));
        return true;
    }
    if (segments.length === 2 && segments[0] === 'dsh-preset' && segments[1] === 'sync' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        sendOk(res, syncTavernPresetDeclaration(paths, body.enabled === true));
        return true;
    }
    if (segments.length === 2 && segments[0] === 'macros' && segments[1] === 'eval' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        const resp = {
            output: expandMacros(String(body.text ?? ''), {
                user: body.user,
                char: body.char,
                persona: body.persona,
            }),
        };
        sendOk(res, resp);
        return true;
    }
    if (segments.length === 1 && segments[0] === 'render' && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        const sid = body.sessionId ? validateIdParam(body.sessionId) : '';
        const cfg = libraryStore.getConfig();
        const binding = sid ? resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid) : null;
        const resources = binding ? resolveSessionResources(binding, libraryStore) : null;
        const rules = resources
            ? resources.activeRegexRules
            : cfg.enableDisplayRegex
                ? libraryStore.listRegexRules()
                : [];
        const macros = {
            user: resources?.persona?.name || '用户',
            char: resources?.card?.name || '角色',
            persona: resources?.persona?.description || '',
        };
        const rawText = String(body.text ?? '');
        const applied = applyRegexRules(rawText, rules, {
            placement: 2,
            mode: 'display',
            depth: typeof body.depth === 'number' ? body.depth : undefined,
            macros,
        });
        const statusBarHtml = cfg.enableCardHtmlSandbox ? applied.statusBarHtml : null;
        const vars = sid && !statusBarHtml && cfg.enableStatusFallback
            ? sessionStore.getVariables(sid, resources?.card?.initvarData ?? null).state
            : null;
        const fallback = !statusBarHtml && cfg.enableStatusFallback ? parseStatusFallback(rawText, vars) : null;
        const resp = {
            text: applied.text,
            appliedCount: applied.appliedCount,
            statusBarHtml,
            fallback,
        };
        sendOk(res, resp);
        return true;
    }
    return false;
}

/**
 * Layer 3 — Unified HTTP API Router under `/api/tavern`.
 *
 * Registers ONE prefix route on `ctx.webServer` (`kind: 'prefix', path: '/api/tavern'`)
 * matching DSH `@deepseek-ai/dsh-host-webserver` prefix matching (`pathname === prefix || pathname.startsWith(prefix + '/')`).
 *
 * Dispatches requests across modular system, library, and session route handlers
 * with uniform `{ ok: true, data }` / `{ ok: false, error }` envelopes.
 */
/** Long-running inference/media endpoints where >2s response time is normal and expected. */
const LONG_RUNNING_MUTATION_RE = /^\/api\/tavern\/(?:cards\/import-url|comfyui\/(?:generate|edit|video|storyboard)|sessions\/[^/]+\/summarize|ext\/aux-llm|ext\/st-extensions\/(?:install\/[^/]+|[^/]+\/update))\/?$/;
/**
 * Create the standalone Node HTTP request handler for `/api/tavern/*`.
 * Exported separately so unit/integration tests can invoke it directly.
 */
function createTavernRequestHandler(deps) {
    const { paths } = deps;
    return async (req, res) => {
        const startedAt = Date.now();
        const method = (req.method || 'GET').toUpperCase();
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const rawPath = url.pathname;
        const subPath = rawPath.replace(/^\/api\/tavern\/?/, '').replace(/\/+$/, '');
        const segments = subPath ? subPath.split('/') : [];
        try {
            const head = segments[0] ?? '';
            let handled = false;
            if (head === 'sessions') {
                handled = await handleSessionRoute(deps, method, segments, url, req, res);
            }
            else if (head === 'st-compat') {
                handled = await handleStCompatModuleRoute(method, segments, res);
            }
            else if (head === 'ext') {
                handled = await handleExtRoute(deps, method, segments, url, req, res);
            }
            else if (head === 'comfyui') {
                handled = await handleComfyUiRoute(deps, method, segments, url, req, res);
            }
            else if (head === 'inspector') {
                handled = await handleInspectorLabRoute(deps, method, segments, req, res);
            }
            else if (head === 'cards' ||
                head === 'worldbooks' ||
                head === 'presets' ||
                head === 'personas' ||
                head === 'regex') {
                handled = await handleLibraryRoute(deps, method, segments, url, req, res);
            }
            else {
                handled = await handleSystemRoute(deps, method, segments, url, req, res);
            }
            if (handled) {
                const elapsed = Date.now() - startedAt;
                if (elapsed >= 2000 && method !== 'GET' && !LONG_RUNNING_MUTATION_RE.test(rawPath)) {
                    appendPluginLog(paths, 'WARN', `Slow HTTP ${method} ${rawPath} (${elapsed}ms, ${describeRequestShape(req)})`);
                }
                return;
            }
            sendErr(res, 404, `未找到路由：${method} ${rawPath}`);
        }
        catch (err) {
            const elapsed = Date.now() - startedAt;
            if (err instanceof HttpError) {
                if (err.status === 408 || err.status >= 500) {
                    appendPluginLog(paths, 'WARN', `HTTP ${err.status} (${method} ${rawPath}, ${elapsed}ms, ${describeRequestShape(req)}): ${err.message}`);
                }
                sendErr(res, err.status, err.message);
                return;
            }
            const message = err instanceof Error ? err.message : String(err);
            appendPluginLog(paths, 'ERROR', `HTTP route error (${method} ${rawPath}, ${elapsed}ms, ${describeRequestShape(req)})`, err);
            sendErr(res, 500, message || '服务器内部错误');
        }
    };
}
/**
 * Register the single `/api/tavern` prefix route on `ctx.webServer` and return its disposer.
 *
 * NOTE: DSH `@deepseek-ai/dsh-host-webserver` matches prefix routes using:
 *   `pathname === prefix || pathname.startsWith(prefix + '/')`
 * Therefore registering `path: '/api/tavern'` (without a trailing slash) matches every
 * `/api/tavern/*` request in both live DSH and standard mock routers.
 */
function registerRoutes(ctx, deps) {
    const webServer = getCtxService(ctx, 'webServer');
    if (!webServer || typeof webServer.register !== 'function') {
        appendPluginLog(deps.paths, 'ERROR', 'ctx.webServer.register unavailable; routes not registered');
        return () => { };
    }
    const handler = createTavernRequestHandler(deps);
    const disposer = webServer.register({
        kind: 'prefix',
        path: '/api/tavern',
        handler,
    });
    return typeof disposer === 'function' ? disposer : () => { };
}

/**
 * dsh-go native adapter — shared types (pure, no runtime deps).
 *
 * Mirrors the dsh-go NA v1 protocol surface we use:
 *   - view JSON component trees (v1 components only, see docs/plugins/components.md)
 *   - caps / scope / event callback parameters (docs/plugins/slots.md)
 *   - whitelisted effects (docs/plugins/actions.md)
 *
 * The App renders these JSON trees; it never executes plugin code.
 */
/** Panel budget from docs/plugins/components.md (32 KiB / 120 nodes / 8 levels / 32 children). */
const PANEL_BUDGET = {
    maxBytes: 32 * 1024,
    maxNodes: 120,
    maxDepth: 8,
    maxChildren: 32,
};
// ── Locale helper ────────────────────────────────────────────────────────────
/** Pick zh/en text by App locale (zh-first, matching tavern's UI language). */
function L(caps, zh, en) {
    const locale = String(caps?.locale || '').toLowerCase();
    return locale.startsWith('en') ? en : zh;
}

/**
 * dsh-go native adapter — budget guards & pure data shaping helpers.
 *
 * Every builder clamps its own limits (list ≤50 rows, keyValue ≤24 items,
 * options ≤8, actions ≤4, text ≤2000 / label ≤200). `fitViewBudget` is the
 * final safety net so a malformed oversized tree can never reach the bridge
 * (oversized roots make the App drop the WHOLE view).
 */
/** Clamp a string to `max` chars, appending an ellipsis when cut. */
function clampText(value, max) {
    const text = typeof value === 'string' ? value : value == null ? '' : String(value);
    if (max <= 0)
        return '';
    if (text.length <= max)
        return text;
    return text.slice(0, Math.max(0, max - 1)) + '…';
}
/** Measure a view tree (JSON bytes, node count, max nesting depth). */
function measureView(root) {
    let nodes = 0;
    let depth = 0;
    const walk = (node, level) => {
        if (!node || typeof node !== 'object')
            return;
        nodes += 1;
        if (level > depth)
            depth = level;
        const children = node.children;
        if (Array.isArray(children)) {
            for (const child of children)
                walk(child, level + 1);
        }
    };
    walk(root, 1);
    // TextEncoder keeps this module pure (no node: globals), usable in any runtime.
    return { bytes: new TextEncoder().encode(JSON.stringify(root ?? null)).length, nodes, depth };
}
function isContainer(node) {
    return (!!node &&
        typeof node === 'object' &&
        Array.isArray(node.children));
}
/**
 * Shrink a view until it fits the panel budget:
 *  1. drop trailing children from the largest containers,
 *  2. clamp over-long text fields,
 *  3. as a last resort replace the body with a single callout.
 * Never throws; always returns a renderable stack root.
 */
function fitViewBudget(view, budget = PANEL_BUDGET) {
    let root;
    try {
        root = JSON.parse(JSON.stringify(view));
    }
    catch {
        return { type: 'stack', v: 1, children: [{ type: 'callout', text: '视图数据无法序列化', tone: 'warn' }] };
    }
    if (!root || root.type !== 'stack' || !Array.isArray(root.children)) {
        return { type: 'stack', v: 1, children: [{ type: 'callout', text: '视图结构有误', tone: 'warn' }] };
    }
    const fits = () => {
        const m = measureView(root);
        return m.bytes <= budget.maxBytes && m.nodes <= budget.maxNodes && m.depth <= budget.maxDepth;
    };
    // 1. Trim children of the widest/deepest containers until within node/depth/byte budget.
    let guard = 0;
    while (!fits() && guard < 500) {
        guard += 1;
        let target = null;
        let targetScore = -1;
        const visit = (node, level) => {
            if (!isContainer(node))
                return;
            const score = node.children.length * 100 + level;
            if (node.children.length > 0 && score > targetScore) {
                targetScore = score;
                target = node;
            }
            for (const child of node.children)
                visit(child, level + 1);
        };
        visit(root, 1);
        if (!target)
            break;
        target.children.pop();
    }
    // 2. Clamp any over-long text-ish fields (text 2000 / labels 200 per component docs).
    const clampWalk = (node) => {
        if (!node || typeof node !== 'object')
            return;
        const rec = node;
        for (const key of ['text', 'title', 'label', 'subtitle', 'caption', 'message', 'alt']) {
            if (typeof rec[key] === 'string') {
                const max = key === 'text' || key === 'message' ? 2000 : 200;
                rec[key] = clampText(rec[key], max);
            }
        }
        if (Array.isArray(rec.children))
            for (const child of rec.children)
                clampWalk(child);
        if (Array.isArray(rec.items)) {
            for (const item of rec.items) {
                if (item && typeof item === 'object')
                    clampWalk(item);
            }
        }
        if (Array.isArray(rec.rows)) {
            rec.rows = rec.rows.map((row) => Array.isArray(row) ? row.map((cell) => (typeof cell === 'string' ? clampText(cell, 200) : cell)) : row);
        }
    };
    clampWalk(root);
    // 3. Last resort: single callout (still a valid root).
    if (!fits()) {
        return {
            type: 'stack',
            v: 1,
            title: root.title,
            children: [{ type: 'callout', text: '内容超出面板预算，请在网页工作台查看完整数据。', tone: 'warn' }],
        };
    }
    return root;
}
function displayValue(value) {
    if (value === null)
        return 'null';
    if (typeof value === 'string')
        return value;
    if (typeof value === 'number' || typeof value === 'boolean')
        return String(value);
    if (Array.isArray(value))
        return value.length === 0 ? '[]' : `[${value.length} 项]`;
    if (typeof value === 'object')
        return Object.keys(value).length === 0 ? '{}' : '{…}';
    return String(value);
}
/**
 * Depth-first flatten of a variable tree into `path → display` pairs.
 * Leaves are scalars; empty objects/arrays count as leaves.
 */
function flattenVariables(state, maxItems = 24) {
    // An empty root means "no variables" (not a `(root) {}` leaf).
    if (!state || Object.keys(state).length === 0) {
        return { items: [], total: 0, truncated: false };
    }
    const items = [];
    let total = 0;
    const walk = (node, path, depth) => {
        if (depth > 12)
            return;
        const isObj = !!node && typeof node === 'object';
        const entries = isObj
            ? Array.isArray(node)
                ? node.map((v, i) => [String(i), v])
                : Object.entries(node)
            : [];
        if (!isObj || entries.length === 0) {
            total += 1;
            if (items.length < maxItems) {
                items.push({ path: path || '(root)', value: clampText(displayValue(node), 200) });
            }
            return;
        }
        for (const [key, child] of entries) {
            const childPath = path
                ? Array.isArray(node)
                    ? `${path}[${key}]`
                    : `${path}.${key}`
                : key;
            walk(child, childPath, depth + 1);
        }
    };
    walk(state ?? {}, '', 0);
    return { items, total, truncated: total > items.length };
}
function paginate(items, page, pageSize) {
    const size = Math.max(1, Math.floor(pageSize));
    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / size));
    const current = Math.min(Math.max(0, Math.floor(page)), pages - 1);
    return { rows: items.slice(current * size, current * size + size), page: current, pages, total };
}

/**
 * dsh-go native adapter — composer.strip text builder (pure).
 *
 * Strip budget: text ≤24 chars, emit ≤2 KiB / 8 nodes / 3 levels.
 * We only emit `{ text, icon, tone }`, far inside budget.
 */
/** One-line status above the composer: card name + live variable count. */
function buildStripText(input, caps) {
    if (!input.bound || !input.enabled) {
        return clampText(L(caps, '酒馆 · 未启用', 'Tavern off'), 24);
    }
    if (!input.cardName) {
        return clampText(L(caps, '酒馆 · 未选卡', 'Tavern · no card'), 24);
    }
    const name = clampText(input.cardName, 12);
    const count = Math.max(0, Math.floor(input.varCount));
    return clampText(L(caps, `${name} · ${count}变量`, `${name} · ${count} vars`), 24);
}

/**
 * Shared sub-tab switcher for `tavern-session` hub panel (NA v1 `options`, 5 items ≤ 8).
 *
 * Because the NA v1 protocol caps each plugin at 4 top-level panels, `tavern-session`
 * acts as a tabbed Session Hub exposing Overview / Presets / Worldbooks / Memory / Author's Note
 * without exceeding the 4-panel manifest limit.
 */
function isSessionSubTab(value) {
    return (value === 'overview' ||
        value === 'presets' ||
        value === 'worldbooks' ||
        value === 'memory' ||
        value === 'note');
}
function buildSessionTabBar(active, caps) {
    return {
        type: 'options',
        id: 'session-tab',
        selected: active,
        options: [
            { label: L(caps, '总览', 'Overview'), value: 'overview' },
            { label: L(caps, '写作预设', 'Presets'), value: 'presets' },
            { label: L(caps, '世界书', 'Worldbooks'), value: 'worldbooks' },
            { label: L(caps, '记忆', 'Memory'), value: 'memory' },
            { label: L(caps, '作者注释', 'Note'), value: 'note' },
        ],
    };
}

/**
 * dsh-go native adapter — session overview panel view (pure).
 *
 * v1 components only: callout + keyValue + actions.
 * Action ids handled by src/host/dshgo.ts: toggle / open-cards / open-vars / open-greetings.
 */
function buildSessionView(input, caps) {
    if (!input.hasSession) {
        return {
            type: 'stack',
            v: 1,
            title: L(caps, '酒馆会话', 'Tavern session'),
            children: [
                {
                    type: 'callout',
                    tone: 'info',
                    text: L(caps, '请从对话详情页或聊天页「插件」弹层打开本面板，即可管理该会话的酒馆绑定。', 'Open this panel from a session to manage its tavern binding.'),
                },
            ],
        };
    }
    const none = L(caps, '未绑定', 'none');
    const items = [
        [L(caps, '角色卡', 'Card'), clampText(input.cardName ?? none, 200)],
        [L(caps, '写作预设', 'Preset'), clampText(input.presetName ?? none, 200)],
        [L(caps, '玩家人设', 'Persona'), clampText(input.personaName ?? none, 200)],
        [L(caps, '世界书', 'Worldbooks'), String(Math.max(0, input.worldbookCount))],
        [L(caps, '会话变量', 'Variables'), String(Math.max(0, input.varCount))],
        [L(caps, '记忆条目', 'Memory'), String(Math.max(0, input.memoryCount))],
        [
            L(caps, '开场白', 'Greeting'),
            input.greetingCount > 0
                ? `${Math.min(input.greetingIndex + 1, input.greetingCount)}/${input.greetingCount}`
                : none,
        ],
        [L(caps, '生效正则', 'Regex rules'), String(Math.max(0, input.regexCount))],
    ];
    return {
        type: 'stack',
        v: 1,
        title: L(caps, '酒馆会话', 'Tavern session'),
        children: [
            {
                type: 'callout',
                tone: input.enabled ? 'good' : 'warn',
                text: input.enabled
                    ? L(caps, '酒馆模式已启用：提示词注入生效。', 'Tavern enabled: prompt injection active.')
                    : L(caps, '酒馆模式已停用：零提示词注入、零装饰。', 'Tavern disabled: zero injection.'),
            },
            { type: 'keyValue', items },
            {
                type: 'actions',
                items: [
                    {
                        label: input.enabled ? L(caps, '停用酒馆', 'Disable') : L(caps, '启用酒馆', 'Enable'),
                        action: 'toggle',
                        icon: 'power',
                        style: 'primary',
                    },
                    { label: L(caps, '选卡', 'Cards'), action: 'open-cards', icon: 'user' },
                    { label: L(caps, '变量', 'Vars'), action: 'open-vars', icon: 'table' },
                    { label: L(caps, '开场白', 'Greetings'), action: 'open-greetings', icon: 'write' },
                ],
            },
            buildSessionTabBar('overview', caps),
            // 使用指南安放在会话面板底部：一行 muted 提示（v1 无折叠组件；
            // accordion 在 1.6.1 实测报「1 项有误」，不用）。完整指南见包内 TUTORIAL.md。
            // 网页版切换是 App 动作而非页面，协议禁止插件效果切换界面模式，故只能指引入口。
            {
                type: 'text',
                tone: 'muted',
                text: L(caps, '用法：选卡 → 开启 → 聊天。状态栏美化与完整工作台在网页版：回对话列表，点顶部「切换到网页界面」。', 'Pick a card → enable → chat. For the status bar and full workspace, go back to the session list and tap "Switch to web" at the top.'),
            },
        ],
    };
}

/**
 * dsh-go native adapter — writing preset switcher sub-view (pure, NA v1).
 *
 * v1 components only: options (sub-tabs) + text/callout + list (≤50 rows, paginated) + actions.
 * Actions handled by src/host/dshgo.ts: session-tab / bind-preset / clear-preset / preset-prev / preset-next.
 */
const PRESETS_PAGE_SIZE = 15;
function buildPresetsTabView(input, caps) {
    const title = L(caps, '酒馆会话 · 写作预设', 'Tavern · Presets');
    const children = [buildSessionTabBar('presets', caps)];
    if (!input.hasSession) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '请从对话中打开本面板切换写作预设。', 'Open from a session to switch writing presets.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    children.push({
        type: 'text',
        text: input.boundPresetName
            ? L(caps, `当前写作预设：${clampText(input.boundPresetName, 100)}`, `Active preset: ${clampText(input.boundPresetName, 100)}`)
            : L(caps, '当前未绑定写作预设，点下方列表即可切换。', 'No writing preset bound; tap a row to bind.'),
    });
    if (input.presets.length === 0) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '写作预设库为空。切到网页工作台导入 SillyTavern 预设（JSON）后即可在此快速切换。', 'No writing presets yet. Import ST presets in the web workspace first.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    const { rows, page, pages, total } = paginate(input.presets, input.page, input.pageSize ?? PRESETS_PAGE_SIZE);
    children.push({
        type: 'list',
        items: rows.map((preset) => {
            const subParts = [
                L(caps, `${preset.enabledModules}/${preset.totalModules} 模块`, `${preset.enabledModules}/${preset.totalModules} modules`),
            ];
            if (preset.hasSampling)
                subParts.push(L(caps, '含采样参数', 'sampling'));
            const desc = (preset.description || '').replace(/\s+/g, ' ').trim();
            if (desc)
                subParts.push(clampText(desc, 40));
            const row = {
                title: clampText(preset.name || preset.id, 200),
                subtitle: clampText(subParts.join(' · '), 200),
                icon: 'settings',
                action: { id: 'bind-preset', args: { presetId: preset.id } },
            };
            if (input.boundPresetId === preset.id) {
                row.trailing = L(caps, '使用中', 'in use');
                row.tone = 'good';
            }
            return row;
        }),
    });
    const actionItems = [];
    if (input.boundPresetId) {
        actionItems.push({
            label: L(caps, '解除预设', 'Clear preset'),
            action: 'clear-preset',
            icon: 'clear',
        });
    }
    if (pages > 1) {
        children.push({
            type: 'text',
            tone: 'muted',
            text: L(caps, `第 ${page + 1}/${pages} 页 · 共 ${total} 套`, `Page ${page + 1}/${pages} · ${total} presets`),
        });
        actionItems.push({ label: L(caps, '上一页', 'Prev'), action: 'preset-prev', icon: 'collapse' }, { label: L(caps, '下一页', 'Next'), action: 'preset-next', icon: 'expand' });
    }
    if (actionItems.length > 0) {
        children.push({ type: 'actions', items: actionItems.slice(0, 4) });
    }
    return { type: 'stack', v: 1, title, children };
}

/**
 * dsh-go native adapter — worldbook toggle & trigger mode sub-view (pure, NA v1).
 *
 * v1 components only: options (sub-tabs + trigger mode) + callout/text + list (paginated) + actions.
 * Actions handled by src/host/dshgo.ts: session-tab / wb-mode / toggle-worldbook / wb-prev / wb-next.
 */
const WORLDBOOKS_PAGE_SIZE = 15;
function buildWorldbooksTabView(input, caps) {
    const title = L(caps, '酒馆会话 · 世界书', 'Tavern · Worldbooks');
    const children = [buildSessionTabBar('worldbooks', caps)];
    if (!input.hasSession) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '请从对话中打开本面板开关世界书。', 'Open from a session to toggle worldbooks.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    const activeCount = input.worldbooks.filter((w) => w.selected).length;
    children.push({
        type: 'text',
        text: L(caps, `已启用 ${activeCount}/${input.worldbooks.length} 本世界书（点按列表即可随时开关）`, `${activeCount}/${input.worldbooks.length} worldbooks active (tap a row to toggle)`),
    });
    children.push({
        type: 'options',
        id: 'wb-mode',
        selected: input.worldbookMode,
        options: [
            { label: L(caps, '触发：跟随各书', 'Mode: inherit'), value: 'inherit' },
            { label: L(caps, '强制关键词', 'Force keyword'), value: 'keyword' },
            { label: L(caps, '强制全量', 'Force full'), value: 'full' },
        ],
    });
    if (input.worldbooks.length === 0) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '世界书库为空。切到网页工作台导入世界书或带内嵌世界书的角色卡后即可在此开关。', 'No worldbooks yet. Import worldbooks in the web workspace first.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    const { rows, page, pages, total } = paginate(input.worldbooks, input.page, input.pageSize ?? WORLDBOOKS_PAGE_SIZE);
    children.push({
        type: 'list',
        items: rows.map((wb) => {
            const tag = wb.isCardEmbedded
                ? L(caps, '当前卡内嵌', 'card embedded')
                : wb.source === 'embedded'
                    ? L(caps, '卡内嵌', 'embedded')
                    : L(caps, '全局库', 'global');
            return {
                title: clampText(wb.name || wb.id, 200),
                subtitle: clampText(`${tag} · ${L(caps, `${wb.enabledEntries}/${wb.totalEntries} 条`, `${wb.enabledEntries}/${wb.totalEntries} entries`)}`, 200),
                icon: 'book',
                trailing: wb.selected ? L(caps, '已启用', 'ON') : L(caps, '未启用', 'OFF'),
                tone: wb.selected ? 'good' : 'muted',
                action: { id: 'toggle-worldbook', args: { worldbookId: wb.id } },
            };
        }),
    });
    if (pages > 1) {
        children.push({
            type: 'text',
            tone: 'muted',
            text: L(caps, `第 ${page + 1}/${pages} 页 · 共 ${total} 本`, `Page ${page + 1}/${pages} · ${total} books`),
        });
        children.push({
            type: 'actions',
            items: [
                { label: L(caps, '上一页', 'Prev'), action: 'wb-prev', icon: 'collapse' },
                { label: L(caps, '下一页', 'Next'), action: 'wb-next', icon: 'expand' },
            ],
        });
    }
    return { type: 'stack', v: 1, title, children };
}

/**
 * dsh-go native adapter — session memory management sub-view (pure, NA v1).
 *
 * v1 components only: options (sub-tabs) + callout/text + list (newest ≤10 items) + actions + confirm.
 * Actions handled by src/host/dshgo.ts:
 *   session-tab / summarize-memory / compact-memory / delete-latest-memory.
 */
const MAX_DISPLAY_MEMORIES = 10;
function buildMemoryTabView(input, caps) {
    const title = L(caps, '酒馆会话 · 记忆', 'Tavern · Memory');
    const children = [buildSessionTabBar('memory', caps)];
    if (!input.hasSession) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '请从对话中打开本面板管理剧情记忆。', 'Open from a session to manage plot memories.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    const total = input.items.length;
    children.push({
        type: 'text',
        text: L(caps, `共 ${total} 条记忆 · 已总结至第 ${Math.max(0, input.lastSummarizedFloor)} 轮`, `${total} memories · summarized to floor ${Math.max(0, input.lastSummarizedFloor)}`),
    });
    if (total === 0) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '暂无剧情记忆。可点下方「AI 总结剧情」，或长按助手回复选择「存入记忆」。', 'No memories yet. Tap "AI Summarize" below or long-press any reply and choose "Memorize".'),
        });
    }
    else {
        // Show newest items first (up to 10) so the panel stays well inside 32 KiB / 120 nodes.
        const recent = input.items.slice(-MAX_DISPLAY_MEMORIES).reverse();
        children.push({
            type: 'list',
            items: recent.map((item, idx) => {
                const orderNum = total - idx;
                const sourceLabel = item.source === 'summary' ? L(caps, 'AI 总结', 'AI') : L(caps, '手动', 'Manual');
                return {
                    title: `#${orderNum} · ${sourceLabel}`,
                    subtitle: clampText(item.content.replace(/\s+/g, ' ').trim(), 140),
                    icon: 'bookmark',
                };
            }),
        });
        if (total > MAX_DISPLAY_MEMORIES) {
            children.push({
                type: 'text',
                tone: 'muted',
                text: L(caps, `仅展示最新 ${MAX_DISPLAY_MEMORIES} 条，完整列表请在网页侧栏查看。`, `Showing newest ${MAX_DISPLAY_MEMORIES}; open web sidebar for full list.`),
            });
        }
    }
    const actionItems = [
        {
            label: L(caps, 'AI 总结剧情', 'AI Summarize'),
            action: 'summarize-memory',
            icon: 'summary',
            style: 'primary',
        },
    ];
    if (total >= 4) {
        actionItems.push({
            label: L(caps, '合并旧记忆', 'Compact old'),
            action: 'compact-memory',
            icon: 'archive',
        });
    }
    children.push({ type: 'actions', items: actionItems });
    if (total > 0) {
        children.push({
            type: 'confirm',
            id: 'delete-latest-memory',
            confirmLabel: L(caps, '删最新一条', 'Delete last'),
            cancelLabel: L(caps, '取消', 'Cancel'),
        });
    }
    return { type: 'stack', v: 1, title, children };
}

/**
 * dsh-go native adapter — Author's Note & Depth Injection sub-view (pure, NA v1).
 *
 * v1 components only: options (sub-tabs + position + depth) + callout + text + keyValue + actions.
 * Actions handled by src/host/dshgo.ts:
 *   session-tab / toggle-author-note / an-position / an-depth / cycle-an-role.
 */
const DEPTH_OPTIONS = [0, 1, 2, 4, 6, 8];
function buildAuthorNoteTabView(input, caps) {
    const title = L(caps, '酒馆会话 · 作者注释', 'Tavern · Author Note');
    const children = [buildSessionTabBar('note', caps)];
    if (!input.hasSession) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '请从对话中打开本面板管理作者注释。', 'Open from a session to manage the Author Note.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    const trimmed = input.authorNote.trim();
    const isActive = input.authorNoteEnabled && trimmed.length > 0;
    const posLabel = input.authorNotePosition === 'in-chat'
        ? L(caps, `对话内深度 ${input.authorNoteDepth}`, `In-chat @D${input.authorNoteDepth}`)
        : input.authorNotePosition === 'before-prompt'
            ? L(caps, '前置（设定开头）', 'Before prompt')
            : L(caps, '文末（对话后）', 'Post-history');
    children.push({
        type: 'callout',
        tone: isActive ? 'good' : trimmed ? 'warn' : 'info',
        text: isActive
            ? L(caps, `作者注释生效中（${posLabel} · ${input.authorNoteRole}）。`, `Author Note active (${posLabel} · ${input.authorNoteRole}).`)
            : trimmed
                ? L(caps, '作者注释已暂停（保留正文，暂不注入）。', 'Author Note paused (text kept, not injected).')
                : L(caps, '尚未填写作者注释正文；可在网页右侧栏「注释」页签编辑正文。', 'Author Note is empty; edit its text in the web sidebar.'),
    });
    if (trimmed) {
        children.push({
            type: 'text',
            text: clampText(trimmed, 360),
        });
    }
    children.push({
        type: 'keyValue',
        items: [
            [L(caps, '状态', 'Status'), isActive ? L(caps, '生效中', 'Active') : trimmed ? L(caps, '已暂停', 'Paused') : L(caps, '空', 'Empty')],
            [L(caps, '注入位置', 'Position'), posLabel],
            [L(caps, '注入角色', 'Role'), input.authorNoteRole],
            [L(caps, '正文长度', 'Length'), L(caps, `${trimmed.length} 字`, `${trimmed.length} chars`)],
        ],
    });
    children.push({
        type: 'options',
        id: 'an-position',
        selected: input.authorNotePosition,
        options: [
            { label: L(caps, '文末', 'Post-history'), value: 'post-history' },
            { label: L(caps, '对话内深度', 'In-chat @D'), value: 'in-chat' },
            { label: L(caps, '前置', 'Before prompt'), value: 'before-prompt' },
        ],
    });
    if (input.authorNotePosition === 'in-chat') {
        const selectedDepth = DEPTH_OPTIONS.includes(input.authorNoteDepth)
            ? String(input.authorNoteDepth)
            : String(DEPTH_OPTIONS.reduce((best, cur) => Math.abs(cur - input.authorNoteDepth) < Math.abs(best - input.authorNoteDepth) ? cur : best));
        children.push({
            type: 'options',
            id: 'an-depth',
            selected: selectedDepth,
            options: DEPTH_OPTIONS.map((d) => ({
                label: L(caps, `深度 ${d}`, `D${d}`),
                value: String(d),
            })),
        });
    }
    children.push({
        type: 'actions',
        items: [
            {
                label: input.authorNoteEnabled ? L(caps, '暂停注释', 'Pause note') : L(caps, '启用注释', 'Enable note'),
                action: 'toggle-author-note',
                icon: 'power',
                style: 'primary',
            },
            {
                label: L(caps, `切换角色 (${input.authorNoteRole})`, `Role: ${input.authorNoteRole}`),
                action: 'cycle-an-role',
                icon: 'user',
            },
        ],
    });
    children.push({
        type: 'text',
        tone: 'muted',
        text: L(caps, '提示：NA v1 原生面板无多行输入框，长段注释正文请在网页侧栏「注释」页签编写，手机端可随时一键启停与调深度。', 'Tip: edit multi-line text in web mode; toggle and adjust depth anytime here.'),
    });
    return { type: 'stack', v: 1, title, children };
}

/**
 * dsh-go native adapter — card picker panel view (pure).
 *
 * v1 components only: text + list (≤50 rows, paginated) + actions.
 * Action ids handled by src/host/dshgo.ts: bind / page-prev / page-next.
 */
const CARDS_PAGE_SIZE = 20;
function buildCardsView(input, caps) {
    const title = L(caps, '角色卡', 'Cards');
    const children = [];
    if (!input.hasSession) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '此处仅浏览卡库；从对话中打开可点选绑定到该会话。', 'Browse only here; open from a session to bind a card.'),
        });
    }
    else {
        children.push({
            type: 'text',
            text: input.boundCardName
                ? L(caps, `当前绑定：${clampText(input.boundCardName, 100)}`, `Bound: ${clampText(input.boundCardName, 100)}`)
                : L(caps, '当前未绑定角色卡，点下方列表即可绑定。', 'No card bound; tap a row to bind.'),
        });
    }
    if (input.cards.length === 0) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '卡库还是空的。切到网页模式，在酒馆工作台导入角色卡（PNG/JSON）后即可在这里选用。', 'Library is empty. Switch to web mode and import cards in the tavern workspace first.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    const { rows, page, pages, total } = paginate(input.cards, input.page, input.pageSize ?? CARDS_PAGE_SIZE);
    children.push({
        type: 'list',
        items: rows.map((card) => {
            const subtitleParts = [];
            if (card.tags.length > 0)
                subtitleParts.push(card.tags.slice(0, 3).join(' / '));
            if (card.greetingCount > 0) {
                subtitleParts.push(L(caps, `${card.greetingCount} 开场白`, `${card.greetingCount} greetings`));
            }
            const snippet = card.description.replace(/\s+/g, ' ').trim();
            if (snippet)
                subtitleParts.push(clampText(snippet, 40));
            const row = {
                title: clampText(card.name || card.id, 200),
                icon: 'user',
            };
            if (subtitleParts.length > 0) {
                row.subtitle = clampText(subtitleParts.join(' · '), 200);
            }
            if (input.boundCardId === card.id) {
                row.trailing = L(caps, '使用中', 'in use');
                row.tone = 'good';
            }
            if (input.hasSession) {
                row.action = { id: 'bind', args: { cardId: card.id } };
            }
            return row;
        }),
    });
    if (pages > 1) {
        children.push({
            type: 'text',
            tone: 'muted',
            text: L(caps, `第 ${page + 1}/${pages} 页 · 共 ${total} 张`, `Page ${page + 1}/${pages} · ${total} cards`),
        });
        children.push({
            type: 'actions',
            items: [
                { label: L(caps, '上一页', 'Prev'), action: 'page-prev', icon: 'collapse' },
                { label: L(caps, '下一页', 'Next'), action: 'page-next', icon: 'expand' },
            ],
        });
    }
    return { type: 'stack', v: 1, title, children };
}

/**
 * dsh-go native adapter — session variables panel view (pure).
 *
 * Flat keyValue summary (≤24 items) — the native protocol has NO tree component,
 * so MUV/ERA trees are flattened to `path → value` pairs. Full tree stays in the
 * web workspace. v1 components: keyValue + text + table (recent diffs) + confirm.
 * Action ids handled by src/host/dshgo.ts: reset-vars.
 */
function diffCell(value) {
    if (value === undefined)
        return '—';
    if (value === null)
        return 'null';
    if (typeof value === 'object')
        return clampText(JSON.stringify(value), 60);
    return clampText(String(value), 60);
}
function buildVarsView(input, caps) {
    const title = L(caps, '会话变量', 'Variables');
    const children = [];
    if (!input.hasSession) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '请从对话中打开本面板查看该会话的变量。', 'Open from a session to see its variables.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    const flat = flattenVariables(input.state, 24);
    if (flat.items.length === 0) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '本会话还没有变量。卡内 <initvar>、ERA JSON 与 _.set 都会自动落到这里。', 'No variables yet. initvar / ERA / _.set land here automatically.'),
        });
    }
    else {
        children.push({
            type: 'keyValue',
            items: flat.items.map((item) => [clampText(item.path, 200), item.value]),
        });
        children.push({
            type: 'text',
            tone: 'muted',
            text: L(caps, `共 ${flat.total} 项 · 版本 ${Math.max(0, input.revision)}${flat.truncated ? ' · 仅显示前 24 项' : ''}`, `${flat.total} leaves · rev ${Math.max(0, input.revision)}${flat.truncated ? ' · first 24 shown' : ''}`),
        });
        if (flat.truncated) {
            children.push({
                type: 'callout',
                tone: 'info',
                text: L(caps, '完整变量树请在网页工作台查看。', 'See the web workspace for the full tree.'),
            });
        }
    }
    if (input.lastDiffs.length > 0) {
        children.push({ type: 'text', text: L(caps, '最近变化', 'Recent changes') });
        children.push({
            type: 'table',
            columns: [L(caps, '路径', 'Path'), L(caps, '旧值', 'Before'), L(caps, '新值', 'After')],
            rows: input.lastDiffs.slice(0, 8).map((diff) => [
                clampText(diff.path, 200),
                diffCell(diff.before),
                diffCell(diff.after),
            ]),
        });
    }
    if (input.canUndo) {
        children.push({
            type: 'actions',
            items: [
                {
                    id: 'rollback-prev',
                    label: L(caps, '撤销上次变量变更', 'Undo last change'),
                },
            ],
        });
    }
    if (input.canReset) {
        children.push({
            type: 'confirm',
            id: 'reset-vars',
            confirmLabel: L(caps, '重置为初值', 'Reset'),
            cancelLabel: L(caps, '取消', 'Cancel'),
        });
    }
    return { type: 'stack', v: 1, title, children };
}

/**
 * dsh-go native adapter — greeting switcher panel view (pure).
 *
 * v1 components: options (≤8, selected pushed by plugin) + text preview + actions.
 * Action ids handled by src/host/dshgo.ts: greeting-select / insert-greeting.
 */
const GREETINGS_MAX_OPTIONS = 8;
function buildGreetingsView(input, caps) {
    const title = L(caps, '开场白', 'Greetings');
    const children = [];
    if (!input.hasSession) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '请从对话中打开本面板切换该会话的开场白。', 'Open from a session to switch greetings.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    if (input.greetings.length === 0) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, '当前绑定的角色卡没有开场白。', 'The bound card has no greetings.'),
        });
        return { type: 'stack', v: 1, title, children };
    }
    const shown = input.greetings.slice(0, GREETINGS_MAX_OPTIONS);
    const selected = Math.min(Math.max(0, input.selected), shown.length - 1);
    children.push({
        type: 'options',
        id: 'greeting-select',
        options: shown.map((text, index) => {
            const desc = clampText(text.replace(/\s+/g, ' ').trim(), 40);
            return {
                label: L(caps, `开场白 ${index + 1}`, `Greeting ${index + 1}`),
                ...(desc ? { description: desc } : {}),
                value: String(index),
            };
        }),
        selected: String(selected),
    });
    if (input.greetings.length > GREETINGS_MAX_OPTIONS) {
        children.push({
            type: 'callout',
            tone: 'info',
            text: L(caps, `共 ${input.greetings.length} 条，原生面板仅列前 ${GREETINGS_MAX_OPTIONS} 条；其余请在网页工作台切换。`, `${input.greetings.length} total; only first ${GREETINGS_MAX_OPTIONS} listed here.`),
        });
    }
    // 原生弹层只放短预览（整段开场白可能上千字，全渲染会让弹层超长、滚动失控）；
    // 完整文本经「插入输入框」或网页版查看，插入用的是未截断的 preparedGreeting。
    children.push({
        type: 'text',
        text: clampText(input.previewText, 160) || L(caps, '（空开场白）', '(empty greeting)'),
    });
    if (input.previewText.length > 160) {
        children.push({
            type: 'text',
            tone: 'muted',
            text: L(caps, '仅显示开头，完整开场白点「插入输入框」或网页版查看', 'Preview only; insert or open web mode for the full text'),
        });
    }
    children.push({
        type: 'actions',
        items: [
            {
                label: L(caps, '插入输入框', 'Insert'),
                action: 'insert-greeting',
                icon: 'write',
                style: 'primary',
            },
        ],
    });
    return { type: 'stack', v: 1, title, children };
}

/**
 * Layer 3 — dsh-go native adapter (NA v1, built-in).
 *
 * Mounts ONLY when the host provides the `dshGo` bridge service (dsh-go local
 * engine). On ordinary web/desktop hosts the sub-inject never fires and the
 * plugin behaves exactly as before — routes, prompt hooks and web client are
 * untouched.
 *
 * CRITICAL (dsh-go docs/plugins/slots.md):
 *   - write `ctx.inject(['dshGo'], …)` — NOT `['dshGo?']`, NOT top-level inject;
 *     a top-level required inject would keep the WHOLE plugin from mounting on
 *     hosts without the bridge.
 *
 * Data flow: view functions read LibraryStore/SessionStore directly (no HTTP
 * round-trip); actions return whitelisted effects; the strip subscribes to
 * store change events with payload deduplication.
 */
const INSERT_MAX = 2000;
const COPY_MAX = 8000;
const STATE_MAP_MAX = 200;
function setBounded(map, key, val, max = STATE_MAP_MAX) {
    if (map.has(key))
        map.delete(key);
    map.set(key, val);
    while (map.size > max) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined)
            map.delete(oldest);
        else
            break;
    }
}
/** Register the native adapter; returns a disposer. Never throws. */
function registerDshGo(ctx, deps) {
    const disposers = [];
    const mount = (subCtx) => {
        const svc = getCtxService(subCtx, 'dshGo');
        if (!svc ||
            typeof svc.on !== 'function' ||
            typeof svc.strip !== 'function' ||
            typeof svc.panel !== 'function') {
            return;
        }
        try {
            disposers.push(wireDshGo(svc, subCtx, deps));
        }
        catch (err) {
            appendPluginLog(deps.paths, 'ERROR', 'dshGo wiring failed; web UI unaffected', err);
        }
    };
    try {
        if (typeof ctx.inject === 'function') {
            const off = ctx.inject(['dshGo'], (subCtx) => mount(subCtx));
            if (typeof off === 'function')
                disposers.push(off);
        }
        else {
            // Mock contexts without inject (unit tests): probe the service directly.
            mount(ctx);
        }
    }
    catch (err) {
        appendPluginLog(deps.paths, 'WARN', 'ctx.inject(dshGo) failed; native adapter dormant', err);
    }
    return () => {
        while (disposers.length > 0) {
            const fn = disposers.pop();
            try {
                fn?.();
            }
            catch {
                // ignore disposal errors
            }
        }
    };
}
function wireDshGo(svc, ctx, deps) {
    const { paths, libraryStore, sessionStore } = deps;
    const runSummarize = deps.summarizeMemory ?? summarizeSessionMemory;
    const runCompact = deps.compactMemory ?? compactSessionMemories;
    const stripCleanups = new Set();
    const cardPages = new Map();
    const presetPages = new Map();
    const worldbookPages = new Map();
    const sessionTabs = new Map();
    const panelExpanded = new Map();
    const log = (level, message, err) => {
        try {
            appendPluginLog(paths, level, message, err);
        }
        catch {
            // logging must never break a callback
        }
    };
    const sidOf = (scope) => {
        const raw = typeof scope?.sessionId === 'string' ? scope.sessionId.trim() : '';
        if (!raw)
            return '';
        try {
            return sanitizeId(raw);
        }
        catch {
            return '';
        }
    };
    const le = (event, zh, en) => L({ locale: event?.locale }, zh, en);
    const readSession = (sid) => {
        const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid);
        return { binding, resources: resolveSessionResources(binding, libraryStore) };
    };
    const macroCtx = (resources) => ({
        user: resources.persona?.name || '用户',
        char: resources.card?.name || '角色',
        persona: resources.persona?.description || '',
    });
    const preparedGreeting = (resources, index) => {
        const greetings = getCardGreetings(resources.card);
        if (greetings.length === 0)
            return '';
        const i = ((Math.floor(index) % greetings.length) + greetings.length) % greetings.length;
        return stripGreetingEnvelopes(expandMacros(greetings[i] ?? '', macroCtx(resources)));
    };
    const safeView = (fn) => (scope, caps) => {
        try {
            return fitViewBudget(fn(scope, caps));
        }
        catch (err) {
            log('ERROR', 'dshGo view failed', err);
            return {
                type: 'stack',
                v: 1,
                children: [
                    { type: 'callout', tone: 'bad', text: L(caps, '面板暂时不可用，请查看插件日志。', 'Panel unavailable; see plugin log.') },
                ],
            };
        }
    };
    const safeAction = (fn) => (scope, event) => {
        const onError = (err) => {
            log('ERROR', `dshGo action failed: ${event?.action ?? event?.id ?? '?'}`, err);
            return { toast: le(event, '操作失败，请查看插件日志', 'Action failed; see plugin log') };
        };
        try {
            const res = fn(scope, event);
            if (res && typeof res.then === 'function') {
                return res.catch(onError);
            }
            return res;
        }
        catch (err) {
            return onError(err);
        }
    };
    const insertGreeting = (sid, event) => {
        if (!sid)
            return { toast: le(event, '请在对话中操作', 'Open from a session') };
        const { binding, resources } = readSession(sid);
        const greetings = getCardGreetings(resources.card);
        if (greetings.length === 0)
            return { toast: le(event, '当前卡没有开场白', 'No greetings on card') };
        const index = Math.min(Math.max(0, binding.greetingIndex), greetings.length - 1);
        const text = preparedGreeting(resources, index);
        if (!text.trim())
            return { toast: le(event, '开场白为空', 'Empty greeting') };
        if (text.length <= INSERT_MAX)
            return { insert: text };
        return { copy: clampText(text, COPY_MAX), toast: le(event, '开场白超长，已复制', 'Too long; copied') };
    };
    const toggleBinding = (sid, event) => {
        if (!sid)
            return { toast: le(event, '请在对话中操作', 'Open from a session') };
        const { binding } = readSession(sid);
        const next = !binding.enabled;
        sessionStore.saveBinding(sid, { enabled: next });
        const result = {
            toast: next ? le(event, '酒馆已启用', 'Tavern enabled') : le(event, '酒馆已停用', 'Tavern disabled'),
        };
        // refresh 缺省指向「发起点按的面板」；从输入框胶囊（composer.actions）点按时
        // 没有面板上下文，refresh 会被 App 判为非法效果并报「出错了」。仅在面板内
        // 点按（surface === 'panel'）时才刷新视图；胶囊路径靠状态条轮询自然更新。
        if (event.surface === 'panel')
            result.refresh = true;
        return result;
    };
    // ── composer.strip: card name + live variable count (event-driven) ─────────
    svc.strip('tavern-strip', (scope, emit, caps) => {
        const sid = sidOf(scope);
        if (!sid) {
            emit({ text: L(caps, '酒馆 · 未启用', 'Tavern off'), icon: 'chat' });
            return;
        }
        // Resolve once (may scan session log for preset detection); later updates
        // are driven by SessionStore / LibraryStore onChange events with dedup.
        let cached;
        try {
            cached = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid);
        }
        catch (err) {
            log('WARN', 'dshGo strip initial resolve failed; showing disabled', err);
            cached = {
                sessionId: sid, enabled: false, cardId: null, writingPresetId: null,
                disabledWritingModuleIds: [], personaId: null, worldbookIds: [],
                worldbookSelectionExplicit: false, disabledWorldbookEntryIds: [],
                worldbookMode: 'inherit', greetingIndex: 0, authorNote: '', updatedAt: 0,
            };
        }
        let active = true;
        let lastPayloadKey = '';
        const push = () => {
            if (!active)
                return;
            try {
                if (sessionStore.hasBinding(sid))
                    cached = sessionStore.getBinding(sid);
                const card = cached.cardId ? libraryStore.getCard(cached.cardId) : null;
                const varCount = cached.enabled ? Object.keys(sessionStore.getVariables(sid).state).length : 0;
                const text = buildStripText({ bound: true, enabled: cached.enabled, cardName: card?.name ?? null, varCount }, caps);
                const tone = cached.enabled ? 'info' : 'muted';
                const payloadKey = `${text}\u0000${tone}`;
                if (payloadKey === lastPayloadKey)
                    return;
                lastPayloadKey = payloadKey;
                emit({ text, icon: 'chat', tone });
            }
            catch (err) {
                log('WARN', 'dshGo strip push failed', err);
            }
        };
        push();
        const offSession = sessionStore.onChange((changedSid) => {
            if (changedSid === sid)
                push();
        });
        const offLibrary = libraryStore.onChange(() => push());
        const cleanup = () => {
            if (!active)
                return;
            active = false;
            stripCleanups.delete(cleanup);
            offSession();
            offLibrary();
        };
        stripCleanups.add(cleanup);
        return cleanup;
    });
    // ── panels ──────────────────────────────────────────────────────────────────
    // 每个面板可折叠（默认收起）：v1 无原生折叠组件，用「展开/收起按钮 + 插件自管
    // 状态 + refresh」实现。按 (sessionId, panelId) 隔离折叠状态，且收起时惰性求值，
    // 跳过所有读库和视图构建开销。
    const foldKey = (scope, id) => `${sidOf(scope) || '(global)'}:${id}`;
    const foldToggle = (caps, expanded) => ({
        type: 'actions',
        items: [
            {
                label: expanded ? L(caps, '收起', 'Collapse') : L(caps, '展开', 'Expand'),
                action: 'toggle-fold',
                icon: expanded ? 'collapse' : 'expand',
            },
        ],
    });
    const withFold = (id, label, spec) => {
        const safeActions = {
            'toggle-fold': safeAction((scope) => {
                const key = foldKey(scope, id);
                setBounded(panelExpanded, key, !(panelExpanded.get(key) ?? false));
                return { refresh: true };
            }),
        };
        for (const [actionId, handler] of Object.entries(spec.actions)) {
            safeActions[actionId] = safeAction(handler);
        }
        return {
            view: safeView((scope, caps) => {
                const expanded = panelExpanded.get(foldKey(scope, id)) ?? false;
                if (!expanded) {
                    const title = label(caps);
                    return {
                        type: 'stack',
                        v: 1,
                        title,
                        children: [{ type: 'text', text: `**${title}**` }, foldToggle(caps, false)],
                    };
                }
                const full = spec.view(scope, caps);
                return {
                    type: 'stack',
                    v: 1,
                    title: full.title || label(caps),
                    children: [...full.children, foldToggle(caps, true)],
                };
            }),
            actions: safeActions,
        };
    };
    svc.panel('tavern-session', withFold('tavern-session', (caps) => L(caps, '酒馆会话', 'Tavern session'), {
        view: (scope, caps) => {
            const sid = sidOf(scope);
            const tabKey = sid || '(global)';
            const activeTab = sessionTabs.get(tabKey) ?? 'overview';
            if (!sid) {
                if (activeTab === 'presets') {
                    return buildPresetsTabView({ hasSession: false, boundPresetId: null, boundPresetName: null, presets: [], page: 0 }, caps);
                }
                if (activeTab === 'worldbooks') {
                    return buildWorldbooksTabView({ hasSession: false, worldbookMode: 'inherit', worldbooks: [], page: 0 }, caps);
                }
                if (activeTab === 'memory') {
                    return buildMemoryTabView({ hasSession: false, items: [], lastSummarizedFloor: 0 }, caps);
                }
                if (activeTab === 'note') {
                    return buildAuthorNoteTabView({
                        hasSession: false,
                        authorNote: '',
                        authorNoteEnabled: true,
                        authorNotePosition: 'post-history',
                        authorNoteDepth: 2,
                        authorNoteRole: 'system',
                    }, caps);
                }
                return buildSessionView({ hasSession: false, enabled: false, cardName: null, presetName: null, personaName: null, worldbookCount: 0, varCount: 0, memoryCount: 0, greetingCount: 0, greetingIndex: 0, regexCount: 0 }, caps);
            }
            const { binding, resources } = readSession(sid);
            if (activeTab === 'presets') {
                const presets = libraryStore.listPresets().slice().sort((a, b) => b.updatedAt - a.updatedAt);
                return buildPresetsTabView({
                    hasSession: true,
                    boundPresetId: binding.writingPresetId ?? null,
                    boundPresetName: resources.writingPreset?.name ?? null,
                    presets: presets.map((p) => ({
                        id: p.id,
                        name: p.name,
                        description: p.description,
                        enabledModules: p.modules.filter((m) => m.enabled).length,
                        totalModules: p.modules.length,
                        hasSampling: Boolean(p.sampling &&
                            (p.sampling.temperature !== undefined || p.sampling.maxTokens !== undefined)),
                    })),
                    page: presetPages.get(tabKey) ?? 0,
                }, caps);
            }
            if (activeTab === 'worldbooks') {
                const activeEmbId = resources.card?.embeddedWorldbookId;
                const activeWbIds = new Set(resources.worldbooks.map((w) => w.id));
                const allBooks = libraryStore.listWorldbooks().slice().sort((a, b) => {
                    const prio = (w) => activeEmbId && w.id === activeEmbId ? 0 : w.source !== 'embedded' ? 1 : 2;
                    const dp = prio(a) - prio(b);
                    return dp !== 0 ? dp : b.updatedAt - a.updatedAt;
                });
                return buildWorldbooksTabView({
                    hasSession: true,
                    worldbookMode: binding.worldbookMode ?? 'inherit',
                    worldbooks: allBooks.map((wb) => ({
                        id: wb.id,
                        name: wb.name,
                        source: wb.source,
                        isCardEmbedded: Boolean(activeEmbId && wb.id === activeEmbId),
                        enabledEntries: wb.entries.filter((e) => e.enabled).length,
                        totalEntries: wb.entries.length,
                        selected: activeWbIds.has(wb.id),
                    })),
                    page: worldbookPages.get(tabKey) ?? 0,
                }, caps);
            }
            if (activeTab === 'memory') {
                const memory = sessionStore.getMemory(sid);
                return buildMemoryTabView({
                    hasSession: true,
                    items: memory.items,
                    lastSummarizedFloor: memory.lastSummarizedFloor,
                }, caps);
            }
            if (activeTab === 'note') {
                return buildAuthorNoteTabView({
                    hasSession: true,
                    authorNote: binding.authorNote || '',
                    authorNoteEnabled: binding.authorNoteEnabled !== false,
                    authorNotePosition: binding.authorNotePosition ?? 'post-history',
                    authorNoteDepth: binding.authorNoteDepth ?? 2,
                    authorNoteRole: binding.authorNoteRole ?? 'system',
                }, caps);
            }
            const vars = sessionStore.getVariables(sid, resources.card?.initvarData ?? null);
            const memory = sessionStore.getMemory(sid);
            const greetings = getCardGreetings(resources.card);
            return buildSessionView({
                hasSession: true,
                enabled: binding.enabled,
                cardName: resources.card?.name ?? null,
                presetName: resources.writingPreset?.name ?? null,
                personaName: resources.persona?.name ?? null,
                worldbookCount: resources.worldbooks.length,
                varCount: Object.keys(vars.state).length,
                memoryCount: memory.items.length,
                greetingCount: greetings.length,
                greetingIndex: binding.greetingIndex,
                regexCount: resources.activeRegexRules.length,
            }, caps);
        },
        actions: {
            toggle: (scope, event) => toggleBinding(sidOf(scope), event),
            'open-cards': () => ({ open: 'panel:tavern-cards' }),
            'open-vars': () => ({ open: 'panel:tavern-vars' }),
            'open-greetings': () => ({ open: 'panel:tavern-greetings' }),
            'session-tab': (scope, event) => {
                const val = event.value?.value;
                if (!isSessionSubTab(val))
                    return undefined;
                setBounded(sessionTabs, sidOf(scope) || '(global)', val);
                return { refresh: true };
            },
            'bind-preset': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const preset = libraryStore.getPreset(String(event.value?.presetId ?? ''));
                if (!preset)
                    return { toast: le(event, '写作预设不存在', 'Preset not found') };
                // Never force-enable: respect an explicit disable (zero-intervention rule).
                sessionStore.saveBinding(sid, { writingPresetId: preset.id, disabledWritingModuleIds: [] });
                return { toast: le(event, `已切换预设「${clampText(preset.name, 26)}」`, 'Preset switched'), refresh: true };
            },
            'clear-preset': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                sessionStore.saveBinding(sid, { writingPresetId: null, disabledWritingModuleIds: [] });
                return { toast: le(event, '已解除写作预设', 'Preset cleared'), refresh: true };
            },
            'preset-prev': (scope) => {
                const key = sidOf(scope) || '(global)';
                setBounded(presetPages, key, Math.max(0, (presetPages.get(key) ?? 0) - 1));
                return { refresh: true };
            },
            'preset-next': (scope) => {
                const key = sidOf(scope) || '(global)';
                const total = libraryStore.listPresets().length;
                const maxPage = Math.max(0, Math.ceil(total / PRESETS_PAGE_SIZE) - 1);
                setBounded(presetPages, key, Math.min(maxPage, (presetPages.get(key) ?? 0) + 1));
                return { refresh: true };
            },
            'wb-mode': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const raw = event.value?.value;
                if (raw !== 'inherit' && raw !== 'keyword' && raw !== 'full')
                    return undefined;
                sessionStore.saveBinding(sid, { worldbookMode: raw });
                const label = raw === 'keyword'
                    ? le(event, '已设为关键词触发', 'Mode: keyword')
                    : raw === 'full'
                        ? le(event, '已设为全量注入', 'Mode: full')
                        : le(event, '已设为跟随各书', 'Mode: inherit');
                return { toast: label, refresh: true };
            },
            'toggle-worldbook': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const wb = libraryStore.getWorldbook(String(event.value?.worldbookId ?? ''));
                if (!wb)
                    return { toast: le(event, '世界书不存在', 'Worldbook not found') };
                const { binding, resources } = readSession(sid);
                const currentIds = binding.worldbookSelectionExplicit
                    ? [...binding.worldbookIds]
                    : resources.worldbooks.map((w) => w.id);
                const exists = currentIds.includes(wb.id);
                const nextIds = exists ? currentIds.filter((id) => id !== wb.id) : [...currentIds, wb.id];
                // Never force-enable: respect an explicit disable (zero-intervention rule).
                sessionStore.saveBinding(sid, { worldbookIds: nextIds, worldbookSelectionExplicit: true });
                return {
                    toast: exists
                        ? le(event, `已停用「${clampText(wb.name, 26)}」`, 'Worldbook disabled')
                        : le(event, `已启用「${clampText(wb.name, 26)}」`, 'Worldbook enabled'),
                    refresh: true,
                };
            },
            'wb-prev': (scope) => {
                const key = sidOf(scope) || '(global)';
                setBounded(worldbookPages, key, Math.max(0, (worldbookPages.get(key) ?? 0) - 1));
                return { refresh: true };
            },
            'wb-next': (scope) => {
                const key = sidOf(scope) || '(global)';
                const total = libraryStore.listWorldbooks().length;
                const maxPage = Math.max(0, Math.ceil(total / WORLDBOOKS_PAGE_SIZE) - 1);
                setBounded(worldbookPages, key, Math.min(maxPage, (worldbookPages.get(key) ?? 0) + 1));
                return { refresh: true };
            },
            'summarize-memory': async (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                try {
                    await runSummarize(paths, libraryStore, sessionStore, sid);
                    return { toast: le(event, 'AI 剧情记忆已生成', 'Summary generated'), refresh: true };
                }
                catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    return { toast: clampText(msg || le(event, 'AI 总结失败', 'Summarize failed'), 80) };
                }
            },
            'compact-memory': async (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                try {
                    const res = await runCompact(paths, libraryStore, sessionStore, sid, { keepLatest: 2 });
                    return {
                        toast: le(event, `已将 ${res.compactedCount} 条旧记忆合并为 1 条`, `Compacted ${res.compactedCount} memories`),
                        refresh: true,
                    };
                }
                catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    return { toast: clampText(msg || le(event, '合并记忆失败', 'Compact failed'), 80) };
                }
            },
            'delete-latest-memory': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                if (event.value?.confirmed !== true)
                    return undefined;
                const memory = sessionStore.getMemory(sid);
                const latest = memory.items[memory.items.length - 1];
                if (!latest)
                    return { toast: le(event, '没有可删除的记忆', 'No memory to delete') };
                sessionStore.deleteMemoryItem(sid, latest.id);
                return { toast: le(event, '已删除最新一条记忆', 'Deleted latest memory'), refresh: true };
            },
            'toggle-author-note': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const { binding } = readSession(sid);
                const next = binding.authorNoteEnabled === false;
                sessionStore.saveBinding(sid, { authorNoteEnabled: next });
                return {
                    toast: next
                        ? le(event, '已启用作者注释', 'Author Note enabled')
                        : le(event, '已暂停作者注释', 'Author Note paused'),
                    refresh: true,
                };
            },
            'an-position': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const raw = event.value?.value;
                if (raw !== 'post-history' && raw !== 'in-chat' && raw !== 'before-prompt')
                    return undefined;
                sessionStore.saveBinding(sid, { authorNotePosition: raw });
                return { refresh: true };
            },
            'an-depth': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const raw = Number(event.value?.value);
                if (!Number.isFinite(raw))
                    return undefined;
                const clamped = Math.min(Math.max(Math.round(raw), 0), 20);
                sessionStore.saveBinding(sid, { authorNoteDepth: clamped });
                return { toast: le(event, `注入深度已设为 ${clamped}`, `Depth set to ${clamped}`), refresh: true };
            },
            'cycle-an-role': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const { binding } = readSession(sid);
                const cur = binding.authorNoteRole ?? 'system';
                const next = cur === 'system' ? 'user' : cur === 'user' ? 'assistant' : 'system';
                sessionStore.saveBinding(sid, { authorNoteRole: next });
                return { toast: le(event, `作者注释角色：${next}`, `Role: ${next}`), refresh: true };
            },
        },
    }));
    svc.panel('tavern-cards', withFold('tavern-cards', (caps) => L(caps, '角色卡', 'Cards'), {
        view: (scope, caps) => {
            const sid = sidOf(scope);
            const cards = libraryStore.listCards().slice().sort((a, b) => b.updatedAt - a.updatedAt);
            const binding = sid ? readSession(sid).binding : null;
            const boundCard = binding?.cardId ? libraryStore.getCard(binding.cardId) : null;
            return buildCardsView({
                hasSession: !!sid,
                boundCardId: binding?.cardId ?? null,
                boundCardName: boundCard?.name ?? null,
                cards: cards.map((c) => ({
                    id: c.id,
                    name: c.name,
                    tags: c.tags ?? [],
                    description: c.description ?? '',
                    greetingCount: getCardGreetings(c).length,
                })),
                page: cardPages.get(sid || '(global)') ?? 0,
            }, caps);
        },
        actions: {
            bind: (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中绑定', 'Open from a session') };
                const card = libraryStore.getCard(String(event.value?.cardId ?? ''));
                if (!card)
                    return { toast: le(event, '角色卡不存在', 'Card not found') };
                // Never force-enable: respect an explicit disable (zero-intervention rule).
                sessionStore.saveBinding(sid, { cardId: card.id });
                return { toast: le(event, `已绑定「${clampText(card.name, 30)}」`, 'Card bound'), refresh: true };
            },
            'page-prev': (scope) => {
                const key = sidOf(scope) || '(global)';
                setBounded(cardPages, key, Math.max(0, (cardPages.get(key) ?? 0) - 1));
                return { refresh: true };
            },
            'page-next': (scope) => {
                const key = sidOf(scope) || '(global)';
                const totalCards = libraryStore.listCards().length;
                const maxPage = Math.max(0, Math.ceil(totalCards / CARDS_PAGE_SIZE) - 1);
                setBounded(cardPages, key, Math.min(maxPage, (cardPages.get(key) ?? 0) + 1));
                return { refresh: true };
            },
        },
    }));
    svc.panel('tavern-vars', withFold('tavern-vars', (caps) => L(caps, '会话变量', 'Variables'), {
        view: (scope, caps) => {
            const sid = sidOf(scope);
            if (!sid) {
                return buildVarsView({ hasSession: false, state: {}, lastDiffs: [], revision: 0, canReset: false }, caps);
            }
            const { binding, resources } = readSession(sid);
            const vars = sessionStore.getVariables(sid, resources.card?.initvarData ?? null);
            return buildVarsView({
                hasSession: true,
                state: vars.state,
                lastDiffs: vars.lastDiffs,
                revision: vars.revision,
                canReset: binding.enabled && !!resources.card?.initvarData,
                canUndo: binding.enabled && vars.snapshots.length >= 2,
            }, caps);
        },
        actions: {
            'rollback-prev': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const vars = sessionStore.getVariables(sid);
                if (vars.snapshots.length < 2) {
                    return { toast: le(event, '没有可撤销的历史检查点', 'No previous checkpoint') };
                }
                const prev = vars.snapshots[vars.snapshots.length - 2];
                sessionStore.rollbackToSnapshot(sid, prev.id);
                return {
                    toast: le(event, `已回滚至第 ${prev.floor} 轮快照`, `Rolled back to floor ${prev.floor}`),
                    refresh: true,
                };
            },
            'reset-vars': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                if (event.value?.confirmed !== true)
                    return undefined;
                const { resources } = readSession(sid);
                sessionStore.resetToInitvar(sid, resources.card?.initvarData ?? null);
                return { toast: le(event, '已重置为卡初值', 'Reset to initvar'), refresh: true };
            },
        },
    }));
    svc.panel('tavern-greetings', withFold('tavern-greetings', (caps) => L(caps, '开场白', 'Greetings'), {
        view: (scope, caps) => {
            const sid = sidOf(scope);
            if (!sid) {
                return buildGreetingsView({ hasSession: false, greetings: [], selected: 0, previewText: '' }, caps);
            }
            const { binding, resources } = readSession(sid);
            const greetings = getCardGreetings(resources.card);
            const selected = greetings.length > 0 ? Math.min(Math.max(0, binding.greetingIndex), greetings.length - 1) : 0;
            return buildGreetingsView({ hasSession: true, greetings, selected, previewText: preparedGreeting(resources, selected) }, caps);
        },
        actions: {
            'greeting-select': (scope, event) => {
                const sid = sidOf(scope);
                if (!sid)
                    return { toast: le(event, '请在对话中操作', 'Open from a session') };
                const rawVal = event.value?.value;
                const raw = typeof rawVal === 'number'
                    ? rawVal
                    : typeof rawVal === 'string' && rawVal.trim() !== ''
                        ? Number(rawVal)
                        : NaN;
                if (!Number.isFinite(raw))
                    return undefined;
                const { resources } = readSession(sid);
                const greetings = getCardGreetings(resources.card);
                if (greetings.length === 0)
                    return { toast: le(event, '没有开场白', 'No greetings') };
                const index = Math.min(Math.max(0, Math.floor(raw)), greetings.length - 1);
                sessionStore.saveBinding(sid, { greetingIndex: index });
                return { refresh: true };
            },
            'insert-greeting': (scope, event) => insertGreeting(sidOf(scope), event),
        },
    }));
    // ── composer.actions / message.actions ─────────────────────────────────────
    svc.on('tavern-greeting-insert', safeAction((scope, event) => insertGreeting(sidOf(scope), event)));
    svc.on('tavern-toggle', safeAction((scope, event) => toggleBinding(sidOf(scope), event)));
    svc.on('tavern-extract', safeAction((scope, event) => {
        const sid = sidOf(scope);
        if (!sid)
            return { toast: le(event, '请在对话中操作', 'Open from a session') };
        const text = typeof scope.message === 'string' ? scope.message : '';
        if (!text.trim())
            return { toast: le(event, '没有可提取的正文', 'No message text') };
        const before = sessionStore.getVariables(sid).revision;
        const after = sessionStore.applyMessage(sid, text, 0, 'message');
        return {
            toast: after.revision !== before
                ? le(event, '变量已更新', 'Variables updated')
                : le(event, '未发现变量变化', 'No variable changes'),
        };
    }));
    svc.on('tavern-memorize', safeAction((scope, event) => {
        const sid = sidOf(scope);
        if (!sid)
            return { toast: le(event, '请在对话中操作', 'Open from a session') };
        const text = typeof scope.message === 'string' ? scope.message.trim() : '';
        if (!text)
            return { toast: le(event, '没有可保存的正文', 'No message text') };
        // addMemoryItem sanitizes model output internally (red line #6).
        sessionStore.addMemoryItem(sid, text, 'manual');
        return { toast: le(event, '已存入记忆', 'Saved to memory') };
    }));
    return () => {
        for (const cleanup of Array.from(stripCleanups))
            cleanup();
        stripCleanups.clear();
    };
}

/**
 * Layer 3 — Auxiliary LLM Proxy Service for Tavern Extensions.
 *
 * Reuses the user's configured `summaryLlm` credentials (either an active DSH provider
 * or custom OpenAI-compatible endpoint) so extensions like Event Directors, Dice/RPG engines,
 * or memory helpers can invoke an auxiliary model without ever receiving raw API keys.
 */
const AUX_LLM_TIMEOUT_MS = 60_000;
const MAX_AUX_PROMPT_CHARS = 64_000;
function resolveChatCompletionsUrl(rawBaseUrl) {
    const cleaned = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(cleaned)) {
        throw new Error('副模型接口地址无效（必须以 http:// 或 https:// 开头）');
    }
    if (/\/chat\/completions$/i.test(cleaned))
        return cleaned;
    if (/\/v\d+(?:beta\d*)?$/i.test(cleaned) || /\/openai$/i.test(cleaned)) {
        return `${cleaned}/chat/completions`;
    }
    return `${cleaned}/v1/chat/completions`;
}
function extractCompletionText(payload) {
    if (!payload || typeof payload !== 'object')
        return '';
    const rec = payload;
    const choices = Array.isArray(rec.choices) ? rec.choices : [];
    const first = choices[0] && typeof choices[0] === 'object' ? choices[0] : null;
    if (!first)
        return '';
    const msg = first.message && typeof first.message === 'object' ? first.message : null;
    if (typeof msg?.content === 'string')
        return msg.content;
    if (Array.isArray(msg?.content)) {
        return msg.content
            .map((part) => part && typeof part === 'object' && typeof part.text === 'string'
            ? String(part.text)
            : '')
            .join('\n');
    }
    if (typeof first.text === 'string')
        return first.text;
    return '';
}
async function callAuxLlm(paths, libraryStore, req, opts = {}) {
    if (opts.signal?.aborted) {
        throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error('副模型请求已取消');
    }
    const config = libraryStore.getConfig();
    const llmCfg = config.summaryLlm;
    let baseUrl = '';
    let apiKey = '';
    let defaultModel = '';
    if (llmCfg.mode === 'custom') {
        baseUrl = llmCfg.baseUrl.trim();
        apiKey = llmCfg.apiKey.trim();
        defaultModel = llmCfg.model.trim() || 'deepseek-chat';
    }
    else {
        const resolved = resolveProviderCredentials(paths, llmCfg.providerId);
        if (!resolved) {
            throw new Error('未找到可用的副模型连接，请先在「正则与设置 → 记忆总结」中配置副模型提供商或自定义接口。');
        }
        baseUrl = resolved.baseUrl;
        apiKey = resolved.apiKey;
        defaultModel = llmCfg.model.trim() || resolved.defaultModel || 'deepseek-chat';
    }
    if (!baseUrl)
        throw new Error('副模型未配置接口地址（baseUrl）。');
    if (!apiKey)
        throw new Error('副模型未配置有效的 API Key。');
    const messages = [];
    if (Array.isArray(req.messages) && req.messages.length > 0) {
        for (const m of req.messages) {
            if (!m || typeof m !== 'object')
                continue;
            const role = m.role === 'system' || m.role === 'assistant' ? m.role : 'user';
            const content = String(m.content ?? '').slice(0, MAX_AUX_PROMPT_CHARS);
            if (content.trim())
                messages.push({ role, content });
        }
    }
    else {
        if (typeof req.systemPrompt === 'string' && req.systemPrompt.trim()) {
            messages.push({ role: 'system', content: req.systemPrompt.trim().slice(0, MAX_AUX_PROMPT_CHARS) });
        }
        if (typeof req.userPrompt === 'string' && req.userPrompt.trim()) {
            messages.push({ role: 'user', content: req.userPrompt.trim().slice(0, MAX_AUX_PROMPT_CHARS) });
        }
    }
    if (messages.length === 0) {
        throw new Error('副模型请求缺少消息内容（请提供 userPrompt 或 messages）。');
    }
    const model = (typeof req.model === 'string' && req.model.trim()) || defaultModel;
    const maxTokensNum = Number(req.maxTokens);
    const maxTokens = Number.isFinite(maxTokensNum) && maxTokensNum > 0
        ? Math.min(Math.max(Math.round(maxTokensNum), 32), 8192)
        : 1024;
    const tempNum = Number(req.temperature);
    const temperature = Number.isFinite(tempNum) ? Math.min(Math.max(tempNum, 0), 2) : 0.7;
    const endpoint = resolveChatCompletionsUrl(baseUrl);
    const fetchFn = opts.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
        throw new Error('当前 Node 运行环境缺少原生 fetch 支持');
    }
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('副模型请求超时')), AUX_LLM_TIMEOUT_MS);
    const onExternalAbort = () => controller.abort(opts.signal?.reason ?? new Error('副模型请求已取消'));
    opts.signal?.addEventListener('abort', onExternalAbort, { once: true });
    try {
        const resp = await fetchFn(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
                model,
                messages,
                max_tokens: maxTokens,
                temperature,
                stream: false,
            }),
            signal: controller.signal,
        });
        const rawText = await resp.text();
        if (!resp.ok) {
            throw new Error(`副模型请求失败（HTTP ${resp.status}）：${rawText.slice(0, 240)}`);
        }
        let parsed;
        try {
            parsed = JSON.parse(rawText);
        }
        catch {
            throw new Error('副模型返回的不是合法 JSON 响应');
        }
        const content = sanitizeModelOutput(extractCompletionText(parsed)).trim();
        return {
            text: content,
            model,
            elapsedMs: Date.now() - startedAt,
        };
    }
    finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onExternalAbort);
    }
}

/**
 * Layer 3 — Host Extension Registry & Cordis `tavern` Service (`Tavern Extension API v1`).
 *
 * Allows sibling DSH plugins (via `ctx.inject(['tavern'], ...)`), local scripts, and
 * HTTP companions (`/api/tavern/ext/*`) to integrate with `dsh-tavern` cleanly:
 *  - Dynamic prompt providers & persistent/TTL prompt injections (ST `setExtensionPrompt` model)
 *  - Safe request & stream middleware hooks (active ONLY when `binding.enabled === true`)
 *  - Host lifecycle events (`turn:before`, `turn:after`, `session:created`, `prompt:injections-changed`)
 *  - Session context inspection, variable patching, namespaced KV storage, and Aux LLM proxy
 */
class TavernExtensionRegistry {
    deps;
    extensions = new Map();
    promptProviders = [];
    requestTransformers = [];
    streamTransformers = [];
    listeners = new Map();
    publicApi;
    constructor(deps) {
        this.deps = deps;
        this.publicApi = {
            apiVersion: TAVERN_EXT_API_VERSION,
            pluginVersion: pkg.version,
            getCapabilities: () => this.getCapabilities(),
            registerExtension: (manifest) => this.registerExtension(manifest),
            registerPromptProvider: (id, fn, order) => this.registerPromptProvider(id, fn, order),
            registerRequestTransformer: (id, fn, order) => this.registerRequestTransformer(id, fn, order),
            registerStreamTransformer: (id, fn, order) => this.registerStreamTransformer(id, fn, order),
            on: (event, listener) => this.on(event, listener),
            getSessionContext: (sid, maxMessages) => this.getSessionContext(sid, maxMessages),
            listWorldbooksWithEntries: (opts) => this.listWorldbooksWithEntries(opts),
            getWorldbookWithEntries: (bookId, includeDisabled) => this.getWorldbookWithEntries(bookId, includeDisabled),
            listPromptInjections: (sid) => this.deps.extStore.listPromptInjections(sid),
            setPromptInjection: (sid, req) => this.setPromptInjection(sid, req),
            clearPromptInjection: (sid, key) => this.clearPromptInjection(sid, key),
            clearAllPromptInjections: (sid, ns) => this.clearAllPromptInjections(sid, ns),
            patchVariables: (sid, req) => this.patchVariables(sid, req),
            getExtData: (sid, ns) => this.deps.extStore.getSessionData(sid, ns),
            setExtData: (sid, ns, data) => this.deps.extStore.setSessionData(sid, ns, data),
            deleteExtData: (sid, ns) => this.deps.extStore.deleteSessionData(sid, ns),
            listTables: (sid) => this.deps.extStore.listTables(sid),
            getTable: (sid, tableId) => this.deps.extStore.getTable(sid, tableId),
            upsertTableMeta: (sid, tableId, meta) => this.deps.extStore.upsertTableMeta(sid, tableId, meta),
            insertTableRow: (sid, tableId, data, opts) => this.deps.extStore.insertTableRow(sid, tableId, data, opts),
            updateTableRow: (sid, tableId, rowId, patch, replace) => this.deps.extStore.updateTableRow(sid, tableId, rowId, patch, replace),
            deleteTableRow: (sid, tableId, rowId) => this.deps.extStore.deleteTableRow(sid, tableId, rowId),
            deleteTable: (sid, tableId) => this.deps.extStore.deleteTable(sid, tableId),
            listGlobalNamespaces: () => this.deps.extStore.listGlobalNamespaces(),
            getGlobalSettings: (ns) => this.deps.extStore.getGlobalSettings(ns),
            setGlobalSettings: (ns, data) => this.deps.extStore.setGlobalSettings(ns, data),
            deleteGlobalSettings: (ns) => this.deps.extStore.deleteGlobalSettings(ns),
            callAuxLlm: (req, opts) => callAuxLlm(this.deps.paths, this.deps.libraryStore, req, opts),
        };
    }
    getCapabilities() {
        return {
            apiVersion: TAVERN_EXT_API_VERSION,
            pluginVersion: pkg.version,
            hostExtensions: Array.from(this.extensions.values()),
            middlewareCounts: {
                promptProviders: this.promptProviders.length,
                requestTransformers: this.requestTransformers.length,
                streamTransformers: this.streamTransformers.length,
            },
            supportedEvents: Object.values(TAVERN_EXT_EVENT_TYPES),
            endpoints: [
                'GET /api/tavern/ext/capabilities',
                'GET|POST /api/tavern/ext/worldbooks',
                'GET|POST|PUT /api/tavern/ext/worldbooks/:id/entries',
                'PUT|PATCH|DELETE /api/tavern/ext/worldbooks/:id/entries/:entryId',
                'GET /api/tavern/ext/user-scripts',
                'POST /api/tavern/ext/user-scripts/import',
                'PATCH|DELETE /api/tavern/ext/user-scripts/:id',
                'GET /api/tavern/ext/st-extensions',
                'POST /api/tavern/ext/st-extensions/install/git',
                'POST /api/tavern/ext/st-extensions/install/zip',
                'POST /api/tavern/ext/st-extensions/install/local',
                'GET /api/tavern/st-compat/:module.js',
                'GET /api/tavern/ext/sessions/:sid/context',
                'GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/prompts',
                'DELETE /api/tavern/ext/sessions/:sid/prompts/:key',
                'POST /api/tavern/ext/sessions/:sid/variables/patch',
                'GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/data/:namespace',
                'GET /api/tavern/ext/sessions/:sid/tables',
                'GET|POST|PUT|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId',
                'POST /api/tavern/ext/sessions/:sid/tables/:tableId/rows',
                'PUT|POST|DELETE /api/tavern/ext/sessions/:sid/tables/:tableId/rows/:rowId',
                'GET /api/tavern/ext/settings',
                'GET|POST|PUT|DELETE /api/tavern/ext/settings/:namespace',
                'POST /api/tavern/ext/aux-llm',
            ],
        };
    }
    registerExtension(manifest) {
        const id = String(manifest?.id || '').trim();
        if (!id)
            throw new Error('registerExtension 需要非空 id');
        const clean = {
            id,
            name: String(manifest.name || id).trim(),
            ...(manifest.version ? { version: String(manifest.version) } : {}),
            ...(manifest.description ? { description: String(manifest.description) } : {}),
            ...(manifest.author ? { author: String(manifest.author) } : {}),
            ...(Array.isArray(manifest.capabilities) ? { capabilities: manifest.capabilities.map(String) } : {}),
        };
        this.extensions.set(id, clean);
        return () => {
            if (this.extensions.get(id) === clean) {
                this.extensions.delete(id);
            }
        };
    }
    addMiddleware(list, id, fn, order = 100) {
        const cleanedId = String(id || '').trim();
        if (!cleanedId)
            throw new Error('middleware id 不能为空');
        const entry = {
            id: cleanedId,
            order: Number.isFinite(order) ? Math.round(order) : 100,
            fn,
        };
        const existingIdx = list.findIndex((item) => item.id === cleanedId);
        if (existingIdx >= 0)
            list.splice(existingIdx, 1);
        list.push(entry);
        list.sort((a, b) => a.order - b.order);
        return () => {
            const idx = list.indexOf(entry);
            if (idx >= 0)
                list.splice(idx, 1);
        };
    }
    registerPromptProvider(id, fn, order = 100) {
        return this.addMiddleware(this.promptProviders, id, fn, order);
    }
    registerRequestTransformer(id, fn, order = 100) {
        return this.addMiddleware(this.requestTransformers, id, fn, order);
    }
    registerStreamTransformer(id, fn, order = 100) {
        return this.addMiddleware(this.streamTransformers, id, fn, order);
    }
    on(event, listener) {
        let set = this.listeners.get(event);
        if (!set) {
            set = new Set();
            this.listeners.set(event, set);
        }
        set.add(listener);
        return () => {
            set?.delete(listener);
        };
    }
    emit(event, payload) {
        const set = this.listeners.get(event);
        if (!set || set.size === 0)
            return;
        for (const fn of Array.from(set)) {
            try {
                fn(payload);
            }
            catch (err) {
                appendPluginLog(this.deps.paths, 'WARN', `Extension listener error (${event})`, err);
            }
        }
    }
    setPromptInjection(sessionId, req) {
        const list = this.deps.extStore.upsertPromptInjection(sessionId, req);
        this.emit('prompt:injections-changed', { sessionId, injections: list });
        return list;
    }
    clearPromptInjection(sessionId, key) {
        const list = this.deps.extStore.deletePromptInjection(sessionId, key);
        this.emit('prompt:injections-changed', { sessionId, injections: list });
        return list;
    }
    clearAllPromptInjections(sessionId, namespace) {
        const list = this.deps.extStore.clearPromptInjections(sessionId, namespace);
        this.emit('prompt:injections-changed', { sessionId, injections: list });
        return list;
    }
    getSessionContext(sessionId, maxMessages = 20) {
        const { ctx, paths, libraryStore, sessionStore, extStore } = this.deps;
        const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, null);
        const resources = resolveSessionResources(binding, libraryStore);
        const vars = sessionStore.getVariables(sessionId, resources.card?.initvarData ?? null);
        const memory = sessionStore.getMemory(sessionId);
        const limit = Math.min(Math.max(Math.round(Number(maxMessages) || 20), 1), 100);
        const allMsgs = binding.enabled ? readSessionMessagesFast(ctx, paths, sessionId) : [];
        const recentMessages = allMsgs.slice(-limit);
        return {
            sessionId,
            enabled: binding.enabled,
            binding,
            card: resources.card
                ? {
                    id: resources.card.id,
                    name: resources.card.name,
                    description: resources.card.description,
                    personality: resources.card.personality,
                    scenario: resources.card.scenario,
                    firstMessage: resources.card.firstMessage,
                    alternateGreetings: resources.card.alternateGreetings,
                    tags: resources.card.tags,
                    appearancePrompt: resources.card.appearancePrompt,
                }
                : null,
            persona: resources.persona
                ? {
                    id: resources.persona.id,
                    name: resources.persona.name,
                    title: resources.persona.title,
                    description: resources.persona.description,
                    position: resources.persona.position,
                    depth: resources.persona.depth,
                }
                : null,
            writingPreset: resources.writingPreset
                ? {
                    id: resources.writingPreset.id,
                    name: resources.writingPreset.name,
                    moduleCount: resources.writingPreset.modules.length,
                }
                : null,
            worldbooks: resources.worldbooks.map((wb) => ({
                id: wb.id,
                name: wb.name,
                enabled: wb.enabled,
                triggerMode: wb.triggerMode,
                source: wb.source,
                entryCount: wb.entries.length,
            })),
            variables: vars.state,
            variableRevision: vars.revision,
            memories: memory.items,
            recentMessages,
            promptInjections: extStore.listPromptInjections(sessionId),
        };
    }
    listWorldbooksWithEntries(opts) {
        const includeDisabled = opts?.includeDisabled === true;
        const { ctx, paths, libraryStore, sessionStore } = this.deps;
        let books = libraryStore.listWorldbooks();
        if (opts?.sessionId) {
            const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, opts.sessionId, null);
            const resources = resolveSessionResources(binding, libraryStore);
            books = resources.worldbooks;
        }
        return books
            .filter((wb) => includeDisabled || wb.enabled)
            .map((wb) => ({
            id: wb.id,
            name: wb.name,
            enabled: wb.enabled,
            triggerMode: wb.triggerMode,
            source: wb.source,
            ...(wb.sourceCardId ? { sourceCardId: wb.sourceCardId } : {}),
            entries: wb.entries
                .filter((e) => includeDisabled || e.enabled)
                .map((e) => ({
                id: e.id,
                name: e.name,
                keys: e.keys,
                ...(e.secondaryKeys ? { secondaryKeys: e.secondaryKeys } : {}),
                content: e.content,
                enabled: e.enabled,
                constant: e.constant,
                order: e.order,
                ...(e.position ? { position: e.position } : {}),
                ...(e.comment ? { comment: e.comment } : {}),
            })),
        }));
    }
    getWorldbookWithEntries(bookId, includeDisabled = false) {
        const wb = this.deps.libraryStore.getWorldbook(bookId);
        if (!wb)
            return null;
        return {
            id: wb.id,
            name: wb.name,
            enabled: wb.enabled,
            triggerMode: wb.triggerMode,
            source: wb.source,
            ...(wb.sourceCardId ? { sourceCardId: wb.sourceCardId } : {}),
            entries: wb.entries
                .filter((e) => includeDisabled || e.enabled)
                .map((e) => ({
                id: e.id,
                name: e.name,
                keys: e.keys,
                ...(e.secondaryKeys ? { secondaryKeys: e.secondaryKeys } : {}),
                content: e.content,
                enabled: e.enabled,
                constant: e.constant,
                order: e.order,
                ...(e.position ? { position: e.position } : {}),
                ...(e.comment ? { comment: e.comment } : {}),
            })),
        };
    }
    patchVariables(sessionId, req) {
        if (!req || !req.patch || typeof req.patch !== 'object' || Array.isArray(req.patch)) {
            throw new Error('变量补丁必须是对象');
        }
        const { ctx, paths, libraryStore, sessionStore } = this.deps;
        const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, null);
        const resources = resolveSessionResources(binding, libraryStore);
        sessionStore.getVariables(sessionId, resources.card?.initvarData ?? null);
        const updated = req.mode === 'replace'
            ? sessionStore.replaceState(sessionId, req.patch, 'manual')
            : sessionStore.mergePatch(sessionId, req.patch, 'manual');
        return {
            state: updated.state,
            revision: updated.revision,
            diffs: updated.lastDiffs,
        };
    }
    /**
     * Collect all effective prompt injections (persisted + dynamic Host providers)
     * for an enabled Tavern session. Never throws on faulty third-party providers.
     */
    collectEffectiveInjections(sessionId, providerCtx) {
        const persisted = this.deps.extStore.listPromptInjections(sessionId);
        if (this.promptProviders.length === 0)
            return persisted;
        const merged = new Map();
        for (const item of persisted)
            merged.set(item.key, item);
        for (const provider of this.promptProviders) {
            try {
                const res = provider.fn(providerCtx);
                if (!res)
                    continue;
                const items = Array.isArray(res) ? res : [res];
                for (const raw of items) {
                    if (!raw || typeof raw !== 'object')
                        continue;
                    const norm = normalizePromptInjection(raw);
                    if (norm.enabled && norm.text.trim()) {
                        merged.set(norm.key, norm);
                    }
                }
            }
            catch (err) {
                appendPluginLog(this.deps.paths, 'WARN', `Extension prompt provider failed (${provider.id})`, err);
            }
        }
        return sortPromptInjections(Array.from(merged.values()));
    }
    hasRequestTransformers() {
        return this.requestTransformers.length > 0;
    }
    hasStreamTransformers() {
        return this.streamTransformers.length > 0;
    }
    async applyRequestTransformers(request, meta) {
        if (this.requestTransformers.length === 0)
            return request;
        let current = request;
        for (const mw of this.requestTransformers) {
            try {
                const out = await mw.fn(current, meta);
                if (out && typeof out === 'object' && !Array.isArray(out)) {
                    current = out;
                }
            }
            catch (err) {
                appendPluginLog(this.deps.paths, 'WARN', `Extension request transformer failed (${mw.id})`, err);
            }
        }
        return current;
    }
    wrapStreamTransformers(source, meta) {
        if (this.streamTransformers.length === 0)
            return source;
        let stream = source;
        for (const mw of this.streamTransformers) {
            try {
                const wrapped = mw.fn(stream, meta);
                if (wrapped && typeof wrapped[Symbol.asyncIterator] === 'function') {
                    stream = wrapped;
                }
            }
            catch (err) {
                appendPluginLog(this.deps.paths, 'WARN', `Extension stream transformer failed (${mw.id})`, err);
            }
        }
        return stream;
    }
    dispose() {
        this.extensions.clear();
        this.promptProviders.length = 0;
        this.requestTransformers.length = 0;
        this.streamTransformers.length = 0;
        this.listeners.clear();
    }
}

/**
 * Experimental request-layer interceptors (opt-in).
 *
 * DSH intentionally makes the outgoing request a pure function of the session log: the
 * `agent/request` hook may only change call controls, and a loop-built `llm/stream`
 * request arrives deep-frozen ("listeners read it, never rewrite it"). SillyTavern presets
 * (especially SPreset presets like 小猫之神 / Meowssiah 2.1.7) rely on:
 *  1) stripping hidden CoT & historical DSH coding context and applying `promptOnly` regexes,
 *  2) splitting pre-history vs post-history (`@slot:chatHistory`) and in-chat depth injections,
 *  3) wrapping context & history into a `context` + `soliumbra_reply` tool-call channel,
 *  4) lowering native provider `reasoningEffort` so the model doesn't self-refuse in native CoT.
 *
 * This module reproduces that behaviour cleanly inside the `llm/stream` waterfall via
 * `llm.prepareCall(controls, signal, configure).stream(rewrittenRequest)` without patching DSH:
 *  - skips auxiliary calls (`options.purpose` set, e.g. session title / compaction);
 *  - marks nested requests in a `WeakSet` so they pass straight to the adapter without recursion;
 *  - safely lowers `reasoningEffort` via `prepareCall`'s `configure(controls, modelInfo)` callback;
 *  - folds pseudo-tool responses back into plain `text` blocks and cleans `finish` / `replayState`.
 */
const NATIVE_STOP_SUPPORTED_PROVIDER_RE = /^deepseek(?:-official|-account|-api-key)?$/i;
const WEB_TOOL_NAME_RE = /^web[_-]?(?:search|fetch)$/i;
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isAbortError(err) {
    return err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
}
function extractChatMessagesFromRequest(messages) {
    const out = [];
    for (const m of messages) {
        if (m.role !== 'user' && m.role !== 'assistant')
            continue;
        const text = typeof m.content === 'string'
            ? m.content.trim()
            : extractTextBlocks(m.content);
        if (text) {
            out.push({ role: m.role, text });
        }
    }
    return out;
}
function createCallConfigurator(suppressReasoning, onClampedMaxTokens) {
    return (controls, modelInfo) => {
        let next = controls;
        // Clamp overly large ST preset `max_tokens` (e.g. 30000 / 65535) to the route's advertised
        // `defaultMaxTokens` ceiling so 8K/16K models never reject the request with HTTP 400.
        const modelMaxTokens = typeof modelInfo?.defaultMaxTokens === 'number' &&
            Number.isFinite(modelInfo.defaultMaxTokens) &&
            modelInfo.defaultMaxTokens > 0
            ? Math.round(modelInfo.defaultMaxTokens)
            : undefined;
        if (modelMaxTokens !== undefined &&
            typeof controls.maxTokens === 'number' &&
            controls.maxTokens > modelMaxTokens) {
            onClampedMaxTokens?.(modelMaxTokens);
            next = { ...next, maxTokens: modelMaxTokens };
        }
        if (!suppressReasoning)
            return next;
        const reasoning = isPlainObject(modelInfo?.reasoning) ? modelInfo.reasoning : null;
        const efforts = reasoning && Array.isArray(reasoning.efforts) ? reasoning.efforts : null;
        if (!efforts || efforts.length === 0) {
            const copy = { ...next };
            delete copy.reasoningEffort;
            return copy;
        }
        const offEntry = efforts.find((e) => isPlainObject(e) && typeof e.id === 'string' && /^(?:off|none|disabled|0)$/i.test(e.id));
        const lowest = offEntry ?? efforts[0];
        const lowestId = isPlainObject(lowest) && typeof lowest.id === 'string' ? lowest.id : undefined;
        if (!lowestId)
            return next;
        return { ...next, reasoningEffort: lowestId };
    };
}
async function* observeStreamForDiagnostics(source, meta, traceStore) {
    if (!traceStore || !meta.sessionId) {
        yield* source;
        return;
    }
    const startedAt = Date.now();
    let emittedChars = 0;
    let emittedToolCalls = 0;
    let sawFinishChunk = false;
    let finishReason = undefined;
    let streamError = undefined;
    const sawDeltaForBlock = new Set();
    try {
        for await (const chunk of source) {
            if (chunk && typeof chunk === 'object') {
                if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.length > 0) {
                    emittedChars += chunk.text.length;
                    if (typeof chunk.index === 'number')
                        sawDeltaForBlock.add(chunk.index);
                }
                else if (chunk.type === 'block-end' &&
                    chunk.block?.type === 'text' &&
                    typeof chunk.block.text === 'string' &&
                    chunk.block.text.length > 0) {
                    if (typeof chunk.index !== 'number' || !sawDeltaForBlock.has(chunk.index)) {
                        emittedChars += chunk.block.text.length;
                    }
                }
                else if ((chunk.type === 'block-start' && chunk.blockType === 'tool-call') ||
                    (chunk.type === 'block-end' && chunk.block?.type === 'tool-call')) {
                    emittedToolCalls += 1;
                }
                else if (chunk.type === 'finish') {
                    sawFinishChunk = true;
                    if (chunk.reason !== undefined)
                        finishReason = chunk.reason;
                }
                else if (chunk.type === 'error') {
                    streamError = chunk.error ?? chunk.failure ?? chunk;
                }
            }
            yield chunk;
        }
    }
    catch (err) {
        streamError = err;
        throw err;
    }
    finally {
        try {
            const diag = classifyStreamOutcome({
                sessionId: meta.sessionId,
                source: 'llm-stream',
                finishReason,
                error: streamError,
                emittedChars,
                emittedToolCalls,
                sawFinishChunk,
                durationMs: Date.now() - startedAt,
                provider: meta.provider,
                model: meta.model,
                maxTokens: meta.maxTokens,
                clampedMaxTokens: meta.clampedMaxTokens,
            });
            traceStore.recordDiagnostic(diag);
        }
        catch {
            // Diagnostic capture must never disturb stream teardown
        }
    }
}
function resolveEnabledSessionMeta(ctx, options, deps) {
    if (!isPlainObject(options))
        return null;
    if (typeof options.purpose === 'string' && options.purpose.length > 0)
        return null;
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
    if (!sessionId)
        return null;
    const binding = resolveEffectiveBinding(ctx, deps.paths, deps.sessionStore, deps.libraryStore, sessionId, null);
    if (!binding.enabled)
        return null;
    const maxTokens = typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens)
        ? Math.round(options.maxTokens)
        : undefined;
    return {
        sessionId,
        provider: typeof options.provider === 'string' ? options.provider : undefined,
        model: typeof options.model === 'string' ? options.model : undefined,
        maxTokens,
        signal: options.signal,
    };
}
/**
 * Mount the experimental interceptors. Safe to call on any host: without an `llm` service
 * (or without `inject`) it quietly registers nothing.
 */
function registerLlmInterceptors(ctx, deps) {
    const { paths, libraryStore, sessionStore } = deps;
    const disposers = [];
    const ownRequests = new WeakSet();
    const loggedSessions = new Set();
    const root = ctx;
    if (typeof root.inject !== 'function')
        return () => { };
    try {
        root.inject(['llm'], (sub) => {
            const subCtx = sub;
            if (!subCtx || typeof subCtx.on !== 'function' || !subCtx.llm?.prepareCall) {
                appendPluginLog(paths, 'INFO', 'llm service present but has no prepareCall(); request rewrite disabled');
                return;
            }
            try {
                const off = subCtx.on('llm/stream', async function* (options, next) {
                    // Cordis waterfalls hand `next()` back synchronously and allow exactly ONE call,
                    // so memoize it and never touch it again once a fallback has been taken.
                    let nextUsed = false;
                    const takeNext = () => {
                        if (nextUsed)
                            return null;
                        nextUsed = true;
                        if (typeof next !== 'function')
                            return null;
                        const raw = next();
                        if (!raw || typeof raw[Symbol.asyncIterator] !== 'function') {
                            return null;
                        }
                        return raw;
                    };
                    // Our own nested dispatch: hand straight to the adapter.
                    if (isPlainObject(options) && ownRequests.has(options)) {
                        const passthrough = takeNext();
                        if (passthrough)
                            yield* passthrough;
                        return;
                    }
                    let plan = null;
                    try {
                        plan = buildPlan(subCtx, options, deps, loggedSessions);
                    }
                    catch (err) {
                        appendPluginLog(paths, 'WARN', 'llm/stream plan failed; using logged request', err);
                    }
                    if (!plan) {
                        const passthroughMeta = resolveEnabledSessionMeta(subCtx, options, deps);
                        if (passthroughMeta) {
                            recordPassthroughTrace(subCtx, options, deps);
                        }
                        const passthrough = takeNext();
                        if (passthrough) {
                            const extWrapped = passthroughMeta && deps.extensionRegistry?.hasStreamTransformers()
                                ? deps.extensionRegistry.wrapStreamTransformers(passthrough, {
                                    sessionId: passthroughMeta.sessionId,
                                    provider: passthroughMeta.provider,
                                    model: passthroughMeta.model,
                                })
                                : passthrough;
                            if (passthroughMeta && deps.requestTraceStore) {
                                yield* observeStreamForDiagnostics(extWrapped, passthroughMeta, deps.requestTraceStore);
                            }
                            else {
                                yield* extWrapped;
                            }
                        }
                        return;
                    }
                    let dispatched = null;
                    let clampedMaxTokens;
                    try {
                        const signal = isPlainObject(options) ? options.signal : undefined;
                        const needsConfigure = plan.suppressReasoning || typeof plan.controls.maxTokens === 'number';
                        const configure = needsConfigure
                            ? createCallConfigurator(plan.suppressReasoning, (n) => {
                                clampedMaxTokens = n;
                            })
                            : undefined;
                        const call = configure
                            ? await subCtx.llm.prepareCall(plan.controls, signal, configure)
                            : await subCtx.llm.prepareCall(plan.controls, signal);
                        if (typeof call.stream === 'function') {
                            // Strip control scalars from the original options BEFORE spreading `call.config`
                            // so a lowered/omitted `reasoningEffort` or `stop` never conflicts with `callConfigEquals`.
                            const { reasoningEffort: _re, temperature: _temp, maxTokens: _max, stop: _stop, ...baseOptions } = options;
                            let request = {
                                ...baseOptions,
                                ...(call.config ?? {}),
                                ...plan.overrides,
                            };
                            if (deps.extensionRegistry?.hasRequestTransformers()) {
                                request = await deps.extensionRegistry.applyRequestTransformers(request, {
                                    sessionId: plan.traceMeta.sessionId,
                                    provider: plan.traceMeta.provider,
                                    model: plan.traceMeta.model,
                                    modeLabel: plan.traceMeta.modeLabel,
                                });
                            }
                            if (deps.requestTraceStore) {
                                try {
                                    const finalMessages = Array.isArray(request.messages)
                                        ? request.messages
                                        : [];
                                    const finalTools = Array.isArray(request.tools) ? request.tools : [];
                                    deps.requestTraceStore.record(summarizeRewriteRequest({
                                        id: `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                                        sessionId: plan.traceMeta.sessionId,
                                        provider: plan.traceMeta.provider,
                                        model: plan.traceMeta.model,
                                        mode: plan.traceMeta.modeLabel,
                                        rewriteActive: true,
                                        suppressedReasoning: plan.suppressReasoning,
                                        clampedMaxTokens,
                                        originalMessageCount: plan.traceMeta.originalMessageCount,
                                        droppedContextCount: plan.traceMeta.droppedContextCount,
                                        strippedBlocks: plan.traceMeta.strippedBlocks,
                                        appliedPromptRuleIds: plan.traceMeta.appliedPromptRuleIds,
                                        tools: finalTools,
                                        messages: finalMessages,
                                    }));
                                }
                                catch {
                                    // Never let diagnostic tracing affect LLM dispatch
                                }
                            }
                            ownRequests.add(request);
                            const rawStream = call.stream(request);
                            dispatched =
                                rawStream && typeof rawStream.then === 'function'
                                    ? (await rawStream)
                                    : rawStream;
                        }
                    }
                    catch (err) {
                        if (isAbortError(err)) {
                            deps.requestTraceStore?.recordDiagnostic(classifyStreamOutcome({
                                sessionId: plan.traceMeta.sessionId,
                                source: 'llm-stream',
                                error: err,
                                emittedChars: 0,
                                sawFinishChunk: false,
                                provider: plan.traceMeta.provider,
                                model: plan.traceMeta.model,
                                maxTokens: typeof plan.controls.maxTokens === 'number' ? plan.controls.maxTokens : undefined,
                                clampedMaxTokens,
                            }));
                            throw err;
                        }
                        appendPluginLog(paths, 'WARN', 'llm/stream rewrite dispatch failed; using logged request', err);
                    }
                    const observeMeta = {
                        sessionId: plan.traceMeta.sessionId,
                        provider: plan.traceMeta.provider,
                        model: plan.traceMeta.model,
                        maxTokens: typeof plan.controls.maxTokens === 'number' ? plan.controls.maxTokens : undefined,
                        clampedMaxTokens,
                        signal: isPlainObject(options) ? options.signal : undefined,
                    };
                    if (!dispatched) {
                        const passthrough = takeNext();
                        if (passthrough) {
                            yield* observeStreamForDiagnostics(passthrough, observeMeta, deps.requestTraceStore);
                        }
                        return;
                    }
                    const foldedStream = plan.pseudoToolName
                        ? convertPseudoToolStream(dispatched, plan.pseudoToolName)
                        : dispatched;
                    const outputStream = deps.extensionRegistry?.hasStreamTransformers()
                        ? deps.extensionRegistry.wrapStreamTransformers(foldedStream, {
                            sessionId: observeMeta.sessionId,
                            provider: observeMeta.provider,
                            model: observeMeta.model,
                        })
                        : foldedStream;
                    yield* observeStreamForDiagnostics(outputStream, observeMeta, deps.requestTraceStore);
                }, { prepend: true });
                if (typeof off === 'function')
                    disposers.push(off);
            }
            catch (err) {
                appendPluginLog(paths, 'WARN', 'llm/stream interceptor registration failed', err);
            }
        });
    }
    catch (err) {
        appendPluginLog(paths, 'WARN', 'ctx.inject(llm) failed; request rewrite disabled', err);
    }
    return () => {
        while (disposers.length > 0) {
            const dispose = disposers.pop();
            try {
                dispose?.();
            }
            catch {
                // ignore disposal errors
            }
        }
    };
}
function recordPassthroughTrace(ctx, options, deps) {
    if (!deps.requestTraceStore || !isPlainObject(options))
        return;
    try {
        if (typeof options.purpose === 'string' && options.purpose.length > 0)
            return;
        const sessionId = typeof options.sessionId === 'string' ? options.sessionId : '';
        if (!sessionId)
            return;
        const binding = resolveEffectiveBinding(ctx, deps.paths, deps.sessionStore, deps.libraryStore, sessionId, null);
        if (!binding.enabled)
            return;
        const messages = Array.isArray(options.messages) ? options.messages : [];
        deps.requestTraceStore.record(summarizeRewriteRequest({
            id: `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            sessionId,
            provider: typeof options.provider === 'string' ? options.provider : '',
            model: typeof options.model === 'string' ? options.model : '',
            mode: 'passthrough',
            rewriteActive: false,
            suppressedReasoning: false,
            originalMessageCount: messages.length,
            droppedContextCount: 0,
            strippedBlocks: 0,
            appliedPromptRuleIds: [],
            tools: Array.isArray(options.tools) ? options.tools : [],
            messages,
        }));
    }
    catch {
        // Never let tracing affect passthrough
    }
}
function buildPlan(ctx, options, deps, loggedSessions) {
    const { paths, libraryStore, sessionStore } = deps;
    if (!isPlainObject(options))
        return null;
    // Never intercept auxiliary DSH calls (session titles, compaction, etc.).
    if (typeof options.purpose === 'string' && options.purpose.length > 0)
        return null;
    const config = libraryStore.getConfig();
    if (!config.experimentalRequestRewrite)
        return null;
    const provider = typeof options.provider === 'string' ? options.provider : '';
    const model = typeof options.model === 'string' ? options.model : '';
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId : '';
    if (!provider || !model || !sessionId)
        return null;
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId, null);
    if (!binding.enabled)
        return null;
    const resources = resolveSessionResources(binding, libraryStore);
    const rules = config.requestRewritePromptOnly ? resources.activeRegexRules : [];
    const rawMessages = Array.isArray(options.messages) ? options.messages : [];
    // 1. Clean conversation history (strip DSH coding contexts, reasoning blocks, CoT tags, promptOnly regex).
    const rewritten = rewriteRequestHistory(rawMessages, {
        stripCot: config.requestRewriteStripCot,
        dropReasoningBlocks: true,
        stripDshContext: config.tavernPromptIsolation,
        rules,
    });
    let workingMessages = rewritten.messages;
    let changed = rewritten.changed;
    const overrides = {};
    // 2. Build ST prompt layout when session has RP assets (needed for SPreset mode or ST history split).
    const persistedExtInjections = deps.extStore?.listPromptInjections(sessionId) ?? [];
    const hasDynamicPromptProviders = Boolean(deps.extensionRegistry && deps.extensionRegistry.getCapabilities().middlewareCounts.promptProviders > 0);
    const hasRpAssets = Boolean(resources.card ||
        resources.writingPreset ||
        resources.worldbooks.length > 0 ||
        binding.authorNote.trim() ||
        (config.nsfwEnabled && config.nsfwPrompt.trim()) ||
        persistedExtInjections.length > 0 ||
        hasDynamicPromptProviders);
    let stLayout = undefined;
    if (hasRpAssets) {
        const chatMessages = extractChatMessagesFromRequest(workingMessages);
        let lastUserMessage = '';
        let lastCharMessage = '';
        for (let i = chatMessages.length - 1; i >= 0; i--) {
            const m = chatMessages[i];
            if (!lastUserMessage && m.role === 'user')
                lastUserMessage = m.text;
            else if (!lastCharMessage && m.role === 'assistant')
                lastCharMessage = m.text;
            if (lastUserMessage && lastCharMessage)
                break;
        }
        const scanSlice = config.worldbookScanDepth > 0
            ? chatMessages.slice(-Math.max(config.worldbookScanDepth, 12))
            : chatMessages;
        const recentText = chatMessages
            .slice(-12)
            .map((m) => m.text)
            .join('\n\n');
        const variables = sessionStore.getVariables(sessionId, resources.card?.initvarData ?? null).state;
        const memory = sessionStore.getMemory(sessionId);
        const isZeroToolPreset = isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId));
        const extensionInjections = deps.extensionRegistry
            ? deps.extensionRegistry.collectEffectiveInjections(sessionId, {
                sessionId,
                cardId: binding.cardId,
                writingPresetId: binding.writingPresetId,
                variables,
                recentMessages: chatMessages.slice(-12).map((m, i) => ({
                    role: m.role,
                    text: m.text,
                    floor: i + 1,
                })),
            })
            : persistedExtInjections;
        stLayout = buildSystemPrompt({
            card: resources.card,
            persona: resources.persona,
            worldbooks: resources.worldbooks,
            writingPreset: resources.writingPreset,
            binding,
            config,
            memory,
            variables,
            recentText,
            recentMessages: scanSlice,
            lastUserMessage,
            lastCharMessage,
            isZeroToolPreset,
            extensionInjections,
        }).stLayout;
    }
    const manualPseudoTool = String(config.pseudoReplyTool || '').trim();
    const useFullSpresetMode = Boolean(config.spresetAutoCompat && stLayout?.isSpresetMeowssiah);
    const useChatSquashMode = Boolean(!useFullSpresetMode && config.spresetAutoCompat && stLayout?.chatSquash?.enabled);
    const allowAssistantPrefill = config.requestRewriteAllowPrefill === true;
    let activePseudoToolName = '';
    let modeLabel = 'history-clean';
    if (useFullSpresetMode && stLayout) {
        // Mode A: Full Meowssiah / SPreset Tool-Channel wire format (`context` + `soliumbra_reply`).
        const spreset = buildSpresetToolChannelRequest(workingMessages, stLayout, {
            provider,
            model,
            toolName: manualPseudoTool || stLayout.detectedReplyTool || 'soliumbra_reply',
            originalMessages: rawMessages,
        });
        workingMessages = spreset.messages;
        overrides.messages = spreset.messages;
        overrides.tools = spreset.tools;
        overrides.toolHistory = undefined;
        activePseudoToolName = spreset.toolName;
        modeLabel = `spreset-channel(${spreset.toolName})`;
        changed = true;
    }
    else if (useChatSquashMode && stLayout) {
        // Mode B: Full SPreset ChatSquash + Clewd `<regex order=N>` (e.g. Kemini Aether).
        const squashed = buildChatSquashRequest(workingMessages, stLayout, {
            provider,
            model,
            allowAssistantPrefill,
        });
        if (squashed.changed) {
            workingMessages = squashed.messages;
            overrides.messages = squashed.messages;
            modeLabel = `spreset-squash(${stLayout.clewdRegexRules?.length ?? 0}rx)`;
            changed = true;
        }
        else if (rewritten.changed) {
            overrides.messages = workingMessages;
        }
        if (manualPseudoTool) {
            const schema = buildPseudoReplyTool(manualPseudoTool);
            overrides.tools = [schema];
            overrides.toolHistory = undefined;
            activePseudoToolName = schema.name;
            modeLabel += `+pseudo(${schema.name})`;
            changed = true;
        }
        else if (config.tavernPromptIsolation &&
            config.restrictCodingTools &&
            Array.isArray(options.tools) &&
            options.tools.length > 0) {
            const filteredTools = config.allowWebSearchHint
                ? options.tools.filter((t) => isPlainObject(t) && typeof t.name === 'string' && WEB_TOOL_NAME_RE.test(t.name))
                : [];
            if (filteredTools.length !== options.tools.length) {
                overrides.tools = filteredTools;
                overrides.toolHistory = undefined;
                changed = true;
            }
        }
    }
    else {
        // Mode C: True ST pre/post-history & in-chat depth split (for all standard ST presets).
        if (config.requestRewriteSplitHistory &&
            stLayout &&
            (stLayout.postHistorySegments.length > 0 || stLayout.inChatInjections.length > 0)) {
            const split = applyStPromptLayout(workingMessages, stLayout, {
                provider,
                model,
                allowAssistantPrefill,
            });
            if (split.changed) {
                workingMessages = split.messages;
                overrides.messages = split.messages;
                modeLabel = 'st-split';
                changed = true;
            }
        }
        else if (rewritten.changed) {
            overrides.messages = workingMessages;
        }
        if (manualPseudoTool) {
            const schema = buildPseudoReplyTool(manualPseudoTool);
            overrides.tools = [schema];
            overrides.toolHistory = undefined;
            activePseudoToolName = schema.name;
            modeLabel += `+pseudo(${schema.name})`;
            changed = true;
        }
        else if (config.tavernPromptIsolation &&
            config.restrictCodingTools &&
            Array.isArray(options.tools) &&
            options.tools.length > 0) {
            // Strip DSH coding tools even when user forgot to pick the `tavern` DSH Agent Preset.
            const filteredTools = config.allowWebSearchHint
                ? options.tools.filter((t) => isPlainObject(t) && typeof t.name === 'string' && WEB_TOOL_NAME_RE.test(t.name))
                : [];
            if (filteredTools.length !== options.tools.length) {
                overrides.tools = filteredTools;
                overrides.toolHistory = undefined;
                changed = true;
            }
        }
    }
    const suppressReasoning = Boolean(config.requestRewriteSuppressReasoning ||
        (useFullSpresetMode && resources.writingPreset?.spresetMeta?.suppressNativeReasoning));
    if (suppressReasoning && options.reasoningEffort !== undefined) {
        changed = true;
    }
    if (!changed)
        return null;
    if (!loggedSessions.has(sessionId)) {
        loggedSessions.add(sessionId);
        appendPluginLog(paths, 'INFO', `Request rewrite active for ${sessionId} [${modeLabel}]: ${rewritten.strippedBlocks} hidden block(s), ${rewritten.droppedContextCount} DSH context(s), ${rewritten.appliedRuleIds.length} promptOnly rule(s)${activePseudoToolName ? `, pseudo tool ${activePseudoToolName}` : ''}${suppressReasoning ? ', suppressReasoning=on' : ''}`);
    }
    const controls = {
        provider,
        model,
        ...(!suppressReasoning && options.reasoningEffort !== undefined
            ? { reasoningEffort: options.reasoningEffort }
            : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(Array.isArray(options.stop) && NATIVE_STOP_SUPPORTED_PROVIDER_RE.test(provider)
            ? { stop: options.stop }
            : {}),
    };
    return {
        controls,
        overrides,
        pseudoToolName: activePseudoToolName,
        suppressReasoning,
        traceMeta: {
            sessionId,
            provider,
            model,
            modeLabel,
            originalMessageCount: rawMessages.length,
            droppedContextCount: rewritten.droppedContextCount,
            strippedBlocks: rewritten.strippedBlocks,
            appliedPromptRuleIds: rewritten.appliedRuleIds,
        },
    };
}

/**
 * Layer 3 — Pure In-Memory Request Trace Ring Buffer (ZERO disk writes).
 *
 * Captures the most recent outgoing LLM requests per Tavern session so the
 * Request Inspector UI can display exact rewritten messages, token breakdown,
 * stripped CoT/context counts, and active SPreset/ChatSquash modes without ever
 * touching DSH session logs or disk storage.
 */
const MAX_TRACES_PER_SESSION = 12;
const MAX_DIAGNOSTICS_PER_SESSION = 12;
const MAX_TRACKED_SESSIONS = 24;
class RequestTraceStore {
    bySession = new Map();
    diagHistoryBySession = new Map();
    activeDiagBySession = new Map();
    record(entry) {
        if (!entry.sessionId)
            return;
        const existing = this.bySession.get(entry.sessionId);
        if (existing) {
            // Refresh LRU insertion order
            this.bySession.delete(entry.sessionId);
            existing.unshift(entry);
            if (existing.length > MAX_TRACES_PER_SESSION) {
                existing.length = MAX_TRACES_PER_SESSION;
            }
            this.bySession.set(entry.sessionId, existing);
        }
        else {
            if (this.bySession.size >= MAX_TRACKED_SESSIONS) {
                const oldestKey = this.bySession.keys().next().value;
                if (typeof oldestKey === 'string') {
                    this.bySession.delete(oldestKey);
                }
            }
            this.bySession.set(entry.sessionId, [entry]);
        }
    }
    recordDiagnostic(diag) {
        if (!diag.sessionId)
            return;
        const existing = this.diagHistoryBySession.get(diag.sessionId);
        if (existing) {
            this.diagHistoryBySession.delete(diag.sessionId);
            existing.unshift(diag);
            if (existing.length > MAX_DIAGNOSTICS_PER_SESSION) {
                existing.length = MAX_DIAGNOSTICS_PER_SESSION;
            }
            this.diagHistoryBySession.set(diag.sessionId, existing);
        }
        else {
            if (this.diagHistoryBySession.size >= MAX_TRACKED_SESSIONS) {
                const oldestKey = this.diagHistoryBySession.keys().next().value;
                if (typeof oldestKey === 'string') {
                    this.diagHistoryBySession.delete(oldestKey);
                    this.activeDiagBySession.delete(oldestKey);
                }
            }
            this.diagHistoryBySession.set(diag.sessionId, [diag]);
        }
        this.activeDiagBySession.set(diag.sessionId, diag.isAbnormal ? diag : null);
    }
    getActiveDiagnostic(sessionId) {
        return this.activeDiagBySession.get(sessionId) ?? null;
    }
    getLatestDiagnostic(sessionId) {
        const list = this.diagHistoryBySession.get(sessionId);
        return list && list.length > 0 ? list[0] ?? null : null;
    }
    listDiagnostics(sessionId) {
        return [...(this.diagHistoryBySession.get(sessionId) ?? [])];
    }
    dismissDiagnostic(sessionId, diagId) {
        const current = this.activeDiagBySession.get(sessionId);
        if (!current)
            return;
        if (!diagId || current.id === diagId) {
            this.activeDiagBySession.set(sessionId, null);
        }
    }
    list(sessionId) {
        return [...(this.bySession.get(sessionId) ?? [])];
    }
    clear(sessionId) {
        this.bySession.delete(sessionId);
        this.diagHistoryBySession.delete(sessionId);
        this.activeDiagBySession.delete(sessionId);
    }
    clearAll() {
        this.bySession.clear();
        this.diagHistoryBySession.clear();
        this.activeDiagBySession.clear();
    }
}

/**
 * Layer 3 — Cordis Host Plugin Entry (`dsh-tavern` v3.0.0).
 *
 * Ultra-thin composition shell:
 *   resolvePaths -> LibraryStore -> SessionStore -> registerPromptHooks (resilient)
 *                -> ctx.effect(() => registerRoutes(...)) (guaranteed!)
 */
const name = 'tavern';
/**
 * In Cordis 4.1 every key in `inject` is required.
 * Keep only `webServer` required here so `/api/tavern` routes ALWAYS mount;
 * optional services (`systemPrompt`, `dshHomePath`, `sessionPersistence`, `agentPresets`, `sessions`)
 * are probed dynamically via `ctx.get()` / `ctx.inject(['systemPrompt'], ...)`.
 */
const inject = ['webServer'];
/**
 * Construct and mount a complete Tavern host instance against a Cordis (or mock) context.
 * Convenient for unit and integration tests with tmpdir `dshHome` paths.
 */
function createTavernHost(ctx, config = {}) {
    const paths = resolvePaths(ctx, config.dshHome);
    const libraryStore = new LibraryStore(paths);
    const sessionStore = new SessionStore(paths);
    const extStore = new ExtStore(paths);
    const stCompatStore = new StCompatStore(paths);
    const requestTraceStore = new RequestTraceStore();
    const extensionRegistry = new TavernExtensionRegistry({
        ctx,
        paths,
        libraryStore,
        sessionStore,
        extStore,
    });
    const deps = {
        ctx,
        paths,
        libraryStore,
        sessionStore,
        extStore,
        stCompatStore,
        extensionRegistry,
        requestTraceStore,
    };
    const requestHandler = createTavernRequestHandler(deps);
    const disposers = [() => extensionRegistry.dispose()];
    // 0. Expose Cordis `tavern` service so sibling DSH plugins can consume `ctx.inject(['tavern'], ...)`
    try {
        const provideService = () => {
            if (typeof ctx.reflect?.provide === 'function') {
                const off = ctx.reflect.provide('tavern', extensionRegistry.publicApi);
                return typeof off === 'function' ? off : () => { };
            }
            if (typeof ctx.provide === 'function') {
                const off = ctx.provide('tavern', extensionRegistry.publicApi);
                return typeof off === 'function' ? off : () => { };
            }
            return () => { };
        };
        if (typeof ctx.effect === 'function') {
            const offSvc = ctx.effect(provideService, 'tavern.extension-service');
            if (typeof offSvc === 'function')
                disposers.push(offSvc);
        }
        else {
            disposers.push(provideService());
        }
    }
    catch (err) {
        appendPluginLog(paths, 'WARN', 'Optional Cordis tavern service provide skipped', err);
    }
    // 1. Prompt sections inside resilient shell (never blocks route registration)
    const mountPromptHooks = (targetCtx) => {
        try {
            const disposeHooks = registerPromptHooks(targetCtx, {
                paths,
                libraryStore,
                sessionStore,
                extStore,
                extensionRegistry,
            });
            if (typeof targetCtx.effect === 'function') {
                try {
                    const offHooks = targetCtx.effect(() => disposeHooks, 'tavern.prompt-hooks');
                    if (typeof offHooks === 'function')
                        disposers.push(offHooks);
                    else
                        disposers.push(disposeHooks);
                }
                catch (err) {
                    appendPluginLog(paths, 'WARN', 'ctx.effect for prompt hooks failed; keeping direct disposer', err);
                    disposers.push(disposeHooks);
                }
            }
            else {
                disposers.push(disposeHooks);
            }
        }
        catch (err) {
            appendPluginLog(paths, 'ERROR', 'Failed to initialize prompt hooks', err);
        }
    };
    if (typeof ctx.inject === 'function') {
        try {
            ctx.inject(['systemPrompt'], (subCtx) => mountPromptHooks(subCtx));
        }
        catch (err) {
            appendPluginLog(paths, 'WARN', 'ctx.inject(systemPrompt) failed; falling back to direct hook mount', err);
            mountPromptHooks(ctx);
        }
    }
    else {
        mountPromptHooks(ctx);
    }
    // 2. Request-pipeline hooks (`system-prompt/assemble` isolation + `agent/request` sampling)
    //    MUST live on the root ctx: they are scope-filtered dispatches that the
    //    `systemPrompt` sub-injection is not guaranteed to observe.
    try {
        const disposePipeline = registerRequestPipelineHooks(ctx, { paths, libraryStore, sessionStore });
        if (typeof ctx.effect === 'function') {
            try {
                const offPipeline = ctx.effect(() => disposePipeline, 'tavern.request-pipeline-hooks');
                disposers.push(typeof offPipeline === 'function' ? offPipeline : disposePipeline);
            }
            catch (err) {
                appendPluginLog(paths, 'WARN', 'ctx.effect for request pipeline hooks failed; keeping direct disposer', err);
                disposers.push(disposePipeline);
            }
        }
        else {
            disposers.push(disposePipeline);
        }
    }
    catch (err) {
        appendPluginLog(paths, 'ERROR', 'Failed to initialize request pipeline hooks', err);
    }
    // 2b. Experimental request-layer rewrite (ST SPreset / promptOnly emulation, opt-in)
    try {
        const disposeLlm = registerLlmInterceptors(ctx, {
            paths,
            libraryStore,
            sessionStore,
            extStore,
            extensionRegistry,
            requestTraceStore,
        });
        if (typeof ctx.effect === 'function') {
            try {
                const offLlm = ctx.effect(() => disposeLlm, 'tavern.llm-interceptors');
                disposers.push(typeof offLlm === 'function' ? offLlm : disposeLlm);
            }
            catch (err) {
                appendPluginLog(paths, 'WARN', 'ctx.effect for llm interceptors failed; keeping direct disposer', err);
                disposers.push(disposeLlm);
            }
        }
        else {
            disposers.push(disposeLlm);
        }
    }
    catch (err) {
        appendPluginLog(paths, 'ERROR', 'Failed to initialize llm interceptors', err);
    }
    // 3. Session lifecycle hooks (`session/event` auto-summary) mounted directly on `ctx`,
    //    independent of optional `systemPrompt` injection
    try {
        const disposeLifecycle = registerSessionLifecycleHooks(ctx, {
            paths,
            libraryStore,
            sessionStore,
            extStore,
            extensionRegistry,
            requestTraceStore,
        });
        if (typeof ctx.effect === 'function') {
            try {
                const offLifecycle = ctx.effect(() => disposeLifecycle, 'tavern.lifecycle-hooks');
                if (typeof offLifecycle === 'function')
                    disposers.push(offLifecycle);
                else
                    disposers.push(disposeLifecycle);
            }
            catch (err) {
                appendPluginLog(paths, 'WARN', 'ctx.effect for lifecycle hooks failed; keeping direct disposer', err);
                disposers.push(disposeLifecycle);
            }
        }
        else {
            disposers.push(disposeLifecycle);
        }
    }
    catch (err) {
        appendPluginLog(paths, 'ERROR', 'Failed to initialize session lifecycle hooks', err);
    }
    // 4. Guaranteed `/api/tavern` prefix route registration owned by Cordis effect lifecycle
    const registerAndTrackRoutes = () => registerRoutes(ctx, deps);
    if (typeof ctx.effect === 'function') {
        const offEffect = ctx.effect(registerAndTrackRoutes, 'tavern.routes');
        if (typeof offEffect === 'function') {
            disposers.push(offEffect);
        }
    }
    else {
        disposers.push(registerAndTrackRoutes());
    }
    // 5. dsh-go native adapter (dormant unless the host provides the `dshGo` bridge).
    //    Resilient: any failure here only logs; routes & web client are unaffected.
    try {
        const offDshGo = registerDshGo(ctx, { paths, libraryStore, sessionStore });
        disposers.push(offDshGo);
    }
    catch (err) {
        appendPluginLog(paths, 'WARN', 'dshGo adapter registration failed; web UI unaffected', err);
    }
    const dispose = () => {
        while (disposers.length > 0) {
            const fn = disposers.pop();
            try {
                fn?.();
            }
            catch {
                // ignore disposal errors
            }
        }
    };
    return {
        paths,
        libraryStore,
        sessionStore,
        extStore,
        stCompatStore,
        extensionApi: extensionRegistry.publicApi,
        requestHandler,
        dispose,
    };
}
/** Standard Cordis Host plugin entrypoint. */
function apply(ctx, config = {}) {
    createTavernHost(ctx, config);
}

export { PANEL_BUDGET, apply, buildAuthorNoteTabView, buildCardsView, buildGreetingsView, buildMemoryTabView, buildPresetsTabView, buildSessionView, buildStripText, buildVarsView, buildWorldbooksTabView, clampText, createTavernHost, detectSystemProxyUrl, fetchBufferWithSystemProxy, fitViewBudget, flattenVariables, inject, measureView, name, paginate, parseWindowsProxyServer, registerDshGo };
