import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { archiveExtension } from './extension-archive.mjs'

// Workers Static Assets caps individual files at 25 MiB. Keep a 1 MiB margin and route
// larger archives to the companion R2 staging directory (`dist-app-extension-market-r2/`).
const STATIC_ASSET_LIMIT_BYTES = 24 * 1024 * 1024

function parseArgs(argv) {
  const opts = {
    drawioDir: process.env.OPERON_DRAWIO_EXTENSION_DIR || '',
    openArtifacts: false,
    openArtifactsDir: path.resolve('extensions/open-artifacts'),
    openArtifactsTgz: process.env.OPERON_OPEN_ARTIFACTS_TGZ || '',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--drawio') {
      opts.drawioDir = argv[++i] || ''
    } else if (arg === '--open-artifacts') {
      opts.openArtifacts = true
    } else if (arg === '--open-artifacts-dir') {
      opts.openArtifacts = true
      opts.openArtifactsDir = path.resolve(argv[++i] || '')
    } else if (arg === '--open-artifacts-tgz') {
      opts.openArtifacts = true
      opts.openArtifactsTgz = path.resolve(argv[++i] || '')
    } else if (!arg.startsWith('--') && !opts.drawioDir) {
      opts.drawioDir = arg
    } else {
      throw Error(`Unknown argument: ${arg}`)
    }
  }
  if (!opts.drawioDir && !opts.openArtifacts) {
    throw Error(
      'Pass --drawio <path>, --open-artifacts, or both (legacy positional path for draw.io is also supported).',
    )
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

/** Pure-Node `.tgz` extractor with `--strip-components=1` (avoids OS `tar` differences). */
async function extractTgzStripOne(tgzPath, destDir) {
  const tar = gunzipSync(await readFile(tgzPath))
  let offset = 0
  let paxPath = null
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((b) => b === 0)) break
    const readStr = (start, len) => header.subarray(start, start + len).toString('utf8').replace(/\0.*$/, '')
    const name = readStr(0, 100)
    const size = parseInt(readStr(124, 12).trim() || '0', 8)
    const typeFlag = header[156]
    const prefix = readStr(345, 155)
    offset += 512
    const data = tar.subarray(offset, offset + size)
    offset += Math.ceil(size / 512) * 512

    if (typeFlag === 0x78 || typeFlag === 0x67) {
      // PAX extended header: extract `path=...` if present for long paths.
      for (const line of data.toString('utf8').split('\n')) {
        const match = /^\d+ path=(.*)$/.exec(line)
        if (match) paxPath = match[1]
      }
      continue
    }
    const rawPath = paxPath || (prefix ? `${prefix}/${name}` : name)
    paxPath = null
    const parts = rawPath.replace(/^\.?\//, '').split('/').filter(Boolean)
    if (parts.length <= 1) continue
    const rel = parts.slice(1).join('/')
    const outPath = path.resolve(destDir, rel)
    if (!outPath.startsWith(path.resolve(destDir) + path.sep)) continue
    if (typeFlag === 0x35) {
      await mkdir(outPath, { recursive: true })
    } else if (typeFlag === 0 || typeFlag === 0x30) {
      await mkdir(path.dirname(outPath), { recursive: true })
      await writeFile(outPath, data)
    }
  }
}

async function buildOpenArtifacts(wrapperDir, tgzPath) {
  const stage = await mkdtemp(path.join(tmpdir(), 'operon-app-ext-open-artifacts-'))
  const packDir = await mkdtemp(path.join(tmpdir(), 'operon-open-artifacts-pack-'))
  try {
    const { cliVersion } = JSON.parse(await readFile(path.join(wrapperDir, 'upstream.json'), 'utf8'))
    if (typeof cliVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(cliVersion)) throw Error('Invalid upstream CLI version')
    for (const name of ['manifest.json', '.mcp.json', 'mcp-proxy.mjs', 'assets']) {
      await cp(path.join(wrapperDir, name), path.join(stage, name), { recursive: true })
    }

    let archivePath = tgzPath
    if (!archivePath) {
      execFileSync('npm', ['pack', `@openartifactsai/cli@${cliVersion}`, '--pack-destination', packDir], {
        stdio: 'inherit',
      })
      const packed = (await readdir(packDir)).find((name) => name.endsWith('.tgz'))
      if (!packed) throw Error('npm pack did not produce a tarball for @openartifactsai/cli')
      archivePath = path.join(packDir, packed)
    }

    const skillDir = path.join(stage, 'skills', 'open-artifacts')
    await mkdir(skillDir, { recursive: true })
    await extractTgzStripOne(archivePath, skillDir)

    // Drop bundled plugin templates for other agent apps; keep licenses at package root.
    await rm(path.join(skillDir, 'vendor', 'agent-plugins'), { recursive: true, force: true })
    for (const legal of ['LICENSE', 'NOTICE']) {
      await cp(path.join(skillDir, legal), path.join(stage, legal))
    }

    return await packManifest(stage)
  } finally {
    await rm(stage, { recursive: true, force: true })
    await rm(packDir, { recursive: true, force: true })
  }
}

const opts = parseArgs(process.argv.slice(2))
const built = []
if (opts.drawioDir) built.push(await buildDrawio(opts.drawioDir))
if (opts.openArtifacts) built.push(await buildOpenArtifacts(opts.openArtifactsDir, opts.openArtifactsTgz))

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
