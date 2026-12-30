import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Monitor } from 'lucide-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { LOCAL_NODE, nodeIdOf, nodeKeyOf } from '@/lib/chat-ref'
import { networkMode } from '@/lib/query-client'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { useDirectoryMachines } from './Directory'

/** Scope one page or creation dialog. Never redirect a mounted page on disconnect. */
export function useMachineTarget(initial?: string) {
  const { machines } = useDirectoryMachines()
  const [value, select] = useState(initial ?? LOCAL_NODE)
  const selected = machines.find((m) => nodeKeyOf(m.nodeId) === value)
  return { value, nodeId: nodeIdOf(value), online: !!selected?.online, machines, select }
}

export type MachineTarget = ReturnType<typeof useMachineTarget>

export function MachineSelect({
  target,
  onSelect,
  disabled,
}: {
  target: MachineTarget
  onSelect?: (key: string) => void
  disabled?: boolean
}) {
  const intl = useIntl()
  const label = intl.formatMessage({ id: 'machine.select', defaultMessage: 'Select machine' })
  if (target.machines.length === 1 && target.online) return null
  return (
    <Select value={target.value} disabled={disabled} onValueChange={onSelect ?? target.select}>
      <SelectTrigger
        size="sm"
        aria-label={label}
        data-testid="machine-target"
        variant="ghost"
        className="no-drag h-7 min-w-0 max-w-full gap-1.5 px-2 text-xs"
      >
        <Monitor className="size-3.5 shrink-0" />
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        {!target.machines.some((m) => nodeKeyOf(m.nodeId) === target.value) && (
          <SelectItem disabled value={target.value}>
            {target.value.slice(0, 8)} ·{' '}
            <FormattedMessage id="settings.remote.machines.offline" defaultMessage="Offline" />
          </SelectItem>
        )}
        {target.machines.map((m) => (
          <SelectItem key={nodeKeyOf(m.nodeId)} value={nodeKeyOf(m.nodeId)} disabled={!m.online}>
            <span className="max-w-64 truncate">{m.label}</span>
            {!m.online && <FormattedMessage id="settings.remote.machines.offline" defaultMessage="Offline" />}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function MachineUnavailable() {
  return (
    <p role="status" className="p-5 text-center text-sm text-muted-foreground">
      <FormattedMessage
        id="machine.unavailable"
        defaultMessage="This machine is unavailable. Select another machine or try again later."
      />
    </p>
  )
}

/** Legacy page queries use local numeric keys. Give each remote page its own cache. */
export function MachineScope({ nodeId, children }: { nodeId?: string; children: ReactNode }) {
  if (!nodeId) return <>{children}</>
  return (
    <RemoteScope key={nodeId} nodeId={nodeId}>
      {children}
    </RemoteScope>
  )
}

function RemoteScope({ nodeId, children }: { nodeId: string; children: ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { networkMode, retry: false }, mutations: { networkMode } } }),
  )
  return (
    <ChatApiProvider nodeId={nodeId}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ChatApiProvider>
  )
}

/** Decide the destination before loading a machine's providers, models or repositories. */
export function CreateOnMachine({
  initial,
  onClose,
  children,
}: {
  initial?: string
  onClose: () => void
  children: (nodeId?: string, label?: string) => ReactNode
}) {
  const { machines, discovering } = useDirectoryMachines()
  const [chosen, choose] = useState(initial)
  const selected = machines.find((m) => nodeKeyOf(m.nodeId) === chosen)
  // Keep the form and destination even when a refresh reports disconnection.
  if (chosen) return children(nodeIdOf(chosen), selected?.label ?? chosen.slice(0, 8))
  if (!discovering && machines.length === 1 && machines[0].online) choose(nodeKeyOf(machines[0].nodeId))
  return (
    <ResponsiveDialog open onClose={onClose} closeButton className="sm:max-w-sm">
      <DialogTitle>
        <FormattedMessage id="schedule.chooseMachine" defaultMessage="Choose a machine" />
      </DialogTitle>
      <div className="space-y-1">
        {discovering ? (
          <FormattedMessage id="common.loading" defaultMessage="Loading…" />
        ) : (
          machines.map((m) => (
            <button
              type="button"
              key={nodeKeyOf(m.nodeId)}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-row-hover disabled:opacity-50 phone:py-3 phone:text-base"
              disabled={!m.online}
              onClick={() => choose(nodeKeyOf(m.nodeId))}
            >
              <Monitor className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{m.label}</span>
              {!m.online && <FormattedMessage id="settings.remote.machines.offline" defaultMessage="Offline" />}
            </button>
          ))
        )}
      </div>
    </ResponsiveDialog>
  )
}
