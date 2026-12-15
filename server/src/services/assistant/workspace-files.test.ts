import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listOutputFiles } from './workspace-files.js'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-home-'))

const workspace = path.join(home, 'workspace')
const write = (rel: string, mtime: number) => {
  const full = path.join(workspace, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, rel)
  fs.utimesSync(full, mtime, mtime)
}

beforeAll(() => {
  write('outputs/哈尔滨攻略.md', 3000)
  write('outputs/trips/beijing/expenses.csv', 2000)
  write('outputs/.DS_Store', 4000)
  write('scratch/apply.py', 5000)
  write('哈尔滨攻略.md', 1000)
  fs.writeFileSync(path.join(home, 'memory.md'), '')
})

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

describe('listOutputFiles', () => {
  it('lists the outputs folder only, newest first, without dotfiles', async () => {
    const files = await listOutputFiles(path.join(workspace, 'outputs'))
    expect(files.map((f) => f.relativePath)).toEqual(['哈尔滨攻略.md', 'trips/beijing/expenses.csv'])
    expect(files[0]).toMatchObject({ path: path.join(workspace, 'outputs/哈尔滨攻略.md'), updatedAt: 3_000_000 })
  })
})
