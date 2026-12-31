import { useCallback, useEffect, useRef, useState } from 'react'
import { wsService } from '../../services/wsService'
import { Info, Plus, RefreshCw } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  DetailDrawer,
  Dialog,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  Select,
} from '../../components/ui'
import {
  createFleetJetson,
  getAdminFleetBuses,
  getAdminFleetJetsons,
  getAdminFleetValidators,
  getFleetBuses,
  getFleetJetsons,
  getFleetValidators,
  setFleetJetsonActive,
  updateFleetJetson,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

function validateLanIp(raw) {
  const v = String(raw || '').trim()
  if (!v) return ''
  if (/[\\/@\s?:]/.test(v)) return 'Enter a plain private IPv4 address or hostname (no http://, port, or spaces).'
  if (/^\d+(\.\d+)+$/.test(v)) {
    const parts = v.split('.')
    if (parts.length !== 4 || parts.some((p) => Number(p) < 0 || Number(p) > 255)) {
      return 'Enter a valid IPv4 address (e.g. 192.168.0.50).'
    }
    return ''
  }
  if (!/^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/.test(v)) {
    return 'Enter a valid IPv4 address or hostname.'
  }
  return ''
}

export function JetsonManagementSection({ readOnly = false, setMessage, setError }) {
  const { formatTimestamp } = usePreferences()
  const [jetsons, setJetsons] = useState([])
  const [buses, setBuses] = useState([])
  const [validators, setValidators] = useState([])
  const [total, setTotal] = useState(0)
  const [search, setSearch] = useState('')
  const [activeFilter, setActiveFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState({
    jetson_device_id: '',
    bus_pk: '',
    validator_device_id: '',
    connectivity_status: 'unknown',
    lan_ip: '',
    notes: '',
  })
  const [editing, setEditing] = useState(null)
  const [editForm, setEditForm] = useState({
    bus_pk: '',
    validator_device_id: '',
    connectivity_status: 'unknown',
    lan_ip: '',
    notes: '',
  })
  const [diagJetson, setDiagJetson] = useState(null)

  const loadSeqRef = useRef(0)

  const load = useCallback(async ({ silent = false } = {}) => {
    const seq = ++loadSeqRef.current
    if (!silent) setLoading(true)
    try {
      const [jetRes, busRes, valRes] = await Promise.all(
        readOnly
          ? [getAdminFleetJetsons({ search, active_only: activeFilter }), getAdminFleetBuses({ limit: 200 }), getAdminFleetValidators({ limit: 200 })]
          : [getFleetJetsons({ search, active_only: activeFilter }), getFleetBuses({ limit: 200 }), getFleetValidators({ limit: 200 })],
      )
      if (seq !== loadSeqRef.current) return
      setJetsons(jetRes.jetsons || [])
      setTotal(jetRes.total ?? 0)
      setBuses(busRes.buses || [])
      setValidators(valRes.validators || [])
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      if (!silent) setLoadError(err?.message || 'Unable to load Jetson devices.')
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false)
    }
  }, [readOnly, search, activeFilter])

  useEffect(() => {
    void load({ silent: false })
    let timer = null
    const schedule = () => {
      if (timer) return
      timer = window.setTimeout(() => { timer = null; void load({ silent: true }) }, 250)
    }
    const unsub = wsService.subscribe((env) => {
      const ev = env?.event || ''
      if (ev === 'ws.reconnected' || ev === 'jetson.updated' || ev === 'bus.updated' || ev === 'validator.updated' || ev === 'camera.status' || ev === 'device.updated') schedule()
    })
    return () => { if (timer) window.clearTimeout(timer); unsub() }
  }, [load])

  const validatorsForBus = (busPk) =>
    busPk ? validators.filter((v) => String(v.bus_pk) === String(busPk)) : []

  async function handleCreate(e) {
    e.preventDefault()
    const ipErr = validateLanIp(form.lan_ip)
    if (ipErr) {
      setError?.(ipErr)
      return
    }
    setBusy(true)
    setError?.('')
    try {
      const metadata_json = {}
      if (form.lan_ip.trim()) metadata_json.lan_ip = form.lan_ip.trim()
      if (form.notes.trim()) metadata_json.notes = form.notes.trim()
      const res = await createFleetJetson({
        jetson_device_id: form.jetson_device_id.trim(),
        bus_pk: form.bus_pk ? Number(form.bus_pk) : null,
        validator_device_id: form.validator_device_id ? Number(form.validator_device_id) : null,
        connectivity_status: form.connectivity_status,
        is_active: true,
        metadata_json,
      })
      setMessage?.(res.message || 'Jetson device registered.')
      setForm({ jetson_device_id: '', bus_pk: '', validator_device_id: '', connectivity_status: 'unknown', lan_ip: '', notes: '' })
      setShowCreate(false)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to register Jetson device.')
    } finally {
      setBusy(false)
    }
  }

  async function handleUpdate(e) {
    e.preventDefault()
    if (!editing) return
    const ipErr = validateLanIp(editForm.lan_ip)
    if (ipErr) {
      setError?.(ipErr)
      return
    }
    setBusy(true)
    setError?.('')
    try {
      const res = await updateFleetJetson(editing.id, {
        bus_pk: editForm.bus_pk ? Number(editForm.bus_pk) : null,
        clear_bus: !editForm.bus_pk,
        validator_device_id: editForm.validator_device_id ? Number(editForm.validator_device_id) : null,
        clear_validator: !editForm.validator_device_id,
        connectivity_status: editForm.connectivity_status,
        metadata_json: {
          lan_ip: editForm.lan_ip.trim() || null,
          notes: editForm.notes.trim() || null,
        },
      })
      setMessage?.(res.message || 'Jetson device updated.')
      setEditing(null)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update Jetson device.')
    } finally {
      setBusy(false)
    }
  }

  async function toggleActive(j) {
    setBusy(true)
    setError?.('')
    try {
      const res = await setFleetJetsonActive(j.id, !j.is_active)
      setMessage?.(res.message || 'Jetson device status updated.')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update Jetson status.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Jetson Devices"
        subtitle={
          readOnly
            ? 'Read-only view of SeedJetson registrations, same-bus validator pairings, live agent status, and route inheritance from buses. Device registration is managed by Super Admin.'
            : 'Manage FEDS SeedJetson device registrations, optional private LAN IPs, live agent telemetry, and same-bus validator pairing.'
        }
        actions={
          <div className="cc-row-actions">
            {!readOnly && (
              <Button variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
                <Plus size={13} aria-hidden="true" />
                <span>{showCreate ? 'Close Form' : 'Register Jetson'}</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      <div className="ui-banner ui-banner-info" role="status">
        <span>
          <strong>Linux agent package ready (hardware test pending):</strong> Registration and bus ownership are active. The standalone Linux SeedJetson agent (<code>camera-streamer/jetson/</code>) speaks the existing WSS relay protocol; onsite hardware verification and FEDS processing-config push await lead deployment.
        </span>
      </div>

      {!readOnly && showCreate && (
        <form className="cc-card cc-form" onSubmit={handleCreate}>
          <h3>Register Jetson Device</h3>
          <p>Each bus allows at most one active Jetson device. Private LAN IP is optional and may be added later when the lead provides it (not a public address).</p>
          <div className="cc-inline-fields">
            <Input label="Jetson Device ID *" required maxLength={128} value={form.jetson_device_id} onChange={(e) => setForm((p) => ({ ...p, jetson_device_id: e.target.value }))} placeholder="e.g. seedjetson-bus-001" />
            <Select label="Assign to Bus" value={form.bus_pk} onChange={(e) => setForm((p) => ({ ...p, bus_pk: e.target.value, validator_device_id: '' }))}>
              <option value="">Unassigned (Staging)</option>
              {buses.map((b) => (
                <option key={b.id} value={b.id}>{b.bus_id}</option>
              ))}
            </Select>
            <Select label="Paired Validator (same bus)" value={form.validator_device_id} onChange={(e) => setForm((p) => ({ ...p, validator_device_id: e.target.value }))} disabled={!form.bus_pk}>
              <option value="">None / Unpaired</option>
              {validatorsForBus(form.bus_pk).map((v) => (
                <option key={v.id} value={v.id}>{v.mac_address}</option>
              ))}
            </Select>
            <Input label="Private LAN IP (optional)" maxLength={64} value={form.lan_ip} onChange={(e) => setForm((p) => ({ ...p, lan_ip: e.target.value }))} placeholder="Leave blank until lead provides" />
            <Select label="Connectivity" value={form.connectivity_status} onChange={(e) => setForm((p) => ({ ...p, connectivity_status: e.target.value }))}>
              <option value="unknown">Unknown</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="degraded">Degraded</option>
            </Select>
            <Input label="Notes (optional)" maxLength={300} value={form.notes} onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))} placeholder="Ethernet port / PoE switch label" />
          </div>
          <div className="cc-form-actions">
            <Button variant="primary" size="sm" type="submit" disabled={busy}>Register Jetson</Button>
            <Button variant="secondary" size="sm" type="button" onClick={() => setShowCreate(false)}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search Jetson devices" placeholder="Device ID, Bus ID, or validator MAC..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <Select label="Active Flag" value={activeFilter} onChange={(e) => setActiveFilter(e.target.value)}>
            <option value="">All</option>
            <option value="true">Active only</option>
            <option value="false">Inactive only</option>
          </Select>
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{total} device(s)</span>
      </div>

      {loadError && <ErrorState title="Failed to load Jetson devices" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading Jetson devices..." />
      ) : (
        <DataTable
          columns={[
            { key: 'jetson_device_id', header: 'Jetson Device ID', mono: true },
            {
              key: 'bus_id',
              header: 'Bus / Route',
              render: (j) => (
                <div>
                  <strong className="mono">{j.bus_id || 'Unassigned'}</strong>
                  <br />
                  <small className="cc-helper-text mono" style={{ margin: 0 }}>{j.route_id ? `Route ${j.route_id}` : '-'}</small>
                </div>
              ),
            },
            { key: 'lan_ip', header: 'Private LAN IP', mono: true, render: (j) => j.lan_ip || j.metadata_json?.lan_ip || 'Pending' },
            { key: 'validator_mac_address', header: 'Paired Validator', mono: true, render: (j) => j.validator_mac_address || '-' },
            { key: 'assigned_camera_count', header: 'Cams', numeric: true, render: (j) => j.assigned_camera_count ?? 0 },
            {
              key: 'live_agent_connected',
              header: 'Live Agent',
              render: (j) => (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <Badge tone={j.live_agent_connected ? 'success' : j.agent_auth_configured === false ? 'error' : 'neutral'}>
                    {j.live_agent_connected
                      ? `Connected${j.live_agent_version ? ` (v${j.live_agent_version})` : ''}`
                      : j.agent_auth_configured === false
                        ? 'Auth Missing'
                        : 'Awaiting Agent'}
                  </Badge>
                  <small className="cc-helper-text" style={{ margin: 0 }}>
                    {(j.live_last_heartbeat_at || j.last_heartbeat_at) ? formatTimestamp(j.live_last_heartbeat_at || j.last_heartbeat_at) : 'Pending agent'}
                  </small>
                </div>
              ),
            },
            {
              key: 'connectivity_status',
              header: 'Status',
              render: (j) => (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  <Badge tone={j.connectivity_status === 'online' ? 'success' : j.connectivity_status === 'offline' || j.connectivity_status === 'degraded' ? 'warning' : 'neutral'}>{j.connectivity_status}</Badge>
                  <Badge tone={j.is_active ? 'success' : 'neutral'}>{j.is_active ? 'Active' : 'Inactive'}</Badge>
                </div>
              ),
            },
            {
              key: 'actions',
              header: 'Actions',
              render: (j) => (
                <div className="cc-row-actions">
                  <Button variant="secondary" size="sm" onClick={() => setDiagJetson(j)}>
                    <Info size={12} aria-hidden="true" />
                    <span>Diagnostics</span>
                  </Button>
                  {!readOnly && (
                    <>
                      <Button variant="secondary" size="sm" onClick={() => {
                        setEditing(j)
                        setEditForm({
                          bus_pk: j.bus_pk ? String(j.bus_pk) : '',
                          validator_device_id: j.validator_device_id ? String(j.validator_device_id) : '',
                          connectivity_status: j.connectivity_status,
                          lan_ip: j.lan_ip || j.metadata_json?.lan_ip || '',
                          notes: j.notes || j.metadata_json?.notes || '',
                        })
                      }}>
                        Edit
                      </Button>
                      <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggleActive(j)}>
                        {j.is_active ? 'Deactivate' : 'Activate'}
                      </Button>
                    </>
                  )}
                </div>
              ),
            },
          ]}
          rows={jetsons}
          emptyTitle="No Jetson devices registered"
          emptyDescription="Register SeedJetson devices using their unique Jetson Device ID."
        />
      )}

      <DetailDrawer
        open={Boolean(diagJetson)}
        title={diagJetson ? `Jetson Diagnostics — ${diagJetson.jetson_device_id}` : 'Jetson Diagnostics'}
        subtitle={diagJetson ? `Bus: ${diagJetson.bus_id || 'Unassigned'} · Route: ${diagJetson.route_id || '-'}` : ''}
        onClose={() => setDiagJetson(null)}
        footer={
          <Button variant="secondary" size="sm" onClick={() => setDiagJetson(null)}>Close</Button>
        }
      >
        {diagJetson && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Badge tone={diagJetson.live_agent_connected ? 'success' : 'warning'}>
                {diagJetson.live_agent_connected ? 'Agent WS Live' : 'Agent WS Not Connected'}
              </Badge>
              <Badge tone={diagJetson.agent_auth_configured === false ? 'error' : 'success'}>
                {diagJetson.agent_auth_configured === false ? 'Backend Token Missing' : 'Backend Token Configured'}
              </Badge>
              <Badge tone={diagJetson.is_active ? 'success' : 'neutral'}>
                {diagJetson.is_active ? 'Active' : 'Inactive'}
              </Badge>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div><small style={{ color: 'var(--text-muted)' }}>Jetson Device ID</small><div className="mono">{diagJetson.jetson_device_id}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>Private LAN IP</small><div className="mono">{diagJetson.lan_ip || diagJetson.metadata_json?.lan_ip || 'Pending lead input'}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>Software Version</small><div className="mono">{diagJetson.live_agent_version || 'Not reported'}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>Assigned Cameras</small><div className="mono">{diagJetson.assigned_camera_count ?? 0}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>Last Heartbeat</small><div className="mono">{(diagJetson.live_last_heartbeat_at || diagJetson.last_heartbeat_at) ? formatTimestamp(diagJetson.live_last_heartbeat_at || diagJetson.last_heartbeat_at) : 'Never'}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>Paired Validator</small><div className="mono">{diagJetson.validator_mac_address || 'None'}</div></div>
            </div>
            {(diagJetson.notes || diagJetson.metadata_json?.notes) && (
              <div><small style={{ color: 'var(--text-muted)' }}>Notes</small><div>{diagJetson.notes || diagJetson.metadata_json?.notes}</div></div>
            )}
            <div className="ui-banner ui-banner-info">
              <span>Outbound WSS endpoint: <code>wss://zigfeds.zusan.in/api/v1/camera-agent/ws</code>. Set <code>CAMERA_AGENT_ID={diagJetson.jetson_device_id}</code> in the Jetson&apos;s <code>.env.agent</code> (never store tokens here).</span>
            </div>
          </div>
        )}
      </DetailDrawer>

      <Dialog open={Boolean(editing)} title={editing ? `Edit Jetson ${editing.jetson_device_id}` : 'Edit Jetson'} onClose={() => setEditing(null)} cancelLabel="Close">
        {editing && (
          <form className="cc-form" onSubmit={handleUpdate}>
            <Select label="Bus Association" value={editForm.bus_pk} onChange={(e) => setEditForm((p) => ({ ...p, bus_pk: e.target.value, validator_device_id: '' }))}>
              <option value="">Unassigned (Staging)</option>
              {buses.map((b) => (
                <option key={b.id} value={b.id}>{b.bus_id}</option>
              ))}
            </Select>
            <Select label="Paired Validator (same bus)" value={editForm.validator_device_id} onChange={(e) => setEditForm((p) => ({ ...p, validator_device_id: e.target.value }))} disabled={!editForm.bus_pk}>
              <option value="">None / Unpaired</option>
              {validatorsForBus(editForm.bus_pk).map((v) => (
                <option key={v.id} value={v.id}>{v.mac_address}</option>
              ))}
            </Select>
            <Input label="Private LAN IP (optional)" maxLength={64} value={editForm.lan_ip} onChange={(e) => setEditForm((p) => ({ ...p, lan_ip: e.target.value }))} placeholder="Leave blank until lead provides" />
            <Input label="Notes (optional)" maxLength={300} value={editForm.notes} onChange={(e) => setEditForm((p) => ({ ...p, notes: e.target.value }))} placeholder="Ethernet port / PoE switch label" />
            <Select label="Connectivity Status" value={editForm.connectivity_status} onChange={(e) => setEditForm((p) => ({ ...p, connectivity_status: e.target.value }))}>
              <option value="unknown">Unknown</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="degraded">Degraded</option>
            </Select>
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy}>Save Changes</Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  )
}
