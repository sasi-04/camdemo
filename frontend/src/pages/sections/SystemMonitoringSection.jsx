import { Cpu, Database, HardDrive, Radio, RefreshCw, Server, Wifi } from 'lucide-react'
import { Badge, Button } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'

export function SystemMonitoringSection({
  queueStatus,
  systemMonitoring,
  wsStatus = 'disconnected',
  onRefresh,
}) {
  const { formatTimestamp } = usePreferences()
  const api = systemMonitoring?.api || {}
  const mqtt = systemMonitoring?.emqx || queueStatus?.mqtt || {}
  const redis = systemMonitoring?.redis || queueStatus?.redis || {}
  const worker = systemMonitoring?.worker || queueStatus?.worker || {}
  const pg = systemMonitoring?.postgresql || {}
  const metrics = worker.metrics || queueStatus?.metrics || {}

  return (
    <div className="ui-section-stack">
      <div className="welcome-section">
        <div>
          <h2>Infrastructure &amp; Service Monitoring</h2>
          <p>Real-time health, memory, connection pool, and latency metrics reported by the backend.</p>
        </div>
        <Button variant="secondary" onClick={onRefresh}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      <div className="ui-service-grid">
        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Server size={16} /> FastAPI API</span>
            <Badge tone="success">Healthy</Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Total Requests</dt><dd>{api.request_count ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>5xx Error Rate</dt><dd>{api.error_rate_percent ?? 0}% ({api.error_count ?? 0})</dd></div>
            <div className="ui-kv-row"><dt>Avg Response Time</dt><dd>{api.avg_response_ms ?? 0} ms</dd></div>
            <div className="ui-kv-row"><dt>Uptime</dt><dd>{api.uptime_seconds ?? 0}s</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Radio size={16} /> EMQX &amp; MQTT</span>
            <Badge tone={mqtt.connected ? 'success' : 'error'}>
              {mqtt.connected ? 'Connected' : 'Disconnected'}
            </Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Broker Target</dt><dd className="mono">{mqtt.broker_host || 'emqx-edge'}:{mqtt.broker_port || 1883}</dd></div>
            <div className="ui-kv-row"><dt>Subscribed Topic</dt><dd className="mono">{mqtt.topic || 'bus/+/passenger/validation'}</dd></div>
            <div className="ui-kv-row"><dt>QoS</dt><dd>QoS {mqtt.qos ?? 1}</dd></div>
            <div className="ui-kv-row"><dt>Messages Received</dt><dd>{metrics.messages_received ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Enqueue Failures</dt><dd>{mqtt.enqueue_failures ?? 0}</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><HardDrive size={16} /> Redis Queue</span>
            <Badge tone={redis.connected ? 'success' : 'error'}>
              {redis.connected ? 'Connected' : 'Disconnected'}
            </Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Memory Used / Limit</dt><dd>{redis.used_memory_human || '-'} / {redis.maxmemory_human || '-'}</dd></div>
            <div className="ui-kv-row"><dt>Eviction Policy</dt><dd className="mono">{redis.maxmemory_policy || 'noeviction'}</dd></div>
            <div className="ui-kv-row"><dt>AOF Persistence</dt><dd>{redis.aof_enabled === true ? 'Enabled' : redis.aof_enabled === false ? 'Disabled' : '-'}</dd></div>
            <div className="ui-kv-row"><dt>Active Queue / Pending</dt><dd>{redis.active_queue_count ?? queueStatus?.active_queue_count ?? 0} / {redis.pending_count ?? queueStatus?.pending_count ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Last Enqueue Latency</dt><dd>{metrics.last_enqueue_ms ?? 0} ms</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Cpu size={16} /> Background Worker</span>
            <Badge tone={worker.paused ? 'warning' : worker.alive ? 'success' : 'error'}>
              {worker.paused ? 'Paused' : worker.alive ? 'Online' : 'Offline'}
            </Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Consumer Name</dt><dd className="mono">{worker.consumer || 'worker-1'}</dd></div>
            <div className="ui-kv-row"><dt>Messages Processed</dt><dd>{metrics.messages_processed ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Avg Processing Time</dt><dd>{worker.avg_processing_ms ?? queueStatus?.avg_processing_ms ?? 0} ms</dd></div>
            <div className="ui-kv-row"><dt>Retry Attempts</dt><dd>{metrics.retry_attempts ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Heartbeat Updated</dt><dd>{formatTimestamp(worker.updated_at)}</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Database size={16} /> PostgreSQL 18</span>
            <Badge tone={pg.connected !== false ? 'success' : 'error'}>
              {pg.connected !== false ? 'Connected' : 'Disconnected'}
            </Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Committed Inserts</dt><dd>{pg.committed_inserts ?? metrics.db_inserts ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Duplicates Skipped</dt><dd>{pg.duplicates_skipped ?? metrics.duplicates_skipped ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Pool Checked Out / Size</dt><dd>{pg.pool?.checked_out ?? '-'} / {pg.pool?.size ?? '-'}</dd></div>
            <div className="ui-kv-row"><dt>Pool Overflow</dt><dd>{pg.pool?.overflow ?? '-'}</dd></div>
          </dl>
        </div>

        <div className="ui-service-panel">
          <div className="ui-service-panel-head">
            <span className="ui-service-panel-title"><Wifi size={16} /> WebSocket Live Bus</span>
            <Badge tone={wsStatus === 'connected' ? 'success' : 'warning'}>
              {wsStatus === 'connected' ? 'Connected' : wsStatus}
            </Badge>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Active WS Clients</dt><dd>{api.websocket_connections ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Event Channel</dt><dd className="mono">camera:events</dd></div>
          </dl>
        </div>
      </div>
    </div>
  )
}
