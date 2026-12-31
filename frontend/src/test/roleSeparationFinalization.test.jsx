import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import AdminDashboard from '../pages/AdminDashboard'
import SuperAdminDashboard from '../pages/SuperAdminDashboard'
import * as apiService from '../services/apiService'
import * as authService from '../services/authService'

function mockCommonApis() {
  vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({
    users: [
      { id: 1, username: 'sa', full_name: 'Platform Owner', phone_number: '9000000001', age: 35, role: 'super_admin', is_active: true },
      { id: 2, username: 'adm', full_name: 'Ops Admin', phone_number: '9000000002', age: 31, role: 'admin', is_active: true, can_create_inspectors: true },
      { id: 3, username: 'insp1', full_name: 'Inspector One', phone_number: '9000000003', age: 27, role: 'user', is_active: true },
    ],
  })
  vi.spyOn(apiService, 'getAdminInspectors').mockResolvedValue({
    total: 1,
    inspectors: [
      { id: 3, username: 'insp1', full_name: 'Inspector One', phone_number: '9000000003', age: 27, role: 'user', is_active: true, assigned_routes: [], assigned_buses: [], assigned_cameras: [], granted_parameter_permissions: 0, has_pending_invitation: false },
    ],
  })
  vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({
    cameras: [{ id: 10, camera_name: 'Front Cam', is_active: true, is_online: true, last_heartbeat_at: new Date().toISOString(), lifecycle_status: 'ACTIVE', transport_mode: 'relay' }],
  })
  vi.spyOn(apiService, 'getAdminOperationalDashboard').mockResolvedValue({
    metrics: {},
    agent_connected: true,
    cloudflare: { managed_tunnel_ready: false, blockers: [] },
    fleet_overview: [],
    camera_connectivity: [],
    inspector_overview: [],
    attention_required: { buses: [], camera_failures: [], cameras_pending_verification: [], unassigned_inspectors: [] },
  })
  vi.spyOn(apiService, 'getSuperAdminDashboard').mockResolvedValue({
    metrics: {},
    buses_requiring_attention: [],
    device_connection_issues: [],
    camera_connectivity_issues: [],
    recent_activity: [],
  })
  vi.spyOn(apiService, 'getAdminFleetBuses').mockResolvedValue({ total: 0, buses: [] })
  vi.spyOn(apiService, 'getFleetBuses').mockResolvedValue({ total: 0, buses: [] })
  vi.spyOn(apiService, 'getAdminCloudflareStatus').mockResolvedValue({ managed_tunnel_ready: false, blockers: [] })
  vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ parameter_types: [] })
  vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ types: [] })
  vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
  vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue({ redis: { connected: true }, dlq_length: 1, worker: { alive: true, paused: false } })
  vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [{ id: '1-0', message_id: 'm1', error: 'fail' }] })
  vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
  vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
  vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
  vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })
  vi.spyOn(apiService, 'getDiscoveredAgentDevices').mockResolvedValue({ agent_connected: false, devices: [] })
}

describe('Role Separation Finalization UI & /accept-invitation', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
  })

  it('hides Inspector Delete and Camera Revoke from Admin while preserving DLQ Reprocess without Worker Pause/Resume', async () => {
    mockCommonApis()
    render(<AdminDashboard session={{ access_token: 't', username: 'adm', user_id: '2', role: 'admin', can_create_inspectors: true }} onLogout={vi.fn()} />)

    await waitFor(() => expect(screen.getByRole('button', { name: 'Inspector Management' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Inspector Management' }))
    await waitFor(() => expect(screen.getByText('insp1')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    await waitFor(() => expect(screen.getByText('Front Cam')).toBeInTheDocument())
    fireEvent.click(screen.getByText('Actions'))
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Queue & DLQ' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Queue Management', level: 2 })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /Pause Worker/i })).not.toBeInTheDocument()
  })

  it('retains permanent Inspector Delete and Camera Revoke controls for Super Admin', async () => {
    mockCommonApis()
    const delSpy = vi.spyOn(apiService, 'deleteAdminManagedUser').mockResolvedValue({ message: "User 'insp1' deleted" })
    render(<SuperAdminDashboard session={{ access_token: 't', username: 'sa', user_id: '1', role: 'super_admin' }} onLogout={vi.fn()} />)

    await waitFor(() => expect(screen.getByRole('button', { name: 'User Management' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'User Management' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }))
    await waitFor(() => expect(delSpy).toHaveBeenCalledWith(3))

    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    await waitFor(() => expect(screen.getByText('Front Cam')).toBeInTheDocument())
    fireEvent.click(screen.getByText('Actions'))
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  })

  it('reads invitation token from URL, strips it immediately, validates passwords, prevents mismatch, and activates cleanly', async () => {
    vi.spyOn(authService, 'previewInvitation').mockResolvedValue(null)
    const acceptSpy = vi.spyOn(authService, 'acceptInvitation').mockResolvedValue({
      username: 'insp1',
      message: 'Password configured successfully. You may now sign in.',
    })
    window.history.replaceState({}, '', '/accept-invitation?token=valid-url-token-1234567890')

    render(<App />)

    // Raw token immediately removed from address bar
    expect(window.location.search).toBe('')
    expect(window.location.pathname).toBe('/accept-invitation')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Activate Account' })).toBeEnabled())
    expect(screen.getByRole('heading', { name: 'Set Up Your Password' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Invitation Token')).not.toBeInTheDocument()

    // Mismatched passwords blocked before API call
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'StrongPass1!' } })
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'Mismatch1!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Activate Account' }))
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument()
    expect(acceptSpy).not.toHaveBeenCalled()

    // Valid match submits once and redirects to Login with assigned username prefilled & password empty
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'StrongPass1!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Activate Account' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument())
    expect(acceptSpy).toHaveBeenCalledTimes(1)
    expect(acceptSpy).toHaveBeenCalledWith('valid-url-token-1234567890', 'StrongPass1!')
    expect(screen.getByLabelText('Username')).toHaveValue('insp1')
    expect(screen.getByLabelText('Password')).toHaveValue('')
    expect(screen.getByText('Your account is ready. Your username has been filled in automatically.')).toBeInTheDocument()
  })

  it('displays distinct clear errors for expired, revoked, used, and invalid invitations', async () => {
    const cases = [
      { status: 410, message: 'Invitation token has expired', expected: /expired/i },
      { status: 409, message: 'Invitation token has been revoked', expected: /revoked/i },
      { status: 409, message: 'Invitation token has already been used', expected: /already been used/i },
      { status: 404, message: 'Invitation token not found', expected: /invalid/i },
    ]

    for (const c of cases) {
      const err = new Error(c.message)
      err.status = c.status
      vi.spyOn(authService, 'previewInvitation').mockResolvedValueOnce(null)
      vi.spyOn(authService, 'acceptInvitation').mockRejectedValueOnce(err)
      window.history.replaceState({}, '', '/accept-invitation?token=bad-token-value-123456789')
      const { unmount } = render(<App />)
      await waitFor(() => expect(screen.getByRole('button', { name: 'Activate Account' })).toBeEnabled())
      fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'ValidPass12!' } })
      fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'ValidPass12!' } })
      fireEvent.click(screen.getByRole('button', { name: 'Activate Account' }))
      await waitFor(() => expect(screen.getByText(c.expected)).toBeInTheDocument())
      expect(screen.queryByText(/bad-token-value/i)).not.toBeInTheDocument()
      unmount()
    }
  })
})
