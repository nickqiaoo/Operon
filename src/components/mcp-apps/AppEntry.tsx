import { useId, useMemo, useState } from 'react'
import type { WebviewTag } from 'electron'
import { useQuery } from '@tanstack/react-query'
import { appResource, callAppTool } from '@/lib/mcp-app-queries'
import type { AppSelection } from '@/lib/mcp-app-navigation'
import { TraceLine } from '@/components/ui/trace'
import Frame from './McpAppFrame'
import { AppLoading } from './AppIcon'

export function AppEntry({
  selection,
  location,
  filePath,
  root,
  workspaceId,
  isActive = true,
  onPreview,
}: {
  selection: AppSelection
  location: 'thread' | 'global' | 'file'
  filePath?: string
  root?: string
  workspaceId?: number
  isActive?: boolean
  onPreview?: (view: WebviewTag | null) => void
}) {
  const instance = useId()
  // A panel opened for a call starts as its own entry, so the view first sees the entry's result
  // (for example which screen to show), then the call is layered on top of it.
  const [entryShown, setEntryShown] = useState(false)
  const { uri, path, tool, title, nodeId } = selection
  const id = selection.preview?.runtimeName ?? selection.id
  const file = useMemo(
    () =>
      filePath && root && workspaceId
        ? {
            path: filePath,
            relativePath: filePath
              .replaceAll('\\', '/')
              .slice(root.replaceAll('\\', '/').replace(/\/+$/, '').length + 1),
            workspaceId,
            root,
            nodeId,
            uri: 'host-resource://' + crypto.randomUUID(),
          }
        : undefined,
    [filePath, root, nodeId, workspaceId],
  )
  const input = useMemo(
    () => (file ? { file: { name: file.path.split('/').pop(), resourceUri: file.uri } } : {}),
    [file],
  )
  const resource = useQuery(appResource(id, uri, instance, nodeId, selection.preview && selection.chatId))
  const data = resource.data
  const start = useQuery({
    queryKey: ['mcp-apps', 'entry', instance, id, uri, nodeId, tool, file?.uri, data?.grant],
    enabled: !!data,
    queryFn: () => callAppTool(id, uri, data!.grant, tool, input, nodeId, file?.path, selection.chatId),
    refetchOnWindowFocus: false,
  })
  if (start.error || resource.error)
    return <TraceLine status="error">{(start.error ?? resource.error)?.message}</TraceLine>
  if (!data || !start.data) return <AppLoading appId={id} nodeId={nodeId} title={title} />
  return (
    <Frame
      title={title}
      mount={{ location, displayMode: 'inline' }}
      isActive={isActive}
      onPreview={selection.preview && onPreview}
      onDelivered={(call) => {
        if (call === instance) setEntryShown(true)
      }}
      content={{
        ...data,
        appId: id,
        storageId: selection.preview && selection.id,
        path,
        nodeId,
        chatId: selection.chatId,
        editorTabId: selection.editorTabId,
        file,
        input,
        result: start.data,
        toolCallId: instance,
        ...(entryShown && selection.update),
        callTool: (params) =>
          callAppTool(id, uri, data.grant, params.name, params.arguments ?? {}, nodeId, file?.path, selection.chatId),
      }}
    />
  )
}
