import { Loading, LoadFailed } from '@/components/ui/load-state'
import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChannelStoreContext, createChannelStore } from '@/stores/channel-store'
import { createTaskStore, TaskStoreContext } from '@/stores/task-store'
import { useProjectStore } from '@/stores/project-store'
import { MachineScope } from '@/components/coordinator/MachineTarget'
import { subscribeEvents } from '@/lib/event-stream'
import { applyChannelUnread, channelUnreadKey } from '@/lib/channel-queries'
import type { InboxEvent } from '@/types/notification'
import { watchBoard } from '@/lib/machine-task-queries'
import { FormattedMessage } from 'react-intl'

export function ChannelScope({
  nodeId,
  children,
  formOnly,
  onExit,
}: {
  nodeId?: string
  children: ReactNode
  formOnly?: boolean
  onExit?: () => void
}) {
  if (!nodeId) return <>{children}</>
  return (
    <MachineScope nodeId={nodeId}>
      <RemoteChannels onExit={onExit} nodeId={nodeId} formOnly={formOnly}>
        {children}
      </RemoteChannels>
    </MachineScope>
  )
}

function RemoteChannels({
  nodeId,
  children,
  formOnly,
  onExit,
}: {
  nodeId: string
  children: ReactNode
  formOnly?: boolean
  onExit?: () => void
}) {
  const client = useQueryClient()
  const [store] = useState(() => createChannelStore(nodeId, client))
  const [tasks] = useState(() => createTaskStore(nodeId))
  const directory = useQuery({
    queryKey: ['channel-directory', nodeId],
    enabled: !formOnly,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { loadAgents, loadSessions, loadChannels } = store.getState()
      await Promise.all([
        loadChannels(null),
        loadAgents(),
        loadSessions(null),
        useProjectStore.getState().loadRemoteProjects(nodeId),
      ])
      const error = useProjectStore.getState().remoteProjects[nodeId]?.error
      if (error) throw new Error(error)
      return true
    },
  })
  useEffect(() => {
    if (formOnly) return
    const stop = watchBoard(nodeId, tasks)
    const inbox = subscribeEvents<InboxEvent>(
      'inbox',
      {
        onEvent: (event) => {
          if (event.type === 'channel_unread') applyChannelUnread(client, event.unread)
        },
        onOpen: () => void client.invalidateQueries({ queryKey: channelUnreadKey }),
      },
      nodeId,
    )
    return () => {
      stop()
      inbox.close()
    }
  }, [client, formOnly, nodeId, tasks])

  if (!formOnly && directory.isPending) return <Loading className="h-full" />
  if (directory.isLoadingError)
    return (
      <>
        {onExit && (
          <button className="mt-[env(safe-area-inset-top)] h-12 px-4 text-tint" onClick={onExit}>
            <FormattedMessage id="common.back" defaultMessage="Back" />
          </button>
        )}
        <LoadFailed retry={directory.refetch} />
      </>
    )
  return (
    <ChannelStoreContext.Provider value={store}>
      <TaskStoreContext.Provider value={tasks}>{children}</TaskStoreContext.Provider>
    </ChannelStoreContext.Provider>
  )
}
