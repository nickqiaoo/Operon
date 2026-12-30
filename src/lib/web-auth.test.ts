import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// web-auth talks to browser globals but only from inside its functions, so a few
// hand-rolled stubs are enough (the repo's vitest environment is `node`).

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  clear(): void {
    this.map.clear()
  }
}

interface LocationStub {
  origin: string
  pathname: string
  search: string
  href: string
}

interface Stubs {
  local: MemoryStorage
  session: MemoryStorage
  location: LocationStub
  replaceState: ReturnType<typeof vi.fn>
}

let stubs: Stubs

function installBrowserStubs(): Stubs {
  const local = new MemoryStorage()
  const session = new MemoryStorage()
  const location: LocationStub = {
    origin: 'https://app.operon.teslawrap.top',
    pathname: '/',
    search: '',
    href: 'https://app.operon.teslawrap.top/',
  }
  const replaceState = vi.fn()

  vi.stubGlobal('localStorage', local)
  vi.stubGlobal('sessionStorage', session)
  vi.stubGlobal('window', {
    location,
    history: { replaceState },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })

  return { local, session, location, replaceState }
}

async function importWebAuth() {
  return import('./web-auth')
}

beforeEach(() => {
  vi.resetModules()
  stubs = installBrowserStubs()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('brokerNodeIdOf', () => {
  it('reads the machine a Broker tunnel URL goes to', async () => {
    const { brokerNodeIdOf } = await importWebAuth()
    expect(brokerNodeIdOf('https://broker.example/u/user-1/n/node-b/api/projects')).toBe('node-b')
    expect(brokerNodeIdOf('https://broker.example/u/user-1/n/node%3Ab/api')).toBe('node:b')
    expect(brokerNodeIdOf('https://broker.example/auth/nodes')).toBeNull()
    expect(brokerNodeIdOf('not a url')).toBeNull()
  })
})

describe('machine list failures', () => {
  beforeEach(() => {
    const claims = btoa(JSON.stringify({ sub: 'test-user', exp: Math.floor(Date.now() / 1000) + 3600 }))
    stubs.local.setItem('operon.web.access', `header.${claims}.signature`)
  })

  it('only returns an empty machine list after a successful response', async () => {
    const { fetchNodes } = await importWebAuth()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('[]')))
    expect(await fetchNodes()).toEqual({ ok: true, nodes: [] })
  })

  it('reports a network failure and recovers on retry', async () => {
    const { fetchNodes } = await importWebAuth()
    const nodes = [{ nodeId: 'machine', label: 'Mac', online: true, revoked: false }]
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Load failed'))
        .mockResolvedValueOnce(new Response(JSON.stringify(nodes))),
    )
    expect(await fetchNodes()).toEqual({ ok: false, message: expect.stringContaining('network or VPN') })
    expect(await fetchNodes()).toEqual({ ok: true, nodes })
  })

  it('reports a timeout when the machine list request exceeds its deadline', async () => {
    const { fetchNodes } = await importWebAuth()
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
              once: true,
            })
          }),
      ),
    )
    const result = fetchNodes()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await result).toEqual({ ok: false, message: expect.stringContaining('timed out') })
  })

  it.each([401, 503])('does not turn HTTP %s into an empty list', async (status) => {
    const { fetchNodes } = await importWebAuth()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status })))
    expect(await fetchNodes()).toEqual({ ok: false, message: expect.any(String) })
  })

  it('reports failed authentication instead of claiming there are no machines', async () => {
    const { fetchNodes } = await importWebAuth()
    stubs.local.clear()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Load failed')))
    expect(await fetchNodes()).toEqual({ ok: false, message: expect.stringContaining('sign-in') })
  })
})

describe('PKCE verifier storage', () => {
  it('keeps the iOS system session bound to its challenge if shared storage changes', async () => {
    const native = await import('./native')
    vi.spyOn(native, 'isNativeApp').mockReturnValue(true)
    let challenge = ''
    vi.spyOn(native, 'nativeAuthenticate').mockImplementation(async (url) => {
      challenge = new URL(url, stubs.location.origin).searchParams.get('code_challenge') ?? ''
      stubs.local.setItem('operon.web.pkce', 'different-attempt')
      stubs.session.clear()
      return { kind: 'url', url: 'operon://auth/callback?code=one-time-code' }
    })
    const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ access: 'tok' })))
    vi.stubGlobal('fetch', request)
    const { login } = await importWebAuth()
    await login('github')
    expect(request).toHaveBeenCalledTimes(1)
    const body = JSON.parse(request.mock.calls[0][1].body) as { code_verifier: string }
    const { createHash } = await import('node:crypto')
    expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(challenge)
    expect(stubs.local.getItem('operon.web.pkce')).toBe('different-attempt')
  })

  it('does not leave an iOS verifier behind when the sheet is dismissed', async () => {
    const native = await import('./native')
    vi.spyOn(native, 'isNativeApp').mockReturnValue(true)
    vi.spyOn(native, 'nativeAuthenticate').mockResolvedValue({ kind: 'cancelled' })
    const { login } = await importWebAuth()
    await login('apple')
    expect(stubs.local.getItem('operon.web.pkce')).toBeNull()
    expect(stubs.session.getItem('operon.web.pkce')).toBeNull()
  })

  it('stores the verifier before opening the native browser fallback', async () => {
    const native = await import('./native')
    vi.spyOn(native, 'isNativeApp').mockReturnValue(true)
    vi.spyOn(native, 'nativeAuthenticate').mockResolvedValue({ kind: 'unavailable' })
    const open = vi.fn(async () => {
      expect(stubs.local.getItem('operon.web.pkce')).toBeTruthy()
    })
    vi.doMock('@capacitor/browser', () => ({ Browser: { open } }))
    try {
      const { login } = await importWebAuth()
      await login('github')
      expect(open).toHaveBeenCalledTimes(1)
    } finally {
      vi.doUnmock('@capacitor/browser')
    }
  })

  it('survives the sessionStorage wipe an installed PWA takes across the OAuth round-trip', async () => {
    const { login, handleCallback } = await importWebAuth()

    await login('github')
    const verifier = stubs.local.getItem('operon.web.pkce')
    expect(verifier).toBeTruthy()

    // iOS hands the cross-origin authorize URL to Safari and reloads the PWA
    // from start_url when the callback returns — sessionStorage does not survive
    // that, which is exactly what used to break sign-in.
    stubs.session.clear()
    stubs.location.pathname = '/auth/callback'
    stubs.location.search = '?code=one-time-code'

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ access: 'signed.jwt.token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await handleCallback()

    expect(result).toEqual({ ok: true })
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      code: string
      code_verifier: string
    }
    expect(body.code).toBe('one-time-code')
    expect(body.code_verifier).toBe(verifier)
    expect(stubs.local.getItem('operon.web.access')).toBe('signed.jwt.token')
  })

  it('is single-use — cleared once the code is exchanged', async () => {
    const { login, handleCallback } = await importWebAuth()

    await login('github')
    stubs.location.pathname = '/auth/callback'
    stubs.location.search = '?code=one-time-code'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ access: 'tok' }), { status: 200 })))

    await handleCallback()

    expect(stubs.local.getItem('operon.web.pkce')).toBeNull()
    expect(stubs.session.getItem('operon.web.pkce')).toBeNull()
  })
})

describe('handleCallback', () => {
  beforeEach(() => {
    stubs.location.pathname = '/auth/callback'
  })

  it('explains an expired sign-in instead of bouncing silently to the login page', async () => {
    const { handleCallback } = await importWebAuth()
    stubs.location.search = '?code=stale-code'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'invalid or expired code' }), { status: 400 })),
    )

    const result = await handleCallback()

    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toMatch(/expired/i)
  })

  it('surfaces the broker error when GitHub itself failed', async () => {
    const { handleCallback } = await importWebAuth()
    stubs.location.search = '?error=github_timeout&message=GitHub%20took%20too%20long'

    const result = await handleCallback()

    expect(result).toEqual({ ok: false, reason: 'GitHub took too long' })
  })

  it('always clears the callback URL so a reload cannot replay a consumed code', async () => {
    const { handleCallback } = await importWebAuth()
    stubs.location.search = '?code=stale-code'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 400 })))

    await handleCallback()

    expect(stubs.replaceState).toHaveBeenCalledWith({}, '', '/')
  })

  it('reports an unreachable broker rather than failing as a bad login', async () => {
    const { handleCallback } = await importWebAuth()
    stubs.location.search = '?code=some-code'
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network request failed')))

    const result = await handleCallback()

    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toMatch(/connection/i)
  })
})

it('keeps desktop Web routing private to the tab without persisting a default machine', async () => {
  const auth = await importWebAuth()
  auth.setSelectedNode('phone', 'Mobile')
  auth.setDocumentNode({ nodeId: 'air', label: 'Air' })
  auth.setSelectedNode('other', 'Other tab')
  expect(auth.getSelectedNodeId()).toBe('air')
  expect(auth.getSelectedNodeLabel()).toBe('Air')
  vi.resetModules()
  expect((await importWebAuth()).getSelectedNodeId()).toBe('other')
})
