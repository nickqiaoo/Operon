// Operon's Codex switches (shared/codex-toggles.ts), stored in the KV store.

import { DEFAULT_CODEX_TOGGLES, type CodexToggles } from '../../../shared/codex-toggles.js'
import type { StorageAdapter } from '../storage/interface.js'

const KV_KEY = 'codex:toggles'

let storage: StorageAdapter | null = null

export function initCodexTogglesService(adapter: StorageAdapter): void {
  storage = adapter
}

export function getCodexToggles(): CodexToggles {
  const saved = storage?.get<Partial<CodexToggles>>(KV_KEY) ?? {}
  return {
    promptSuggestions:
      typeof saved.promptSuggestions === 'boolean' ? saved.promptSuggestions : DEFAULT_CODEX_TOGGLES.promptSuggestions,
  }
}

export function setCodexToggles(patch: Partial<CodexToggles>): CodexToggles {
  const next = { ...getCodexToggles() }
  if (typeof patch.promptSuggestions === 'boolean') next.promptSuggestions = patch.promptSuggestions
  storage?.set(KV_KEY, next)
  return next
}
