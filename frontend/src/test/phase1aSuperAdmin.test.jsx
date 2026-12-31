import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import ManagementDashboard from '../pages/ManagementDashboard'
import { SuperAdminUsersSection } from '../pages/sections/SuperAdminUsersSection'
import { AdminUserManagementSection } from '../pages/sections/AdminPanelSections'
import { RegisteredCameraCardGrid } from '../components/camera/RegisteredCameraCardGrid'
import * as apiService from '../services/apiService'

function mockSharedApis() {
  vi.spyOn(apiService, 'getAdminUsers').mockResolvedValue({
    users: [
      { id: 1, username: 'superadmin', full_name: 'SA', phone_number: '9000000001', age: 35, role: 'super_admin', is_active: true, can_create_inspectors: false },
      { id: 2, username: 'admin1', full_name: 'Admin One', phone_number: '9000000002', age: 30, role: 'admin', is_active: true, can_create_inspectors: false },
      { id: 3, username: 'insp1', full_name: 'Inspector One', phone_number: '9000000003', age: 28, role: 'user', is_active: true, can_create_inspectors: false },
    ],
  })
  vi.spyOn(apiService, 'getAdminCameras').mockResolvedValue({
    cameras: [
      { id: 10, camera_name: 'Bus Cam 10', is_active: true, is_online: false, lifecycle_status: 'ACTIVE', transport_mode: 'relay' },
    ],
  })
  vi.spyOn(apiService, 'getSuperAdminParameters').mockResolvedValue({
    parameters: [{ id: 1, name: 'Brightness', key: 'brightness', parameter_type_id: 2, type_name: 'Integer', default_value: 0, is_active: true }],
  })
  vi.spyOn(apiService, 'getAdminParameterCatalog').mockResolvedValue({
    parameters: [{ id: 1, name: 'Brightness', key: 'brightness', parameter_type_id: 2, type_name: 'Integer', default_value: 0, is_active: true }],
  })
  vi.spyOn(apiService, 'getAdminParameterLibrary').mockResolvedValue({
    parameters: [{ id: 1, name: 'Brightness', key: 'brightness', parameter_type_id: 2, type_name: 'Integer', default_value: 0, is_active: true }],
  })
  vi.spyOn(apiService, 'getParameterTypes').mockResolvedValue({ parameter_types: [{ id: 2, name: 'Integer', control_type: 'number', configuration_schema: { data_type: 'integer' }, is_active: true }] })
  vi.spyOn(apiService, 'getAdminParameterTypes').mockResolvedValue({ types: [{ id: 2, name: 'Integer', control_type: 'number', configuration_schema: { data_type: 'integer' }, is_active: true }] })
  vi.spyOn(apiService, 'getParameterPolicies').mockResolvedValue({ policies: [] })
  vi.spyOn(apiService, 'getCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getAdminCameraPermissions').mockResolvedValue({ permissions: [] })
  vi.spyOn(apiService, 'getQueueStatus').mockResolvedValue(null)
  vi.spyOn(apiService, 'getQueueDlq').mockResolvedValue({ messages: [] })
  vi.spyOn(apiService, 'getPassengerValidations').mockResolvedValue([])
  vi.spyOn(apiService, 'getQueueAudit').mockResolvedValue({ entries: [] })
  vi.spyOn(apiService, 'getSystemMonitoring').mockResolvedValue(null)
  vi.spyOn(apiService, 'getMonitoringAlerts').mockResolvedValue({ active_count: 0, alerts: [], history: [] })
  vi.spyOn(apiService, 'getDiscoveredAgentDevices').mockResolvedValue({ agent_connected: false, devices: [] })
}

describe('Phase 1A Super Admin cleanup & separation', () => {
  it('deletes a camera in RegisteredCameraCardGrid without setActiveStreams or setSuccess ReferenceError', async () => {
    const deleteSpy = vi.spyOn(apiService, 'deleteCamera').mockResolvedValue({ message: 'Deleted', deleted_camera_id: 10 })
    const onDeleted = vi.fn()
    const setSuccess = vi.fn()
    const setError = vi.fn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(
      <RegisteredCameraCardGrid
        cameras={[{ id: 10, camera_name: 'Bus Cam 10', is_active: true, is_online: false, lifecycle_status: 'ACTIVE' }]}
        onCameraDeleted={onDeleted}
        setSuccess={setSuccess}
        setError={setError}
        canDeleteCamera
      />,
    )

    // Primary Preview button exists once (no duplicate inside Actions dropdown)
    expect(screen.getAllByRole('button', { name: 'Preview' })).toHaveLength(1)

    fireEvent.click(screen.getByText('Actions'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(10))
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(10))
    expect(setSuccess).toHaveBeenCalledWith(expect.stringMatching(/Deleted "Bus Cam 10"/i))
    expect(setError).not.toHaveBeenCalledWith(expect.stringMatching(/ReferenceError|is not defined/i))
  })

  it('hides Delete camera button when canDeleteCamera is false (Admin)', () => {
    render(
      <RegisteredCameraCardGrid
        cameras={[{ id: 10, camera_name: 'Bus Cam 10', is_active: true, is_online: false, lifecycle_status: 'ACTIVE' }]}
        setSuccess={vi.fn()}
        setError={vi.fn()}
        canDeleteCamera={false}
      />,
    )
    fireEvent.click(screen.getByText('Actions'))
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('shows read-only Parameter Library to Admin and hides Create/Edit/Delete controls', async () => {
    mockSharedApis()
    render(
      <ManagementDashboard session={{ username: 'admin1', user_id: '2', role: 'admin', can_create_inspectors: false }} onLogout={vi.fn()} superAdmin={false} />,
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'FEDS Operations' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'FEDS Operations' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Parameter Catalog' }))
    await waitFor(() => expect(screen.getByText('Brightness')).toBeInTheDocument())
    expect(screen.getByText(/Read-only view of global camera parameter definitions/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ Create New Parameter' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('allows Super Admin to toggle can_create_inspectors on an Admin account', async () => {
    const updateSpy = vi.spyOn(apiService, 'updateManagedUser').mockResolvedValue({ message: 'Updated' })
    render(
      <SuperAdminUsersSection
        users={[
          { id: 2, username: 'admin1', full_name: 'Admin One', phone_number: '9000000002', age: 30, role: 'admin', is_active: true, can_create_inspectors: false },
        ]}
        cameras={[]}
        working={false}
        setWorking={vi.fn()}
        clearNotice={vi.fn()}
        setMessage={vi.fn()}
        setError={vi.fn()}
        onRefresh={vi.fn()}
        onConfirmDeactivate={vi.fn()}
        onToggleUserActive={vi.fn()}
      />,
    )

    expect(screen.getByText(/Create Inspectors: Restricted/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const toggle = screen.getByRole('checkbox', { name: /Allow this Admin to create new Inspector accounts/i })
    fireEvent.click(toggle)
    fireEvent.click(screen.getByRole('button', { name: 'Save User' }))

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(2, expect.objectContaining({ can_create_inspectors: true })))
  })

  it('hides Create button in AdminUserManagementSection when canCreateInspectors is false', () => {
    const { rerender } = render(
      <AdminUserManagementSection
        users={[{ id: 3, username: 'insp1', full_name: 'Inspector One', phone_number: '9000000003', age: 28, role: 'user', is_active: true }]}
        canCreateInspectors={false}
        onRefresh={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Create Normal User' })).not.toBeInTheDocument()
    expect(screen.getByText(/Creating new Inspector accounts is restricted/i)).toBeInTheDocument()
    expect(screen.getByText('Inspector One')).toBeInTheDocument()

    rerender(
      <AdminUserManagementSection
        users={[{ id: 3, username: 'insp1', full_name: 'Inspector One', phone_number: '9000000003', age: 28, role: 'user', is_active: true }]}
        canCreateInspectors
        onRefresh={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Create Normal User' })).toBeInTheDocument()
  })
})
