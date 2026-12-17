import { useEffect, useState } from 'react'
import AuthPage from './pages/AuthPage'
import AdminDashboard from './pages/AdminDashboard'
import SuperAdminDashboard from './pages/SuperAdminDashboard'
import UserDashboard from './pages/UserDashboard'

function App() {
  const [authNotice, setAuthNotice] = useState('')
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

  useEffect(() => {
    const handleExpired = (event) => {
      sessionStorage.clear()
      window.history.replaceState({}, '', '/')
      setAuthNotice(event?.detail?.reason || '')
      setSession(null)
    }
    window.addEventListener('auth-expired', handleExpired)
    return () => window.removeEventListener('auth-expired', handleExpired)
  }, [])

  function handleLogin(result) {
    setAuthNotice('')
    const nextSession = {
      access_token: result.access_token,
      refresh_token: result.refresh_token || '',
      username: result.username || '',
      user_id: result.user_id || '',
      role: result.role,
    }
    sessionStorage.setItem('access_token', nextSession.access_token)
    sessionStorage.setItem('refresh_token', nextSession.refresh_token)
    sessionStorage.setItem('username', nextSession.username)
    sessionStorage.setItem('user_id', String(nextSession.user_id))
    sessionStorage.setItem('role', nextSession.role)
    setSession(nextSession)
  }

  async function handleLogout() {
    const token = sessionStorage.getItem('access_token')
    try {
      if (token) {
        await fetch('/api/v1/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        })
      }
    } catch (error) {
      console.error('Logout request failed:', error)
    } finally {
      sessionStorage.clear()
      window.history.replaceState({}, '', '/')
      setAuthNotice('')
      setSession(null)
    }
  }

  if (!session) return <AuthPage onLogin={handleLogin} initialNotice={authNotice} />

  if (session.role === 'super_admin') {
    return <SuperAdminDashboard session={session} onLogout={handleLogout} />
  }

  if (session.role === 'admin') {
    return <AdminDashboard session={session} onLogout={handleLogout} />
  }

  return <UserDashboard session={session} onLogout={handleLogout} />
}

export default App
