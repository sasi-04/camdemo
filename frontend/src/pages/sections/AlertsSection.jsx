import { useEffect, useState } from 'react'
import { AlertTriangle, Check, RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, EmptyState, Input, PageHeader } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'
import { deriveSystemAlerts } from './monitoringUtils'

export function AlertsSection({
  superAdmin = false,
  queueStatus,
  cameras = [],
  dlqMessages = [],
  alertsPayload = null,
  onAcknowledgeAlert,
  onUpdateThresholds,
  onRefresh,
}) {
  const { formatTimestamp } = usePreferences()
  const [ackBusyId, setAckBusyId] = useState(null)
  const [warnInput, setWarnInput] = useState(() => String(queueStatus?.thresholds?.warning ?? 1000))
  const [critInput, setCritInput] = useState(() => String(queueStatus?.thresholds?.critical ?? 5000))
  const [savingThresholds, setSavingThresholds] = useState(false)

  useEffect(() => {
    if (queueStatus?.thresholds?.warning != null) {
      setWarnInput(String(queueStatus.thresholds.warning))
    }
    if (queueStatus?.thresholds?.critical != null) {
      setCritInput(String(queueStatus.thresholds.critical))
    }
  }, [queueStatus?.thresholds?.warning, queueStatus?.thresholds?.critical])

  const alerts = alertsPayload?.alerts
    ? alertsPayload.alerts
    : deriveSystemAlerts({ queueStatus, cameras, dlqMessages, apiConnected: true }).map((a) => ({
        ...a,
        alert_id: a.id,
        acknowledged: false,
      }))

  const history = alertsPayload?.history || []

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Alerts & Notifications"
        subtitle="Real-time warnings and faults across MQTT, Redis, Worker, queue thresholds, DLQ and cameras."
        actions={
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      {alerts.length === 0 ? (
        <EmptyState
          title="All monitored services are operating normally."
          description="No critical or warning conditions are active right now."
        />
      ) : (
        <DataTable
          keyField="alert_id"
          columns={[
            {
              key: 'severity',
              header: 'Severity',
              render: (row) => (
                <Badge tone={row.severity === 'critical' ? 'error' : 'warning'} icon={AlertTriangle}>
                  {row.severity}
                </Badge>
              ),
            },
            { key: 'title', header: 'Alert' },
            { key: 'source', header: 'Source' },
            { key: 'description', header: 'Details' },
            {
              key: 'timestamp',
              header: 'Detected At',
              render: (row) => formatTimestamp(row.timestamp),
            },
            {
              key: 'status',
              header: 'Status',
              render: (row) => (
                <Badge tone={row.acknowledged ? 'success' : 'warning'}>
                  {row.acknowledged ? `Acknowledged (${row.resolution?.acknowledged_by || 'admin'})` : row.status}
                </Badge>
              ),
            },
            {
              key: 'action',
              header: 'Action',
              render: (row) =>
                onAcknowledgeAlert ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={row.acknowledged || ackBusyId === row.alert_id}
                    onClick={async () => {
                      setAckBusyId(row.alert_id)
                      try {
                        await onAcknowledgeAlert(row.alert_id)
                      } finally {
                        setAckBusyId(null)
                      }
                    }}
                  >
                    <Check size={12} aria-hidden="true" />
                    <span>{row.acknowledged ? 'Acknowledged' : 'Acknowledge'}</span>
                  </Button>
                ) : null,
            },
          ]}
          rows={alerts}
        />
      )}

      {superAdmin && onUpdateThresholds && (
        <div className="cc-card">
          <h2>Queue Alert Thresholds</h2>
          <p>Configure warning and critical backlog depths stored in Redis.</p>
          <form
            className="cc-inline-fields"
            onSubmit={async (e) => {
              e.preventDefault()
              setSavingThresholds(true)
              try {
                await onUpdateThresholds(Number(warnInput), Number(critInput))
              } finally {
                setSavingThresholds(false)
              }
            }}
          >
            <Input
              label="Warning threshold"
              type="number"
              min={1}
              value={warnInput}
              onChange={(e) => setWarnInput(e.target.value)}
            />
            <Input
              label="Critical threshold"
              type="number"
              min={2}
              value={critInput}
              onChange={(e) => setCritInput(e.target.value)}
            />
            <div style={{ gridColumn: '1 / -1' }}>
              <Button variant="primary" type="submit" loading={savingThresholds}>
                Save Thresholds
              </Button>
            </div>
          </form>
        </div>
      )}

      {history.length > 0 && (
        <div className="cc-card">
          <h2>Alert Acknowledgement History</h2>
          <DataTable
            keyField="acknowledged_at"
            columns={[
              { key: 'acknowledged_at', header: 'Timestamp', render: (r) => formatTimestamp(r.acknowledged_at) },
              { key: 'alert_id', header: 'Alert ID', mono: true },
              { key: 'acknowledged_by', header: 'Operator' },
              { key: 'action', header: 'Action' },
            ]}
            rows={history}
          />
        </div>
      )}
    </div>
  )
}
