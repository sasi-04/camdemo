import { useMemo, useState } from 'react'
import { Video } from 'lucide-react'
import { AuthenticatedStreamView } from '../../components/camera/AuthenticatedStreamView'
import { CameraParameterControls } from '../../components/camera/CameraParameterControls'
import { FilterToolbar, PageHeader } from '../../components/ui'
import { InspectorCameraCard } from './InspectorCameraCard'
import { formatHeartbeat, formatSourceType, isAdminStreaming, isCameraTrulyOnline } from './inspectorHelpers'

export function InspectorCamerasView({
  cameraView = 'grid',
  cameras = [],
  availableCameras = [],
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
  onBackToGrid,
  onSliderChange,
  onToggleChange,
  onResolutionChange,
  onResetOverride,
  onRetry,
}) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')

  const filteredCameras = useMemo(() => {
    const q = search.trim().toLowerCase()
    return cameras.filter((cam) => {
      const online = Boolean(streamMap[Number(cam.camera_id)]?.cameraOnline ?? isCameraTrulyOnline(cam))
      if (statusFilter === 'online' && !online) return false
      if (statusFilter === 'offline' && online) return false
      if (statusFilter === 'editable' && (cam.permission_summary?.edit_count || 0) === 0) return false
      if (!q) return true
      return `${cam.camera_name} ${cam.bus_id || ''} ${cam.camera_id}`.toLowerCase().includes(q)
    })
  }, [cameras, streamMap, search, statusFilter])

  if (cameraView === 'parameters') {
    return (
      <div className="cc-card">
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
              {availableCameras.map((c) => (
                <option key={c.camera_id} value={c.camera_id}>
                  {c.camera_name} (ID {c.camera_id} · {formatSourceType(c.source_type)})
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
                  <span>Status</span>
                  <strong>{isCameraTrulyOnline(selectedCamera) ? 'Online' : 'Offline'}</strong>
                </div>
                <div className="ui-camera-meta-item">
                  <span>Stream</span>
                  <strong>{isAdminStreaming(selectedCamera, streamMap) ? 'Stream Live' : 'Standby'}</strong>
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
        subtitle="Only cameras assigned to your account appear here. Select a camera to view permitted parameters and compatibility."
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
          searchPlaceholder="Search camera name, ID, or bus..."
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
          <div className="up-camera-grid">
            {filteredCameras.map((camera) => (
              <InspectorCameraCard
                key={camera.assignment_id || camera.camera_id}
                camera={camera}
                streamMap={streamMap}
                isSelected={Number(selectedCamera?.camera_id) === Number(camera.camera_id)}
                token={token}
                onSelect={onSelectInline}
                onViewParameters={onOpenParameters}
              />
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
