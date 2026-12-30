import { queryOptions, useQuery } from '@tanstack/react-query'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { McpAppInfo, AppCsp, AppCallOutcome } from '@shared/mcp-apps'
import { requestVia, transportFor } from './api-client'

export const mcpAppsKey = ['mcp-apps'] as const
export const appCatalog = (nodeId?: string) =>
  queryOptions({
    queryKey: [...mcpAppsKey, 'catalog', nodeId ?? 'local'],
    queryFn: () => requestVia<McpAppInfo[]>(transportFor(nodeId), '/mcp-apps'),
    staleTime: 60000,
  })

// Apps open only for this window's own machine. A disabled query can still
// return cached metadata (e.g. from plugin settings), so gate the result too.
export function useLocalAppCatalog(nodeId: string | undefined, enabled: boolean) {
  const local = !nodeId && enabled
  const { data } = useQuery({ ...appCatalog(), enabled: local })
  return local ? data : undefined
}

function post<T>(id: string, path: string, data: unknown, nodeId?: string) {
  return requestVia<T>(transportFor(nodeId), '/mcp-apps/' + encodeURIComponent(id) + '/' + path, {
    method: 'POST',
    body: JSON.stringify(data),
  })
}
export const appResource = (id: string, uri: string, instance: string, nodeId?: string, chatId?: number) =>
  queryOptions({
    queryKey: [...mcpAppsKey, 'resource', nodeId ?? 'local', id, uri, instance],
    queryFn: () =>
      post<{ html: string; modes?: string[]; csp?: AppCsp; grant: string }>(
        id,
        'resources/read',
        { uri, chatId },
        nodeId,
      ),
    refetchOnWindowFocus: false,
  })
export const callAppTool = (
  id: string,
  uri: string,
  grant: string,
  name: string,
  args: Record<string, unknown>,
  nodeId?: string,
  filePath?: string,
  chatId?: number,
) => post<CallToolResult>(id, 'tools/call', { uri, grant, name, arguments: args, filePath, chatId }, nodeId)

export async function appAction(
  id: string,
  action: 'search' | 'settings' | 'updateSettings',
  args: Record<string, unknown>,
  nodeId?: string,
) {
  const result = await post<CallToolResult>(id, 'actions/' + action, args, nodeId)
  if (result.isError) throw Error(result.content.find((c) => c.type === 'text')?.text ?? 'App action failed')
  return result.structuredContent
}
export type AppFile = {
  /** From the workspace's folder, or the whole path when the file is in no workspace. */
  relativePath: string
  workspaceId?: number
  root?: string
  path: string
  uri: string
  nodeId?: string
}
/** How the server is told which file: inside its workspace when it has one, else by its whole path. */
export function appFileLocation(path: string, workspace?: { id: number; root: string }) {
  if (!workspace) return { relativePath: path }
  const root = workspace.root.replaceAll('\\', '/').replace(/\/+$/, '')
  return {
    relativePath: path.replaceAll('\\', '/').slice(root.length + 1),
    workspaceId: workspace.id,
    root: workspace.root,
  }
}
export function readAppFile(file: AppFile, representation: 'text' | 'blob' = 'text') {
  return requestVia<({ text: string } | { blob: string }) & { etag: string; writable: boolean }>(
    transportFor(file.nodeId),
    '/mcp-apps/workspace-file/read',
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId: file.workspaceId, path: file.relativePath, representation }),
    },
  )
}
export function writeAppFile(file: AppFile, data: { text?: string; blob?: string; ifMatch?: string }) {
  return requestVia<{ outcome: string; etag?: string; maxBytes?: number }>(
    transportFor(file.nodeId),
    '/mcp-apps/workspace-file/write',
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId: file.workspaceId, path: file.relativePath, ...data }),
    },
  )
}

export function statAppFile(file: AppFile) {
  return requestVia<{ exists: boolean; etag: string | null; writable: boolean }>(
    transportFor(file.nodeId),
    '/mcp-apps/workspace-file/stat',
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId: file.workspaceId, path: file.relativePath }),
    },
  )
}

/** Takes a server app call for this window. Rejects when another window has it, so it runs once. */
export const claimAppCall = (id: string) =>
  requestVia<{ ok: true }>(transportFor(undefined), '/mcp-apps/app-calls/' + encodeURIComponent(id) + '/claim', {
    method: 'POST',
  })

/** Posts a panel's answer to a server app call (local machine only). */
export const answerAppCall = (id: string, outcome: AppCallOutcome) =>
  requestVia<{ ok: true }>(transportFor(undefined), '/mcp-apps/app-calls/' + encodeURIComponent(id), {
    method: 'POST',
    body: JSON.stringify(outcome),
  })
