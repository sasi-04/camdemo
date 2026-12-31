import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import {
  ADMIN_NAV_GROUPS,
  SUPER_ADMIN_NAV_GROUPS,
  resolveAdminRoute,
  resolveSuperAdminRoute,
} from '../config/navigationConfig'
import { INSPECTOR_NAV_GROUPS, resolveInspectorSection } from '../pages/inspector/inspectorHelpers'
import * as apiService from '../services/apiService'

// [MOCKED API TESTS] — Verifies cross-role integration inside App.jsx across
// Super Admin (9 navs), Admin (8 navs), and Inspector (7 navs), including
// direct URL isolation, legacy route aliases, and logout session clearing.
// Does NOT represent physical Seed Jetson or PoE camera hardware connectivity.
function mockSharedPlatformApis() {
  vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({
    users: [
      { id: 15, username: 'superadmin', full_name: 'Super Administrator', phone_number: '9000000001', age: 35, role: 'super_admin', is_active: true, can_create_inspectors: true },
      { id: 13, username: 'admin', full_name: 'Ops Admin', phone_number: '9000000002', age: 31, role: 'admin', is_active: true, can_create_inspectors: true },
      { id: 26, username: 'user01', full_name: 'Inspector One', phone_number: '9000000003', age: 27, role: 'user', is_active: true },
    ],
  })
  vi.spyOn(apiService, 'getAdminInspectors').mockResolvedValue({
    total: 1,
    inspectors: [
      {
        id: 26,
        username: 'user01',
        full_name: 'Inspector One',
        phone_number: '9000000003',
        age: 27,
        role: 'user',
        is_active: true,
        assigned_routes: [{ route_pk: 1, route_id: '001', status: 'allocated' }],
        assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', status: 'allocated' }],
        assigned_cameras: [{ camera_id: 10, camera_name: 'Bus 01 PoE Cam', status: 'allocated' }],
        granted_parameter_permissions: 2,
      },
    ],
  })
  vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({
    cameras: [
      {
        id: 10,
        camera_name: 'Bus 01 PoE Cam',
        bus_pk: 1,
        bus_id: 'BUS-01',
        source_type: 'ip_rtsp',
        is_active: true,
        is_online: true,
        last_heartbeat_at: new Date().toISOString(),
        lifecycle_status: 'ACTIVE',
        transport_mode: 'relay',
      },
    ],
  })
  vi.spyOn(apiService, 'getSuperAdminDashboard').mockResolvedValue({
    metrics: { total_routes: 1, active_routes: 1, total_buses: 1, ready_buses: 1, total_cameras: 1, online_cameras: 1, total_admins: 1, total_inspectors: 1 },
    buses_requiring_attention: [],
    buses_missing_configuration: [],
    device_connection_issues: [],
    camera_connectivity_issues: [],
    recent_activity: [],
  })
  vi.spyOn(apiService, 'getAdminOperationalDashboard').mockResolvedValue({
    metrics: { total_routes: 1, active_routes: 1, total_buses: 1, ready_buses: 1, total_cameras: 1, online_cameras: 1, total_inspectors: 1, active_inspectors: 1 },
    agent_connected: false,
    cloudflare: { managed_tunnel_ready: false, blockers: [] },
    fleet_overview: [],
    camera_connectivity: [],
    inspector_overview: [],
    attention_required: { buses: [], camera_failures: [], cameras_pending_verification: [], unassigned_inspectors: [] },
  })
  vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: [] })
  vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ parameter_types: [] })
  vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ types: [] })
  vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
  vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getFleetRoutes').mockResolvedValue({ total: 1, routes: [{ id: 1, route_id: '001', status: 'active' }] })
  vi.spyOn(apiService, 'getFleetBuses').mockResolvedValue({ total: 1, buses: [{ id: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready' }] })
  vi.spyOn(apiService, 'getFleetValidators').mockResolvedValue({ total: 0, validators: [] })
  vi.spyOn(apiService, 'getFleetJetsons').mockResolvedValue({ total: 0, jetsons: [] })
  vi.spyOn(apiService, 'getAdminFleetRoutes').mockResolvedValue({ total: 1, routes: [{ id: 1, route_id: '001', status: 'active' }] })
  vi.spyOn(apiService, 'getAdminFleetBuses').mockResolvedValue({ total: 1, buses: [{ id: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready' }] })
  vi.spyOn(apiService, 'getAdminFleetValidators').mockResolvedValue({ total: 0, validators: [] })
  vi.spyOn(apiService, 'getAdminFleetJetsons').mockResolvedValue({ total: 0, jetsons: [] })
  vi.spyOn(apiService, 'getFedsSelections').mockResolvedValue({ buses: [] })
  vi.spyOn(apiService, 'getFedsSelectionHistory').mockResolvedValue({ total: 0, history: [] })
  vi.spyOn(apiService, 'getAdminFedsSelections').mockResolvedValue({ buses: [] })
  vi.spyOn(apiService, 'getAdminFedsSelectionHistory').mockResolvedValue({ total: 0, history: [] })
  vi.spyOn(apiService, 'getInspectorAssignmentsOverview').mockResolvedValue({ total: 0, inspectors: [] })
  vi.spyOn(apiService, 'getAdminInspectorAssignments').mockResolvedValue({ total: 0, inspectors: [] })
  vi.spyOn(apiService, 'getSuperAdminAuditLogs').mockResolvedValue({ total: 0, available_actions: [], logs: [] })
  vi.spyOn(apiService, 'getAdminAuditLogs').mockResolvedValue({ total: 0, available_actions: [], logs: [] })
  vi.spyOn(apiService, 'getAdminParameterUpdates').mockResolvedValue({ total: 0, updates: [] })
  vi.spyOn(apiService, 'getAdminCloudflareStatus').mockResolvedValue({ managed_tunnel_ready: false, blockers: [] })
  vi.spyOn(apiService, 'getDiscoveredAgentDevices').mockResolvedValue({ agent_connected: false, devices: [] })
  vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue({ redis: { connected: true }, dlq_length: 0, worker: { alive: true, paused: false } })
  vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
  vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
  vi.spyOn(apiService, 'getPassengerValidationsPaged').mockRejectedValue(new Error('fallback'))
  vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
  vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
  vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })
  vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
    cameras: [{ assignment_id: 1, camera_id: 10, camera_name: 'Bus 01 PoE Cam', bus_id: 'BUS-01', status: 'allocated', is_online: true, permission_summary: { view_count: 1, edit_count: 1 } }],
  })
  vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
    account: { id: 26, username: 'user01', full_name: 'Inspector One', role: 'user' },
    metrics: { assigned_routes: 1, assigned_buses: 1, assigned_cameras: 1, online_cameras: 1 },
    assigned_routes: [{ route_pk: 1, route_id: '001', status: 'active' }],
    assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready', feds_camera_name: 'Bus 01 PoE Cam', feds_processing_status: 'awaiting_events' }],
    recent_history: [],
  })
  vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({ history: [] })
  vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({ results: [] })
}

function setSession(role, username, userId, canCreateInspectors = false) {
  sessionStorage.clear()
  sessionStorage.setItem('access_token', `${role}-tok`)
  sessionStorage.setItem('refresh_token', `${role}-ref`)
  sessionStorage.setItem('role', role)
  sessionStorage.setItem('username', username)
  sessionStorage.setItem('user_id', String(userId))
  sessionStorage.setItem('can_create_inspectors', String(canCreateInspectors))
}

describe('Phase 5 Platform Integration & Cross-Role Verification [MOCKED API]', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
    localStorage.clear()
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
  })

  it('maintains 9 SA / 8 Admin / 3 Inspector unique destinations with consistent cross-role route boundaries', () => {
    const saLabels = SUPER_ADMIN_NAV_GROUPS.flatMap((g) => g.items).map(([, l]) => l)
    const adminLabels = ADMIN_NAV_GROUPS.flatMap((g) => g.items).map(([, l]) => l)
    const inspLabels = INSPECTOR_NAV_GROUPS.flatMap((g) => g.items).map(([, l]) => l)

    expect(saLabels).toHaveLength(9)
    expect(new Set(saLabels).size).toBe(9)
    expect(adminLabels).toHaveLength(8)
    expect(new Set(adminLabels).size).toBe(8)
    expect(inspLabels).toHaveLength(3)
    expect(new Set(inspLabels).size).toBe(3)
    expect(inspLabels).toEqual(['My Routes', 'Reports', 'My Profile'])

    // Cross-role route guards remain mutually consistent
    expect(resolveSuperAdminRoute('/admin-jetsons', '').forbidden).toBe(true)
    expect(resolveAdminRoute('/jetsons', '').forbidden).toBe(true)
    expect(resolveAdminRoute('/access-policies', '').forbidden).toBe(true)
    expect(resolveAdminRoute('/audit-logs', '').forbidden).toBe(true)
    expect(resolveInspectorSection('/access-policies')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/admin-jetsons')).toMatchObject({ section: 'routes', view: 'routes' })
  })

  it('mounts Super Admin, Admin, and Inspector inside App.jsx with strict role separation and clean logout', async () => {
    mockSharedPlatformApis()

    // 1. Super Admin
    setSession('super_admin', 'superadmin', 15, true)
    const sa = render(<App />)
    await waitFor(() => expect(screen.getByText('Platform Governance')).toBeInTheDocument())
    const saNav = screen.getByRole('complementary', { name: 'Primary navigation' })
    expect(within(saNav).getByRole('button', { name: 'FEDS Configuration' })).toBeInTheDocument()
    expect(within(saNav).getByRole('button', { name: 'System Settings' })).toBeInTheDocument()
    fireEvent.click(within(saNav).getByRole('button', { name: 'Logout' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument())
    expect(sessionStorage.getItem('access_token')).toBeNull()
    sa.unmount()

    // 2. Admin (blocked from SA-only URL /access-policies)
    setSession('admin', 'admin', 13, true)
    window.history.replaceState({}, '', '/access-policies')
    const adm = render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Super Admin Permission Required' })).toBeInTheDocument())
    expect(screen.getByText('Operations Console')).toBeInTheDocument()
    const admNav = screen.getByRole('complementary', { name: 'Primary navigation' })
    expect(within(admNav).getByRole('button', { name: 'FEDS Operations' })).toBeInTheDocument()
    expect(within(admNav).queryByRole('button', { name: 'System Settings' })).not.toBeInTheDocument()
    adm.unmount()

    // 3. Inspector (isolated from /access-policies and sees only My Routes, Reports, My Profile)
    setSession('user', 'user01', 26, false)
    window.history.replaceState({}, '', '/access-policies')
    const insp = render(<App />)
    await waitFor(() => expect(screen.getByText('Inspector Portal')).toBeInTheDocument())
    const inspNav = screen.getByRole('complementary', { name: 'Primary navigation' })
    expect(within(inspNav).getByRole('button', { name: 'My Routes' })).toBeInTheDocument()
    expect(within(inspNav).getByRole('button', { name: 'Reports' })).toBeInTheDocument()
    expect(within(inspNav).getByRole('button', { name: 'My Profile' })).toBeInTheDocument()
    expect(within(inspNav).queryByRole('button', { name: 'FEDS Status' })).not.toBeInTheDocument()
    expect(within(inspNav).queryByRole('button', { name: 'Camera Management' })).not.toBeInTheDocument()
    expect(within(inspNav).queryByRole('button', { name: 'Inspector Management' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Register Bus' })).not.toBeInTheDocument()
    insp.unmount()
  })
})
