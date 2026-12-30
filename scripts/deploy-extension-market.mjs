import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

const catalog = JSON.parse(await readFile('dist-extension-market/apps/index.json', 'utf8'))
const r2Uploads = []
for (const entry of catalog.extensions) {
  const large = entry.size >= 24 * 1024 * 1024
  const file = path.join(large ? 'dist-app-extension-market-r2' : 'dist-extension-market/apps', entry.file)
  const bytes = await readFile(file)
  if (bytes.length !== entry.size || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
    throw new Error(`Invalid app archive: ${entry.id}`)
  }
  if (large) r2Uploads.push({ key: entry.file, file })
}
for (const { key, file } of r2Uploads) {
  execFileSync(
    'npx',
    [
      'wrangler',
      'r2',
      'object',
      'put',
      `operon-app-extensions/${key}`,
      '--file',
      file,
      '--content-type',
      'application/zip',
      '--remote',
    ],
    { stdio: 'inherit' },
  )
}
execFileSync('npx', ['wrangler', 'deploy', '--config', 'cloudflare/extension-market/wrangler.jsonc'], {
  stdio: 'inherit',
})
