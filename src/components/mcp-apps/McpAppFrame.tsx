import { createPortal } from 'react-dom'
import type { WebviewTag } from 'electron'
import { useLocaleStore, resolveLocale } from '@/stores/locale-store'
import { appChatTab, clearAppContext, queueAppMessage, updateAppContext } from '@/stores/mcp-app-context'
import { bindFile } from './file-bridge'
import type { AppFile } from '@/lib/mcp-app-queries'
import { openWorkspaceFilePreview } from '@/lib/workspace-file-preview'
import { useEditorStore } from '@/stores/editor-store'
import { useTabsStore } from '@/stores/tabs-store'
import { useProjectStore } from '@/stores/project-store'
import { canOpenApps, routeAppLink } from '@/lib/mcp-app-navigation'
import { Z_FULL_PAGE } from '@/lib/z-index'
import { Button } from '@/components/ui/button'
import { Minimize2 } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useContext, useId, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import { useMotionValue, useMotionValueEvent } from 'motion/react'
import { TitlebarClearanceContext } from '@/components/app-shell/TitlebarRow'
import {
  AppBridge,
  PostMessageTransport,
  type McpUiHostContext,
  type McpUiStyles,
} from '@modelcontextprotocol/ext-apps/app-bridge'
import { z } from 'zod'
import { ContentBlockSchema } from '@modelcontextprotocol/sdk/types.js'
import type { CallToolRequest, CallToolResult, ContentBlock } from '@modelcontextprotocol/sdk/types.js'
import {
  appThemeMessage,
  buildHtmlRenderDocument,
  STORAGE_LOST_MESSAGE,
  type HtmlRenderTheme,
} from '@shared/html-render'
import type { AppCsp } from '@shared/mcp-apps'
import { useHtmlRenderTheme } from '@/hooks/useHtmlRenderTheme'
import { TraceLine } from '@/components/ui/trace'
import { cn } from '@/lib/utils'
import { AppLoading } from './AppIcon'
import { openExternalUrl } from '@/lib/open-external'
import { isNativeApp } from '@/lib/native'
import { version } from '../../../package.json'

import { toolNotifications } from './tool-notifications'
import { outcomeFromToolResult, registerAppCallTarget } from './app-calls'
import { APP_FRAME_SANDBOX, ManagedAppFrame, type AppSurface } from './app-surface'
import { ManagedMcpWebview } from './webview-host'
import { WebviewAppTransport } from './webview-transport'
import { useLatest } from '@/hooks/useLatest'

export interface FrameContent {
  /** Catalog id of the app, for its logo and name in the loading view and composer chips. */
  appId?: string
  /** The user's own app, which keeps its data in the page's storage. A browser window cannot keep it. */
  keepsOwnData?: boolean
  /** Stable storage partition across reloads of one chat's Creator preview. */
  storageId?: string
  file?: AppFile
  path?: string
  nodeId?: string
  chatId?: number
  editorTabId?: string
  modes?: string[]
  toolCallId: string
  html: string
  csp?: AppCsp
  input: Record<string, unknown>
  result?: CallToolResult
  /** The arguments are still being written: `input` is the partial JSON parsed so far. */
  inputPartial?: boolean
  callTool: (params: CallToolRequest['params']) => Promise<CallToolResult>
}
type FrameMount = {
  location: 'inline' | 'thread' | 'global' | 'file' | 'fullscreen'
  displayMode: NonNullable<McpUiHostContext['displayMode']>
}
const inlineMount: FrameMount = { location: 'inline', displayMode: 'inline' }

function hostContext(
  theme: HtmlRenderTheme,
  mount: FrameMount,
  locale: string,
  content: FrameContent,
  insetLeft?: number,
): McpUiHostContext {
  return {
    theme: theme.appearance,
    styles: {
      variables: {
        '--color-background-primary': theme.variables['--background'],
        '--color-background-secondary': theme.variables['--muted'],
        '--color-text-primary': theme.variables['--foreground'],
        '--color-text-secondary': theme.variables['--muted-foreground'],
        '--color-border-primary': theme.variables['--border'],
        '--font-sans': theme.variables['--font-sans'],
        '--font-mono': theme.variables['--font-mono'],
      } as McpUiStyles,
    },
    displayMode: mount.displayMode,
    availableDisplayModes: (content.modes ?? ['inline']).filter(
      (m): m is 'inline' | 'fullscreen' => m === 'inline' || m === 'fullscreen',
    ),
    ...(content.path && { 'openai/deepLink': { url: content.path } }),
    // Identifies an unsent thread draft tab so side-panel apps can bind and receive
    // wakes before a DB chatId exists, and detect promotion when chatId arrives (null).
    ...(mount.location === 'thread' && {
      'operon/draftSession': content.chatId == null ? (content.editorTabId ?? null) : null,
    }),
    // Covers only the top row (the host's sidebar toggle), so apps pad their header, not the whole page.
    ...(insetLeft !== undefined && { safeAreaInsets: { top: 0, right: 0, bottom: 0, left: insetLeft } }),
    platform: isNativeApp() ? 'mobile' : __APP_TARGET__ === 'web' ? 'web' : 'desktop',
    locale,
  }
}

export default function McpAppFrame({
  content,
  title,
  mount: requestedMount = inlineMount,
  isActive = true,
  onPreview,
  onDelivered,
}: {
  content: FrameContent
  title: string
  mount?: FrameMount
  /** False when hosted in an inactive/collapsed side-panel tab; parks the app's view. */
  isActive?: boolean
  onPreview?: (view: WebviewTag | null) => void
  /** Called once the view has been sent a call's input and result (or partial input). */
  onDelivered?: (toolCallId: string) => void
}) {
  const intl = useIntl()
  const { location, displayMode } = requestedMount
  const mount = useMemo(() => ({ location, displayMode }), [location, displayMode])
  // Apps outside the chat flow live in a surface over the page: a webview on the desktop, a sandboxed
  // iframe in a browser. Cards in the chat flow scroll with it, so theirs stays in the React tree.
  const overlay = mount.location !== 'inline'
  const unsupported = overlay && !canOpenApps()
  const webviewInstanceId = useId()
  const locale = useLocaleStore((s) => resolveLocale(s.localeOverride))
  const [full, setFull] = useState(false)
  const [surface] = useState(() => {
    const element = document.createElement('div')
    element.className = 'relative h-full w-full'
    return element
  })
  const slot = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const expanded = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<AppSurface | null>(null)
  const webviewTransportRef = useRef<WebviewAppTransport | null>(null)
  const [storageLost, setStorageLost] = useState(false)
  useLayoutEffect(() => {
    if (overlay) return
    const target = full ? expanded.current : slot.current
    if (!target) return
    if (full) dialog.current?.showModal()
    // Chromium's atomic move keeps the nested browsing context and unsaved edits alive.
    if (surface.parentElement !== target) {
      if (surface.isConnected && 'moveBefore' in target)
        (target as HTMLElement & { moveBefore(node: Node, ref: Node | null): void }).moveBefore(surface, null)
      else target.appendChild(surface)
    }
    if (!full) dialog.current?.close()
    else dialog.current?.querySelector('button')?.focus()
  }, [full, surface, overlay])
  useEffect(() => {
    if (!full) return
    const close = () => setFull(false)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    if (!window.electronAPI?.onAppEscape) window.addEventListener('keydown', onKey, true)
    const dispose = window.electronAPI?.onAppEscape?.(close)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      dispose?.()
    }
  }, [full])
  const frame = useRef<HTMLIFrameElement>(null)
  const bridge = useRef<AppBridge | null>(null)
  const theme = useHtmlRenderTheme()
  const [initialized, setInitialized] = useState<AppBridge | null>(null)
  const currentRef = useLatest(content)
  const titleRef = useLatest(title)
  const deliveredRef = useLatest(onDelivered)
  const { html, csp } = content
  const latestRef = useLatest(theme)
  const clearance = useContext(TitlebarClearanceContext)
  const fallbackClearance = useMotionValue(0)
  const [insetLeft, setInsetLeft] = useState(() => Math.round(clearance?.get() ?? 0))
  const insetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useMotionValueEvent(clearance ?? fallbackClearance, 'change', (value) => {
    if (!clearance) return
    const next = Math.round(value)
    clearTimeout(insetTimer.current)
    insetTimer.current = setTimeout(() => setInsetLeft(next), 80)
  })
  useEffect(() => () => clearTimeout(insetTimer.current), [])
  const safeInsetLeft = mount.location === 'global' && !full ? insetLeft : undefined
  const context = hostContext(
    theme,
    { ...mount, displayMode: full ? 'fullscreen' : displayMode },
    locale,
    content,
    safeInsetLeft,
  )
  const contextRef = useLatest(context)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string>()
  const [attempt, retry] = useState(0)
  const [height, setHeight] = useState(490)
  const activeRef = useLatest(isActive)
  const fullRef = useLatest(full)
  const lastModelContextRef = useRef<{ blocks: readonly ContentBlock[]; structured: unknown } | null>(null)
  // The Apps page and files have no conversation beside them; a side panel always does, even
  // when it was opened before one existed.
  const canFeedChatContext = (location: FrameMount['location'], c: FrameContent) =>
    location === 'thread' || (location === 'inline' && (c.chatId != null || c.editorTabId != null))
  // Read by `appChatTab`; subscribed so a side panel without its own chat follows the one on the left.
  useTabsStore((s) => s.coordinator)
  const contextTabId = useEditorStore(() =>
    canFeedChatContext(mount.location, content)
      ? appChatTab(content.chatId, content.nodeId, content.editorTabId)?.id
      : undefined,
  )
  useEffect(() => {
    if (unsupported) return
    if (!overlay && !frame.current?.contentWindow) return
    let live = true
    let started = false
    let registeredDocId: string | undefined
    // Only a new document restarts the app; the file it opened with is read once.
    const { file } = currentRef.current
    const hasUserActivation = (requireFocus: boolean): boolean => {
      const view = overlay ? surfaceRef.current?.view : frame.current
      const focused = !requireFocus || document.activeElement === view
      return focused && (webviewTransportRef.current?.isUserActive === true || !!navigator.userActivation?.isActive)
    }
    const host = new AppBridge(
      null,
      { name: 'Operon', version },
      {
        ...(file && { serverResources: {} }),
        serverTools: {},
        openLinks: {},
        message: { text: {} },
        updateModelContext: { text: {} },
        experimental: { 'openai/message': {}, 'openai/modelContext': {}, 'openai/resource': {}, 'openai/files': {} },
      },
      { hostContext: contextRef.current },
    )
    const releaseFile = file && bindFile(host, file)
    host.setRequestHandler(
      z.object({ method: z.literal('openai/files/open'), params: z.object({ path: z.string() }) }),
      async ({ params }) => {
        const scope = useTabsStore.getState().coordinator
        const root = file?.root ?? (scope ? scope.cwd : useProjectStore.getState().getActiveWorkspace()?.worktreePath)
        if (
          !root ||
          !params.path.startsWith(root.replace(/\/$/, '') + '/') ||
          params.path.split('/').includes('..') ||
          !hasUserActivation(false)
        )
          throw Error('File unavailable')
        openWorkspaceFilePreview(params.path, { rootPath: root })
        return {}
      },
    )
    bridge.current = host
    const fail = (cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : 'App unavailable')
    }
    setError(undefined)
    setLoaded(false)
    setStorageLost(false)
    setInitialized(null)
    // The view's script is inline, so it connects as soon as it runs; silence means it is broken.
    const timeout = setTimeout(() => fail(Error("The app didn't start")), 20000)
    host.oncalltool = (params) => currentRef.current.callTool(params)
    host.onupdatemodelcontext = async (params) => {
      const c = currentRef.current
      if (!live || !canFeedChatContext(mount.location, c)) return {}
      const blocks = params.content ?? []
      lastModelContextRef.current = { blocks, structured: params.structuredContent }
      if (!activeRef.current) return {}
      const tab = appChatTab(c.chatId, c.nodeId, c.editorTabId)
      if (!tab) return {}
      updateAppContext(tab.id, webviewInstanceId, blocks, params.structuredContent, {
        appId: c.appId,
        nodeId: c.nodeId,
        appTitle: titleRef.current,
      })
      return {}
    }
    // The upstream ui/message schema strips extension fields on params. Validate the
    // content and the OpenAI message options together before deciding whether to send.
    host.setRequestHandler(
      z.object({
        method: z.literal('ui/message'),
        params: z.object({
          role: z.literal('user'),
          content: z.array(ContentBlockSchema),
          _meta: z
            .object({
              'openai/message': z
                .object({ target: z.enum(['new', 'active']).optional(), send: z.boolean().optional() })
                .optional(),
            })
            .optional(),
        }),
      }),
      async ({ params }) => {
        if (!hasUserActivation(true)) return { isError: true }
        const text = params.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
        await queueAppMessage(
          text,
          params._meta?.['openai/message'],
          currentRef.current.chatId,
          currentRef.current.nodeId,
          currentRef.current.editorTabId,
        )
        return {}
      },
    )
    let lastOpen = 0
    host.onopenlink = async ({ url }) => {
      const link = new URL(url)
      if (
        !['https:', 'http:', 'operon:'].includes(link.protocol) ||
        !hasUserActivation(true) ||
        Date.now() - lastOpen < 1000
      )
        return { isError: true }
      lastOpen = Date.now()
      if (link.protocol === 'operon:') {
        await routeAppLink(link.href, currentRef.current.nodeId, currentRef.current.chatId)
      } else openExternalUrl(link.href)
      return {}
    }
    host.onrequestdisplaymode = async ({ mode }) => {
      if (!contextRef.current.availableDisplayModes?.includes(mode))
        return { mode: contextRef.current.displayMode ?? 'inline' }
      setFull(mode === 'fullscreen')
      return { mode }
    }
    host.onsizechange = ({ height: h }) => {
      if (!live || typeof h !== 'number' || !Number.isFinite(h)) return
      if (!overlay && frame.current && frame.current.getBoundingClientRect().width <= 0) return
      setHeight(Math.min(1400, Math.max(80, Math.ceil(h))))
    }
    host.oninitialized = () => {
      clearTimeout(timeout)
      started = true
      if (live) setInitialized(host)
    }

    const show = (managed: AppSurface) => {
      surfaceRef.current = managed
      managed.setFullscreen(fullRef.current)
      managed.setVisible(fullRef.current || activeRef.current)
      const rect = (fullRef.current ? expanded.current : slot.current)?.getBoundingClientRect()
      if (rect) managed.setBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
    }
    // PostMessageTransport checks event.source against target and sends to the opaque origin using "*".
    // srcdoc inherits the embedding document's CSP. A future shell CSP must also allow the
    // resource/frame domains approved here or the intersection will block nested editors.
    const startFrame = (view: HTMLIFrameElement, storageShim: boolean) =>
      host
        .connect(new PostMessageTransport(view.contentWindow!, view.contentWindow!))
        .then(() => {
          if (!live) return
          view.srcdoc = buildHtmlRenderDocument(html, latestRef.current, { appCsp: csp ?? {}, storageShim })
          setLoaded(true)
        })
        .catch(fail)
    const onStorageLost = (event: MessageEvent) => {
      const view = surfaceRef.current?.view
      if (!(view instanceof HTMLIFrameElement) || event.source !== view.contentWindow) return
      if (event.data?.type === STORAGE_LOST_MESSAGE) setStorageLost(true)
    }

    if (overlay && window.electronAPI?.mcpApp) {
      const mcpApi = window.electronAPI.mcpApp
      const renderedDoc = buildHtmlRenderDocument(html, latestRef.current, { appCsp: csp ?? {}, webMcp: true })
      void mcpApi
        .registerDocument({ appId: currentRef.current.storageId ?? currentRef.current.appId, html: renderedDoc, csp })
        .then(async ({ docId, partition, hostUrl, contentOrigin }) => {
          registeredDocId = docId
          if (!live) {
            void mcpApi.unregisterDocument(docId)
            return
          }
          const managed = new ManagedMcpWebview({
            instanceId: `${webviewInstanceId}:${attempt}`,
            partition,
            hostUrl,
            colorScheme: latestRef.current.appearance,
            exposeToCdp: mount.location === 'thread' && currentRef.current.chatId != null,
            meta: {
              owner: currentRef.current.chatId != null ? String(currentRef.current.chatId) : undefined,
              appId: currentRef.current.appId,
              title: titleRef.current,
              url: `${contentOrigin}/${docId}`,
            },
          })
          show(managed)
          const transport = new WebviewAppTransport(managed.webview, {
            onFrameLoaded: () => transport.sendRaw(appThemeMessage(latestRef.current)),
          })
          webviewTransportRef.current = transport
          await host.connect(transport)
          if (!live) return
          transport.startApp()
          setLoaded(true)
        })
        .catch(fail)
    } else if (overlay) {
      const managed = new ManagedAppFrame(
        `${webviewInstanceId}:${attempt}`,
        titleRef.current,
        latestRef.current.appearance,
      )
      const view = managed.frame
      view.addEventListener('load', () => view.contentWindow?.postMessage(appThemeMessage(latestRef.current), '*'))
      window.addEventListener('message', onStorageLost)
      show(managed)
      void startFrame(view, true)
    } else {
      void startFrame(frame.current!, false)
    }

    return () => {
      clearTimeout(timeout)
      live = false
      lastModelContextRef.current = null
      bridge.current = null
      webviewTransportRef.current = null
      clearAppContext(webviewInstanceId)
      window.removeEventListener('message', onStorageLost)
      const managed = surfaceRef.current
      surfaceRef.current = null
      const close = () => {
        releaseFile?.()
        managed?.dispose()
        if (registeredDocId) {
          void window.electronAPI?.mcpApp?.unregisterDocument(registeredDocId)
        }
        void host.close()
      }
      if (!file || !managed || !started) return close()
      // An app saves a moment after each edit. Let it write the last one before its view goes away.
      managed.retire()
      void host
        .teardownResource({}, { timeout: 3000 })
        .catch(() => {})
        .then(close)
    }
  }, [
    html,
    csp,
    attempt,
    mount,
    overlay,
    unsupported,
    webviewInstanceId,
    currentRef,
    contextRef,
    activeRef,
    titleRef,
    fullRef,
    latestRef,
  ])
  useEffect(() => {
    if (!isActive || !contextTabId) return
    const c = currentRef.current
    const last = lastModelContextRef.current
    if (last) {
      updateAppContext(contextTabId, webviewInstanceId, last.blocks, last.structured, {
        appId: c.appId,
        nodeId: c.nodeId,
        appTitle: titleRef.current,
      })
    }
    return () => clearAppContext(webviewInstanceId)
  }, [isActive, contextTabId, webviewInstanceId, currentRef, titleRef])
  const ready = loaded && !!initialized
  useEffect(() => {
    const managed = surfaceRef.current
    const view = managed instanceof ManagedMcpWebview ? managed.webview : undefined
    if (!onPreview || !view || !ready || !isActive || full || error) return
    onPreview(view)
    return () => onPreview(null)
  }, [onPreview, ready, initialized, isActive, full, error])
  const notify = useMemo(() => initialized && toolNotifications(initialized), [initialized])
  useEffect(() => () => notify?.dispose(), [notify])
  useEffect(() => {
    // Only the right-side thread panel edits for its chat; inline cards and the Workflow page never do.
    if (!initialized || mount.location !== 'thread' || !content.chatId || !content.appId) return
    if (!initialized.getAppCapabilities()?.tools) return
    return registerAppCallTarget(
      { nodeId: content.nodeId, chatId: content.chatId, appId: content.appId },
      async (name, args) =>
        outcomeFromToolResult(await initialized.callTool({ name, arguments: args }, { timeout: 25_000 })),
    )
  }, [initialized, mount.location, content.chatId, content.appId, content.nodeId])
  useEffect(() => {
    if (!notify || initialized !== bridge.current) return
    const id = content.toolCallId
    void notify
      .update(id, content.input, content.result, content.inputPartial === true)
      .then(() => deliveredRef.current?.(id))
      .catch((error: Error) => {
        if (bridge.current === initialized) setError(error.message)
      })
  }, [initialized, notify, content.toolCallId, content.input, content.result, content.inputPartial, deliveredRef])
  useEffect(() => {
    bridge.current?.setHostContext(contextRef.current)
    const managed = surfaceRef.current
    managed?.setColorScheme(theme.appearance)
    if (webviewTransportRef.current) webviewTransportRef.current.sendRaw(appThemeMessage(theme))
    else {
      const view = managed instanceof ManagedAppFrame ? managed.frame : frame.current
      view?.contentWindow?.postMessage(appThemeMessage(theme), '*')
    }
  }, [
    theme,
    loaded,
    mount,
    full,
    locale,
    content.path,
    content.modes,
    content.chatId,
    content.editorTabId,
    safeInsetLeft,
    contextRef,
  ])
  useEffect(() => {
    const managed = surfaceRef.current
    if (!managed) return
    managed.setReady(ready)
    managed.setErrored(!!error)
    managed.setFullscreen(full)
    managed.setVisible(full || isActive)
    if (managed instanceof ManagedMcpWebview)
      managed.setCdpOwner(mount.location === 'thread' && content.chatId != null ? String(content.chatId) : undefined)
  }, [ready, error, full, isActive, loaded, mount.location, content.chatId])
  useEffect(() => {
    if (!overlay) return
    const el = full ? expanded.current : slot.current
    if (!el) return
    const flush = () => {
      const managed = surfaceRef.current
      if (!managed) return
      const rect = el.getBoundingClientRect()
      managed.setBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
    }
    flush()
    const targets = new Set<Element>([el])
    const ancestor = el.closest<HTMLElement>('[data-app-shell-focus-area]')
    if (ancestor) targets.add(ancestor)
    const observer = new ResizeObserver(flush)
    for (const target of targets) observer.observe(target)
    window.addEventListener('resize', flush)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', flush)
    }
  }, [overlay, full, loaded])
  if (unsupported) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        <FormattedMessage id="mcpApps.needsWideWindow" defaultMessage="Open this app on a computer or an iPad." />
      </div>
    )
  }
  if (overlay) {
    return (
      <>
        <div className="flex h-full min-h-0 flex-1 flex-col">
          {storageLost && content.keepsOwnData && (
            <div role="status" className="shrink-0 border-b border-border/40 px-3 py-1.5 text-xs text-muted-foreground">
              <FormattedMessage
                id="mcpApps.dataNotKept"
                defaultMessage="Changes here are lost when you close this app. Use the desktop app to keep them."
              />
            </div>
          )}
          <div ref={slot} className="relative min-h-0 flex-1">
            {error && (
              <TraceLine role="alert" status="error">
                {error}{' '}
                <button onClick={() => retry((x) => x + 1)}>
                  <FormattedMessage id="editor.chat.loadFailed.retry" defaultMessage="Try again" />
                </button>
              </TraceLine>
            )}
            {!error && !ready && (
              <AppLoading
                appId={content.appId}
                nodeId={content.nodeId}
                title={title}
                inline={false}
                className="absolute inset-0 z-10 h-full"
              />
            )}
          </div>
        </div>
        {full &&
          createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={title}
              style={{ zIndex: Z_FULL_PAGE + 1 }}
              className="fixed inset-0 flex h-full w-full flex-col bg-background text-foreground"
            >
              <div className="drag-region flex h-10 shrink-0 items-center justify-end px-2">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="no-drag text-muted-foreground hover:text-foreground"
                  title={intl.formatMessage({ id: 'app.exitFullscreen', defaultMessage: 'Exit fullscreen' })}
                  aria-label={intl.formatMessage({ id: 'app.exitFullscreen', defaultMessage: 'Exit fullscreen' })}
                  onClick={() => setFull(false)}
                >
                  <Minimize2 className="h-4 w-4" />
                </Button>
              </div>
              <div ref={expanded} className="min-h-0 flex-1" />
            </div>,
            document.body,
          )}
      </>
    )
  }
  return (
    <>
      <div ref={slot} className={location === 'inline' ? 'my-3 w-full max-w-xl' : 'h-full min-h-0 flex-1'} />
      {createPortal(
        <dialog
          ref={dialog}
          aria-label={title}
          onCancel={(event) => {
            event.preventDefault()
            setFull(false)
          }}
          style={{ zIndex: Z_FULL_PAGE }}
          className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none bg-background text-foreground"
        >
          <div className="flex h-full flex-col">
            <div className="drag-region flex h-10 shrink-0 items-center justify-end px-2">
              <Button
                size="icon-sm"
                variant="ghost"
                className="no-drag text-muted-foreground hover:text-foreground"
                title={intl.formatMessage({ id: 'app.exitFullscreen', defaultMessage: 'Exit fullscreen' })}
                aria-label={intl.formatMessage({ id: 'app.exitFullscreen', defaultMessage: 'Exit fullscreen' })}
                onClick={() => setFull(false)}
              >
                <Minimize2 className="h-4 w-4" />
              </Button>
            </div>
            <div ref={expanded} className="min-h-0 flex-1" />
          </div>
        </dialog>,
        document.body,
      )}
      {createPortal(
        <>
          {error && (
            <TraceLine role="alert" status="error">
              {error}{' '}
              <button onClick={() => retry((x) => x + 1)}>
                <FormattedMessage id="editor.chat.loadFailed.retry" defaultMessage="Try again" />
              </button>
            </TraceLine>
          )}
          {!error && !ready && (
            <AppLoading
              appId={content.appId}
              nodeId={content.nodeId}
              title={title}
              inline={location === 'inline' && !full}
              className="absolute inset-0 z-10 h-full"
            />
          )}
          <iframe
            ref={frame}
            title={title}
            onLoad={() => frame.current?.contentWindow?.postMessage(appThemeMessage(latestRef.current), '*')}
            sandbox={APP_FRAME_SANDBOX}
            // Laid out (not display:none) while it starts, so the view can measure itself under the loading cover.
            className={cn('block w-full border-0', error ? 'hidden' : !ready && 'invisible')}
            style={{
              height: full || location !== 'inline' ? '100%' : ready ? height : 160,
              colorScheme: theme.appearance,
            }}
          />
        </>,
        surface,
      )}
    </>
  )
}
