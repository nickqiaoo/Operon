// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { ManagedAppFrame } from './app-surface'

afterEach(() => document.body.replaceChildren())

it('never gives an app the address of Operon itself', () => {
  // With allow-same-origin the app could read Operon's page and sign-in. Do not relax this test:
  // an app that needs it has to be served from a separate domain first.
  const { frame } = new ManagedAppFrame('a', 'Canvas', 'light')
  expect(frame.getAttribute('sandbox')?.split(' ').sort()).toEqual(['allow-forms', 'allow-scripts'])
})

it('keeps the same view through fullscreen and closing, and removes it once disposed', () => {
  const managed = new ManagedAppFrame('a', 'Canvas', 'light')
  const page = managed.frame.contentWindow
  managed.setBounds({ x: 10, y: 20, width: 300, height: 200 })
  managed.setReady(true)
  expect(managed.container.style).toMatchObject({ visibility: 'visible', width: '300px', pointerEvents: 'auto' })
  managed.setFullscreen(true)
  managed.retire()
  // Hidden, but still running: the app is saving its last edit.
  expect(managed.container.style.visibility).toBe('hidden')
  expect(managed.frame.contentWindow).toBe(page)
  managed.dispose()
  expect(document.querySelector('iframe')).toBeNull()
})

it('lets a drag that began on the page pass over the app', () => {
  const managed = new ManagedAppFrame('a', 'Canvas', 'light')
  managed.setBounds({ x: 10, y: 20, width: 300, height: 200 })
  managed.setReady(true)
  const fire = (type: string, buttons: number) => window.dispatchEvent(new MouseEvent(type, { buttons }))
  const takesPointer = () => managed.container.style.pointerEvents === 'auto'
  fire('pointerdown', 1)
  expect(takesPointer()).toBe(false)
  fire('pointermove', 1)
  expect(takesPointer()).toBe(false)
  fire('pointerup', 0)
  expect(takesPointer()).toBe(true)
  // The release was missed, for example outside the window.
  fire('pointerdown', 1)
  fire('pointermove', 0)
  expect(takesPointer()).toBe(true)
  managed.dispose()
})
