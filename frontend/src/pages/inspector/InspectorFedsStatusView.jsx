import { RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, MetricCard, PageHeader } from '../../components/ui'

export function InspectorFedsStatusView({
  assignedBuses = [],
  processingResults = [],
  formatTimestamp,
  onRefresh,
}) {
  const selectedCount = assignedBuses.filter((b) => Boolean(b.feds_camera_name)).length
  const activeEventsBuses = assignedBuses.filter((b) => b.feds_processing_status === 'processing_events_received').length
  const pendingCount = Math.max(0, assignedBuses.length - selectedCount)

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="FEDS Status"
        subtitle="Read-only Fare Evasion Detection readiness and real processing events received for your assigned buses."
        actions={
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-kpi-grid">
        <MetricCard label="Assigned Buses" value={assignedBuses.length} />
        <MetricCard label="FEDS Camera Selected" value={selectedCount} tone={selectedCount > 0 ? 'success' : 'default'} />
        <MetricCard label="Pending Selection" value={pendingCount} tone={pendingCount > 0 ? 'warning' : 'default'} />
        <MetricCard label="Buses Receiving Events" value={activeEventsBuses} tone={activeEventsBuses > 0 ? 'success' : 'default'} />
      </div>

      {pendingCount > 0 && (
        <div className="ui-banner ui-banner-warning" role="status">
          <span>
            <strong>Readiness Note:</strong> {pendingCount} assigned bus{pendingCount === 1 ? ' is' : 'es are'} awaiting FEDS camera selection by an Administrator.
          </span>
        </div>
      )}

      <div className="cc-card">
        <h2>Bus FEDS Readiness</h2>
        <DataTable
          columns={[
            { key: 'bus_id', header: 'Bus ID', render: (b) => <strong className="mono">{b.bus_id}</strong> },
            { key: 'current_route_id', header: 'Route', mono: true, render: (b) => b.current_route_id || 'Unassigned' },
            { key: 'jetson_device_id', header: 'Jetson Device', mono: true, render: (b) => b.jetson_device_id || 'Unassigned' },
            { key: 'feds_camera_name', header: 'Selected FEDS Camera', render: (b) => b.feds_camera_name || 'FEDS camera not selected by Admin' },
            {
              key: 'readiness',
              header: 'Processing Status',
              render: (b) => (
                <Badge tone={b.feds_processing_status === 'processing_events_received' ? 'success' : 'warning'}>
                  {b.feds_processing_status === 'processing_events_received'
                    ? `Events Received (${b.processing_events_count ?? 0})`
                    : (b.feds_camera_name ? 'Awaiting Real Events' : 'Pending Camera Selection')}
                </Badge>
              ),
            },
          ]}
          rows={assignedBuses}
          emptyTitle="No assigned buses"
          emptyDescription="FEDS readiness for buses assigned to your account appears here."
        />
      </div>

      <div className="cc-card">
        <h2>Processing Results &amp; Validation Events (Assigned Buses)</h2>
        <DataTable
          columns={[
            { key: 'received_at', header: 'Timestamp', render: (ev) => formatTimestamp(ev.received_at) },
            { key: 'bus_id', header: 'Bus ID', mono: true },
            { key: 'passenger_name', header: 'Passenger', render: (ev) => ev.passenger_name || ev.username || '-' },
            { key: 'status_code', header: 'Code', mono: true },
            {
              key: 'is_valid',
              header: 'Result',
              render: (ev) => <Badge tone={ev.is_valid ? 'success' : 'error'}>{ev.is_valid ? 'Valid' : 'Invalid'}</Badge>,
            },
            { key: 'validation_reason', header: 'Reason', render: (ev) => ev.validation_reason || '-' },
          ]}
          rows={processingResults}
          emptyTitle="No real processing events received yet"
          emptyDescription="Actual FEDS / MQTT validation events received from your assigned buses will appear here once transmitted and stored."
        />
      </div>
    </div>
  )
}
