
import { useState } from 'react'

import AuthPage from './pages/AuthPage'
import AdminDashboard from './pages/AdminDashboard'
import UserDashboard from './pages/UserDashboard'

function App() {
  const [session, setSession] = useState(() => {
    const accessToken = sessionStorage.getItem('access_token')
    const role = sessionStorage.getItem('role')

    const allowedRoles = ['admin', 'super_admin', 'user']

    if (!accessToken || !allowedRoles.includes(role)) {
      sessionStorage.clear()
      return null
    }

    return {
      access_token: accessToken,
      refresh_token: sessionStorage.getItem('refresh_token') || '',
      username: sessionStorage.getItem('username') || '',
      user_id: sessionStorage.getItem('user_id') || '',
      role,
    }
  })

  // Save login session
  function handleLogin(result) {
    const newSession = {
      access_token: result.access_token,
      refresh_token: result.refresh_token || '',
      username: result.username || '',
      user_id: result.user_id || '',
      role: result.role,
    }

    sessionStorage.setItem('access_token', newSession.access_token)
    sessionStorage.setItem('refresh_token', newSession.refresh_token)
    sessionStorage.setItem('username', newSession.username)
    sessionStorage.setItem('user_id', String(newSession.user_id))
    sessionStorage.setItem('role', newSession.role)

    setSession(newSession)
  }

  // Logout
  async function handleLogout() {
    const accessToken = sessionStorage.getItem('access_token')

    try {
      if (accessToken) {
        await fetch('/api/v1/auth/logout', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
        })
      }
    } catch (error) {
      console.error('Logout request failed:', error)
    } finally {
      sessionStorage.clear()
      setSession(null)
    }
  }

  if (!session) {
    return <AuthPage onLogin={handleLogin} />
  }

  // Admin and Super Admin dashboards
  if (['admin', 'super_admin'].includes(session.role)) {
    return (
      <AdminDashboard
        session={session}
        onLogout={handleLogout}
      />
    )
  }

  // Normal user dashboard
  if (session.role === 'user') {
    return (
      <UserDashboard
        session={session}
        onLogout={handleLogout}
      />
    )
  }

  return <AuthPage onLogin={handleLogin} />
}

export default App
