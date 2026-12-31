import { Video } from 'lucide-react'
import { AuthenticatedStreamView } from '../../components/camera/AuthenticatedStreamView'
import { PermissionBadge } from '../../components/ui'
import { STREAM_STATES } from '../../services/cameraStreamManager'
import {
  formatHeartbeat,
  formatSourceType,
  getCompatibilitySummary,
  getLifecycleBadgeMeta,
  isAdminStreaming,
  isCameraTrulyOnline,
} from './inspectorHelpers'

export function InspectorCameraCard({
  camera,
  streamMap = {},
  busLabel = null,
  routeLabel = null,
  isFedsSelected = null,
  processingStatus = null,
  token = '',
  onOpenCamera,
}) {
  const camId = Number(camera.camera_id)
  const entry = streamMap[camId] || null
  const online = Boolean(entry?.statusReceived ? entry.cameraOnline : isCameraTrulyOnline(camera))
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
  const routeDisplay = routeLabel || camera.route_id || null
  const fedsPrimary = isFedsSelected != null ? Boolean(isFedsSelected) : Boolean(camera.is_feds_selected)
  const compatibility = getCompatibilitySummary(camera)
  const lifecycle = getLifecycleBadgeMeta(camera.lifecycle_status)

  return (
    <article
      className={`up-camera-card ${fedsPrimary ? 'feds-primary' : ''}`}
      data-testid={`user-camera-card-${camId}`}
      data-feds-selected={fedsPrimary ? 'true' : 'false'}
    >
      {fedsPrimary && (
        <div className="up-feds-banner-label">
          <strong>FEDS CAMERA</strong>
          <span>PRIMARY PROCESSING CAMERA</span>
        </div>
      )}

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
                : 'Stream on standby'}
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
              {routeDisplay ? ` · Route ${routeDisplay}` : ''}
              {busDisplay ? ` · Bus ${busDisplay}` : ''}
              {` · ${formatSourceType(camera.source_type)}`}
            </small>
          </div>
          <PermissionBadge level={accessLevel} />
        </div>

        <div className="up-badge-row">
          <span className={`up-chip ${fedsPrimary ? 'feds' : ''}`}>
            {fedsPrimary ? 'FEDS Selected' : 'Not Selected for FEDS'}
          </span>
          <span className={`up-chip ${lifecycle.tone === 'success' ? 'online' : (lifecycle.tone === 'warning' ? 'pending' : 'offline')}`}>
            {lifecycle.label}
          </span>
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
          {fedsPrimary && processingStatus && (
            <span className={`up-chip ${processingStatus === 'processing_events_received' ? 'online' : 'pending'}`}>
              {processingStatus === 'processing_events_received' ? 'Events Received' : 'Awaiting Events'}
            </span>
          )}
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
          <div className="up-telemetry-item">
            <span>Compatibility</span>
            <strong>{compatibility}</strong>
          </div>
          <div className="up-telemetry-item">
            <span>Last Heartbeat</span>
            <strong>{formatHeartbeat(hbRaw)}</strong>
          </div>
        </div>

        {camera.status === 'allocated' && (
          <div className="up-card-actions">
            <button
              type="button"
              className="up-btn primary"
              onClick={() => onOpenCamera?.(camera)}
            >
              Open Camera
            </button>
          </div>
        )}
      </div>
    </article>
  )
}
