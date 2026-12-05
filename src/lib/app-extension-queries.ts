import { queryOptions } from '@tanstack/react-query'
import { request } from './api-client'
export type AppExtension = {
  id: string
  name: string
  description: string
  version: string
  sha256: string
  /** Logo as a data URL. */
  icon?: string
}
export type InstalledAppExtension = AppExtension & { loaded: boolean }
const base = '/mcp-apps/extensions/'
export const appExtensionKeys = { all: ['app-extensions'] as const }
export const installedExtensions = queryOptions({
  queryKey: [...appExtensionKeys.all, 'installed'],
  queryFn: () => request<InstalledAppExtension[]>(base + 'installed'),
})
export const appExtensionMarket = queryOptions({
  queryKey: [...appExtensionKeys.all, 'market'],
  queryFn: () => request<AppExtension[]>(base + 'market'),
  staleTime: 60000,
})
/** Install also updates to the catalog's newer build; both leave the extension running. */
export type AppExtensionAction = 'install' | 'uninstall'
export const changeAppExtension = (id: string, action: AppExtensionAction) =>
  request(base + encodeURIComponent(id) + '/' + action, { method: 'POST' })
