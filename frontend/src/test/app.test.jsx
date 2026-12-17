import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import App from '../App'
import UserDashboard from '../pages/UserDashboard'
import ManagementDashboard from '../pages/ManagementDashboard'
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
  it('renders login page by default and toggles to register mode', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Register' })[0])
    expect(screen.getByRole('heading', { name: 'Create Account' })).toBeInTheDocument()
    expect(screen.getByLabelText('Full Name')).toBeInTheDocument()
  })

  it('switches automatically to the login page after successful registration', async () => {
    mockFetchJson((url, opts) => {
      if (url === '/api/v1/auth/register' && opts.method === 'POST') {
        return jsonResponse({ message: 'User registered successfully' }, 201)
      }
      return jsonResponse({}, 200)
    })

    render(<App />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Register' })[0])
    expect(screen.getByRole('heading', { name: 'Create Account' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Full Name'), { target: { value: 'New User' } })
    fireEvent.change(screen.getByLabelText('Phone Number'), { target: { value: '9876543210' } })
    fireEvent.change(screen.getByLabelText('Age'), { target: { value: '24' } })
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'newuser01' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Pass@123' } })

    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Welcome Back' })).toBeInTheDocument())
    expect(screen.getByText('User registered successfully')).toBeInTheDocument()
    expect(screen.queryByLabelText('Full Name')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Username')).toHaveValue('newuser01')
    expect(screen.getByLabelText('Password')).toHaveValue('')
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
    mockFetchJson((url) => {
      if (deactivated) {
        return jsonResponse({ detail: 'User account is deactivated' }, 403)
      }
      if (url === '/api/v1/camera/my-cameras') {
        return jsonResponse({ cameras: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated' }] }, 200)
      }
      return jsonResponse({}, 200)
    })

    render(<App />)
    await waitFor(() => expect(screen.getByText('CAM 5')).toBeInTheDocument())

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

  it('renders strictly read-only parameters with no editable inputs or save buttons', async () => {
    vi.spyOn(apiService, 'getMyCameras').mockResolvedValue({
      cameras: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated' }],
    })
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockResolvedValue({
      camera_id: 5,
      parameters: [
        { parameter_id: 7, name: 'Auto Exposure', key: 'auto_exposure', data_type: 'boolean', value: true },
        { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', data_type: 'integer', value: 50 },
      ],
    })

    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('CAM 5')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'View parameters' }))
    await waitFor(() => expect(screen.getByText('Auto Exposure')).toBeInTheDocument())

    expect(screen.getByText('Enabled')).toBeInTheDocument()
    expect(screen.getByText('50')).toBeInTheDocument()
    expect(document.querySelectorAll('input, select, textarea')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument()
  })

  it('immediately clears CAM 5 and its parameters when blocked on manual refresh', async () => {
    let blocked = false
    vi.spyOn(apiService, 'getMyCameras').mockImplementation(async () => ({
      cameras: blocked ? [] : [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated' }],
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

    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('CAM 5')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'View parameters' }))
    await waitFor(() => expect(screen.getByText('Auto Exposure')).toBeInTheDocument())

    // Simulate admin blocking CAM 5
    blocked = true
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => expect(screen.queryByText('Auto Exposure')).not.toBeInTheDocument())
    expect(screen.queryByRole('heading', { name: 'CAM 5' })).not.toBeInTheDocument()
    expect(screen.getByText(/blocked or unassigned|not allocated/i)).toBeInTheDocument()
    expect(screen.getByText(/No cameras have been assigned to your account/i)).toBeInTheDocument()
  })

  it('automatically removes blocked CAM 5 and updates values via live background sync without manual refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let state = 'initial'

    vi.spyOn(apiService, 'getMyCameras').mockImplementation(async () => ({
      cameras: state === 'blocked'
        ? []
        : [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated' }],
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

    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('CAM 5')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'View parameters' }))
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
    expect(screen.queryByText('CAM 5')).not.toBeInTheDocument()
    expect(screen.getByText(/blocked or unassigned/i)).toBeInTheDocument()
  })

  it('shows Camera is offline to users when camera goes offline and restores parameters when back online', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let online = false

    vi.spyOn(apiService, 'getMyCameras').mockImplementation(async () => ({
      cameras: [{ assignment_id: 1, camera_id: 5, camera_name: 'CAM 5', status: 'allocated', is_online: online }],
    }))
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockImplementation(async () => ({
      camera_id: 5,
      is_online: online,
      parameters: online
        ? [{ parameter_id: 7, name: 'Auto Exposure', key: 'auto_exposure', data_type: 'boolean', value: true }]
        : [],
    }))

    render(<UserDashboard session={userSession} onLogout={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('CAM 5')).toBeInTheDocument())
    expect(screen.getByText('Camera is offline')).toBeInTheDocument()

    // Open camera while offline -> displays offline banner & hides parameters
    fireEvent.click(screen.getByRole('button', { name: 'View parameters' }))
    await waitFor(() => expect(screen.getByText(/Camera is offline\. Parameters are unavailable/i)).toBeInTheDocument())
    expect(screen.queryByText('Auto Exposure')).not.toBeInTheDocument()

    // Bring camera back online -> live sync automatically restores parameter display
    online = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    await waitFor(() => expect(screen.getByText('Auto Exposure')).toBeInTheDocument())
    expect(screen.queryByText(/Camera is offline/i)).not.toBeInTheDocument()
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Parameter Library' }))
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

  it('allows Super Admin to add a new camera and refreshes cameras list', async () => {
    mockBaseManagementApis()
    const createCamSpy = vi.spyOn(apiService, 'createCamera').mockResolvedValue({
      message: "Camera 'CAM 6' created successfully",
      camera: { id: 6, camera_name: 'CAM 6', is_active: true },
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Camera Management' }))
    fireEvent.change(screen.getByPlaceholderText('e.g. CAM 5'), { target: { value: 'CAM 6' } })
    fireEvent.click(screen.getByRole('button', { name: '+ Add Camera' }))

    await waitFor(() => expect(createCamSpy).toHaveBeenCalledWith({ camera_name: 'CAM 6', is_active: true }))
    expect(screen.getByText(/CAM 6.*created successfully/i)).toBeInTheDocument()
  })

  it('pre-ticks editable Admin policies and syncs added/removed ticks', async () => {
    mockBaseManagementApis({ adminCanEdit: true })
    const syncSpy = vi.spyOn(apiService, 'syncAdminEditPolicies').mockResolvedValue({
      message: 'Admin role policies updated',
      editable_parameter_ids: [1],
    })

    render(<ManagementDashboard session={saSession} onLogout={vi.fn()} superAdmin />)
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Role Access Policies' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'User Parameter Permissions' }))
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

  it('hides Role Access Policies & Camera Management from Admin and dynamically enables Save when policy updates', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockBaseManagementApis({ adminCanEdit: false })

    let allowEdit = false
    vi.spyOn(apiService, 'getAssignedCameraParameters').mockImplementation(async () => ({
      camera_id: 1,
      parameters: [
        { parameter_id: 2, name: 'Sensitivity', key: 'sensitivity', data_type: 'integer', value: 50, can_edit: allowEdit },
      ],
    }))

    render(<ManagementDashboard session={adminSession} onLogout={vi.fn()} superAdmin={false} />)
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    // Admin restrictions
    expect(screen.queryByRole('button', { name: 'Role Access Policies' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Camera Management' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'User Management' })).not.toBeInTheDocument()

    // Open Camera Configuration -> initially View only
    fireEvent.click(screen.getByRole('button', { name: 'Camera Configuration' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Parameter Library' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Camera Parameter Allocation' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Camera Configuration' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'User Parameter Permissions' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Camera Configuration' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Camera Configuration' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'User Parameter Permissions' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Camera Configuration' }))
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
    await waitFor(() => expect(screen.getByText('Normal Users')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'User Parameter Permissions' }))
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
})
