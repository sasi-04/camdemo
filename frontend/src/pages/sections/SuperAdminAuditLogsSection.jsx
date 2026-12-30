import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Eye, RefreshCw } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  Select,
} from '../../components/ui'
import { getSuperAdminAuditLogs } from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function SuperAdminAuditLogsSection() {
  const { formatTimestamp } = usePreferences()
  const [logs, setLogs] = useState([])
  const [actions, setActions] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [actionFilter, setActionFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selected, setSelected] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getSuperAdminAuditLogs({ action: actionFilter, search, page, limit: 25 })
      setLogs(res.logs || [])
      setActions(res.available_actions || [])
      setTotal(res.total ?? 0)
      setLoadError('')
    } catch (err) {
      setLoadError(err?.message || 'Unable to load audit logs.')
    } finally {
      setLoading(false)
    }
  }, [actionFilter, search, page])

  useEffect(() => {
    void load()
  }, [load])

  const totalPages = Math.max(1, Math.ceil(total / 25))

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Audit Logs"
        subtitle="Immutable record of Super Admin governance actions across accounts, Route Master, buses, devices, cameras, FEDS selections, and global parameters. Secrets are never logged."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search audit logs" placeholder="Action, Bus ID, Route ID, key..." value={search} onChange={(e) => { setPage(1); setSearch(e.target.value) }} />
          <Select label="Action Filter" value={actionFilter} onChange={(e) => { setPage(1); setActionFilter(e.target.value) }}>
            <option value="all">All actions</option>
            {actions.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </Select>
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{total} log(s)</span>
      </div>

      {loadError && <ErrorState title="Failed to load audit logs" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading audit logs..." />
      ) : (
        <DataTable
          columns={[
            { key: 'created_at', header: 'Timestamp', render: (r) => formatTimestamp(r.created_at) },
            { key: 'actor_username', header: 'Actor', render: (r) => r.actor_username || '-' },
            { key: 'action', header: 'Action', mono: true },
            { key: 'resource_type', header: 'Resource', render: (r) => `${r.resource_type}${r.resource_id ? ` #${r.resource_id}` : ''}` },
            { key: 'result', header: 'Result', render: (r) => <Badge tone={r.result === 'success' ? 'success' : 'error'}>{r.result}</Badge> },
            {
              key: 'inspect',
              header: 'Detail',
              render: (r) => (
                <Button variant="secondary" size="sm" onClick={() => setSelected(r)}>
                  <Eye size={12} aria-hidden="true" /> View
                </Button>
              ),
            },
          ]}
          rows={logs}
          emptyTitle="No audit events found"
        />
      )}

      {totalPages > 1 && (
        <div className="cc-row-actions" style={{ justifyContent: 'space-between' }}>
          <span className="cc-helper-text" style={{ margin: 0 }}>Page {page} of {totalPages}</span>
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

      <Dialog open={Boolean(selected)} title={selected ? `Audit Entry #${selected.id} — ${selected.action}` : 'Audit Detail'} onClose={() => setSelected(null)} cancelLabel="Close">
        {selected && (
          <pre style={{ fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 380, overflow: 'auto', margin: 0, background: 'var(--bg-surface-subtle)', padding: 12, borderRadius: 'var(--radius-md)', border: '1px solid var(--border-subtle)' }}>
            {JSON.stringify(selected, null, 2)}
          </pre>
        )}
      </Dialog>
    </div>
  )
}
