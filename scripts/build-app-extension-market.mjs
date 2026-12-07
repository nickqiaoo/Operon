import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { archiveExtension } from './extension-archive.mjs'

// The draw.io fork is maintained separately. Stage only redistributable runtime
// inputs; npm's development dependencies and the legacy plugin manifest stay out.
const source = process.argv[2] || process.env.OPERON_DRAWIO_EXTENSION_DIR
if (!source) throw Error('Pass the path to operon-drawio/operon-extension')
const stage = await mkdtemp(path.join(tmpdir(), 'operon-app-extension-'))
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
  const { manifest, bytes, sha256 } = await archiveExtension(stage)
  // Inline the logo so the catalog renders before anything is downloaded.
  const icon =
    manifest.icon &&
    'data:' +
      (manifest.icon.endsWith('.svg') ? 'image/svg+xml' : 'image/png') +
      ';base64,' +
      (await readFile(path.join(stage, manifest.icon))).toString('base64')
  const out = path.resolve('dist-app-extension-market')
  await mkdir(out, { recursive: true })
  const file = manifest.id + '-' + manifest.version + '-' + sha256.slice(0, 12) + '.zip'
  await writeFile(path.join(out, file), bytes)
  await writeFile(
    path.join(out, 'index.json'),
    JSON.stringify({ extensions: [{ ...manifest, ...(icon && { icon }), file, sha256, size: bytes.length }] }, null, 2) + '\n',
  )
  console.log(path.join(out, file), bytes.length, 'bytes')
} finally {
  await rm(stage, { recursive: true, force: true })
}
