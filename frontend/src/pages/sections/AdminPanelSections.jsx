import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  Camera,
  CheckCircle2,
  Eye,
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
  createAdminManagedUser,
  deleteAdminManagedUser,
  getAdminAuditHistory,
  getAdminOverview,
  getAdminUserActivity,
  getCameraActiveViewers,
  setAdminCameraActive,
  setAdminManagedUserActive,
  updateAdminCamera,
  updateAdminManagedUser,
  verifyAdminCamera,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

function formatHeartbeat(ts) {
  if (!ts) return 'Never'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleTimeString()
}

export function AdminOverviewSection({ onNavigate, onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [overview, setOverview] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true)
    try {
      const data = await getAdminOverview()
      setOverview(data)
      setError('')
    } catch (err) {
      if (!silent) setError(err?.message || 'Unable to load Admin overview.')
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

  const kpis = [
    { label: 'Total Assigned Cameras', value: overview?.total_assigned_cameras ?? 0, nav: 'cameras', tone: 'default' },
    { label: 'Online Cameras', value: overview?.online_cameras ?? 0, nav: 'live-cameras', tone: (overview?.online_cameras ?? 0) > 0 ? 'success' : 'default' },
    { label: 'Offline Cameras', value: overview?.offline_cameras ?? 0, nav: 'live-cameras', tone: (overview?.offline_cameras ?? 0) > 0 ? 'warning' : 'default' },
    { label: 'Active Streams', value: overview?.active_streams ?? 0, nav: 'live-cameras', tone: (overview?.active_streams ?? 0) > 0 ? 'success' : 'default' },
    { label: 'Pending Verification', value: overview?.pending_verification_cameras ?? 0, nav: 'cameras', tone: (overview?.pending_verification_cameras ?? 0) > 0 ? 'warning' : 'default' },
    { label: 'Managed Users', value: overview?.total_managed_users ?? 0, nav: 'users', tone: 'default' },
    { label: 'Active Users', value: overview?.active_users ?? 0, nav: 'users', tone: 'default' },
    { label: 'Cameras Being Viewed', value: overview?.cameras_being_viewed ?? 0, nav: 'live-cameras', tone: 'default' },
    { label: 'Connection Failures', value: overview?.connection_failures ?? 0, nav: 'alerts', tone: (overview?.connection_failures ?? 0) > 0 ? 'error' : 'default' },
    { label: 'Active Alerts', value: overview?.active_alert_count ?? 0, nav: 'alerts', tone: (overview?.active_alert_count ?? 0) > 0 ? 'error' : 'success' },
  ]

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Operations Overview"
        subtitle="Real-time operational metrics across all registered cameras and managed Normal Users."
        actions={
          <Button variant="secondary" size="sm" onClick={() => { void load({ silent: false }); onRefresh?.() }}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      {error && <div className="admin-alert error">{error}</div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <StatusIndicator
          tone={overview?.agent_connected ? 'success' : 'warning'}
          label={overview?.agent_connected ? 'Camera Agent Connected' : 'Camera Agent Offline'}
        />
      </div>

      {loading && !overview ? (
        <div className="admin-loading">Loading scoped operations metrics...</div>
      ) : (
        <div className="ui-kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(195px, 1fr))' }}>
          {kpis.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => onNavigate?.(item.nav)}
              style={{ all: 'unset', cursor: 'pointer', display: 'block' }}
            >
              <MetricCard label={item.label} value={item.value} tone={item.tone} />
            </button>
          ))}
        </div>
      )}

      <SectionHeading
        title="Recent Scoped Alerts"
        subtitle="Operational alerts limited to your assigned cameras and agents."
      />
      {(overview?.recent_alerts || []).length === 0 ? (
        <p className="empty-message">No active alerts for your assigned scope.</p>
      ) : (
        <DataTable
          columns={[
            { key: 'severity', header: 'Severity', render: (a) => <Badge tone={a.severity === 'critical' ? 'error' : 'warning'}>{a.severity || 'warning'}</Badge> },
            { key: 'title', header: 'Alert' },
            { key: 'message', header: 'Detail' },
            { key: 'timestamp', header: 'Time', render: (a) => formatTimestamp(a.timestamp || a.created_at) },
          ]}
          rows={overview.recent_alerts}
          emptyTitle="No active alerts"
        />
      )}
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

export function AdminUserManagementSection({ users = [], onRefresh, onNavigate, setMessage, setError }) {
  const { formatTimestamp } = usePreferences()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState({ username: '', password: '', full_name: '', phone_number: '', age: '25' })
  const [editing, setEditing] = useState(null)
  const [editForm, setEditForm] = useState({ full_name: '', phone_number: '', age: '', password: '' })
  const [activityTarget, setActivityTarget] = useState(null)
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState(null)
  const [busy, setBusy] = useState(false)

  const managedUsers = useMemo(() => {
    const q = search.trim().toLowerCase()
    return users
      .filter((u) => u.role === 'user')
      .filter((u) => (statusFilter === 'active' ? u.is_active !== false : statusFilter === 'inactive' ? u.is_active === false : true))
      .filter((u) => !q || `${u.username} ${u.full_name} ${u.phone_number}`.toLowerCase().includes(q))
  }, [users, search, statusFilter])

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

  async function handleDeleteUser(user) {
    setBusy(true)
    setError?.('')
    try {
      const res = await deleteAdminManagedUser(user.id)
      setConfirmDeleteUserId(null)
      setMessage?.(res.message || `User '${user.username}' deleted successfully.`)
      await onRefresh?.()
    } catch (err) {
      setError?.(err?.message || 'Unable to delete user.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="User Management"
        subtitle="Manage Normal User accounts only. Admin and Super Admin accounts are strictly isolated and cannot be modified here."
        actions={
          <>
            <Button variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
              <UserPlus size={13} aria-hidden="true" />
              <span>{showCreate ? 'Close Form' : 'Create Normal User'}</span>
            </Button>
            <Button variant="secondary" size="sm" onClick={() => onRefresh?.()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </>
        }
      />

      {showCreate && (
        <div className="cc-card">
          <h3>Create Normal User Account</h3>
          <p>Role is permanently enforced as <strong>USER</strong> by the backend.</p>
          <form className="cc-form" onSubmit={handleCreate}>
            <div className="cc-inline-fields">
              <label className="cc-label">Username<input className="cc-input" required minLength={3} maxLength={50} value={form.username} onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))} /></label>
              <label className="cc-label">Password<input className="cc-input" type="password" required minLength={6} value={form.password} onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))} /></label>
              <label className="cc-label">Full Name<input className="cc-input" required minLength={2} value={form.full_name} onChange={(e) => setForm((p) => ({ ...p, full_name: e.target.value }))} /></label>
              <label className="cc-label">Phone Number<input className="cc-input" required minLength={7} value={form.phone_number} onChange={(e) => setForm((p) => ({ ...p, phone_number: e.target.value }))} /></label>
              <label className="cc-label">Age<input className="cc-input" type="number" required min={1} max={120} value={form.age} onChange={(e) => setForm((p) => ({ ...p, age: e.target.value }))} /></label>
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
          { key: 'is_active', header: 'Status', render: (u) => <Badge tone={u.is_active !== false ? 'success' : 'error'}>{u.is_active !== false ? 'Active' : 'Inactive'}</Badge> },
          {
            key: 'actions',
            header: 'Actions',
            render: (u) => (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <Button variant="secondary" size="sm" onClick={() => { setEditing(u); setEditForm({ full_name: u.full_name || '', phone_number: u.phone_number || '', age: String(u.age ?? ''), password: '' }) }}>Edit</Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggleActive(u)}>{u.is_active !== false ? 'Deactivate' : 'Activate'}</Button>
                <Button variant="secondary" size="sm" onClick={() => void openActivity(u)}><Activity size={12} aria-hidden="true" /> Activity</Button>
                <Button variant="secondary" size="sm" onClick={() => onNavigate?.('users-cameras')}><Users size={12} aria-hidden="true" /> Cameras</Button>
                {confirmDeleteUserId === u.id ? (
                  <>
                    <Button variant="danger" size="sm" disabled={busy} onClick={() => void handleDeleteUser(u)}>Confirm Delete</Button>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirmDeleteUserId(null)}>Cancel</Button>
                  </>
                ) : (
                  <Button variant="danger" size="sm" disabled={busy} onClick={() => setConfirmDeleteUserId(u.id)}>Delete</Button>
                )}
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
            <label className="cc-label">Full Name<input className="cc-input" required minLength={2} value={editForm.full_name} onChange={(e) => setEditForm((p) => ({ ...p, full_name: e.target.value }))} /></label>
            <label className="cc-label">Phone<input className="cc-input" required minLength={7} value={editForm.phone_number} onChange={(e) => setEditForm((p) => ({ ...p, phone_number: e.target.value }))} /></label>
            <label className="cc-label">Age<input className="cc-input" type="number" required min={1} max={120} value={editForm.age} onChange={(e) => setEditForm((p) => ({ ...p, age: e.target.value }))} /></label>
            <label className="cc-label">Reset Password (optional)<input className="cc-input" type="password" minLength={6} placeholder="Leave blank to keep current password" value={editForm.password} onChange={(e) => setEditForm((p) => ({ ...p, password: e.target.value }))} /></label>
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
