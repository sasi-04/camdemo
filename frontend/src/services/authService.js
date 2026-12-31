
import { AUTH_API_BASE_URL } from '../config/apiConfig'

async function sendAuthRequest(endpoint, userData) {
  try {
    const response = await fetch(`${AUTH_API_BASE_URL}/${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(userData),
    })

    let data = {}
    const contentType = response.headers?.get?.('content-type') || ''
    if (contentType.includes('application/json') || (!contentType && typeof response.json === 'function')) {
      data = await response.json().catch(() => ({}))
    } else if (typeof response.text === 'function') {
      const text = await response.text().catch(() => '')
      try {
        data = text ? JSON.parse(text) : {}
      } catch {
        data = {}
      }
    }

    if (!response.ok) {
      if (response.status >= 502 && !data.detail) {
        throw new Error(
          'Unable to connect to the server. Please check whether the backend is running.'
        )
      }
      const errorMessage =
        typeof data.detail === 'string'
          ? data.detail
          : 'Request failed. Please check your input.'

      const err = new Error(errorMessage)
      err.status = response.status
      throw err
    }

    return data
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(
        'Unable to connect to the server. Please check whether the backend is running.'
      )
    }

    throw error
  }
}

export function acceptInvitation(token, newPassword) {
  return sendAuthRequest('accept-invitation', {
    token,
    new_password: newPassword,
  })
}

export async function previewInvitation(token) {
  try {
    return await sendAuthRequest('preview-invitation', { token })
  } catch (err) {
    // Gracefully fall back if backend does not yet expose the optional preview endpoint.
    if (err?.status === 404 || err?.status === 405) return null
    throw err
  }
}

export function loginUser(userData) {
  return sendAuthRequest('login', userData)
}
