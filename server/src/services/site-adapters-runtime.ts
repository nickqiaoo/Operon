import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

// Both desktop and headless builds ship the same files copied from the pinned npm package.
export function siteAdapterFiles(
  resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
) {
  const runtime = resourcesPath && path.join(resourcesPath, 'operon-runtime')
  if (runtime && existsSync(runtime)) {
    return {
      entry: path.join(runtime, 'site-adapters.mjs'),
      skill: path.join(runtime, 'skills', 'site-adapters', 'SKILL.md'),
    }
  }

  const req = createRequire(import.meta.url)
  return {
    entry: req.resolve('operon-site-adapters'),
    skill: req.resolve('operon-site-adapters/SKILL.md'),
  }
}
