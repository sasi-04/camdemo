import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { UserCameraAllocationSection } from '../pages/sections/UserCameraAllocationSection'
import * as apiService from '../services/apiService'

describe('Hierarchical User Resource Allocation UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('renders 5-step hierarchy, confirms cascading route revoke, and saves individual parameter permissions', async () => {
    const hierarchy = {
      user: { id: 26, username: 'user01', full_name: 'Sasi', role: 'user', is_active: true },
      assigned_routes: [{ route_pk: 1, route_id: 'RT-1', route_name: 'Line One', status: 'active', assigned_at: '2026-12-30T00:00:00Z' }],
      available_routes: [{ route_pk: 2, route_id: 'RT-2', route_name: 'Line Two', status: 'active' }],
      assigned_buses: [{ bus_pk: 10, bus_id: 'BUS-101', registration_number: 'ON-101', status: 'active', route_pk: 1, route_id: 'RT-1', assigned_at: '2026-12-30T00:00:00Z' }],
      available_buses: [{ bus_pk: 11, bus_id: 'BUS-102', registration_number: 'ON-102', status: 'active', route_pk: 1, route_id: 'RT-1' }],
      assigned_cameras: [
        {
          assignment_id: 50,
          camera_id: 5,
          camera_name: 'Front Cam',
          is_active: true,
          is_online: true,
          status: 'allocated',
          bus_pk: 10,
          bus_id: 'BUS-101',
          route_id: 'RT-1',
          is_feds_selected: true,
          is_legacy_unmapped: false,
          parameters: [
            { parameter_id: 1, name: 'Brightness', key: 'brightness', control_type: 'slider', access_level: 'view' },
          ],
        },
      ],
      available_cameras_by_bus: {
        10: [{ camera_id: 6, camera_name: 'Rear Cam', bus_pk: 10, bus_id: 'BUS-101', is_online: true, is_feds_selected: false }],
      },
      legacy_unmapped_available: [],
    }

    vi.spyOn(apiService, 'getUserResourceHierarchy').mockResolvedValue(hierarchy)
    const assignRoute = vi.spyOn(apiService, 'assignAdminInspectorRoute').mockResolvedValue({ message: 'Route assigned.' })
    const assignBus = vi.spyOn(apiService, 'assignAdminInspectorBus').mockResolvedValue({ message: 'Bus assigned.' })
    const allocCam = vi.spyOn(apiService, 'allocateCamerasToUser').mockResolvedValue({ message: 'Allocated.' })
    const savePerms = vi.spyOn(apiService, 'saveBulkAdminCameraPermissions').mockResolvedValue({ message: 'Saved.' })
    const revokeRoute = vi.spyOn(apiService, 'revokeAdminInspectorRoute').mockResolvedValue({ message: 'Revoked.' })

    render(
      <UserCameraAllocationSection
        superAdmin={false}
        normalUsers={[{ id: 26, username: 'user01', full_name: 'Sasi' }]}
        selectedUser="26"
        onUserChange={vi.fn()}
      />,
    )

    await waitFor(() => expect(screen.getByText('Step 5: Configure Camera Parameter Permissions')).toBeInTheDocument())
    expect(screen.getByText('Active Hierarchy Summary')).toBeInTheDocument()
    expect(screen.getAllByText(/BUS-101 → Front Cam/).length).toBeGreaterThanOrEqual(1)

    // Assign route
    fireEvent.change(screen.getByLabelText('Available route'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Assign Route' }))
    await waitFor(() => expect(assignRoute).toHaveBeenCalledWith(26, 2))

    // Assign bus
    fireEvent.change(screen.getByLabelText('Available bus'), { target: { value: '11' } })
    fireEvent.click(screen.getByRole('button', { name: 'Assign Bus' }))
    await waitFor(() => expect(assignBus).toHaveBeenCalledWith(26, 11))

    // Allocate bus camera
    fireEvent.click(screen.getByText('Rear Cam'))
    fireEvent.click(screen.getByRole('button', { name: 'Allocate Selected Bus Cameras' }))
    await waitFor(() => expect(allocCam).toHaveBeenCalledWith(26, [6]))

    // Save parameter permission as Edit
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save Parameter Permissions' }))
    await waitFor(() => expect(savePerms).toHaveBeenCalledWith(26, 5, [{ parameter_id: 1, access_level: 'edit' }]))

    // Confirm cascading route revoke dialog
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Route' }))
    expect(screen.getByRole('dialog', { name: 'Confirm revocation' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Revoke' }))
    await waitFor(() => expect(revokeRoute).toHaveBeenCalledWith(26, 1))
  })
})
