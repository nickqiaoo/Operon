import { getRuntime } from './ai/state.js'
import type { AntigravityAuthAction, AntigravityAuthStatus } from '@operon/agent-runtime/acp'

import { invalidateProviderModels, warmAllProviders } from './ai/provider-models-cache.js'

export function antigravityAuthStatus(): Promise<AntigravityAuthStatus> {
  return getRuntime().native('antigravity').authStatus()
}

export async function antigravityAuth(action: AntigravityAuthAction, methodId?: string) {
  try {
    await getRuntime().native('antigravity').auth(action, methodId)
  } finally {
    // Switching may sign out successfully before the new sign-in fails.
    invalidateProviderModels('antigravity')
  }
  // Probe the new account now: its models and quota both come from this.
  if (action !== 'logout') void warmAllProviders(['antigravity'])
}
