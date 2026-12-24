import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Info, Loader2, RefreshCw, Video, VideoOff, WifiOff } from 'lucide-react'
import { Badge, Button, DataTable, Dialog, Input, Select } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'

const STREAM_AUTO_REFRESH_MS = 10000
const STREAM_RETRY_MS = 8000

function isHttpStreamUrl(url) {
  const s = String(url || '').trim().toLowerCase()
  return s.startsWith('http://') || s.startsWith('https://')
}

function healthStatusOf(camera) {
  const sh = camera?.stream_health
  if (camera?.is_active === false) return 'INACTIVE'
  if (sh && sh.health_status && sh.health_status !== 'UNKNOWN') {
    return String(sh.health_status).toUpperCase()
  }
  if (camera?.is_online === false) return 'OFFLINE'
  return sh ? 'UNKNOWN' : 'ONLINE'
}

function healthTone(status) {
  if (status === 'HEALTHY' || status === 'ONLINE') return 'success'
  if (status === 'WARNING') return 'warning'
  if (status === 'OFFLINE' || status === 'CRITICAL') return 'error'
  return 'neutral'
}

function LiveCameraFeedCard({ camera, formatTimestamp, onRetryHealth }) {
  const [imgState, setImgState] = useState('loading') // loading | live | error
  const [retryKey, setRetryKey] = useState(0)
  const retryTimerRef = useRef(null)

  const streamUrl = String(camera.stream_url || '').trim()
  const sh = camera.stream_health || {}
  const status = healthStatusOf(camera)
  const isActive = camera.is_active !== false
  const backendReportsOffline = status === 'OFFLINE' || camera.is_online === false
  const shouldAttemptStream = isActive && isHttpStreamUrl(streamUrl) && !backendReportsOffline

  useEffect(() => {
    if (!shouldAttemptStream) {
      setImgState('error')
      return undefined
    }
    setImgState('loading')
    return undefined
  }, [streamUrl, shouldAttemptStream, retryKey])

  useEffect(() => {
    if (!isActive || !isHttpStreamUrl(streamUrl)) return undefined
    if (imgState !== 'error' && !backendReportsOffline) return undefined
    if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current)
    retryTimerRef.current = window.setTimeout(() => {
      if (typeof onRetryHealth === 'function') onRetryHealth()
      setRetryKey((k) => k + 1)
    }, STREAM_RETRY_MS)
    return () => {
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current)
    }
  }, [imgState, backendReportsOffline, isActive, streamUrl, onRetryHealth])

  const cacheBustedUrl = useMemo(() => {
    if (!streamUrl) return ''
    const sep = streamUrl.includes('?') ? '&' : '?'
    return `${streamUrl}${sep}_r=${retryKey}`
  }, [streamUrl, retryKey])

  const effectiveBadgeStatus = !isActive
    ? 'INACTIVE'
    : imgState === 'error' && status === 'HEALTHY'
      ? 'OFFLINE'
      : status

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
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Badge tone={isActive ? 'info' : 'neutral'}>{isActive ? 'Active' : 'Inactive'}</Badge>
          <Badge tone={healthTone(effectiveBadgeStatus)}>{effectiveBadgeStatus}</Badge>
        </div>
      </div>

      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '16 / 9',
          background: '#05070a',
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--border-subtle)',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {shouldAttemptStream && (
          <img
            key={cacheBustedUrl}
            src={cacheBustedUrl}
            alt={`Live video feed from ${camera.camera_name} (Camera ID ${camera.id})`}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              display: imgState === 'live' ? 'block' : 'none',
            }}
            onLoad={() => setImgState('live')}
            onError={() => setImgState('error')}
          />
        )}

        {shouldAttemptStream && imgState === 'loading' && (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 16 }}>
            <Loader2 size={22} aria-hidden="true" style={{ marginBottom: 6 }} />
            <div style={{ fontSize: 13, fontWeight: 600 }}>Connecting to live camera feed...</div>
          </div>
        )}

        {(!shouldAttemptStream || imgState === 'error') && (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 18 }}>
            <VideoOff size={26} aria-hidden="true" style={{ marginBottom: 8, color: 'var(--status-error)' }} />
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
              {!isActive ? 'Camera Inactive' : 'Camera Feed OFFLINE'}
            </div>
            <div style={{ fontSize: 12, marginTop: 4, maxWidth: 340 }}>
              {!isActive
                ? 'This camera is deactivated in Camera Management.'
                : sh.error || 'Stream tunnel or local webcam service is unreachable. Retrying automatically...'}
            </div>
            {isActive && (
              <Button
                variant="secondary"
                size="sm"
                style={{ marginTop: 10 }}
                onClick={() => {
                  if (typeof onRetryHealth === 'function') onRetryHealth()
                  setRetryKey((k) => k + 1)
                }}
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>Retry Stream</span>
              </Button>
            )}
          </div>
        )}
      </div>

      <dl className="ui-kv-list">
        <div className="ui-kv-row"><dt>Connection Health</dt><dd>{sh.health_status || effectiveBadgeStatus}</dd></div>
        <div className="ui-kv-row"><dt>Stream URL Status</dt><dd className="mono">{sh.stream_url_status || (streamUrl ? 'configured' : 'not_configured')}</dd></div>
        <div className="ui-kv-row"><dt>Resolution</dt><dd className="mono">{sh.resolution || '-'}</dd></div>
        <div className="ui-kv-row"><dt>Capture FPS</dt><dd className="mono">{sh.capture_fps != null ? `${sh.capture_fps} fps${sh.target_fps ? ` / ${sh.target_fps}` : ''}` : '-'}</dd></div>
        <div className="ui-kv-row"><dt>Last Frame Received</dt><dd>{formatTimestamp(sh.last_frame_at || camera.last_message_at)}</dd></div>
        <div className="ui-kv-row"><dt>Last Frame Age</dt><dd className="mono">{sh.last_frame_age_seconds != null ? `${sh.last_frame_age_seconds}s` : '-'}</dd></div>
        <div className="ui-kv-row"><dt>Stream URL</dt><dd className="mono ui-kv-wrap">{streamUrl || 'Not configured'}</dd></div>
      </dl>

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
      if (statusFilter === 'online') return cam.is_active !== false && cam.is_online !== false
      if (statusFilter === 'offline') return cam.is_active !== false && cam.is_online === false
      if (statusFilter === 'inactive') return cam.is_active === false
      return true
    })
  }, [cameras, search, statusFilter])

  const liveStreamCameras = useMemo(
    () => filtered.filter((cam) => isHttpStreamUrl(cam.stream_url)),
    [filtered],
  )

  const onlineCount = cameras.filter((c) => c.is_active !== false && c.is_online !== false).length
  const offlineCount = cameras.filter((c) => c.is_active !== false && c.is_online === false).length
  const inactiveCount = cameras.filter((c) => c.is_active === false).length

  return (
    <div className="ui-section-stack">
      <div className="ui-banner ui-banner-info">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Info size={15} aria-hidden="true" />
          <span>
            Live camera online status is driven strictly by real stream health checks (<code>/health</code> + recent frame timestamps) and <code>cameras.is_active</code> — never fabricated. Auto-refreshes every 10s.
          </span>
        </span>
      </div>

      <div className="ui-kpi-grid">
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Total Cameras</div>
          <div className="ui-kpi-value">{cameras.length}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Online</div>
          <div className="ui-kpi-value" style={{ color: 'var(--status-success)' }}>{onlineCount}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Offline</div>
          <div className="ui-kpi-value" style={{ color: offlineCount > 0 ? 'var(--status-error)' : 'var(--text-primary)' }}>{offlineCount}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Inactive</div>
          <div className="ui-kpi-value">{inactiveCount}</div>
        </div>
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
            label="Connection state"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All states</option>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
            <option value="inactive">Inactive</option>
          </Select>
        </div>
        <Button variant="secondary" onClick={onRefresh}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      {liveStreamCameras.length > 0 && (
        <>
          <div className="ui-monitoring-subheading">
            <h3>Live Camera Feeds</h3>
            <span>Direct HTTP(S) live stream feeds with automatic reconnect</span>
          </div>
          <div className="ui-ssl-grid">
            {liveStreamCameras.map((cam) => (
              <LiveCameraFeedCard
                key={cam.id}
                camera={cam}
                formatTimestamp={formatTimestamp}
                onRetryHealth={onRefresh}
              />
            ))}
          </div>
        </>
      )}

      <DataTable
        columns={[
          { key: 'id', header: 'Camera ID', numeric: true },
          { key: 'camera_name', header: 'Name' },
          {
            key: 'status',
            header: 'Connection Status',
            render: (cam) => {
              const st = healthStatusOf(cam)
              if (cam.is_active === false) return <Badge tone="neutral">Inactive</Badge>
              if (st === 'WARNING') return <Badge tone="warning" icon={AlertTriangle}>Warning</Badge>
              if (cam.is_online === false || st === 'OFFLINE') return <Badge tone="error" icon={WifiOff}>Offline</Badge>
              return <Badge tone="success" icon={CheckCircle2}>Online</Badge>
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
            <div className="ui-detail-item"><span>Active</span><strong>{selectedCamera.is_active !== false ? 'Yes' : 'No'}</strong></div>
            <div className="ui-detail-item"><span>Online</span><strong>{selectedCamera.is_online !== false ? 'Online' : 'Offline'}</strong></div>
            <div className="ui-detail-item"><span>Stream Health</span><strong>{selectedCamera.stream_health?.health_status || healthStatusOf(selectedCamera)}</strong></div>
            <div className="ui-detail-item"><span>Resolution / FPS</span><strong className="mono">{selectedCamera.stream_health?.resolution || '-'} {selectedCamera.stream_health?.capture_fps != null ? `@ ${selectedCamera.stream_health.capture_fps} fps` : ''}</strong></div>
            <div className="ui-detail-item"><span>IP Address</span><strong className="mono">{selectedCamera.ip_address || 'Not configured'}</strong></div>
            <div className="ui-detail-item"><span>Stream URL</span><strong className="mono">{selectedCamera.stream_url || 'Not configured'}</strong></div>
            <div className="ui-detail-item"><span>Last Heartbeat</span><strong>{formatTimestamp(selectedCamera.last_heartbeat_at)}</strong></div>
            <div className="ui-detail-item"><span>Last Frame</span><strong>{formatTimestamp(selectedCamera.stream_health?.last_frame_at || selectedCamera.last_message_at)}</strong></div>
            <div className="ui-detail-item"><span>Latest Error</span><strong>{selectedCamera.stream_health?.error || selectedCamera.last_error || 'None'}</strong></div>
            <div className="ui-detail-item"><span>Health Source</span><strong>Live /health probe (never fabricated)</strong></div>
          </div>
        )}
      </Dialog>
    </div>
  )
}
