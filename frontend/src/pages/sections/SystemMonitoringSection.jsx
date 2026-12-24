import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Container,
  Cpu,
  Database,
  Globe,
  HardDrive,
  Lock,
  PlugZap,
  Radio,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Unplug,
  Wifi,
} from 'lucide-react'
import { Badge, Button } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'

const AUTO_REFRESH_MS = 15000

function normalizeStatus(raw) {
  const s = String(raw || 'UNKNOWN').toUpperCase()
  if (['HEALTHY', 'WARNING', 'CRITICAL', 'OFFLINE', 'UNKNOWN', 'EXPIRED'].includes(s)) {
    return s
  }
  return 'UNKNOWN'
}

function statusTone(status) {
  const s = normalizeStatus(status)
  if (s === 'HEALTHY') return 'success'
  if (s === 'WARNING') return 'warning'
  if (s === 'CRITICAL' || s === 'OFFLINE' || s === 'EXPIRED') return 'error'
  return 'neutral'
}

function meterTone(status) {
  const tone = statusTone(status)
  if (tone === 'success') return 'ui-meter-success'
  if (tone === 'warning') return 'ui-meter-warning'
  if (tone === 'error') return 'ui-meter-error'
  return 'ui-meter-neutral'
}

function pctTone(pct, warn, crit) {
  if (pct == null || Number.isNaN(Number(pct))) return 'neutral'
  const n = Number(pct)
  if (n >= crit) return 'error'
  if (n >= warn) return 'warning'
  return 'success'
}

function formatDuration(seconds) {
  const secs = Math.max(0, Math.floor(Number(seconds || 0)))
  const d = Math.floor(secs / 86400)
  const h = Math.floor((secs % 86400) / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

function SslCertificateCard({ cert, formatTimestamp }) {
  const st = normalizeStatus(cert?.status)
  const tone = statusTone(st)
  const days = cert?.days_remaining
  const Icon = st === 'HEALTHY' ? ShieldCheck : st === 'EXPIRED' || st === 'CRITICAL' ? ShieldOff : ShieldAlert
  // Progress bar scales cleanly against a 90-day standard window (capped at 100%)
  const pct = days == null ? 0 : Math.max(0, Math.min(100, Math.round((Math.max(0, days) / 90) * 100)))
  const verifyLabel = cert?.verified
    ? 'Verified (Chain & Hostname OK)'
    : cert?.verification_status === 'disabled'
      ? 'TLS Disabled'
      : cert?.verification_status === 'unreachable' || cert?.verification_status === 'timeout' || cert?.verification_status === 'dns_error'
        ? `Unreachable (${cert.verification_status})`
        : cert?.verification_status === 'failed'
          ? 'Verification Failed'
          : 'Unknown'

  return (
    <div className="ui-service-panel" data-testid={`ssl-card-${cert?.id || 'unknown'}`}>
      <div className="ui-service-panel-head">
        <span className="ui-service-panel-title">
          <Icon size={16} aria-hidden="true" />
          <span>{cert?.label || 'SSL Certificate'}</span>
        </span>
        <Badge tone={tone}>{st}</Badge>
      </div>

      {cert?.id === 'mqtt_broker' && (
        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          Internal broker TLS certificate (separate from the public website SSL certificate).
        </div>
      )}

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600 }}>
          <span>Days Remaining</span>
          <span className="mono">
            {days != null
              ? (days < 0 ? `Expired (${days}d)` : days === 0 && cert?.expires_in_hours != null ? `${cert.expires_in_hours}h` : `${days} days`)
              : 'Unknown'}
          </span>
        </div>
        <div className="ui-meter-track" aria-label={`SSL days remaining: ${days ?? 'unknown'}`}>
          <div className={`ui-meter-fill ${meterTone(st)}`} style={{ width: `${pct}%` }} />
        </div>
      </div>

      <dl className="ui-kv-list">
        <div className="ui-kv-row"><dt>Domain / Endpoint</dt><dd className="mono ui-kv-wrap">{cert?.domain || cert?.endpoint || '-'}</dd></div>
        <div className="ui-kv-row"><dt>Termination</dt><dd className="ui-kv-wrap">{cert?.termination || '-'}</dd></div>
        <div className="ui-kv-row"><dt>Subject CN</dt><dd className="mono ui-kv-wrap">{cert?.subject_cn || cert?.subject || 'Unknown'}</dd></div>
        <div className="ui-kv-row"><dt>Issuer</dt><dd className="ui-kv-wrap">{cert?.issuer_cn || cert?.issuer || 'Unknown'}</dd></div>
        {Array.isArray(cert?.san) && cert.san.length > 0 && (
          <div className="ui-kv-row"><dt>SANs</dt><dd className="mono ui-kv-wrap">{cert.san.join(', ')}</dd></div>
        )}
        <div className="ui-kv-row"><dt>Valid From</dt><dd>{cert?.valid_from ? formatTimestamp(cert.valid_from) : 'Unknown'}</dd></div>
        <div className="ui-kv-row"><dt>Expiration Date</dt><dd>{cert?.expires_at ? formatTimestamp(cert.expires_at) : 'Unknown'}</dd></div>
        <div className="ui-kv-row"><dt>Chain Verification</dt><dd>{verifyLabel}</dd></div>
        <div className="ui-kv-row"><dt>Protocol / Cipher</dt><dd className="mono ui-kv-wrap">{cert?.protocol ? `${cert.protocol}${cert.cipher ? ` · ${cert.cipher}` : ''}` : '-'}</dd></div>
        <div className="ui-kv-row"><dt>Last Checked</dt><dd>{cert?.last_checked_at ? formatTimestamp(cert.last_checked_at) : '-'}</dd></div>
      </dl>

      {cert?.error && (
        <div className="ui-error-item" role="alert">
          <span className="ui-error-item-detail"><strong>Detail:</strong> {cert.error}</span>
        </div>
      )}
    </div>
  )
}

export function SystemMonitoringSection({
  queueStatus,
  systemMonitoring,
  wsStatus = 'disconnected',
  onRefresh,
  onForceRefresh,
  canControlMqtt = false,
  mqttControlBusy = false,
  onDisconnectMqtt,
  onReconnectMqtt,
}) {
  const { formatTimestamp } = usePreferences()
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const onRefreshRef = useRef(onRefresh)

  useEffect(() => {
    onRefreshRef.current = onRefresh
  }, [onRefresh])

  useEffect(() => {
    if (!autoRefresh) return undefined
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible' && typeof onRefreshRef.current === 'function') {
        onRefreshRef.current()
      }
    }, AUTO_REFRESH_MS)
    return () => window.clearInterval(id)
  }, [autoRefresh])

  const handleManualRefresh = async () => {
    setRefreshing(true)
    try {
      if (typeof onForceRefresh === 'function') {
        await onForceRefresh()
      } else if (typeof onRefresh === 'function') {
        await onRefresh()
      }
    } finally {
      setRefreshing(false)
    }
  }

  const api = systemMonitoring?.api || {}
  const mqtt = systemMonitoring?.mqtt || systemMonitoring?.emqx || queueStatus?.mqtt || {}
  const redis = systemMonitoring?.redis || queueStatus?.redis || {}
  const worker = systemMonitoring?.worker || queueStatus?.worker || {}
  const pg = systemMonitoring?.postgresql || {}
  const wsInfo = systemMonitoring?.websocket || {}
  const website = systemMonitoring?.website || {}
  const sslWeb = systemMonitoring?.ssl_certificates?.website || { id: 'website', label: 'Public Website SSL', status: 'UNKNOWN' }
  const sslMqtt = systemMonitoring?.ssl_certificates?.mqtt_broker || { id: 'mqtt_broker', label: 'MQTT Broker TLS (Internal CA)', status: 'UNKNOWN' }
  const host = systemMonitoring?.host || {}
  const containers = Array.isArray(systemMonitoring?.containers) ? systemMonitoring.containers : []
  const containersStatus = normalizeStatus(systemMonitoring?.containers_status || (containers.length > 0 ? 'HEALTHY' : 'UNKNOWN'))
  const components = Array.isArray(systemMonitoring?.components) ? systemMonitoring.components : []
  const overall = systemMonitoring?.overall || { status: 'UNKNOWN', counts: {} }
  const counts = overall.counts || {}
  const overallStatus = normalizeStatus(overall.status)
  const overallTone = statusTone(overallStatus)
  const summaryBorderClass =
    overallTone === 'success'
      ? 'ui-monitoring-summary-success'
      : overallTone === 'warning'
        ? 'ui-monitoring-summary-warning'
        : overallTone === 'error'
          ? 'ui-monitoring-summary-error'
          : ''

  const apiStatus = normalizeStatus(api.health_status || (systemMonitoring ? 'HEALTHY' : 'UNKNOWN'))
  const mqttBrokerStatus = normalizeStatus(
    mqtt.health_status || (mqtt.connected ? (mqtt.tls_enabled && mqtt.tls_verified === false ? 'WARNING' : 'HEALTHY') : (mqtt.connected === false ? 'OFFLINE' : 'UNKNOWN')),
  )
  const mqttSubStatus = normalizeStatus(
    mqtt.subscriber_status || (mqtt.connected ? (mqtt.subscribed === false ? 'WARNING' : 'HEALTHY') : (mqtt.connected === false ? 'OFFLINE' : 'UNKNOWN')),
  )
  const redisStatus = normalizeStatus(
    redis.health_status || (redis.connected ? 'HEALTHY' : (redis.connected === false ? 'OFFLINE' : 'UNKNOWN')),
  )
  const workerStatus = normalizeStatus(
    worker.health_status || (worker.paused ? 'WARNING' : worker.alive ? 'HEALTHY' : (redis.connected === false ? 'UNKNOWN' : worker.alive === false ? 'OFFLINE' : 'UNKNOWN')),
  )
  const pgStatus = normalizeStatus(
    pg.health_status || (pg.connected === true ? 'HEALTHY' : pg.connected === false ? 'OFFLINE' : 'UNKNOWN'),
  )
  const wsBackendStatus = normalizeStatus(wsInfo.health_status || (systemMonitoring ? 'HEALTHY' : 'UNKNOWN'))
  const websiteStatus = normalizeStatus(website.status || 'UNKNOWN')
  const hostStatus = normalizeStatus(host.status || 'UNKNOWN')

  const metrics = worker.metrics || queueStatus?.metrics || {}
  const isManuallyDisconnected = Boolean(
    mqtt.manually_disconnected || mqtt.last_disconnect_reason === 'manually_disconnected',
  )
  const issues = components.filter((c) => normalizeStatus(c.status) !== 'HEALTHY')

  const hostCpu = host.cpu || null
  const hostMem = host.memory || null
  const hostDisk = host.disk || null
  const hostNet = host.network || null
  const hostUp = host.uptime || null

  return (
    <div className="ui-section-stack">
      <div className="welcome-section">
        <div>
          <h2>Infrastructure &amp; Service Monitoring</h2>
          <p>
            Live production health across FastAPI, MQTT/TLS, Worker, Redis Streams, PostgreSQL, WebSockets, Docker, EC2 host, frontend availability, and SSL certificates.
          </p>
        </div>
        <div className="ui-monitoring-controls">
          <Button
            variant={autoRefresh ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setAutoRefresh((prev) => !prev)}
            aria-pressed={autoRefresh}
          >
            <Activity size={13} aria-hidden="true" />
            <span>{autoRefresh ? 'Auto-refresh: 15s' : 'Auto-refresh: Off'}</span>
          </Button>
          <Button variant="secondary" size="sm" disabled={refreshing} onClick={handleManualRefresh}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>{refreshing ? 'Refreshing...' : 'Refresh Now'}</span>
          </Button>
        </div>
      </div>

      {/* Overall System Health Summary */}
      <div className={`ui-monitoring-summary ${summaryBorderClass}`} data-testid="overall-health-summary">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {overallTone === 'success' ? (
            <CheckCircle2 size={24} style={{ color: 'var(--status-success)' }} aria-hidden="true" />
          ) : (
            <AlertTriangle size={24} style={{ color: overallTone === 'error' ? 'var(--status-error)' : overallTone === 'warning' ? 'var(--status-warning)' : 'var(--text-muted)' }} aria-hidden="true" />
          )}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 15, color: 'var(--text-primary)' }}>Overall System Status</strong>
              <Badge tone={overallTone}>{overallStatus}</Badge>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              Last updated: {systemMonitoring?.checked_at ? formatTimestamp(systemMonitoring.checked_at) : 'Awaiting first check'}
              {overall.total_checks ? ` · ${overall.total_checks} checks` : ''}
            </div>
          </div>
        </div>
        <div className="ui-monitoring-counts">
          <Badge tone="success">HEALTHY: {counts.healthy ?? 0}</Badge>
          <Badge tone="warning">WARNING: {counts.warning ?? 0}</Badge>
          <Badge tone="error">CRITICAL: {(counts.critical ?? 0) + (counts.expired ?? 0)}</Badge>
          <Badge tone="error">OFFLINE: {counts.offline ?? 0}</Badge>
          <Badge tone="neutral">UNKNOWN: {counts.unknown ?? 0}</Badge>
        </div>
      </div>

      {/* Quick KPI Row */}
      <div className="ui-kpi-grid">
        <div className="ui-kpi-card">
          <div className="ui-kpi-head"><span>Website SSL Expiry</span><Lock size={13} aria-hidden="true" /></div>
          <div className="ui-kpi-value">
            {sslWeb.days_remaining != null ? `${sslWeb.days_remaining}d` : 'Unknown'}
          </div>
          <div className="ui-kpi-sub">{sslWeb.domain || 'zigfeds.zusan.in'} · {normalizeStatus(sslWeb.status)}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head"><span>Frontend Latency</span><Globe size={13} aria-hidden="true" /></div>
          <div className="ui-kpi-value">
            {website.response_time_ms != null ? `${website.response_time_ms} ms` : 'Unknown'}
          </div>
          <div className="ui-kpi-sub">{website.http_code ? `HTTP ${website.http_code}` : websiteStatus}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head"><span>PostgreSQL Ping</span><Database size={13} aria-hidden="true" /></div>
          <div className="ui-kpi-value">
            {pg.response_time_ms != null ? `${pg.response_time_ms} ms` : 'Unknown'}
          </div>
          <div className="ui-kpi-sub">{pgStatus}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head"><span>Active WS Clients</span><Wifi size={13} aria-hidden="true" /></div>
          <div className="ui-kpi-value">{wsInfo.active_clients ?? api.websocket_connections ?? 0}</div>
          <div className="ui-kpi-sub">Browser: {wsStatus}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head"><span>Redis Consumer Lag</span><HardDrive size={13} aria-hidden="true" /></div>
          <div className="ui-kpi-value">{redis.consumer_lag ?? redis.unread_count ?? 0}</div>
          <div className="ui-kpi-sub">Pending: {redis.pending_count ?? 0} · Len: {redis.stream_length ?? 0}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head"><span>EC2 Host CPU / RAM</span><Cpu size={13} aria-hidden="true" /></div>
          <div className="ui-kpi-value">
            {hostCpu && hostMem && !host.stale ? `${hostCpu.percent}% / ${hostMem.percent}%` : 'Unknown'}
          </div>
          <div className="ui-kpi-sub">{hostDisk && !host.stale ? `Disk ${hostDisk.percent}%` : hostStatus}</div>
        </div>
      </div>

      {/* Attention / Error Details */}
      {issues.length > 0 && (
        <div className="ui-service-panel" data-testid="monitoring-issues-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title">
              <AlertTriangle size={16} style={{ color: 'var(--status-warning)' }} aria-hidden="true" />
              <span>Checks Requiring Attention ({issues.length})</span>
            </span>
          </div>
          <ul className="ui-error-list">
            {issues.map((item) => (
              <li key={item.id} className="ui-error-item">
                <div>
                  <strong style={{ color: 'var(--text-primary)' }}>{item.name}</strong>
                  <div className="ui-error-item-detail">
                    {item.error || item.summary || 'Check reported non-healthy status.'}
                  </div>
                </div>
                <Badge tone={statusTone(item.status)}>{normalizeStatus(item.status)}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* SSL Certificate Monitoring (Website vs MQTT Broker strictly separated) */}
      <div className="ui-monitoring-subheading">
        <h3>SSL / TLS Certificate Expiry Monitoring</h3>
        <span>Thresholds: &gt;30 days HEALTHY · 15–30 days WARNING · 1–14 days CRITICAL · Expired EXPIRED</span>
      </div>
      <div className="ui-ssl-grid">
        <SslCertificateCard cert={sslWeb} formatTimestamp={formatTimestamp} />
        <SslCertificateCard cert={sslMqtt} formatTimestamp={formatTimestamp} />
      </div>

      {/* Individual Service Health Cards */}
      <div className="ui-monitoring-subheading">
        <h3>Application &amp; Service Health</h3>
        <span>Live backend probes with safe caching &amp; timeouts</span>
      </div>
      <div className="ui-service-grid">
        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Server size={16} aria-hidden="true" /> FastAPI API</span>
            <Badge tone={statusTone(apiStatus)}>{apiStatus}</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Total Requests</dt><dd>{api.request_count ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>5xx Error Rate</dt><dd>{api.error_rate_percent ?? 0}% ({api.error_count ?? 0})</dd></div>
            <div className="ui-kv-row"><dt>Avg Response Time</dt><dd>{api.avg_response_ms ?? 0} ms</dd></div>
            <div className="ui-kv-row"><dt>Uptime</dt><dd>{formatDuration(api.uptime_seconds)}</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Globe size={16} aria-hidden="true" /> Frontend Website</span>
            <Badge tone={statusTone(websiteStatus)}>{websiteStatus}</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Endpoint</dt><dd className="mono ui-kv-wrap">{website.url || '-'}</dd></div>
            <div className="ui-kv-row"><dt>HTTP Status</dt><dd>{website.http_code ?? 'Unreachable'}</dd></div>
            <div className="ui-kv-row"><dt>Response Time</dt><dd>{website.response_time_ms != null ? `${website.response_time_ms} ms` : '-'}</dd></div>
            <div className="ui-kv-row"><dt>Last Checked</dt><dd>{website.last_checked_at ? formatTimestamp(website.last_checked_at) : '-'}</dd></div>
          </dl>
          {website.error && (
            <div className="ui-error-item" role="alert">
              <span className="ui-error-item-detail">{website.error}</span>
            </div>
          )}
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Radio size={16} aria-hidden="true" /> MQTT Broker &amp; TLS</span>
            <Badge tone={statusTone(mqttBrokerStatus)}>{mqttBrokerStatus}</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Connection</dt><dd>{mqtt.connected ? 'Connected' : isManuallyDisconnected ? 'Manually Disconnected' : 'Disconnected'}</dd></div>
            <div className="ui-kv-row"><dt>Broker Target</dt><dd className="mono ui-kv-wrap">{mqtt.broker_host || 'mqtt-broker'}:{mqtt.broker_port || 8883}</dd></div>
            <div className="ui-kv-row"><dt>TLS Verification</dt><dd>{mqtt.tls_enabled ? (mqtt.tls_verified !== false ? 'TLS Verified (CA)' : 'TLS Unverified') : 'Plaintext'}</dd></div>
            <div className="ui-kv-row"><dt>Reconnect Count</dt><dd>{mqtt.reconnect_count ?? 0}</dd></div>
            {mqtt.last_disconnect_reason && (
              <div className="ui-kv-row"><dt>Disconnect Reason</dt><dd className="mono ui-kv-wrap">{mqtt.last_disconnect_reason}</dd></div>
            )}
          </dl>
          {canControlMqtt && (
            <div style={{ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' }}>
              <Button
                variant="secondary"
                size="sm"
                disabled={mqttControlBusy || (!mqtt.connected && isManuallyDisconnected)}
                onClick={onDisconnectMqtt}
              >
                <Unplug size={14} aria-hidden="true" />
                <span>{mqttControlBusy ? 'Working...' : 'Disconnect MQTT'}</span>
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={mqttControlBusy || Boolean(mqtt.connected && !isManuallyDisconnected)}
                onClick={onReconnectMqtt}
              >
                <PlugZap size={14} aria-hidden="true" />
                <span>{mqttControlBusy ? 'Working...' : 'Reconnect MQTT'}</span>
              </Button>
            </div>
          )}
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Radio size={16} aria-hidden="true" /> MQTT Subscriber</span>
            <Badge tone={statusTone(mqttSubStatus)}>{mqttSubStatus}</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Subscription State</dt><dd>{mqtt.connected ? (mqtt.subscribed === false ? 'Not Subscribed' : 'Subscribed') : 'Disconnected'}</dd></div>
            <div className="ui-kv-row"><dt>Subscribed Topic(s)</dt><dd className="mono ui-kv-wrap">{(mqtt.topic || '-').replaceAll(',', ', ')}</dd></div>
            <div className="ui-kv-row"><dt>QoS Level</dt><dd>QoS {mqtt.qos ?? 1}</dd></div>
            <div className="ui-kv-row"><dt>Messages Received</dt><dd>{metrics.messages_received ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Enqueue Failures</dt><dd>{mqtt.enqueue_failures ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Last Received</dt><dd>{mqtt.last_message_received_at ? formatTimestamp(mqtt.last_message_received_at) : '-'}</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Cpu size={16} aria-hidden="true" /> Background Worker</span>
            <Badge tone={statusTone(workerStatus)}>{workerStatus}</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Consumer Name</dt><dd className="mono">{worker.consumer || 'worker-1'}</dd></div>
            <div className="ui-kv-row"><dt>State</dt><dd>{worker.paused ? 'Paused' : worker.alive ? 'Running' : 'Offline'}</dd></div>
            <div className="ui-kv-row"><dt>Messages Processed</dt><dd>{metrics.messages_processed ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Processing Failures</dt><dd>{worker.processing_failures ?? ((metrics.validation_rejections ?? 0) + (metrics.dlq_messages ?? 0))}</dd></div>
            <div className="ui-kv-row"><dt>Avg Processing Time</dt><dd>{worker.avg_processing_ms ?? queueStatus?.avg_processing_ms ?? 0} ms</dd></div>
            <div className="ui-kv-row"><dt>Retry Attempts</dt><dd>{metrics.retry_attempts ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Last Processed</dt><dd>{worker.last_message_processed_at ? formatTimestamp(worker.last_message_processed_at) : '-'}</dd></div>
            <div className="ui-kv-row"><dt>Heartbeat Updated</dt><dd>{worker.updated_at ? formatTimestamp(worker.updated_at) : '-'}</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><HardDrive size={16} aria-hidden="true" /> Redis Queue &amp; Stream</span>
            <Badge tone={statusTone(redisStatus)}>{redisStatus}</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Connection</dt><dd>{redis.connected ? 'Connected' : 'Disconnected'}</dd></div>
            <div className="ui-kv-row"><dt>Memory Used / Limit</dt><dd>{redis.used_memory_human || '-'} / {redis.maxmemory_human || '-'}</dd></div>
            <div className="ui-kv-row"><dt>Eviction Policy</dt><dd className="mono">{redis.maxmemory_policy || '-'}</dd></div>
            <div className="ui-kv-row"><dt>AOF Persistence</dt><dd>{redis.aof_enabled === true ? 'Enabled' : redis.aof_enabled === false ? 'Disabled' : '-'}</dd></div>
            <div className="ui-kv-row"><dt>Stream Length</dt><dd>{redis.stream_length ?? queueStatus?.stream_length ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Pending Messages</dt><dd>{redis.pending_count ?? queueStatus?.pending_count ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Consumer Lag</dt><dd>{redis.consumer_lag ?? redis.unread_count ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>DLQ Length</dt><dd>{redis.dlq_length ?? queueStatus?.dlq_length ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Last Enqueue Latency</dt><dd>{metrics.last_enqueue_ms ?? 0} ms</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Database size={16} aria-hidden="true" /> PostgreSQL Database</span>
            <Badge tone={statusTone(pgStatus)}>{pgStatus}</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Connection</dt><dd>{pg.connected === true ? 'Connected' : pg.connected === false ? 'Disconnected' : 'Unknown'}</dd></div>
            <div className="ui-kv-row"><dt>Response Time</dt><dd>{pg.response_time_ms != null ? `${pg.response_time_ms} ms` : '-'}</dd></div>
            <div className="ui-kv-row"><dt>Committed Inserts</dt><dd>{pg.committed_inserts ?? metrics.db_inserts ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Duplicates Skipped</dt><dd>{pg.duplicates_skipped ?? metrics.duplicates_skipped ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Pool Checked Out / Size</dt><dd>{pg.pool?.checked_out ?? '-'} / {pg.pool?.size ?? '-'}</dd></div>
            <div className="ui-kv-row"><dt>Pool Overflow</dt><dd>{pg.pool?.overflow ?? '-'}</dd></div>
          </dl>
          {pg.error && (
            <div className="ui-error-item" role="alert">
              <span className="ui-error-item-detail">{pg.error}</span>
            </div>
          )}
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Wifi size={16} aria-hidden="true" /> WebSocket Live Bus</span>
            <Badge tone={statusTone(wsBackendStatus)}>{wsBackendStatus}</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Server WS Clients</dt><dd>{wsInfo.active_clients ?? api.websocket_connections ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>This Browser Session</dt><dd>{wsStatus === 'connected' ? 'Connected' : wsStatus}</dd></div>
            <div className="ui-kv-row"><dt>Event Channel</dt><dd className="mono">{wsInfo.event_channel || 'camera:events'}</dd></div>
          </dl>
        </div>
      </div>

      {/* EC2 Host Metrics */}
      <div className="ui-service-panel" data-testid="ec2-host-panel">
        <div className="ui-service-panel-head">
          <span className="ui-service-panel-title"><Server size={16} aria-hidden="true" /> EC2 Host Resources</span>
          <Badge tone={statusTone(hostStatus)}>{hostStatus}</Badge>
        </div>
        {host.available && hostCpu ? (
          <>
            <div className="ui-host-metrics-grid">
              <div className="ui-host-metric-tile">
                <span>CPU Usage</span>
                <strong>{hostCpu.percent}%</strong>
                <div className="ui-meter-track">
                  <div className={`ui-meter-fill ui-meter-${pctTone(hostCpu.percent, 85, 95)}`} style={{ width: `${Math.min(100, hostCpu.percent || 0)}%` }} />
                </div>
                <small>{hostCpu.cores} cores · load {hostCpu.load_1m} / {hostCpu.load_5m} / {hostCpu.load_15m}</small>
              </div>

              <div className="ui-host-metric-tile">
                <span>RAM Usage</span>
                <strong>{hostMem ? `${hostMem.percent}%` : 'Unknown'}</strong>
                <div className="ui-meter-track">
                  <div className={`ui-meter-fill ui-meter-${pctTone(hostMem?.percent, 85, 95)}`} style={{ width: `${Math.min(100, hostMem?.percent || 0)}%` }} />
                </div>
                <small>{hostMem ? `${hostMem.used_mb} / ${hostMem.total_mb} MB (${hostMem.available_mb} MB free)` : '-'}</small>
              </div>

              <div className="ui-host-metric-tile">
                <span>Disk Usage (/)</span>
                <strong>{hostDisk ? `${hostDisk.percent}%` : 'Unknown'}</strong>
                <div className="ui-meter-track">
                  <div className={`ui-meter-fill ui-meter-${pctTone(hostDisk?.percent, 80, 90)}`} style={{ width: `${Math.min(100, hostDisk?.percent || 0)}%` }} />
                </div>
                <small>{hostDisk ? `${hostDisk.used_gb} / ${hostDisk.total_gb} GB (${hostDisk.free_gb} GB free)` : '-'}</small>
              </div>

              <div className="ui-host-metric-tile">
                <span>Network Traffic</span>
                <strong>{hostNet ? `${hostNet.rx_mb} / ${hostNet.tx_mb} MB` : 'Unknown'}</strong>
                <small>Cumulative RX / TX (excl. loopback)</small>
              </div>

              <div className="ui-host-metric-tile">
                <span>Host Uptime</span>
                <strong>{hostUp?.uptime_human || 'Unknown'}</strong>
                <small className="mono">{hostUp?.hostname || '-'}</small>
              </div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Snapshot updated: {host.updated_at ? formatTimestamp(host.updated_at) : '-'}
              {host.age_seconds != null ? ` (${host.age_seconds}s ago)` : ''}
              {host.stale ? ' — STALE (check cam-system-monitor.service)' : ''}
            </div>
          </>
        ) : (
          <div className="ui-error-item">
            <span className="ui-error-item-detail">
              {host.error || 'No live host metrics snapshot received from cam-system-monitor.service yet.'}
            </span>
          </div>
        )}
      </div>

      {/* Docker Container Status Table */}
      <div className="ui-service-panel" data-testid="docker-containers-panel">
        <div className="ui-service-panel-head">
          <span className="ui-service-panel-title"><Container size={16} aria-hidden="true" /> Docker Containers</span>
          <Badge tone={statusTone(containersStatus)}>{containersStatus}</Badge>
        </div>
        {containers.length > 0 ? (
          <div className="ui-table-wrap">
            <table className="ui-table ui-table-compact">
              <thead>
                <tr>
                  <th>Container</th>
                  <th>State</th>
                  <th>Runtime</th>
                  <th>Health Check</th>
                  <th>Restarts</th>
                  <th>CPU %</th>
                  <th>Memory</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {containers.map((c) => (
                  <tr key={c.name}>
                    <td className="mono">{c.name}</td>
                    <td><Badge tone={statusTone(c.state)}>{normalizeStatus(c.state)}</Badge></td>
                    <td className="mono">{c.status || 'unknown'}</td>
                    <td className="mono">{c.health || 'unknown'}</td>
                    <td>{c.restarts ?? 0}</td>
                    <td>{c.cpu_percent != null ? `${c.cpu_percent}%` : '-'}</td>
                    <td className="mono">{c.mem_usage ? `${c.mem_usage}${c.mem_percent != null ? ` (${c.mem_percent}%)` : ''}` : '-'}</td>
                    <td>{c.updated_at ? formatTimestamp(c.updated_at) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="ui-error-item">
            <span className="ui-error-item-detail">
              Container telemetry is unavailable until the host monitoring agent publishes a live snapshot.
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
