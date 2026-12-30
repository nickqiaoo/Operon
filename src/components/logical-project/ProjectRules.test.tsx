// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { ProjectRules } from './ProjectRules'

let host: HTMLDivElement
let root: Root
let client: QueryClient

const render = async (readOnly = false) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <ProjectRules chatId={4} projectName="Shop" readOnly={readOnly} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}
const button = (label: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === label || b.ariaLabel === label)
const click = (label: string) =>
  act(async () => {
    button(label)!.click()
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
const type = (text: string) =>
  act(async () => {
    const field = host.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  client = new QueryClient()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  client.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const open = async () => {
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="project-rules"]')!.click())
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

it('opens rules.md and saves it against the revision it opened', async () => {
  vi.spyOn(api, 'projectRules').mockResolvedValue({ text: '', revision: 'r0' })
  const text = '## Git\n\nNo pushes.'
  const save = vi.spyOn(api, 'saveProjectRules').mockResolvedValue({ text, revision: 'r1' })
  await render()
  await open()
  expect(host.querySelector('[role="dialog"]')!.textContent).toContain('rules.md')
  await type(text)
  await click('Save')
  expect(save).toHaveBeenCalledWith(4, { text, revision: 'r0' })
  await open()
  expect(host.querySelector('textarea')!.value).toBe(text)
})

it('keeps the draft when the project chat changed the file meanwhile', async () => {
  vi.spyOn(api, 'projectRules').mockResolvedValue({ text: 'Old', revision: 'r0' })
  vi.spyOn(api, 'saveProjectRules').mockRejectedValue(new Error('conflict'))
  await render()
  await open()
  await type('Mine')
  await click('Save')
  expect(host.querySelector('textarea')!.value).toBe('Mine')
  vi.mocked(api.projectRules).mockResolvedValue({ text: 'Theirs', revision: 'r1' })
  await click('Discard and reload')
  expect(host.querySelector('textarea')!.value).toBe('Theirs')
})

it('can be read but not edited in an archived project', async () => {
  vi.spyOn(api, 'projectRules').mockResolvedValue({ text: 'Old', revision: 'r0' })
  await render(true)
  await open()
  expect(host.querySelector('textarea')!.value).toBe('Old')
  expect(host.querySelector('textarea')!.readOnly).toBe(true)
  expect(button('Save')).toBeUndefined()
})
