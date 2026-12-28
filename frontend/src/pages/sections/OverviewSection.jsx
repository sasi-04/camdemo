import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldCheck,
  Video,
  VideoOff,
  XCircle,
} from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  MetricCard,
  PageHeader,
  SectionHeading,
  StatusIndicator,
} from '../../components/ui'
import { useCameraStream, useCameraStreamManager } from '../../context/CameraStreamContext'
import { STREAM_STATES } from '../../services/cameraStreamManager'
import { AuthenticatedStreamView } from '../../components/camera/AuthenticatedStreamView'
import { usePreferences } from '../../context/PreferencesContext'
import {
  deriveOverallHealth,
  deriveSystemAlerts,
  getServiceHealthMatrix,
} from './monitoringUtils'

function isHttpStreamUrl(url) {
  const s = String(url || '').trim().toLowerCase()
  return s.startsWith('http://') || s.startsWith('https://')
}

function OverviewCameraPreview({ camera, formatTimestamp, onOpenCamera }) {
  const manager = useCameraStreamManager()
  const streamEntry = useCameraStream(camera?.id)
  const [imgState, setImgState] = useState('loading') // loading | live | error
  const streamUrl = String(camera?.stream_url || '').trim()
  const isRelay = camera?.transport_mode === 'relay' || (!streamUrl && Boolean(camera?.device_identifier))
  const sh = camera?.stream_health || {}
  const adminStarted = Boolean(camera?.stream_started_by_admin || sh.stream_started_by_admin)
  const isRelaySessionActive = isRelay && Boolean(
    adminStarted ||
    (streamEntry && [
      STREAM_STATES.STARTING,
      STREAM_STATES.CONNECTING,
      STREAM_STATES.RECEIVING_FRAMES,
      STREAM_STATES.STREAMING,
      STREAM_STATES.RECONNECTING,
    ].includes(streamEntry.lifecycleState))
  )
  const isStreamEnabled = camera?.is_active !== false && camera?.is_online !== false && String(sh.health_status || '').toUpperCase() !== 'OFFLINE'
  const canStream = !isRelay && isStreamEnabled && isHttpStreamUrl(streamUrl)

  useEffect(() => {
    if (isRelay) return
    setImgState(canStream ? 'loading' : 'error')
  }, [isRelay, canStream, streamUrl])

  const effectiveStream = isRelay
    ? (streamEntry?.lifecycleState === STREAM_STATES.STREAMING)
    : (isStreamEnabled && imgState !== 'error')
  const streamLabel = isRelay
    ? (effectiveStream ? 'Streaming' : (isRelaySessionActive ? (streamEntry?.lifecycleState || 'Starting') : 'Non-Stream'))
    : (effectiveStream ? 'Stream' : 'Non-Stream')
  const streamTone = effectiveStream ? 'success' : (isRelaySessionActive ? 'warning' : 'neutral')

  return (
    <div className="ui-service-panel" data-testid={`overview-camera-${camera.id}`}>
      <div className="ui-service-panel-head">
        <span className="ui-service-panel-title">
          <Video size={15} aria-hidden="true" />
          <span>{camera.camera_name}</span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>
            ID {camera.id}
          </span>
        </span>
        <StatusIndicator tone={streamTone} label={streamLabel} />
      </div>

      {isRelay ? (
        isRelaySessionActive ? (
          <AuthenticatedStreamView
            cameraId={camera.id}
            cameraName={camera.camera_name}
            isActive={camera.is_active !== false}
            isOnline={Boolean(streamEntry?.cameraOnline ?? isStreamEnabled)}
          />
        ) : (
          <div className="ui-video-frame">
            <div className="ui-video-fallback">
              <Video size={22} aria-hidden="true" style={{ color: isStreamEnabled ? 'var(--status-success)' : 'var(--text-muted)' }} />
              <div className="ui-video-fallback-title">
                {isStreamEnabled ? 'Ready — click Stream to start' : 'Non-Stream'}
              </div>
              <Button
                variant="primary"
                size="sm"
                style={{ marginTop: 6 }}
                disabled={Boolean(streamEntry?.isPending)}
                onClick={() => void manager.startStream(camera.id, { cameraName: camera.camera_name })}
              >
                <span>{streamEntry?.isPending ? 'Starting...' : 'Stream'}</span>
              </Button>
            </div>
          </div>
        )
      ) : (
        <div className="ui-video-frame">
          {canStream && (
            <img
              src={streamUrl}
              alt={`Live video feed from ${camera.camera_name} (Camera ID ${camera.id})`}
              style={{ display: imgState === 'live' ? 'block' : 'none' }}
              onLoad={() => setImgState('live')}
              onError={() => setImgState('error')}
            />
          )}
          {canStream && imgState === 'loading' && (
            <div className="ui-video-fallback">
              <Video size={22} aria-hidden="true" />
              <div className="ui-video-fallback-title">Connecting to camera stream...</div>
              <div className="ui-video-fallback-sub">Waiting for live frame from {camera.camera_name}.</div>
            </div>
          )}
          {(!canStream || imgState === 'error') && (
            <div className="ui-video-fallback">
              <VideoOff size={22} aria-hidden="true" style={{ color: 'var(--status-error)' }} />
              <div className="ui-video-fallback-title">Non-Stream</div>
              <div className="ui-video-fallback-sub">
                {sh.error || 'No live video stream currently reachable.'}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="ui-camera-meta-bar">
        <div className="ui-camera-meta-item">
          <span>Stream Status</span>
          <strong>{streamLabel}</strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>FPS</span>
          <strong className="mono">
            {sh.capture_fps != null ? `${sh.capture_fps} fps` : 'N/A'}
          </strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>Last Heartbeat</span>
          <strong>{formatTimestamp(camera.last_heartbeat_at || sh.last_frame_at || camera.last_message_at)}</strong>
        </div>
        <div className="ui-camera-meta-item">
          <span>Camera ID</span>
          <strong className="mono">{camera.id}</strong>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 2 }}>
        {isRelay && isRelaySessionActive && (
          <Button
            variant="secondary"
            size="sm"
            disabled={Boolean(streamEntry?.isPending)}
            onClick={() => void manager.stopStream(camera.id, { stopSource: true })}
          >
            <span>Stop</span>
          </Button>
        )}
        <Button variant="primary" size="sm" onClick={onOpenCamera}>
          <span>Open Camera</span>
          <ArrowRight size={13} aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}

export function OverviewSection({
  cameras = [],
  activeCameras = [],
  queueStatus,
  systemMonitoring,
  dlqMessages = [],
  passengerValidations = [],
  todayValidationSummary = null,
  alertsPayload = null,
  wsStatus = 'disconnected',
  lastRefreshedAt = null,
  onRefresh,
  onNavigate,
}) {
  const { formatTimestamp } = usePreferences()
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30000)
    return () => window.clearInterval(id)
  }, [])

  const services = useMemo(
    () => getServiceHealthMatrix({ queueStatus, systemMonitoring, hasLoadedData: true, wsStatus }),
    [queueStatus, systemMonitoring, wsStatus]
  )
  const overall = useMemo(
    () => deriveOverallHealth({ systemMonitoring, services }),
    [systemMonitoring, services]
  )
  const alerts = useMemo(() => {
    if (Array.isArray(alertsPayload?.alerts) && alertsPayload.alerts.length > 0) {
      return alertsPayload.alerts.filter((a) => !a.acknowledged)
    }
    return deriveSystemAlerts({
      queueStatus,
      cameras,
      dlqMessages,
      systemMonitoring,
      apiConnected: true,
    })
  }, [alertsPayload, queueStatus, cameras, dlqMessages, systemMonitoring])

  const streamingCameras = cameras.filter((c) => c.is_active !== false && c.is_online !== false).length
  const nonStreamCameras = cameras.length - streamingCameras

  // Real today's passenger validation counts (never fabricated)
  const validationCounts = useMemo(() => {
    if (todayValidationSummary && typeof todayValidationSummary.total === 'number') {
      return {
        total: todayValidationSummary.total,
        valid: todayValidationSummary.valid_count ?? 0,
        rejected: todayValidationSummary.invalid_count ?? 0,
      }
    }
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    let total = 0
    let valid = 0
    let rejected = 0
    for (const row of passengerValidations) {
      if (!row.received_at) continue
      const dt = new Date(row.received_at)
      if (!Number.isNaN(dt.getTime()) && dt >= startOfToday) {
        total += 1
        if (row.is_valid) valid += 1
        else rejected += 1
      }
    }
    return { total, valid, rejected }
  }, [todayValidationSummary, passengerValidations])

  // Prefer the real HTTP(S) streaming production camera (e.g. WEB CAM ID 5), fallback to first camera
  const primaryCamera = useMemo(() => {
    const streaming = cameras.find((c) => c.is_active !== false && isHttpStreamUrl(c.stream_url))
    if (streaming) return streaming
    const anyStreaming = cameras.find((c) => isHttpStreamUrl(c.stream_url))
    if (anyStreaming) return anyStreaming
    return cameras[0] || null
  }, [cameras])

  const otherCameras = useMemo(
    () => (primaryCamera ? cameras.filter((c) => c.id !== primaryCamera.id) : []),
    [cameras, primaryCamera]
  )

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Operations Overview"
        subtitle="Monitor camera availability, passenger validations and system performance."
        meta={
          <>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Clock size={12} aria-hidden="true" />
              <span>{now.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
            </span>
            <span>
              Last refreshed: {lastRefreshedAt ? formatTimestamp(lastRefreshedAt) : 'Just now'}
            </span>
            <StatusIndicator tone={overall.tone} label={`System: ${overall.label}`} />
          </>
        }
        actions={
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      {/* Row 1: 6 compact enterprise KPI blocks */}
      <div className="ui-metric-strip">
        <MetricCard
          label="Total Cameras"
          value={cameras.length}
          sublabel={`${streamingCameras} Stream · ${nonStreamCameras} Non-Stream`}
          icon={Camera}
        />
        <MetricCard
          label="Stream Cameras"
          value={streamingCameras}
          sublabel={nonStreamCameras > 0 ? `${nonStreamCameras} Non-Stream` : 'All streaming'}
          tone={nonStreamCameras > 0 ? 'warning' : streamingCameras > 0 ? 'success' : 'default'}
          icon={Video}
        />
        <MetricCard
          label="Today's Validations"
          value={validationCounts.total}
          sublabel="Recorded since 00:00"
        />
        <MetricCard
          label="Valid Passengers"
          value={validationCounts.valid}
          sublabel="Approved (201)"
          tone={validationCounts.valid > 0 ? 'success' : 'default'}
          icon={CheckCircle2}
        />
        <MetricCard
          label="Rejected Passengers"
          value={validationCounts.rejected}
          sublabel="Invalid / denied"
          tone={validationCounts.rejected > 0 ? 'error' : 'default'}
          icon={XCircle}
        />
        <MetricCard
          label="Overall System Health"
          value={overall.label}
          sublabel={`${services.filter((s) => s.tone === 'success').length} / ${services.length} healthy`}
          tone={overall.tone === 'neutral' ? 'default' : overall.tone}
          icon={ShieldCheck}
        />
      </div>

      {/* Row 2: Live Camera Overview & Latest Passenger Validations */}
      <div className="ui-overview-grid-main">
        <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <SectionHeading
            title="Live Camera Overview"
            subtitle="Active production camera preview and stream status."
            action={
              <Button variant="ghost" size="sm" onClick={() => onNavigate('live-cameras')}>
                View all
              </Button>
            }
          />
          {primaryCamera ? (
            <OverviewCameraPreview
              camera={primaryCamera}
              formatTimestamp={formatTimestamp}
              onOpenCamera={() => onNavigate('live-cameras')}
            />
          ) : (
            <div className="ui-state-box">
              <h4>No cameras registered</h4>
              <p>Registered production cameras will appear here once configured.</p>
            </div>
          )}

          {otherCameras.length > 0 && (
            <div className="ui-status-list" style={{ borderTop: '1px solid var(--border-divider)', paddingTop: 6 }}>
              {otherCameras.slice(0, 4).map((cam) => (
                <div className="ui-status-row" key={cam.id}>
                  <div className="ui-status-row-info">
                    <strong>{cam.camera_name}</strong>
                    <small className="mono">ID {cam.id}</small>
                  </div>
                  <StatusIndicator
                    tone={cam.is_active !== false && cam.is_online !== false ? 'success' : 'neutral'}
                    label={cam.is_active !== false && cam.is_online !== false ? 'Stream' : 'Non-Stream'}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <SectionHeading
            title="Passenger Validation"
            subtitle="Latest passenger validation events recorded in PostgreSQL."
            action={
              <Button variant="ghost" size="sm" onClick={() => onNavigate('passenger-validation')}>
                View all
              </Button>
            }
          />
          <DataTable
            columns={[
              { key: 'bus_id', header: 'Bus ID', mono: true },
              {
                key: 'passenger_name',
                header: 'Passenger',
                render: (row) => row.passenger_name || '-',
              },
              { key: 'username', header: 'Username / ID', mono: true },
              {
                key: 'is_valid',
                header: 'Status',
                render: (row) => (
                  <Badge tone={row.is_valid ? 'success' : 'error'}>
                    {row.is_valid ? `${row.status_code} VALID` : `${row.status_code} INVALID`}
                  </Badge>
                ),
              },
              {
                key: 'received_at',
                header: 'Received Time',
                render: (row) => formatTimestamp(row.received_at),
              },
            ]}
            rows={passengerValidations.slice(0, 8)}
            emptyTitle="No recent passenger events"
            emptyDescription="Validated passenger records appear here once processed."
          />
        </section>
      </div>

      {/* Row 3: System Health (compact status rows) & Alerts */}
      <div className="ui-overview-grid-bottom">
        <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionHeading
            title="System Health"
            subtitle="Live status across core services, host and TLS certificates."
            action={
              <Button variant="ghost" size="sm" onClick={() => onNavigate('system-monitoring')}>
                System Health
              </Button>
            }
          />
          <div className="ui-status-list">
            {services.map((svc) => (
              <div className="ui-status-row" key={svc.id}>
                <div className="ui-status-row-info">
                  <strong>{svc.name}</strong>
                  <small>{svc.detail}</small>
                </div>
                <StatusIndicator tone={svc.tone} label={svc.state} />
              </div>
            ))}
          </div>
        </section>

        <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <SectionHeading
            title="Alerts"
            subtitle="Active warnings and operational faults requiring attention."
            action={
              <Button variant="ghost" size="sm" onClick={() => onNavigate('alerts')}>
                Alerts &amp; Notifications
              </Button>
            }
          />
          {alerts.length === 0 ? (
            <div
              className="ui-banner ui-banner-success"
              role="status"
              style={{ justifyContent: 'flex-start', padding: '14px 16px' }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={16} aria-hidden="true" />
                <span>All monitored services are operating normally.</span>
              </span>
            </div>
          ) : (
            <div className="ui-status-list">
              {alerts.slice(0, 6).map((alert) => (
                <div className="ui-status-row" key={alert.alert_id || alert.id}>
                  <div className="ui-status-row-info">
                    <strong>{alert.title}</strong>
                    <small style={{ whiteSpace: 'normal' }}>{alert.description}</small>
                  </div>
                  <Badge
                    tone={alert.severity === 'critical' ? 'error' : 'warning'}
                    icon={AlertTriangle}
                  >
                    {alert.severity}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
