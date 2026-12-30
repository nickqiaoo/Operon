import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  UI_MAX_FALLBACK_LENGTH,
  UI_MAX_PROGRAM_LENGTH,
  UI_MAX_PROGRAMS,
  UI_PROGRAM_VERSION,
  readUiPrograms,
} from './ui-program'

const block = {
  id: randomUUID(),
  ordinal: 0,
  revision: 1,
  fallback: '<text>Default</text>',
  program: 'const reply = () => {}',
}
const read = (...blocks: unknown[]) => readUiPrograms({ version: UI_PROGRAM_VERSION, blocks })

describe('reply program metadata', () => {
  it('accepts valid and explicitly empty snapshots but rejects malformed or future versions', () => {
    expect(read(block)).toEqual([block])
    expect(read()).toEqual([])
    for (const data of [null, {}, { blocks: [block] }, { version: 2, blocks: [block] }, { version: 1, blocks: {} }]) {
      expect(readUiPrograms(data)).toBeUndefined()
    }
  })

  it('rejects the whole snapshot if IDs or ordinals are ambiguous', () => {
    expect(read(block, { ...block, ordinal: 1 })).toBeUndefined()
    expect(read(block, { ...block, id: randomUUID() })).toBeUndefined()
    expect(
      read(
        ...Array.from({ length: UI_MAX_PROGRAMS + 1 }, (_, ordinal) => ({
          ...block,
          id: randomUUID(),
          ordinal,
        })),
      ),
    ).toBeUndefined()
  })

  it('rejects invalid identities, limits and empty programs before allocating a worker', () => {
    for (const bad of [
      { id: '-'.repeat(36) },
      { ordinal: -1 },
      { revision: 1.5 },
      { revision: 0 },
      { ordinal: NaN },
      { fallback: '  ' },
      { fallback: 'x'.repeat(UI_MAX_FALLBACK_LENGTH + 1) },
      { program: '\n' },
      { program: 'x'.repeat(UI_MAX_PROGRAM_LENGTH + 1) },
    ])
      expect(read({ ...block, ...bad })).toBeUndefined()
  })
})
