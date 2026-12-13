/**
 * Layer 3 — Local ComfyUI Media Client (Image Upload, Qwen-Image 2.1 Edit, Wan 2.2 TI2V-5B Video).
 */

import type { ComfyUiConfig } from '../core/index'
import {
  buildQwenImage21EditWorkflow,
  buildWan22Ti2v5bWorkflow,
  clampEditResolution,
  clampVideoDimension,
  clampVideoFps,
  clampVideoFrames,
  clampVideoSteps,
  normalizeSeed,
} from '../core/index'

export interface ComfyUiEditResult {
  bytes: Buffer
  ext: 'png' | 'jpg' | 'webp'
  seed: number
  width: number
  height: number
  elapsedMs: number
  promptId: string
}

export interface ComfyUiVideoResult {
  bytes: Buffer
  ext: 'mp4' | 'webm'
  seed: number
  width: number
  height: number
  frames: number
  fps: number
  durationSec: number
  elapsedMs: number
  promptId: string
}

interface ComfyHistoryOutputFile {
  filename: string
  subfolder: string
  type: string
  width?: number
  height?: number
  duration?: number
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

function detectVideoExt(filename: string, contentType: string | null): 'mp4' | 'webm' {
  const lowerName = filename.toLowerCase()
  const lowerCt = (contentType || '').toLowerCase()
  if (lowerName.endsWith('.webm') || lowerCt.includes('webm')) return 'webm'
  return 'mp4'
}

function findFirstOutputMedia(
  historyEntry: unknown,
  kind: 'image' | 'video',
): ComfyHistoryOutputFile | null {
  if (!historyEntry || typeof historyEntry !== 'object') return null
  const outputs = (historyEntry as { outputs?: Record<string, unknown> }).outputs
  if (!outputs || typeof outputs !== 'object') return null
  const keys = kind === 'video' ? ['videos', 'images', 'gifs'] : ['images']
  for (const nodeOut of Object.values(outputs)) {
    if (!nodeOut || typeof nodeOut !== 'object') continue
    const rec = nodeOut as Record<string, unknown>
    for (const key of keys) {
      const list = rec[key]
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const f = item as {
          filename?: unknown
          subfolder?: unknown
          type?: unknown
          metadata?: { width?: unknown; height?: unknown; duration?: unknown }
        }
        if (typeof f.filename !== 'string' || !f.filename) continue
        if (kind === 'video' && key === 'images' && !/\.(?:mp4|webm|mov|mkv)$/i.test(f.filename)) {
          continue
        }
        return {
          filename: f.filename,
          subfolder: typeof f.subfolder === 'string' ? f.subfolder : '',
          type: typeof f.type === 'string' ? f.type : 'output',
          width: typeof f.metadata?.width === 'number' ? f.metadata.width : undefined,
          height: typeof f.metadata?.height === 'number' ? f.metadata.height : undefined,
          duration: typeof f.metadata?.duration === 'number' ? f.metadata.duration : undefined,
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

/**
 * Upload a PNG/JPEG/WebP image buffer to ComfyUI's `/upload/image` input directory.
 */
export async function uploadComfyUiImage(
  rawBaseUrl: string,
  fileName: string,
  bytes: Buffer,
  mimeType = 'image/png',
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const baseUrl = normalizeUrl(rawBaseUrl)
  const form = new FormData()
  const blob = new Blob([new Uint8Array(bytes)], { type: mimeType })
  form.append('image', blob, fileName)
  form.append('type', 'input')
  form.append('overwrite', 'true')

  const res = await fetchImpl(`${baseUrl}/upload/image`, {
    method: 'POST',
    body: form,
  })
  const text = await res.text()
  let json: { name?: string; subfolder?: string } = {}
  try {
    json = text ? (JSON.parse(text) as typeof json) : {}
  } catch {
    // ignore
  }
  if (!res.ok || !json.name) {
    throw new Error(`上传参考图到 ComfyUI 失败 (HTTP ${res.status})：${text.slice(0, 180)}`)
  }
  return json.subfolder ? `${json.subfolder}/${json.name}` : json.name
}

async function runWorkflowAndDownload(
  baseUrl: string,
  workflow: Record<string, unknown>,
  timeoutMs: number,
  kind: 'image' | 'video',
  fetchImpl: typeof fetch,
): Promise<{
  bytes: Buffer
  file: ComfyHistoryOutputFile
  contentType: string | null
  elapsedMs: number
  promptId: string
}> {
  const startedAt = Date.now()

  const submitRes = await fetchImpl(`${baseUrl}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: 'dsh-tavern' }),
  })
  const submitText = await submitRes.text()
  let submitJson: { prompt_id?: string; error?: unknown } = {}
  try {
    submitJson = submitText ? (JSON.parse(submitText) as typeof submitJson) : {}
  } catch {
    // ignore
  }
  if (!submitRes.ok || !submitJson.prompt_id) {
    const errDetail =
      typeof submitJson.error === 'string'
        ? submitJson.error
        : submitJson.error && typeof submitJson.error === 'object' && 'message' in submitJson.error
          ? String((submitJson.error as { message?: unknown }).message)
          : submitText.slice(0, 240)
    throw new Error(`提交 ComfyUI 任务失败 (${submitRes.status})：${errDetail || '未知错误'}`)
  }
  const promptId = submitJson.prompt_id

  const deadline = startedAt + timeoutMs
  let outputFile: ComfyHistoryOutputFile | null = null
  const pollInterval = kind === 'video' ? 1200 : 600

  while (Date.now() < deadline) {
    await sleep(pollInterval)
    const histRes = await fetchImpl(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
    if (!histRes.ok) continue
    const histMap = (await histRes.json()) as Record<string, unknown>
    const entry = histMap?.[promptId]
    if (!entry) continue

    const errMsg = extractComfyError(entry)
    if (errMsg) throw new Error(errMsg)

    const found = findFirstOutputMedia(entry, kind)
    if (found) {
      outputFile = found
      break
    }

    const completed = (entry as { status?: { completed?: boolean } }).status?.completed === true
    if (completed) {
      throw new Error(
        kind === 'video'
          ? 'ComfyUI 视频工作流已结束，但未产出视频文件（请检查 SaveVideo 节点）'
          : 'ComfyUI 工作流已结束，但未产出任何图片（请检查 SaveImage 节点）',
      )
    }
  }

  if (!outputFile) {
    throw new Error(
      `ComfyUI ${kind === 'video' ? '视频' : '修图'}超时（已等待 ${Math.round(timeoutMs / 1000)} 秒）`,
    )
  }

  const qs = new URLSearchParams({
    filename: outputFile.filename,
    subfolder: outputFile.subfolder || '',
    type: outputFile.type || 'output',
  })
  const viewRes = await fetchImpl(`${baseUrl}/view?${qs.toString()}`, { method: 'GET' })
  if (!viewRes.ok) {
    throw new Error(`从 ComfyUI 拉取生成文件失败 (HTTP ${viewRes.status})`)
  }
  const bytes = Buffer.from(await viewRes.arrayBuffer())
  if (bytes.length === 0) {
    throw new Error('ComfyUI 返回了空文件数据')
  }
  return {
    bytes,
    file: outputFile,
    contentType: viewRes.headers.get('content-type'),
    elapsedMs: Date.now() - startedAt,
    promptId,
  }
}

export async function generateComfyUiEdit(
  config: ComfyUiConfig,
  params: {
    sourceFileName: string
    sourceBytes: Buffer
    sourceMimeType?: string
    sourceWidth: number
    sourceHeight: number
    prompt: string
    negativePrompt?: string
    resolution?: number
    seed?: number
    filenamePrefix?: string
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ComfyUiEditResult> {
  const baseUrl = normalizeUrl(config.baseUrl)
  const resolution = clampEditResolution(params.resolution ?? config.editResolution, 768)
  const seed = normalizeSeed(params.seed)
  const timeoutMs = Math.max(180_000, Math.min(600_000, (config.timeoutSec || 120) * 1000))

  const uploadedName = await uploadComfyUiImage(
    baseUrl,
    `dsh_edit_${params.sourceFileName}`,
    params.sourceBytes,
    params.sourceMimeType || 'image/png',
    fetchImpl,
  )

  const workflow = buildQwenImage21EditWorkflow(config, {
    inputImageName: uploadedName,
    prompt: params.prompt,
    negativePrompt: params.negativePrompt ?? '',
    resolution,
    seed,
    filenamePrefix: params.filenamePrefix || 'dsh_tavern_edit',
  })

  const res = await runWorkflowAndDownload(baseUrl, workflow, timeoutMs, 'image', fetchImpl)
  return {
    bytes: res.bytes,
    ext: detectImageExt(res.file.filename, res.contentType),
    seed,
    width: res.file.width || (resolution > 0 ? resolution : params.sourceWidth),
    height: res.file.height || (resolution > 0 ? resolution : params.sourceHeight),
    elapsedMs: res.elapsedMs,
    promptId: res.promptId,
  }
}

export async function generateComfyUiVideo(
  config: ComfyUiConfig,
  params: {
    prompt: string
    negativePrompt?: string
    sourceFileName?: string
    sourceBytes?: Buffer
    sourceMimeType?: string
    width?: number
    height?: number
    frames?: number
    steps?: number
    fps?: number
    seed?: number
    filenamePrefix?: string
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ComfyUiVideoResult> {
  const baseUrl = normalizeUrl(config.baseUrl)
  const width = clampVideoDimension(params.width ?? config.videoWidth, 512)
  const height = clampVideoDimension(params.height ?? config.videoHeight, 512)
  const frames = clampVideoFrames(params.frames ?? config.videoFrames, 49)
  const steps = clampVideoSteps(params.steps ?? config.videoSteps, 16)
  const fps = clampVideoFps(params.fps ?? config.videoFps, 24)
  const seed = normalizeSeed(params.seed)
  const timeoutMs = Math.max(480_000, Math.min(900_000, (config.timeoutSec || 120) * 4000))

  let uploadedName: string | undefined
  if (params.sourceBytes && params.sourceFileName) {
    uploadedName = await uploadComfyUiImage(
      baseUrl,
      `dsh_i2v_${params.sourceFileName}`,
      params.sourceBytes,
      params.sourceMimeType || 'image/png',
      fetchImpl,
    )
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
  })

  const res = await runWorkflowAndDownload(baseUrl, workflow, timeoutMs, 'video', fetchImpl)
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
  }
}
