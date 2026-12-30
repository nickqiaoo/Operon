import { useQuery } from '@tanstack/react-query'
import { delegationMachinesQuery } from '@/lib/delegation-queries'
import { isAccountless } from '@/lib/remote-route'
import { createContext } from 'react'
import { LogOut, Monitor, UserRound } from 'lucide-react'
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

export interface MachineActions {
  /** The machine this document talks to. */
  label: string
  onSignOut: () => void
  /** Pair this browser with another machine, over the app: the one in use stays. */
  onPairMachine: (request: PairMachineRequest) => void
}

export const MachineActionsContext = createContext<MachineActions | null>(null)

/** The account menu at the foot of the sidebar: pairing and sign-out. */
export function MachineSwitcher({ machine }: { machine: MachineActions }) {
  const intl = useIntl()
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex size-8 items-center justify-center rounded-lg hover:bg-row-hover"
          aria-label={intl.formatMessage({ id: 'web.accountMenu', defaultMessage: 'Account' })}
        >
          <UserRound className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end">
        <PairingItems machine={machine} />
        <DropdownMenuItem onSelect={machine.onSignOut}>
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
  const onPaired = () => {
    void refetch()
  }
  if (isAccountless())
    return (
      <DropdownMenuItem
        onSelect={() =>
          machine.onPairMachine({
            label: intl.formatMessage({ id: 'web.auth.accountless.yourMachine', defaultMessage: 'your machine' }),
            onPaired,
          })
        }
      >
        <Monitor />
        {intl.formatMessage({ id: 'web.auth.accountless.pair', defaultMessage: 'Pair a machine' })}
      </DropdownMenuItem>
    )
  const unpaired = data?.machines.filter((m) => m.online && !m.current && m.paired === false) ?? []
  if (!unpaired.length) return null
  return (
    <>
      <DropdownMenuLabel>
        {intl.formatMessage({ id: 'web.auth.accountless.pair', defaultMessage: 'Pair a machine' })}
      </DropdownMenuLabel>
      {unpaired.map(({ nodeId, label }) => (
        <DropdownMenuItem key={nodeId} onSelect={() => machine.onPairMachine({ nodeId, label, onPaired })}>
          <Monitor />
          {label} · {nodeId.slice(0, 8)}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
    </>
  )
}
