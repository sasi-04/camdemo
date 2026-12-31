import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Eye, RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, DetailDrawer, FilterToolbar, PageHeader } from '../../components/ui'
import { getBusCameras } from './inspectorHelpers'

export function InspectorRoutesView({
  assignedRoutes = [],
  assignedBuses = [],
  cameras = [],
  selectedRoutePk = null,
  onClearSelectedRoute,
  onOpenBus,
  onRefresh,
  onNavigate,
}) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [detailRoute, setDetailRoute] = useState(null)

  useEffect(() => {
    if (selectedRoutePk == null) return
    const match = assignedRoutes.find((r) => String(r.route_pk) === String(selectedRoutePk))
    if (match) {
      setDetailRoute(match)
      onClearSelectedRoute?.()
    }
  }, [selectedRoutePk, assignedRoutes, onClearSelectedRoute])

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
        subtitle="Select an assigned route to inspect its buses, FEDS Camera, and other assigned cameras."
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
              header: 'Assignment Status',
              render: (r) => <Badge tone={r.status === 'active' ? 'success' : 'warning'}>{r.status}</Badge>,
            },
            {
              key: 'actions',
              header: 'Open Route',
              render: (r) => (
                <Button variant="secondary" size="sm" onClick={() => setDetailRoute(r)}>
                  <Eye size={12} aria-hidden="true" />
                  <span>Details</span>
                </Button>
              ),
            },
          ]}
          rows={filtered}
          keyField="route_pk"
          onRowClick={(r) => setDetailRoute(r)}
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
            <nav className="up-hierarchy-crumb" aria-label="Fleet hierarchy">
              <span>My Routes</span>
              <ChevronRight size={13} aria-hidden="true" />
              <strong className="mono">Route {detailRoute.route_id}</strong>
            </nav>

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
                { key: 'status', header: 'Bus Status', render: (b) => <Badge tone={b.status === 'ready' || b.status === 'active' ? 'success' : 'warning'}>{b.status}</Badge> },
                {
                  key: 'jetson_status',
                  header: 'Jetson Status',
                  render: (b) => b.jetson_device_id ? `${b.jetson_device_id} (${b.jetson_status || 'unknown'})` : 'Unassigned',
                },
                {
                  key: 'camera_count',
                  header: 'Assigned Cameras',
                  numeric: true,
                  render: (b) => getBusCameras(cameras, b).length,
                },
                {
                  key: 'feds_readiness',
                  header: 'FEDS Readiness',
                  render: (b) => b.feds_camera_name ? (
                    <Badge tone={b.feds_processing_status === 'processing_events_received' ? 'success' : 'info'}>
                      {b.feds_camera_name}
                    </Badge>
                  ) : (
                    <Badge tone="warning">FEDS camera not selected by Admin</Badge>
                  ),
                },
                {
                  key: 'open',
                  header: 'Open',
                  render: (b) => (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        setDetailRoute(null)
                        onOpenBus?.(b)
                      }}
                    >
                      Open Bus
                    </Button>
                  ),
                },
              ]}
              rows={detailBuses}
              keyField="bus_pk"
              onRowClick={(b) => {
                setDetailRoute(null)
                onOpenBus?.(b)
              }}
              emptyTitle="No assigned buses on this route"
              emptyDescription="Only buses explicitly assigned to you appear here."
            />
          </div>
        )}
      </DetailDrawer>
    </div>
  )
}
