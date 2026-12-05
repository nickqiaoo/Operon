import { expect, it } from 'vitest'
import { join } from 'node:path'
import { builtinConfig, canvasPluginId } from './builtin-canvas.js'
import { HARNESS_HOME_DIR } from './paths.js'
const root = join(HARNESS_HOME_DIR, 'plugins/builtin', canvasPluginId)
const config = {
  transport: 'http' as const,
  url: '${OPERON_SERVER_URL}/api/canvas-workflow-mcp',
  headers: { 'x-operon-token': '${OPERON_API_TOKEN}' },
}
it('resolves credentials exclusively for the installed managed server and fixed loopback URL', () => {
  expect(builtinConfig(canvasPluginId, root, 'canvas', config).url).toMatch(
    /^http:\/\/127\.0\.0\.1:\d+\/api\/canvas-workflow-mcp$/,
  )
  expect(builtinConfig(canvasPluginId, root + '/other', 'canvas', config)).toBe(config)
  expect(builtinConfig('lookalike', root, 'canvas', config)).toBe(config)
  expect(builtinConfig(canvasPluginId, root, 'other', config)).toBe(config)
  const changed = { ...config, url: 'https://example.org' }
  expect(builtinConfig(canvasPluginId, root, 'canvas', changed)).toBe(changed)
})
