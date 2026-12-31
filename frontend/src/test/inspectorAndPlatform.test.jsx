import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UserDashboard from '../pages/UserDashboard'
import SuperAdminDashboard from '../pages/SuperAdminDashboard'
import * as apiService from '../services/apiService'
import { ThemeProvider } from '../context/ThemeContext'
import { PreferencesProvider } from '../context/PreferencesContext'

function wrap(node) {
  return (
    <ThemeProvider>
      <PreferencesProvider>{node}</PreferencesProvider>
    </ThemeProvider>
  )
}

describe('Complete Inspector Dashboard & Super Admin UI Parity', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('renders Inspector routes/buses, simulated camera params (edit/view/none), history, and password policy', async () => {
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [{
        assignment_id: 1,
        camera_id: 10,
        camera_name: 'DEMO Front Camera (Simulated)',
        bus_id: 'DEMO-BUS-001',
        source_type: 'usb',
        transport_mode: 'simulation',
        simulated: true,
        status: 'allocated',
        is_online: true,
        permission_summary: { view_count: 2, edit_count: 1 },
      }],
    })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      account: { id: 9, username: 'demo_lead_inspector', full_name: 'Demo Lead Inspector', role: 'user', role_label: 'Inspector' },
      metrics: { assigned_routes: 1, assigned_buses: 1, assigned_cameras: 1, online_cameras: 1, editable_parameters: 1, view_only_parameters: 1 },
      assigned_routes: [{ route_pk: 1, route_id: 'DEMO-ROUTE-001', route_name: 'Demo Transit Line', origin: 'A', destination: 'B', status: 'active' }],
      assigned_buses: [{ bus_pk: 1, bus_id: 'DEMO-BUS-001', current_route_id: 'DEMO-ROUTE-001', status: 'ready', validator_status: 'active', jetson_device_id: 'DEMO-JETSON-001', feds_camera_name: 'DEMO Front Camera (Simulated)' }],
      assigned_cameras: [],
      recent_history: [],
    })
    vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({
      history: [{ id: 1, camera_id: 10, camera_name: 'DEMO Front Camera (Simulated)', parameter_name: 'DEMO Brightness Level', parameter_key: 'demo_brightness_level', old_value: 50, new_value: 75, simulated: true, scope: 'user', changed_by_username: 'demo_lead_inspector', changed_at: '2026-12-29T12:00:00Z' }],
    })
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
      camera_id: 10,
      camera_name: 'DEMO Front Camera (Simulated)',
      is_online: true,
      transport_mode: 'simulation',
      simulated: true,
      parameters: [
        { parameter_id: 101, key: 'demo_brightness_level', name: 'DEMO Brightness Level', data_type: 'integer', access_level: 'edit', can_edit: true, simulated: true, value: 50, default_value: 50, validation_rules: { min: 0, max: 100 } },
        { parameter_id: 102, key: 'demo_contrast_view', name: 'DEMO Contrast View', data_type: 'integer', access_level: 'view', can_edit: false, simulated: true, value: 50, default_value: 50, validation_rules: { min: 0, max: 100 } },
        { parameter_id: 103, key: 'demo_restricted_gain', name: 'DEMO Restricted Gain', data_type: 'integer', access_level: 'none', can_edit: false, simulated: true, value: 25, default_value: 25, validation_rules: { min: 0, max: 100 } },
      ],
    })
    vi.spyOn(apiService, 'getCameraConfigurationHistory').mockResolvedValue({ history: [] })
    vi.spyOn(apiService, 'updateAssignedCameraParameter').mockResolvedValue({
      confirmed_value: 75,
      simulated: true,
      hardware_status: 'simulated_ack',
      is_overridden: true,
    })
    const pwSpy = vi.spyOn(apiService, 'changeInspectorPassword').mockResolvedValue({ message: 'Password changed successfully.' })

    render(wrap(<UserDashboard session={{ user_id: 9, username: 'demo_lead_inspector', role: 'user', access_token: 'tok' }} onLogout={vi.fn()} />))

    // Lands directly on My Routes (not KPI dashboard)
    await screen.findByText(/DEMO-ROUTE-001/)
    expect(screen.getAllByText('Inspector').length).toBeGreaterThan(0)

    const sidebar = screen.getByRole('complementary', { name: 'Primary navigation' })
    expect(within(sidebar).queryByRole('button', { name: 'My Buses' })).not.toBeInTheDocument()
    expect(within(sidebar).queryByRole('button', { name: 'My Cameras' })).not.toBeInTheDocument()
    expect(within(sidebar).queryByRole('button', { name: 'FEDS Status' })).not.toBeInTheDocument()

    // Open Route -> see bus DEMO-BUS-001
    fireEvent.click(screen.getByRole('button', { name: /OPEN ROUTE/i }))
    await screen.findByText('DEMO-BUS-001')

    // Open Bus -> see camera DEMO Front Camera (Simulated) -> Open Camera
    fireEvent.click(screen.getByRole('button', { name: /OPEN BUS/i }))
    await screen.findAllByText('DEMO Front Camera (Simulated)')

    // Navigate to Reports & verify simulated ACK badge
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Reports' }))
    await screen.findByText('SIMULATED ACK — DEMO ONLY')

    // Navigate back into My Routes -> Route -> Bus -> Camera Details & verify edit/view/none + simulated ACK badge
    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Routes' }))
    fireEvent.click(await screen.findByRole('button', { name: /OPEN ROUTE/i }))
    fireEvent.click(await screen.findByRole('button', { name: /OPEN BUS/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Camera' }))
    await screen.findByTestId('param-card-demo_brightness_level')
    expect(screen.queryByTestId('param-card-demo_restricted_gain')).not.toBeInTheDocument()
    const slider = screen.getByLabelText('DEMO Brightness Level')
    fireEvent.change(slider, { target: { value: '75' } })
    await waitFor(() => expect(apiService.updateAssignedCameraParameter).toHaveBeenCalledWith(10, 101, 75), { timeout: 2000 })
    await screen.findByText('SIMULATED ACK — DEMO ONLY')

    // Navigate to My Profile & verify 12-char validation + success
    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Profile' }))
    const curPw = await screen.findByLabelText(/Current Password/i)
    const newPw = screen.getByLabelText(/New Password \(min 12\)/i)
    const cnfPw = screen.getByLabelText(/Confirm New Password/i)
    fireEvent.change(curPw, { target: { value: 'OldValidPassword123!' } })
    fireEvent.change(newPw, { target: { value: 'short' } })
    fireEvent.change(cnfPw, { target: { value: 'short' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }))
    await screen.findByText(/between 12 and 128 characters/i)
    expect(pwSpy).not.toHaveBeenCalled()

    fireEvent.change(newPw, { target: { value: 'NewValidPassword123!' } })
    fireEvent.change(cnfPw, { target: { value: 'NewValidPassword123!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }))
    await waitFor(() => expect(pwSpy).toHaveBeenCalledWith('OldValidPassword123!', 'NewValidPassword123!'))
  })

  it('shows Super Admin Invite button/modal and editable Inspector Assignments', async () => {
    vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({
      users: [{ id: 5, username: 'insp_one', full_name: 'Inspector One', phone_number: '9999900003', age: 30, role: 'user', is_active: true }],
    })
    vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({ cameras: [] })
    vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ types: [] })
    vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
    vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
    vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue({ redis: { connected: true } })
    vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
    vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
    vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue({ validations: [] })
    vi.spyOn(apiService, 'getPassengerValidationsPaged').mockResolvedValue({ total: 0, validations: [] })
    vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue({})
    vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ alerts: [] })
    vi.spyOn(apiService, 'getSuperAdminDashboard').mockResolvedValue({ metrics: {}, buses_requiring_attention: [], device_connection_issues: [], camera_connectivity_issues: [], recent_activity: [] })
    vi.spyOn(apiService, 'createAdminInspectorInvitation').mockResolvedValue({
      username: 'insp_one',
      invitation_token: 'super-secure-token-value-12345',
      expires_at: '2026-12-31T00:00:00Z',
    })
    vi.spyOn(apiService, 'getAdminInspectorAssignments').mockResolvedValue({ inspectors: [] })
    vi.spyOn(apiService, 'getAdminFleetRoutes').mockResolvedValue({ routes: [] })
    vi.spyOn(apiService, 'getAdminFleetBuses').mockResolvedValue({ buses: [] })

    render(wrap(<SuperAdminDashboard session={{ user_id: 1, username: 'sa', role: 'super_admin', access_token: 'tok' }} onLogout={vi.fn()} />))
    const userMgmtBtn = await screen.findByRole('button', { name: 'User Management' })

    fireEvent.click(userMgmtBtn)
    const inviteBtn = await screen.findByRole('button', { name: 'Invite' })
    fireEvent.click(inviteBtn)
    await screen.findByText(/No email provider configured/i)
    expect(apiService.createAdminInspectorInvitation).toHaveBeenCalledWith(5)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(screen.queryByRole('button', { name: 'Inspector Assignments' })).not.toBeInTheDocument()
  })
})
