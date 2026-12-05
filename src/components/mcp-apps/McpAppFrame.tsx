import { createPortal } from 'react-dom'
import { useLocaleStore, resolveLocale } from '@/stores/locale-store'
import { appChatTab, queueAppMessage, updateAppContext } from '@/stores/mcp-app-context'
import { bindFile } from './file-bridge'
import type { AppFile } from '@/lib/mcp-app-queries'
import { openWorkspaceFilePreview } from '@/lib/workspace-file-preview'
import { useProjectStore } from '@/stores/project-store'
import { routeAppLink } from '@/lib/mcp-app-navigation'
import { Z_FULL_PAGE } from '@/lib/z-index'
import { Button } from '@/components/ui/button'
import { useContext, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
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
import type { CallToolRequest, CallToolResult } from '@modelcontextprotocol/sdk/types.js'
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

export interface FrameContent {
  /** Catalog id of the app, for its logo and name in the loading view and composer chips. */
  appId?: string
  file?: AppFile
  path?: string
  nodeId?: string
  chatId?: number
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
  onDelivered,
}: {
  content: FrameContent
  title: string
  mount?: FrameMount
  /** Called once the view has been sent a call's input and result (or partial input). */
  onDelivered?: (toolCallId: string) => void
}) {
  const { location, displayMode } = requestedMount
  const mount = useMemo(() => ({ location, displayMode }), [location, displayMode])
  const locale = useLocaleStore((s) => resolveLocale(s.localeOverride))
  const [full, setFull] = useState(false)
  const [surface] = useState(() => document.createElement('div'))
  const slot = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const expanded = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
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
  }, [full, surface])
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
  useEffect(() => {
    const target = frame.current?.contentWindow
    if (!target) return
    let live = true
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
        const root = content.file?.root ?? useProjectStore.getState().getActiveWorkspace()?.worktreePath
        if (
          !root ||
          !params.path.startsWith(root.replace(/\/$/, '') + '/') ||
          params.path.split('/').includes('..') ||
          !navigator.userActivation?.isActive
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
      const tab = appChatTab(c.chatId, c.nodeId)
      // Opened from the Apps page or a file: there is no conversation to feed yet.
      if (!tab) return {}
      updateAppContext(tab.id, c.toolCallId, params.content ?? [], params.structuredContent, {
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
        if (document.activeElement !== frame.current || !navigator.userActivation?.isActive) return { isError: true }
        const text = params.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
        await queueAppMessage(text, params._meta?.['openai/message'], current.current.chatId, current.current.nodeId)
        return {}
      },
    )
    let lastOpen = 0
    host.onopenlink = async ({ url }) => {
      const link = new URL(url)
      if (
        !['https:', 'http:', 'operon:'].includes(link.protocol) ||
        document.activeElement !== frame.current ||
        !navigator.userActivation?.isActive ||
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
      if (live && typeof h === 'number' && Number.isFinite(h)) setHeight(Math.min(1400, Math.max(80, Math.ceil(h))))
    }
    host.oninitialized = () => {
      clearTimeout(timeout)
      if (live) setInitialized(host)
    }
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
    return () => {
      clearTimeout(timeout)
      releaseFile?.()
      live = false
      bridge.current = null
      void host.close()
    }
  }, [html, csp, attempt, mount])
  const ready = loaded && !!initialized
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
    frame.current?.contentWindow?.postMessage(appThemeMessage(theme), '*')
  }, [theme, loaded, mount, full, locale, content.path, content.modes, safeInsetLeft])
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
            <div className="flex h-10 items-center justify-end px-2">
              <Button size="sm" variant="ghost" onClick={() => setFull(false)}>
                Close fullscreen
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
            sandbox="allow-scripts"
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
