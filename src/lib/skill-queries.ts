import type { Api } from './api'
import { useChatApi } from '@/lib/chat-api-context'
import { usePageVisible } from "./page-visibility"
import { queryOptions, useQuery } from '@tanstack/react-query'
import type { InstalledSkill, SkillScope } from '@/types/skill'
import { skillsList } from '@/components/editor/agent/agentControl'
import { requestVia, transportFor } from './api-client'
import { queryClient } from './query-client'
import { useChatRef } from './chat-api-context'
import { chatKey, type ChatRef } from './chat-ref'

/**
 * TanStack Query layer for Settings → Skills. Installed lists are keyed by
 * scope and project, so switching either never shows the previous list while
 * the next one loads.
 */

export const skillKeys = {
  all: ['skills'] as const,
  operon: (chat: ChatRef | undefined) => ['skills', 'operon', chat ? chatKey(chat) : null] as const,
  installedAll: () => ['skills', 'installed'] as const,
  installed: (scope: SkillScope, projectPath: string | undefined) =>
    ['skills', 'installed', scope, projectPath ?? ''] as const,
  available: (source: string) => ['skills', 'available', source] as const,
  detailAll: () => ['skills', 'detail'] as const,
  detail: (name: string, source: string, scope: SkillScope, workspacePath: string | undefined, installed: boolean) =>
    ['skills', 'detail', name, source, scope, workspacePath ?? '', installed] as const,
}

/** The API answers errors in the body; turn them into query errors. */
function unwrap<T extends { error?: string }>(res: T): T {
  if (res.error) throw new Error(res.error)
  return res
}

export const installedSkillsOn = (nodeId?: string, workspacePath?: string | null) =>
  queryOptions({
    queryKey: [...skillKeys.installed('global', workspacePath ?? undefined), nodeId ?? 'local'],
    queryFn: async () => {
      const qs = workspacePath ? `?scope=global&workspacePath=${encodeURIComponent(workspacePath)}` : '?scope=global'
      const res = await requestVia<{ skills?: InstalledSkill[]; error?: string }>(
        transportFor(nodeId),
        `/skills${qs}`,
      )
      return unwrap(res).skills ?? []
    },
    staleTime: 60_000,
    retry: false,
  })

export function useInstalledSkills(scope: SkillScope, projectPath: string | undefined, enabled = true) {
  const api = useChatApi()
  const visible = usePageVisible()
  return useQuery({
    enabled: visible && enabled, queryKey: skillKeys.installed(scope, projectPath),
    queryFn: async () => unwrap(await api.skillListInstalled(scope, projectPath)).skills ?? [],
    retry: false,
  })
}

export function useAvailableSkills(source: string) {
  const api = useChatApi()
  const enabled = usePageVisible()
  return useQuery({
    enabled, queryKey: skillKeys.available(source),
    queryFn: async () => unwrap(await api.skillListAvailable(source)).skills ?? [],
    retry: false,
  })
}

/** Re-read a source past the server's cache (the toolbar's refresh). */
export async function refreshAvailableSkills(source: string, api: Api, client = queryClient) {
  await client.fetchQuery({
    queryKey: skillKeys.available(source),
    queryFn: async () => unwrap(await api.skillListAvailable(source, true)).skills ?? [],
    staleTime: 0,
    retry: false,
  })
}

export function useSkillDetail(
  name: string,
  source: string,
  scope: SkillScope,
  workspacePath: string | undefined,
  installed: boolean,
) {
  const api = useChatApi()
  const enabled = usePageVisible()
  return useQuery({
    enabled, queryKey: skillKeys.detail(name, source, scope, workspacePath, installed),
    queryFn: async () => unwrap(await api.skillDetail(name, source, scope, workspacePath)).detail ?? null,
    retry: false,
  })
}

/**
 * After an install / update / uninstall: every installed list (the shadow flags
 * depend on both scopes) and every detail preview (installed copy vs. source).
 */
export function invalidateInstalledSkills(client = queryClient) {
  return Promise.all([
    client.invalidateQueries({ queryKey: skillKeys.installedAll() }),
    client.invalidateQueries({ queryKey: skillKeys.detailAll() }),
  ])
}

export function useOperonSkills(chatId: number | undefined, enabled: boolean) {
  // On the machine of the tab asking: a remote chat's skills are its machine's.
  const chat = useChatRef(chatId)
  return useQuery({
    queryKey: skillKeys.operon(chat),
    queryFn: async () => (await skillsList(chat!)).skills,
    enabled: chatId !== undefined && enabled,
    staleTime: Infinity,
    retry: false,
  })
}
