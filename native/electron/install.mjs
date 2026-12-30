import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  checkDist,
  chromium,
  chromiumRevision,
  digest,
  executable,
  framework,
  resolveRuntime,
  revision,
  runtimePath,
  version,
} from './runtime.mjs'
import { bundleBackend } from './probe-backend.mjs'

const root = resolve(import.meta.dirname, '../..')
const [arch, archive, checksum] = process.argv.slice(2)
if (!archive || !/^[a-f0-9]{64}$/.test(checksum ?? '') || digest(archive) !== checksum) {
  throw Error('Supply a local Electron dist.zip and its trusted SHA-256 checksum')
}
const dist = runtimePath(root, arch)
if (existsSync(dist)) {
  resolveRuntime(root, arch)
  const installed = JSON.parse(readFileSync(join(dist, 'operon.json'), 'utf8'))
  if (installed.archive !== checksum) throw Error(`A different build is already installed at ${dist}`)
  console.log(`Verified ${dist}`)
} else {
  if (
    arch === 'x64' &&
    process.arch === 'arm64' &&
    spawnSync('/usr/bin/arch', ['-x86_64', '/usr/bin/true']).status !== 0
  ) {
    throw Error(
      `Cannot run the Intel acceptance tests here. Keep ${archive} and verify it on Intel or a Mac with Rosetta.`,
    )
  }
  mkdirSync(dirname(dist), { recursive: true })
  const staging = mkdtempSync(dist + '-install-')
  try {
    execFileSync('ditto', ['-x', '-k', resolve(archive), staging], { stdio: 'inherit' })
    checkDist(staging, arch)
    const build = JSON.parse(readFileSync(join(staging, 'operon-build.json'), 'utf8'))
    if (
      build.revision !== revision ||
      build.chromiumRevision !== chromiumRevision ||
      build.arch !== arch ||
      build.patch !== digest(join(root, 'native/electron/chromium-focus.patch'))
    ) {
      throw Error('Unexpected Operon Electron revision, architecture or focus patch')
    }
    const backend = join(staging, 'probe-backend.mjs')
    await bundleBackend(backend)
    const env = { ...process.env, OPERON_PROBE_BACKEND: backend }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_OVERRIDE_DIST_PATH
    // Exercise the actual native runtime before making it visible to dev or packaging.
    const output = execFileSync(
      join(staging, executable),
      [join(root, 'native/electron/probe.cjs'), '--iab', '--edges'],
      {
        cwd: root,
        env,
        stdio: ['ignore', 'pipe', 'inherit'],
        timeout: 180000,
        encoding: 'utf8',
      },
    )
    process.stdout.write(output)
    const results = output
      .trim()
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line))
    const runtime = results.find((row) => row.electron)
    if (
      runtime?.electron !== version ||
      runtime.chromium !== chromium ||
      runtime.arch !== arch ||
      results.filter((row) => row.pass === true).length < 13
    ) {
      throw Error('Incomplete Electron input isolation verification')
    }
    rmSync(backend)
    writeFileSync(
      join(staging, 'operon.json'),
      JSON.stringify({
        ...build,
        archive: checksum,
        framework: digest(join(staging, framework)),
      }) + '\n',
    )
    renameSync(staging, dist)
    console.log(`Installed ${dist}`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
