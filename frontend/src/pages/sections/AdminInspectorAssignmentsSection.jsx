import { useCallback, useEffect, useRef, useState } from 'react'
import { wsService } from '../../services/wsService'
import { Bus, Plus, RefreshCw, Route, Trash2 } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  Select,
} from '../../components/ui'
import {
  assignAdminInspectorBus,
  assignAdminInspectorRoute,
  getAdminFleetBuses,
  getAdminFleetRoutes,
  getAdminInspectorAssignments,
  revokeAdminInspectorBus,
  revokeAdminInspectorRoute,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function AdminInspectorAssignmentsSection({ onNavigate, setMessage, setError }) {
  const { formatTimestamp } = usePreferences()
  const [inspectors, setInspectors] = useState([])
  const [routes, setRoutes] = useState([])
  const [buses, setBuses] = useState([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)

  const [selectedInspectorId, setSelectedInspectorId] = useState('')
  const [selectedRoutePk, setSelectedRoutePk] = useState('')
  const [selectedBusPk, setSelectedBusPk] = useState('')

  const loadSeqRef = useRef(0)

  const load = useCallback(async ({ silent = false } = {}) => {
    const seq = ++loadSeqRef.current
    if (!silent) setLoading(true)
    try {
      const [assignRes, routeRes, busRes] = await Promise.all([
        getAdminInspectorAssignments(search),
        getAdminFleetRoutes({ status: 'active', limit: 200 }),
        getAdminFleetBuses({ limit: 200 }),
      ])
      if (seq !== loadSeqRef.current) return
      setInspectors(assignRes.inspectors || [])
      setRoutes(routeRes.routes || [])
      setBuses(busRes.buses || [])
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      if (!silent) setLoadError(err?.message || 'Unable to load Inspector assignments.')
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false)
    }
  }, [search])

  useEffect(() => {
    void load({ silent: false })
    let timer = null
    const schedule = () => {
      if (timer) return
      timer = window.setTimeout(() => { timer = null; void load({ silent: true }) }, 250)
    }
    const unsub = wsService.subscribe((env) => {
      const ev = env?.event || ''
      if (ev === 'ws.reconnected' || ev === 'inspector.assignment_changed' || ev === 'camera.assignment_changed' || ev === 'camera.permissions_updated' || ev === 'route.updated' || ev === 'bus.updated' || ev === 'user.updated') schedule()
    })
    return () => { if (timer) window.clearTimeout(timer); unsub() }
  }, [load])

  async function handleAssignRoute(e) {
    e.preventDefault()
    if (!selectedInspectorId || !selectedRoutePk) return
    setBusy(true)
    setError?.('')
    try {
      const res = await assignAdminInspectorRoute(Number(selectedInspectorId), Number(selectedRoutePk))
      setMessage?.(res.message || 'Route assigned.')
      setSelectedRoutePk('')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to assign route.')
    } finally {
      setBusy(false)
    }
  }

  async function handleAssignBus(e) {
    e.preventDefault()
    if (!selectedInspectorId || !selectedBusPk) return
    setBusy(true)
    setError?.('')
    try {
      const res = await assignAdminInspectorBus(Number(selectedInspectorId), Number(selectedBusPk))
      setMessage?.(res.message || 'Bus assigned.')
      setSelectedBusPk('')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to assign bus.')
    } finally {
      setBusy(false)
    }
  }

  async function handleRevokeRoute(userId, routePk) {
    setBusy(true)
    setError?.('')
    try {
      const res = await revokeAdminInspectorRoute(userId, routePk)
      setMessage?.(res.message || 'Route removed.')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to remove route assignment.')
    } finally {
      setBusy(false)
    }
  }

  async function handleRevokeBus(userId, busPk) {
    setBusy(true)
    setError?.('')
    try {
      const res = await revokeAdminInspectorBus(userId, busPk)
      setMessage?.(res.message || 'Bus removed.')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to remove bus assignment.')
    } finally {
      setBusy(false)
    }
  }

  const activeInspectors = inspectors.filter((u) => u.is_active)

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Inspector Assignments"
        subtitle="Manage outer Route and Bus access boundaries for Inspectors. Assign routes first, then buses, then cameras and individual parameter permissions."
        actions={
          <div className="cc-row-actions">
            <Button variant="secondary" size="sm" onClick={() => onNavigate?.('users-cameras')}>
              Camera Allocation
            </Button>
            <Button variant="secondary" size="sm" onClick={() => onNavigate?.('user-permissions')}>
              Parameter Permissions
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      <div className="cc-card cc-form">
        <h3>Assign Route or Bus</h3>
        <p className="cc-helper-text" style={{ marginTop: 0 }}>
          A bus with an active route can only be assigned after that route is assigned to the Inspector. Route changes fail closed automatically.
        </p>
        <div className="cc-inline-fields">
          <Select label="Inspector" value={selectedInspectorId} onChange={(e) => setSelectedInspectorId(e.target.value)}>
            <option value="">Select active Inspector</option>
            {activeInspectors.map((u) => (
              <option key={u.id} value={u.id}>{u.full_name} ({u.username})</option>
            ))}
          </Select>

          <form onSubmit={handleAssignRoute} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Select label="Active Route" value={selectedRoutePk} onChange={(e) => setSelectedRoutePk(e.target.value)} disabled={!selectedInspectorId}>
              <option value="">Choose route</option>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>{r.route_id}{r.route_name ? ` — ${r.route_name}` : ''}</option>
              ))}
            </Select>
            <Button variant="primary" size="sm" type="submit" disabled={!selectedInspectorId || !selectedRoutePk || busy}>
              <Route size={12} aria-hidden="true" /> Assign Route
            </Button>
          </form>

          <form onSubmit={handleAssignBus} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Select label="Bus" value={selectedBusPk} onChange={(e) => setSelectedBusPk(e.target.value)} disabled={!selectedInspectorId}>
              <option value="">Choose bus</option>
              {buses.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.bus_id}{b.current_route_id ? ` — ${b.current_route_id}` : ' (No route)'}
                </option>
              ))}
            </Select>
            <Button variant="primary" size="sm" type="submit" disabled={!selectedInspectorId || !selectedBusPk || busy}>
              <Bus size={12} aria-hidden="true" /> Assign Bus
            </Button>
          </form>
        </div>
      </div>

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search Inspectors" placeholder="Username or full name..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{inspectors.length} inspector(s)</span>
      </div>

      {loadError && <ErrorState title="Failed to load Inspector assignments" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading Inspector assignments..." />
      ) : (
        <DataTable
          columns={[
            { key: 'username', header: 'Inspector', render: (u) => <div><strong>{u.full_name}</strong><br /><small className="mono">{u.username}</small></div> },
            { key: 'is_active', header: 'Status', render: (u) => <Badge tone={u.is_active ? 'success' : 'error'}>{u.is_active ? 'Active' : 'Inactive'}</Badge> },
            {
              key: 'assigned_routes',
              header: 'Routes',
              render: (u) =>
                u.assigned_routes.length === 0 ? (
                  <span className="cc-helper-text">None</span>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {u.assigned_routes.map((r) => (
                      <Badge key={r.route_pk} tone="info">
                        {r.route_id}{' '}
                        <button
                          type="button"
                          aria-label={`Remove route ${r.route_id} from ${u.username}`}
                          disabled={busy}
                          onClick={() => {
                            if (!window.confirm(`Remove route ${r.route_id} from ${u.username}? This may revoke route-linked bus and camera access.`)) return
                            void handleRevokeRoute(u.id, r.route_pk)
                          }}
                          style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '0 0 0 4px', display: 'inline-flex', verticalAlign: 'middle' }}
                        >
                          <Trash2 size={10} aria-hidden="true" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                ),
            },
            {
              key: 'assigned_buses',
              header: 'Buses',
              render: (u) =>
                u.assigned_buses.length === 0 ? (
                  <span className="cc-helper-text">None</span>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {u.assigned_buses.map((b) => (
                      <Badge key={b.bus_pk} tone="success">
                        {b.bus_id}{' '}
                        <button
                          type="button"
                          aria-label={`Remove bus ${b.bus_id} from ${u.username}`}
                          disabled={busy}
                          onClick={() => {
                            if (!window.confirm(`Remove bus ${b.bus_id} from ${u.username}? This may revoke bus-linked camera access.`)) return
                            void handleRevokeBus(u.id, b.bus_pk)
                          }}
                          style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '0 0 0 4px', display: 'inline-flex', verticalAlign: 'middle' }}
                        >
                          <Trash2 size={10} aria-hidden="true" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                ),
            },
            {
              key: 'assigned_cameras',
              header: 'Cameras',
              render: (u) => (u.assigned_cameras.length ? u.assigned_cameras.map((c) => c.camera_name).join(', ') : 'None'),
            },
            { key: 'granted_parameter_permissions', header: 'Param Grants', numeric: true },
            {
              key: 'recent_history',
              header: 'Latest Activity',
              render: (u) => (u.recent_history?.[0] ? `${u.recent_history[0].action} · ${formatTimestamp(u.recent_history[0].created_at)}` : 'None'),
            },
            {
              key: 'quick',
              header: 'Quick Action',
              render: (u) => (
                <Button variant="secondary" size="sm" onClick={() => setSelectedInspectorId(String(u.id))}>
                  <Plus size={12} aria-hidden="true" /> Select
                </Button>
              ),
            },
          ]}
          rows={inspectors}
          emptyTitle="No Inspector accounts found"
          emptyDescription="Create or activate Inspector accounts in Inspector Management before assigning fleet scope."
        />
      )}
    </div>
  )
}
