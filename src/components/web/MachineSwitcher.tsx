import { useQuery } from '@tanstack/react-query'
import { delegationMachinesQuery } from '@/lib/delegation-queries'
import { isAccountless } from '@/lib/remote-route'
import { createContext } from 'react'
import { LogOut, Monitor, RefreshCw, UserRound } from 'lucide-react'
import { useIntl } from 'react-intl'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

/** Another machine of the account this browser is asked to pair with. */
export interface PairMachineRequest {
  nodeId?: string
  label: string
  onPaired: () => void
}

interface MachineActions {
  unified?: boolean
  label: string
  onSwitch: () => void
  onSignOut: () => void
  /** Pair this browser with another machine, over the app: the selected one stays. */
  onPairMachine: (request: PairMachineRequest) => void
}

export const MachineActionsContext = createContext<MachineActions | null>(null)

export function MachineSwitcher({ machine }: { machine: MachineActions }) {
  const intl = useIntl()
  const { label, onSwitch, onSignOut } = machine

  if (machine.unified) return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="flex size-8 items-center justify-center rounded-lg hover:bg-row-hover"
          aria-label={intl.formatMessage({ id: 'web.accountMenu', defaultMessage: 'Account' })}>
          <UserRound className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end">
        <PairingItems machine={machine} />
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut />{intl.formatMessage({ id: 'web.auth.signOut', defaultMessage: 'Sign out' })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="machine-switcher"
          aria-label={intl.formatMessage({ id: 'web.auth.currentMachine', defaultMessage: 'Current machine: {name}' }, { name: label })}
          title={label}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-foreground/85 outline-none transition-colors hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-row-hover"
        >
          <Monitor className="size-4 shrink-0" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        collisionPadding={12}
        className="w-64 max-w-[var(--radix-dropdown-menu-content-available-width)]"
      >
        <DropdownMenuLabel className="[overflow-wrap:anywhere]">
          <span className="mb-0.5 block text-xs font-normal text-muted-foreground">
            {intl.formatMessage({ id: 'web.auth.machineMenu.title', defaultMessage: 'Current machine' })}
          </span>
          <span className="block">{label}</span>
        </DropdownMenuLabel>
        <DropdownMenuItem className="[@media(pointer:coarse)]:min-h-11" onSelect={onSwitch}>
          <RefreshCw />
          {intl.formatMessage({ id: 'web.auth.switchMachine', defaultMessage: 'Switch machine' })}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="[@media(pointer:coarse)]:min-h-11" onSelect={onSignOut}>
          <LogOut />
          {intl.formatMessage({ id: 'web.auth.signOut', defaultMessage: 'Sign out' })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PairingItems({ machine }: { machine: MachineActions }) {
  const intl = useIntl()
  const { data, refetch } = useQuery(delegationMachinesQuery())
  const onPaired = () => { void refetch() }
  if (isAccountless()) return (
    <DropdownMenuItem onSelect={() => machine.onPairMachine({
      label: intl.formatMessage({ id: 'web.auth.accountless.yourMachine', defaultMessage: 'your machine' }), onPaired,
    })}>
      <Monitor />{intl.formatMessage({ id: 'web.auth.accountless.pair', defaultMessage: 'Pair a machine' })}
    </DropdownMenuItem>
  )
  const unpaired = data?.machines.filter(m => m.online && !m.current && m.paired === false) ?? []
  if (!unpaired.length) return null
  return <>
    <DropdownMenuLabel>{intl.formatMessage({ id: 'web.auth.accountless.pair', defaultMessage: 'Pair a machine' })}</DropdownMenuLabel>
    {unpaired.map(({ nodeId, label }) => (
      <DropdownMenuItem key={nodeId} onSelect={() => machine.onPairMachine({ nodeId, label, onPaired })}>
        <Monitor />{label} · {nodeId.slice(0, 8)}
      </DropdownMenuItem>
    ))}
    <DropdownMenuSeparator />
  </>
}
