import { RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, MetricCard, PageHeader, SectionHeading, StatusIndicator } from '../../components/ui'
import { InspectorCameraCard } from './InspectorCameraCard'
import { isCameraTrulyOnline, sortCamerasFedsFirst } from './inspectorHelpers'

export function InspectorOverviewView({
  fleetOverview,
  cameras = [],
  availableCameras = [],
  processingResults = [],
  inspectorHistory = [],
  streamMap = {},
  selectedCamera = null,
  token = '',
  formatTimestamp,
  onNavigate,
  onRefresh,
  onSelectCamera,
  onViewParameters,
}) {
  const buses = fleetOverview?.assigned_buses || []
  const onlineCount = availableCameras.filter((c) => streamMap[Number(c.camera_id)]?.cameraOnline ?? isCameraTrulyOnline(c)).length
  const offlineCount = Math.max(0, availableCameras.length - onlineCount)
  const fedsReadyCount = buses.filter((b) => Boolean(b.feds_camera_name)).length
  const hasEditAccess = availableCameras.some((c) => (c.permission_summary?.edit_count || 0) > 0)

  const alerts = []
  if (offlineCount > 0) {
    alerts.push(`${offlineCount} assigned camera${offlineCount === 1 ? ' is' : 's are'} currently offline.`)
  }
  const missingFeds = buses.filter((b) => !b.feds_camera_name).length
  if (missingFeds > 0) {
    alerts.push(`${missingFeds} assigned bus${missingFeds === 1 ? ' does' : 'es do'} not have a FEDS camera selected yet.`)
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="My Dashboard"
        subtitle="Overview of your assigned routes, buses, cameras, and FEDS processing status."
        actions={
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-kpi-grid">
        <button type="button" className="ui-kpi-link" onClick={() => onNavigate?.('routes')}>
          <MetricCard label="Assigned Routes" value={fleetOverview?.metrics?.assigned_routes ?? (fleetOverview?.assigned_routes?.length || 0)} />
        </button>
        <button type="button" className="ui-kpi-link" onClick={() => onNavigate?.('buses')}>
          <MetricCard label="Assigned Buses" value={fleetOverview?.metrics?.assigned_buses ?? buses.length} />
        </button>
        <button type="button" className="ui-kpi-link" onClick={() => onNavigate?.('cameras')}>
          <MetricCard label="Permitted Cameras" value={availableCameras.length} tone={onlineCount > 0 ? 'success' : 'default'} />
        </button>
        <button type="button" className="ui-kpi-link" onClick={() => onNavigate?.('feds-status')}>
          <MetricCard
            label="FEDS Ready Buses"
            value={`${fedsReadyCount} / ${buses.length}`}
            tone={fedsReadyCount > 0 && fedsReadyCount === buses.length ? 'success' : 'default'}
          />
        </button>
        <MetricCard
          label="Account Access"
          value={hasEditAccess ? 'View & Edit' : 'View only'}
          tone={hasEditAccess ? 'info' : 'neutral'}
        />
      </div>

      <div className="cc-card" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <StatusIndicator
            tone={onlineCount > 0 ? 'success' : (availableCameras.length > 0 ? 'warning' : 'neutral')}
            label={availableCameras.length === 0 ? 'No Cameras Assigned' : `${onlineCount} of ${availableCameras.length} Online`}
          />
          <StatusIndicator
            tone={processingResults.length > 0 ? 'success' : 'info'}
            label={processingResults.length > 0 ? `${processingResults.length} FEDS Event(s) Received` : 'Awaiting FEDS Events'}
          />
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button variant="secondary" size="sm" onClick={() => onNavigate?.('routes')}>My Routes</Button>
          <Button variant="secondary" size="sm" onClick={() => onNavigate?.('buses')}>My Buses</Button>
          <Button variant="secondary" size="sm" onClick={() => onNavigate?.('feds-status')}>FEDS Status</Button>
        </div>
      </div>

      {alerts.length > 0 && (
        <div className="ui-banner ui-banner-warning" role="status">
          <span>
            <strong>Attention:</strong> {alerts.join(' · ')}
          </span>
        </div>
      )}

      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>My available cameras</h2>
            <p>
              {cameras.length} total assigned · Select a camera to view or tune permitted parameters.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => onNavigate?.('cameras')}>
            Open My Cameras
          </Button>
        </div>

        <div className="up-camera-grid">
          {sortCamerasFedsFirst(availableCameras).map((camera) => (
            <InspectorCameraCard
              key={camera.assignment_id || camera.camera_id}
              camera={camera}
              streamMap={streamMap}
              isSelected={Number(selectedCamera?.camera_id) === Number(camera.camera_id)}
              token={token}
              onSelect={onSelectCamera}
              onViewParameters={onViewParameters}
            />
          ))}
        </div>

        {availableCameras.length === 0 && (
          <p className="empty-message">No cameras have been assigned to your account.</p>
        )}
      </div>

      <SectionHeading
        title="Recent Activity"
        subtitle="Latest parameter updates strictly limited to your assigned cameras."
        action={
          <Button variant="ghost" size="sm" onClick={() => onNavigate?.('reports')}>
            Open Reports
          </Button>
        }
      />
      <DataTable
        columns={[
          { key: 'changed_at', header: 'Timestamp', render: (h) => formatTimestamp(h.changed_at) },
          { key: 'camera_name', header: 'Camera' },
          { key: 'parameter_name', header: 'Parameter', render: (h) => h.parameter_name || h.parameter_key || `#${h.parameter_id}` },
          { key: 'change', header: 'Change', render: (h) => <span className="mono">{JSON.stringify(h.old_value)} → {JSON.stringify(h.new_value)}</span> },
          {
            key: 'mode',
            header: 'Source',
            render: (h) => (
              <Badge tone={h.simulated ? 'warning' : 'info'}>
                {h.simulated ? 'SIMULATED ACK — DEMO ONLY' : (h.scope === 'user' ? 'Personal Override' : 'Camera Default')}
              </Badge>
            ),
          },
        ]}
        rows={inspectorHistory.slice(0, 5)}
        emptyTitle="No recent activity"
        emptyDescription="Updates to your permitted camera parameters will appear here."
      />
    </div>
  )
}
