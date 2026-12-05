import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { watch } from 'chokidar'

type Notice = { watchId: string; path: string }
type Subscription = { stop: () => Promise<void> }
type Owner = {
  send: (notice: Notice) => Promise<void>
  disconnect: () => void
  watches: Map<string, Subscription>
}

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

  private openDirectory(dir: string) {
    const listeners = new Set<(file: string) => void>()
    const failures = new Set<() => void>()
    const watcher = watch(dir, { depth: 0, ignoreInitial: true, followSymlinks: false, atomic: false })
    let settle!: () => void
    const ready = new Promise<void>((resolve, reject) => {
      settle = resolve
      watcher.once('ready', resolve)
      watcher.on('error', (error) => {
        reject(error)
        for (const fail of [...failures]) fail()
      })
    })
    watcher.on('all', (event, file) => {
      if (event === 'unlinkDir' && file === dir) {
        for (const fail of [...failures]) fail()
      } else if (event === 'change' || event === 'add' || event === 'unlink') {
        for (const notify of listeners) notify(file)
      }
    })
    return {
      listeners,
      failures,
      ready,
      close: () => {
        settle()
        return watcher.close()
      },
    }
  }

  async subscribe(id: string, watchId: string, file: string, path: string) {
    const owner = this.owners.get(id)
    if (!owner || owner.watches.has(watchId)) return false
    const dir = dirname(file)
    const shared = this.directories.get(dir) ?? this.openDirectory(dir)
    this.directories.set(dir, shared)
    let timer: ReturnType<typeof setTimeout> | undefined
    let sending = Promise.resolve()
    let active = true
    const fail = () => owner.disconnect()
    const notify = (changed: string) => {
      if (changed !== file) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        sending = sending
          .then(async () => {
            if (active) await owner.send({ watchId, path })
          })
          .catch(fail)
      }, 200)
    }
    shared.listeners.add(notify)
    shared.failures.add(fail)
    owner.watches.set(watchId, {
      stop: async () => {
        active = false
        clearTimeout(timer)
        shared.listeners.delete(notify)
        shared.failures.delete(fail)
        if (!shared.listeners.size) {
          this.directories.delete(dir)
          await shared.close()
        }
        await sending
      },
    })
    console.debug('[mcp-apps] file watch opened, directories:', this.directories.size)
    await shared.ready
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
