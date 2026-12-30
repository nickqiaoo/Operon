// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { screen } from '@testing-library/dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog'

let root: Root
const open = (children: React.ReactNode, onOpenAutoFocus?: (event: Event) => void) =>
  act(async () =>
    root.render(
      <Dialog open>
        <DialogContent onOpenAutoFocus={onOpenAutoFocus}>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Text</DialogDescription>
          {children}
        </DialogContent>
      </Dialog>,
    ),
  )

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

it('focuses itself rather than its first button', async () => {
  await open(
    <>
      <button>Cancel</button>
      <input aria-label="later" />
    </>,
  )
  expect(document.activeElement).toBe(screen.getByRole('dialog'))
})

it('focuses a field that comes first', async () => {
  await open(
    <>
      <input aria-label="name" />
      <button>Save</button>
    </>,
  )
  expect(document.activeElement).toBe(screen.getByLabelText('name'))
})

it('leaves focus to autoFocus or to the caller', async () => {
  await open(
    <>
      <button>Cancel</button>
      <input aria-label="name" autoFocus />
    </>,
  )
  expect(document.activeElement).toBe(screen.getByLabelText('name'))
  await act(async () => root.render(null))
  const place = vi.fn((event: Event) => {
    event.preventDefault()
    screen.getByText('Save').focus()
  })
  await open(
    <>
      <button>Cancel</button>
      <button>Save</button>
    </>,
    place,
  )
  expect(document.activeElement).toBe(screen.getByText('Save'))
})
