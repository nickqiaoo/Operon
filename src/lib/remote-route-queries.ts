import { App as CapacitorApp } from '@capacitor/app'
import { useEffect } from 'react'
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import { resetNetworkRoutes, clientRouteStatus, getRouteMode, saveDirectAddress } from './remote-route'
import { reachableLan, saveLanInfo } from './lan-route'
import { onLanNetworkChange } from './lan-transport'

/**
 * This device's direct routes to a machine on the LAN or over Tailscale:
 * the address the machine shares over the sealed channel, and which way
 * requests go now. Web target only (the phone app and the browser client).
 */
export const remoteRouteKeys = {
  all: ['remote-route'] as const,
  info: (nodeId: string) => ['remote-route', nodeId, 'info'] as const,
  status: (nodeId: string) => ['remote-route', nodeId, 'status'] as const,
}

/** Asks the selected machine where it can be reached directly, and keeps the answer for secure-fetch. */
export const directInfoQuery = (nodeId: string) =>
  queryOptions({
    queryKey: remoteRouteKeys.info(nodeId),
    queryFn: async () => {
      const info = await api.directInfo()
      saveDirectAddress(nodeId, info.address)
      if (__APP_NATIVE__ && saveLanInfo(nodeId, info.lan ?? null) && info.lan && getRouteMode(nodeId) !== 'broker') {
        // A desktop can enable LAN while an existing subscription is still on Broker.
        void reachableLan(nodeId).then((endpoint) => {
          if (endpoint) window.dispatchEvent(new Event('operon:network-change'))
        })
      }
      return info
    },
    staleTime: 5 * 60_000,
    // A machine on a build without direct connections answers 404: keep Broker.
    retry: false,
  })

/** Keeps the selected machine's direct address current: it changes when Tailscale or the setting does. */
export function useDirectInfoSync(nodeId: string | null) {
  const client = useQueryClient()
  useEffect(() => {
    if (!nodeId || !__APP_NATIVE__) return
    let active = true
    const refresh = async () => {
      if (!active) return
      resetNetworkRoutes()
      const query = clientRouteStatusQuery(nodeId)
      await client.cancelQueries({ queryKey: query.queryKey })
      if (active) await client.fetchQuery({ ...query, staleTime: 0 })
      if (active) await client.invalidateQueries({ queryKey: remoteRouteKeys.info(nodeId) })
    }
    const update = () => {
      void refresh().catch(() => undefined)
    }
    const stop = onLanNetworkChange(() => {
      update()
      window.dispatchEvent(new Event('operon:network-change'))
    })
    const listener = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) update()
    })
    return () => {
      active = false
      stop()
      void listener.then((handle) => handle.remove())
    }
  }, [client, nodeId])
  return useQuery({
    ...directInfoQuery(nodeId ?? ''),
    enabled: !!nodeId,
    refetchInterval: __APP_NATIVE__ ? 60_000 : 10 * 60_000,
  })
}

/** Which way requests to `nodeId` go, checking the direct address first. */
export const clientRouteStatusQuery = (nodeId: string) =>
  queryOptions({
    queryKey: remoteRouteKeys.status(nodeId),
    queryFn: () => clientRouteStatus(window.fetch.bind(window), nodeId, true),
    staleTime: 5_000,
  })

export function useClientRouteStatus(nodeId: string | null) {
  return useQuery({ ...clientRouteStatusQuery(nodeId ?? ''), enabled: !!nodeId, refetchInterval: 15_000 })
}
