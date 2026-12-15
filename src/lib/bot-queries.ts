import { queryOptions, useQuery } from "@tanstack/react-query"
import type { Agent } from "@/types/channel"
import { useCoordinatorUiStore } from "@/stores/coordinator-ui-store"
import { machineStorageKey } from "./machine-storage"
import { apiOn, onNode } from "./chat-api-context"
import { queryClient } from "./query-client"

/** Keep each machine's bots separate even when their numeric IDs match. */
export const botKeys = {
  all: ["bots"] as const,
  list: (nodeId?: string) => onNode(["bots", "list"] as const, nodeId),
}

const NO_BOTS: Agent[] = []

export const botsOn = (nodeId?: string) => queryOptions({
  queryKey: botKeys.list(nodeId),
  queryFn: async () => (await apiOn(nodeId).agentList()).agents,
  staleTime: 30_000,
})

export const botsQuery = botsOn()

export function useBots(nodeId?: string) {
  const query = useQuery(botsOn(nodeId))
  return { ...query, bots: query.data ?? NO_BOTS }
}

export function useBot(botId: number | null, nodeId?: string) {
  const { bots, ...rest } = useBots(nodeId)
  return { ...rest, bot: botId == null ? undefined : bots.find((b) => b.id === botId) }
}

export function invalidateBots(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: botKeys.all })
}

/** The first line of a Bot's instructions: what the lists show as its role. */
export function botRole(bot: Pick<Agent, "instructions">): string {
  return bot.instructions.split("\n").map((line) => line.trim()).find(Boolean) ?? ""
}

const EMPTY_PINS: number[] = []

export function useBotPins(nodeId?: string) {
  const node = machineStorageKey(nodeId)
  const ids = useCoordinatorUiStore(s => s.pinnedBots[node] ?? EMPTY_PINS)
  return {
    ids,
    setPinned: (id: number, pinned: boolean) => useCoordinatorUiStore.getState().setBotPinned(node, id, pinned),
    move: (id: number, target: number) => useCoordinatorUiStore.getState().movePinnedBot(node, id, target),
  }
}
