import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { appendFile, mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { AppFileWatches } from './file-watch.js'
import { watchPath } from './files.js'

it('watches a file beside a socket, which cannot be watched itself', async () => {
  const root = await realpath(await mkdtemp('/tmp/app-watch-'))
  const server = createServer()
  const watches = new AppFileWatches()
  const send = vi.fn(async () => {})
  const id = watches.connect(send, vi.fn())
  try {
    await new Promise<void>((resolve) => server.listen(join(root, 'socket'), resolve))
    const file = join(root, 'diagram')
    await writeFile(file, 'old')
    expect(await watches.subscribe(id, '1', file, 'diagram')).toBe(true)
    await writeFile(file, 'new')
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ watchId: '1', path: 'diagram' }))
  } finally {
    await watches.close(id)
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps seeing a file replaced by a rename, named with accents, and ends when its folder goes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'app-watch-')))
  const watches = new AppFileWatches()
  const send = vi.fn(async () => {})
  const disconnect = vi.fn()
  const id = watches.connect(send, disconnect)
  try {
    const dir = join(root, 'dir')
    await mkdir(dir)
    const file = join(dir, 'schéma 图.drawio')
    await writeFile(file, '0')
    await watches.subscribe(id, '1', await watchPath(root, file), 'file')
    await delay(300) // what happened before the watch may still be reported
    send.mockClear()
    for (const round of [1, 2, 3]) {
      await writeFile(join(dir, 'next'), String(round))
      await rename(join(dir, 'next'), file)
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(round))
    }
    expect(disconnect).not.toHaveBeenCalled()
    await rm(dir, { recursive: true })
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalled())
  } finally {
    await watches.close(id)
    await rm(root, { recursive: true, force: true })
  }
})

it('reports a change made the moment the watch opens', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'app-watch-')))
  const watches = new AppFileWatches()
  const send = vi.fn(async (_notice: { path: string }) => {})
  const id = watches.connect(send, vi.fn())
  try {
    const files = await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        await mkdir(join(root, String(i)))
        const file = join(root, String(i), 'a.drawio')
        await writeFile(file, 'before')
        return file
      }),
    )
    await delay(300)
    for (const [i, file] of files.entries()) {
      const opened = watches.subscribe(id, String(i), file, String(i))
      writeFileSync(file, 'after it')
      await opened
    }
    await vi.waitFor(() => expect(new Set(send.mock.calls.map(([n]) => n.path)).size).toBe(10), 3000)
  } finally {
    await watches.close(id)
    await rm(root, { recursive: true, force: true })
  }
})

it('says nothing about other files in the folder', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'app-watch-')))
  const watches = new AppFileWatches()
  const send = vi.fn(async () => {})
  const disconnect = vi.fn()
  const id = watches.connect(send, disconnect)
  try {
    const file = join(root, 'a.drawio')
    await writeFile(file, '0')
    await watches.subscribe(id, '1', await watchPath(root, file), 'file')
    await delay(500)
    send.mockClear()
    await writeFile(join(root, 'b.drawio'), '1')
    await writeFile(join(root, 'a.drawio.bak'), '1')
    await rename(join(root, 'b.drawio'), join(root, 'c.drawio'))
    await rm(join(root, 'c.drawio'))
    await mkdir(join(root, 'sub'))
    await writeFile(join(root, 'sub', 'a.drawio'), '1')
    await delay(700)
    expect(send).not.toHaveBeenCalled()
    await writeFile(file, '1')
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(disconnect).not.toHaveBeenCalled()
  } finally {
    await watches.close(id)
    await rm(root, { recursive: true, force: true })
  }
})

it('shares canonical directory watches, coalesces changes and releases each owner independently', async () => {
  const root = await mkdtemp(join(tmpdir(), 'app-watch-'))
  const watches = new AppFileWatches()
  const first = vi.fn(async () => {})
  const second = vi.fn(async () => {})
  const a = watches.connect(first, vi.fn()),
    b = watches.connect(second, vi.fn())
  try {
    const dir = join(root, 'ignored')
    await mkdir(dir)
    await writeFile(join(root, '.gitignore'), 'ignored/\n')
    await symlink(dir, join(root, 'alias'))
    const file = join(dir, 'diagram')
    const canonical = await watchPath(root, file)
    const alias = await watchPath(root, join(root, 'alias', 'diagram'))
    expect(alias).toEqual(canonical)
    await watches.subscribe(a, '1', canonical, 'ignored/diagram')
    await watches.subscribe(b, '2', alias, 'alias/diagram')
    expect(watches.directoryCount).toBe(1)
    await writeFile(join(dir, 'unrelated'), 'other')
    await writeFile(file, 'new')
    await appendFile(file, ' change')
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(1))
    expect(first.mock.calls).toEqual([[{ watchId: '1', path: 'ignored/diagram' }]])
    expect(second.mock.calls).toEqual([[{ watchId: '2', path: 'alias/diagram' }]])
    await watches.unwatch(a, '2') // another connection cannot release this watch
    await appendFile(file, ' pending')
    await watches.unwatch(a, '1')
    expect(watches.directoryCount).toBe(1)
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(2))
    await writeFile(join(dir, 'tmp'), 'atomic')
    await rename(join(dir, 'tmp'), file)
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(3))
    await rm(file)
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(4))
    await writeFile(file, 'reborn')
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(5))
    await watches.close(b)
    expect(watches.directoryCount).toBe(0)
    await appendFile(file, 'after close')
    await delay(300)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(5)
  } finally {
    await Promise.all([watches.close(a), watches.close(b)])
    await rm(root, { recursive: true, force: true })
  }
})

it('awaits in-flight delivery on unwatch and cancels pending notifications', async () => {
  const root = await mkdtemp(join(tmpdir(), 'watch-drain-'))
  const watches = new AppFileWatches()
  let finish!: () => void
  const drain = new Promise<void>((resolve) => {
    finish = resolve
  })
  const send = vi.fn(() => drain)
  const owner = watches.connect(send, vi.fn())
  try {
    const file = join(root, randomUUID())
    await watches.subscribe(owner, 'watch', await watchPath(root, file), 'diagram')
    await writeFile(file, 'one')
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    await appendFile(file, 'two')
    let released = false
    const closing = watches.unwatch(owner, 'watch').then(() => {
      released = true
    })
    await delay(250)
    expect(released).toBe(false)
    finish()
    await closing
    expect(send).toHaveBeenCalledOnce()
  } finally {
    finish()
    await watches.close(owner)
    await rm(root, { recursive: true, force: true })
  }
})
