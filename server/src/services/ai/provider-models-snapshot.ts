import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { OPERON_DATA_DIR } from '../operon-runtime/paths.js'
import type { ProviderModelsResult } from './provider-config.js'

// Keep only the model menu. Never persist account, commands, skills or session state.
// Custom endpoints and their private model names stay in memory.
const providers = new Set(['antigravity', 'cursor', 'grok', 'codex', 'claude-code', 'qoder', 'copilot'])
const directory = join(OPERON_DATA_DIR, 'model-lists')
type ModelMenu = ProviderModelsResult['configOptions'][number]

export function readModelMenu(id: string): ModelMenu | undefined {
  if (!providers.has(id)) return
  try {
    const menu: ModelMenu = JSON.parse(readFileSync(join(directory, id + '.json'), 'utf8'))
    if (menu.category !== 'model' || !Array.isArray(menu.options) || !menu.options.length) return
    if (menu.currentValue !== undefined && typeof menu.currentValue !== 'string') return
    if (
      menu.options.every(
        (item) =>
          typeof item.value === 'string' &&
          typeof item.name === 'string' &&
          (!item.supportedEffortLevels || Array.isArray(item.supportedEffortLevels)),
      )
    )
      return menu
  } catch {
    // Missing or incomplete snapshots are cache misses.
  }
}

export function saveModelMenu(id: string, menu?: ModelMenu): void {
  if (!providers.has(id)) return
  const path = join(directory, id + '.json')
  try {
    if (!menu) return unlinkSync(path)
    mkdirSync(directory, { recursive: true })
    writeFileSync(path, JSON.stringify(menu), { mode: 0o600 })
  } catch {
    // A read-only data directory must not prevent live discovery.
  }
}
