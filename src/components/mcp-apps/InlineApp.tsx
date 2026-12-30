import { lazy, Suspense, useId, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { CallToolRequest } from '@modelcontextprotocol/sdk/types.js'
import { useChatNodeId } from '@/lib/chat-api-context'
import { appResource, callAppTool } from '@/lib/mcp-app-queries'
import { TraceLine } from '@/components/ui/trace'

import { appToolResult, type AppCallState, type AppToolPart } from './tool-part'
import { AppLoading } from './AppIcon'
import { FormattedMessage } from 'react-intl'

const Frame = lazy(() => import('./McpAppFrame'))
export function InlineApp({
  part,
  id,
  name,
  uri,
  input,
  state,
  chatId,
}: {
  chatId?: number
  part: AppToolPart
  id: string
  name: string
  uri: string
  input: Record<string, unknown>
  state: AppCallState
}) {
  const node = useChatNodeId()
  const instance = useId()
  const resource = useQuery(appResource(id, uri, instance, node))
  const content = useMemo(() => {
    if (!resource.data) return
    return {
      ...resource.data,
      appId: id,
      nodeId: node,
      chatId,
      toolCallId: part.toolCallId ?? instance,
      input,
      inputPartial: state === 'streaming',
      result: state === 'done' ? appToolResult(part) : undefined,
      callTool: (params: CallToolRequest['params']) =>
        callAppTool(id, uri, resource.data.grant, params.name, params.arguments ?? {}, node, undefined, chatId),
    }
  }, [resource.data, part, input, state, node, id, uri, instance, chatId])
  if (resource.error)
    return (
      <TraceLine role="alert" status="error">
        {resource.error.message}{' '}
        <button onClick={() => void resource.refetch()}>
          <FormattedMessage id="editor.chat.loadFailed.retry" defaultMessage="Try again" />
        </button>
      </TraceLine>
    )
  const loading = <AppLoading appId={id} nodeId={node} title={name} inline className="my-3 w-full max-w-xl" />
  return content ? (
    <Suspense fallback={loading}>
      <Frame content={content} title={name} />
    </Suspense>
  ) : (
    loading
  )
}
