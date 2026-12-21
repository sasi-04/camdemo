import { useMemo, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, Input, Select } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'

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

export function ReportsHistorySection({ validations = [], queueStatus, onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [busFilter, setBusFilter] = useState('')
  const [userFilter, setUserFilter] = useState('')
  const [outcomeFilter, setOutcomeFilter] = useState('all')

  const filtered = useMemo(() => {
    const busQ = busFilter.trim().toLowerCase()
    const userQ = userFilter.trim().toLowerCase()
    return validations.filter((row) => {
      if (busQ && !String(row.bus_id || '').toLowerCase().includes(busQ)) return false
      if (userQ && !`${row.username} ${row.passenger_name}`.toLowerCase().includes(userQ)) return false
      if (outcomeFilter === 'valid' && !row.is_valid) return false
      if (outcomeFilter === 'invalid' && row.is_valid) return false
      return true
    })
  }, [validations, busFilter, userFilter, outcomeFilter])

  function handleExportCsv() {
    const headers = ['id', 'bus_id', 'username', 'passenger_name', 'status_code', 'is_valid', 'validation_reason', 'message_id', 'received_at']
    const lines = [
      headers.join(','),
      ...filtered.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(',')),
    ]
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `passenger_validations_${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const metrics = queueStatus?.metrics || {}

  return (
    <div className="ui-section-stack">
      <div className="ui-kpi-grid">
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Matching Rows</div>
          <div className="ui-kpi-value">{filtered.length}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Total DB Inserts</div>
          <div className="ui-kpi-value">{metrics.db_inserts ?? 0}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Rejections</div>
          <div className="ui-kpi-value">{metrics.validation_rejections ?? 0}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Duplicates Prevented</div>
          <div className="ui-kpi-value">{metrics.duplicates_skipped ?? 0}</div>
        </div>
      </div>

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input
            label="Filter by Bus ID"
            placeholder="e.g. 001"
            value={busFilter}
            onChange={(e) => setBusFilter(e.target.value)}
          />
          <Input
            label="Filter by Passenger / User"
            placeholder="Username or full name"
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
          />
          <Select
            label="Validation Result"
            value={outcomeFilter}
            onChange={(e) => setOutcomeFilter(e.target.value)}
          >
            <option value="all">All results</option>
            <option value="valid">Valid only</option>
            <option value="invalid">Rejected only</option>
          </Select>
        </div>
        <div className="cc-row-actions">
          <Button variant="secondary" onClick={onRefresh}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
          <Button variant="primary" disabled={filtered.length === 0} onClick={handleExportCsv}>
            <Download size={14} aria-hidden="true" />
            <span>Export CSV</span>
          </Button>
        </div>
      </div>

      <DataTable
        columns={[
          { key: 'id', header: 'ID', numeric: true },
          { key: 'bus_id', header: 'Bus ID', mono: true },
          { key: 'username', header: 'Username' },
          { key: 'passenger_name', header: 'Passenger Name' },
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
        rows={filtered}
        emptyTitle="No report records"
        emptyDescription="Adjust filters or wait for validated passenger messages."
      />
    </div>
  )
}
