import { useCallback, useEffect, useState } from 'react'
import { Bus, Cpu, History } from 'lucide-react'
import { Badge, Button, DataTable, Dialog, Input, Select } from '../../components/ui'
import { DynamicAddCameraPanel } from '../../components/camera/DynamicAddCameraPanel'
import { RegisteredCameraCardGrid } from '../../components/camera/RegisteredCameraCardGrid'
import {
  assignAdminCameraToBus,
  assignCameraToBus,
  getAdminCameraBusHistory,
  getAdminCameraCompatibility,
  getAdminCloudflareStatus,
  getAdminFleetBuses,
  getCameraBusHistory,
  getCameraCompatibility,
  getFleetBuses,
} from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'

export function CameraManagementSection({
  cameras = [],
  working = false,
  editingCameraId = null,
  editCameraForm,
  setEditCameraForm,
  setEditingCameraId,
  beginEditCamera,
  handleUpdateCamera,
  onToggleStream,
  onConfirmDeactivate,
  onNavigateSection,
  onCameraCreated,
  onCameraDeleted,
  onCameraUpdated,
  onRefresh,
  canDeleteCamera = false,
  canRevokeCamera = false,
  showFleetControls = false,
  fleetApiMode = 'super_admin',
  setSuccess,
  setError,
}) {
  const isAdminFleet = fleetApiMode === 'admin'
  const { formatTimestamp } = usePreferences()
  const [buses, setBuses] = useState([])
  const [cfStatus, setCfStatus] = useState(null)
  const [selectedCamId, setSelectedCamId] = useState('')
  const [selectedBusPk, setSelectedBusPk] = useState('')
  const [moveReason, setMoveReason] = useState('')
  const [assignBusy, setAssignBusy] = useState(false)
  const [compatDialog, setCompatDialog] = useState(null)
  const [historyDialog, setHistoryDialog] = useState(null)

  const loadBuses = useCallback(async () => {
    if (!showFleetControls) return
    try {
      const res = isAdminFleet
        ? await getAdminFleetBuses({ limit: 200 })
        : await getFleetBuses({ limit: 200 })
      setBuses(res.buses || [])
      if (isAdminFleet) {
        const cf = await getAdminCloudflareStatus().catch(() => null)
        setCfStatus(cf)
      }
    } catch {
      // Non-blocking fleet selector fallback
    }
  }, [showFleetControls, isAdminFleet])

  useEffect(() => {
    void loadBuses()
  }, [loadBuses])

  const onlineCount = cameras.filter(
    (c) => c.is_active !== false && c.is_online === true && Boolean(c.last_heartbeat_at)
  ).length
  const pendingCount = cameras.filter((c) =>
    ['DRAFT', 'CONNECTING', 'ONLINE_PENDING_VERIFICATION'].includes(
      String(c.lifecycle_status || '').toUpperCase()
    )
  ).length

  async function handleAssignBus(e) {
    e.preventDefault()
    if (!selectedCamId) return
    setAssignBusy(true)
    try {
      if (isAdminFleet) {
        await assignAdminCameraToBus(Number(selectedCamId), selectedBusPk ? Number(selectedBusPk) : null, moveReason.trim())
      } else {
        await assignCameraToBus(Number(selectedCamId), selectedBusPk ? Number(selectedBusPk) : null, moveReason.trim())
      }
      setSuccess?.('Camera bus assignment updated.')
      setMoveReason('')
      onRefresh?.()
      await loadBuses()
    } catch (err) {
      setError?.(err?.message || 'Unable to assign camera to bus.')
    } finally {
      setAssignBusy(false)
    }
  }

  async function openCompatibility() {
    if (!selectedCamId) return
    try {
      const res = isAdminFleet
        ? await getAdminCameraCompatibility(Number(selectedCamId))
        : await getCameraCompatibility(Number(selectedCamId))
      setCompatDialog(res)
    } catch (err) {
      setError?.(err?.message || 'Unable to load camera compatibility.')
    }
  }

  async function openBusHistory() {
    if (!selectedCamId) return
    try {
      const res = isAdminFleet
        ? await getAdminCameraBusHistory(Number(selectedCamId))
        : await getCameraBusHistory(Number(selectedCamId))
      const cam = cameras.find((c) => String(c.id) === String(selectedCamId))
      setHistoryDialog({ cameraName: cam?.camera_name || `Camera #${selectedCamId}`, rows: res.history || [] })
    } catch (err) {
      setError?.(err?.message || 'Unable to load camera assignment history.')
    }
  }

  return (
    <>
      <DynamicAddCameraPanel
        registeredCameras={cameras}
        onCameraCreated={(cam) => {
          if (cam) onCameraCreated?.(cam)
          onRefresh?.()
        }}
      />

      {isAdminFleet && cfStatus && (
        <div className={`ui-banner ${cfStatus.managed_tunnel_ready ? 'ui-banner-info' : 'ui-banner-warning'}`} role="status">
          <span>
            <strong>Cloudflare Tunnel Connectivity:</strong>{' '}
            {cfStatus.managed_tunnel_ready
              ? 'Managed Cloudflare Tunnel configuration is present (tokens remain backend-only).'
              : `Not yet active — awaiting lead confirmation / configuration (${cfStatus.blockers?.length || 0} blocker(s)). Local and authenticated WSS relay previews remain separate from remote tunnel access.`}
          </span>
        </div>
      )}

      {showFleetControls && cameras.length > 0 && (
        <div className="cc-card">
          <div className="cc-card-heading">
            <div>
              <h2>Bus Association &amp; Parameter Compatibility</h2>
              <p>Assign or relocate cameras between buses, view movement history, and inspect SUPPORTED / UNSUPPORTED / UNKNOWN hardware compatibility.</p>
            </div>
          </div>
          <form className="cc-inline-fields" onSubmit={handleAssignBus}>
            <Select
              label="Camera"
              value={selectedCamId}
              onChange={(e) => {
                const nextId = e.target.value
                setSelectedCamId(nextId)
                const cam = cameras.find((c) => String(c.id) === String(nextId))
                setSelectedBusPk(cam?.bus_pk ? String(cam.bus_pk) : '')
              }}
            >
              <option value="">Choose a camera</option>
              {cameras.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.camera_name} (ID {c.id})
                </option>
              ))}
            </Select>
            <Select label="Assign to Bus" value={selectedBusPk} onChange={(e) => setSelectedBusPk(e.target.value)} disabled={!selectedCamId}>
              <option value="">Unassigned (Lab / Depot)</option>
              {buses.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.bus_id}{b.current_route_id ? ` — ${b.current_route_id}` : ''}
                </option>
              ))}
            </Select>
            <Input label="Move Reason (optional)" maxLength={255} value={moveReason} onChange={(e) => setMoveReason(e.target.value)} disabled={!selectedCamId} />
            <div className="cc-row-actions" style={{ gridColumn: '1 / -1' }}>
              <Button variant="primary" size="sm" type="submit" disabled={!selectedCamId || assignBusy}>
                <Bus size={13} aria-hidden="true" />
                <span>{assignBusy ? 'Saving...' : 'Save Bus Assignment'}</span>
              </Button>
              <Button variant="secondary" size="sm" type="button" disabled={!selectedCamId} onClick={() => void openCompatibility()}>
                <Cpu size={13} aria-hidden="true" />
                <span>View Compatibility</span>
              </Button>
              <Button variant="secondary" size="sm" type="button" disabled={!selectedCamId} onClick={() => void openBusHistory()}>
                <History size={13} aria-hidden="true" />
                <span>Bus History</span>
              </Button>
            </div>
          </form>
        </div>
      )}

      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>Registered Cameras</h2>
            <p>{cameras.length} total · {onlineCount} Online · {pendingCount} Pending Verification</p>
          </div>
          <button type="button" className="refresh-button" onClick={() => onRefresh?.()}>
            Refresh
          </button>
        </div>
        <RegisteredCameraCardGrid
          cameras={cameras}
          working={working}
          editingCameraId={editingCameraId}
          editCameraForm={editCameraForm}
          setEditCameraForm={setEditCameraForm}
          setEditingCameraId={setEditingCameraId}
          beginEditCamera={beginEditCamera}
          handleUpdateCamera={handleUpdateCamera}
          onToggleStream={onToggleStream}
          onConfirmDeactivate={onConfirmDeactivate}
          onNavigateSection={onNavigateSection}
          onCameraDeleted={onCameraDeleted}
          onCameraUpdated={onCameraUpdated}
          onRefresh={onRefresh}
          canDeleteCamera={canDeleteCamera}
          canRevokeCamera={canRevokeCamera}
          setSuccess={setSuccess}
          setError={setError}
        />
      </div>

      <Dialog open={Boolean(compatDialog)} title={compatDialog ? `Parameter Compatibility — ${compatDialog.camera_name}` : 'Compatibility'} onClose={() => setCompatDialog(null)} cancelLabel="Close">
        {compatDialog && (
          <div className="ui-section-stack">
            <p className="cc-helper-text" style={{ margin: 0 }}>
              {compatDialog.capabilities_reported
                ? 'Parameters unreported by hardware capabilities stay marked UNKNOWN (never falsely marked UNSUPPORTED).'
                : 'No hardware capability report received yet — all parameters remain UNKNOWN.'}
            </p>
            <DataTable
              columns={[
                { key: 'name', header: 'Parameter' },
                { key: 'key', header: 'Key', mono: true },
                {
                  key: 'compatibility',
                  header: 'Status',
                  render: (p) => (
                    <Badge tone={p.compatibility === 'SUPPORTED' ? 'success' : p.compatibility === 'UNSUPPORTED' ? 'error' : 'neutral'}>
                      {p.compatibility}
                    </Badge>
                  ),
                },
                {
                  key: 'hardware_range',
                  header: 'HW Range',
                  render: (p) => (p.hardware_range ? `${p.hardware_range.min ?? '?'}..${p.hardware_range.max ?? '?'}` : '-'),
                },
              ]}
              rows={compatDialog.parameters || []}
              emptyTitle="No parameter definitions configured"
            />
          </div>
        )}
      </Dialog>

      <Dialog open={Boolean(historyDialog)} title={historyDialog ? `Bus Movement History — ${historyDialog.cameraName}` : 'Bus History'} onClose={() => setHistoryDialog(null)} cancelLabel="Close">
        {historyDialog && (
          <DataTable
            columns={[
              { key: 'bus_id', header: 'Bus ID', mono: true, render: (r) => r.bus_id || 'Unassigned' },
              { key: 'assigned_by_username', header: 'Actor', render: (r) => r.assigned_by_username || '-' },
              { key: 'reason', header: 'Reason', render: (r) => r.reason || '-' },
              { key: 'effective_from', header: 'From', render: (r) => formatTimestamp(r.effective_from) },
              { key: 'effective_to', header: 'To', render: (r) => (r.effective_to ? formatTimestamp(r.effective_to) : 'Current') },
            ]}
            rows={historyDialog.rows}
            emptyTitle="No bus movement history recorded"
          />
        )}
      </Dialog>
    </>
  )
}
