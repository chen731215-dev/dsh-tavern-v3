/**
 * Layer 1 (Pure) — Extended Local ComfyUI Workflows:
 *  - Qwen-Image 2.1 Standard (25-step higher-precision anatomy & composition)
 *  - Qwen-Image 2.1 Turbo Image Edit (surgical local repair / modification via reference image)
 *  - Wan 2.2 TI2V-5B Video Generation (unified I2V + T2V, 24 fps MP4, fp8_e4m3fn optimized for 16GB VRAM)
 */

import type { ComfyUiConfig } from './types'

export const QWEN_IMAGE_21_TURBO_SIGMAS =
  '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0'

export const DEFAULT_WAN_NEGATIVE_PROMPT =
  '色调艳丽，过曝，静态，细节模糊不清，字幕，静止，整体发灰，最差质量，低质量，残缺，多余的手指，畸形的，毁容的，肢体融合'

export function clampImageDimension(value: unknown, fallback = 1024): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(512, Math.min(2048, Math.round(n / 64) * 64))
}

export function normalizeSeed(value: unknown): number {
  const n = Number(value)
  if (Number.isFinite(n) && n >= 0) {
    return Math.floor(n) % 2147483647
  }
  return Math.floor(Math.random() * 2147483646) + 1
}

export function clampStandardSteps(value: unknown, fallback = 25): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(8, Math.min(50, Math.round(n)))
}

export function clampEditResolution(value: unknown, fallback = 768): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  if (n <= 0) return 0
  return Math.max(512, Math.min(1536, Math.round(n / 32) * 32))
}

export function clampVideoDimension(value: unknown, fallback = 512): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(384, Math.min(1280, Math.round(n / 32) * 32))
}

/**
 * Wan 2.2 temporal latent expects frame counts of `4k + 1` (e.g. 25, 33, 49, 65, 81, 121).
 */
export function clampVideoFrames(value: unknown, fallback = 49): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const bounded = Math.max(17, Math.min(121, Math.round(n)))
  const k = Math.max(4, Math.round((bounded - 1) / 4))
  return k * 4 + 1
}

export function clampVideoSteps(value: unknown, fallback = 16): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(6, Math.min(40, Math.round(n)))
}

export function clampVideoFps(value: unknown, fallback = 24): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(8, Math.min(30, Math.round(n)))
}

/**
 * Build the verified 9-node ComfyUI API workflow for Qwen-Image 2.1 Standard (non-Turbo, 25 steps).
 */
export function buildQwenImage21StandardWorkflow(
  config: Pick<ComfyUiConfig, 'standardUnetName' | 'standardSteps' | 'clipName' | 'vaeName'>,
  params: {
    prompt: string
    negativePrompt: string
    width: number
    height: number
    seed: number
    steps?: number
    filenamePrefix?: string
  },
): Record<string, unknown> {
  const width = clampImageDimension(params.width, 832)
  const height = clampImageDimension(params.height, 1216)
  const resolution = Math.max(width, height)
  const seed = normalizeSeed(params.seed)
  const steps = clampStandardSteps(params.steps ?? config.standardSteps, 25)
  const filenamePrefix = params.filenamePrefix || 'dsh_tavern_std'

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
  }
}

/**
 * Build the verified 13-node ComfyUI API workflow for Qwen-Image 2.1 Turbo Image Edit.
 * Reuses the exact same 3 Turbo weights with `LoadImage` spliced into `TextEncodeQwenImage21`.
 */
export function buildQwenImage21EditWorkflow(
  config: Pick<ComfyUiConfig, 'unetName' | 'clipName' | 'vaeName' | 'editResolution'>,
  params: {
    inputImageName: string
    prompt: string
    negativePrompt?: string
    resolution?: number
    seed: number
    filenamePrefix?: string
  },
): Record<string, unknown> {
  const resolution = clampEditResolution(params.resolution ?? config.editResolution, 768)
  const seed = normalizeSeed(params.seed)
  const filenamePrefix = params.filenamePrefix || 'dsh_tavern_edit'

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
  }
}

/**
 * Build the verified ComfyUI API workflow for Wan 2.2 TI2V-5B (both I2V & T2V).
 * When `inputImageName` is provided, binds `LoadImage` into `Wan22ImageToVideoLatent.start_image`.
 */
export function buildWan22Ti2v5bWorkflow(
  config: Pick<
    ComfyUiConfig,
    | 'videoUnetName'
    | 'videoClipName'
    | 'videoVaeName'
    | 'videoWeightDtype'
    | 'videoWidth'
    | 'videoHeight'
    | 'videoFrames'
    | 'videoSteps'
    | 'videoFps'
  >,
  params: {
    prompt: string
    negativePrompt?: string
    inputImageName?: string
    width?: number
    height?: number
    frames?: number
    steps?: number
    fps?: number
    seed: number
    filenamePrefix?: string
  },
): Record<string, unknown> {
  const width = clampVideoDimension(params.width ?? config.videoWidth, 512)
  const height = clampVideoDimension(params.height ?? config.videoHeight, 512)
  const frames = clampVideoFrames(params.frames ?? config.videoFrames, 49)
  const steps = clampVideoSteps(params.steps ?? config.videoSteps, 16)
  const fps = clampVideoFps(params.fps ?? config.videoFps, 24)
  const seed = normalizeSeed(params.seed)
  const filenamePrefix = params.filenamePrefix || 'video/dsh_tavern_wan22'
  const weightDtype = config.videoWeightDtype === 'default' ? 'default' : 'fp8_e4m3fn'

  const latentInputs: Record<string, unknown> = {
    vae: ['4', 0],
    width,
    height,
    length: frames,
    batch_size: 1,
  }

  const graph: Record<string, unknown> = {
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
  }

  if (params.inputImageName && params.inputImageName.trim()) {
    graph['5'] = {
      class_type: 'LoadImage',
      inputs: {
        image: params.inputImageName.trim(),
      },
    }
    latentInputs.start_image = ['5', 0]
  }

  return graph
}
