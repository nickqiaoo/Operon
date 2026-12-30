import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { MacFamily } from '@shared/mac-family'

const run = promisify(execFile)

/**
 * The pictures of Macs macOS itself draws in Finder. They are Apple's, so they
 * are read from the OS they ship with, never bundled with the app.
 */
const CORE_TYPES = '/System/Library/CoreServices/CoreTypes.bundle/Contents'

/** Per family, newest look first: which of them exist depends on the macOS version. */
const ICON_FILES: Record<MacFamily, string[]> = {
  macmini: ['com.apple.macmini-2024', 'com.apple.macmini-2020', 'com.apple.macmini-unibody'],
  'macbook-air': ['com.apple.macbookair-13-2022-silver', 'com.apple.macbookair-2018-silver'],
  'macbook-pro': ['com.apple.macbookpro-14-2021-space-gray', 'com.apple.macbookpro-16-space-gray'],
  'macbook-neo': ['com.apple.macbookneo-silver', 'com.apple.macbookair-13-2022-silver'],
  macbook: ['com.apple.macbookair-13-2022-silver', 'com.apple.macbook-retina-silver'],
  imac: ['com.apple.imac-2021-silver', 'com.apple.imac-unibody-27-no-optical'],
  macstudio: ['com.apple.macstudio'],
  macpro: ['com.apple.macpro-2019', 'com.apple.macpro-cylinder'],
}

/** Longest side in pixels: drawn at 36 CSS px, so 3x screens stay sharp. */
const ICON_SIZE = '128'

const icons = new Map<MacFamily, Promise<string | null>>()

/** A PNG data URL, or null where this OS has none (not a Mac, or too old). */
export function macIcon(family: MacFamily): Promise<string | null> {
  let icon = icons.get(family)
  if (!icon) {
    icon = readMacIcon(family).catch((error: unknown) => {
      console.warn('[mac-icons] no icon for', family, error)
      return null
    })
    icons.set(family, icon)
  }
  return icon
}

async function readMacIcon(family: MacFamily): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const file = await findIcon(ICON_FILES[family].map((name) => `${name}.icns`))
  if (!file) return null
  const dir = await mkdtemp(join(tmpdir(), 'operon-mac-icon-'))
  try {
    const out = join(dir, 'icon.png')
    await run('/usr/bin/sips', ['-s', 'format', 'png', '-Z', ICON_SIZE, file, '--out', out])
    return `data:image/png;base64,${(await readFile(out)).toString('base64')}`
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Newer models' icons come in bundles added beside the main one. */
async function findIcon(names: string[]): Promise<string | null> {
  const library = join(CORE_TYPES, 'Library')
  const bundles = await readdir(library).catch(() => [])
  const dirs = [join(CORE_TYPES, 'Resources'), ...bundles.map((bundle) => join(library, bundle, 'Contents/Resources'))]
  const found = new Map<string, string>()
  await Promise.all(
    dirs.map(async (dir) => {
      for (const name of await readdir(dir).catch(() => [])) found.set(name, join(dir, name))
    }),
  )
  for (const name of names) {
    const path = found.get(name)
    if (path) return path
  }
  return null
}
