import { fileStore, localRuntime, peers, peersOptionsFromSettings } from 'operon-agents-peers'
import { withStandingAgentInstructions } from '../../services/ai/agent-prompts.js'

/**
 * The Teams extension — operon's build of `operon-agents-peers`, published as a file extension.
 *
 * It IS the framework's `peers()` definition plus Operon's standing instructions, bundled in as
 * text, so it loads on any operon-agents host. Its teammate types and budget are its own settings: the manifest declares
 * `PEERS_SETTINGS_SCHEMA` (written in, with Operon's default types, by
 * `scripts/build-peers-extension.mjs`), the framework stores and validates the value, and the host
 * edits it with its generic settings form. A change reloads the extension, which re-runs this
 * function. What a teammate is born as — its prompt, title and model (the lead's unless its type
 * names one) — is `peers()`'s own default; the host adds its workspace setup and the teammate's
 * chat row itself, for every session (`resolveBindings` / `sessions.onOpened`).
 *
 * Roster cards and the mailbox ledger live in `host.dataDir` — the extension's data folder,
 * outside the bundle — so an update of this file keeps the teams.
 */
export default peers((host) => {
  if (host.dataDir === undefined) throw new Error('Teams needs an extension data dir (extensionDir on the harness)')
  const { teammates, ...options } = peersOptionsFromSettings(host.settings)
  return {
    runtime: localRuntime(),
    store: fileStore(host.dataDir),
    limits: { maxOutboundPerTurn: 20, mailboxCapacity: 200 },
    team: { type: 'lead', description: 'Coordinates the team from the user’s conversation' },
    ...options,
    // A teammate's prompt is its own, which replaces the harness default that holds these.
    ...(teammates && {
      teammates: Object.fromEntries(
        Object.entries(teammates).map(([type, session]) => [
          type,
          typeof session === 'function'
            ? session
            : { ...session, config: { ...session.config, appendSystemPrompt: withStandingAgentInstructions() } },
        ]),
      ),
    }),
  }
})
