import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema, type CallToolRequest } from '@modelcontextprotocol/sdk/types.js'
import { SCHEDULE_APP_MIME_TYPE, SCHEDULE_APP_URI } from '@shared/schedule-app'
import McpAppFrame from '@/components/mcp-apps/McpAppFrame'
import { TraceLine, TraceTitle } from '@/components/ui/trace'
import { apiAuthHeaders, getBaseUrl } from '@/lib/api-client'
import { cronjobKeys } from '@/lib/cronjob-queries'
import { queryClient } from '@/lib/query-client'
import { useChatDbId } from './chat-db-id-context'
import { FormattedMessage, useIntl } from 'react-intl'

async function withClient<T>(chatId: number | undefined, run: (client: Client) => Promise<T>) {
  const url = new URL((await getBaseUrl()) + '/schedule-mcp')
  if (chatId !== undefined) url.searchParams.set('chatId', String(chatId))
  const client = new Client({ name: 'operon-schedule-ui', version: '1.0.0' })
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: apiAuthHeaders() } }))
    return await run(client)
  } finally {
    await client.close()
  }
}
export default function ScheduleTaskApp({ taskId }: { taskId: number }) {
  const intl = useIntl()
  const chatId = useChatDbId()
  const query = useQuery({
    queryKey: ['schedule-app', chatId, taskId],
    queryFn: () =>
      withClient(chatId, async (client) => {
        const [resource, raw] = await Promise.all([
          client.readResource({ uri: SCHEDULE_APP_URI }),
          client.callTool({ name: 'schedule_get', arguments: { id: taskId } }),
        ])
        const result = CallToolResultSchema.parse(raw)
        if (result.isError)
          throw Error(result.content.find((c) => c.type === 'text')?.text ?? 'Scheduled task unavailable')
        const html = resource.contents.find((c) => c.uri === SCHEDULE_APP_URI && c.mimeType === SCHEDULE_APP_MIME_TYPE)
        if (!html || !('text' in html)) throw Error('Scheduled task editor unavailable')
        return { html: html.text, result }
      }),
    refetchOnWindowFocus: false,
  })
  const content = useMemo(
    () =>
      query.data && {
        ...query.data,
        toolCallId: 'schedule-' + taskId,
        input: { id: taskId },
        callTool: async (params: CallToolRequest['params']) => {
          if (!['schedule_get', 'schedule_update'].includes(params.name) || params.arguments?.id !== taskId)
            throw Error('This editor can only read or update its own scheduled task.')
          if (Object.keys(params.arguments).some((k) => !['id', 'name', 'prompt', 'schedule', 'enabled'].includes(k)))
            throw Error('Unsupported task field.')
          const result = await withClient(chatId, async (client) =>
            CallToolResultSchema.parse(await client.callTool({ name: params.name, arguments: params.arguments })),
          )
          if (params.name === 'schedule_update' && !result.isError)
            await queryClient.invalidateQueries({ queryKey: cronjobKeys.list() })
          return result
        },
      },
    [query.data, chatId, taskId],
  )
  if (query.error)
    return (
      <TraceLine role="alert" status="error">
        {query.error.message}{' '}
        <button onClick={() => void query.refetch()}>
          <FormattedMessage id="editor.chat.loadFailed.retry" defaultMessage="Try again" />
        </button>
      </TraceLine>
    )
  return content ? (
    <McpAppFrame
      content={content}
      title={intl.formatMessage({ id: 'editor.scheduleTask.editor', defaultMessage: 'Scheduled task editor' })}
    />
  ) : (
    <TraceLine role="status" status="running">
      <TraceTitle>
        <FormattedMessage id="editor.scheduleTask.loading" defaultMessage="Loading scheduled task…" />
      </TraceTitle>
    </TraceLine>
  )
}
