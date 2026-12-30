import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PreferencesProvider } from '../context/PreferencesContext'
import { CloudflareTunnelPanel } from '../pages/sections/CloudflareTunnelPanel'
import * as apiService from '../services/apiService'

function wrap(node) {
  return <PreferencesProvider>{node}</PreferencesProvider>
}

describe('CloudflareTunnelPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('renders 6 distinct status cards, runs diagnostics, requests discovery, and saves hostname', async () => {
    const status = {
      managed_tunnel_ready: false,
      blockers: ['CLOUDFLARE_TUNNEL_ID is not configured'],
      tunnel: { managed_tunnel_ready: false, blockers: ['CLOUDFLARE_TUNNEL_ID is not configured'], stream_domain: null, quick_tunnels_blocked: true },
      jetson_agent: { connected: false, agent_id: null, agent_version: null, last_heartbeat_at: null, last_error: 'Agent offline' },
      agent_auth: { token_configured: true, method: 'bearer_or_query_hmac_sha256', fail_closed: true },
      websocket: { agent_ws_path: '/api/v1/camera-agent/ws', agent_ws_connected: false, frontend_ws_connections: 3 },
      discovery: { last_discovery_at: null, discovered_count: 0 },
      cameras: { total: 1, online: 0, cloudflare_mapped_count: 0, items: [{ id: 1, camera_name: 'Cam 1', cf_hostname: null }] },
    }
    vi.spyOn(apiService, 'getAdminCloudflareStatus').mockResolvedValue(status)
    const runDiag = vi.spyOn(apiService, 'runCloudflareDiagnostics').mockResolvedValue({
      checked_at: '2026-12-30T06:15:00Z',
      overall_ready: false,
      checks: [{ id: 'agent_ws_connected', label: 'Camera / Jetson Agent WebSocket Connected', ok: false, detail: 'Agent offline' }],
      overview: status,
    })
    const discover = vi.spyOn(apiService, 'getDiscoveredAgentDevices').mockResolvedValue({ agent_connected: false, discovered_count: 0 })
    const saveHost = vi.spyOn(apiService, 'updateCameraCloudflareHostname').mockResolvedValue({ message: 'Tunnel hostname updated.' })

    render(wrap(<CloudflareTunnelPanel cameras={[{ id: 1, camera_name: 'Cam 1', cf_hostname: null }]} setSuccess={vi.fn()} setError={vi.fn()} />))

    await waitFor(() => expect(screen.getByText('Cloudflare Tunnel')).toBeInTheDocument())
    expect(screen.getByText('Jetson / Camera Agent')).toBeInTheDocument()
    expect(screen.getByText('Agent Authentication')).toBeInTheDocument()
    expect(screen.getByText('WebSocket Connectivity')).toBeInTheDocument()
    expect(screen.getByText('Camera Discovery')).toBeInTheDocument()
    expect(screen.getByText('Registered Cameras')).toBeInTheDocument()
    expect(screen.getByText(/Browser UI WS clients: 3/i)).toBeInTheDocument()
    expect(screen.getByText(/Agent WS Idle/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Run Diagnostics' }))
    await waitFor(() => expect(runDiag).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Camera / Jetson Agent WebSocket Connected')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Request Discovery' }))
    await waitFor(() => expect(discover).toHaveBeenCalledWith({ refresh: true }))
    expect(screen.getByText(/No authenticated camera\/Jetson agent is currently connected/i)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Camera (for Tunnel Hostname)'), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('Managed Tunnel Hostname (no token, no https://)'), { target: { value: 'cam-1.stream.example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Hostname' }))
    await waitFor(() => expect(saveHost).toHaveBeenCalledWith(1, 'cam-1.stream.example.com'))
  })
})
