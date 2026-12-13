/**
 * Layer 2 — Defaults & normalizers for Tavern library assets and global config.
 */

import type {
  CharacterCard,
  ComfyUiConfig,
  PlayerPersona,
  RegexRule,
  SummaryLlmConfig,
  TavernConfig,
} from '../core/index'
import {
  DEFAULT_COMFYUI_CONFIG,
  clampEditResolution,
  clampImageDimension,
  clampStandardSteps,
  clampVideoDimension,
  clampVideoFps,
  clampVideoFrames,
  clampVideoSteps,
  deepClone,
} from '../core/index'

export const MASKED_API_KEY = '••••••••'

export const DEFAULT_SUMMARY_LLM: SummaryLlmConfig = {
  mode: 'dsh',
  providerId: '',
  baseUrl: '',
  apiKey: '',
  model: '',
  autoSummary: false,
  autoSummaryInterval: 20,
  customPrompt: '',
}

export const DEFAULT_TAVERN_CONFIG: TavernConfig = {
  defaultCardId: null,
  defaultWritingPresetId: null,
  defaultPersonaId: null,
  defaultWorldbookMode: 'keyword',
  extraPrompt: '',
  antiClicheEnabled: true,
  bannedWords: [],
  restrictCodingTools: true,
  allowWebSearchHint: false,
  injectVariablesToPrompt: true,
  nsfwEnabled: false,
  nsfwPrompt: '',
  enableCardHtmlSandbox: true,
  enableStatusFallback: true,
  enableDisplayRegex: true,
  greetingRotation: 0,
  worldbookScanDepth: 2,
  worldbookScanUserOnly: true,
  worldbookScanAssistantChars: 400,
  worldbookMaxEntries: 12,
  presetSamplingEnabled: true,
  tavernPromptIsolation: true,
  experimentalRequestRewrite: true,
  requestRewriteStripCot: true,
  requestRewritePromptOnly: true,
  requestRewriteSplitHistory: true,
  requestRewriteSuppressReasoning: true,
  spresetAutoCompat: true,
  requestRewriteAllowPrefill: false,
  pseudoReplyTool: '',
  summaryLlm: { ...DEFAULT_SUMMARY_LLM },
  comfyui: { ...DEFAULT_COMFYUI_CONFIG },
}

export function makeLibraryId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export function normKey(name: string): string {
  return String(name || '').trim().toLowerCase()
}

function normalizeScanDepth(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 2
  return Math.min(Math.round(n), 40)
}

function normalizeAssistantChars(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 400
  return Math.min(Math.round(n), 8000)
}

function normalizeMaxEntries(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 12
  return Math.min(Math.round(n), 200)
}

function normalizeComfyBaseUrl(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : ''
  if (!s) return DEFAULT_COMFYUI_CONFIG.baseUrl
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return DEFAULT_COMFYUI_CONFIG.baseUrl
    return u.toString().replace(/\/+$/, '')
  } catch {
    return DEFAULT_COMFYUI_CONFIG.baseUrl
  }
}

export function normalizeComfyUiConfig(raw: Partial<ComfyUiConfig> | null | undefined): ComfyUiConfig {
  const src = raw && typeof raw === 'object' ? raw : {}
  const timeoutNum = Number(src.timeoutSec)
  const workflowMode =
    src.workflowMode === 'custom'
      ? 'custom'
      : src.workflowMode === 'qwen-image-2.1-standard'
        ? 'qwen-image-2.1-standard'
        : 'qwen-image-2.1-turbo'
  return {
    enabled: src.enabled === true,
    baseUrl: normalizeComfyBaseUrl(src.baseUrl),
    workflowMode,
    customWorkflowJson:
      typeof src.customWorkflowJson === 'string' ? src.customWorkflowJson.slice(0, 200_000) : '',
    unetName:
      typeof src.unetName === 'string' && src.unetName.trim()
        ? src.unetName.trim().slice(0, 260)
        : DEFAULT_COMFYUI_CONFIG.unetName,
    standardUnetName:
      typeof src.standardUnetName === 'string' && src.standardUnetName.trim()
        ? src.standardUnetName.trim().slice(0, 260)
        : DEFAULT_COMFYUI_CONFIG.standardUnetName,
    standardSteps: clampStandardSteps(src.standardSteps, DEFAULT_COMFYUI_CONFIG.standardSteps),
    editResolution: clampEditResolution(src.editResolution, DEFAULT_COMFYUI_CONFIG.editResolution),
    clipName:
      typeof src.clipName === 'string' && src.clipName.trim()
        ? src.clipName.trim().slice(0, 260)
        : DEFAULT_COMFYUI_CONFIG.clipName,
    vaeName:
      typeof src.vaeName === 'string' && src.vaeName.trim()
        ? src.vaeName.trim().slice(0, 260)
        : DEFAULT_COMFYUI_CONFIG.vaeName,
    width: clampImageDimension(src.width, DEFAULT_COMFYUI_CONFIG.width),
    height: clampImageDimension(src.height, DEFAULT_COMFYUI_CONFIG.height),
    stylePrefix:
      typeof src.stylePrefix === 'string'
        ? src.stylePrefix.slice(0, 1200)
        : DEFAULT_COMFYUI_CONFIG.stylePrefix,
    negativePrompt:
      typeof src.negativePrompt === 'string'
        ? src.negativePrompt.slice(0, 1200)
        : DEFAULT_COMFYUI_CONFIG.negativePrompt,
    includeCardAppearance: src.includeCardAppearance !== false,
    useLlmPromptRefine: src.useLlmPromptRefine === true,
    showMessageButton: src.showMessageButton !== false,
    timeoutSec:
      Number.isFinite(timeoutNum) && timeoutNum >= 15
        ? Math.min(Math.round(timeoutNum), 600)
        : DEFAULT_COMFYUI_CONFIG.timeoutSec,
    videoUnetName:
      typeof src.videoUnetName === 'string' && src.videoUnetName.trim()
        ? src.videoUnetName.trim().slice(0, 260)
        : DEFAULT_COMFYUI_CONFIG.videoUnetName,
    videoClipName:
      typeof src.videoClipName === 'string' && src.videoClipName.trim()
        ? src.videoClipName.trim().slice(0, 260)
        : DEFAULT_COMFYUI_CONFIG.videoClipName,
    videoVaeName:
      typeof src.videoVaeName === 'string' && src.videoVaeName.trim()
        ? src.videoVaeName.trim().slice(0, 260)
        : DEFAULT_COMFYUI_CONFIG.videoVaeName,
    videoWeightDtype: src.videoWeightDtype === 'default' ? 'default' : 'fp8_e4m3fn',
    videoWidth: clampVideoDimension(src.videoWidth, DEFAULT_COMFYUI_CONFIG.videoWidth),
    videoHeight: clampVideoDimension(src.videoHeight, DEFAULT_COMFYUI_CONFIG.videoHeight),
    videoFrames: clampVideoFrames(src.videoFrames, DEFAULT_COMFYUI_CONFIG.videoFrames),
    videoSteps: clampVideoSteps(src.videoSteps, DEFAULT_COMFYUI_CONFIG.videoSteps),
    videoFps: clampVideoFps(src.videoFps, DEFAULT_COMFYUI_CONFIG.videoFps),
  }
}

export function normalizeConfig(raw: Partial<TavernConfig> | null | undefined): TavernConfig {
  const src = raw && typeof raw === 'object' ? raw : {}
  const rawSummary =
    src.summaryLlm && typeof src.summaryLlm === 'object' ? src.summaryLlm : ({} as Partial<SummaryLlmConfig>)

  const intervalNum = Number(rawSummary.autoSummaryInterval)
  const summaryLlm: SummaryLlmConfig = {
    mode: rawSummary.mode === 'custom' ? 'custom' : 'dsh',
    providerId: typeof rawSummary.providerId === 'string' ? rawSummary.providerId : '',
    baseUrl: typeof rawSummary.baseUrl === 'string' ? rawSummary.baseUrl : '',
    apiKey: typeof rawSummary.apiKey === 'string' ? rawSummary.apiKey : '',
    model: typeof rawSummary.model === 'string' ? rawSummary.model : '',
    autoSummary: rawSummary.autoSummary === true,
    autoSummaryInterval:
      Number.isFinite(intervalNum) && intervalNum >= 1 ? Math.min(Math.round(intervalNum), 500) : 20,
    customPrompt:
      typeof rawSummary.customPrompt === 'string' ? rawSummary.customPrompt.slice(0, 4000) : '',
  }

  const rotNum = Number(src.greetingRotation)

  return {
    defaultCardId: typeof src.defaultCardId === 'string' && src.defaultCardId ? src.defaultCardId : null,
    defaultWritingPresetId:
      typeof src.defaultWritingPresetId === 'string' && src.defaultWritingPresetId
        ? src.defaultWritingPresetId
        : null,
    defaultPersonaId:
      typeof src.defaultPersonaId === 'string' && src.defaultPersonaId ? src.defaultPersonaId : null,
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
    legacyImportedAt:
      typeof src.legacyImportedAt === 'number' &&
      Number.isFinite(src.legacyImportedAt) &&
      src.legacyImportedAt > 0
        ? src.legacyImportedAt
        : undefined,
  }
}

/** Redact custom summary LLM API key before sending config to browser clients. */
export function redactConfigForClient(cfg: TavernConfig): TavernConfig {
  const cloned = deepClone(cfg)
  if (cloned.summaryLlm.apiKey) {
    cloned.summaryLlm.apiKey = MASKED_API_KEY
  }
  return cloned
}

export function normalizePersona(raw: Partial<PlayerPersona>, existing?: PlayerPersona): PlayerPersona {
  const pos = raw.position ?? existing?.position ?? 'after'
  const position: PlayerPersona['position'] =
    pos === 'none' || pos === 'before' || pos === 'after' || pos === 'depth' ? pos : 'after'
  const roleRaw = raw.role ?? existing?.role ?? 'system'
  const role: PlayerPersona['role'] =
    roleRaw === 'user' || roleRaw === 'assistant' ? roleRaw : 'system'
  const depthRaw = Number(raw.depth ?? existing?.depth ?? 2)
  const depth = Number.isFinite(depthRaw) ? Math.min(Math.max(Math.round(depthRaw), 0), 4) : 2

  return {
    id: raw.id || existing?.id || makeLibraryId('persona'),
    name: String(raw.name ?? existing?.name ?? '玩家').trim() || '玩家',
    title: raw.title !== undefined ? String(raw.title).trim() || undefined : existing?.title,
    description: String(raw.description ?? existing?.description ?? ''),
    position,
    depth,
    role,
    updatedAt: Date.now(),
  }
}

export function normalizeRegexRule(raw: Partial<RegexRule>, existing?: RegexRule): RegexRule {
  const placements = Array.isArray(raw.placement)
    ? raw.placement.map(Number).filter((n) => n === 1 || n === 2)
    : existing?.placement ?? [2]
  const scopeRaw = raw.scope ?? existing?.scope ?? 'global'
  const scope: RegexRule['scope'] =
    scopeRaw === 'display' || scopeRaw === 'preset' || scopeRaw === 'card' || scopeRaw === 'global'
      ? scopeRaw
      : 'global'
  const subRaw = raw.substituteRegex ?? existing?.substituteRegex
  const substituteRegex =
    typeof subRaw === 'number' && (subRaw === 0 || subRaw === 1 || subRaw === 2)
      ? subRaw
      : undefined

  return {
    id: raw.id || existing?.id || makeLibraryId('rx'),
    name: String(raw.name ?? existing?.name ?? '未命名正则').trim() || '未命名正则',
    findRegex: String(raw.findRegex ?? existing?.findRegex ?? ''),
    replaceString: String(raw.replaceString ?? existing?.replaceString ?? ''),
    trimStrings:
      raw.trimStrings !== undefined
        ? Array.isArray(raw.trimStrings)
          ? raw.trimStrings.map(String)
          : undefined
        : existing?.trimStrings,
    placement: placements.length > 0 ? placements : [2],
    disabled: raw.disabled !== undefined ? raw.disabled === true : existing?.disabled === true,
    markdownOnly:
      raw.markdownOnly !== undefined ? raw.markdownOnly === true : existing?.markdownOnly === true,
    promptOnly: raw.promptOnly !== undefined ? raw.promptOnly === true : existing?.promptOnly === true,
    minDepth: raw.minDepth !== undefined ? raw.minDepth : existing?.minDepth ?? null,
    maxDepth: raw.maxDepth !== undefined ? raw.maxDepth : existing?.maxDepth ?? null,
    ...(substituteRegex !== undefined ? { substituteRegex } : {}),
    scope,
  }
}

export function recomputeCardSummary(card: CharacterCard, embeddedEntryCount?: number): CharacterCard {
  const hasHtmlStatusBar = (card.regexScripts || []).some(
    (r) => !r.disabled && /<!doctype\s+html|<html\b|<style\b|<div\b/i.test(r.replaceString || ''),
  )
  const greetingCount =
    (card.firstMessage?.trim() ? 1 : 0) +
    (card.alternateGreetings || []).filter((g) => typeof g === 'string' && g.trim()).length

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
  }
}
