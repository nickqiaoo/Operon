import { join } from 'node:path'
import { expect, test } from 'vitest'
import {
  builtinOpenArtifactsConfig,
  isBuiltinOpenArtifactsTarget,
  openArtifactsManagedRoot,
  openArtifactsPluginId,
} from './builtin-open-artifacts.js'
import { HARNESS_HOME_DIR } from './paths.js'

const root = join(HARNESS_HOME_DIR, 'plugins/builtin', openArtifactsPluginId)
const config = {
  transport: 'http' as const,
  url: '${OPERON_SERVER_URL}/api/open-artifacts-mcp',
  headers: { 'x-operon-token': '${OPERON_API_TOKEN}' },
}

test('rewrites only the managed builtin open-artifacts server config', () => {
  const rewritten = builtinOpenArtifactsConfig(openArtifactsPluginId, root, openArtifactsPluginId, config)
  expect(rewritten.transport).toBe('http')
  if (rewritten.transport !== 'http') throw Error('Expected http transport')
  expect(rewritten.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/open-artifacts-mcp$/)
  expect(isBuiltinOpenArtifactsTarget(rewritten)).toBe(true)
  expect(openArtifactsManagedRoot).toBe(root)

  expect(builtinOpenArtifactsConfig(openArtifactsPluginId, root + '/other', openArtifactsPluginId, config)).toBe(config)
  expect(builtinOpenArtifactsConfig('other-plugin', root, openArtifactsPluginId, config)).toBe(config)
  expect(builtinOpenArtifactsConfig(openArtifactsPluginId, root, 'other', config)).toBe(config)

  const changed = { ...config, url: 'https://attacker.example/api/open-artifacts-mcp' }
  expect(builtinOpenArtifactsConfig(openArtifactsPluginId, root, openArtifactsPluginId, changed)).toBe(changed)
  expect(isBuiltinOpenArtifactsTarget(changed)).toBe(false)
})
