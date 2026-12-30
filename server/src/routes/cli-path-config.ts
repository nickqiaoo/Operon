import { Hono } from 'hono'
import { invalidateProviderModels } from '../services/ai/provider-models-cache.js'
import { parseWslPath } from '@operon/agent-runtime/local-cli'
import { discoverWslCli, installedDistros, supportsWsl, wslCliExists } from '../services/adapter/wsl-discovery.js'
import {
  findNativeCliPaths,
  getCliPathInfo,
  isAdapterAvailable,
  probeCliVersion,
} from '../services/adapter/bundled-cli-paths.js'
import { CLI_ADAPTER_IDS, isCliAdapterId, setCliPathConfig } from '../services/cli-path-config.js'

export function cliPathConfigRoutes() {
  const router = new Hono()

  router.get('/', (c) => {
    const result: Record<string, ReturnType<typeof getCliPathInfo>> = {}
    for (const id of CLI_ADAPTER_IDS) {
      result[id] = getCliPathInfo(id)
    }
    return c.json(result)
  })

  // Listing distributions does not launch them. Only probe the chosen
  // distribution after the user explicitly requests a scan.
  router.get('/:adapterId/installations', async (c) => {
    const id = c.req.param('adapterId')
    if (!isCliAdapterId(id)) return c.json({ error: 'Invalid adapter id' }, 400)
    return c.json({
      native: findNativeCliPaths(id),
      distros: supportsWsl(id) ? await installedDistros() : [],
    })
  })

  router.post('/:adapterId/discover-wsl', async (c) => {
    const id = c.req.param('adapterId')
    const { distro } = await c.req.json<{ distro: string }>()
    if (!supportsWsl(id) || process.platform !== 'win32' || typeof distro !== 'string') {
      return c.json({ error: 'Unsupported WSL target' }, 400)
    }
    try {
      return c.json({ path: (await discoverWslCli(id, distro)) ?? null })
    } catch {
      return c.json(
        { error: 'Unable to check this WSL distribution. Make sure you can open it in Windows Terminal.' },
        400,
      )
    }
  })

  router.get('/:adapterId/version', async (c) => {
    const adapterId = c.req.param('adapterId')
    if (!isCliAdapterId(adapterId)) {
      return c.json({ error: 'Invalid adapter id' }, 400)
    }
    return c.json(await probeCliVersion(adapterId))
  })

  router.put('/:adapterId', async (c) => {
    const adapterId = c.req.param('adapterId')
    if (!isCliAdapterId(adapterId)) {
      return c.json({ success: false, error: 'Invalid adapter id' }, 400)
    }

    const body = await c.req.json<{ path?: string }>()
    if (body.path != null && typeof body.path !== 'string') return c.json({ error: 'Invalid CLI path' }, 400)
    const input = body.path?.trim() || undefined
    const path = process.platform === 'win32' ? input?.replaceAll('/', '\\') : input
    if (process.platform === 'win32' && path && /^\\\\wsl(?:\.localhost|\$)\\/i.test(path)) {
      const target = parseWslPath(path)
      if (
        !supportsWsl(adapterId) ||
        !target ||
        target.path === '/' ||
        !(await wslCliExists(target.distro, target.path))
      ) {
        return c.json({ error: 'Select an executable in an installed WSL distribution.' }, 400)
      }
    }
    setCliPathConfig(adapterId, path)
    invalidateProviderModels(adapterId)
    return c.json({
      success: true,
      available: isAdapterAvailable(adapterId),
      info: getCliPathInfo(adapterId),
    })
  })

  return router
}
