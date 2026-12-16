
const API_BASE_URL = '/api/v1'

async function authenticatedRequest(endpoint, options = {}) {
  const accessToken = sessionStorage.getItem('access_token')

  if (!accessToken) {
    throw new Error('Your session has expired. Please log in again.')
  }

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
    throw new Error(
      'Unable to connect to the backend. Check whether the server is running.'
    )
  }

  let data = {}

  try {
    data = await response.json()
  } catch {
    // Response may be empty.
  }

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('Your session has expired. Please log in again.')
    }

    if (response.status === 403) {
      throw new Error('You do not have permission to perform this action.')
    }

    const detail = data.detail

    throw new Error(
      typeof detail === 'string'
        ? detail
        : 'The request failed. Please try again.'
    )
  }

  return data
}

// User camera list
export function getMyCameras() {
  return authenticatedRequest('/camera/my-cameras')
}

// Retrieve parameters for a camera
export function getCameraParameters(cameraId) {
  return authenticatedRequest(
    `/configuration/cameras/${cameraId}/parameters`
  )
}

// Update a camera parameter
export function updateCameraParameter(cameraId, parameterId, value) {
  return authenticatedRequest(
    `/configuration/cameras/${cameraId}/parameters/${parameterId}`,
    {
      method: 'PUT',
      body: JSON.stringify({ value }),
    }
  )
}

// Admin APIs
export function getAdminUsers() {
  return authenticatedRequest('/admin/users')
}

export function getAdminCameras() {
  return authenticatedRequest('/admin/cameras')
}
