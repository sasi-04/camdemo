import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PreferencesProvider } from '../context/PreferencesContext'
import { DynamicAddCameraPanel } from '../components/camera/DynamicAddCameraPanel'
import * as apiService from '../services/apiService'

function wrap(node) {
  return <PreferencesProvider>{node}</PreferencesProvider>
}

describe('DynamicAddCameraPanel ONVIF PoE Discovery', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('shows Jetson selector, handles disconnected agent honestly, and triggers manual inspect clearing password', async () => {
    vi.spyOn(apiService, 'getDiscoveredAgentDevices').mockResolvedValue({
      agent_connected: true,
      agent_state: 'no_devices_found',
      devices: [],
    })
    vi.spyOn(apiService, 'getDiscoveredOnvifCameras').mockResolvedValue({
      count: 0,
      devices: [],
      agent_connected: true,
      last_discovery_at: null,
      last_discovery_error: null,
      backend_lan_discovery_disabled: true,
    })
    vi.spyOn(apiService, 'getAdminFleetJetsons').mockResolvedValue({
      jetsons: [{ id: 7, jetson_device_id: 'JETSON-007', bus_id: 'BUS-101', connectivity_status: 'online' }],
    })
    vi.spyOn(apiService, 'getAdminFleetBuses').mockResolvedValue({
      buses: [{ id: 3, bus_id: 'BUS-101' }],
    })
    const discoverSpy = vi.spyOn(apiService, 'discoverOnvifViaAgent').mockResolvedValue({
      count: 1,
      agent_connected: true,
      backend_lan_discovery_disabled: true,
      last_discovery_at: '2026-12-30T07:00:00Z',
      devices: [{
        device_identifier: 'onvif:urn:uuid:poe-101',
        ip_address: '192.168.10.42',
        onvif_port: 80,
        friendly_name: 'Bus 101 Front PoE',
        manufacturer: 'DemoCam',
        model: 'POE-4K',
        auth_status: 'auth_required',
        onvif_compatible: true,
        media_profiles: [],
      }],
    })
    const inspectSpy = vi.spyOn(apiService, 'inspectOnvifCamera').mockResolvedValue({
      ok: true,
      reachable: true,
      onvif_compatible: true,
      ip_address: '192.168.10.55',
      onvif_port: 80,
      auth_status: 'authenticated',
      device_info: { manufacturer: 'AxisDemo', model: 'M30', firmware_version: '9.1' },
      capabilities: { media_service_available: true },
      media_profiles: [{
        token: 'prof1',
        name: 'Main',
        encoding: 'H264',
        resolution: '1920x1080',
        fps: 20,
        rtsp_port: 554,
        rtsp_path: '/stream1',
        redacted_rtsp_url: 'rtsp://192.168.10.55:554/stream1',
      }],
      rtsp_available: true,
      selected_profile_token: 'prof1',
      redacted_rtsp_url: 'rtsp://192.168.10.55:554/stream1',
    })
    const registerSpy = vi.spyOn(apiService, 'registerOnvifCamera').mockResolvedValue({
      message: 'Registered ONVIF camera in DRAFT (not auto-selected for FEDS).',
      camera: { id: 99, camera_name: 'AxisDemo M30', source_type: 'ip_onvif' },
    })
    const onCreated = vi.fn()

    render(wrap(<DynamicAddCameraPanel registeredCameras={[]} onCameraCreated={onCreated} />))

    fireEvent.click(screen.getByRole('button', { name: 'ONVIF Discovery' }))

    await waitFor(() => expect(screen.getByLabelText('Target Jetson Device')).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('Target Jetson Device'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Scan ONVIF Network' }))

    await waitFor(() => expect(discoverSpy).toHaveBeenCalledWith({ jetson_id: '7', timeout_seconds: 3 }))
    expect(screen.getByText('Bus 101 Front PoE')).toBeInTheDocument()
    expect(screen.getByText('DemoCam')).toBeInTheDocument()
    expect(screen.getByText('POE-4K')).toBeInTheDocument()
    expect(screen.getByText('Credentials Required')).toBeInTheDocument()
    expect(screen.getByText(/EC2 direct LAN scanning is disabled/i)).toBeInTheDocument()

    // Manual inspect clears password immediately from React state and never persists to web storage
    fireEvent.change(screen.getByLabelText('Private LAN IP'), { target: { value: '192.168.10.55' } })
    fireEvent.change(screen.getByLabelText('Username (optional)'), { target: { value: 'admin' } })
    const pwInput = screen.getByLabelText('Password (transient)')
    fireEvent.change(pwInput, { target: { value: 'TopSecret123!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Inspect ONVIF Camera' }))

    await waitFor(() => expect(inspectSpy).toHaveBeenCalledWith(expect.objectContaining({
      ip_address: '192.168.10.55',
      onvif_port: 80,
      username: 'admin',
      password: 'TopSecret123!',
      jetson_id: 7,
    })))
    expect(pwInput.value).toBe('')
    expect(JSON.stringify({ ...localStorage })).not.toContain('TopSecret123!')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('TopSecret123!')
    expect(screen.getByText('rtsp://192.168.10.55:554/stream1')).toBeInTheDocument()

    // Register validated camera
    fireEvent.click(screen.getByRole('button', { name: 'Register Validated Camera' }))
    await waitFor(() => expect(registerSpy).toHaveBeenCalledTimes(1))
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 99 }))
  })
})
