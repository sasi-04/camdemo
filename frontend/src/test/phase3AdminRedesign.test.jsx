import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AdminDashboard from '../pages/AdminDashboard'
import { ADMIN_NAV_GROUPS, resolveAdminRoute } from '../config/navigationConfig'
import * as apiService from '../services/apiService'

// [MOCKED API TESTS] — Software UI, navigation, RBAC, and hub verification only.
// Does NOT represent physical Seed Jetson or PoE camera hardware connectivity.
const ADMIN_SESSION = {
  access_token: 'adm-tok',
  username: 'opsadmin',
  user_id: '2',
  role: 'admin',
  can_create_inspectors: true,
}

function mockAdminRedesignApis() {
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
        assigned_routes: [{ route_pk: 1, route_id: '001', status: 'allocated' }],
        assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', status: 'allocated' }],
        assigned_cameras: [{ camera_id: 5, camera_name: 'Front Cam', status: 'allocated' }],
        granted_parameter_permissions: 1,
        has_pending_invitation: false,
      },
    ],
  })
  vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({
    cameras: [
      {
        id: 5,
        camera_name: 'Front Cam',
        bus_pk: 1,
        bus_id: 'BUS-01',
        is_active: true,
        is_online: true,
        last_heartbeat_at: new Date().toISOString(),
        lifecycle_status: 'ACTIVE',
        transport_mode: 'relay',
      },
    ],
  })
  vi.spyOn(apiService, 'getAdminOperationalDashboard').mockResolvedValue({
    metrics: {
      total_buses: 1,
      ready_buses: 0,
      configuring_buses: 1,
      active_buses: 0,
      total_routes: 1,
      active_routes: 1,
      total_cameras: 1,
      online_cameras: 1,
      offline_cameras: 0,
      cameras_requiring_verification: 0,
      cameras_selected_for_feds: 0,
      active_validators: 0,
      active_jetson_devices: 0,
      total_inspectors: 1,
      active_inspectors: 1,
      inspectors_with_assignments: 1,
      buses_requiring_attention: 1,
      connection_failures: 0,
    },
    agent_connected: false,
    cloudflare: { managed_tunnel_ready: false, blockers: ['CLOUDFLARE_TUNNEL_ID is not configured'] },
    fleet_overview: [
      { id: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'configuring', validator: null, jetson: null, active_camera_count: 1, camera_count: 1, selected_feds_camera: null, readiness: { ready: false, missing: ['validator', 'jetson'] } },
    ],
    camera_connectivity: [],
    inspector_overview: [],
    attention_required: { buses: [{ id: 1, bus_id: 'BUS-01', missing: ['validator', 'jetson'] }], camera_failures: [], cameras_pending_verification: [], unassigned_inspectors: [] },
  })
  vi.spyOn(apiService, 'getAdminFleetRoutes').mockResolvedValue({ total: 1, routes: [{ id: 1, route_id: '001', route_name: 'Main Line', status: 'active', assigned_bus_count: 1 }] })
  vi.spyOn(apiService, 'getAdminFleetBuses').mockResolvedValue({
    total: 1,
    buses: [{ id: 1, bus_id: 'BUS-01', current_route_pk: 1, current_route_id: '001', status: 'configuring', active_camera_count: 1, camera_count: 1, readiness: { ready: false, missing: ['validator', 'jetson'] } }],
  })
  vi.spyOn(apiService, 'getAdminFleetValidators').mockResolvedValue({ total: 0, validators: [] })
  vi.spyOn(apiService, 'getAdminFleetJetsons').mockResolvedValue({ total: 0, jetsons: [] })
  vi.spyOn(apiService, 'getAdminFedsSelections').mockResolvedValue({ buses: [] })
  vi.spyOn(apiService, 'getAdminFedsSelectionHistory').mockResolvedValue({ total: 0, history: [] })
  vi.spyOn(apiService, 'getAdminInspectorAssignments').mockResolvedValue({ total: 0, inspectors: [] })
  vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ types: [] })
  vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getAdminParameterUpdates').mockResolvedValue({ total: 0, updates: [] })
  vi.spyOn(apiService, 'getAdminAuditLogs').mockResolvedValue({
    total: 1,
    available_actions: ['camera_bus_assigned'],
    logs: [{ id: 7, action: 'camera_bus_assigned', actor_username: 'opsadmin', resource_type: 'camera', resource_id: 5, result: 'success', created_at: new Date().toISOString() }],
  })
  vi.spyOn(apiService, 'getAdminCloudflareStatus').mockResolvedValue({
    managed_tunnel_ready: false,
    blockers: ['CLOUDFLARE_TUNNEL_ID is not configured'],
    tunnel: { managed_tunnel_ready: false, blockers: ['CLOUDFLARE_TUNNEL_ID is not configured'] },
    jetson_agent: { connected: false, agent_id: null, last_heartbeat_at: null },
    agent_auth: { token_configured: true },
    websocket: { agent_ws_path: '/api/v1/camera-agent/ws', agent_ws_connected: false, frontend_ws_connections: 1 },
    discovery: { discovered_count: 0 },
    cameras: { total: 1, online: 1, cloudflare_mapped_count: 0, items: [] },
  })
  vi.spyOn(apiService, 'getDiscoveredAgentDevices').mockResolvedValue({ agent_connected: false, devices: [] })
  vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue({ redis: { connected: true }, dlq_length: 0, worker: { alive: true, paused: false }, metrics: { duplicates_skipped: 2 } })
  vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
  vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([
    { id: 101, bus_id: 'BUS-01', username: 'insp1', passenger_name: 'Alice Rider', status_code: '201', is_valid: true, message_id: 'm-101', received_at: new Date().toISOString() },
  ])
  vi.spyOn(apiService, 'getPassengerValidationsPaged').mockRejectedValue(new Error('use fallback'))
  vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
  vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
  vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 1, alerts: [{ id: 'a1', title: 'Test Alert', severity: 'warning' }], history: [] })
}

describe('Phase 3 Admin Panel Redesign [MOCKED API]', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
  })

  it('consolidates Admin navigation to 8 destinations, preserves legacy aliases, and blocks Super Admin routes', () => {
    const items = ADMIN_NAV_GROUPS.flatMap((g) => g.items)
    expect(items).toHaveLength(8)
    expect(items.map(([, label]) => label)).toEqual([
      'Overview',
      'Fleet Management',
      'Camera Management',
      'FEDS Operations',
      'Inspector Management',
      'Assignments',
      'Monitoring',
      'Reports',
    ])
    expect(resolveAdminRoute('/bus-routes', '')).toEqual({ section: 'fleet', tab: 'buses', forbidden: false })
    expect(resolveAdminRoute('/admin-jetsons', '')).toEqual({ section: 'fleet', tab: 'jetsons', forbidden: false })
    expect(resolveAdminRoute('/live-cameras', '')).toEqual({ section: 'cameras', tab: 'live', forbidden: false })
    expect(resolveAdminRoute('/admin-feds-selections', '')).toEqual({ section: 'feds', tab: 'selection', forbidden: false })
    expect(resolveAdminRoute('/parameter-updates', '')).toEqual({ section: 'reports', tab: 'parameters', forbidden: false })
    expect(resolveAdminRoute('/connectivity', '')).toEqual({ section: 'monitoring', tab: 'diagnostics', forbidden: false })
    expect(resolveAdminRoute('/user-permissions', '')).toEqual({ section: 'access', tab: 'permissions', forbidden: false })
    expect(resolveAdminRoute('/settings', '')).toEqual({ section: 'settings', tab: null, forbidden: false })
    expect(resolveAdminRoute('/access-policies', '').forbidden).toBe(true)
    expect(resolveAdminRoute('/buses', '').forbidden).toBe(true)
    expect(resolveAdminRoute('/jetsons', '').forbidden).toBe(true)
    expect(resolveAdminRoute('/audit-logs', '').forbidden).toBe(true)
  })

  it('fixes Admin /reports (UX-004) with Operational Reports CSV export, Parameter History, and Audit Logs, and shows Recent Activities on Overview', async () => {
    mockAdminRedesignApis()
    render(<AdminDashboard session={ADMIN_SESSION} onLogout={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('Recent Activities')).toBeInTheDocument())
    expect(screen.getByText('camera_bus_assigned')).toBeInTheDocument()
    expect(screen.getByText('1 Active Alert(s)')).toBeInTheDocument()

    // Unified Camera Management removes duplicate tabs & shortcuts navigate safely (NOT SA-only!)
    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Live Status & Preview' })).toBeInTheDocument())
    expect(screen.queryByRole('tab', { name: 'Jetson Connectivity' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Cloudflare & Connectivity' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Jetsons' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Jetson Devices', level: 2 })).toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'Super Admin Permission Required' })).not.toBeInTheDocument()

    // Reports hub exposes Operational Reports + CSV export, Parameter History, and Audit Logs
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled())
    expect(screen.getByText('Alice Rider')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Parameter History' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Audit Logs' })).toBeInTheDocument()

    // Settings remains accessible from header icon button
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await waitFor(() => expect(window.location.pathname).toBe('/settings'))
  })

  it('clarifies Linux SeedJetson as primary and Windows start_agent.ps1 as optional lab host inside Monitoring Diagnostics (UX-012)', async () => {
    mockAdminRedesignApis()
    render(<AdminDashboard session={ADMIN_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Monitoring' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }))
    await waitFor(() => expect(screen.getByText('Troubleshooting Guidance')).toBeInTheDocument())
    expect(screen.getByText(/Optional Windows Lab Host Only/i)).toBeInTheDocument()
    expect(screen.getByText(/start_jetson_agent\.sh/i)).toBeInTheDocument()
  })
})
