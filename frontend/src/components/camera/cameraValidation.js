export function validateCameraHost(raw) {
  const v = String(raw || '').trim()
  if (!v) return 'Enter a camera IPv4 address or hostname.'
  if (/[\\/@\s?:]/.test(v)) {
    return 'Enter only the IPv4 address or hostname (no rtsp://, credentials, port, or spaces).'
  }
  if (/^\d+(\.\d+)+$/.test(v)) {
    const parts = v.split('.')
    if (parts.length !== 4 || parts.some((p) => Number(p) < 0 || Number(p) > 255)) {
      return 'Invalid IPv4 address (each octet must be 0–255).'
    }
    return ''
  }
  if (!/^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/.test(v)) {
    return 'Invalid hostname format.'
  }
  return ''
}

export const AGENT_STATE_META = {
  connected: { label: 'Agent Connected', tone: 'success' },
  discovery_completed: { label: 'Discovery Completed', tone: 'success' },
  no_devices_found: { label: 'No Physical Devices Found', tone: 'warning' },
  discovery_running: { label: 'Device Discovery Running', tone: 'warning' },
  connecting: { label: 'Connecting', tone: 'warning' },
  disconnected: { label: 'Agent Disconnected', tone: 'neutral' },
  auth_failed: { label: 'Authentication Failed', tone: 'error' },
  error: { label: 'Camera Connection Error', tone: 'error' },
}

export const AUTH_STATUS_META = {
  authenticated: { label: 'Authenticated', tone: 'success' },
  unauthenticated: { label: 'No Auth Required', tone: 'neutral' },
  auth_required: { label: 'Credentials Required', tone: 'warning' },
  auth_failed: { label: 'Auth Failed', tone: 'error' },
  unknown: { label: 'Unverified', tone: 'neutral' },
}

export function formatShortTime(ts) {
  if (!ts) return 'Never'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleTimeString()
}

export function formatProfileLabel(prof) {
  const parts = [prof.name || prof.token]
  if (prof.encoding) parts.push(prof.encoding)
  if (prof.resolution) parts.push(prof.resolution)
  if (prof.fps != null) parts.push(`${prof.fps} fps`)
  return parts.join(' · ')
}
