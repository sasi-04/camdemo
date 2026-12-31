import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import SuperAdminDashboard from '../pages/SuperAdminDashboard'
import AdminDashboard from '../pages/AdminDashboard'
import UserDashboard from '../pages/UserDashboard'
import * as apiService from '../services/apiService'

const SA_SESSION = {
  access_token: 'sa-token',
  username: 'superadmin',
  user_id: '1',
  role: 'super_admin',
  can_create_inspectors: true,
}

const ADMIN_NO_CREATE_SESSION = {
  access_token: 'admin-token',
  username: 'admin1',
  user_id: '2',
  role: 'admin',
  can_create_inspectors: false,
}

const ADMIN_WITH_CREATE_SESSION = {
  ...ADMIN_NO_CREATE_SESSION,
  can_create_inspectors: true,
}

const INSPECTOR_SESSION = {
  access_token: 'user-token',
  username: 'inspector1',
  user_id: '3',
  role: 'user',
}

function mockConsoleApis() {
  vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({
    users: [
      { id: 1, username: 'superadmin', full_name: 'Platform Owner', phone_number: '9000000001', age: 36, role: 'super_admin', is_active: true, can_create_inspectors: true },
      { id: 2, username: 'admin1', full_name: 'Ops Admin', phone_number: '9000000002', age: 31, role: 'admin', is_active: true, can_create_inspectors: false },
      { id: 3, username: 'inspector1', full_name: 'Bus Inspector One', phone_number: '9000000003', age: 27, role: 'user', is_active: true, can_create_inspectors: false },
    ],
  })
  vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({
    cameras: [
      { id: 10, camera_name: 'Front Door Cam', is_active: true, is_online: true, last_heartbeat_at: new Date().toISOString(), lifecycle_status: 'ACTIVE', transport_mode: 'relay' },
    ],
  })
  vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({
    parameters: [
      { id: 1, name: 'Brightness', key: 'brightness', parameter_type_id: 2, type_name: 'Integer', default_value: 0, is_active: true },
    ],
  })
  vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({
    parameters: [
      { id: 1, name: 'Brightness', key: 'brightness', parameter_type_id: 2, type_name: 'Integer', default_value: 0, is_active: true },
    ],
  })
  vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({
    parameters: [
      { id: 1, name: 'Brightness', key: 'brightness', parameter_type_id: 2, type_name: 'Integer', default_value: 0, is_active: true },
    ],
  })
  vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({
    parameter_types: [{ id: 2, name: 'Integer', control_type: 'number', configuration_schema: { data_type: 'integer' }, is_active: true }],
  })
  vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({
    types: [{ id: 2, name: 'Integer', control_type: 'number', configuration_schema: { data_type: 'integer' }, is_active: true }],
  })
  vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
  vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getAdminOverview').mockResolvedValue({
    total_assigned_cameras: 1,
    online_cameras: 1,
    offline_cameras: 0,
    active_streams: 0,
    pending_verification_cameras: 0,
    total_managed_users: 1,
    active_users: 1,
    cameras_being_viewed: 0,
    connection_failures: 0,
    active_alert_count: 0,
    agent_connected: true,
    recent_alerts: [],
  })
  vi.spyOn(apiService, 'getAdminOperationalDashboard').mockResolvedValue({
    metrics: {
      total_buses: 0,
      ready_buses: 0,
      configuring_buses: 0,
      active_buses: 0,
      total_routes: 0,
      active_routes: 0,
      total_cameras: 1,
      online_cameras: 1,
      offline_cameras: 0,
      cameras_requiring_verification: 0,
      cameras_selected_for_feds: 0,
      active_validators: 0,
      active_jetson_devices: 0,
      total_inspectors: 1,
      active_inspectors: 1,
      inspectors_with_assignments: 0,
      buses_requiring_attention: 0,
      connection_failures: 0,
    },
    agent_connected: true,
    cloudflare: { managed_tunnel_ready: false, blockers: [] },
    fleet_overview: [],
    camera_connectivity: [],
    inspector_overview: [],
    attention_required: { buses: [], camera_failures: [], cameras_pending_verification: [], unassigned_inspectors: [] },
  })
  vi.spyOn(apiService, 'getAdminAuditHistory').mockResolvedValue({ events: [] })
  vi.spyOn(apiService, 'getAdminAuditLogs').mockResolvedValue({ total: 0, available_actions: [], logs: [] })
  vi.spyOn(apiService, 'getAdminFleetRoutes').mockResolvedValue({ total: 0, routes: [] })
  vi.spyOn(apiService, 'getAdminFleetBuses').mockResolvedValue({ total: 0, buses: [] })
  vi.spyOn(apiService, 'getAdminFleetValidators').mockResolvedValue({ total: 0, validators: [] })
  vi.spyOn(apiService, 'getAdminFleetJetsons').mockResolvedValue({ total: 0, jetsons: [] })
  vi.spyOn(apiService, 'getAdminCloudflareStatus').mockResolvedValue({ managed_tunnel_ready: false, blockers: [] })
  vi.spyOn(apiService, 'getAdminInspectors').mockResolvedValue({ total: 1, inspectors: [] })
  vi.spyOn(apiService, 'getAdminInspectorAssignments').mockResolvedValue({ total: 0, inspectors: [] })
  vi.spyOn(apiService, 'getAdminFedsSelections').mockResolvedValue({ buses: [] })
  vi.spyOn(apiService, 'getAdminFedsSelectionHistory').mockResolvedValue({ total: 0, history: [] })
  vi.spyOn(apiService, 'getAdminParameterUpdates').mockResolvedValue({ total: 0, updates: [] })
  vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue({
    redis: { connected: true, status: 'connected' },
    mqtt: { connected: true, subscribed: true, broker_host: 'mqtt-broker', broker_port: 8883, topic: 'bus/+/passenger/validation', qos: 1 },
    active_queue_count: 0,
    unread_count: 0,
    stream_length: 1,
    pending_count: 0,
    dlq_length: 0,
    alert_level: 'normal',
    worker: { alive: true, consumer: 'worker-1', paused: false },
    metrics: { messages_received: 1, messages_processed: 1, db_inserts: 1, retry_attempts: 0, validation_rejections: 0, duplicates_skipped: 0 },
  })
  vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
  vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([
    {
      id: 101,
      bus_id: 'BUS-001',
      username: 'inspector1',
      passenger_name: 'Sample Rider',
      status_code: '201',
      is_valid: true,
      validation_reason: 'Passenger verified successfully',
      message_id: 'msg-101',
      received_at: new Date().toISOString(),
    },
  ])
  vi.spyOn(apiService, 'getPassengerValidationsPaged').mockRejectedValue(new Error('use fallback'))
  vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
  vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
  vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })
  vi.spyOn(apiService, 'getDiscoveredAgentDevices').mockResolvedValue({ agent_connected: false, devices: [] })
  vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({ cameras: [] })
  vi.spyOn(apiService, 'getSuperAdminDashboard').mockResolvedValue({
    metrics: {
      total_buses: 0, ready_buses: 0, configuring_buses: 0, active_buses: 0,
      total_routes: 0, active_routes: 0, total_validators: 0, active_validators: 0,
      total_jetson_devices: 0, active_jetson_devices: 0, total_cameras: 1,
      online_cameras: 1, offline_cameras: 0, verified_cameras: 1,
      feds_selected_cameras: 0, total_admins: 1, total_inspectors: 1,
    },
    buses_requiring_attention: [],
    buses_missing_configuration: [],
    device_connection_issues: [],
    camera_connectivity_issues: [],
    recent_activity: [],
  })
  vi.spyOn(apiService, 'getFleetRoutes').mockResolvedValue({ total: 0, routes: [] })
  vi.spyOn(apiService, 'getFleetBuses').mockResolvedValue({ total: 0, buses: [] })
  vi.spyOn(apiService, 'getFleetValidators').mockResolvedValue({ total: 0, validators: [] })
  vi.spyOn(apiService, 'getFleetJetsons').mockResolvedValue({ total: 0, jetsons: [] })
  vi.spyOn(apiService, 'getFedsSelections').mockResolvedValue({ buses: [] })
  vi.spyOn(apiService, 'getFedsSelectionHistory').mockResolvedValue({ total: 0, history: [] })
  vi.spyOn(apiService, 'getInspectorAssignmentsOverview').mockResolvedValue({ total: 0, inspectors: [] })
  vi.spyOn(apiService, 'getSuperAdminAuditLogs').mockResolvedValue({ total: 0, available_actions: [], logs: [] })
  vi.spyOn(apiService, 'getParameterDeletionImpact').mockResolvedValue({ parameter_id: 1, camera_assignments: 0, camera_values: 0, user_overrides: 0, user_permissions: 0 })
}

describe('Phase 1B Dedicated Super Admin & Admin Dashboards', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    localStorage.removeItem('cc_sidebar_collapsed')
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
  })

  it('renders dedicated Super Admin Dashboard with real Fleet Master screens instead of placeholders', async () => {
    mockConsoleApis()
    const { container } = render(<SuperAdminDashboard session={SA_SESSION} onLogout={vi.fn()} />)

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())
    expect(screen.getByText('Platform Governance')).toBeInTheDocument()
    expect(container.querySelector('.brand-logo-mark')).toHaveAttribute('src', '/logo-mark.png')
    await waitFor(() => expect(screen.getByText('Fleet Governance Overview')).toBeInTheDocument())

    const fleetGroup = screen.getByRole('group', { name: 'FLEET & CAMERAS' })
    expect(within(fleetGroup).getByRole('button', { name: 'Fleet Management' })).toBeInTheDocument()
    fireEvent.click(within(fleetGroup).getByRole('button', { name: 'Fleet Management' }))
    expect(screen.getByRole('tab', { name: 'Routes' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Buses' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Validators' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Jetson Devices' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Routes' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Route Master', level: 2 })).toBeInTheDocument())
    expect(screen.getByText('No routes registered')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Buses' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Bus Management', level: 2 })).toBeInTheDocument())
    expect(screen.getByText('No buses registered')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Validators' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Validator Management', level: 2 })).toBeInTheDocument())
    expect(screen.getByText('No validators registered')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Jetson Devices' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Jetson Devices', level: 2 })).toBeInTheDocument())
    expect(screen.getByText(/Linux agent package ready \(hardware test pending\)/i)).toBeInTheDocument()
  })

  it('renders dedicated Admin Dashboard with operational Fleet views and omits Super Admin-only groups', async () => {
    mockConsoleApis()
    const { container } = render(<AdminDashboard session={ADMIN_NO_CREATE_SESSION} onLogout={vi.fn()} />)

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())
    expect(container.querySelector('.brand-logo-mark')).toHaveAttribute('src', '/logo-mark.png')
    expect(screen.queryByRole('group', { name: 'FLEET MASTER' })).not.toBeInTheDocument()

    const adminFleetGroup = screen.getByRole('group', { name: 'FLEET & CAMERAS' })
    fireEvent.click(within(adminFleetGroup).getByRole('button', { name: 'Fleet Management' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Bus & Route Management', level: 2 })).toBeInTheDocument())
    expect(screen.getByText('No buses registered')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Register Bus' })).not.toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'Role Access Policies' })).not.toBeInTheDocument()
  })

  it('blocks direct URL access by Admin to Super Admin-only routes and lets Admin return to Overview', async () => {
    mockConsoleApis()
    for (const forbiddenPath of ['/access-policies', '/routes', '/buses', '/validators', '/jetsons', '/feds-selections', '/inspector-assignments', '/audit-logs']) {
      window.history.replaceState({}, '', forbiddenPath)
      const { unmount } = render(<AdminDashboard session={ADMIN_NO_CREATE_SESSION} onLogout={vi.fn()} />)
      expect(screen.getByRole('heading', { name: 'Super Admin Permission Required' })).toBeInTheDocument()
      expect(screen.getByText(new RegExp(forbiddenPath, 'i'))).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Return to Overview' }))
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())
      expect(window.location.pathname).toBe('/overview')
      unmount()
    }
  })

  it('enforces role guards on direct component mount for unauthorized sessions without firing API calls', () => {
    mockConsoleApis()
    const { unmount } = render(<SuperAdminDashboard session={ADMIN_NO_CREATE_SESSION} onLogout={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Super Admin Access Required' })).toBeInTheDocument()
    unmount()

    render(<AdminDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Administrator Access Required' })).toBeInTheDocument()
    expect(apiService.getAdminUsers).not.toHaveBeenCalled()
    expect(apiService.getAdminCameras).not.toHaveBeenCalled()
  })

  it('keeps Inspector dashboard strictly isolated even on Super Admin URLs', async () => {
    mockConsoleApis()
    window.history.replaceState({}, '', '/access-policies')
    sessionStorage.setItem('access_token', INSPECTOR_SESSION.access_token)
    sessionStorage.setItem('role', INSPECTOR_SESSION.role)
    sessionStorage.setItem('username', INSPECTOR_SESSION.username)
    sessionStorage.setItem('user_id', INSPECTOR_SESSION.user_id)

    render(<App />)
    await waitFor(() => expect(screen.getByRole('group', { name: 'ACCOUNT' })).toBeInTheDocument())
    expect(screen.getByText('Inspector Portal')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Role Access Policies' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'User Management' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Bus Management' })).not.toBeInTheDocument()
  })

  it('supports Super Admin user management and enforces can_create_inspectors on Admin dashboard', async () => {
    mockConsoleApis()
    const { unmount } = render(<SuperAdminDashboard session={SA_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'User Management' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'User Management' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Create User Account' })).toBeInTheDocument())
    expect(screen.getAllByText(/Ops Admin \(admin1\)/i).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/Create Inspectors: Restricted/i)).toBeInTheDocument()
    unmount()

    const { unmount: unmountRestricted } = render(<AdminDashboard session={ADMIN_NO_CREATE_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Inspector Management' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Inspector Management' }))
    await waitFor(() => expect(screen.getByText(/Creating new Inspector accounts is restricted/i)).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Create Normal User' })).not.toBeInTheDocument()
    unmountRestricted()

    render(<AdminDashboard session={ADMIN_WITH_CREATE_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Inspector Management' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Inspector Management' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create Normal User' })).toBeInTheDocument())
  })

  it('preserves Camera Management, Passenger Validation, Monitoring, Reports, and restricts Delete/MQTT/Worker to Super Admin', async () => {
    mockConsoleApis()
    const { unmount } = render(<AdminDashboard session={ADMIN_NO_CREATE_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Camera Management' })).toBeInTheDocument())

    // Camera Management (Admin cannot permanently delete)
    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    await waitFor(() => expect(screen.getByText('Front Door Cam')).toBeInTheDocument())
    fireEvent.click(screen.getByText('Actions'))
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()

    // Passenger Validation (inside Monitoring hub)
    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Passenger Validations' }))
    await waitFor(() => expect(screen.getByText('Sample Rider')).toBeInTheDocument())

    // Queue Management (Admin has no Worker pause/resume control)
    fireEvent.click(screen.getByRole('tab', { name: 'Queue & DLQ' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Queue Management', level: 2 })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /Pause Worker/i })).not.toBeInTheDocument()

    // System Health (Admin has no MQTT disconnect/reconnect controls)
    fireEvent.click(screen.getByRole('tab', { name: 'System Health' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'System Health', level: 2 })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Disconnect MQTT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reconnect MQTT' })).not.toBeInTheDocument()

    // Reports hub (UX-004 fixed: Operational Reports w/ CSV + Audit Logs)
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled())
    fireEvent.click(screen.getByRole('tab', { name: 'Audit Logs' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Reports & Operational Audit Logs' })).toBeInTheDocument())
    unmount()

    // Super Admin sees Delete camera + full Reports CSV export
    render(<SuperAdminDashboard session={SA_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Camera Management' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    await waitFor(() => expect(screen.getByText('Front Door Cam')).toBeInTheDocument())
    fireEvent.click(screen.getByText('Actions'))
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reports & Audit' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled())
  })

  it('uses the compact FEDS Console emblem lockup on AuthPage without promotional poster', () => {
    render(<App />)
    const logo = screen.getByAltText('Fare Evasion Detection System')
    expect(logo).toHaveAttribute('src', '/logo-mark.png')
    expect(screen.getByText('FEDS Console')).toBeInTheDocument()
    expect(screen.getByText('Fare Evasion Detection System')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show password' })).toBeInTheDocument()
  })
})
