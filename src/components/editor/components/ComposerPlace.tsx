import type { ReactNode } from 'react'
import { Monitor, Server } from 'lucide-react'
import { useIntl } from 'react-intl'
import type { SshEnvironmentRef } from '@shared/ssh-environment'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useRemoteMachine } from '@/lib/machine-reachability'
import { cn } from '@/lib/utils'

/** Where the chat runs, as the composer's toolbar takes it. */
export interface ComposerPlace {
  /** Changes with whatever `node` shows, so the toolbar knows to measure itself again. */
  label: string
  node: ReactNode
}

/** Goes when the toolbar runs out of room (`data-icon-only` on the toolbar's `group/place`). */
export const PLACE_TEXT = 'max-w-36 truncate group-data-[icon-only=true]/place:hidden'

const PLACE = 'flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-xs outline-none focus-visible:outline-ring'

/**
 * The chat lives on another machine: which one, and whether it can be reached — a
 * message sent while it can't goes nowhere, so that word never folds away.
 */
export function RemotePlace({ nodeId }: { nodeId: string }) {
  const intl = useIntl()
  const { label, shortName, unreachable } = useRemoteMachine(nodeId)
  const other = intl.formatMessage({ id: 'editor.chat.remote.otherMachine', defaultMessage: 'Another machine' })
  const offline = intl.formatMessage({ id: 'editor.chat.remote.offline', defaultMessage: 'Offline' })
  const remote = intl.formatMessage({ id: 'editor.chat.remote.badge', defaultMessage: 'Remote' })
  const full = `${label ?? other} · ${unreachable ? offline : remote}`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          tabIndex={0}
          aria-label={full}
          data-testid="remote-machine-label"
          className={cn(PLACE, unreachable ? 'text-status-warn' : 'text-muted-foreground')}
        >
          <Monitor className="size-3.5 shrink-0" />
          <span className={PLACE_TEXT}>{shortName ?? other}</span>
          {unreachable && <span className="shrink-0">{offline}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  )
}

/** The chat's tools run on an SSH host, fixed since its first message. */
export function SshPlace({ environment }: { environment: SshEnvironmentRef }) {
  const full = `${environment.name} · SSH`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" tabIndex={0} aria-label={full} className={cn(PLACE, 'text-muted-foreground')}>
          <Server className="size-3.5 shrink-0" />
          <span className={PLACE_TEXT}>{environment.name}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  )
}
