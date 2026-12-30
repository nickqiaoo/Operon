// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ current: {} as { label?: string; shortName?: string; unreachable: boolean } }))
vi.mock('@/lib/machine-reachability', () => ({ useRemoteMachine: () => remote.current }))

const { RemotePlace, SshPlace } = await import('./ComposerPlace')

let container: HTMLDivElement
let root: Root
const render = (node: React.ReactNode) => act(() => root.render(<IntlProvider locale="en">{node}</IntlProvider>))
const place = () => container.querySelector('[role=img]')

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('RemotePlace', () => {
  it('shows the short name, and the whole one to whoever asks', () => {
    remote.current = { label: 'nickdeMac-mini.local', shortName: 'Mac mini', unreachable: false }
    render(<RemotePlace nodeId="n1" />)
    expect(container.textContent).toBe('Mac mini')
    expect(place()?.getAttribute('aria-label')).toBe('nickdeMac-mini.local · Remote')
  })

  it('says offline in words that do not fold away with the name', () => {
    remote.current = { label: 'nickdeMac-mini.local', shortName: 'Mac mini', unreachable: true }
    render(<RemotePlace nodeId="n1" />)
    expect(container.textContent).toBe('Mac miniOffline')
    expect(place()?.className).toContain('text-status-warn')
    const [name, offline] = [...place()!.querySelectorAll('span')]
    expect(name.className).toContain('group-data-[icon-only=true]/place:hidden')
    expect(offline.className).not.toContain('hidden')
  })

  it('has something to show before the machine list loads', () => {
    remote.current = { unreachable: false }
    render(<RemotePlace nodeId="n1" />)
    expect(container.textContent).toBe('Another machine')
  })
})

it('names the SSH host', () => {
  render(<SshPlace environment={{ id: 'e1', name: 'build-box' }} />)
  expect(container.textContent).toBe('build-box')
  expect(place()?.getAttribute('aria-label')).toBe('build-box · SSH')
})
