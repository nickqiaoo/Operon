import { useLayoutEffect } from 'react'
import { usePhonePanels } from '@/components/coordinator/PhonePanels'
import { NATIVE_FOOTER_SPACE } from '@/components/mobile/MobileHeader'
import { useNavigationStore } from '@/stores/navigation-store'
import { useStore } from 'zustand'
import type { ThreadSelection } from './project-thread-context'
import { useIntl } from 'react-intl'
import { ChevronDown, Loader2, MessageSquarePlus, Plus, SquarePen } from 'lucide-react'
import type { CoordinatorWork, LogicalProject, WireChatRef, WorkItem } from '@shared/coordinators'
import { toast } from 'sonner'
import { chatKey, sameChat } from '@/lib/chat-ref'
import { useThreadAttempts, recheckThread } from '@/lib/coordinator-dispatch'
import { coordinatorErrorMessage } from '@/lib/coordinator-queries'
import type { ProjectMachine } from '@/lib/coordinator-machines'
import { ProjectTasks } from './ProjectTasks'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PullBar, type DeliveryTarget } from './PullRequests'
import { ProjectThread } from './ProjectThread'
import { WorkGroups, WorkRow } from '@/components/coordinator/WorkList'
import type { OpenChat } from '@/lib/active-conversations'
import { isDispatchedChat, openWorkItem } from '@/lib/coordinator-navigation'

/**
 * Overview: the Project's cards with the threads working on them, then every
 * other thread by what it wants: Needs you, Working, Failed, Completed folded; New thread and Add existing chat at the foot.
 */
export function ProjectOverview({
  project,
  work,
  error,
  onOpenChat,
  onCreate,
  machines,
  selection,
  remoteHost,
  pullTarget,
  onBackToPulls,
}: {
  pullTarget?: DeliveryTarget
  onBackToPulls?: () => void
  remoteHost?: string
  machines: ProjectMachine[]
  selection: ThreadSelection
  onCreate: (kind: 'thread' | 'chat') => void
  project: LogicalProject
  /** Undefined until the first read answers. */
  work: CoordinatorWork | undefined
  /** The last read failed. */
  error: unknown
  onOpenChat: OpenChat
}) {
  const intl = useIntl()
  const phone = usePhonePanels()
  const offset = phone?.contentOffset
  const setFooter = phone?.setFooter
  const selectedChat = useStore(selection, (s) => s.chat)
  const onSelect = (chat?: WireChatRef) => selection.setState({ chat })
  const attempts = useThreadAttempts((s) => s.attempts).filter(
    (a) =>
      a.projectId === project.logicalProjectId &&
      a.remoteHost === remoteHost &&
      sameChat(a.host, project.coordinatorRef),
  )
  const hostOnline = !!machines.find((m) => m.nodeId === project.coordinatorRef.nodeId)?.online
  // The two choices of the New menu below, side by side.
  const floating = !!setFooter && !project.archived && hostOnline
  useLayoutEffect(() => {
    if (!setFooter || !floating) return
    setFooter({
      actions: [
        {
          id: 'thread',
          symbol: 'square.and.pencil',
          onClick: () => onCreate('thread'),
          label: intl.formatMessage({ id: 'thread.new.title', defaultMessage: 'New thread' }),
        },
        {
          id: 'chat',
          symbol: 'plus.bubble',
          onClick: () => onCreate('chat'),
          label: intl.formatMessage({ id: 'project.addChat.title', defaultMessage: 'Add existing chat' }),
        },
      ],
    })
    return () => setFooter(undefined)
  }, [setFooter, floating, onCreate, intl])
  const tasks = work?.tasks?.filter((task) => !task.archived) ?? []
  const unavailable = new Set(work?.unavailableNodes)
  for (const item of work?.items ?? []) {
    if (!hostOnline || !machines.find((m) => m.nodeId === item.chat.nodeId)?.online) unavailable.add(item.chat.nodeId)
  }
  const dispatched = (item: WorkItem) => isDispatchedChat(project, item.chat.chatId, item.chat.nodeId)
  const canEmbed = (item: WorkItem) =>
    !project.archived &&
    !error &&
    !unavailable.has(item.chat.nodeId) &&
    (item.allowed.includes('send') ||
      item.allowed.includes('stop') ||
      (item.state === 'needs_input' && dispatched(item)))
  const expanded = useNavigationStore((s) => (s.main.kind === 'project' ? s.main.thread?.chatId : undefined))
  const selected = work?.items.find(
    (item) =>
      sameChat(item.chat, selectedChat) &&
      canEmbed(item) &&
      !(item.chat.nodeId === project.coordinatorRef.nodeId && item.chat.chatId === expanded),
  )
  const machine = machines.find((m) => m.nodeId === selected?.chat.nodeId)
  const expand = (item: WorkItem) =>
    openWorkItem(item, {
      localNodeId: machines.find((m) => !m.remoteId)?.nodeId ?? '',
      origin: { kind: 'project', logicalProjectId: project.logicalProjectId, title: project.name, nodeId: remoteHost },
      openChat: onOpenChat,
      dispatched: dispatched(item),
      unavailableMessage: intl.formatMessage({
        id: 'project.thread.unavailable',
        defaultMessage: 'This workspace is unavailable on the remote machine.',
      }),
    })
  const openThread = (item: WorkItem) => (canEmbed(item) ? onSelect(item.chat) : expand(item))
  // A card and the thread working on it are one row, in Tasks. Threads lists the rest.
  const cardChats = new Set(tasks.flatMap((task) => task.chatId ?? []))
  const isCard = (item: WorkItem) =>
    item.chat.nodeId === project.coordinatorRef.nodeId && cardChats.has(item.chat.chatId)
  const threads = new Map((work?.items ?? []).filter(isCard).map((item) => [item.chat.chatId, item]))
  const others = (work?.items ?? []).filter((item) => !isCard(item))
  const viaPull = !!pullTarget?.url && selected?.linkId === pullTarget.linkId
  return (
    <>
      {selected && (
        <ProjectThread
          key={chatKey(selected.chat)}
          item={selected}
          dispatched={dispatched(selected)}
          backToList={!viaPull}
          nodeId={machine?.remoteId}
          useHostFolder={selected.chat.nodeId === project.coordinatorRef.nodeId}
          machine={machine?.label}
          task={{ project, remoteHost }}
          composerHeader={
            selected.linkId && selected.pulls?.length ? (
              <PullBar
                defaults={project.pullPolicy}
                key={viaPull ? pullTarget.url : selected.linkId}
                item={selected}
                node={machine?.remoteId}
                parent={project.coordinatorRef.chatId}
                host={remoteHost}
                url={viaPull ? pullTarget.url : undefined}
              />
            ) : null
          }
          onBack={() => {
            onSelect()
            if (viaPull) onBackToPulls?.()
          }}
          onExpand={() => expand(selected)}
        />
      )}
      <div className={selected && !phone?.previewingThreads ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
        <div
          className="min-h-0 flex-1 overflow-y-auto scroll-fade-y py-2"
          data-testid="project-overview"
          style={{
            paddingTop: offset && `calc(${offset} + 0.5rem)`,
            paddingBottom: floating
              ? NATIVE_FOOTER_SPACE
              : project.archived || setFooter
                ? 'calc(0.5rem + var(--sheet-bottom, 0px))'
                : undefined,
          }}
        >
          {attempts.map((attempt) => (
            <div
              key={attempt.input.operationId}
              className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-muted/50 px-2 py-1.5 text-xs"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{attempt.input.prompt}</span>
                <span className="block truncate text-status-warn">
                  {machines.find((m) => m.nodeId === attempt.input.place.nodeId)?.label ?? attempt.input.place.nodeId} ·{' '}
                  {intl.formatMessage({ id: 'thread.new.unconfirmed', defaultMessage: 'Start not confirmed' })}
                </span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                disabled={attempt.busy || !hostOnline}
                onClick={() => {
                  void recheckThread(attempt)
                    .then((chat) => {
                      if (chat) onSelect(chat)
                    })
                    .catch((error) => toast.error(coordinatorErrorMessage(intl, error)))
                }}
              >
                {attempt.busy && <Loader2 className="size-3.5 animate-spin" />}
                {intl.formatMessage({ id: 'thread.new.recheck', defaultMessage: 'Check status' })}
              </Button>
            </div>
          ))}
          {tasks.length > 0 && (
            <ProjectTasks
              remoteHost={remoteHost}
              project={project}
              tasks={tasks}
              threads={threads}
              renderThread={(item, task, openTask) => (
                <WorkRow
                  coordinatorChatId={project.coordinatorRef.chatId}
                  item={item}
                  task={task}
                  onOpenTask={openTask}
                  remoteHost={remoteHost}
                  machine={machines.find((m) => m.nodeId === item.chat.nodeId)}
                  offline={!!error || unavailable.has(item.chat.nodeId)}
                  onOpen={openThread}
                />
              )}
            />
          )}
          {work || error ? (
            <WorkGroups
              coordinatorChatId={project.coordinatorRef.chatId}
              items={others}
              machines={machines}
              remoteHost={remoteHost}
              previewCompleted={tasks.length > 0}
              onOpen={openThread}
              unavailableNodes={[...unavailable]}
              error={error ?? undefined}
              emptyHint={
                attempts.length || tasks.length
                  ? undefined
                  : intl.formatMessage({
                      id: 'project.overview.hint',
                      defaultMessage:
                        'Start a thread here or ask in the project chat. You can follow its progress here.',
                    })
              }
            />
          ) : (
            <div className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}
            </div>
          )}
        </div>
        {!project.archived && !setFooter && (
          <div className="mx-3 shrink-0 border-t border-border/40 pt-3 pb-[calc(0.75rem+var(--sheet-bottom,0px))]">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 w-full gap-1.5 rounded-lg phone:h-11 bg-tint-muted text-tint-soft hover:bg-tint/15 data-[state=open]:bg-tint/15"
                  disabled={!hostOnline}
                  data-testid="project-new"
                >
                  <Plus className="size-3.5" />
                  {intl.formatMessage({ id: 'project.new.menu', defaultMessage: 'New' })}
                  <ChevronDown className="size-3.5 opacity-70" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="start"
                className="w-[var(--radix-dropdown-menu-trigger-width)] min-w-56"
              >
                <DropdownMenuItem
                  className="items-start gap-2.5 py-2"
                  data-testid="project-new-thread"
                  onSelect={() => onCreate('thread')}
                >
                  <SquarePen className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {intl.formatMessage({ id: 'thread.new.title', defaultMessage: 'New thread' })}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {intl.formatMessage({
                        id: 'project.new.threadHint',
                        defaultMessage: 'Start separate work in this project',
                      })}
                    </span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="items-start gap-2.5 py-2"
                  data-testid="project-add-chat"
                  onSelect={() => onCreate('chat')}
                >
                  <MessageSquarePlus className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {intl.formatMessage({ id: 'project.addChat.title', defaultMessage: 'Add existing chat' })}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {intl.formatMessage({
                        id: 'project.new.chatHint',
                        defaultMessage: 'Link a chat you already started',
                      })}
                    </span>
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </>
  )
}
