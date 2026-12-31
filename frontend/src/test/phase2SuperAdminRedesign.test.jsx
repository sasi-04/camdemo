import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CameraStreamProvider } from '../context/CameraStreamContext'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'
import { SUPER_ADMIN_NAV_GROUPS, resolveSuperAdminRoute } from '../config/navigationConfig'
import SuperAdminDashboard from '../pages/SuperAdminDashboard'
import { BusManagementSection } from '../pages/sections/BusManagementSection'

// [MOCKED API TESTS] — Verifies consolidated 9-destination Super Admin IA,
// legacy URL aliases, contextual Bus Detail Drawer, and non-duplicated hubs.
const apiMocks = vi.hoisted(() => ({
  getAdminUsers: vi.fn(),
  getAdminCameras: vi.fn(),
  getParameterTypes: vi.fn(),
  getCameraParameters: vi.fn(),
  getRolePolicies: vi.fn(),
  getCameraPermissions: vi.fn(),
  getQueueStatus: vi.fn(),
  getDlqMessages: vi.fn(),
  getPassengerValidations: vi.fn(),
  getPassengerValidationsPaged: vi.fn(),
  getQueueAudit: vi.fn(),
  getSystemMonitoring: vi.fn(),
  getMonitoringAlerts: vi.fn(),
  getSuperAdminDashboard: vi.fn(),
  getSuperAdminAuditLogs: vi.fn(),
  getFleetRoutes: vi.fn(),
  getFleetBuses: vi.fn(),
  getFleetBusDetail: vi.fn(),
  getFleetValidators: vi.fn(),
  getFleetJetsons: vi.fn(),
  getFedsSelections: vi.fn(),
  getFedsSelectionHistory: vi.fn(),
  getInspectorAssignmentsOverview: vi.fn(),
  getAdminCloudflareStatus: vi.fn(),
  getDiscoveredAgentDevices: vi.fn(),
}))

vi.mock('../services/apiService', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, ...apiMocks }
})

const SA_SESSION = {
  access_token: 'sa-tok',
  username: 'superadmin',
  user_id: 15,
  role: 'super_admin',
}

function wrap(ui, session = SA_SESSION) {
  return render(
    <ThemeProvider>
      <PreferencesProvider>
        <CameraStreamProvider session={session}>{ui}</CameraStreamProvider>
      </PreferencesProvider>
    </ThemeProvider>,
  )
}

describe('Phase 2 Consolidated Super Admin Panel [MOCKED API]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.history.replaceState({}, '', '/overview')
    window.localStorage.clear()
    apiMocks.getAdminUsers.mockResolvedValue({ users: [{ id: 15, username: 'superadmin', role: 'super_admin', is_active: true }] })
    apiMocks.getAdminCameras.mockResolvedValue({ cameras: [] })
    apiMocks.getParameterTypes.mockResolvedValue({ parameter_types: [] })
    apiMocks.getCameraParameters.mockResolvedValue({ parameters: [] })
    apiMocks.getRolePolicies.mockResolvedValue({ policies: [] })
    apiMocks.getCameraPermissions.mockResolvedValue({ permissions: [] })
    apiMocks.getQueueStatus.mockResolvedValue({ stream_length: 0, dlq_length: 0, worker_paused: false })
    apiMocks.getDlqMessages.mockResolvedValue({ messages: [] })
    apiMocks.getPassengerValidations.mockResolvedValue({ validations: [] })
    apiMocks.getPassengerValidationsPaged.mockResolvedValue({ total: 0, items: [] })
    apiMocks.getQueueAudit.mockResolvedValue({ entries: [] })
    apiMocks.getSystemMonitoring.mockResolvedValue({ services: {}, host: {} })
    apiMocks.getMonitoringAlerts.mockResolvedValue({ alerts: [] })
    apiMocks.getSuperAdminDashboard.mockResolvedValue({
      metrics: { total_buses: 1, total_routes: 1, active_routes: 1, total_cameras: 0 },
      buses_requiring_attention: [],
      device_connection_issues: [],
      camera_connectivity_issues: [],
      recent_activity: [],
    })
    apiMocks.getSuperAdminAuditLogs.mockResolvedValue({ total: 0, logs: [] })
    apiMocks.getFleetRoutes.mockResolvedValue({ total: 1, routes: [{ id: 1, route_id: '001', status: 'active', bus_count: 1 }] })
    apiMocks.getFleetBuses.mockResolvedValue({
      total: 1,
      buses: [{
        id: 1,
        bus_id: 'BUS-01',
        current_route_id: '001',
        status: 'configuring',
        active_camera_count: 0,
        camera_count: 0,
        readiness: { ready: false, missing: ['single_active_jetson'] },
      }],
    })
    apiMocks.getFleetBusDetail.mockResolvedValue({
      id: 1,
      bus_id: 'BUS-01',
      registration_number: 'ON-100',
      current_route_id: '001',
      status: 'configuring',
      validator: { mac_address: 'aa:bb:cc:dd:ee:01' },
      jetson: { jetson_device_id: 'seedjetson-bus-001' },
      selected_feds_camera: null,
      readiness: { ready: false, missing: ['at_least_one_active_camera'] },
      cameras: [],
      route_history: [],
      feds_selection_history: [],
    })
    apiMocks.getFleetValidators.mockResolvedValue({ total: 0, validators: [] })
    apiMocks.getFleetJetsons.mockResolvedValue({ total: 0, jetsons: [] })
    apiMocks.getFedsSelections.mockResolvedValue({ buses: [] })
    apiMocks.getFedsSelectionHistory.mockResolvedValue({ history: [] })
    apiMocks.getInspectorAssignmentsOverview.mockResolvedValue({ inspectors: [] })
    apiMocks.getAdminCloudflareStatus.mockResolvedValue({ blockers: [] })
    apiMocks.getDiscoveredAgentDevices.mockResolvedValue({ agent_connected: false, devices: [] })
  })

  it('consolidates Super Admin navigation to exactly 9 destinations with full legacy route mapping', () => {
    const items = SUPER_ADMIN_NAV_GROUPS.flatMap((g) => g.items)
    expect(items).toHaveLength(9)
    expect(items.map(([, label]) => label)).toEqual([
      'Overview',
      'Fleet Management',
      'Camera Management',
      'FEDS Configuration',
      'User Management',
      'Access Management',
      'System Operations',
      'Reports & Audit',
      'System Settings',
    ])

    expect(resolveSuperAdminRoute('/routes')).toMatchObject({ section: 'fleet', tab: 'routes', forbidden: false })
    expect(resolveSuperAdminRoute('/jetsons')).toMatchObject({ section: 'fleet', tab: 'jetsons', forbidden: false })
    expect(resolveSuperAdminRoute('/live-cameras')).toMatchObject({ section: 'cameras', tab: 'live', forbidden: false })
    expect(resolveSuperAdminRoute('/parameter-library')).toMatchObject({ section: 'feds', tab: 'library', forbidden: false })
    expect(resolveSuperAdminRoute('/access-policies')).toMatchObject({ section: 'access', tab: 'policies', forbidden: false })
    expect(resolveSuperAdminRoute('/connectivity')).toMatchObject({ section: 'operations', tab: 'diagnostics', forbidden: false })
    expect(resolveSuperAdminRoute('/audit-logs')).toMatchObject({ section: 'reports', tab: 'audit', forbidden: false })
    expect(resolveSuperAdminRoute('/admin-jetsons')).toMatchObject({ forbidden: true })
  })

  it('navigates across consolidated SA hubs and eliminates duplicate tabs inside Camera Management', async () => {
    wrap(<SuperAdminDashboard session={SA_SESSION} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fleet Management' })).toBeInTheDocument())

    // Fleet hub tabs
    fireEvent.click(screen.getByRole('button', { name: 'Fleet Management' }))
    expect(screen.getByRole('tab', { name: 'Routes' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Buses' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Validators' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Jetson Devices' })).toBeInTheDocument()

    // Camera Management hub has NO duplicate Jetson/FEDS/Cloudflare tabs
    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    expect(screen.getByRole('tab', { name: /Registered Cameras/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Live Status & Preview/i })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Jetson Connectivity' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Cloudflare & Connectivity' })).not.toBeInTheDocument()

    // FEDS Configuration hub tabs
    fireEvent.click(screen.getByRole('button', { name: 'FEDS Configuration' }))
    expect(screen.getByRole('tab', { name: 'Camera Selection' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Global Parameters' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Camera Parameters' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Parameter Values' })).toBeInTheDocument()

    // Access Management hub tabs
    fireEvent.click(screen.getByRole('button', { name: 'Access Management' }))
    expect(screen.getByRole('tab', { name: 'Resource Hierarchy' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Admin Role Policies' })).toBeInTheDocument()

    // Reports & Audit hub tabs
    fireEvent.click(screen.getByRole('button', { name: 'Reports & Audit' }))
    expect(screen.getByRole('tab', { name: 'Operational Reports' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Audit Logs' })).toBeInTheDocument()
  })

  it('opens contextual Bus Detail Drawer with hardware info and navigation shortcuts', async () => {
    const onNavigate = vi.fn()
    wrap(<BusManagementSection onNavigate={onNavigate} />)
    expect(await screen.findByText('BUS-01')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Overview/i }))
    expect(await screen.findByText('Bus BUS-01')).toBeInTheDocument()
    expect(screen.getByText('aa:bb:cc:dd:ee:01')).toBeInTheDocument()
    expect(screen.getByText('seedjetson-bus-001')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open Jetson Devices' }))
    expect(onNavigate).toHaveBeenCalledWith('jetsons')
  })
})
