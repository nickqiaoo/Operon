// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import type { BotAvatarId } from '@shared/bot-avatars'
import { BotAvatarPicker } from './BotAvatarPicker'

function Form() {
  const [value, setValue] = useState<BotAvatarId>('fox')
  return <BotAvatarPicker value={value} onChange={setValue} />
}

it('keeps each selection when changing the other part and reopening the picker', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const click = async (selector: string) =>
    act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
  const avatar = () => host.querySelector('svg')?.getAttribute('data-bot-avatar')
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          <Form />
        </IntlProvider>,
      ),
    )
    await click('[aria-label="Choose avatar"]')
    await click('[aria-label="Bear"]')
    expect(avatar()).toBe('bear:smile')
    await click('[aria-label="Stars"]')
    expect(avatar()).toBe('bear:stars')
    await click('[aria-label="Fox"]')
    expect(avatar()).toBe('fox:stars')
    await act(async () =>
      Array.from(document.querySelectorAll('button'))
        .find((b) => b.textContent === 'Done')!
        .click(),
    )
    expect(document.querySelector('[aria-pressed]')).toBeNull()
    await click('[aria-label="Choose avatar"]')
    expect(
      Array.from(document.querySelectorAll('[aria-pressed="true"]'), (el) => el.getAttribute('aria-label')),
    ).toEqual(['Fox', 'Stars'])
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
