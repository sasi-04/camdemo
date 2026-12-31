import { useCallback, useEffect, useState } from 'react'
import { Bus, Camera, Cloud, Cpu, History, Info, PlusCircle, Radar, Radio, ScanEye } from 'lucide-react'
import { Badge, Button, DataTable, DetailDrawer, Dialog, Input, MetricCard, Select, TabBar } from '../../components/ui'
import { DynamicAddCameraPanel } from '../../components/camera/DynamicAddCameraPanel'
import { RegisteredCameraCardGrid } from '../../components/camera/RegisteredCameraCardGrid'
import { CloudflareTunnelPanel } from './CloudflareTunnelPanel'
import { JetsonManagementSection } from './JetsonManagementSection'
import { FedsCameraSelectionSection } from './FedsCameraSelectionSection'
import {
  assignAdminCameraToBus,
  assignCameraToBus,
  getAdminCameraBusHistory,
  getAdminCameraCompatibility,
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
  unifiedMode = false,
  unifiedSuperAdminMode = false,
  liveStatusContent = null,
  initialTab = 'registered',
  setSuccess,
  setError,
}) {
  const isAdminFleet = fleetApiMode === 'admin'
  const isUnifiedMode = Boolean(unifiedMode || unifiedSuperAdminMode)
  const { formatTimestamp } = usePreferences()
  const [activeTab, setActiveTab] = useState(initialTab) // registered | add | onvif | manual | jetsons | feds | fleet | connectivity
  const [buses, setBuses] = useState([])
  const [selectedCamId, setSelectedCamId] = useState('')
  const [selectedBusPk, setSelectedBusPk] = useState('')
  const [moveReason, setMoveReason] = useState('')
  const [assignBusy, setAssignBusy] = useState(false)
  const [compatDialog, setCompatDialog] = useState(null)
  const [historyDialog, setHistoryDialog] = useState(null)
  const [drawerCamera, setDrawerCamera] = useState(null)

  useEffect(() => {
    setActiveTab(initialTab)
  }, [initialTab])

  const loadBuses = useCallback(async () => {
    if (!showFleetControls) return
    try {
      const res = isAdminFleet
        ? await getAdminFleetBuses({ limit: 200 })
        : await getFleetBuses({ limit: 200 })
      setBuses(res.buses || [])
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
  const offlineCount = Math.max(0, cameras.length - onlineCount)
  const pendingCount = cameras.filter((c) =>
    ['DRAFT', 'CONNECTING', 'ONLINE_PENDING_VERIFICATION'].includes(
      String(c.lifecycle_status || '').toUpperCase()
    )
  ).length
  const busAssignedCount = cameras.filter((c) => Boolean(c.bus_pk)).length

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
    <div className="ui-section-stack">
      {/* Compact Camera Overview KPI Strip */}
      <div className="ui-kpi-grid">
        <MetricCard label="Total Cameras" value={cameras.length} icon={Camera} />
        <MetricCard label="Online" value={onlineCount} tone={onlineCount > 0 ? 'success' : 'default'} />
        <MetricCard label="Offline" value={offlineCount} tone={offlineCount > 0 ? 'warning' : 'default'} />
        <MetricCard label="Pending Verification" value={pendingCount} tone={pendingCount > 0 ? 'warning' : 'default'} />
        <MetricCard label="Bus-Assigned" value={busAssignedCount} icon={Bus} />
      </div>

      {/* Focused Tab Bar — Unified mode eliminates duplicate Jetson/FEDS/Cloudflare tabs */}
      {isUnifiedMode ? (
        <div className="cc-card" style={{ padding: '8px 14px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <TabBar
            ariaLabel="Camera management views"
            activeId={activeTab}
            onChange={setActiveTab}
            items={[
              { id: 'registered', label: 'Registered Cameras', icon: Camera, count: cameras.length },
              { id: 'add', label: 'Add Camera & Discovery', icon: PlusCircle },
              ...(liveStatusContent ? [{ id: 'live', label: 'Live Status & Preview', icon: Radio }] : []),
              ...(showFleetControls ? [{ id: 'fleet', label: 'Bus & Compatibility', icon: Bus }] : []),
            ]}
            endSlot={
              <button type="button" className="refresh-button" style={{ marginBottom: 6 }} onClick={() => onRefresh?.()}>
                Refresh
              </button>
            }
          />
          {onNavigateSection && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
              <span style={{ color: 'var(--text-muted)' }}>Related views:</span>
              <Button variant="ghost" size="sm" onClick={() => onNavigateSection(isAdminFleet ? 'admin-jetsons' : 'jetsons')}>Jetsons</Button>
              <Button variant="ghost" size="sm" onClick={() => onNavigateSection(isAdminFleet ? 'admin-feds-selections' : 'feds-selections')}>FEDS Selection</Button>
              <Button variant="ghost" size="sm" onClick={() => onNavigateSection('connectivity')}>Diagnostics</Button>
            </div>
          )}
        </div>
      ) : (
        <div className="cc-card" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div role="tablist" aria-label="Camera management views" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button role="tab" aria-selected={activeTab === 'registered'} variant={activeTab === 'registered' ? 'primary' : 'secondary'} size="sm" onClick={() => setActiveTab('registered')}>
              <Camera size={13} aria-hidden="true" />
              <span>Registered Cameras ({cameras.length})</span>
            </Button>
            <Button role="tab" aria-selected={activeTab === 'add'} variant={activeTab === 'add' ? 'primary' : 'secondary'} size="sm" onClick={() => setActiveTab('add')}>
              <PlusCircle size={13} aria-hidden="true" />
              <span>Add Camera &amp; Discovery</span>
            </Button>
            <Button role="tab" aria-selected={activeTab === 'onvif'} variant={activeTab === 'onvif' ? 'primary' : 'secondary'} size="sm" onClick={() => setActiveTab('onvif')}>
              <Radar size={13} aria-hidden="true" />
              <span>ONVIF Discovery</span>
            </Button>
            <Button role="tab" aria-selected={activeTab === 'manual'} variant={activeTab === 'manual' ? 'primary' : 'secondary'} size="sm" onClick={() => setActiveTab('manual')}>
              <Info size={13} aria-hidden="true" />
              <span>Manual Config</span>
            </Button>
            {showFleetControls && (
              <>
                <Button role="tab" aria-selected={activeTab === 'jetsons'} variant={activeTab === 'jetsons' ? 'primary' : 'secondary'} size="sm" onClick={() => setActiveTab('jetsons')}>
                  <Cpu size={13} aria-hidden="true" />
                  <span>Jetson Connectivity</span>
                </Button>
                <Button role="tab" aria-selected={activeTab === 'fleet'} variant={activeTab === 'fleet' ? 'primary' : 'secondary'} size="sm" onClick={() => setActiveTab('fleet')}>
                  <Bus size={13} aria-hidden="true" />
                  <span>Bus &amp; Compatibility</span>
                </Button>
                <Button role="tab" aria-selected={activeTab === 'feds'} variant={activeTab === 'feds' ? 'primary' : 'secondary'} size="sm" onClick={() => setActiveTab('feds')}>
                  <ScanEye size={13} aria-hidden="true" />
                  <span>FEDS Selection</span>
                </Button>
              </>
            )}
            <Button role="tab" aria-selected={activeTab === 'connectivity'} variant={activeTab === 'connectivity' ? 'primary' : 'secondary'} size="sm" onClick={() => setActiveTab('connectivity')}>
              <Cloud size={13} aria-hidden="true" />
              <span>Cloudflare &amp; Connectivity</span>
            </Button>
          </div>
          <button type="button" className="refresh-button" onClick={() => onRefresh?.()}>
            Refresh
          </button>
        </div>
      )}

      {activeTab === 'live' && liveStatusContent}

      {(activeTab === 'add' || activeTab === 'onvif' || activeTab === 'manual') && (
        <DynamicAddCameraPanel
          initialTab={activeTab === 'onvif' ? 'onvif' : activeTab === 'manual' ? 'rtsp' : 'agent'}
          registeredCameras={cameras}
          onCameraCreated={(cam) => {
            if (cam) onCameraCreated?.(cam)
            onRefresh?.()
          }}
        />
      )}

      {activeTab === 'jetsons' && showFleetControls && (
        <JetsonManagementSection
          readOnly={isAdminFleet}
          setMessage={setSuccess}
          setError={setError}
        />
      )}

      {activeTab === 'feds' && showFleetControls && (
        <FedsCameraSelectionSection
          mode={isAdminFleet ? 'admin' : 'super_admin'}
          setMessage={setSuccess}
          setError={setError}
        />
      )}

      {activeTab === 'connectivity' && (
        <CloudflareTunnelPanel
          cameras={cameras}
          onRefresh={onRefresh}
          setSuccess={setSuccess}
          setError={setError}
        />
      )}

      {activeTab === 'fleet' && showFleetControls && (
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

      {activeTab === 'registered' && (
        <div className="cc-card">
          <div className="cc-card-heading">
            <div>
              <h2>Registered Cameras</h2>
              <p>{cameras.length} total · {onlineCount} Online · {pendingCount} Pending Verification</p>
            </div>
            {cameras.length > 0 && (
              <Select
                label=""
                aria-label="Inspect camera details"
                value=""
                onChange={(e) => {
                  const found = cameras.find((c) => String(c.id) === e.target.value)
                  if (found) setDrawerCamera(found)
                }}
              >
                <option value="">Quick Details Drawer...</option>
                {cameras.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.camera_name} (ID {c.id})
                  </option>
                ))}
              </Select>
            )}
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
      )}

      <DetailDrawer
        open={Boolean(drawerCamera)}
        title={drawerCamera ? `${drawerCamera.camera_name}` : 'Camera Details'}
        subtitle={drawerCamera ? `Camera ID ${drawerCamera.id} · ${drawerCamera.source_type || 'usb'}` : ''}
        onClose={() => setDrawerCamera(null)}
        footer={
          <Button variant="secondary" size="sm" onClick={() => setDrawerCamera(null)}>
            Close
          </Button>
        }
      >
        {drawerCamera && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Badge tone={drawerCamera.is_online ? 'success' : 'warning'}>{drawerCamera.is_online ? 'Online' : 'Offline'}</Badge>
              <Badge tone="neutral">{drawerCamera.lifecycle_status || 'ACTIVE'}</Badge>
              <Badge tone={drawerCamera.has_credentials ? 'success' : 'neutral'}>
                {drawerCamera.has_credentials ? 'Credentials Encrypted' : 'No Credentials'}
              </Badge>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div><small style={{ color: 'var(--text-muted)' }}>Device Identifier</small><div className="mono">{drawerCamera.device_identifier || '-'}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>Bus PK</small><div className="mono">{drawerCamera.bus_pk ?? 'Unassigned'}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>IP Address</small><div className="mono">{drawerCamera.ip_address || '-'}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>ONVIF / RTSP Port</small><div className="mono">{drawerCamera.onvif_port || '-'} / {drawerCamera.network_port || '-'}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>Cloudflare Hostname</small><div className="mono">{drawerCamera.cf_hostname || 'Not mapped'}</div></div>
              <div><small style={{ color: 'var(--text-muted)' }}>Last Heartbeat</small><div className="mono">{drawerCamera.last_heartbeat_at ? formatTimestamp(drawerCamera.last_heartbeat_at) : 'Never'}</div></div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)', fontSize: 12 }}>
              <Info size={14} aria-hidden="true" />
              <span>Use Bus &amp; Compatibility tab to reassign buses, inspect hardware support, or view movement history.</span>
            </div>
          </div>
        )}
      </DetailDrawer>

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
    </div>
  )
}
