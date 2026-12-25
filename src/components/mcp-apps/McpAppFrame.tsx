import { createPortal } from 'react-dom'
import type { WebviewTag } from 'electron'
import { useLocaleStore, resolveLocale } from '@/stores/locale-store'
import { appChatTab, clearAppContext, queueAppMessage, updateAppContext } from '@/stores/mcp-app-context'
import { bindFile } from './file-bridge'
import type { AppFile } from '@/lib/mcp-app-queries'
import { openWorkspaceFilePreview } from '@/lib/workspace-file-preview'
import { useTabsStore } from '@/stores/tabs-store'
import { useProjectStore } from '@/stores/project-store'
import { hasMcpAppWebview, routeAppLink } from '@/lib/mcp-app-navigation'
import { Z_FULL_PAGE } from '@/lib/z-index'
import { Button } from '@/components/ui/button'
import { Minimize2 } from 'lucide-react'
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
import { appThemeMessage, buildHtmlRenderDocument, type HtmlRenderTheme } from '@shared/html-render'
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
import { ManagedMcpWebview } from './webview-host'
import { WebviewAppTransport } from './webview-transport'

export interface FrameContent {
  /** Catalog id of the app, for its logo and name in the loading view and composer chips. */
  appId?: string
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
  /** False when hosted in an inactive/collapsed side-panel tab; parks the desktop webview. */
  isActive?: boolean
  onPreview?: (view: WebviewTag | null) => void
  /** Called once the view has been sent a call's input and result (or partial input). */
  onDelivered?: (toolCallId: string) => void
}) {
  const { location, displayMode } = requestedMount
  const mount = useMemo(() => ({ location, displayMode }), [location, displayMode])
  const hasDesktopWebview = hasMcpAppWebview()
  const useWebview = mount.location !== 'inline' && hasDesktopWebview
  const desktopOnlyUnsupported = mount.location !== 'inline' && !hasDesktopWebview
  const webviewInstanceId = useId()
  const locale = useLocaleStore((s) => resolveLocale(s.localeOverride))
  const [full, setFull] = useState(false)
  const [surface] = useState(() => document.createElement('div'))
  const slot = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const expanded = useRef<HTMLDivElement>(null)
  const webviewHostRef = useRef<ManagedMcpWebview | null>(null)
  const webviewTransportRef = useRef<WebviewAppTransport | null>(null)
  useLayoutEffect(() => {
    if (useWebview) return
    const target = full ? expanded.current : slot.current
    if (!target) return
    if (full) dialog.current?.showModal()
    // Chromium's atomic move keeps the nested browsing context and unsaved edits alive.
    if (surface.parentElement !== target) {
      if (surface.isConnected && 'moveBefore' in target)
        (target as HTMLElement & { moveBefore(node: Node, ref: Node | null): void }).moveBefore(surface, null)
      else target.appendChild(surface)
    }
    surface.className = 'relative h-full w-full'
    if (!full) dialog.current?.close()
    else dialog.current?.querySelector('button')?.focus()
  }, [full, surface, useWebview])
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
  const current = useRef(content)
  current.current = content
  const titleRef = useRef(title)
  titleRef.current = title
  const deliveredRef = useRef(onDelivered)
  deliveredRef.current = onDelivered
  const { html, csp } = content
  const latest = useRef(theme)
  latest.current = theme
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
  const contextRef = useRef(context)
  contextRef.current = context
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string>()
  const [attempt, retry] = useState(0)
  const [height, setHeight] = useState(490)
  const activeRef = useRef(isActive)
  activeRef.current = isActive
  const fullRef = useRef(full)
  fullRef.current = full
  const lastModelContextRef = useRef<{ blocks: readonly ContentBlock[]; structured: unknown } | null>(null)
  const canFeedChatContext = (location: FrameMount['location'], c: FrameContent) =>
    (location === 'thread' || location === 'inline') && (c.chatId != null || c.editorTabId != null)
  useEffect(() => {
    if (desktopOnlyUnsupported) return
    if (!useWebview && !frame.current?.contentWindow) return
    let live = true
    let registeredDocId: string | undefined
    const hasUserActivation = (requireFocus: boolean): boolean => {
      if (useWebview) {
        const wv = webviewHostRef.current?.webview
        const focused = !requireFocus || document.activeElement === wv
        return focused && (webviewTransportRef.current?.isUserActive === true || !!navigator.userActivation?.isActive)
      }
      const focused = !requireFocus || document.activeElement === frame.current
      return focused && !!navigator.userActivation?.isActive
    }
    const host = new AppBridge(
      null,
      { name: 'Operon', version },
      {
        ...(content.file && { serverResources: {} }),
        serverTools: {},
        openLinks: {},
        message: { text: {} },
        updateModelContext: { text: {} },
        experimental: { 'openai/message': {}, 'openai/modelContext': {}, 'openai/resource': {}, 'openai/files': {} },
      },
      { hostContext: contextRef.current },
    )
    const releaseFile = content.file && bindFile(host, content.file)
    host.setRequestHandler(
      z.object({ method: z.literal('openai/files/open'), params: z.object({ path: z.string() }) }),
      async ({ params }) => {
        const scope = useTabsStore.getState().coordinator
        const root = content.file?.root ?? (scope ? scope.cwd : useProjectStore.getState().getActiveWorkspace()?.worktreePath)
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
    setInitialized(null)
    // The view's script is inline, so it connects as soon as it runs; silence means it is broken.
    const timeout = setTimeout(() => fail(Error("The app didn't start")), 20000)
    host.oncalltool = (params) => current.current.callTool(params)
    host.onupdatemodelcontext = async (params) => {
      const c = current.current
      // Opened from the Apps page or a file: there is no conversation to feed yet.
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
          current.current.chatId,
          current.current.nodeId,
          current.current.editorTabId,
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
        await routeAppLink(link.href, current.current.nodeId, current.current.chatId)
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
      if (!useWebview && frame.current && frame.current.getBoundingClientRect().width <= 0) return
      setHeight(Math.min(1400, Math.max(80, Math.ceil(h))))
    }
    host.oninitialized = () => {
      clearTimeout(timeout)
      if (live) setInitialized(host)
    }

    if (useWebview && window.electronAPI?.mcpApp) {
      const mcpApi = window.electronAPI.mcpApp
      const renderedDoc = buildHtmlRenderDocument(html, latest.current, { appCsp: csp ?? {}, webMcp: true })
      void mcpApi
        .registerDocument({ appId: current.current.storageId ?? current.current.appId, html: renderedDoc, csp })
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
            colorScheme: latest.current.appearance,
            exposeToCdp: mount.location === 'thread' && current.current.chatId != null,
            meta: {
              owner: current.current.chatId != null ? String(current.current.chatId) : undefined,
              appId: current.current.appId,
              title: titleRef.current,
              url: `${contentOrigin}/${docId}`,
            },
          })
          webviewHostRef.current = managed
          managed.setFullscreen(fullRef.current)
          managed.setVisible(fullRef.current || activeRef.current)
          const el = fullRef.current ? expanded.current : slot.current
          if (el) {
            const rect = el.getBoundingClientRect()
            managed.setBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
          }
          const transport = new WebviewAppTransport(managed.webview, {
            onFrameLoaded: () => transport.sendRaw(appThemeMessage(latest.current)),
          })
          webviewTransportRef.current = transport
          await host.connect(transport)
          if (!live) return
          transport.startApp()
          setLoaded(true)
        })
        .catch(fail)
    } else {
      const target = frame.current!.contentWindow!
      // PostMessageTransport checks event.source against target and sends to the opaque origin using "*".
      // srcdoc inherits the embedding document's CSP. A future shell CSP must also allow the
      // resource/frame domains approved here or the intersection will block nested editors.
      void host
        .connect(new PostMessageTransport(target, target))
        .then(() => {
          if (live && frame.current) {
            frame.current.srcdoc = buildHtmlRenderDocument(html, latest.current, { appCsp: csp ?? {} })
            setLoaded(true)
          }
        })
        .catch(fail)
    }

    return () => {
      clearTimeout(timeout)
      releaseFile?.()
      live = false
      lastModelContextRef.current = null
      bridge.current = null
      webviewTransportRef.current = null
      clearAppContext(webviewInstanceId)
      const managed = webviewHostRef.current
      webviewHostRef.current = null
      managed?.dispose()
      if (registeredDocId) {
        void window.electronAPI?.mcpApp?.unregisterDocument(registeredDocId)
      }
      void host.close()
    }
  }, [html, csp, attempt, mount, useWebview, desktopOnlyUnsupported, webviewInstanceId])
  useEffect(() => {
    const c = current.current
    if (!isActive || !canFeedChatContext(mount.location, c)) {
      clearAppContext(webviewInstanceId)
      return
    }
    const last = lastModelContextRef.current
    if (!last) return
    const tab = appChatTab(c.chatId, c.nodeId, c.editorTabId)
    if (!tab) return
    updateAppContext(tab.id, webviewInstanceId, last.blocks, last.structured, {
      appId: c.appId,
      nodeId: c.nodeId,
      appTitle: titleRef.current,
    })
  }, [isActive, mount.location, content.chatId, content.nodeId, content.editorTabId, webviewInstanceId])
  useEffect(() => () => clearAppContext(webviewInstanceId), [webviewInstanceId])
  const ready = loaded && !!initialized
  useEffect(() => {
    const view = webviewHostRef.current?.webview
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
  }, [initialized, notify, content.toolCallId, content.input, content.result, content.inputPartial])
  useEffect(() => {
    bridge.current?.setHostContext(contextRef.current)
    if (useWebview) {
      webviewTransportRef.current?.sendRaw(appThemeMessage(theme))
      webviewHostRef.current?.setColorScheme(theme.appearance)
    } else {
      frame.current?.contentWindow?.postMessage(appThemeMessage(theme), '*')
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
    useWebview,
  ])
  useEffect(() => {
    if (!useWebview) return
    const managed = webviewHostRef.current
    if (!managed) return
    managed.setReady(ready)
    managed.setErrored(!!error)
    managed.setFullscreen(full)
    managed.setVisible(full || isActive)
    managed.setCdpOwner(mount.location === 'thread' && content.chatId != null ? String(content.chatId) : undefined)
  }, [useWebview, ready, error, full, isActive, loaded, mount.location, content.chatId])
  useEffect(() => {
    if (!useWebview) return
    const el = full ? expanded.current : slot.current
    if (!el) return
    const flush = () => {
      const managed = webviewHostRef.current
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
  }, [useWebview, full, loaded])
  if (desktopOnlyUnsupported) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        MCP Apps are only available in the Operon desktop app.
      </div>
    )
  }
  if (useWebview) {
    return (
      <>
        <div ref={slot} className="relative h-full min-h-0 flex-1">
          {error && (
            <TraceLine role="alert" status="error">
              {error} <button onClick={() => retry((x) => x + 1)}>Try again</button>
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
                  title="Exit fullscreen"
                  aria-label="Exit fullscreen"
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
                title="Exit fullscreen"
                aria-label="Exit fullscreen"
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
              {error} <button onClick={() => retry((x) => x + 1)}>Try again</button>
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
            onLoad={() => frame.current?.contentWindow?.postMessage(appThemeMessage(latest.current), '*')}
            sandbox="allow-scripts allow-forms"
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
