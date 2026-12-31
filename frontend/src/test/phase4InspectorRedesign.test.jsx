import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UserDashboard from '../pages/UserDashboard'
import { INSPECTOR_NAV_GROUPS, resolveInspectorSection } from '../pages/inspector/inspectorHelpers'
import * as apiService from '../services/apiService'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'

// [MOCKED API TESTS] — Verifies Inspector 3-item sidebar (My Routes, Reports, My Profile),
// nested URL routing (/my-routes/:routeId/buses/:busId/cameras/:cameraId),
// FEDS CAMERA — PRIMARY first ordering, Reports CSV export, and My Profile.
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
        lifecycle_status: 'ACTIVE',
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
        lifecycle_status: 'ACTIVE',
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
        jetson_status: 'online',
        feds_camera_id: 10,
        feds_camera_name: 'Bus 01 Front Cam',
        feds_processing_status: 'awaiting_events',
        processing_events_count: 0,
      },
    ],
    assigned_cameras: [
      { camera_id: 10, camera_name: 'Bus 01 Front Cam', bus_id: 'BUS-01', is_feds_selected: true },
      { camera_id: 11, camera_name: 'Bus 01 Rear Cam', bus_id: 'BUS-01', is_feds_selected: false },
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

describe('Inspector Portal Complete Redesign [MOCKED API]', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('defines strictly 3 sidebar destinations (My Routes, Reports, My Profile) and parses nested URLs', () => {
    const items = INSPECTOR_NAV_GROUPS.flatMap((g) => g.items)
    expect(items).toHaveLength(3)
    expect(items.map(([, label]) => label)).toEqual(['My Routes', 'Reports', 'My Profile'])

    expect(resolveInspectorSection('/')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/overview')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/my-buses')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/my-cameras')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/feds-status')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/my-routes/001')).toMatchObject({ section: 'routes', view: 'route', routeId: '001' })
    expect(resolveInspectorSection('/my-routes/001/buses/BUS-01')).toMatchObject({ section: 'routes', view: 'bus', routeId: '001', busId: 'BUS-01' })
    expect(resolveInspectorSection('/my-routes/001/buses/BUS-01/cameras/10')).toMatchObject({
      section: 'routes', view: 'camera', routeId: '001', busId: 'BUS-01', cameraId: '10',
    })
    expect(resolveInspectorSection('/history')).toMatchObject({ section: 'reports', view: 'reports' })
    expect(resolveInspectorSection('/settings')).toMatchObject({ section: 'profile', view: 'profile' })
    // Unauthorized Admin / SA routes isolate safely to My Routes
    expect(resolveInspectorSection('/access-policies')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/admin-jetsons')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/queue-monitor')).toMatchObject({ section: 'routes', view: 'routes' })
    expect(resolveInspectorSection('/audit-logs')).toMatchObject({ section: 'routes', view: 'routes' })
  })

  it('opens My Routes directly, drills Route -> Bus -> FEDS/Other -> Camera, and preserves Reports CSV & My Profile', async () => {
    mockInspectorApis()
    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'My Routes', level: 1 })).toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'My Dashboard' })).not.toBeInTheDocument()
    const sidebar = screen.getByRole('complementary', { name: 'Primary navigation' })
    expect(within(sidebar).queryByRole('button', { name: 'My Buses' })).not.toBeInTheDocument()
    expect(within(sidebar).queryByRole('button', { name: 'My Cameras' })).not.toBeInTheDocument()
    expect(within(sidebar).queryByRole('button', { name: 'FEDS Status' })).not.toBeInTheDocument()

    // Open Route 001 -> Bus BUS-01
    await waitFor(() => expect(screen.getByText('Downtown Loop')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /OPEN ROUTE/i }))
    await waitFor(() => expect(window.location.pathname).toBe('/my-routes/001'))
    expect(screen.getByText('seedjetson-bus-001 (online)')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /OPEN BUS/i }))
    await waitFor(() => expect(window.location.pathname).toBe('/my-routes/001/buses/BUS-01'))
    const fedsSec = screen.getByRole('region', { name: 'FEDS CAMERA — PRIMARY' })
    const otherSec = screen.getByRole('region', { name: 'OTHER ASSIGNED CAMERAS' })
    expect(within(fedsSec).getByText('Bus 01 Front Cam')).toBeInTheDocument()
    expect(within(fedsSec).getAllByText('PRIMARY PROCESSING CAMERA').length).toBeGreaterThan(0)
    expect(within(otherSec).getByText('Bus 01 Rear Cam')).toBeInTheDocument()
    expect(within(otherSec).getByText('View Only')).toBeInTheDocument()
    expect(screen.getByText('No real processing events received yet')).toBeInTheDocument()

    // Reports -> CSV export
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Reports' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled())
    expect(screen.getByText('Brightness')).toBeInTheDocument()

    // My Profile -> scope summary & password change
    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Profile' }))
    await waitFor(() => expect(screen.getByText(/1 route\(s\) · 1 bus\(es\) · 2 camera\(s\)/i)).toBeInTheDocument())
    expect(screen.getByRole('heading', { name: 'Account Details & Security' })).toBeInTheDocument()
  })
})
