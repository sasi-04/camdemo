import { API_BASE_URL } from '../config/apiConfig'

let refreshPromise = null
let sessionEpoch = 0

export function resetAuthSessionState() {
  sessionEpoch += 1
  refreshPromise = null
}

async function tryRefreshAccessToken() {
  const refreshToken = sessionStorage.getItem('refresh_token')
  if (!refreshToken) return null

  if (!refreshPromise) {
    const startEpoch = sessionEpoch
    refreshPromise = (async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: refreshToken }),
        })
        if (!response.ok) return null
        const data = await response.json()
        if (!data.access_token || startEpoch !== sessionEpoch) return null
        sessionStorage.setItem('access_token', data.access_token)
        if (data.refresh_token) {
          sessionStorage.setItem('refresh_token', data.refresh_token)
        }
        window.dispatchEvent(new CustomEvent('auth-token-refreshed', { detail: { access_token: data.access_token } }))
        return data.access_token
      } catch {
        return null
      } finally {
        if (startEpoch === sessionEpoch) {
          refreshPromise = null
        }
      }
    })()
  }

  return refreshPromise
}

function expireSession(reason = '') {
  resetAuthSessionState()
  sessionStorage.clear()
  window.dispatchEvent(new CustomEvent('auth-expired', { detail: { reason } }))
}

export function refreshAccessTokenForWs() {
  return tryRefreshAccessToken()
}

export async function apiRequest(endpoint, options = {}) {
  const { skipAuthRefresh = false, ...fetchOptions } = options
  let accessToken = sessionStorage.getItem('access_token')
  if (!accessToken) {
    accessToken = await tryRefreshAccessToken()
  }
  if (!accessToken) {
    expireSession()
    throw new Error('Your session has expired. Please sign in again.')
  }

  const doFetch = (token) =>
    fetch(`${API_BASE_URL}${endpoint}`, {
      ...fetchOptions,
      headers: {
        'Content-Type': 'application/json',
        ...fetchOptions.headers,
        Authorization: `Bearer ${token}`,
      },
    })

  let response
  try {
    response = await doFetch(accessToken)
    if (response.status === 401 && !skipAuthRefresh) {
      const nextToken = await tryRefreshAccessToken()
      if (nextToken) {
        response = await doFetch(nextToken)
      }
    }
  } catch {
    throw new Error('Unable to connect to the backend. Check whether the API is running.')
  }

  let data = {}
  try {
    data = await response.json()
  } catch {
    // Some successful endpoints return an empty body.
  }

  if (!response.ok) {
    if (response.status === 401 && !skipAuthRefresh) {
      expireSession()
      const err = new Error('Your session has expired. Please sign in again.')
      err.status = 401
      throw err
    }
    const detail = data.detail
    let detailMessage = ''
    if (typeof detail === 'string') {
      detailMessage = detail
    } else if (Array.isArray(detail) && detail.length > 0) {
      const first = detail[0]
      detailMessage = typeof first === 'string' ? first : first?.msg || ''
    }
    if (
      response.status === 403 &&
      detailMessage.toLowerCase().includes('account is deactivated')
    ) {
      const deactivatedMessage = 'Your account has been deactivated. Please contact an Admin.'
      expireSession(deactivatedMessage)
      const err = new Error(deactivatedMessage)
      err.status = 403
      throw err
    }
    const err = new Error(detailMessage || `Request failed (${response.status}).`)
    err.status = response.status
    err.data = data
    throw err
  }
  return data
}

export function asList(data, key) {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.[key])) return data[key]
  return []
}

export const getMyCameras = () => apiRequest('/camera/my-cameras')
export const getAdminUsers = (params = '') => apiRequest(`/admin/users${params}`)
export const getAdminCameras = (params = '') => apiRequest(`/admin/cameras${params}`)
export const createManagedUser = (body) =>
  apiRequest('/super-admin/users', { method: 'POST', body: JSON.stringify(body) })
export const updateManagedUser = (userId, body) =>
  apiRequest(`/super-admin/users/${userId}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setManagedUserActive = (userId, active) =>
  apiRequest(`/super-admin/users/${userId}/${active ? 'activate' : 'deactivate'}`, { method: 'PATCH' })
export const createCamera = (body) =>
  apiRequest('/super-admin/cameras', { method: 'POST', body: JSON.stringify(body) })
export const updateCamera = (cameraId, body) =>
  apiRequest(`/super-admin/cameras/${cameraId}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setCameraOnlineStatus = (cameraId, isOnline) =>
  apiRequest(`/super-admin/cameras/${cameraId}/status`, { method: 'PATCH', body: JSON.stringify({ is_online: isOnline }) })
export const setCameraActive = (cameraId, active) =>
  apiRequest(`/super-admin/cameras/${cameraId}/${active ? 'activate' : 'deactivate'}`, { method: 'PATCH' })
export const getAdminCameraScope = (adminId) => apiRequest(`/super-admin/admins/${adminId}/cameras`)
export const setAdminCameraScope = (adminId, cameraIds) =>
  apiRequest(`/super-admin/admins/${adminId}/cameras`, { method: 'POST', body: JSON.stringify({ camera_ids: cameraIds }) })
export const getUserCameraAssignments = (userId) => apiRequest(`/admin/users/${userId}/cameras`)

export const allocateCamerasToUser = (userId, cameraIds) =>
  apiRequest(`/admin/users/${userId}/cameras`, {
    method: 'POST',
    body: JSON.stringify({ camera_ids: cameraIds }),
  })

export const changeCameraAssignmentStatus = (userId, cameraId, action) =>
  apiRequest(`/admin/users/${userId}/cameras/${cameraId}/${action}`, { method: 'PATCH' })

export const revokeCameraFromUser = (userId, cameraId) =>
  apiRequest(`/admin/users/${userId}/cameras/${cameraId}`, { method: 'DELETE' })

export const controlCameraStream = (cameraId, action) =>
  apiRequest(`/camera/${cameraId}/stream-control`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  })

export const getCameraAgentStatus = () => apiRequest('/camera-agent/status')

export const getCameraConfigurationHistory = (cameraId, limit = 50) =>
  apiRequest(`/configuration/cameras/${cameraId}/history?limit=${encodeURIComponent(String(limit))}`)

export const getAssignmentAuditLogs = (limit = 100) =>
  apiRequest(`/super-admin/audit/assignments?limit=${encodeURIComponent(String(limit))}`)

export const generateCameraStreamUrl = (cameraId) =>
  apiRequest(`/camera/${encodeURIComponent(String(cameraId))}/stream-url`, { method: 'POST' })

export const getDiscoveredAgentDevices = ({ refresh = false } = {}) =>
  apiRequest(refresh ? '/camera-agent/discovered-devices?refresh=true' : '/camera-agent/discovered-devices')

export const discoverOnvifCameras = () =>
  apiRequest('/camera-agent/discover-onvif', { method: 'POST' })

export const discoverOnvifViaAgent = ({ jetson_id = null, timeout_seconds = 3.0 } = {}) =>
  apiRequest('/camera-agent/onvif/discover', {
    method: 'POST',
    body: JSON.stringify({
      jetson_id: jetson_id ? Number(jetson_id) : null,
      timeout_seconds: Number(timeout_seconds || 3.0),
    }),
  })

export const getDiscoveredOnvifCameras = () =>
  apiRequest('/camera-agent/onvif/discovered')

export const inspectOnvifCamera = (body) =>
  apiRequest('/camera-agent/onvif/inspect', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const registerOnvifCamera = (body) =>
  apiRequest('/camera-agent/onvif/register', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const registerDiscoveredCamera = (body) =>
  apiRequest('/super-admin/cameras/register-discovered', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const testRtspCamera = (body) =>
  apiRequest('/super-admin/cameras/test-rtsp', {
    method: 'POST',
    body: JSON.stringify(body),
  })

export const updateCameraLifecycle = (cameraId, lifecycle_status, note = '') =>
  apiRequest(`/super-admin/cameras/${encodeURIComponent(String(cameraId))}/lifecycle`, {
    method: 'PATCH',
    body: JSON.stringify({ lifecycle_status, note: note || undefined }),
  })

export const verifyCameraFeed = (cameraId, activate = true) =>
  apiRequest(`/super-admin/cameras/${encodeURIComponent(String(cameraId))}/verify?activate=${activate ? 'true' : 'false'}`, {
    method: 'POST',
  })

export const deleteCamera = (cameraId) =>
  apiRequest(`/super-admin/cameras/${encodeURIComponent(String(cameraId))}`, {
    method: 'DELETE',
  })

export const getCameraActiveViewers = (cameraId) =>
  apiRequest(`/camera/${encodeURIComponent(String(cameraId))}/viewers`)

export const getAdminParameterCatalog = () => apiRequest('/admin/parameter-catalog')

export const getCameraParameterAssignments = (cameraId) =>
  apiRequest(`/admin/cameras/${cameraId}/parameter-assignments`)

export const saveCameraParameterAssignments = (cameraId, parameterIds) =>
  apiRequest(`/admin/cameras/${cameraId}/parameter-assignments`, {
    method: 'PUT',
    body: JSON.stringify({ parameter_ids: parameterIds }),
  })

export const getAssignedCameraParameters = (cameraId, { includeOffline = false } = {}) =>
  apiRequest(
    includeOffline
      ? `/configuration/cameras/${cameraId}/assigned-parameters?include_offline=true`
      : `/configuration/cameras/${cameraId}/assigned-parameters`,
  )

export const updateAssignedCameraParameter = (cameraId, parameterId, value) =>
  apiRequest(`/configuration/cameras/${cameraId}/assigned-parameters/${parameterId}`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  })

export const updateAssignedCameraResolution = (cameraId, width, height) =>
  apiRequest(`/configuration/cameras/${cameraId}/resolution`, {
    method: 'PUT',
    body: JSON.stringify({ width: Number(width), height: Number(height) }),
  })

export const resetAssignedCameraParameterOverride = (cameraId, parameterId) =>
  apiRequest(`/configuration/cameras/${cameraId}/assigned-parameters/${parameterId}/override`, {
    method: 'DELETE',
  })

export const getSuperAdminCameraUserProfiles = (cameraId) =>
  apiRequest(`/super-admin/cameras/${cameraId}/user-profiles`)

// Scoped Admin operational panel APIs
export const getAdminOverview = () => apiRequest('/admin/overview')
export const createAdminManagedUser = (body) =>
  apiRequest('/admin/users', { method: 'POST', body: JSON.stringify(body) })
export const updateAdminManagedUser = (userId, body) =>
  apiRequest(`/admin/users/${userId}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setAdminManagedUserActive = (userId, isActive) =>
  apiRequest(`/admin/users/${userId}/active`, { method: 'PATCH', body: JSON.stringify({ is_active: Boolean(isActive) }) })
export const deleteAdminManagedUser = (userId) =>
  apiRequest(`/admin/users/${userId}`, { method: 'DELETE' })
export const getAdminUserActivity = (userId, limit = 50) =>
  apiRequest(`/admin/users/${userId}/activity?limit=${limit}`)
export const updateAdminCamera = (cameraId, body) =>
  apiRequest(`/admin/cameras/${cameraId}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setAdminCameraActive = (cameraId, isActive) =>
  apiRequest(`/admin/cameras/${cameraId}/active`, { method: 'PATCH', body: JSON.stringify({ is_active: Boolean(isActive) }) })
export const verifyAdminCamera = (cameraId, activate = true) =>
  apiRequest(`/admin/cameras/${cameraId}/verify?activate=${activate ? 'true' : 'false'}`, { method: 'POST' })
export const getAdminAuditHistory = (limit = 100, cameraId = null) => {
  const qs = new URLSearchParams({ limit: String(limit) })
  if (cameraId) qs.set('camera_id', String(cameraId))
  return apiRequest(`/admin/audit/history?${qs.toString()}`)
}

// Super Admin catalog and parameter types.
export const getSuperAdminParameters = () => apiRequest('/super-admin/parameters')
export const createCameraParameter = (body) =>
  apiRequest('/super-admin/parameters', { method: 'POST', body: JSON.stringify(body) })
export const updateCameraParameterDefinition = (parameterId, body) =>
  apiRequest(`/super-admin/parameters/${parameterId}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setCameraParameterActive = (parameterId, active) =>
  apiRequest(`/super-admin/parameters/${parameterId}/${active ? 'activate' : 'deactivate'}`, { method: 'PATCH' })
export const deleteCameraParameter = (parameterId) =>
  apiRequest(`/super-admin/parameters/${parameterId}`, { method: 'DELETE' })

export const getParameterTypes = () => apiRequest('/super-admin/parameter-types')
export const createParameterType = (body) =>
  apiRequest('/super-admin/parameter-types', { method: 'POST', body: JSON.stringify(body) })

export const getParameterPolicies = () => apiRequest('/super-admin/policies')
export const saveParameterPolicy = (parameterId, body) =>
  apiRequest(`/super-admin/policies/${parameterId}`, { method: 'PUT', body: JSON.stringify(body) })
export const saveBulkParameterPolicies = (parameterIds, canEdit) =>
  apiRequest('/super-admin/policies', {
    method: 'PUT',
    body: JSON.stringify({ parameter_ids: parameterIds, role: 'admin', can_view: true, can_edit: canEdit }),
  })
export const syncAdminEditPolicies = (editableParameterIds) =>
  apiRequest('/super-admin/policies/admin-sync', {
    method: 'PUT',
    body: JSON.stringify({ editable_parameter_ids: editableParameterIds }),
  })

export const getCameraPermissions = () => apiRequest('/super-admin/camera-permissions')
export const saveCameraPermission = (body) =>
  apiRequest('/super-admin/camera-permissions', { method: 'PUT', body: JSON.stringify(body) })
export const saveBulkCameraPermissions = (userId, cameraId, permissions) =>
  apiRequest('/super-admin/camera-permissions/bulk', {
    method: 'PUT',
    body: JSON.stringify({ user_id: userId, camera_id: cameraId, permissions, replace_all: true }),
  })

// Admin management endpoints. Admin receives the same management screens as
// Super Admin, except parameter creation remains Super Admin-only.
export const getAdminParameterLibrary = () => apiRequest('/admin/parameter-library')
export const getAdminParameterTypes = () => apiRequest('/admin/parameter-types')
export const updateAdminParameterDefinition = (parameterId, body) =>
  apiRequest(`/admin/parameters/${parameterId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
export const setAdminParameterActive = (parameterId, active) =>
  apiRequest(`/admin/parameters/${parameterId}/${active ? 'activate' : 'deactivate'}`, {
    method: 'PATCH',
  })
export const getAdminCameraPermissions = () => apiRequest('/admin/camera-permissions')
export const saveAdminCameraPermission = (body) =>
  apiRequest('/admin/camera-permissions', {
    method: 'PUT',
    body: JSON.stringify(body),
  })
export const saveBulkAdminCameraPermissions = (userId, cameraId, permissions) =>
  apiRequest('/admin/camera-permissions/bulk', {
    method: 'PUT',
    body: JSON.stringify({ user_id: userId, camera_id: cameraId, permissions, replace_all: true }),
  })

export const getQueueStatus = () => apiRequest('/queue/status')
export const getQueueDlq = (limit = 50, { time_range = '' } = {}) => {
  const qs = new URLSearchParams({ limit: String(limit) })
  if (time_range) qs.set('time_range', time_range)
  return apiRequest(`/queue/dlq?${qs.toString()}`)
}
export const reprocessDlqEntry = (entryId) =>
  apiRequest(`/queue/dlq/${encodeURIComponent(entryId)}/reprocess`, { method: 'POST' })
export const getQueueMessages = ({ source = 'all', search = '', time_range = '', page = 1, limit = 25 } = {}) => {
  const qs = new URLSearchParams({ source, search, page: String(page), limit: String(limit) })
  if (time_range) qs.set('time_range', time_range)
  return apiRequest(`/queue/messages?${qs.toString()}`)
}
export const pauseWorkerProcessing = () => apiRequest('/queue/worker/pause', { method: 'POST' })
export const resumeWorkerProcessing = () => apiRequest('/queue/worker/resume', { method: 'POST' })
export const getQueueAudit = (limit = 50, { time_range = '' } = {}) => {
  const qs = new URLSearchParams({ limit: String(limit) })
  if (time_range) qs.set('time_range', time_range)
  return apiRequest(`/queue/audit?${qs.toString()}`)
}

export const disconnectMqtt = () => apiRequest('/admin/mqtt/disconnect', { method: 'POST' })
export const reconnectMqtt = () => apiRequest('/admin/mqtt/reconnect', { method: 'POST' })

export const createTestCameraSession = ({ target_fps = 1, resolution = '640x480' } = {}) =>
  apiRequest('/super-admin/test-camera/sessions', {
    method: 'POST',
    body: JSON.stringify({ target_fps, resolution }),
  })
export const getTestCameraPipelineStatus = () =>
  apiRequest('/super-admin/test-camera/status')
export const unstreamTestCameraSession = (sessionId) =>
  apiRequest(`/super-admin/test-camera/sessions/${encodeURIComponent(sessionId)}/unstream`, {
    method: 'POST',
  })

export const getPassengerValidations = (limit = 50, { time_range = '' } = {}) => {
  const qs = new URLSearchParams({ limit: String(limit) })
  if (time_range) qs.set('time_range', time_range)
  return apiRequest(`/passenger/validations?${qs.toString()}`)
}
export const getPassengerValidationsPaged = ({
  page = 1,
  limit = 25,
  search = '',
  bus_id = '',
  is_valid = '',
  ticket_type = '',
  time_range = '',
  date_from = '',
  date_to = '',
} = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (bus_id) qs.set('bus_id', bus_id)
  if (is_valid !== '' && is_valid !== null && is_valid !== undefined) qs.set('is_valid', String(is_valid))
  if (ticket_type && ticket_type !== 'all') qs.set('ticket_type', ticket_type)
  if (time_range) qs.set('time_range', time_range)
  if (date_from) qs.set('date_from', date_from)
  if (date_to) qs.set('date_to', date_to)
  return apiRequest(`/passenger/validations/paged?${qs.toString()}`)
}

export const getSystemMonitoring = ({ force = false } = {}) =>
  apiRequest(force ? '/monitoring/system?force=true' : '/monitoring/system')
export const getMonitoringAlerts = () => apiRequest('/monitoring/alerts')
export const acknowledgeMonitoringAlert = (alertId) =>
  apiRequest(`/monitoring/alerts/${encodeURIComponent(alertId)}/acknowledge`, { method: 'POST' })
export const getMonitoringThresholds = () => apiRequest('/monitoring/thresholds')
export const updateMonitoringThresholds = (warning, critical) =>
  apiRequest('/monitoring/thresholds', {
    method: 'PUT',
    body: JSON.stringify({ warning: Number(warning), critical: Number(critical) }),
  })

// ---------------------------------------------------------------------------
// Super Admin Fleet Management APIs
// ---------------------------------------------------------------------------

export const getSuperAdminDashboard = () => apiRequest('/super-admin/dashboard')

export const getFleetRoutes = ({ search = '', status = 'all', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (status && status !== 'all') qs.set('status', status)
  return apiRequest(`/super-admin/routes?${qs.toString()}`)
}
export const createFleetRoute = (body) =>
  apiRequest('/super-admin/routes', { method: 'POST', body: JSON.stringify(body) })
export const updateFleetRoute = (routePk, body) =>
  apiRequest(`/super-admin/routes/${routePk}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setFleetRouteStatus = (routePk, status) =>
  apiRequest(`/super-admin/routes/${routePk}/status`, { method: 'PATCH', body: JSON.stringify({ status }) })
export const getFleetRouteBuses = (routePk) => apiRequest(`/super-admin/routes/${routePk}/buses`)
export const getFleetRouteHistory = (routePk) => apiRequest(`/super-admin/routes/${routePk}/history`)

export const getFleetBuses = ({ search = '', route_pk = '', status = 'all', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (route_pk) qs.set('route_pk', String(route_pk))
  if (status && status !== 'all') qs.set('status', status)
  return apiRequest(`/super-admin/buses?${qs.toString()}`)
}
export const getFleetBusDetail = (busPk) => apiRequest(`/super-admin/buses/${busPk}`)
export const createFleetBus = (body) =>
  apiRequest('/super-admin/buses', { method: 'POST', body: JSON.stringify(body) })
export const updateFleetBus = (busPk, body) =>
  apiRequest(`/super-admin/buses/${busPk}`, { method: 'PATCH', body: JSON.stringify(body) })
export const reassignFleetBusRoute = (busPk, routePk, reason = '') =>
  apiRequest(`/super-admin/buses/${busPk}/route`, {
    method: 'POST',
    body: JSON.stringify({ route_pk: routePk ? Number(routePk) : null, reason: reason || null }),
  })
export const setFleetBusStatus = (busPk, status, reason = '') =>
  apiRequest(`/super-admin/buses/${busPk}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, reason: reason || null }),
  })

export const getFleetValidators = ({ search = '', active_only = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (active_only !== '') qs.set('active_only', String(active_only))
  return apiRequest(`/super-admin/validators?${qs.toString()}`)
}
export const createFleetValidator = (body) =>
  apiRequest('/super-admin/validators', { method: 'POST', body: JSON.stringify(body) })
export const updateFleetValidator = (validatorId, body) =>
  apiRequest(`/super-admin/validators/${validatorId}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setFleetValidatorActive = (validatorId, isActive, reason = '') =>
  apiRequest(`/super-admin/validators/${validatorId}/active`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: Boolean(isActive), reason: reason || null }),
  })

export const getFleetJetsons = ({ search = '', active_only = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (active_only !== '') qs.set('active_only', String(active_only))
  return apiRequest(`/super-admin/jetsons?${qs.toString()}`)
}
export const createFleetJetson = (body) =>
  apiRequest('/super-admin/jetsons', { method: 'POST', body: JSON.stringify(body) })
export const updateFleetJetson = (jetsonId, body) =>
  apiRequest(`/super-admin/jetsons/${jetsonId}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setFleetJetsonActive = (jetsonId, isActive, reason = '') =>
  apiRequest(`/super-admin/jetsons/${jetsonId}/active`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active: Boolean(isActive), reason: reason || null }),
  })

export const assignCameraToBus = (cameraId, busPk, reason = '') =>
  apiRequest(`/super-admin/cameras/${cameraId}/bus`, {
    method: 'POST',
    body: JSON.stringify({ bus_pk: busPk ? Number(busPk) : null, reason: reason || null }),
  })
export const getCameraBusHistory = (cameraId) =>
  apiRequest(`/super-admin/cameras/${cameraId}/bus-history`)
export const getCameraCompatibility = (cameraId) =>
  apiRequest(`/super-admin/cameras/${cameraId}/compatibility`)

export const getFedsSelections = () => apiRequest('/super-admin/feds-selections')
export const getFedsSelectionHistory = ({ bus_pk = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (bus_pk) qs.set('bus_pk', String(bus_pk))
  return apiRequest(`/super-admin/feds-selections/history?${qs.toString()}`)
}
export const selectFedsCameraForBus = (busPk, cameraId, reason = '') =>
  apiRequest(`/super-admin/buses/${busPk}/feds-selection`, {
    method: 'PUT',
    body: JSON.stringify({ camera_id: Number(cameraId), reason: reason || null }),
  })
export const clearFedsCameraForBus = (busPk, reason = '') => {
  const qs = reason ? `?reason=${encodeURIComponent(reason)}` : ''
  return apiRequest(`/super-admin/buses/${busPk}/feds-selection${qs}`, { method: 'DELETE' })
}

export const getParameterDeletionImpact = (parameterId) =>
  apiRequest(`/super-admin/parameters/${parameterId}/impact`)

export const getInspectorAssignmentsOverview = (search = '') => {
  const qs = search ? `?search=${encodeURIComponent(search)}` : ''
  return apiRequest(`/super-admin/inspector-assignments${qs}`)
}

export const getSuperAdminAuditLogs = ({ action = 'all', search = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (action && action !== 'all') qs.set('action', action)
  if (search) qs.set('search', search)
  return apiRequest(`/super-admin/audit-logs?${qs.toString()}`)
}

// ---------------------------------------------------------------------------
// Admin Operational Fleet, Inspector, Assignment, Cloudflare & Audit APIs
// ---------------------------------------------------------------------------

export const getAdminOperationalDashboard = () => apiRequest('/admin/dashboard')
export const getAdminCloudflareStatus = () => apiRequest('/admin/cloudflare/status')
export const updateCameraCloudflareHostname = (cameraId, cfHostname) =>
  apiRequest(`/admin/cloudflare/cameras/${encodeURIComponent(String(cameraId))}/hostname`, {
    method: 'PUT',
    body: JSON.stringify({ cf_hostname: cfHostname || null }),
  })
export const runCloudflareDiagnostics = () =>
  apiRequest('/admin/cloudflare/diagnostics', { method: 'POST' })

export const getAdminFleetRoutes = ({ search = '', status = 'all', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (status && status !== 'all') qs.set('status', status)
  return apiRequest(`/admin/routes?${qs.toString()}`)
}
export const getAdminFleetRouteBuses = (routePk) => apiRequest(`/admin/routes/${routePk}/buses`)
export const getAdminFleetRouteHistory = (routePk) => apiRequest(`/admin/routes/${routePk}/history`)

export const getAdminFleetBuses = ({ search = '', route_pk = '', status = 'all', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (route_pk) qs.set('route_pk', String(route_pk))
  if (status && status !== 'all') qs.set('status', status)
  return apiRequest(`/admin/buses?${qs.toString()}`)
}
export const getAdminFleetBusDetail = (busPk) => apiRequest(`/admin/buses/${busPk}`)
export const reassignAdminBusRoute = (busPk, routePk, reason = '') =>
  apiRequest(`/admin/buses/${busPk}/route`, {
    method: 'POST',
    body: JSON.stringify({ route_pk: routePk ? Number(routePk) : null, reason: reason || null }),
  })
export const setAdminBusStatus = (busPk, status, reason = '') =>
  apiRequest(`/admin/buses/${busPk}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status, reason: reason || null }),
  })

export const getAdminFleetValidators = ({ search = '', active_only = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (active_only !== '') qs.set('active_only', String(active_only))
  return apiRequest(`/admin/validators?${qs.toString()}`)
}

export const getAdminFleetJetsons = ({ search = '', active_only = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (active_only !== '') qs.set('active_only', String(active_only))
  return apiRequest(`/admin/jetsons?${qs.toString()}`)
}

export const assignAdminCameraToBus = (cameraId, busPk, reason = '') =>
  apiRequest(`/admin/cameras/${cameraId}/bus`, {
    method: 'POST',
    body: JSON.stringify({ bus_pk: busPk ? Number(busPk) : null, reason: reason || null }),
  })
export const getAdminCameraBusHistory = (cameraId) =>
  apiRequest(`/admin/cameras/${cameraId}/bus-history`)
export const getAdminCameraCompatibility = (cameraId) =>
  apiRequest(`/admin/cameras/${cameraId}/compatibility`)

export const getAdminFedsSelections = () => apiRequest('/admin/feds-selections')
export const getAdminBusE2eReadiness = (busPk) =>
  apiRequest(`/admin/buses/${encodeURIComponent(String(busPk))}/e2e-readiness`)
export const getBusE2eReadiness = (busPk) =>
  apiRequest(`/super-admin/buses/${encodeURIComponent(String(busPk))}/e2e-readiness`)
export const getAdminFedsSelectionHistory = ({ bus_pk = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (bus_pk) qs.set('bus_pk', String(bus_pk))
  return apiRequest(`/admin/feds-selections/history?${qs.toString()}`)
}
export const selectAdminFedsCameraForBus = (busPk, cameraId, reason = '') =>
  apiRequest(`/admin/buses/${busPk}/feds-selection`, {
    method: 'PUT',
    body: JSON.stringify({ camera_id: Number(cameraId), reason: reason || null }),
  })
export const clearAdminFedsCameraForBus = (busPk, reason = '') => {
  const qs = reason ? `?reason=${encodeURIComponent(reason)}` : ''
  return apiRequest(`/admin/buses/${busPk}/feds-selection${qs}`, { method: 'DELETE' })
}

export const getAdminInspectors = ({ search = '', active_only = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (search) qs.set('search', search)
  if (active_only !== '') qs.set('active_only', String(active_only))
  return apiRequest(`/admin/inspectors?${qs.toString()}`)
}
export const createAdminInspectorInvitation = (userId, expireHours = null) =>
  apiRequest(`/admin/inspectors/${userId}/invitations`, {
    method: 'POST',
    body: JSON.stringify(expireHours ? { expire_hours: Number(expireHours) } : {}),
  })
export const getAdminInspectorInvitations = (userId) =>
  apiRequest(`/admin/inspectors/${userId}/invitations`)

export const getAdminInspectorAssignments = (search = '') => {
  const qs = search ? `?search=${encodeURIComponent(search)}` : ''
  return apiRequest(`/admin/inspector-assignments${qs}`)
}
export const getUserResourceHierarchy = (userId) =>
  apiRequest(`/admin/users/${encodeURIComponent(String(userId))}/resource-hierarchy`)
export const assignAdminInspectorRoute = (userId, routePk) =>
  apiRequest('/admin/inspector-assignments/routes', {
    method: 'POST',
    body: JSON.stringify({ user_id: Number(userId), route_pk: Number(routePk) }),
  })
export const revokeAdminInspectorRoute = (userId, routePk) =>
  apiRequest(`/admin/inspector-assignments/routes/${userId}/${routePk}`, { method: 'DELETE' })
export const assignAdminInspectorBus = (userId, busPk) =>
  apiRequest('/admin/inspector-assignments/buses', {
    method: 'POST',
    body: JSON.stringify({ user_id: Number(userId), bus_pk: Number(busPk) }),
  })
export const revokeAdminInspectorBus = (userId, busPk) =>
  apiRequest(`/admin/inspector-assignments/buses/${userId}/${busPk}`, { method: 'DELETE' })

export const getAdminParameterUpdates = ({ camera_id = '', result = 'all', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (camera_id) qs.set('camera_id', String(camera_id))
  if (result && result !== 'all') qs.set('result', result)
  return apiRequest(`/admin/parameter-updates?${qs.toString()}`)
}

export const getAdminAuditLogs = ({ action = 'all', search = '', page = 1, limit = 50 } = {}) => {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (action && action !== 'all') qs.set('action', action)
  if (search) qs.set('search', search)
  return apiRequest(`/admin/audit-logs?${qs.toString()}`)
}

// ---------------------------------------------------------------------------
// Inspector Portal APIs (internal DB role: 'user')
// ---------------------------------------------------------------------------

export const getInspectorOverview = () => apiRequest('/inspector/overview')
export const getInspectorAccount = () => apiRequest('/inspector/account')
export const changeInspectorPassword = (currentPassword, newPassword) =>
  apiRequest('/inspector/change-password', {
    method: 'POST',
    skipAuthRefresh: true,
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  })
export const getInspectorHistory = (limit = 50) =>
  apiRequest(`/inspector/history?limit=${Number(limit)}`)
export const getInspectorProcessingResults = ({ bus_pk = '', limit = 50 } = {}) => {
  const qs = new URLSearchParams({ limit: String(limit) })
  if (bus_pk) qs.set('bus_pk', String(bus_pk))
  return apiRequest(`/inspector/processing-results?${qs.toString()}`)
}
