import { FileBarChart2, Route, User } from 'lucide-react'

export const INSPECTOR_NAV_GROUPS = [
  {
    id: 'assigned-fleet',
    label: 'ASSIGNED FLEET',
    items: [
      ['routes', 'My Routes', Route],
    ],
  },
  {
    id: 'reporting',
    label: 'REPORTING',
    items: [
      ['reports', 'Reports', FileBarChart2],
    ],
  },
  {
    id: 'account',
    label: 'ACCOUNT',
    items: [
      ['profile', 'My Profile', User],
    ],
  },
]

function safeDecode(seg) {
  try {
    return decodeURIComponent(seg)
  } catch {
    return seg
  }
}

export function buildInspectorPath({ view = 'routes', routeId = null, busId = null, cameraId = null } = {}) {
  if (view === 'reports') return '/reports'
  if (view === 'profile') return '/profile'
  if (view === 'camera' && routeId != null && busId != null && cameraId != null) {
    return `/my-routes/${encodeURIComponent(String(routeId))}/buses/${encodeURIComponent(String(busId))}/cameras/${encodeURIComponent(String(cameraId))}`
  }
  if (view === 'bus' && routeId != null && busId != null) {
    return `/my-routes/${encodeURIComponent(String(routeId))}/buses/${encodeURIComponent(String(busId))}`
  }
  if (view === 'route' && routeId != null) {
    return `/my-routes/${encodeURIComponent(String(routeId))}`
  }
  return '/my-routes'
}

/**
 * Parse nested URL paths for the Inspector hierarchy:
 *   /my-routes
 *   /my-routes/:routeId
 *   /my-routes/:routeId/buses/:busId
 *   /my-routes/:routeId/buses/:busId/cameras/:cameraId
 *   /reports  (/history alias)
 *   /profile  (/settings alias)
 * Legacy standalone pages (/overview, /my-buses, /my-cameras, /feds-status)
 * and unauthorized Admin/SA routes cleanly resolve back to My Routes.
 */
export function resolveInspectorSection(pathname = window.location.pathname) {
  const clean = String(pathname || '').replace(/^\/+|\/+$/g, '')
  if (!clean) {
    return { section: 'routes', view: 'routes', routeId: null, busId: null, cameraId: null, cameraView: 'grid' }
  }
  const parts = clean.split('/').filter(Boolean)
  const head = parts[0].toLowerCase()

  if (head === 'reports' || head === 'history') {
    return { section: 'reports', view: 'reports', routeId: null, busId: null, cameraId: null, cameraView: 'grid' }
  }
  if (head === 'profile' || head === 'settings') {
    return { section: 'profile', view: 'profile', routeId: null, busId: null, cameraId: null, cameraView: 'grid' }
  }
  if (head === 'configuration') {
    return { section: 'routes', view: 'configuration', routeId: null, busId: null, cameraId: null, cameraView: 'parameters' }
  }
  if (head === 'my-routes' || head === 'routes') {
    if (parts.length >= 5 && parts[2].toLowerCase() === 'buses' && parts[4].toLowerCase() === 'cameras') {
      return {
        section: 'routes',
        view: 'camera',
        routeId: safeDecode(parts[1]),
        busId: safeDecode(parts[3]),
        cameraId: safeDecode(parts[5] || '') || null,
        cameraView: 'parameters',
      }
    }
    if (parts.length >= 4 && parts[2].toLowerCase() === 'buses') {
      return {
        section: 'routes',
        view: 'bus',
        routeId: safeDecode(parts[1]),
        busId: safeDecode(parts[3]),
        cameraId: null,
        cameraView: 'grid',
      }
    }
    if (parts.length === 2) {
      return {
        section: 'routes',
        view: 'route',
        routeId: safeDecode(parts[1]),
        busId: null,
        cameraId: null,
        cameraView: 'grid',
      }
    }
  }
  // All legacy standalone operational routes and unauthorized Admin/SA routes land on My Routes
  return { section: 'routes', view: 'routes', routeId: null, busId: null, cameraId: null, cameraView: 'grid' }
}

export function getInspectorPageTitle(section, view = 'routes', context = {}) {
  if (section === 'reports') return 'Reports'
  if (section === 'profile') return 'My Profile'
  if (view === 'camera') return context?.cameraName || (context?.cameraId ? `Camera ${context.cameraId}` : 'Camera Details')
  if (view === 'bus') return context?.busId ? `Bus ${context.busId}` : 'Bus Details'
  if (view === 'route') return context?.routeId ? `Route ${context.routeId}` : 'Route Details'
  return 'My Routes'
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

export function getLifecycleBadgeMeta(status) {
  const s = String(status || 'UNKNOWN').toUpperCase()
  if (s === 'ACTIVE' || s === 'ASSIGNED') {
    return { label: s, tone: 'success' }
  }
  if (s === 'ONLINE_PENDING_VERIFICATION' || s === 'VERIFIED' || s === 'CONNECTING' || s === 'DRAFT') {
    return { label: s, tone: 'warning' }
  }
  if (s === 'OFFLINE' || s === 'CONNECTION_ERROR' || s === 'DEACTIVATED' || s === 'REVOKED') {
    return { label: s, tone: 'error' }
  }
  return { label: s, tone: 'neutral' }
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
    // Determine FEDS selection strictly from real backend relationship fields —
    // never from registration order, camera ID, camera name, or online status.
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
 * Partition a bus's assigned cameras strictly into:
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
