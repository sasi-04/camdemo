
const API_BASE_URL = '/api/v1/auth'

async function sendAuthRequest(endpoint, userData) {
  try {
    const response = await fetch(`${API_BASE_URL}/${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(userData),
    })

    const data = await response.json()

    if (!response.ok) {
      const errorMessage =
        typeof data.detail === 'string'
          ? data.detail
          : 'Request failed. Please check your input.'

      throw new Error(errorMessage)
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

export function registerUser(userData) {
  return sendAuthRequest('register', userData)
}

export function loginUser(userData) {
  return sendAuthRequest('login', userData)
}
