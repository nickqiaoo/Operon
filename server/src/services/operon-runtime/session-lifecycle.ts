import {
  SessionAlreadyLoadedError,
  SessionAlreadyLoadingError,
  type Harness,
  type HarnessSession,
  type SessionConfig,
} from 'operon-agents'
import type { SessionBindings } from 'operon-agents/advanced'
import { observeSession } from './passive-observer.js'

/**
 * What the host configures a chat's session with, stored with it. MCP servers are not part of it:
 * the harness's `sessionCapabilities` adds the workspace's, the plugins' and the conversation's own
 * on every open, so no port or secret is frozen into a stored setup.
 *
 * `permission.mode` is deliberately left out: a create sets it right after with
 * `setPermissionMode`, and on a restore an explicit mode would beat the one the session last ran in.
 */
export function hostSessionConfig(appendSystemPrompt?: string, disabledTools?: readonly string[]): SessionConfig {
  return {
    // Start without implicit tool exemptions. The mode picker sets permissions per session.
    permission: { rules: [] },
    // An empty one is a choice too: it keeps the harness default out.
    ...(appendSystemPrompt !== undefined ? { appendSystemPrompt } : {}),
    ...(disabledTools?.length ? { disabledTools: [...disabledTools] } : {}),
  }
}

// All provider instances share restoration for the same harness/id.
const restoring = new WeakMap<Harness, Map<string, Promise<HarnessSession>>>()

/** What a restore is opened with: the live objects, and a configuration to replace the stored one with, if any. */
export interface RestoreSetup {
  readonly replaceConfig?: SessionConfig
  readonly bindings?: SessionBindings
}

/**
 * Restore `id` with the host's current setup for it, or return the instance already loaded.
 *
 * The harness joins concurrent BARE restores itself, but one given options refuses a session that
 * is loaded or still loading (`SessionAlreadyLoaded/LoadingError`) rather than apply them to it. A
 * peer delivery can be restoring the same session through `host.resumeSession(id)` at that moment;
 * joining that load is right, since the harness's `resolveBindings` gives it the same live objects.
 */
export function resumeRuntimeSession(
  harness: Harness,
  id: string,
  prepareSetup: () => Promise<RestoreSetup>,
): Promise<HarnessSession> {
  const sessions = restoring.get(harness) ?? new Map<string, Promise<HarnessSession>>()
  restoring.set(harness, sessions)
  const pending = sessions.get(id)
  if (pending) return pending

  const task = Promise.resolve().then(async () => {
    const loaded = harness.sessions.get(id)
    if (loaded) return loaded
    const setup = await prepareSetup()
    let session: HarnessSession
    try {
      session = await harness.sessions.resume(id, setup)
    } catch (error) {
      if (!(error instanceof SessionAlreadyLoadedError || error instanceof SessionAlreadyLoadingError)) throw error
      return harness.sessions.resume(id)
    }
    try {
      observeSession(session, { notifyOnTurnEnd: true })
      return session
    } catch (error) {
      await session.close()
      throw error
    }
  })
  sessions.set(id, task)
  return task.finally(() => {
    if (sessions.get(id) === task) sessions.delete(id)
  })
}
