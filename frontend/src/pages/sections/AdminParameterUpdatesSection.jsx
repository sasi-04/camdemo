import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  ErrorState,
  LoadingState,
  PageHeader,
  Select,
} from '../../components/ui'
import { getAdminParameterUpdates } from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

function formatVal(val) {
  if (val === null || val === undefined) return '-'
  return typeof val === 'object' ? JSON.stringify(val) : String(val)
}

export function AdminParameterUpdatesSection({ cameras = [] }) {
  const { formatTimestamp } = usePreferences()
  const [updates, setUpdates] = useState([])
  const [total, setTotal] = useState(0)
  const [cameraFilter, setCameraFilter] = useState('')
  const [resultFilter, setResultFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const limit = 50

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getAdminParameterUpdates({
        camera_id: cameraFilter,
        result: resultFilter,
        page,
        limit,
      })
      setUpdates(res.updates || [])
      setTotal(res.total ?? 0)
      setLoadError('')
    } catch (err) {
      setLoadError(err?.message || 'Unable to load parameter update history.')
    } finally {
      setLoading(false)
    }
  }, [cameraFilter, resultFilter, page])

  useEffect(() => {
    void load()
  }, [load])

  const totalPages = Math.max(1, Math.ceil(total / limit))

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Parameter Update History"
        subtitle="Audit confirmed camera parameter updates and failed hardware acknowledgement attempts. Failed attempts preserve the last-known-good value."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Select label="Camera" value={cameraFilter} onChange={(e) => { setCameraFilter(e.target.value); setPage(1) }}>
            <option value="">All cameras</option>
            {cameras.map((c) => (
              <option key={c.id} value={c.id}>{c.camera_name} (ID {c.id})</option>
            ))}
          </Select>
          <Select label="Result" value={resultFilter} onChange={(e) => { setResultFilter(e.target.value); setPage(1) }}>
            <option value="all">All results</option>
            <option value="success">Succeeded</option>
            <option value="failed">Failed</option>
          </Select>
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{total} update(s)</span>
      </div>

      {loadError && <ErrorState title="Failed to load parameter updates" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading parameter update history..." />
      ) : (
        <DataTable
          columns={[
            { key: 'camera_name', header: 'Camera' },
            { key: 'parameter_name', header: 'Parameter', render: (u) => <div><strong>{u.parameter_name}</strong><br /><small className="mono">{u.parameter_key}</small></div> },
            { key: 'actor_username', header: 'Actor' },
            { key: 'previous_value', header: 'Previous / Preserved', mono: true, render: (u) => formatVal(u.previous_value) },
            { key: 'requested_value', header: 'Requested', mono: true, render: (u) => formatVal(u.requested_value) },
            { key: 'applied_value', header: 'Applied', mono: true, render: (u) => formatVal(u.applied_value) },
            { key: 'result', header: 'Result', render: (u) => <Badge tone={u.result === 'success' ? 'success' : 'error'}>{u.result}</Badge> },
            { key: 'error', header: 'Status / Error', render: (u) => u.error || u.hardware_status || '-' },
            { key: 'timestamp', header: 'Timestamp', render: (u) => formatTimestamp(u.timestamp) },
          ]}
          rows={updates}
          emptyTitle="No parameter updates recorded"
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
