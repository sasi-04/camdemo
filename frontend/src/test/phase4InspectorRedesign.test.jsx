import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UserDashboard from '../pages/UserDashboard'
import { INSPECTOR_NAV_GROUPS, resolveInspectorSection } from '../pages/inspector/inspectorHelpers'
import * as apiService from '../services/apiService'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'

// [MOCKED API TESTS] — Verifies Inspector UI decomposition, 7 destinations,
// read-only scope isolation, FEDS Status, Reports CSV export, and My Profile.
// Does NOT represent physical Jetson or PoE camera hardware connectivity.
function wrap(ui) {
  return (
    <ThemeProvider>
      <PreferencesProvider>{ui}</PreferencesProvider>
    </ThemeProvider>
  )
}

const INSPECTOR_SESSION = {
  user_id: '26',
  username: 'user01',
  role: 'user',
  access_token: 'insp-tok',
}

function mockInspectorApis() {
  vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
    cameras: [
      {
        assignment_id: 1,
        camera_id: 10,
        camera_name: 'Bus 01 Front Cam',
        bus_pk: 1,
        bus_id: 'BUS-01',
        source_type: 'ip_rtsp',
        transport_mode: 'relay',
        status: 'allocated',
        is_online: true,
        last_heartbeat_at: new Date().toISOString(),
        permission_summary: { view_count: 1, edit_count: 1 },
      },
      {
        assignment_id: 2,
        camera_id: 11,
        camera_name: 'Bus 01 Rear Cam',
        bus_pk: 1,
        bus_id: 'BUS-01',
        source_type: 'ip_rtsp',
        transport_mode: 'relay',
        status: 'allocated',
        is_online: false,
        last_heartbeat_at: null,
        permission_summary: { view_count: 2, edit_count: 0 },
      },
    ],
  })
  vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
    account: { id: 26, username: 'user01', full_name: 'Inspector User', role: 'user' },
    metrics: { assigned_routes: 1, assigned_buses: 1, assigned_cameras: 2, online_cameras: 1 },
    assigned_routes: [
      { route_pk: 1, route_id: '001', route_name: 'Downtown Loop', origin: 'Central', destination: 'Airport', status: 'active' },
    ],
    assigned_buses: [
      {
        bus_pk: 1,
        bus_id: 'BUS-01',
        current_route_id: '001',
        status: 'ready',
        validator_status: 'active',
        jetson_device_id: 'seedjetson-bus-001',
        feds_camera_name: 'Bus 01 Front Cam',
        feds_processing_status: 'awaiting_events',
        processing_events_count: 0,
      },
    ],
    recent_history: [],
  })
  vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({
    history: [
      {
        id: 1,
        camera_id: 10,
        camera_name: 'Bus 01 Front Cam',
        parameter_name: 'Brightness',
        parameter_key: 'brightness',
        old_value: 50,
        new_value: 60,
        simulated: false,
        scope: 'user',
        changed_by_username: 'user01',
        changed_at: '2026-12-30T10:00:00Z',
      },
    ],
  })
  vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({ results: [] })
  vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
    camera_id: 10,
    is_online: true,
    parameters: [
      { parameter_id: 1, key: 'brightness', name: 'Brightness', data_type: 'integer', access_level: 'edit', can_edit: true, value: 60, validation_rules: { min: 0, max: 100 } },
      { parameter_id: 2, key: 'contrast', name: 'Contrast', data_type: 'integer', access_level: 'view', can_edit: false, value: 50, validation_rules: { min: 0, max: 100 } },
    ],
  })
  vi.spyOn(apiService, 'getCameraConfigurationHistory').mockResolvedValue({ history: [] })
}

describe('Phase 4 Inspector Panel Redesign [MOCKED API]', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('defines exactly 7 Inspector navigation destinations and maps legacy & restricted URLs safely', () => {
    const items = INSPECTOR_NAV_GROUPS.flatMap((g) => g.items)
    expect(items).toHaveLength(7)
    expect(items.map(([, label]) => label)).toEqual([
      'My Dashboard',
      'My Routes',
      'My Buses',
      'My Cameras',
      'FEDS Status',
      'Reports',
      'My Profile',
    ])
    expect(resolveInspectorSection('/my-routes')).toEqual({ section: 'routes', cameraView: 'grid' })
    expect(resolveInspectorSection('/fleet')).toEqual({ section: 'buses', cameraView: 'grid' })
    expect(resolveInspectorSection('/my-cameras')).toEqual({ section: 'cameras', cameraView: 'grid' })
    expect(resolveInspectorSection('/configuration')).toEqual({ section: 'cameras', cameraView: 'parameters' })
    expect(resolveInspectorSection('/history')).toEqual({ section: 'reports', cameraView: 'grid' })
    expect(resolveInspectorSection('/settings')).toEqual({ section: 'profile', cameraView: 'grid' })
    // Unauthorized Admin / SA routes isolate safely to My Dashboard
    expect(resolveInspectorSection('/access-policies')).toEqual({ section: 'overview', cameraView: 'grid' })
    expect(resolveInspectorSection('/admin-jetsons')).toEqual({ section: 'overview', cameraView: 'grid' })
    expect(resolveInspectorSection('/queue-monitor')).toEqual({ section: 'overview', cameraView: 'grid' })
    expect(resolveInspectorSection('/audit-logs')).toEqual({ section: 'overview', cameraView: 'grid' })
  })

  it('navigates cleanly across all 7 destinations with contextual Route/Bus drawers, FEDS Status empty state, Reports CSV, and no fleet/admin mutations', async () => {
    mockInspectorApis()
    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))

    // My Dashboard
    await waitFor(() => expect(screen.getByRole('heading', { name: 'My Dashboard', level: 1 })).toBeInTheDocument())
    expect(screen.getByText(/1 assigned camera is currently offline/i)).toBeInTheDocument()
    expect(screen.getByText('Recent Activity')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Role Access Policies' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Register Bus' })).not.toBeInTheDocument()

    const sidebar = screen.getByRole('complementary', { name: 'Primary navigation' })

    // My Routes -> Detail drawer
    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Routes' }))
    await waitFor(() => expect(screen.getByText('Downtown Loop')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    await waitFor(() => expect(screen.getByText('Your Assigned Buses on This Route (1)')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // My Buses -> Detail drawer (read-only, no fleet edit controls)
    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Buses' }))
    await waitFor(() => expect(screen.getByText('seedjetson-bus-001')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Register Bus' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    await waitFor(() => expect(screen.getByText('Your Permitted Cameras on This Bus (2)')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // My Cameras -> View/Edit indicators & filter
    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Cameras' }))
    await waitFor(() => expect(screen.getByText('Bus 01 Front Cam')).toBeInTheDocument())
    expect(screen.getByText('Bus 01 Rear Cam')).toBeInTheDocument()
    expect(screen.getByText('Edit')).toBeInTheDocument()
    expect(screen.getByText('View Only')).toBeInTheDocument()

    // FEDS Status -> honest empty state, no camera selection button
    fireEvent.click(within(sidebar).getByRole('button', { name: 'FEDS Status' }))
    await waitFor(() => expect(screen.getByText('No real processing events received yet')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /Select FEDS Camera/i })).not.toBeInTheDocument()

    // Reports -> Parameter history & Processing Events tabs + Export CSV
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Reports' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled())
    expect(screen.getByText('Brightness')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /Processing Events/i }))
    await waitFor(() => expect(screen.getByText('No processing events available')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled()

    // My Profile -> scope summary & password change section
    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Profile' }))
    await waitFor(() => expect(screen.getByText(/1 route\(s\) · 1 bus\(es\) · 2 camera\(s\)/i)).toBeInTheDocument())
    expect(screen.getByRole('heading', { name: 'Account Details & Security' })).toBeInTheDocument()
  })
})
