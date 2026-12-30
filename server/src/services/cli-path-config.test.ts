import { describe, expect, it } from 'vitest'
import type { StorageAdapter } from '../storage/interface.js'
import { getCliPathConfigs, initCliPathConfigService, type CliPathConfigs } from './cli-path-config.js'

function init(saved: CliPathConfigs): CliPathConfigs {
  let value: unknown = saved
  initCliPathConfigService({
    get: () => value,
    set: (_key: string, next: unknown) => {
      value = next
    },
  } as unknown as StorageAdapter)
  return getCliPathConfigs()
}

describe('a saved Antigravity path', () => {
  it.each(['/x/acp-agents/antigravity/agy_acp_server.par', 'C:\\x\\agy_acp_server.exe', '/x/agy_acp_server'])(
    'is dropped when it names the old ACP server: %s',
    (path) => expect(init({ antigravity: path, codex: '/bin/codex' })).toEqual({ codex: '/bin/codex' }),
  )

  it('is kept when it names the CLI', () => {
    expect(init({ antigravity: '/opt/agy' })).toEqual({ antigravity: '/opt/agy' })
  })
})
