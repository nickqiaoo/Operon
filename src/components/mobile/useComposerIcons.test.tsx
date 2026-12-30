// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { mentionIcon } from '../editor/components/MentionPopup'
import { useComposerIcons } from './useComposerIcons'

const canvas =
  'data:image/svg+xml;base64,' +
  readFileSync('server/src/builtin-plugins/canvas-workflow/assets/logo.svg').toString('base64')

it('keeps the desktop Canvas logo paired with its plugin across filtering and workspace changes', async () => {
  const decode = vi.fn()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode = decode
    },
  )
  // Record the input drawn to each bitmap. WebKit does the actual rasterization.
  const drawn = new WeakMap<HTMLCanvasElement, string>()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { drawImage: (image: HTMLImageElement) => drawn.set(this, image.src) } as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
    return drawn.get(this)!
  })
  const root = createRoot(document.createElement('div'))
  const key = 'app:plugin:canvas-workflow'
  let result: Record<string, string> = {}
  function Composer({ art }: { art: Record<string, ReactElement> }) {
    const { images, holder } = useComposerIcons(art)
    result = images
    return holder
  }
  const plugin = (appIcon: string) =>
    mentionIcon({
      kind: 'plugin',
      path: 'plugin:canvas-workflow',
      name: 'Canvas Workflows',
      isDirectory: false,
      appIcon,
    })
  try {
    await act(async () =>
      root.render(
        <Composer
          art={{
            missing: <span />,
            nested: (
              <svg>
                <svg />
              </svg>
            ),
            skill: <svg />,
            [key]: plugin(canvas),
          }}
        />,
      ),
    )
    expect(result[key]).toBe(canvas)
    expect(result.missing).toBeUndefined()
    expect(result.skill).toMatch(/^data:image\/svg/)
    await act(async () => root.render(<Composer art={{ [key]: plugin(canvas) }} />))
    expect(result).toEqual({ [key]: canvas })
    expect(decode).toHaveBeenCalledTimes(3)
    const updated = 'data:image/png;base64,AA=='
    await act(async () => root.render(<Composer art={{ [key]: plugin(updated) }} />))
    expect(result[key]).toBe(updated)
    expect(decode).toHaveBeenCalledTimes(4)
  } finally {
    act(() => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
