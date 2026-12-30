import { BotAvatar } from '@/components/icons/BotAvatar'
import './bot-presence.css'
import { watchChatStatus } from '@/lib/chat-status-events'
import { chatKeyNode, nodeKeyOf } from '@/lib/chat-ref'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import type { Agent } from '@/types/channel'
import { useEffect } from 'react'
import { useIntl } from 'react-intl'
import { BellDot, Loader2 } from 'lucide-react'

export function BotStatusAvatar({
  bot,
  nodeId,
  online,
  className,
  badge,
}: {
  bot: Agent
  nodeId?: string
  online: boolean
  className: string
  badge?: boolean
}) {
  const { state, label } = useBotPresence(bot.id, nodeId, online)
  return (
    <span
      className="bot-presence relative shrink-0"
      data-state={state}
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      <BotAvatar bot={bot} className={className} />
      {badge && label && (
        <span className="absolute bottom-0 right-0 grid size-5 place-items-center rounded-full bg-background shadow-card">
          <PresenceIcon waiting={state === 'waiting'} />
        </span>
      )}
    </span>
  )
}

function PresenceIcon({ waiting }: { waiting: boolean }) {
  return waiting ? (
    <BellDot className="size-3.5 text-status-warn" />
  ) : (
    <Loader2 className="size-3.5 text-status-info motion-safe:animate-spin" />
  )
}

export function BotStatusLabel({ botId, nodeId }: { botId: number; nodeId?: string }) {
  const { state, label } = useBotPresence(botId, nodeId, true)
  return (
    label && (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        <PresenceIcon waiting={state === 'waiting'} />
        {label}
      </span>
    )
  )
}

function useBotPresence(botId: number, nodeId: string | undefined, online: boolean) {
  const intl = useIntl()
  useEffect(() => (nodeId && online ? watchChatStatus(nodeId) : undefined), [nodeId, online])
  const running = useChatRunningStore((s) => s.turns)
  const pending = useChatPendingInputStore((s) => s.pendingByChat)
  let state = 'idle'
  if (online)
    for (const [key, turn] of running) {
      if (turn.botId !== botId || chatKeyNode(key) !== nodeKeyOf(nodeId)) continue
      state = pending.has(key) ? 'waiting' : 'working'
      if (state === 'waiting') break
    }
  const label =
    state === 'waiting'
      ? intl.formatMessage({ id: 'bots.activityWaiting', defaultMessage: 'Waiting for you' })
      : state === 'working'
        ? intl.formatMessage({ id: 'coordinator.state.working', defaultMessage: 'Working' })
        : undefined
  return { state, label }
}
