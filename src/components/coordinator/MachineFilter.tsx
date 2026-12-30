import { Monitor } from 'lucide-react'
import { useIntl } from 'react-intl'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { cn } from '@/lib/utils'

type Machine = { nodeId: string; label: string; offline?: boolean; status?: string; syncedAt?: number }

export function distinctMachineLabel(label: string, nodeId: string | undefined, hosts: readonly { label: string }[]) {
  return nodeId && hosts.filter((host) => host.label === label).length > 1 ? `${label} (${nodeId.slice(0, 8)})` : label
}

/** Connection details live in the menu so a change in reachability cannot move the list. */
export function MachineFilter({
  machines,
  value,
  onChange,
  className,
}: {
  machines: Machine[]
  value: string
  onChange: (value: string) => void
  className?: string
}) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const all = intl.formatMessage({ id: 'board.allMachines', defaultMessage: 'All machines' })
  const selected = machines.find((m) => m.nodeId === value)
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={intl.formatMessage({ id: 'board.machineFilter', defaultMessage: 'Filter by machine' })}
        variant="ghost"
        className={cn('no-drag h-7 max-w-64 gap-1.5 text-xs', className)}
      >
        <Monitor className="size-3.5 shrink-0" />
        <SelectValue>
          <span className="truncate">{selected?.label ?? all}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" position="popper">
        <SelectItem value="all">{all}</SelectItem>
        {machines.map((m) => (
          <SelectItem key={m.nodeId} value={m.nodeId} textValue={m.label}>
            <span className={cn('flex min-w-0 flex-col', m.offline && 'text-muted-foreground opacity-75')}>
              <span className="max-w-72 truncate" title={m.label}>
                {m.label}
              </span>
              {m.status && (
                <span className="text-xs text-muted-foreground">
                  {m.status}
                  {!!m.syncedAt &&
                    intl.formatMessage(
                      { id: 'schedule.lastSync', defaultMessage: ' · Last updated {time}' },
                      { time: relativeTime(m.syncedAt) },
                    )}
                </span>
              )}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
