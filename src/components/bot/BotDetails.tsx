import type { ReactNode } from "react"
import { useIntl } from "react-intl"
import { useQuery } from "@tanstack/react-query"
import { Hash, ListChecks, MessagesSquare, Pencil, Pin, PinOff } from "lucide-react"
import type { Agent } from "@/types/channel"
import type { WorkItem } from "@shared/coordinators"
import { Button } from "@/components/ui/button"
import { BotAvatar } from "@/components/icons/BotAvatar"
import { BotConnections } from "./BotConnections"
import { BotProfileFiles } from "./BotProfileFiles"
import { ProjectMark } from "@/components/coordinator/Identity"
import { workTitle } from "@/components/coordinator/WorkList"
import { onNode, useChatApi, useChatNodeId } from "@/lib/chat-api-context"
import { botRole, useBotPins } from "@/lib/bot-queries"
import { coordinatorErrorMessage, coordinatorKeys, useCoordinatorWork, useLogicalProjects, workStateLabel } from "@/lib/coordinator-queries"
import { useNavigationStore } from "@/stores/navigation-store"
import { useModelDisplayName } from "@/lib/provider-queries"
import { codingAgentName } from "@/components/assistant/CodingAgentCard"

const row = "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-left hover:bg-row-hover"
const action = "size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"

export function BotDetails({ bot, chatId, cwd, machine, onOpen, onEdit }: {
  bot: Agent
  chatId: number
  cwd: string
  machine?: string | null
  onOpen: (item: WorkItem) => void
  onEdit: () => void
}) {
  const intl = useIntl()
  const nodeId = useChatNodeId()
  const { ids, setPinned } = useBotPins(nodeId)
  const modelName = useModelDisplayName(bot.provider, bot.model, nodeId)
  const pinned = ids.includes(bot.id)
  const pinLabel = pinned ? intl.formatMessage({ id: "bots.unpin", defaultMessage: "Unpin from sidebar" })
    : intl.formatMessage({ id: "bots.pin", defaultMessage: "Pin to sidebar" })
  const editLabel = intl.formatMessage({ id: "bots.edit", defaultMessage: "Edit bot" })
  const role = botRole(bot)

  return (
    <div className="min-h-0 flex-1 divide-y divide-border/40 overflow-y-auto scroll-fade-y px-4 pb-4">
      <header className="py-4">
        <div className="flex items-center gap-2.5">
          <BotAvatar bot={bot} className="size-10" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-0.5">
              <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight" title={bot.name}>{bot.name}</h2>
              <Button type="button" variant="ghost" size="icon" className={action} aria-label={pinLabel} title={pinLabel}
                onClick={() => setPinned(bot.id, !pinned)}>
                {pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
              </Button>
              <Button type="button" variant="ghost" size="icon" className={action} aria-label={editLabel} title={editLabel}
                onClick={onEdit} data-testid="bot-edit">
                <Pencil className="size-3.5" />
              </Button>
            </div>
            <p className="truncate text-xs text-muted-foreground" title={`${bot.provider} · ${bot.model}`}>
              {codingAgentName(bot.provider)} · {modelName ?? intl.formatMessage({ id: "bots.defaultModel", defaultMessage: "Default model" })}
            </p>
          </div>
        </div>
        {role && <p className="mt-3 break-words text-[13px] leading-5 text-foreground/80">{role}</p>}
      </header>
      <section className="py-3">
        <div className="flex min-h-7 items-center justify-between gap-2">
          <h3 className="shrink-0 text-[13px] font-semibold">{intl.formatMessage({ id: "bots.directory", defaultMessage: "Working directory" })}</h3>
          {machine && <span title={machine} className="min-w-0 truncate text-xs text-muted-foreground">{machine}</span>}
        </div>
        <p dir="rtl" title={cwd} className="mt-1 select-all truncate text-left font-mono text-xs leading-5 text-muted-foreground"><bdi dir="ltr">{cwd}</bdi></p>
      </section>
      <BotConnections bot={bot} />
      <Projects botId={bot.id} />
      <Channels chatId={chatId} />
      <AssignedWork chatId={chatId} onOpen={onOpen} />
      <BotProfileFiles chatId={chatId} name={bot.name} />
    </div>
  )
}

function Entries({ title, empty, query, children }: {
  title: string
  empty: string
  query: { isPending: boolean; error: Error | null; refetch: () => Promise<unknown> }
  children: ReactNode[]
}) {
  const intl = useIntl()
  return <section className="py-3" aria-label={title}>
    <div className="flex min-h-7 items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-[13px] font-semibold">
        {title}
        {children.length > 0 && <span className="text-xs font-normal tabular-nums text-muted-foreground">{children.length}</span>}
      </h3>
      {!children.length && !query.error && <span className="text-right text-xs text-muted-foreground">
        {query.isPending ? intl.formatMessage({ id: "common.loading", defaultMessage: "Loading…" }) : empty}
      </span>}
    </div>
    {query.error && <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground" role="alert">
      {coordinatorErrorMessage(intl, query.error)}
      <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>{intl.formatMessage({ id: "common.retry", defaultMessage: "Retry" })}</Button>
    </div>}
    {children.length > 0 && <div className="-mx-2 mt-1">{children}</div>}
  </section>
}

function Projects({ botId }: { botId: number }) {
  const intl = useIntl()
  const nodeId = useChatNodeId()
  const query = useLogicalProjects(nodeId)
  return <Entries query={query} title={intl.formatMessage({ id: "sidebar.projects", defaultMessage: "Projects" })}
    empty={intl.formatMessage({ id: "bots.noProjects", defaultMessage: "No linked projects" })}>
    {query.projects.filter(p => p.links.some(({ target }) =>
      target.kind === "bot" && target.id === botId && target.nodeId === p.coordinatorRef.nodeId
    )).map(p => <button key={p.logicalProjectId} className={row} onClick={() =>
      useNavigationStore.getState().showMain({ kind: "project", logicalProjectId: p.logicalProjectId, nodeId })}>
      <ProjectMark id={p.logicalProjectId} className="size-4" />
      <span className="truncate">{p.name}</span>
    </button>)}
  </Entries>
}

function Channels({ chatId }: { chatId: number }) {
  const intl = useIntl()
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const query = useQuery({ queryKey: onNode([...coordinatorKeys.all, "channels", chatId], nodeId), queryFn: () => api.botChannels(chatId) })
  return <Entries query={query} title={intl.formatMessage({ id: "sidebar.channels", defaultMessage: "Channels" })}
    empty={intl.formatMessage({ id: "bots.noChannels", defaultMessage: "No channels joined" })}>
    {(query.data?.items ?? []).map(c =>
      <button key={c.id} className={row} onClick={() => {
        useNavigationStore.getState().showMain({ kind: "board", view: "channels", nodeId, channelId: c.id })
      }}><Hash className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{c.name}</span></button>
    )}
  </Entries>
}

function AssignedWork({ chatId, onOpen }: { chatId: number; onOpen: (item: WorkItem) => void }) {
  const intl = useIntl()
  const nodeId = useChatNodeId()
  const query = useCoordinatorWork(chatId, { nodeId })
  return <Entries query={query} title={intl.formatMessage({ id: "bots.assigned", defaultMessage: "Assigned work" })}
    empty={intl.formatMessage({ id: "bots.noWork", defaultMessage: "No assignments" })}>
    {(query.data?.items ?? []).filter(item => !item.worker && !item.dispatchedByBot).map(item => {
      const task = item.sources.find(s => s.kind === "task")
      const source = task ? intl.formatMessage({ id: "bots.taskSource", defaultMessage: "Task #{id}" }, { id: task.id })
        : item.sourceLabel ?? intl.formatMessage({ id: "bots.threadSource", defaultMessage: "Thread" })
      const Icon = task ? ListChecks : MessagesSquare
      return <button className={row} key={item.chat.chatId} onClick={() => onOpen(item)}>
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{workTitle(intl, item)}</span>
          <span className="block truncate text-xs text-muted-foreground">{source}</span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{workStateLabel(intl, item.state)}</span>
      </button>
    })}
  </Entries>
}
