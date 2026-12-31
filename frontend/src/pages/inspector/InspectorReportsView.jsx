import { useMemo, useState } from 'react'
import { Download, FileBarChart2, History, RefreshCw } from 'lucide-react'
import { Badge, Button, DataTable, FilterToolbar, PageHeader, TabBar } from '../../components/ui'
import { escapeCsvCell } from '../sections/ReportsHistorySection'

export function InspectorReportsView({
  inspectorHistory = [],
  processingResults = [],
  formatTimestamp,
  onRefresh,
}) {
  const [activeTab, setActiveTab] = useState('history') // history | events
  const [search, setSearch] = useState('')
  const [sourceFilter, setSourceFilter] = useState('all')

  const filteredHistory = useMemo(() => {
    const q = search.trim().toLowerCase()
    return inspectorHistory.filter((h) => {
      if (sourceFilter === 'simulated' && !h.simulated) return false
      if (sourceFilter === 'user' && (h.simulated || h.scope !== 'user')) return false
      if (sourceFilter === 'default' && (h.simulated || h.scope === 'user')) return false
      if (!q) return true
      return `${h.camera_name || ''} ${h.parameter_name || ''} ${h.parameter_key || ''} ${h.changed_by_username || ''}`.toLowerCase().includes(q)
    })
  }, [inspectorHistory, search, sourceFilter])

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase()
    return processingResults.filter((ev) => {
      if (!q) return true
      return `${ev.bus_id || ''} ${ev.passenger_name || ''} ${ev.username || ''} ${ev.validation_reason || ''}`.toLowerCase().includes(q)
    })
  }, [processingResults, search])

  function handleExportCsv() {
    if (activeTab === 'history') {
      const headers = ['changed_at', 'camera_name', 'parameter_name', 'old_value', 'new_value', 'source', 'changed_by_username']
      const lines = [
        headers.join(','),
        ...filteredHistory.map((h) =>
          [
            h.changed_at,
            h.camera_name,
            h.parameter_name || h.parameter_key || `#${h.parameter_id}`,
            JSON.stringify(h.old_value),
            JSON.stringify(h.new_value),
            h.simulated ? 'SIMULATED_ACK' : (h.scope === 'user' ? 'Personal Override' : 'Camera Default'),
            h.changed_by_username || '',
          ].map(escapeCsvCell).join(','),
        ),
      ]
      downloadCsv(lines.join('\n'), `inspector_parameter_history_${new Date().toISOString().slice(0, 10)}.csv`)
      return
    }
    const headers = ['received_at', 'bus_id', 'passenger_name', 'status_code', 'is_valid', 'validation_reason']
    const lines = [
      headers.join(','),
      ...filteredEvents.map((ev) => headers.map((k) => escapeCsvCell(ev[k])).join(',')),
    ]
    downloadCsv(lines.join('\n'), `inspector_feds_events_${new Date().toISOString().slice(0, 10)}.csv`)
  }

  function downloadCsv(content, filename) {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const canExport = activeTab === 'history' ? filteredHistory.length > 0 : filteredEvents.length > 0

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Reports"
        subtitle="Authorized activity logs and processing records strictly limited to your assigned buses and cameras."
        actions={
          <div className="cc-row-actions">
            <Button variant="secondary" size="sm" onClick={onRefresh}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            <Button variant="primary" size="sm" disabled={!canExport} onClick={handleExportCsv}>
              <Download size={13} aria-hidden="true" />
              <span>Export CSV</span>
            </Button>
          </div>
        }
      />

      <div className="cc-card" style={{ padding: '8px 14px 0' }}>
        <TabBar
          ariaLabel="Inspector reports views"
          activeId={activeTab}
          onChange={(next) => {
            setActiveTab(next)
            setSearch('')
            setSourceFilter('all')
          }}
          items={[
            { id: 'history', label: 'Parameter Update History', icon: History, count: inspectorHistory.length },
            { id: 'events', label: 'Processing Events', icon: FileBarChart2, count: processingResults.length },
          ]}
        />
      </div>

      <FilterToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder={activeTab === 'history' ? 'Search camera, parameter, or user...' : 'Search bus ID, passenger, or reason...'}
        summaryText={activeTab === 'history' ? `${filteredHistory.length} update(s)` : `${filteredEvents.length} event(s)`}
        activeFilterCount={activeTab === 'history' && sourceFilter !== 'all' ? 1 : 0}
        filters={
          activeTab === 'history' ? (
            <select
              className="cc-input cc-select"
              aria-label="Filter updates by source"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
            >
              <option value="all">All sources</option>
              <option value="user">Personal Override</option>
              <option value="default">Camera Default</option>
              <option value="simulated">Simulated (Demo)</option>
            </select>
          ) : null
        }
        onResetFilters={() => {
          setSearch('')
          setSourceFilter('all')
        }}
      />

      {activeTab === 'history' ? (
        <div className="cc-card">
          <DataTable
            columns={[
              { key: 'changed_at', header: 'Timestamp', render: (h) => formatTimestamp(h.changed_at) },
              { key: 'camera_name', header: 'Camera' },
              { key: 'parameter_name', header: 'Parameter', render: (h) => h.parameter_name || h.parameter_key || `#${h.parameter_id}` },
              { key: 'change', header: 'Value Change', render: (h) => <span className="mono">{JSON.stringify(h.old_value)} → {JSON.stringify(h.new_value)}</span> },
              {
                key: 'mode',
                header: 'Source',
                render: (h) => (
                  <Badge tone={h.simulated ? 'warning' : 'info'}>
                    {h.simulated ? 'SIMULATED ACK — DEMO ONLY' : (h.scope === 'user' ? 'Personal Override' : 'Camera Default')}
                  </Badge>
                ),
              },
              { key: 'changed_by_username', header: 'Updated By', render: (h) => h.changed_by_username || '-' },
            ]}
            rows={filteredHistory}
            emptyTitle="No parameter updates recorded"
            emptyDescription="Updates to your permitted camera parameters will appear here."
          />
        </div>
      ) : (
        <div className="cc-card">
          <DataTable
            columns={[
              { key: 'received_at', header: 'Timestamp', render: (ev) => formatTimestamp(ev.received_at) },
              { key: 'bus_id', header: 'Bus ID', mono: true },
              { key: 'passenger_name', header: 'Passenger', render: (ev) => ev.passenger_name || ev.username || '-' },
              { key: 'status_code', header: 'Code', mono: true },
              {
                key: 'is_valid',
                header: 'Result',
                render: (ev) => <Badge tone={ev.is_valid ? 'success' : 'error'}>{ev.is_valid ? 'Valid' : 'Invalid'}</Badge>,
              },
              { key: 'validation_reason', header: 'Reason', render: (ev) => ev.validation_reason || '-' },
            ]}
            rows={filteredEvents}
            emptyTitle="No processing events available"
            emptyDescription="Events received for your assigned buses will appear here once transmitted."
          />
        </div>
      )}
    </div>
  )
}
