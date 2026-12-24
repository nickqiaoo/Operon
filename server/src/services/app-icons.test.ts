import { describe, expect, it } from 'vitest'
import { appIdentity, isBundleId } from './app-icons.js'

describe('app icons', () => {
  it('accepts bundle ids only', () => {
    expect(isBundleId('com.apple.calculator')).toBe(true)
    expect(isBundleId('-e')).toBe(false)
    expect(isBundleId('process:42')).toBe(false)
    expect(isBundleId('../../etc')).toBe(false)
  })

  it.runIf(process.platform === 'darwin')('reads an installed app, and says null for a missing one', async () => {
    const app = await appIdentity('com.apple.calculator')
    expect(app?.name).toBeTruthy()
    expect(app?.icon).toMatch(/^data:image\/png;base64,iVBOR/u)
    await expect(appIdentity('com.example.not-installed')).resolves.toBeNull()
  })
})
