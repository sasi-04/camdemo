import { useState } from 'react'
import { Pause, Play, RefreshCw, RotateCcw } from 'lucide-react'
import { Badge, Button, DataTable, Dialog } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'

export function QueueManagementSection({
  queueStatus,
  dlqMessages = [],
  passengerValidations = [],
  auditEntries = [],
  reprocessingDlqId,
  workerControlBusy = false,
  onReprocessDlq,
  onToggleWorkerPause,
  onRefresh,
}) {
  const { formatTimestamp } = usePreferences()
  const [confirmItem, setConfirmItem] = useState(null)
  const [confirmWorkerAction, setConfirmWorkerAction] = useState(null)

  const metrics = queueStatus?.metrics || {}
  const workerPaused = Boolean(queueStatus?.worker?.paused)
  const alertTone =
    queueStatus?.alert_level === 'critical'
      ? 'error'
      : queueStatus?.alert_level === 'warning'
        ? 'warning'
        : 'success'

  return (
    <div className="ui-section-stack">
      <div className="welcome-section">
        <div>
          <h2>MQTT → Redis → Worker Pipeline</h2>
          <p>Live Redis Stream queue depth, consumer group controls, and dead-letter queue recovery.</p>
        </div>
        <div className="cc-row-actions">
          <Badge tone={alertTone}>Alert: {queueStatus?.alert_level || 'normal'}</Badge>
          {onToggleWorkerPause && (
            <Button
              variant={workerPaused ? 'primary' : 'danger'}
              disabled={workerControlBusy}
              onClick={() => setConfirmWorkerAction(workerPaused ? 'resume' : 'pause')}
            >
              {workerPaused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
              <span>{workerPaused ? 'Resume Processing' : 'Pause Processing'}</span>
            </Button>
          )}
          <Button variant="secondary" onClick={onRefresh}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      <div className="overview-grid">
        <article className="overview-card">
          <span>Redis Queue ({queueStatus?.redis?.status || 'unknown'})</span>
          <strong>{queueStatus?.active_queue_count ?? 0} in queue</strong>
          <small>
            {queueStatus?.stream_name || 'camera:messages'} · Unread: {queueStatus?.unread_count ?? 0} · Total logged: {queueStatus?.stream_length ?? 0}
          </small>
        </article>
        <article className="overview-card">
          <span>MQTT Broker</span>
          <strong>{queueStatus?.mqtt?.connected ? 'connected' : 'disconnected'}</strong>
          <small>{queueStatus?.mqtt?.topic || 'bus/+/passenger/validation'} (QoS {queueStatus?.mqtt?.qos ?? 1})</small>
        </article>
        <article className="overview-card">
          <span>Background Worker</span>
          <strong>{workerPaused ? 'paused' : queueStatus?.worker?.alive ? 'online' : 'offline'}</strong>
          <small>
            Pending: {queueStatus?.pending_count ?? 0} · Retries: {metrics.retry_attempts ?? 0} · Avg: {queueStatus?.avg_processing_ms ?? 0} ms
          </small>
        </article>
        <article className="overview-card">
          <span>Processed / DB Inserts</span>
          <strong>{metrics.db_inserts ?? 0} saved</strong>
          <small>Received: {metrics.messages_received ?? 0} · Processed: {metrics.messages_processed ?? 0}</small>
        </article>
        <article className="overview-card">
          <span>Dead-Letter Queue</span>
          <strong>{queueStatus?.dlq_length ?? dlqMessages.length} failed</strong>
          <small>Rejections: {metrics.validation_rejections ?? 0} · Duplicates skipped: {metrics.duplicates_skipped ?? 0}</small>
        </article>
      </div>

      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>Dead-Letter Queue ({queueStatus?.dlq_stream || 'camera:messages:dlq'})</h2>
            <p>Messages that exceeded retry limits. Replay preserves validation rules and DB idempotency.</p>
          </div>
        </div>
        <DataTable
          keyField="dlq_id"
          columns={[
            { key: 'dlq_id', header: 'DLQ ID', mono: true },
            { key: 'topic', header: 'Topic', mono: true },
            { key: 'raw_payload', header: 'Payload', mono: true },
            { key: 'retry_count', header: 'Retries', numeric: true },
            { key: 'last_error', header: 'Last Error' },
            {
              key: 'action',
              header: 'Action',
              render: (item) => (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={reprocessingDlqId === item.dlq_id}
                  onClick={() => setConfirmItem(item)}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>{reprocessingDlqId === item.dlq_id ? 'Reprocessing...' : 'Reprocess'}</span>
                </Button>
              ),
            },
          ]}
          rows={dlqMessages}
          emptyTitle="No dead-letter messages"
          emptyDescription="Failed messages exceeding the retry limit appear here."
        />
      </div>

      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>Operator Audit Log</h2>
            <p>Recorded queue pause/resume, DLQ replay, threshold, and alert acknowledgement actions.</p>
          </div>
        </div>
        <DataTable
          keyField="audit_id"
          columns={[
            { key: 'timestamp', header: 'Timestamp', render: (r) => formatTimestamp(r.timestamp) },
            { key: 'operator_username', header: 'Operator' },
            { key: 'action', header: 'Action', mono: true },
            { key: 'target', header: 'Target', mono: true },
            { key: 'outcome', header: 'Outcome' },
            { key: 'details', header: 'Details' },
          ]}
          rows={auditEntries}
          emptyTitle="No operator audit records"
          emptyDescription="Queue control actions and alert acknowledgements are recorded here."
        />
      </div>

      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>Recent Passenger Validations (PostgreSQL)</h2>
            <p>Latest validated passenger records committed by the background worker.</p>
          </div>
        </div>
        <DataTable
          columns={[
            { key: 'id', header: 'ID', numeric: true },
            { key: 'bus_id', header: 'Bus', mono: true },
            { key: 'username', header: 'Username' },
            { key: 'passenger_name', header: 'Passenger Name' },
            {
              key: 'status_code',
              header: 'Status',
              render: (row) => (row.is_valid ? `${row.status_code} Valid` : row.status_code),
            },
            {
              key: 'message_id',
              header: 'Message ID',
              mono: true,
              render: (row) => row.message_id || 'legacy',
            },
            {
              key: 'received_at',
              header: 'Received At',
              render: (row) => formatTimestamp(row.received_at),
            },
          ]}
          rows={passengerValidations}
          emptyTitle="No passenger validations stored yet"
          emptyDescription="Validated passenger records appear here after worker commit."
        />
      </div>

      <Dialog
        open={Boolean(confirmItem)}
        title="Confirm Dead-Letter Replay"
        description="This will move the selected dead-letter message back onto the main Redis processing stream and validate it again."
        confirmLabel="Confirm Replay"
        busy={Boolean(confirmItem && reprocessingDlqId === confirmItem.dlq_id)}
        onClose={() => setConfirmItem(null)}
        onConfirm={async () => {
          if (!confirmItem) return
          const target = confirmItem
          setConfirmItem(null)
          await onReprocessDlq(target.dlq_id)
        }}
      >
        {confirmItem && (
          <div className="ui-detail-grid">
            <div className="ui-detail-item"><span>DLQ ID</span><strong className="mono">{confirmItem.dlq_id}</strong></div>
            <div className="ui-detail-item"><span>Topic</span><strong className="mono">{confirmItem.topic}</strong></div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(confirmWorkerAction)}
        title={confirmWorkerAction === 'pause' ? 'Pause Queue Processing?' : 'Resume Queue Processing?'}
        description={
          confirmWorkerAction === 'pause'
            ? 'Incoming MQTT messages will continue buffering safely in Redis, while the background worker pauses PostgreSQL processing until resumed.'
            : 'The background worker will resume draining buffered messages from Redis into PostgreSQL.'
        }
        confirmLabel={confirmWorkerAction === 'pause' ? 'Confirm Pause' : 'Confirm Resume'}
        confirmVariant={confirmWorkerAction === 'pause' ? 'danger' : 'primary'}
        busy={workerControlBusy}
        onClose={() => setConfirmWorkerAction(null)}
        onConfirm={async () => {
          const action = confirmWorkerAction
          setConfirmWorkerAction(null)
          await onToggleWorkerPause?.(action === 'pause')
        }}
      />
    </div>
  )
}
