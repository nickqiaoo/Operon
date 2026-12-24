import { expect, it, vi } from 'vitest'
import { isTopLevelCdpMethod } from './mcp-app-driver'

vi.mock('electron', () => ({}))

it('routes locator input to the app frame while keeping clicks and screenshots on the webview', () => {
  expect(isTopLevelCdpMethod('Input.insertText')).toBe(false)
  expect(isTopLevelCdpMethod('Input.dispatchKeyEvent')).toBe(false)
  expect(isTopLevelCdpMethod('Input.dispatchMouseEvent')).toBe(true)
  expect(isTopLevelCdpMethod('Page.captureScreenshot')).toBe(true)
})
