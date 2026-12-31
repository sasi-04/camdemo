import { useCallback, useEffect, useRef, useState } from 'react'
import { wsService } from '../../services/wsService'
import { Eye, Plus, RefreshCw } from 'lucide-react'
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
  createFleetBus,
  getAdminFleetBusDetail,
  getAdminFleetBuses,
  getAdminFleetRoutes,
  getFleetBusDetail,
  getFleetBuses,
  getFleetRoutes,
  reassignAdminBusRoute,
  reassignFleetBusRoute,
  setAdminBusStatus,
  setFleetBusStatus,
  updateFleetBus,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function BusManagementSection({ mode = 'super_admin', onNavigate = null, setMessage, setError }) {
  const isAdminMode = mode === 'admin'
  const { formatTimestamp } = usePreferences()
  const [buses, setBuses] = useState([])
  const [routes, setRoutes] = useState([])
  const [total, setTotal] = useState(0)
  const [search, setSearch] = useState('')
  const [routeFilter, setRouteFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState({ bus_id: '', registration_number: '', current_route_id: '' })
  const [routeTarget, setRouteTarget] = useState(null)
  const [nextRoutePk, setNextRoutePk] = useState('')
  const [routeReason, setRouteReason] = useState('')
  const [editTarget, setEditTarget] = useState(null)
  const [editReg, setEditReg] = useState('')
  const [detail, setDetail] = useState(null)

  const loadSeqRef = useRef(0)

  const load = useCallback(async ({ silent = false } = {}) => {
    const seq = ++loadSeqRef.current
    if (!silent) setLoading(true)
    try {
      const [busRes, routeRes] = await Promise.all(
        isAdminMode
          ? [getAdminFleetBuses({ search, route_pk: routeFilter, status: statusFilter }), getAdminFleetRoutes({ limit: 200 })]
          : [getFleetBuses({ search, route_pk: routeFilter, status: statusFilter }), getFleetRoutes({ limit: 200 })],
      )
      if (seq !== loadSeqRef.current) return
      setBuses(busRes.buses || [])
      setTotal(busRes.total ?? 0)
      setRoutes(routeRes.routes || [])
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      if (!silent) setLoadError(err?.message || 'Unable to load buses.')
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false)
    }
  }, [isAdminMode, search, routeFilter, statusFilter])

  useEffect(() => {
    void load({ silent: false })
    let timer = null
    const schedule = () => {
      if (timer) return
      timer = window.setTimeout(() => { timer = null; void load({ silent: true }) }, 250)
    }
    const unsub = wsService.subscribe((env) => {
      const ev = env?.event || ''
      if (ev === 'ws.reconnected' || ev === 'bus.updated' || ev === 'route.updated' || ev === 'validator.updated' || ev === 'jetson.updated' || ev === 'feds.selection.updated' || ev === 'camera.bus_assigned') schedule()
    })
    return () => { if (timer) window.clearTimeout(timer); unsub() }
  }, [load])

  const activeRoutes = routes.filter((r) => r.status === 'active')

  async function handleCreate(e) {
    e.preventDefault()
    setBusy(true)
    setError?.('')
    try {
      const res = await createFleetBus({
        bus_id: form.bus_id.trim(),
        registration_number: form.registration_number.trim() || null,
        current_route_id: form.current_route_id ? Number(form.current_route_id) : null,
      })
      setMessage?.(res.message || 'Bus registered.')
      setForm({ bus_id: '', registration_number: '', current_route_id: '' })
      setShowCreate(false)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to register bus.')
    } finally {
      setBusy(false)
    }
  }

  async function handleEdit(e) {
    e.preventDefault()
    if (!editTarget) return
    setBusy(true)
    setError?.('')
    try {
      const res = await updateFleetBus(editTarget.id, { registration_number: editReg.trim() || null })
      setMessage?.(res.message || 'Bus updated.')
      setEditTarget(null)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update bus.')
    } finally {
      setBusy(false)
    }
  }

  async function handleReassignRoute(e) {
    e.preventDefault()
    if (!routeTarget) return
    setBusy(true)
    setError?.('')
    try {
      const res = isAdminMode
        ? await reassignAdminBusRoute(routeTarget.id, nextRoutePk, routeReason.trim())
        : await reassignFleetBusRoute(routeTarget.id, nextRoutePk, routeReason.trim())
      setMessage?.(res.message || 'Bus route updated.')
      setRouteTarget(null)
      setRouteReason('')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to change route assignment.')
    } finally {
      setBusy(false)
    }
  }

  async function handleStatusChange(bus, nextStatus) {
    setBusy(true)
    setError?.('')
    try {
      const res = isAdminMode
        ? await setAdminBusStatus(bus.id, nextStatus)
        : await setFleetBusStatus(bus.id, nextStatus)
      setMessage?.(res.message || `Bus moved to ${nextStatus}.`)
      await load()
      if (detail?.id === bus.id) {
        const refreshed = isAdminMode
          ? await getAdminFleetBusDetail(bus.id)
          : await getFleetBusDetail(bus.id)
        setDetail(refreshed)
      }
    } catch (err) {
      setError?.(err?.message || 'Unable to update bus status.')
    } finally {
      setBusy(false)
    }
  }

  async function openDetail(bus) {
    setError?.('')
    try {
      const data = isAdminMode
        ? await getAdminFleetBusDetail(bus.id)
        : await getFleetBusDetail(bus.id)
      setDetail(data)
    } catch (err) {
      setError?.(err?.message || 'Unable to load bus overview.')
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title={isAdminMode ? 'Bus & Route Management' : 'Bus Management'}
        subtitle={
          isAdminMode
            ? 'Inspect permanent buses, reassign active Route Master entries, review validator/Jetson pairings, and transition bus readiness status. Bus registration is owned by Super Admin.'
            : 'Manage permanent Bus IDs, route assignments, readiness checks, hardware links, and FEDS camera selections.'
        }
        actions={
          <div className="cc-row-actions">
            {!isAdminMode && (
              <Button variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
                <Plus size={13} aria-hidden="true" />
                <span>{showCreate ? 'Close Form' : 'Register Bus'}</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      {!isAdminMode && showCreate && (
        <form className="cc-card cc-form" onSubmit={handleCreate}>
          <h3>Register New Bus</h3>
          <p>Bus ID is permanent and never changes when routes are reassigned. New buses start in <strong>configuring</strong> status.</p>
          <div className="cc-inline-fields">
            <Input label="Permanent Bus ID *" required maxLength={32} value={form.bus_id} onChange={(e) => setForm((p) => ({ ...p, bus_id: e.target.value }))} placeholder="Enter permanent Bus ID" />
            <Input label="Registration Number" maxLength={64} value={form.registration_number} onChange={(e) => setForm((p) => ({ ...p, registration_number: e.target.value }))} placeholder="Optional plate/fleet number" />
            <Select label="Initial Route" value={form.current_route_id} onChange={(e) => setForm((p) => ({ ...p, current_route_id: e.target.value }))}>
              <option value="">Unassigned (Depot)</option>
              {activeRoutes.map((r) => (
                <option key={r.id} value={r.id}>{r.route_id}{r.route_name ? ` — ${r.route_name}` : ''}</option>
              ))}
            </Select>
          </div>
          <div className="cc-form-actions">
            <Button variant="primary" size="sm" type="submit" disabled={busy}>Register Bus</Button>
            <Button variant="secondary" size="sm" type="button" onClick={() => setShowCreate(false)}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search buses" placeholder="Bus ID or registration..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <Select label="Filter by Route" value={routeFilter} onChange={(e) => setRouteFilter(e.target.value)}>
            <option value="">All routes</option>
            {routes.map((r) => (
              <option key={r.id} value={r.id}>{r.route_id}{r.route_name ? ` — ${r.route_name}` : ''}</option>
            ))}
          </Select>
          <Select label="Filter by Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All statuses</option>
            <option value="configuring">Configuring</option>
            <option value="ready">Ready</option>
            <option value="active">Active</option>
            <option value="maintenance">Maintenance</option>
            <option value="inactive">Inactive</option>
            <option value="retired">Retired</option>
          </Select>
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{total} bus(es)</span>
      </div>

      {loadError && (
        <ErrorState
          title="Failed to load buses"
          description={
            loadError.toLowerCase().includes('not found')
              ? 'Bus Management API endpoint returned 404 (Not Found). Confirm the frontend proxy points to the current backend API (not an older container image).'
              : loadError
          }
          action={
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Retry</span>
            </Button>
          }
        />
      )}
      {loading ? (
        <LoadingState message="Loading buses..." />
      ) : (
        <DataTable
          columns={[
            {
              key: 'bus_id',
              header: 'Bus / Reg',
              render: (b) => (
                <div>
                  <strong className="mono">{b.bus_id}</strong>
                  <br />
                  <small className="cc-helper-text" style={{ margin: 0 }}>{b.registration_number || 'No reg'}</small>
                </div>
              ),
            },
            { key: 'current_route_id', header: 'Route', mono: true, render: (b) => b.current_route_id || 'Unassigned' },
            {
              key: 'devices',
              header: 'Validator / Jetson',
              render: (b) => (
                <div>
                  <small className="mono" style={{ display: 'block' }}>{b.validator?.mac_address || 'Validator: Missing'}</small>
                  <small className="mono cc-helper-text" style={{ margin: 0 }}>{b.jetson?.jetson_device_id || 'Jetson: Missing'}</small>
                </div>
              ),
            },
            {
              key: 'cameras_feds',
              header: 'Cameras / FEDS',
              render: (b) => (
                <div>
                  <strong>{b.active_camera_count}/{b.camera_count} active</strong>
                  <br />
                  <small className="cc-helper-text" style={{ margin: 0 }}>{b.selected_feds_camera?.camera_name || 'No FEDS cam'}</small>
                </div>
              ),
            },
            {
              key: 'readiness',
              header: 'Readiness',
              render: (b) => (
                <Badge tone={b.readiness?.ready ? 'success' : 'warning'}>
                  {b.readiness?.ready ? 'Ready' : `${b.readiness?.missing?.length || 0} missing`}
                </Badge>
              ),
            },
            {
              key: 'status',
              header: 'Status',
              render: (b) => (
                <Badge tone={b.status === 'active' || b.status === 'ready' ? 'success' : b.status === 'configuring' ? 'warning' : 'neutral'}>
                  {b.status}
                </Badge>
              ),
            },
            {
              key: 'actions',
              header: 'Actions',
              render: (b) => (
                <div className="cc-row-actions" style={{ flexWrap: 'wrap', gap: 4 }}>
                  <Button variant="secondary" size="sm" onClick={() => void openDetail(b)}>
                    <Eye size={12} aria-hidden="true" /> Overview
                  </Button>
                  {!isAdminMode && (
                    <Button variant="secondary" size="sm" onClick={() => { setEditTarget(b); setEditReg(b.registration_number || '') }}>
                      Edit
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => { setRouteTarget(b); setNextRoutePk(b.current_route_pk ? String(b.current_route_pk) : '') }}>
                    Route
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleStatusChange(b, b.status === 'active' ? 'inactive' : b.status === 'ready' ? 'active' : 'ready')}
                  >
                    {b.status === 'active' ? 'Deactivate' : b.status === 'ready' ? 'Activate' : 'Mark Ready'}
                  </Button>
                </div>
              ),
            },
          ]}
          rows={buses}
          emptyTitle="No buses registered"
          emptyDescription="Register your first bus using its permanent Bus ID."
        />
      )}

      <Dialog open={Boolean(editTarget)} title={editTarget ? `Edit Bus ${editTarget.bus_id}` : 'Edit Bus'} onClose={() => setEditTarget(null)} cancelLabel="Close">
        {editTarget && (
          <form className="cc-form" onSubmit={handleEdit}>
            <Input label="Registration Number" maxLength={64} value={editReg} onChange={(e) => setEditReg(e.target.value)} />
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy}>Save Changes</Button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog open={Boolean(routeTarget)} title={routeTarget ? `Assign Route — Bus ${routeTarget.bus_id}` : 'Assign Route'} onClose={() => setRouteTarget(null)} cancelLabel="Close">
        {routeTarget && (
          <form className="cc-form" onSubmit={handleReassignRoute}>
            <Select label="Select Active Route" value={nextRoutePk} onChange={(e) => setNextRoutePk(e.target.value)}>
              <option value="">Unassigned (Depot)</option>
              {activeRoutes.map((r) => (
                <option key={r.id} value={r.id}>{r.route_id}{r.route_name ? ` — ${r.route_name}` : ''}</option>
              ))}
            </Select>
            <Input label="Reason (optional)" maxLength={255} value={routeReason} onChange={(e) => setRouteReason(e.target.value)} />
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy}>Update Route</Button>
            </div>
          </form>
        )}
      </Dialog>

      <DetailDrawer
        open={Boolean(detail)}
        title={detail ? `Bus ${detail.bus_id}` : 'Bus Details'}
        subtitle={detail ? `${detail.registration_number || 'No registration'} · Route: ${detail.current_route_id || 'Unassigned'}` : ''}
        onClose={() => setDetail(null)}
        footer={
          <div className="cc-row-actions">
            {onNavigate && detail && (
              <>
                <Button variant="secondary" size="sm" onClick={() => { setDetail(null); onNavigate('cameras') }}>
                  Manage Cameras
                </Button>
                <Button variant="secondary" size="sm" onClick={() => { setDetail(null); onNavigate(isAdminMode ? 'admin-feds-selections' : 'feds-selections') }}>
                  FEDS Selection
                </Button>
              </>
            )}
            <Button variant="primary" size="sm" onClick={() => setDetail(null)}>Close</Button>
          </div>
        }
      >
        {detail && (
          <div className="ui-section-stack">
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Badge tone={detail.status === 'active' || detail.status === 'ready' ? 'success' : detail.status === 'configuring' ? 'warning' : 'neutral'}>
                {detail.status}
              </Badge>
              <Badge tone={detail.readiness?.ready ? 'success' : 'warning'}>
                {detail.readiness?.ready ? 'Processing Ready' : `${detail.readiness?.missing?.length || 0} Readiness Item(s) Missing`}
              </Badge>
            </div>

            <div className="ui-detail-grid">
              <div className="ui-detail-item"><span>Permanent Bus ID</span><strong className="mono">{detail.bus_id}</strong></div>
              <div className="ui-detail-item"><span>Registration</span><strong>{detail.registration_number || '-'}</strong></div>
              <div className="ui-detail-item">
                <span>Current Route</span>
                <strong className="mono">{detail.current_route_id || 'Unassigned'}</strong>
                {onNavigate && (
                  <Button variant="ghost" size="sm" onClick={() => { setDetail(null); onNavigate(isAdminMode ? 'admin-routes' : 'routes') }}>
                    Open Routes
                  </Button>
                )}
              </div>
              <div className="ui-detail-item">
                <span>Validator MAC</span>
                <strong className="mono">{detail.validator?.mac_address || 'Not assigned'}</strong>
                {onNavigate && (
                  <Button variant="ghost" size="sm" onClick={() => { setDetail(null); onNavigate(isAdminMode ? 'admin-validators' : 'validators') }}>
                    Open Validators
                  </Button>
                )}
              </div>
              <div className="ui-detail-item">
                <span>Assigned Jetson</span>
                <strong className="mono">{detail.jetson?.jetson_device_id || 'Not assigned'}</strong>
                {onNavigate && (
                  <Button variant="ghost" size="sm" onClick={() => { setDetail(null); onNavigate(isAdminMode ? 'admin-jetsons' : 'jetsons') }}>
                    Open Jetson Devices
                  </Button>
                )}
              </div>
              <div className="ui-detail-item">
                <span>Selected FEDS Camera</span>
                <strong>{detail.selected_feds_camera?.camera_name || 'None selected'}</strong>
              </div>
            </div>

            {!detail.readiness?.ready && (
              <div className="admin-alert error">
                Missing readiness items: {(detail.readiness?.missing || []).join(', ')}
              </div>
            )}

            <h4>Cameras ({detail.cameras?.length || 0})</h4>
            <DataTable
              columns={[
                { key: 'camera_name', header: 'Camera' },
                { key: 'source_type', header: 'Type' },
                { key: 'lifecycle_status', header: 'Lifecycle' },
                { key: 'is_selected_feds', header: 'FEDS', render: (c) => (c.is_selected_feds ? <Badge tone="success">Selected</Badge> : '-') },
              ]}
              rows={detail.cameras || []}
              emptyTitle="No cameras attached"
              emptyDescription="Attach cameras through Camera Management without creating duplicate bus records."
            />

            <h4>Route History</h4>
            <DataTable
              columns={[
                { key: 'route_id_snapshot', header: 'Route ID', mono: true, render: (r) => r.route_id_snapshot || 'Unassigned' },
                { key: 'assigned_by_username', header: 'By', render: (r) => r.assigned_by_username || '-' },
                { key: 'effective_from', header: 'From', render: (r) => formatTimestamp(r.effective_from) },
                { key: 'effective_to', header: 'To', render: (r) => (r.effective_to ? formatTimestamp(r.effective_to) : 'Current') },
              ]}
              rows={detail.route_history || []}
              emptyTitle="No route history"
            />

            <h4>FEDS Camera Selection History</h4>
            <DataTable
              columns={[
                { key: 'selected_camera_name_snapshot', header: 'Selected Camera' },
                { key: 'previous_camera_name_snapshot', header: 'Previous Camera', render: (h) => h.previous_camera_name_snapshot || '-' },
                { key: 'effective_from', header: 'From', render: (h) => formatTimestamp(h.effective_from) },
                { key: 'effective_to', header: 'To', render: (h) => (h.effective_to ? formatTimestamp(h.effective_to) : 'Current') },
              ]}
              rows={detail.feds_selection_history || []}
              emptyTitle="No selection history"
            />
          </div>
        )}
      </DetailDrawer>
    </div>
  )
}
