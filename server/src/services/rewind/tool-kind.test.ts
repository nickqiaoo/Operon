import { describe, expect, it } from 'vitest'
import { classifyTool, leftRunning } from './tool-kind.js'

const CWD = '/work/app'
const kind = (name: string, input: unknown) => {
  const result = classifyTool(name, input, CWD)
  return result.kind === 'edit' ? [...result.paths] : result.kind
}

describe('classifyTool', () => {
  it('reads the edited files from each agent\'s own argument shape', () => {
    // Claude Code
    expect(kind('Edit', { file_path: '/work/app/src/a.ts', old_string: 'a', new_string: 'b' })).toEqual(['src/a.ts'])
    // Codex hook
    expect(kind('apply_patch', { command: '*** Begin Patch\n*** Add File: a.txt\n+hello\n*** Update File: b.txt\n*** Move to: c.txt\n*** End Patch' }))
      .toEqual(['a.txt', 'b.txt', 'c.txt'])
    // Codex stream
    expect(kind('patch', { changes: [{ path: '/work/app/a.ts', kind: { type: 'update', move_path: '/work/app/b.ts' }, diff: '' }] }))
      .toEqual(['a.ts', 'b.ts'])
    // Antigravity hook, and its stream, where the title names the file
    expect(kind('write_file', { Path: '/work/app/a.txt', Content: 'x', Overwrite: true })).toEqual(['a.txt'])
    expect(kind('File a.txt', '{"Path":"/work/app/a.txt","Content":"x"}')).toEqual(['a.txt'])
  })

  it('knows commands, whatever they are called', () => {
    expect(kind('Bash', { command: 'python fix.py' })).toBe('shell')
    expect(kind('Write hi to out.txt', { CommandLine: 'echo hi > out.txt' })).toBe('shell')
    expect(kind('Agent', { prompt: 'refactor it' })).toBe('shell')
  })

  it('treats a patch piped through a command as a command', () => {
    expect(kind('Bash', { command: "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: a\n*** End Patch\nEOF\nmake" })).toBe('shell')
  })

  it('ignores reads, and is unsure about the rest', () => {
    expect(kind('Read', { file_path: '/work/app/a.ts' })).toBe('read')
    expect(kind('mcp__docs__search', { query: 'x' })).toBe('other')
    expect(kind('Write', { file_path: '/elsewhere/a.ts', content: '' })).toBe('other')
  })
})

describe('leftRunning', () => {
  it('spots commands that outlive their call', () => {
    expect(leftRunning({ run_in_background: true }, '')).toBe(true)
    expect(leftRunning({}, { stdout: '', backgroundTaskId: 'b1' })).toBe(true)
    expect(leftRunning({}, 'Command is running in the background with ID 3')).toBe(true)
    expect(leftRunning({}, 'done')).toBe(false)
  })
})
