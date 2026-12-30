import { usePhonePanels } from '@/components/coordinator/PhonePanels'
import { useNavigationStore } from '@/stores/navigation-store'
import { useStore } from 'zustand'
import type { ThreadSelection } from '@/components/logical-project/project-thread-context'
import { useIntl } from 'react-intl'
import { History, Loader2 } from 'lucide-react'
import type { WorkItem, CoordinatorWork } from '@shared/coordinators'
import { WorkRow } from '@/components/coordinator/WorkList'
import { ProjectThread } from '@/components/logical-project/ProjectThread'
import { ChatReadOnlyContext } from '@/lib/chat-read-only'
import { coordinatorErrorMessage } from '@/lib/coordinator-queries'
import type { ProjectMachine } from '@/lib/coordinator-machines'
import { EmptyState } from '@/components/ui/empty-state'

export function isBotThread(item: WorkItem) {
  return (!!item.worker && item.worker !== 'heartbeat') || item.dispatchedByBot === true
}

export function BotActivity({
  chatId,
  machine,
  data,
  error,
  selection,
  onOpen,
}: {
  chatId: number
  machine: ProjectMachine
  data?: CoordinatorWork
  error: Error | null
  selection: ThreadSelection
  onOpen: (item: WorkItem) => void
}) {
  const intl = useIntl()
  const phone = usePhonePanels()
  const offset = phone?.contentOffset
  const items =
    data?.items.filter(
      (item) => item.chat.nodeId === machine.nodeId && item.worker !== 'heartbeat' && !item.channelConversation,
    ) ?? []
  const selectedId = useStore(selection, (s) => s.chat?.chatId)
  const expanded = useNavigationStore((s) => (s.main.kind === 'bot' ? s.main.thread?.chatId : undefined))
  const selected = selectedId === expanded ? undefined : items.find((item) => item.chat.chatId === selectedId)
  const dispatched = !!selected && isBotThread(selected)
  const readOnly =
    selected && !dispatched && !selected.allowed.includes('send')
      ? {
          chatId: selected.chat.chatId,
          reason: intl.formatMessage({
            id: 'bots.activityReadOnly',
            defaultMessage: 'This conversation is read-only in Activity.',
          }),
        }
      : null

  return (
    <>
      {selected && (
        <ChatReadOnlyContext value={readOnly}>
          <ProjectThread
            key={selected.chat.chatId}
            item={selected}
            activity
            dispatched={dispatched}
            useHostFolder={dispatched}
            nodeId={machine.remoteId}
            machine={machine.label}
            onBack={() => selection.setState({ chat: undefined })}
            onExpand={() => onOpen(selected)}
          />
        </ChatReadOnlyContext>
      )}
      <div
        className={
          selected && !phone?.previewingThreads
            ? 'hidden'
            : 'min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-[calc(0.5rem+var(--sheet-bottom,0px))] scroll-fade-y'
        }
        data-testid="bot-activity"
        style={offset ? { paddingTop: `calc(${offset} + 0.5rem)` } : undefined}
      >
        {!data && !error && <Loader2 className="mx-auto my-8 size-4 animate-spin text-muted-foreground" />}
        {error && (
          <p role="alert" className="px-2 py-3 text-xs text-destructive">
            {coordinatorErrorMessage(intl, error)}
          </p>
        )}
        {data && !error && !items.length && (
          <EmptyState
            icon={History}
            title={intl.formatMessage({ id: 'bots.activityEmpty', defaultMessage: 'No activity yet' })}
            description={intl.formatMessage({
              id: 'bots.activityHint',
              defaultMessage: 'Follow this bot’s tasks and scheduled runs here.',
            })}
          />
        )}
        {items.map((item) => (
          <WorkRow
            key={item.chat.chatId}
            coordinatorChatId={chatId}
            remoteHost={machine.remoteId}
            machine={machine}
            offline={!machine.online || !!error}
            item={item}
            activity
            onOpen={(item) => selection.setState({ chat: item.chat })}
          />
        ))}
      </div>
    </>
  )
}
