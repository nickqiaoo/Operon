import { useEffect, useEffectEvent, useState } from 'react'
import type { IntlShape } from 'react-intl'
import { DeviceRequestError, type DeviceRequestFailure } from '@shared/e2ee/device-request'

export type AskProgress =
  | { step: 'idle' }
  | { step: 'asking' }
  | { step: 'waiting'; code: string }
  | { step: 'stopped'; reason: DeviceRequestFailure }

/**
 * Asks a machine to let this device or computer in, for as long as the calling
 * component is on screen: the question on the other screen goes away with it.
 * For another machine give the component another `key`.
 */
export function useAskForAccess<T>(input: {
  ask: (input: { signal: AbortSignal; onCode: (code: string) => void }) => Promise<T>
  /** Ask at once, without `askAgain`. */
  start: boolean
  onAllowed: (result: T) => void
  /** Nobody there can be asked; a pairing code may still do. */
  onUnavailable: () => void
}): { progress: AskProgress; askAgain: () => void } {
  /** Counts the times it was asked; 0 until the first. */
  const [attempt, setAttempt] = useState(input.start ? 1 : 0)
  const [progress, setProgress] = useState<AskProgress>({ step: input.start ? 'asking' : 'idle' })

  const ask = useEffectEvent(input.ask)
  const onAllowed = useEffectEvent(input.onAllowed)
  const onStopped = useEffectEvent((error: unknown) => {
    const reason = error instanceof DeviceRequestError ? error.reason : 'failed'
    if (reason === 'unavailable') input.onUnavailable()
    else setProgress({ step: 'stopped', reason })
  })
  useEffect(() => {
    if (attempt === 0) return
    const controller = new AbortController()
    const { signal } = controller
    ask({ signal, onCode: (code) => setProgress({ step: 'waiting', code }) }).then(
      (result) => {
        if (!signal.aborted) onAllowed(result)
      },
      (error: unknown) => {
        if (!signal.aborted) onStopped(error)
      },
    )
    return () => controller.abort()
  }, [attempt])

  return {
    progress,
    askAgain: () => {
      setProgress({ step: 'asking' })
      setAttempt((count) => count + 1)
    },
  }
}

/** Why asking `name` stopped, for the screen that asked. */
export function askStoppedText(intl: IntlShape, reason: DeviceRequestFailure, name: string): string {
  switch (reason) {
    case 'paused':
      return intl.formatMessage(
        {
          id: 'web.pairing.ask.paused',
          defaultMessage:
            'A request to use {name} was denied a moment ago, so new ones are paused for 10 minutes. You can use a pairing code instead.',
        },
        { name },
      )
    case 'busy':
      return intl.formatMessage(
        {
          id: 'web.pairing.ask.busy',
          defaultMessage: 'Other devices are already waiting on {name}. Answer those first, then ask again.',
        },
        { name },
      )
    case 'declined':
      return intl.formatMessage(
        {
          id: 'web.pairing.ask.declined',
          defaultMessage: 'The request to use {name} was denied, or the number was entered wrong three times.',
        },
        { name },
      )
    case 'expired':
      return intl.formatMessage(
        {
          id: 'web.pairing.ask.expired',
          defaultMessage: 'The number for {name} was not entered in time. Ask again to get a new one.',
        },
        { name },
      )
    default:
      return intl.formatMessage(
        {
          id: 'web.pairing.ask.failed',
          defaultMessage: 'Could not reach {name}. Check that Operon is open there, then ask again.',
        },
        { name },
      )
  }
}
