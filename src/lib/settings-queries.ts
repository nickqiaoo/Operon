import { useChatApi } from '@/lib/chat-api-context'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { syncAnalyticsIdentity } from './analytics'
import { api } from './api'
import { ApiError } from './api-client'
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
  memoryMaintenanceRunLog: (runId: number | null) => ['settings', 'memory-maintenance', 'run-log', runId] as const,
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
  /** The home directory of the machine the server runs on — agent config files live under it. */
  homePath: () => ['settings', 'home-path'] as const,
  /** One agent config file under the home directory (`~/.claude/settings.json`, `~/.codex/config.toml`…). */
  agentConfigFile: (path: string) => ['settings', 'agent-config-file', path] as const,
  /** What agents may do in a browser, the switch for the built-in one included. */
  browserApprovals: () => ['settings', 'browser-approvals'] as const,
  chromeUse: () => ['settings', 'chrome-use'] as const,
  /** Prefix of the three below. */
  computerUse: () => ['settings', 'computer-use'] as const,
  computerUseEnabled: () => ['settings', 'computer-use', 'enabled'] as const,
  computerUsePermissions: () => ['settings', 'computer-use', 'permissions'] as const,
  computerUseApprovals: () => ['settings', 'computer-use', 'approvals'] as const,
  installedApps: () => ['settings', 'installed-apps'] as const,
  embeddingConfig: () => ['settings', 'embedding', 'config'] as const,
  embeddingStatus: () => ['settings', 'embedding', 'status'] as const,
  extension: (id: string) => ['settings', 'extension', id] as const,
  extensions: () => ['settings', 'extensions'] as const,
  extensionMarketplace: () => ['settings', 'extension-marketplace'] as const,
  /** The GitHub App and Linear installs, as the broker and this machine know them. */
  integrationStatus: () => ['settings', 'integrations', 'status'] as const,
  githubCoverage: () => ['settings', 'integrations', 'github-coverage'] as const,
  githubCli: () => ['settings', 'github-cli'] as const,
  saasStatus: () => ['settings', 'saas-status'] as const,
  remoteDevices: () => ['settings', 'remote-devices'] as const,
  /** The pairing whose QR code is on screen. */
  remotePairing: (pairingId?: string) => ['settings', 'remote-pairing', pairingId] as const,
  teams: () => ['settings', 'teams'] as const,
}

/** The server is older than the feature asked about: an answer, not a failure worth retrying. */
export const isMissingFeature = (error: unknown) => error instanceof ApiError && error.status === 404
const retryUnlessMissing = (failures: number, error: Error) => !isMissingFeature(error) && failures < 3

/**
 * The buttons of a settings page: runs one request, then reads what `key` covers
 * again. Done once that is on screen, also after a failure, which puts a switch
 * back to where the server has it.
 */
export function useSettingsAction(key: readonly unknown[]) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: () => Promise<unknown>) => request(),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  })
}

export function useBrowserApprovals() {
  return useQuery({ queryKey: settingsKeys.browserApprovals(), queryFn: () => api.browserUseGetApprovals() })
}

export function useChromeUse() {
  return useQuery({ queryKey: settingsKeys.chromeUse(), queryFn: () => api.chromeUseGetSettings() })
}

export function useComputerUseEnabled() {
  return useQuery({
    queryKey: settingsKeys.computerUseEnabled(),
    queryFn: async () => (await api.computerUseGetSettings()).enabled,
  })
}

/**
 * The system permissions the native engine holds, null while it is off. Asks the
 * engine itself, which starts it if Computer Use is on but idle.
 */
export function useComputerUsePermissions(enabled: boolean) {
  return useQuery({
    queryKey: settingsKeys.computerUsePermissions(),
    queryFn: async () => {
      const answer = await api.computerUseGetPermissions()
      return answer.enabled ? answer : null
    },
    enabled,
  })
}

export function useComputerUseApprovals() {
  return useQuery({ queryKey: settingsKeys.computerUseApprovals(), queryFn: () => api.computerUseGetApprovals() })
}

/** The apps on this machine, by name. */
export function useInstalledApps() {
  return useQuery({
    queryKey: settingsKeys.installedApps(),
    queryFn: async () => (await api.computerUseListApps()).apps.sort((a, b) => a.name.localeCompare(b.name)),
    refetchOnWindowFocus: false,
  })
}

export function useEmbeddingConfig() {
  const api = useChatApi()
  return useQuery({ queryKey: settingsKeys.embeddingConfig(), queryFn: () => api.embeddingGetConfig() })
}

/** The device and its models; followed while they download. */
export function useEmbeddingStatus() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.embeddingStatus(),
    queryFn: () => api.embeddingGetStatus(),
    refetchInterval: (query) => (query.state.data?.downloading ? 3_000 : false),
    refetchOnWindowFocus: false,
  })
}

/** One extension's settings. Read each time its form opens, and not again under the user's edits. */
export function useExtensionSettings(id: string) {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.extension(id),
    queryFn: async () => {
      const { schema, value = {}, issues = [], error } = await api.extensionSettings(id)
      if (error || !schema) throw new Error(error ?? 'No settings')
      return { schema, value, issues }
    },
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function useExtensions() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.extensions(),
    queryFn: async () => {
      const { extensions, error } = await api.extensionsList()
      if (error) throw new Error(error)
      return extensions ?? []
    },
    retry: retryUnlessMissing,
    refetchOnWindowFocus: false,
  })
}

export function useExtensionMarketplace() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.extensionMarketplace(),
    queryFn: async () => {
      const { extensions, error } = await api.extensionsMarketplace()
      if (error) throw new Error(error)
      return extensions ?? []
    },
    retry: retryUnlessMissing,
    refetchOnWindowFocus: false,
  })
}

export function useIntegrationStatus() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.integrationStatus(),
    queryFn: () => api.integrationAppStatus(),
    retry: retryUnlessMissing,
    refetchOnWindowFocus: false,
  })
}

/** Which of this machine's repositories the GitHub App reaches. */
export function useGithubCoverage(enabled = true) {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.githubCoverage(),
    queryFn: async () => (await api.integrationGithubCoverage()).projects,
    enabled,
    refetchOnWindowFocus: false,
  })
}

/** Whether `gh` is there and signed in. */
export function useGithubCli() {
  const api = useChatApi()
  return useQuery({ queryKey: settingsKeys.githubCli(), queryFn: () => api.integrationGithubCliStatus() })
}

/** This machine's Operon account. `waiting`: a sign-in is open in the browser. */
export function useSaasStatus(waiting: boolean) {
  return useQuery({
    queryKey: settingsKeys.saasStatus(),
    queryFn: async () => {
      const status = await api.saasGetStatus()
      // Signing in or out changes who this desktop client is; without this the
      // identity would stay stale until the next app launch.
      syncAnalyticsIdentity(status.connected ? (status.userId ?? null) : null)
      return status
    },
    refetchInterval: waiting ? 2_000 : false,
  })
}

/** The phones and browsers paired with this machine. */
export function useRemoteDevices() {
  return useQuery({
    queryKey: settingsKeys.remoteDevices(),
    queryFn: async () => (await api.remoteE2eeDevices()).devices.filter((device) => device.status === 'confirmed'),
  })
}

/** Every team running on this machine. */
export function useTeamsRoster() {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.teams(),
    queryFn: async () => {
      const roster = await api.peersRoster()
      if (roster.error) throw new Error(roster.error)
      return roster
    },
  })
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
  const resolvedPath = info?.available ? (info.resolvedPath ?? '') : ''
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

/** What one maintenance run printed. A run without a log file answers with an `error` instead. */
export function useMemoryMaintenanceRunLog(runId: number | null) {
  const api = useChatApi()
  return useQuery({
    queryKey: settingsKeys.memoryMaintenanceRunLog(runId),
    queryFn: () => api.memoryMaintenanceGetRunLog(runId!),
    enabled: runId !== null,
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

/** Replace a cached settings entry with what the server returned from a save. */
export function setSettingsData<T>(key: readonly unknown[], data: T) {
  queryClient.setQueryData(key, data)
}
