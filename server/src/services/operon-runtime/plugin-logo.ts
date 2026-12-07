import { readFile } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { record } from '../../../../shared/mcp-apps.js'

const types: Record<string, string> = { '.png': 'image/png', '.svg': 'image/svg+xml' }
const manifests = ['agents.plugin.json', '.codex-plugin/plugin.json', '.claude-plugin/plugin.json']
const cache = new Map<string, Promise<string | undefined>>()

async function read(root: string) {
  for (const name of manifests) {
    const manifest = record(await readFile(join(root, name), 'utf8').then(JSON.parse, () => undefined))
    const logo = record(manifest?.interface)?.logo
    if (typeof logo !== 'string') continue
    const file = resolve(root, logo)
    const type = types[extname(file).toLowerCase()]
    // A manifest only names files inside its own package.
    if (!type || !file.startsWith(resolve(root) + sep)) return undefined
    const bytes = await readFile(file).catch(() => undefined)
    return bytes && bytes.length <= 256 * 1024 ? 'data:' + type + ';base64,' + bytes.toString('base64') : undefined
  }
}

/** The plugin's `interface.logo` as a data URL, so a list can show it without serving files. */
export function pluginLogo(root: string | undefined) {
  if (!root) return Promise.resolve(undefined)
  let value = cache.get(root)
  if (!value) cache.set(root, (value = read(root)))
  return value
}
