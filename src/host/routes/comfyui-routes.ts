/**
 * Layer 3 — Local ComfyUI HTTP & Same-Origin Image Proxy Routes (`/api/tavern/comfyui/*`).
 *
 * Routes:
 *  - GET  /api/tavern/comfyui/status
 *  - POST /api/tavern/comfyui/generate
 *  - GET  /api/tavern/comfyui/images/:sid/:file
 */

import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  buildStoryboardPanels,
  composeIllustrationPrompt,
  isPngBytes,
  type ComfyUiEditRequest,
  type ComfyUiEditResponse,
  type ComfyUiGenerateRequest,
  type ComfyUiGenerateResponse,
  type ComfyUiSaveCompositeRequest,
  type ComfyUiStoryboardRequest,
  type ComfyUiStoryboardResponse,
  type ComfyUiVideoRequest,
  type ComfyUiVideoResponse,
} from '../../core/index'
import { readSessionTextMessages } from '../../storage/index'
import {
  generateComfyUiImage,
  probeComfyUiStatus,
  refineScenePromptWithLlm,
  refineStoryboardWithLlm,
} from '../comfyui-client'
import { generateComfyUiEdit, generateComfyUiVideo } from '../comfyui-media-client'
import { resolveEffectiveBinding, resolveSessionResources } from '../session-resolver'
import {
  decodeSegment,
  HttpError,
  MAX_BODY_CARD_IMPORT,
  MAX_BODY_DEFAULT,
  readJsonBody,
  sendOk,
  validateIdParam,
  type RouteDeps,
} from './http-utils'

function mimeForExt(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.mp4')) return 'video/mp4'
  if (lower.endsWith('.webm')) return 'video/webm'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  return 'image/png'
}

export async function handleComfyUiRoute(
  deps: RouteDeps,
  method: string,
  segments: string[],
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const { ctx, paths, libraryStore, sessionStore } = deps

  // GET /api/tavern/comfyui/status[?baseUrl=...]
  if (segments.length === 2 && segments[1] === 'status' && method === 'GET') {
    const cfg = libraryStore.getConfig()
    const overrideUrl = url.searchParams.get('baseUrl')?.trim()
    const status = await probeComfyUiStatus(overrideUrl || cfg.comfyui.baseUrl)
    sendOk(res, status)
    return true
  }

  // POST /api/tavern/comfyui/generate
  if (segments.length === 2 && segments[1] === 'generate' && method === 'POST') {
    const body = await readJsonBody<ComfyUiGenerateRequest>(req, MAX_BODY_DEFAULT)
    const cfg = libraryStore.getConfig()
    const comfy = cfg.comfyui
    const isTest = !body.sessionId || body.sessionId === '__test__'
    const sid = isTest ? '__test__' : validateIdParam(body.sessionId!)

    let cardName: string | undefined
    let appearancePrompt: string | undefined
    let fallbackMessageText = body.messageText

    if (!isTest) {
      const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
      const resources = resolveSessionResources(binding, libraryStore)
      cardName = resources.card?.name
      appearancePrompt = resources.card?.appearancePrompt

      if (!body.prompt?.trim() && !fallbackMessageText?.trim()) {
        const msgs = readSessionTextMessages(paths.sessionsRoot, sid)
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i]!.role === 'assistant' && msgs[i]!.text.trim()) {
            fallbackMessageText = msgs[i]!.text
            break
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
    })

    let finalPrompt = composed.prompt
    let refinedByLlm = false
    const wantRefine = body.useLlmRefine ?? comfy.useLlmPromptRefine
    if (wantRefine && !body.prompt?.trim() && composed.sceneSnippet) {
      const refined = await refineScenePromptWithLlm(paths, cfg, {
        sceneText: fallbackMessageText || composed.sceneSnippet,
        appearancePrompt: comfy.includeCardAppearance ? appearancePrompt : undefined,
        cardName,
      })
      if (refined) {
        finalPrompt = comfy.stylePrefix.trim() ? `${comfy.stylePrefix.trim()}；${refined}` : refined
        refinedByLlm = true
      }
    }

    const negativePrompt =
      typeof body.negativePrompt === 'string' ? body.negativePrompt : comfy.negativePrompt

    const effectiveMode = body.workflowMode ?? comfy.workflowMode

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
      })

      const saved = sessionStore.saveGalleryImage(
        sid,
        {
          prompt: finalPrompt,
          negativePrompt,
          seed: gen.seed,
          width: gen.width,
          height: gen.height,
          mediaKind: 'image',
          workflowMode: effectiveMode,
          messageSig: body.messageSig,
          messageSnippet: composed.sceneSnippet,
        },
        gen.bytes,
        gen.ext,
      )

      const resp: ComfyUiGenerateResponse = {
        image: saved,
        elapsedMs: gen.elapsedMs,
        refinedByLlm,
      }
      sendOk(res, resp, 201)
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new HttpError(502, message || 'ComfyUI 生图失败')
    }
  }

  // POST /api/tavern/comfyui/storyboard
  if (segments.length === 2 && segments[1] === 'storyboard' && method === 'POST') {
    const body = await readJsonBody<ComfyUiStoryboardRequest>(req, MAX_BODY_DEFAULT)
    const panelCount: 4 | 9 = body.panelCount === 9 ? 9 : 4
    const rawText = String(body.text || '').trim()
    if (!rawText) {
      throw new HttpError(400, '请先提供用于拆分的剧情文本')
    }
    const cfg = libraryStore.getConfig()
    let cardName: string | undefined
    let appearancePrompt: string | undefined
    if (body.sessionId && body.sessionId !== '__test__') {
      const sid = validateIdParam(body.sessionId)
      const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
      const resources = resolveSessionResources(binding, libraryStore)
      cardName = resources.card?.name
      appearancePrompt = resources.card?.appearancePrompt
    }

    let panels = buildStoryboardPanels(rawText, panelCount)
    let refinedByLlm = false
    if (body.useLlm) {
      const llmPanels = await refineStoryboardWithLlm(paths, cfg, {
        text: rawText,
        panelCount,
        appearancePrompt: cfg.comfyui.includeCardAppearance ? appearancePrompt : undefined,
        cardName,
      })
      if (llmPanels) {
        panels = llmPanels
        refinedByLlm = true
      }
    }

    const resp: ComfyUiStoryboardResponse = { panels, refinedByLlm }
    sendOk(res, resp)
    return true
  }

  // POST /api/tavern/comfyui/save-composite
  if (segments.length === 2 && segments[1] === 'save-composite' && method === 'POST') {
    const body = await readJsonBody<ComfyUiSaveCompositeRequest>(req, MAX_BODY_CARD_IMPORT)
    const rawSid = String(body.sessionId || '').trim()
    const sid = !rawSid || rawSid === '__test__' ? '__test__' : validateIdParam(rawSid)
    const rawB64 = String(body.fileBase64 || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim()
    if (!rawB64) {
      throw new HttpError(400, '缺少拼版图片数据')
    }
    const bytes = Buffer.from(rawB64, 'base64')
    if (bytes.length < 16) {
      throw new HttpError(400, '拼版图片数据无效')
    }
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    const isWebp =
      bytes.length >= 12 &&
      bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.toString('ascii', 8, 12) === 'WEBP'
    const ext: 'png' | 'jpg' | 'webp' = isPngBytes(bytes)
      ? 'png'
      : isJpeg
        ? 'jpg'
        : isWebp
          ? 'webp'
          : 'png'
    if (!isPngBytes(bytes) && !isJpeg && !isWebp) {
      throw new HttpError(400, '仅支持保存 PNG / JPEG / WebP 格式拼版图')
    }

    const saved = sessionStore.saveGalleryImage(
      sid,
      {
        prompt: String(body.prompt || '漫画分镜拼版页').slice(0, 1500),
        negativePrompt: String(body.negativePrompt || ''),
        seed: Number.isFinite(Number(body.seed)) ? Math.floor(Number(body.seed)) : 0,
        width: Math.max(256, Math.min(8192, Math.round(Number(body.width) || 1024))),
        height: Math.max(256, Math.min(8192, Math.round(Number(body.height) || 1024))),
        messageSig: body.messageSig,
        messageSnippet: body.messageSnippet,
      },
      bytes,
      ext,
    )
    sendOk(res, { image: saved }, 201)
    return true
  }

  // POST /api/tavern/comfyui/edit — Qwen-Image 2.1 Turbo surgical local image editing
  if (segments.length === 2 && segments[1] === 'edit' && method === 'POST') {
    const body = await readJsonBody<ComfyUiEditRequest>(req, MAX_BODY_DEFAULT)
    const rawSid = String(body.sessionId || '').trim()
    const sid = !rawSid || rawSid === '__test__' ? '__test__' : validateIdParam(rawSid)
    const sourceImageId = String(body.sourceImageId || '').trim()
    const editPrompt = String(body.prompt || '').trim()
    if (!sourceImageId) throw new HttpError(400, '请指定需要修图的源图片 ID')
    if (!editPrompt) throw new HttpError(400, '请填写局部修图/修改指令')

    const source = sessionStore.getGalleryImage(sid, sourceImageId)
    if (!source) throw new HttpError(404, '源图片不存在或已被删除')
    if (source.mediaKind === 'video' || /\.(?:mp4|webm)$/i.test(source.fileName)) {
      throw new HttpError(400, '局部修图仅支持静态图片，不支持视频文件')
    }
    const sourcePath = sessionStore.resolveGalleryImagePath(sid, source.fileName)
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      throw new HttpError(404, '源图片文件缺失')
    }

    const cfg = libraryStore.getConfig()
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
      })

      const saved = sessionStore.saveGalleryImage(
        sid,
        {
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
        },
        result.bytes,
        result.ext,
      )
      const resp: ComfyUiEditResponse = { image: saved, elapsedMs: result.elapsedMs }
      sendOk(res, resp, 201)
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new HttpError(502, message || 'ComfyUI 局部修图失败')
    }
  }

  // POST /api/tavern/comfyui/video — Wan 2.2 TI2V-5B local I2V / T2V video generation
  if (segments.length === 2 && segments[1] === 'video' && method === 'POST') {
    const body = await readJsonBody<ComfyUiVideoRequest>(req, MAX_BODY_DEFAULT)
    const rawSid = String(body.sessionId || '').trim()
    const sid = !rawSid || rawSid === '__test__' ? '__test__' : validateIdParam(rawSid)
    const cfg = libraryStore.getConfig()
    const comfy = cfg.comfyui

    let sourceBytes: Buffer | undefined
    let sourceFileName: string | undefined
    let sourceMimeType: string | undefined
    let sourceId: string | undefined
    let sourceSnippet: string | undefined
    let sourceSig: string | undefined

    if (body.sourceImageId?.trim()) {
      const source = sessionStore.getGalleryImage(sid, body.sourceImageId.trim())
      if (!source) throw new HttpError(404, '参考图不存在或已被删除')
      if (source.mediaKind === 'video' || /\.(?:mp4|webm)$/i.test(source.fileName)) {
        throw new HttpError(400, '图生视频的输入必须是静态图片')
      }
      const sourcePath = sessionStore.resolveGalleryImagePath(sid, source.fileName)
      if (!sourcePath || !fs.existsSync(sourcePath)) {
        throw new HttpError(404, '参考图文件缺失')
      }
      sourceBytes = fs.readFileSync(sourcePath)
      sourceFileName = source.fileName
      sourceMimeType = mimeForExt(source.fileName)
      sourceId = source.id
      sourceSnippet = source.messageSnippet
      sourceSig = source.messageSig
    }

    let videoPrompt = String(body.prompt || '').trim()
    if (!videoPrompt) {
      if (sourceId) {
        videoPrompt = '人物微微眨眼、自然呼吸，发丝与衣袂随微风轻柔晃动，光影柔和流动，电影级平滑镜头运动'
      } else {
        let fallbackText = body.messageText
        let cardName: string | undefined
        let appearancePrompt: string | undefined
        if (sid !== '__test__') {
          const binding = resolveEffectiveBinding(ctx, paths, sessionStore, libraryStore, sid)
          const resources = resolveSessionResources(binding, libraryStore)
          cardName = resources.card?.name
          appearancePrompt = resources.card?.appearancePrompt
          if (!fallbackText?.trim()) {
            const msgs = readSessionTextMessages(paths.sessionsRoot, sid)
            for (let i = msgs.length - 1; i >= 0; i--) {
              if (msgs[i]!.role === 'assistant' && msgs[i]!.text.trim()) {
                fallbackText = msgs[i]!.text
                break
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
        })
        videoPrompt = composed.prompt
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
      })

      const saved = sessionStore.saveGalleryImage(
        sid,
        {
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
        },
        result.bytes,
        result.ext,
      )
      const resp: ComfyUiVideoResponse = { video: saved, elapsedMs: result.elapsedMs }
      sendOk(res, resp, 201)
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new HttpError(502, message || 'ComfyUI 视频生成失败')
    }
  }

  // GET /api/tavern/comfyui/images/:sid/:file
  if (segments.length === 4 && segments[1] === 'images' && method === 'GET') {
    const rawSid = decodeSegment(segments[2]!)
    const sid = rawSid === '__test__' ? '__test__' : validateIdParam(rawSid)
    const fileName = decodeSegment(segments[3]!)
    const filePath = sessionStore.resolveGalleryImagePath(sid, fileName)
    if (!filePath || !fs.existsSync(filePath)) {
      throw new HttpError(404, '图片不存在或已被删除')
    }
    const bytes = fs.readFileSync(filePath)
    const contentType = mimeForExt(fileName)
    const rangeHeader = req.headers.range
    if (!res.writableEnded) {
      if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
        const [startStr, endStr] = rangeHeader.trim().slice(6).split('-')
        const start = startStr ? Math.min(bytes.length - 1, Math.max(0, Number(startStr))) : 0
        const end = endStr ? Math.min(bytes.length - 1, Math.max(start, Number(endStr))) : bytes.length - 1
        const chunk = bytes.subarray(start, end + 1)
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(chunk.length),
          'Cache-Control': 'private, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(chunk)
      } else {
        res.writeHead(200, {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(bytes.length),
          'Cache-Control': 'private, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(bytes)
      }
    }
    return true
  }

  return false
}
