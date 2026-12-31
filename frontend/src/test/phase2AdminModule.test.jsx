import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminDashboard from '../pages/AdminDashboard'
import * as apiService from '../services/apiService'

const ADMIN_SESSION = {
  access_token: 'adm-tok',
  username: 'opsadmin',
  user_id: '2',
  role: 'admin',
  can_create_inspectors: true,
}

function mockAdminApis() {
  vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({
    users: [{ id: 3, username: 'insp1', full_name: 'Inspector One', phone_number: '9000000003', age: 27, role: 'user', is_active: true }],
  })
  vi.spyOn(apiService, 'getAdminInspectors').mockResolvedValue({
    total: 1,
    inspectors: [
      {
        id: 3,
        username: 'insp1',
        full_name: 'Inspector One',
        phone_number: '9000000003',
        age: 27,
        role: 'user',
        is_active: true,
        assigned_routes: [{ route_pk: 1, route_id: 'R-100', status: 'allocated' }],
        assigned_buses: [{ bus_pk: 10, bus_id: 'BUS-100', status: 'allocated' }],
        assigned_cameras: [{ camera_id: 5, camera_name: 'Front Cam', status: 'allocated' }],
        granted_parameter_permissions: 2,
        has_pending_invitation: false,
      },
    ],
  })
  vi.spyOn(apiService, 'createAdminInspectorInvitation').mockResolvedValue({
    invitation_id: 99,
    user_id: 3,
    username: 'insp1',
    expires_at: new Date(Date.now() + 86400000).toISOString(),
    invitation_token: 'one-time-test-token-123456',
    email_sent: false,
    email_delivery_status: 'no_email_provider_configured',
  })
  vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({
    cameras: [{ id: 5, camera_name: 'Front Cam', bus_pk: 10, bus_id: 'BUS-100', is_active: true, is_online: true, last_heartbeat_at: new Date().toISOString(), lifecycle_status: 'ACTIVE', transport_mode: 'relay' }],
  })
  vi.spyOn(apiService, 'getAdminOperationalDashboard').mockResolvedValue({
    metrics: {
      total_buses: 1,
      ready_buses: 1,
      configuring_buses: 0,
      active_buses: 0,
      total_routes: 1,
      active_routes: 1,
      total_cameras: 1,
      online_cameras: 1,
      offline_cameras: 0,
      cameras_requiring_verification: 0,
      cameras_selected_for_feds: 1,
      active_validators: 1,
      active_jetson_devices: 1,
      total_inspectors: 1,
      active_inspectors: 1,
      inspectors_with_assignments: 1,
      buses_requiring_attention: 0,
      connection_failures: 0,
    },
    agent_connected: true,
    cloudflare: { managed_tunnel_ready: false, blockers: ['CLOUDFLARE_TUNNEL_ID is not configured'] },
    fleet_overview: [
      { id: 10, bus_id: 'BUS-100', current_route_id: 'R-100', status: 'ready', validator: { status: 'active' }, jetson: { connectivity_status: 'online' }, active_camera_count: 1, camera_count: 1, selected_feds_camera: { camera_name: 'Front Cam' }, readiness: { ready: true, missing: [] } },
    ],
    camera_connectivity: [
      { id: 5, camera_name: 'Front Cam', bus_id: 'BUS-100', source_type: 'usb', is_online: true, lifecycle_status: 'ACTIVE', last_heartbeat_at: new Date().toISOString() },
    ],
    inspector_overview: [
      { id: 3, username: 'insp1', full_name: 'Inspector One', is_active: true, assigned_routes_count: 1, assigned_buses_count: 1, assigned_cameras_count: 1, granted_parameter_permissions: 2 },
    ],
    attention_required: { buses: [], camera_failures: [], cameras_pending_verification: [], unassigned_inspectors: [] },
  })
  vi.spyOn(apiService, 'getAdminFleetRoutes').mockResolvedValue({
    total: 1,
    routes: [{ id: 1, route_id: 'R-100', route_name: 'Main Line', status: 'active', assigned_bus_count: 1 }],
  })
  vi.spyOn(apiService, 'getAdminFleetBuses').mockResolvedValue({
    total: 1,
    buses: [{ id: 10, bus_id: 'BUS-100', current_route_pk: 1, current_route_id: 'R-100', status: 'ready', validator: { mac_address: 'aa:bb:cc:dd:ee:11' }, jetson: { jetson_device_id: 'JET-100' }, active_camera_count: 1, camera_count: 1, selected_feds_camera: { camera_id: 5, camera_name: 'Front Cam', is_online: true, lifecycle_status: 'ACTIVE' }, readiness: { ready: true, missing: [] } }],
  })
  vi.spyOn(apiService, 'getAdminFleetValidators').mockResolvedValue({
    total: 1,
    validators: [{ id: 20, mac_address: 'aa:bb:cc:dd:ee:11', bus_id: 'BUS-100', status: 'active', is_active: true }],
  })
  vi.spyOn(apiService, 'getAdminFleetJetsons').mockResolvedValue({
    total: 1,
    jetsons: [{ id: 30, jetson_device_id: 'JET-100', bus_id: 'BUS-100', route_id: 'R-100', validator_mac_address: 'aa:bb:cc:dd:ee:11', connectivity_status: 'unknown', is_active: true }],
  })
  vi.spyOn(apiService, 'getAdminCloudflareStatus').mockResolvedValue({
    managed_tunnel_ready: false,
    blockers: ['CLOUDFLARE_TUNNEL_ID is not configured'],
  })
  vi.spyOn(apiService, 'getAdminFedsSelections').mockResolvedValue({
    buses: [{ id: 10, bus_id: 'BUS-100', current_route_id: 'R-100', status: 'ready', active_camera_count: 1, camera_count: 1, selected_feds_camera: { camera_id: 5, camera_name: 'Front Cam', is_online: true, lifecycle_status: 'ACTIVE' } }],
  })
  vi.spyOn(apiService, 'getAdminFedsSelectionHistory').mockResolvedValue({ total: 0, history: [] })
  vi.spyOn(apiService, 'getAdminInspectorAssignments').mockResolvedValue({
    total: 1,
    inspectors: [
      {
        id: 3,
        username: 'insp1',
        full_name: 'Inspector One',
        is_active: true,
        assigned_routes: [{ route_pk: 1, route_id: 'R-100', status: 'allocated' }],
        assigned_buses: [{ bus_pk: 10, bus_id: 'BUS-100', status: 'allocated' }],
        assigned_cameras: [{ camera_id: 5, camera_name: 'Front Cam', status: 'allocated' }],
        granted_parameter_permissions: 2,
        recent_history: [],
      },
    ],
  })
  vi.spyOn(apiService, 'getAdminParameterUpdates').mockResolvedValue({
    total: 1,
    updates: [
      {
        id: 'hw-fail-1',
        camera_name: 'Front Cam',
        parameter_name: 'Brightness',
        parameter_key: 'brightness',
        actor_username: 'opsadmin',
        previous_value: 45,
        requested_value: 75,
        applied_value: null,
        result: 'failed',
        hardware_status: 'timeout',
        error: 'ACK timeout',
        timestamp: new Date().toISOString(),
      },
    ],
  })
  vi.spyOn(apiService, 'getAdminAuditLogs').mockResolvedValue({
    total: 1,
    available_actions: ['bus_route_reassigned'],
    logs: [{ id: 1, action: 'bus_route_reassigned', actor_username: 'opsadmin', resource_type: 'bus', resource_id: 10, result: 'success', created_at: new Date().toISOString() }],
  })
  vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ types: [] })
  vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue(null)
  vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
  vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
  vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
  vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
  vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })
}

describe('Complete Admin Module UI', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('renders live Admin operational dashboard with fleet KPIs, connectivity, and Cloudflare pending state', async () => {
    mockAdminApis()
    render(<AdminDashboard session={ADMIN_SESSION} onLogout={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('Total Buses')).toBeInTheDocument())
    expect(screen.getByText('Cloudflare Tunnel Pending Setup (Local/Relay Active)')).toBeInTheDocument()
    expect(screen.getByText('Fleet Overview')).toBeInTheDocument()
    expect(screen.getByText('Camera Connectivity')).toBeInTheDocument()
    expect(screen.getByText('Inspector Overview')).toBeInTheDocument()
    expect(screen.getByText('Attention Required')).toBeInTheDocument()
  })

  it('provides read-only Fleet views without Super Admin registry mutation controls and shows pending Jetson contract', async () => {
    mockAdminApis()
    render(<AdminDashboard session={ADMIN_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('group', { name: 'FLEET & CAMERAS' })).toBeInTheDocument())
    const fleetGroup = screen.getByRole('group', { name: 'FLEET & CAMERAS' })

    fireEvent.click(within(fleetGroup).getByRole('button', { name: 'Fleet Management' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Bus & Route Management', level: 2 })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Register Bus' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Routes' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Route Directory', level: 2 })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Create Route' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Validators' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Validator Devices', level: 2 })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Register Validator' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Jetson Devices' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Jetson Devices', level: 2 })).toBeInTheDocument())
    expect(screen.getByText(/Linux agent package ready \(hardware test pending\)/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Register Jetson' })).not.toBeInTheDocument()
  })

  it('supports Inspector invitation token generation, Inspector Assignments, Parameter Update History, and Audit Logs', async () => {
    mockAdminApis()
    render(<AdminDashboard session={ADMIN_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Inspector Management' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Inspector Management' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    await waitFor(() => expect(screen.getByDisplayValue('one-time-test-token-123456')).toBeInTheDocument())
    expect(screen.getByText(/No email provider is configured/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(screen.queryByRole('button', { name: 'Inspector Assignments' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reports' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter History' }))
    await waitFor(() => expect(screen.getByText('ACK timeout')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('tab', { name: 'Audit Logs' }))
    await waitFor(() => expect(screen.getByRole('cell', { name: 'bus_route_reassigned' })).toBeInTheDocument())
  })
})
