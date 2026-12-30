import { LoadFailed, Loading } from '@/components/ui/load-state'
import './bot-presence.css'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { reviewBotInput, useBotInputs } from '@/lib/bot-input'
import { BotInputBar } from './BotInputBar'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useEffect, useState } from 'react'
import { useIntl } from 'react-intl'
import { BellDot, ChevronRight } from 'lucide-react'
import type { Agent } from '@/types/channel'
import type { WorkItem } from '@shared/coordinators'
import { TitlebarCrumb, TitlebarCurrent } from '@/components/app-shell/TitlebarCrumbs'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { ProjectThreads, useThreadSelection } from '@/components/logical-project/project-thread-context'
import { BotActivity, isBotThread } from './BotActivity'
import { BotRecords } from './BotRecords'
import { BotSchedules } from './BotSchedules'
import { BotDetails } from './BotDetails'
import { CoordinatorChatStack } from '@/components/coordinator/CoordinatorChatStack'
import { ChatApiProvider, useChatNodeId } from '@/lib/chat-api-context'
import { chatKey } from '@/lib/chat-ref'
import { useProjectMachines, useShowMachine } from '@/lib/coordinator-machines'
import type { OpenChat } from '@/lib/active-conversations'
import { botRole, useBot } from '@/lib/bot-queries'
import { ApiError } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { useDirectoryMachines } from '@/components/coordinator/Directory'
import { missingCoordinatorRoute, useCoordinatorWork, useOpenCoordinator } from '@/lib/coordinator-queries'
import { openWorkItem } from '@/lib/coordinator-navigation'
import { usePhonePanels, usePhoneTitle } from '@/components/coordinator/PhonePanels'
import { CoordinatorPanel, selectCoordinatorTab as selectDesktopTab } from '@/components/coordinator/CoordinatorPanels'
import { TopBarControlsReserve } from '@/components/app-shell/TopBarControlsReserve'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { ChatWelcome } from '@/components/coordinator/Identity'
import { BotFormDialog } from './BotsPage'
import { useResettableState } from '@/hooks/useResettableState'

/**
 * A Bot's Home Chat: a direct conversation with it, whatever it is working on
 * elsewhere. The details (its role, agent and the work it holds) open on the right.
 */
export function BotHomePage({ active, onOpenChat }: { active: boolean; onOpenChat: OpenChat }) {
  const intl = useIntl()
  const main = useNavigationStore((s) => s.main)
  const [last, setLast] = useState(main.kind === 'bot' ? main : null)
  if (main.kind === 'bot' && main !== last) setLast(main)
  const { botId = null, nodeId } = (main.kind === 'bot' ? main : last) ?? {}
  const { bot, isPending: botsPending, error, refetch } = useBot(botId, nodeId)
  const opened = useOpenCoordinator(botId != null && bot ? { kind: 'bot', botId } : null, nodeId)

  if (botId == null) return null
  const ref = opened.data?.ref
  const valid = ref && (!nodeId || ref.nodeId === nodeId) && ref.owner.kind === 'bot' && ref.owner.botId === botId
  if (!bot || !opened.data || !valid) {
    const missing = opened.error instanceof ApiError && opened.error.code === 'bot_unavailable'
    const retry = !bot && error ? refetch : opened.isLoadingError && !missing ? opened.refetch : null
    const pending = botsPending || (bot && opened.isPending)
    return (
      <div className="flex h-full min-h-0 flex-col">
        <TitlebarRow className="drag-region h-10 shrink-0" />
        <div className="m-auto flex items-center gap-2 text-sm text-muted-foreground">
          {bot && opened.isLoadingError && missingCoordinatorRoute(opened.error) ? (
            <BotChatUnsupported bot={bot} nodeId={nodeId} retry={opened.refetch} />
          ) : retry ? (
            <LoadFailed retry={retry} />
          ) : pending ? (
            <Loading />
          ) : (
            intl.formatMessage({ id: 'bots.unavailable', defaultMessage: 'This bot is no longer available.' })
          )}
        </div>
      </div>
    )
  }
  return (
    <ChatApiProvider nodeId={nodeId}>
      <BotView
        cwd={opened.data.cwd}
        bot={bot}
        chatId={ref.chatId}
        host={ref.nodeId}
        active={active}
        onOpenChat={onOpenChat}
      />
    </ChatApiProvider>
  )
}

function BotChatUnsupported({ bot, nodeId, retry }: { bot: Agent; nodeId?: string; retry: () => void }) {
  const intl = useIntl()
  const { machines } = useDirectoryMachines()
  const machine = machines.find((m) => m.nodeId === nodeId)?.label ?? nodeId?.slice(0, 8)
  return (
    <div role="status" className="flex max-w-sm flex-col items-center gap-2 px-6 text-center">
      <BotAvatar bot={bot} className="size-16" />
      <h2 className="max-w-full truncate text-base font-semibold text-foreground">{bot.name}</h2>
      <p className="max-w-full break-words text-xs">{machine}</p>
      <p className="mt-2 leading-relaxed">
        {intl.formatMessage({
          id: 'bots.chatUnsupported',
          defaultMessage: 'This machine doesn’t support bot chats yet. Update Operon on that machine and try again.',
        })}
      </p>
      <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={() => retry()}>
        {intl.formatMessage({ id: 'common.retry', defaultMessage: 'Retry' })}
      </Button>
    </div>
  )
}

function BotView({
  bot,
  cwd,
  chatId,
  host,
  active,
  onOpenChat,
}: {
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
  const localNodeId = machines.find((m) => !m.remoteId)?.nodeId ?? ''
  const [editing, setEditing, resetEditing] = useResettableState(false)
  const { data: work, error } = useCoordinatorWork(active ? chatId : undefined, { nodeId })
  const phone = usePhonePanels()
  const selectCoordinatorTab = phone?.select ?? selectDesktopTab
  const selection = useThreadSelection(host, chatId)
  const [lastKey, setLastKey] = useState(key)
  if (key !== lastKey) {
    setLastKey(key)
    resetEditing(false)
  }
  function showActivity(id?: number, source?: string) {
    if (source && source !== host) return
    selection.setState({ chat: id == null ? undefined : { nodeId: host, chatId: id } })
    selectCoordinatorTab('activity')
  }
  const activity = work?.items.filter(isBotThread) ?? []
  const inputs = useBotInputs().filter((input) => input.nodeId === nodeId && input.bot.homeChatId === chatId)
  const review = useNavigationStore((s) => s.botReview)
  useEffect(() => {
    if (!active || !review || review.nodeId !== nodeId || review.botId !== bot.id || review.chatId === chatId) return
    selection.setState({ chat: { nodeId: host, chatId: review.chatId } })
    selectCoordinatorTab('activity')
  }, [active, review, nodeId, bot.id, chatId, selection, host, selectCoordinatorTab])
  useEffect(() => {
    if (!active || !review || review.nodeId !== nodeId || review.chatId !== chatId) return
    const shell = useAppShellStore.getState()
    if (shell.rightPanelExpanded) shell.toggleRightPanelExpanded()
  }, [active, review, nodeId, chatId])
  const waiting = inputs.length > 0 || activity.some((item) => item.state === 'needs_input')
  const working = activity.some((item) => item.state === 'working')
  const replying = useChatRunningStore((s) => s.runningChats.has(key))
  const detailsLabel = intl.formatMessage({ id: 'bots.details', defaultMessage: 'Details' })
  const statusLabel = waiting
    ? intl.formatMessage({ id: 'bots.activityWaiting', defaultMessage: 'Waiting for you' })
    : working
      ? intl.formatMessage({ id: 'bots.activityWorking', defaultMessage: 'Working in background' })
      : detailsLabel
  usePhoneTitle(bot.name, waiting || working ? statusLabel : machine.label)
  const avatar = (size: string) => (
    <button
      type="button"
      onClick={() =>
        inputs.length ? reviewBotInput(inputs[0]) : waiting || working ? showActivity() : selectCoordinatorTab('bot')
      }
      aria-label={waiting || working ? statusLabel : `${bot.name} · ${detailsLabel}`}
      title={statusLabel}
      data-testid="bot-presence"
      data-state={waiting ? 'waiting' : working ? 'working' : replying ? 'replying' : 'idle'}
      className="bot-presence relative shrink-0 rounded-xl outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <BotAvatar bot={bot} className={size} />
      {(waiting || working) && (
        <span
          aria-hidden="true"
          className="absolute bottom-[8%] right-0 flex h-4 min-w-5 items-center justify-center gap-0.5 rounded-full bg-background px-1 ring-1 ring-border/60"
        >
          {waiting ? (
            <BellDot className="size-3 text-status-warn" />
          ) : (
            [0, 1, 2].map((i) => <span key={i} className="bot-working-dot size-[3px] rounded-full bg-tint" />)
          )}
        </span>
      )}
    </button>
  )
  const conversationHeader = (
    <div className="bot-identity no-drag absolute top-1.5 left-1/2 z-10 flex max-w-[min(280px,70%)] -translate-x-1/2 flex-col items-center">
      {avatar('size-[52px]')}
      <button
        type="button"
        onClick={() => selectCoordinatorTab('bot')}
        title={detailsLabel}
        className="-mt-px flex max-w-full items-center rounded-full bg-popover px-2.5 text-[13px] leading-[22px] font-semibold shadow-card hover:bg-accent focus-visible:outline-ring"
      >
        <span className="truncate" data-testid="bot-title">
          {bot.name}
        </span>
      </button>
    </div>
  )
  const open = (item: WorkItem) =>
    openWorkItem(item, {
      localNodeId,
      origin: { kind: 'bot', botId: bot.id, title: bot.name, nodeId },
      openChat: onOpenChat,
      dispatched: !!item.worker || item.dispatchedByBot,
      unavailableMessage: intl.formatMessage({
        id: 'coordinator.remoteWork',
        defaultMessage: 'This runs on another machine. Open it from that machine for now.',
      }),
    })

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="bot-home-page">
      <BotFormDialog form={editing ? { kind: 'edit', agent: bot, nodeId } : null} onClose={() => setEditing(false)} />
      {!phone && (
        <div className="drag-region flex h-10 shrink-0 items-center">
          <TitlebarRow className="@container flex min-w-0 flex-1 items-center gap-1.5 pr-3 text-xs text-muted-foreground">
            <TitlebarCrumb onClick={() => useNavigationStore.getState().showMain({ kind: 'bots' })}>
              {intl.formatMessage({ id: 'sidebar.bots', defaultMessage: 'Bots' })}
            </TitlebarCrumb>
            {showMachine && machine.label && (
              <>
                <span title={machine.label} className="hidden max-w-[28%] truncate text-[13px] @md:block">
                  {machine.label}
                </span>
                <ChevronRight className="hidden size-3 shrink-0 text-muted-foreground/70 @md:block" />
              </>
            )}
            <TitlebarCurrent title={bot.name} data-testid="bot-breadcrumb">
              {bot.name}
            </TitlebarCurrent>
          </TitlebarRow>
          <TopBarControlsReserve closed={76} open={0} />
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <ProjectThreads.Provider value={{ nodeId: host, items: activity, open: showActivity }}>
          <CoordinatorChatStack
            ownerKind="bot"
            current={{ chatId, nodeId, title: bot.name }}
            active={active}
            composerHeader={<BotInputBar inputs={inputs} />}
            conversationHeader={phone ? undefined : conversationHeader}
          >
            <ChatWelcome
              icon={avatar('size-28')}
              name={
                <button type="button" onClick={() => selectCoordinatorTab('bot')} className="hover:text-tint">
                  {bot.name}
                </button>
              }
              description={
                botRole(bot) ||
                intl.formatMessage(
                  { id: 'bots.welcome', defaultMessage: 'Send a private message to {name} to get started.' },
                  { name: bot.name },
                )
              }
            />
          </CoordinatorChatStack>
        </ProjectThreads.Provider>
      </div>
      {active && <BotRecords key={key} chatId={chatId} work={work} />}
      {active && (
        <CoordinatorPanel section="bot-schedule">
          <BotSchedules
            key={key}
            chatId={chatId}
            onActivity={showActivity}
            onOpenRun={open}
            runs={work?.heartbeatRuns ?? work?.items.filter((item) => item.worker === 'heartbeat')}
          />
        </CoordinatorPanel>
      )}
      {active && (
        <CoordinatorPanel section="activity">
          <BotActivity
            key={key}
            chatId={chatId}
            machine={machine}
            onOpen={open}
            data={work}
            error={error}
            selection={selection}
          />
        </CoordinatorPanel>
      )}
      {active && (
        <CoordinatorPanel section="bot">
          <aside
            aria-label={detailsLabel}
            data-testid="bot-details"
            className="relative flex overflow-hidden min-h-0 flex-1 flex-col bg-background"
          >
            <BotDetails
              key={key}
              bot={bot}
              chatId={chatId}
              cwd={cwd}
              machine={showMachine ? machine.label : null}
              onOpen={open}
              onEdit={() => setEditing(true)}
            />
          </aside>
        </CoordinatorPanel>
      )}
    </div>
  )
}
