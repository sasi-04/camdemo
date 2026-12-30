import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { apiRequest, resetAuthSessionState } from '../services/apiService'
import { buildWsUrl } from '../config/apiConfig'

describe('API & Auth Security Client Behavior', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    sessionStorage.clear()
    resetAuthSessionState()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('deduplicates concurrent 401 refreshes into a single /auth/refresh call and retries both requests', async () => {
    sessionStorage.setItem('access_token', 'expired-access')
    sessionStorage.setItem('refresh_token', 'valid-refresh-1')

    let refreshCalls = 0
    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      if (String(url).endsWith('/auth/refresh')) {
        refreshCalls += 1
        await new Promise((r) => setTimeout(r, 25))
        return new Response(
          JSON.stringify({ access_token: 'fresh-access-2', refresh_token: 'valid-refresh-2' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (opts?.headers?.Authorization === 'Bearer expired-access') {
        return new Response(JSON.stringify({ detail: 'Expired' }), { status: 401 })
      }
      return new Response(JSON.stringify({ ok: true, endpoint: String(url) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const [a, b] = await Promise.all([apiRequest('/a'), apiRequest('/b')])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    expect(refreshCalls).toBe(1)
    expect(sessionStorage.getItem('access_token')).toBe('fresh-access-2')
    expect(sessionStorage.getItem('refresh_token')).toBe('valid-refresh-2')
  })

  it('clears session and dispatches auth-expired on refresh failure without infinite loop', async () => {
    sessionStorage.setItem('access_token', 'expired-access')
    sessionStorage.setItem('refresh_token', 'revoked-refresh')

    const expiredListener = vi.fn()
    window.addEventListener('auth-expired', expiredListener)

    let refreshCalls = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).endsWith('/auth/refresh')) {
        refreshCalls += 1
        return new Response(JSON.stringify({ detail: 'Revoked' }), { status: 401 })
      }
      return new Response(JSON.stringify({ detail: 'Expired' }), { status: 401 })
    })

    await expect(apiRequest('/protected')).rejects.toThrow(/session has expired/i)
    expect(refreshCalls).toBe(1)
    expect(sessionStorage.getItem('access_token')).toBeNull()
    expect(expiredListener).toHaveBeenCalledTimes(1)
    window.removeEventListener('auth-expired', expiredListener)
  })

  it('does not resurrect cleared session if logout occurs while refresh is in flight', async () => {
    sessionStorage.setItem('access_token', 'expired-access')
    sessionStorage.setItem('refresh_token', 'valid-refresh')

    let resolveRefresh
    const refreshDeferred = new Promise((res) => {
      resolveRefresh = res
    })

    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).endsWith('/auth/refresh')) {
        await refreshDeferred
        return new Response(
          JSON.stringify({ access_token: 'late-access', refresh_token: 'late-refresh' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ detail: 'Expired' }), { status: 401 })
    })

    const reqPromise = apiRequest('/protected')
    // Simulate user clicking Logout while /auth/refresh is still pending
    await Promise.resolve()
    resetAuthSessionState()
    sessionStorage.clear()

    resolveRefresh()
    await expect(reqPromise).rejects.toThrow(/session has expired/i)
    expect(sessionStorage.getItem('access_token')).toBeNull()
    expect(sessionStorage.getItem('refresh_token')).toBeNull()
  })

  it('attempts refresh when access_token is missing but refresh_token is present', async () => {
    sessionStorage.setItem('refresh_token', 'valid-refresh-only')
    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      if (String(url).endsWith('/auth/refresh')) {
        return new Response(
          JSON.stringify({ access_token: 'restored-access', refresh_token: 'rotated-refresh' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      expect(opts?.headers?.Authorization).toBe('Bearer restored-access')
      return new Response(JSON.stringify({ restored: true }), { status: 200 })
    })

    const data = await apiRequest('/me')
    expect(data.restored).toBe(true)
  })

  it('expires session cleanly on 403 account deactivated', async () => {
    sessionStorage.setItem('access_token', 'active-token')
    const expiredListener = vi.fn()
    window.addEventListener('auth-expired', expiredListener)

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ detail: 'User account is deactivated' }), { status: 403 }),
    )

    await expect(apiRequest('/camera/my-cameras')).rejects.toThrow(/deactivated/i)
    expect(sessionStorage.getItem('access_token')).toBeNull()
    expect(expiredListener).toHaveBeenCalledTimes(1)
    window.removeEventListener('auth-expired', expiredListener)
  })

  it('blocks insecure ws:// URLs when loaded on an https:// origin', () => {
    expect(() =>
      buildWsUrl('/api/v1/ws', 'tok', { VITE_WS_BASE_URL: 'ws://insecure.example.com' }, { protocol: 'https:', host: 'app.example.com' }),
    ).toThrow(/insecure websocket/i)
  })
})
