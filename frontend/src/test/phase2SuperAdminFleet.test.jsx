import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'
import { RouteMasterSection } from '../pages/sections/RouteMasterSection'
import { BusManagementSection } from '../pages/sections/BusManagementSection'
import { ValidatorManagementSection } from '../pages/sections/ValidatorManagementSection'
import { JetsonManagementSection } from '../pages/sections/JetsonManagementSection'
import { FedsCameraSelectionSection } from '../pages/sections/FedsCameraSelectionSection'
import { InspectorAssignmentsSection } from '../pages/sections/InspectorAssignmentsSection'
import { SuperAdminAuditLogsSection } from '../pages/sections/SuperAdminAuditLogsSection'
import * as apiService from '../services/apiService'

function renderWithProviders(ui) {
  return render(
    <ThemeProvider>
      <PreferencesProvider>{ui}</PreferencesProvider>
    </ThemeProvider>,
  )
}

describe('Complete Super Admin Fleet Module UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('creates and displays unified Route Master records', async () => {
    vi.spyOn(apiService, 'getFleetRoutes').mockResolvedValue({
      total: 1,
      routes: [{ id: 1, route_id: 'RT-UI-1', route_name: 'Central Loop', origin_location: 'A', destination_location: 'B', assigned_bus_count: 1, status: 'active' }],
    })
    const createSpy = vi.spyOn(apiService, 'createFleetRoute').mockResolvedValue({ message: 'Route created' })

    renderWithProviders(<RouteMasterSection setMessage={vi.fn()} setError={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('RT-UI-1')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Create Route' }))
    fireEvent.change(screen.getByLabelText(/Route ID \/ Agency ID/i), { target: { value: 'RT-UI-2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Route' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ route_id: 'RT-UI-2' })))
  })

  it('renders Bus Management readiness & opens Bus Overview dialog', async () => {
    vi.spyOn(apiService, 'getFleetRoutes').mockResolvedValue({ routes: [{ id: 1, route_id: 'RT-UI-1', status: 'active' }] })
    vi.spyOn(apiService, 'getFleetBuses').mockResolvedValue({
      total: 1,
      buses: [{
        id: 10,
        bus_id: 'BUS-UI-1',
        registration_number: 'REG-1',
        current_route_pk: 1,
        current_route_id: 'RT-UI-1',
        status: 'active',
        validator: { mac_address: 'aa:bb:cc:dd:ee:01' },
        jetson: { jetson_device_id: 'JET-UI-1' },
        camera_count: 2,
        active_camera_count: 2,
        selected_feds_camera: { camera_id: 5, camera_name: 'Front Cam' },
        readiness: { ready: true, missing: [] },
      }],
    })
    vi.spyOn(apiService, 'getFleetBusDetail').mockResolvedValue({
      id: 10,
      bus_id: 'BUS-UI-1',
      status: 'active',
      current_route_id: 'RT-UI-1',
      validator: { mac_address: 'aa:bb:cc:dd:ee:01' },
      jetson: { jetson_device_id: 'JET-UI-1' },
      selected_feds_camera: { camera_name: 'Front Cam' },
      readiness: { ready: true, missing: [] },
      cameras: [{ id: 5, camera_name: 'Front Cam', source_type: 'usb', lifecycle_status: 'ACTIVE', is_selected_feds: true }],
      route_history: [],
      feds_selection_history: [],
    })

    renderWithProviders(<BusManagementSection setMessage={vi.fn()} setError={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('BUS-UI-1')).toBeInTheDocument())
    expect(screen.getByText('Front Cam')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    expect(within(screen.getByRole('dialog')).getByText('aa:bb:cc:dd:ee:01')).toBeInTheDocument()
  })

  it('renders Validator, Jetson, FEDS Selection, Inspector Assignments, and Audit Logs screens', async () => {
    vi.spyOn(apiService, 'getFleetBuses').mockResolvedValue({ buses: [{ id: 10, bus_id: 'BUS-UI-1' }] })
    vi.spyOn(apiService, 'getFleetValidators').mockResolvedValue({
      total: 1,
      validators: [{ id: 1, mac_address: 'aa:bb:cc:dd:ee:01', bus_pk: 10, bus_id: 'BUS-UI-1', status: 'active', is_active: true }],
    })
    vi.spyOn(apiService, 'getFleetJetsons').mockResolvedValue({
      total: 1,
      jetsons: [{ id: 1, jetson_device_id: 'JET-UI-1', bus_pk: 10, bus_id: 'BUS-UI-1', route_id: 'RT-UI-1', validator_mac_address: 'aa:bb:cc:dd:ee:01', connectivity_status: 'unknown', is_active: true }],
    })
    vi.spyOn(apiService, 'getFedsSelections').mockResolvedValue({
      buses: [{ id: 10, bus_id: 'BUS-UI-1', current_route_id: 'RT-UI-1', status: 'active', camera_count: 1, active_camera_count: 1, selected_feds_camera: { camera_id: 5, camera_name: 'Front Cam', lifecycle_status: 'ACTIVE', is_online: true } }],
    })
    vi.spyOn(apiService, 'getFedsSelectionHistory').mockResolvedValue({
      history: [{ id: 1, bus_id: 'BUS-UI-1', selected_camera_id: null, selected_camera_id_snapshot: 4, selected_camera_name_snapshot: 'Old Cam', previous_camera_name_snapshot: null, effective_from: new Date().toISOString(), effective_to: new Date().toISOString() }],
    })
    vi.spyOn(apiService, 'getInspectorAssignmentsOverview').mockResolvedValue({
      inspectors: [{ id: 3, username: 'insp1', full_name: 'Inspector One', is_active: true, assigned_routes: [{ route_id: 'RT-UI-1', status: 'allocated' }], assigned_buses: [{ bus_id: 'BUS-UI-1', status: 'allocated' }], assigned_cameras: [{ camera_name: 'Front Cam', status: 'allocated' }], granted_parameter_permissions: 2, recent_history: [] }],
    })
    vi.spyOn(apiService, 'getSuperAdminAuditLogs').mockResolvedValue({
      total: 1,
      available_actions: ['route_created'],
      logs: [{ id: 1, action: 'route_created', actor_username: 'superadmin', resource_type: 'route', resource_id: 1, result: 'success', created_at: new Date().toISOString() }],
    })

    const { unmount: u1 } = renderWithProviders(<ValidatorManagementSection setMessage={vi.fn()} setError={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('aa:bb:cc:dd:ee:01')).toBeInTheDocument())
    u1()

    const { unmount: u2 } = renderWithProviders(<JetsonManagementSection setMessage={vi.fn()} setError={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('JET-UI-1')).toBeInTheDocument())
    expect(screen.getByText(/Linux agent package ready \(hardware test pending\)/i)).toBeInTheDocument()
    u2()

    const { unmount: u3 } = renderWithProviders(<FedsCameraSelectionSection setMessage={vi.fn()} setError={vi.fn()} />)
    await waitFor(() => expect(screen.getByText(/Old Cam \(#4\) \[deleted\]/)).toBeInTheDocument())
    u3()

    const { unmount: u4 } = renderWithProviders(<InspectorAssignmentsSection />)
    await waitFor(() => expect(screen.getByText('Inspector One')).toBeInTheDocument())
    u4()

    renderWithProviders(<SuperAdminAuditLogsSection />)
    await waitFor(() => expect(screen.getAllByText('route_created').length).toBeGreaterThanOrEqual(2))
  })
})
