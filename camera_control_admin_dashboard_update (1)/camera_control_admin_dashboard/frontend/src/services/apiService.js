const API_BASE_URL = '/api/v1'

export async function apiRequest(endpoint, options = {}) {
  const accessToken = sessionStorage.getItem('access_token')
  if (!accessToken) throw new Error('Your session has expired. Please log in again.')

  let response
  try {
    response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
        Authorization: `Bearer ${accessToken}`,
      },
    })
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
    if (response.status === 401) throw new Error('Your session has expired. Please log in again.')
    const detail = data.detail
    throw new Error(typeof detail === 'string' ? detail : `Request failed (${response.status}).`)
  }
  return data
}

export function asList(data, key) {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.[key])) return data[key]
  return []
}

export const getMyCameras = () => apiRequest('/camera/my-cameras')
export const getAdminUsers = () => apiRequest('/admin/users')
export const getAdminCameras = () => apiRequest('/admin/cameras')
export const getUserCameraAssignments = (userId) => apiRequest(`/admin/users/${userId}/cameras`)

export const allocateCamerasToUser = (userId, cameraIds) =>
  apiRequest(`/admin/users/${userId}/cameras`, {
    method: 'POST',
    body: JSON.stringify({ camera_ids: cameraIds }),
  })

export const changeCameraAssignmentStatus = (userId, cameraId, action) =>
  apiRequest(`/admin/users/${userId}/cameras/${cameraId}/${action}`, { method: 'PATCH' })

export const getAdminParameterCatalog = () => apiRequest('/admin/parameter-catalog')

export const getCameraParameterAssignments = (cameraId) =>
  apiRequest(`/admin/cameras/${cameraId}/parameter-assignments`)

export const saveCameraParameterAssignments = (cameraId, parameterIds) =>
  apiRequest(`/admin/cameras/${cameraId}/parameter-assignments`, {
    method: 'PUT',
    body: JSON.stringify({ parameter_ids: parameterIds }),
  })

export const getAssignedCameraParameters = (cameraId) =>
  apiRequest(`/configuration/cameras/${cameraId}/assigned-parameters`)

export const updateAssignedCameraParameter = (cameraId, parameterId, value) =>
  apiRequest(`/configuration/cameras/${cameraId}/assigned-parameters/${parameterId}`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  })

// Super Admin catalog and parameter types.
export const getSuperAdminParameters = () => apiRequest('/super-admin/parameters')
export const createCameraParameter = (body) =>
  apiRequest('/super-admin/parameters', { method: 'POST', body: JSON.stringify(body) })
export const updateCameraParameterDefinition = (parameterId, body) =>
  apiRequest(`/super-admin/parameters/${parameterId}`, { method: 'PATCH', body: JSON.stringify(body) })
export const setCameraParameterActive = (parameterId, active) =>
  apiRequest(`/super-admin/parameters/${parameterId}/${active ? 'activate' : 'deactivate'}`, { method: 'PATCH' })

export const getParameterTypes = () => apiRequest('/super-admin/parameter-types')
export const createParameterType = (body) =>
  apiRequest('/super-admin/parameter-types', { method: 'POST', body: JSON.stringify(body) })

export const getParameterPolicies = () => apiRequest('/super-admin/policies')
export const saveParameterPolicy = (parameterId, body) =>
  apiRequest(`/super-admin/policies/${parameterId}`, { method: 'PUT', body: JSON.stringify(body) })

export const getCameraPermissions = () => apiRequest('/super-admin/camera-permissions')
export const saveCameraPermission = (body) =>
  apiRequest('/super-admin/camera-permissions', { method: 'PUT', body: JSON.stringify(body) })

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
export const getAdminParameterPolicies = () => apiRequest('/admin/policies')
export const saveAdminParameterPolicy = (parameterId, body) =>
  apiRequest(`/admin/policies/${parameterId}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
export const getAdminCameraPermissions = () => apiRequest('/admin/camera-permissions')
export const saveAdminCameraPermission = (body) =>
  apiRequest('/admin/camera-permissions', {
    method: 'PUT',
    body: JSON.stringify(body),
  })
