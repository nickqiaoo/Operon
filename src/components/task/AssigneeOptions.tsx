import { FormattedMessage } from 'react-intl'
import { BotAvatar } from '@/components/icons/BotAvatar'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { SelectGroup, SelectItem, SelectLabel, SelectSeparator } from '@/components/ui/select'
import { useProviders } from '@/lib/provider-queries'
import type { Agent } from '@/types/channel'

const AGENT_PREFIX = 'agent:'

/** The coding agent an assignee menu's value stands for; undefined for a Bot or nobody. */
export const agentOfChoice = (value: string): string | undefined =>
  value.startsWith(AGENT_PREFIX) ? value.slice(AGENT_PREFIX.length) : undefined

/**
 * Who a card can go to: the coding agents of its machine, then its Bots. A Bot
 * is kept on the card. An agent is not: it also needs a model and a place, so
 * picking one goes on to the dispatch form.
 */
export function AssigneeOptions({
  bots,
  withAgents = true,
  agentsDisabled,
}: {
  bots: Agent[]
  withAgents?: boolean
  /** The card cannot be dispatched now. */
  agentsDisabled?: boolean
}) {
  const providers = (useProviders({ enabled: withAgents }).data ?? []).filter((p) => p.available)
  return (
    <>
      {withAgents && providers.length > 0 && (
        <SelectGroup>
          <SelectSeparator />
          <SelectLabel>
            <FormattedMessage id="task.assignee.agents" defaultMessage="Agents" />
          </SelectLabel>
          {providers.map((p) => (
            <SelectItem key={p.id} value={AGENT_PREFIX + p.id} disabled={agentsDisabled}>
              <span className="flex items-center gap-2">
                <ProviderIcon id={p.id} size={14} />
                {p.label}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      )}
      {bots.length > 0 && (
        <SelectGroup>
          <SelectSeparator />
          <SelectLabel>
            <FormattedMessage id="sidebar.bots" defaultMessage="Bots" />
          </SelectLabel>
          {bots.map((bot) => (
            <SelectItem key={bot.id} value={String(bot.id)}>
              <span className="flex items-center gap-2">
                <BotAvatar bot={bot} className="size-5" />
                {bot.name}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      )}
    </>
  )
}
