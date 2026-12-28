import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  DEFAULT_TIME_RANGE,
  Dialog,
  Input,
  PageHeader,
  Select,
  TimeRangeFilter,
  getTimeRangeCutoff,
} from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'
import { getPassengerValidationsPaged, getQueueMessages } from '../../services/apiService'
import { wsService } from '../../services/wsService'

export function MessageExplorerSection({
  validations = [],
  dlqMessages = [],
  onRefresh,
}) {
  const { formatTimestamp } = usePreferences()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [timeRange, setTimeRange] = useState(DEFAULT_TIME_RANGE)
  const [page, setPage] = useState(1)
  const [serverData, setServerData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState(null)
  const reqIdRef = useRef(0)

  const fetchServerMessages = useCallback(async ({ silent = false } = {}) => {
    const reqId = ++reqIdRef.current
    if (!silent) setLoading(true)
    try {
      if (statusFilter === 'processed' || statusFilter === 'rejected') {
        const res = await getPassengerValidationsPaged({
          page,
          limit: 20,
          search,
          is_valid: statusFilter === 'processed',
          time_range: timeRange,
        })
        if (reqId !== reqIdRef.current) return
        if (res && Array.isArray(res.items)) {
          setServerData({
            total: res.total ?? res.items.length,
            items: res.items.map((v) => ({
              key: `db-${v.id}`,
              message_id: v.message_id || `legacy-${v.id}`,
              bus_id: v.bus_id,
              camera_id: '-',
              topic: `bus/${v.bus_id}/passenger/validation`,
              received_at: v.received_at,
              raw_payload: v.raw_payload,
              status: v.is_valid ? 'processed' : 'rejected',
              retry_count: 0,
              failure_reason: v.is_valid ? '-' : v.validation_reason,
            })),
          })
          return
        }
      } else {
        const source = statusFilter === 'dlq' ? 'dlq' : statusFilter === 'pending' ? 'pending' : 'all'
        const res = await getQueueMessages({ source, search, time_range: timeRange, page, limit: 20 })
        if (reqId !== reqIdRef.current) return
        if (res && Array.isArray(res.items)) {
          setServerData({
            total: res.total ?? res.items.length,
            items: res.items.map((it) => ({
              key: `${it.source}-${it.stream_id}`,
              message_id: it.message_id,
              bus_id: it.bus_id || '-',
              camera_id: it.camera_id || '-',
              topic: it.topic || '-',
              received_at: it.received_at,
              raw_payload: it.raw_payload || '',
              status: it.status,
              retry_count: it.retry_count ?? 0,
              failure_reason: it.failure_reason || '-',
            })),
          })
          return
        }
      }
      setServerData(null)
    } catch {
      if (reqId !== reqIdRef.current) return
      setServerData(null)
    } finally {
      if (reqId === reqIdRef.current && !silent) setLoading(false)
    }
  }, [page, search, statusFilter, timeRange])

  useEffect(() => {
    void fetchServerMessages()
  }, [fetchServerMessages])

  useEffect(() => {
    let timer = null
    const scheduleSync = () => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void fetchServerMessages({ silent: true })
      }, 250)
    }
    const unsub = wsService.subscribe((envelope) => {
      if (
        envelope.event === 'passenger.validation.created' ||
        envelope.event === 'mqtt.message.received' ||
        envelope.event === 'message.processed' ||
        envelope.event === 'message.failed' ||
        envelope.event === 'message.dlq' ||
        envelope.event === 'queue.updated' ||
        envelope.event === 'ws.reconnected'
      ) {
        scheduleSync()
      }
    })
    return () => {
      if (timer) window.clearTimeout(timer)
      unsub()
    }
  }, [fetchServerMessages])

  const fallbackMessages = useMemo(() => {
    const cutoff = getTimeRangeCutoff(timeRange)
    const committed = validations.map((v) => ({
      key: `db-${v.id}`,
      message_id: v.message_id || `legacy-${v.id}`,
      bus_id: v.bus_id,
      camera_id: '-',
      topic: `bus/${v.bus_id}/passenger/validation`,
      received_at: v.received_at,
      raw_payload: v.raw_payload,
      status: v.is_valid ? 'processed' : 'rejected',
      retry_count: 0,
      failure_reason: v.is_valid ? '-' : v.validation_reason,
    }))

    const failed = dlqMessages.map((d) => ({
      key: `dlq-${d.dlq_id}`,
      message_id: d.message_id || d.dlq_id,
      bus_id: d.bus_id || '-',
      camera_id: d.camera_id || '-',
      topic: d.topic || '-',
      received_at: d.received_at || d.failed_at,
      raw_payload: d.raw_payload || '',
      status: 'dlq',
      retry_count: Number(d.retry_count || 0),
      failure_reason: d.last_error || 'Exceeded max retries',
    }))

    const q = search.trim().toLowerCase()
    return [...failed, ...committed].filter((item) => {
      if (cutoff && item.status !== 'pending' && item.received_at) {
        const dt = new Date(item.received_at)
        if (Number.isNaN(dt.getTime()) || dt < cutoff) return false
      }
      if (statusFilter !== 'all' && item.status !== statusFilter) return false
      if (!q) return true
      const hay = `${item.message_id} ${item.topic} ${item.raw_payload} ${item.failure_reason} ${item.bus_id}`.toLowerCase()
      return hay.includes(q)
    })
  }, [validations, dlqMessages, search, statusFilter, timeRange])

  const rows = serverData ? serverData.items : fallbackMessages
  const totalCount = serverData ? serverData.total : fallbackMessages.length
  const totalPages = Math.max(1, Math.ceil(totalCount / 20))

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Message Explorer"
        subtitle="Search MQTT messages, filter processing states and inspect raw payloads."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void fetchServerMessages()
              onRefresh?.()
            }}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <TimeRangeFilter
            value={timeRange}
            onChange={(val) => {
              setPage(1)
              setTimeRange(val)
            }}
          />
          <Input
            label="Search messages"
            placeholder="Message ID, topic, payload, bus ID..."
            value={search}
            onChange={(e) => {
              setPage(1)
              setSearch(e.target.value)
            }}
          />
          <Select
            label="Processing status"
            value={statusFilter}
            onChange={(e) => {
              setPage(1)
              setStatusFilter(e.target.value)
            }}
          >
            <option value="all">All stream &amp; DLQ messages</option>
            <option value="pending">Pending in Redis</option>
            <option value="dlq">Dead-Letter Queue</option>
            <option value="processed">Processed (PostgreSQL)</option>
            <option value="rejected">Rejected (PostgreSQL)</option>
          </Select>
        </div>
      </div>

      <DataTable
        keyField="key"
        loading={loading && !serverData && rows.length === 0}
        columns={[
          { key: 'message_id', header: 'Message ID', mono: true },
          { key: 'topic', header: 'MQTT Topic', mono: true },
          {
            key: 'status',
            header: 'Status',
            render: (item) => (
              <Badge
                tone={
                  item.status === 'processed' || item.status === 'queued_or_acked'
                    ? 'success'
                    : item.status === 'dlq'
                      ? 'error'
                      : 'warning'
                }
              >
                {item.status}
              </Badge>
            ),
          },
          { key: 'retry_count', header: 'Retries', numeric: true },
          {
            key: 'received_at',
            header: 'Received',
            render: (item) => formatTimestamp(item.received_at),
          },
          {
            key: 'inspect',
            header: 'Inspect',
            render: (item) => (
              <Button variant="secondary" size="sm" onClick={() => setSelected(item)}>
                Payload
              </Button>
            ),
          },
        ]}
        rows={rows}
        emptyTitle="No matching messages"
        emptyDescription="No MQTT messages match your search or status filter."
      />

      {totalPages > 1 && (
        <div className="cc-row-actions" style={{ justifyContent: 'space-between' }}>
          <span className="cc-helper-text" style={{ margin: 0 }}>
            Page {page} of {totalPages} ({totalCount} total)
          </span>
          <div className="cc-row-actions">
            <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              <ChevronLeft size={14} /> Previous
            </Button>
            <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
              Next <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      )}

      <Dialog
        open={Boolean(selected)}
        title="Message Detail"
        onClose={() => setSelected(null)}
        cancelLabel="Close"
      >
        {selected && (
          <>
            <div className="ui-detail-grid">
              <div className="ui-detail-item"><span>Message ID</span><strong className="mono">{selected.message_id}</strong></div>
              <div className="ui-detail-item"><span>Topic</span><strong className="mono">{selected.topic}</strong></div>
              <div className="ui-detail-item"><span>Status</span><strong>{selected.status}</strong></div>
              <div className="ui-detail-item"><span>Retry Count</span><strong>{selected.retry_count}</strong></div>
              <div className="ui-detail-item"><span>Bus ID</span><strong>{selected.bus_id}</strong></div>
              <div className="ui-detail-item"><span>Received At</span><strong>{formatTimestamp(selected.received_at)}</strong></div>
            </div>
            <div style={{ marginTop: 12 }}>
              <span className="ui-field-label">Raw Payload</span>
              <pre className="ui-pre">{selected.raw_payload || '(empty)'}</pre>
            </div>
            {selected.failure_reason && selected.failure_reason !== '-' && (
              <div style={{ marginTop: 12 }}>
                <span className="ui-field-label">Failure Reason</span>
                <pre className="ui-pre">{selected.failure_reason}</pre>
              </div>
            )}
          </>
        )}
      </Dialog>
    </div>
  )
}
