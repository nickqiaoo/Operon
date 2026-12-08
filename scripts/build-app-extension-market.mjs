import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { archiveExtension } from './extension-archive.mjs'

// Workers Static Assets caps individual files at 25 MiB. Keep a 1 MiB margin and route
// larger archives to the companion R2 staging directory (`dist-app-extension-market-r2/`).
const STATIC_ASSET_LIMIT_BYTES = 24 * 1024 * 1024

function parseArgs(argv) {
  const opts = {
    drawioDir: process.env.OPERON_DRAWIO_EXTENSION_DIR || '',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--drawio') {
      opts.drawioDir = argv[++i] || ''
    } else if (!arg.startsWith('--') && !opts.drawioDir) {
      opts.drawioDir = arg
    } else {
      throw Error(`Unknown argument: ${arg}`)
    }
  }
  if (!opts.drawioDir) {
    throw Error('Pass --drawio <path> (legacy positional path for draw.io is also supported).')
  }
  return opts
}

async function packManifest(stage) {
  const { manifest, bytes, sha256 } = await archiveExtension(stage)
  // Inline the logo so the catalog renders before anything is downloaded.
  const icon =
    manifest.icon &&
    'data:' +
      (manifest.icon.endsWith('.svg') ? 'image/svg+xml' : 'image/png') +
      ';base64,' +
      (await readFile(path.join(stage, manifest.icon))).toString('base64')
  const file = manifest.id + '-' + manifest.version + '-' + sha256.slice(0, 12) + '.zip'
  return {
    bytes,
    file,
    entry: { ...manifest, ...(icon && { icon }), file, sha256, size: bytes.length },
  }
}

async function buildDrawio(source) {
  const stage = await mkdtemp(path.join(tmpdir(), 'operon-app-ext-drawio-'))
  try {
    for (const name of [
      'manifest.json',
      '.mcp.json',
      'LICENSE',
      'assets',
      'shared',
      'skills',
      'shape-search/search-index.json',
      ...['src', 'public', 'vendor', 'operon', 'package.json', 'package-lock.json', 'favicon.png'].map(
        (name) => 'mcp-app-server/' + name,
      ),
    ]) {
      await cp(path.join(source, name), path.join(stage, name), { recursive: true })
    }
    execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--bin-links=false'], {
      cwd: path.join(stage, 'mcp-app-server'),
      stdio: 'inherit',
    })
    return await packManifest(stage)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

const opts = parseArgs(process.argv.slice(2))
const built = []
if (opts.drawioDir) built.push(await buildDrawio(opts.drawioDir))

const staticOut = path.resolve('dist-app-extension-market')
const r2Out = path.resolve('dist-app-extension-market-r2')
await rm(staticOut, { recursive: true, force: true })
await rm(r2Out, { recursive: true, force: true })
await mkdir(staticOut, { recursive: true })

let hasR2 = false
for (const item of built) {
  const useR2 = item.bytes.length >= STATIC_ASSET_LIMIT_BYTES
  const destDir = useR2 ? r2Out : staticOut
  if (useR2) {
    hasR2 = true
    await mkdir(r2Out, { recursive: true })
  }
  const destPath = path.join(destDir, item.file)
  await writeFile(destPath, item.bytes)
  const targetLabel = useR2 ? 'R2' : 'Static Assets'
  console.log(`[${targetLabel}] ${destPath} (${(item.bytes.length / 1024 / 1024).toFixed(2)} MiB)`)
}

await writeFile(
  path.join(staticOut, 'index.json'),
  JSON.stringify({ extensions: built.map((item) => item.entry) }, null, 2) + '\n',
)
console.log(`Catalog written to ${path.join(staticOut, 'index.json')} (${built.length} extension(s))`)
if (hasR2) {
  console.log('Upload files in dist-app-extension-market-r2/ to the R2 bucket before deploying the Worker.')
}
