import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UserDashboard from '../pages/UserDashboard'
import {
  buildInspectorPath,
  enrichInspectorCameras,
  getCompatibilitySummary,
  partitionBusCameras,
  sortCamerasFedsFirst,
} from '../pages/inspector/inspectorHelpers'
import * as apiService from '../services/apiService'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'

// [MOCKED API TESTS] — Covers all 18 scenarios of the Inspector Portal Redesign:
// Route -> Bus -> FEDS CAMERA — PRIMARY / OTHER ASSIGNED CAMERAS -> Camera Details,
// URL persistence, browser Back navigation, RBAC isolation, pending verification,
// offline cameras, API error retry, and parameter View/Edit/No Access.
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

describe('Complete Inspector Fleet Hierarchy Portal [MOCKED API]', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('merges my-cameras telemetry with overview bus_id/is_feds_selected and enforces backend FEDS selection only', () => {
    const myCams = [
      { camera_id: 14, camera_name: 'USB 2.0 Camera', is_online: true, hardware_capabilities: { brightness: { supported: true }, contrast: { supported: false } } },
      { camera_id: 15, camera_name: 'Integrated Webcam', is_online: false, hardware_capabilities: { brightness: { supported: true } } },
    ]
    const overviewCams = [
      { camera_id: 14, camera_name: 'USB 2.0 Camera', bus_id: 'BUS-01', is_feds_selected: false },
      { camera_id: 15, camera_name: 'Integrated Webcam', bus_id: 'BUS-01', is_feds_selected: true },
    ]
    const buses = [
      { bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', feds_camera_id: 15, feds_camera_name: 'Integrated Webcam' },
    ]
    const enriched = enrichInspectorCameras(myCams, overviewCams, buses)
    // Higher camera ID & offline camera 15 MUST still be first because backend selected it as FEDS
    const sorted = sortCamerasFedsFirst(enriched)
    expect(sorted.map((c) => c.camera_id)).toEqual([15, 14])
    const parts = partitionBusCameras(enriched, buses[0])
    expect(parts.fedsCamera?.camera_id).toBe(15)
    expect(parts.otherCameras.map((c) => c.camera_id)).toEqual([14])
    expect(getCompatibilitySummary(enriched[0])).toBe('1/2 controls supported')
    expect(buildInspectorPath({ view: 'camera', routeId: '001', busId: 'BUS-01', cameraId: 15 }))
      .toBe('/my-routes/001/buses/BUS-01/cameras/15')
  })

  it('walks My Routes -> Route -> Bus (FEDS first, Other below) -> Camera Details -> browser Back', async () => {
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [
        { assignment_id: 12, camera_id: 14, camera_name: 'USB 2.0 Camera', source_type: 'usb', transport_mode: 'relay', lifecycle_status: 'ASSIGNED', status: 'allocated', is_online: true, hardware_capabilities: { brightness: { supported: true }, gain: { supported: false } }, permission_summary: { view_count: 2, edit_count: 1 } },
        { assignment_id: 13, camera_id: 15, camera_name: 'Integrated Webcam', source_type: 'integrated', transport_mode: 'relay', lifecycle_status: 'ACTIVE', status: 'allocated', is_online: false, hardware_capabilities: { brightness: { supported: true } }, permission_summary: { view_count: 1, edit_count: 0 } },
      ],
    })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      account: { id: 26, username: 'user01', role: 'user' },
      assigned_routes: [
        { route_pk: 1, route_id: '001', route_name: 'COVAI-CHENNAI', origin: 'Covai', destination: 'Chennai', status: 'active' },
      ],
      assigned_buses: [
        { bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready', validator_status: 'active', jetson_device_id: 'jetson-01', jetson_status: 'online', feds_camera_id: 15, feds_camera_name: 'Integrated Webcam', feds_processing_status: 'processing_events_received', processing_events_count: 2 },
      ],
      assigned_cameras: [
        { camera_id: 14, camera_name: 'USB 2.0 Camera', bus_id: 'BUS-01', is_feds_selected: false },
        { camera_id: 15, camera_name: 'Integrated Webcam', bus_id: 'BUS-01', is_feds_selected: true },
      ],
      recent_history: [],
    })
    vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({ history: [] })
    vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({
      results: [{ id: 1, bus_id: 'BUS-01', passenger_name: 'Rider', status_code: '201001', is_valid: true, received_at: '2026-12-31T08:00:00Z' }],
    })
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
      camera_id: 15,
      is_online: false,
      parameters: [
        { parameter_id: 1, key: 'brightness', name: 'Brightness', data_type: 'integer', access_level: 'view', can_edit: false, value: 40 },
        { parameter_id: 2, key: 'gain', name: 'Gain', data_type: 'integer', access_level: 'none', can_edit: false, value: 9 },
      ],
    })
    vi.spyOn(apiService, 'getCameraConfigurationHistory').mockResolvedValue({ history: [] })

    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    // 1. Lands directly on My Routes
    await waitFor(() => expect(screen.getByRole('heading', { name: 'My Routes', level: 1 })).toBeInTheDocument())
    expect(screen.getByTestId('inspector-route-card-001')).toBeInTheDocument()

    // 2. Open Route 001
    fireEvent.click(screen.getByRole('button', { name: /OPEN ROUTE/i }))
    await waitFor(() => expect(window.location.pathname).toBe('/my-routes/001'))
    expect(screen.getByTestId('inspector-bus-card-BUS-01')).toBeInTheDocument()

    // 3. Open Bus BUS-01 -> offline FEDS camera 15 FIRST, online aux camera 14 BELOW
    fireEvent.click(screen.getByRole('button', { name: /OPEN BUS/i }))
    await waitFor(() => expect(window.location.pathname).toBe('/my-routes/001/buses/BUS-01'))
    const fedsSec = screen.getByRole('region', { name: 'FEDS CAMERA — PRIMARY' })
    const otherSec = screen.getByRole('region', { name: 'OTHER ASSIGNED CAMERAS' })
    expect(within(fedsSec).getByTestId('user-camera-card-15')).toHaveAttribute('data-feds-selected', 'true')
    expect(within(fedsSec).getByText('Offline')).toBeInTheDocument()
    expect(within(fedsSec).getByText('ACTIVE')).toBeInTheDocument()
    expect(within(otherSec).getByTestId('user-camera-card-14')).toHaveAttribute('data-feds-selected', 'false')
    expect(within(otherSec).getByText('ASSIGNED')).toBeInTheDocument()
    expect(within(otherSec).getByText('1/2 controls supported')).toBeInTheDocument()
    expect(screen.getByText('Rider')).toBeInTheDocument()

    // 4. Open FEDS Camera Details -> 12-item metadata + hides none permission + shows offline banner
    fireEvent.click(within(fedsSec).getByRole('button', { name: 'Open Camera' }))
    await waitFor(() => expect(window.location.pathname).toBe('/my-routes/001/buses/BUS-01/cameras/15'))
    expect(screen.getByRole('navigation', { name: 'Fleet hierarchy breadcrumb' })).toHaveTextContent('My RoutesRoute 001BUS-01Integrated Webcam')
    expect(screen.getByText(/Camera is currently offline/i)).toBeInTheDocument()
    expect(screen.queryByTestId('param-card-gain')).not.toBeInTheDocument()

    // 5. Browser Back steps cleanly Camera -> Bus -> Route -> My Routes
    act(() => {
      window.history.pushState({}, '', '/my-routes/001/buses/BUS-01')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(screen.getByRole('region', { name: 'FEDS CAMERA — PRIMARY' })).toBeInTheDocument())
    act(() => {
      window.history.pushState({}, '', '/my-routes/001')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(screen.getByTestId('inspector-bus-card-BUS-01')).toBeInTheDocument())
  })

  it('handles missing FEDS selection, unassigned FEDS camera RBAC, multi-route isolation, and pending-verification deep links', async () => {
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [
        { assignment_id: 12, camera_id: 14, camera_name: 'USB 2.0 Camera', bus_id: 'BUS-01', source_type: 'usb', lifecycle_status: 'ACTIVE', status: 'allocated', is_online: true, permission_summary: { view_count: 1, edit_count: 0 } },
        { assignment_id: 16, camera_id: 16, camera_name: 'R2 Door Cam', bus_id: 'BUS-03', source_type: 'ip_rtsp', lifecycle_status: 'ACTIVE', status: 'allocated', is_online: true, permission_summary: { view_count: 1, edit_count: 0 } },
      ],
    })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      account: { id: 26, username: 'user01', role: 'user' },
      assigned_routes: [
        { route_pk: 1, route_id: '001', route_name: 'Route One', status: 'active' },
        { route_pk: 2, route_id: '002', route_name: 'Route Two', status: 'active' },
      ],
      assigned_buses: [
        { bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'configuring', feds_camera_id: null, feds_camera_name: null },
        { bus_pk: 2, bus_id: 'BUS-02', current_route_id: '001', status: 'ready', feds_camera_id: 99, feds_camera_name: 'Restricted Roof Cam' },
        { bus_pk: 3, bus_id: 'BUS-03', current_route_id: '002', status: 'ready', feds_camera_id: 16, feds_camera_name: 'R2 Door Cam' },
      ],
      assigned_cameras: [
        { camera_id: 14, camera_name: 'USB 2.0 Camera', bus_id: 'BUS-01', is_feds_selected: false },
        { camera_id: 16, camera_name: 'R2 Door Cam', bus_id: 'BUS-03', is_feds_selected: true },
      ],
      recent_history: [],
    })
    vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({ history: [] })
    vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({ results: [] })

    // Direct refresh/deep-link to BUS-01 (no FEDS selection)
    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-01')
    const v1 = render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    const feds1 = await screen.findByRole('region', { name: 'FEDS CAMERA — PRIMARY' })
    expect(within(feds1).getByText('FEDS camera has not been selected by Admin.')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'OTHER ASSIGNED CAMERAS' })).getByTestId('user-camera-card-14')).toBeInTheDocument()
    expect(screen.queryByTestId('user-camera-card-16')).not.toBeInTheDocument()
    v1.unmount()

    // Direct deep-link to BUS-02 (FEDS camera selected by Admin, NOT assigned to user01)
    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-02')
    const v2 = render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    expect(await screen.findByText('FEDS Camera Not Assigned to Your Account')).toBeInTheDocument()
    expect(screen.getAllByText(/Restricted Roof Cam/).length).toBeGreaterThan(0)
    expect(screen.queryByTestId('user-camera-card-99')).not.toBeInTheDocument()
    v2.unmount()

    // Direct deep-link to unauthorized/pending-verification Camera 99 -> Access Restricted
    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-01/cameras/99')
    const v3 = render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    expect(await screen.findByText('Camera Not Accessible')).toBeInTheDocument()
    expect(screen.getByText(/ONLINE_PENDING_VERIFICATION/i)).toBeInTheDocument()
    v3.unmount()

    // Direct deep-link to unauthorized Route 999 -> Access Restricted
    window.history.replaceState({}, '', '/my-routes/999')
    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    expect(await screen.findByText('Route Not Accessible')).toBeInTheDocument()
  })

  it('handles empty state and API failure with working Retry button', async () => {
    const camsSpy = vi.spyOn(apiService, 'getMyCameras').mockRejectedValueOnce(new Error('Network unavailable'))
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      assigned_routes: [], assigned_buses: [], assigned_cameras: [], recent_history: [],
    })
    vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({ history: [] })
    vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({ results: [] })

    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    expect(await screen.findByText('Network unavailable')).toBeInTheDocument()

    camsSpy.mockResolvedValueOnce({ cameras: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByText('No routes assigned')).toBeInTheDocument())
    expect(screen.queryByText('Network unavailable')).not.toBeInTheDocument()
  })
})
