import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
} from '../../components/ui'
import { getInspectorAssignmentsOverview } from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function InspectorAssignmentsSection() {
  const { formatTimestamp } = usePreferences()
  const [inspectors, setInspectors] = useState([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getInspectorAssignmentsOverview(search)
      setInspectors(res.inspectors || [])
      setLoadError('')
    } catch (err) {
      setLoadError(err?.message || 'Unable to load Inspector fleet assignments.')
    } finally {
      setLoading(false)
    }
  }, [search])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Inspector Assignments"
        subtitle="Platform-wide read-only overview of Inspector route, bus, and camera scope plus granted parameter permissions."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search Inspectors" placeholder="Username or full name..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{inspectors.length} inspector(s)</span>
      </div>

      {loadError && <ErrorState title="Failed to load assignments" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading Inspector assignments..." />
      ) : (
        <DataTable
          columns={[
            { key: 'username', header: 'Inspector', render: (u) => <div><strong>{u.full_name}</strong><br /><small className="mono">{u.username}</small></div> },
            { key: 'is_active', header: 'Status', render: (u) => <Badge tone={u.is_active ? 'success' : 'error'}>{u.is_active ? 'Active' : 'Inactive'}</Badge> },
            { key: 'assigned_routes', header: 'Assigned Routes', render: (u) => u.assigned_routes.length ? u.assigned_routes.map((r) => `${r.route_id} (${r.status})`).join(', ') : 'None' },
            { key: 'assigned_buses', header: 'Assigned Buses', render: (u) => u.assigned_buses.length ? u.assigned_buses.map((b) => `${b.bus_id} (${b.status})`).join(', ') : 'None' },
            { key: 'assigned_cameras', header: 'Assigned Cameras', render: (u) => u.assigned_cameras.length ? u.assigned_cameras.map((c) => `${c.camera_name} (${c.status})`).join(', ') : 'None' },
            { key: 'granted_parameter_permissions', header: 'Param Grants', numeric: true },
            {
              key: 'recent_history',
              header: 'Latest Activity',
              render: (u) => (u.recent_history?.[0] ? `${u.recent_history[0].action} · ${formatTimestamp(u.recent_history[0].created_at)}` : 'None'),
            },
          ]}
          rows={inspectors}
          emptyTitle="No Inspector accounts found"
          emptyDescription="Inspector fleet assignments appear here once accounts and scopes are configured."
        />
      )}
    </div>
  )
}
