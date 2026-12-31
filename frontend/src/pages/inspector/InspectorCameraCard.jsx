import { Video } from 'lucide-react'
import { AuthenticatedStreamView } from '../../components/camera/AuthenticatedStreamView'
import { PermissionBadge } from '../../components/ui'
import { STREAM_STATES } from '../../services/cameraStreamManager'
import { formatHeartbeat, formatSourceType, isAdminStreaming, isCameraTrulyOnline } from './inspectorHelpers'

export function InspectorCameraCard({
  camera,
  streamMap = {},
  busLabel = null,
  isSelected = false,
  token = '',
  onSelect,
  onViewParameters,
}) {
  const camId = Number(camera.camera_id)
  const entry = streamMap[camId] || null
  const online = Boolean(entry?.cameraOnline ?? isCameraTrulyOnline(camera))
  const adminStreamActive = isAdminStreaming(camera, streamMap)
  const isActuallyLive = entry?.lifecycleState === STREAM_STATES.STREAMING
  const fps = entry?.actualFps ?? camera.stream_health?.capture_fps
  const resText = entry?.resolution || camera.stream_health?.resolution || '-'
  const hbRaw = entry?.lastHeartbeatAt || camera.last_heartbeat_at
  const editCount = camera.permission_summary?.edit_count || 0
  const viewCount = camera.permission_summary?.view_count || 0
  const isSimulated = Boolean(camera.simulated || camera.transport_mode === 'simulation')
  const accessLevel = editCount > 0 ? 'edit' : (viewCount > 0 ? 'view' : 'none')
  const busDisplay = busLabel || camera.bus_id || null

  return (
    <article
      className={`up-camera-card ${isSelected ? 'selected' : ''}`}
      data-testid={`user-camera-card-${camId}`}
    >
      <div className="up-camera-preview">
        {adminStreamActive ? (
          <AuthenticatedStreamView
            cameraId={camId}
            cameraName={camera.camera_name}
            isActive
            isOnline={online}
            token={token}
          />
        ) : (
          <div className="up-preview-standby">
            <Video size={24} aria-hidden="true" />
            <span>
              {isSimulated
                ? 'Simulated demo camera — no physical video stream'
                : 'Waiting for stream to start'}
            </span>
          </div>
        )}
      </div>

      <div className="up-camera-body">
        <div className="up-camera-top">
          <div className="up-camera-title">
            <strong>{camera.camera_name}</strong>
            <small>
              Camera ID: {camId}
              {busDisplay ? ` · Bus ${busDisplay}` : ''}
              {` · ${formatSourceType(camera.source_type)}`}
            </small>
          </div>
          <PermissionBadge level={accessLevel} />
        </div>

        <div className="up-badge-row">
          <span className={`up-chip ${online ? 'online' : 'offline'}`}>
            {online ? 'Online' : 'Offline'}
          </span>
          {isSimulated ? (
            <span className="up-chip pending">Simulated (Demo)</span>
          ) : (
            <span className={`up-chip ${isActuallyLive ? 'stream' : (adminStreamActive ? 'pending' : '')}`}>
              {isActuallyLive ? 'Streaming' : (adminStreamActive ? (entry?.lifecycleState || 'Starting') : 'Standby')}
            </span>
          )}
          <span className="up-chip">
            {editCount > 0 ? `${editCount} Edit · ${viewCount} View` : `${viewCount} View`}
          </span>
        </div>

        <div className="up-telemetry-grid">
          <div className="up-telemetry-item">
            <span>FPS</span>
            <strong className="mono">{fps !== null && fps !== undefined ? `${fps} fps` : '-'}</strong>
          </div>
          <div className="up-telemetry-item">
            <span>Resolution</span>
            <strong className="mono">{resText}</strong>
          </div>
          <div className="up-telemetry-item" style={{ gridColumn: '1 / -1' }}>
            <span>Last Heartbeat</span>
            <strong>{formatHeartbeat(hbRaw)}</strong>
          </div>
        </div>

        {camera.status === 'allocated' && (
          <div className="up-card-actions">
            <button
              type="button"
              className={`up-btn ${isSelected ? 'active' : ''}`}
              onClick={() => onSelect?.(camera)}
            >
              {isSelected ? 'Selected' : 'Select Camera'}
            </button>
            <button
              type="button"
              className="up-btn primary"
              onClick={() => onViewParameters?.(camera)}
            >
              View parameters
            </button>
          </div>
        )}
      </div>
    </article>
  )
}
