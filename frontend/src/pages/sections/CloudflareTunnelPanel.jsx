import { useCallback, useEffect, useState } from 'react'
import { Activity, Cloud, KeyRound, Radio, RefreshCw, Search, ShieldCheck, Video } from 'lucide-react'
import { Badge, Button, Input, Select } from '../../components/ui'
import {
  getAdminCloudflareStatus,
  getDiscoveredAgentDevices,
  runCloudflareDiagnostics,
  updateCameraCloudflareHostname,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function CloudflareTunnelPanel({ cameras = [], onRefresh, setSuccess, setError }) {
  const { formatTimestamp } = usePreferences()
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(false)
  const [diagResult, setDiagResult] = useState(null)
  const [diagBusy, setDiagBusy] = useState(false)
  const [discoverBusy, setDiscoverBusy] = useState(false)
  const [discoveredNote, setDiscoveredNote] = useState('')
  const [selectedCamId, setSelectedCamId] = useState('')
  const [hostnameInput, setHostnameInput] = useState('')
  const [saveBusy, setSaveBusy] = useState(false)

  const loadStatus = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getAdminCloudflareStatus()
      setStatus(res)
    } catch (err) {
      setError?.(err?.message || 'Unable to load Cloudflare Tunnel status.')
    } finally {
      setLoading(false)
    }
  }, [setError])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  async function handleRunDiagnostics() {
    setDiagBusy(true)
    try {
      const res = await runCloudflareDiagnostics()
      setDiagResult(res)
      if (res?.overview) setStatus(res.overview)
    } catch (err) {
      setError?.(err?.message || 'Diagnostics check failed.')
    } finally {
      setDiagBusy(false)
    }
  }

  async function handleDiscover() {
    setDiscoverBusy(true)
    setDiscoveredNote('')
    try {
      const res = await getDiscoveredAgentDevices({ refresh: true })
      if (!res.agent_connected) {
        setDiscoveredNote('No authenticated camera/Jetson agent is currently connected.')
      } else if (res.discovery_error) {
        setDiscoveredNote(`Discovery error: ${res.discovery_error}`)
      } else {
        setDiscoveredNote(`Discovery completed: ${res.discovered_count || 0} device(s) reported.`)
      }
      await loadStatus()
    } catch (err) {
      setError?.(err?.message || 'Unable to trigger camera discovery.')
    } finally {
      setDiscoverBusy(false)
    }
  }

  async function handleSaveHostname(e) {
    e.preventDefault()
    if (!selectedCamId) return
    setSaveBusy(true)
    try {
      const res = await updateCameraCloudflareHostname(Number(selectedCamId), hostnameInput.trim() || null)
      setSuccess?.(res?.message || 'Tunnel hostname updated.')
      await loadStatus()
      onRefresh?.()
    } catch (err) {
      setError?.(err?.message || 'Unable to update tunnel hostname.')
    } finally {
      setSaveBusy(false)
    }
  }

  const tunnel = status?.tunnel
  const agent = status?.jetson_agent
  const auth = status?.agent_auth
  const ws = status?.websocket
  const discovery = status?.discovery
  const camStats = status?.cameras

  return (
    <div className="cc-card">
      <div className="cc-card-heading">
        <div>
          <h2>Cloudflare Tunnel &amp; Agent Connectivity</h2>
          <p>
            Separate live statuses for Cloudflare Tunnel, Jetson/Camera Agent, Authentication, WebSocket, Discovery, and Registered Cameras.
            Tunnel credentials and agent tokens remain backend/device-only.
          </p>
        </div>
        <div className="cc-row-actions">
          <Button variant="secondary" size="sm" type="button" disabled={loading} onClick={() => void loadStatus()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh Status</span>
          </Button>
          <Button variant="secondary" size="sm" type="button" disabled={diagBusy} onClick={() => void handleRunDiagnostics()}>
            <Activity size={13} aria-hidden="true" />
            <span>{diagBusy ? 'Checking...' : 'Run Diagnostics'}</span>
          </Button>
          <Button variant="secondary" size="sm" type="button" disabled={discoverBusy} onClick={() => void handleDiscover()}>
            <Search size={13} aria-hidden="true" />
            <span>{discoverBusy ? 'Discovering...' : 'Request Discovery'}</span>
          </Button>
        </div>
      </div>

      {status && (
        <div className="cc-grid" style={{ marginBottom: 14 }}>
          <div className="cc-choice">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong><Cloud size={14} aria-hidden="true" /> Cloudflare Tunnel</strong>
              <Badge tone={tunnel?.managed_tunnel_ready ? 'success' : 'warning'}>
                {tunnel?.managed_tunnel_ready ? 'Configured' : 'Pending'}
              </Badge>
            </div>
            <small>
              {tunnel?.managed_tunnel_ready
                ? `Domain: ${tunnel.stream_domain} · Origin: ${tunnel.origin_service || '-'}`
                : `${tunnel?.blockers?.length ?? status.blockers?.length ?? 0} prerequisite(s) missing`}
            </small>
            <small>Quick Tunnels (trycloudflare.com): Blocked</small>
          </div>

          <div className="cc-choice">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong><ShieldCheck size={14} aria-hidden="true" /> Jetson / Camera Agent</strong>
              <Badge tone={agent?.connected ? 'success' : 'error'}>
                {agent?.connected ? 'Connected' : 'Disconnected'}
              </Badge>
            </div>
            <small>Agent ID: {agent?.agent_id || 'None'}{agent?.agent_version ? ` (v${agent.agent_version})` : ''}</small>
            <small>Last heartbeat: {agent?.last_heartbeat_at ? formatTimestamp(agent.last_heartbeat_at) : 'Never'}</small>
            {agent?.last_error && <small>Last error: {agent.last_error}</small>}
          </div>

          <div className="cc-choice">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong><KeyRound size={14} aria-hidden="true" /> Agent Authentication</strong>
              <Badge tone={auth?.token_configured ? 'success' : 'error'}>
                {auth?.token_configured ? 'Token Set' : 'Missing'}
              </Badge>
            </div>
            <small>Method: HMAC-SHA256 (Fail-Closed)</small>
            <small>Secrets are never returned to the browser.</small>
          </div>

          <div className="cc-choice">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong><Radio size={14} aria-hidden="true" /> WebSocket Connectivity</strong>
              <Badge tone={ws?.agent_ws_connected ? 'success' : 'neutral'}>
                {ws?.agent_ws_connected ? 'Agent WS Live' : 'Agent WS Idle'}
              </Badge>
            </div>
            <small>Agent endpoint: {ws?.agent_ws_path || '/api/v1/camera-agent/ws'}</small>
            <small>Browser UI WS clients: {ws?.frontend_ws_connections ?? 0} (separate from agent)</small>
          </div>

          <div className="cc-choice">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong><Search size={14} aria-hidden="true" /> Camera Discovery</strong>
              <Badge tone={(discovery?.discovered_count || 0) > 0 ? 'info' : 'neutral'}>
                {discovery?.discovered_count || 0} device(s)
              </Badge>
            </div>
            <small>Last run: {discovery?.last_discovery_at ? formatTimestamp(discovery.last_discovery_at) : 'Never'}</small>
            {discoveredNote && <small>{discoveredNote}</small>}
          </div>

          <div className="cc-choice">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong><Video size={14} aria-hidden="true" /> Registered Cameras</strong>
              <Badge tone={(camStats?.online || 0) > 0 ? 'success' : 'neutral'}>
                {camStats?.online ?? 0} / {camStats?.total ?? cameras.length} Online
              </Badge>
            </div>
            <small>Tunnel hostnames mapped: {camStats?.cloudflare_mapped_count ?? 0}</small>
          </div>
        </div>
      )}

      {status && (tunnel?.blockers || status.blockers || []).length > 0 && (
        <div className="ui-banner ui-banner-warning" role="status" style={{ marginBottom: 14 }}>
          <span>
            <strong>Managed Tunnel Prerequisites Pending:</strong>{' '}
            {(tunnel?.blockers || status.blockers).join(' · ')}
          </span>
        </div>
      )}

      {diagResult && (
        <div className="cc-list" style={{ marginBottom: 14 }}>
          {diagResult.checks.map((chk) => (
            <div className="cc-list-row" key={chk.id}>
              <div>
                <strong>{chk.label}</strong>
                <small>{chk.detail}</small>
              </div>
              <Badge tone={chk.ok ? 'success' : 'warning'}>{chk.ok ? 'PASS' : 'PENDING'}</Badge>
            </div>
          ))}
        </div>
      )}

      <form className="cc-inline-fields" onSubmit={handleSaveHostname}>
        <Select
          label="Camera (for Tunnel Hostname)"
          value={selectedCamId}
          onChange={(e) => {
            const nextId = e.target.value
            setSelectedCamId(nextId)
            const fromStatus = (camStats?.items || []).find((c) => String(c.id) === String(nextId))
            const fromProp = cameras.find((c) => String(c.id) === String(nextId))
            setHostnameInput(fromStatus?.cf_hostname || fromProp?.cf_hostname || '')
          }}
        >
          <option value="">Choose a camera</option>
          {cameras.map((c) => (
            <option key={c.id} value={c.id}>
              {c.camera_name} (ID {c.id}){c.cf_hostname ? ` — ${c.cf_hostname}` : ''}
            </option>
          ))}
        </Select>
        <Input
          label="Managed Tunnel Hostname (no token, no https://)"
          placeholder="cam-1.stream.example.com"
          maxLength={255}
          value={hostnameInput}
          onChange={(e) => setHostnameInput(e.target.value)}
          disabled={!selectedCamId}
        />
        <div className="cc-row-actions" style={{ alignSelf: 'flex-end' }}>
          <Button variant="primary" size="sm" type="submit" disabled={!selectedCamId || saveBusy}>
            {saveBusy ? 'Saving...' : 'Save Hostname'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            type="button"
            disabled={!selectedCamId || saveBusy || !hostnameInput}
            onClick={() => setHostnameInput('')}
          >
            Clear
          </Button>
        </div>
      </form>

      <p className="cc-helper-text" style={{ marginTop: 10 }}>
        Store Cloudflare Tunnel tokens and <code>CAMERA_AGENT_TOKEN</code> only in backend/Jetson secret stores (never in frontend or browser storage).
        Existing agent WebSocket path: <code>/api/v1/camera-agent/ws</code>. Linux SeedJetson camera agent protocol remains pending technical lead confirmation.
      </p>
    </div>
  )
}
