import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

export const maxFileBytes = 8 * 1024 * 1024
const etag = (data: Buffer) => createHash('sha256').update(data).digest('hex')
function contained(directory: string, file: string) {
  const rel = relative(directory, file)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('File outside workspace')
  return file
}
async function selected(root: string, path: string) {
  return contained(await realpath(root), await realpath(path))
}
function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export async function watchPath(root: string, path: string) {
  try {
    const file = await selected(root, path)
    if (!(await stat(file)).isFile()) throw Error('Expected a workspace file')
    return file
  } catch (error) {
    if (!missing(error)) throw error
    // A missing leaf is fine. Never treat a dangling symlink as a missing leaf.
    const parent = await realpath(dirname(path))
    const file = contained(await realpath(root), join(parent, basename(path)))
    if (
      await lstat(file).catch((error) => {
        if (!missing(error)) throw error
      })
    )
      throw Error('Unresolved file link')
    return file
  }
}

export async function statAppFile(root: string, path: string) {
  try {
    const file = await watchPath(root, path)
    const bytes = await load(file)
    return {
      exists: true,
      etag: etag(bytes),
      writable: await access(file, constants.W_OK).then(
        () => true,
        () => false,
      ),
    }
  } catch (error) {
    if (!missing(error)) throw error
    return { exists: false, etag: null, writable: false }
  }
}
async function load(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxFileBytes) throw Error('File unavailable or too large')
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}
export async function readAppFile(root: string, path: string, representation: 'blob' | 'text' = 'text') {
  const file = await selected(root, path)
  const bytes = await load(file)
  return {
    ...(representation === 'blob' ? { blob: bytes.toString('base64') } : { text: bytes.toString('utf8') }),
    etag: etag(bytes),
    writable: await access(file, constants.W_OK).then(
      () => true,
      () => false,
    ),
  }
}
const writes = new Map<string, Promise<unknown>>()
export async function writeAppFile(root: string, path: string, bytes: Buffer, ifMatch?: string) {
  if (bytes.length > maxFileBytes) return { outcome: 'too-large', maxBytes: maxFileBytes }
  const file = await selected(root, path)
  const next = (writes.get(file) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      await access(file, constants.W_OK)
      const mode = (await stat(file)).mode
      const temp = join(dirname(file), '.operon-' + randomUUID() + '.tmp')
      try {
        await writeFile(temp, bytes, { flag: 'wx', mode })
        const current = etag(await load(file))
        if (ifMatch && ifMatch !== current) return { outcome: 'conflict', etag: current }
        await rename(temp, file)
        return { outcome: 'saved', etag: etag(bytes) }
      } finally {
        await rm(temp, { force: true })
      }
    })
  writes.set(file, next)
  try {
    return await next
  } finally {
    if (writes.get(file) === next) writes.delete(file)
  }
}
