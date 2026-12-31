import { useMemo, useState } from 'react'
import { Eye, RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, DetailDrawer, FilterToolbar, PageHeader } from '../../components/ui'

export function InspectorRoutesView({
  assignedRoutes = [],
  assignedBuses = [],
  onRefresh,
  onNavigate,
}) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [detailRoute, setDetailRoute] = useState(null)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return assignedRoutes.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false
      if (!q) return true
      return `${r.route_id} ${r.route_name || ''} ${r.origin || ''} ${r.destination || ''}`.toLowerCase().includes(q)
    })
  }, [assignedRoutes, search, statusFilter])

  const detailBuses = useMemo(() => {
    if (!detailRoute) return []
    return assignedBuses.filter((b) => String(b.current_route_id || '') === String(detailRoute.route_id))
  }, [detailRoute, assignedBuses])

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="My Routes"
        subtitle="Read-only view of routes explicitly assigned to your Inspector account."
        actions={
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <FilterToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search route ID, name, origin, or destination..."
        summaryText={`${filtered.length} route(s)`}
        activeFilterCount={statusFilter !== 'all' ? 1 : 0}
        filters={
          <select
            className="cc-input cc-select"
            aria-label="Filter routes by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        }
        onResetFilters={() => {
          setSearch('')
          setStatusFilter('all')
        }}
      />

      <div className="cc-card">
        <DataTable
          columns={[
            { key: 'route_id', header: 'Route / Agency ID', render: (r) => <strong className="mono">{r.route_id}</strong> },
            { key: 'route_name', header: 'Route Name', render: (r) => r.route_name || '-' },
            { key: 'origin', header: 'Origin', render: (r) => r.origin || '-' },
            { key: 'destination', header: 'Destination', render: (r) => r.destination || '-' },
            {
              key: 'bus_count',
              header: 'Assigned Buses',
              numeric: true,
              render: (r) => assignedBuses.filter((b) => String(b.current_route_id || '') === String(r.route_id)).length,
            },
            {
              key: 'status',
              header: 'Status',
              render: (r) => <Badge tone={r.status === 'active' ? 'success' : 'warning'}>{r.status}</Badge>,
            },
            {
              key: 'actions',
              header: 'Details',
              render: (r) => (
                <Button variant="secondary" size="sm" onClick={() => setDetailRoute(r)}>
                  <Eye size={12} aria-hidden="true" />
                  <span>Details</span>
                </Button>
              ),
            },
          ]}
          rows={filtered}
          emptyTitle="No routes assigned"
          emptyDescription="Contact an Admin or Super Admin to assign a route to your Inspector account."
        />
      </div>

      <DetailDrawer
        open={Boolean(detailRoute)}
        title={detailRoute ? `Route ${detailRoute.route_id}` : 'Route Details'}
        subtitle={detailRoute?.route_name || 'Assigned route overview'}
        onClose={() => setDetailRoute(null)}
        footer={
          <div className="cc-row-actions">
            <Button variant="secondary" size="sm" onClick={() => { setDetailRoute(null); onNavigate?.('buses') }}>
              View My Buses
            </Button>
            <Button variant="primary" size="sm" onClick={() => setDetailRoute(null)}>Close</Button>
          </div>
        }
      >
        {detailRoute && (
          <div className="ui-section-stack">
            <div className="ui-detail-grid">
              <div className="ui-detail-item"><span>Route / Agency ID</span><strong className="mono">{detailRoute.route_id}</strong></div>
              <div className="ui-detail-item"><span>Status</span><Badge tone={detailRoute.status === 'active' ? 'success' : 'warning'}>{detailRoute.status}</Badge></div>
              <div className="ui-detail-item"><span>Origin</span><strong>{detailRoute.origin || '-'}</strong></div>
              <div className="ui-detail-item"><span>Destination</span><strong>{detailRoute.destination || '-'}</strong></div>
            </div>

            <h4>Your Assigned Buses on This Route ({detailBuses.length})</h4>
            <DataTable
              columns={[
                { key: 'bus_id', header: 'Bus ID', mono: true },
                { key: 'status', header: 'Status', render: (b) => <Badge tone={b.status === 'ready' || b.status === 'active' ? 'success' : 'warning'}>{b.status}</Badge> },
                { key: 'feds_camera_name', header: 'FEDS Camera', render: (b) => b.feds_camera_name || 'Not selected' },
              ]}
              rows={detailBuses}
              emptyTitle="No assigned buses on this route"
              emptyDescription="Only buses explicitly assigned to you appear here."
            />
          </div>
        )}
      </DetailDrawer>
    </div>
  )
}
