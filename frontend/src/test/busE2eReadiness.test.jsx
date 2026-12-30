import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PreferencesProvider } from '../context/PreferencesContext'
import { FedsCameraSelectionSection } from '../pages/sections/FedsCameraSelectionSection'
import * as apiService from '../services/apiService'

function wrap(node) {
  return <PreferencesProvider>{node}</PreferencesProvider>
}

describe('FedsCameraSelectionSection E2E Readiness Panel', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('displays segregated real-time pipeline statuses, FEDS vs viewing-only roles, and pending blockers', async () => {
    vi.spyOn(apiService, 'getAdminFedsSelections').mockResolvedValue({
      buses: [{
        id: 11,
        bus_id: 'TEST-BUS-1',
        current_route_id: 'ROUTE-1',
        status: 'configuring',
        camera_count: 2,
        active_camera_count: 2,
        selected_feds_camera: { camera_id: 1, camera_name: 'Front PoE Cam', lifecycle_status: 'ACTIVE', is_online: false },
      }],
    })
    vi.spyOn(apiService, 'getAdminFedsSelectionHistory').mockResolvedValue({ history: [] })
    const readinessSpy = vi.spyOn(apiService, 'getAdminBusE2eReadiness').mockResolvedValue({
      checked_at: '2026-12-30T07:00:00Z',
      bus: { id: 11, bus_id: 'TEST-BUS-1', current_route_id: 'ROUTE-1', status: 'configuring' },
      jetson: { jetson_device_id: 'JETSON-TEST-1', connectivity_status: 'unknown' },
      pipeline_statuses: {
        tunnel_ready: false,
        agent_authenticated: false,
        agent_connected: false,
        jetson_registered: true,
        camera_registered: true,
        camera_connected: false,
        stream_accessible: false,
        feds_camera_selected: true,
        inspector_assigned: true,
        processing_events_received: false,
      },
      blockers: [
        'No authenticated onsite camera/Jetson agent connected to /api/v1/camera-agent/ws.',
        'No real processing/validation events persisted in PostgreSQL for this bus yet.',
      ],
      cameras: [
        {
          id: 1,
          camera_name: 'Front PoE Cam',
          is_feds_selected: true,
          connected: false,
          stream_accessible: false,
          processing_active: false,
          redacted_rtsp_url: 'rtsp://192.168.10.10:554/stream1',
        },
        {
          id: 2,
          camera_name: 'Rear View Cam',
          is_feds_selected: false,
          connected: false,
          stream_accessible: false,
          processing_active: false,
          redacted_rtsp_url: 'rtsp://192.168.10.11:554/stream1',
        },
      ],
      processing_config: {
        bus_id: 'TEST-BUS-1',
        route_id: 'ROUTE-1',
        jetson_device_id: 'JETSON-TEST-1',
        selected_camera_id: 1,
        selected_camera_name: 'Front PoE Cam',
        redacted_rtsp_url: 'rtsp://192.168.10.10:554/stream1',
        has_credentials: true,
        agent_push_status: 'pending_seedjetson_agent_contract',
      },
      mqtt_device_telemetry: { present: false },
      processing_events: { total_count: 0, valid_count: 0, invalid_count: 0, latest_received_at: null, recent: [] },
      assigned_inspectors: [{ user_id: 26, username: 'user01' }],
      e2e_verified: false,
    })

    render(wrap(<FedsCameraSelectionSection mode="admin" setMessage={vi.fn()} setError={vi.fn()} />))

    await waitFor(() => expect(screen.getByRole('button', { name: 'E2E Readiness' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'E2E Readiness' }))

    await waitFor(() => expect(readinessSpy).toHaveBeenCalledWith(11))
    expect(screen.getByText('End-to-End Test Readiness — Bus TEST-BUS-1')).toBeInTheDocument()
    expect(screen.getByText('FEDS Processing')).toBeInTheDocument()
    expect(screen.getByText('Viewing Only')).toBeInTheDocument()
    expect(screen.getByText('pending_seedjetson_agent_contract')).toBeInTheDocument()
    expect(screen.getByText(/No MQTT device\/telemetry messages observed/i)).toBeInTheDocument()
    expect(screen.getByText('0 Received')).toBeInTheDocument()
    expect(screen.getByText(/Pending Real-World Test Blockers \(2\)/i)).toBeInTheDocument()
  })
})
