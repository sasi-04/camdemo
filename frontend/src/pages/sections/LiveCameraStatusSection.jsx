import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Video,
  VideoOff,
} from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  Input,
  MetricCard,
  PageHeader,
  SectionHeading,
  Select,
  StatusIndicator,
} from '../../components/ui'
import { useCameraStream, useCameraStreamManager } from '../../context/CameraStreamContext'
import { STREAM_STATES } from '../../services/cameraStreamManager'
import { AuthenticatedStreamView } from '../../components/camera/AuthenticatedStreamView'
import { VerifyPreviewModal } from '../../components/camera/VerifyPreviewModal'
import { usePreferences } from '../../context/PreferencesContext'

const STREAM_AUTO_REFRESH_MS = 10000
const STREAM_RETRY_MS = 8000

const SOURCE_TYPE_LABELS = {
  integrated: 'Integrated',
  usb: 'USB',
  ip_rtsp: 'IP RTSP',
  ip_onvif: 'IP ONVIF',
}

function isHttpStreamUrl(url) {
  const s = String(url || '').trim().toLowerCase()
  return s.startsWith('http://') || s.startsWith('https://')
}

function isCameraStreaming(camera) {
  if (!camera) return false
  if (camera.is_active === false || camera.is_online === false) return false
  const shStatus = String(camera.stream_health?.health_status || '').toUpperCase()
  if (shStatus === 'OFFLINE' || shStatus === 'CRITICAL') return false
  const isRelay = camera.transport_mode === 'relay' || (!String(camera.stream_url || '').trim() && Boolean(camera.device_identifier))
  if (isRelay && !camera.last_heartbeat_at && !camera.stream_health?.last_heartbeat_at) return false
  return true
}

function lifecycleTone(status) {
  const s = String(status || '').toUpperCase()
  if (s === 'ACTIVE' || s === 'ASSIGNED' || s === 'VERIFIED') return 'success'
  if (s === 'ONLINE_PENDING_VERIFICATION' || s === 'CONNECTING' || s === 'DRAFT') return 'warning'
  if (s === 'CONNECTION_ERROR' || s === 'REVOKED' || s === 'DEACTIVATED') return 'error'
  return 'neutral'
}

function LiveCameraFeedCard({ camera, formatTimestamp, onRetryHealth, onInspect }) {
  const [imgState, setImgState] = useState('loading') // loading | live | error
  const [retryKey, setRetryKey] = useState(0)
  const retryTimerRef = useRef(null)
  const onRetryHealthRef = useRef(onRetryHealth)

  useEffect(() => {
    onRetryHealthRef.current = onRetryHealth
  }, [onRetryHealth])

  const streamUrl = String(camera.stream_url || '').trim()
  const isRelay = camera.transport_mode === 'relay' || (!streamUrl && Boolean(camera.device_identifier))
  const sh = camera.stream_health || {}
  const backendStreaming = isCameraStreaming(camera)
  const adminStarted = Boolean(camera.stream_started_by_admin || sh.stream_started_by_admin)
  const shouldAttemptStream = !isRelay && backendStreaming && isHttpStreamUrl(streamUrl)

  const manager = useCameraStreamManager()
  const streamEntry = useCameraStream(isRelay ? camera.id : null)
  const [relayBusy, setRelayBusy] = useState(false)
  const [relayError, setRelayError] = useState('')
  const [previewModalOpen, setPreviewModalOpen] = useState(false)

  const activePreview = isRelay && Boolean(
    adminStarted ||
    (streamEntry && [
      STREAM_STATES.STARTING,
      STREAM_STATES.CONNECTING,
      STREAM_STATES.RECEIVING_FRAMES,
      STREAM_STATES.STREAMING,
      STREAM_STATES.RECONNECTING,
    ].includes(streamEntry.lifecycleState))
  )

  useEffect(() => {
    if (isRelay) return undefined
    if (!shouldAttemptStream) {
      setImgState('error')
      return undefined
    }
    setImgState('loading')
    return undefined
  }, [isRelay, streamUrl, shouldAttemptStream, retryKey])

  useEffect(() => {
    if (isRelay) return undefined
    if (!isHttpStreamUrl(streamUrl)) return undefined
    if (imgState !== 'error' && backendStreaming) return undefined
    if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current)
    retryTimerRef.current = window.setTimeout(() => {
      if (document.visibilityState !== 'visible') return
      if (typeof onRetryHealthRef.current === 'function') onRetryHealthRef.current()
      setRetryKey((k) => k + 1)
    }, STREAM_RETRY_MS)
    return () => {
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current)
    }
  }, [isRelay, imgState, backendStreaming, streamUrl])

  const cacheBustedUrl = useMemo(() => {
    if (!streamUrl) return ''
    const sep = streamUrl.includes('?') ? '&' : '?'
    return `${streamUrl}${sep}_r=${retryKey}`
  }, [streamUrl, retryKey])

  async function handleStartStream() {
    setRelayBusy(true)
    setRelayError('')
    try {
      await manager.startStream(camera.id, { cameraName: camera.camera_name })
      if (typeof onRetryHealth === 'function') onRetryHealth()
    } catch (err) {
      setRelayError(err?.message || 'Unable to start camera stream.')
    } finally {
      setRelayBusy(false)
    }
  }

  async function handleStopStream() {
    setRelayBusy(true)
    setRelayError('')
    try {
      await manager.stopStream(camera.id, { stopSource: true })
      if (typeof onRetryHealth === 'function') onRetryHealth()
    } catch (err) {
      setRelayError(err?.message || 'Unable to stop camera stream.')
    } finally {
      setRelayBusy(false)
    }
  }

  const effectiveSh = streamEntry ? {
    ...sh,
    agent_connected: streamEntry.agentConnected || sh.agent_connected,
    is_online: streamEntry.cameraOnline || sh.is_online,
    capture_running: streamEntry.captureRunning,
    source_streaming: streamEntry.sourceStreaming,
    capture_fps: streamEntry.actualFps ?? sh.capture_fps,
    target_fps: streamEntry.targetFps ?? sh.target_fps,
    resolution: streamEntry.resolution || sh.resolution,
    last_heartbeat_at: streamEntry.lastHeartbeatAt || sh.last_heartbeat_at,
    last_frame_at: streamEntry.lastFrameAt || sh.last_frame_at,
    active_viewers: streamEntry.activeViewers ?? sh.active_viewers,
    error: streamEntry.error || sh.error,
  } : sh
  const isActuallyStreaming = isRelay
    ? (streamEntry?.lifecycleState === STREAM_STATES.STREAMING && (effectiveSh.capture_fps == null || effectiveSh.capture_fps > 0))
    : (backendStreaming && imgState !== 'error')
  const effectiveStreaming = isRelay
    ? Boolean(streamEntry?.cameraOnline ?? effectiveSh.is_online ?? backendStreaming)
    : (backendStreaming && imgState !== 'error')
  const streamLabel = isRelay
    ? (isActuallyStreaming
        ? 'Streaming'
        : activePreview
          ? (streamEntry?.lifecycleState === STREAM_STATES.RECEIVING_FRAMES ? 'Awaiting Frames' : (streamEntry?.lifecycleState || 'Starting'))
          : 'Non-Stream')
    : (effectiveStreaming ? 'Stream' : 'Non-Stream')
  const streamSession = streamEntry?.mode ? { mode: streamEntry.mode, expires_at: streamEntry.expiresAt } : null
  const lifecycle = String(camera.lifecycle_status || 'ACTIVE').toUpperCase()
  const typeLabel = SOURCE_TYPE_LABELS[camera.source_type] || camera.source_type || 'USB'

  return (
    <div className="ui-service-panel" data-testid={`live-camera-card-${camera.id}`}>
      <div className="ui-service-panel-head" style={{ flexWrap: 'wrap', gap: 6 }}>
        <span className="ui-service-panel-title">
          <Video size={16} aria-hidden="true" />
          <span>{camera.camera_name}</span>
          <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 500 }}>
            ID {camera.id}
          </span>
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <Badge tone="neutral">{typeLabel}</Badge>
          {lifecycle !== 'ACTIVE' && lifecycle !== 'ASSIGNED' && (
            <Badge tone={lifecycleTone(lifecycle)}>{lifecycle.replace(/_/g, ' ')}</Badge>
          )}
          <Badge tone={effectiveStreaming ? 'success' : 'neutral'}>{streamLabel}</Badge>
        </div>
      </div>

      {isRelay ? (
        activePreview ? (
          <AuthenticatedStreamView
            cameraId={camera.id}
            cameraName={camera.camera_name}
            isActive={camera.is_active !== false}
            isOnline={effectiveStreaming}
          />
        ) : (
          <div className="ui-video-frame">
            <div className="ui-video-fallback">
              <Video size={24} aria-hidden="true" style={{ color: effectiveStreaming ? 'var(--status-success)' : 'var(--text-muted)' }} />
              <div className="ui-video-fallback-title">
                {effectiveStreaming ? 'Ready — click Stream for live preview' : 'Non-Stream'}
              </div>
              <div className="ui-video-fallback-sub">
                On-demand secure relay keeps CPU and bandwidth low until requested.
              </div>
              <Button variant="primary" size="sm" disabled={relayBusy} onClick={handleStartStream} style={{ marginTop: 6 }}>
                <Play size={12} aria-hidden="true" />
                <span>{relayBusy ? 'Starting...' : 'Stream'}</span>
              </Button>
            </div>
          </div>
        )
      ) : (
        <div className="ui-video-frame">
          {shouldAttemptStream && (
            <img
              key={cacheBustedUrl}
              src={cacheBustedUrl}
              alt={`Live video feed from ${camera.camera_name} (Camera ID ${camera.id})`}
              style={{ display: imgState === 'live' ? 'block' : 'none' }}
              onLoad={() => setImgState('live')}
              onError={() => setImgState('error')}
            />
          )}

          {shouldAttemptStream && imgState === 'loading' && (
            <div className="ui-video-fallback">
              <Loader2 size={22} aria-hidden="true" />
              <div className="ui-video-fallback-title">Connecting to camera stream...</div>
            </div>
          )}

          {(!shouldAttemptStream || imgState === 'error') && (
            <div className="ui-video-fallback">
              <VideoOff size={24} aria-hidden="true" style={{ color: 'var(--status-error)' }} />
              <div className="ui-video-fallback-title">Non-Stream</div>
              <div className="ui-video-fallback-sub">
                {sh.error || 'Camera is currently in Non-Stream state. Retrying automatically...'}
              </div>
              <Button
                variant="secondary"
                size="sm"
                style={{ marginTop: 6 }}
                onClick={() => {
                  if (typeof onRetryHealth === 'function') onRetryHealth()
                  setRetryKey((k) => k + 1)
                }}
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>Retry Stream</span>
              </Button>
            </div>
          )}
        </div>
      )}

      {isRelay && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
          <Button variant="primary" size="sm" disabled={relayBusy || streamEntry?.isPending} onClick={handleStartStream}>
            <Play size={12} aria-hidden="true" />
            <span>{streamEntry?.isPending && streamEntry?.pendingAction === 'start' ? 'Starting...' : 'Stream'}</span>
          </Button>
          <Button variant="secondary" size="sm" disabled={relayBusy || streamEntry?.isPending} onClick={handleStopStream}>
            <Square size={12} aria-hidden="true" />
            <span>{streamEntry?.isPending && streamEntry?.pendingAction === 'stop' ? 'Stopping...' : 'Stop'}</span>
          </Button>
          <Button variant="secondary" size="sm" disabled={relayBusy} onClick={() => setPreviewModalOpen(true)}>
            <CheckCircle2 size={12} aria-hidden="true" />
            <span>Preview</span>
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onInspect(camera)}>
            Details
          </Button>
        </div>
      )}
      <VerifyPreviewModal
        camera={camera}
        open={previewModalOpen}
        onClose={() => setPreviewModalOpen(false)}
        onVerified={() => {
          if (typeof onRetryHealth === 'function') onRetryHealth()
        }}
      />

      {relayError && (
        <div className="ui-error-item" role="alert">
          <span className="ui-error-item-detail">{relayError}</span>
        </div>
      )}

      <div className="ui-camera-meta-bar">
        <div className="ui-camera-meta-item">
          <span>Stream Status</span>
          <strong>{streamLabel}</strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>Capture FPS</span>
          <strong className="mono">
            {effectiveSh.capture_fps != null ? `${effectiveSh.capture_fps} fps${effectiveSh.target_fps ? ` / ${effectiveSh.target_fps}` : ''}` : '-'}
          </strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>Resolution</span>
          <strong className="mono">{effectiveSh.resolution || '-'}</strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>Last Heartbeat</span>
          <strong>{formatTimestamp(camera.last_heartbeat_at || effectiveSh.last_frame_at || camera.last_message_at)}</strong>
        </div>
      </div>

      <details className="ui-disclosure" style={{ marginTop: 2 }}>
        <summary>
          <span>Stream diagnostics</span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>
            {streamSession?.mode || effectiveSh.stream_url_status || (isRelay ? 'authenticated_relay' : (streamUrl ? 'configured' : 'not_configured'))}
          </span>
        </summary>
        <div className="ui-disclosure-body" style={{ paddingTop: 10 }}>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Agent Connected</dt><dd>{effectiveSh.agent_connected ? 'Yes' : 'No'}</dd></div>
            <div className="ui-kv-row"><dt>Camera Online</dt><dd>{effectiveSh.is_online ? 'Yes' : 'No'}</dd></div>
            <div className="ui-kv-row"><dt>Capture Running</dt><dd>{effectiveSh.capture_running ? 'Yes' : 'No'}</dd></div>
            <div className="ui-kv-row"><dt>Source Streaming</dt><dd>{effectiveSh.source_streaming ? 'Yes' : 'No'}</dd></div>
            <div className="ui-kv-row"><dt>Viewer Connected</dt><dd>{streamEntry?.viewerConnected ? 'Yes' : 'No'}</dd></div>
            <div className="ui-kv-row"><dt>Frames Received</dt><dd className="mono">{streamEntry?.framesReceived ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Lifecycle</dt><dd>{lifecycle}</dd></div>
            <div className="ui-kv-row"><dt>Active Viewers</dt><dd className="mono">{effectiveSh.active_viewers ?? camera.active_viewers ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Last Frame Age</dt><dd className="mono">{effectiveSh.last_frame_age_seconds != null ? `${effectiveSh.last_frame_age_seconds}s` : '-'}</dd></div>
            <div className="ui-kv-row"><dt>Transport</dt><dd className="mono ui-kv-wrap">{streamSession?.mode === 'cloudflare_managed' ? `Cloudflare Managed (${streamSession.cloudflare_hostname})` : (isRelay ? 'Short-lived Revocable WSS Relay' : (streamUrl || 'Not configured'))}</dd></div>
            {streamSession?.expires_at && (
              <div className="ui-kv-row"><dt>Token Expires</dt><dd className="mono">{formatTimestamp(streamSession.expires_at)}</dd></div>
            )}
            {streamSession?.cloudflare_blockers?.length > 0 && (
              <div className="ui-kv-row"><dt>CF Tunnel Status</dt><dd style={{ fontSize: 11, color: 'var(--status-warning)' }}>Managed tunnel pending: {streamSession.cloudflare_blockers.length} config prerequisite(s)</dd></div>
            )}
            {camera.device_identifier && (
              <div className="ui-kv-row"><dt>Device ID</dt><dd className="mono ui-kv-wrap">{camera.device_identifier}</dd></div>
            )}
          </dl>
        </div>
      </details>

      {effectiveSh.error && (
        <div className="ui-error-item" role="alert">
          <span className="ui-error-item-detail" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={13} style={{ color: 'var(--status-warning)' }} aria-hidden="true" />
            <span>{effectiveSh.error}</span>
          </span>
        </div>
      )}
    </div>
  )
}

export function LiveCameraStatusSection({ cameras = [], onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')
  const [selectedCamera, setSelectedCamera] = useState(null)
  const onRefreshRef = useRef(onRefresh)

  useEffect(() => {
    onRefreshRef.current = onRefresh
  }, [onRefresh])

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible' && typeof onRefreshRef.current === 'function') {
        onRefreshRef.current()
      }
    }, STREAM_AUTO_REFRESH_MS)
    return () => window.clearInterval(id)
  }, [])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return cameras.filter((cam) => {
      if (q) {
        const hay = `${cam.id} ${cam.camera_name || ''} ${cam.source_type || ''} ${cam.lifecycle_status || ''} ${cam.ip_address || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (typeFilter !== 'all' && (cam.source_type || 'usb') !== typeFilter) return false
      const streaming = isCameraStreaming(cam)
      if (statusFilter === 'stream') return streaming
      if (statusFilter === 'non-stream') return !streaming
      if (statusFilter === 'pending') return ['DRAFT', 'CONNECTING', 'ONLINE_PENDING_VERIFICATION'].includes(String(cam.lifecycle_status || '').toUpperCase())
      return true
    })
  }, [cameras, search, statusFilter, typeFilter])

  const liveStreamCameras = useMemo(
    () => filtered.filter((cam) => isHttpStreamUrl(cam.stream_url) || cam.transport_mode === 'relay' || Boolean(cam.device_identifier)),
    [filtered],
  )

  const streamCount = cameras.filter((c) => isCameraStreaming(c)).length
  const nonStreamCount = cameras.length - streamCount
  const pendingCount = cameras.filter((c) => ['DRAFT', 'CONNECTING', 'ONLINE_PENDING_VERIFICATION'].includes(String(c.lifecycle_status || '').toUpperCase())).length

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Live Camera Status"
        subtitle="Responsive multi-camera grid with on-demand secure streaming, lifecycle verification, FPS, resolution, and heartbeat monitoring."
        actions={
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-kpi-grid">
        <MetricCard label="Total Cameras" value={cameras.length} />
        <MetricCard label="Stream" value={streamCount} tone={streamCount > 0 ? 'success' : 'default'} />
        <MetricCard label="Non-Stream" value={nonStreamCount} tone={nonStreamCount > 0 ? 'warning' : 'default'} />
        <MetricCard label="Pending Verification" value={pendingCount} tone={pendingCount > 0 ? 'warning' : 'default'} />
      </div>

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input
            label="Search cameras"
            placeholder="Filter by ID, name, type, or lifecycle..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select label="Stream state" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All states</option>
            <option value="stream">Stream</option>
            <option value="non-stream">Non-Stream</option>
            <option value="pending">Pending Verification</option>
          </Select>
          <Select label="Camera type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="all">All types</option>
            <option value="integrated">Integrated</option>
            <option value="usb">USB</option>
            <option value="ip_rtsp">IP RTSP</option>
            <option value="ip_onvif">IP ONVIF</option>
          </Select>
        </div>
      </div>

      {liveStreamCameras.length > 0 && (
        <>
          <SectionHeading
            title="Live Camera Cards"
            subtitle="Click Stream on any card to issue a short-lived authorized stream URL and start live frames on demand."
          />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: 16 }}>
            {liveStreamCameras.map((cam) => (
              <LiveCameraFeedCard
                key={cam.id}
                camera={cam}
                formatTimestamp={formatTimestamp}
                onRetryHealth={onRefresh}
                onInspect={(target) => setSelectedCamera(target)}
              />
            ))}
          </div>
        </>
      )}

      <SectionHeading
        title="Registered Devices"
        subtitle="Complete authorized operational inventory."
      />
      <DataTable
        columns={[
          { key: 'id', header: 'Camera ID', numeric: true },
          { key: 'camera_name', header: 'Name' },
          {
            key: 'source_type',
            header: 'Type',
            render: (cam) => SOURCE_TYPE_LABELS[cam.source_type] || cam.source_type || 'USB',
          },
          {
            key: 'lifecycle',
            header: 'Lifecycle',
            render: (cam) => (
              <Badge tone={lifecycleTone(cam.lifecycle_status)}>
                {String(cam.lifecycle_status || 'ACTIVE').replace(/_/g, ' ')}
              </Badge>
            ),
          },
          {
            key: 'status',
            header: 'Stream Status',
            render: (cam) => {
              const streaming = isCameraStreaming(cam)
              return (
                <StatusIndicator
                  tone={streaming ? 'success' : 'neutral'}
                  label={streaming ? 'Stream' : 'Non-Stream'}
                />
              )
            },
          },
          {
            key: 'fps_res',
            header: 'Resolution / FPS',
            mono: true,
            render: (cam) => {
              const sh = cam.stream_health || {}
              if (!sh.resolution && sh.capture_fps == null) return '-'
              return `${sh.resolution || '-'}${sh.capture_fps != null ? ` @ ${sh.capture_fps}fps` : ''}`
            },
          },
          {
            key: 'heartbeat',
            header: 'Last Heartbeat',
            render: (cam) => formatTimestamp(cam.last_heartbeat_at),
          },
          {
            key: 'actions',
            header: 'Details',
            render: (cam) => (
              <Button variant="secondary" size="sm" onClick={() => setSelectedCamera(cam)}>
                Inspect
              </Button>
            ),
          },
        ]}
        rows={filtered}
        emptyTitle="No matching cameras"
        emptyDescription="Adjust your search or filter criteria."
      />

      <Dialog
        open={Boolean(selectedCamera)}
        title={selectedCamera ? `Camera Details: ${selectedCamera.camera_name}` : 'Camera Details'}
        onClose={() => setSelectedCamera(null)}
        cancelLabel="Close"
      >
        {selectedCamera && (
          <div className="ui-detail-grid">
            <div className="ui-detail-item"><span>Camera ID</span><strong className="mono">{selectedCamera.id}</strong></div>
            <div className="ui-detail-item"><span>Name</span><strong>{selectedCamera.camera_name}</strong></div>
            <div className="ui-detail-item"><span>Source Type</span><strong>{SOURCE_TYPE_LABELS[selectedCamera.source_type] || selectedCamera.source_type || 'USB'}</strong></div>
            <div className="ui-detail-item"><span>Lifecycle</span><strong>{selectedCamera.lifecycle_status || 'ACTIVE'}</strong></div>
            <div className="ui-detail-item"><span>Stream Status</span><strong>{isCameraStreaming(selectedCamera) ? 'Stream' : 'Non-Stream'}</strong></div>
            <div className="ui-detail-item"><span>Resolution / FPS</span><strong className="mono">{selectedCamera.stream_health?.resolution || '-'} {selectedCamera.stream_health?.capture_fps != null ? `@ ${selectedCamera.stream_health.capture_fps} fps` : ''}</strong></div>
            <div className="ui-detail-item"><span>Device ID</span><strong className="mono">{selectedCamera.device_identifier || 'Not set'}</strong></div>
            <div className="ui-detail-item"><span>Credentials</span><strong>{selectedCamera.has_credentials ? 'Encrypted at rest' : 'None'}</strong></div>
            <div className="ui-detail-item"><span>Last Heartbeat</span><strong>{formatTimestamp(selectedCamera.last_heartbeat_at)}</strong></div>
            <div className="ui-detail-item"><span>Latest Error</span><strong>{selectedCamera.stream_health?.error || selectedCamera.last_error || 'None'}</strong></div>
          </div>
        )}
      </Dialog>
    </div>
  )
}
