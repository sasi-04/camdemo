const API_PREFIX = '/api/v1'

function stripTrailingSlashes(value) {
  return String(value || '').trim().replace(/\/+$/, '')
}

/**
 * Normalize an explicit backend origin such as:
 *   "https://api.example.com"        -> "https://api.example.com"
 *   "https://api.example.com/"       -> "https://api.example.com"
 *   "https://api.example.com/api/v1" -> "https://api.example.com"
 *   ""                               -> "" (same-origin fallback)
 */
export function normalizeApiOrigin(raw) {
  const cleaned = stripTrailingSlashes(raw)
  if (!cleaned) return ''
  return cleaned.replace(/\/api(?:\/v1)?$/i, '')
}

export function getApiOrigin(env = import.meta.env) {
  return normalizeApiOrigin(env?.VITE_API_BASE_URL)
}

export function getApiBaseUrl(env = import.meta.env) {
  const origin = getApiOrigin(env)
  return origin ? `${origin}${API_PREFIX}` : API_PREFIX
}

export function getAuthApiBaseUrl(env = import.meta.env) {
  return `${getApiBaseUrl(env)}/auth`
}

export const API_BASE_URL = getApiBaseUrl()
export const AUTH_API_BASE_URL = getAuthApiBaseUrl()

export function buildApiUrl(endpoint, env = import.meta.env) {
  const path = String(endpoint || '')
  return `${getApiBaseUrl(env)}${path.startsWith('/') ? path : `/${path}`}`
}

function toWsOrigin(rawOrigin) {
  const cleaned = stripTrailingSlashes(rawOrigin).replace(/\/api(?:\/v1)?$/i, '')
  if (!cleaned) return ''
  if (cleaned.startsWith('wss://') || cleaned.startsWith('ws://')) return cleaned
  if (cleaned.startsWith('https://')) return `wss://${cleaned.slice('https://'.length)}`
  if (cleaned.startsWith('http://')) return `ws://${cleaned.slice('http://'.length)}`
  return ''
}

export function buildWsUrl(path, token = '', env = import.meta.env, locationObj = typeof window !== 'undefined' ? window.location : null) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const explicitWs = toWsOrigin(env?.VITE_WS_BASE_URL)
  const derivedFromApi = toWsOrigin(env?.VITE_API_BASE_URL)

  let wsOrigin = explicitWs || derivedFromApi
  if (!wsOrigin && locationObj) {
    const proto = locationObj.protocol === 'https:' ? 'wss:' : 'ws:'
    wsOrigin = `${proto}//${locationObj.host}`
  }

  if (locationObj?.protocol === 'https:' && wsOrigin.startsWith('ws://')) {
    throw new Error('Insecure WebSocket URL blocked on HTTPS origin. Configure an https:// or wss:// backend URL.')
  }

  const query = token ? `?token=${encodeURIComponent(token)}` : ''
  return `${wsOrigin}${normalizedPath}${query}`
}

export function buildCameraStreamWsUrl(cameraId, token = '', env = import.meta.env, locationObj = typeof window !== 'undefined' ? window.location : null) {
  return buildWsUrl(`/api/v1/camera/${encodeURIComponent(String(cameraId))}/stream-ws`, token, env, locationObj)
}
