import { useMutation, useQueryClient } from '@tanstack/react-query'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import type { DirectRouteMode } from '@shared/delegations'
import { toast } from 'sonner'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { isAccountless, setRouteMode } from '@/lib/remote-route'
import { reachableLan } from '@/lib/lan-route'
import { supportsLan } from '@/lib/lan-transport'
import { directInfoQuery, remoteRouteKeys, useClientRouteStatus } from '@/lib/remote-route-queries'

const MODES: DirectRouteMode[] = ['auto', 'direct', 'broker']

const MODE_LABELS = defineMessages({
  auto: { id: 'mobile.more.connection.auto', defaultMessage: 'Auto' },
  direct: { id: 'mobile.more.connection.direct', defaultMessage: 'Direct only' },
  broker: { id: 'mobile.more.connection.broker', defaultMessage: 'Broker only' },
})

/** Connection preference and current route for the selected machine on this device. */
export function MobileConnectionSetting({ nodeId }: { nodeId: string }) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const { data: status, isFetching } = useClientRouteStatus(nodeId)
  const mode = status?.mode ?? 'auto'

  const changeMode = useMutation({
    mutationFn: async (next: DirectRouteMode) => {
      const info = () => queryClient.fetchQuery({ ...directInfoQuery(nodeId), staleTime: 0 })
      if (next === 'direct' && !status?.address && !(await reachableLan(nodeId, true))) {
        const addresses = await info()
        if (!addresses.address && !(supportsLan() && addresses.lan))
          throw new Error(
            intl.formatMessage({
              id: 'mobile.more.connection.directSetup',
              defaultMessage:
                'Open Settings → Remote on your computer and enable Local Network for the mobile app or Tailscale.',
            }),
          )
      }
      setRouteMode(nodeId, next)
      if (supportsLan()) window.dispatchEvent(new Event('operon:network-change'))
      if (next !== 'direct') await info()
    },
    onError: (error) => {
      toast.error(error.message)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: remoteRouteKeys.status(nodeId) }),
  })

  // Without an account there is no Broker to choose.
  const accountless = isAccountless()

  return (
    <div className="space-y-2">
      {accountless ? (
        <p className="px-1 text-xs text-muted-foreground">
          <FormattedMessage
            id="mobile.more.connection.noRelay"
            defaultMessage="Without an account, only direct connections are available."
          />
        </p>
      ) : (
        <SegmentedControl
          aria-label={intl.formatMessage({ id: 'mobile.more.connection', defaultMessage: 'Connection' })}
          className="w-full"
          value={mode}
          disabled={changeMode.isPending}
          onValueChange={(next) => changeMode.mutate(next)}
          options={MODES.map((m) => ({ value: m, label: intl.formatMessage(MODE_LABELS[m]) }))}
        />
      )}
      <div className="space-y-0.5 px-1 text-xs text-muted-foreground">
        {!status || (isFetching && status.error) ? (
          <p>
            <FormattedMessage id="mobile.more.connection.checking" defaultMessage="Checking connection…" />
          </p>
        ) : status.route === 'lan' ? (
          <p className="text-status-ok">
            <FormattedMessage id="mobile.more.connection.lan" defaultMessage="Connected via Local Network" />
          </p>
        ) : status?.route === 'direct' ? (
          <p className="text-status-ok">
            <FormattedMessage id="mobile.more.connection.tailscale" defaultMessage="Connected via Tailscale" />
          </p>
        ) : accountless || mode === 'direct' ? (
          <p className="text-status-warn">
            <FormattedMessage
              id="mobile.more.connection.directUnavailable"
              defaultMessage="Can’t reach your computer. Check Wi-Fi, Local Network access or Tailscale."
            />
          </p>
        ) : (
          <p>
            <FormattedMessage id="mobile.more.connection.brokerRoute" defaultMessage="Connected via Broker" />
          </p>
        )}
        {status?.address && (status.route === 'lan' || status.route === 'direct') && (
          <p className="truncate font-mono text-[11px] text-muted-foreground">{status.address}</p>
        )}
        {!accountless && mode === 'auto' && supportsLan() && (
          <p>
            <FormattedMessage
              id="mobile.more.connection.preference"
              defaultMessage="Auto tries Local Network first, then Tailscale and Broker."
            />
          </p>
        )}
      </div>
    </div>
  )
}
