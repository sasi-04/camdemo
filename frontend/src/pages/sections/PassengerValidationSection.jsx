import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, XCircle } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  DEFAULT_TIME_RANGE,
  Input,
  MetricCard,
  PageHeader,
  Select,
  TimeRangeFilter,
  getTimeRangeCutoff,
} from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'
import { getPassengerValidationsPaged } from '../../services/apiService'
import { wsService } from '../../services/wsService'

const PAGE_LIMIT = 25

function getTicketCount(rawPayload) {
  if (!rawPayload) return 1
  const parts = String(rawPayload).trim().split('#')
  if (parts.length === 4) {
    const n = Number.parseInt(parts[2].trim(), 10)
    if (Number.isInteger(n) && n >= 1) return n
  }
  return 1
}

function recordMatchesBaseFilters(record, { timeRange, search, busFilter, statusFilter }) {
  const cutoff = getTimeRangeCutoff(timeRange)
  if (cutoff && record.received_at) {
    const dt = new Date(record.received_at)
    if (Number.isNaN(dt.getTime()) || dt < cutoff) return false
  }
  const busQ = String(busFilter || '').trim().toLowerCase()
  if (busQ && !String(record.bus_id || '').toLowerCase().includes(busQ)) return false
  const q = search.trim().toLowerCase()
  if (q) {
    const hay = `${record.bus_id || ''} ${record.username || ''} ${record.passenger_name || ''} ${record.message_id || ''}`.toLowerCase()
    if (!hay.includes(q)) return false
  }
  if (statusFilter === 'valid' && !record.is_valid) return false
  if (statusFilter === 'invalid' && record.is_valid) return false
  return true
}

function recordMatchesTicketType(record, ticketType) {
  const count = record.ticket_count ?? getTicketCount(record.raw_payload)
  if (ticketType === 'single' && count > 1) return false
  if (ticketType === 'group' && count <= 1) return false
  return true
}

function isSameRecord(a, b) {
  if (a.id != null && b.id != null && Number(a.id) === Number(b.id)) return true
  if (a.message_id && b.message_id && String(a.message_id) === String(b.message_id)) return true
  return false
}

export function PassengerValidationSection({ validations = [], onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [search, setSearch] = useState('')
  const [busFilter, setBusFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [ticketType, setTicketType] = useState('all')
  const [timeRange, setTimeRange] = useState(DEFAULT_TIME_RANGE)
  const [page, setPage] = useState(1)
  const [serverData, setServerData] = useState(null)
  const [loading, setLoading] = useState(false)
  const reqIdRef = useRef(0)
  const seenRecordKeysRef = useRef(new Set())
  const filtersRef = useRef({ search, busFilter, statusFilter, ticketType, timeRange, page })

  useEffect(() => {
    filtersRef.current = { search, busFilter, statusFilter, ticketType, timeRange, page }
  }, [search, busFilter, statusFilter, ticketType, timeRange, page])

  const fetchValidations = useCallback(async ({ silent = false } = {}) => {
    const reqId = ++reqIdRef.current
    if (!silent) setLoading(true)
    try {
      const res = await getPassengerValidationsPaged({
        page,
        limit: PAGE_LIMIT,
        search: search.trim(),
        bus_id: busFilter.trim(),
        is_valid: statusFilter === 'all' ? '' : statusFilter === 'valid',
        ticket_type: ticketType,
        time_range: timeRange,
      })
      if (reqId !== reqIdRef.current) return
      if (res && Array.isArray(res.items)) {
        for (const item of res.items) {
          if (item.id != null) seenRecordKeysRef.current.add(`id:${item.id}`)
          if (item.message_id) seenRecordKeysRef.current.add(`msg:${item.message_id}`)
        }
        setServerData(res)
      } else {
        setServerData(null)
      }
    } catch {
      if (reqId !== reqIdRef.current) return
      if (!silent) setServerData(null)
    } finally {
      if (reqId === reqIdRef.current && !silent) setLoading(false)
    }
  }, [page, search, busFilter, statusFilter, ticketType, timeRange])

  useEffect(() => {
    void fetchValidations()
  }, [fetchValidations])

  // Real-time WebSocket updates: apply newly committed validations immediately without polling.
  useEffect(() => {
    let reconnectSyncTimer = null
    const scheduleSilentSync = () => {
      if (reconnectSyncTimer) window.clearTimeout(reconnectSyncTimer)
      reconnectSyncTimer = window.setTimeout(() => {
        void fetchValidations({ silent: true })
      }, 200)
    }

    const unsub = wsService.subscribe((envelope) => {
      if (envelope.event === 'passenger.validation.created' && envelope.data?.record) {
        const rec = envelope.data.record
        const idKey = rec.id != null ? `id:${rec.id}` : null
        const msgKey = rec.message_id ? `msg:${rec.message_id}` : null
        if (
          (idKey && seenRecordKeysRef.current.has(idKey)) ||
          (msgKey && seenRecordKeysRef.current.has(msgKey))
        ) {
          return
        }
        if (idKey) seenRecordKeysRef.current.add(idKey)
        if (msgKey) seenRecordKeysRef.current.add(msgKey)

        const active = filtersRef.current
        const matchesBase = recordMatchesBaseFilters(rec, active)
        const matchesTicket = matchesBase && recordMatchesTicketType(rec, active.ticketType)

        if (!matchesBase) return

        const count = rec.ticket_count ?? getTicketCount(rec.raw_payload)
        const isGroup = count > 1

        setServerData((prev) => {
          if (!prev || !Array.isArray(prev.items)) {
            scheduleSilentSync()
            return prev
          }
          if (prev.items.some((existing) => isSameRecord(existing, rec))) {
            return prev
          }
          const prevSummary = prev.summary || {
            total: prev.total ?? prev.items.length,
            valid_count: 0,
            invalid_count: 0,
            single_count: 0,
            group_count: 0,
          }
          const nextSummary = {
            total: (prevSummary.total ?? 0) + 1,
            valid_count: (prevSummary.valid_count ?? 0) + (rec.is_valid ? 1 : 0),
            invalid_count: (prevSummary.invalid_count ?? 0) + (rec.is_valid ? 0 : 1),
            single_count: (prevSummary.single_count ?? 0) + (isGroup ? 0 : 1),
            group_count: (prevSummary.group_count ?? 0) + (isGroup ? 1 : 0),
          }
          const nextTotal = (prev.total ?? 0) + (matchesTicket ? 1 : 0)
          const nextItems =
            matchesTicket && active.page === 1
              ? [{ ...rec, ticket_count: count, ticket_type: isGroup ? 'group' : 'single' }, ...prev.items].slice(0, PAGE_LIMIT)
              : prev.items
          return {
            ...prev,
            total: nextTotal,
            summary: nextSummary,
            items: nextItems,
          }
        })
        return
      }

      if (envelope.event === 'ws.reconnected') {
        scheduleSilentSync()
        return
      }

      if (
        (envelope.event === 'message.processed' || envelope.event === 'message.failed') &&
        !envelope.data?.record &&
        envelope.data?.outcome &&
        envelope.data.outcome !== 'duplicate_skipped' &&
        envelope.data.outcome !== 'invalid_format'
      ) {
        scheduleSilentSync()
      }
    })

    return () => {
      if (reconnectSyncTimer) window.clearTimeout(reconnectSyncTimer)
      unsub()
    }
  }, [fetchValidations])

  const fallbackRows = useMemo(() => {
    return validations.filter(
      (row) =>
        recordMatchesBaseFilters(row, { timeRange, search, busFilter, statusFilter }) &&
        recordMatchesTicketType(row, ticketType)
    )
  }, [validations, search, busFilter, statusFilter, ticketType, timeRange])

  const rows = serverData ? serverData.items : fallbackRows
  const totalCount = serverData ? serverData.total ?? rows.length : fallbackRows.length
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_LIMIT))

  const summary = useMemo(() => {
    if (serverData?.summary) return serverData.summary
    let valid_count = 0
    let invalid_count = 0
    let single_count = 0
    let group_count = 0
    for (const r of fallbackRows) {
      if (r.is_valid) valid_count += 1
      else invalid_count += 1
      const c = r.ticket_count ?? getTicketCount(r.raw_payload)
      if (c > 1) group_count += 1
      else single_count += 1
    }
    return { total: fallbackRows.length, valid_count, invalid_count, single_count, group_count }
  }, [serverData, fallbackRows])

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Passenger Validation"
        subtitle="Inspect ticket validations, bus assignments and validation outcomes in real time."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void fetchValidations()
              onRefresh?.()
            }}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-kpi-grid">
        <MetricCard label="Total Records" value={summary.total} />
        <MetricCard
          label="Valid"
          value={summary.valid_count}
          sublabel="Eligible (201)"
          tone={summary.valid_count > 0 ? 'success' : 'default'}
        />
        <MetricCard
          label="Invalid / Rejected"
          value={summary.invalid_count}
          sublabel="Failed eligibility"
          tone={summary.invalid_count > 0 ? 'error' : 'default'}
        />
        <MetricCard
          label="Single / Group"
          value={`${summary.single_count} / ${summary.group_count}`}
          sublabel="Ticket breakdown"
        />
      </div>

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input
            label="Search"
            placeholder="Name, username, ID..."
            value={search}
            onChange={(e) => {
              setPage(1)
              setSearch(e.target.value)
            }}
          />
          <Input
            label="Bus ID"
            placeholder="e.g. 001"
            value={busFilter}
            onChange={(e) => {
              setPage(1)
              setBusFilter(e.target.value)
            }}
          />
          <Select
            label="Validation outcome"
            value={statusFilter}
            onChange={(e) => {
              setPage(1)
              setStatusFilter(e.target.value)
            }}
          >
            <option value="all">All records</option>
            <option value="valid">VALID (201)</option>
            <option value="invalid">INVALID</option>
          </Select>
          <Select
            label="Ticket type"
            value={ticketType}
            onChange={(e) => {
              setPage(1)
              setTicketType(e.target.value)
            }}
          >
            <option value="all">All tickets</option>
            <option value="single">Single ticket</option>
            <option value="group">Group ticket</option>
          </Select>
          <TimeRangeFilter
            value={timeRange}
            onChange={(val) => {
              setPage(1)
              setTimeRange(val)
            }}
          />
        </div>
      </div>

      <DataTable
        loading={loading && rows.length === 0}
        columns={[
          {
            key: 'message_id',
            header: 'Message ID',
            mono: true,
            render: (row) => {
              const id = row.message_id || 'legacy'
              return id.length > 18 ? (
                <span title={id}>{`${id.slice(0, 8)}…${id.slice(-4)}`}</span>
              ) : (
                id
              )
            },
          },
          { key: 'bus_id', header: 'Bus ID', mono: true },
          { key: 'passenger_name', header: 'Passenger Name' },
          { key: 'username', header: 'Username', mono: true },
          {
            key: 'ticket_count',
            header: 'Ticket',
            render: (row) => {
              const count = row.ticket_count ?? getTicketCount(row.raw_payload)
              return (
                <Badge tone={count > 1 ? 'warning' : 'neutral'}>
                  {count > 1 ? `Group (${count})` : 'Single (1)'}
                </Badge>
              )
            },
          },
          {
            key: 'status_code',
            header: 'Result',
            render: (row) => (
              <Badge tone={row.is_valid ? 'success' : 'error'} icon={row.is_valid ? CheckCircle2 : XCircle}>
                {row.is_valid ? `${row.status_code} VALID` : `${row.status_code} INVALID`}
              </Badge>
            ),
          },
          { key: 'validation_reason', header: 'Validation Reason' },
          {
            key: 'received_at',
            header: 'Received Time',
            render: (row) => formatTimestamp(row.received_at),
          },
        ]}
        rows={rows}
        emptyTitle="No passenger validations"
        emptyDescription="No passenger validation records match the selected time period and filters."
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
    </div>
  )
}
