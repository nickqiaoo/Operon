// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api-client'

type Login = { isInstalled: boolean; isAuthenticated: boolean }
const state = vi.hoisted(() => ({
  machines: [] as { nodeId?: string; label: string; online: boolean }[],
  discovering: false,
  logins: {} as Record<string, () => Promise<Login>>,
}))
vi.mock('@/components/coordinator/Directory', () => ({
  useDirectoryMachines: () => ({ machines: state.machines, discovering: state.discovering }),
}))
vi.mock('@/lib/chat-api-context', async (original) => ({
  ...(await original<typeof import('@/lib/chat-api-context')>()),
  apiOn: (nodeId?: string) => ({ reviewStatus: () => state.logins[nodeId ?? 'here']() }),
}))

import { useCodeReviewStore } from '@/stores/code-review-store'
import { useReviewMachine } from './use-review-machine'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const signedIn = async (): Promise<Login> => ({ isInstalled: true, isAuthenticated: true })
const signedOut = async (): Promise<Login> => ({ isInstalled: true, isAuthenticated: false })
const never = () => new Promise<Login>(() => {})

beforeEach(() => {
  state.machines = [
    { label: 'Studio', online: true },
    { nodeId: 'b', label: 'Laptop', online: true },
    { nodeId: 'c', label: 'Mini', online: true },
  ]
  state.discovering = false
  useCodeReviewStore.setState({ machine: undefined })
})

async function read() {
  let result!: ReturnType<typeof useReviewMachine>
  const Probe = () => {
    result = useReviewMachine(true)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}>
        <Probe />
      </QueryClientProvider>,
    ),
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  await act(async () => root.unmount())
  return result
}

it('takes the first machine whose gh is signed in', async () => {
  state.logins = { here: signedOut, b: signedIn, c: signedIn }
  const { found, machines } = await read()
  expect(found?.label).toBe('Laptop')
  expect(machines.map((m) => m.state)).toEqual(['signed-out', 'signed-in', 'signed-in'])
})

it('waits for the ones before it, so the page does not jump from one machine to another', async () => {
  state.logins = { here: never, b: signedIn, c: signedIn }
  const { found, asking } = await read()
  expect(found).toBeUndefined()
  expect(asking).toBe(true)
})

it('prefers the machine picked before, and waits for it to be discovered', async () => {
  useCodeReviewStore.setState({ machine: 'c' })
  state.logins = { here: signedIn, b: signedIn, c: signedIn }
  expect((await read()).found?.label).toBe('Mini')
  state.machines = state.machines.slice(0, 1)
  state.discovering = true
  const { found, asking } = await read()
  expect(found).toBeUndefined()
  expect(asking).toBe(true)
})

it('passes over a picked machine that is offline', async () => {
  useCodeReviewStore.setState({ machine: 'c' })
  state.machines[2].online = false
  state.logins = { here: signedIn, b: signedIn, c: never }
  expect((await read()).found?.label).toBe('Studio')
})

it('says what is missing when none will do', async () => {
  state.machines = state.machines.slice(0, 2)
  state.logins = {
    here: async () => {
      throw new ApiError(404, 'Not found')
    },
    b: async () => ({ isInstalled: false, isAuthenticated: false }),
  }
  const { found, asking, fallback, machines } = await read()
  expect(found).toBeUndefined()
  expect(asking).toBe(false)
  expect(machines.map((m) => m.state)).toEqual(['outdated', 'not-installed'])
  expect(fallback?.label).toBe('Studio')
})
