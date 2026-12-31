import { useCallback, useEffect, useRef, useState } from 'react'
import { wsService } from '../../services/wsService'
import { Activity, RefreshCw, ScanEye } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  SectionHeading,
  Select,
} from '../../components/ui'
import {
  clearAdminFedsCameraForBus,
  clearFedsCameraForBus,
  getAdminBusE2eReadiness,
  getAdminFedsSelectionHistory,
  getAdminFedsSelections,
  getAdminFleetBusDetail,
  getBusE2eReadiness,
  getFedsSelectionHistory,
  getFedsSelections,
  getFleetBusDetail,
  selectAdminFedsCameraForBus,
  selectFedsCameraForBus,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

function StatusPill({ label, ok, offLabel = 'Not Ready', onLabel = 'Ready' }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '8px 10px',
        borderRadius: 6,
        border: '1px solid var(--border-subtle)',
        fontSize: 12,
        gap: 8,
      }}
    >
      <span>{label}</span>
      <Badge tone={ok ? 'success' : 'warning'}>{ok ? onLabel : offLabel}</Badge>
    </div>
  )
}

export function FedsCameraSelectionSection({ mode = 'super_admin', setMessage, setError }) {
  const isAdminMode = mode === 'admin'
  const { formatTimestamp } = usePreferences()
  const [buses, setBuses] = useState([])
  const [history, setHistory] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [swapTarget, setSwapTarget] = useState(null) // { bus, cameras }
  const [selectedCamId, setSelectedCamId] = useState('')
  const [reason, setReason] = useState('')

  const [readinessBusPk, setReadinessBusPk] = useState(null)
  const [readinessData, setReadinessData] = useState(null)
  const [readinessLoading, setReadinessLoading] = useState(false)
  const [readinessError, setReadinessError] = useState('')

  const loadSeqRef = useRef(0)
  const readinessSeqRef = useRef(0)

  const load = useCallback(async ({ silent = false } = {}) => {
    const seq = ++loadSeqRef.current
    if (!silent) setLoading(true)
    try {
      const [selRes, histRes] = await Promise.all(
        isAdminMode
          ? [getAdminFedsSelections(), getAdminFedsSelectionHistory({ limit: 50 })]
          : [getFedsSelections(), getFedsSelectionHistory({ limit: 50 })],
      )
      if (seq !== loadSeqRef.current) return
      setBuses(selRes.buses || [])
      setHistory(histRes.history || [])
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      if (!silent) setLoadError(err?.message || 'Unable to load FEDS camera selections.')
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false)
    }
  }, [isAdminMode])

  useEffect(() => {
    void load({ silent: false })
    let timer = null
    const schedule = () => {
      if (timer) return
      timer = window.setTimeout(() => {
        timer = null
        void load({ silent: true })
      }, 250)
    }
    const unsub = wsService.subscribe((envelope) => {
      const ev = envelope?.event || ''
      if (
        ev === 'ws.reconnected' ||
        ev === 'feds.selection.updated' ||
        ev === 'bus.updated' ||
        ev === 'camera.bus_assigned' ||
        ev === 'camera.updated' ||
        ev === 'camera.status' ||
        ev === 'camera.deleted' ||
        ev === 'jetson.updated' ||
        ev === 'validator.updated'
      ) {
        schedule()
      }
    })
    return () => {
      if (timer) window.clearTimeout(timer)
      unsub()
    }
  }, [load])

  const loadReadiness = useCallback(async (busPk) => {
    if (!busPk) return
    const seq = ++readinessSeqRef.current
    setReadinessBusPk(busPk)
    setReadinessLoading(true)
    setReadinessError('')
    try {
      const snap = isAdminMode
        ? await getAdminBusE2eReadiness(busPk)
        : await getBusE2eReadiness(busPk)
      if (seq !== readinessSeqRef.current) return
      setReadinessData(snap)
    } catch (err) {
      if (seq !== readinessSeqRef.current) return
      setReadinessData(null)
      setReadinessError(err?.message || 'Unable to load bus end-to-end readiness snapshot.')
    } finally {
      if (seq === readinessSeqRef.current) setReadinessLoading(false)
    }
  }, [isAdminMode])

  async function openSwapDialog(bus) {
    setError?.('')
    try {
      const detail = isAdminMode
        ? await getAdminFleetBusDetail(bus.id)
        : await getFleetBusDetail(bus.id)
      setSwapTarget({ bus, cameras: detail.cameras || [] })
      setSelectedCamId(bus.selected_feds_camera?.camera_id ? String(bus.selected_feds_camera.camera_id) : '')
      setReason('')
    } catch (err) {
      setError?.(err?.message || 'Unable to load cameras for this bus.')
    }
  }

  async function handleConfirmSwap(e) {
    e.preventDefault()
    if (!swapTarget || !selectedCamId) return
    setBusy(true)
    setError?.('')
    try {
      const res = isAdminMode
        ? await selectAdminFedsCameraForBus(swapTarget.bus.id, selectedCamId, reason.trim())
        : await selectFedsCameraForBus(swapTarget.bus.id, selectedCamId, reason.trim())
      setMessage?.(res.message || 'FEDS camera selection updated.')
      const updatedBusId = swapTarget.bus.id
      setSwapTarget(null)
      await load()
      if (readinessBusPk === updatedBusId) {
        await loadReadiness(updatedBusId)
      }
    } catch (err) {
      setError?.(err?.message || 'Unable to update FEDS camera selection.')
    } finally {
      setBusy(false)
    }
  }

  async function handleClear(bus) {
    setBusy(true)
    setError?.('')
    try {
      const res = isAdminMode
        ? await clearAdminFedsCameraForBus(bus.id, 'Cleared by Admin')
        : await clearFedsCameraForBus(bus.id, 'Cleared by Super Admin')
      setMessage?.(res.message || 'FEDS camera selection cleared.')
      await load()
      if (readinessBusPk === bus.id) {
        await loadReadiness(bus.id)
      }
    } catch (err) {
      setError?.(err?.message || 'Unable to clear FEDS selection.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="FEDS Camera Selection"
        subtitle="Select exactly one eligible camera (VERIFIED, ACTIVE, or ASSIGNED) per bus for FEDS processing. Switches are atomic and preserve immutable history."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      {loadError && <ErrorState title="Failed to load FEDS selections" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading FEDS camera selections..." />
      ) : (
        <DataTable
          columns={[
            { key: 'bus_id', header: 'Bus ID', mono: true },
            { key: 'current_route_id', header: 'Route', mono: true, render: (b) => b.current_route_id || 'Unassigned' },
            { key: 'status', header: 'Bus Status', render: (b) => <Badge tone={b.status === 'active' || b.status === 'ready' ? 'success' : 'warning'}>{b.status}</Badge> },
            { key: 'camera_count', header: 'Cameras', numeric: true, render: (b) => `${b.active_camera_count}/${b.camera_count}` },
            {
              key: 'selected_feds_camera',
              header: 'Selected FEDS Camera',
              render: (b) =>
                b.selected_feds_camera ? (
                  <span>
                    <strong>{b.selected_feds_camera.camera_name}</strong>{' '}
                    <Badge tone={b.selected_feds_camera.is_online ? 'success' : 'warning'}>
                      {b.selected_feds_camera.lifecycle_status}
                    </Badge>
                  </span>
                ) : (
                  <Badge tone="neutral">None Selected</Badge>
                ),
            },
            {
              key: 'actions',
              header: 'Actions',
              render: (b) => (
                <div className="cc-row-actions">
                  <Button variant="primary" size="sm" onClick={() => void openSwapDialog(b)}>
                    <ScanEye size={12} aria-hidden="true" /> {b.selected_feds_camera ? 'Switch Camera' : 'Select Camera'}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void loadReadiness(b.id)}>
                    <Activity size={12} aria-hidden="true" /> E2E Readiness
                  </Button>
                  {b.selected_feds_camera && (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleClear(b)}>
                      Clear
                    </Button>
                  )}
                </div>
              ),
            },
          ]}
          rows={buses}
          emptyTitle="No buses registered"
          emptyDescription="Register buses and assign cameras before configuring FEDS camera selection."
        />
      )}

      {readinessBusPk !== null && (
        <section className="cc-card" data-testid="bus-e2e-readiness-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
            <SectionHeading
              title={readinessData ? `End-to-End Test Readiness — Bus ${readinessData.bus.bus_id}` : 'End-to-End Test Readiness'}
              subtitle="Separate honest statuses across Cloudflare Tunnel, Agent Auth, Jetson, Cameras, Live Streams, FEDS Processing Config, MQTT Telemetry, and PostgreSQL Events."
            />
            <div style={{ display: 'flex', gap: 6 }}>
              <Button variant="secondary" size="sm" disabled={readinessLoading} onClick={() => void loadReadiness(readinessBusPk)}>
                <RefreshCw size={12} aria-hidden="true" /> Refresh Snapshot
              </Button>
              <Button variant="secondary" size="sm" onClick={() => { setReadinessBusPk(null); setReadinessData(null) }}>
                Close
              </Button>
            </div>
          </div>

          {readinessError && <ErrorState title="Readiness check failed" description={readinessError} />}
          {readinessLoading && <LoadingState message="Checking live bus pipeline status..." />}

          {!readinessLoading && readinessData && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                <StatusPill label="Cloudflare Tunnel" ok={readinessData.pipeline_statuses.tunnel_ready} onLabel="Configured" offLabel="Incomplete" />
                <StatusPill label="Agent Authentication" ok={readinessData.pipeline_statuses.agent_authenticated} onLabel="Authenticated" offLabel="Not Connected" />
                <StatusPill label="Jetson Registered" ok={readinessData.pipeline_statuses.jetson_registered} onLabel={readinessData.jetson?.jetson_device_id || 'Registered'} offLabel="Missing" />
                <StatusPill label="Bus Camera Registered" ok={readinessData.pipeline_statuses.camera_registered} onLabel={`${readinessData.cameras.length} Camera(s)`} offLabel="None" />
                <StatusPill label="Camera Connected (Heartbeat)" ok={readinessData.pipeline_statuses.camera_connected} onLabel="Connected" offLabel="Offline" />
                <StatusPill label="Stream Accessible (Live Frame)" ok={readinessData.pipeline_statuses.stream_accessible} onLabel="Streaming" offLabel="No Live Frame" />
                <StatusPill label="FEDS Processing Camera" ok={readinessData.pipeline_statuses.feds_camera_selected} onLabel="Selected" offLabel="Unselected" />
                <StatusPill label="Inspector Assigned" ok={readinessData.pipeline_statuses.inspector_assigned} onLabel={`${readinessData.assigned_inspectors.length} Assigned`} offLabel="None" />
                <StatusPill label="Real Processing Events (DB)" ok={readinessData.pipeline_statuses.processing_events_received} onLabel={`${readinessData.processing_events.total_count} Event(s)`} offLabel="0 Received" />
              </div>

              {readinessData.blockers.length > 0 && (
                <div className="ui-error-item" role="status" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                  <strong>Pending Real-World Test Blockers ({readinessData.blockers.length})</strong>
                  <ul style={{ margin: '4px 0 0 18px', padding: 0, fontSize: 12 }}>
                    {readinessData.blockers.map((b, i) => <li key={i}>{b}</li>)}
                  </ul>
                </div>
              )}

              <div>
                <h3 style={{ margin: '4px 0 8px', fontSize: 14 }}>Cameras on Bus (Processing vs Viewing Only)</h3>
                <DataTable
                  columns={[
                    { key: 'camera_name', header: 'Camera' },
                    {
                      key: 'role_in_bus',
                      header: 'Purpose',
                      render: (c) => (
                        <Badge tone={c.is_feds_selected ? 'success' : 'neutral'}>
                          {c.is_feds_selected ? 'FEDS Processing' : 'Viewing Only'}
                        </Badge>
                      ),
                    },
                    { key: 'connected', header: 'Connected', render: (c) => <Badge tone={c.connected ? 'success' : 'warning'}>{c.connected ? 'Heartbeat OK' : 'Offline'}</Badge> },
                    { key: 'stream_accessible', header: 'Stream', render: (c) => <Badge tone={c.stream_accessible ? 'success' : 'warning'}>{c.stream_accessible ? 'Frames Active' : 'No Frames'}</Badge> },
                    { key: 'processing_active', header: 'Processing', render: (c) => <Badge tone={c.processing_active ? 'success' : 'neutral'}>{c.processing_active ? 'Events Seen' : 'Idle'}</Badge> },
                    { key: 'redacted_rtsp_url', header: 'Stream Endpoint (Redacted)', mono: true, render: (c) => c.redacted_rtsp_url || c.cf_hostname || '-' },
                  ]}
                  rows={readinessData.cameras}
                  emptyTitle="No cameras assigned to this bus"
                />
              </div>

              {readinessData.processing_config && (
                <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-subtle)', fontSize: 12 }}>
                  <strong>Active FEDS Processing Config (non-secret)</strong>{' '}
                  <Badge tone="warning">{readinessData.processing_config.agent_push_status}</Badge>
                  <div className="mono" style={{ marginTop: 6, color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                    Bus: {readinessData.processing_config.bus_id} · Route: {readinessData.processing_config.route_id || '-'} · Jetson: {readinessData.processing_config.jetson_device_id || '-'} · Camera: {readinessData.processing_config.selected_camera_name} (#{readinessData.processing_config.selected_camera_id}) · RTSP: {readinessData.processing_config.redacted_rtsp_url || '-'} · Creds Encrypted: {readinessData.processing_config.has_credentials ? 'Yes' : 'No'}
                  </div>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10, fontSize: 12 }}>
                <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-subtle)' }}>
                  <strong>MQTT Telemetry (Redis)</strong>
                  <div style={{ marginTop: 4, color: 'var(--text-secondary)' }}>
                    {readinessData.mqtt_device_telemetry.present ? (
                      <>
                        Status: <strong className="mono">{readinessData.mqtt_device_telemetry.status || '-'}</strong><br />
                        Last heartbeat: <span className="mono">{readinessData.mqtt_device_telemetry.last_heartbeat_at ? formatTimestamp(readinessData.mqtt_device_telemetry.last_heartbeat_at) : '-'}</span><br />
                        Last camera msg: <span className="mono">{readinessData.mqtt_device_telemetry.last_camera_at ? formatTimestamp(readinessData.mqtt_device_telemetry.last_camera_at) : '-'}</span>
                      </>
                    ) : (
                      <span>No MQTT device/telemetry messages observed for this bus yet.</span>
                    )}
                  </div>
                </div>
                <div style={{ padding: 10, borderRadius: 6, border: '1px solid var(--border-subtle)' }}>
                  <strong>Real DB Processing Events</strong>
                  <div style={{ marginTop: 4, color: 'var(--text-secondary)' }}>
                    Total persisted: <strong className="mono">{readinessData.processing_events.total_count}</strong> (valid: {readinessData.processing_events.valid_count}, invalid: {readinessData.processing_events.invalid_count})<br />
                    Latest received: <span className="mono">{readinessData.processing_events.latest_received_at ? formatTimestamp(readinessData.processing_events.latest_received_at) : 'None yet'}</span>
                  </div>
                </div>
              </div>
            </>
          )}
        </section>
      )}

      <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <SectionHeading
          title="Selection Audit History"
          subtitle="Immutable record preserving selected and previous camera IDs and names even if a camera is later deleted."
        />
        <DataTable
          columns={[
            { key: 'bus_id', header: 'Bus ID', mono: true },
            { key: 'selected_camera_name_snapshot', header: 'Selected Camera', render: (h) => `${h.selected_camera_name_snapshot} (#${h.selected_camera_id_snapshot})${h.selected_camera_id == null ? ' [deleted]' : ''}` },
            { key: 'previous_camera_name_snapshot', header: 'Previous Camera', render: (h) => (h.previous_camera_name_snapshot ? `${h.previous_camera_name_snapshot} (#${h.previous_camera_id_snapshot})` : '-') },
            { key: 'changed_by_username', header: 'Changed By', render: (h) => h.changed_by_username || '-' },
            { key: 'reason', header: 'Reason', render: (h) => h.reason || '-' },
            { key: 'effective_from', header: 'From', render: (h) => formatTimestamp(h.effective_from) },
            { key: 'effective_to', header: 'To', render: (h) => (h.effective_to ? formatTimestamp(h.effective_to) : 'Current') },
          ]}
          rows={history}
          emptyTitle="No FEDS selection changes recorded"
        />
      </section>

      <Dialog open={Boolean(swapTarget)} title={swapTarget ? `FEDS Camera Selection — Bus ${swapTarget.bus.bus_id}` : 'Select FEDS Camera'} onClose={() => setSwapTarget(null)} cancelLabel="Cancel">
        {swapTarget && (
          <form className="cc-form" onSubmit={handleConfirmSwap}>
            <p className="cc-helper-text" style={{ marginTop: 0 }}>
              Only active cameras assigned to this bus with status <strong>VERIFIED</strong>, <strong>ACTIVE</strong>, or <strong>ASSIGNED</strong> are eligible. Existing accepted processing tasks are not cancelled.
            </p>
            <Select label="Eligible Camera" required value={selectedCamId} onChange={(e) => setSelectedCamId(e.target.value)}>
              <option value="">Choose a camera</option>
              {swapTarget.cameras.map((c) => (
                <option key={c.id} value={c.id} disabled={!c.feds_eligible}>
                  {c.camera_name} ({c.lifecycle_status}{c.feds_eligible ? '' : ' — ineligible'})
                </option>
              ))}
            </Select>
            <Input label="Change Reason (optional)" maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Better entrance angle" />
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy || !selectedCamId}>
                {busy ? 'Saving...' : 'Confirm Selection'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  )
}
