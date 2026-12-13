/**
 * Layer 1 (Pure) — ComfyUI API Workflow Builder & Scene Prompt Composer.
 *
 * Ships with a built-in 13-node workflow for `Qwen-Image 2.1 Turbo (int8)` (which
 * natively understands Chinese & English natural-language scene prompts in 8 steps)
 * and also supports arbitrary user-supplied ComfyUI API workflow JSON templates.
 */

import type { ComfyUiConfig } from './types'
import {
  QWEN_IMAGE_21_TURBO_SIGMAS,
  buildQwenImage21StandardWorkflow,
  clampImageDimension,
  normalizeSeed,
} from './comfyui-media-workflows'

export const DEFAULT_COMFYUI_CONFIG: ComfyUiConfig = {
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
}

export interface ComfyUiWorkflowParams {
  prompt: string
  negativePrompt: string
  width: number
  height: number
  seed: number
  steps?: number
  workflowMode?: ComfyUiConfig['workflowMode']
  filenamePrefix?: string
}

/**
 * Build the verified 13-node ComfyUI API workflow for Qwen-Image 2.1 Turbo.
 */
export function buildQwenImage21TurboWorkflow(
  config: Pick<ComfyUiConfig, 'unetName' | 'clipName' | 'vaeName'>,
  params: ComfyUiWorkflowParams,
): Record<string, unknown> {
  const width = clampImageDimension(params.width, 1024)
  const height = clampImageDimension(params.height, 1024)
  const resolution = Math.max(width, height)
  const seed = normalizeSeed(params.seed)
  const filenamePrefix = params.filenamePrefix || 'dsh_tavern'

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
  }
}

function walkReplacePlaceholders(
  val: unknown,
  replacements: {
    prompt: string
    negativePrompt: string
    width: number
    height: number
    seed: number
  },
  state: { replacedAny: boolean },
): unknown {
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (trimmed === '{{width}}') {
      state.replacedAny = true
      return replacements.width
    }
    if (trimmed === '{{height}}') {
      state.replacedAny = true
      return replacements.height
    }
    if (trimmed === '{{seed}}') {
      state.replacedAny = true
      return replacements.seed
    }
    if (trimmed === '{{resolution}}') {
      state.replacedAny = true
      return Math.max(replacements.width, replacements.height)
    }
    if (/\{\{(?:prompt|negative_prompt|width|height|seed|resolution)\}\}/i.test(val)) {
      state.replacedAny = true
      return val
        .replace(/\{\{prompt\}\}/gi, () => replacements.prompt)
        .replace(/\{\{negative_prompt\}\}/gi, () => replacements.negativePrompt)
        .replace(/\{\{width\}\}/gi, () => String(replacements.width))
        .replace(/\{\{height\}\}/gi, () => String(replacements.height))
        .replace(/\{\{seed\}\}/gi, () => String(replacements.seed))
        .replace(/\{\{resolution\}\}/gi, () => String(Math.max(replacements.width, replacements.height)))
    }
    return val
  }
  if (Array.isArray(val)) {
    return val.map((item) => walkReplacePlaceholders(item, replacements, state))
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = walkReplacePlaceholders(v, replacements, state)
    }
    return out
  }
  return val
}

function heuristicPatchWorkflow(
  workflow: Record<string, unknown>,
  params: { prompt: string; negativePrompt: string; width: number; height: number; seed: number },
): void {
  let patchedPositive = false
  let patchedNegative = false
  for (const nodeVal of Object.values(workflow)) {
    if (!nodeVal || typeof nodeVal !== 'object' || Array.isArray(nodeVal)) continue
    const node = nodeVal as { class_type?: unknown; inputs?: Record<string, unknown> }
    const cls = typeof node.class_type === 'string' ? node.class_type : ''
    const inputs = node.inputs
    if (!inputs || typeof inputs !== 'object') continue

    if (cls === 'TextEncodeQwenImage21' || typeof inputs.prompt === 'string') {
      if (!patchedPositive) {
        inputs.prompt = params.prompt
        patchedPositive = true
      }
      if ('negative_prompt' in inputs && typeof inputs.negative_prompt === 'string') {
        inputs.negative_prompt = params.negativePrompt
        patchedNegative = true
      }
      if ('resolution' in inputs && typeof inputs.resolution === 'number') {
        inputs.resolution = Math.max(params.width, params.height)
      }
    } else if (cls.includes('CLIPTextEncode') && typeof inputs.text === 'string') {
      if (!patchedPositive) {
        inputs.text = params.prompt
        patchedPositive = true
      } else if (!patchedNegative) {
        inputs.text = params.negativePrompt
        patchedNegative = true
      }
    }

    if (cls.includes('EmptyLatent') || cls.includes('EmptySD3Latent')) {
      if (typeof inputs.width === 'number') inputs.width = params.width
      if (typeof inputs.height === 'number') inputs.height = params.height
    }
    if (cls === 'RandomNoise' && typeof inputs.noise_seed === 'number') {
      inputs.noise_seed = params.seed
    }
    if (cls.includes('KSampler') && typeof inputs.seed === 'number') {
      inputs.seed = params.seed
    }
  }
}

/**
 * Build a ComfyUI API prompt graph from user config and per-request parameters.
 */
export function buildComfyUiWorkflow(
  config: ComfyUiConfig,
  params: ComfyUiWorkflowParams,
): Record<string, unknown> {
  const width = clampImageDimension(params.width, config.width || 1024)
  const height = clampImageDimension(params.height, config.height || 1024)
  const seed = normalizeSeed(params.seed)

  const effectiveMode = params.workflowMode ?? config.workflowMode

  if (effectiveMode === 'custom' && config.customWorkflowJson.trim()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(config.customWorkflowJson.replace(/^\uFEFF/, ''))
    } catch {
      throw new Error('自定义 ComfyUI 工作流 JSON 解析失败，请检查是否为 API 格式导出')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('自定义 ComfyUI 工作流必须是节点字典对象（ComfyUI → Export (API)）')
    }
    const state = { replacedAny: false }
    const replaced = walkReplacePlaceholders(
      parsed,
      {
        prompt: params.prompt,
        negativePrompt: params.negativePrompt,
        width,
        height,
        seed,
      },
      state,
    ) as Record<string, unknown>

    if (!state.replacedAny) {
      heuristicPatchWorkflow(replaced, {
        prompt: params.prompt,
        negativePrompt: params.negativePrompt,
        width,
        height,
        seed,
      })
    }
    return replaced
  }

  if (effectiveMode === 'qwen-image-2.1-standard') {
    return buildQwenImage21StandardWorkflow(config, {
      ...params,
      width,
      height,
      seed,
    })
  }

  return buildQwenImage21TurboWorkflow(config, {
    ...params,
    width,
    height,
    seed,
  })
}

/**
 * Extract an explicit `<image>...</image>` or `[插图: ...]` cue from story text, or
 * clean raw roleplay text by stripping hidden think/HTML/MVU/code blocks.
 */
export function extractSceneTextFromMessage(rawMessage: string): string {
  const raw = String(rawMessage || '').trim()
  if (!raw) return ''

  // 1. Honor explicit image cue tags if the model/preset emitted one
  const tagMatch = /<(?:image|img_prompt|scene_image|插图)\b[^>]*>([\s\S]*?)<\/(?:image|img_prompt|scene_image|插图)>/i.exec(
    raw,
  )
  if (tagMatch?.[1]?.trim()) {
    return tagMatch[1].trim().slice(0, 600)
  }
  const bracketMatch = /[\[【](?:image|img|插图|画面)[:：]\s*([^\]】]{6,500})[\]】]/i.exec(raw)
  if (bracketMatch?.[1]?.trim()) {
    return bracketMatch[1].trim().slice(0, 600)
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
    .trim()

  if (!cleaned) return ''
  // Prefer up to ~380 chars of vivid narrative prose
  return cleaned.length > 380 ? `${cleaned.slice(0, 380)}…` : cleaned
}

/**
 * Compose the final illustration prompt from style prefix, character appearance anchor,
 * and scene description.
 */
export function composeIllustrationPrompt(input: {
  explicitPrompt?: string
  messageText?: string
  stylePrefix?: string
  appearancePrompt?: string
  cardName?: string
  includeCardAppearance?: boolean
}): { prompt: string; sceneSnippet: string } {
  const style = String(input.stylePrefix || '').trim()
  const appearance =
    input.includeCardAppearance !== false ? String(input.appearancePrompt || '').trim() : ''
  const explicit = String(input.explicitPrompt || '').trim()
  const scene = explicit || extractSceneTextFromMessage(input.messageText || '')

  const parts: string[] = []
  if (style) parts.push(style)
  if (appearance) {
    const label = input.cardName ? `角色「${input.cardName}」外貌特征：${appearance}` : appearance
    parts.push(label)
  }
  if (scene) parts.push(scene)

  const prompt = parts.join('；').trim() || '奇幻酒馆室内夜景，暖色灯光，精致二次元插画'
  const sceneSnippet = (scene || prompt).slice(0, 140)
  return { prompt, sceneSnippet }
}

/**
 * Strip non-story markup (think blocks, HTML/MVU directives, code fences) and split
 * an assistant message into clean selectable story paragraphs.
 */
export function splitStoryIntoParagraphs(rawMessage: string): string[] {
  const cleaned = String(rawMessage || '')
    .replace(/<(?:think|thinking|think_nya~?|analysis|cot)\b[^>]*>[\s\S]*?<\/(?:think|thinking|think_nya~?|analysis|cot)>/gi, '')
    .replace(/<(?:UpdateVariable|VariableInsert|VariableEdit|VariableDelete|JSONPatch|initvar|options|summary|recap|comment|status|Status_block|details|style|script)\b[^>]*>[\s\S]*?<\/(?:UpdateVariable|VariableInsert|VariableEdit|VariableDelete|JSONPatch|initvar|options|summary|recap|comment|status|Status_block|details|style|script)>/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/\{\{[^}]+\}\}/g, '')
    .replace(/\r\n/g, '\n')

  const rawBlocks = cleaned
    .split(/\n{1,}/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length >= 6)

  if (rawBlocks.length === 0) {
    const fallback = cleaned.replace(/\s+/g, ' ').trim()
    return fallback ? [fallback] : []
  }

  // Merge ultra-short standalone lines (<16 chars) with the next paragraph if there are many lines
  if (rawBlocks.length > 12) {
    const merged: string[] = []
    for (const block of rawBlocks) {
      if (merged.length > 0 && merged[merged.length - 1]!.length < 18) {
        merged[merged.length - 1] = `${merged[merged.length - 1]} ${block}`
      } else {
        merged.push(block)
      }
    }
    return merged.slice(0, 40)
  }
  return rawBlocks
}

/**
 * Split story text into exactly `panelCount` (4 or 9) storyboard panels for comic grids.
 */
export function buildStoryboardPanels(
  rawText: string,
  panelCount: 4 | 9,
): Array<{ index: number; prompt: string; caption: string }> {
  const paragraphs = splitStoryIntoParagraphs(rawText)
  // Also break into sentences if we have fewer paragraphs than panels
  let units: string[] = []
  if (paragraphs.length >= panelCount) {
    units = paragraphs
  } else {
    for (const p of paragraphs) {
      const sents = p
        .split(/(?<=[。！？!?…])/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 4)
      if (sents.length > 1) units.push(...sents)
      else units.push(p)
    }
  }

  if (units.length === 0) {
    units = ['场景全景交代环境与氛围', '主角登场与细微神态', '剧情互动与情绪推进', '特写定格留白']
  }

  const shotCues4 = ['远景建立场景氛围', '中景展现人物动作与互动', '近景捕捉表情与关键细节', '特写定格情绪高潮']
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
  ]
  const cues = panelCount === 9 ? shotCues9 : shotCues4

  const panels: Array<{ index: number; prompt: string; caption: string }> = []
  for (let i = 0; i < panelCount; i++) {
    let text = ''
    if (units.length >= panelCount) {
      const start = Math.floor((i * units.length) / panelCount)
      const end = Math.max(start + 1, Math.floor(((i + 1) * units.length) / panelCount))
      text = units.slice(start, end).join(' ').trim()
    } else {
      const srcIdx = Math.min(units.length - 1, Math.floor((i * units.length) / panelCount))
      text = units[srcIdx] || units[0]!
    }
    const cleanPrompt = text.length > 220 ? `${text.slice(0, 220)}…` : text
    const caption = text.length > 34 ? `${text.slice(0, 34)}…` : text
    panels.push({
      index: i + 1,
      prompt: `${cues[i]}：${cleanPrompt}`,
      caption,
    })
  }
  return panels
}

/**
 * Build a single-shot 2x2 (4-panel) or 3x3 (9-panel) manga page prompt for fast 1-pass rendering.
 */
export function buildSingleShotComicGridPrompt(
  panels: Array<{ index: number; prompt: string }>,
  panelCount: 4 | 9,
): string {
  const layout =
    panelCount === 9
      ? '九格漫画页（严格 3×3 等分九宫格分镜排版，白色分格线与清晰黑色画框，无多余文字乱码）'
      : '四格漫画页（严格 2×2 等分四宫格分镜排版，白色分格线与清晰黑色画框，无多余文字乱码）'
  const lines = panels.map((p) => `第${p.index}格：${p.prompt.slice(0, 90)}`)
  return `${layout}。统一角色外貌与精致日式漫画彩插画风。${lines.join('；')}`
}
