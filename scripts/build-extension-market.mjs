import { cp, access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPeersExtension } from './build-peers-extension.mjs'
import { archiveExtension } from './extension-archive.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = path.join(root, 'dist-extension-market')
const work = await mkdtemp(path.join(os.tmpdir(), 'operon-extension-market-'))

try {
  // Require a complete app catalog before replacing the unified deployment output.
  const appsDir = path.join(root, 'dist-app-extension-market')
  const apps = JSON.parse(await readFile(path.join(appsDir, 'index.json'), 'utf8'))
  if (!['drawio', 'open-artifacts'].every((id) => apps.extensions?.some((entry) => entry.id === id))) {
    throw new Error('Build the app extension catalog with both draw.io and Open Artifacts before building the market')
  }
  for (const entry of apps.extensions) {
    await access(path.join(entry.size >= 24 * 1024 * 1024 ? path.join(root, 'dist-app-extension-market-r2') : appsDir, entry.file))
  }
  const extensionDir = await buildPeersExtension({ root, outdir: path.join(work, 'runtime') })
  const archive = await archiveExtension(extensionDir)
  const app = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  const { id, name, description, version, engine } = archive.manifest
  const artifactPath = `/artifacts/${id}/${version}/${id}-${version}.zip`
  const artifactFile = path.join(output, artifactPath.slice(1))

  await rm(output, { recursive: true, force: true })
  await cp(appsDir, path.join(output, 'apps'), { recursive: true })
  await mkdir(path.dirname(artifactFile), { recursive: true })
  await mkdir(path.join(output, '_market'), { recursive: true })
  await writeFile(artifactFile, archive.bytes)

  const index = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    extensions: [{
      id,
      name,
      description,
      version,
      engine,
      minOperonVersion: app.version,
      // Teams depends on no host service: it carries its own settings.
      requiresServices: [],
      publisher: { id: 'operon', name: 'Operon', verified: true },
      artifact: {
        path: artifactPath,
        sha256: archive.sha256,
        size: archive.bytes.length,
        files: archive.files,
      },
    }],
  }
  await writeFile(path.join(output, '_market', 'index.json'), `${JSON.stringify(index, null, 2)}\n`)
  console.log(`extension market: ${id}@${version} ${archive.bytes.length} bytes sha256 ${archive.sha256}`)
} finally {
  await rm(work, { recursive: true, force: true })
}
