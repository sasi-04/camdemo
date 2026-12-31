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

/**
 * Merge camera telemetry from GET /api/v1/camera/my-cameras with fleet hierarchy
 * metadata (bus_id, route_id, is_feds_selected) from GET /api/v1/inspector/overview.
 * Never fabricates IDs, selections, or statuses — only combines real backend fields.
 */
export function enrichInspectorCameras(cameras = [], overviewCameras = [], assignedBuses = []) {
  const overviewById = new Map(
    (overviewCameras || []).map((c) => [Number(c.camera_id), c]),
  )
  const busByCode = new Map(
    (assignedBuses || []).map((b) => [String(b.bus_id), b]),
  )
  const busByPk = new Map(
    (assignedBuses || []).map((b) => [Number(b.bus_pk), b]),
  )
  return (cameras || []).map((cam) => {
    const cid = Number(cam.camera_id)
    const ov = overviewById.get(cid)
    const busId = cam.bus_id || ov?.bus_id || null
    const busObj = (cam.bus_pk != null ? busByPk.get(Number(cam.bus_pk)) : null)
      || (busId ? busByCode.get(String(busId)) : null)
      || null
    const routeId = cam.route_id || busObj?.current_route_id || null
    const busFedsSelected = busObj && busObj.feds_camera_id != null
      ? Number(busObj.feds_camera_id) === cid
      : null
    const isFedsSelected = Boolean(
      cam.is_feds_selected === true
      || ov?.is_feds_selected === true
      || busFedsSelected === true,
    )
    return {
      ...cam,
      bus_id: busId,
      bus_pk: cam.bus_pk ?? busObj?.bus_pk ?? null,
      route_id: routeId,
      lifecycle_status: cam.lifecycle_status || ov?.lifecycle_status || 'ACTIVE',
      is_feds_selected: isFedsSelected,
    }
  })
}

export function getBusCameras(cameras = [], bus = null) {
  if (!bus) return []
  return (cameras || []).filter((c) => (
    (bus.bus_pk != null && c.bus_pk != null && Number(c.bus_pk) === Number(bus.bus_pk))
    || (bus.bus_id && c.bus_id && String(c.bus_id) === String(bus.bus_id))
  ))
}

/**
 * Partition a bus's assigned cameras into:
 * - fedsCamera: explicitly selected by Admin (NEVER auto-selected)
 * - otherCameras: remaining assigned cameras on that bus
 */
export function partitionBusCameras(cameras = [], bus = null) {
  const busCams = getBusCameras(cameras, bus)
  const selectedId = bus?.feds_camera_id != null ? Number(bus.feds_camera_id) : null
  const fedsCamera = busCams.find((c) => (
    (selectedId != null && Number(c.camera_id) === selectedId)
    || c.is_feds_selected === true
  )) || null
  const otherCameras = busCams
    .filter((c) => !fedsCamera || Number(c.camera_id) !== Number(fedsCamera.camera_id))
    .sort((a, b) => Number(a.camera_id) - Number(b.camera_id))
  return {
    allCameras: fedsCamera ? [fedsCamera, ...otherCameras] : otherCameras,
    fedsCamera,
    otherCameras,
    hasAdminSelection: Boolean(selectedId != null || bus?.feds_camera_name),
  }
}

export function sortCamerasFedsFirst(cameras = []) {
  return [...(cameras || [])].sort((a, b) => {
    const af = a.is_feds_selected ? 0 : 1
    const bf = b.is_feds_selected ? 0 : 1
    if (af !== bf) return af - bf
    const ab = String(a.bus_id || '')
    const bb = String(b.bus_id || '')
    if (ab !== bb) return ab.localeCompare(bb)
    return Number(a.camera_id) - Number(b.camera_id)
  })
}

export function getCompatibilitySummary(camera) {
  const caps = camera?.hardware_capabilities
  if (!caps || typeof caps !== 'object') return 'Not reported'
  const controls = caps.controls && typeof caps.controls === 'object' ? caps.controls : caps
  const entries = Object.values(controls).filter((v) => v && typeof v === 'object' && 'supported' in v)
  if (entries.length === 0) {
    return Object.keys(caps).length > 0 ? 'Profile reported' : 'Not reported'
  }
  const supportedCount = entries.filter((v) => v.supported === true).length
  return `${supportedCount}/${entries.length} controls supported`
}
