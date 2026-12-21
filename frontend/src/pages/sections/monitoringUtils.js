/**
 * Derive real active alerts strictly from live backend status objects.
 * Never invents fake alerts or synthetic metrics.
 */
export function deriveSystemAlerts({ queueStatus, cameras = [], dlqMessages = [], apiConnected = true }) {
  const alerts = []
  const nowIso = new Date().toISOString()

  if (!apiConnected) {
    alerts.push({
      id: 'api-disconnected',
      severity: 'critical',
      title: 'Backend API unreachable',
      description: 'Unable to reach FastAPI endpoints. Live metrics may be stale.',
      source: 'FastAPI',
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
        title: 'EMQX MQTT subscriber disconnected',
        description: `Broker ${queueStatus.mqtt.broker_host || 'emqx-edge'}:${queueStatus.mqtt.broker_port || 1883} is not connected.`,
        source: 'EMQX / MQTT',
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

  const offlineCameras = cameras.filter((cam) => cam.is_active !== false && cam.is_online === false)
  if (offlineCameras.length > 0) {
    alerts.push({
      id: 'cameras-offline',
      severity: 'warning',
      title: `${offlineCameras.length} active camera(s) marked offline`,
      description: offlineCameras.map((c) => c.camera_name).join(', '),
      source: 'Camera Fleet',
      timestamp: nowIso,
      status: 'active',
    })
  }

  return alerts
}

export function getServiceHealthMatrix({ queueStatus, hasLoadedData, wsStatus = 'disconnected' }) {
  const redisConnected = queueStatus?.redis?.connected
  const mqttConnected = queueStatus?.mqtt?.connected
  const workerAlive = queueStatus?.worker?.alive

  const wsLabel =
    wsStatus === 'connected'
      ? 'Healthy'
      : wsStatus === 'reconnecting' || wsStatus === 'connecting'
        ? 'Degraded'
        : wsStatus === 'unsupported'
          ? 'Unavailable'
          : 'Disconnected'
  const wsTone =
    wsStatus === 'connected'
      ? 'success'
      : wsStatus === 'reconnecting' || wsStatus === 'connecting'
        ? 'warning'
        : 'error'

  return [
    {
      id: 'api',
      name: 'FastAPI REST API',
      state: hasLoadedData ? 'Healthy' : 'Unknown',
      tone: hasLoadedData ? 'success' : 'neutral',
      detail: hasLoadedData ? 'Responding to REST requests' : 'Awaiting response',
    },
    {
      id: 'emqx',
      name: 'EMQX / MQTT Subscriber',
      state: queueStatus?.mqtt ? (mqttConnected ? 'Healthy' : 'Disconnected') : 'Unknown',
      tone: queueStatus?.mqtt ? (mqttConnected ? 'success' : 'error') : 'neutral',
      detail: queueStatus?.mqtt
        ? `${queueStatus.mqtt.topic} (QoS ${queueStatus.mqtt.qos ?? 1})`
        : 'Status unavailable',
    },
    {
      id: 'redis',
      name: 'Redis Streams Queue',
      state: queueStatus?.redis ? (redisConnected ? 'Healthy' : 'Disconnected') : 'Unknown',
      tone: queueStatus?.redis ? (redisConnected ? 'success' : 'error') : 'neutral',
      detail: queueStatus?.redis
        ? `${queueStatus.active_queue_count ?? 0} in queue · ${queueStatus.pending_count ?? 0} pending`
        : 'Status unavailable',
    },
    {
      id: 'worker',
      name: 'Background Worker',
      state: queueStatus?.worker ? (workerAlive ? 'Healthy' : 'Disconnected') : 'Unknown',
      tone: queueStatus?.worker ? (workerAlive ? 'success' : 'error') : 'neutral',
      detail: queueStatus?.worker
        ? `Consumer ${queueStatus.worker.consumer || 'worker-1'} (${queueStatus.worker.status || 'unknown'})`
        : 'Status unavailable',
    },
    {
      id: 'postgres',
      name: 'PostgreSQL Database',
      state: hasLoadedData ? 'Healthy' : 'Unknown',
      tone: hasLoadedData ? 'success' : 'neutral',
      detail: hasLoadedData ? 'Transactional reads/writes active' : 'Awaiting query status',
    },
    {
      id: 'websocket',
      name: 'WebSocket Stream',
      state: wsLabel,
      tone: wsTone,
      detail:
        wsStatus === 'connected'
          ? 'Authenticated live event stream active'
          : 'Automatic reconnect active; REST fallback enabled',
    },
  ]
}
