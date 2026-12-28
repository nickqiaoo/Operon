import { randomUUID } from 'node:crypto'
import { statSync, watch } from 'node:fs'
import { basename, dirname } from 'node:path'

type Notice = { watchId: string; path: string }
type Subscription = { stop: () => Promise<void> }
type Owner = {
  send: (notice: Notice) => Promise<void>
  disconnect: () => void
  watches: Map<string, Subscription>
}

const sameFolder = (dir: string, inode: number | undefined) =>
  inode !== undefined && statSync(dir, { throwIfNoEntry: false })?.ino === inode
const fileState = (file: string) => {
  const s = statSync(file, { throwIfNoEntry: false, bigint: true })
  return s && `${s.ino}:${s.size}:${s.mtimeNs}`
}
// macOS can report a name composed differently from the path it was opened by.
const sameName = (a: string, b: string) => a.normalize() === b.normalize()

export class AppFileWatches {
  private readonly owners = new Map<string, Owner>()
  private readonly directories = new Map<string, ReturnType<AppFileWatches['openDirectory']>>()

  get directoryCount() {
    return this.directories.size
  }

  connect(send: Owner['send'], disconnect: Owner['disconnect']) {
    const id = randomUUID()
    this.owners.set(id, { send, disconnect, watches: new Map() })
    return id
  }

  /**
   * One watcher on the folder, whatever it holds. Watching the file itself would lose it on the
   * first save that writes a new file and renames it into place, as editors, git and Operon do.
   */
  private openDirectory(dir: string) {
    const listeners = new Set<(name: string | null) => void>()
    const failures = new Set<() => void>()
    const fail = () => {
      for (const notify of [...failures]) notify()
    }
    const watcher = watch(dir, (_event, name) => {
      for (const notify of listeners) notify(name)
      // An event under the folder's own name: if it was removed or replaced, nothing more will come.
      if ((name === null || sameName(name, basename(dir))) && !sameFolder(dir, inode)) fail()
    })
    const inode = statSync(dir, { throwIfNoEntry: false })?.ino
    watcher.on('error', fail)
    return { listeners, failures, close: () => watcher.close() }
  }

  async subscribe(id: string, watchId: string, file: string, path: string) {
    const owner = this.owners.get(id)
    if (!owner || owner.watches.has(watchId)) return false
    const dir = dirname(file)
    let known = fileState(file)
    const shared = this.directories.get(dir) ?? this.openDirectory(dir)
    this.directories.set(dir, shared)
    let timer: ReturnType<typeof setTimeout> | undefined
    let sending = Promise.resolve()
    let active = true
    const fail = () => owner.disconnect()
    const name = basename(file)
    const notify = (changed: string | null) => {
      if (changed !== null && !sameName(changed, name)) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        known = fileState(file)
        sending = sending
          .then(async () => {
            if (active) await owner.send({ watchId, path })
          })
          .catch(fail)
      }, 200)
    }
    shared.listeners.add(notify)
    // macOS starts reporting a few milliseconds after watch() returns, so a change made in between
    // is never announced. Look once for one.
    const missed = setTimeout(() => {
      if (fileState(file) !== known) notify(null)
    }, 500)
    shared.failures.add(fail)
    owner.watches.set(watchId, {
      stop: async () => {
        active = false
        clearTimeout(missed)
        clearTimeout(timer)
        shared.listeners.delete(notify)
        shared.failures.delete(fail)
        if (!shared.listeners.size) {
          this.directories.delete(dir)
          shared.close()
        }
        await sending
      },
    })
    console.debug('[mcp-apps] file watch opened, directories:', this.directories.size)
    return active
  }

  async unwatch(id: string, watchId: string) {
    const owner = this.owners.get(id)
    const subscription = owner?.watches.get(watchId)
    owner?.watches.delete(watchId)
    await subscription?.stop()
    console.debug('[mcp-apps] file watch released, directories:', this.directories.size)
  }

  async close(id: string) {
    const owner = this.owners.get(id)
    this.owners.delete(id)
    if (owner) await Promise.all([...owner.watches.values()].map((w) => w.stop()))
    console.debug('[mcp-apps] file stream closed, directories:', this.directories.size)
  }
}
