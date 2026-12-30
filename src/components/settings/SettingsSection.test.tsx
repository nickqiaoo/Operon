// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { screen } from '@testing-library/dom'
import { expect, it } from 'vitest'
import { Switch } from '@/components/ui/switch'
import { SettingsRow, SettingsSection } from './SettingsSection'

it('names a switch after its section or row, unless it has a name', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () =>
    root.render(
      <SettingsSection title="Browser use" action={<Switch />}>
        <SettingsRow title="Ask first" control={<Switch />} />
        <SettingsRow title="Row" control={<Switch aria-label="Own name" />} />
      </SettingsSection>,
    ),
  )
  for (const name of ['Browser use', 'Ask first', 'Own name']) expect(screen.getByRole('switch', { name })).toBeTruthy()
  await act(async () => root.unmount())
})
