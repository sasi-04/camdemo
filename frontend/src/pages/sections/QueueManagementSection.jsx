import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, RefreshCw, RotateCcw } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  DEFAULT_TIME_RANGE,
  Dialog,
  MetricCard,
  PageHeader,
  SectionHeading,
  TimeRangeFilter,
  getTimeRangeCutoff,
} from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'
import { getPassengerValidationsPaged, getQueueAudit, getQueueDlq } from '../../services/apiService'
import { wsService } from '../../services/wsService'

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
  const [timeRange, setTimeRange] = useState(DEFAULT_TIME_RANGE)
  const [filteredHistory, setFilteredHistory] = useState(null)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const reqIdRef = useRef(0)

  const fetchFilteredHistory = useCallback(async ({ silent = false } = {}) => {
    const reqId = ++reqIdRef.current
    if (!silent) setLoadingHistory(true)
    try {
      const [dlqRes, auditRes, valRes] = await Promise.allSettled([
        getQueueDlq(200, { time_range: timeRange }),
        getQueueAudit(200, { time_range: timeRange }),
        getPassengerValidationsPaged({ page: 1, limit: 50, time_range: timeRange }),
      ])
      if (reqId !== reqIdRef.current) return
      setFilteredHistory({
        dlq: dlqRes.status === 'fulfilled' && Array.isArray(dlqRes.value?.messages) ? dlqRes.value.messages : null,
        audit: auditRes.status === 'fulfilled' && Array.isArray(auditRes.value?.entries) ? auditRes.value.entries : null,
        validations: valRes.status === 'fulfilled' && Array.isArray(valRes.value?.items) ? valRes.value.items : null,
      })
    } catch {
      if (reqId !== reqIdRef.current) return
      setFilteredHistory(null)
    } finally {
      if (reqId === reqIdRef.current && !silent) setLoadingHistory(false)
    }
  }, [timeRange])

  useEffect(() => {
    void fetchFilteredHistory()
  }, [fetchFilteredHistory])

  useEffect(() => {
    let timer = null
    const scheduleSync = () => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void fetchFilteredHistory({ silent: true })
      }, 250)
    }
    const unsub = wsService.subscribe((envelope) => {
      if (
        envelope.event === 'passenger.validation.created' ||
        envelope.event === 'message.processed' ||
        envelope.event === 'message.failed' ||
        envelope.event === 'message.dlq' ||
        envelope.event === 'queue.updated' ||
        envelope.event === 'worker.status' ||
        envelope.event === 'alert.resolved' ||
        envelope.event === 'alert.created' ||
        envelope.event === 'ws.reconnected'
      ) {
        scheduleSync()
      }
    })
    return () => {
      if (timer) window.clearTimeout(timer)
      unsub()
    }
  }, [fetchFilteredHistory])

  const displayedDlq = useMemo(() => {
    if (filteredHistory?.dlq) return filteredHistory.dlq
    const cutoff = getTimeRangeCutoff(timeRange)
    if (!cutoff) return dlqMessages
    return dlqMessages.filter((d) => {
      const raw = d.received_at || d.failed_at
      if (!raw) return false
      const dt = new Date(raw)
      return !Number.isNaN(dt.getTime()) && dt >= cutoff
    })
  }, [filteredHistory, dlqMessages, timeRange])

  const displayedAudit = useMemo(() => {
    if (filteredHistory?.audit) return filteredHistory.audit
    const cutoff = getTimeRangeCutoff(timeRange)
    if (!cutoff) return auditEntries
    return auditEntries.filter((a) => {
      if (!a.timestamp) return false
      const dt = new Date(a.timestamp)
      return !Number.isNaN(dt.getTime()) && dt >= cutoff
    })
  }, [filteredHistory, auditEntries, timeRange])

  const displayedValidations = useMemo(() => {
    if (filteredHistory?.validations) return filteredHistory.validations
    const cutoff = getTimeRangeCutoff(timeRange)
    if (!cutoff) return passengerValidations
    return passengerValidations.filter((v) => {
      if (!v.received_at) return false
      const dt = new Date(v.received_at)
      return !Number.isNaN(dt.getTime()) && dt >= cutoff
    })
  }, [filteredHistory, passengerValidations, timeRange])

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
      <PageHeader
        title="Queue Management"
        subtitle="MQTT → Redis → Worker pipeline monitoring, dead-letter queue replays and worker controls."
        meta={
          <Badge tone={alertTone}>Alert: {queueStatus?.alert_level || 'normal'}</Badge>
        }
        actions={
          <>
            <TimeRangeFilter value={timeRange} onChange={setTimeRange} />
            {onToggleWorkerPause && (
              <Button
                variant={workerPaused ? 'primary' : 'danger'}
                size="sm"
                disabled={workerControlBusy}
                onClick={() => setConfirmWorkerAction(workerPaused ? 'resume' : 'pause')}
              >
                {workerPaused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
                <span>{workerPaused ? 'Resume Processing' : 'Pause Processing'}</span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void fetchFilteredHistory()
                onRefresh?.()
              }}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </>
        }
      />

      <div className="ui-kpi-grid">
        <MetricCard
          label={`Queue Length (${queueStatus?.redis?.status || 'unknown'})`}
          value={`${queueStatus?.active_queue_count ?? 0} in queue`}
          sublabel={`${queueStatus?.stream_name || 'camera:messages'} · Unread: ${queueStatus?.unread_count ?? 0}`}
        />
        <MetricCard
          label="Pending Messages"
          value={queueStatus?.pending_count ?? 0}
          sublabel={`Retries: ${metrics.retry_attempts ?? 0} · Avg: ${queueStatus?.avg_processing_ms ?? 0} ms`}
        />
        <MetricCard
          label="Processed / DB Inserts"
          value={`${metrics.db_inserts ?? 0} saved`}
          sublabel={`Received: ${metrics.messages_received ?? 0} · Processed: ${metrics.messages_processed ?? 0}`}
          tone={(metrics.db_inserts ?? 0) > 0 ? 'success' : 'default'}
        />
        <MetricCard
          label="Dead-Letter Queue"
          value={`${queueStatus?.dlq_length ?? dlqMessages.length} failed`}
          sublabel={`Rejections: ${metrics.validation_rejections ?? 0} · Duplicates: ${metrics.duplicates_skipped ?? 0}`}
          tone={(queueStatus?.dlq_length ?? dlqMessages.length) > 0 ? 'warning' : 'default'}
        />
        <MetricCard
          label="Worker Status"
          value={workerPaused ? 'Paused' : queueStatus?.worker?.alive ? 'Online' : 'Offline'}
          sublabel={`MQTT: ${queueStatus?.mqtt?.connected ? 'connected' : 'disconnected'} (QoS ${queueStatus?.mqtt?.qos ?? 1})`}
          tone={workerPaused ? 'warning' : queueStatus?.worker?.alive ? 'success' : 'error'}
        />
      </div>

      <div className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SectionHeading
          title={`Dead-Letter Queue (${queueStatus?.dlq_stream || 'camera:messages:dlq'})`}
          subtitle="Messages that exceeded retry limits. Replay preserves validation rules and DB idempotency."
        />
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
          rows={displayedDlq}
          loading={loadingHistory && displayedDlq.length === 0}
          emptyTitle="No dead-letter messages"
          emptyDescription="Failed messages exceeding the retry limit appear here."
        />
      </div>

      <details className="ui-disclosure" open>
        <summary>
          <span>Operator Audit Log</span>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>
            {displayedAudit.length} record(s)
          </span>
        </summary>
        <div className="ui-disclosure-body" style={{ paddingTop: 12 }}>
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
            rows={displayedAudit}
            loading={loadingHistory && displayedAudit.length === 0}
            emptyTitle="No operator audit records"
            emptyDescription="Queue control actions and alert acknowledgements are recorded here."
          />
        </div>
      </details>

      <details className="ui-disclosure" open>
        <summary>
          <span>Recent Passenger Validations (PostgreSQL)</span>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>
            {displayedValidations.length} record(s)
          </span>
        </summary>
        <div className="ui-disclosure-body" style={{ paddingTop: 12 }}>
          <DataTable
            columns={[
              { key: 'id', header: 'ID', numeric: true },
              { key: 'bus_id', header: 'Bus', mono: true },
              { key: 'username', header: 'Username' },
              { key: 'passenger_name', header: 'Passenger Name' },
              {
                key: 'status_code',
                header: 'Status',
                render: (row) => (
                  <Badge tone={row.is_valid ? 'success' : 'error'}>
                    {row.is_valid ? `${row.status_code} VALID` : `${row.status_code} INVALID`}
                  </Badge>
                ),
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
            rows={displayedValidations}
            loading={loadingHistory && displayedValidations.length === 0}
            emptyTitle="No passenger validations stored yet"
            emptyDescription="Validated passenger records appear here after worker commit."
          />
        </div>
      </details>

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
          try {
            await onReprocessDlq(target.dlq_id)
          } finally {
            setConfirmItem(null)
          }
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
          try {
            await onToggleWorkerPause?.(action === 'pause')
          } finally {
            setConfirmWorkerAction(null)
          }
        }}
      />
    </div>
  )
}
