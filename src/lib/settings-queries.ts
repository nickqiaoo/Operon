import { useChatApi } from '@/lib/chat-api-context'
import { useQueries, useQuery } from '@tanstack/react-query'
import { api } from './api'
import { queryClient } from './query-client'

/**
 * TanStack Query layer for the Settings tabs' saved configs. Each tab reads its
 * config with a hook from here and, after saving, writes the server's answer
 * back with `setSettingsData` (or invalidates), so reopening a tab shows the
 * saved state immediately instead of a spinner.
 *
 * Form drafts stay in component state; a draft is seeded from the query, never
 * the other way round.
 */

export const settingsKeys = {
  all: ['settings'] as const,
  commitMessage: () => ['settings', 'commit-message'] as const,
  autoReview: () => ['settings', 'auto-review'] as const,
  memoryMaintenance: () => ['settings', 'memory-maintenance'] as const,
  memoryMaintenanceRuns: () => ['settings', 'memory-maintenance', 'runs'] as const,
  env: () => ['settings', 'env'] as const,
  mcpServers: () => ['settings', 'mcp', 'servers'] as const,
  /** MCP servers enabled plugins contribute — changes when a plugin is toggled. */
  mcpPluginServers: () => ['settings', 'mcp', 'plugin-servers'] as const,
  diffPreview: () => ['settings', 'diff-preview'] as const,
  claudeToggles: () => ['settings', 'claude-toggles'] as const,
  codexToggles: () => ['settings', 'codex-toggles'] as const,
  cliAutoUpdate: () => ['settings', 'cli-auto-update'] as const,
  /** Where each agent CLI resolves to — one request covers every adapter. */
  cliPaths: () => ['settings', 'cli-paths'] as const,
  /** `<cli> --version` for one adapter; `resolvedPath` re-probes after the binary moves. */
  cliVersion: (adapterId: string, resolvedPath: string) =>
    ['settings', 'cli-paths', 'version', adapterId, resolvedPath] as const,
  specRoles: () => ['settings', 'spec-roles'] as const,
  /** The home directory of the machine the server runs on — agent config files live under it. */
  homePath: () => ['settings', 'home-path'] as const,
  /** One agent config file under the home directory (`~/.claude/settings.json`, `~/.codex/config.toml`…). */
  agentConfigFile: (path: string) => ['settings', 'agent-config-file', path] as const,
}

/** Operon's Claude Code switches; saving writes the server's answer back. */
export function useClaudeToggles() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.claudeToggles(),
    queryFn: () => api.claudeTogglesGet(),
  })
}

/** Operon's Codex switches; saving writes the server's answer back. */
export function useCodexToggles() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.codexToggles(),
    queryFn: () => api.codexTogglesGet(),
  })
}

export type CliPathInfo = Awaited<ReturnType<typeof api.cliPathsGet>>[string]

/** Every agent CLI's resolution (manual override / auto-detected / missing). */
export function useCliPaths() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.cliPaths(),
    queryFn: () => api.cliPathsGet(),
  })
}

/**
 * Runs the CLI once to read its version. It spawns a process, so it only runs
 * for an adapter that resolved to a binary, and only for the one on screen.
 */
export function useCliVersion(adapterId: string, info: CliPathInfo | undefined) {
  const api = useChatApi()
  const resolvedPath = info?.available ? info.resolvedPath ?? '' : ''
  return useQuery({
    queryKey: settingsKeys.cliVersion(adapterId, resolvedPath),
    queryFn: () => api.cliPathVersionProbe(adapterId),
    // Opening Settings or refocusing the window must not boot a distribution.
    // The agent header can explicitly request a WSL version on Re-detect.
    enabled: resolvedPath !== '' && !info?.wslDistro,
    staleTime: 60_000,
  })
}

/** Daily CLI self-update state; polls while an update is running. */
export function useCliAutoUpdate() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.cliAutoUpdate(),
    queryFn: () => api.cliAutoUpdateGet(),
    refetchInterval: (query) =>
      query.state.data && Object.values(query.state.data).some((s) => s.running) ? 2_000 : false,
  })
}

export function useAutoReviewConfig() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.autoReview(),
    queryFn: () => api.autoReviewGetConfig(),
  })
}

export function useHomePath() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.homePath(),
    queryFn: () => api.getHomePath(),
    staleTime: Infinity,
  })
}

/** An agent config file's text, or `null` when the file does not exist yet. */
export async function readAgentConfigFile(path: string, backend = api): Promise<string | null> {
  if (!(await backend.exists(path))) return null
  return backend.readFile(path)
}

/**
 * Several agent config files at once (one agent's tabs), so switching tabs shows a
 * file already read. Refetched on focus: an edit made in another editor shows up
 * as long as the tab holds no unsaved draft.
 */
export function useAgentConfigFiles(paths: readonly string[]) {
  const api = useChatApi()
  return useQueries({
    queries: paths.map((path) => ({
      queryKey: settingsKeys.agentConfigFile(path),
      queryFn: () => readAgentConfigFile(path, api),
      staleTime: 5_000,
    })),
  })
}

export function useCommitMessageConfig() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.commitMessage(),
    queryFn: () => api.commitMessageGetConfig(),
  })
}

export function useMemoryMaintenanceConfig() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.memoryMaintenance(),
    queryFn: () => api.memoryMaintenanceGetConfig(),
  })
}

/** The latest 20 maintenance runs. */
export function useMemoryMaintenanceRuns() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.memoryMaintenanceRuns(),
    queryFn: async () => {
      const list = await api.memoryMaintenanceListRuns(20)
      return Array.isArray(list) ? list : []
    },
  })
}

/** Environment variables applied to the server process. */
export function useEnvVars() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.env(),
    queryFn: async () => (await api.envGetAll()).vars ?? {},
  })
}

/** User-configured MCP servers (mcp.json). */
export function useMcpServers() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.mcpServers(),
    queryFn: async () => (await api.mcpGetServers()).servers ?? {},
  })
}

export function useMcpPluginServers() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.mcpPluginServers(),
    queryFn: async () => (await api.mcpGetPluginServers()).servers ?? [],
  })
}

export function useDiffPreviewConfig() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.diffPreview(),
    queryFn: () => api.diffPreviewGetConfig(),
  })
}

/** Default seats for spec roles, plus the providers that can fill them. */
export function useSpecRoleSettings() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.specRoles(),
    queryFn: () => api.specGetRoleSettings(),
  })
}

/** Replace a cached settings entry with what the server returned from a save. */
export function setSettingsData<T>(key: readonly unknown[], data: T) {
  queryClient.setQueryData(key, data)
}
