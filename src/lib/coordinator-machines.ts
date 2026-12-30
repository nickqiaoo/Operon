import { useQueries, useQuery } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import type { LogicalProject, ResourceRef } from '@shared/coordinators'
import { botsOn } from './bot-queries'
import { onNode } from './chat-api-context'
import { delegationMachinesQuery } from './delegation-queries'
import { useProjectStore } from '@/stores/project-store'

export interface ProjectMachine {
  /** Wire identity. Only new projects may use the server's "local" alias. */
  nodeId: string
  /** Transport identity. Undefined always means this machine. */
  remoteId?: string
  label: string
  online: boolean
  discovering?: boolean
}

export function useProjectMachines(host = 'local', remoteHost?: string): ProjectMachine[] {
  const intl = useIntl()
  const { data, isError, isPending } = useQuery({ ...delegationMachinesQuery(), refetchInterval: 30_000 })
  const current = data?.machines.find((m) => m.current)
  const machines: ProjectMachine[] = remoteHost
    ? [
        {
          nodeId: host,
          remoteId: remoteHost,
          label: data?.machines.find((m) => m.nodeId === host)?.label || host.slice(0, 8),
          online: data?.machines.find((m) => m.nodeId === host)?.online ?? !isError,
        },
      ]
    : [
        {
          nodeId: host,
          label: current?.label || intl.formatMessage({ id: 'sidebar.machine.this', defaultMessage: 'This machine' }),
          online: current?.online ?? true,
          discovering: isPending,
        },
      ]
  if (remoteHost && current && current.nodeId !== host) {
    machines.push({ nodeId: current.nodeId, label: current.label, online: current.online })
  }
  for (const m of data?.machines ?? []) {
    if (m.current || m.paired === false || !m.nodeId || m.nodeId === host || m.nodeId === 'local') continue
    machines.push({ nodeId: m.nodeId, remoteId: m.nodeId, label: m.label || m.nodeId, online: m.online && !isError })
  }
  return machines
}

/**
 * Whether a row names its machine. A chat on another machine always does, so
 * a remote chat or bot is never mistaken for this machine's namesake. One on
 * this machine does only when the account has other machines to tell it from.
 */
export function useShowMachine(machine: ProjectMachine | undefined): boolean {
  const machines = useProjectMachines()
  return !machine || machine.remoteId != null || machines.length > 1
}

export function projectHas(project: LogicalProject, ref: ResourceRef) {
  return project.links.some(({ target }) => sameResource(target, ref))
}

export function sameResource(a: ResourceRef, b: ResourceRef) {
  return a.kind === b.kind && a.nodeId === b.nodeId && a.id === b.id
}

export function machineBotsQuery(machine: ProjectMachine) {
  return {
    ...botsOn(machine.remoteId),
    enabled: machine.online,
    staleTime: 30_000,
    retry: false,
  }
}

/** Load trees through the store shared by Workbench. Never change the active workspace. */
export function useProjectResources(machines: ProjectMachine[], withBots = true) {
  const local = useProjectStore((s) => s.projects)
  const localLoaded = useProjectStore((s) => s.projectsLoaded)
  const remote = useProjectStore((s) => s.remoteProjects)
  const trees = useQueries({
    queries: machines.map(({ remoteId, online }) => ({
      queryKey: onNode(['coordinator', 'repositories'], remoteId),
      queryFn: async () => {
        if (remoteId) await useProjectStore.getState().loadRemoteProjects(remoteId)
        return true
      },
      enabled: !!remoteId && online,
      staleTime: 15_000,
      refetchInterval: remoteId && remote[remoteId]?.error ? 15_000 : (false as const),
    })),
  })
  const bots = useQueries({
    queries: machines.map((machine) => ({
      ...machineBotsQuery(machine),
      enabled: machine.online && withBots,
    })),
  })
  return machines.map((machine, index) => {
    const tree = machine.remoteId ? remote[machine.remoteId] : undefined
    const repositoriesPending =
      machine.online && (machine.remoteId ? !tree?.loaded && trees[index].isPending : !localLoaded)
    const botsPending = machine.online && withBots && bots[index].isPending
    return {
      ...machine,
      repositories: machine.remoteId ? (tree?.projects ?? []) : local,
      bots: bots[index].data ?? [],
      repositoriesPending,
      botsPending,
      repositoriesAvailable: machine.online && !tree?.error,
      botsAvailable: machine.online && !bots[index].isError,
    }
  })
}
