import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerUseBackend } from './backend.ts'

const engine = vi.hoisted(() => ({
  clipboard: { types: [] as string[], text: '' },
  log: [] as string[],
}))
vi.mock('./backend.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  selectBackend: async () =>
    ({
      getAppPolicy: async () => ({
        decision: 'allowed',
        allowPersistentApproval: true,
        target: {
          appPath: '/Applications/Notes.app',
          bundleIdentifier: 'com.apple.Notes',
          displayName: 'Notes',
          risk: 'low',
        },
      }),
      clipboardRead: async (options?: { includeText?: boolean }) => {
        engine.log.push(options?.includeText ? 'read text' : 'read types')
        return { types: engine.clipboard.types, ...(options?.includeText ? { text: engine.clipboard.text } : {}) }
      },
      clipboardWrite: async ({ text }: { text: string }) => {
        engine.log.push(`write ${text}`)
      },
      pressKey: async ({ app, key }: { app: string; key: string }) => {
        engine.log.push(`${key} in ${app}`)
      },
    }) as unknown as ComputerUseBackend,
}))
const { computer } = await import('./index.ts')

const realPlatform = process.platform
const runOn = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform })

const asked: string[] = []
let answer = 'accept'
beforeEach(() => {
  engine.log.length = 0
  asked.length = 0
  answer = 'accept'
  runOn('darwin')
  vi.stubGlobal('nodeRepl', {
    createElicitation: async ({ message }: { message: string }) => {
      asked.push(message)
      return { action: message.includes('clipboard') ? answer : 'accept' }
    },
  })
})
afterEach(() => {
  runOn(realPlatform)
  vi.unstubAllGlobals()
})

describe('pasting into an app', () => {
  it('puts back the text the user had copied', async () => {
    engine.clipboard = { types: ['public.utf8-plain-text', 'NSStringPboardType'], text: 'theirs' }
    await computer.paste({ app: 'Notes', text: 'ours' })
    expect(engine.log).toEqual([
      'read types',
      'read text',
      'write ours',
      'super+v in /Applications/Notes.app',
      'write theirs',
    ])
    expect(asked).toHaveLength(1)
  })

  it('asks before it replaces what it cannot put back, and never reads it', async () => {
    engine.clipboard = { types: ['public.png', 'org.nspasteboard.ConcealedType'], text: '' }
    answer = 'decline'
    await expect(computer.paste({ app: 'Notes', text: 'ours' })).rejects.toThrow(
      /not approved to replace the clipboard/,
    )
    expect(engine.log).toEqual(['read types'])

    answer = 'accept'
    await computer.paste({ app: 'Notes', text: 'ours' })
    expect(engine.log).toEqual(['read types', 'read types', 'write ours', 'super+v in /Applications/Notes.app'])
  })

  it.each([
    ['win32', ['CF_UNICODETEXT', 'CF_LOCALE', 'CF_TEXT', 'CF_OEMTEXT']],
    ['linux', ['TARGETS', 'TIMESTAMP', 'UTF8_STRING', 'STRING', 'text/plain;charset=utf-8', 'text/plain']],
  ] as const)('presses ctrl+v and puts plain text back on %s', async (platform, types) => {
    runOn(platform)
    engine.clipboard = { types: [...types], text: 'theirs' }
    await computer.paste({ app: 'Notes', text: 'ours' })
    expect(engine.log).toEqual([
      'read types',
      'read text',
      'write ours',
      'ctrl+v in /Applications/Notes.app',
      'write theirs',
    ])
    expect(asked).toHaveLength(1)
  })

  it.each([
    ['win32', ['CF_UNICODETEXT', 'HTML Format']],
    ['linux', ['TARGETS', 'text/plain', 'text/html']],
  ] as const)('asks first about formatted text on %s', async (platform, types) => {
    runOn(platform)
    engine.clipboard = { types: [...types], text: 'theirs' }
    await computer.paste({ app: 'Notes', text: 'ours' })
    expect(engine.log).toEqual(['read types', 'write ours', 'ctrl+v in /Applications/Notes.app'])
    expect(asked).toHaveLength(2)
  })
})
