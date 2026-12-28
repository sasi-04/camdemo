import { useEffect, useRef } from 'react'
import { Loader2, RefreshCw, VideoOff } from 'lucide-react'
import { useCameraStream, useCameraStreamManager } from '../../context/CameraStreamContext'
import { STREAM_STATES } from '../../services/cameraStreamManager'
import { Button } from '../ui'

const STATE_LABELS = {
  [STREAM_STATES.IDLE]: 'Idle',
  [STREAM_STATES.STARTING]: 'Starting stream',
  [STREAM_STATES.CONNECTING]: 'Connecting',
  [STREAM_STATES.RECEIVING_FRAMES]: 'Awaiting frames',
  [STREAM_STATES.STREAMING]: 'Streaming',
  [STREAM_STATES.RECONNECTING]: 'Reconnecting',
  [STREAM_STATES.STOPPING]: 'Stopping',
  [STREAM_STATES.STOPPED]: 'Stopped',
  [STREAM_STATES.AUTHENTICATION_FAILED]: 'Authentication failed',
  [STREAM_STATES.CAMERA_OFFLINE]: 'Camera offline',
  [STREAM_STATES.PERMISSION_REVOKED]: 'Permission revoked',
  [STREAM_STATES.SESSION_EXPIRED]: 'Session expired',
  [STREAM_STATES.STREAM_ERROR]: 'Stream error',
}

/**
 * Stateless live video preview subscribed to the persistent `cameraStreamManager`.
 *
 * CRITICAL: Unmounting this component during page navigation NEVER closes the
 * underlying WebSocket, revokes its Blob URL, or stops the camera stream.
 */
export function AuthenticatedStreamView({
  cameraId,
  cameraName = 'Camera',
  isActive = true,
  isOnline = false,
  token = '',
  wsUrlOverride = '',
  autoAttach = true,
  onStatusUpdate = null,
  onFrameReceived = null,
}) {
  const manager = useCameraStreamManager()
  const entry = useCameraStream(cameraId)
  const onStatusRef = useRef(onStatusUpdate)
  const onFrameRef = useRef(onFrameReceived)
  const lastReportedFrameRef = useRef(0)

  useEffect(() => {
    onStatusRef.current = onStatusUpdate
    onFrameRef.current = onFrameReceived
  })

  // Attach persistent viewer if autoAttach is enabled and camera is active
  // (does NOT close on unmount!).
  useEffect(() => {
    if (!autoAttach || !cameraId || !isActive) return
    manager.attachViewer(cameraId, {
      cameraName,
      token,
      wsUrl: wsUrlOverride || '',
    })
  }, [manager, autoAttach, cameraId, cameraName, isActive, token, wsUrlOverride])

  // Notify parent listeners of live telemetry updates from shared manager
  useEffect(() => {
    if (!entry) return
    if (typeof onStatusRef.current === 'function') {
      onStatusRef.current({
        agent_connected: entry.agentConnected,
        is_online: entry.cameraOnline,
        camera_online: entry.cameraOnline,
        capture_running: entry.captureRunning,
        source_streaming: entry.sourceStreaming,
        streaming: entry.lifecycleState === STREAM_STATES.STREAMING,
        stream_started_by_admin: entry.streamStartedByAdmin,
        viewer_connected: entry.viewerConnected,
        frames_received: entry.framesReceived,
        capture_fps: entry.actualFps,
        target_fps: entry.targetFps,
        resolution: entry.resolution,
        last_heartbeat_at: entry.lastHeartbeatAt,
        last_frame_at: entry.lastFrameAt,
        active_viewers: entry.activeViewers,
        lifecycle_state: entry.lifecycleState,
        error: entry.error,
      })
    }
    if (
      typeof onFrameRef.current === 'function' &&
      entry.framesReceived > lastReportedFrameRef.current
    ) {
      lastReportedFrameRef.current = entry.framesReceived
      onFrameRef.current({ seq: entry.framesReceived, byteLength: 0 })
    }
  }, [entry])

  const state = entry?.lifecycleState || (isOnline ? STREAM_STATES.IDLE : STREAM_STATES.CAMERA_OFFLINE)
  const frameSrc = entry?.lastFrameUrl || ''
  const showImg = Boolean(frameSrc) && state !== STREAM_STATES.STOPPED && state !== STREAM_STATES.PERMISSION_REVOKED
  const isBusy = [
    STREAM_STATES.STARTING,
    STREAM_STATES.CONNECTING,
    STREAM_STATES.RECEIVING_FRAMES,
    STREAM_STATES.RECONNECTING,
    STREAM_STATES.STOPPING,
  ].includes(state)
  const canRetry = ![
    STREAM_STATES.PERMISSION_REVOKED,
    STREAM_STATES.AUTHENTICATION_FAILED,
  ].includes(state)

  return (
    <div className="ui-video-frame" data-testid={`auth-stream-${cameraId}`} data-stream-state={state}>
      {showImg && (
        <img
          src={frameSrc}
          alt={`Authenticated live feed from ${cameraName} (Camera ID ${cameraId})`}
          style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }}
        />
      )}

      {!showImg && isBusy && (
        <div className="ui-video-fallback">
          <Loader2 size={22} aria-hidden="true" />
          <div className="ui-video-fallback-title">
            {STATE_LABELS[state] || 'Connecting'}
          </div>
          {entry?.error && <div className="ui-video-fallback-sub">{entry.error}</div>}
        </div>
      )}

      {!showImg && !isBusy && (
        <div className="ui-video-fallback">
          <VideoOff size={24} aria-hidden="true" style={{ color: state === STREAM_STATES.IDLE || state === STREAM_STATES.STOPPED ? 'var(--text-muted)' : 'var(--status-error)' }} />
          <div className="ui-video-fallback-title">
            {STATE_LABELS[state] || 'Camera disconnected'}
          </div>
          <div className="ui-video-fallback-sub">
            {entry?.error || (state === STREAM_STATES.STOPPED ? 'Stream stopped.' : 'No live frame received yet.')}
          </div>
          {canRetry && (
            <Button
              variant="secondary"
              size="sm"
              style={{ marginTop: 6 }}
              onClick={() => void manager.retryStream(cameraId, { cameraName })}
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>Retry Stream</span>
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
