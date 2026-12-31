import { useCallback, useEffect, useRef, useState } from 'react'
import { wsService } from '../../services/wsService'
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
  createFleetValidator,
  getAdminFleetBuses,
  getAdminFleetValidators,
  getFleetBuses,
  getFleetValidators,
  setFleetValidatorActive,
  updateFleetValidator,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function ValidatorManagementSection({ readOnly = false, setMessage, setError }) {
  const { formatTimestamp } = usePreferences()
  const [validators, setValidators] = useState([])
  const [buses, setBuses] = useState([])
  const [total, setTotal] = useState(0)
  const [search, setSearch] = useState('')
  const [activeFilter, setActiveFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState({ mac_address: '', bus_pk: '', serial_number: '', status: 'active' })
  const [editing, setEditing] = useState(null)
  const [editForm, setEditForm] = useState({ bus_pk: '', serial_number: '', status: 'active' })

  const loadSeqRef = useRef(0)

  const load = useCallback(async ({ silent = false } = {}) => {
    const seq = ++loadSeqRef.current
    if (!silent) setLoading(true)
    try {
      const [valRes, busRes] = await Promise.all(
        readOnly
          ? [getAdminFleetValidators({ search, active_only: activeFilter }), getAdminFleetBuses({ limit: 200 })]
          : [getFleetValidators({ search, active_only: activeFilter }), getFleetBuses({ limit: 200 })],
      )
      if (seq !== loadSeqRef.current) return
      setValidators(valRes.validators || [])
      setTotal(valRes.total ?? 0)
      setBuses(busRes.buses || [])
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      if (!silent) setLoadError(err?.message || 'Unable to load validators.')
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false)
    }
  }, [readOnly, search, activeFilter])

  useEffect(() => {
    void load({ silent: false })
    let timer = null
    const schedule = () => {
      if (timer) return
      timer = window.setTimeout(() => { timer = null; void load({ silent: true }) }, 250)
    }
    const unsub = wsService.subscribe((env) => {
      const ev = env?.event || ''
      if (ev === 'ws.reconnected' || ev === 'validator.updated' || ev === 'bus.updated' || ev === 'device.updated') schedule()
    })
    return () => { if (timer) window.clearTimeout(timer); unsub() }
  }, [load])

  async function handleCreate(e) {
    e.preventDefault()
    setBusy(true)
    setError?.('')
    try {
      const res = await createFleetValidator({
        mac_address: form.mac_address.trim(),
        bus_pk: form.bus_pk ? Number(form.bus_pk) : null,
        serial_number: form.serial_number.trim() || null,
        status: form.status,
        is_active: true,
      })
      setMessage?.(res.message || 'Validator registered.')
      setForm({ mac_address: '', bus_pk: '', serial_number: '', status: 'active' })
      setShowCreate(false)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to register validator.')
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
      const res = await updateFleetValidator(editing.id, {
        bus_pk: editForm.bus_pk ? Number(editForm.bus_pk) : null,
        clear_bus: !editForm.bus_pk,
        serial_number: editForm.serial_number.trim() || null,
        status: editForm.status,
      })
      setMessage?.(res.message || 'Validator updated.')
      setEditing(null)
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update validator.')
    } finally {
      setBusy(false)
    }
  }

  async function toggleActive(v) {
    setBusy(true)
    setError?.('')
    try {
      const res = await setFleetValidatorActive(v.id, !v.is_active)
      setMessage?.(res.message || 'Validator status updated.')
      await load()
    } catch (err) {
      setError?.(err?.message || 'Unable to update validator status.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ui-section-stack">
      <PageHeader
        title={readOnly ? 'Validator Devices' : 'Validator Management'}
        subtitle={
          readOnly
            ? 'Read-only view of bus validator MAC addresses and pairings. Registration, reassignment, and decommissioning require Super Admin permission.'
            : 'Register bus validator MAC addresses and manage single-active-validator bus associations.'
        }
        actions={
          <div className="cc-row-actions">
            {!readOnly && (
              <Button variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
                <Plus size={13} aria-hidden="true" />
                <span>{showCreate ? 'Close Form' : 'Register Validator'}</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      {!readOnly && showCreate && (
        <form className="cc-card cc-form" onSubmit={handleCreate}>
          <h3>Register Validator Device</h3>
          <p>MAC addresses are automatically normalized to lowercase colon format (<code>aa:bb:cc:dd:ee:ff</code>). Each bus allows at most one active validator.</p>
          <div className="cc-inline-fields">
            <Input label="MAC Address *" required value={form.mac_address} onChange={(e) => setForm((p) => ({ ...p, mac_address: e.target.value }))} placeholder="AA:BB:CC:DD:EE:FF" />
            <Input label="Serial Number" maxLength={100} value={form.serial_number} onChange={(e) => setForm((p) => ({ ...p, serial_number: e.target.value }))} />
            <Select label="Assign to Bus" value={form.bus_pk} onChange={(e) => setForm((p) => ({ ...p, bus_pk: e.target.value }))}>
              <option value="">Unassigned (Spare)</option>
              {buses.map((b) => (
                <option key={b.id} value={b.id}>{b.bus_id}</option>
              ))}
            </Select>
            <Select label="Device Status" value={form.status} onChange={(e) => setForm((p) => ({ ...p, status: e.target.value }))}>
              <option value="active">Active</option>
              <option value="offline">Offline</option>
              <option value="maintenance">Maintenance</option>
            </Select>
          </div>
          <div className="cc-form-actions">
            <Button variant="primary" size="sm" type="submit" disabled={busy}>Register Validator</Button>
            <Button variant="secondary" size="sm" type="button" onClick={() => setShowCreate(false)}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input label="Search validators" placeholder="MAC address, serial, or Bus ID..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <Select label="Active Flag" value={activeFilter} onChange={(e) => setActiveFilter(e.target.value)}>
            <option value="">All</option>
            <option value="true">Active only</option>
            <option value="false">Inactive only</option>
          </Select>
        </div>
        <span className="cc-helper-text" style={{ margin: 0 }}>{total} validator(s)</span>
      </div>

      {loadError && <ErrorState title="Failed to load validators" description={loadError} />}
      {loading ? (
        <LoadingState message="Loading validators..." />
      ) : (
        <DataTable
          columns={[
            { key: 'mac_address', header: 'MAC Address', mono: true },
            { key: 'bus_id', header: 'Bus ID', mono: true, render: (v) => v.bus_id || 'Unassigned' },
            { key: 'serial_number', header: 'Serial', render: (v) => v.serial_number || '-' },
            { key: 'status', header: 'Status', render: (v) => <Badge tone={v.status === 'active' ? 'success' : v.status === 'offline' ? 'warning' : 'neutral'}>{v.status}</Badge> },
            { key: 'is_active', header: 'Pairing', render: (v) => <Badge tone={v.is_active ? 'success' : 'neutral'}>{v.is_active ? 'Active' : 'Inactive'}</Badge> },
            { key: 'last_seen_at', header: 'Last Seen', render: (v) => (v.last_seen_at ? formatTimestamp(v.last_seen_at) : 'Never') },
            ...(!readOnly
              ? [{
                key: 'actions',
                header: 'Actions',
                render: (v) => (
                  <div className="cc-row-actions">
                    <Button variant="secondary" size="sm" onClick={() => { setEditing(v); setEditForm({ bus_pk: v.bus_pk ? String(v.bus_pk) : '', serial_number: v.serial_number || '', status: v.status }) }}>
                      Edit
                    </Button>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggleActive(v)}>
                      {v.is_active ? 'Deactivate' : 'Activate'}
                    </Button>
                  </div>
                ),
              }]
              : []),
          ]}
          rows={validators}
          emptyTitle="No validators registered"
          emptyDescription="Register validator devices using their unique hardware MAC address."
        />
      )}

      <Dialog open={Boolean(editing)} title={editing ? `Edit Validator ${editing.mac_address}` : 'Edit Validator'} onClose={() => setEditing(null)} cancelLabel="Close">
        {editing && (
          <form className="cc-form" onSubmit={handleUpdate}>
            <Select label="Bus Association" value={editForm.bus_pk} onChange={(e) => setEditForm((p) => ({ ...p, bus_pk: e.target.value }))}>
              <option value="">Unassigned (Spare)</option>
              {buses.map((b) => (
                <option key={b.id} value={b.id}>{b.bus_id}</option>
              ))}
            </Select>
            <Input label="Serial Number" maxLength={100} value={editForm.serial_number} onChange={(e) => setEditForm((p) => ({ ...p, serial_number: e.target.value }))} />
            <Select label="Device Status" value={editForm.status} onChange={(e) => setEditForm((p) => ({ ...p, status: e.target.value }))}>
              <option value="active">Active</option>
              <option value="offline">Offline</option>
              <option value="maintenance">Maintenance</option>
              <option value="decommissioned">Decommissioned</option>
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
