import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloudflareTunnelPanel } from '../pages/sections/CloudflareTunnelPanel'
import { FedsCameraSelectionSection } from '../pages/sections/FedsCameraSelectionSection'
import { UserParameterPermissionsSection } from '../pages/sections/UserParameterPermissionsSection'
import { RoleAccessPoliciesSection } from '../pages/sections/RoleAccessPoliciesSection'
import { InspectorCameraCard } from '../pages/inspector/InspectorCameraCard'
import { AdminUserManagementSection } from '../pages/sections/AdminPanelSections'
import { UserCameraAllocationSection } from '../pages/sections/UserCameraAllocationSection'
import { ReportsHistorySection } from '../pages/sections/ReportsHistorySection'
import { cameraStreamManager } from '../services/cameraStreamManager'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'
import { wsService } from '../services/wsService'
import * as apiService from '../services/apiService'

function wrap(ui) {
  return (
    <ThemeProvider>
      <PreferencesProvider>{ui}</PreferencesProvider>
    </ThemeProvider>
  )
}

describe('Phase 12 — Dynamic UI, WS Sync & Critical Regression Fixes', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('CloudflareTunnelPanel does not loop endlessly when setError identity changes and API fails', async () => {
    const statusSpy = vi.spyOn(apiService, 'getAdminCloudflareStatus').mockRejectedValue(new Error('CF status unavailable'))
    const { rerender } = render(
      wrap(<CloudflareTunnelPanel cameras={[]} setSuccess={() => {}} setError={() => {}} />),
    )
    await waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(1))

    // Simulate parent 3s poll creating new inline setError arrow references.
    rerender(wrap(<CloudflareTunnelPanel cameras={[]} setSuccess={() => {}} setError={() => {}} />))
    rerender(wrap(<CloudflareTunnelPanel cameras={[]} setSuccess={() => {}} setError={() => {}} />))
    await new Promise((r) => setTimeout(r, 80))
    expect(statusSpy).toHaveBeenCalledTimes(1)
  })

  it('InspectorCameraCard preserves REST online state when streamMap has default uninitialized cameraOnline=false', () => {
    render(
      wrap(
        <InspectorCameraCard
          camera={{
            camera_id: 14,
            camera_name: 'USB 2.0 Camera',
            source_type: 'usb',
            lifecycle_status: 'ACTIVE',
            is_online: true,
          }}
          streamMap={{ 14: { cameraId: 14, cameraOnline: false, statusReceived: false } }}
          onOpenCamera={vi.fn()}
        />,
      ),
    )
    expect(screen.getByTestId('user-camera-card-14')).toHaveTextContent(/Online/i)
  })

  it('UserParameterPermissionsSection and RoleAccessPoliciesSection lock controls while saving', () => {
    render(
      wrap(
        <>
          <UserParameterPermissionsSection
            normalUsers={[{ id: 26, username: 'user01', full_name: 'Inspector' }]}
            permissionForm={{ user_id: '26', camera_id: '14' }}
            permissionAllocatedCameras={[{ camera_id: 14, camera_name: 'Cam 14' }]}
            permissionCameraParameters={[{ parameter_id: 1, name: 'Brightness', key: 'brightness' }]}
            selectedPermissionParameterIds={['1']}
            permissionAccessLevels={{ '1': 'edit' }}
            working
            onUserChange={vi.fn()}
            onCameraChange={vi.fn()}
            onToggleParameter={vi.fn()}
            onSelectAll={vi.fn()}
            onClearAll={vi.fn()}
            onChangeAccessLevel={vi.fn()}
            onBulkAccess={vi.fn()}
            onSave={vi.fn()}
          />
          <RoleAccessPoliciesSection
            definitions={[{ id: 1, name: 'Brightness', key: 'brightness' }]}
            policies={[]}
            selectedPolicyParameterIds={[1]}
            working
            onTogglePolicy={vi.fn()}
            onSelectAll={vi.fn()}
            onClearAll={vi.fn()}
            onSubmit={vi.fn()}
          />
        </>,
      ),
    )
    for (const cb of screen.getAllByRole('checkbox')) {
      expect(cb).toBeDisabled()
    }
    expect(screen.getByRole('button', { name: 'Set selected: Can edit' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeDisabled()
  })

  it('FedsCameraSelectionSection refreshes automatically on feds.selection.updated WS event', async () => {
    const selSpy = vi.spyOn(apiService, 'getFedsSelections').mockResolvedValue({ buses: [] })
    vi.spyOn(apiService, 'getFedsSelectionHistory').mockResolvedValue({ history: [] })

    render(wrap(<FedsCameraSelectionSection mode="super_admin" setMessage={vi.fn()} setError={vi.fn()} />))
    await waitFor(() => expect(selSpy).toHaveBeenCalledTimes(1))

    act(() => {
      wsService._dispatchEvent({ event: 'feds.selection.updated', data: { bus_id: 'BUS-01', selected_camera_id: 14 } })
    })
    await waitFor(() => expect(selSpy).toHaveBeenCalledTimes(2), { timeout: 1500 })
  })

  it('AdminUserManagementSection refreshes inspector table immediately after active toggle and reports clipboard error', async () => {
    const listSpy = vi.spyOn(apiService, 'getAdminInspectors').mockResolvedValue({
      inspectors: [{ id: 26, username: 'user01', full_name: 'Sasi', phone_number: '9999999999', age: 28, role: 'user', is_active: true }],
    })
    vi.spyOn(apiService, 'setAdminManagedUserActive').mockResolvedValue({ message: 'Deactivated' })
    const setErr = vi.fn()
    const setMsg = vi.fn()

    render(
      wrap(
        <AdminUserManagementSection
          users={[{ id: 26, username: 'user01', role: 'user', is_active: true }]}
          canCreateInspectors
          onRefresh={vi.fn()}
          setMessage={setMsg}
          setError={setErr}
        />,
      ),
    )
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1))
    const deactivateBtn = await screen.findByRole('button', { name: /deactivate/i })
    fireEvent.click(deactivateBtn)
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2))

    // Clipboard failure must NOT report fake copied success.
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    })
    vi.spyOn(apiService, 'createAdminInspectorInvitation').mockResolvedValue({
      username: 'user01',
      invitation_token: 'tok-1234567890-abcdef',
      expires_at: '2027-01-01T00:00:00Z',
    })
    fireEvent.click(await screen.findByRole('button', { name: /^Invite$/i }))
    fireEvent.click(await screen.findByRole('button', { name: /Copy Link/i }))
    await waitFor(() => expect(setErr).toHaveBeenCalledWith(expect.stringMatching(/Unable to copy link/i)))
    expect(setMsg).not.toHaveBeenCalledWith('Invitation link copied to clipboard.')
  })

  it('changeInspectorPassword wrong current password HTTP 401 does NOT refresh token or expire session', async () => {
    sessionStorage.setItem('access_token', 'old-access')
    sessionStorage.setItem('refresh_token', 'old-refresh')
    const expiredSpy = vi.fn()
    const refreshedSpy = vi.fn()
    window.addEventListener('auth-expired', expiredSpy)
    window.addEventListener('auth-token-refreshed', refreshedSpy)

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.resolve({ detail: 'Current password is incorrect.' }),
    })

    await expect(apiService.changeInspectorPassword('wrong-pass-123', 'NewStrongPass123!')).rejects.toThrow(
      'Current password is incorrect.',
    )
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(expiredSpy).not.toHaveBeenCalled()
    expect(refreshedSpy).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('access_token')).toBe('old-access')

    window.removeEventListener('auth-expired', expiredSpy)
    window.removeEventListener('auth-token-refreshed', refreshedSpy)
  })

  it('UserCameraAllocationSection preserves unsaved permission drafts across silent WS refreshes', async () => {
    const hierarchyPayload = {
      assigned_routes: [],
      available_routes: [],
      assigned_buses: [{ bus_pk: 1, bus_id: 'BUS-01' }],
      available_buses: [],
      assigned_cameras: [
        {
          camera_id: 14,
          camera_name: 'USB Cam',
          status: 'allocated',
          parameters: [{ parameter_id: 7, name: 'Brightness', key: 'brightness', control_type: 'slider', access_level: 'view' }],
        },
      ],
      available_cameras_by_bus: {},
    }
    const hierSpy = vi.spyOn(apiService, 'getUserResourceHierarchy').mockResolvedValue(hierarchyPayload)

    render(
      wrap(
        <UserCameraAllocationSection
          superAdmin
          normalUsers={[{ id: 26, username: 'user01', full_name: 'Inspector' }]}
          selectedUser="26"
          onUserChange={vi.fn()}
        />,
      ),
    )

    await waitFor(() => expect(hierSpy).toHaveBeenCalledTimes(1))
    const editBtn = await screen.findByRole('button', { name: 'Edit' })
    fireEvent.click(editBtn)
    expect(editBtn.className).toContain('primary-action')
    expect(screen.getByRole('button', { name: 'Discard Unsaved Changes' })).toBeInTheDocument()

    // Unrelated user's WS event must NOT even trigger a reload.
    act(() => {
      wsService._dispatchEvent({ event: 'camera.permissions_updated', data: { user_id: 99, camera_id: 14 } })
    })
    await new Promise((r) => setTimeout(r, 350))
    expect(hierSpy).toHaveBeenCalledTimes(1)

    // Same user's silent WS refresh MUST reload hierarchy WITHOUT wiping unsaved Edit draft.
    act(() => {
      wsService._dispatchEvent({ event: 'camera.permissions_updated', data: { user_id: 26, camera_id: 14 } })
    })
    await waitFor(() => expect(hierSpy).toHaveBeenCalledTimes(2), { timeout: 1500 })
    expect(screen.getByRole('button', { name: 'Edit' }).className).toContain('primary-action')
    expect(screen.getByRole('button', { name: 'Discard Unsaved Changes' })).toBeInTheDocument()

    // Explicit Discard restores server value ('View').
    fireEvent.click(screen.getByRole('button', { name: 'Discard Unsaved Changes' }))
    expect(screen.getByRole('button', { name: 'View' }).className).toContain('primary-action')
  })

  it('cameraStreamManager marks statusReceived=true on camera.status event', () => {
    cameraStreamManager._entries.set(42, {
      cameraId: 42,
      cameraName: 'Cam 42',
      cameraOnline: false,
      statusReceived: false,
      captureRunning: false,
      streamStartedByAdmin: false,
    })
    cameraStreamManager.handleWsEvent({ event: 'camera.status', data: { camera_id: 42, is_online: true } }, 'user')
    const entry = cameraStreamManager._entries.get(42)
    expect(entry.cameraOnline).toBe(true)
    expect(entry.statusReceived).toBe(true)
    cameraStreamManager._entries.delete(42)
  })

  it('ReportsHistorySection surfaces honest notice when CSV export paged fetch fails', async () => {
    const pagedSpy = vi.spyOn(apiService, 'getPassengerValidationsPaged')
    pagedSpy.mockResolvedValueOnce({
      items: [{ id: 1, bus_id: 'BUS-01', username: 'p1', passenger_name: 'Alice', is_valid: true, received_at: '2026-12-31T00:00:00Z' }],
      total: 50,
      summary: { total: 50, valid_count: 50, invalid_count: 0, single_count: 50, group_count: 0 },
    })
    pagedSpy.mockRejectedValueOnce(new Error('network error'))
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    render(wrap(<ReportsHistorySection validations={[]} queueStatus={null} onRefresh={vi.fn()} />))
    const btn = await screen.findByRole('button', { name: 'Export CSV' })
    fireEvent.click(btn)

    await waitFor(() => expect(screen.getByText(/Full export failed; exported only the 1 currently loaded rows\./i)).toBeInTheDocument())
    expect(createUrl).toHaveBeenCalled()
    expect(revokeUrl).toHaveBeenCalled()
    expect(clickSpy).toHaveBeenCalled()
  })
})
