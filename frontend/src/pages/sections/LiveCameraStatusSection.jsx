import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Loader2,
  RefreshCw,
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
import { usePreferences } from '../../context/PreferencesContext'

const STREAM_AUTO_REFRESH_MS = 10000
const STREAM_RETRY_MS = 8000

function isHttpStreamUrl(url) {
  const s = String(url || '').trim().toLowerCase()
  return s.startsWith('http://') || s.startsWith('https://')
}

function isCameraStreaming(camera) {
  if (!camera) return false
  if (camera.is_active === false || camera.is_online === false) return false
  const shStatus = String(camera.stream_health?.health_status || '').toUpperCase()
  if (shStatus === 'OFFLINE' || shStatus === 'CRITICAL') return false
  return true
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
  const sh = camera.stream_health || {}
  const backendStreaming = isCameraStreaming(camera)
  const shouldAttemptStream = backendStreaming && isHttpStreamUrl(streamUrl)

  useEffect(() => {
    if (!shouldAttemptStream) {
      setImgState('error')
      return undefined
    }
    setImgState('loading')
    return undefined
  }, [streamUrl, shouldAttemptStream, retryKey])

  useEffect(() => {
    if (!isHttpStreamUrl(streamUrl)) return undefined
    if (imgState !== 'error' && backendStreaming) return undefined
    if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current)
    retryTimerRef.current = window.setTimeout(() => {
      if (typeof onRetryHealthRef.current === 'function') onRetryHealthRef.current()
      setRetryKey((k) => k + 1)
    }, STREAM_RETRY_MS)
    return () => {
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current)
    }
  }, [imgState, backendStreaming, streamUrl])

  const cacheBustedUrl = useMemo(() => {
    if (!streamUrl) return ''
    const sep = streamUrl.includes('?') ? '&' : '?'
    return `${streamUrl}${sep}_r=${retryKey}`
  }, [streamUrl, retryKey])

  const effectiveStreaming = backendStreaming && imgState !== 'error'
  const streamLabel = effectiveStreaming ? 'Stream' : 'Non-Stream'

  return (
    <div className="ui-service-panel" data-testid={`live-camera-card-${camera.id}`}>
      <div className="ui-service-panel-head">
        <span className="ui-service-panel-title">
          <Video size={16} aria-hidden="true" />
          <span>{camera.camera_name}</span>
          <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 500 }}>
            ID {camera.id}
          </span>
        </span>
        <Badge tone={effectiveStreaming ? 'success' : 'neutral'}>{streamLabel}</Badge>
      </div>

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

      <div className="ui-camera-meta-bar">
        <div className="ui-camera-meta-item">
          <span>Stream Status</span>
          <strong>{streamLabel}</strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>Capture FPS</span>
          <strong className="mono">
            {sh.capture_fps != null ? `${sh.capture_fps} fps${sh.target_fps ? ` / ${sh.target_fps}` : ''}` : '-'}
          </strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>Resolution</span>
          <strong className="mono">{sh.resolution || '-'}</strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>Last Heartbeat</span>
          <strong>{formatTimestamp(camera.last_heartbeat_at || sh.last_frame_at || camera.last_message_at)}</strong>
        </div>
      </div>

      <details className="ui-disclosure" style={{ marginTop: 2 }}>
        <summary>
          <span>Stream diagnostics</span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>
            {sh.stream_url_status || (streamUrl ? 'configured' : 'not_configured')}
          </span>
        </summary>
        <div className="ui-disclosure-body" style={{ paddingTop: 10 }}>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Last Frame Received</dt><dd>{formatTimestamp(sh.last_frame_at || camera.last_message_at)}</dd></div>
            <div className="ui-kv-row"><dt>Last Frame Age</dt><dd className="mono">{sh.last_frame_age_seconds != null ? `${sh.last_frame_age_seconds}s` : '-'}</dd></div>
            <div className="ui-kv-row"><dt>Stream URL</dt><dd className="mono ui-kv-wrap">{streamUrl || 'Not configured'}</dd></div>
          </dl>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
            <Button variant="secondary" size="sm" onClick={() => onInspect(camera)}>
              Full Details
            </Button>
          </div>
        </div>
      </details>

      {sh.error && (
        <div className="ui-error-item" role="alert">
          <span className="ui-error-item-detail" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={13} style={{ color: 'var(--status-warning)' }} aria-hidden="true" />
            <span>{sh.error}</span>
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
        const hay = `${cam.id} ${cam.camera_name || ''} ${cam.ip_address || ''} ${cam.stream_url || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      const streaming = isCameraStreaming(cam)
      if (statusFilter === 'stream') return streaming
      if (statusFilter === 'non-stream') return !streaming
      return true
    })
  }, [cameras, search, statusFilter])

  const liveStreamCameras = useMemo(
    () => filtered.filter((cam) => isHttpStreamUrl(cam.stream_url)),
    [filtered],
  )

  const streamCount = cameras.filter((c) => isCameraStreaming(c)).length
  const nonStreamCount = cameras.length - streamCount

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Live Camera Status"
        subtitle="Real-time Stream and Non-Stream status, FPS and heartbeat monitoring across registered cameras. Auto-refreshes every 10s."
        actions={
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-kpi-grid">
        <MetricCard label="Total Cameras" value={cameras.length} />
        <MetricCard
          label="Stream"
          value={streamCount}
          tone={streamCount > 0 ? 'success' : 'default'}
        />
        <MetricCard
          label="Non-Stream"
          value={nonStreamCount}
          tone={nonStreamCount > 0 ? 'warning' : 'default'}
        />
      </div>

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input
            label="Search cameras"
            placeholder="Filter by ID, name, IP, or Stream URL..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            label="Stream state"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All states</option>
            <option value="stream">Stream</option>
            <option value="non-stream">Non-Stream</option>
          </Select>
        </div>
      </div>

      {liveStreamCameras.length > 0 && (
        <>
          <SectionHeading
            title="Live Camera Feeds"
            subtitle="Registered HTTP(S) live feeds with automatic health verification and reconnect."
          />
          <div className="ui-ssl-grid">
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
        subtitle="Complete operational inventory of cameras."
      />
      <DataTable
        columns={[
          { key: 'id', header: 'Camera ID', numeric: true },
          { key: 'camera_name', header: 'Name' },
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
            key: 'last_message',
            header: 'Last Frame',
            render: (cam) => formatTimestamp(cam.stream_health?.last_frame_at || cam.last_message_at),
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
            <div className="ui-detail-item"><span>Stream Status</span><strong>{isCameraStreaming(selectedCamera) ? 'Stream' : 'Non-Stream'}</strong></div>
            <div className="ui-detail-item"><span>Resolution / FPS</span><strong className="mono">{selectedCamera.stream_health?.resolution || '-'} {selectedCamera.stream_health?.capture_fps != null ? `@ ${selectedCamera.stream_health.capture_fps} fps` : ''}</strong></div>
            <div className="ui-detail-item"><span>IP Address</span><strong className="mono">{selectedCamera.ip_address || 'Not configured'}</strong></div>
            <div className="ui-detail-item"><span>Stream URL</span><strong className="mono">{selectedCamera.stream_url || 'Not configured'}</strong></div>
            <div className="ui-detail-item"><span>Last Heartbeat</span><strong>{formatTimestamp(selectedCamera.last_heartbeat_at)}</strong></div>
            <div className="ui-detail-item"><span>Last Frame</span><strong>{formatTimestamp(selectedCamera.stream_health?.last_frame_at || selectedCamera.last_message_at)}</strong></div>
            <div className="ui-detail-item"><span>Latest Error</span><strong>{selectedCamera.stream_health?.error || selectedCamera.last_error || 'None'}</strong></div>
            <div className="ui-detail-item"><span>Health Source</span><strong>Live /health probe</strong></div>
          </div>
        )}
      </Dialog>
    </div>
  )
}
