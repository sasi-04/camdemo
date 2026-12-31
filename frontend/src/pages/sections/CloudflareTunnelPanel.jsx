import { useCallback, useEffect, useRef, useState } from 'react'
import { Activity, Cloud, KeyRound, Radio, RefreshCw, Search, ShieldCheck, Video } from 'lucide-react'
import { Badge, Button, ConnectionStatus, Input, Select } from '../../components/ui'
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

  const setErrorRef = useRef(setError)
  setErrorRef.current = setError

  const loadStatus = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getAdminCloudflareStatus()
      setStatus(res)
    } catch (err) {
      setErrorRef.current?.(err?.message || 'Unable to load Cloudflare Tunnel status.')
    } finally {
      setLoading(false)
    }
  }, [])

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
  const prerequisites = Array.isArray(status?.diagnostics_guidance?.prerequisites)
    ? status.diagnostics_guidance.prerequisites
    : []

  return (
    <div className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="cc-card-heading">
        <div>
          <h2>Cloudflare Tunnel &amp; Agent Connectivity</h2>
          <p>
            Independent live statuses for Tunnel, Jetson/Camera Agent, Auth, WebSocket, Discovery, and Cameras.
            Secrets stay strictly backend/device-side.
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
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
          <ConnectionStatus
            icon={Cloud}
            title="Cloudflare Tunnel"
            tone={tunnel?.managed_tunnel_ready ? 'success' : 'warning'}
            statusLabel={tunnel?.managed_tunnel_ready ? 'Configured' : 'Pending'}
            details={[
              tunnel?.managed_tunnel_ready
                ? `Domain: ${tunnel.stream_domain} · Origin: ${tunnel.origin_service || '-'}`
                : `${tunnel?.blockers?.length ?? status.blockers?.length ?? 0} prerequisite(s) missing`,
              'Quick Tunnels (trycloudflare.com): Blocked',
            ]}
          />
          <ConnectionStatus
            icon={ShieldCheck}
            title="Jetson / Camera Agent"
            tone={agent?.connected ? 'success' : 'error'}
            statusLabel={agent?.connected ? 'Connected' : 'Disconnected'}
            details={[
              `Agent ID: ${agent?.agent_id || 'None'}${agent?.agent_version ? ` (v${agent.agent_version})` : ''}`,
              `Last heartbeat: ${agent?.last_heartbeat_at ? formatTimestamp(agent.last_heartbeat_at) : 'Never'}`,
              agent?.last_error ? `Last error: ${agent.last_error}` : null,
            ]}
          />
          <ConnectionStatus
            icon={KeyRound}
            title="Agent Authentication"
            tone={auth?.token_configured ? 'success' : 'error'}
            statusLabel={auth?.token_configured ? 'Token Set' : 'Missing'}
            details={[
              'Method: Bearer/Query Token (constant-time, fail-closed)',
              'Values are never returned to the browser.',
            ]}
          />
          <ConnectionStatus
            icon={Radio}
            title="WebSocket Connectivity"
            tone={ws?.agent_ws_connected ? 'success' : 'neutral'}
            statusLabel={ws?.agent_ws_connected ? 'Agent WS Live' : 'Agent WS Idle'}
            details={[
              `Agent endpoint: ${ws?.agent_ws_path || '/api/v1/camera-agent/ws'}`,
              `Browser UI WS clients: ${ws?.frontend_ws_connections ?? 0} (separate from agent)`,
            ]}
          />
          <ConnectionStatus
            icon={Search}
            title="Camera Discovery"
            tone={(discovery?.discovered_count || 0) > 0 ? 'info' : 'neutral'}
            statusLabel={`${discovery?.discovered_count || 0} device(s)`}
            details={[
              `Last run: ${discovery?.last_discovery_at ? formatTimestamp(discovery.last_discovery_at) : 'Never'}`,
              discoveredNote || null,
            ]}
          />
          <ConnectionStatus
            icon={Video}
            title="Registered Cameras"
            tone={(camStats?.online || 0) > 0 ? 'success' : 'neutral'}
            statusLabel={`${camStats?.online ?? 0} / ${camStats?.total ?? cameras.length} Online`}
            details={[`Tunnel hostnames mapped: ${camStats?.cloudflare_mapped_count ?? 0}`]}
          />
        </div>
      )}

      {status && (tunnel?.blockers || status.blockers || []).length > 0 && (
        <div className="ui-banner ui-banner-warning" role="status">
          <span>
            <strong>Managed Tunnel Prerequisites Pending:</strong>{' '}
            {(tunnel?.blockers || status.blockers).join(' · ')}
          </span>
        </div>
      )}

      {prerequisites.length > 0 && (
        <details className="ui-disclosure">
          <summary>
            <span>Configuration Checklist (presence only — no secrets exposed)</span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {prerequisites.filter((p) => p.configured).length}/{prerequisites.length} configured
            </span>
          </summary>
          <div className="cc-list" style={{ marginTop: 8 }}>
            {prerequisites.map((p) => (
              <div className="cc-list-row" key={p.key}>
                <strong className="mono" style={{ fontSize: 12 }}>{p.key}</strong>
                <Badge tone={p.configured ? 'success' : 'warning'}>{p.configured ? 'Set' : 'Missing'}</Badge>
              </div>
            ))}
          </div>
        </details>
      )}

      {diagResult && (
        <div className="cc-list">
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

      <details className="ui-disclosure">
        <summary><span>Troubleshooting Guidance</span></summary>
        <p className="cc-helper-text" style={{ marginTop: 8 }}>
          1. Browser WebSocket connection only confirms the dashboard UI is connected — not the onsite Jetson agent.<br />
          2. <code>CAMERA_AGENT_TOKEN</code> is verified on the backend via constant-time <code>hmac.compare_digest</code> (fail-closed).<br />
          3. On onsite Linux SeedJetson hardware (primary), run <code>camera-streamer/jetson/start_jetson_agent.sh</code> (or <code>feds-jetson-agent.service</code>) pointing to <code>wss://zigfeds.zusan.in/api/v1/camera-agent/ws</code>.<br />
          4. Store tunnel tokens and <code>CAMERA_AGENT_TOKEN</code> only in backend/device secret stores — never in frontend or browser storage.
        </p>
        <details className="ui-disclosure" style={{ marginTop: 8 }}>
          <summary><span>Optional Windows Lab Host Only</span></summary>
          <p className="cc-helper-text" style={{ marginTop: 6 }}>
            For bench testing on a Windows laptop only (not onsite bus Jetsons), start <code>camera-streamer/start_agent.ps1</code> with matching <code>CAMERA_AGENT_TOKEN</code>.
          </p>
        </details>
      </details>
    </div>
  )
}
