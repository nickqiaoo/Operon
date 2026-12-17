import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createElectronCdpDriver, registerBrowserUseIpc } from './browser-use-driver'

const mock = vi.hoisted(() => {
  const sendCommand = vi.fn<(...args: unknown[]) => Promise<unknown>>()
  const guest = {
    isDestroyed: () => false,
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    debugger: { on: vi.fn(), attach: vi.fn(), isAttached: vi.fn(), sendCommand },
  }
  const handlers = new Map<string, (...args: unknown[]) => void>()
  return { handlers, guest, sendCommand }
})

vi.mock('electron', () => ({
  app: {},
  webContents: { fromId: () => mock.guest },
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => void) => mock.handlers.set(name, fn),
    on: vi.fn(),
  },
}))

describe('Browser Use Electron driver', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    registerBrowserUseIpc({} as BrowserWindow)
    mock.handlers.get('browser:register-tab')!(null, 'tab', 42)
    mock.guest.debugger.isAttached.mockReturnValue(true)
    mock.sendCommand.mockResolvedValue({})
  })

  it.each([
    [undefined, 'reload'],
    [{}, 'reload'],
    [{ ignoreCache: false }, 'reload'],
    [{ ignoreCache: true }, 'reloadIgnoringCache'],
  ] as const)('reloads only the guest for Page.reload with %j', async (params, method) => {
    const driver = createElectronCdpDriver()
    await expect(driver.sendCommand(42, 'Page.reload', params)).resolves.toEqual({})
    expect(mock.guest[method]).toHaveBeenCalledOnce()
    expect(mock.guest[method === 'reload' ? 'reloadIgnoringCache' : 'reload']).not.toHaveBeenCalled()
    expect(mock.sendCommand).not.toHaveBeenCalled()
  })

  it('does not bypass a reload condition or fall back to host reload', async () => {
    const driver = createElectronCdpDriver()
    await expect(driver.sendCommand(42, 'Page.reload', { loaderId: 'old' })).rejects.toThrow(/loaderId/)
    expect(mock.guest.reload).not.toHaveBeenCalled()
    expect(mock.guest.reloadIgnoringCache).not.toHaveBeenCalled()
    expect(mock.sendCommand).not.toHaveBeenCalled()
  })

  it('keeps a child target reload scoped to its debugger session', async () => {
    await createElectronCdpDriver().sendCommand(42, 'Page.reload', {}, 'child')
    expect(mock.sendCommand).toHaveBeenCalledWith('Page.reload', {}, 'child')
    expect(mock.guest.reload).not.toHaveBeenCalled()
  })

  it('restores focus emulation on a cold input and preserves the child session', async () => {
    const driver = createElectronCdpDriver()
    mock.guest.debugger.isAttached.mockReturnValueOnce(false)
    await driver.sendCommand(42, 'Input.insertText', { text: 'a' }, 'child')
    expect(mock.guest.debugger.attach).toHaveBeenCalledWith('1.3')
    expect(mock.sendCommand.mock.calls).toEqual([
      ['Emulation.setFocusEmulationEnabled', { enabled: true }, 'child'],
      ['Input.insertText', { text: 'a' }, 'child'],
    ])
  })

  it('never submits a key after the renderer has unregistered the tab', async () => {
    const driver = createElectronCdpDriver()
    mock.sendCommand.mockImplementationOnce(async () => {
      mock.handlers.get('browser:unregister-tab')!(null, 'tab')
    })
    await expect(driver.sendCommand(42, 'Input.dispatchKeyEvent')).rejects.toThrow(/Unknown tabId/)
    expect(mock.sendCommand).toHaveBeenCalledOnce()
  })

  it('does not click if enabling focus emulation fails', async () => {
    const driver = createElectronCdpDriver()
    mock.sendCommand.mockRejectedValueOnce(new Error('detached'))
    await expect(driver.sendCommand(42, 'Input.dispatchMouseEvent')).rejects.toThrow('detached')
    expect(mock.sendCommand).toHaveBeenCalledOnce()
  })

  it('leaves ordinary non-input requests alone', async () => {
    await createElectronCdpDriver().sendCommand(42, 'Page.enable')
    expect(mock.sendCommand.mock.calls).toEqual([['Page.enable', {}, undefined]])
  })
})
