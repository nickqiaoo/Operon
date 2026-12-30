import { useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { Hash, Pin, PinOff } from 'lucide-react'
import { useDirectoryMachines } from '@/components/coordinator/Directory'
import { SidebarDot } from '@/components/coordinator/SidebarDot'
import { CreateOnMachine } from '@/components/coordinator/MachineTarget'
import {
  RemoteNodeStatus,
  SHOWN,
  SidebarGroupHeading,
  useGroupCollapsed,
  ViewAllRow,
} from '@/components/coordinator/SidebarGroups'
import { apiOn, onNode } from '@/lib/chat-api-context'
import { attentionOf, channelUnreadKey, hasUnread, toUnreadMap, useChannelUnreadMap } from '@/lib/channel-queries'
import { machineStorageKey } from '@/lib/machine-storage'
import { trackEvent } from '@/lib/analytics'
import { ContextMenu } from '@/components/ui/context-menu'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { remoteChannelsKey, useChannelStore } from '@/stores/channel-store'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { UNREAD_CAP } from '@/types/channel'
import { useLocalChannelList } from './ChannelList'
import { ChannelScope } from './ChannelScope'
import { NewChannelDialog } from './ChannelsView'

export function SidebarChannelsGroup({ onNavigate }: { onNavigate: () => void }) {
  const intl = useIntl()
  const [creating, setCreating] = useState(false)
  const collapsed = useGroupCollapsed('channels')
  const pins = useCoordinatorUiStore((s) => s.pinnedChannels)
  const togglePin = useCoordinatorUiStore((s) => s.toggleChannelPin)
  const route = useNavigationStore((s) => (s.main.kind === 'board' && s.main.view === 'channels' ? s.main : null))
  const { machines } = useDirectoryMachines()
  const peers = machines.flatMap(({ nodeId, online }) => (nodeId && online ? [nodeId] : []))
  const local = useChannelStore((s) => s.channels)
  useLocalChannelList(true, true)
  const projects = useProjectStore((s) => s.projects)
  const remoteProjects = useProjectStore((s) => s.remoteProjects)
  const localUnread = useChannelUnreadMap()
  const lists = useQueries({
    queries: peers.map((nodeId) => ({
      queryKey: remoteChannelsKey(nodeId),
      queryFn: () => apiOn(nodeId).channelList(null),
      refetchInterval: 60_000,
      retry: false,
    })),
  })
  const unread = useQueries({
    queries: peers.map((nodeId) => ({
      queryKey: onNode(channelUnreadKey, nodeId),
      queryFn: async () => (await apiOn(nodeId).channelUnreadList()).channels,
      select: toUnreadMap,
      staleTime: Infinity,
      retry: false,
    })),
  })
  // Unpinned ones come after every pinned one.
  const place = (pin: number) => (pin < 0 ? pins.length : pin)
  const rows = machines
    .flatMap(({ nodeId, label, online }) => {
      if (!online) return []
      const index = nodeId ? peers.indexOf(nodeId) : -1
      const channels = nodeId ? (lists[index].data?.channels ?? []) : local
      const counts = nodeId ? unread[index].data : localUnread
      return channels.map((channel) => {
        const key = machineStorageKey(nodeId) + ':' + channel.id
        const active = route?.nodeId === nodeId && route?.channelId === channel.id
        const entry = counts?.get(channel.id)
        const pending = attentionOf(entry)
        const fresh = !active && hasUnread(entry)
        const pin = pins.indexOf(key)
        return { channel, nodeId, label, key, active, pending, fresh, count: entry?.unread ?? 0, pin }
      })
    })
    .sort(
      (a, b) => place(a.pin) - place(b.pin) || b.channel.createdAt - a.channel.createdAt || b.channel.id - a.channel.id,
    )
  const limit = SHOWN + rows.filter((r) => r.pin >= 0).length
  const visible = rows.filter((r, i) => i < limit || r.active || r.pending || r.fresh)
  const pending = rows.reduce((n, r) => n + r.pending, 0)
  const badge = pending || rows.filter((r) => r.fresh).length
  const title = intl.formatMessage({ id: 'sidebar.channels', defaultMessage: 'Channels' })
  const open = (nodeId?: string, channelId?: number) => {
    useNavigationStore.getState().showMain({ kind: 'board', view: 'channels', nodeId, channelId })
    trackEvent('page_opened', { page: 'channels' })
    onNavigate()
  }
  const directory = () => open(route?.nodeId)
  return (
    <section aria-label={title} className="pt-2">
      {peers.map((nodeId) => (
        <RemoteNodeStatus key={nodeId} nodeId={nodeId} />
      ))}
      {creating && (
        <CreateOnMachine onClose={() => setCreating(false)}>
          {(nodeId) => (
            <ChannelScope nodeId={nodeId} formOnly>
              <NewChannelDialog
                defaultProjectId={null}
                onClose={() => setCreating(false)}
                onCreated={(id) => {
                  setCreating(false)
                  open(nodeId, id)
                }}
              />
            </ChannelScope>
          )}
        </CreateOnMachine>
      )}
      <SidebarGroupHeading
        group="channels"
        title={title}
        active={!!route && route.channelId == null}
        onOpenPage={directory}
        onAdd={() => setCreating(true)}
        addLabel={intl.formatMessage({ id: 'mobile.channel.newChannel', defaultMessage: 'New channel' })}
        actions={
          collapsed &&
          badge > 0 && (
            <button
              data-sidebar-activity=""
              type="button"
              onClick={() => useCoordinatorUiStore.getState().setGroupCollapsed('channels', false)}
              className={cn(
                'rounded-full px-1.5 text-xs tabular-nums',
                pending ? 'bg-accent-warm text-white' : 'text-tint',
              )}
            >
              {badge > 99 ? '99+' : badge}
            </button>
          )
        }
      />
      {!collapsed && (
        <div className="space-y-px px-2">
          {visible.map(({ channel, nodeId, label, key, active, pending, fresh, count, pin }) => {
            const pinned = pin >= 0
            const pinLabel = pinned
              ? intl.formatMessage({ id: 'bots.unpin', defaultMessage: 'Unpin from sidebar' })
              : intl.formatMessage({ id: 'bots.pin', defaultMessage: 'Pin to sidebar' })
            const duplicate = rows.some((r) => r.nodeId === nodeId && r.key !== key && r.channel.name === channel.name)
            const repo =
              duplicate && channel.projectId != null
                ? projectsOn({ projects, remoteProjects }, nodeId).find((p) => p.id === channel.projectId)?.name
                : undefined
            const source = [machines.length > 1 && label, repo].filter(Boolean).join(' · ')
            const number = pending || (fresh ? count : 0)
            return (
              <ContextMenu
                key={key}
                menu={
                  <DropdownMenuItem onSelect={() => togglePin(key)}>
                    {pinned ? <PinOff /> : <Pin />}
                    {pinLabel}
                  </DropdownMenuItem>
                }
              >
                <div
                  className={cn('group/channel relative rounded-lg', active ? 'bg-row-selected' : 'hover:bg-row-hover')}
                >
                  <button
                    type="button"
                    onClick={() => open(nodeId, channel.id)}
                    aria-current={active ? 'page' : undefined}
                    data-sidebar-activity={pending || fresh ? '' : undefined}
                    title={[channel.name, source].filter(Boolean).join(' · ')}
                    className={cn(
                      'flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg pl-2 pr-8 [@media(hover:none)]:pr-14 text-left text-sm [@media(pointer:coarse)]:h-10',
                      active || fresh || pending ? 'font-semibold text-foreground' : 'text-foreground/80',
                    )}
                  >
                    <Hash className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                    <span className="min-w-0 truncate">{channel.name}</span>
                    {source && (
                      <span className="max-w-[45%] truncate text-xs font-normal text-muted-foreground">{source}</span>
                    )}
                    <span className="absolute right-2 flex min-w-4 justify-center group-hover/channel:invisible group-has-[button:focus-visible]/channel:invisible [@media(hover:none)]:right-8">
                      {number > 0 ? (
                        <span
                          className={cn(
                            'block text-center text-xs tabular-nums',
                            pending ? 'min-w-4 rounded-full bg-accent-warm px-1 text-white' : 'text-tint',
                          )}
                        >
                          {number >= UNREAD_CAP ? '99+' : number}
                        </span>
                      ) : fresh ? (
                        <SidebarDot
                          className="bg-tint"
                          label={intl.formatMessage({ id: 'sidebar.unread', defaultMessage: 'Unread' })}
                        />
                      ) : (
                        pinned && <Pin className="size-3.5 text-muted-foreground" />
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => togglePin(key)}
                    aria-label={pinLabel}
                    title={pinLabel}
                    className="absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-accent-hover focus-visible:opacity-100 group-hover/channel:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                  </button>
                </div>
              </ContextMenu>
            )
          })}
          {visible.length < rows.length && <ViewAllRow onClick={directory} testId="sidebar-channels-view-all" />}
        </div>
      )}
    </section>
  )
}
