import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UserInputMonitor } from './UserInputMonitor.ts'

describe.runIf(process.platform === 'darwin')('UserInputMonitor', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'operon-user-input-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  /** A module with the addon's interface, loaded the way the addon is. */
  function addon(allowed: boolean): string {
    const file = path.join(dir, 'addon.cjs')
    writeFileSync(
      file,
      `
      globalThis.__operonIgnored = [];
      module.exports = {
        start(pid) { globalThis.__operonIgnored.push(pid); return ${allowed}; },
        stop() {},
        lastInput: (pid) => (pid === 42 ? 1000 : undefined),
        escapes: () => [[42, 900]],
      };`,
    )
    return file
  }

  it("reports the app's last input, ignoring the driver that runs now", () => {
    let driver: number | undefined = 5
    const monitor = new UserInputMonitor({ addonPath: addon(true), driverPid: () => driver })
    expect(monitor.query(42)).toEqual({ lastInputAt: 1000, escapes: [{ pid: 42, at: 900 }] })
    driver = 6
    expect(monitor.query(1)).toEqual({ escapes: [{ pid: 42, at: 900 }] })
    expect((globalThis as { __operonIgnored?: number[] }).__operonIgnored).toEqual([5, 6])
    // Without a driver to ignore, the agent's own input would pass for the user's.
    driver = undefined
    expect(monitor.query(42)).toEqual({})
  })

  it('knows nothing without the permission or the addon, and says so once', () => {
    const onError = vi.fn()
    const refused = new UserInputMonitor({ addonPath: addon(false), driverPid: () => 5, onError })
    expect(refused.query(42)).toEqual({})
    expect(refused.query(42)).toEqual({})
    expect(onError).toHaveBeenCalledTimes(1)
    expect(new UserInputMonitor({ addonPath: path.join(dir, 'none.node'), driverPid: () => 5 }).query(42)).toEqual({})
  })
})
