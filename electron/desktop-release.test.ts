import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { onRequest } from '../web/functions/download'

const yaml: { load: (source: string) => unknown } = createRequire(import.meta.url)('js-yaml')

it.each(['electron-builder.yml', 'electron-builder-intel.yml'])('keeps one source allowlist in %s', (file) => {
  const config = yaml.load(readFileSync(file, 'utf8'))
  // A separate mac.files section containing only exclusions implicitly adds
  // **/*, which also puts the repository's source and tests into app.asar.
  expect(config).not.toHaveProperty('mac.files')
  expect(config).toHaveProperty('files', expect.arrayContaining(['dist/**/*', 'dist-electron/**/*', '!**/*.ts']))
})

it('fans out desktop and node packages after the version check and publishes only after all finish', () => {
  const workflow = (name: string) => yaml.load(readFileSync(`.github/workflows/${name}.yml`, 'utf8'))
  const release = workflow('release-mac')
  const desktop = workflow('build-desktop')
  expect(release).toMatchObject({
    jobs: {
      build: { needs: 'version', strategy: { matrix: { include: [{ arch: 'arm64' }, { arch: 'x64' }] } } },
      desktop: { needs: 'version', uses: './.github/workflows/build-desktop.yml' },
      'node-package': { needs: 'version' },
      publish: { needs: expect.arrayContaining(['build', 'desktop', 'node-package']) },
    },
  })
  expect(desktop).toMatchObject({
    jobs: {
      desktop: {
        strategy: { matrix: { include: [{ platform: 'windows' }, { platform: 'linux' }] } },
      },
    },
  })
  expect(release).not.toHaveProperty('jobs.build.strategy.max-parallel', 1)
  expect(desktop).not.toHaveProperty('jobs.desktop.strategy.max-parallel', 1)
})

const mac = ['Operon-1.2.3-arm64.dmg', 'Operon-1.2.3.dmg']
const all = [...mac, 'Operon-1.2.3-windows-x64.exe', 'Operon-1.2.3-linux-x64.AppImage', 'Operon-1.2.3-linux-x64.deb']
const releases = 'https://github.com/Nickqiaoo/Operon/releases'
const config = (assets: string[]) =>
  execFileSync(
    process.execPath,
    ['scripts/desktop-download-config.mjs', '1.2.3', ...assets.map((asset) => 'release/' + asset)],
    { encoding: 'utf8' },
  )

async function redirect(kv: string, ua: string, query = '') {
  const request = new Request('https://operon.chatcode.top/download' + query, { headers: { 'user-agent': ua } })
  const response = await onRequest({ request, env: { DOWNLOAD_CONFIG_KV: { get: async () => kv } } })
  expect(response.status).toBe(302)
  return response.headers.get('location')
}

describe('desktop release downloads', () => {
  it('uses the matching published installer for each desktop', async () => {
    const kv = config(all)
    for (const [index, ua] of [
      'Macintosh ARM64',
      'Intel Mac OS X',
      'Windows NT 10.0 Win64',
      'X11 Linux x86_64',
    ].entries()) {
      expect(await redirect(kv, ua)).toBe(releases + '/download/v1.2.3/' + all[index])
    }
    expect(await redirect(kv, 'Android Linux arm64', '?platform=windows&arch=x64')).toBe(
      releases + '/download/v1.2.3/' + all[2],
    )
  })

  it('never offers a Mac installer to a Windows or Linux user when a build is missing', async () => {
    const kv = config([...mac, 'Operon-1.2.2-windows-x64.exe'])
    for (const ua of ['Windows NT 10.0', 'X11 Linux x86_64']) expect(await redirect(kv, ua)).toBe(releases)
  })

  it('sends phones and unsupported Linux architectures to the release list', async () => {
    const kv = config(all)
    for (const ua of ['Android Linux aarch64', 'iPhone like Mac OS X', 'X11 Linux aarch64']) {
      expect(await redirect(kv, ua)).toBe(releases)
    }
  })
})
