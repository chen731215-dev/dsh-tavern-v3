/**
 * dsh-tavern v3.0.0 — Thin Client Entrypoint.
 * Registers 5 native DSH 0.2.2-rc.5 surfaces and 1 rAF-coalesced message observer.
 */

import { Component, useState, type ComponentType, type ReactNode } from 'react'
import { api } from './api'
import { IconTavern } from './components/Icons'
import { ToastHost } from './components/ui'
import { startTavernObserver } from './renderer/observer'
import { GalleryMediaPreviewModal } from './session/GalleryMediaPreviewModal'
import { HeroLauncher } from './session/HeroLauncher'
import { IllustrationStudioModal } from './session/IllustrationStudioModal'
import { RightSidebarTab } from './session/RightSidebarTab'
import { SessionBindingModal, SessionHeaderChip } from './session/SessionHeaderChip'
import { tavernStore, useTavernStore } from './store'
import tavernCss from './styles/index'
import { TavernSettingsEntry, TavernWorkspace } from './workspace/TavernWorkspace'

const STYLE_ID = 'dsh-tavern-v3-style'
const PANEL_ID = 'tavern'
const RIGHT_TAB_ID = 'dsh-tavern/inspector'
const RIGHT_TAB_KIND = 'tavern'

interface ClientContextLike {
  slots: {
    inject: (slotName: string, fn: () => unknown) => (() => void) | void
    register: (opts: Record<string, unknown>, comp: ComponentType<any>) => (() => void) | void
  }
  get?: (name: string) => unknown
  inject?: (deps: string[], fn: (subCtx: ClientContextLike) => void) => void
  effect: (fn: () => (() => void) | void, label?: string) => void
}

class SlotBoundary extends Component<{ label: string; children: ReactNode }, { error: string | null }> {
  state: { error: string | null } = { error: null }
  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="tv3-banner tv3-banner-warn" style={{ margin: 8 }}>
          <span>酒馆模块 ({this.props.label}) 渲染异常：{this.state.error}</span>
        </div>
      )
    }
    return this.props.children
  }
}

function guard<P extends Record<string, unknown>>(Comp: ComponentType<P>, label: string): ComponentType<P> {
  return function GuardedSlot(props: P) {
    return (
      <SlotBoundary label={label}>
        <Comp {...props} />
      </SlotBoundary>
    )
  }
}

const TavernNavIcon = ({ size = 18 }: { size?: number; active?: boolean }) => <IconTavern size={size} />
const TavernGuideIcon = ({ size = 20 }: { size?: number }) => <IconTavern size={size} />

function TavernRootOverlay() {
  const store = useTavernStore()
  const [rerolling, setRerolling] = useState(false)
  const preview = store.mediaPreview

  return (
    <>
      {store.bindingModalSessionId && (
        <SessionBindingModal
          sessionId={store.bindingModalSessionId}
          onClose={() => tavernStore.closeBindingModal()}
        />
      )}
      {store.illustrateStudio && (
        <IllustrationStudioModal
          request={store.illustrateStudio}
          onClose={() => tavernStore.closeIllustrateStudio()}
        />
      )}
      {preview && (
        <GalleryMediaPreviewModal
          sessionId={preview.sessionId}
          item={preview.item}
          initialPanel={preview.initialPanel ?? 'none'}
          comfy={store.bootstrap?.config.comfyui}
          busy={rerolling}
          onClose={() => tavernStore.closeMediaPreview()}
          onSelectItem={(next) =>
            tavernStore.openMediaPreview({
              sessionId: preview.sessionId,
              item: next,
              initialPanel: 'none',
            })
          }
          onDelete={async (item) => {
            try {
              const res = await api.deleteSessionGalleryImage(preview.sessionId, item.id)
              tavernStore.setGalleryImages(preview.sessionId, res.images)
              tavernStore.closeMediaPreview()
              tavernStore.toast('已删除', 'ok')
            } catch (err) {
              tavernStore.toast(err instanceof Error ? err.message : '删除失败', 'err')
            }
          }}
          onReroll={(item) => {
            setRerolling(true)
            void api
              .generateComfyUiImage({
                sessionId: preview.sessionId,
                prompt: item.messageSnippet || item.prompt,
                messageSig: item.messageSig,
                width: item.width,
                height: item.height,
              })
              .then((res) => {
                tavernStore.prependGalleryImage(preview.sessionId, res.image)
                tavernStore.openMediaPreview({
                  sessionId: preview.sessionId,
                  item: res.image,
                  initialPanel: 'none',
                })
                tavernStore.toast(`重画完成（耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`, 'ok')
              })
              .catch((err) => {
                tavernStore.toast(err instanceof Error ? err.message : '重画失败', 'err')
              })
              .finally(() => setRerolling(false))
          }}
        />
      )}
      <ToastHost toasts={store.toasts} onDismiss={(id) => tavernStore.dismissToast(id)} />
    </>
  )
}

export const name = 'dsh-tavern'
export const inject = ['slots']

export function apply(ctx: ClientContextLike): void {
  const safeGet = <T,>(svc: string): T | undefined => {
    try {
      return typeof ctx.get === 'function' ? (ctx.get(svc) as T | undefined) : undefined
    } catch {
      return undefined
    }
  }

  tavernStore.setHostBridge({
    openWorkspaceTab: (tab, rulesSub) => {
      if (tab) tavernStore.setWorkspaceTab(tab, rulesSub)
      else if (rulesSub) tavernStore.setRulesSubTab(rulesSub)
      try {
        safeGet<{ selectPanel?: (id: string | null) => void }>('layout')?.selectPanel?.(PANEL_ID)
      } catch {
        // Optional service
      }
    },
    openConversation: () => {
      try {
        safeGet<{ selectPanel?: (id: string | null) => void }>('layout')?.selectPanel?.(null)
      } catch {
        // Optional service
      }
    },
    openRightSidebar: () => {
      try {
        safeGet<{ openTab?: (kind: string) => void }>('sidebarRight')?.openTab?.(RIGHT_TAB_KIND)
      } catch {
        // Optional service
      }
    },
  })

  // Inject scoped stylesheet into <head> with clean teardown
  ctx.effect(() => {
    if (typeof document === 'undefined' || !document.head) return
    let styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null
    if (!styleEl) {
      styleEl = document.createElement('style')
      styleEl.id = STYLE_ID
      document.head.appendChild(styleEl)
    }
    styleEl.textContent = tavernCss
    return () => {
      styleEl?.remove()
    }
  }, 'dsh-tavern: stylesheet')

  const GuardedNavIcon = guard(TavernNavIcon, 'NavIcon')
  const GuardedWorkspace = guard(TavernWorkspace, 'Workspace')
  const GuardedSettings = guard(TavernSettingsEntry, 'Settings')
  const GuardedChip = guard(SessionHeaderChip, 'SessionHeaderChip')
  const GuardedHero = guard(HeroLauncher, 'HeroLauncher')
  const GuardedRightTab = guard(RightSidebarTab, 'RightSidebarTab')
  const GuardedOverlay = guard(TavernRootOverlay, 'Overlay')

  // 0. Root overlay: single ToastHost + SessionBindingModal reachable from any slot
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register({ name: 'shell.overlay', id: 'tavern-overlay', order: 50 }, GuardedOverlay),
  )

  // 1. Left sidebar entry + Full-page Workspace
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, GuardedWorkspace))
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 25, label: () => '酒馆' }, GuardedNavIcon),
  )

  // 2. Settings summary card + icon
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({ name: 'settings.section', id: PANEL_ID, order: 50, label: () => '酒馆' }, GuardedSettings),
  )
  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({ name: 'settings.section.icon', id: PANEL_ID }, GuardedNavIcon),
  )

  // 3. Conversation header chip & 4. Blank-session greeting launcher
  // 这两个聊天页槽位会被 dsh-go 原生「插件」弹层拉去构建网页岛（首岛 ~200MB、
  // 冷开 1–3 秒）。弹层提速不改这里（网页版需要它们），而是在主机侧
  // `$DSH_HOME/dsh-go/ui.json` 的 plugins.seats 把 dsh-tavern 的这些槽位设为
  // hidden——只影响 App 弹层是否建岛，不影响网页版本身渲染胶囊/启动条。
  ctx.slots.inject('conversation.session.header.actions', () =>
    ctx.slots.register({ name: 'conversation.session.header.actions', id: 'tavern-chip', order: 10 }, GuardedChip),
  )
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register({ name: 'conversation.input.dock', id: 'tavern-hero', order: 5 }, GuardedHero),
  )

  // 5. Optional Right Sidebar Inspector tab
  const registerRightTab = (subCtx: ClientContextLike) => {
    const tabsSvc = subCtx.get?.('sidebarRightTabs') as { register?: (d: Record<string, unknown>) => (() => void) | void } | undefined
    if (tabsSvc?.register) {
      subCtx.effect(
        () =>
          tabsSvc.register?.({
            id: RIGHT_TAB_ID,
            kind: RIGHT_TAB_KIND,
            priority: 'extension',
            title: () => '酒馆状态',
            guide: [
              {
                id: 'tavern-inspector',
                order: 60,
                title: () => '酒馆状态与变量',
                description: () => '实时查看与编辑本会话的 MUV/ERA 变量表、本轮变化、开场白与记忆总结。',
                icon: TavernGuideIcon,
              },
            ],
          }),
        'dsh-tavern: right-sidebar-tab-type',
      )
    }
    subCtx.slots.inject('sidebar.right.pane.tab', () =>
      subCtx.slots.register({ name: 'sidebar.right.pane.tab', key: RIGHT_TAB_ID }, GuardedRightTab),
    )
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sidebarRightTabs'], registerRightTab)
  } else if (safeGet('sidebarRightTabs')) {
    registerRightTab(ctx)
  }

  // Single rAF-coalesced message observer
  ctx.effect(() => startTavernObserver(), 'dsh-tavern: message-observer')
}
