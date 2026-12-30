import { browserLinkUrl, ReplyBrowserUrls, webUrl } from './browser-links'
import { useContext, useCallback, type MouseEvent } from 'react'
import { toast } from 'sonner'
import { parseAppLink } from '@shared/mcp-app-link'
import { useMarkdownRoot, useFileOpenHandler, type FileOpenHandler } from '@/lib/file-open-context'
import { isRelativeFileHref, resolvePreviewLink } from '@/lib/markdown-preview-link'
import { routeAppLink } from '@/lib/mcp-app-navigation'
import { useChatNodeId } from '@/lib/chat-api-context'
import { useChatDbId } from '@/components/editor/components/chat-db-id-context'
import { openChatBrowserLink } from '@/components/app-shell/tabs/tab-entries'
import { openExternalUrl } from '@/lib/open-external'
import { openPull } from '@/lib/open-pull'
import { decodeLocalPath } from '@/lib/reply-images'

/**
 * `@pierre/words` always passes `urlTransform` output through its built-in `defaultUrlTransform`,
 * which strips custom schemes like `operon://`. Encoding validated app deep links as a `#` fragment
 * preserves the `<a>` `href` and pointer cursor, and `activateMarkdownLink` routes it in-app.
 */
const OPERON_APP_HASH_PREFIX = '#operon-app:'

export function encodeOperonAppHref(url: string): string | undefined {
  return parseAppLink(url) ? OPERON_APP_HASH_PREFIX + encodeURIComponent(url) : undefined
}

export function decodeOperonAppHref(href: string): string | undefined {
  if (href.startsWith(OPERON_APP_HASH_PREFIX)) {
    try {
      const decoded = decodeURIComponent(href.slice(OPERON_APP_HASH_PREFIX.length))
      return parseAppLink(decoded) ? decoded : undefined
    } catch {
      return undefined
    }
  }
  return parseAppLink(href) ? href : undefined
}

/**
 * Some models link local files as `sandbox:/abs/path` or `file:///abs/path`. The default
 * transform drops both schemes, leaving a dead link; map them to the absolute path so the
 * local-file branch below opens them. Network paths (`file://host/...`) stay rejected.
 */
export function localFileHref(url: string): string | undefined {
  return /^(?:sandbox:|file:\/\/)(\/(?![/\\]).*)$/i.exec(url.trim())?.[1]?.replace(/^\/([a-z]:\/)/i, '$1')
}

function activateMarkdownLink(
  href: string,
  openFile: FileOpenHandler | null,
  root: HTMLElement,
  nodeId: string | undefined,
  inBrowser: boolean,
) {
  const appUrl = decodeOperonAppHref(href)
  if (appUrl) {
    void routeAppLink(appUrl, nodeId).catch((error) =>
      toast.error(error instanceof Error ? error.message : String(error)),
    )
    return
  }
  if (href.startsWith('#')) {
    const id = decodeLocalPath(href.slice(1))
    const target = root.querySelector(`#${CSS.escape(id)}`) ?? document.getElementById(id)
    target?.scrollIntoView({ behavior: 'smooth' })
  } else if (href.startsWith('http://') || href.startsWith('https://')) {
    if (inBrowser) openExternalUrl(href)
    else openPull(href)
  } else if ((href.startsWith('/') && !href.startsWith('//')) || /^[a-z]:[\\/]/i.test(href)) {
    const match = href.match(/#L(\d+)$/)
    openFile?.(decodeLocalPath(href.split('#')[0]), match ? { line: Number.parseInt(match[1], 10) } : undefined)
  }
}

export function useMarkdownLinkHandler(onLocalLink?: (href: string) => boolean, chatLinks = false) {
  const openFile = useFileOpenHandler()
  const root = useMarkdownRoot()
  const nodeId = useChatNodeId()
  const chatId = useChatDbId()
  const shown = useContext(ReplyBrowserUrls)
  return useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return
      const link = event.target.closest('a[data-markdown="a"][href]')
      if (!link || !event.currentTarget.contains(link)) return
      const href = link.getAttribute('href')
      if (!href) return
      event.preventDefault()
      if (onLocalLink && !href.startsWith(OPERON_APP_HASH_PREFIX) && onLocalLink(href)) return
      if (chatLinks && !onLocalLink) {
        const explicit = browserLinkUrl(href)
        const url = explicit ?? (shown && webUrl(href))
        if (url && (explicit || shown?.has(url))) {
          if (window.electronAPI?.browser && !event.metaKey && !event.ctrlKey) {
            openChatBrowserLink(url, nodeId ? undefined : chatId)
          } else {
            openExternalUrl(url)
          }
          return
        }
      }
      if (chatLinks && !onLocalLink && isRelativeFileHref(href)) {
        const target = root && resolvePreviewLink(href, null, root)
        if (!target || !openFile) {
          toast.error('Unable to open this link in the current workspace')
          return
        }
        const { path, ...options } = target
        openFile(path, options)
        return
      }
      activateMarkdownLink(href, openFile, event.currentTarget, nodeId, event.metaKey || event.ctrlKey)
    },
    [openFile, nodeId, chatId, shown, onLocalLink, chatLinks, root],
  )
}
