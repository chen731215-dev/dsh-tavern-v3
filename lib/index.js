// dsh-tavern v3.3.5 — Host bundle (built from src/host + src/storage + src/core)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import { inflateSync } from 'node:zlib';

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
 * Layer 2 — Read-only DSH Session Log Reader.
 *
 * INVARIANT: This module NEVER writes or rewrites DSH session log files.
 *
 * Fixes historical bugs:
 *  - Supports multi-frame zstd (`session[.vN].jsonl.zstd`) AND plain JSONL (`session[.vN].jsonl`)
 *  - Selects the highest generation `vN` first
 *  - Matches BOTH `session-<uuid>` AND bare `<uuid>` session directories (fixing the 73% mismatch bug)
 *  - Extracts text blocks ONLY (excludes tool-call / thinking / reasoning blocks)
 */
const ZSTD_MAGIC_BYTES = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const ZSTD_MAGIC_LE = 0xfd2fb528;
const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;
const nativeZstdDecompress = (() => {
    try {
        const fn = zlib.zstdDecompressSync;
        return typeof fn === 'function' ? fn : null;
    }
    catch {
        return null;
    }
})();
function isPlainRecord$1(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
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
 * falling back to its read-only on-disk `session.vN.jsonl[.zstd]` log.
 */
function readSessionForkProfile(sessionsRoot, sessionId, liveSession) {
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
    const events = readSessionEvents(filePath);
    return buildForkProfileFromEvents(events);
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
    // 1. Direct `<sessionsRoot>/<candidate>` match (also convenient for test fixtures)
    for (const cand of candidates) {
        const direct = findBestLogInDir(path.join(sessionsRoot, cand));
        if (direct)
            return direct;
    }
    // 2. Standard DSH layout: `<sessionsRoot>/<project>/<sidDir>/`
    let projectDirs;
    try {
        projectDirs = fs.readdirSync(sessionsRoot, { withFileTypes: true });
    }
    catch {
        return null;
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
                return hit;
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
    return fallbackMatch;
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
/** Decompress a plain or multi-frame zstd session log file into UTF-8 text. */
function readLogText(filePath) {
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
    const offsets = scanZstdFrameOffsets(buf);
    if (offsets.length === 0) {
        try {
            return nativeZstdDecompress(buf).toString('utf8');
        }
        catch {
            return '';
        }
    }
    let out = '';
    let i = 0;
    while (i < offsets.length) {
        const start = offsets[i];
        let decompressed = null;
        let nextIdx = i + 1;
        // Try shortest slice first; if a compressed payload happened to contain the magic bytes,
        // advance the end boundary to the subsequent candidate offset.
        while (nextIdx <= offsets.length) {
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
            out += decompressed.toString('utf8');
            if (!out.endsWith('\n'))
                out += '\n';
            i = nextIdx;
        }
        else {
            i++;
        }
    }
    return out;
}
/**
 * Parse all JSONL events from a DSH session log file (plain or multi-frame zstd).
 * Malformed lines or unavailable zstd decompression degrade gracefully to skipped lines / `[]`.
 */
function readSessionEvents(filePath) {
    if (!filePath)
        return [];
    let text;
    try {
        text = readLogText(filePath);
    }
    catch {
        return [];
    }
    const events = [];
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line)
            continue;
        try {
            const parsed = JSON.parse(line);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                events.push(parsed);
            }
        }
        catch {
            // Skip partial/corrupted JSONL lines safely
        }
    }
    return events;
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
/**
 * Read chronological user & assistant text messages from a DSH session log.
 * Excludes tool-call and thinking blocks.
 */
function readSessionTextMessages(sessionsRoot, sessionId) {
    const filePath = findSessionLogFile(sessionsRoot, sessionId);
    if (!filePath)
        return [];
    const events = readSessionEvents(filePath);
    const messages = [];
    let floor = 0;
    for (const ev of events) {
        const type = ev.type;
        const data = ev.data && typeof ev.data === 'object' ? ev.data : null;
        if (!data)
            continue;
        if (type === 'user/message') {
            const nestedMsg = data.message && typeof data.message === 'object'
                ? data.message
                : null;
            const source = data.source && typeof data.source === 'object'
                ? data.source
                : nestedMsg && nestedMsg.source && typeof nestedMsg.source === 'object'
                    ? nestedMsg.source
                    : null;
            const sourceKind = typeof source?.kind === 'string' ? source.kind : '';
            if (sourceKind === 'runtime-context' || sourceKind === 'time-context') {
                continue;
            }
            const text = extractTextBlocks(data.content ?? nestedMsg?.content);
            if (text) {
                floor++;
                messages.push({ role: 'user', text, floor });
            }
        }
        else if (type === 'assistant/message') {
            const nestedMsg = data.message && typeof data.message === 'object'
                ? data.message
                : null;
            const text = extractTextBlocks(nestedMsg?.content ?? data.content);
            if (text) {
                floor++;
                messages.push({ role: 'assistant', text, floor });
            }
        }
    }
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
 */
function readSessionAgentPresetId(sessionsRoot, sessionId) {
    const filePath = findSessionLogFile(sessionsRoot, sessionId);
    if (!filePath)
        return null;
    const events = readSessionEvents(filePath);
    let explicit = null;
    let headerPreset = null;
    for (const ev of events) {
        const type = typeof ev.type === 'string' ? ev.type : '';
        const data = ev.data && typeof ev.data === 'object' ? ev.data : null;
        if (type === 'agent-preset/selected') {
            const picked = pickPresetIdFromRecord(data, SELECTED_PRESET_KEYS) ??
                pickPresetIdFromRecord(ev, HEADER_PRESET_KEYS);
            if (picked)
                explicit = picked;
        }
        else if (headerPreset === null &&
            (type === 'session/header' || type === 'header' || 'agentPreset' in ev || 'presetId' in ev)) {
            const headerObj = ev.header && typeof ev.header === 'object'
                ? ev.header
                : data ?? ev;
            const picked = pickPresetIdFromRecord(headerObj, HEADER_PRESET_KEYS) ??
                (headerObj !== ev ? pickPresetIdFromRecord(ev, HEADER_PRESET_KEYS) : null);
            if (picked)
                headerPreset = picked;
        }
    }
    return explicit ?? headerPreset;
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
        const next = text.replace(re, (...args) => {
            matched = true;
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
            if (fullMatch.trim().length > 0 && rep !== fullMatch) {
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
            return rep;
        });
        if (matched && next !== text) {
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
    const constantMatched = [];
    const keywordMatched = [];
    for (const book of books) {
        if (!book || !book.enabled)
            continue;
        const effectiveMode = overrideMode === 'inherit' ? book.triggerMode : overrideMode;
        for (const entry of book.entries) {
            if (!entry.enabled)
                continue;
            if (!entry.content.trim())
                continue;
            // Skip hidden [initvar] schema-only entries from raw prompt dump
            if (/^\[initvar\]/i.test(entry.name.trim()))
                continue;
            if (effectiveMode === 'full' || entry.constant) {
                constantMatched.push(entry);
            }
            else if (entry.keys.length > 0 && haystack.length > 0) {
                const primaryHit = entry.keys.some((kw) => kw && haystack.includes(kw.toLowerCase()));
                if (primaryHit) {
                    if (entry.selective && entry.secondaryKeys && entry.secondaryKeys.length > 0) {
                        if (entry.secondaryKeys.some((kw) => kw && haystack.includes(kw.toLowerCase()))) {
                            keywordMatched.push(entry);
                        }
                    }
                    else {
                        keywordMatched.push(entry);
                    }
                }
            }
        }
    }
    // Sort each group by order ascending (stable)
    constantMatched.sort((a, b) => a.order - b.order);
    keywordMatched.sort((a, b) => a.order - b.order);
    // Cap per-request entry count while STRICTLY protecting constant (blue-light) entries:
    // keyword hits on Turn 2+ must NEVER evict Turn 1's constant entries and break prefix continuity!
    let capped;
    if (maxEntries > 0) {
        const keptConstant = constantMatched.slice(0, maxEntries);
        const remainingSlots = Math.max(0, maxEntries - keptConstant.length);
        const keptKeyword = remainingSlots > 0 ? keywordMatched.slice(0, remainingSlots) : [];
        capped = [...keptConstant, ...keptKeyword].sort((a, b) => a.order - b.order);
    }
    else {
        capped = [...constantMatched, ...keywordMatched].sort((a, b) => a.order - b.order);
    }
    const beforeEntries = [];
    const afterEntries = [];
    const matchedNames = [];
    let usedChars = 0;
    for (const entry of capped) {
        if (usedChars + entry.content.length > maxChars && matchedNames.length > 0) {
            break;
        }
        usedChars += entry.content.length;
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
    let out = '';
    for (let i = 0; i < bytes.length; i++)
        out += String.fromCharCode(bytes[i]);
    return out;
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
    const obj = raw;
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
    // SillyTavern Chat Completion Preset shape: { prompts: [...], prompt_order?: [...] }
    const prompts = (Array.isArray(obj.prompts) ? obj.prompts : []);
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
    }
    else {
        for (const p of prompts) {
            addPrompt(p, p.enabled, p.identifier);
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
 * Request-time history rewriting & SillyTavern / SPreset wire-format emulation.
 *
 * Why this exists:
 *  - DSH derives every request from the session log and freezes loop-built `llm/stream`
 *    requests ("listeners read it, never rewrite it"). SillyTavern presets (especially
 *    SPreset-powered ones like 小猫之神 / Meowssiah 2.1.7) rely on:
 *      1) stripping hidden CoT (`<think_nya>`) and applying `promptOnly` regexes by chat depth,
 *      2) splitting pre-history vs post-history (`@slot:chatHistory`) and in-chat depth modules,
 *      3) wrapping worldbook/rules/history into a `context` + `soliumbra_reply` tool-call channel
 *         with a minimal system prompt (`EFFORT LEVEL: 0.`) and lowered native reasoning.
 *
 * Everything here is 100% pure and side-effect free so it can be thoroughly unit tested
 * without a running DSH host.
 */
/** DSH coding/harness context message sources that should never pollute RP history. */
const DROPPED_HISTORY_CONTEXT_KINDS = new Set([
    'agent-instructions',
    'skill-catalog',
    'runtime-context',
    'time-context',
]);
function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function toBlocks(content) {
    if (!Array.isArray(content))
        return null;
    const blocks = [];
    for (const item of content) {
        if (!isPlainRecord(item))
            return null;
        blocks.push(item);
    }
    return blocks;
}
function getSourceKind(message) {
    return isPlainRecord(message.source) && typeof message.source.kind === 'string'
        ? message.source.kind
        : '';
}
function isDroppedDshContextMessage(message) {
    if (message.role !== 'user')
        return false;
    return DROPPED_HISTORY_CONTEXT_KINDS.has(getSourceKind(message));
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
            if (role === 'assistant' && isPlainRecord(message.source) && 'replayState' in message.source) {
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
// ── SPreset ChatSquash + Clewd `<regex order=N>` Engine ──────────────────────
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
                const hasNamed = isPlainRecord(lastArg);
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
 * Emulate SillyTavern's `SPreset.ChatSquash` + `parse_clewd` (`<regex order=N>`),
 * used by presets such as Kemini Aether 3.72 and Clewd-style Claude/Gemini presets:
 *  1. Orders pre-history segments, chat history (with `user_prefix`/`char_prefix` and in-chat depth),
 *     and post-history segments.
 *  2. Squashes messages together, splitting into separate messages at `squashed_separator_string`
 *     (e.g. `<|no-trans|>`).
 *  3. Runs extracted `<regex order=N>` Clewd rules over each squashed chunk so `<additional_settings>`,
 *     `<深度2>`, `Human:` -> `User:`, `Assistant:` -> `Model:` all resolve cleanly.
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
// ── SPreset / Meowssiah Full Tool-Channel Wire Builder ───────────────────────
const SPRESET_MINIMAL_SYSTEM = 'SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: 0.';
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
const GEMINI_SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';
const NATIVE_DEEPSEEK_PROVIDER_RE = /^deepseek(?:[-_]|$)/i;
function detectPiAiReplayApi(provider, model, explicitApi, originalMessages) {
    if (!provider || !model || NATIVE_DEEPSEEK_PROVIDER_RE.test(provider))
        return undefined;
    if (explicitApi && explicitApi.trim())
        return explicitApi.trim();
    if (Array.isArray(originalMessages)) {
        for (let i = originalMessages.length - 1; i >= 0; i--) {
            const m = originalMessages[i];
            if (!m || m.role !== 'assistant' || !isPlainRecord(m.source))
                continue;
            const rs = isPlainRecord(m.source.replayState) ? m.source.replayState : null;
            const resp = rs && isPlainRecord(rs.response) ? rs.response : null;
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
// ── Pseudo Tool Output Formatter & Streaming Converter ───────────────────────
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
        if (isPlainRecord(value) && typeof value.text === 'string') {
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
        if (isPlainRecord(parsed)) {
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
 * - Tool-call blocks for `toolName` are folded cleanly into `text` blocks (supporting both
 *   simple `{ text }` and Meowssiah `{ think_nya, game_content, ... }` arguments).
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
    const scanText = input.recentMessages && input.recentMessages.length > 0
        ? buildWorldbookHaystack(input.recentMessages, scanOptions)
        : buildWorldbookHaystack([{ role: 'user', text: input.recentText }], {
            depth: 0,
            userOnly: false,
            assistantChars: 0,
        });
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
    const authorNoteText = input.binding.authorNote.trim()
        ? `# 当前场景作者注释\n${renderCardOrLore(input.binding.authorNote)}`
        : '';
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
    const pushPostBeforeAssistantPrefill = (content) => {
        if (!content)
            return;
        segments.push(content);
        let insertAt = postSegments.length;
        while (insertAt > 0 && postSegments[insertAt - 1].role === 'assistant') {
            insertAt--;
        }
        postSegments.splice(insertAt, 0, { role: 'system', content });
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
        if (authorNoteText)
            pushPostBeforeAssistantPrefill(authorNoteText);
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
            if (authorNoteText)
                pushPostBeforeAssistantPrefill(authorNoteText);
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
            if (authorNoteText)
                pushPostBeforeAssistantPrefill(authorNoteText);
            if (postHistoryText)
                pushPostBeforeAssistantPrefill(postHistoryText);
        }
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
 * Layer 2 — Library persistence (`<dshHome>/tavern-v3/library/*.json`)
 * and strictly read-only legacy v2 migration.
 */
const MASKED_API_KEY = '••••••••';
function makeId$1(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
function normKey(name) {
    return String(name || '').trim().toLowerCase();
}
/**
 * Worldbook scan depth: number of recent messages that may trigger entries.
 * `0` keeps the legacy "scan everything" behaviour; the default (2) is the safe one —
 * a long previous assistant reply must not re-trigger the whole lorebook.
 */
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
        id: raw.id || existing?.id || makeId$1('persona'),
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
        id: raw.id || existing?.id || makeId$1('rx'),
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
class LibraryStore {
    paths;
    listeners = new Set();
    constructor(paths) {
        this.paths = paths;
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
        const raw = readJsonSafe(this.file('cards.json'), []);
        return Array.isArray(raw) ? raw : [];
    }
    getCard(id) {
        if (!id)
            return null;
        return this.listCards().find((c) => c.id === id) ?? null;
    }
    saveCard(card) {
        const list = this.listCards();
        const embedded = card.embeddedWorldbookId ? this.getWorldbook(card.embeddedWorldbookId) : null;
        const normalized = recomputeCardSummary({ ...card, id: card.id || makeId$1('card'), updatedAt: Date.now() }, embedded?.entries.length);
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
            id: input.id || makeId$1('card'),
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
        const merged = {
            ...existing,
            ...patch,
            id: existing.id,
            updatedAt: Date.now(),
        };
        return this.saveCard(merged);
    }
    deleteCard(id) {
        const list = this.listCards();
        const next = list.filter((c) => c.id !== id);
        if (next.length === list.length)
            return false;
        writeJsonAtomic(this.file('cards.json'), next);
        const cfg = this.getConfig();
        if (cfg.defaultCardId === id) {
            this.updateConfig({ defaultCardId: null });
        }
        this.notifyChange();
        return true;
    }
    // ── Worldbooks ─────────────────────────────────────────────────────────────
    listWorldbooks() {
        const raw = readJsonSafe(this.file('worldbooks.json'), []);
        return Array.isArray(raw) ? raw : [];
    }
    getWorldbook(id) {
        if (!id)
            return null;
        return this.listWorldbooks().find((w) => w.id === id) ?? null;
    }
    saveWorldbook(book) {
        const list = this.listWorldbooks();
        const normalized = {
            ...book,
            id: book.id || makeId$1('wb'),
            name: String(book.name || '未命名世界书').trim() || '未命名世界书',
            enabled: book.enabled !== false,
            triggerMode: book.triggerMode === 'full' ? 'full' : 'keyword',
            source: book.source === 'embedded' ? 'embedded' : 'global',
            entries: Array.isArray(book.entries) ? book.entries : [],
            updatedAt: Date.now(),
        };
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
            id: input.id || makeId$1('wb'),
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
        const raw = readJsonSafe(this.file('presets.json'), []);
        return Array.isArray(raw) ? raw : [];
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
        const normalized = {
            ...preset,
            id: preset.id || makeId$1('wp'),
            name: String(preset.name || '未命名写作预设').trim() || '未命名写作预设',
            modules: Array.isArray(preset.modules) ? preset.modules : [],
            ...(regexScripts && regexScripts.length > 0 ? { regexScripts } : { regexScripts: undefined }),
            updatedAt: Date.now(),
        };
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
            id: input.id || makeId$1('wp'),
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
        const cfg = this.getConfig();
        if (cfg.defaultWritingPresetId === id) {
            this.updateConfig({ defaultWritingPresetId: null });
        }
        this.notifyChange();
        return true;
    }
    // ── Player Personas ────────────────────────────────────────────────────────
    listPersonas() {
        const raw = readJsonSafe(this.file('personas.json'), []);
        return Array.isArray(raw) ? raw : [];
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
        const cfg = this.getConfig();
        if (cfg.defaultPersonaId === id) {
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
        const raw = readJsonSafe(target, []);
        return Array.isArray(raw) ? raw : [];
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
        const raw = readJsonSafe(this.file('config.json'), null);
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
        const nextLegacyImportedAt = typeof patch.legacyImportedAt === 'number' &&
            Number.isFinite(patch.legacyImportedAt) &&
            patch.legacyImportedAt > 0
            ? patch.legacyImportedAt
            : current.legacyImportedAt;
        const next = normalizeConfig({
            ...current,
            ...patch,
            summaryLlm: mergedSummary,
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
    /**
     * Read-only non-destructive import from legacy v2 `<dshHome>/.agent-presets/*`
     * and optional `global-regex.json`. Deduplicates by name so re-running never
     * creates duplicates. NEVER modifies or deletes any legacy file.
     */
    importLegacyV2(paths = this.paths) {
        const notes = [];
        let cardsImported = 0;
        let worldbooksImported = 0;
        let presetsImported = 0;
        let personasImported = 0;
        let regexImported = 0;
        const existingCardNames = new Set(this.listCards().map((c) => normKey(c.name)));
        const existingWbNames = new Set(this.listWorldbooks().map((w) => normKey(w.name)));
        const existingPresetNames = new Set(this.listPresets().map((p) => normKey(p.name)));
        const existingPersonaNames = new Set(this.listPersonas().map((p) => normKey(p.name)));
        const existingRegexKeys = new Set(this.listRegexRules().map((r) => `${normKey(r.name)}::${r.findRegex}`));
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
                            const key = normKey(parsed.card.name);
                            if (!key || existingCardNames.has(key))
                                continue;
                            if (parsed.embeddedWorldbook) {
                                const wbKey = normKey(parsed.embeddedWorldbook.name);
                                if (!existingWbNames.has(wbKey)) {
                                    this.saveWorldbook(parsed.embeddedWorldbook);
                                    existingWbNames.add(wbKey);
                                    worldbooksImported++;
                                }
                            }
                            this.saveCard(parsed.card);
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
                        const key = normKey(book.name);
                        if (!key || existingWbNames.has(key))
                            continue;
                        this.saveWorldbook(book);
                        existingWbNames.add(key);
                        worldbooksImported++;
                    }
                }
                // 3. Legacy presets.json (writing module packs inside each preset dir)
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
                        const key = normKey(converted.name);
                        if (!key || existingPresetNames.has(key))
                            continue;
                        this.savePreset(converted);
                        existingPresetNames.add(key);
                        presetsImported++;
                    }
                }
            }
            // 4. Legacy tavern-state.json (personas, nsfwPrompt, bannedWords, extraPrompt, summaryLlm, displayRules)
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
                            if (!pName || existingPersonaNames.has(normKey(pName)))
                                continue;
                            this.createPersona({
                                name: pName,
                                title: rec.title,
                                description: rec.description || '',
                                position: rec.position || 'after',
                                depth: rec.depth ?? 2,
                                role: rec.role || 'system',
                            });
                            existingPersonaNames.add(normKey(pName));
                            personasImported++;
                        }
                    }
                    const cfg = this.getConfig();
                    const cfgPatch = {};
                    if (typeof legacyState.nsfwPrompt === 'string' && legacyState.nsfwPrompt.trim() && !cfg.nsfwPrompt.trim()) {
                        cfgPatch.nsfwPrompt = legacyState.nsfwPrompt;
                        notes.push('已迁移旧版 nsfwPrompt 内容（安全起见默认保持开关关闭，请在设置中确认开启）。');
                    }
                    if (typeof legacyState.extraPrompt === 'string' && legacyState.extraPrompt.trim() && !cfg.extraPrompt.trim()) {
                        cfgPatch.extraPrompt = legacyState.extraPrompt;
                    }
                    if (Array.isArray(legacyState.bannedWords) && legacyState.bannedWords.length > 0) {
                        const mergedBanned = Array.from(new Set([
                            ...cfg.bannedWords,
                            ...legacyState.bannedWords.map((w) => String(w ?? '').trim()).filter(Boolean),
                        ]));
                        cfgPatch.bannedWords = mergedBanned;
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
                    // Legacy displayRules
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
                            const key = `${normKey(name)}::${findRegex}`;
                            if (existingRegexKeys.has(key))
                                continue;
                            this.createRegexRule({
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
                        this.updateConfig(cfgPatch);
                    }
                }
            }
        }
        // 5. Legacy global-regex.json (check read-only candidate locations)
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
                const key = `${normKey(name)}::${findRegex}`;
                if (existingRegexKeys.has(key))
                    continue;
                this.createRegexRule({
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
        // Always persist legacyImportedAt so the migration banner stays dismissed even when tavern-state.json is absent
        this.updateConfig({ legacyImportedAt: Date.now() });
        return {
            cardsImported,
            worldbooksImported,
            presetsImported,
            personasImported,
            regexImported,
            notes,
        };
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
    'ptc',
    'minimal',
    'cordis',
    'default',
    'preset-standard',
    'preset-ptc',
    'preset-minimal',
    'preset-cordis',
]);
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
 * fall back to the read-only session log to detect the session's active DSH Agent Preset ID.
 */
function detectSessionAgentPreset(ctx, paths, sessionId) {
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
    // 3. Read-only DSH session log fallback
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
                if (sk === 'runtime-context' || sk === 'time-context')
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
/**
 * List DSH sessions from `ctx.sessionPersistence?.list?.()` (plus live `ctx.sessions`),
 * normalized across DSH versions and enriched with Tavern binding status and card name.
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
    return normalized.map((entry) => {
        const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, entry.id, entry.parentSessionId);
        const presetId = entry.agentPresetId ?? detectSessionAgentPreset(ctx, paths, entry.id);
        const cardName = binding.enabled && binding.cardId ? (cardsById.get(binding.cardId) ?? null) : null;
        return {
            id: entry.id,
            title: entry.title,
            cwd: entry.cwd,
            updatedAt: entry.updatedAt,
            agentPresetId: presetId,
            tavernEnabled: binding.enabled,
            cardName,
        };
    });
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
function resolveChatCompletionsUrl(rawBaseUrl) {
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
function buildSummaryMessages(transcript, existingMemories) {
    const existingBlock = existingMemories.length > 0
        ? `\n已有前情记忆（避免重复记录相同信息）：\n${existingMemories.slice(-6).map((m, i) => `${i + 1}. ${m}`).join('\n')}\n`
        : '';
    return [
        {
            role: 'system',
            content: [
                '你是角色扮演（RP）剧情记忆整理助手。',
                '请将提供的对话片段提炼为一段紧凑、客观、可直接用于后续剧情延续的中文前情提要（150~400字）。',
                '要求：',
                '1. 保留关键人物、地点、事件转折、人物关系/好感变化、重要约定与未解伏笔。',
                '2. 忽略状态栏代码、HTML 标签、变量指令、工具输出与寒暄废话。',
                '3. 只输出提要正文，不要添加标题、客套话或免责声明。',
            ].join('\n'),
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
    const endpoint = resolveChatCompletionsUrl(baseUrl);
    const messages = buildSummaryMessages(transcript, memory.items.map((item) => item.content));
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
 * Layer 3 — Resilient Cordis Prompt Sections & Turn-End Auto-Summary Lifecycle Hook.
 *
 * Registers inside `safeRegister` wrappers so an inactive context or missing optional
 * service NEVER blocks `/api/tavern` route registration:
 *  - `registerPromptHooks`:
 *      - `tavern:core`  (order: -900000) — full card/persona/worldbook/preset/memory/variables prompt
 *      - `tavern:nsfw`  (order: -1)      — user-owned NSFW slot (strictly OFF unless enabled & non-empty)
 *  - `registerSessionLifecycleHooks`:
 *      - `session/created`               — automatic inheritance of binding/memory/variables on forked sessions
 *      - `agent/inbox/claimed`           — captures current turn's pending user text before `systemPrompt.assemble`
 *      - `agent/pre-step`                — sets `startsRequestSeries: true` ONLY when binding/config changed or stale
 *                                          system nodes accumulated (NEVER mutates `decision.messages`!)
 *      - `session/event` (`turn/end`)    — non-blocking background `autoSummary` trigger & pending-input cleanup
 *
 * NOTE: Never mutates `agent/pre-step` `decision.messages` (which in DSH 0.2.2-rc.5 is the pending
 * inbox batch persisted into the session log).
 */
const AUTO_SUMMARY_RETRY_COOLDOWN_MS = 60_000;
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
    // Real DSH 0.2.2-rc.5 live Session exposes derived model history via `deriveMessages()`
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
                        if (sourceKind === 'runtime-context' || sourceKind === 'time-context')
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
            if (sourceKind === 'runtime-context' || sourceKind === 'time-context')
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
        return { total: 0, nonEmpty: 0, latestTime: 0 };
    const recordInfo = (ev) => {
        if (!isPlainObject$1(ev) || ev.type !== 'system/message')
            return null;
        const data = isPlainObject$1(ev.data) ? ev.data : null;
        const msg = data && isPlainObject$1(data.message) ? data.message : null;
        const text = extractTextBlocks(msg?.content);
        const time = typeof ev.time === 'number' && Number.isFinite(ev.time) ? ev.time : 0;
        return { nonEmpty: text.length > 0, time };
    };
    const surface = isPlainObject$1(sessionObj.surface) ? sessionObj.surface : null;
    const surfaceNodes = surface && Array.isArray(surface.nodes) ? surface.nodes : null;
    if (surfaceNodes && typeof sessionObj.eventAt === 'function') {
        let total = 0;
        let nonEmpty = 0;
        let latestTime = 0;
        for (const seq of surfaceNodes) {
            try {
                const info = recordInfo(sessionObj.eventAt(seq));
                if (!info)
                    continue;
                total++;
                if (info.nonEmpty)
                    nonEmpty++;
                if (info.time > latestTime)
                    latestTime = info.time;
            }
            catch {
                // ignore lookup failure
            }
        }
        return { total, nonEmpty, latestTime };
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
    let latestTime = 0;
    for (const info of surviving.values()) {
        if (info.nonEmpty)
            nonEmpty++;
        if (info.time > latestTime)
            latestTime = info.time;
    }
    return { total: surviving.size, nonEmpty, latestTime };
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
/** Sections the Tavern plugin owns outright. */
const TAVERN_SECTION_PREFIX = 'tavern:';
/** Providers handled by DSH's native DeepSeek Messages adapter (the only built-in adapter supporting `stop`). */
const NATIVE_STOP_SUPPORTED_PROVIDER_RE$1 = /^deepseek(?:-official|-account|-api-key)?$/i;
/**
 * Prompt isolation for Tavern sessions.
 *
 * DSH injects a coding-agent identity plus `tool:*` guidance into every request. In a
 * role-play session that framing is what makes the model answer as a "coding agent"
 * (and refuse fiction). We cannot delete a section that was already committed, but an
 * EMPTY section text withdraws its instructions — that is the documented contract of the
 * `system-prompt/assemble` waterfall, so we keep the names and blank the text.
 */
function filterTavernAssembly(ctx, paths, libraryStore, sessionStore, assembly, context, loggedOnce) {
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
    const sections = record.sections.map((section) => {
        if (!isPlainObject$1(section))
            return section;
        const name = typeof section.name === 'string' ? section.name : '';
        if (!name)
            return section;
        // Keep ONLY Tavern's own sections; blank everything else including `harness:identity`,
        // `deployment:persona-prefix` ("You are a coding agent..."), `tool:*`, and `web-surface`.
        if (name.startsWith(TAVERN_SECTION_PREFIX))
            return section;
        if (typeof section.text === 'string' && section.text.length === 0)
            return section;
        changed = true;
        // Keep order/name so the incumbent-update machinery still retires the old text.
        return { ...section, text: '' };
    });
    // Also strip optional runtime-context snapshots (`working-directory`, `sandbox-policy`,
    // `web-surface`, `plugin-clis`, etc.) so default-mode sessions stay clean even if the user
    // did not select the `tavern` DSH Agent Preset.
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
 * to the request. DSH exposes no `top_p` / `top_k` override, so those stay cosmetic.
 * Provider / model / reasoning effort are preserved exactly as the loop decided.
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
    // CRITICAL: DSH's `llm-pi-ai` adapter (used for Gemini/OpenAI/Anthropic/custom proxies)
    // throws `LlmError('llm-pi-ai does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')`
    // whenever `stop` is defined. Only forward `stop` to native DeepSeek routes that support it.
    const provider = typeof config.provider === 'string' ? config.provider : '';
    if (Array.isArray(sampling.stop) &&
        sampling.stop.length > 0 &&
        NATIVE_STOP_SUPPORTED_PROVIDER_RE$1.test(provider)) {
        next.stop = sampling.stop.slice(0, 4);
    }
    return next;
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
                    // Role-aware window: honor user's configured `worldbookScanDepth` (0 = all) instead of
                    // silently truncating to 8 messages.
                    const scanSlice = config.worldbookScanDepth > 0
                        ? messages.slice(-Math.max(config.worldbookScanDepth, 12))
                        : messages;
                    const recentMessages = scanSlice.map((m) => ({ role: m.role, text: m.text }));
                    const variables = syncVariablesFromMessages(sessionStore, sessionId, resources.card?.initvarData ?? null, messages);
                    const memory = sessionStore.getMemory(sessionId);
                    const isZeroToolPreset = isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId));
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
/**
 * Register request-pipeline hooks on the HOST context (must be the same context that
 * registers `agent/pre-step`, i.e. the plugin root — NOT the `systemPrompt` sub-scope):
 *  - `system-prompt/assemble` — blank the DSH coding/agent sections in Tavern sessions
 *  - `agent/request`          — apply the imported preset's temperature / stop / max_tokens
 */
function registerRequestPipelineHooks(ctx, deps) {
    const { paths, libraryStore, sessionStore } = deps;
    const disposers = [];
    const loggedIsolation = new Set();
    const eventCtx = ctx;
    if (!eventCtx || typeof eventCtx.on !== 'function')
        return () => { };
    disposers.push(safeRegister(paths, 'event:system-prompt/assemble', () => eventCtx.on('system-prompt/assemble', async (assembly, context, next) => {
        const delegate = typeof next === 'function' ? next : async () => assembly;
        const result = await delegate();
        try {
            return filterTavernAssembly(ctx, paths, libraryStore, sessionStore, result, context, loggedIsolation);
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
/**
 * Register session & agent lifecycle hooks directly on the host context:
 *  - `session/created`: inherits binding/memory/variables on newly forked sessions
 *  - `agent/inbox/claimed`: captures current turn's pending user message for immediate keyword triggering
 *  - `agent/pre-step`: signals `startsRequestSeries: true` on binding/config updates (never mutates messages)
 *  - `session/event` (`turn/end`): cleans up pending turn text & runs non-blocking background `autoSummary`
 */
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
                if (sourceKind === 'runtime-context' ||
                    sourceKind === 'time-context' ||
                    sourceKind === 'skill-catalog') {
                    return;
                }
                const text = extractTextBlocks(msg.content);
                if (text) {
                    runtime.pendingClaimedBySession.set(sessionId, { text, at: Date.now() });
                }
            }
            catch {
                // Non-fatal
            }
        })));
        // C. Request a fresh request series (replacing node-0 system prompt) ONLY when Tavern binding/config changed
        //    or duplicate in-history system nodes exist. Strictly NEVER mutates `decision.messages`!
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
                            if (sk === 'runtime-context' ||
                                sk === 'time-context' ||
                                sk === 'skill-catalog') {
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
                            (binding.enabled && sysInfo.nonEmpty >= 2))) {
                        needsRebaseline = true;
                    }
                    runtime.lastAppliedPromptStamp.set(sessionId, stamp);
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
        // D. Prompt isolation: drop workspace AGENTS.md and the skill catalog from the
        //    admitted batch in Tavern sessions. Registered with `prepend` so this listener is
        //    the OUTERMOST one and therefore sees (and can strip) what inner listeners inserted.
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
                    // Single-arg mock compatibility: listener(event)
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
                if (!isSummarizableTurnEndReason(rawReason))
                    return;
                if (inFlightSummaries.has(sessionId))
                    return;
                const lastFailureAt = failureCooldowns.get(sessionId);
                if (lastFailureAt !== undefined &&
                    Date.now() - lastFailureAt < AUTO_SUMMARY_RETRY_COOLDOWN_MS) {
                    return;
                }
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
                        // 1. Best-effort drain of DSH write-behind persistence so disk log has the closing turn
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
                        // 2. Read messages consistently from disk first (matches summary-service.ts even
                        //    after DSH compaction); fall back to live messages only if disk log is absent/empty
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

/**
 * Layer 3 — Shared HTTP envelope, body parsing, validation & route dependencies.
 */
const MAX_BODY_DEFAULT = 2 * 1024 * 1024; // 2 MB
const MAX_BODY_CARD_IMPORT = 16 * 1024 * 1024; // 16 MB
const MAX_AVATAR_BYTES = 512 * 1024; // 512 KB cap for inline data URL avatar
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
function readJsonBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        let done = false;
        const fail = (err) => {
            if (done)
                return;
            done = true;
            reject(err);
        };
        req.on('data', (chunk) => {
            if (done)
                return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
                fail(new HttpError(413, `请求体超出大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)} MB）`));
                return;
            }
            chunks.push(buf);
        });
        req.on('error', (err) => fail(new HttpError(400, `读取请求失败：${err.message}`)));
        req.on('end', () => {
            if (done)
                return;
            done = true;
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) {
                resolve({});
                return;
            }
            try {
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== 'object') {
                    reject(new HttpError(400, '请求体必须是 JSON 对象'));
                    return;
                }
                resolve(parsed);
            }
            catch {
                reject(new HttpError(400, '无效的 JSON 请求体'));
            }
        });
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
            return JSON.parse(body.jsonText);
        }
        catch {
            throw new HttpError(400, '导入的 JSON 文本解析失败');
        }
    }
    if (body.data !== undefined) {
        return body.data;
    }
    throw new HttpError(400, '缺少导入内容（jsonText 或 data）');
}

/**
 * Layer 3 — Library CRUD & Import/Export HTTP routes (`/api/tavern/{cards,worldbooks,presets,personas,regex}/*`).
 */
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
    if (segments.length === 1 && method === 'GET') {
        sendOk(res, opts.list());
        return true;
    }
    if (segments.length === 1 && method === 'POST') {
        const body = await readJsonBody(req, MAX_BODY_DEFAULT);
        opts.validateCreate?.(body);
        sendOk(res, opts.create(body), 201);
        return true;
    }
    if (segments.length === 2) {
        const id = validateIdParam(segments[1]);
        if (method === 'PUT') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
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
            list: () => libraryStore.listCards(),
            create: (b) => libraryStore.createCard(b),
            update: (id, b) => libraryStore.updateCard(id, b),
            remove: (id) => libraryStore.deleteCard(id),
        });
    }
    if (resource === 'worldbooks') {
        if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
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
        return handleEntityCrud(method, segments, req, res, {
            label: '世界书',
            list: () => libraryStore.listWorldbooks(),
            create: (b) => libraryStore.createWorldbook(b),
            update: (id, b) => libraryStore.updateWorldbook(id, b),
            remove: (id) => libraryStore.deleteWorldbook(id),
        });
    }
    if (resource === 'presets') {
        if (segments.length === 2 && segments[1] === 'import' && method === 'POST') {
            const body = await readJsonBody(req, MAX_BODY_DEFAULT);
            const parsed = parseImportJson(body);
            const fallbackName = String(body.name || body.fileName || '导入写作预设').replace(/\.json$/i, '');
            const converted = convertStPreset(parsed, fallbackName);
            sendOk(res, libraryStore.savePreset(converted), 201);
            return true;
        }
        return handleEntityCrud(method, segments, req, res, {
            label: '写作预设',
            list: () => libraryStore.listPresets(),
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

/**
 * Layer 3 — Session HTTP routes (`/api/tavern/sessions/*`).
 */
function buildSessionDetail(deps, sessionId) {
    const { ctx, paths, libraryStore, sessionStore } = deps;
    const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sessionId);
    const resources = resolveSessionResources(binding, libraryStore);
    const config = libraryStore.getConfig();
    const messages = readSessionTextMessages(paths.sessionsRoot, sessionId);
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
    const variables = sessionStore.getVariables(sessionId, resources.card?.initvarData ?? null, messages);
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
        isZeroToolPreset: isTavernAgentPresetId(detectSessionAgentPreset(ctx, paths, sessionId)),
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
    // PUT /api/tavern/sessions/:sid/binding
    if (sub === 'binding' && segments.length === 3 && method === 'PUT') {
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

var pkg = {
  "version": "3.3.5"}
;

/**
 * Layer 3 — Bootstrap, providers, config, backup, migration, preset sync & preview routes.
 */
async function handleSystemRoute(deps, method, segments, req, res) {
    const { ctx, paths, libraryStore, sessionStore } = deps;
    if (segments.length === 1 && segments[0] === 'bootstrap' && method === 'GET') {
        const payload = {
            version: pkg.version,
            cards: libraryStore.listCards(),
            worldbooks: libraryStore.listWorldbooks(),
            presets: libraryStore.listPresets(),
            personas: libraryStore.listPersonas(),
            regexRules: libraryStore.listRegexRules(),
            config: libraryStore.getClientConfig(),
            dshPresetDeclared: isTavernPresetDeclared(),
            legacyDshPresetCount: countLegacyResidualPresetBlocks(paths),
            legacySkillNames: findLegacyTavernSkills(paths),
            legacyDetected: libraryStore.detectLegacyData(paths),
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
        if (method === 'PUT') {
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
/**
 * Create the standalone Node HTTP request handler for `/api/tavern/*`.
 * Exported separately so unit/integration tests can invoke it directly.
 */
function createTavernRequestHandler(deps) {
    const { paths } = deps;
    return async (req, res) => {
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
            else if (head === 'cards' ||
                head === 'worldbooks' ||
                head === 'presets' ||
                head === 'personas' ||
                head === 'regex') {
                handled = await handleLibraryRoute(deps, method, segments, url, req, res);
            }
            else {
                handled = await handleSystemRoute(deps, method, segments, req, res);
            }
            if (handled)
                return;
            sendErr(res, 404, `未找到路由：${method} ${rawPath}`);
        }
        catch (err) {
            if (err instanceof HttpError) {
                sendErr(res, err.status, err.message);
                return;
            }
            const message = err instanceof Error ? err.message : String(err);
            appendPluginLog(paths, 'ERROR', `HTTP route error (${method} ${rawPath})`, err);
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
    const stripCleanups = new Set();
    const cardPages = new Map();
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
        try {
            return fn(scope, event);
        }
        catch (err) {
            log('ERROR', `dshGo action failed: ${event?.action ?? event?.id ?? '?'}`, err);
            return { toast: le(event, '操作失败，请查看插件日志', 'Action failed; see plugin log') };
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
            if (!sid) {
                return buildSessionView({ hasSession: false, enabled: false, cardName: null, presetName: null, personaName: null, worldbookCount: 0, varCount: 0, memoryCount: 0, greetingCount: 0, greetingIndex: 0, regexCount: 0 }, caps);
            }
            const { binding, resources } = readSession(sid);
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
            }, caps);
        },
        actions: {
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
function createCallConfigurator(suppressReasoning) {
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
/**
 * Mount the experimental interceptors. Safe to call on any host: without an `llm` service
 * (or without `inject`) it quietly registers nothing.
 */
function registerLlmInterceptors(ctx, deps) {
    const { paths} = deps;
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
                        const passthrough = takeNext();
                        if (passthrough)
                            yield* passthrough;
                        return;
                    }
                    let dispatched = null;
                    try {
                        const signal = isPlainObject(options) ? options.signal : undefined;
                        const needsConfigure = plan.suppressReasoning || typeof plan.controls.maxTokens === 'number';
                        const configure = needsConfigure ? createCallConfigurator(plan.suppressReasoning) : undefined;
                        const call = configure
                            ? await subCtx.llm.prepareCall(plan.controls, signal, configure)
                            : await subCtx.llm.prepareCall(plan.controls, signal);
                        if (typeof call.stream === 'function') {
                            // Strip control scalars from the original options BEFORE spreading `call.config`
                            // so a lowered/omitted `reasoningEffort` or `stop` never conflicts with `callConfigEquals`.
                            const { reasoningEffort: _re, temperature: _temp, maxTokens: _max, stop: _stop, ...baseOptions } = options;
                            const request = {
                                ...baseOptions,
                                ...(call.config ?? {}),
                                ...plan.overrides,
                            };
                            ownRequests.add(request);
                            const rawStream = call.stream(request);
                            dispatched =
                                rawStream && typeof rawStream.then === 'function'
                                    ? (await rawStream)
                                    : rawStream;
                        }
                    }
                    catch (err) {
                        if (isAbortError(err))
                            throw err;
                        appendPluginLog(paths, 'WARN', 'llm/stream rewrite dispatch failed; using logged request', err);
                    }
                    if (!dispatched) {
                        const passthrough = takeNext();
                        if (passthrough)
                            yield* passthrough;
                        return;
                    }
                    if (plan.pseudoToolName) {
                        yield* convertPseudoToolStream(dispatched, plan.pseudoToolName);
                    }
                    else {
                        yield* dispatched;
                    }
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
    const hasRpAssets = Boolean(resources.card ||
        resources.writingPreset ||
        resources.worldbooks.length > 0 ||
        binding.authorNote.trim() ||
        (config.nsfwEnabled && config.nsfwPrompt.trim()));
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
    };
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
    const deps = { ctx, paths, libraryStore, sessionStore };
    const requestHandler = createTavernRequestHandler(deps);
    const disposers = [];
    // 1. Prompt sections inside resilient shell (never blocks route registration)
    const mountPromptHooks = (targetCtx) => {
        try {
            const disposeHooks = registerPromptHooks(targetCtx, { paths, libraryStore, sessionStore });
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
        const disposeLlm = registerLlmInterceptors(ctx, { paths, libraryStore, sessionStore });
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
        const disposeLifecycle = registerSessionLifecycleHooks(ctx, { paths, libraryStore, sessionStore });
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
    return { paths, libraryStore, sessionStore, requestHandler, dispose };
}
/** Standard Cordis Host plugin entrypoint. */
function apply(ctx, config = {}) {
    createTavernHost(ctx, config);
}

export { PANEL_BUDGET, apply, buildCardsView, buildGreetingsView, buildSessionView, buildStripText, buildVarsView, clampText, createTavernHost, fitViewBudget, flattenVariables, inject, measureView, name, paginate, registerDshGo };
