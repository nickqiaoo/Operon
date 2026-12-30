import { useQuery } from '@tanstack/react-query'
import { Check, ChevronRight, MessagesSquare } from 'lucide-react'
import { useIntl } from 'react-intl'
import type { WorkItem } from '@shared/coordinators'
import { codingAgentName } from '@/components/assistant/CodingAgentCard'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { botsOn } from '@/lib/bot-queries'
import { useShowMachine, type ProjectMachine } from '@/lib/coordinator-machines'
import { useModelDisplayName } from '@/lib/provider-queries'
import { workStateLabel } from '@/lib/coordinator-queries'
import { fileCitationsToText } from '@/lib/file-citation'
import { cn } from '@/lib/utils'
import { DeliveryLinks } from './DeliveryLinks'
import { StatusBadge, type StatusTone } from '@/components/ui/status-badge'

const WORK_TONE: Record<WorkItem['state'], StatusTone> = {
  completed: 'ok',
  working: 'info',
  needs_input: 'warn',
  failed: 'error',
  interrupted: 'error',
  cancelled: 'neutral',
  paused: 'neutral',
  idle: 'neutral',
}

function BotIdentity({ id, machine }: { id: number; machine?: ProjectMachine }) {
  const { data } = useQuery({ ...botsOn(machine?.remoteId), enabled: !!machine?.online, retry: false })
  const bot = machine && data?.find((b) => b.id === id)
  return (
    <>
      <BotAvatar bot={bot ?? { id }} className="size-6" />
      <span className="truncate font-semibold">{bot?.name ?? `Bot #${id}`}</span>
    </>
  )
}

export function ThreadReceipt({
  item,
  machine,
  onOpen,
}: {
  item: WorkItem
  machine?: ProjectMachine
  onOpen: () => void
}) {
  const intl = useIntl()
  const { state, botId, providerId } = item
  const title = fileCitationsToText(item.title)
  const modelName = useModelDisplayName(providerId, item.model, machine?.remoteId)
  const showMachine = useShowMachine(machine)
  const detail = item.error || item.progress || item.summary
  return (
    <div className="space-y-2 rounded-xl border border-border/50 bg-muted/20 px-3 py-2.5 transition-colors hover:bg-row-hover">
      <button
        type="button"
        onClick={onOpen}
        className="group/thread block w-full min-w-0 rounded-md text-left text-sm focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="mb-1.5 flex min-w-0 items-center gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            {botId != null ? (
              <BotIdentity id={botId} machine={machine} />
            ) : (
              <>
                {providerId ? (
                  <ProviderIcon id={providerId} size={18} />
                ) : (
                  <MessagesSquare className="size-4 shrink-0" />
                )}
                <span className="truncate font-semibold">{providerId ? codingAgentName(providerId) : modelName}</span>
              </>
            )}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {showMachine && (machine?.label ?? item.chat.nodeId.slice(0, 8))}
          </span>
          <StatusBadge tone={WORK_TONE[state]} busy={state === 'working'}>
            {state === 'completed' && <Check />}
            {workStateLabel(intl, state)}
          </StatusBadge>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover/thread:translate-x-0.5" />
        </span>
        <span className="line-clamp-2 break-words font-medium" title={title}>
          {title}
        </span>
        {detail && (
          <span
            className={cn(
              'mt-1 line-clamp-2 break-words text-xs leading-relaxed',
              item.error ? 'text-status-error' : 'text-muted-foreground',
            )}
          >
            {detail}
          </span>
        )}
      </button>
      <DeliveryLinks item={item} />
    </div>
  )
}
