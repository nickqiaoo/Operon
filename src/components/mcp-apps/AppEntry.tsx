import { useId, useMemo, useState } from 'react'
import type { WebviewTag } from 'electron'
import { useQuery } from '@tanstack/react-query'
import { FormattedMessage } from 'react-intl'
import { appCatalog, appFileLocation, appResource, callAppTool, statAppFile } from '@/lib/mcp-app-queries'
import { hasMcpAppWebview, type AppSelection } from '@/lib/mcp-app-navigation'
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
      filePath
        ? {
            path: filePath,
            ...appFileLocation(filePath, root && workspaceId ? { id: workspaceId, root } : undefined),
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
  // Its page talks to a program on the computer Operon runs on, at an address only that computer can reach.
  const needsDesktop = !!data?.csp?.allowLoopback && !hasMcpAppWebview()
  const catalog = useQuery({ ...appCatalog(nodeId), enabled: !hasMcpAppWebview() })
  const start = useQuery({
    queryKey: ['mcp-apps', 'entry', instance, id, uri, nodeId, tool, file?.uri, data?.grant],
    enabled: !!data && !needsDesktop,
    // An app that cannot read its file shows its own home page, which reads as an empty file. Say it is missing instead.
    queryFn: async () =>
      file && !(await statAppFile(file)).exists
        ? null
        : callAppTool(id, uri, data!.grant, tool, input, nodeId, file?.path, selection.chatId),
    refetchOnWindowFocus: false,
    // Open it if it is written again.
    refetchInterval: (query) => (query.state.data === null ? 2000 : false),
  })
  if (start.error || resource.error)
    return <TraceLine status="error">{(start.error ?? resource.error)?.message}</TraceLine>
  if (needsDesktop)
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
        <span className="text-sm font-medium text-foreground">
          <FormattedMessage
            id="mcpApps.desktopOnly"
            defaultMessage="{title} only opens in the desktop app"
            values={{ title }}
          />
        </span>
        <span className="text-xs text-muted-foreground">
          <FormattedMessage
            id="mcpApps.desktopOnlyHint"
            defaultMessage="It connects to a program on your computer, which a browser can't reach."
          />
        </span>
      </div>
    )
  if (file && start.data === null)
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
        <span className="text-sm font-medium text-foreground">
          <FormattedMessage id="app.fileNotFound" defaultMessage="File not found" />
        </span>
        <span className="text-xs text-muted-foreground">
          <FormattedMessage
            id="app.fileDeleted"
            defaultMessage="{name} was deleted or moved. It opens here if it comes back."
            values={{ name: file.path.split('/').pop() }}
          />
        </span>
      </div>
    )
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
        keepsOwnData: !!selection.preview || !!catalog.data?.find((app) => app.id === id)?.created,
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
