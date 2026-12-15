import { useStore } from "zustand"
import type { ThreadSelection } from "@/components/logical-project/project-thread-context"
import { useIntl } from "react-intl"
import { History, Loader2 } from "lucide-react"
import type { WorkItem, CoordinatorWork } from "@shared/coordinators"
import { Empty } from "@/components/assistant/shared"
import { WorkRow } from "@/components/coordinator/WorkList"
import { ProjectThread } from "@/components/logical-project/ProjectThread"
import { coordinatorErrorMessage } from "@/lib/coordinator-queries"
import type { ProjectMachine } from "@/lib/coordinator-machines"

export function BotActivity({ chatId, machine, data, error, selection, onOpen }: {
  chatId: number
  machine: ProjectMachine
  data?: CoordinatorWork
  error: Error | null
  selection: ThreadSelection
  onOpen: (item: WorkItem) => void
}) {
  const intl = useIntl()
  const items = data?.items.filter(item => item.chat.nodeId === machine.nodeId) ?? []
  const selectedId = useStore(selection, s => s.chat?.chatId)
  const selected = items.find(item => item.worker && item.chat.chatId === selectedId)
  const open = (item: WorkItem) => item.worker ? selection.setState({ chat: item.chat }) : onOpen(item)

  return <>
    {selected && <ProjectThread item={selected} dispatched nodeId={machine.remoteId} machine={machine.label}
      onBack={() => selection.setState({ chat: undefined })} onExpand={() => onOpen(selected)} />}
    <div className={selected ? "hidden" : "min-h-0 flex-1 overflow-y-auto px-2 py-2 scroll-fade-y"} data-testid="bot-activity">
      {!data && !error && <Loader2 className="mx-auto my-8 size-4 animate-spin text-muted-foreground" />}
      {error && <p role="alert" className="px-2 py-3 text-xs text-destructive">{coordinatorErrorMessage(intl, error)}</p>}
      {data && !error && !items.length && (
        <Empty icon={History}
          title={intl.formatMessage({ id: "bots.activityEmpty", defaultMessage: "No activity yet" })}
          text={intl.formatMessage({ id: "bots.activityHint", defaultMessage: "Ask this bot to do something. You can follow its progress here while you chat." })}
        />
      )}
      {items.map(item => <WorkRow key={item.chat.chatId} coordinatorChatId={chatId}
        remoteHost={machine.remoteId} machine={machine} offline={!machine.online || !!error}
        item={item} activity onOpen={open} />)}
    </div>
  </>
}
