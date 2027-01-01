import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { DEVICE_REQUEST_CODE_DIGITS, type DeviceRequest } from '@shared/e2ee/device-request'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { useNow } from '@/hooks/useNow'
import { apiOn } from '@/lib/chat-api-context'
import { deviceRequestKeys, useDeviceRequests, useMachineDeviceRequests } from '@/lib/device-request-queries'
import { delegationKeys } from '@/lib/delegation-queries'
import { machineDisplayName } from '@/lib/machine-device'
import { machinePeerKeys } from '@/lib/machine-peer-queries'
import { settingsKeys } from '@/lib/settings-queries'
import { useDeviceRequestStore } from '@/stores/device-request-store'

/**
 * Asks about devices that signed in to the account and want to use this computer.
 * Desktop window only: the server takes the number from no other program on this
 * computer. One at a time, oldest first.
 */
export function DeviceRequestHost() {
  const desktop = window.electronAPI !== undefined
  const { data: requests = [] } = useDeviceRequests(desktop)
  const now = useNow(requests.length > 0)
  const request = requests.find((candidate) => candidate.expiresAt > now)
  if (!desktop || !request) return null
  return <DeviceRequestDialog key={request.id} request={request} />
}

/**
 * The same question on a phone or in a browser, for each machine it is paired
 * with: the person may be nowhere near that computer. It can be put away here
 * without an answer, because it is still up over there.
 */
export function MachineDeviceRequestHost() {
  const requests = useMachineDeviceRequests()
  const putAway = useDeviceRequestStore((s) => s.putAway)
  const hide = useDeviceRequestStore((s) => s.hide)
  const now = useNow(requests.length > 0)
  const next = requests.find(({ request }) => request.expiresAt > now && !putAway.includes(request.id))
  if (!next) return null
  const { request, nodeId, machine } = next
  return (
    <DeviceRequestDialog
      key={request.id}
      request={request}
      nodeId={nodeId}
      machine={machineDisplayName(machine)}
      onPutAway={() => hide(request.id)}
    />
  )
}

function DeviceRequestDialog({
  request,
  nodeId,
  machine,
  onPutAway,
}: {
  request: DeviceRequest
  nodeId?: string
  /** Absent: this computer. */
  machine?: string
  /** Absent: it goes away by an answer only. */
  onPutAway?: () => void
}) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const phone = useIsMobileShell()
  const [code, setCode] = useState('')
  const field = useRef<HTMLInputElement>(null)
  /** Another computer: the two will trust each other, not just this one the device. */
  const computer = request.kind === 'machine'
  const name = computer ? machineDisplayName(request.deviceName) : request.deviceName

  const refresh = () => queryClient.invalidateQueries({ queryKey: deviceRequestKeys.all })
  const allow = useMutation({
    mutationFn: (code: string) => apiOn(nodeId).approveDeviceRequest(request.id, code),
    onSuccess: async (result) => {
      setCode('')
      if (result.ok) {
        toast.success(
          computer
            ? machine
              ? intl.formatMessage(
                  { id: 'deviceRequest.paired.machine', defaultMessage: '{name} is now paired with {machine}' },
                  { name, machine },
                )
              : intl.formatMessage(
                  { id: 'deviceRequest.paired', defaultMessage: '{name} is now paired with this computer' },
                  { name },
                )
            : machine
              ? intl.formatMessage(
                  { id: 'deviceRequest.allowed.machine', defaultMessage: '{name} can now use {machine}' },
                  { name, machine },
                )
              : intl.formatMessage(
                  { id: 'deviceRequest.allowed', defaultMessage: '{name} can now use this computer' },
                  { name },
                ),
        )
        if (computer) {
          void queryClient.invalidateQueries({ queryKey: machinePeerKeys.all })
          void queryClient.invalidateQueries({ queryKey: delegationKeys.all })
        } else {
          void queryClient.invalidateQueries({ queryKey: settingsKeys.remoteDevices() })
        }
      } else if (result.triesLeft === 0) {
        toast.error(
          intl.formatMessage(
            {
              id: 'deviceRequest.ended',
              defaultMessage: 'The request from {name} has ended. Ask again on that device to get a new number.',
            },
            { name },
          ),
        )
      } else {
        // The button that had the focus is disabled again: the next try starts in the field.
        field.current?.focus()
      }
      await refresh()
    },
  })
  const deny = useMutation({
    mutationFn: () => apiOn(nodeId).declineDeviceRequest(request.id),
    onSettled: refresh,
  })

  const busy = allow.isPending || deny.isPending
  const complete = code.length === DEVICE_REQUEST_CODE_DIGITS
  const answer = allow.data?.ok === false ? allow.data : undefined
  const triesLeft = answer?.unanswered ? undefined : answer?.triesLeft
  const failed = allow.isError || deny.isError
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (complete && !busy) allow.mutate(code)
  }
  const bold = (text: ReactNode) => <span className="font-medium text-foreground">{text}</span>

  return (
    <ResponsiveDialog
      open
      // It asks who may use this computer: on it, a stray click or Esc is no answer.
      onClose={() => onPutAway?.()}
      closeButton={onPutAway !== undefined}
      className="sm:max-w-md"
      testId="device-request-dialog"
    >
      <form onSubmit={submit} className="grid gap-4">
        <DialogHeader>
          <DialogTitle>
            {computer ? (
              <FormattedMessage id="deviceRequest.title.pair" defaultMessage="Pair with another computer?" />
            ) : (
              <FormattedMessage id="deviceRequest.title" defaultMessage="Allow this new device?" />
            )}
          </DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {computer ? (
              machine ? (
                <FormattedMessage
                  id="deviceRequest.description.pair.machine"
                  defaultMessage="<b>{name}</b> signed in to your account and wants to pair with <b>{machine}</b>. Once allowed, each can use the files, terminal and agents on the other, and on your other paired machines that accept connections. If this isn’t you, deny it."
                  values={{ name, machine, b: bold }}
                />
              ) : (
                <FormattedMessage
                  id="deviceRequest.description.pair"
                  defaultMessage="<b>{name}</b> signed in to your account and wants to pair with this computer. Once allowed, each can use the files, terminal and agents on the other, and on your other paired machines that accept connections. If this isn’t you, deny it."
                  values={{ name, b: bold }}
                />
              )
            ) : machine ? (
              <FormattedMessage
                id="deviceRequest.description.machine"
                defaultMessage="<b>{name}</b> signed in to your account and wants to use <b>{machine}</b>. Once allowed, it can use the files, terminal and agents there, and on your other machines that accept connections from it. If this isn’t you, deny it."
                values={{ name, machine, b: bold }}
              />
            ) : (
              <FormattedMessage
                id="deviceRequest.description"
                defaultMessage="<b>{name}</b> signed in to your account. Once allowed, it can use the files, terminal and agents on this computer, and on your other machines that accept connections from it. If this isn’t you, deny it."
                values={{ name, b: bold }}
              />
            )}
          </DialogDescription>
        </DialogHeader>
        <Field
          htmlFor="device-request-code"
          label={<FormattedMessage id="deviceRequest.code" defaultMessage="Number shown on that device" />}
        >
          <Input
            ref={field}
            id="device-request-code"
            // On a phone it would throw the keyboard over whatever was being read.
            autoFocus={!phone}
            autoComplete="off"
            inputMode="numeric"
            placeholder="000000"
            className="tracking-widest tabular-nums"
            value={code}
            readOnly={busy}
            aria-invalid={triesLeft !== undefined && code === ''}
            aria-describedby="device-request-problem"
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, DEVICE_REQUEST_CODE_DIGITS))}
          />
          <p id="device-request-problem" role="status" className="min-h-4 text-xs text-status-error">
            {failed ? (
              <FormattedMessage id="deviceRequest.failed" defaultMessage="That did not go through. Try again." />
            ) : code !== '' ? null : answer?.unanswered ? (
              <FormattedMessage
                id="deviceRequest.unanswered"
                defaultMessage="{name} isn’t answering. Open Operon on it: the number you typed is checked as soon as it does."
                values={{ name }}
              />
            ) : triesLeft ? (
              <FormattedMessage
                id="deviceRequest.wrong"
                defaultMessage="That number doesn’t match. {count, plural, one {# try left} other {# tries left}}."
                values={{ count: triesLeft }}
              />
            ) : null}
          </p>
        </Field>
        <DialogFooter>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 gap-1.5"
            disabled={busy}
            onClick={() => deny.mutate()}
          >
            {deny.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <FormattedMessage id="deviceRequest.deny" defaultMessage="Deny" />
          </Button>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            className="h-8 gap-1.5"
            disabled={busy || !complete}
            title={
              complete
                ? undefined
                : intl.formatMessage({
                    id: 'deviceRequest.allowHint',
                    defaultMessage: 'Type the number shown on that device first',
                  })
            }
          >
            {allow.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <FormattedMessage id="deviceRequest.allow" defaultMessage="Allow" />
          </Button>
        </DialogFooter>
      </form>
    </ResponsiveDialog>
  )
}
