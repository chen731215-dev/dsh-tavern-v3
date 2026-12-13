/**
 * Layer 3 — Local ComfyUI HTTP Client (native Node `fetch`, zero extra deps).
 *
 * Talks directly to the user-configured local ComfyUI server (default `http://127.0.0.1:8188`):
 *  - `GET /system_stats` & `GET /queue` for health/GPU status
 *  - `POST /prompt` -> poll `GET /history/<id>` -> `GET /view` to download PNG/WebP bytes
 *  - Optional LLM scene-prompt refinement reusing Summary LLM credentials
 */

import type {
  ComfyUiConfig,
  ComfyUiDeviceInfo,
  ComfyUiStatusResponse,
  TavernConfig,
} from '../core/index'
import {
  buildComfyUiWorkflow,
  clampImageDimension,
  normalizeSeed,
  sanitizeModelOutput,
} from '../core/index'
import type { TavernPaths } from '../storage/index'
import { resolveProviderCredentials } from './dsh-connections'

export interface ComfyUiGenerateResult {
  bytes: Buffer
  ext: 'png' | 'jpg' | 'webp'
  seed: number
  width: number
  height: number
  elapsedMs: number
  promptId: string
}

function normalizeUrl(raw: string): string {
  const cleaned = String(raw || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(cleaned)) {
    throw new Error('ComfyUI 地址无效（必须以 http:// 或 https:// 开头）')
  }
  return cleaned
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function detectImageExt(filename: string, contentType: string | null): 'png' | 'jpg' | 'webp' {
  const lowerName = filename.toLowerCase()
  const lowerCt = (contentType || '').toLowerCase()
  if (lowerName.endsWith('.webp') || lowerCt.includes('webp')) return 'webp'
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg') || lowerCt.includes('jpeg')) return 'jpg'
  return 'png'
}

export async function probeComfyUiStatus(
  rawBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ComfyUiStatusResponse> {
  let baseUrl: string
  try {
    baseUrl = normalizeUrl(rawBaseUrl)
  } catch (err) {
    return {
      connected: false,
      baseUrl: String(rawBaseUrl || ''),
      devices: [],
      error: err instanceof Error ? err.message : '无效地址',
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5_000)

  try {
    const statsRes = await fetchImpl(`${baseUrl}/system_stats`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!statsRes.ok) {
      return {
        connected: false,
        baseUrl,
        devices: [],
        error: `ComfyUI 响应异常 (HTTP ${statsRes.status})`,
      }
    }
    const stats = (await statsRes.json()) as {
      system?: { comfyui_version?: string; pytorch_version?: string }
      devices?: Array<{ name?: string; type?: string; vram_total?: number; vram_free?: number }>
    }

    const devices: ComfyUiDeviceInfo[] = Array.isArray(stats.devices)
      ? stats.devices.map((d) => ({
          name: String(d.name || 'Unknown GPU'),
          type: String(d.type || 'gpu'),
          vramTotalMb: Math.round(Number(d.vram_total || 0) / (1024 * 1024)),
          vramFreeMb: Math.round(Number(d.vram_free || 0) / (1024 * 1024)),
        }))
      : []

    let queueRunning = 0
    let queuePending = 0
    try {
      const qRes = await fetchImpl(`${baseUrl}/queue`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (qRes.ok) {
        const q = (await qRes.json()) as { queue_running?: unknown[]; queue_pending?: unknown[] }
        queueRunning = Array.isArray(q.queue_running) ? q.queue_running.length : 0
        queuePending = Array.isArray(q.queue_pending) ? q.queue_pending.length : 0
      }
    } catch {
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
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      connected: false,
      baseUrl,
      devices: [],
      error: /abort/i.test(msg)
        ? '连接 ComfyUI 超时（请确认本地 ComfyUI 已启动）'
        : `无法连接到 ComfyUI（${baseUrl}），请确认本地 ComfyUI 服务已启动`,
    }
  } finally {
    clearTimeout(timer)
  }
}

interface ComfyHistoryOutputImage {
  filename: string
  subfolder?: string
  type?: string
}

function findFirstOutputImage(historyEntry: unknown): ComfyHistoryOutputImage | null {
  if (!historyEntry || typeof historyEntry !== 'object') return null
  const outputs = (historyEntry as { outputs?: Record<string, unknown> }).outputs
  if (!outputs || typeof outputs !== 'object') return null
  for (const nodeOut of Object.values(outputs)) {
    if (!nodeOut || typeof nodeOut !== 'object') continue
    const images = (nodeOut as { images?: unknown }).images
    if (!Array.isArray(images)) continue
    for (const img of images) {
      if (img && typeof img === 'object' && typeof (img as { filename?: unknown }).filename === 'string') {
        const rec = img as { filename: string; subfolder?: unknown; type?: unknown }
        return {
          filename: rec.filename,
          subfolder: typeof rec.subfolder === 'string' ? rec.subfolder : '',
          type: typeof rec.type === 'string' ? rec.type : 'output',
        }
      }
    }
  }
  return null
}

function extractComfyError(historyEntry: unknown): string | null {
  if (!historyEntry || typeof historyEntry !== 'object') return null
  const status = (historyEntry as { status?: { status_str?: string; messages?: unknown[] } }).status
  if (!status || status.status_str !== 'error') return null
  if (Array.isArray(status.messages)) {
    for (const m of status.messages) {
      if (Array.isArray(m) && m[0] === 'execution_error' && m[1] && typeof m[1] === 'object') {
        const detail = m[1] as { node_type?: string; exception_message?: string }
        const msg = String(detail.exception_message || '').trim()
        if (msg) return `ComfyUI 节点 ${detail.node_type || ''} 执行失败：${msg.slice(0, 260)}`
      }
    }
  }
  return 'ComfyUI 执行工作流失败，请检查模型文件与 ComfyUI 终端日志'
}

export async function generateComfyUiImage(
  config: ComfyUiConfig,
  params: {
    prompt: string
    negativePrompt: string
    workflowMode?: ComfyUiConfig['workflowMode']
    steps?: number
    width?: number
    height?: number
    seed?: number
    filenamePrefix?: string
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ComfyUiGenerateResult> {
  const startedAt = Date.now()
  const baseUrl = normalizeUrl(config.baseUrl)
  const width = clampImageDimension(params.width ?? config.width, config.width || 1024)
  const height = clampImageDimension(params.height ?? config.height, config.height || 1024)
  const seed = normalizeSeed(params.seed)
  const effectiveMode = params.workflowMode ?? config.workflowMode
  const baseTimeoutMs = Math.max(15_000, Math.min(600_000, (config.timeoutSec || 120) * 1000))
  const timeoutMs =
    effectiveMode === 'qwen-image-2.1-standard' ? Math.max(baseTimeoutMs, 240_000) : baseTimeoutMs

  const workflow = buildComfyUiWorkflow(config, {
    prompt: params.prompt,
    negativePrompt: params.negativePrompt,
    workflowMode: effectiveMode,
    steps: params.steps,
    width,
    height,
    seed,
    filenamePrefix: params.filenamePrefix || 'dsh_tavern',
  })

  // 1. Submit workflow to ComfyUI queue
  let promptId = ''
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
    })
    const submitText = await submitRes.text()
    let submitJson: { prompt_id?: string; error?: unknown; node_errors?: Record<string, unknown> } = {}
    try {
      submitJson = submitText ? (JSON.parse(submitText) as typeof submitJson) : {}
    } catch {
      // ignore non-json
    }
    if (!submitRes.ok || !submitJson.prompt_id) {
      const errDetail =
        typeof submitJson.error === 'string'
          ? submitJson.error
          : submitJson.error && typeof submitJson.error === 'object' && 'message' in submitJson.error
            ? String((submitJson.error as { message?: unknown }).message)
            : submitText.slice(0, 240)
      throw new Error(`提交 ComfyUI 生成任务失败 (${submitRes.status})：${errDetail || '未知错误'}`)
    }
    promptId = submitJson.prompt_id
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('提交 ComfyUI')) throw err
    throw new Error(`无法连接本地 ComfyUI (${baseUrl})，请确认服务已启动`)
  }

  // 2. Poll /history/<promptId> until image is ready or error/timeout
  const deadline = startedAt + timeoutMs
  let outputImage: ComfyHistoryOutputImage | null = null

  while (Date.now() < deadline) {
    await sleep(550)
    const histRes = await fetchImpl(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
    if (!histRes.ok) continue
    const histMap = (await histRes.json()) as Record<string, unknown>
    const entry = histMap?.[promptId]
    if (!entry) continue

    const errMsg = extractComfyError(entry)
    if (errMsg) {
      throw new Error(errMsg)
    }

    const found = findFirstOutputImage(entry)
    if (found) {
      outputImage = found
      break
    }

    const completed = (entry as { status?: { completed?: boolean } }).status?.completed === true
    if (completed) {
      throw new Error('ComfyUI 工作流已结束，但未产出任何图片（请检查 SaveImage 节点）')
    }
  }

  if (!outputImage) {
    throw new Error(`ComfyUI 生图超时（已等待 ${Math.round(timeoutMs / 1000)} 秒），可调大超时或检查显卡队列`)
  }

  // 3. Download generated image bytes from /view
  const qs = new URLSearchParams({
    filename: outputImage.filename,
    subfolder: outputImage.subfolder || '',
    type: outputImage.type || 'output',
  })
  const viewRes = await fetchImpl(`${baseUrl}/view?${qs.toString()}`, { method: 'GET' })
  if (!viewRes.ok) {
    throw new Error(`从 ComfyUI 拉取生成图片失败 (HTTP ${viewRes.status})`)
  }
  const arrBuf = await viewRes.arrayBuffer()
  const bytes = Buffer.from(arrBuf)
  if (bytes.length === 0) {
    throw new Error('ComfyUI 返回了空图片数据')
  }

  return {
    bytes,
    ext: detectImageExt(outputImage.filename, viewRes.headers.get('content-type')),
    seed,
    width,
    height,
    elapsedMs: Date.now() - startedAt,
    promptId,
  }
}

/**
 * Optional LLM visual prompt refiner: reuses Summary LLM config to turn a Chinese story
 * excerpt into a concise, vivid visual scene description for Qwen-Image 2.1 Turbo.
 * Returns `null` when LLM is unconfigured or fails (caller falls back to direct prompt).
 */
export async function refineScenePromptWithLlm(
  paths: TavernPaths,
  config: TavernConfig,
  input: { sceneText: string; appearancePrompt?: string; cardName?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const sCfg = config.summaryLlm
  let baseUrl = ''
  let apiKey = ''
  let model = ''

  if (sCfg.mode === 'custom') {
    baseUrl = sCfg.baseUrl.trim()
    apiKey = sCfg.apiKey.trim()
    model = sCfg.model.trim()
  } else if (sCfg.providerId) {
    const creds = resolveProviderCredentials(paths, sCfg.providerId)
    if (creds) {
      baseUrl = creds.baseUrl
      apiKey = creds.apiKey
      model = sCfg.model.trim() || creds.defaultModel
    }
  }

  if (!baseUrl || !model || !/^https?:\/\//i.test(baseUrl)) {
    return null
  }

  const endpoint = /\/chat\/completions$/i.test(baseUrl)
    ? baseUrl
    : /\/v\d+(?:beta\d*)?$/i.test(baseUrl) || /\/openai$/i.test(baseUrl)
      ? `${baseUrl.replace(/\/+$/, '')}/chat/completions`
      : `${baseUrl.replace(/\/+$/, '')}/v1/chat/completions`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 18_000)

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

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
            content:
              '你是文生图画面提示词专家。请将角色扮演剧情片段提炼为一段适合 Qwen-Image 的中文画面描述（80~180字），明确主体人物外貌、姿势神态、服饰、场景环境、光线氛围与镜头构图。只输出纯画面描述，不要任何解释、标题或引号。',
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
    })
    if (!res.ok) return null
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const content = sanitizeModelOutput(String(data.choices?.[0]?.message?.content || ''), 600)
    return content.length >= 8 ? content : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Optional LLM storyboard director: splits story text into 4 or 9 consecutive manga panels
 * with distinct camera angles, visual descriptions, and concise Chinese captions.
 */
export async function refineStoryboardWithLlm(
  paths: TavernPaths,
  config: TavernConfig,
  input: {
    text: string
    panelCount: 4 | 9
    appearancePrompt?: string
    cardName?: string
  },
  fetchImpl: typeof fetch = fetch,
): Promise<Array<{ index: number; prompt: string; caption: string }> | null> {
  const sCfg = config.summaryLlm
  let baseUrl = ''
  let apiKey = ''
  let model = ''

  if (sCfg.mode === 'custom') {
    baseUrl = sCfg.baseUrl.trim()
    apiKey = sCfg.apiKey.trim()
    model = sCfg.model.trim()
  } else if (sCfg.providerId) {
    const creds = resolveProviderCredentials(paths, sCfg.providerId)
    if (creds) {
      baseUrl = creds.baseUrl
      apiKey = creds.apiKey
      model = sCfg.model.trim() || creds.defaultModel
    }
  }

  if (!baseUrl || !model || !/^https?:\/\//i.test(baseUrl)) {
    return null
  }

  const endpoint = /\/chat\/completions$/i.test(baseUrl)
    ? baseUrl
    : /\/v\d+(?:beta\d*)?$/i.test(baseUrl) || /\/openai$/i.test(baseUrl)
      ? `${baseUrl.replace(/\/+$/, '')}/chat/completions`
      : `${baseUrl.replace(/\/+$/, '')}/v1/chat/completions`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 28_000)

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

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
    })
    if (!res.ok) return null
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const raw = sanitizeModelOutput(String(data.choices?.[0]?.message?.content || ''), 6000)
    const start = raw.indexOf('[')
    const end = raw.lastIndexOf(']')
    if (start < 0 || end <= start) return null
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown
    if (!Array.isArray(parsed) || parsed.length < input.panelCount) return null
    const panels: Array<{ index: number; prompt: string; caption: string }> = []
    for (let i = 0; i < input.panelCount; i++) {
      const item = parsed[i] as { prompt?: unknown; caption?: unknown } | undefined
      const p = String(item?.prompt || '').trim()
      if (!p) return null
      panels.push({
        index: i + 1,
        prompt: p.slice(0, 260),
        caption: String(item?.caption || '').trim().slice(0, 60),
      })
    }
    return panels
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
