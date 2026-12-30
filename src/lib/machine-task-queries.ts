import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFor } from './api'
import { delegationMachinesQuery } from './delegation-queries'
import { subscribeEvents } from './event-stream'
import { createTaskStore, useTaskStore } from '@/stores/task-store'
import type { TaskListItem } from '@/types/task'
import type { Agent } from '@/types/channel'
import type { DelegationMachine } from '@shared/delegations'

export type BoardSource = {
  nodeId?: string
  label: string
  store: typeof useTaskStore
  agents: Agent[]
  online: boolean
  syncedAt?: number
  loading?: boolean
}
export type BoardTask = TaskListItem & { source: BoardSource }

export function boardKey(nodeId: string | undefined, id: number) {
  return nodeId ? nodeId + ':' + id : String(id)
}

export function boardTaskKey(task: BoardTask) {
  return boardKey(task.source.nodeId, task.id)
}

export function otherBoardMachines(machines: DelegationMachine[]) {
  return machines.filter((m) => !m.current && m.paired !== false && !!m.nodeId)
}

// The board owns the remote stores. Closing the board or unpairing a machine
// discards its records. Local tasks stay in the shell store used by Channels.
export function watchBoard(nodeId: string, store: typeof useTaskStore) {
  let closed = false
  let connected = false
  let initial = true
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  const refresh = () => {
    if (closed || refreshTimer) return
    // A reconnect also streams a burst of task_upsert events.
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      const state = store.getState()
      void state.load(null)
      if (state.detail && !state.detailPending) void state.openDetail(state.detail.id)
    }, 200)
  }
  const subscription = subscribeEvents<{ type: 'task_upsert'; task: TaskListItem }>(
    'tasks',
    {
      onOpen: () => {
        if (!initial || store.getState().loadFailed) refresh()
        initial = false
        connected = true
      },
      onError: () => {
        if (connected) refresh()
        connected = false
      },
      onEvent: (event) => {
        if (closed || event.type !== 'task_upsert') return
        store.getState().applyUpsert(event.task)
      },
    },
    nodeId,
  )
  void store.getState().load(null)
  const interval = setInterval(refresh, 60_000)
  return () => {
    closed = true
    subscription.close()
    store.getState().cancelReads()
    clearTimeout(refreshTimer)
    clearInterval(interval)
  }
}

export function useMachineBoards(enabled: boolean) {
  const { data, isPending } = useQuery({ ...delegationMachinesQuery(), enabled, refetchInterval: 30_000 })
  const machines = useMemo(() => (enabled ? otherBoardMachines(data?.machines ?? []) : []), [data, enabled])
  const [connections] = useState(
    () =>
      new Map<
        string,
        {
          store: typeof useTaskStore
          agents: Agent[]
          close?: () => void
        }
      >(),
  )
  const [boards, setBoards] = useState<BoardSource[]>([])

  useEffect(() => {
    const publish = () =>
      setBoards(
        machines.map((machine) => {
          const { store, agents } = connections.get(machine.nodeId)!
          const { syncedAt, loadFailed } = store.getState()
          return {
            nodeId: machine.nodeId,
            label: machine.label,
            store,
            agents,
            syncedAt,
            online: machine.online && !loadFailed,
            loading: machine.online && !syncedAt && !loadFailed,
          }
        }),
      )
    for (const [id, entry] of connections) {
      if (!machines.some((m) => m.nodeId === id)) {
        entry.close?.()
        connections.delete(id)
      }
    }
    const subscriptions = machines.map(({ nodeId, online }) => {
      const entry = connections.get(nodeId) ?? {
        store: createTaskStore(nodeId),
        agents: [] as Agent[],
        close: undefined,
      }
      connections.set(nodeId, entry)
      if (online && !entry.close) {
        entry.close = watchBoard(nodeId, entry.store)
      } else if (!online && entry.close) {
        entry.close()
        entry.close = undefined
      }
      return entry.store.subscribe(publish)
    })
    publish()
    let cancelled = false
    for (const { nodeId, online } of machines) {
      if (!online) continue
      void apiFor(nodeId)
        .agentList()
        .then(({ agents }) => {
          if (cancelled) return
          connections.get(nodeId)!.agents = agents
          publish()
        })
        .catch(() => {
          /* Task rows also carry the assignee summary. */
        })
    }
    return () => {
      cancelled = true
      subscriptions.forEach((unsubscribe) => unsubscribe())
    }
  }, [connections, machines])

  useEffect(
    () => () => {
      for (const entry of connections.values()) entry.close?.()
      connections.clear()
    },
    [connections],
  )

  return {
    discovering: enabled && (isPending || machines.some((m) => m.online && !boards.some((b) => b.nodeId === m.nodeId))),
    currentLabel: data?.machines.find((m) => m.current)?.label,
    boards: boards.filter((b) => machines.some((m) => m.nodeId === b.nodeId)),
  }
}
