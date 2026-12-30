// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen } from '@testing-library/dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ContextMenu } from './context-menu'
import { DropdownMenuItem } from './dropdown-menu'

let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Element.prototype.scrollIntoView = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

it('opens at the pointer, runs an item and closes', async () => {
  const remove = vi.fn()
  await act(async () =>
    root.render(
      <ContextMenu menu={<DropdownMenuItem onSelect={remove}>Delete</DropdownMenuItem>}>
        <button>Row</button>
      </ContextMenu>,
    ),
  )
  expect(screen.queryByRole('menuitem')).toBeNull()
  const row = screen.getByText('Row')
  await act(async () => {
    expect(fireEvent.contextMenu(row, { clientX: 40, clientY: 60 })).toBe(false)
  })
  const anchor = document.querySelector<HTMLElement>('body > span.size-0')!
  expect([anchor.style.left, anchor.style.top]).toEqual(['40px', '60px'])
  expect(row.parentElement!.hasAttribute('data-open')).toBe(true)
  await act(async () => fireEvent.click(screen.getByText('Delete')))
  expect(remove).toHaveBeenCalledOnce()
  expect(screen.queryByRole('menuitem')).toBeNull()
  expect(row.parentElement!.hasAttribute('data-open')).toBe(false)
})
