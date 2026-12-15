import { createPortal } from "react-dom"
import { LoadFailed, Loading } from "@/components/ui/load-state"
import "./bot-presence.css"
import { BotAvatar } from "@/components/icons/BotAvatar"
import { useState } from "react"
import { useIntl } from "react-intl"
import { BellDot, ChevronRight } from "lucide-react"
import type { Agent } from "@/types/channel"
import type { WorkItem } from "@shared/coordinators"
import { TitlebarRow } from "@/components/app-shell/TitlebarRow"
import { ProjectThreads, useThreadSelection } from "@/components/logical-project/project-thread-context"
import { BotActivity } from "./BotActivity"
import { BotRecords } from "./BotRecords"
import { BotSchedules } from "./BotSchedules"
import { BotDetails } from "./BotDetails"
import { CoordinatorChatStack } from "@/components/coordinator/CoordinatorChatStack"
import { ChatApiProvider, useChatNodeId } from "@/lib/chat-api-context"
import { chatKey } from "@/lib/chat-ref"
import { useProjectMachines, useShowMachine } from "@/lib/coordinator-machines"
import type { OpenChat } from "@/lib/active-conversations"
import { botRole, useBot } from "@/lib/bot-queries"
import { ApiError } from "@/lib/api-client"
import { Button } from "@/components/ui/button"
import { useDirectoryMachines } from "@/components/coordinator/Directory"
import { missingCoordinatorRoute, useCoordinatorWork, useOpenCoordinator } from "@/lib/coordinator-queries"
import { openWorkItem } from "@/lib/coordinator-navigation"
import { usePhonePanels } from "@/components/coordinator/PhonePanels"
import { CoordinatorPanel, selectCoordinatorTab as selectDesktopTab } from "@/components/coordinator/CoordinatorPanels"
import { TopBarControlsReserve } from "@/components/app-shell/TopBarControlsReserve"
import { useChatRunningStore } from "@/stores/chat-running-store"
import { useNavigationStore } from "@/stores/navigation-store"
import { ChatWelcome } from "@/components/coordinator/Identity"
import { BotFormDialog } from "./BotsPage"


/**
 * A Bot's Home Chat: a direct conversation with it, whatever it is working on
 * elsewhere. The details (its role, agent and the work it holds) open on the right.
 */
export function BotHomePage({ active, onOpenChat }: { active: boolean; onOpenChat: OpenChat }) {
  const intl = useIntl()
  const main = useNavigationStore((s) => s.main)
  const [last, setLast] = useState(main.kind === "bot" ? main : null)
  if (main.kind === "bot" && main !== last) setLast(main)
  const { botId = null, nodeId } = (main.kind === "bot" ? main : last) ?? {}
  const { bot, isPending: botsPending, error, refetch } = useBot(botId, nodeId)
  const opened = useOpenCoordinator(botId != null && bot ? { kind: "bot", botId } : null, nodeId)

  if (botId == null) return null
  const ref = opened.data?.ref
  const valid = ref && (!nodeId || ref.nodeId === nodeId) && ref.owner.kind === "bot" && ref.owner.botId === botId
  if (!bot || !opened.data || !valid) {
    const missing = opened.error instanceof ApiError && opened.error.code === "bot_unavailable"
    const retry = !bot && error ? refetch : opened.isLoadingError && !missing ? opened.refetch : null
    const pending = botsPending || (bot && opened.isPending)
    return (
      <div className="flex h-full min-h-0 flex-col">
        <TitlebarRow className="drag-region h-10 shrink-0" />
        <div className="m-auto flex items-center gap-2 text-sm text-muted-foreground">
          {bot && opened.isLoadingError && missingCoordinatorRoute(opened.error)
            ? <BotChatUnsupported bot={bot} nodeId={nodeId} retry={opened.refetch} />
            : retry ? <LoadFailed retry={retry} /> : pending ? <Loading />
            : intl.formatMessage({ id: "bots.unavailable", defaultMessage: "This bot is no longer available." })}
        </div>
      </div>
    )
  }
  return <ChatApiProvider nodeId={nodeId}>
    <BotView cwd={opened.data.cwd} bot={bot} chatId={ref.chatId} host={ref.nodeId} active={active} onOpenChat={onOpenChat} />
  </ChatApiProvider>
}

function BotChatUnsupported({ bot, nodeId, retry }: { bot: Agent; nodeId?: string; retry: () => void }) {
  const intl = useIntl()
  const { machines } = useDirectoryMachines()
  const machine = machines.find(m => m.nodeId === nodeId)?.label ?? nodeId?.slice(0, 8)
  return (
    <div role="status" className="flex max-w-sm flex-col items-center gap-2 px-6 text-center">
      <BotAvatar bot={bot} className="size-16" />
      <h2 className="max-w-full truncate text-lg font-semibold text-foreground">{bot.name}</h2>
      <p className="max-w-full break-words text-xs">{machine}</p>
      <p className="mt-2 leading-relaxed">{intl.formatMessage({
        id: "bots.chatUnsupported",
        defaultMessage: "This machine doesn’t support bot chats yet. Update Operon on that machine and try again.",
      })}</p>
      <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={() => retry()}>
        {intl.formatMessage({ id: "common.retry", defaultMessage: "Retry" })}
      </Button>
    </div>
  )
}

function BotView({ bot, cwd, chatId, host, active, onOpenChat }: {
  bot: Agent
  cwd: string
  chatId: number
  host: string
  active: boolean
  onOpenChat: OpenChat
}) {
  const intl = useIntl()
  const nodeId = useChatNodeId()
  const key = chatKey({ chatId, nodeId })
  const machines = useProjectMachines(host, nodeId)
  const machine = machines[0]
  const showMachine = useShowMachine(machine)
  const localNodeId = machines.find(m => !m.remoteId)?.nodeId ?? ""
  const [editing, setEditing] = useState(false)
  const { data: work, error } = useCoordinatorWork(active ? chatId : undefined, { nodeId })
  const phone = usePhonePanels()
  const selectCoordinatorTab = phone?.select ?? selectDesktopTab
  const selection = useThreadSelection(host, chatId)
  const [lastKey, setLastKey] = useState(key)
  if (key !== lastKey) {
    setLastKey(key)
    setEditing(false)
  }
  function showActivity(id?: number, source?: string) {
    if (source && source !== host) return
    selection.setState({ chat: id == null ? undefined : { nodeId: host, chatId: id } })
    selectCoordinatorTab("activity")
  }
  const waiting = work?.items.some(item => item.worker && item.state === "needs_input")
  const working = work?.items.some(item => item.worker && item.state === "working")
  const replying = useChatRunningStore(s => s.runningChats.has(key))
  const detailsLabel = intl.formatMessage({ id: "bots.details", defaultMessage: "Details" })
  const statusLabel = waiting ? intl.formatMessage({ id: "bots.activityWaiting", defaultMessage: "Waiting for you" })
    : working ? intl.formatMessage({ id: "bots.activityWorking", defaultMessage: "Working in background" }) : detailsLabel
  const avatar = (size: string) => (
    <button type="button" onClick={() => waiting || working ? showActivity() : selectCoordinatorTab("bot")}
      aria-label={waiting || working ? statusLabel : `${bot.name} · ${detailsLabel}`} title={statusLabel} data-testid="bot-presence"
      data-state={waiting ? "waiting" : working ? "working" : replying ? "replying" : "idle"}
      className="bot-presence relative shrink-0 rounded-2xl outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring/50">
      <BotAvatar bot={bot} className={size} />
      {(waiting || working) && (
        <span aria-hidden="true" className="absolute bottom-[8%] right-0 flex h-4 min-w-5 items-center justify-center gap-0.5 rounded-full bg-background px-1 ring-1 ring-border/60">
          {waiting ? <BellDot className="size-3 text-status-warn" /> : [0, 1, 2].map(i =>
            <span key={i} className="bot-working-dot size-[3px] rounded-full bg-tint" />)}
        </span>
      )}
    </button>
  )
  const conversationHeader = (
    <div className="no-drag relative mt-1 mb-2 flex max-w-[70%] shrink-0 flex-col items-center self-center">
      {avatar("size-[72px] [@media(max-height:640px)]:size-12")}
      <button type="button" onClick={() => selectCoordinatorTab("bot")} title={detailsLabel}
        className="flex max-w-full items-center gap-1 rounded-md px-2 text-[15px] font-semibold hover:bg-row-hover focus-visible:outline-ring">
        <span className="truncate" data-testid="bot-title">{bot.name}</span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </div>
  )
  const open = (item: WorkItem) => openWorkItem(item, {
    localNodeId,
    origin: { kind: "bot", botId: bot.id, title: bot.name, nodeId },
    openChat: onOpenChat, dispatched: !!item.worker,
    unavailableMessage: intl.formatMessage({ id: "coordinator.remoteWork", defaultMessage: "This runs on another machine. Open it from that machine for now." }),
  })

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="bot-home-page">
      <BotFormDialog form={editing ? { kind: "edit", agent: bot, nodeId } : null} onClose={() => setEditing(false)} />
      {phone ? phone.titleSlot && createPortal(
        <button className="block h-11 w-full text-left" onClick={() => phone.select("bot")}>
          <span className="block truncate font-semibold">{bot.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{waiting || working ? statusLabel : machine.label}</span>
        </button>, phone.titleSlot
      ) : (
        <div className="drag-region flex h-10 shrink-0 items-center">
          <TitlebarRow className="@container flex min-w-0 flex-1 items-center gap-1.5 pr-3 text-xs text-muted-foreground">
            <button type="button" className="no-drag -mx-1 shrink-0 rounded-md px-1 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              onClick={() => useNavigationStore.getState().showMain({ kind: "bots" })}>
              {intl.formatMessage({ id: "sidebar.bots", defaultMessage: "Bots" })}
            </button>
            {showMachine && machine.label && <>
              <ChevronRight className="hidden size-3 shrink-0 text-muted-foreground/60 @md:block" />
              <span title={machine.label} className="hidden max-w-[28%] truncate text-muted-foreground/70 @md:block">{machine.label}</span>
            </>}
            <ChevronRight className="size-3 shrink-0 text-muted-foreground/60" />
            <span title={bot.name} className="min-w-0 truncate font-medium text-foreground" data-testid="bot-breadcrumb">{bot.name}</span>
          </TitlebarRow>
          <TopBarControlsReserve closed={76} open={0} />
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <ProjectThreads.Provider value={{ nodeId: host, items: work?.items.filter(item => item.worker) ?? [], open: showActivity }}>
          <CoordinatorChatStack current={{ chatId, nodeId, title: bot.name }} active={active} conversationHeader={phone ? undefined : conversationHeader}>
            <ChatWelcome icon={avatar("size-28")} name={<button type="button" onClick={() => selectCoordinatorTab("bot")} className="hover:text-tint">{bot.name}</button>}
              description={botRole(bot) || intl.formatMessage({ id: "bots.welcome", defaultMessage: "Send a private message to {name} to get started." }, { name: bot.name })} />
          </CoordinatorChatStack>
        </ProjectThreads.Provider>
      </div>
      {active && <BotRecords key={key} chatId={chatId} work={work} onActivity={showActivity} />}
      {active && <CoordinatorPanel section="bot-schedule">
        <BotSchedules key={key} chatId={chatId} onActivity={showActivity} />
      </CoordinatorPanel>}
      {active && <CoordinatorPanel section="activity">
        <BotActivity key={key} chatId={chatId} machine={machine} onOpen={open} data={work} error={error} selection={selection} />
      </CoordinatorPanel>}
      {active && (
        <CoordinatorPanel section="bot">
          <aside aria-label={detailsLabel} data-testid="bot-details" className="relative flex overflow-hidden min-h-0 flex-1 flex-col bg-background">
            <BotDetails key={key} bot={bot} chatId={chatId} cwd={cwd} machine={showMachine ? machine.label : null} onOpen={open} onEdit={() => setEditing(true)} />
          </aside>
        </CoordinatorPanel>
      )}
    </div>
  )
}
