import { Bus, Camera, FileBarChart2, LayoutDashboard, Route, ScanEye, User } from 'lucide-react'

export const INSPECTOR_NAV_GROUPS = [
  {
    id: 'dashboard',
    label: 'DASHBOARD',
    items: [
      ['overview', 'My Dashboard', LayoutDashboard],
    ],
  },
  {
    id: 'operations',
    label: 'ASSIGNED FLEET',
    items: [
      ['routes', 'My Routes', Route],
      ['buses', 'My Buses', Bus],
      ['cameras', 'My Cameras', Camera],
      ['feds-status', 'FEDS Status', ScanEye],
      ['reports', 'Reports', FileBarChart2],
    ],
  },
  {
    id: 'administration',
    label: 'ACCOUNT',
    items: [
      ['profile', 'My Profile', User],
    ],
  },
]

export const INSPECTOR_ROUTE_MAP = {
  overview: { section: 'overview', cameraView: 'grid' },
  routes: { section: 'routes', cameraView: 'grid' },
  'my-routes': { section: 'routes', cameraView: 'grid' },
  buses: { section: 'buses', cameraView: 'grid' },
  'my-buses': { section: 'buses', cameraView: 'grid' },
  fleet: { section: 'buses', cameraView: 'grid' },
  cameras: { section: 'cameras', cameraView: 'grid' },
  'my-cameras': { section: 'cameras', cameraView: 'grid' },
  configuration: { section: 'cameras', cameraView: 'parameters' },
  'feds-status': { section: 'feds-status', cameraView: 'grid' },
  feds: { section: 'feds-status', cameraView: 'grid' },
  reports: { section: 'reports', cameraView: 'grid' },
  history: { section: 'reports', cameraView: 'grid' },
  profile: { section: 'profile', cameraView: 'grid' },
  settings: { section: 'profile', cameraView: 'grid' },
}

export function resolveInspectorSection(pathname = window.location.pathname) {
  const seg = String(pathname || '').replace(/^\/+|\/+$/g, '').toLowerCase()
  if (!seg) return { section: 'overview', cameraView: 'grid' }
  return INSPECTOR_ROUTE_MAP[seg] || { section: 'overview', cameraView: 'grid' }
}

export function getInspectorPageTitle(section, cameraView = 'grid') {
  if (section === 'routes') return 'My Routes'
  if (section === 'buses') return 'My Buses'
  if (section === 'cameras') return cameraView === 'parameters' ? 'Camera Parameters' : 'My Cameras'
  if (section === 'feds-status') return 'FEDS Status'
  if (section === 'reports') return 'Reports'
  if (section === 'profile') return 'My Profile'
  return 'My Dashboard'
}

export function formatSourceType(sourceType) {
  const s = String(sourceType || 'usb').toLowerCase()
  if (s === 'integrated') return 'Integrated'
  if (s === 'ip_onvif') return 'IP / ONVIF'
  if (s === 'ip_rtsp') return 'IP / RTSP'
  return 'USB'
}

export function formatHeartbeat(ts) {
  if (!ts) return 'Never'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return String(ts)
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function isCameraTrulyOnline(camera, liveStatus = null) {
  const hb = liveStatus?.last_heartbeat_at ?? camera?.last_heartbeat_at
  const onlineFlag = liveStatus?.is_online ?? camera?.is_online
  if (onlineFlag !== true) return false
  if (camera?.transport_mode === 'relay') {
    return Boolean(hb)
  }
  return true
}

export function isAdminStreaming(camera, streamMap = {}) {
  const entry = streamMap[Number(camera?.camera_id)]
  if (entry?.streamStartedByAdmin) return true
  return Boolean(camera?.stream_started_by_admin || camera?.stream_health?.stream_started_by_admin)
}
