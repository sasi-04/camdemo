import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import App from '../App'
import UserDashboard from '../pages/UserDashboard'
import ManagementDashboard from '../pages/ManagementDashboard'
import { Badge, DataTable, Dialog, EmptyState } from '../components/ui'
import { ReportsHistorySection, escapeCsvCell } from '../pages/sections/ReportsHistorySection'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'
import { wsService } from '../services/wsService'
import * as apiService from '../services/apiService'

function mockFetchJson(impl) {
  globalThis.fetch = vi.fn(impl)
}

function jsonResponse(body, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  })
}

describe('Auth & apiService token refresh', () => {
  it('renders login page without public Register tab and links to invitation password setup', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Register' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Full Name')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Set up password' })).toBeInTheDocument()
  })

  it('navigates from login page to /accept-invitation password setup screen', () => {
    window.history.replaceState({}, '', '/')
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Set up password' }))
    expect(window.location.pathname).toBe('/accept-invitation')
    expect(screen.getByRole('heading', { name: 'Set Up Your Password' })).toBeInTheDocument()
    expect(screen.getByLabelText('Invitation Token')).toBeInTheDocument()
  })

  it('automatically refreshes expired access token on 401 and retries request', async () => {
    sessionStorage.setItem('access_token', 'old-token')
    sessionStorage.setItem('refresh_token', 'refresh-1')

    let calls = 0
    mockFetchJson((url, opts) => {
      if (url === '/api/v1/auth/refresh') {
        return jsonResponse({ access_token: 'new-token', refresh_token: 'refresh-2' }, 200)
      }
      calls += 1
      if (calls === 1) {
        expect(opts.headers.Authorization).toBe('Bearer old-token')
        return jsonResponse({ detail: 'Token expired' }, 401)
      }
      expect(opts.headers.Authorization).toBe('Bearer new-token')
      return jsonResponse({ cameras: [{ camera_id: 5, camera_name: 'CAM 5', status: 'allocated' }] }, 200)
    })

    const res = await apiService.getMyCameras()
    expect(res.cameras[0].camera_name).toBe('CAM 5')
    expect(sessionStorage.getItem('access_token')).toBe('new-token')
    expect(sessionStorage.getItem('refresh_token')).toBe('refresh-2')
  })

  it('logs out and clears sessionStorage when refresh fails on 401', async () => {
    sessionStorage.setItem('access_token', 'bad-token')
    sessionStorage.setItem('refresh_token', 'bad-refresh')
    sessionStorage.setItem('role', 'user')

    mockFetchJson((url) => {
      if (url === '/api/v1/auth/refresh') return jsonResponse({ detail: 'Expired' }, 401)
      return jsonResponse({ detail: 'Unauthorized' }, 401)
    })

    const expiredHandler = vi.fn()
    window.addEventListener('auth-expired', expiredHandler)
    await expect(apiService.getMyCameras()).rejects.toMatchObject({ status: 401 })
    expect(expiredHandler).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('access_token')).toBeNull()
    window.removeEventListener('auth-expired', expiredHandler)
  })

  it('logs out and clears sessionStorage when backend returns 403 User account is deactivated', async () => {
    sessionStorage.setItem('access_token', 'active-token')
    sessionStorage.setItem('refresh_token', 'active-refresh')
    sessionStorage.setItem('role', 'user')

    mockFetchJson(() => jsonResponse({ detail: 'User account is deactivated' }, 403))

    const expiredHandler = vi.fn()
    window.addEventListener('auth-expired', expiredHandler)
    await expect(apiService.getMyCameras()).rejects.toMatchObject({ status: 403 })
    expect(expiredHandler).toHaveBeenCalledTimes(1)
    expect(expiredHandler.mock.calls[0][0].detail?.reason).toMatch(/deactivated/i)
    expect(sessionStorage.getItem('access_token')).toBeNull()
    window.removeEventListener('auth-expired', expiredHandler)
  })

  it('automatically logs out a logged-in user when deactivated during live background poll', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    sessionStorage.setItem('access_token', 'user-token')
    sessionStorage.setItem('refresh_token', 'user-refresh')
    sessionStorage.setItem('username', 'user01')
    sessionStorage.setItem('user_id', '2')
    sessionStorage.setItem('role', 'user')

    let deactivated = false
    // Route/Bus/Camera hierarchy: open Camera 5 via nested URL /my-routes/001/buses/BUS-01/cameras/5
    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-01/cameras/5')
    mockFetchJson((url) => {
      if (deactivated) {
        return jsonResponse({ detail: 'User account is deactivated' }, 403)
      }
      if (url === '/api/v1/camera/my-cameras') {
        return jsonResponse({ cameras: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', bus_id: 'BUS-01' }] }, 200)
      }
      if (url === '/api/v1/inspector/overview') {
        return jsonResponse({
          assigned_routes: [{ route_pk: 1, route_id: '001', route_name: 'Main Route', status: 'active' }],
          assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready' }],
          assigned_cameras: [{ camera_id: 5, camera_name: 'CAM 5', bus_id: 'BUS-01', is_feds_selected: false }],
        }, 200)
      }
      return jsonResponse({}, 200)
    })

    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'CAM 5', level: 1 })).toBeInTheDocument())

    // Simulate Super Admin deactivating this account while user is logged in
    deactivated = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument())
    expect(screen.getByText(/Your account has been deactivated/i)).toBeInTheDocument()
    expect(sessionStorage.getItem('access_token')).toBeNull()
  })
})

describe('UserDashboard read-only & dynamic live sync', () => {
  const userSession = { username: 'user02', user_id: '2', role: 'user' }

  it('renders VIEW-only parameters as visible disabled controls with no editable inputs or save buttons', async () => {
    const updateSpy = vi.spyOn(apiService, 'updateAssignedCameraParameter')
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', bus_id: 'BUS-01' }],
    })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      assigned_routes: [{ route_pk: 1, route_id: '001', route_name: 'Main Route', status: 'active' }],
      assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready' }],
      assigned_cameras: [{ camera_id: 5, camera_name: 'CAM 5', bus_id: 'BUS-01', is_feds_selected: false }],
    })
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
      camera_id: 5,
      parameters: [
        { parameter_id: 7, name: 'Auto Exposure', key: 'auto_exposure', data_type: 'boolean', access_level: 'view', can_edit: false, value: true },
        { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', data_type: 'integer', access_level: 'view', can_edit: false, value: 50 },
        { parameter_id: 9, name: 'Hidden Secret', key: 'hidden_secret', data_type: 'integer', access_level: 'none', can_edit: false, value: 9 },
      ],
    })

    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-01/cameras/5')
    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Auto Exposure')).toBeInTheDocument())

    expect(screen.getByText('Enabled')).toBeInTheDocument()
    expect(screen.getByText('50')).toBeInTheDocument()
    // NONE permission must stay completely hidden
    expect(screen.queryByText('Hidden Secret')).not.toBeInTheDocument()
    // VIEW controls remain visible but disabled
    expect(screen.getByRole('switch', { name: 'Auto Exposure' })).toBeDisabled()
    expect(screen.getByRole('slider', { name: 'Sensitivity' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument()
    expect(updateSpy).not.toHaveBeenCalled()
  })

  it('supports debounced slider updates, atomic resolution changes, and restores confirmed value on hardware failure', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const updateSpy = vi.spyOn(apiService, 'updateAssignedCameraParameter')
      .mockRejectedValueOnce(Object.assign(new Error('DirectShow error 0x80070005'), {
        status: 502,
        data: { confirmed_value: 0, hardware_applied: false },
      }))
      .mockResolvedValueOnce({
        camera_id: 5,
        parameter_id: 1,
        new_value: 20,
        confirmed_value: 20,
        hardware_applied: true,
      })
    const resSpy = vi.spyOn(apiService, 'updateAssignedCameraResolution').mockResolvedValue({
      camera_id: 5,
      width: 1280,
      height: 720,
      resolution: '1280x720',
      hardware_applied: true,
    })

    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [{
        assignment_id: 1,
        camera_id: 5,
        camera_name: 'Integrated Webcam',
        bus_id: 'BUS-01',
        source_type: 'integrated',
        transport_mode: 'relay',
        status: 'allocated',
        is_online: true,
        last_heartbeat_at: '2026-12-28T12:00:00Z',
        hardware_capabilities: { discrete_modes: ['640x480', '1280x720'] },
      }],
    })
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      assigned_routes: [{ route_pk: 1, route_id: '001', route_name: 'Main Route', status: 'active' }],
      assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready' }],
      assigned_cameras: [{ camera_id: 5, camera_name: 'Integrated Webcam', bus_id: 'BUS-01', is_feds_selected: false }],
    })
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
      camera_id: 5,
      is_online: true,
      hardware_capabilities: { discrete_modes: ['640x480', '1280x720'] },
      parameters: [
        { parameter_id: 1, name: 'Brightness', key: 'brightness', data_type: 'integer', access_level: 'edit', can_edit: true, scope: 'user_override', user_overridable: true, value: 0, hardware_support: { reported: true, supported: true, min: -64, max: 64, step: 1, default: 0, unit: 'native' } },
        { parameter_id: 8, name: 'Resolution Width', key: 'resolution_width', data_type: 'integer', access_level: 'edit', can_edit: false, scope: 'shared_hardware', user_overridable: false, value: 640 },
        { parameter_id: 9, name: 'Resolution Height', key: 'resolution_height', data_type: 'integer', access_level: 'edit', can_edit: false, scope: 'shared_hardware', user_overridable: false, value: 480 },
      ],
    })
    vi.spyOn(apiService, 'getCameraConfigurationHistory').mockResolvedValue({ history: [] })

    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-01/cameras/5')
    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('slider', { name: 'Brightness' })).toBeInTheDocument())

    // Drag slider -> debounced -> fails on hardware -> restores confirmed value 0 & shows Retry
    const slider = screen.getByRole('slider', { name: 'Brightness' })
    fireEvent.change(slider, { target: { value: '20' } })
    expect(updateSpy).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    await waitFor(() => expect(screen.getByText(/DirectShow error 0x80070005/i)).toBeInTheDocument())
    expect(slider).toHaveValue('0')

    // Click Retry -> succeeds -> updates to confirmed 20
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }))
    await waitFor(() => expect(screen.getByText('Applied')).toBeInTheDocument())
    expect(slider).toHaveValue('20')

    // Shared resolution is Admin Controlled / disabled for normal users
    const modeSelect = screen.getByLabelText('Resolution Mode')
    expect(modeSelect).toBeDisabled()
    expect(resSpy).not.toHaveBeenCalled()
  })

  it('immediately clears CAM 5 and its parameters when blocked on manual refresh', async () => {
    let blocked = false
    vi.spyOn(apiService, 'getMyCameras').mockImplementation(async () => ({
      cameras: blocked ? [] : [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', bus_id: 'BUS-01' }],
    }))
    vi.spyOn(apiService, 'getInspectorOverview').mockImplementation(async () => ({
      assigned_routes: [{ route_pk: 1, route_id: '001', route_name: 'Main Route', status: 'active' }],
      assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready' }],
      assigned_cameras: blocked ? [] : [{ camera_id: 5, camera_name: 'CAM 5', bus_id: 'BUS-01', is_feds_selected: false }],
    }))
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockImplementation(async () => {
      if (blocked) {
        const err = new Error('Camera is not allocated to this user')
        err.status = 403
        throw err
      }
      return {
        camera_id: 5,
        parameters: [
          { parameter_id: 7, name: 'Auto Exposure', key: 'auto_exposure', data_type: 'boolean', value: true },
        ],
      }
    })

    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-01/cameras/5')
    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Auto Exposure')).toBeInTheDocument())

    // Simulate admin blocking CAM 5
    blocked = true
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => expect(screen.queryByText('Auto Exposure')).not.toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'CAM 5', level: 1 })).not.toBeInTheDocument()
    expect(screen.getByText(/blocked or unassigned|not allocated/i)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'My Routes', level: 1 })).toBeInTheDocument()
  })

  it('automatically removes blocked CAM 5 and updates values via live background sync without manual refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let state = 'initial'

    vi.spyOn(apiService, 'getMyCameras').mockImplementation(async () => ({
      cameras: state === 'blocked'
        ? []
        : [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', bus_id: 'BUS-01' }],
    }))
    vi.spyOn(apiService, 'getInspectorOverview').mockImplementation(async () => ({
      assigned_routes: [{ route_pk: 1, route_id: '001', route_name: 'Main Route', status: 'active' }],
      assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready' }],
      assigned_cameras: state === 'blocked' ? [] : [{ camera_id: 5, camera_name: 'CAM 5', bus_id: 'BUS-01', is_feds_selected: false }],
    }))
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockImplementation(async () => {
      if (state === 'blocked') {
        const err = new Error('Camera is not allocated to this user')
        err.status = 403
        throw err
      }
      return {
        camera_id: 5,
        parameters: [
          {
            parameter_id: 7,
            name: 'Auto Exposure',
            key: 'auto_exposure',
            data_type: 'boolean',
            value: state === 'initial',
          },
        ],
      }
    })

    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-01/cameras/5')
    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Enabled')).toBeInTheDocument())

    // Value changes remotely -> updates automatically after interval
    state = 'updated'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    await waitFor(() => expect(screen.getByText('Disabled')).toBeInTheDocument())

    // Camera blocked remotely -> CAM 5 disappears automatically without clicking Refresh
    state = 'blocked'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    await waitFor(() => expect(screen.queryByText('Auto Exposure')).not.toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'CAM 5', level: 1 })).not.toBeInTheDocument()
    expect(screen.getByText(/blocked or unassigned/i)).toBeInTheDocument()
  })

  it('shows Camera is offline to users when camera goes offline and restores parameters when back online', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let online = false

    vi.spyOn(apiService, 'getMyCameras').mockImplementation(async () => ({
      cameras: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', bus_id: 'BUS-01', is_online: online }],
    }))
    vi.spyOn(apiService, 'getInspectorOverview').mockResolvedValue({
      assigned_routes: [{ route_pk: 1, route_id: '001', route_name: 'Main Route', status: 'active' }],
      assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01', current_route_id: '001', status: 'ready' }],
      assigned_cameras: [{ camera_id: 5, camera_name: 'CAM 5', bus_id: 'BUS-01', is_feds_selected: false }],
    })
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockImplementation(async () => ({
      camera_id: 5,
      is_online: online,
      parameters: online
        ? [{ parameter_id: 7, name: 'Auto Exposure', key: 'auto_exposure', data_type: 'boolean', value: true }]
        : [],
    }))

    window.history.replaceState({}, '', '/my-routes/001/buses/BUS-01/cameras/5')
    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByText(/Camera is currently offline/i)).toBeInTheDocument())
    expect(screen.queryByText('Auto Exposure')).not.toBeInTheDocument()

    // Bring camera back to Stream -> live sync automatically restores parameter display
    online = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    await waitFor(() => expect(screen.getByText('Auto Exposure')).toBeInTheDocument())
    expect(screen.queryByText(/Camera is currently in Non-Stream state/i)).not.toBeInTheDocument()
  })
})

describe('ManagementDashboard Super Admin & Admin workflows', () => {
  const saSession = { username: 'superadmin', user_id: '15', role: 'super_admin' }
  const adminSession = { username: 'admin', user_id: '13', role: 'admin' }

  function mockBaseManagementApis({ adminCanEdit = false, cam5Active = true } = {}) {
    const types = [
      { id: 1, name: 'Boolean', control_type: 'toggle', configuration_schema: { data_type: 'boolean' }, is_active: true },
      { id: 2, name: 'Integer', control_type: 'number', configuration_schema: { data_type: 'integer', minimum: 0, maximum: 30000 }, is_active: true },
      { id: 3, name: 'Decimal', control_type: 'number', configuration_schema: { data_type: 'number', minimum: 0, maximum: 1000 }, is_active: true },
      { id: 4, name: 'Text', control_type: 'text', configuration_schema: { data_type: 'string', max_length: 255 }, is_active: true },
    ]
    const params = [
      { id: 1, name: 'Motion Detection', key: 'motion_detection', parameter_type_id: 1, default_value: true, validation_rules: {}, options: [], is_active: true, type_name: 'Boolean' },
      { id: 2, name: 'Sensitivity', key: 'sensitivity', parameter_type_id: 2, default_value: 50, validation_rules: { min: 0, max: 100 }, options: [], is_active: true, type_name: 'Integer' },
    ]
    const cams = [
      { id: 1, camera_name: 'CAM 1', is_active: true },
      { id: 5, camera_name: 'CAM 5', is_active: cam5Active },
    ]

    vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({
      users: [{ id: 2, username: 'user02', full_name: 'User Two', role: 'user' }],
    })
    vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({ cameras: cams })
    vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({ parameters: params })
    vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: params })
    vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: params })
    vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ parameter_types: types })
    vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ types })
    vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({
      policies: [{ id: 1, parameter_id: 2, role: 'admin', can_view: true, can_edit: adminCanEdit }],
    })
    vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
    vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
  }

  it('updates default value automatically when changing parameter type in Create Parameter', async () => {
    mockBaseManagementApis()
    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'FEDS Configuration' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Global Parameters' }))
    fireEvent.click(screen.getByRole('button', { name: '+ Create New Parameter' }))

    // Starts on Boolean -> 'true'
    const typeSelect = screen.getByLabelText('Parameter type')
    expect(screen.getByLabelText('Default value')).toHaveValue('true')

    // Switch to Integer -> changes to '0' and shows Minimum / Maximum
    fireEvent.change(typeSelect, { target: { value: '2' } })
    expect(screen.getByLabelText('Default value')).toHaveValue(0)
    expect(screen.getByLabelText('Minimum')).toBeInTheDocument()

    // Switch to Decimal -> changes to 0
    fireEvent.change(typeSelect, { target: { value: '3' } })
    expect(screen.getByLabelText('Default value')).toHaveValue(0)

    // Switch to Text -> clears to '' and hides Minimum / Maximum
    fireEvent.change(typeSelect, { target: { value: '4' } })
    expect(screen.getByLabelText('Default value')).toHaveValue('')
    expect(screen.queryByLabelText('Minimum')).not.toBeInTheDocument()
  })

  it('allows Super Admin to add a new dynamic IP camera in DRAFT and refreshes cameras list', async () => {
    mockBaseManagementApis()
    const createCamSpy = vi.spyOn(apiService, 'createCamera').mockResolvedValue({
      message: "Camera 'Gate North IP Cam' created successfully",
      camera: { id: 6, camera_name: 'Gate North IP Cam', source_type: 'ip_rtsp', lifecycle_status: 'DRAFT', is_active: true },
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Add Camera & Discovery' }))
    fireEvent.click(screen.getByRole('button', { name: 'Manual IP / RTSP' }))
    fireEvent.change(screen.getByPlaceholderText('e.g. Gate North IP Cam'), { target: { value: 'Gate North IP Cam' } })
    fireEvent.change(screen.getByPlaceholderText('Private LAN IP (provided by lead)'), { target: { value: '192.168.1.50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Review & Register Camera' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm & Register Camera' }))

    await waitFor(() => expect(createCamSpy).toHaveBeenCalledWith(expect.objectContaining({
      camera_name: 'Gate North IP Cam',
      source_type: 'ip_rtsp',
      connection_method: 'rtsp',
      transport_mode: 'relay',
      ip_address: '192.168.1.50',
      initial_lifecycle_status: 'DRAFT',
    })))
    expect(screen.getByText(/Gate North IP Cam.*DRAFT/i)).toBeInTheDocument()
  })

  it('pre-ticks editable Admin policies and syncs added/removed ticks', async () => {
    mockBaseManagementApis({ adminCanEdit: true })
    const syncSpy = vi.spyOn(apiService, 'syncAdminEditPolicies').mockResolvedValue({
      message: 'Admin role policies updated',
      editable_parameter_ids: [1],
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Access Management' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Admin Role Policies' }))
    const checkboxes = screen.getAllByRole('checkbox')
    // param 1 unchecked, param 2 checked (pre-ticked from policy!)
    expect(checkboxes[0]).not.toBeChecked()
    expect(checkboxes[1]).toBeChecked()

    // Add tick on param 1, remove tick on param 2
    fireEvent.click(checkboxes[0])
    fireEvent.click(checkboxes[1])
    fireEvent.click(screen.getByRole('button', { name: /Save Admin Role Policies/i }))

    await waitFor(() => expect(syncSpy).toHaveBeenCalledWith([1]))
  })

  it('defaults unassigned user permissions to No access and saves multiple permissions atomically', async () => {
    mockBaseManagementApis()
    vi.spyOn(apiService, 'getUserCameraAssignments').mockResolvedValue({
      assignments: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', is_active: true }],
    })
    vi.spyOn(apiService, 'getCameraParameterAssignments').mockResolvedValue({
      parameter_ids: [1, 2],
      parameters: [
        { parameter_id: 1, name: 'Motion Detection', key: 'motion_detection', type_name: 'Boolean' },
        { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', type_name: 'Integer' },
      ],
    })
    const bulkSpy = vi.spyOn(apiService, 'saveBulkCameraPermissions').mockResolvedValue({
      message: 'Saved 2 user parameter permission(s) successfully',
      updated_count: 2,
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Access Management' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Permissions' }))
    fireEvent.change(screen.getByLabelText(/1\. Select user/i), { target: { value: '2' } })
    await waitFor(() => expect(screen.getByLabelText(/2\. Select one of this user/i)).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText(/2\. Select one of this user/i), { target: { value: '5' } })

    await waitFor(() => expect(screen.getByText('Motion Detection')).toBeInTheDocument())
    // Default is No access
    expect(screen.getAllByText(/No access \(default\)/i)).toHaveLength(2)

    // Grant View only to Motion Detection and keep Sensitivity as No access (clicking selects both)
    const viewButtons = screen.getAllByRole('button', { name: 'View only' })
    const noAccessButtons = screen.getAllByRole('button', { name: 'No access' })
    fireEvent.click(viewButtons[0])
    fireEvent.click(noAccessButtons[1])

    fireEvent.click(screen.getByRole('button', { name: /Save permissions for 2 selected/i }))
    await waitFor(() => expect(bulkSpy).toHaveBeenCalledWith(2, 5, [
      { parameter_id: 1, access_level: 'view' },
      { parameter_id: 2, access_level: 'none' },
    ]))
  })

  it('hides Role Access Policies from Admin, shows scoped Admin operational modules, and dynamically enables Save when policy updates', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockBaseManagementApis({ adminCanEdit: false })
    vi.spyOn(apiService, 'getAdminOverview').mockResolvedValue({
      total_assigned_cameras: 1,
      online_cameras: 1,
      offline_cameras: 0,
      active_streams: 0,
      pending_verification_cameras: 0,
      total_managed_users: 1,
      active_users: 1,
      cameras_being_viewed: 0,
      connection_failures: 0,
      agent_connected: true,
      recent_alerts: [],
      active_alert_count: 0,
    })

    let allowEdit = false
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockImplementation(async () => ({
      camera_id: 1,
      parameters: [
        { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', data_type: 'integer', value: 50, can_edit: allowEdit },
      ],
    }))

    render(<ManagementDashboard session={adminSession} onLogout={vi.fn()} superAdmin={false} />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    // Admin sees scoped operational modules while Role Access Policies stays strictly hidden
    expect(screen.queryByRole('button', { name: 'Role Access Policies' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Camera Management' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Inspector Management' })).toBeInTheDocument()

    // Open Parameter Values inside consolidated FEDS Operations hub -> initially View only
    fireEvent.click(screen.getByRole('button', { name: 'FEDS Operations' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Values' }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } })
    await waitFor(() => expect(screen.getByText('View only')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()

    // Super Admin grants edit remotely -> Admin tab dynamically shows Save without refresh!
    allowEdit = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument())
  })

  it('deletes a parameter with two-step confirmation and refreshes Parameter Library', async () => {
    mockBaseManagementApis()
    const delSpy = vi.spyOn(apiService, 'deleteCameraParameter').mockResolvedValue({
      message: "Parameter 'Sensitivity' deleted successfully",
      id: 2,
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'FEDS Configuration' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Global Parameters' }))
    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' })
    fireEvent.click(deleteButtons[1])
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }))

    await waitFor(() => expect(delSpy).toHaveBeenCalledWith(2))
    expect(screen.getByText(/Sensitivity.*deleted successfully/i)).toBeInTheDocument()
  })

  it('reloads Camera Parameter Allocation from backend after saving', async () => {
    mockBaseManagementApis()
    const getAssignSpy = vi.spyOn(apiService, 'getCameraParameterAssignments').mockResolvedValue({
      parameter_ids: [1],
      parameters: [{ parameter_id: 1, name: 'Motion Detection', key: 'motion_detection' }],
    })
    const saveAssignSpy = vi.spyOn(apiService, 'saveCameraParameterAssignments').mockResolvedValue({
      message: 'Camera parameter assignments saved successfully',
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'FEDS Configuration' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Camera Parameters' }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } })
    await waitFor(() => expect(getAssignSpy).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: 'Select all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save parameter allocation' }))

    await waitFor(() => expect(saveAssignSpy).toHaveBeenCalledWith('1', [1, 2]))
    await waitFor(() => expect(getAssignSpy.mock.calls.length).toBeGreaterThanOrEqual(2))
    expect(screen.getByText(/Camera parameter assignments saved successfully/i)).toBeInTheDocument()
  })

  it('saves decimal value in Camera Configuration and displays saved pill', async () => {
    mockBaseManagementApis()
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
      camera_id: 1,
      parameters: [
        { parameter_id: 12, name: 'Confidence', key: 'confidence', data_type: 'number', value: 0.5, can_edit: true },
      ],
    })
    const saveValSpy = vi.spyOn(apiService, 'updateAssignedCameraParameter').mockResolvedValue({
      message: 'Camera parameter value updated successfully',
      new_value: 0.75,
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'FEDS Configuration' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Values' }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } })
    await waitFor(() => expect(screen.getByText('Confidence')).toBeInTheDocument())

    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0.75' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveValSpy).toHaveBeenCalledWith('1', 12, 0.75))
    expect(screen.getByText('✓ Saved')).toBeInTheDocument()
  })

  it('automatically clears selected camera in User Parameter Permissions when camera is blocked remotely', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockBaseManagementApis()

    let blocked = false
    vi.spyOn(apiService, 'getUserCameraAssignments').mockImplementation(async () => ({
      assignments: blocked
        ? [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'blocked', is_active: true }]
        : [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', is_active: true }],
    }))
    vi.spyOn(apiService, 'getCameraParameterAssignments').mockResolvedValue({
      parameter_ids: [1],
      parameters: [{ parameter_id: 1, name: 'Motion Detection', key: 'motion_detection', type_name: 'Boolean' }],
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Access Management' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Permissions' }))
    fireEvent.change(screen.getByLabelText(/1\. Select user/i), { target: { value: '2' } })
    await waitFor(() => expect(screen.getByLabelText(/2\. Select one of this user/i)).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText(/2\. Select one of this user/i), { target: { value: '5' } })
    await waitFor(() => expect(screen.getByText('Motion Detection')).toBeInTheDocument())

    // Camera is blocked remotely -> live sync clears camera parameters from permissions editor
    blocked = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    await waitFor(() => expect(screen.queryByText('Motion Detection')).not.toBeInTheDocument())
    expect(screen.getByText(/no longer allocated or active/i)).toBeInTheDocument()
  })

  it('automatically clears Camera Configuration when selected camera is deactivated remotely', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockBaseManagementApis()

    let deactivated = false
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockImplementation(async () => {
      if (deactivated) {
        const err = new Error('Camera is inactive')
        err.status = 403
        throw err
      }
      return {
        camera_id: 5,
        parameters: [{ parameter_id: 1, name: 'Motion Detection', key: 'motion_detection', data_type: 'boolean', value: true, can_edit: true }],
      }
    })

    render(<ManagementDashboard session={adminSession} onLogout={vi.fn()} superAdmin={false} />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'FEDS Operations' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Values' }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '5' } })
    await waitFor(() => expect(screen.getByText('Motion Detection')).toBeInTheDocument())

    deactivated = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    await waitFor(() => expect(screen.queryByText('Motion Detection')).not.toBeInTheDocument())
    expect(screen.getByText(/Camera is inactive/i)).toBeInTheDocument()
  })

  it('renders a range slider for slider control_type and saves updated value', async () => {
    mockBaseManagementApis()
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
      camera_id: 1,
      parameters: [
        {
          parameter_id: 15,
          name: 'Brightness',
          key: 'brightness',
          data_type: 'integer',
          control_type: 'slider',
          validation_rules: { min: 0, max: 100 },
          value: 55,
          can_edit: true,
        },
      ],
    })
    const saveValSpy = vi.spyOn(apiService, 'updateAssignedCameraParameter').mockResolvedValue({
      message: 'Camera parameter value updated successfully',
      new_value: 80,
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'FEDS Configuration' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Values' }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } })
    await waitFor(() => expect(screen.getByText('Brightness')).toBeInTheDocument())

    const slider = screen.getByRole('slider', { name: 'Brightness' })
    fireEvent.change(slider, { target: { value: '80' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveValSpy).toHaveBeenCalledWith('1', 15, 80))
    expect(screen.getByText('✓ Saved')).toBeInTheDocument()
  })

  it('does not let an in-flight background poll overwrite newly saved user permissions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let currentPerms = [
      { id: 1, user_id: 2, camera_id: 5, parameter_id: 1, access_level: 'none' },
      { id: 2, user_id: 2, camera_id: 5, parameter_id: 2, access_level: 'view' },
    ]
    let resolveStalePoll = null
    let pollCount = 0

    mockBaseManagementApis()
    vi.spyOn(apiService, 'getCameraPermissions').mockImplementation(() => {
      pollCount += 1
      // First two calls: initial load + camera select -> return initial permissions.
      // Third call: background poll that resolves late with stale permissions!
      if (pollCount === 3) {
        return new Promise((resolve) => {
          resolveStalePoll = () => resolve({
            permissions: [
              { id: 1, user_id: 2, camera_id: 5, parameter_id: 1, access_level: 'none' },
              { id: 2, user_id: 2, camera_id: 5, parameter_id: 2, access_level: 'view' },
            ],
          })
        })
      }
      return Promise.resolve({ permissions: currentPerms })
    })
    vi.spyOn(apiService, 'getUserCameraAssignments').mockResolvedValue({
      assignments: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', is_active: true }],
    })
    vi.spyOn(apiService, 'getCameraParameterAssignments').mockResolvedValue({
      parameter_ids: [1, 2],
      parameters: [
        { parameter_id: 1, name: 'Motion Detection', key: 'motion_detection', type_name: 'Boolean' },
        { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', type_name: 'Integer' },
      ],
    })
    vi.spyOn(apiService, 'saveBulkCameraPermissions').mockImplementation(async (_u, _c, items) => {
      currentPerms = items.map((item, idx) => ({ id: idx + 1, user_id: 2, camera_id: 5, ...item }))
      return { message: 'Saved 2 user parameter permission(s) successfully', updated_count: 2 }
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Access Management' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Permissions' }))
    fireEvent.change(screen.getByLabelText(/1\. Select user/i), { target: { value: '2' } })
    await waitFor(() => expect(screen.getByLabelText(/2\. Select one of this user/i)).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText(/2\. Select one of this user/i), { target: { value: '5' } })
    await waitFor(() => expect(screen.getByText('Motion Detection')).toBeInTheDocument())

    // Flip Motion Detection -> View only, Sensitivity -> No access
    const viewButtons = screen.getAllByRole('button', { name: 'View only' })
    const noAccessButtons = screen.getAllByRole('button', { name: 'No access' })
    fireEvent.click(viewButtons[0])
    fireEvent.click(noAccessButtons[1])

    // Trigger an in-flight background poll before saving
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(resolveStalePoll).not.toBeNull()

    // Save permissions while the stale poll is still in flight
    fireEvent.click(screen.getByRole('button', { name: /Save permissions for 2 selected/i }))
    await waitFor(() => expect(screen.getAllByText(/Saved 2 user parameter permission\(s\) successfully/i).length).toBeGreaterThanOrEqual(1))

    // Resolve the stale in-flight poll -> UI must retain the newly saved state!
    await act(async () => {
      resolveStalePoll()
    })
    expect(viewButtons[0]).toHaveAttribute('aria-pressed', 'true')
    expect(noAccessButtons[1]).toHaveAttribute('aria-pressed', 'true')
  })

  it('does not let an in-flight background poll overwrite newly saved configuration value', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let savedVal = 50
    let resolveStaleCfg = null
    let cfgCalls = 0

    mockBaseManagementApis()
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockImplementation(() => {
      cfgCalls += 1
      if (cfgCalls === 2) {
        return new Promise((resolve) => {
          resolveStaleCfg = () => resolve({
            camera_id: 1,
            parameters: [
              { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', data_type: 'integer', value: 50, can_edit: true },
            ],
          })
        })
      }
      return Promise.resolve({
        camera_id: 1,
        parameters: [
          { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', data_type: 'integer', value: savedVal, can_edit: true },
        ],
      })
    })
    vi.spyOn(apiService, 'updateAssignedCameraParameter').mockImplementation(async (_c, _p, val) => {
      savedVal = val
      return { message: 'Updated', new_value: val }
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'FEDS Configuration' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Values' }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } })
    await waitFor(() => expect(screen.getByRole('spinbutton')).toHaveValue(50))

    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '88' } })

    // Trigger background poll while value is edited
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(resolveStaleCfg).not.toBeNull()

    // Save 88 while stale poll is still in flight
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByText('✓ Saved')).toBeInTheDocument())

    await act(async () => {
      resolveStaleCfg()
    })
    expect(screen.getByRole('spinbutton')).toHaveValue(88)
  })

  it('preserves nested URL section across refresh', async () => {
    mockBaseManagementApis()
    window.history.replaceState({}, '', '/parameter-library')

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByText('Parameter Library', { selector: 'h2' })).toBeInTheDocument())
    expect(window.location.pathname).toBe('/parameter-library')

    window.history.replaceState({}, '', '/')
  })

  it('keeps ticked No access and View only rows stable while removing unticked parameters on save', async () => {
    let currentPerms = [
      { id: 1, user_id: 2, camera_id: 5, parameter_id: 1, access_level: 'view' },
      { id: 2, user_id: 2, camera_id: 5, parameter_id: 2, access_level: 'none' },
    ]
    mockBaseManagementApis()
    vi.spyOn(apiService, 'getCameraPermissions').mockImplementation(async () => ({ permissions: currentPerms }))
    vi.spyOn(apiService, 'getUserCameraAssignments').mockResolvedValue({
      assignments: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', is_active: true }],
    })
    vi.spyOn(apiService, 'getCameraParameterAssignments').mockResolvedValue({
      parameter_ids: [1, 2],
      parameters: [
        { parameter_id: 1, name: 'Motion Detection', key: 'motion_detection', type_name: 'Boolean' },
        { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', type_name: 'Integer' },
      ],
    })
    const saveSpy = vi.spyOn(apiService, 'saveBulkCameraPermissions').mockImplementation(async (userId, cameraId, permissions) => {
      currentPerms = permissions.map((item, idx) => ({ id: idx + 1, user_id: userId, camera_id: cameraId, ...item }))
      return { message: `Saved ${permissions.length} user parameter permission(s) successfully` }
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Access Management' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Permissions' }))
    fireEvent.change(screen.getByLabelText(/1\. Select user/i), { target: { value: '2' } })
    await waitFor(() => expect(screen.getByLabelText(/2\. Select one of this user/i)).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText(/2\. Select one of this user/i), { target: { value: '5' } })
    await waitFor(() => expect(screen.getByText('Motion Detection')).toBeInTheDocument())

    // Both View only (param 1) and No access (param 2) stay ticked initially
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes[0]).toBeChecked()
    expect(checkboxes[1]).toBeChecked()

    // Untick Motion Detection (previously View only) and save -> param 2 (No access) stays ticked, param 1 is cleared
    fireEvent.click(checkboxes[0])
    expect(checkboxes[0]).not.toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: /Save permissions for 1 selected/i }))
    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith(2, 5, [
        { parameter_id: 2, access_level: 'none' },
      ])
    })

    await waitFor(() => expect(screen.getByText(/Current: No access \(default\)/i)).toBeInTheDocument())
    let refreshedCheckboxes = screen.getAllByRole('checkbox')
    expect(refreshedCheckboxes[0]).not.toBeChecked()
    expect(refreshedCheckboxes[1]).toBeChecked()
    expect(screen.getByText(/Current: No access$/i)).toBeInTheDocument()

    // Untick remaining Sensitivity (0 selected) and save -> clears all to No access (default)
    fireEvent.click(refreshedCheckboxes[1])
    expect(refreshedCheckboxes[1]).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: /Save permissions \(set all to No access\)/i }))
    await waitFor(() => {
      expect(saveSpy).toHaveBeenLastCalledWith(2, 5, [])
    })
    await waitFor(() => expect(screen.getAllByText(/Current: No access \(default\)/i)).toHaveLength(2))
    refreshedCheckboxes = screen.getAllByRole('checkbox')
    expect(refreshedCheckboxes[0]).not.toBeChecked()
    expect(refreshedCheckboxes[1]).not.toBeChecked()
  })

  it('displays Queue & Validations tab with Redis metrics, DLQ entries, and passenger validations', async () => {
    mockBaseManagementApis()
    vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue({
      redis: { connected: true, status: 'connected' },
      mqtt: { connected: true, topic: 'bus/+/passenger/validation', qos: 1 },
      stream_name: 'camera:messages',
      dlq_stream: 'camera:messages:dlq',
      stream_length: 3,
      pending_count: 1,
      dlq_length: 1,
      worker: { alive: true },
      metrics: { messages_received: 12, messages_processed: 11, db_inserts: 10, retry_attempts: 2, validation_rejections: 1, duplicates_skipped: 0 },
    })
    vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({
      messages: [
        { dlq_id: '100-0', topic: 'bus/001/passenger/validation', raw_payload: '201001#Sasi#sasi_test', retry_count: '5', last_error: 'DB timeout' },
      ],
    })
    vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([
      { id: 1, bus_id: '001', username: 'user01', passenger_name: 'Arun Kumar', status_code: '201', is_valid: true, message_id: 'msg-1', received_at: new Date().toISOString() },
    ])
    const reprocessSpy = vi.spyOn(apiService, 'reprocessDlqEntry').mockResolvedValue({ dlq_id: '100-0' })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'System Operations' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Queue & Worker' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Queue Management', level: 2 })).toBeInTheDocument())
    expect(screen.getByText('10 saved')).toBeInTheDocument()
    expect(screen.getByText('201001#Sasi#sasi_test')).toBeInTheDocument()
    expect(screen.getByText('Arun Kumar')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reprocess' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Replay' }))
    await waitFor(() => expect(reprocessSpy).toHaveBeenCalledWith('100-0'))
  })

  it('navigates across Live Camera Status, Message Explorer, System Monitoring, Alerts, Reports, and Settings', async () => {
    mockBaseManagementApis()
    vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue({
      redis: { connected: true, status: 'connected' },
      mqtt: { connected: false, broker_host: 'mqtt-broker', broker_port: 8883, topic: 'bus/+/passenger/validation', qos: 1 },
      active_queue_count: 2,
      unread_count: 2,
      stream_length: 5,
      pending_count: 0,
      dlq_length: 1,
      alert_level: 'normal',
      worker: { alive: true, consumer: 'worker-1', status: 'running' },
      metrics: { messages_received: 5, messages_processed: 4, db_inserts: 4, retry_attempts: 1, validation_rejections: 0, duplicates_skipped: 0 },
    })
    vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({
      messages: [
        { dlq_id: '200-0', topic: 'bus/002/passenger/validation', raw_payload: '201002#Test#user02', retry_count: '5', last_error: 'DB timeout' },
      ],
    })
    vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([
      { id: 1, bus_id: '001', username: 'user01', passenger_name: 'Arun Kumar', status_code: '201', is_valid: true, validation_reason: 'Passenger verified successfully', message_id: 'msg-1', received_at: new Date().toISOString() },
    ])

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    // Live Camera Status (now a tab inside Camera Management hub)
    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    fireEvent.click(screen.getByRole('tab', { name: /Live Status & Preview/i }))
    await waitFor(() => expect(screen.getAllByText('Total Cameras').length).toBeGreaterThanOrEqual(1))
    fireEvent.click(screen.getAllByRole('button', { name: 'Inspect' })[0])
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // Message Explorer (inside System Operations hub)
    fireEvent.click(screen.getByRole('button', { name: 'System Operations' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Message Explorer' }))
    await waitFor(() => expect(screen.getByText('msg-1')).toBeInTheDocument())
    fireEvent.click(screen.getAllByRole('button', { name: 'Payload' })[0])
    expect(screen.getByText('201002#Test#user02')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // System Health (inside System Operations hub)
    fireEvent.click(screen.getByRole('tab', { name: 'System Health & MQTT' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'System Health', level: 2 })).toBeInTheDocument())
    expect(screen.getByText('A. Application Health')).toBeInTheDocument()
    expect(screen.getByText('B. Security & SSL')).toBeInTheDocument()

    // Alerts (inside System Operations hub)
    fireEvent.click(screen.getByRole('tab', { name: 'Alerts' }))
    await waitFor(() => expect(screen.getByText('MQTT subscriber disconnected')).toBeInTheDocument())
    expect(screen.getByText('Dead-letter queue requires operator review')).toBeInTheDocument()

    // Reports & Audit
    fireEvent.click(screen.getByRole('button', { name: 'Reports & Audit' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled())

    // System Settings
    fireEvent.click(screen.getByRole('button', { name: 'System Settings' }))
    await waitFor(() => expect(screen.getByText('Operator Profile')).toBeInTheDocument())
  })
})

describe('Design System & Theme Foundation', () => {
  it('switches between Light and Dark themes and persists selection in localStorage', () => {
    localStorage.clear()
    render(<App />)

    const darkBtn = screen.getByRole('button', { name: 'Dark theme' })
    fireEvent.click(darkBtn)
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(localStorage.getItem('cc_theme')).toBe('dark')

    const lightBtn = screen.getByRole('button', { name: 'Light theme' })
    fireEvent.click(lightBtn)
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(localStorage.getItem('cc_theme')).toBe('light')
  })

  it('restores persisted Dark theme on mount', () => {
    localStorage.setItem('cc_theme', 'dark')
    render(<App />)
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    localStorage.clear()
  })

  it('renders DataTable, Badge, EmptyState, and Dialog primitives cleanly', () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    render(
      <div>
        <Badge tone="success">Healthy</Badge>
        <DataTable
          columns={[
            { key: 'id', header: 'ID', numeric: true },
            { key: 'name', header: 'Camera' },
          ]}
          rows={[{ id: 1, name: 'CAM 1' }]}
        />
        <EmptyState title="No alerts" description="All services healthy" />
        <Dialog open title="Confirm Replay" onConfirm={onConfirm} onClose={onClose}>
          <p>Replay this message?</p>
        </Dialog>
      </div>
    )
    expect(screen.getByText('Healthy')).toBeInTheDocument()
    expect(screen.getByText('CAM 1')).toBeInTheDocument()
    expect(screen.getByText('No alerts')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('handles WebSocket connect, event dedupe, malformed payloads, reconnect, and disconnect cleanup', () => {
    vi.useFakeTimers()
    const createdSockets = []
    class MockWebSocket {
      static OPEN = 1
      constructor(url) {
        this.url = url
        this.readyState = MockWebSocket.OPEN
        this.sent = []
        createdSockets.push(this)
      }
      send(data) { this.sent.push(data) }
      close() { this.readyState = 3 }
    }
    vi.stubGlobal('WebSocket', MockWebSocket)

    const received = []
    const statuses = []
    const unsubEvt = wsService.subscribe((e) => received.push(e))
    const unsubSt = wsService.onStatusChange((s) => statuses.push(s))

    wsService.connect('jwt-token-1')
    expect(createdSockets).toHaveLength(1)
    expect(createdSockets[0].url).toContain('/api/v1/ws?token=jwt-token-1')

    createdSockets[0].onopen()
    expect(wsService.getStatus()).toBe('connected')

    // Valid + duplicate event_id + malformed JSON
    createdSockets[0].onmessage({ data: JSON.stringify({ event: 'queue.updated', event_id: 'ev-1', data: { active_queue_count: 5 } }) })
    createdSockets[0].onmessage({ data: JSON.stringify({ event: 'queue.updated', event_id: 'ev-1', data: { active_queue_count: 5 } }) })
    createdSockets[0].onmessage({ data: 'not-valid-json' })
    expect(received).toHaveLength(1)
    expect(received[0].data.active_queue_count).toBe(5)

    // Unexpected close triggers reconnect backoff
    createdSockets[0].onclose({ code: 1006 })
    expect(wsService.getStatus()).toBe('reconnecting')
    vi.advanceTimersByTime(1100)
    expect(createdSockets).toHaveLength(2)

    wsService.disconnect()
    expect(wsService.getStatus()).toBe('disconnected')
    expect(statuses).toContain('connected')

    unsubEvt()
    unsubSt()
    vi.unstubAllGlobals()
  })

  it('supports Pause Worker confirmation and Alert Acknowledge actions in ManagementDashboard', async () => {
    vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({ users: [] })
    vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({ cameras: [{ id: 1, camera_name: 'CAM 1', is_active: true, is_online: false }] })
    vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ parameter_types: [] })
    vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
    vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
    vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue({
      redis: { connected: true, status: 'connected' },
      mqtt: { connected: false, broker_host: 'mqtt-broker', broker_port: 8883, topic: 'bus/+/passenger/validation', qos: 1 },
      active_queue_count: 0,
      unread_count: 0,
      stream_length: 0,
      pending_count: 0,
      dlq_length: 0,
      alert_level: 'normal',
      worker: { alive: true, paused: false, consumer: 'worker-1', status: 'running' },
      metrics: { messages_received: 0, messages_processed: 0, db_inserts: 0, retry_attempts: 0, validation_rejections: 0, duplicates_skipped: 0 },
    })
    vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
    vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
    vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
    vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
    vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({
      active_count: 1,
      alerts: [{ alert_id: 'mqtt-disconnected', severity: 'critical', title: 'MQTT subscriber disconnected', source: 'MQTT Broker', description: 'Offline', timestamp: '2026-12-18T10:00:00Z', status: 'active', acknowledged: false }],
      history: [],
    })
    const pauseSpy = vi.spyOn(apiService, 'pauseWorkerProcessing').mockResolvedValue({ paused: true })
    const ackSpy = vi.spyOn(apiService, 'acknowledgeMonitoringAlert').mockResolvedValue({ acknowledged: true })

    render(<ManagementDashboard session={{ username: 'superadmin', user_id: '15', role: 'super_admin' }} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'System Operations' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Queue & Worker' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pause Processing' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Pause Processing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Pause' }))
    await waitFor(() => expect(pauseSpy).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('tab', { name: 'Alerts' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Acknowledge' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }))
    await waitFor(() => expect(ackSpy).toHaveBeenCalledWith('mqtt-disconnected'))
  })

  it('splits sidebar navigation into functional groups according to role and use', async () => {
    vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({ users: [] })
    vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({ cameras: [] })
    vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ parameter_types: [] })
    vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ parameter_types: [] })
    vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
    vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
    vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
    vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue(null)
    vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
    vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
    vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
    vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
    vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({ cameras: [] })

    const { unmount } = render(
      <ManagementDashboard session={{ username: 'superadmin', user_id: '15', role: 'super_admin' }} onLogout={vi.fn()} superAdmin />,
    )
    await waitFor(() => expect(screen.getByRole('group', { name: 'PLATFORM' })).toBeInTheDocument())

    expect(within(screen.getByRole('group', { name: 'PLATFORM' })).getByRole('button', { name: 'Overview' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'FLEET & CAMERAS' })).getByRole('button', { name: 'Fleet Management' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'FLEET & CAMERAS' })).getByRole('button', { name: 'Camera Management' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'FLEET & CAMERAS' })).getByRole('button', { name: 'FEDS Configuration' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'GOVERNANCE & OPERATIONS' })).getByRole('button', { name: 'User Management' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'GOVERNANCE & OPERATIONS' })).getByRole('button', { name: 'Access Management' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'GOVERNANCE & OPERATIONS' })).getByRole('button', { name: 'System Operations' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'GOVERNANCE & OPERATIONS' })).getByRole('button', { name: 'Reports & Audit' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'GOVERNANCE & OPERATIONS' })).getByRole('button', { name: 'System Settings' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'FLEET & CAMERAS' })).queryByRole('button', { name: 'Test Camera' })).not.toBeInTheDocument()
    unmount()

    const { unmount: unmountAdmin } = render(
      <ManagementDashboard session={{ username: 'admin', user_id: '2', role: 'admin' }} onLogout={vi.fn()} superAdmin={false} />,
    )
    await waitFor(() => expect(screen.getByRole('group', { name: 'OPERATIONS' })).toBeInTheDocument())
    expect(within(screen.getByRole('group', { name: 'OPERATIONS' })).getByRole('button', { name: 'Overview' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'FLEET & CAMERAS' })).getByRole('button', { name: 'Fleet Management' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'FLEET & CAMERAS' })).getByRole('button', { name: 'Camera Management' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'FLEET & CAMERAS' })).getByRole('button', { name: 'FEDS Operations' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'TEAM & MONITORING' })).getByRole('button', { name: 'Inspector Management' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'TEAM & MONITORING' })).getByRole('button', { name: 'Assignments' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'TEAM & MONITORING' })).getByRole('button', { name: 'Monitoring' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'TEAM & MONITORING' })).getByRole('button', { name: 'Reports' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'TEAM & MONITORING' })).queryByRole('button', { name: 'Role Access Policies' })).not.toBeInTheDocument()
    unmountAdmin()

    render(<UserDashboard session={{ username: 'user01', user_id: '3', role: 'user' }} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('group', { name: 'ASSIGNED FLEET' })).toBeInTheDocument())
    expect(within(screen.getByRole('group', { name: 'ASSIGNED FLEET' })).getByRole('button', { name: 'My Routes' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'ASSIGNED FLEET' })).queryByRole('button', { name: 'My Dashboard' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'ASSIGNED FLEET' })).queryByRole('button', { name: 'My Buses' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'ASSIGNED FLEET' })).queryByRole('button', { name: 'My Cameras' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'ASSIGNED FLEET' })).queryByRole('button', { name: 'FEDS Status' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'REPORTING' })).getByRole('button', { name: 'Reports' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'ACCOUNT' })).getByRole('button', { name: 'My Profile' })).toBeInTheDocument()
  })

  it('protects CSV exports against formula injection and renders Tamil/Unicode safely with accessible Dialog Escape handling', () => {
    expect(escapeCsvCell('=CMD()')).toBe("'=CMD()")
    expect(escapeCsvCell('+1+1')).toBe("'+1+1")
    expect(escapeCsvCell('-2*3')).toBe("'-2*3")
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(escapeCsvCell('=1,2"3')).toBe(`"'=1,2""3"`)
    expect(escapeCsvCell('Arun, "K"')).toBe('"Arun, ""K"""')

    const onClose = vi.fn()
    render(
      <ThemeProvider>
        <PreferencesProvider>
          <ReportsHistorySection
            validations={[
              {
                id: 1,
                bus_id: '001',
                username: 'user_ta',
                passenger_name: 'அருண் குமார் <script>alert(1)</script>',
                status_code: '201',
                is_valid: true,
                validation_reason: 'ok',
                message_id: 'msg-unicode-1',
                received_at: new Date().toISOString(),
              },
            ]}
            queueStatus={{ metrics: { db_inserts: 1, validation_rejections: 0, duplicates_skipped: 0 } }}
            onRefresh={vi.fn()}
          />
          <Dialog open onClose={onClose} title="Confirm Action" confirmLabel="Confirm">
            Are you sure?
          </Dialog>
        </PreferencesProvider>
      </ThemeProvider>,
    )

    expect(screen.getByText('அருண் குமார் <script>alert(1)</script>')).toBeInTheDocument()
    const dlg = screen.getByRole('dialog')
    expect(dlg).toHaveAttribute('aria-modal', 'true')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('uses Fare Evasion brand logos on auth and dashboards and toggles collapsed sidebar', async () => {
    localStorage.setItem('cc_theme', 'dark')
    const { unmount: unmountAuth } = render(<App />)
    const authLogo = screen.getByAltText('Fare Evasion Detection System')
    expect(authLogo).toHaveAttribute('src', '/logo-mark.png')
    unmountAuth()

    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({ cameras: [] })
    localStorage.removeItem('cc_sidebar_collapsed')

    const { container, unmount: unmountUser } = render(
      <UserDashboard session={{ username: 'user01', user_id: '3', role: 'user' }} onLogout={vi.fn()} />,
    )
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Primary navigation' })).toBeInTheDocument())
    expect(container.querySelector('.brand-logo-mark')).toHaveAttribute('src', '/logo-mark.png')

    const userSidebar = screen.getByRole('complementary', { name: 'Primary navigation' })
    expect(userSidebar).not.toHaveClass('collapsed')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    expect(userSidebar).toHaveClass('collapsed')
    expect(container.querySelector('.brand-logo-mark')).toHaveAttribute('src', '/logo-mark.png')
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument()
    unmountUser()

    vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({ users: [] })
    vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({ cameras: [] })
    vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ parameter_types: [] })
    vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
    vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue(null)
    vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
    vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
    vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
    vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
    vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })

    const { container: adminContainer } = render(
      <ManagementDashboard session={{ username: 'admin', user_id: '2', role: 'admin' }} onLogout={vi.fn()} superAdmin={false} />,
    )
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Primary navigation' })).toBeInTheDocument())
    const adminSidebar = screen.getByRole('complementary', { name: 'Primary navigation' })
    expect(adminSidebar).toHaveClass('collapsed')
    expect(adminContainer.querySelector('.brand-logo-mark')).toHaveAttribute('src', '/logo-mark.png')
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }))
    expect(adminSidebar).not.toHaveClass('collapsed')
    localStorage.removeItem('cc_sidebar_collapsed')
    localStorage.removeItem('cc_theme')
  })

  it('allows only Super Admin manual MQTT disconnect/reconnect controls and hides them from Admin and User', async () => {
    vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({ users: [] })
    vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({ cameras: [] })
    vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ parameter_types: [] })
    vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
    vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
    vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({ parameters: [] })
    vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ parameter_types: [] })
    vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
    vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
    vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
    vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
    vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })

    let mqttState = {
      connected: true,
      subscribed: true,
      manually_disconnected: false,
      last_disconnect_reason: '',
      broker_host: 'mqtt-broker',
      broker_port: 8883,
      tls_enabled: true,
      tls_verified: true,
      topic: 'bus/+/passenger/validation',
      qos: 1,
      reconnect_count: 0,
      enqueue_failures: 0,
    }
    vi.spyOn(apiService, 'getQueueStatus').mockImplementation(async () => ({
      redis: { connected: true },
      worker: { alive: true, paused: false },
      mqtt: mqttState,
      metrics: {},
    }))
    vi.spyOn(apiService, 'getSystemMonitoring').mockImplementation(async () => ({
      api: { request_count: 10, error_rate_percent: 0, error_count: 0, avg_response_ms: 5, uptime_seconds: 60, websocket_connections: 1 },
      emqx: mqttState,
      mqtt: mqttState,
      redis: { connected: true },
      worker: { alive: true, paused: false, metrics: {} },
      postgresql: { connected: true },
    }))

    const discSpy = vi.spyOn(apiService, 'disconnectMqtt').mockImplementation(async () => {
      mqttState = { ...mqttState, connected: false, subscribed: false, manually_disconnected: true, last_disconnect_reason: 'manually_disconnected' }
      return { message: 'MQTT client manually disconnected', mqtt: mqttState }
    })
    const reconnSpy = vi.spyOn(apiService, 'reconnectMqtt').mockImplementation(async () => {
      mqttState = { ...mqttState, connected: true, subscribed: true, manually_disconnected: false, last_disconnect_reason: '' }
      return { message: 'MQTT client reconnect initiated', mqtt: mqttState }
    })

    // Super Admin can disconnect & reconnect MQTT
    const { unmount } = render(
      <ManagementDashboard session={{ username: 'superadmin', user_id: '15', role: 'super_admin' }} onLogout={vi.fn()} superAdmin />,
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'System Operations' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'System Operations' }))
    fireEvent.click(screen.getByRole('tab', { name: 'System Health & MQTT' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Disconnect MQTT' })).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Reconnect MQTT' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect MQTT' }))
    await waitFor(() => expect(discSpy).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText('Manually Disconnected')).toBeInTheDocument())
    expect(screen.getByText('manually_disconnected')).toBeInTheDocument()
    expect(screen.getByText('MQTT client manually disconnected.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Disconnect MQTT' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reconnect MQTT' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect MQTT' }))
    await waitFor(() => expect(reconnSpy).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText('MQTT client reconnect initiated.')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Disconnect MQTT' })).toBeEnabled()

    discSpy.mockRejectedValueOnce(new Error('Broker control unavailable'))
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect MQTT' }))
    await waitFor(() => expect(screen.getByText('Broker control unavailable')).toBeInTheDocument())
    unmount()

    // Admin must NOT see global MQTT disconnect/reconnect or Worker pause controls
    const { unmount: unmountAdmin } = render(
      <ManagementDashboard session={{ username: 'admin', user_id: '2', role: 'admin' }} onLogout={vi.fn()} superAdmin={false} />,
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Monitoring' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }))
    fireEvent.click(screen.getByRole('tab', { name: 'System Health' }))
    await waitFor(() => expect(screen.getByText('A. Application Health')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Disconnect MQTT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reconnect MQTT' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Queue & DLQ' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Queue Management', level: 2 })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Pause Processing' })).not.toBeInTheDocument()
    unmountAdmin()

    // Normal user dashboard must not expose MQTT manual control buttons
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({ cameras: [] })
    render(<UserDashboard session={{ username: 'user01', user_id: '3', role: 'user' }} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('complementary', { name: 'Primary navigation' })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Disconnect MQTT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reconnect MQTT' })).not.toBeInTheDocument()
  })

  it('displays both 201 VALID and 301 INVALID passenger validations and filters by outcome', async () => {
    const { PassengerValidationSection } = await import('../pages/sections/PassengerValidationSection')
    vi.spyOn(apiService, 'getPassengerValidationsPaged').mockRejectedValue(new Error('use fallback'))
    const sample = [
      {
        id: 1,
        bus_id: '001',
        username: 'TEST001',
        passenger_name: 'Valid Demo',
        status_code: '201',
        is_valid: true,
        validation_reason: 'Passenger verified successfully',
        message_id: 'msg-valid-1',
        received_at: new Date().toISOString(),
      },
      {
        id: 2,
        bus_id: '001',
        username: 'TEST002',
        passenger_name: 'Invalid Demo',
        status_code: '301',
        is_valid: false,
        validation_reason: 'Status code 301 is not eligible for validation',
        message_id: 'msg-invalid-2',
        received_at: new Date().toISOString(),
      },
    ]
    render(
      <PreferencesProvider>
        <PassengerValidationSection validations={sample} onRefresh={vi.fn()} />
      </PreferencesProvider>
    )
    await waitFor(() => expect(screen.getByText('201 VALID')).toBeInTheDocument())
    expect(screen.getByText('301 INVALID')).toBeInTheDocument()
    expect(screen.getByText('Status code 301 is not eligible for validation')).toBeInTheDocument()

    const outcomeSelect = screen.getByLabelText('Validation outcome')
    fireEvent.change(outcomeSelect, { target: { value: 'invalid' } })
    await waitFor(() => expect(screen.queryByText('201 VALID')).not.toBeInTheDocument())
    expect(screen.getByText('301 INVALID')).toBeInTheDocument()

    fireEvent.change(outcomeSelect, { target: { value: 'valid' } })
    await waitFor(() => expect(screen.getByText('201 VALID')).toBeInTheDocument())
    expect(screen.queryByText('301 INVALID')).not.toBeInTheDocument()
  })

  it('renders redesigned Operations Overview with 6 KPIs, WEB CAM ID 5 preview, 9 health rows, and healthy alerts state', async () => {
    const { OverviewSection } = await import('../pages/sections/OverviewSection')
    const onNavigate = vi.fn()
    render(
      <PreferencesProvider>
        <OverviewSection
          cameras={[
            {
              id: 5,
              camera_name: 'WEB CAM',
              is_active: true,
              is_online: true,
              stream_url: 'https://live-test.trycloudflare.com/stream.mjpg',
              last_heartbeat_at: new Date().toISOString(),
              stream_health: {
                health_status: 'HEALTHY',
                capture_fps: 15,
              },
            },
          ]}
          activeCameras={[{ id: 5, camera_name: 'WEB CAM', is_active: true, is_online: true }]}
          queueStatus={{
            redis: { connected: true, status: 'connected' },
            mqtt: { connected: true, subscribed: true, broker_host: 'mqtt-broker', broker_port: 8883, topic: 'bus/+/passenger/validation', qos: 1 },
            worker: { alive: true, consumer: 'worker-1', paused: false },
            active_queue_count: 0,
            pending_count: 0,
            dlq_length: 0,
          }}
          systemMonitoring={{
            overall: { status: 'HEALTHY' },
            api: { health_status: 'HEALTHY', avg_response_ms: 12, error_rate_percent: 0 },
            postgresql: { connected: true, health_status: 'HEALTHY', response_time_ms: 2 },
            host: { available: true, stale: false, status: 'HEALTHY', cpu: { percent: 11 }, memory: { percent: 34 } },
            ssl_certificates: { website: { status: 'HEALTHY', domain: 'zigfeds.zusan.in', days_remaining: 80 } },
          }}
          passengerValidations={[
            { id: 1, bus_id: '001', passenger_name: 'Arun Kumar', username: 'user01', status_code: '201', is_valid: true, received_at: new Date().toISOString() },
          ]}
          wsStatus="connected"
          onRefresh={vi.fn()}
          onNavigate={onNavigate}
        />
      </PreferencesProvider>
    )

    expect(screen.getByRole('heading', { name: 'Operations Overview' })).toBeInTheDocument()
    expect(screen.getByText('Total Cameras')).toBeInTheDocument()
    expect(screen.getByText('Stream Cameras')).toBeInTheDocument()
    expect(screen.getByText("Today's Validations")).toBeInTheDocument()
    expect(screen.getByText('Valid Passengers')).toBeInTheDocument()
    expect(screen.getByText('Rejected Passengers')).toBeInTheDocument()
    expect(screen.getByText('Overall System Health')).toBeInTheDocument()
    expect(screen.getByTestId('overview-camera-5')).toHaveTextContent('WEB CAM')
    expect(screen.getByTestId('overview-camera-5')).toHaveTextContent('15 fps')
    expect(screen.getByText('All monitored services are operating normally.')).toBeInTheDocument()
    expect(screen.getByText('MQTT Broker')).toBeInTheDocument()
    expect(screen.getByText('MQTT Subscriber')).toBeInTheDocument()
    expect(screen.getByText('EC2')).toBeInTheDocument()
    expect(screen.getByText('SSL Certificate')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open Camera' }))
    expect(onNavigate).toHaveBeenCalledWith('live-cameras')
  })
})
