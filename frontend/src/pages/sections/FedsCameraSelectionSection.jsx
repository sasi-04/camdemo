import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, ScanEye } from 'lucide-react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  SectionHeading,
  Select,
} from '../../components/ui'
import {
  clearAdminFedsCameraForBus,
  clearFedsCameraForBus,
  getAdminFedsSelectionHistory,
  getAdminFedsSelections,
  getAdminFleetBusDetail,
  getFedsSelectionHistory,
  getFedsSelections,
  getFleetBusDetail,
  selectAdminFedsCameraForBus,
  selectFedsCameraForBus,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function FedsCameraSelectionSection({ mode = 'super_admin', setMessage, setError }) {
  const isAdminMode = mode === 'admin'
  const { formatTimestamp } = usePreferences()
  const [buses, setBuses] = useState([])
  const [history, setHistory] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [swapTarget, setSwapTarget] = useState(null) // { bus, cameras }
  const [selectedCamId, setSelectedCamId] = useState('')
  const [reason, setReason] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [selRes, histRes] = await Promise.all(
        isAdminMode
          ? [getAdminFedsSelections(), getAdminFedsSelectionHistory({ limit: 50 })]
          : [getFedsSelections(), getFedsSelectionHistory({ limit: 50 })],
      )
      setBuses(selRes.buses || [])
      setHistory(histRes.history || [])
      setLoadError('')
    } catch (err) {
      setLoadError(err?.message || 'Unable to load FEDS camera selections.')
    } finally {
      setLoading(false)
    }
  }, [isAdminMode])

  useEffect(() => {
    void load()
  }, [load])

  async function openSwapDialog(bus) {
    setError?.('')
    try {
      const detail = isAdminMode
        ? await getAdminFleetBusDetail(bus.id)
        : await getFleetBusDetail(bus.id)
      setSwapTarget({ bus, cameras: detail.cameras || [] })
      setSelectedCamId(bus.selected_feds_camera?.camera_id ? String(bus.selected_feds_camera.camera_id) : '')
      setReason('')
    } catch (err) {
      setError?.(err?.message || 'Unable to load cameras for this bus.')
    }
  }

  async function handleConfirmSwap(e) {
    e.preventDefault()
    if (!swapTarget || !selectedCamId) return
    setBusy(true)
    setError?.('')
    try {
      const res = isAdminMode
        ? await selectAdminFedsCameraForBus(swapTarget.bus.id, selectedCamId, reason.trim())
        : await selectFedsCameraForBus(swapTarget.bus.id, selectedCamId, reason.trim())
      setMessage?.(res.message || 'FEDS camera selection updated.')
      setSwapTarget(null)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update FEDS camera selection.')
    } finally {
      setBusy(false)
    }
  }

  async function handleClear(bus) {
    setBusy(true)
    setError?.('')
    try {
      const res = isAdminMode
        ? await clearAdminFedsCameraForBus(bus.id, 'Cleared by Admin')
        : await clearFedsCameraForBus(bus.id, 'Cleared by Super Admin')
      setMessage?.(res.message || 'FEDS camera selection cleared.')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to clear FEDS selection.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="FEDS Camera Selection"
        subtitle="Select exactly one eligible camera (VERIFIED, ACTIVE, or ASSIGNED) per bus for FEDS processing. Switches are atomic and preserve immutable history."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        }
      />

      {loadError && <ErrorState title="Failed to load FEDS selections" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading FEDS camera selections..." />
      ) : (
        <DataTable
          columns={[
            { key: 'bus_id', header: 'Bus ID', mono: true },
            { key: 'current_route_id', header: 'Route', mono: true, render: (b) => b.current_route_id || 'Unassigned' },
            { key: 'status', header: 'Bus Status', render: (b) => <Badge tone={b.status === 'active' || b.status === 'ready' ? 'success' : 'warning'}>{b.status}</Badge> },
            { key: 'camera_count', header: 'Cameras', numeric: true, render: (b) => `${b.active_camera_count}/${b.camera_count}` },
            {
              key: 'selected_feds_camera',
              header: 'Selected FEDS Camera',
              render: (b) =>
                b.selected_feds_camera ? (
                  <span>
                    <strong>{b.selected_feds_camera.camera_name}</strong>{' '}
                    <Badge tone={b.selected_feds_camera.is_online ? 'success' : 'warning'}>
                      {b.selected_feds_camera.lifecycle_status}
                    </Badge>
                  </span>
                ) : (
                  <Badge tone="neutral">None Selected</Badge>
                ),
            },
            {
              key: 'actions',
              header: 'Actions',
              render: (b) => (
                <div className="cc-row-actions">
                  <Button variant="primary" size="sm" onClick={() => void openSwapDialog(b)}>
                    <ScanEye size={12} aria-hidden="true" /> {b.selected_feds_camera ? 'Switch Camera' : 'Select Camera'}
                  </Button>
                  {b.selected_feds_camera && (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleClear(b)}>
                      Clear
                    </Button>
                  )}
                </div>
              ),
            },
          ]}
          rows={buses}
          emptyTitle="No buses registered"
          emptyDescription="Register buses and assign cameras before configuring FEDS camera selection."
        />
      )}

      <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <SectionHeading
          title="Selection Audit History"
          subtitle="Immutable record preserving selected and previous camera IDs and names even if a camera is later deleted."
        />
        <DataTable
          columns={[
            { key: 'bus_id', header: 'Bus ID', mono: true },
            { key: 'selected_camera_name_snapshot', header: 'Selected Camera', render: (h) => `${h.selected_camera_name_snapshot} (#${h.selected_camera_id_snapshot})${h.selected_camera_id == null ? ' [deleted]' : ''}` },
            { key: 'previous_camera_name_snapshot', header: 'Previous Camera', render: (h) => (h.previous_camera_name_snapshot ? `${h.previous_camera_name_snapshot} (#${h.previous_camera_id_snapshot})` : '-') },
            { key: 'changed_by_username', header: 'Changed By', render: (h) => h.changed_by_username || '-' },
            { key: 'reason', header: 'Reason', render: (h) => h.reason || '-' },
            { key: 'effective_from', header: 'From', render: (h) => formatTimestamp(h.effective_from) },
            { key: 'effective_to', header: 'To', render: (h) => (h.effective_to ? formatTimestamp(h.effective_to) : 'Current') },
          ]}
          rows={history}
          emptyTitle="No FEDS selection changes recorded"
        />
      </section>

      <Dialog open={Boolean(swapTarget)} title={swapTarget ? `FEDS Camera Selection — Bus ${swapTarget.bus.bus_id}` : 'Select FEDS Camera'} onClose={() => setSwapTarget(null)} cancelLabel="Cancel">
        {swapTarget && (
          <form className="cc-form" onSubmit={handleConfirmSwap}>
            <p className="cc-helper-text" style={{ marginTop: 0 }}>
              Only active cameras assigned to this bus with status <strong>VERIFIED</strong>, <strong>ACTIVE</strong>, or <strong>ASSIGNED</strong> are eligible. Existing accepted processing tasks are not cancelled.
            </p>
            <Select label="Eligible Camera" required value={selectedCamId} onChange={(e) => setSelectedCamId(e.target.value)}>
              <option value="">Choose a camera</option>
              {swapTarget.cameras.map((c) => (
                <option key={c.id} value={c.id} disabled={!c.feds_eligible}>
                  {c.camera_name} ({c.lifecycle_status}{c.feds_eligible ? '' : ' — ineligible'})
                </option>
              ))}
            </Select>
            <Input label="Change Reason (optional)" maxLength={255} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Better entrance angle" />
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy || !selectedCamId}>
                {busy ? 'Saving...' : 'Confirm Selection'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  )
}
