import { useEffect, useState } from 'react'
import { ThemeProvider } from './context/ThemeContext'
import { PreferencesProvider } from './context/PreferencesContext'
import { CameraStreamProvider } from './context/CameraStreamContext'
import { AUTH_API_BASE_URL } from './config/apiConfig'
import { wsService } from './services/wsService'
import { cameraStreamManager } from './services/cameraStreamManager'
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
      cameraStreamManager.destroyAll()
      wsService.disconnect()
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
    cameraStreamManager.destroyAll()
    wsService.disconnect()
    const token = sessionStorage.getItem('access_token')
    try {
      if (token) {
        await fetch(`${AUTH_API_BASE_URL}/logout`, {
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

  return (
    <ThemeProvider>
      <PreferencesProvider>
        <CameraStreamProvider session={session}>
          {!session ? (
            <AuthPage onLogin={handleLogin} initialNotice={authNotice} />
          ) : session.role === 'super_admin' ? (
            <SuperAdminDashboard session={session} onLogout={handleLogout} />
          ) : session.role === 'admin' ? (
            <AdminDashboard session={session} onLogout={handleLogout} />
          ) : (
            <UserDashboard session={session} onLogout={handleLogout} />
          )}
        </CameraStreamProvider>
      </PreferencesProvider>
    </ThemeProvider>
  )
}

export default App
