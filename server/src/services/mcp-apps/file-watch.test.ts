import { randomUUID } from 'node:crypto'
import { appendFile, mkdtemp, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { AppFileWatches } from './file-watch.js'
import { watchPath } from './files.js'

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
