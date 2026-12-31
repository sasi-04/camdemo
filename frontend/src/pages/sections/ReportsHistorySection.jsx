import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, RefreshCw } from 'lucide-react'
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

export function escapeCsvCell(value) {
  let str = String(value ?? '')
  // Neutralize CSV/spreadsheet formula injection (=, +, -, @, tab, CR)
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

function getTicketCount(rawPayload) {
  if (!rawPayload) return 1
  const parts = String(rawPayload).trim().split('#')
  if (parts.length === 4) {
    const n = Number.parseInt(parts[2].trim(), 10)
    if (Number.isInteger(n) && n >= 1) return n
  }
  return 1
}

export function ReportsHistorySection({ validations = [], queueStatus, onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [busFilter, setBusFilter] = useState('')
  const [userFilter, setUserFilter] = useState('')
  const [outcomeFilter, setOutcomeFilter] = useState('all')
  const [ticketType, setTicketType] = useState('all')
  const [timeRange, setTimeRange] = useState(DEFAULT_TIME_RANGE)
  const [page, setPage] = useState(1)
  const [serverData, setServerData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportNotice, setExportNotice] = useState('')
  const reqIdRef = useRef(0)

  const fetchReports = useCallback(async ({ silent = false } = {}) => {
    const reqId = ++reqIdRef.current
    if (!silent) setLoading(true)
    try {
      const res = await getPassengerValidationsPaged({
        page,
        limit: 25,
        bus_id: busFilter.trim(),
        search: userFilter.trim(),
        is_valid: outcomeFilter === 'all' ? '' : outcomeFilter === 'valid',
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
      if (reqId === reqIdRef.current && !silent) setLoading(false)
    }
  }, [page, busFilter, userFilter, outcomeFilter, ticketType, timeRange])

  useEffect(() => {
    void fetchReports()
  }, [fetchReports])

  useEffect(() => {
    let timer = null
    const scheduleSync = () => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void fetchReports({ silent: true })
      }, 250)
    }
    const unsub = wsService.subscribe((envelope) => {
      if (
        envelope.event === 'passenger.validation.created' ||
        envelope.event === 'ws.reconnected'
      ) {
        scheduleSync()
      }
    })
    return () => {
      if (timer) window.clearTimeout(timer)
      unsub()
    }
  }, [fetchReports])

  const fallbackRows = useMemo(() => {
    const busQ = busFilter.trim().toLowerCase()
    const userQ = userFilter.trim().toLowerCase()
    const cutoff = getTimeRangeCutoff(timeRange)
    return validations.filter((row) => {
      if (cutoff && row.received_at) {
        const dt = new Date(row.received_at)
        if (Number.isNaN(dt.getTime()) || dt < cutoff) return false
      }
      if (busQ && !String(row.bus_id || '').toLowerCase().includes(busQ)) return false
      if (userQ && !`${row.username} ${row.passenger_name}`.toLowerCase().includes(userQ)) return false
      if (outcomeFilter === 'valid' && !row.is_valid) return false
      if (outcomeFilter === 'invalid' && row.is_valid) return false
      const count = row.ticket_count ?? getTicketCount(row.raw_payload)
      if (ticketType === 'single' && count > 1) return false
      if (ticketType === 'group' && count <= 1) return false
      return true
    })
  }, [validations, busFilter, userFilter, outcomeFilter, ticketType, timeRange])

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

  async function handleExportCsv() {
    if (exporting) return
    setExporting(true)
    setExportNotice('')
    let exportRows = rows
    const snapshotTo = new Date().toISOString()
    try {
      if (serverData && totalCount > rows.length) {
        const allItems = []
        const pageSize = 100
        const maxRows = Math.min(totalCount, 1000)
        const pages = Math.ceil(maxRows / pageSize)
        try {
          for (let p = 1; p <= pages; p += 1) {
            const res = await getPassengerValidationsPaged({
              page: p,
              limit: pageSize,
              bus_id: busFilter.trim(),
              search: userFilter.trim(),
              is_valid: outcomeFilter === 'all' ? '' : outcomeFilter === 'valid',
              ticket_type: ticketType,
              time_range: timeRange,
              date_to: snapshotTo,
            })
            const batch = Array.isArray(res?.items) ? res.items : []
            allItems.push(...batch)
            if (batch.length < pageSize) break
          }
          if (allItems.length > 0) exportRows = allItems
          if (totalCount > 1000) {
            setExportNotice(`Exported the latest 1,000 of ${totalCount} matching rows. Narrow filters to export older records.`)
          }
        } catch {
          setExportNotice(`Full export failed; exported only the ${rows.length} currently loaded rows.`)
        }
      }
      const headers = ['id', 'bus_id', 'username', 'passenger_name', 'ticket_count', 'status_code', 'is_valid', 'validation_reason', 'message_id', 'received_at']
      const lines = [
        headers.join(','),
        ...exportRows.map((row) =>
          headers
            .map((h) => escapeCsvCell(h === 'ticket_count' ? row.ticket_count ?? getTicketCount(row.raw_payload) : row[h]))
            .join(',')
        ),
      ]
      const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `passenger_validations_${timeRange}_${new Date().toISOString().slice(0, 10)}.csv`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
    } finally {
      setExporting(false)
    }
  }

  const metrics = queueStatus?.metrics || {}

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Reports & History"
        subtitle="Filter historical passenger validations and export operational CSV reports."
        actions={
          <div className="cc-row-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void fetchReports()
                onRefresh?.()
              }}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            <Button variant="primary" size="sm" disabled={rows.length === 0 || exporting} onClick={handleExportCsv}>
              <Download size={13} aria-hidden="true" />
              <span>{exporting ? 'Exporting...' : 'Export CSV'}</span>
            </Button>
          </div>
        }
      />

      {exportNotice && (
        <div className="admin-alert" role="status">
          {exportNotice}
          <button type="button" onClick={() => setExportNotice('')}>×</button>
        </div>
      )}

      <div className="ui-kpi-grid">
        <MetricCard label="Total Passengers" value={summary.total} />
        <MetricCard
          label="Valid Passengers"
          value={summary.valid_count}
          tone={summary.valid_count > 0 ? 'success' : 'default'}
        />
        <MetricCard
          label="Invalid Passengers"
          value={summary.invalid_count}
          tone={summary.invalid_count > 0 ? 'error' : 'default'}
        />
        <MetricCard label="Single / Group Tickets" value={`${summary.single_count} / ${summary.group_count}`} />
        <MetricCard label="Duplicates Prevented" value={metrics.duplicates_skipped ?? 0} />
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
            label="Filter by Bus ID"
            placeholder="e.g. 001"
            value={busFilter}
            onChange={(e) => {
              setPage(1)
              setBusFilter(e.target.value)
            }}
          />
          <Input
            label="Filter by Passenger / User"
            placeholder="Username or full name"
            value={userFilter}
            onChange={(e) => {
              setPage(1)
              setUserFilter(e.target.value)
            }}
          />
          <Select
            label="Validation Result"
            value={outcomeFilter}
            onChange={(e) => {
              setPage(1)
              setOutcomeFilter(e.target.value)
            }}
          >
            <option value="all">All results</option>
            <option value="valid">Valid only</option>
            <option value="invalid">Rejected only</option>
          </Select>
          <Select
            label="Ticket Type"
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
      </div>

      <DataTable
        loading={loading && rows.length === 0}
        columns={[
          { key: 'id', header: 'ID', numeric: true },
          { key: 'bus_id', header: 'Bus ID', mono: true },
          { key: 'username', header: 'Username' },
          { key: 'passenger_name', header: 'Passenger Name' },
          {
            key: 'ticket_count',
            header: 'Ticket',
            render: (row) => {
              const count = row.ticket_count ?? getTicketCount(row.raw_payload)
              return count > 1 ? `Group (${count})` : 'Single (1)'
            },
          },
          {
            key: 'status_code',
            header: 'Status',
            render: (row) => (
              <Badge tone={row.is_valid ? 'success' : 'error'}>
                {row.is_valid ? `${row.status_code} Valid` : row.status_code}
              </Badge>
            ),
          },
          { key: 'message_id', header: 'Message ID', mono: true, render: (r) => r.message_id || 'legacy' },
          { key: 'received_at', header: 'Received At', render: (r) => formatTimestamp(r.received_at) },
        ]}
        rows={rows}
        emptyTitle="No report records"
        emptyDescription="No historical records match the selected time period and filters."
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
