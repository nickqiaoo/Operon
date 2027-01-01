import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { askStoppedText, useAskForAccess } from '@/hooks/useAskForAccess'
import { deviceName } from '@/lib/device-name'
import { requestDeviceAccess } from '@/lib/e2ee/device-request'
import { machineDisplayName } from '@/lib/machine-device'
import { getRouteMode, isAccountless } from '@/lib/remote-route'
import { PairingShell } from './PairingShell'
import { SecurePairingCard } from './SecurePairingCard'

interface PairMachineCardProps {
  /** Absent when pairing is how this device meets the machine (no account). */
  nodeId?: string
  nodeLabel: string
  /**
   * Ask at once: the person just signed in or picked this machine. Otherwise
   * wait for a click. A device removed on the computer lands here by itself, and
   * must not put the question right back on that screen.
   */
  ask: boolean
  onPaired: () => void
  onBack: () => void
  /** The way out; by default back to the machine picker. */
  backLabel?: string
}

/**
 * Gets this device trusted by one machine of the account. Normally it shows a
 * number to type there; a pairing code is the way when nobody can be asked.
 */
export function PairMachineCard({ nodeId, nodeLabel, ask, ...card }: PairMachineCardProps) {
  // The question goes through Broker, which vouches for the sign-in.
  const [withCode, setWithCode] = useState(() => isAccountless() || (!!nodeId && getRouteMode(nodeId) === 'direct'))
  const name = machineDisplayName(nodeLabel)
  return withCode || !nodeId ? (
    <SecurePairingCard {...card} nodeId={nodeId} nodeLabel={name} />
  ) : (
    <AskMachineCard
      {...card}
      key={nodeId}
      nodeId={nodeId}
      nodeLabel={name}
      ask={ask}
      onUseCode={() => setWithCode(true)}
    />
  )
}

function AskMachineCard({
  nodeId,
  nodeLabel,
  ask,
  onPaired,
  onBack,
  backLabel,
  onUseCode,
}: PairMachineCardProps & { nodeId: string; onUseCode: () => void }) {
  const intl = useIntl()
  const { progress, askAgain } = useAskForAccess({
    ask: (input) => requestDeviceAccess({ ...input, nodeId, deviceName: deviceName() }),
    start: ask,
    onAllowed: onPaired,
    onUnavailable: onUseCode,
  })

  return (
    <PairingShell
      title={
        <FormattedMessage id="web.pairing.ask.title" defaultMessage="Connect to {name}" values={{ name: nodeLabel }} />
      }
      description={
        progress.step === 'stopped' ? (
          <span role="alert">{askStoppedText(intl, progress.reason, nodeLabel)}</span>
        ) : progress.step === 'idle' ? (
          <FormattedMessage
            id="web.pairing.ask.idle"
            defaultMessage="This device is not paired with {name}. Ask for access, then type the number shown here on that computer, or on a phone paired with it."
            values={{ name: nodeLabel }}
          />
        ) : (
          <FormattedMessage
            id="web.pairing.ask.hint"
            defaultMessage="Operon on {name} is asking for this number. Type it there, or on a phone paired with it, to let this device in."
            values={{ name: nodeLabel }}
          />
        )
      }
    >
      {progress.step === 'waiting' && (
        <output
          data-testid="device-request-code"
          className="block rounded-lg bg-muted/60 py-4 text-center text-3xl font-semibold tracking-widest tabular-nums"
        >
          {progress.code.slice(0, 3)} {progress.code.slice(3)}
        </output>
      )}
      {(progress.step === 'asking' || progress.step === 'waiting') && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          {progress.step === 'asking' ? (
            <FormattedMessage id="web.pairing.ask.asking" defaultMessage="Asking…" />
          ) : (
            <FormattedMessage
              id="web.pairing.ask.waiting"
              defaultMessage="Waiting. The number works for five minutes."
            />
          )}
        </div>
      )}
      {(progress.step === 'idle' || progress.step === 'stopped') && (
        <Button variant="secondary" className="w-full" onClick={askAgain}>
          {progress.step === 'idle' ? (
            <FormattedMessage id="web.pairing.ask.start" defaultMessage="Ask for access" />
          ) : (
            <FormattedMessage id="web.pairing.ask.again" defaultMessage="Ask again" />
          )}
        </Button>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          {backLabel ?? <FormattedMessage id="web.pairing.ask.back" defaultMessage="Choose another machine" />}
        </Button>
        <Button variant="ghost" size="sm" onClick={onUseCode}>
          <FormattedMessage id="web.pairing.ask.useCode" defaultMessage="Use a pairing code" />
        </Button>
      </div>
    </PairingShell>
  )
}
