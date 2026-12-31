import { useMemo, useState } from 'react'
import { ChevronRight, Video } from 'lucide-react'
import { AuthenticatedStreamView } from '../../components/camera/AuthenticatedStreamView'
import { CameraParameterControls } from '../../components/camera/CameraParameterControls'
import { Badge, FilterToolbar, PageHeader } from '../../components/ui'
import { InspectorCameraCard } from './InspectorCameraCard'
import {
  formatHeartbeat,
  formatSourceType,
  getCompatibilitySummary,
  isAdminStreaming,
  isCameraTrulyOnline,
  sortCamerasFedsFirst,
} from './inspectorHelpers'

export function InspectorCamerasView({
  cameraView = 'grid',
  cameras = [],
  availableCameras = [],
  assignedBuses = [],
  selectedCamera = null,
  parameters = [],
  historyRows = [],
  parameterLoading = false,
  paramStates = {},
  streamMap = {},
  token = '',
  onRefreshList,
  onRefreshSelected,
  onSelectInline,
  onOpenParameters,
  onOpenBus,
  onBackToGrid,
  onSliderChange,
  onToggleChange,
  onResolutionChange,
  onResetOverride,
  onRetry,
}) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')

  const busByCode = useMemo(
    () => new Map(assignedBuses.map((b) => [String(b.bus_id), b])),
    [assignedBuses],
  )

  const filteredCameras = useMemo(() => {
    const q = search.trim().toLowerCase()
    const matched = cameras.filter((cam) => {
      const online = Boolean(streamMap[Number(cam.camera_id)]?.cameraOnline ?? isCameraTrulyOnline(cam))
      if (statusFilter === 'online' && !online) return false
      if (statusFilter === 'offline' && online) return false
      if (statusFilter === 'editable' && (cam.permission_summary?.edit_count || 0) === 0) return false
      if (statusFilter === 'feds' && !cam.is_feds_selected) return false
      if (!q) return true
      return `${cam.camera_name} ${cam.bus_id || ''} ${cam.route_id || ''} ${cam.camera_id}`.toLowerCase().includes(q)
    })
    return sortCamerasFedsFirst(matched)
  }, [cameras, streamMap, search, statusFilter])

  const groupedByBus = useMemo(() => {
    const groups = new Map()
    for (const cam of filteredCameras) {
      const key = cam.bus_id || '__unmapped__'
      if (!groups.has(key)) {
        const busObj = cam.bus_id ? busByCode.get(String(cam.bus_id)) || null : null
        groups.set(key, {
          key,
          busId: cam.bus_id || null,
          routeId: cam.route_id || busObj?.current_route_id || null,
          busObj,
          cameras: [],
        })
      }
      groups.get(key).cameras.push(cam)
    }
    return [...groups.values()].map((g) => ({
      ...g,
      cameras: sortCamerasFedsFirst(g.cameras),
    }))
  }, [filteredCameras, busByCode])

  if (cameraView === 'parameters') {
    const selBus = selectedCamera?.bus_id ? busByCode.get(String(selectedCamera.bus_id)) || null : null
    const selRouteId = selectedCamera?.route_id || selBus?.current_route_id || null
    const selEditCount = selectedCamera?.permission_summary?.edit_count || 0
    const selViewCount = selectedCamera?.permission_summary?.view_count || 0

    return (
      <div className="cc-card">
        {selectedCamera && (
          <nav className="up-hierarchy-crumb" aria-label="Fleet hierarchy" style={{ marginBottom: 12 }}>
            <span>Route {selRouteId || 'Unassigned'}</span>
            <ChevronRight size={13} aria-hidden="true" />
            {selBus ? (
              <button
                type="button"
                className="up-crumb-btn"
                onClick={() => onOpenBus?.(selBus)}
              >
                Bus {selBus.bus_id}
              </button>
            ) : (
              <span>Bus {selectedCamera.bus_id || 'Unassigned'}</span>
            )}
            <ChevronRight size={13} aria-hidden="true" />
            <strong>{selectedCamera.camera_name}</strong>
          </nav>
        )}

        <div className="up-workspace-toolbar">
          <div className="up-camera-selector">
            <label htmlFor="user-param-camera-select">Selected Camera</label>
            <select
              id="user-param-camera-select"
              className="cc-input cc-select"
              value={selectedCamera?.camera_id ?? ''}
              onChange={(e) => {
                const chosen = availableCameras.find((c) => Number(c.camera_id) === Number(e.target.value))
                if (chosen) onSelectInline?.(chosen)
              }}
            >
              {availableCameras.length === 0 && <option value="">No cameras assigned</option>}
              {sortCamerasFedsFirst(availableCameras).map((c) => (
                <option key={c.camera_id} value={c.camera_id}>
                  {c.is_feds_selected ? '[FEDS] ' : ''}{c.camera_name} (ID {c.camera_id}{c.bus_id ? ` · Bus ${c.bus_id}` : ''} · {formatSourceType(c.source_type)})
                </option>
              ))}
            </select>
          </div>
          <div className="cc-row-actions">
            <button
              type="button"
              className="refresh-button"
              onClick={onRefreshSelected}
              disabled={parameterLoading || !selectedCamera}
            >
              Refresh
            </button>
            <button
              type="button"
              className="up-btn"
              onClick={onBackToGrid}
            >
              Back to My Cameras
            </button>
          </div>
        </div>

        {!selectedCamera ? (
          <p className="empty-message">No cameras have been assigned to your account.</p>
        ) : (
          <div className="up-workspace-split">
            <div>
              <div className="up-camera-preview" style={{ borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-subtle)' }}>
                {selectedCamera.is_feds_selected && (
                  <span className="up-feds-preview-pill">FEDS Camera</span>
                )}
                {isAdminStreaming(selectedCamera, streamMap) ? (
                  <AuthenticatedStreamView
                    cameraId={selectedCamera.camera_id}
                    cameraName={selectedCamera.camera_name}
                    isActive
                    isOnline={isCameraTrulyOnline(selectedCamera)}
                    token={token}
                  />
                ) : (
                  <div className="up-preview-standby">
                    <Video size={26} aria-hidden="true" />
                    <span>
                      {selectedCamera.simulated || selectedCamera.transport_mode === 'simulation'
                        ? 'Simulated demo camera — no physical video stream'
                        : 'Waiting for stream to start'}
                    </span>
                  </div>
                )}
              </div>

              <div className="ui-camera-meta-bar" style={{ marginTop: 10 }}>
                <div className="ui-camera-meta-item">
                  <span>FEDS Status</span>
                  <strong>
                    {selectedCamera.is_feds_selected
                      ? 'FEDS Camera'
                      : (selBus && !selBus.feds_camera_name ? 'FEDS camera not selected by Admin' : 'Standard Assigned Camera')}
                  </strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Route / Bus</span>
                  <strong className="mono">{selRouteId || '-'} / {selectedCamera.bus_id || '-'}</strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Status</span>
                  <strong>{isCameraTrulyOnline(selectedCamera) ? 'Online' : 'Offline'}</strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Stream</span>
                  <strong>{isAdminStreaming(selectedCamera, streamMap) ? 'Stream Live' : 'Standby'}</strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Permissions</span>
                  <strong>{selEditCount > 0 ? `${selEditCount} Edit · ${selViewCount} View` : `${selViewCount} View`}</strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Compatibility</span>
                  <strong>{getCompatibilitySummary(selectedCamera)}</strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Capture FPS</span>
                  <strong className="mono">{selectedCamera.stream_health?.capture_fps ?? '-'}</strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Resolution</span>
                  <strong className="mono">{selectedCamera.stream_health?.resolution ?? '-'}</strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Last Heartbeat</span>
                  <strong>{formatHeartbeat(selectedCamera.last_heartbeat_at)}</strong>
                </div>
              </div>
            </div>

            <CameraParameterControls
              standalone
              camera={selectedCamera}
              parameters={parameters}
              historyRows={historyRows}
              loading={parameterLoading}
              paramStates={paramStates}
              onSliderChange={onSliderChange}
              onToggleChange={onToggleChange}
              onResolutionChange={onResolutionChange}
              onResetOverride={onResetOverride}
              onRetry={onRetry}
              offlineNotice={
                selectedCamera.is_online === false
                  ? 'Camera is currently in Non-Stream state. Hardware updates are paused until the camera reconnects.'
                  : ''
              }
            />
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="My Cameras"
        subtitle="Overview of all cameras assigned to your account, grouped by Route and Bus with FEDS Cameras displayed first."
        actions={
          <button type="button" className="refresh-button" onClick={onRefreshList}>
            Refresh
          </button>
        }
      />

      {cameras.length > 0 && (
        <FilterToolbar
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Search camera name, ID, route, or bus..."
          summaryText={`${filteredCameras.length} camera(s)`}
          activeFilterCount={statusFilter !== 'all' ? 1 : 0}
          filters={
            <select
              className="cc-input cc-select"
              aria-label="Filter cameras"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All cameras</option>
              <option value="feds">FEDS Cameras</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="editable">Editable params</option>
            </select>
          }
          onResetFilters={() => {
            setSearch('')
            setStatusFilter('all')
          }}
        />
      )}

      <div className="cc-card">
        {cameras.length === 0 ? (
          <p className="empty-message">No cameras have been assigned to your account.</p>
        ) : filteredCameras.length === 0 ? (
          <p className="empty-message">No assigned cameras match your current filter.</p>
        ) : (
          <div className="ui-section-stack">
            {groupedByBus.map((group) => (
              <section key={group.key} className="up-hierarchy-section">
                <div className="up-bus-group-header">
                  <div>
                    <h3 style={{ margin: 0, fontSize: 14 }}>
                      {group.busId
                        ? `Route ${group.routeId || 'Unassigned'} › Bus ${group.busId}`
                        : 'Assigned Cameras (Bus Unassigned)'}
                    </h3>
                  </div>
                  <div className="cc-row-actions">
                    {group.busObj && !group.busObj.feds_camera_name && (
                      <Badge tone="warning">FEDS camera not selected by Admin</Badge>
                    )}
                    {group.busObj && (
                      <button
                        type="button"
                        className="up-btn"
                        onClick={() => onOpenBus?.(group.busObj)}
                      >
                        Open Bus
                      </button>
                    )}
                  </div>
                </div>
                <div className="up-camera-grid">
                  {group.cameras.map((camera) => (
                    <InspectorCameraCard
                      key={camera.assignment_id || camera.camera_id}
                      camera={camera}
                      busLabel={group.busId}
                      routeLabel={group.routeId}
                      processingStatus={group.busObj?.feds_processing_status || null}
                      streamMap={streamMap}
                      isSelected={Number(selectedCamera?.camera_id) === Number(camera.camera_id)}
                      token={token}
                      onSelect={onSelectInline}
                      onViewParameters={onOpenParameters}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}

        {selectedCamera && (
          <CameraParameterControls
            camera={selectedCamera}
            parameters={parameters}
            historyRows={historyRows}
            loading={parameterLoading}
            paramStates={paramStates}
            onSliderChange={onSliderChange}
            onToggleChange={onToggleChange}
            onResolutionChange={onResolutionChange}
            onResetOverride={onResetOverride}
            onRetry={onRetry}
            onRefresh={onRefreshSelected}
            offlineNotice={
              selectedCamera.is_online === false
                ? 'Camera is currently in Non-Stream state. Hardware updates are paused until the camera reconnects.'
                : ''
            }
          />
        )}
      </div>
    </div>
  )
}
