import { useMemo, useState } from 'react'
import { Eye, RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, DetailDrawer, FilterToolbar, PageHeader } from '../../components/ui'

export function InspectorBusesView({
  assignedBuses = [],
  cameras = [],
  onRefresh,
  onNavigate,
}) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [detailBus, setDetailBus] = useState(null)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return assignedBuses.filter((b) => {
      if (statusFilter !== 'all' && b.status !== statusFilter) return false
      if (!q) return true
      return `${b.bus_id} ${b.current_route_id || ''} ${b.jetson_device_id || ''} ${b.feds_camera_name || ''}`.toLowerCase().includes(q)
    })
  }, [assignedBuses, search, statusFilter])

  const detailCameras = useMemo(() => {
    if (!detailBus) return []
    return cameras.filter(
      (c) => String(c.bus_pk ?? '') === String(detailBus.bus_pk ?? 'none')
        || (c.bus_id && String(c.bus_id) === String(detailBus.bus_id)),
    )
  }, [detailBus, cameras])

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="My Buses"
        subtitle="Read-only operational status for buses assigned to your account. Contact an Admin to change bus or device assignments."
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
        searchPlaceholder="Search bus ID, route, Jetson, or FEDS camera..."
        summaryText={`${filtered.length} bus(es)`}
        activeFilterCount={statusFilter !== 'all' ? 1 : 0}
        filters={
          <select
            className="cc-input cc-select"
            aria-label="Filter buses by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All statuses</option>
            <option value="ready">Ready</option>
            <option value="active">Active</option>
            <option value="configuring">Configuring</option>
            <option value="maintenance">Maintenance</option>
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
            { key: 'bus_id', header: 'Bus ID', render: (b) => <strong className="mono">{b.bus_id}</strong> },
            { key: 'current_route_id', header: 'Route', mono: true, render: (b) => b.current_route_id || 'Unassigned' },
            { key: 'status', header: 'Bus Status', render: (b) => <Badge tone={b.status === 'ready' || b.status === 'active' ? 'success' : 'warning'}>{b.status}</Badge> },
            { key: 'jetson_device_id', header: 'Jetson Status', render: (b) => b.jetson_device_id ? <span className="mono">{b.jetson_device_id}</span> : 'Unassigned' },
            { key: 'feds_camera_name', header: 'FEDS Camera', render: (b) => b.feds_camera_name || 'Not selected' },
            {
              key: 'feds_processing_status',
              header: 'Processing Readiness',
              render: (b) => (
                <Badge tone={b.feds_processing_status === 'processing_events_received' ? 'success' : 'warning'}>
                  {b.feds_processing_status === 'processing_events_received'
                    ? `Events Received (${b.processing_events_count ?? 0})`
                    : (b.feds_camera_name ? 'Awaiting Real Events' : 'Pending Selection')}
                </Badge>
              ),
            },
            {
              key: 'actions',
              header: 'Details',
              render: (b) => (
                <Button variant="secondary" size="sm" onClick={() => setDetailBus(b)}>
                  <Eye size={12} aria-hidden="true" />
                  <span>Details</span>
                </Button>
              ),
            },
          ]}
          rows={filtered}
          emptyTitle="No buses assigned"
          emptyDescription="Assigned buses within your authorized routes appear here."
        />
      </div>

      <DetailDrawer
        open={Boolean(detailBus)}
        title={detailBus ? `Bus ${detailBus.bus_id}` : 'Bus Details'}
        subtitle={detailBus ? `Route: ${detailBus.current_route_id || 'Unassigned'}` : ''}
        onClose={() => setDetailBus(null)}
        footer={
          <div className="cc-row-actions">
            <Button variant="secondary" size="sm" onClick={() => { setDetailBus(null); onNavigate?.('cameras') }}>
              View Cameras
            </Button>
            <Button variant="secondary" size="sm" onClick={() => { setDetailBus(null); onNavigate?.('feds-status') }}>
              FEDS Status
            </Button>
            <Button variant="primary" size="sm" onClick={() => setDetailBus(null)}>Close</Button>
          </div>
        }
      >
        {detailBus && (
          <div className="ui-section-stack">
            <div className="ui-detail-grid">
              <div className="ui-detail-item"><span>Bus ID</span><strong className="mono">{detailBus.bus_id}</strong></div>
              <div className="ui-detail-item"><span>Route</span><strong className="mono">{detailBus.current_route_id || 'Unassigned'}</strong></div>
              <div className="ui-detail-item"><span>Bus Status</span><Badge tone={detailBus.status === 'ready' || detailBus.status === 'active' ? 'success' : 'warning'}>{detailBus.status}</Badge></div>
              <div className="ui-detail-item"><span>Validator Status</span><strong>{detailBus.validator_status || 'missing'}</strong></div>
              <div className="ui-detail-item"><span>Jetson Device</span><strong className="mono">{detailBus.jetson_device_id || 'Unassigned'}</strong></div>
              <div className="ui-detail-item"><span>Selected FEDS Camera</span><strong>{detailBus.feds_camera_name || 'Not selected'}</strong></div>
            </div>

            <h4>Your Permitted Cameras on This Bus ({detailCameras.length})</h4>
            <DataTable
              columns={[
                { key: 'camera_name', header: 'Camera' },
                { key: 'is_online', header: 'Connection', render: (c) => <Badge tone={c.is_online ? 'success' : 'error'}>{c.is_online ? 'Online' : 'Offline'}</Badge> },
                { key: 'access', header: 'Access', render: (c) => (c.permission_summary?.edit_count || 0) > 0 ? 'View & Edit' : 'View only' },
              ]}
              rows={detailCameras}
              emptyTitle="No permitted cameras on this bus"
              emptyDescription="Only cameras explicitly assigned to your account appear here."
            />
          </div>
        )}
      </DetailDrawer>
    </div>
  )
}
