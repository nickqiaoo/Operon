/**
 * Fetch the pinned `cua-driver` for each desktop target. Windows also
 * needs the UI Automation helper. Only macOS needs the thinning step below.
 *
 * cua-driver is the Computer Use engine (trycua/cua, MIT). Unlike the Swift
 * engine it was never built from this repo — upstream publishes signed release
 * binaries — so this downloads one rather than compiling ~13 Rust crates on
 * every machine.
 *
 * **macOS takes the universal archive** and runs `lipo -thin` on it, so that one
 * download serves both builds and the restore of the host's own driver after a
 * cross build. Shipping it whole would add the other arch's 25 MB to the dmg the
 * user downloads and to the zip the notarize step uploads to Apple. Each slice of a universal binary carries its own signature, so the thinned
 * file is still validly signed (electron-builder re-signs it as ours anyway).
 *
 * Arch-specific, so it must run once per arch, like `build:native-addons`.
 * `build-all-mac.sh` runs each arch in its own build directory.
 *
 * Idempotent via the stamp file next to the binary: the arch is read with
 * `lipo`, never by executing the binary, because a cross-compiled build has a
 * driver it cannot run. The verified universal archive is cached outside
 * `dist-operon-runtime` so both builds and the host restore can share it.
 *
 *   node scripts/fetch-cua-driver.mjs [--force]      # TARGET_ARCH=arm64|x64
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Pinned deliberately: an engine that drives the desktop is not something to
 *  float on "latest". Update the version, asset ID and checksum together. */
const VERSION = '0.91.1'
const platform = process.platform
const requestedArch = process.env.TARGET_ARCH ?? process.env.npm_config_arch ?? process.arch
const arch = { arm64: 'arm64', aarch64: 'arm64', x64: 'x86_64', x86_64: 'x86_64' }[requestedArch]
const slice = platform === 'darwin' ? 'darwin-universal' : (platform === 'win32' ? 'windows' : platform) + '-' + arch
const ARCHIVE_SHA256 = {
  'darwin-universal': '109f41a71009dc1071df6c9cec12894c259e73f884812d6a982ca8331b21f48f',
  'linux-x86_64': '838f5c025b8bcc70580e29a117a365301b8a1a4b3b0612014300b1eaa196454d',
  'linux-arm64': '005b2f5f964bf91e50eb2dfe4c0f03f099cb0b629632f0d50fd9c605e17b9c74',
  'windows-x86_64': '8bdae4197e82eacb8b45fee0576351c27fbb2b3f44c384c959d7fb4fbb51d454',
  'windows-arm64': '7277b16858a7bdf6900aada6d63d65f9aa4a244802e11c55994d07ccab2fefda',
}[slice]
if (!arch || !ARCHIVE_SHA256) throw new Error(`cua-driver: unsupported ${platform}-${requestedArch}`)
const windows = platform === 'win32'
const ASSET = `cua-driver-rs-${VERSION}-${slice}-binary.${windows ? 'zip' : 'tar.gz'}`
const URL = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${VERSION}/${ASSET}`
const ASSET_API_URL = platform === 'darwin' ? 'https://api.github.com/repos/trycua/cua/releases/assets/980288446' : URL
const binaries = windows ? ['cua-driver.exe', 'cua-driver-uia.exe'] : ['cua-driver']

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cacheDir = path.join(root, '.build', 'cua-driver')
const cachedArchive = path.join(cacheDir, ASSET)
const outdir = path.join(root, 'dist-operon-runtime')
const target = path.join(outdir, binaries[0])
const stampPath = path.join(outdir, '.cua-driver.json')
const force = process.argv.includes('--force')

/** Architectures present in a Mach-O file, without running it. */
function archsOf(file) {
  try {
    return execFileSync('lipo', ['-archs', file], { encoding: 'utf8' }).trim().split(/\s+/)
  } catch {
    return []
  }
}

function readStamp() {
  try {
    return JSON.parse(readFileSync(stampPath, 'utf8'))
  } catch {
    return undefined
  }
}

const stamp = readStamp()
if (
  !force &&
  stamp?.platform === platform &&
  binaries.every(
    (bin) => existsSync(path.join(outdir, bin)) && stamp.hashes?.[bin] === sha256(readFileSync(path.join(outdir, bin))),
  ) &&
  stamp?.version === VERSION &&
  stamp?.arch === arch &&
  (platform !== 'darwin' || archsOf(target).join() === arch)
) {
  console.log(`cua-driver ${VERSION} (${arch}) already present`)
  process.exit(0)
}

/** Alternate official GitHub endpoints when one fails through the proxy. */
async function downloadArchive() {
  const attempts = 5
  for (let i = 1; ; i++) {
    const url = i % 2 === 1 ? URL : ASSET_API_URL
    try {
      const res = await fetch(url, { headers: { Accept: 'application/octet-stream' } })
      if (!res.ok || res.headers.get('content-type')?.includes('json')) {
        await res.body?.cancel()
        throw new Error(`${url} returned ${res.status} ${res.headers.get('content-type') ?? ''}`.trimEnd())
      }
      return Buffer.from(await res.arrayBuffer())
    } catch (err) {
      if (i >= attempts) throw err
      const delay = 1000 * 2 ** (i - 1)
      console.warn(`cua-driver: ${err.cause?.code ?? err.message}, retrying in ${delay / 1000}s (${i}/${attempts - 1})`)
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

function sha256(archive) {
  return createHash('sha256').update(archive).digest('hex')
}

function readCachedArchive() {
  try {
    return readFileSync(cachedArchive)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    return undefined
  }
}

mkdirSync(cacheDir, { recursive: true })
const staging = mkdtempSync(path.join(cacheDir, '.staging-'))
try {
  let archive = force ? undefined : readCachedArchive()
  const cacheHit = archive !== undefined && sha256(archive) === ARCHIVE_SHA256
  if (cacheHit) {
    console.log(`cua-driver: using cached ${VERSION} archive`)
  } else {
    console.log(`cua-driver: downloading ${VERSION}…`)
    archive = await downloadArchive()
    const actual = sha256(archive)
    if (actual !== ARCHIVE_SHA256) {
      throw new Error(`cua-driver: checksum mismatch\n  expected ${ARCHIVE_SHA256}\n  actual   ${actual}`)
    }
  }
  // Windows ships a second executable for UI Automation. The system tar
  // (bsdtar on Windows) can read both the ZIP and tar.gz formats.
  if (!cacheHit) {
    const temp = path.join(staging, ASSET)
    writeFileSync(temp, archive)
    renameSync(temp, cachedArchive)
  }
  const tar = windows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  execFileSync(tar, ['-xf', cachedArchive, '-C', staging, ...binaries])
  mkdirSync(outdir, { recursive: true })
  for (const bin of binaries) {
    const extracted = path.join(staging, bin)
    const destination = path.join(outdir, bin)
    rmSync(destination, { force: true })
    if (platform === 'darwin') {
      const present = archsOf(extracted)
      if (!present.includes(arch)) throw new Error(`cua-driver: ${ASSET} has no ${arch} slice`)
      if (present.length > 1) execFileSync('lipo', ['-thin', arch, extracted, '-output', destination])
      else renameSync(extracted, destination)
    } else {
      renameSync(extracted, destination)
    }
    if (!windows) chmodSync(destination, 0o755)
  }
} finally {
  rmSync(staging, { recursive: true, force: true })
}

if (platform === 'darwin' && archsOf(target).join() !== arch) {
  throw new Error(`cua-driver: thinning produced ${archsOf(target).join(', ') || 'nothing'}, expected ${arch}`)
}
// Only runnable when it was built for this machine; a cross-arch build has to
// trust the checksum and the slice check above.
if (requestedArch === process.arch) {
  const reported = execFileSync(target, ['--version'], { encoding: 'utf8' }).trim().split(/\s+/).pop()
  if (reported !== VERSION) {
    throw new Error(`cua-driver: installed binary reports ${reported ?? 'nothing'}, expected ${VERSION}`)
  }
}

const hashes = Object.fromEntries(binaries.map((bin) => [bin, sha256(readFileSync(path.join(outdir, bin)))]))
writeFileSync(stampPath, `${JSON.stringify({ version: VERSION, platform, arch, hashes }, null, 2)}\n`)
const mb = (readFileSync(target).byteLength / 1024 / 1024).toFixed(1)
console.log(`cua-driver ${VERSION} (${arch}, ${mb} MB) → ${path.relative(root, target)}`)
