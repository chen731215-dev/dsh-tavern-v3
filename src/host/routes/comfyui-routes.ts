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
  type ComfyUiGenerateRequest,
  type ComfyUiGenerateResponse,
  type ComfyUiSaveCompositeRequest,
  type ComfyUiStoryboardRequest,
  type ComfyUiStoryboardResponse,
} from '../../core/index'
import { readSessionTextMessages } from '../../storage/index'
import {
  generateComfyUiImage,
  probeComfyUiStatus,
  refineScenePromptWithLlm,
  refineStoryboardWithLlm,
} from '../comfyui-client'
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

    try {
      const gen = await generateComfyUiImage(comfy, {
        prompt: finalPrompt,
        negativePrompt,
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
    if (!res.writableEnded) {
      res.writeHead(200, {
        'Content-Type': mimeForExt(fileName),
        'Content-Length': String(bytes.length),
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(bytes)
    }
    return true
  }

  return false
}
