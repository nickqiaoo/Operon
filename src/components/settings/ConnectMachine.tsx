import { useEffect, useRef, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { KeyRound, Loader2, RefreshCw, X } from 'lucide-react'
import type { MachinePeer } from '@shared/delegations'
import { Button } from '@/components/ui/button'
import { askStoppedText, useAskForAccess } from '@/hooks/useAskForAccess'
import { askMachine } from '@/lib/ask-machine'

/**
 * Asks another computer of the account to pair with this one, and shows the
 * number to type there. Goes below that computer's row, and asks for as long as
 * it is on screen.
 */
export function ConnectMachine({
  nodeId,
  name,
  note,
  onPaired,
  onUseCode,
  onClose,
}: {
  nodeId: string
  name: string
  /** What pairing lets the other machine do here. */
  note: ReactNode
  onPaired: (peer: MachinePeer) => void
  onUseCode: () => void
  onClose: () => void
}) {
  const intl = useIntl()
  const { progress, askAgain } = useAskForAccess({
    ask: (input) => askMachine({ ...input, nodeId }),
    start: true,
    onAllowed: onPaired,
    onUnavailable: onUseCode,
  })
  const stopped = progress.step === 'stopped'
  // It opens below the row, which may be the last one in sight.
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [progress.step])

  return (
    <div ref={panel} className="ml-6.5 space-y-3 py-3">
      <div>
        {stopped ? (
          <p role="alert" className="text-xs text-muted-foreground">
            {askStoppedText(intl, progress.reason, name)}
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="settings.remote.machines.askHint"
                defaultMessage="Operon on {name} is asking for this number. Type it there, or on a phone paired with it, to pair the two."
                values={{ name }}
              />
            </p>
            {note}
          </>
        )}
      </div>
      {progress.step === 'waiting' && (
        <output data-testid="device-request-code" className="block font-mono text-lg tracking-[0.2em]">
          {progress.code.slice(0, 3)} {progress.code.slice(3)}
        </output>
      )}
      {!stopped && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          {progress.step === 'waiting' ? (
            <FormattedMessage
              id="web.pairing.ask.waiting"
              defaultMessage="Waiting. The number works for five minutes."
            />
          ) : (
            <FormattedMessage id="web.pairing.ask.asking" defaultMessage="Asking…" />
          )}
        </div>
      )}
      <div className="flex gap-1.5">
        {stopped && (
          <Button size="sm" variant="secondary" className="h-8 gap-1.5" onClick={askAgain}>
            <RefreshCw className="h-3.5 w-3.5" />
            <FormattedMessage id="web.pairing.ask.again" defaultMessage="Ask again" />
          </Button>
        )}
        <Button size="sm" variant="ghost" className="h-8 gap-1.5" onClick={onUseCode}>
          <KeyRound className="h-3.5 w-3.5" />
          <FormattedMessage id="web.pairing.ask.useCode" defaultMessage="Use a pairing code" />
        </Button>
        <Button size="sm" variant="ghost" className="h-8 gap-1.5" onClick={onClose}>
          <X className="h-3.5 w-3.5" />
          <FormattedMessage id="settings.remote.machines.cancel" defaultMessage="Cancel" />
        </Button>
      </div>
    </div>
  )
}
