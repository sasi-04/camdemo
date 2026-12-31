import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ChevronRight, Eye, RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, DetailDrawer, FilterToolbar, PageHeader } from '../../components/ui'
import { InspectorCameraCard } from './InspectorCameraCard'
import { getBusCameras, partitionBusCameras } from './inspectorHelpers'

export function InspectorBusesView({
  assignedRoutes = [],
  assignedBuses = [],
  cameras = [],
  streamMap = {},
  token = '',
  selectedBusPk = null,
  onClearSelectedBus,
  onOpenRoute,
  onSelectCamera,
  onViewCameraParameters,
  onRefresh,
  onNavigate,
}) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [detailBus, setDetailBus] = useState(null)

  useEffect(() => {
    if (selectedBusPk == null) return
    const match = assignedBuses.find((b) => String(b.bus_pk) === String(selectedBusPk))
    if (match) {
      setDetailBus(match)
      onClearSelectedBus?.()
    }
  }, [selectedBusPk, assignedBuses, onClearSelectedBus])

  const routeByCode = useMemo(
    () => new Map(assignedRoutes.map((r) => [String(r.route_id), r])),
    [assignedRoutes],
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return assignedBuses.filter((b) => {
      if (statusFilter !== 'all' && b.status !== statusFilter) return false
      if (!q) return true
      return `${b.bus_id} ${b.current_route_id || ''} ${b.jetson_device_id || ''} ${b.feds_camera_name || ''}`.toLowerCase().includes(q)
    })
  }, [assignedBuses, search, statusFilter])

  const busCameraGroups = useMemo(
    () => partitionBusCameras(cameras, detailBus),
    [detailBus, cameras],
  )

  const detailRouteObj = detailBus?.current_route_id
    ? routeByCode.get(String(detailBus.current_route_id)) || null
    : null

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="My Buses"
        subtitle="Open any assigned bus to view its FEDS Camera first, followed by other cameras assigned to your account."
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
            {
              key: 'jetson_device_id',
              header: 'Jetson Status',
              render: (b) => b.jetson_device_id ? <span className="mono">{b.jetson_device_id}</span> : 'Unassigned',
            },
            {
              key: 'assigned_cam_count',
              header: 'Assigned Cameras',
              numeric: true,
              render: (b) => getBusCameras(cameras, b).length,
            },
            {
              key: 'feds_camera_name',
              header: 'FEDS Camera',
              render: (b) => b.feds_camera_name || (
                <span style={{ color: 'var(--status-warning)', fontWeight: 500 }}>
                  FEDS camera not selected by Admin
                </span>
              ),
            },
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
          keyField="bus_pk"
          onRowClick={(b) => setDetailBus(b)}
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
            <nav className="up-hierarchy-crumb" aria-label="Fleet hierarchy">
              {detailRouteObj ? (
                <button
                  type="button"
                  className="up-crumb-btn"
                  onClick={() => {
                    setDetailBus(null)
                    onOpenRoute?.(detailRouteObj)
                  }}
                >
                  Route {detailRouteObj.route_id}
                </button>
              ) : (
                <span>Route {detailBus.current_route_id || 'Unassigned'}</span>
              )}
              <ChevronRight size={13} aria-hidden="true" />
              <strong className="mono">Bus {detailBus.bus_id}</strong>
            </nav>

            <div className="ui-detail-grid">
              <div className="ui-detail-item"><span>Bus ID</span><strong className="mono">{detailBus.bus_id}</strong></div>
              <div className="ui-detail-item"><span>Route</span><strong className="mono">{detailBus.current_route_id || 'Unassigned'}{detailRouteObj?.route_name ? ` — ${detailRouteObj.route_name}` : ''}</strong></div>
              <div className="ui-detail-item"><span>Bus Status</span><Badge tone={detailBus.status === 'ready' || detailBus.status === 'active' ? 'success' : 'warning'}>{detailBus.status}</Badge></div>
              <div className="ui-detail-item"><span>Validator Status</span><strong>{detailBus.validator_status || 'missing'}</strong></div>
              <div className="ui-detail-item"><span>Jetson Device</span><strong className="mono">{detailBus.jetson_device_id ? `${detailBus.jetson_device_id} (${detailBus.jetson_status || 'unknown'})` : 'Unassigned'}</strong></div>
              <div className="ui-detail-item"><span>FEDS Processing</span><strong>{detailBus.feds_processing_status === 'processing_events_received' ? `Events Received (${detailBus.processing_events_count ?? 0})` : (detailBus.feds_camera_name ? 'Awaiting Real Events' : 'Pending Selection')}</strong></div>
            </div>

            <h4>Your Permitted Cameras on This Bus ({busCameraGroups.allCameras.length})</h4>

            <section className="up-hierarchy-section" aria-label="FEDS CAMERA — PRIMARY">
              <div className="up-bus-group-header">
                <h5>FEDS CAMERA — PRIMARY</h5>
                {busCameraGroups.fedsCamera ? (
                  <Badge tone="danger">Primary Processing Camera</Badge>
                ) : (
                  <Badge tone="warning">Not Selected</Badge>
                )}
              </div>

              {busCameraGroups.fedsCamera ? (
                <InspectorCameraCard
                  camera={busCameraGroups.fedsCamera}
                  busLabel={detailBus.bus_id}
                  routeLabel={detailBus.current_route_id}
                  isFedsSelected
                  processingStatus={detailBus.feds_processing_status}
                  streamMap={streamMap}
                  token={token}
                  onSelect={(cam) => { setDetailBus(null); onSelectCamera?.(cam) }}
                  onViewParameters={(cam) => { setDetailBus(null); onViewCameraParameters?.(cam) }}
                />
              ) : busCameraGroups.hasAdminSelection ? (
                <div className="up-feds-missing-card" role="status">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <div>
                    <strong>FEDS camera selected by Admin ({detailBus.feds_camera_name || `ID ${detailBus.feds_camera_id}`})</strong>
                    <p>This camera is not assigned to your Inspector account. Contact an Admin if access is required.</p>
                  </div>
                </div>
              ) : (
                <div className="up-feds-missing-card" role="status">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <div>
                    <strong>FEDS camera not selected by Admin</strong>
                    <p>No camera on Bus {detailBus.bus_id} is currently designated for FEDS processing.</p>
                  </div>
                </div>
              )}
            </section>

            <section className="up-hierarchy-section" aria-label="OTHER ASSIGNED CAMERAS">
              <div className="up-bus-group-header">
                <h5>OTHER ASSIGNED CAMERAS ({busCameraGroups.otherCameras.length})</h5>
              </div>
              {busCameraGroups.otherCameras.length === 0 ? (
                <p className="empty-message">No other cameras are assigned to your account on this bus.</p>
              ) : (
                <div className="up-drawer-camera-list">
                  {busCameraGroups.otherCameras.map((cam) => (
                    <InspectorCameraCard
                      key={cam.assignment_id || cam.camera_id}
                      camera={cam}
                      busLabel={detailBus.bus_id}
                      routeLabel={detailBus.current_route_id}
                      isFedsSelected={false}
                      streamMap={streamMap}
                      token={token}
                      onSelect={(c) => { setDetailBus(null); onSelectCamera?.(c) }}
                      onViewParameters={(c) => { setDetailBus(null); onViewCameraParameters?.(c) }}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </DetailDrawer>
    </div>
  )
}
