import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Server,
  WifiOff,
} from 'lucide-react'
import { Badge, Button, DataTable, EmptyState } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'
import { deriveSystemAlerts, getServiceHealthMatrix } from './monitoringUtils'

export function OverviewSection({
  session,
  superAdmin,
  normalUsers,
  cameras,
  activeCameras,
  definitions,
  activeDefinitionsCount,
  adminEditableCount,
  userViewGrantCount,
  queueStatus,
  dlqMessages,
  passengerValidations,
  wsStatus,
  onRefresh,
  onNavigate,
}) {
  const { formatTimestamp } = usePreferences()
  const services = getServiceHealthMatrix({ queueStatus, hasLoadedData: true, wsStatus })
  const alerts = deriveSystemAlerts({ queueStatus, cameras, dlqMessages, apiConnected: true })

  const onlineCameras = cameras.filter((c) => c.is_active !== false && c.is_online !== false).length
  const offlineCameras = cameras.filter((c) => c.is_active !== false && c.is_online === false).length
  const metrics = queueStatus?.metrics || {}

  return (
    <div className="ui-section-stack">
      <div className="welcome-section">
        <div>
          <h2>Welcome back, {session.username}!</h2>
          <p>
            {superAdmin
              ? 'Operational overview of cameras, MQTT ingestion, Redis queue processing, and role permissions.'
              : 'Operational overview of camera allocations, parameter configuration, and passenger queue status.'}
          </p>
        </div>
        <Button variant="secondary" onClick={onRefresh}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      {/* Primary KPI Strip */}
      <div className="overview-grid">
        <article className="overview-card">
          <span>Normal Users</span>
          <strong>{normalUsers.length}</strong>
          <small>Registered user accounts</small>
        </article>
        <article className="overview-card">
          <span>Registered Cameras</span>
          <strong>{cameras.length}</strong>
          <small>{activeCameras.length} active · {onlineCameras} online · {offlineCameras} offline</small>
        </article>
        <article className="overview-card">
          <span>Parameter Definitions</span>
          <strong>{definitions.length}</strong>
          <small>{activeDefinitionsCount} active in library</small>
        </article>
        {superAdmin && (
          <article className="overview-card">
            <span>Admin Editable Policies</span>
            <strong>{adminEditableCount}</strong>
            <small>Admin can always view all parameters</small>
          </article>
        )}
        <article className="overview-card">
          <span>User View Grants</span>
          <strong>{userViewGrantCount}</strong>
          <small>Active user camera-parameter views</small>
        </article>
        <article className="overview-card">
          <span>MQTT Queue ({queueStatus?.redis?.status || 'unknown'})</span>
          <strong>{queueStatus?.active_queue_count ?? 0} in queue</strong>
          <small>
            Pending: {queueStatus?.pending_count ?? 0} · Saved: {metrics.db_inserts ?? 0} · DLQ: {queueStatus?.dlq_length ?? 0} · Worker: {queueStatus?.worker?.alive ? 'online' : 'offline'}
          </small>
        </article>
      </div>

      {/* A. System Health */}
      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>System Health</h2>
            <p>Live backend service states reported by FastAPI, EMQX MQTT, Redis, Worker, and PostgreSQL.</p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => onNavigate('system-monitoring')}>
            Open System Monitoring
          </Button>
        </div>
        <div className="ui-service-grid">
          {services.map((svc) => {
            const Icon = svc.tone === 'error' ? WifiOff : svc.tone === 'success' ? CheckCircle2 : Server
            return (
              <div className="ui-service-panel" key={svc.id}>
                <div className="ui-service-panel-head">
                  <span className="ui-service-panel-title">{svc.name}</span>
                  <Badge tone={svc.tone} icon={Icon}>
                    {svc.state}
                  </Badge>
                </div>
                <small style={{ color: 'var(--text-muted)', fontSize: 12 }}>{svc.detail}</small>
              </div>
            )
          })}
        </div>
      </div>

      {/* B. Message Activity & E. Recent Alerts */}
      <div className="cc-two-column">
        <div className="cc-card">
          <div className="cc-card-heading">
            <div>
              <h2>Message Activity</h2>
              <p>Real-time pipeline counters from Redis and PostgreSQL.</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('queue-monitor')}>
              Queue Management
            </Button>
          </div>
          <dl className="ui-kv-list">
            <div className="ui-kv-row"><dt>Messages Received (MQTT)</dt><dd>{metrics.messages_received ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Waiting in Redis Queue</dt><dd>{queueStatus?.active_queue_count ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Currently Pending (In-Flight)</dt><dd>{queueStatus?.pending_count ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Successfully Processed</dt><dd>{metrics.messages_processed ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>PostgreSQL Inserts</dt><dd>{metrics.db_inserts ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Retry Attempts</dt><dd>{metrics.retry_attempts ?? 0}</dd></div>
            <div className="ui-kv-row"><dt>Dead-Letter Queue</dt><dd>{queueStatus?.dlq_length ?? 0}</dd></div>
          </dl>
        </div>

        <div className="cc-card">
          <div className="cc-card-heading">
            <div>
              <h2>Active Alerts</h2>
              <p>Current warnings and disconnections detected from live service state.</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('alerts')}>
              View All Alerts
            </Button>
          </div>
          {alerts.length === 0 ? (
            <EmptyState title="No active alerts" description="All monitored services and cameras report healthy status." />
          ) : (
            <div className="cc-list">
              {alerts.slice(0, 4).map((alert) => (
                <div className="cc-list-row" key={alert.id}>
                  <div>
                    <strong>{alert.title}</strong>
                    <small>{alert.description}</small>
                  </div>
                  <Badge tone={alert.severity === 'critical' ? 'error' : 'warning'} icon={AlertTriangle}>
                    {alert.severity}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* C. Camera Overview & D. Recent Validations */}
      <div className="cc-two-column">
        <div className="cc-card">
          <div className="cc-card-heading">
            <div>
              <h2>Camera Overview</h2>
              <p>Registered camera availability ({cameras.length} total).</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('live-cameras')}>
              Live Status
            </Button>
          </div>
          <DataTable
            columns={[
              { key: 'id', header: 'ID', numeric: true },
              { key: 'camera_name', header: 'Camera' },
              {
                key: 'status',
                header: 'Status',
                render: (cam) =>
                  cam.is_active === false ? (
                    <Badge tone="neutral">Inactive</Badge>
                  ) : cam.is_online === false ? (
                    <Badge tone="error">Offline</Badge>
                  ) : (
                    <Badge tone="success">Online</Badge>
                  ),
              },
            ]}
            rows={cameras.slice(0, 6)}
            emptyTitle="No cameras registered"
            emptyDescription="Add cameras in Camera Management."
          />
        </div>

        <div className="cc-card">
          <div className="cc-card-heading">
            <div>
              <h2>Recent Events &amp; Validations</h2>
              <p>Latest passenger validations committed to PostgreSQL.</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('passenger-validation')}>
              View All
            </Button>
          </div>
          <DataTable
            columns={[
              { key: 'bus_id', header: 'Bus', mono: true },
              { key: 'username', header: 'User' },
              {
                key: 'is_valid',
                header: 'Result',
                render: (row) => (
                  <Badge tone={row.is_valid ? 'success' : 'error'}>
                    {row.is_valid ? `${row.status_code} Valid` : row.status_code}
                  </Badge>
                ),
              },
              {
                key: 'received_at',
                header: 'Received',
                render: (row) => formatTimestamp(row.received_at),
              },
            ]}
            rows={passengerValidations.slice(0, 6)}
            emptyTitle="No recent validations"
            emptyDescription="Validated MQTT passenger messages appear here after worker commit."
          />
        </div>
      </div>

      {/* Management Workflow Shortcuts */}
      <div className="cc-card">
        <h2>Management workflow</h2>
        <div className="cc-quick-grid">
          {superAdmin && <button onClick={() => onNavigate('cameras')}><strong>0. Camera management</strong><span>Add new cameras or activate/deactivate existing ones.</span></button>}
          <button onClick={() => onNavigate('users-cameras')}><strong>1. Allocate cameras</strong><span>Assign, block, or unblock cameras for registered users.</span></button>
          <button onClick={() => onNavigate('parameter-allocation')}><strong>2. Camera parameter allocation</strong><span>Assign multiple parameters to each camera.</span></button>
          <button onClick={() => onNavigate('configuration')}><strong>3. Configure values</strong><span>Read and update assigned camera parameter values.</span></button>
          <button onClick={() => onNavigate('parameter-library')}><strong>4. Manage parameter library</strong><span>Create, edit, activate/deactivate, or delete definitions.</span></button>
          {superAdmin && <button onClick={() => onNavigate('access-policies')}><strong>5. Role access policies</strong><span>Grant or revoke Admin edit access across parameters.</span></button>}
          <button onClick={() => onNavigate('user-permissions')}><strong>{superAdmin ? '6.' : '5.'} User parameter permissions</strong><span>Set View only or No access per user and camera.</span></button>
          <button onClick={() => onNavigate('queue-monitor')}><strong>{superAdmin ? '7.' : '6.'} Queue Management</strong><span>Inspect Redis stream health, Dead-Letter Queue, and replays.</span></button>
        </div>
      </div>
    </div>
  )
}
