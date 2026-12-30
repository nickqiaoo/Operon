import { SelectRow } from '@/components/ui/field'
import { useIntl } from 'react-intl'
import { Laptop } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { ProjectMachine } from '@/lib/coordinator-machines'

/** A row for a FieldPanel. Nothing when there is only one machine to pick. */
export function ProjectMachineSelect({
  machines,
  nodeId,
  onChange,
  label,
  disabled,
}: {
  machines: ProjectMachine[]
  nodeId: string
  onChange: (nodeId: string) => void
  label: string
  disabled?: boolean
}) {
  const intl = useIntl()
  if (machines.length < 2 && nodeId === machines[0]?.nodeId) return null
  const offline = intl.formatMessage({ id: 'settings.remote.machines.offline', defaultMessage: 'Offline' })
  return (
    <SelectRow label={label}>
      <Select value={nodeId} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={label} variant="row">
          <SelectValue placeholder={offline} />
        </SelectTrigger>
        <SelectContent position="popper" sideOffset={6}>
          {machines.map((m) => (
            <SelectItem key={m.nodeId} value={m.nodeId} disabled={!m.online}>
              <Laptop className="size-4" />
              {m.label}
              {!m.online && ' · ' + offline}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SelectRow>
  )
}
