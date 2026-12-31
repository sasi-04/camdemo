import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'
import { CameraManagementSection } from '../pages/sections/CameraManagementSection'
import { JetsonManagementSection } from '../pages/sections/JetsonManagementSection'

// [MOCKED API TESTS] — Software UI & validation verification only.
// Does NOT represent physical Seed Jetson or PoE camera hardware connectivity.
const apiMocks = vi.hoisted(() => ({
  getDiscoveredAgentDevices: vi.fn(),
  getDiscoveredOnvifCameras: vi.fn(),
  getAdminFleetBuses: vi.fn(),
  getAdminFleetJetsons: vi.fn(),
  getAdminFleetValidators: vi.fn(),
  getFleetBuses: vi.fn(),
  getFleetJetsons: vi.fn(),
  getFleetValidators: vi.fn(),
  getAdminCloudflareStatus: vi.fn(),
  getAdminFedsSelections: vi.fn(),
  getAdminFedsSelectionHistory: vi.fn(),
  createCamera: vi.fn(),
  assignAdminCameraToBus: vi.fn(),
  testRtspCamera: vi.fn(),
}))

vi.mock('../services/apiService', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    ...apiMocks,
  }
})

function wrap(ui) {
  return render(
    <ThemeProvider>
      <PreferencesProvider>{ui}</PreferencesProvider>
    </ThemeProvider>,
  )
}

describe('Hardware-Independent Admin Camera Onboarding Prep [MOCKED API]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    apiMocks.getDiscoveredAgentDevices.mockResolvedValue({
      agent_connected: false,
      devices: [],
      discovery_error: null,
    })
    apiMocks.getDiscoveredOnvifCameras.mockResolvedValue({
      devices: [],
      last_discovery_at: null,
      backend_lan_discovery_disabled: true,
    })
    apiMocks.getAdminFleetBuses.mockResolvedValue({
      buses: [{ id: 1, bus_id: 'BUS-01', current_route_id: '001' }],
    })
    apiMocks.getAdminFleetJetsons.mockResolvedValue({
      total: 1,
      jetsons: [
        {
          id: 10,
          jetson_device_id: 'seedjetson-bus-001',
          bus_pk: 1,
          bus_id: 'BUS-01',
          route_id: '001',
          lan_ip: null,
          connectivity_status: 'unknown',
          is_active: true,
          assigned_camera_count: 0,
          agent_auth_configured: true,
          live_agent_connected: false,
          live_agent_version: null,
          live_last_heartbeat_at: null,
          notes: 'Ethernet bench port',
        },
      ],
    })
    apiMocks.getAdminFleetValidators.mockResolvedValue({ validators: [] })
    apiMocks.getAdminCloudflareStatus.mockResolvedValue({ blockers: [] })
    apiMocks.getAdminFedsSelections.mockResolvedValue({ buses: [] })
    apiMocks.getAdminFedsSelectionHistory.mockResolvedValue({ history: [] })
  })

  it('exposes unified Camera Management tabs without duplicate Jetson/FEDS/Cloudflare tabs and shows Linux agent instructions', async () => {
    wrap(
      <CameraManagementSection
        unifiedMode
        cameras={[]}
        showFleetControls
        fleetApiMode="admin"
        liveStatusContent={<div>Live Status Content</div>}
        onRefresh={vi.fn()}
      />,
    )
    expect(screen.getByRole('tab', { name: /Registered Cameras/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Add Camera & Discovery/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Live Status & Preview/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Bus & Compatibility/i })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /Jetson Connectivity/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /FEDS Selection/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /Cloudflare & Connectivity/i })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: /Add Camera & Discovery/i }))
    await waitFor(() => expect(apiMocks.getDiscoveredAgentDevices).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: /Refresh Discovery/i }))
    await waitFor(() => {
      expect(screen.getByText(/start_jetson_agent\.sh/i)).toBeInTheDocument()
    })
    expect(screen.queryByText(/start_agent\.ps1/i)).not.toBeInTheDocument()
  })

  it('validates manual IP, enforces review step, registers DRAFT camera, assigns bus, and never stores password', async () => {
    apiMocks.createCamera.mockResolvedValue({ camera: { id: 77, camera_name: 'Bus 01 PoE' } })
    apiMocks.assignAdminCameraToBus.mockResolvedValue({ message: 'Assigned' })

    wrap(
      <CameraManagementSection
        cameras={[]}
        showFleetControls
        fleetApiMode="admin"
        initialTab="manual"
        onRefresh={vi.fn()}
      />,
    )

    await waitFor(() => expect(apiMocks.getAdminFleetBuses).toHaveBeenCalled())
    await waitFor(() => expect(apiMocks.getAdminFleetJetsons).toHaveBeenCalled())

    // Select Bus -> auto-picks paired Jetson
    fireEvent.change(screen.getByLabelText(/1\. Bus/i), { target: { value: '1' } })
    expect(screen.getByLabelText(/2\. Assigned Jetson/i).value).toBe('10')

    // Invalid IPv4 rejected cleanly before backend call
    fireEvent.change(screen.getByLabelText(/Camera Name/i), { target: { value: 'Bus 01 PoE' } })
    fireEvent.change(screen.getByLabelText(/IP Address \/ Host/i), { target: { value: '999.1.1.1' } })
    fireEvent.click(screen.getByRole('button', { name: /Review & Register Camera/i }))
    expect(await screen.findByText(/Invalid IPv4 address/i)).toBeInTheDocument()
    expect(apiMocks.createCamera).not.toHaveBeenCalled()

    // Valid private IP + password -> Review step -> Confirm & Register
    fireEvent.change(screen.getByLabelText(/IP Address \/ Host/i), { target: { value: '192.168.10.50' } })
    fireEvent.change(screen.getByLabelText(/Username/i), { target: { value: 'camuser' } })
    fireEvent.change(screen.getByLabelText(/Password \(encrypted at rest\)/i), { target: { value: 'TransientSecret!9' } })
    fireEvent.click(screen.getByRole('button', { name: /Review & Register Camera/i }))

    const review = await screen.findByTestId('manual-camera-review')
    expect(review).toHaveTextContent('BUS-01')
    expect(review).toHaveTextContent('seedjetson-bus-001')
    expect(review).toHaveTextContent('Will be encrypted at rest (hidden)')
    expect(review).not.toHaveTextContent('TransientSecret!9')

    fireEvent.click(screen.getByRole('button', { name: /Confirm & Register Camera/i }))
    await waitFor(() => expect(apiMocks.createCamera).toHaveBeenCalledTimes(1))
    expect(apiMocks.createCamera).toHaveBeenCalledWith(
      expect.objectContaining({
        camera_name: 'Bus 01 PoE',
        ip_address: '192.168.10.50',
        initial_lifecycle_status: 'DRAFT',
      }),
    )
    expect(apiMocks.assignAdminCameraToBus).toHaveBeenCalledWith(77, 1, expect.any(String))
    expect(JSON.stringify(localStorage)).not.toContain('TransientSecret!9')
    expect(JSON.stringify(sessionStorage)).not.toContain('TransientSecret!9')
  })

  it('shows Jetson private LAN IP status, live agent badge, and diagnostics drawer without secrets', async () => {
    wrap(<JetsonManagementSection readOnly />)
    expect(await screen.findByText('seedjetson-bus-001')).toBeInTheDocument()
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(screen.getByText('Awaiting Agent')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Diagnostics/i }))
    expect(await screen.findByText(/Jetson Diagnostics — seedjetson-bus-001/i)).toBeInTheDocument()
    expect(screen.getByText(/CAMERA_AGENT_ID=seedjetson-bus-001/i)).toBeInTheDocument()
    expect(screen.getByText(/Backend Token Configured/i)).toBeInTheDocument()
  })
})
