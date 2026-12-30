import path from 'node:path'
import { expect, it } from 'vitest'
import { backendSocketDir, backendSocketListing, backendSocketPath } from './wire.ts'

it('probes only Operon browser pipes on Windows', () => {
  const listing = backendSocketListing(backendSocketDir('win32'))
  expect(listing.root).toBe('\\\\.\\pipe\\')
  expect(listing.paths(['chrome', 'operon-cua-1', 'operon-browser-use-abc', 'operon-browser-use-other'])).toEqual([
    backendSocketPath('abc', 'win32'),
    backendSocketPath('other', 'win32'),
  ])
})

it('retains private filesystem sockets on Unix', () => {
  const listing = backendSocketListing('/tmp/operon-test')
  expect(listing.paths(['foo.sock'])).toEqual([path.join('/tmp/operon-test', 'foo.sock')])
})

it('uses per-user browser data and native host locations', async () => {
  const { chromeProfileDir, hostRegistryKey } = await import('./chrome-platform.ts')
  expect(chromeProfileDir('chrome', '/home/test', 'linux')).toBe('/home/test/.config/google-chrome')
  expect(chromeProfileDir('edge', '/home/test', 'linux')).toBe('/home/test/.config/microsoft-edge')
  expect(chromeProfileDir('chrome', 'D:\\My User', 'win32')).toBe(
    'D:\\My User\\AppData\\Local\\Google\\Chrome\\User Data',
  )
  expect(hostRegistryKey('chrome', 'test.host')).toBe('HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\test.host')
  expect(hostRegistryKey('edge', 'test.host')).toBe('HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\test.host')
  expect(() => hostRegistryKey('unknown', 'test.host')).toThrow()
})

it.runIf(process.platform === 'linux')(
  'installs, checks and removes a Linux manifest under an isolated profile',
  async () => {
    const { mkdtemp, mkdir, readFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { installChromeNativeHost, chromeNativeHostStatus, uninstallChromeNativeHost } =
      await import('./chrome-native-host-install.ts')
    const homeDir = await mkdtemp(path.join(tmpdir(), 'operon browser '))
    try {
      await mkdir(path.join(homeDir, '.config/google-chrome'), { recursive: true })
      const options = { homeDir, execPath: '/bin/echo', execArgs: [] }
      const result = await installChromeNativeHost(options)
      expect(result.manifestPaths).toHaveLength(1)
      const manifest = JSON.parse(await readFile(result.manifestPaths[0], 'utf8'))
      expect(manifest.path).toBe(result.wrapperPath)
      expect((await chromeNativeHostStatus(options)).installed).toBe(true)
      await uninstallChromeNativeHost(options)
      expect((await chromeNativeHostStatus(options)).installed).toBe(false)
    } finally {
      await rm(homeDir, { recursive: true, force: true })
    }
  },
)
