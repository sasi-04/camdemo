import { useEffect, useState } from 'react'
import { ThemeProvider } from './context/ThemeContext'
import { PreferencesProvider } from './context/PreferencesContext'
import { CameraStreamProvider } from './context/CameraStreamContext'
import { AUTH_API_BASE_URL } from './config/apiConfig'
import { wsService } from './services/wsService'
import { resetAuthSessionState } from './services/apiService'
import { cameraStreamManager } from './services/cameraStreamManager'
import AuthPage from './pages/AuthPage'
import AcceptInvitationPage from './pages/AcceptInvitationPage'
import AdminDashboard from './pages/AdminDashboard'
import SuperAdminDashboard from './pages/SuperAdminDashboard'
import UserDashboard from './pages/UserDashboard'

import {
  clearFirstLoginUsername,
  readFirstLoginUsername,
  saveFirstLoginUsername,
} from './utils/invitationHelpers'

function App() {
  const [authNotice, setAuthNotice] = useState('')
  const [firstLoginUsername, setFirstLoginUsername] = useState(() => readFirstLoginUsername())
  const [authPath, setAuthPath] = useState(() => window.location.pathname)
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
      can_create_inspectors: sessionStorage.getItem('can_create_inspectors') === 'true',
    }
  })

  useEffect(() => {
    const handleExpired = (event) => {
      resetAuthSessionState()
      cameraStreamManager.destroyAll()
      wsService.disconnect()
      sessionStorage.clear()
      window.history.replaceState({}, '', '/')
      setAuthNotice(event?.detail?.reason || '')
      setSession(null)
    }
    window.addEventListener('auth-expired', handleExpired)
    const handlePopState = () => setAuthPath(window.location.pathname)
    window.addEventListener('popstate', handlePopState)
    return () => {
      window.removeEventListener('auth-expired', handleExpired)
      window.removeEventListener('popstate', handlePopState)
    }
  }, [])

  function navigateAuth(path) {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path)
    }
    setAuthPath(path)
  }

  function handleInvitationActivated(username) {
    const cleaned = String(username || '').trim()
    if (cleaned) {
      saveFirstLoginUsername(cleaned)
      setFirstLoginUsername(cleaned)
      setAuthNotice('Your account is ready. Your username has been filled in automatically.')
    }
    navigateAuth('/')
  }

  function handleLogin(result) {
    resetAuthSessionState()
    clearFirstLoginUsername()
    setFirstLoginUsername('')
    setAuthNotice('')
    const nextSession = {
      access_token: result.access_token,
      refresh_token: result.refresh_token || '',
      username: result.username || '',
      user_id: result.user_id || '',
      role: result.role,
      can_create_inspectors: Boolean(result.can_create_inspectors),
    }
    sessionStorage.setItem('access_token', nextSession.access_token)
    sessionStorage.setItem('refresh_token', nextSession.refresh_token)
    sessionStorage.setItem('username', nextSession.username)
    sessionStorage.setItem('user_id', String(nextSession.user_id))
    sessionStorage.setItem('role', nextSession.role)
    sessionStorage.setItem('can_create_inspectors', String(nextSession.can_create_inspectors))
    setSession(nextSession)
  }

  async function handleLogout() {
    resetAuthSessionState()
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
      clearFirstLoginUsername()
      setFirstLoginUsername('')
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
            authPath === '/accept-invitation' ? (
              <AcceptInvitationPage
                onGoToLogin={() => navigateAuth('/')}
                onActivated={handleInvitationActivated}
              />
            ) : (
              <AuthPage
                onLogin={handleLogin}
                onOpenInvitation={() => navigateAuth('/accept-invitation')}
                initialNotice={authNotice}
                prefilledUsername={firstLoginUsername}
                initialNoticeType={firstLoginUsername ? 'success' : 'error'}
              />
            )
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
