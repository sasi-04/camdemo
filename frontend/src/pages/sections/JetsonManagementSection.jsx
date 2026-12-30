import { useCallback, useEffect, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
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
import {
  createFleetJetson,
  getAdminFleetBuses,
  getAdminFleetJetsons,
  getAdminFleetValidators,
  getFleetBuses,
  getFleetJetsons,
  getFleetValidators,
  setFleetJetsonActive,
  updateFleetJetson,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function JetsonManagementSection({ readOnly = false, setMessage, setError }) {
  const { formatTimestamp } = usePreferences()
  const [jetsons, setJetsons] = useState([])
  const [buses, setBuses] = useState([])
  const [validators, setValidators] = useState([])
  const [total, setTotal] = useState(0)
  const [search, setSearch] = useState('')
  const [activeFilter, setActiveFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState({ jetson_device_id: '', bus_pk: '', validator_device_id: '', connectivity_status: 'unknown' })
  const [editing, setEditing] = useState(null)
  const [editForm, setEditForm] = useState({ bus_pk: '', validator_device_id: '', connectivity_status: 'unknown' })

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [jetRes, busRes, valRes] = await Promise.all(
        readOnly
          ? [getAdminFleetJetsons({ search, active_only: activeFilter }), getAdminFleetBuses({ limit: 200 }), getAdminFleetValidators({ limit: 200 })]
          : [getFleetJetsons({ search, active_only: activeFilter }), getFleetBuses({ limit: 200 }), getFleetValidators({ limit: 200 })],
      )
      setJetsons(jetRes.jetsons || [])
      setTotal(jetRes.total ?? 0)
      setBuses(busRes.buses || [])
      setValidators(valRes.validators || [])
      setLoadError('')
    } catch (err) {
      setLoadError(err?.message || 'Unable to load Jetson devices.')
    } finally {
      setLoading(false)
    }
  }, [readOnly, search, activeFilter])

  useEffect(() => {
    void load()
  }, [load])

  const validatorsForBus = (busPk) =>
    busPk ? validators.filter((v) => String(v.bus_pk) === String(busPk)) : []

  async function handleCreate(e) {
    e.preventDefault()
    setBusy(true)
    setError?.('')
    try {
      const res = await createFleetJetson({
        jetson_device_id: form.jetson_device_id.trim(),
        bus_pk: form.bus_pk ? Number(form.bus_pk) : null,
        validator_device_id: form.validator_device_id ? Number(form.validator_device_id) : null,
        connectivity_status: form.connectivity_status,
        is_active: true,
      })
      setMessage?.(res.message || 'Jetson device registered.')
      setForm({ jetson_device_id: '', bus_pk: '', validator_device_id: '', connectivity_status: 'unknown' })
      setShowCreate(false)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to register Jetson device.')
    } finally {
      setBusy(false)
    }
  }

  async function handleUpdate(e) {
    e.preventDefault()
    if (!editing) return
    setBusy(true)
    setError?.('')
    try {
      const res = await updateFleetJetson(editing.id, {
        bus_pk: editForm.bus_pk ? Number(editForm.bus_pk) : null,
        clear_bus: !editForm.bus_pk,
        validator_device_id: editForm.validator_device_id ? Number(editForm.validator_device_id) : null,
        clear_validator: !editForm.validator_device_id,
        connectivity_status: editForm.connectivity_status,
      })
      setMessage?.(res.message || 'Jetson device updated.')
      setEditing(null)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update Jetson device.')
    } finally {
      setBusy(false)
    }
  }

  async function toggleActive(j) {
    setBusy(true)
    setError?.('')
    try {
      const res = await setFleetJetsonActive(j.id, !j.is_active)
      setMessage?.(res.message || 'Jetson device status updated.')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update Jetson status.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Jetson Devices"
        subtitle={
          readOnly
            ? 'Read-only view of SeedJetson registrations, same-bus validator pairings, and route inheritance from buses. Device registration is managed by Super Admin.'
            : 'Manage FEDS SeedJetson device registrations, same-bus validator pairing, and route inheritance.'
        }
        actions={
          <div className="cc-row-actions">
            {!readOnly && (
              <Button variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
                <Plus size={13} aria-hidden="true" />
                <span>{showCreate ? 'Close Form' : 'Register Jetson'}</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      <div className="ui-banner ui-banner-info" role="status">
        <span>
          <strong>Linux agent package ready (hardware test pending):</strong> Registration and bus ownership are active. The standalone Linux SeedJetson agent (<code>camera-streamer/jetson/</code>) speaks the existing WSS relay protocol; onsite hardware verification and FEDS processing-config push await lead deployment.
        </span>
      </div>

      {!readOnly && showCreate && (
        <form className="cc-card cc-form" onSubmit={handleCreate}>
          <h3>Register Jetson Device</h3>
          <p>Each bus allows at most one active Jetson device. Associated validator must belong to the same bus. Route follows the bus automatically.</p>
          <div className="cc-inline-fields">
            <Input label="Jetson Device ID *" required maxLength={128} value={form.jetson_device_id} onChange={(e) => setForm((p) => ({ ...p, jetson_device_id: e.target.value }))} placeholder="Enter unique Jetson Device ID" />
            <Select label="Assign to Bus" value={form.bus_pk} onChange={(e) => setForm((p) => ({ ...p, bus_pk: e.target.value, validator_device_id: '' }))}>
              <option value="">Unassigned (Staging)</option>
              {buses.map((b) => (
                <option key={b.id} value={b.id}>{b.bus_id}</option>
              ))}
            </Select>
            <Select label="Paired Validator (same bus)" value={form.validator_device_id} onChange={(e) => setForm((p) => ({ ...p, validator_device_id: e.target.value }))} disabled={!form.bus_pk}>
              <option value="">None / Unpaired</option>
              {validatorsForBus(form.bus_pk).map((v) => (
                <option key={v.id} value={v.id}>{v.mac_address}</option>
              ))}
            </Select>
            <Select label="Connectivity" value={form.connectivity_status} onChange={(e) => setForm((p) => ({ ...p, connectivity_status: e.target.value }))}>
              <option value="unknown">Unknown</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="degraded">Degraded</option>
            </Select>
          </div>
          <div className="cc-form-actions">
            <Button variant="primary" size="sm" type="submit" disabled={busy}>Register Jetson</Button>
            <Button variant="secondary" size="sm" type="button" onClick={() => setShowCreate(false)}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search Jetson devices" placeholder="Device ID, Bus ID, or validator MAC..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <Select label="Active Flag" value={activeFilter} onChange={(e) => setActiveFilter(e.target.value)}>
            <option value="">All</option>
            <option value="true">Active only</option>
            <option value="false">Inactive only</option>
          </Select>
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{total} device(s)</span>
      </div>

      {loadError && <ErrorState title="Failed to load Jetson devices" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading Jetson devices..." />
      ) : (
        <DataTable
          columns={[
            { key: 'jetson_device_id', header: 'Jetson Device ID', mono: true },
            { key: 'bus_id', header: 'Bus ID', mono: true, render: (j) => j.bus_id || 'Unassigned' },
            { key: 'route_id', header: 'Route (from Bus)', mono: true, render: (j) => j.route_id || '-' },
            { key: 'validator_mac_address', header: 'Paired Validator', mono: true, render: (j) => j.validator_mac_address || '-' },
            { key: 'connectivity_status', header: 'Connectivity', render: (j) => <Badge tone={j.connectivity_status === 'online' ? 'success' : j.connectivity_status === 'offline' || j.connectivity_status === 'degraded' ? 'warning' : 'neutral'}>{j.connectivity_status}</Badge> },
            { key: 'is_active', header: 'Pairing', render: (j) => <Badge tone={j.is_active ? 'success' : 'neutral'}>{j.is_active ? 'Active' : 'Inactive'}</Badge> },
            { key: 'last_heartbeat_at', header: 'Last Heartbeat', render: (j) => (j.last_heartbeat_at ? formatTimestamp(j.last_heartbeat_at) : 'Pending agent') },
            ...(!readOnly
              ? [{
                key: 'actions',
                header: 'Actions',
                render: (j) => (
                  <div className="cc-row-actions">
                    <Button variant="secondary" size="sm" onClick={() => { setEditing(j); setEditForm({ bus_pk: j.bus_pk ? String(j.bus_pk) : '', validator_device_id: j.validator_device_id ? String(j.validator_device_id) : '', connectivity_status: j.connectivity_status }) }}>
                      Edit
                    </Button>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggleActive(j)}>
                      {j.is_active ? 'Deactivate' : 'Activate'}
                    </Button>
                  </div>
                ),
              }]
              : []),
          ]}
          rows={jetsons}
          emptyTitle="No Jetson devices registered"
          emptyDescription="Register SeedJetson devices using their unique Jetson Device ID."
        />
      )}

      <Dialog open={Boolean(editing)} title={editing ? `Edit Jetson ${editing.jetson_device_id}` : 'Edit Jetson'} onClose={() => setEditing(null)} cancelLabel="Close">
        {editing && (
          <form className="cc-form" onSubmit={handleUpdate}>
            <Select label="Bus Association" value={editForm.bus_pk} onChange={(e) => setEditForm((p) => ({ ...p, bus_pk: e.target.value, validator_device_id: '' }))}>
              <option value="">Unassigned (Staging)</option>
              {buses.map((b) => (
                <option key={b.id} value={b.id}>{b.bus_id}</option>
              ))}
            </Select>
            <Select label="Paired Validator (same bus)" value={editForm.validator_device_id} onChange={(e) => setEditForm((p) => ({ ...p, validator_device_id: e.target.value }))} disabled={!editForm.bus_pk}>
              <option value="">None / Unpaired</option>
              {validatorsForBus(editForm.bus_pk).map((v) => (
                <option key={v.id} value={v.id}>{v.mac_address}</option>
              ))}
            </Select>
            <Select label="Connectivity Status" value={editForm.connectivity_status} onChange={(e) => setEditForm((p) => ({ ...p, connectivity_status: e.target.value }))}>
              <option value="unknown">Unknown</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="degraded">Degraded</option>
            </Select>
            <div className="cc-form-actions">
              <Button variant="primary" size="sm" type="submit" disabled={busy}>Save Changes</Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  )
}
