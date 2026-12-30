import { useEffect, useLayoutEffect, useState } from 'react'
import { toast } from 'sonner'
import { FormattedMessage, useIntl } from 'react-intl'
import { Folder } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useScopedChannelStore } from '@/stores/channel-store'
import { useChatNodeId } from '@/lib/chat-api-context'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { usePageVisible } from '@/lib/page-visibility'
import { useNavigationStore } from '@/stores/navigation-store'
import { ChannelChat } from './ChannelChat'
import { ChannelList } from './ChannelList'
import { Input } from '@/components/ui/input'
import { useMutation } from '@tanstack/react-query'
import { useResettableState } from '@/hooks/useResettableState'

interface ChannelsViewProps {
  /** One project's channels, or null for every project's. */
  projectFilter: number | null
  onOpenTask: (taskId: number) => void
  /** The "new channel" dialog, opened from the page's header. */
  newChannelOpen: boolean
  onNewChannelOpenChange: (open: boolean) => void
}

export function ChannelsView({ projectFilter, onOpenTask, newChannelOpen, onNewChannelOpenChange }: ChannelsViewProps) {
  const nodeId = useChatNodeId()
  const route = useNavigationStore((s) => (s.main.kind === 'board' && s.main.view === 'channels' ? s.main : null))
  const channels = useScopedChannelStore((s) => s.channels)
  const loadChannels = useScopedChannelStore((s) => s.loadChannels)
  const activeId = useScopedChannelStore((s) => s.activeChannelId)
  const setActiveChannel = useScopedChannelStore((s) => s.setActiveChannel)
  const [focus, setFocus, resetFocus] = useResettableState<{ channelId: number; messageId: number } | null>(null)
  const visible = usePageVisible()
  const active = channels.find((c) => c.id === activeId)
  const open = (channelId?: number) =>
    useNavigationStore.getState().showMain({ kind: 'board', view: 'channels', nodeId, channelId })

  // The sidebar can create a remote channel while this machine's page stays mounted.
  const missing = route?.channelId != null && !channels.some((c) => c.id === route.channelId)
  useEffect(() => {
    if (nodeId && missing) {
      void loadChannels(null).catch((e) => toast.error(e.message))
    }
  }, [missing, route, nodeId, loadChannels])

  // Keep a hidden conversation mounted. A new navigation resets its thread and
  // consumes only the message jump, leaving the channel in Back/Forward history.
  const here = route && route.nodeId === nodeId ? route : null
  useLayoutEffect(() => {
    if (here) setActiveChannel(here.channelId ?? null)
  }, [here, setActiveChannel])
  const [followed, setFollowed] = useState<typeof here>(null)
  if (here && followed !== here) {
    setFollowed(here)
    resetFocus(
      here.channelId != null && here.messageId != null
        ? { channelId: here.channelId, messageId: here.messageId }
        : null,
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {active ? (
        <ChannelChat
          key={active.id}
          channelId={active.id}
          onOpenTask={onOpenTask}
          onBack={() => open()}
          focusMessageId={focus?.channelId === active.id ? focus.messageId : null}
          onFocusConsumed={() => setFocus(null)}
        />
      ) : (
        <div data-testid="channel-list" className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-4 pt-3">
          <ChannelList shown={visible} />
        </div>
      )}
      {newChannelOpen && (
        <NewChannelDialog
          defaultProjectId={projectFilter}
          onClose={() => onNewChannelOpenChange(false)}
          onCreated={(channelId) => {
            onNewChannelOpenChange(false)
            open(channelId)
          }}
        />
      )}
    </div>
  )
}

export function NewChannelDialog({
  defaultProjectId,
  onClose,
  onCreated,
}: {
  defaultProjectId: number | null
  onClose: () => void
  onCreated: (channelId: number) => void
}) {
  const intl = useIntl()
  const nodeId = useChatNodeId()
  const projects = useProjectStore((s) => projectsOn(s, nodeId))
  const createChannel = useScopedChannelStore((s) => s.createChannel)
  useEffect(() => {
    if (nodeId && !useProjectStore.getState().remoteProjects[nodeId]?.loaded) {
      void useProjectStore.getState().loadRemoteProjects(nodeId)
    }
  }, [nodeId])
  const [projectId, setProjectId] = useState(defaultProjectId != null ? String(defaultProjectId) : 'none')
  const [name, setName] = useState('')

  const { mutate: create, isPending: saving } = useMutation({
    mutationFn: (channelName: string) => createChannel(projectId === 'none' ? null : Number(projectId), channelName),
    onSuccess: (channel) => onCreated(channel.id),
    onError: (e) => toast.error(e.message),
  })
  const submit = () => {
    const trimmed = name.trim()
    if (trimmed && !saving) create(trimmed)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent aria-describedby={undefined} className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage id="mobile.channel.newChannel" defaultMessage="New channel" />
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          <Select value={projectId} onValueChange={setProjectId}>
            <SelectTrigger className="w-full">
              <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="mr-auto min-w-0 truncate">
                <SelectValue
                  placeholder={intl.formatMessage({ id: 'task.new.project', defaultMessage: 'Repository' })}
                />
              </span>
            </SelectTrigger>
            <SelectContent position="popper" align="start" sideOffset={6}>
              <SelectItem value="none">
                <FormattedMessage id="channel.noRepository" defaultMessage="No repository" />
              </SelectItem>
              {projects.map((p) => (
                <SelectItem key={p.id} value={String(p.id)}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
            }}
            placeholder={intl.formatMessage({ id: 'channel.newChannelPlaceholder', defaultMessage: 'channel-name' })}
          />
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="channel.newChannelProjectHint"
              defaultMessage="Link a repository to use its task board and start threads in Git worktrees."
            />
          </p>
        </div>

        <DialogFooter>
          <Button size="sm" variant="ghost" className="h-8" onClick={onClose}>
            <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-8"
            disabled={!name.trim() || saving}
            onClick={() => submit()}
          >
            <FormattedMessage id="common.create" defaultMessage="Create" />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
