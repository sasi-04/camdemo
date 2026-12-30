import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  Camera,
  CheckCircle2,
  Copy,
  Eye,
  KeyRound,
  Play,
  RefreshCw,
  Square,
  UserPlus,
  Users,
  Video,
} from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  ErrorState,
  Input,
  MetricCard,
  PageHeader,
  SectionHeading,
  StatusIndicator,
} from '../../components/ui'
import { AuthenticatedStreamView } from '../../components/camera/AuthenticatedStreamView'
import { VerifyPreviewModal } from '../../components/camera/VerifyPreviewModal'
import { useAllCameraStreams, useCameraStreamManager } from '../../context/CameraStreamContext'
import { STREAM_STATES } from '../../services/cameraStreamManager'
import {
  createAdminInspectorInvitation,
  createAdminManagedUser,
  getAdminAuditHistory,
  getAdminInspectorInvitations,
  getAdminInspectors,
  getAdminOperationalDashboard,
  getAdminUserActivity,
  getCameraActiveViewers,
  setAdminCameraActive,
  setAdminManagedUserActive,
  updateAdminCamera,
  updateAdminManagedUser,
  verifyAdminCamera,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../config/passwordPolicy'

function formatHeartbeat(ts) {
  if (!ts) return 'Never'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleTimeString()
}

export function AdminOverviewSection({ onNavigate, onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [dashboard, setDashboard] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true)
    try {
      const data = await getAdminOperationalDashboard()
      setDashboard(data)
      setError('')
    } catch (err) {
      if (!silent) setError(err?.message || 'Unable to load Admin operational dashboard.')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load({ silent: false })
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load({ silent: true })
    }, 10000)
    return () => window.clearInterval(id)
  }, [load])

  const m = dashboard?.metrics || {}
  const attention = dashboard?.attention_required || {}
  const fleetKpis = [
    { label: 'Total Buses', value: m.total_buses ?? 0, nav: 'bus-routes', tone: 'default' },
    { label: 'Ready / Active Buses', value: `${m.ready_buses ?? 0} / ${m.active_buses ?? 0}`, nav: 'bus-routes', tone: (m.ready_buses ?? 0) + (m.active_buses ?? 0) > 0 ? 'success' : 'default' },
    { label: 'Configuring Buses', value: m.configuring_buses ?? 0, nav: 'bus-routes', tone: (m.configuring_buses ?? 0) > 0 ? 'warning' : 'default' },
    { label: 'Routes (Active / Total)', value: `${m.active_routes ?? 0} / ${m.total_routes ?? 0}`, nav: 'admin-routes', tone: 'default' },
    { label: 'Active Validators / Jetsons', value: `${m.active_validators ?? 0} / ${m.active_jetson_devices ?? 0}`, nav: 'admin-jetsons', tone: 'default' },
    { label: 'Buses Needing Attention', value: m.buses_requiring_attention ?? 0, nav: 'bus-routes', tone: (m.buses_requiring_attention ?? 0) > 0 ? 'error' : 'success' },
  ]
  const opsKpis = [
    { label: 'Total Cameras', value: m.total_cameras ?? 0, nav: 'cameras', tone: 'default' },
    { label: 'Online / Offline Cameras', value: `${m.online_cameras ?? 0} / ${m.offline_cameras ?? 0}`, nav: 'live-cameras', tone: (m.online_cameras ?? 0) > 0 ? 'success' : ((m.offline_cameras ?? 0) > 0 ? 'warning' : 'default') },
    { label: 'Requiring Verification', value: m.cameras_requiring_verification ?? 0, nav: 'cameras', tone: (m.cameras_requiring_verification ?? 0) > 0 ? 'warning' : 'default' },
    { label: 'FEDS Selected Cameras', value: m.cameras_selected_for_feds ?? 0, nav: 'admin-feds-selections', tone: 'default' },
    { label: 'Active / Total Inspectors', value: `${m.active_inspectors ?? 0} / ${m.total_inspectors ?? 0}`, nav: 'users', tone: 'default' },
    { label: 'Inspectors Assigned', value: m.inspectors_with_assignments ?? 0, nav: 'users-cameras', tone: 'default' },
  ]

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Operations Overview"
        subtitle="Real-time fleet, camera connectivity, FEDS selection, and Inspector operational overview."
        actions={
          <Button variant="secondary" size="sm" onClick={() => { void load({ silent: false }); onRefresh?.() }}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      {error && !dashboard ? (
        <ErrorState
          title="Operational metrics unavailable"
          description={error}
          action={
            <Button variant="secondary" size="sm" onClick={() => void load({ silent: false })}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Retry</span>
            </Button>
          }
        />
      ) : (
        <>
          {error && <div className="admin-alert error">{error}</div>}

          <div className="cc-card" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <StatusIndicator
                tone={dashboard?.agent_connected ? 'success' : 'warning'}
                label={dashboard?.agent_connected ? 'Camera Agent Connected' : 'Camera Agent Offline'}
              />
              <StatusIndicator
                tone={dashboard?.cloudflare?.managed_tunnel_ready ? 'success' : 'info'}
                label={
                  dashboard?.cloudflare?.managed_tunnel_ready
                    ? 'Cloudflare Tunnel Configured'
                    : 'Cloudflare Tunnel Pending Setup (Local/Relay Active)'
                }
              />
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Button variant="primary" size="sm" onClick={() => onNavigate?.('cameras')}>Add / Manage Cameras</Button>
              <Button variant="secondary" size="sm" onClick={() => onNavigate?.('admin-feds-selections')}>Select FEDS Camera</Button>
              <Button variant="secondary" size="sm" onClick={() => onNavigate?.('users-cameras')}>Allocate Inspector</Button>
              <Button variant="secondary" size="sm" onClick={() => onNavigate?.('connectivity')}>Check Connectivity</Button>
            </div>
          </div>

          {loading && !dashboard ? (
            <div className="admin-loading">Loading operational fleet metrics...</div>
          ) : (
            <div className="ui-section-stack">
              <div>
                <small style={{ display: 'block', marginBottom: 8, color: 'var(--text-muted)', fontWeight: 600, letterSpacing: '0.04em' }}>
                  FLEET &amp; READINESS
                </small>
                <div className="ui-kpi-grid">
                  {fleetKpis.map((item) => (
                    <button key={item.label} type="button" className="ui-kpi-link" onClick={() => onNavigate?.(item.nav)}>
                      <MetricCard label={item.label} value={item.value} tone={item.tone} />
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <small style={{ display: 'block', marginBottom: 8, color: 'var(--text-muted)', fontWeight: 600, letterSpacing: '0.04em' }}>
                  CAMERAS &amp; INSPECTORS
                </small>
                <div className="ui-kpi-grid">
                  {opsKpis.map((item) => (
                    <button key={item.label} type="button" className="ui-kpi-link" onClick={() => onNavigate?.(item.nav)}>
                      <MetricCard label={item.label} value={item.value} tone={item.tone} />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      <SectionHeading
        title="Fleet Overview"
        subtitle="Live bus readiness, hardware pairing, and selected FEDS camera state."
      />
      <DataTable
        columns={[
          { key: 'bus_id', header: 'Bus ID', mono: true },
          { key: 'current_route_id', header: 'Route ID', mono: true, render: (b) => b.current_route_id || 'Unassigned' },
          { key: 'status', header: 'Status', render: (b) => <Badge tone={b.status === 'active' || b.status === 'ready' ? 'success' : 'warning'}>{b.status}</Badge> },
          { key: 'validator', header: 'Validator', mono: true, render: (b) => b.validator?.status || 'Missing' },
          { key: 'jetson', header: 'Jetson', mono: true, render: (b) => b.jetson?.connectivity_status || 'Missing' },
          { key: 'camera_count', header: 'Cameras', numeric: true, render: (b) => `${b.active_camera_count}/${b.camera_count}` },
          { key: 'selected_feds_camera', header: 'FEDS Camera', render: (b) => b.selected_feds_camera?.camera_name || 'None' },
          { key: 'readiness', header: 'Readiness', render: (b) => <Badge tone={b.readiness?.ready ? 'success' : 'warning'}>{b.readiness?.ready ? 'Ready' : `${b.readiness?.missing?.length || 0} missing`}</Badge> },
        ]}
        rows={dashboard?.fleet_overview || []}
        emptyTitle="No buses registered"
      />

      <SectionHeading
        title="Camera Connectivity"
        subtitle="Live transport state and verification status for registered cameras."
      />
      <DataTable
        columns={[
          { key: 'camera_name', header: 'Camera' },
          { key: 'bus_id', header: 'Bus ID', mono: true, render: (c) => c.bus_id || 'Unassigned' },
          { key: 'source_type', header: 'Type' },
          { key: 'is_online', header: 'Connection', render: (c) => <Badge tone={c.is_online ? 'success' : 'error'}>{c.is_online ? 'Online' : 'Offline'}</Badge> },
          { key: 'lifecycle_status', header: 'Lifecycle', render: (c) => <Badge tone="neutral">{c.lifecycle_status}</Badge> },
          { key: 'last_heartbeat_at', header: 'Last Heartbeat', render: (c) => (c.last_heartbeat_at ? formatTimestamp(c.last_heartbeat_at) : 'Never') },
        ]}
        rows={dashboard?.camera_connectivity || []}
        emptyTitle="No cameras registered"
      />

      <SectionHeading
        title="Inspector Overview"
        subtitle="Summary of active Inspector accounts and scope assignments."
      />
      <DataTable
        columns={[
          { key: 'username', header: 'Inspector', render: (u) => <div><strong>{u.full_name}</strong><br /><small className="mono">{u.username}</small></div> },
          { key: 'assigned_routes_count', header: 'Routes', numeric: true },
          { key: 'assigned_buses_count', header: 'Buses', numeric: true },
          { key: 'assigned_cameras_count', header: 'Cameras', numeric: true },
          { key: 'granted_parameter_permissions', header: 'Param Grants', numeric: true },
          { key: 'is_active', header: 'Status', render: (u) => <Badge tone={u.is_active ? 'success' : 'error'}>{u.is_active ? 'Active' : 'Inactive'}</Badge> },
        ]}
        rows={dashboard?.inspector_overview || []}
        emptyTitle="No Inspector accounts found"
      />

      <SectionHeading
        title="Attention Required"
        subtitle="Incomplete bus configurations, camera failures, pending verifications, and unassigned Inspectors."
      />
      <div className="ui-grid-2">
        <div className="cc-card">
          <h4>Buses Missing Configuration ({attention.buses?.length || 0})</h4>
          {(attention.buses || []).length === 0 ? (
            <p className="empty-message">All buses satisfy fleet readiness rules.</p>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {attention.buses.map((b) => (
                <li key={b.id}>
                  <strong className="mono">{b.bus_id}</strong>: {(b.missing || []).join(', ')}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="cc-card">
          <h4>Cameras &amp; Inspectors ({(attention.camera_failures?.length || 0) + (attention.cameras_pending_verification?.length || 0) + (attention.unassigned_inspectors?.length || 0)})</h4>
          {(attention.camera_failures || []).length === 0 &&
          (attention.cameras_pending_verification || []).length === 0 &&
          (attention.unassigned_inspectors || []).length === 0 ? (
            <p className="empty-message">No outstanding camera or Inspector issues.</p>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {(attention.camera_failures || []).map((c) => (
                <li key={`f-${c.id}`}>Camera offline/error: <strong>{c.camera_name}</strong> ({c.lifecycle_status})</li>
              ))}
              {(attention.cameras_pending_verification || []).map((c) => (
                <li key={`v-${c.id}`}>Pending verification: <strong>{c.camera_name}</strong></li>
              ))}
              {(attention.unassigned_inspectors || []).map((u) => (
                <li key={`u-${u.id}`}>Unassigned Inspector: <strong>{u.full_name}</strong> ({u.username})</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

export function AdminCameraManagementSection({ cameras = [], onRefresh, onNavigate, setMessage, setError }) {
  const manager = useCameraStreamManager()
  const streamMap = useAllCameraStreams()
  const [busyId, setBusyId] = useState(null)
  const [editing, setEditing] = useState(null)
  const [editForm, setEditForm] = useState({ camera_name: '', ip_address: '' })
  const [previewTarget, setPreviewTarget] = useState(null)
  const [viewersTarget, setViewersTarget] = useState(null)
  const [capsTarget, setCapsTarget] = useState(null)

  async function runAction(cameraId, fn, okMsg) {
    setBusyId(cameraId)
    setError?.('')
    try {
      const res = await fn()
      if (okMsg) setMessage?.(typeof okMsg === 'function' ? okMsg(res) : okMsg)
      await onRefresh?.()
    } catch (err) {
      setError?.(err?.message || 'Camera action failed.')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Camera Management"
        subtitle="Manage only cameras explicitly assigned to your Admin scope. Global registration and deletion remain Super Admin-only."
        actions={
          <Button variant="secondary" size="sm" onClick={() => onRefresh?.()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      {cameras.length === 0 ? (
        <div className="cc-card">
          <p className="empty-message">
            No cameras are assigned to your Admin scope. Request access from Super Admin.
          </p>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: 16 }}>
          {cameras.map((cam) => {
            const entry = streamMap[Number(cam.id)] || null
            const sh = cam.stream_health || {}
            const isOnline = Boolean(cam.is_active !== false && (entry?.cameraOnline ?? sh.is_online ?? cam.is_online))
            const isStreaming = Boolean(
              entry && [
                STREAM_STATES.STARTING,
                STREAM_STATES.CONNECTING,
                STREAM_STATES.RECEIVING_FRAMES,
                STREAM_STATES.STREAMING,
                STREAM_STATES.RECONNECTING,
              ].includes(entry.lifecycleState),
            )
            const busy = busyId === cam.id || Boolean(entry?.isPending)
            return (
              <div className="ui-service-panel" key={cam.id} data-testid={`admin-camera-card-${cam.id}`}>
                <div className="ui-service-panel-head">
                  <span className="ui-service-panel-title">
                    <Camera size={15} aria-hidden="true" />
                    <span>{cam.camera_name}</span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>ID {cam.id}</span>
                  </span>
                  <StatusIndicator tone={isOnline ? 'success' : 'neutral'} label={isOnline ? 'Online' : 'Offline'} />
                </div>

                {isStreaming || cam.stream_started_by_admin ? (
                  <AuthenticatedStreamView cameraId={cam.id} cameraName={cam.camera_name} isActive={cam.is_active !== false} isOnline={isOnline} />
                ) : (
                  <div className="ui-video-frame" style={{ minHeight: 160 }}>
                    <div className="ui-video-fallback">
                      <Video size={22} aria-hidden="true" />
                      <div className="ui-video-fallback-title">{isOnline ? 'Ready for live stream' : 'Offline'}</div>
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Badge tone={cam.is_active !== false ? 'success' : 'error'}>{cam.is_active !== false ? 'Active' : 'Inactive'}</Badge>
                  <Badge tone="neutral">{String(cam.lifecycle_status || 'ACTIVE').replace(/_/g, ' ')}</Badge>
                  <Badge tone="neutral">{cam.source_type || 'usb'}</Badge>
                </div>

                <div className="ui-camera-meta-bar">
                  <div className="ui-camera-meta-item"><span>FPS</span><strong className="mono">{entry?.actualFps ?? sh.capture_fps ?? '-'}</strong></div>
                  <div className="ui-camera-meta-item"><span>Resolution</span><strong className="mono">{entry?.resolution || sh.resolution || '-'}</strong></div>
                  <div className="ui-camera-meta-item"><span>Viewers</span><strong className="mono">{entry?.activeViewers ?? cam.active_viewers ?? 0}</strong></div>
                  <div className="ui-camera-meta-item"><span>Heartbeat</span><strong className="mono">{formatHeartbeat(entry?.lastHeartbeatAt || cam.last_heartbeat_at)}</strong></div>
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                  {isStreaming ? (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => runAction(cam.id, () => manager.stopStream(cam.id, { stopSource: true }), `Stopped "${cam.camera_name}".`)}>
                      <Square size={12} aria-hidden="true" /><span>Stop</span>
                    </Button>
                  ) : (
                    <Button variant="primary" size="sm" disabled={busy} onClick={() => runAction(cam.id, () => manager.startStream(cam.id, { cameraName: cam.camera_name }), `Streaming "${cam.camera_name}".`)}>
                      <Play size={12} aria-hidden="true" /><span>Stream</span>
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => setPreviewTarget(cam)}>
                    <Eye size={12} aria-hidden="true" /><span>Preview</span>
                  </Button>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => { setEditing(cam); setEditForm({ camera_name: cam.camera_name || '', ip_address: cam.ip_address || '' }) }}>
                    <span>Edit</span>
                  </Button>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => runAction(cam.id, () => setAdminCameraActive(cam.id, cam.is_active === false), (r) => r.message)}>
                    <span>{cam.is_active !== false ? 'Deactivate' : 'Activate'}</span>
                  </Button>
                  {['DRAFT', 'ONLINE_PENDING_VERIFICATION', 'CONNECTING'].includes(String(cam.lifecycle_status || '').toUpperCase()) && (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => runAction(cam.id, () => verifyAdminCamera(cam.id, true), (r) => r.message)}>
                      <CheckCircle2 size={12} aria-hidden="true" /><span>Verify</span>
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => runAction(cam.id, async () => { const v = await getCameraActiveViewers(cam.id); setViewersTarget({ name: cam.camera_name, ...v }); return v })}>
                    <span>Viewers</span>
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setCapsTarget(cam)}>
                    <span>Capabilities</span>
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => onNavigate?.('users-cameras')}>
                    <span>Assign Users</span>
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => onNavigate?.('parameter-allocation')}>
                    <span>Parameters</span>
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <Dialog open={Boolean(editing)} title={editing ? `Edit Camera: ${editing.camera_name}` : 'Edit Camera'} onClose={() => setEditing(null)} cancelLabel="Cancel">
        {editing && (
          <form className="cc-form" onSubmit={(e) => { e.preventDefault(); void runAction(editing.id, async () => { const r = await updateAdminCamera(editing.id, { camera_name: editForm.camera_name.trim(), ip_address: editForm.ip_address.trim() || null }); setEditing(null); return r }, (r) => r.message) }}>
            <label className="cc-label">Camera Name<input className="cc-input" required minLength={2} maxLength={80} value={editForm.camera_name} onChange={(e) => setEditForm((p) => ({ ...p, camera_name: e.target.value }))} /></label>
            <label className="cc-label">IP Address (optional)<input className="cc-input" value={editForm.ip_address} onChange={(e) => setEditForm((p) => ({ ...p, ip_address: e.target.value }))} /></label>
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit">Save Changes</Button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog open={Boolean(viewersTarget)} title={`Active Viewers — ${viewersTarget?.name || ''}`} onClose={() => setViewersTarget(null)} cancelLabel="Close">
        {viewersTarget && (
          viewersTarget.count === 0 ? <p className="empty-message">No active viewers right now.</p> : (
            <DataTable
              columns={[
                { key: 'username', header: 'Username' },
                { key: 'role', header: 'Role' },
                { key: 'connected_at', header: 'Connected At' },
              ]}
              rows={viewersTarget.viewers || []}
            />
          )
        )}
      </Dialog>

      <Dialog open={Boolean(capsTarget)} title={`Hardware Capabilities — ${capsTarget?.camera_name || ''}`} onClose={() => setCapsTarget(null)} cancelLabel="Close">
        {capsTarget && (
          <pre className="mono" style={{ fontSize: 11, maxHeight: 360, overflow: 'auto', padding: 10, background: 'var(--bg-surface-subtle)', borderRadius: 6 }}>
            {JSON.stringify(capsTarget.hardware_capabilities || {}, null, 2)}
          </pre>
        )}
      </Dialog>

      <VerifyPreviewModal camera={previewTarget} open={Boolean(previewTarget)} onClose={() => setPreviewTarget(null)} onVerified={() => void onRefresh?.()} />
    </div>
  )
}

export function AdminUserManagementSection({ users = [], canCreateInspectors = false, onRefresh, onNavigate, setMessage, setError }) {
  const { formatTimestamp } = usePreferences()
  const [inspectors, setInspectors] = useState([])
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState({ username: '', password: '', full_name: '', phone_number: '', age: '25' })
  const [editing, setEditing] = useState(null)
  const [editForm, setEditForm] = useState({ full_name: '', phone_number: '', age: '', password: '' })
  const [activityTarget, setActivityTarget] = useState(null)
  const [inviteModal, setInviteModal] = useState(null)
  const [inviteHistoryTarget, setInviteHistoryTarget] = useState(null)
  const [busy, setBusy] = useState(false)

  const loadInspectors = useCallback(async () => {
    try {
      const res = await getAdminInspectors({ limit: 200 })
      setInspectors(res.inspectors || [])
    } catch {
      // Non-blocking fallback to users prop if endpoint unavailable
      setInspectors([])
    }
  }, [])

  useEffect(() => {
    void loadInspectors()
  }, [loadInspectors, users.length])

  const managedUsers = useMemo(() => {
    const base = inspectors.length > 0 ? inspectors : users.filter((u) => u.role === 'user')
    const q = search.trim().toLowerCase()
    return base
      .filter((u) => u.role === 'user')
      .filter((u) => (statusFilter === 'active' ? u.is_active !== false : statusFilter === 'inactive' ? u.is_active === false : true))
      .filter((u) => !q || `${u.username} ${u.full_name} ${u.phone_number}`.toLowerCase().includes(q))
  }, [inspectors, users, search, statusFilter])

  async function handleGenerateInvite(user) {
    setBusy(true)
    setError?.('')
    try {
      const res = await createAdminInspectorInvitation(user.id)
      setInviteModal(res)
      await loadInspectors()
    } catch (err) {
      setError?.(err?.message || 'Unable to generate invitation token.')
    } finally {
      setBusy(false)
    }
  }

  async function openInviteHistory(user) {
    setError?.('')
    try {
      const res = await getAdminInspectorInvitations(user.id)
      setInviteHistoryTarget({ username: user.username, rows: res.invitations || [] })
    } catch (err) {
      setError?.(err?.message || 'Unable to load invitation history.')
    }
  }

  async function handleCreate(e) {
    e.preventDefault()
    setBusy(true)
    setError?.('')
    try {
      const res = await createAdminManagedUser({
        username: form.username.trim(),
        password: form.password,
        full_name: form.full_name.trim(),
        phone_number: form.phone_number.trim(),
        age: Number(form.age),
        role: 'user',
      })
      setMessage?.(res.message || 'User created.')
      setForm({ username: '', password: '', full_name: '', phone_number: '', age: '25' })
      setShowCreate(false)
      await onRefresh?.()
    } catch (err) {
      setError?.(err?.message || 'Unable to create user.')
    } finally {
      setBusy(false)
    }
  }

  async function handleEdit(e) {
    e.preventDefault()
    if (!editing) return
    setBusy(true)
    setError?.('')
    try {
      const payload = {
        full_name: editForm.full_name.trim(),
        phone_number: editForm.phone_number.trim(),
        age: Number(editForm.age),
      }
      if (editForm.password) payload.password = editForm.password
      const res = await updateAdminManagedUser(editing.id, payload)
      setMessage?.(res.message || 'User updated.')
      setEditing(null)
      await onRefresh?.()
    } catch (err) {
      setError?.(err?.message || 'Unable to update user.')
    } finally {
      setBusy(false)
    }
  }

  async function toggleActive(user) {
    setBusy(true)
    setError?.('')
    try {
      const res = await setAdminManagedUserActive(user.id, user.is_active === false)
      setMessage?.(res.message)
      await onRefresh?.()
    } catch (err) {
      setError?.(err?.message || 'Unable to update account status.')
    } finally {
      setBusy(false)
    }
  }

  async function openActivity(user) {
    try {
      const res = await getAdminUserActivity(user.id, 50)
      setActivityTarget({ username: user.username, rows: res.activity || [] })
    } catch (err) {
      setError?.(err?.message || 'Unable to load activity.')
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Inspector Management"
        subtitle="Manage existing Inspector accounts. Creating new accounts requires Super Admin permission. Permanent account deletion is Super Admin-only."
        actions={
          <>
            {canCreateInspectors && (
              <Button variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
                <UserPlus size={13} aria-hidden="true" />
                <span>{showCreate ? 'Close Form' : 'Create Normal User'}</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => onRefresh?.()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </>
        }
      />

      {!canCreateInspectors && (
        <div className="admin-alert" role="status">
          Creating new Inspector accounts is restricted for this Admin account. You can continue managing existing Inspector accounts below.
        </div>
      )}

      {canCreateInspectors && showCreate && (
        <div className="cc-card">
          <h3>Create Normal User Account</h3>
          <p>Role is permanently enforced as <strong>USER</strong> by the backend.</p>
          <form className="cc-form" onSubmit={handleCreate}>
            <div className="cc-inline-fields">
              <label className="cc-label">Username<input className="cc-input" required minLength={3} maxLength={100} value={form.username} onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))} /></label>
              <label className="cc-label">Password<input className="cc-input" type="password" required minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} placeholder={`Min ${PASSWORD_MIN_LENGTH} characters`} value={form.password} onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))} /></label>
              <label className="cc-label">Full Name<input className="cc-input" required minLength={2} maxLength={150} value={form.full_name} onChange={(e) => setForm((p) => ({ ...p, full_name: e.target.value }))} /></label>
              <label className="cc-label">Phone Number<input className="cc-input" required minLength={10} maxLength={15} value={form.phone_number} onChange={(e) => setForm((p) => ({ ...p, phone_number: e.target.value }))} /></label>
              <label className="cc-label">Age<input className="cc-input" type="number" required min={18} max={120} value={form.age} onChange={(e) => setForm((p) => ({ ...p, age: e.target.value }))} /></label>
            </div>
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy}>Create User</Button>
            </div>
          </form>
        </div>
      )}

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search users" placeholder="Username, name, phone..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <label className="cc-label" style={{ margin: 0 }}>
            Status
            <select className="cc-input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
        </div>
      </div>

      <DataTable
        columns={[
          { key: 'id', header: 'ID', numeric: true },
          { key: 'username', header: 'Username' },
          { key: 'full_name', header: 'Full Name' },
          { key: 'phone_number', header: 'Phone' },
          {
            key: 'assignments',
            header: 'Assignments',
            render: (u) => (
              <span className="cc-helper-text" style={{ margin: 0 }}>
                {u.assigned_routes ? `${u.assigned_routes.length}R · ${u.assigned_buses?.length || 0}B · ${u.assigned_cameras?.length || 0}C` : '-'}
              </span>
            ),
          },
          {
            key: 'invite_status',
            header: 'Invitation',
            render: (u) => (u.has_pending_invitation ? <Badge tone="warning">Pending</Badge> : <span className="cc-helper-text">-</span>),
          },
          { key: 'is_active', header: 'Status', render: (u) => <Badge tone={u.is_active !== false ? 'success' : 'error'}>{u.is_active !== false ? 'Active' : 'Inactive'}</Badge> },
          {
            key: 'actions',
            header: 'Actions',
            render: (u) => (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <Button variant="secondary" size="sm" onClick={() => { setEditing(u); setEditForm({ full_name: u.full_name || '', phone_number: u.phone_number || '', age: String(u.age ?? ''), password: '' }) }}>Edit</Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggleActive(u)}>{u.is_active !== false ? 'Deactivate' : 'Activate'}</Button>
                {u.is_active !== false && (
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleGenerateInvite(u)}><KeyRound size={12} aria-hidden="true" /> Invite</Button>
                )}
                <Button variant="secondary" size="sm" onClick={() => void openInviteHistory(u)}>Invites</Button>
                <Button variant="secondary" size="sm" onClick={() => void openActivity(u)}><Activity size={12} aria-hidden="true" /> Activity</Button>
                <Button variant="secondary" size="sm" onClick={() => onNavigate?.('admin-inspector-assignments')}><Users size={12} aria-hidden="true" /> Scope</Button>
              </div>
            ),
          },
        ]}
        rows={managedUsers}
        emptyTitle="No managed users found"
      />

      <Dialog open={Boolean(editing)} title={editing ? `Edit User: ${editing.username}` : 'Edit User'} onClose={() => setEditing(null)} cancelLabel="Cancel">
        {editing && (
          <form className="cc-form" onSubmit={handleEdit}>
            <label className="cc-label">Full Name<input className="cc-input" required minLength={2} maxLength={150} value={editForm.full_name} onChange={(e) => setEditForm((p) => ({ ...p, full_name: e.target.value }))} /></label>
            <label className="cc-label">Phone<input className="cc-input" required minLength={10} maxLength={15} value={editForm.phone_number} onChange={(e) => setEditForm((p) => ({ ...p, phone_number: e.target.value }))} /></label>
            <label className="cc-label">Age<input className="cc-input" type="number" required min={18} max={120} value={editForm.age} onChange={(e) => setEditForm((p) => ({ ...p, age: e.target.value }))} /></label>
            <label className="cc-label">Reset Password (optional)<input className="cc-input" type="password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} placeholder={`Leave blank to keep (min ${PASSWORD_MIN_LENGTH})`} value={editForm.password} onChange={(e) => setEditForm((p) => ({ ...p, password: e.target.value }))} /></label>
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy}>Save Changes</Button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog open={Boolean(activityTarget)} title={`Activity — ${activityTarget?.username || ''}`} onClose={() => setActivityTarget(null)} cancelLabel="Close">
        {activityTarget && (
          <DataTable
            columns={[
              { key: 'action', header: 'Action' },
              { key: 'camera_id', header: 'Camera ID', numeric: true },
              { key: 'created_at', header: 'Timestamp', render: (r) => formatTimestamp(r.created_at) },
            ]}
            rows={activityTarget.rows}
            emptyTitle="No recorded activity"
          />
        )}
      </Dialog>

      <Dialog open={Boolean(inviteModal)} title={inviteModal ? `One-Time Invitation — ${inviteModal.username}` : 'Inspector Invitation'} onClose={() => setInviteModal(null)} cancelLabel="Close">
        {inviteModal && (
          <div className="ui-section-stack">
            <div className="admin-alert" role="status">
              No email provider is configured. Share this one-time token securely with the Inspector before it expires. It will not be shown again.
            </div>
            <label className="cc-label">
              One-Time Invitation Token
              <input className="cc-input mono" readOnly value={inviteModal.invitation_token || ''} />
            </label>
            <p className="cc-helper-text" style={{ margin: 0 }}>
              Expires: <strong>{formatTimestamp(inviteModal.expires_at)}</strong> · Setup page: <code>/accept-invitation?token=…</code> (never logged in plaintext).
            </p>
            <div className="cc-form-actions">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  navigator.clipboard?.writeText(inviteModal.invitation_token || '').catch(() => {})
                  setMessage?.('Invitation token copied to clipboard.')
                }}
              >
                <Copy size={12} aria-hidden="true" /> Copy Token
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog open={Boolean(inviteHistoryTarget)} title={`Invitation History — ${inviteHistoryTarget?.username || ''}`} onClose={() => setInviteHistoryTarget(null)} cancelLabel="Close">
        {inviteHistoryTarget && (
          <DataTable
            columns={[
              { key: 'id', header: 'ID', numeric: true },
              { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'accepted' ? 'success' : r.status === 'pending' ? 'warning' : 'neutral'}>{r.status}</Badge> },
              { key: 'expires_at', header: 'Expires', render: (r) => formatTimestamp(r.expires_at) },
              { key: 'used_at', header: 'Accepted At', render: (r) => (r.used_at ? formatTimestamp(r.used_at) : '-') },
              { key: 'created_at', header: 'Created', render: (r) => formatTimestamp(r.created_at) },
            ]}
            rows={inviteHistoryTarget.rows}
            emptyTitle="No invitations generated"
          />
        )}
      </Dialog>
    </div>
  )
}

export function AdminAuditReportsSection({ cameras = [] }) {
  const { formatTimestamp } = usePreferences()
  const [events, setEvents] = useState([])
  const [cameraFilter, setCameraFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getAdminAuditHistory(100, cameraFilter ? Number(cameraFilter) : null)
      setEvents(res.events || [])
      setError('')
    } catch (err) {
      setError(err?.message || 'Unable to load immutable audit history.')
    } finally {
      setLoading(false)
    }
  }, [cameraFilter])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Reports & Audit History"
        subtitle="Immutable read-only operational audit trail scoped to your assigned cameras. Private user parameter overrides are excluded."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />
      {error && <div className="admin-alert error">{error}</div>}
      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <label className="cc-label" style={{ margin: 0 }}>
            Filter by Camera
            <select className="cc-input" value={cameraFilter} onChange={(e) => setCameraFilter(e.target.value)}>
              <option value="">All assigned cameras</option>
              {cameras.map((c) => <option key={c.id} value={c.id}>{c.camera_name} (ID {c.id})</option>)}
            </select>
          </label>
        </div>
      </div>
      {loading ? <div className="admin-loading">Loading audit history...</div> : (
        <DataTable
          columns={[
            { key: 'category', header: 'Category', render: (e) => <Badge tone="neutral">{e.category}</Badge> },
            { key: 'action', header: 'Action' },
            { key: 'actor', header: 'Actor' },
            { key: 'target', header: 'Target' },
            { key: 'result', header: 'Result', render: (e) => <Badge tone="success">{e.result}</Badge> },
            { key: 'timestamp', header: 'Timestamp', render: (e) => formatTimestamp(e.timestamp) },
          ]}
          rows={events}
          emptyTitle="No audit events found for your assigned cameras"
        />
      )}
    </div>
  )
}
