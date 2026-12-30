import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { UIMessage } from 'ai'
import { InMemoryCheckpointStorage } from '../rewind/memory-checkpoints.test-helper.js'

// `dataDir` is a module-level constant, so the sidecar repos must be redirected
// before the module is evaluated.
const DATA_DIR = mkdtempSync(path.join(tmpdir(), 'rewind-data-'))
process.env.OPERON_DATA_DIR = DATA_DIR

const { ChangeJournal, CheckpointStore, RewindService } = await import('../rewind/index.js')
const {
  captureCheckpointIfNeeded,
  captureTurnEndSnapshot,
  getTurnDiffs,
  getTurnFileDiffs,
  previewRewind,
  rewindToCheckpoint,
  undoRewind,
} = await import('./rewind.js')

afterAll(() => rmSync(DATA_DIR, { recursive: true, force: true }))

/** Real git and real files: what matters is what ends up on disk. */
let cwd: string
const A = 1
const B = 2
let nextTool = 0

const write = (file: string, content: string) => writeFile(path.join(cwd, file), content)
const read = (file: string) => readFile(path.join(cwd, file), 'utf-8').catch(() => null)
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const begin = (chatId: number, uid: string) =>
  captureCheckpointIfNeeded({
    chatId,
    cwd,
    rawMessages: [{ id: uid, role: 'user', parts: [] } as UIMessage],
  })
const end = (chatId: number, messageUid: string) => captureTurnEndSnapshot({ chatId, cwd, messageUid })

const start = async (chatId: number, name: string, input: unknown): Promise<string> => {
  const id = `tool-${++nextTool}`
  await ChangeJournal.holdTool(chatId, { id, name, input })
  return id
}
const shell = async (chatId: number, run: () => Promise<unknown>, output = '') => {
  const id = await start(chatId, 'Bash', { command: 'python fix.py' })
  await run()
  ChangeJournal.toolEnded(chatId, id, output)
}
const edit = async (chatId: number, file: string, content: string) => {
  const id = await start(chatId, 'Write', { file_path: path.join(cwd, file), content })
  await write(file, content)
  ChangeJournal.toolEnded(chatId, id)
}
const files = async (chatId: number) =>
  Object.fromEntries(
    (await getTurnDiffs(chatId, cwd)).turns.map((turn) => [
      turn.messageUid,
      turn.files.map((file) => file.path + (file.likelyOther ? '??' : file.uncertain ? '?' : '')),
    ]),
  )

/** `shared.txt`, with some lines (from 0) replaced. */
const text = (changes: Record<number, string> = {}) => LINES.map((line, index) => changes[index] ?? line).join('\n')
const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', '']

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), 'rewind-ws-'))
  CheckpointStore.init(new InMemoryCheckpointStorage())
  await write('shared.txt', text())
  await write('a.txt', 'a1')
  await write('b.txt', 'b1')
})

afterEach(async () => {
  await ChangeJournal.endTurn(A)
  await ChangeJournal.endTurn(B)
  await rm(cwd, { recursive: true, force: true })
})

describe('two chats in one directory', () => {
  it('gives each chat its own changes and undoes only those', async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    await shell(A, () => write('a.txt', 'a2'))
    await edit(B, 'b.txt', 'b2')
    await shell(B, () => write('new.txt', 'from b'))
    await end(A, 'a1')
    await end(B, 'b1')

    expect(await files(A)).toEqual({ a1: ['a.txt'] })
    expect(await files(B)).toEqual({ b1: ['b.txt', 'new.txt'] })

    const result = await rewindToCheckpoint(B, 'b1', cwd)
    expect(result).toMatchObject({ success: true, skipped: [] })
    expect(await read('a.txt')).toBe('a2')
    expect(await read('b.txt')).toBe('b1')
    expect(await read('new.txt')).toBeNull()
  })

  it('takes its lines out of a file the other chat also edited', async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    await edit(A, 'shared.txt', text({ 0: 'ONE' }))
    await edit(B, 'shared.txt', text({ 0: 'ONE', 8: 'NINE' }))
    await end(A, 'a1')
    await end(B, 'b1')

    const {
      files: [diff],
    } = await getTurnFileDiffs(A, cwd, 'a1')
    expect(diff.diff).toContain('+ONE')
    expect(diff.diff).not.toContain('NINE')

    expect((await rewindToCheckpoint(A, 'a1', cwd)).skipped).toEqual([])
    expect(await read('shared.txt')).toBe(text({ 8: 'NINE' }))
  })

  it('marks what two commands running at once may each have written, and asks first', async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    const a = await start(A, 'Bash', { command: 'make' })
    const b = await start(B, 'Bash', { command: 'make' })
    await pause(20)
    await write('a.txt', 'a2')
    ChangeJournal.toolEnded(A, a)
    ChangeJournal.toolEnded(B, b)
    await end(A, 'a1')
    await end(B, 'b1')

    expect(await files(A)).toEqual({ a1: ['a.txt?'] })
    expect(await files(B)).toEqual({ b1: ['a.txt?'] })

    const result = await rewindToCheckpoint(A, 'a1', cwd)
    expect(result.skipped).toEqual([{ path: 'a.txt', reason: 'concurrent-turn' }])
    expect(await read('a.txt')).toBe('a2')

    await rewindToCheckpoint(A, 'a1', cwd, { force: true })
    expect(await read('a.txt')).toBe('a1')
  })

  /** Both chats run a command while `run` writes. */
  const together = async (a: string, b: string, run: () => Promise<unknown>) => {
    const ids = [await start(A, 'Bash', { command: a }), await start(B, 'Bash', { command: b })]
    await pause(20)
    await run()
    ChangeJournal.toolEnded(A, ids[0])
    ChangeJournal.toolEnded(B, ids[1])
  }
  const preview = async (chatId: number, uid: string) =>
    Object.fromEntries(
      (await previewRewind(chatId, uid, cwd)).files.map((file) => [
        file.path,
        (file.conflict ? 'conflict' : (file.doubt ?? 'mine')) + (file.likelyOther ? '??' : ''),
      ]),
    )

  it('guesses from the names in the commands, and takes back only what was picked', async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    await together('sed -i s/1/2/ a.txt', 'python fix.py b.txt', () =>
      Promise.all([write('a.txt', 'a2'), write('b.txt', 'b2'), write('c.txt', 'c')]),
    )
    await end(A, 'a1')
    await end(B, 'b1')

    expect(await files(A)).toEqual({ a1: ['a.txt', 'b.txt??', 'c.txt?'] })
    expect(await files(B)).toEqual({ b1: ['a.txt??', 'b.txt', 'c.txt?'] })
    expect(await preview(A, 'a1')).toEqual({
      'a.txt': 'mine',
      'b.txt': 'concurrent-turn??',
      'c.txt': 'concurrent-turn',
    })

    const result = await rewindToCheckpoint(A, 'a1', cwd, { files: ['a.txt', 'c.txt'] })
    expect(result).toMatchObject({ success: true, skipped: [] })
    expect([await read('a.txt'), await read('b.txt'), await read('c.txt')]).toEqual(['a1', 'b2', null])
    // What is gone is not offered again; the rest still is.
    expect(await preview(A, 'a1')).toEqual({ 'b.txt': 'concurrent-turn??' })
    await rewindToCheckpoint(A, 'a1', cwd, { files: ['b.txt'] })
    expect(await read('b.txt')).toBe('b1')
    expect(await preview(A, 'a1')).toEqual({})
  })

  it("leaves the other chat's part of a file out when this chat changed it too", async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    await together('make', 'python fix.py shared.txt', () => write('shared.txt', text({ 8: 'NINE' })))
    await shell(A, () => write('shared.txt', text({ 0: 'ONE', 8: 'NINE' })))
    await end(A, 'a1')
    await end(B, 'b1')
    expect(await files(A)).toEqual({ a1: ['shared.txt'] })
    await rewindToCheckpoint(A, 'a1', cwd, { files: ['shared.txt'] })
    expect(await read('shared.txt')).toBe(text({ 8: 'NINE' }))
    expect(await preview(A, 'a1')).toEqual({})
  })

  it("still offers a change that is likely another chat's", async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    await together('npm test', 'python fix.py a.txt', () => write('a.txt', 'a2'))
    await end(A, 'a1')
    await end(B, 'b1')
    expect(await files(A)).toEqual({ a1: ['a.txt??'] })
    expect(await preview(A, 'a1')).toEqual({ 'a.txt': 'concurrent-turn??' })
  })

  it("does not hand another chat's MCP tool's files to a command that never named them", async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    const build = await start(A, 'Bash', { command: 'docker logs x' })
    const create = await start(B, 'mcp__app_creator__app_create', { id: 'todo' })
    await pause(20)
    await write('todo.json', '{}')
    ChangeJournal.toolEnded(B, create)
    ChangeJournal.toolEnded(A, build)
    await end(A, 'a1')
    await end(B, 'b1')
    expect(await files(A)).toEqual({ a1: ['todo.json?'] })
    expect(await files(B)).toEqual({ b1: ['todo.json?'] })
  })

  it("overwrites others' edits only in the files picked for it", async () => {
    await begin(A, 'a1')
    await shell(A, () => Promise.all([write('a.txt', 'a2'), write('b.txt', 'b2')]))
    await end(A, 'a1')
    await write('a.txt', 'by hand')
    await write('b.txt', 'by hand')
    expect(await preview(A, 'a1')).toEqual({ 'a.txt': 'conflict', 'b.txt': 'conflict' })
    const result = await rewindToCheckpoint(A, 'a1', cwd, { files: ['a.txt', 'b.txt'], overwrite: ['a.txt'] })
    expect(result.skipped).toEqual([{ path: 'b.txt', reason: 'modified-by-others' }])
    expect([await read('a.txt'), await read('b.txt')]).toEqual(['a1', 'by hand'])
  })

  it('trusts the path an edit names over a command running beside it', async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    const build = await start(A, 'Bash', { command: 'make' })
    await edit(B, 'b.txt', 'b2')
    ChangeJournal.toolEnded(A, build)
    await end(A, 'a1')
    await end(B, 'b1')
    expect(await files(A)).toEqual({})
    expect(await files(B)).toEqual({ b1: ['b.txt'] })
  })

  it('does not blame a call that is still waiting for approval', async () => {
    await begin(A, 'a1')
    await begin(B, 'b1')
    const waiting = await start(A, 'Bash', { command: 'make' })
    ChangeJournal.observePart(A, {
      type: 'tool-approval-request',
      approvalId: 'ap',
      toolCall: { type: 'tool-call', toolCallId: waiting, toolName: 'Bash', input: { command: 'make' }, dynamic: true },
    })
    await shell(B, () => write('b.txt', 'b2'))
    await pause(20)
    ChangeJournal.approvalAnswered(A, 'ap', true)
    await pause(20)
    await write('a.txt', 'a2')
    ChangeJournal.toolEnded(A, waiting)
    await end(A, 'a1')
    await end(B, 'b1')
    expect(await files(A)).toEqual({ a1: ['a.txt'] })
    expect(await files(B)).toEqual({ b1: ['b.txt'] })
  })

  it("does not blame a running command for another chat's rewind", async () => {
    await begin(A, 'a1')
    await shell(A, () => write('a.txt', 'a2'))
    await end(A, 'a1')
    await begin(B, 'b1')
    const build = await start(B, 'Bash', { command: 'make' })
    await rewindToCheckpoint(A, 'a1', cwd)
    ChangeJournal.toolEnded(B, build)
    await end(B, 'b1')
    expect(await read('a.txt')).toBe('a1')
    expect(await files(B)).toEqual({})
    expect(CheckpointStore.get(B, 'b1')?.overlapped).toBe(true)
  })
})

describe('rewind', () => {
  it("leaves the user's edits during and after the turn alone", async () => {
    await begin(A, 'a1')
    await write('b.txt', 'by hand')
    await pause(150)
    await shell(A, () => write('a.txt', 'a2'))
    await end(A, 'a1')
    await write('a.txt', 'a3 by hand')

    expect(await files(A)).toEqual({ a1: ['a.txt'] })
    const result = await rewindToCheckpoint(A, 'a1', cwd)
    expect(result.skipped).toEqual([{ path: 'a.txt', reason: 'modified-by-others' }])
    expect(await read('a.txt')).toBe('a3 by hand')
    expect(await read('b.txt')).toBe('by hand')
  })

  it('spans turns, and can be undone and repeated', async () => {
    await begin(A, 'a1')
    await shell(A, () => write('a.txt', 'a2'))
    await end(A, 'a1')
    await begin(A, 'a2')
    await shell(A, () => Promise.all([write('a.txt', 'a3'), rm(path.join(cwd, 'b.txt'))]))
    await end(A, 'a2')

    const first = await rewindToCheckpoint(A, 'a1', cwd)
    expect([await read('a.txt'), await read('b.txt')]).toEqual(['a1', 'b1'])
    // Nothing of the chat's is left to take back.
    expect((await rewindToCheckpoint(A, 'a1', cwd, { force: true })).filesChanged).toEqual([])
    // The cards keep showing what the agent did.
    expect(await files(A)).toEqual({ a1: ['a.txt'], a2: ['a.txt', 'b.txt'] })

    expect(await undoRewind({ cwd, chatId: A, written: first.written })).toMatchObject({ success: true, skipped: [] })
    expect([await read('a.txt'), await read('b.txt')]).toEqual(['a3', null])

    await rewindToCheckpoint(A, 'a2', cwd)
    expect([await read('a.txt'), await read('b.txt')]).toEqual(['a2', 'b1'])
  })

  it('keeps edits made after the rewind when undoing it', async () => {
    await begin(A, 'a1')
    await shell(A, () => write('shared.txt', text({ 0: 'ONE' })))
    await shell(A, () => write('a.txt', 'a2'))
    await end(A, 'a1')
    const { written } = await rewindToCheckpoint(A, 'a1', cwd)
    await write('shared.txt', text({ 8: 'NINE' }))
    await write('a.txt', 'by hand')

    expect(await undoRewind({ cwd, chatId: A, written })).toMatchObject({ success: true, skipped: ['a.txt'] })
    expect(await read('shared.txt')).toBe(text({ 0: 'ONE', 8: 'NINE' }))
    expect(await read('a.txt')).toBe('by hand')
  })

  it('marks changes only a background process can explain', async () => {
    await begin(A, 'a1')
    await shell(A, async () => {}, 'Command running in background with ID: b1')
    await pause(150)
    await write('a.txt', 'a2')
    await end(A, 'a1')
    expect(await files(A)).toEqual({ a1: ['a.txt?'] })
    expect((await rewindToCheckpoint(A, 'a1', cwd)).skipped).toEqual([{ path: 'a.txt', reason: 'background' }])
  })

  it('follows the stream of agents without a hook', async () => {
    await begin(A, 'a1')
    ChangeJournal.observePart(A, {
      type: 'tool-call',
      toolCallId: 's1',
      toolName: 'bash',
      input: { command: 'x' },
      dynamic: true,
    })
    await write('a.txt', 'a2')
    ChangeJournal.observePart(A, {
      type: 'tool-result',
      toolCallId: 's1',
      toolName: 'bash',
      input: { command: 'x' },
      output: 'ok',
      dynamic: true,
    })
    await end(A, 'a1')
    expect(await files(A)).toEqual({ a1: ['a.txt'] })
  })
})

describe('turns recorded before changes were tracked per tool', () => {
  const legacy = (
    uid: string,
    entry: { snapshotId: string; endSnapshotId?: string; overlapped?: boolean; createdAt: number },
  ) => CheckpointStore.save(A, uid, entry)
  const snapshot = async () => (await RewindService.capture(cwd))!

  it("uses the turn's own snapshots, excluding later edits", async () => {
    const before = await snapshot()
    await write('a.txt', 'a2')
    legacy('m1', { snapshotId: before, endSnapshotId: await snapshot(), createdAt: 1 })
    await write('b.txt', 'later')
    legacy('m2', { snapshotId: await snapshot(), endSnapshotId: await snapshot(), createdAt: 2 })

    expect(await files(A)).toEqual({ m1: ['a.txt'] })
    expect(await rewindToCheckpoint(A, 'm1', cwd)).toMatchObject({ success: true, skipped: [] })
    expect([await read('a.txt'), await read('b.txt')]).toEqual(['a1', 'later'])
  })

  it('asks about turns that ran beside another chat', async () => {
    const before = await snapshot()
    await write('a.txt', 'a2')
    legacy('m1', { snapshotId: before, endSnapshotId: await snapshot(), overlapped: true, createdAt: 1 })
    expect(await files(A)).toEqual({ m1: ['a.txt?'] })
    expect((await rewindToCheckpoint(A, 'm1', cwd)).skipped).toEqual([{ path: 'a.txt', reason: 'concurrent-turn' }])
  })

  it('bounds an unfinished turn by the next one, or briefly by the worktree', async () => {
    const before = await snapshot()
    await write('a.txt', 'a2')
    legacy('m1', { snapshotId: before, createdAt: Date.now() })
    expect(await files(A)).toEqual({ m1: ['a.txt?'] })
    vi.setSystemTime(Date.now() + 10 * 60_000)
    expect(await files(A)).toEqual({})
    vi.useRealTimers()
    legacy('m2', { snapshotId: await snapshot(), createdAt: Date.now() + 1 })
    expect(await files(A)).toEqual({ m1: ['a.txt'] })
  })

  it('shows nothing when the snapshots are gone', async () => {
    legacy('m1', { snapshotId: 'a'.repeat(40), endSnapshotId: 'b'.repeat(40), createdAt: 1 })
    expect(await files(A)).toEqual({})
    expect(await getTurnFileDiffs(A, cwd)).toMatchObject({ files: [] })
  })
})
