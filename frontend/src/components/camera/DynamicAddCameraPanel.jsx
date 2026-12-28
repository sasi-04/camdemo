import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  Globe,
  Loader2,
  Radar,
  RefreshCw,
  Usb,
  Wifi,
  WifiOff,
} from 'lucide-react'
import {
  createCamera,
  discoverOnvifCameras,
  getDiscoveredAgentDevices,
  registerDiscoveredCamera,
  testRtspCamera,
} from '../../services/apiService'
import { Badge, Button } from '../ui'

const AGENT_STATE_META = {
  connected: { label: 'Agent Connected', tone: 'success' },
  discovery_completed: { label: 'Discovery Completed', tone: 'success' },
  no_devices_found: { label: 'No Physical Devices Found', tone: 'warning' },
  discovery_running: { label: 'Device Discovery Running', tone: 'warning' },
  connecting: { label: 'Connecting', tone: 'warning' },
  disconnected: { label: 'Agent Disconnected', tone: 'neutral' },
  auth_failed: { label: 'Authentication Failed', tone: 'error' },
  error: { label: 'Camera Connection Error', tone: 'error' },
}

function formatShortTime(ts) {
  if (!ts) return 'Never'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleTimeString()
}

/**
 * Super Admin Dynamic Add Camera Panel with explicit Agent Connection UX:
 *   1. Integrated / USB Discovery (via authenticated Windows camera agent)
 *   2. ONVIF Discovery (reachable LAN cameras)
 *   3. Manual IP / RTSP Registration (with collapsed advanced settings & encryption at rest)
 */
export function DynamicAddCameraPanel({ registeredCameras = [], onCameraCreated }) {
  const [tab, setTab] = useState('agent') // agent | onvif | rtsp
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState({ type: '', text: '' })

  const [agentState, setAgentState] = useState('disconnected')
  const [agentMeta, setAgentMeta] = useState({
    agent_id: null,
    agent_version: null,
    last_heartbeat_at: null,
    last_discovery_at: null,
    discovered_count: 0,
    discovery_error: null,
  })
  const [agentDevices, setAgentDevices] = useState([])
  const [agentNames, setAgentNames] = useState({})

  const [onvifDevices, setOnvifDevices] = useState([])
  const [rtspForm, setRtspForm] = useState({
    camera_name: '',
    source_type: 'ip_rtsp',
    ip_address: '',
    network_port: '554',
    rtsp_path: '/stream1',
    onvif_port: '80',
    username: '',
    password: '',
  })
  const [rtspTestResult, setRtspTestResult] = useState(null)

  const setOk = (text) => setNotice({ type: 'success', text })
  const setErr = (text) => setNotice({ type: 'error', text })

  const scanAgentDevices = useCallback(async ({ refresh = false, silent = false } = {}) => {
    if (!silent) {
      setBusy(true)
      setAgentState(refresh ? 'discovery_running' : 'connecting')
      setNotice({ type: '', text: '' })
    }
    try {
      const res = await getDiscoveredAgentDevices({ refresh })
      const connected = Boolean(res.agent_connected)
      const list = Array.isArray(res.devices) ? res.devices : []
      const nextState = connected
        ? (res.agent_state || (list.length > 0 ? 'discovery_completed' : 'no_devices_found'))
        : (res.discovery_error && String(res.discovery_error).toLowerCase().includes('auth') ? 'auth_failed' : 'disconnected')

      setAgentState(nextState)
      setAgentMeta({
        agent_id: res.agent_id || null,
        agent_version: res.agent_version || null,
        last_heartbeat_at: res.last_heartbeat_at || null,
        last_discovery_at: res.last_discovery_at || null,
        discovered_count: list.length,
        discovery_error: res.discovery_error || null,
      })
      setAgentDevices(list)
      const defaults = {}
      for (const dev of list) {
        defaults[dev.device_identifier] = dev.friendly_name || dev.device_identifier
      }
      setAgentNames((prev) => ({ ...defaults, ...prev }))

      if (!silent) {
        if (!connected) {
          setErr(
            res.discovery_error
              ? `Agent Disconnected: ${res.discovery_error}`
              : 'Agent Disconnected — start camera-streamer/start_agent.ps1 on the laptop with matching CAMERA_AGENT_TOKEN to discover integrated and USB cameras.',
          )
        } else if (list.length === 0) {
          setOk('Agent Connected, but no physical integrated or USB cameras were reported (virtual cameras are excluded).')
        } else {
          setOk(`Discovery Completed: found ${list.length} physical camera(s).`)
        }
      }
    } catch (err) {
      if (err?.status === 404) {
        setAgentState('error')
        if (!silent) {
          setErr('Camera discovery endpoint is unavailable on this backend (HTTP 404). Deploy the updated backend before running device discovery.')
        }
      } else if (err?.status === 401 || err?.status === 403) {
        setAgentState('auth_failed')
        if (!silent) setErr('Authentication Failed: Super Admin session is required for device discovery.')
      } else {
        setAgentState('error')
        if (!silent) setErr(err?.message || 'Camera Connection Error while contacting discovery service.')
      }
    } finally {
      if (!silent) setBusy(false)
    }
  }, [])

  // Check agent status once silently on mount so accurate state shows immediately (never fake errors)
  useEffect(() => {
    void scanAgentDevices({ refresh: false, silent: true })
  }, [scanAgentDevices])

  const [registeringIds, setRegisteringIds] = useState({})

  async function handleRegisterDiscovered(dev) {
    const devId = dev.device_identifier
    if (registeringIds[devId]) return
    const name = String(agentNames[devId] || dev.friendly_name || '').trim()
    if (name.length < 2) {
      setErr('Enter a camera name (at least 2 characters) before registering.')
      return
    }
    setRegisteringIds((p) => ({ ...p, [devId]: true }))
    setBusy(true)
    setNotice({ type: '', text: '' })
    try {
      const res = await registerDiscoveredCamera({
        camera_name: name,
        device_identifier: devId,
        source_type: dev.source_type === 'integrated' ? 'integrated' : 'usb',
        device_type: dev.device_type || (dev.source_type === 'integrated' ? 'integrated_usb' : 'external_usb'),
      })
      if (res.already_registered) {
        setOk(`Already registered as "${res.camera?.camera_name}" (Camera ID ${res.camera?.id}) — re-bound to live agent.`)
      } else {
        setOk(`Registered "${name}" (Camera ID ${res.camera?.id}) pending verification. Use Verify Preview to confirm real video.`)
      }
      if (typeof onCameraCreated === 'function' && res.camera) {
        await onCameraCreated(res.camera)
      }
      await scanAgentDevices({ refresh: false, silent: true })
    } catch (err) {
      setErr(err?.message || 'Failed to register discovered camera.')
    } finally {
      setRegisteringIds((p) => ({ ...p, [devId]: false }))
      setBusy(false)
    }
  }

  async function scanOnvif() {
    setBusy(true)
    setNotice({ type: '', text: '' })
    try {
      const res = await discoverOnvifCameras()
      setOnvifDevices(Array.isArray(res.devices) ? res.devices : [])
      if ((res.devices || []).length === 0) {
        setOk('ONVIF scan completed: 0 devices responded on reachable LAN segments. You can still configure an IP camera manually via RTSP.')
      } else {
        setOk(`Found ${res.devices.length} ONVIF device(s). Select one to configure credentials and stream path.`)
      }
    } catch (err) {
      if (err?.status === 404) {
        setErr('ONVIF discovery endpoint is unavailable on this backend (HTTP 404). Deploy the updated backend first.')
      } else {
        setErr(err?.message || 'ONVIF discovery failed.')
      }
    } finally {
      setBusy(false)
    }
  }

  function applyOnvifDevice(dev) {
    setRtspForm((prev) => ({
      ...prev,
      camera_name: dev.friendly_name || `ONVIF ${dev.ip_address}`,
      source_type: 'ip_onvif',
      ip_address: dev.ip_address || '',
      onvif_port: String(dev.onvif_port || 80),
      network_port: '554',
    }))
    setTab('rtsp')
    setOk(`Selected ONVIF device ${dev.ip_address}. Enter credentials if required, test connectivity, and register.`)
  }

  async function handleTestRtsp() {
    setBusy(true)
    setRtspTestResult(null)
    setNotice({ type: '', text: '' })
    try {
      const res = await testRtspCamera({
        ip_address: rtspForm.ip_address.trim(),
        network_port: Number(rtspForm.network_port || 554),
        rtsp_path: rtspForm.rtsp_path.trim() || '/stream1',
        username: rtspForm.username || undefined,
        password: rtspForm.password || undefined,
      })
      setRtspTestResult(res)
      if (res.ok) setOk(res.message || `RTSP check succeeded (${res.tested_via}).`)
      else setErr(res.error || 'RTSP connectivity check failed.')
    } catch (err) {
      setErr(err?.message || 'Unable to test RTSP connectivity.')
    } finally {
      setBusy(false)
    }
  }

  async function handleRegisterIpCamera(e) {
    e.preventDefault()
    setBusy(true)
    setNotice({ type: '', text: '' })
    try {
      const res = await createCamera({
        camera_name: rtspForm.camera_name.trim(),
        source_type: rtspForm.source_type,
        connection_method: rtspForm.source_type === 'ip_onvif' ? 'onvif' : 'rtsp',
        transport_mode: 'relay',
        ip_address: rtspForm.ip_address.trim(),
        network_port: Number(rtspForm.network_port || 554),
        rtsp_path: rtspForm.rtsp_path.trim() || '/stream1',
        onvif_port: rtspForm.source_type === 'ip_onvif' ? Number(rtspForm.onvif_port || 80) : undefined,
        username: rtspForm.username || undefined,
        password: rtspForm.password || undefined,
        is_active: true,
        is_online: false,
        initial_lifecycle_status: 'DRAFT',
      })
      setOk(`Registered IP camera "${rtspForm.camera_name.trim()}" in DRAFT (credentials encrypted at rest; hidden from normal users until verified).`)
      setRtspForm({
        camera_name: '',
        source_type: 'ip_rtsp',
        ip_address: '',
        network_port: '554',
        rtsp_path: '/stream1',
        onvif_port: '80',
        username: '',
        password: '',
      })
      setRtspTestResult(null)
      if (typeof onCameraCreated === 'function') await onCameraCreated(res.camera)
    } catch (err) {
      setErr(err?.message || 'Unable to register IP camera.')
    } finally {
      setBusy(false)
    }
  }

  const stateMeta = AGENT_STATE_META[agentState] || AGENT_STATE_META.disconnected
  const isAgentOnline = agentState === 'connected' || agentState === 'discovery_completed' || agentState === 'no_devices_found'

  return (
    <div className="cc-card" data-testid="dynamic-add-camera-panel">
      {/* Agent Status Strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          padding: '10px 14px',
          marginBottom: 16,
          borderRadius: 8,
          border: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface-elevated, var(--surface-muted, rgba(255,255,255,0.03)))',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {isAgentOnline ? (
            <Wifi size={16} style={{ color: 'var(--status-success)' }} aria-hidden="true" />
          ) : (
            <WifiOff size={16} style={{ color: agentState === 'error' || agentState === 'auth_failed' ? 'var(--status-error)' : 'var(--text-muted)' }} aria-hidden="true" />
          )}
          <Badge tone={stateMeta.tone}>{stateMeta.label}</Badge>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Version: <strong className="mono">{agentMeta.agent_version || '-'}</strong>
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Last heartbeat: <strong className="mono">{formatShortTime(agentMeta.last_heartbeat_at)}</strong>
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Discovered: <strong className="mono">{agentMeta.discovered_count}</strong>
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => scanAgentDevices({ refresh: true })}>
            {busy ? <Loader2 size={13} aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
            <span>Refresh Discovery</span>
          </Button>
          {!isAgentOnline && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => scanAgentDevices({ refresh: false })}>
              <span>Retry Connection</span>
            </Button>
          )}
        </div>
      </div>

      {/* Add Camera Mode Selector */}
      <div className="cc-card-heading" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2>Add Camera</h2>
          <p>Register Integrated, USB, or IP (ONVIF/RTSP) cameras. New cameras stay hidden from normal users until verified and activated.</p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button variant={tab === 'agent' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('agent')}>
            <Usb size={13} aria-hidden="true" />
            <span>Integrated / USB</span>
          </Button>
          <Button variant={tab === 'onvif' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('onvif')}>
            <Radar size={13} aria-hidden="true" />
            <span>ONVIF Discovery</span>
          </Button>
          <Button variant={tab === 'rtsp' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('rtsp')}>
            <Globe size={13} aria-hidden="true" />
            <span>Manual IP / RTSP</span>
          </Button>
        </div>
      </div>

      {notice.text && (
        <div className={notice.type === 'error' ? 'ui-error-item' : 'cc-banner success'} role={notice.type === 'error' ? 'alert' : 'status'} style={{ marginBottom: 12 }}>
          <span>{notice.text}</span>
        </div>
      )}

      {tab === 'agent' && (
        <div>
          {agentDevices.length > 0 ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12 }}>
              {agentDevices.map((dev) => {
                const normDevId = String(dev.device_identifier || '').trim().toLowerCase()
                // Derive live registration status strictly from current registeredCameras inventory
                // so deleted cameras immediately expose Register again without stale cache.
                const matchedCam = registeredCameras.find(
                  (c) => String(c.device_identifier || '').trim().toLowerCase() === normDevId,
                )
                const registeredId = matchedCam ? matchedCam.id : null
                const already = Boolean(registeredId)
                const isIntegrated = dev.source_type === 'integrated'
                return (
                  <div
                    key={dev.device_identifier}
                    style={{
                      padding: 14,
                      borderRadius: 8,
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 14 }}>{dev.friendly_name}</strong>
                      <Badge tone={isIntegrated ? 'neutral' : 'success'}>
                        {isIntegrated ? 'Integrated' : 'USB'}
                      </Badge>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {dev.vid && dev.pid ? <span className="mono">USB {dev.vid}:{dev.pid} · </span> : null}
                      <span>{dev.capabilities?.discrete_modes?.length ? `${dev.capabilities.discrete_modes.length} modes` : 'Ready'}</span>
                    </div>
                    <small className="mono" style={{ color: 'var(--text-muted)', wordBreak: 'break-all', fontSize: 11 }}>
                      {dev.device_identifier}
                    </small>
                    {already ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--status-success)', fontSize: 12, marginTop: 4 }}>
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>Registered (Camera ID {registeredId})</span>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                        <input
                          className="cc-input"
                          style={{ flex: 1, minWidth: 0 }}
                          value={agentNames[dev.device_identifier] || ''}
                          onChange={(e) => setAgentNames((p) => ({ ...p, [dev.device_identifier]: e.target.value }))}
                          placeholder="Display camera name"
                        />
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy || Boolean(registeringIds[dev.device_identifier])}
                          onClick={() => handleRegisterDiscovered(dev)}
                        >
                          {registeringIds[dev.device_identifier] ? 'Registering...' : 'Register'}
                        </Button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', padding: '12px 0' }}>
              {isAgentOnline
                ? 'No physical integrated or USB cameras detected right now. Plug in a USB webcam and click Refresh Discovery.'
                : 'No live device list available while the camera agent is disconnected. Click Refresh Discovery after starting the agent.'}
            </div>
          )}
        </div>
      )}

      {tab === 'onvif' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Scans reachable LAN interfaces via the connected agent and backend.
            </span>
            <Button variant="secondary" size="sm" disabled={busy} onClick={scanOnvif}>
              {busy ? <Loader2 size={13} aria-hidden="true" /> : <Radar size={13} aria-hidden="true" />}
              <span>Scan ONVIF Network</span>
            </Button>
          </div>
          {onvifDevices.length > 0 ? (
            <div className="cc-list">
              {onvifDevices.map((dev) => (
                <div className="cc-list-row" key={dev.device_identifier}>
                  <div>
                    <strong>{dev.friendly_name}</strong>
                    <small className="mono">
                      {dev.ip_address}:{dev.onvif_port} {dev.model ? `· ${dev.model}` : ''} · via {dev.discovered_via}
                    </small>
                  </div>
                  <Button variant="primary" size="sm" onClick={() => applyOnvifDevice(dev)}>
                    Select &amp; Configure
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
              No ONVIF cameras listed yet. Run a scan or add an IP camera directly under Manual IP / RTSP.
            </p>
          )}
        </div>
      )}

      {tab === 'rtsp' && (
        <form className="cc-form" onSubmit={handleRegisterIpCamera}>
          <div className="cc-inline-fields">
            <label className="cc-label">
              Camera Name
              <input
                className="cc-input"
                required
                minLength={2}
                maxLength={80}
                value={rtspForm.camera_name}
                onChange={(e) => setRtspForm((p) => ({ ...p, camera_name: e.target.value }))}
                placeholder="e.g. Gate North IP Cam"
              />
            </label>
            <label className="cc-label">
              Source Type
              <select
                className="cc-input cc-select"
                value={rtspForm.source_type}
                onChange={(e) => setRtspForm((p) => ({ ...p, source_type: e.target.value }))}
              >
                <option value="ip_rtsp">IP Camera (RTSP)</option>
                <option value="ip_onvif">IP Camera (ONVIF)</option>
              </select>
            </label>
            <label className="cc-label">
              IP Address / Host
              <input
                className="cc-input"
                required
                value={rtspForm.ip_address}
                onChange={(e) => setRtspForm((p) => ({ ...p, ip_address: e.target.value }))}
                placeholder="192.168.1.100"
              />
            </label>
          </div>
          <div className="cc-inline-fields">
            <label className="cc-label">
              Username (encrypted at rest)
              <input
                className="cc-input"
                autoComplete="off"
                value={rtspForm.username}
                onChange={(e) => setRtspForm((p) => ({ ...p, username: e.target.value }))}
                placeholder="Optional"
              />
            </label>
            <label className="cc-label">
              Password (encrypted at rest)
              <input
                className="cc-input"
                type="password"
                autoComplete="new-password"
                value={rtspForm.password}
                onChange={(e) => setRtspForm((p) => ({ ...p, password: e.target.value }))}
                placeholder="Optional"
              />
            </label>
          </div>
          <details className="ui-disclosure">
            <summary>
              <span>Advanced Network Settings</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Port {rtspForm.network_port || '554'} · {rtspForm.rtsp_path || '/stream1'}
              </span>
            </summary>
            <div className="ui-disclosure-body cc-inline-fields" style={{ paddingTop: 10 }}>
              <label className="cc-label">
                RTSP Port
                <input
                  className="cc-input"
                  type="number"
                  min={1}
                  max={65535}
                  value={rtspForm.network_port}
                  onChange={(e) => setRtspForm((p) => ({ ...p, network_port: e.target.value }))}
                />
              </label>
              <label className="cc-label">
                Stream Path
                <input
                  className="cc-input"
                  value={rtspForm.rtsp_path}
                  onChange={(e) => setRtspForm((p) => ({ ...p, rtsp_path: e.target.value }))}
                  placeholder="/stream1"
                />
              </label>
              {rtspForm.source_type === 'ip_onvif' && (
                <label className="cc-label">
                  ONVIF Port
                  <input
                    className="cc-input"
                    type="number"
                    min={1}
                    max={65535}
                    value={rtspForm.onvif_port}
                    onChange={(e) => setRtspForm((p) => ({ ...p, onvif_port: e.target.value }))}
                  />
                </label>
              )}
            </div>
          </details>
          {rtspTestResult && (
            <div style={{ fontSize: 12, color: rtspTestResult.ok ? 'var(--status-success)' : 'var(--status-error)' }}>
              {rtspTestResult.ok ? 'Connected' : 'Failed'} ({rtspTestResult.tested_via}): {rtspTestResult.resolution ? `${rtspTestResult.resolution} · ` : ''}{rtspTestResult.message || rtspTestResult.error}
            </div>
          )}
          <div className="cc-form-actions">
            <Button variant="secondary" type="button" disabled={busy || !rtspForm.ip_address.trim()} onClick={handleTestRtsp}>
              Test Connection
            </Button>
            <Button variant="primary" type="submit" disabled={busy}>
              {busy ? 'Registering...' : '+ Register IP Camera'}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
