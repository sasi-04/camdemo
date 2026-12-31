import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UserDashboard from '../pages/UserDashboard'
import {
  enrichInspectorCameras,
  getCompatibilitySummary,
  partitionBusCameras,
  sortCamerasFedsFirst,
} from '../pages/inspector/inspectorHelpers'
import * as apiService from '../services/apiService'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'

// [MOCKED API TESTS] — Verifies Inspector Route -> Bus -> Camera hierarchy,
// FEDS Camera first ordering, missing FEDS selection honesty, RBAC isolation,
// and merging of my-cameras + inspector/overview fields without backend changes.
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

describe('Inspector Fleet Hierarchy & FEDS Camera Presentation [MOCKED API]', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it('merges my-cameras telemetry with overview bus_id/is_feds_selected and partitions FEDS camera first', () => {
    // Real production my-cameras omits bus_id and is_feds_selected
    const myCams = [
      { camera_id: 14, camera_name: 'USB 2.0 Camera', is_online: true, hardware_capabilities: { brightness: { supported: true }, contrast: { supported: false } } },
      { camera_id: 15, camera_name: 'Integrated Webcam', is_online: true, hardware_capabilities: { brightness: { supported: true } } },
    ]
    const overviewCams = [
      { camera_id: 14, camera_name: 'USB 2.0 Camera', bus_id: 'BUS-01', is_feds_selected: false },
      { camera_id: 15, camera_name: 'Integrated Webcam', bus_id: 'BUS-01', is_feds_selected: true },
    ]
    const buses = [
      { bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', feds_camera_id: 15, feds_camera_name: 'Integrated Webcam' },
    ]
    const enriched = enrichInspectorCameras(myCams, overviewCams, buses)
    expect(enriched[0]).toMatchObject({ camera_id: 14, bus_id: 'BUS-01', route_id: '001', is_feds_selected: false })
    expect(enriched[1]).toMatchObject({ camera_id: 15, bus_id: 'BUS-01', route_id: '001', is_feds_selected: true })

    const sorted = sortCamerasFedsFirst(enriched)
    expect(sorted.map((c) => c.camera_id)).toEqual([15, 14])

    const parts = partitionBusCameras(enriched, buses[0])
    expect(parts.fedsCamera?.camera_id).toBe(15)
    expect(parts.otherCameras.map((c) => c.camera_id)).toEqual([14])
    expect(getCompatibilitySummary(enriched[0])).toBe('1/2 controls supported')
    expect(getCompatibilitySummary({ hardware_capabilities: {} })).toBe('Not reported')
  })

  it('never auto-selects a FEDS camera when bus has no Admin selection', () => {
    const cams = [
      { camera_id: 14, camera_name: 'USB 2.0 Camera', bus_id: 'BUS-01', is_feds_selected: false },
      { camera_id: 15, camera_name: 'Integrated Webcam', bus_id: 'BUS-01', is_feds_selected: false },
    ]
    const bus = { bus_pk: 1, bus_id: 'BUS-01', feds_camera_id: null, feds_camera_name: null }
    const parts = partitionBusCameras(cams, bus)
    expect(parts.fedsCamera).toBeNull()
    expect(parts.hasAdminSelection).toBe(false)
    expect(parts.otherCameras.map((c) => c.camera_id)).toEqual([14, 15])
  })

  it('drills Route -> Bus -> FEDS Camera first / Other Assigned Cameras -> Camera Details with real permissions', async () => {
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [
        {
          assignment_id: 12,
          camera_id: 14,
          camera_name: 'USB 2.0 Camera',
          source_type: 'usb',
          transport_mode: 'relay',
          status: 'allocated',
          is_online: true,
          hardware_capabilities: { brightness: { supported: true }, gain: { supported: false } },
          permission_summary: { view_count: 2, edit_count: 1 },
        },
        {
          assignment_id: 13,
          camera_id: 15,
          camera_name: 'Integrated Webcam',
          source_type: 'integrated',
          transport_mode: 'relay',
          status: 'allocated',
          is_online: true,
          hardware_capabilities: { brightness: { supported: true }, contrast: { supported: true } },
          permission_summary: { view_count: 1, edit_count: 0 },
        },
      ],
    })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      account: { id: 26, username: 'user01', role: 'user' },
      metrics: { assigned_routes: 1, assigned_buses: 1, assigned_cameras: 2, online_cameras: 2 },
      assigned_routes: [
        { route_pk: 1, route_id: '001', route_name: 'COVAI-CHENNAI', origin: 'Covai', destination: 'Chennai', status: 'active' },
      ],
      assigned_buses: [
        {
          bus_pk: 1,
          bus_id: 'BUS-01',
          current_route_id: '001',
          status: 'ready',
          validator_status: 'active',
          jetson_device_id: 'seedjetson-01',
          jetson_status: 'online',
          feds_camera_id: 15,
          feds_camera_name: 'Integrated Webcam',
          feds_processing_status: 'processing_events_received',
          processing_events_count: 4,
        },
      ],
      assigned_cameras: [
        { camera_id: 14, camera_name: 'USB 2.0 Camera', bus_id: 'BUS-01', is_feds_selected: false },
        { camera_id: 15, camera_name: 'Integrated Webcam', bus_id: 'BUS-01', is_feds_selected: true },
      ],
      recent_history: [],
    })
    vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({ history: [] })
    vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({ results: [] })
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
      camera_id: 15,
      is_online: true,
      parameters: [
        { parameter_id: 1, key: 'brightness', name: 'Brightness', data_type: 'integer', access_level: 'view', can_edit: false, value: 40 },
        { parameter_id: 2, key: 'gain', name: 'Gain', data_type: 'integer', access_level: 'none', can_edit: false, value: 5 },
      ],
    })
    vi.spyOn(apiService, 'getCameraConfigurationHistory').mockResolvedValue({ history: [] })

    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'My Dashboard', level: 1 })).toBeInTheDocument())

    // 0. My Dashboard has NO direct camera preview grid or camera cards
    expect(screen.queryByText('My available cameras')).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-camera-card-14')).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-camera-card-15')).not.toBeInTheDocument()

    // 1. View My Routes -> click route row -> Open Bus
    fireEvent.click(screen.getAllByRole('button', { name: /View My Routes/i })[0])
    await waitFor(() => expect(screen.getByText('COVAI-CHENNAI')).toBeInTheDocument())
    fireEvent.click(screen.getByText('COVAI-CHENNAI'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open Bus' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Open Bus' }))

    // 2. Bus Details shows FEDS Camera section BEFORE Other Assigned Cameras
    await waitFor(() => expect(screen.getByRole('region', { name: 'FEDS Camera' })).toBeInTheDocument())
    const fedsSection = screen.getByRole('region', { name: 'FEDS Camera' })
    const otherSection = screen.getByRole('region', { name: 'Other Assigned Cameras' })
    expect(within(fedsSection).getByTestId('user-camera-card-15')).toHaveAttribute('data-feds-selected', 'true')
    expect(within(fedsSection).getAllByText('FEDS Camera').length).toBeGreaterThan(0)
    expect(within(fedsSection).getByText('Events Received')).toBeInTheDocument()
    expect(within(otherSection).getByTestId('user-camera-card-14')).toHaveAttribute('data-feds-selected', 'false')
    expect(within(otherSection).getByText('1/2 controls supported')).toBeInTheDocument()

    // 3. Open FEDS Camera parameters -> breadcrumb + FEDS status + hides access_level: none
    fireEvent.click(within(fedsSection).getByRole('button', { name: 'View parameters' }))
    await waitFor(() => expect(screen.getByTestId('param-card-brightness')).toBeInTheDocument())
    expect(screen.queryByTestId('param-card-gain')).not.toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Fleet hierarchy' })).toHaveTextContent('Route 001')
    expect(screen.getByRole('navigation', { name: 'Fleet hierarchy' })).toHaveTextContent('Bus BUS-01')
    expect(screen.getByText('001 / BUS-01')).toBeInTheDocument()
  })

  it('shows honest missing FEDS selection notice and RBAC notice when selected FEDS camera is unassigned', async () => {
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [
        { assignment_id: 12, camera_id: 14, camera_name: 'USB 2.0 Camera', source_type: 'usb', status: 'allocated', is_online: true, permission_summary: { view_count: 1, edit_count: 0 } },
      ],
    })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      account: { id: 26, username: 'user01', role: 'user' },
      metrics: { assigned_routes: 1, assigned_buses: 2, assigned_cameras: 1, online_cameras: 1 },
      assigned_routes: [{ route_pk: 1, route_id: '001', route_name: 'COVAI-CHENNAI', status: 'active' }],
      assigned_buses: [
        { bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'configuring', feds_camera_id: null, feds_camera_name: null },
        { bus_pk: 2, bus_id: 'BUS-02', current_route_id: '001', status: 'ready', feds_camera_id: 99, feds_camera_name: 'Restricted Roof Cam' },
      ],
      assigned_cameras: [{ camera_id: 14, camera_name: 'USB 2.0 Camera', bus_id: 'BUS-01', is_feds_selected: false }],
      recent_history: [],
    })
    vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({ history: [] })
    vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({ results: [] })

    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    const sidebar = await screen.findByRole('complementary', { name: 'Primary navigation' })
    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Buses' }))

    await waitFor(() => expect(screen.getByText('BUS-01')).toBeInTheDocument())
    const detailButtons = screen.getAllByRole('button', { name: 'Details' })

    // BUS-01: no FEDS selection -> honest message, no auto-selection
    fireEvent.click(detailButtons[0])
    const feds1 = await screen.findByRole('region', { name: 'FEDS Camera' })
    expect(within(feds1).getByText('FEDS camera not selected by Admin')).toBeInTheDocument()
    const other1 = screen.getByRole('region', { name: 'Other Assigned Cameras' })
    expect(within(other1).getByTestId('user-camera-card-14')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // BUS-02: FEDS camera selected by Admin, NOT assigned to user01 -> RBAC notice
    fireEvent.click(detailButtons[1])
    const feds2 = await screen.findByRole('region', { name: 'FEDS Camera' })
    expect(within(feds2).getByText(/FEDS camera selected by Admin \(Restricted Roof Cam\)/i)).toBeInTheDocument()
    expect(within(feds2).getByText(/not assigned to your Inspector account/i)).toBeInTheDocument()
    expect(within(feds2).queryByTestId('user-camera-card-99')).not.toBeInTheDocument()
  })

  it('renders clean empty states when no routes, buses, or cameras are assigned', async () => {
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({ cameras: [] })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      account: { id: 26, username: 'user01', role: 'user' },
      metrics: { assigned_routes: 0, assigned_buses: 0, assigned_cameras: 0, online_cameras: 0 },
      assigned_routes: [],
      assigned_buses: [],
      assigned_cameras: [],
      recent_history: [],
    })
    vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({ history: [] })
    vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({ results: [] })

    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    const sidebar = await screen.findByRole('complementary', { name: 'Primary navigation' })

    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Routes' }))
    await waitFor(() => expect(screen.getByText('No routes assigned')).toBeInTheDocument())

    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Buses' }))
    await waitFor(() => expect(screen.getByText('No buses assigned')).toBeInTheDocument())

    fireEvent.click(within(sidebar).getByRole('button', { name: 'My Cameras' }))
    await waitFor(() => expect(screen.getByText('No cameras have been assigned to your account.')).toBeInTheDocument())
  })

  it('isolates multiple routes and multiple buses strictly during row-click drill-down', async () => {
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [
        { assignment_id: 1, camera_id: 14, camera_name: 'R1 B1 Aux Cam', source_type: 'usb', status: 'allocated', is_online: true, permission_summary: { view_count: 2, edit_count: 1 } },
        { assignment_id: 2, camera_id: 15, camera_name: 'R1 B1 FEDS Cam', source_type: 'integrated', status: 'allocated', is_online: true, permission_summary: { view_count: 1, edit_count: 0 } },
        { assignment_id: 3, camera_id: 16, camera_name: 'R2 B3 Door Cam', source_type: 'ip_rtsp', status: 'allocated', is_online: false, permission_summary: { view_count: 1, edit_count: 0 } },
      ],
    })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      account: { id: 26, username: 'user01', role: 'user' },
      metrics: { assigned_routes: 2, assigned_buses: 3, assigned_cameras: 3, online_cameras: 2 },
      assigned_routes: [
        { route_pk: 1, route_id: '001', route_name: 'Route One', status: 'active' },
        { route_pk: 2, route_id: '002', route_name: 'Route Two', status: 'active' },
      ],
      assigned_buses: [
        { bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready', feds_camera_id: 15, feds_camera_name: 'R1 B1 FEDS Cam' },
        { bus_pk: 2, bus_id: 'BUS-02', current_route_id: '001', status: 'configuring', feds_camera_id: null, feds_camera_name: null },
        { bus_pk: 3, bus_id: 'BUS-03', current_route_id: '002', status: 'ready', feds_camera_id: 16, feds_camera_name: 'R2 B3 Door Cam' },
      ],
      assigned_cameras: [
        { camera_id: 14, camera_name: 'R1 B1 Aux Cam', bus_id: 'BUS-01', is_feds_selected: false },
        { camera_id: 15, camera_name: 'R1 B1 FEDS Cam', bus_id: 'BUS-01', is_feds_selected: true },
        { camera_id: 16, camera_name: 'R2 B3 Door Cam', bus_id: 'BUS-03', is_feds_selected: true },
      ],
      recent_history: [],
    })
    vi.spyOn(apiService, 'getInspectorHistory').mockResolvedValue({ history: [] })
    vi.spyOn(apiService, 'getInspectorProcessingResults').mockResolvedValue({ results: [] })

    render(wrap(<UserDashboard session={INSPECTOR_SESSION} onLogout={vi.fn()} />))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'My Dashboard', level: 1 })).toBeInTheDocument())
    expect(screen.queryByTestId(/user-camera-card-/)).not.toBeInTheDocument()

    // Open Route Two directly by clicking row -> must show ONLY BUS-03 (never BUS-01/BUS-02)
    fireEvent.click(screen.getAllByRole('button', { name: /View My Routes/i })[0])
    await waitFor(() => expect(screen.getByText('Route Two')).toBeInTheDocument())
    fireEvent.click(screen.getByText('Route Two'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('BUS-03')).toBeInTheDocument()
    expect(within(dialog).queryByText('BUS-01')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('BUS-02')).not.toBeInTheDocument()

    // Click BUS-03 row -> opens Bus Details showing R2 B3 Door Cam as FEDS Camera
    fireEvent.click(within(dialog).getByText('BUS-03'))
    const fedsSection = await screen.findByRole('region', { name: 'FEDS Camera' })
    expect(within(fedsSection).getByTestId('user-camera-card-16')).toHaveAttribute('data-feds-selected', 'true')
    expect(within(fedsSection).queryByTestId('user-camera-card-15')).not.toBeInTheDocument()
  })
})
