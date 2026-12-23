import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, XCircle } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  DEFAULT_TIME_RANGE,
  Input,
  Select,
  TimeRangeFilter,
  getTimeRangeCutoff,
} from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'
import { getPassengerValidationsPaged } from '../../services/apiService'

function getTicketCount(rawPayload) {
  if (!rawPayload) return 1
  const parts = String(rawPayload).trim().split('#')
  if (parts.length === 4) {
    const n = Number.parseInt(parts[2].trim(), 10)
    if (Number.isInteger(n) && n >= 1) return n
  }
  return 1
}

export function PassengerValidationSection({ validations = [], onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [ticketType, setTicketType] = useState('all')
  const [timeRange, setTimeRange] = useState(DEFAULT_TIME_RANGE)
  const [page, setPage] = useState(1)
  const [serverData, setServerData] = useState(null)
  const [loading, setLoading] = useState(false)
  const reqIdRef = useRef(0)

  const fetchValidations = useCallback(async () => {
    const reqId = ++reqIdRef.current
    setLoading(true)
    try {
      const res = await getPassengerValidationsPaged({
        page,
        limit: 25,
        search: search.trim(),
        is_valid: statusFilter === 'all' ? '' : statusFilter === 'valid',
        ticket_type: ticketType,
        time_range: timeRange,
      })
      if (reqId !== reqIdRef.current) return
      if (res && Array.isArray(res.items)) {
        setServerData(res)
      } else {
        setServerData(null)
      }
    } catch {
      if (reqId !== reqIdRef.current) return
      setServerData(null)
    } finally {
      if (reqId === reqIdRef.current) setLoading(false)
    }
  }, [page, search, statusFilter, ticketType, timeRange])

  useEffect(() => {
    void fetchValidations()
  }, [fetchValidations])

  const fallbackRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const cutoff = getTimeRangeCutoff(timeRange)
    return validations.filter((row) => {
      if (cutoff && row.received_at) {
        const dt = new Date(row.received_at)
        if (Number.isNaN(dt.getTime()) || dt < cutoff) return false
      }
      if (q) {
        const hay = `${row.bus_id} ${row.username} ${row.passenger_name} ${row.message_id || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (statusFilter === 'valid' && !row.is_valid) return false
      if (statusFilter === 'invalid' && row.is_valid) return false
      const count = row.ticket_count ?? getTicketCount(row.raw_payload)
      if (ticketType === 'single' && count > 1) return false
      if (ticketType === 'group' && count <= 1) return false
      return true
    })
  }, [validations, search, statusFilter, ticketType, timeRange])

  const rows = serverData ? serverData.items : fallbackRows
  const totalCount = serverData ? serverData.total ?? rows.length : fallbackRows.length
  const totalPages = Math.max(1, Math.ceil(totalCount / 25))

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
      <div className="ui-kpi-grid">
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Total Validations</div>
          <div className="ui-kpi-value">{summary.total}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Valid Tickets</div>
          <div className="ui-kpi-value">{summary.valid_count}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Invalid Tickets</div>
          <div className="ui-kpi-value">{summary.invalid_count}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Single / Group</div>
          <div className="ui-kpi-value">{summary.single_count} / {summary.group_count}</div>
        </div>
      </div>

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
            label="Search validations"
            placeholder="Bus ID, username, passenger, message ID..."
            value={search}
            onChange={(e) => {
              setPage(1)
              setSearch(e.target.value)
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
        </div>
        <Button
          variant="secondary"
          onClick={() => {
            void fetchValidations()
            onRefresh?.()
          }}
        >
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      <DataTable
        loading={loading && rows.length === 0}
        columns={[
          { key: 'id', header: 'ID', numeric: true },
          { key: 'bus_id', header: 'Bus ID', mono: true },
          { key: 'username', header: 'Username / ID' },
          { key: 'passenger_name', header: 'Passenger Name' },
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
            header: 'Status',
            render: (row) => (
              <Badge tone={row.is_valid ? 'success' : 'error'} icon={row.is_valid ? CheckCircle2 : XCircle}>
                {row.is_valid ? `${row.status_code} VALID` : `${row.status_code} INVALID`}
              </Badge>
            ),
          },
          { key: 'validation_reason', header: 'Reason' },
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
