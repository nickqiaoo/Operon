import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LEGACY_MEMORY_TEMPLATE } from '../assistant/defaults.js'
import { memoryFiles, memoryFrontmatter, memoryIndex, memoryStamp, readMemory, upgradeMemoryLayout } from './memory.js'
import { memoryFile } from './project-memory.js'

const folders: string[] = []
function folder() {
  const path = mkdtempSync(join(tmpdir(), 'operon-memory-test-'))
  folders.push(path)
  return path
}
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('memory layout', () => {
  it('moves project notes and topics into memory files and makes memory.md their index', () => {
    const dir = folder()
    writeFileSync(join(dir, 'memory.md'), 'Use npm, not pnpm.\n')
    writeFileSync(join(dir, 'topic-release-process.md'), '# Release\nTag from main after CI passes.\n')
    upgradeMemoryLayout(dir, 'project')

    expect(memoryFiles(dir)).toEqual(['project_notes', 'project_release_process'])
    expect(readdirSync(dir)).not.toContain('topic-release-process.md')
    const topic = memoryFrontmatter(readMemory(dir, 'project_release_process').text)
    expect(topic).toMatchObject({ name: 'release-process', description: 'Release', type: 'project' })
    expect(topic.body).toContain('Tag from main after CI passes.')
    expect(memoryFrontmatter(readMemory(dir, 'project_notes').text).body).toContain('Use npm, not pnpm.')
    expect(readMemory(dir).text).toBe(
      '- [notes](project_notes.md) — Shared project notes saved before memory had one file per topic\n' +
        '- [release process](project_release_process.md) — Release\n',
    )

    // Runs once: a later memory.md the agent writes is left alone.
    writeFileSync(join(dir, 'memory.md'), 'my index\n')
    upgradeMemoryLayout(dir, 'project')
    expect(readMemory(dir).text).toBe('my index\n')
  })

  it("moves a bot's notes about the user to a user file and skips a blank template", () => {
    const dir = folder()
    writeFileSync(join(dir, 'memory.md'), '# About the user\n- Lives in Hangzhou (2026-12-01)\n')
    upgradeMemoryLayout(dir, 'bot')
    expect(memoryFiles(dir)).toEqual(['user_profile'])
    expect(memoryFrontmatter(readMemory(dir, 'user_profile').text)).toMatchObject({ type: 'user' })

    const blank = folder()
    writeFileSync(join(blank, 'memory.md'), LEGACY_MEMORY_TEMPLATE)
    upgradeMemoryLayout(blank, 'bot')
    expect(memoryFiles(blank)).toEqual([])
    expect(readMemory(blank).text).toBe('')
  })

  it('keeps a memory.md that is already an index and adds only the topics it moved', () => {
    const dir = folder()
    const index = '<!-- index -->\n- [Preferences](user_preferences.md) — short answers\n'
    writeFileSync(join(dir, 'memory.md'), index)
    writeFileSync(join(dir, 'user_preferences.md'), '---\nname: preferences\n---\nShort answers.')
    writeFileSync(join(dir, 'topic-deploy.md'), 'Staging first')
    upgradeMemoryLayout(dir, 'bot')
    const text = readMemory(dir).text
    expect(text.startsWith(index)).toBe(true)
    expect(text).toContain('(project_deploy.md)')
    expect(memoryFiles(dir)).toEqual(['project_deploy', 'user_preferences'])
  })

  it('shows the index capped, and a broken index as a note instead of an error', () => {
    const dir = folder()
    expect(memoryIndex(dir)).toBe('(empty)')
    writeFileSync(
      join(dir, 'memory.md'),
      Array.from({ length: 250 }, (_, i) => `- [m${i}](project_m${i}.md)`).join('\n'),
    )
    const shown = memoryIndex(dir)
    expect(shown).toContain('project_m199.md')
    expect(shown).not.toContain('project_m200.md')
    expect(shown).toContain('memory.md continues')
    writeFileSync(join(dir, 'memory.md'), 'x'.repeat(70_000))
    expect(memoryIndex(dir)).toContain('could not be read')
  })

  it('reads, writes and removes one memory file for the editor', () => {
    const dir = folder()
    const stamp = memoryStamp(dir)
    const created = memoryFile(dir, 'feedback_testing', {
      text: '---\nname: testing\n---\nRun e2e.',
      revision: readMemory(dir, 'feedback_testing').revision,
    })
    expect(created.topics).toEqual(['feedback_testing'])
    expect(memoryStamp(dir)).not.toBe(stamp)
    expect(() =>
      memoryFile(dir, 'feedback_testing', { text: 'stale', revision: readMemory(dir, 'memory').revision }),
    ).toThrow('version conflict')
    expect(memoryFile(dir, 'feedback_testing', { text: ' ', revision: created.revision }).topics).toEqual([])
    expect(() => memoryFile(dir, 'notes')).toThrow('invalid memory file')
    expect(() => memoryFile(dir, '../secret')).toThrow('invalid memory file')
  })
})
