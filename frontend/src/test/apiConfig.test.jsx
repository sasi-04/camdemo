import { describe, expect, it } from 'vitest'
import {
  buildApiUrl,
  buildWsUrl,
  getApiBaseUrl,
  getAuthApiBaseUrl,
  normalizeApiOrigin,
} from '../config/apiConfig'

describe('apiConfig centralization', () => {
  it('falls back to relative same-origin paths when VITE_API_BASE_URL is unset', () => {
    expect(normalizeApiOrigin('')).toBe('')
    expect(getApiBaseUrl({})).toBe('/api/v1')
    expect(getAuthApiBaseUrl({})).toBe('/api/v1/auth')
    expect(buildApiUrl('/admin/cameras', {})).toBe('/api/v1/admin/cameras')
    expect(buildApiUrl('admin/cameras', {})).toBe('/api/v1/admin/cameras')
    expect(
      buildWsUrl('/api/v1/ws', 'tok+1', {}, { protocol: 'http:', host: 'localhost:5173' }),
    ).toBe('ws://localhost:5173/api/v1/ws?token=tok%2B1')
    expect(
      buildWsUrl('/api/v1/ws', 'abc', {}, { protocol: 'https:', host: 'frontend.example.com' }),
    ).toBe('wss://frontend.example.com/api/v1/ws?token=abc')
  })

  it('normalizes explicit backend origins without duplicating /api/v1', () => {
    expect(normalizeApiOrigin('https://api.example.com/')).toBe('https://api.example.com')
    expect(normalizeApiOrigin('https://api.example.com/api/v1/')).toBe('https://api.example.com')
    expect(normalizeApiOrigin('https://api.example.com/api')).toBe('https://api.example.com')

    const env = { VITE_API_BASE_URL: 'https://api.example.com/api/v1/' }
    expect(getApiBaseUrl(env)).toBe('https://api.example.com/api/v1')
    expect(getAuthApiBaseUrl(env)).toBe('https://api.example.com/api/v1/auth')
    expect(buildApiUrl('/auth/logout', env)).toBe('https://api.example.com/api/v1/auth/logout')
  })

  it('derives wss:// from https:// API origin and honors explicit VITE_WS_BASE_URL', () => {
    expect(
      buildWsUrl(
        '/api/v1/ws',
        'jwt-token',
        { VITE_API_BASE_URL: 'https://api.example.com' },
        { protocol: 'https:', host: 'app.example.com' },
      ),
    ).toBe('wss://api.example.com/api/v1/ws?token=jwt-token')

    expect(
      buildWsUrl(
        '/api/v1/ws',
        'jwt-token',
        {
          VITE_API_BASE_URL: 'https://api.example.com',
          VITE_WS_BASE_URL: 'wss://ws.example.com/',
        },
        { protocol: 'https:', host: 'app.example.com' },
      ),
    ).toBe('wss://ws.example.com/api/v1/ws?token=jwt-token')
  })

  it('blocks insecure ws:// URLs when the frontend page is served over https://', () => {
    expect(() =>
      buildWsUrl(
        '/api/v1/ws',
        'jwt-token',
        { VITE_API_BASE_URL: 'http://backend.example.com:8080' },
        { protocol: 'https:', host: 'app.example.com' },
      ),
    ).toThrow(/Insecure WebSocket URL blocked/i)
  })
})
