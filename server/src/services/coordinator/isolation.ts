import type { TriggerConfig } from '@shared/triggers'
import type { CoordinatorOwner } from '@shared/coordinators'
import { CoordinatorError, type CoordinatorStore } from '../../storage/coordinators.js'

/**
 * Providers verified to honour an isolated run: an empty MCP map, no
 * interaction, and no inherited environment, role context or provider session.
 * Webhook notifications and the threads a trigger runs directly use only these.
 */
const ISOLATED_RUNTIMES: readonly string[] = ['claude', 'codex', 'qoder']

/** The fake runtime counts only where it is explicitly turned on for tests. */
export function supportsIsolatedRun(providerId: string | null | undefined): providerId is string {
  if (!providerId) return false
  if (providerId === 'fake') return process.env.OPERON_ENABLE_FAKE_RUNTIME === '1'
  return ISOLATED_RUNTIMES.includes(providerId)
}

export function assertIsolatedRun(providerId: string | null | undefined): string {
  if (!supportsIsolatedRun(providerId)) throw new CoordinatorError('trigger_runtime_unavailable', 422)
  return providerId
}

/** The provider a trigger rule would run on, resolved the same way its turn is. */
export function triggerProvider(store: CoordinatorStore, parent: number, owner: CoordinatorOwner, cfg: TriggerConfig) {
  if (owner.kind === 'bot') return store.bot(owner.botId).provider
  return cfg.mode === 'run' ? cfg.providerId : store.storage.getChatMeta(parent)?.providerId
}
