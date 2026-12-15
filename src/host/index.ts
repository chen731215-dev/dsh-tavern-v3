/**
 * Layer 3 — Cordis Host Plugin Entry (`dsh-tavern` v3.0.0).
 *
 * Ultra-thin composition shell:
 *   resolvePaths -> LibraryStore -> SessionStore -> registerPromptHooks (resilient)
 *                -> ctx.effect(() => registerRoutes(...)) (guaranteed!)
 */

import {
  ExtStore,
  LibraryStore,
  SessionStore,
  StCompatStore,
  appendPluginLog,
  resolvePaths,
  type TavernPaths,
} from '../storage/index'
import {
  registerPromptHooks,
  registerRequestPipelineHooks,
  registerSessionLifecycleHooks,
} from './prompt-hooks'
import { createTavernRequestHandler, registerRoutes } from './routes'
import { registerDshGo } from './dshgo'
import { TavernExtensionRegistry, type TavernHostExtensionApi } from './extension-registry'
import { registerLlmInterceptors } from './llm-interceptor'
import { RequestTraceStore } from './request-trace'

export { registerDshGo } from './dshgo'
export { detectSystemProxyUrl, fetchBufferWithSystemProxy, parseWindowsProxyServer } from '../storage/index'
export type {
  TavernHostExtEvent,
  TavernHostExtensionApi,
  TavernPromptProviderContext,
  TavernPromptProviderFn,
  TavernRequestTransformMeta,
  TavernRequestTransformerFn,
  TavernStreamTransformMeta,
  TavernStreamTransformerFn,
} from './extension-registry'
// Pure dsh-go view builders, exported for unit tests (no runtime side effects).
export {
  buildAuthorNoteTabView,
  buildCardsView,
  buildGreetingsView,
  buildMemoryTabView,
  buildPresetsTabView,
  buildSessionView,
  buildStripText,
  buildVarsView,
  buildWorldbooksTabView,
  clampText,
  fitViewBudget,
  flattenVariables,
  measureView,
  paginate,
  PANEL_BUDGET,
} from '../core/dshgo/index'

export const name = 'tavern'

/**
 * In Cordis 4.1 every key in `inject` is required.
 * Keep only `webServer` required here so `/api/tavern` routes ALWAYS mount;
 * optional services (`systemPrompt`, `dshHomePath`, `sessionPersistence`, `agentPresets`, `sessions`)
 * are probed dynamically via `ctx.get()` / `ctx.inject(['systemPrompt'], ...)`.
 */
export const inject = ['webServer'] as const

export interface TavernHostConfig {
  dshHome?: string
}

export interface CordisLikeContext {
  effect?: (callback: () => (() => void) | void, label?: string) => (() => void) | void
  inject?: (deps: string[], callback: (subCtx: CordisLikeContext) => void) => unknown
  get?: (name: string) => unknown
  provide?: (name: string, value: unknown) => (() => void) | void
  reflect?: {
    provide?: (name: string, value: unknown) => (() => void) | void
  }
  [key: string]: unknown
}

export interface TavernHostInstance {
  paths: TavernPaths
  libraryStore: LibraryStore
  sessionStore: SessionStore
  extStore: ExtStore
  stCompatStore: StCompatStore
  extensionApi: TavernHostExtensionApi
  requestHandler: ReturnType<typeof createTavernRequestHandler>
  dispose: () => void
}

/**
 * Construct and mount a complete Tavern host instance against a Cordis (or mock) context.
 * Convenient for unit and integration tests with tmpdir `dshHome` paths.
 */
export function createTavernHost(
  ctx: CordisLikeContext,
  config: TavernHostConfig = {},
): TavernHostInstance {
  const paths = resolvePaths(ctx, config.dshHome)
  const libraryStore = new LibraryStore(paths)
  const sessionStore = new SessionStore(paths)
  const extStore = new ExtStore(paths)
  const stCompatStore = new StCompatStore(paths)
  const requestTraceStore = new RequestTraceStore()
  const extensionRegistry = new TavernExtensionRegistry({
    ctx,
    paths,
    libraryStore,
    sessionStore,
    extStore,
  })
  const deps = {
    ctx,
    paths,
    libraryStore,
    sessionStore,
    extStore,
    stCompatStore,
    extensionRegistry,
    requestTraceStore,
  }
  const requestHandler = createTavernRequestHandler(deps)

  const disposers: Array<() => void> = [() => extensionRegistry.dispose()]

  // 0. Expose Cordis `tavern` service so sibling DSH plugins can consume `ctx.inject(['tavern'], ...)`
  try {
    const provideService = () => {
      if (typeof ctx.reflect?.provide === 'function') {
        const off = ctx.reflect.provide('tavern', extensionRegistry.publicApi)
        return typeof off === 'function' ? off : () => {}
      }
      if (typeof ctx.provide === 'function') {
        const off = ctx.provide('tavern', extensionRegistry.publicApi)
        return typeof off === 'function' ? off : () => {}
      }
      return () => {}
    }
    if (typeof ctx.effect === 'function') {
      const offSvc = ctx.effect(provideService, 'tavern.extension-service')
      if (typeof offSvc === 'function') disposers.push(offSvc)
    } else {
      disposers.push(provideService())
    }
  } catch (err) {
    appendPluginLog(paths, 'WARN', 'Optional Cordis tavern service provide skipped', err)
  }

  // 1. Prompt sections inside resilient shell (never blocks route registration)
  const mountPromptHooks = (targetCtx: CordisLikeContext) => {
    try {
      const disposeHooks = registerPromptHooks(targetCtx, {
        paths,
        libraryStore,
        sessionStore,
        extStore,
        extensionRegistry,
      })
      if (typeof targetCtx.effect === 'function') {
        try {
          const offHooks = targetCtx.effect(() => disposeHooks, 'tavern.prompt-hooks')
          if (typeof offHooks === 'function') disposers.push(offHooks)
          else disposers.push(disposeHooks)
        } catch (err) {
          appendPluginLog(paths, 'WARN', 'ctx.effect for prompt hooks failed; keeping direct disposer', err)
          disposers.push(disposeHooks)
        }
      } else {
        disposers.push(disposeHooks)
      }
    } catch (err) {
      appendPluginLog(paths, 'ERROR', 'Failed to initialize prompt hooks', err)
    }
  }

  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['systemPrompt'], (subCtx) => mountPromptHooks(subCtx))
    } catch (err) {
      appendPluginLog(paths, 'WARN', 'ctx.inject(systemPrompt) failed; falling back to direct hook mount', err)
      mountPromptHooks(ctx)
    }
  } else {
    mountPromptHooks(ctx)
  }

  // 2. Request-pipeline hooks (`system-prompt/assemble` isolation + `agent/request` sampling)
  //    MUST live on the root ctx: they are scope-filtered dispatches that the
  //    `systemPrompt` sub-injection is not guaranteed to observe.
  try {
    const disposePipeline = registerRequestPipelineHooks(ctx, { paths, libraryStore, sessionStore })
    if (typeof ctx.effect === 'function') {
      try {
        const offPipeline = ctx.effect(() => disposePipeline, 'tavern.request-pipeline-hooks')
        disposers.push(typeof offPipeline === 'function' ? offPipeline : disposePipeline)
      } catch (err) {
        appendPluginLog(paths, 'WARN', 'ctx.effect for request pipeline hooks failed; keeping direct disposer', err)
        disposers.push(disposePipeline)
      }
    } else {
      disposers.push(disposePipeline)
    }
  } catch (err) {
    appendPluginLog(paths, 'ERROR', 'Failed to initialize request pipeline hooks', err)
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
    })
    if (typeof ctx.effect === 'function') {
      try {
        const offLlm = ctx.effect(() => disposeLlm, 'tavern.llm-interceptors')
        disposers.push(typeof offLlm === 'function' ? offLlm : disposeLlm)
      } catch (err) {
        appendPluginLog(paths, 'WARN', 'ctx.effect for llm interceptors failed; keeping direct disposer', err)
        disposers.push(disposeLlm)
      }
    } else {
      disposers.push(disposeLlm)
    }
  } catch (err) {
    appendPluginLog(paths, 'ERROR', 'Failed to initialize llm interceptors', err)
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
    })
    if (typeof ctx.effect === 'function') {
      try {
        const offLifecycle = ctx.effect(() => disposeLifecycle, 'tavern.lifecycle-hooks')
        if (typeof offLifecycle === 'function') disposers.push(offLifecycle)
        else disposers.push(disposeLifecycle)
      } catch (err) {
        appendPluginLog(paths, 'WARN', 'ctx.effect for lifecycle hooks failed; keeping direct disposer', err)
        disposers.push(disposeLifecycle)
      }
    } else {
      disposers.push(disposeLifecycle)
    }
  } catch (err) {
    appendPluginLog(paths, 'ERROR', 'Failed to initialize session lifecycle hooks', err)
  }

  // 4. Guaranteed `/api/tavern` prefix route registration owned by Cordis effect lifecycle
  const registerAndTrackRoutes = () => registerRoutes(ctx, deps)
  if (typeof ctx.effect === 'function') {
    const offEffect = ctx.effect(registerAndTrackRoutes, 'tavern.routes')
    if (typeof offEffect === 'function') {
      disposers.push(offEffect)
    }
  } else {
    disposers.push(registerAndTrackRoutes())
  }

  // 5. dsh-go native adapter (dormant unless the host provides the `dshGo` bridge).
  //    Resilient: any failure here only logs; routes & web client are unaffected.
  try {
    const offDshGo = registerDshGo(ctx, { paths, libraryStore, sessionStore })
    disposers.push(offDshGo)
  } catch (err) {
    appendPluginLog(paths, 'WARN', 'dshGo adapter registration failed; web UI unaffected', err)
  }

  const dispose = () => {
    while (disposers.length > 0) {
      const fn = disposers.pop()
      try {
        fn?.()
      } catch {
        // ignore disposal errors
      }
    }
  }

  return {
    paths,
    libraryStore,
    sessionStore,
    extStore,
    stCompatStore,
    extensionApi: extensionRegistry.publicApi,
    requestHandler,
    dispose,
  }
}

/** Standard Cordis Host plugin entrypoint. */
export function apply(ctx: CordisLikeContext, config: TavernHostConfig = {}): void {
  createTavernHost(ctx, config)
}
