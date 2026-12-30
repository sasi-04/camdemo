import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import AuthPage from '../pages/AuthPage'
import SuperAdminDashboard from '../pages/SuperAdminDashboard'
import AdminDashboard from '../pages/AdminDashboard'
import UserDashboard from '../pages/UserDashboard'
import { ThemeProvider } from '../context/ThemeContext'
import * as apiService from '../services/apiService'

function mockDashboardApis() {
  vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({ users: [] })
  vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({ cameras: [] })
  vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ parameter_types: [] })
  vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ types: [] })
  vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
  vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getAdminOverview').mockResolvedValue({
    total_assigned_cameras: 0,
    online_cameras: 0,
    offline_cameras: 0,
    active_streams: 0,
    pending_verification_cameras: 0,
    total_managed_users: 0,
    active_users: 0,
    cameras_being_viewed: 0,
    connection_failures: 0,
    active_alert_count: 0,
    agent_connected: false,
    recent_alerts: [],
  })
  vi.spyOn(apiService, 'getAdminOperationalDashboard').mockResolvedValue({
    metrics: {},
    agent_connected: false,
    cloudflare: { managed_tunnel_ready: false, blockers: [] },
    fleet_overview: [],
    camera_connectivity: [],
    inspector_overview: [],
    attention_required: { buses: [], camera_failures: [], cameras_pending_verification: [], unassigned_inspectors: [] },
  })
  vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue(null)
  vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
  vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
  vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
  vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
  vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })
  vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({ cameras: [] })
}

describe('Phase 1C FEDS Console UI/UX, Login & Branding Refinement', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  it('renders clean enterprise login with emblem lockup, no promotional poster, and no fake Forgot Password link', () => {
    render(
      <ThemeProvider>
        <AuthPage onLogin={vi.fn()} />
      </ThemeProvider>,
    )

    const emblem = screen.getByAltText('Fare Evasion Detection System')
    expect(emblem).toHaveAttribute('src', '/logo-mark.png')
    expect(emblem).toHaveClass('brand-logo-mark')
    expect(document.querySelector('img[src="/logo.png"]')).toBeNull()

    expect(screen.getByText('FEDS Console')).toBeInTheDocument()
    expect(screen.getByText('Fare Evasion Detection System')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument()
    expect(screen.getByLabelText('Username')).toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeInTheDocument()
    expect(screen.queryByText(/forgot password/i)).not.toBeInTheDocument()
  })

  it('disables public Register tab and routes invitation redemption cleanly to /accept-invitation', () => {
    const onOpenInvitation = vi.fn()
    render(
      <ThemeProvider>
        <AuthPage onLogin={vi.fn()} onOpenInvitation={onOpenInvitation} />
      </ThemeProvider>,
    )

    expect(screen.queryByRole('tab', { name: 'Register' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Set up password' }))
    expect(onOpenInvitation).toHaveBeenCalledTimes(1)
  })

  it('toggles password visibility with accessible state updates', () => {
    render(
      <ThemeProvider>
        <AuthPage onLogin={vi.fn()} />
      </ThemeProvider>,
    )

    const passwordInput = screen.getByLabelText('Password')
    const toggleBtn = screen.getByRole('button', { name: 'Show password' })
    expect(passwordInput).toHaveAttribute('type', 'password')
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(toggleBtn)
    expect(passwordInput).toHaveAttribute('type', 'text')
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(passwordInput).toHaveAttribute('type', 'password')
  })

  it('displays external session-expiry notices cleanly without effect state sync bugs', () => {
    const { rerender } = render(
      <ThemeProvider>
        <AuthPage onLogin={vi.fn()} initialNotice="" />
      </ThemeProvider>,
    )
    expect(screen.queryByText(/session expired/i)).not.toBeInTheDocument()

    rerender(
      <ThemeProvider>
        <AuthPage onLogin={vi.fn()} initialNotice="Session expired. Please sign in again." />
      </ThemeProvider>,
    )
    expect(screen.getByText('Session expired. Please sign in again.')).toBeInTheDocument()
  })

  it('switches Light, Dark, and System themes cleanly on the login page', () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Light theme' }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(localStorage.getItem('cc_theme')).toBe('light')

    fireEvent.click(screen.getByRole('button', { name: 'Dark theme' }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(localStorage.getItem('cc_theme')).toBe('dark')

    fireEvent.click(screen.getByRole('button', { name: 'System theme' }))
    expect(localStorage.getItem('cc_theme')).toBe('system')
  })

  it('renders a non-interactive decorative background layer and follows OS preference in System theme', () => {
    let matchesDark = true
    const listeners = new Set()
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const mockMatchMedia = vi.fn().mockImplementation((query) => ({
      matches: query === '(prefers-color-scheme: dark)' ? matchesDark : false,
      media: query,
      onchange: null,
      addEventListener: (_event, cb) => listeners.add(cb),
      removeEventListener: (_event, cb) => listeners.delete(cb),
      addListener: (cb) => listeners.add(cb),
      removeListener: (cb) => listeners.delete(cb),
      dispatchEvent: () => false,
    }))
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: mockMatchMedia,
    })

    try {
      render(<App />)

      const bgLayer = document.querySelector('.auth-bg-layer')
      expect(bgLayer).not.toBeNull()
      expect(bgLayer).toHaveAttribute('aria-hidden', 'true')
      expect(bgLayer.querySelector('.auth-bg-glow')).not.toBeNull()
      expect(bgLayer.querySelector('.auth-bg-grid')).not.toBeNull()
      expect(bgLayer.querySelector('.auth-bg-network')).not.toBeNull()
      expect(bgLayer.querySelector('.auth-bg-ring--inner')).not.toBeNull()
      expect(bgLayer.querySelector('.auth-bg-ring--outer')).not.toBeNull()
      expect(bgLayer.querySelector('.auth-bg-vignette')).not.toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'System theme' }))
      expect(localStorage.getItem('cc_theme')).toBe('system')
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

      matchesDark = false
      act(() => {
        for (const cb of listeners) {
          cb({ matches: false })
        }
      })
      expect(document.documentElement.getAttribute('data-theme')).toBe('light')

      // Form controls remain interactive on top of the decorative background
      const usernameInput = screen.getByLabelText('Username')
      fireEvent.change(usernameInput, { target: { value: 'operator1' } })
      expect(usernameInput).toHaveValue('operator1')
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'matchMedia', originalDescriptor)
      } else {
        delete window.matchMedia
      }
    }
  })

  it('renders unified FEDS Console brand lockup consistently across Super Admin, Admin, and Inspector dashboards', async () => {
    mockDashboardApis()

    const { unmount: unmountSA } = render(
      <SuperAdminDashboard session={{ access_token: 't1', username: 'sa', user_id: '1', role: 'super_admin' }} onLogout={vi.fn()} />,
    )
    await waitFor(() => expect(screen.getByText('Platform Governance')).toBeInTheDocument())
    expect(screen.getByText('FEDS Console')).toBeInTheDocument()
    expect(screen.getByAltText('Fare Evasion Detection System')).toHaveAttribute('src', '/logo-mark.png')
    unmountSA()

    const { unmount: unmountAdmin } = render(
      <AdminDashboard session={{ access_token: 't2', username: 'adm', user_id: '2', role: 'admin', can_create_inspectors: false }} onLogout={vi.fn()} />,
    )
    await waitFor(() => expect(screen.getByText('Operations Console')).toBeInTheDocument())
    expect(screen.getByText('FEDS Console')).toBeInTheDocument()
    expect(screen.getByAltText('Fare Evasion Detection System')).toHaveAttribute('src', '/logo-mark.png')
    unmountAdmin()

    render(
      <UserDashboard session={{ access_token: 't3', username: 'insp', user_id: '3', role: 'user' }} onLogout={vi.fn()} />,
    )
    await waitFor(() => expect(screen.getByText('Inspector Portal')).toBeInTheDocument())
    expect(screen.getByText('FEDS Console')).toBeInTheDocument()
    expect(screen.getByAltText('Fare Evasion Detection System')).toHaveAttribute('src', '/logo-mark.png')
  })
})
