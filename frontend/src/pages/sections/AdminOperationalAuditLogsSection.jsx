import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  Select,
} from '../../components/ui'
import { getAdminAuditLogs } from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

function shortJson(val) {
  if (!val) return '-'
  const str = JSON.stringify(val)
  return str.length > 90 ? `${str.slice(0, 90)}…` : str
}

export function AdminOperationalAuditLogsSection() {
  const { formatTimestamp } = usePreferences()
  const [logs, setLogs] = useState([])
  const [actions, setActions] = useState([])
  const [total, setTotal] = useState(0)
  const [actionFilter, setActionFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const limit = 50

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getAdminAuditLogs({ action: actionFilter, search, page, limit })
      setLogs(res.logs || [])
      setActions(res.available_actions || [])
      setTotal(res.total ?? 0)
      setLoadError('')
    } catch (err) {
      setLoadError(err?.message || 'Unable to load operational audit logs.')
    } finally {
      setLoading(false)
    }
  }, [actionFilter, search, page])

  useEffect(() => {
    void load()
  }, [load])

  const totalPages = Math.max(1, Math.ceil(total / limit))

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Reports & Operational Audit Logs"
        subtitle="Immutable read-only operational audit trail covering fleet changes, Inspector invitations, assignments, camera operations, and hardware parameter updates. Credentials and private overrides are excluded."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search logs" placeholder="Bus ID, route, camera, action..." value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} />
          <Select label="Action" value={actionFilter} onChange={(e) => { setActionFilter(e.target.value); setPage(1) }}>
            <option value="all">All actions</option>
            {actions.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </Select>
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{total} event(s)</span>
      </div>

      {loadError && <ErrorState title="Failed to load audit logs" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading audit logs..." />
      ) : (
        <DataTable
          columns={[
            { key: 'action', header: 'Action', mono: true },
            { key: 'actor_username', header: 'Actor', render: (r) => r.actor_username || r.actor_user_id || '-' },
            { key: 'resource_type', header: 'Resource', render: (r) => `${r.resource_type || '-'}${r.resource_id ? ` #${r.resource_id}` : ''}` },
            { key: 'previous_value', header: 'Previous', mono: true, render: (r) => shortJson(r.previous_value) },
            { key: 'new_value', header: 'New', mono: true, render: (r) => shortJson(r.new_value) },
            { key: 'result', header: 'Result', render: (r) => <Badge tone={r.result === 'failed' ? 'error' : 'success'}>{r.result || 'success'}</Badge> },
            { key: 'created_at', header: 'Timestamp', render: (r) => formatTimestamp(r.created_at) },
          ]}
          rows={logs}
          emptyTitle="No operational audit events found"
        />
      )}

      {totalPages > 1 && (
        <div className="cc-row-actions" style={{ justifyContent: 'flex-end' }}>
          <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span className="cc-helper-text" style={{ margin: 0 }}>Page {page} of {totalPages}</span>
          <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}
    </div>
  )
}
