import { useContext } from 'react'
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Loader2, Monitor } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import type { DelegationMachine } from '@shared/delegations'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { MachineActionsContext } from '@/components/web/MachineSwitcher'
import { delegationKeys, delegationMachinesQuery } from '@/lib/delegation-queries'
import { machineDisplayName } from '@/lib/machine-device'
import { useClientRouteStatus } from '@/lib/remote-route-queries'
import { getSelectedNodeId } from '@/lib/web-auth'
import { useProjectStore } from '@/stores/project-store'

/**
 * Every machine of the account, the one this app talks to first. They are all
 * in use at once (Focus, Projects and Board gather from each), so a row only
 * says whether it is reachable, or offers to pair this device with it.
 */
export function MobileMachineRows({ accountless }: { accountless: boolean }) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const actions = useContext(MachineActionsContext)
  const checking =
    useIsFetching({
      queryKey: ['device-introductions'],
      predicate: (query) => !query.state.dataUpdatedAt,
    }) > 0
  const loadRemoteProjects = useProjectStore((s) => s.loadRemoteProjects)
  const { data, isPending, isError, error, refetch } = useQuery({
    ...delegationMachinesQuery(),
    refetchInterval: 30_000,
  })
  // Without an account the list cannot say who is online: the machine in use
  // answering directly is its status.
  const route = useClientRouteStatus(accountless ? getSelectedNodeId() : null)

  const onPaired = (nodeId?: string) => () => {
    void queryClient.invalidateQueries({ queryKey: delegationKeys.all })
    if (nodeId) void loadRemoteProjects(nodeId)
  }
  const pair = (machine?: DelegationMachine) =>
    actions?.onPairMachine({
      nodeId: machine?.nodeId,
      label: machine
        ? machineDisplayName(machine.label)
        : intl.formatMessage({ id: 'web.auth.accountless.yourMachine', defaultMessage: 'your machine' }),
      onPaired: onPaired(machine?.nodeId),
    })

  const machines = [...(data?.machines ?? [])].sort(
    (a, b) => Number(b.current) - Number(a.current) || Number(b.online) - Number(a.online),
  )

  return (
    <>
      {isPending && (
        <div className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          <FormattedMessage id="mobile.more.status.checking" defaultMessage="Checking…" />
        </div>
      )}
      {isError && (
        <div role="alert" className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{error.message}</span>
          <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => void refetch()}>
            <FormattedMessage id="common.retry" defaultMessage="Retry" />
          </Button>
        </div>
      )}
      {machines.map((machine, index) => {
        const online =
          accountless && machine.current
            ? route.data?.route === 'direct' || route.data?.route === 'lan'
            : machine.online
        const canPair = !accountless && online && !machine.current && machine.paired === false && actions
        return (
          <div
            key={machine.nodeId}
            data-testid={`mobile-machine-${machine.nodeId}`}
            className={cn('flex min-h-12 items-center gap-3 px-4 py-2', index > 0 && 'border-t border-border/40')}
          >
            <Monitor className="size-4 shrink-0 text-muted-foreground/70" />
            <div className="min-w-0 flex-1 truncate text-base text-foreground/85">
              {machineDisplayName(machine.label)}
            </div>
            {canPair && !checking ? (
              <Button size="sm" variant="secondary" className="h-8 gap-1.5" onClick={() => pair(machine)}>
                <KeyRound className="h-3.5 w-3.5" />
                <FormattedMessage id="mobile.more.machine.pair" defaultMessage="Pair" />
              </Button>
            ) : (
              <MachineStatusBadge
                loading={(!!canPair && checking) || (accountless && machine.current && route.isPending)}
                online={online}
              />
            )}
          </div>
        )
      })}
      {accountless && actions && (
        <button
          type="button"
          onClick={() => pair()}
          className={cn(
            'flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-row-hover',
            machines.length > 0 && 'border-t border-border/40',
          )}
        >
          <KeyRound className="size-4 text-muted-foreground/70" />
          <span className="text-base text-foreground/85">
            <FormattedMessage id="web.auth.accountless.pair" defaultMessage="Pair a machine" />
          </span>
        </button>
      )}
    </>
  )
}

function MachineStatusBadge({ loading, online }: { loading: boolean; online: boolean }) {
  const intl = useIntl()
  const { label, className } = loading
    ? {
        label: intl.formatMessage({ id: 'mobile.more.status.checking', defaultMessage: 'Checking…' }),
        className: 'bg-muted text-muted-foreground',
      }
    : online
      ? {
          label: intl.formatMessage({ id: 'mobile.more.status.online', defaultMessage: 'Online' }),
          className: 'bg-status-ok/10 text-status-ok',
        }
      : {
          label: intl.formatMessage({ id: 'mobile.more.status.offline', defaultMessage: 'Offline' }),
          className: 'bg-status-warn/10 text-status-warn',
        }
  return (
    <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium uppercase tracking-wide', className)}>
      {label}
    </span>
  )
}
