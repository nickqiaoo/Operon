import { useMemo } from 'react'
import type { McpAppInfo } from '@shared/mcp-apps'
import { canOpenApps } from './mcp-app-navigation'
import { useLocalAppCatalog } from './mcp-app-queries'

/** The app that declared it opens this kind of file, with the entry to open it at. */
export function fileAppFor(apps: readonly McpAppInfo[] | undefined, path: string) {
  const name = path.toLowerCase()
  for (const app of apps ?? []) {
    for (const entry of app.entrypoints) {
      if (entry.type === 'file' && entry.extensions.some((ext) => name.endsWith(ext.toLowerCase())))
        return { id: app.id, title: app.title ?? app.id, icon: app.icon, tool: entry.tool, uri: entry.uri }
    }
  }
}

/** The app a preview of `path` opens in here. Not on phones, and only for this window's own machine. */
export function useFileApp(path: string | null | undefined, nodeId?: string) {
  const apps = useLocalAppCatalog(nodeId, !!path && canOpenApps())
  return useMemo(() => (path ? fileAppFor(apps, path) : undefined), [apps, path])
}
