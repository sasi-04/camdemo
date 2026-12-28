/**
 * Derive real active alerts strictly from live backend status objects.
 * Never invents fake alerts or synthetic metrics.
 */
export function deriveSystemAlerts({
  queueStatus,
  cameras = [],
  dlqMessages = [],
  systemMonitoring = null,
  apiConnected = true,
}) {
  const alerts = []
  const nowIso = new Date().toISOString()

  if (!apiConnected) {
    alerts.push({
      id: 'api-disconnected',
      severity: 'critical',
      title: 'Backend API unreachable',
      description: 'Unable to reach FastAPI endpoints. Live metrics may be stale.',
      source: 'API',
      timestamp: nowIso,
      status: 'active',
    })
  }

  if (queueStatus) {
    if (queueStatus.redis && queueStatus.redis.connected === false) {
      alerts.push({
        id: 'redis-disconnected',
        severity: 'critical',
        title: 'Redis queue disconnected',
        description: 'Redis stream buffer is unavailable. Incoming MQTT messages cannot be queued.',
        source: 'Redis',
        timestamp: nowIso,
        status: 'active',
      })
    }

    if (queueStatus.mqtt && queueStatus.mqtt.connected === false) {
      alerts.push({
        id: 'mqtt-disconnected',
        severity: 'critical',
        title: 'MQTT subscriber disconnected',
        description: `Broker ${queueStatus.mqtt.broker_host || 'mqtt-broker'}:${queueStatus.mqtt.broker_port || 8883} is not connected.`,
        source: 'MQTT Broker',
        timestamp: nowIso,
        status: 'active',
      })
    }

    if (queueStatus.worker && queueStatus.worker.alive === false) {
      alerts.push({
        id: 'worker-offline',
        severity: 'critical',
        title: 'Background worker offline',
        description: 'No active Redis worker heartbeat detected. Queued messages will wait until worker recovers.',
        source: 'Worker',
        timestamp: queueStatus.worker.updated_at || nowIso,
        status: 'active',
      })
    }

    if (queueStatus.alert_level === 'critical') {
      alerts.push({
        id: 'queue-critical-threshold',
        severity: 'critical',
        title: 'Queue backlog critical threshold exceeded',
        description: `${queueStatus.active_queue_count ?? 0} messages in queue (threshold: ${queueStatus.thresholds?.critical ?? 5000}).`,
        source: 'Redis Stream',
        timestamp: nowIso,
        status: 'active',
      })
    } else if (queueStatus.alert_level === 'warning') {
      alerts.push({
        id: 'queue-warning-threshold',
        severity: 'warning',
        title: 'Queue backlog warning threshold exceeded',
        description: `${queueStatus.active_queue_count ?? 0} messages in queue (threshold: ${queueStatus.thresholds?.warning ?? 1000}).`,
        source: 'Redis Stream',
        timestamp: nowIso,
        status: 'active',
      })
    }

    const dlqCount = queueStatus.dlq_length ?? dlqMessages.length ?? 0
    if (dlqCount > 0) {
      alerts.push({
        id: 'dlq-non-empty',
        severity: 'warning',
        title: 'Dead-letter queue requires operator review',
        description: `${dlqCount} failed message(s) preserved in ${queueStatus.dlq_stream || 'camera:messages:dlq'}.`,
        source: 'Dead-Letter Queue',
        timestamp: dlqMessages[0]?.failed_at || nowIso,
        status: 'active',
      })
    }
  }

  const sslWeb = systemMonitoring?.ssl_certificates?.website
  if (sslWeb && ['EXPIRED', 'CRITICAL', 'WARNING'].includes(String(sslWeb.status || '').toUpperCase())) {
    const st = String(sslWeb.status).toUpperCase()
    alerts.push({
      id: 'ssl-website-expiry',
      severity: st === 'WARNING' ? 'warning' : 'critical',
      title: st === 'EXPIRED' ? 'Website SSL certificate expired' : 'Website SSL certificate expiring soon',
      description: sslWeb.error || `${sslWeb.domain || 'Website'} has ${sslWeb.days_remaining ?? 'unknown'} day(s) remaining.`,
      source: 'SSL Certificate',
      timestamp: sslWeb.last_checked_at || nowIso,
      status: 'active',
    })
  }

  const nonStreamCameras = cameras.filter((cam) => cam.is_active === false || cam.is_online === false)
  if (nonStreamCameras.length > 0) {
    alerts.push({
      id: 'cameras-non-stream',
      severity: 'warning',
      title: `${nonStreamCameras.length} camera(s) in Non-Stream state`,
      description: nonStreamCameras.map((c) => c.camera_name).join(', '),
      source: 'Camera Fleet',
      timestamp: nowIso,
      status: 'active',
    })
  }

  return alerts
}

function mapStatusToTone(rawStatus) {
  const s = String(rawStatus || '').toUpperCase()
  if (s === 'HEALTHY' || s === 'ONLINE') return 'success'
  if (s === 'WARNING' || s === 'DEGRADED') return 'warning'
  if (s === 'CRITICAL' || s === 'OFFLINE' || s === 'EXPIRED' || s === 'DISCONNECTED') return 'error'
  return 'neutral'
}

function formatStateLabel(rawStatus, fallback = 'Unknown') {
  const s = String(rawStatus || '').trim()
  if (!s) return fallback
  const lower = s.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

export function getServiceHealthMatrix({ queueStatus, systemMonitoring, hasLoadedData, wsStatus = 'disconnected' }) {
  const api = systemMonitoring?.api
  const mqtt = systemMonitoring?.mqtt || systemMonitoring?.emqx || queueStatus?.mqtt
  const redis = systemMonitoring?.redis || queueStatus?.redis
  const worker = systemMonitoring?.worker || queueStatus?.worker
  const pg = systemMonitoring?.postgresql
  const host = systemMonitoring?.host
  const sslWeb = systemMonitoring?.ssl_certificates?.website

  const wsLabel =
    wsStatus === 'connected'
      ? 'Online'
      : wsStatus === 'reconnecting' || wsStatus === 'connecting'
        ? 'Reconnecting'
        : wsStatus === 'unsupported'
          ? 'Unavailable'
          : 'Offline'
  const wsTone =
    wsStatus === 'connected'
      ? 'success'
      : wsStatus === 'reconnecting' || wsStatus === 'connecting'
        ? 'warning'
        : 'error'

  const mqttBrokerState = mqtt?.health_status
    ? formatStateLabel(mqtt.health_status)
    : mqtt
      ? (mqtt.connected ? 'Healthy' : 'Offline')
      : 'Unknown'
  const mqttBrokerTone = mqtt?.health_status
    ? mapStatusToTone(mqtt.health_status)
    : mqtt
      ? (mqtt.connected ? 'success' : 'error')
      : 'neutral'

  const mqttSubState = mqtt?.subscriber_status
    ? formatStateLabel(mqtt.subscriber_status)
    : mqtt
      ? (mqtt.connected ? (mqtt.subscribed === false ? 'Warning' : 'Healthy') : 'Offline')
      : 'Unknown'
  const mqttSubTone = mqtt?.subscriber_status
    ? mapStatusToTone(mqtt.subscriber_status)
    : mqtt
      ? (mqtt.connected ? (mqtt.subscribed === false ? 'warning' : 'success') : 'error')
      : 'neutral'

  const redisState = redis?.health_status
    ? formatStateLabel(redis.health_status)
    : redis
      ? (redis.connected ? 'Healthy' : 'Offline')
      : 'Unknown'
  const redisTone = redis?.health_status
    ? mapStatusToTone(redis.health_status)
    : redis
      ? (redis.connected ? 'success' : 'error')
      : 'neutral'

  const workerState = worker?.health_status
    ? formatStateLabel(worker.health_status)
    : worker
      ? (worker.paused ? 'Paused' : worker.alive ? 'Healthy' : 'Offline')
      : 'Unknown'
  const workerTone = worker?.health_status
    ? mapStatusToTone(worker.health_status)
    : worker
      ? (worker.paused ? 'warning' : worker.alive ? 'success' : 'error')
      : 'neutral'

  const pgConnected = pg?.connected
  const pgState = pg?.health_status
    ? formatStateLabel(pg.health_status)
    : pgConnected !== undefined
      ? (pgConnected ? 'Healthy' : 'Offline')
      : (hasLoadedData ? 'Healthy' : 'Unknown')
  const pgTone = pg?.health_status
    ? mapStatusToTone(pg.health_status)
    : pgConnected !== undefined
      ? (pgConnected ? 'success' : 'error')
      : (hasLoadedData ? 'success' : 'neutral')

  const hostState = host?.status
    ? formatStateLabel(host.status)
    : host?.available
      ? 'Healthy'
      : 'Unknown'
  const hostTone = host?.status
    ? mapStatusToTone(host.status)
    : host?.available
      ? 'success'
      : 'neutral'

  const sslState = sslWeb?.status ? formatStateLabel(sslWeb.status) : 'Unknown'
  const sslTone = sslWeb?.status ? mapStatusToTone(sslWeb.status) : 'neutral'

  return [
    {
      id: 'api',
      name: 'API',
      state: api?.health_status ? formatStateLabel(api.health_status) : (hasLoadedData ? 'Healthy' : 'Unknown'),
      tone: api?.health_status ? mapStatusToTone(api.health_status) : (hasLoadedData ? 'success' : 'neutral'),
      detail: api?.avg_response_ms != null
        ? `Avg ${api.avg_response_ms} ms · ${api.error_rate_percent ?? 0}% errors`
        : hasLoadedData ? 'Responding to REST requests' : 'Awaiting response',
    },
    {
      id: 'mqtt-broker',
      name: 'MQTT Broker',
      state: mqttBrokerState,
      tone: mqttBrokerTone,
      detail: mqtt
        ? `${mqtt.broker_host || 'mqtt-broker'}:${mqtt.broker_port || 8883}${mqtt.tls_enabled ? ' · TLS' : ''}`
        : 'Status unavailable',
    },
    {
      id: 'mqtt-subscriber',
      name: 'MQTT Subscriber',
      state: mqttSubState,
      tone: mqttSubTone,
      detail: mqtt?.topic
        ? `${mqtt.topic} (QoS ${mqtt.qos ?? 1})`
        : 'Status unavailable',
    },
    {
      id: 'redis',
      name: 'Redis',
      state: redisState,
      tone: redisTone,
      detail: redis
        ? `${queueStatus?.active_queue_count ?? redis.consumer_lag ?? 0} queued · ${queueStatus?.pending_count ?? redis.pending_count ?? 0} pending`
        : 'Status unavailable',
    },
    {
      id: 'worker',
      name: 'Background Worker',
      state: workerState,
      tone: workerTone,
      detail: worker
        ? `${worker.consumer || 'worker-1'} (${worker.paused ? 'paused' : worker.alive ? 'running' : 'offline'})`
        : 'Status unavailable',
    },
    {
      id: 'postgres',
      name: 'PostgreSQL',
      state: pgState,
      tone: pgTone,
      detail: pg?.response_time_ms != null
        ? `Ping ${pg.response_time_ms} ms · ${pgConnected ? 'Connected' : 'Disconnected'}`
        : pgConnected !== undefined
          ? (pgConnected ? 'Connected' : 'Database connection lost')
          : (hasLoadedData ? 'Connected' : 'Awaiting status'),
    },
    {
      id: 'websocket',
      name: 'WebSocket',
      state: wsLabel,
      tone: wsTone,
      detail: wsStatus === 'connected'
        ? 'Live event stream active'
        : 'Reconnecting; REST sync active',
    },
    {
      id: 'ec2',
      name: 'EC2',
      state: hostState,
      tone: hostTone,
      detail: host?.cpu && host?.memory && !host.stale
        ? `CPU ${host.cpu.percent}% · RAM ${host.memory.percent}%`
        : host?.error || 'Host metrics unavailable',
    },
    {
      id: 'ssl',
      name: 'SSL Certificate',
      state: sslState,
      tone: sslTone,
      detail: sslWeb?.days_remaining != null
        ? `${sslWeb.domain || 'Website'} · ${sslWeb.days_remaining}d remaining`
        : sslWeb?.error || 'Awaiting certificate check',
    },
  ]
}

export function deriveOverallHealth({ systemMonitoring, services = [] }) {
  const overall = systemMonitoring?.overall?.status
  if (overall) {
    const upper = String(overall).toUpperCase()
    return {
      label: formatStateLabel(upper),
      tone: mapStatusToTone(upper),
    }
  }
  const tones = services.map((s) => s.tone)
  if (tones.some((t) => t === 'error')) return { label: 'Degraded', tone: 'error' }
  if (tones.some((t) => t === 'warning')) return { label: 'Warning', tone: 'warning' }
  if (tones.some((t) => t === 'success') && !tones.some((t) => t === 'neutral')) {
    return { label: 'Healthy', tone: 'success' }
  }
  if (tones.some((t) => t === 'success')) return { label: 'Partial', tone: 'neutral' }
  return { label: 'Unknown', tone: 'neutral' }
}
