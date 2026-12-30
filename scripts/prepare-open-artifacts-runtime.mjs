import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

const PLUGIN_DIR = path.resolve('server/src/builtin-plugins/open-artifacts')
const SKILL_DIR = path.join(PLUGIN_DIR, 'skills', 'open-artifacts')

function parseArgs(argv) {
  let tgzPath = process.env.OPERON_OPEN_ARTIFACTS_TGZ || ''
  let force = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--tgz') {
      tgzPath = path.resolve(argv[++i] || '')
    } else if (arg === '--force') {
      force = true
    } else {
      throw Error(`Unknown argument: ${arg}`)
    }
  }
  return { tgzPath, force }
}

/** Pure-Node `.tgz` extractor with `--strip-components=1` (avoids OS `tar` differences). */
async function extractTgzStripOne(tgzPath, destDir) {
  const tar = gunzipSync(await readFile(tgzPath))
  let offset = 0
  let paxPath = null
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((b) => b === 0)) break
    const readStr = (start, len) =>
      header
        .subarray(start, start + len)
        .toString('utf8')
        .replace(/\0.*$/, '')
    const name = readStr(0, 100)
    const size = parseInt(readStr(124, 12).trim() || '0', 8)
    const typeFlag = header[156]
    const prefix = readStr(345, 155)
    offset += 512
    const data = tar.subarray(offset, offset + size)
    offset += Math.ceil(size / 512) * 512

    if (typeFlag === 0x78 || typeFlag === 0x67) {
      for (const line of data.toString('utf8').split('\n')) {
        const match = /^\d+ path=(.*)$/.exec(line)
        if (match) paxPath = match[1]
      }
      continue
    }
    const rawPath = paxPath || (prefix ? `${prefix}/${name}` : name)
    paxPath = null
    const parts = rawPath
      .replace(/^\.?\//, '')
      .split('/')
      .filter(Boolean)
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

async function isPrepared(cliVersion) {
  const pkgPath = path.join(SKILL_DIR, 'package.json')
  const scriptPath = path.join(SKILL_DIR, 'scripts', 'open-artifacts.mjs')
  if (!existsSync(pkgPath) || !existsSync(scriptPath)) return false
  try {
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
    return pkg?.version === cliVersion
  } catch {
    return false
  }
}

async function main() {
  const { tgzPath, force } = parseArgs(process.argv.slice(2))
  const { cliVersion } = JSON.parse(await readFile(path.join(PLUGIN_DIR, 'upstream.json'), 'utf8'))
  if (typeof cliVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(cliVersion)) {
    throw Error('Invalid upstream CLI version in server/src/builtin-plugins/open-artifacts/upstream.json')
  }

  if (!force && (await isPrepared(cliVersion))) {
    console.log(`[open-artifacts] runtime @openartifactsai/cli@${cliVersion} already prepared`)
    return
  }

  const packDir = await mkdtemp(path.join(tmpdir(), 'operon-open-artifacts-pack-'))
  const stageDir = await mkdtemp(path.join(tmpdir(), 'operon-open-artifacts-stage-'))
  try {
    let archivePath = tgzPath
    if (!archivePath) {
      console.log(`[open-artifacts] fetching @openartifactsai/cli@${cliVersion}...`)
      const npm = process.env.npm_execpath
      execFileSync(
        npm ? process.execPath : 'npm',
        [...(npm ? [npm] : []), 'pack', `@openartifactsai/cli@${cliVersion}`, '--pack-destination', packDir],
        {
          stdio: 'inherit',
        },
      )
      const packed = (await readdir(packDir)).find((name) => name.endsWith('.tgz'))
      if (!packed) throw Error('npm pack did not produce a tarball for @openartifactsai/cli')
      archivePath = path.join(packDir, packed)
    }

    await extractTgzStripOne(archivePath, stageDir)
    await rm(path.join(stageDir, 'vendor', 'agent-plugins'), { recursive: true, force: true })

    await rm(SKILL_DIR, { recursive: true, force: true })
    await mkdir(path.dirname(SKILL_DIR), { recursive: true })
    await cp(stageDir, SKILL_DIR, { recursive: true })

    for (const legal of ['LICENSE', 'NOTICE']) {
      const src = path.join(SKILL_DIR, legal)
      if (existsSync(src)) await cp(src, path.join(PLUGIN_DIR, legal))
    }

    console.log(`[open-artifacts] prepared @openartifactsai/cli@${cliVersion} in ${SKILL_DIR}`)
  } finally {
    await rm(packDir, { recursive: true, force: true })
    await rm(stageDir, { recursive: true, force: true })
  }
}

await main()
