/** The text of a ui fence stays readable on its own. Only the server's separate
 * snapshot can activate controls. The user's choices never enter this object. */
export const UI_PROGRAM_VERSION = 1
export const UI_MAX_PROGRAM_LENGTH = 32_768
export const UI_MAX_SOURCE_LENGTH = 16_384
export const UI_MAX_PROGRAMS = 4
export const UI_MAX_FALLBACK_LENGTH = 2_048
const BLOCK_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

export type UiProgram = {
  id: string
  ordinal: number
  fallback: string
  revision: number
  program: string
}

export type UiSnapshot = {
  version: typeof UI_PROGRAM_VERSION
  blocks: UiProgram[]
}

export function readUiPrograms(value: unknown): UiProgram[] | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    value.version !== UI_PROGRAM_VERSION ||
    !('blocks' in value) ||
    !Array.isArray(value.blocks) ||
    value.blocks.length > UI_MAX_PROGRAMS
  )
    return
  const ids = new Set<string>()
  const ordinals = new Set<number>()
  for (const block of value.blocks as Partial<UiProgram>[]) {
    if (
      !block ||
      typeof block.id !== 'string' ||
      !BLOCK_ID.test(block.id) ||
      ids.has(block.id) ||
      typeof block.ordinal !== 'number' ||
      !Number.isSafeInteger(block.ordinal) ||
      block.ordinal < 0 ||
      ordinals.has(block.ordinal) ||
      typeof block.revision !== 'number' ||
      !Number.isSafeInteger(block.revision) ||
      block.revision < 1 ||
      typeof block.fallback !== 'string' ||
      block.fallback.length > UI_MAX_FALLBACK_LENGTH ||
      !block.fallback.trim() ||
      typeof block.program !== 'string' ||
      block.program.length > UI_MAX_PROGRAM_LENGTH ||
      !block.program.trim()
    )
      return
    ids.add(block.id)
    ordinals.add(block.ordinal)
  }
  return value.blocks as UiProgram[]
}
