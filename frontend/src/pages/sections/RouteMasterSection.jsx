import { useCallback, useEffect, useRef, useState } from 'react'
import { wsService } from '../../services/wsService'
import { History, Plus, RefreshCw } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  Select,
} from '../../components/ui'
import {
  createFleetRoute,
  getAdminFleetRouteBuses,
  getAdminFleetRouteHistory,
  getAdminFleetRoutes,
  getFleetRouteBuses,
  getFleetRouteHistory,
  getFleetRoutes,
  setFleetRouteStatus,
  updateFleetRoute,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

const EMPTY_FORM = {
  route_id: '',
  route_name: '',
  description: '',
  origin_location: '',
  destination_location: '',
}

export function RouteMasterSection({ readOnly = false, setMessage, setError }) {
  const { formatTimestamp } = usePreferences()
  const [routes, setRoutes] = useState([])
  const [total, setTotal] = useState(0)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [editing, setEditing] = useState(null)
  const [editForm, setEditForm] = useState(EMPTY_FORM)
  const [detailTarget, setDetailTarget] = useState(null)

  const loadSeqRef = useRef(0)

  const load = useCallback(async ({ silent = false } = {}) => {
    const seq = ++loadSeqRef.current
    if (!silent) setLoading(true)
    try {
      const res = readOnly
        ? await getAdminFleetRoutes({ search, status: statusFilter })
        : await getFleetRoutes({ search, status: statusFilter })
      if (seq !== loadSeqRef.current) return
      setRoutes(res.routes || [])
      setTotal(res.total ?? 0)
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      if (!silent) setLoadError(err?.message || 'Unable to load Route Master records.')
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false)
    }
  }, [readOnly, search, statusFilter])

  useEffect(() => {
    void load({ silent: false })
    let timer = null
    const schedule = () => {
      if (timer) return
      timer = window.setTimeout(() => { timer = null; void load({ silent: true }) }, 250)
    }
    const unsub = wsService.subscribe((env) => {
      if (env?.event === 'ws.reconnected' || env?.event === 'route.updated' || env?.event === 'bus.updated') schedule()
    })
    return () => { if (timer) window.clearTimeout(timer); unsub() }
  }, [load])

  async function handleCreate(e) {
    e.preventDefault()
    setBusy(true)
    setError?.('')
    try {
      const res = await createFleetRoute({
        route_id: form.route_id.trim(),
        route_name: form.route_name.trim() || null,
        description: form.description.trim() || null,
        origin_location: form.origin_location.trim() || null,
        destination_location: form.destination_location.trim() || null,
      })
      setMessage?.(res.message || 'Route created.')
      setForm(EMPTY_FORM)
      setShowCreate(false)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to create route.')
    } finally {
      setBusy(false)
    }
  }

  async function handleUpdate(e) {
    e.preventDefault()
    if (!editing) return
    setBusy(true)
    setError?.('')
    try {
      const res = await updateFleetRoute(editing.id, {
        route_name: editForm.route_name.trim() || null,
        description: editForm.description.trim() || null,
        origin_location: editForm.origin_location.trim() || null,
        destination_location: editForm.destination_location.trim() || null,
      })
      setMessage?.(res.message || 'Route updated.')
      setEditing(null)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update route.')
    } finally {
      setBusy(false)
    }
  }

  async function handleStatus(route, nextStatus) {
    setBusy(true)
    setError?.('')
    try {
      const res = await setFleetRouteStatus(route.id, nextStatus)
      setMessage?.(res.message || `Route status updated to ${nextStatus}.`)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update route status.')
    } finally {
      setBusy(false)
    }
  }

  async function openHistory(route) {
    setError?.('')
    try {
      const [busesRes, histRes] = await Promise.all(
        readOnly
          ? [getAdminFleetRouteBuses(route.id), getAdminFleetRouteHistory(route.id)]
          : [getFleetRouteBuses(route.id), getFleetRouteHistory(route.id)],
      )
      setDetailTarget({ route, buses: busesRes.buses || [], history: histRes.history || [] })
    } catch (err) {
      setError?.(err?.message || 'Unable to load route details.')
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title={readOnly ? 'Route Directory' : 'Route Master'}
        subtitle={
          readOnly
            ? 'Read-only view of unified Route ID / Agency ID master records managed by Super Admin. Assign routes to buses from Bus & Route Management.'
            : 'Manage unified Route ID / Agency ID master records used across buses and assignments.'
        }
        actions={
          <div className="cc-row-actions">
            {!readOnly && (
              <Button variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
                <Plus size={13} aria-hidden="true" />
                <span>{showCreate ? 'Close Form' : 'Create Route'}</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      {!readOnly && showCreate && (
        <form className="cc-card cc-form" onSubmit={handleCreate}>
          <h3>Create Route Master Record</h3>
          <p>Route ID represents both Route ID and Agency ID (single unified client identifier).</p>
          <div className="cc-inline-fields">
            <Input label="Route ID / Agency ID *" required maxLength={64} value={form.route_id} onChange={(e) => setForm((p) => ({ ...p, route_id: e.target.value }))} placeholder="Enter client Route ID" />
            <Input label="Route Name" maxLength={150} value={form.route_name} onChange={(e) => setForm((p) => ({ ...p, route_name: e.target.value }))} placeholder="Optional name" />
            <Input label="Origin" maxLength={150} value={form.origin_location} onChange={(e) => setForm((p) => ({ ...p, origin_location: e.target.value }))} />
            <Input label="Destination" maxLength={150} value={form.destination_location} onChange={(e) => setForm((p) => ({ ...p, destination_location: e.target.value }))} />
          </div>
          <label className="cc-label">
            Description
            <textarea className="cc-input" rows={2} maxLength={500} value={form.description} onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))} />
          </label>
          <div className="cc-form-actions">
            <Button variant="primary" size="sm" type="submit" disabled={busy}>Save Route</Button>
            <Button variant="secondary" size="sm" type="button" onClick={() => setShowCreate(false)}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search routes" placeholder="Route ID, name, origin, destination..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <Select label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="archived">Archived</option>
          </Select>
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{total} route(s)</span>
      </div>

      {loadError && (
        <ErrorState
          title="Failed to load routes"
          description={
            loadError.toLowerCase().includes('not found')
              ? 'Route Master API endpoint returned 404 (Not Found). Confirm the frontend proxy points to the current backend API (not an older container image).'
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
        <LoadingState message="Loading Route Master..." />
      ) : (
        <DataTable
          columns={[
            { key: 'route_id', header: 'Route / Agency ID', mono: true },
            { key: 'route_name', header: 'Name', render: (r) => r.route_name || '-' },
            { key: 'origin_location', header: 'Origin', render: (r) => r.origin_location || '-' },
            { key: 'destination_location', header: 'Destination', render: (r) => r.destination_location || '-' },
            { key: 'assigned_bus_count', header: 'Buses', numeric: true },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <Badge tone={r.status === 'active' ? 'success' : r.status === 'inactive' ? 'warning' : 'neutral'}>
                  {r.status}
                </Badge>
              ),
            },
            {
              key: 'actions',
              header: 'Actions',
              render: (r) => (
                <div className="cc-row-actions">
                  {!readOnly && (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setEditing(r)
                          setEditForm({
                            route_id: r.route_id,
                            route_name: r.route_name || '',
                            description: r.description || '',
                            origin_location: r.origin_location || '',
                            destination_location: r.destination_location || '',
                          })
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => void handleStatus(r, r.status === 'active' ? 'inactive' : 'active')}
                      >
                        {r.status === 'active' ? 'Deactivate' : 'Activate'}
                      </Button>
                    </>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => void openHistory(r)}>
                    <History size={12} aria-hidden="true" /> History
                  </Button>
                </div>
              ),
            },
          ]}
          rows={routes}
          emptyTitle="No routes registered"
          emptyDescription="Create your first Route Master entry using the client-provided Route / Agency ID."
        />
      )}

      <Dialog open={Boolean(editing)} title={editing ? `Edit Route: ${editing.route_id}` : 'Edit Route'} onClose={() => setEditing(null)} cancelLabel="Close">
        {editing && (
          <form className="cc-form" onSubmit={handleUpdate}>
            <Input label="Route Name" maxLength={150} value={editForm.route_name} onChange={(e) => setEditForm((p) => ({ ...p, route_name: e.target.value }))} />
            <Input label="Origin" maxLength={150} value={editForm.origin_location} onChange={(e) => setEditForm((p) => ({ ...p, origin_location: e.target.value }))} />
            <Input label="Destination" maxLength={150} value={editForm.destination_location} onChange={(e) => setEditForm((p) => ({ ...p, destination_location: e.target.value }))} />
            <label className="cc-label">
              Description
              <textarea className="cc-input" rows={2} maxLength={500} value={editForm.description} onChange={(e) => setEditForm((p) => ({ ...p, description: e.target.value }))} />
            </label>
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy}>Save Changes</Button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog open={Boolean(detailTarget)} title={detailTarget ? `Route ${detailTarget.route.route_id} — Buses & History` : 'Route Details'} onClose={() => setDetailTarget(null)} cancelLabel="Close">
        {detailTarget && (
          <div className="ui-section-stack">
            <h4>Currently Assigned Buses ({detailTarget.buses.length})</h4>
            <DataTable
              columns={[
                { key: 'bus_id', header: 'Bus ID', mono: true },
                { key: 'registration_number', header: 'Registration', render: (b) => b.registration_number || '-' },
                { key: 'status', header: 'Status' },
              ]}
              rows={detailTarget.buses}
              emptyTitle="No buses currently on this route"
            />
            <h4>Assignment History ({detailTarget.history.length})</h4>
            <DataTable
              columns={[
                { key: 'bus_id', header: 'Bus ID', mono: true },
                { key: 'route_id_snapshot', header: 'Route Snapshot', mono: true },
                { key: 'assigned_by_username', header: 'Actor', render: (h) => h.assigned_by_username || '-' },
                { key: 'effective_from', header: 'From', render: (h) => formatTimestamp(h.effective_from) },
                { key: 'effective_to', header: 'To', render: (h) => (h.effective_to ? formatTimestamp(h.effective_to) : 'Current') },
              ]}
              rows={detailTarget.history}
              emptyTitle="No route history records"
            />
          </div>
        )}
      </Dialog>
    </div>
  )
}
