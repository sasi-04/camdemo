import { useMemo, useState } from 'react'
import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react'
import { Badge, Button, DataTable, Input, Select } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'

export function PassengerValidationSection({ validations = [], onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return validations.filter((row) => {
      if (q) {
        const hay = `${row.bus_id} ${row.username} ${row.passenger_name} ${row.message_id || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (statusFilter === 'valid') return Boolean(row.is_valid)
      if (statusFilter === 'invalid') return !row.is_valid
      return true
    })
  }, [validations, search, statusFilter])

  return (
    <div className="ui-section-stack">
      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input
            label="Search validations"
            placeholder="Bus ID, username, passenger, message ID..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            label="Validation outcome"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All records</option>
            <option value="valid">Valid (201)</option>
            <option value="invalid">Rejected</option>
          </Select>
        </div>
        <Button variant="secondary" onClick={onRefresh}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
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
              <Badge tone={row.is_valid ? 'success' : 'error'} icon={row.is_valid ? CheckCircle2 : XCircle}>
                {row.is_valid ? `${row.status_code} Valid` : `${row.status_code} Rejected`}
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
        rows={filtered}
        emptyTitle="No passenger validations"
        emptyDescription="Only verified 201 passenger events committed by the background worker appear here."
      />
    </div>
  )
}
