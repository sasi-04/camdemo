import { useMemo, useState } from 'react'
import { CheckCircle2, Info, RefreshCw, WifiOff } from 'lucide-react'
import { Badge, Button, DataTable, Dialog, Input, Select } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'

export function LiveCameraStatusSection({ cameras = [], onRefresh }) {
  const { formatTimestamp } = usePreferences()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [selectedCamera, setSelectedCamera] = useState(null)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return cameras.filter((cam) => {
      if (q) {
        const hay = `${cam.id} ${cam.camera_name || ''} ${cam.ip_address || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (statusFilter === 'online') return cam.is_active !== false && cam.is_online !== false
      if (statusFilter === 'offline') return cam.is_active !== false && cam.is_online === false
      if (statusFilter === 'inactive') return cam.is_active === false
      return true
    })
  }, [cameras, search, statusFilter])

  const onlineCount = cameras.filter((c) => c.is_active !== false && c.is_online !== false).length
  const offlineCount = cameras.filter((c) => c.is_active !== false && c.is_online === false).length
  const inactiveCount = cameras.filter((c) => c.is_active === false).length

  return (
    <div className="ui-section-stack">
      <div className="ui-banner ui-banner-info">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Info size={15} aria-hidden="true" />
          <span>
            Offline status reflects backend <code>cameras.is_online</code> and <code>is_active</code> flags alongside tracked <code>last_heartbeat_at</code> and <code>last_message_at</code> timestamps (never fabricated when absent).
          </span>
        </span>
      </div>

      <div className="ui-kpi-grid">
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Total Cameras</div>
          <div className="ui-kpi-value">{cameras.length}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Online</div>
          <div className="ui-kpi-value" style={{ color: 'var(--status-success)' }}>{onlineCount}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Offline</div>
          <div className="ui-kpi-value" style={{ color: offlineCount > 0 ? 'var(--status-error)' : 'var(--text-primary)' }}>{offlineCount}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Inactive</div>
          <div className="ui-kpi-value">{inactiveCount}</div>
        </div>
      </div>

      <div className="ui-toolbar">
        <div className="ui-toolbar-filters">
          <Input
            label="Search cameras"
            placeholder="Filter by ID, name, or IP..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            label="Connection state"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All states</option>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
            <option value="inactive">Inactive</option>
          </Select>
        </div>
        <Button variant="secondary" onClick={onRefresh}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      <DataTable
        columns={[
          { key: 'id', header: 'Camera ID', numeric: true },
          { key: 'camera_name', header: 'Name' },
          {
            key: 'status',
            header: 'Connection Status',
            render: (cam) =>
              cam.is_active === false ? (
                <Badge tone="neutral">Inactive</Badge>
              ) : cam.is_online === false ? (
                <Badge tone="error" icon={WifiOff}>Offline</Badge>
              ) : (
                <Badge tone="success" icon={CheckCircle2}>Online</Badge>
              ),
          },
          {
            key: 'ip_address',
            header: 'IP Address',
            mono: true,
            render: (cam) => cam.ip_address || 'Not set',
          },
          {
            key: 'heartbeat',
            header: 'Last Heartbeat',
            render: (cam) => formatTimestamp(cam.last_heartbeat_at),
          },
          {
            key: 'last_message',
            header: 'Last Message',
            render: (cam) => formatTimestamp(cam.last_message_at),
          },
          {
            key: 'actions',
            header: 'Details',
            render: (cam) => (
              <Button variant="secondary" size="sm" onClick={() => setSelectedCamera(cam)}>
                Inspect
              </Button>
            ),
          },
        ]}
        rows={filtered}
        emptyTitle="No matching cameras"
        emptyDescription="Adjust your search or filter criteria."
      />

      <Dialog
        open={Boolean(selectedCamera)}
        title={selectedCamera ? `Camera Details: ${selectedCamera.camera_name}` : 'Camera Details'}
        onClose={() => setSelectedCamera(null)}
        cancelLabel="Close"
      >
        {selectedCamera && (
          <div className="ui-detail-grid">
            <div className="ui-detail-item"><span>Camera ID</span><strong className="mono">{selectedCamera.id}</strong></div>
            <div className="ui-detail-item"><span>Name</span><strong>{selectedCamera.camera_name}</strong></div>
            <div className="ui-detail-item"><span>Active</span><strong>{selectedCamera.is_active !== false ? 'Yes' : 'No'}</strong></div>
            <div className="ui-detail-item"><span>Online</span><strong>{selectedCamera.is_online !== false ? 'Online' : 'Offline'}</strong></div>
            <div className="ui-detail-item"><span>IP Address</span><strong className="mono">{selectedCamera.ip_address || 'Not configured'}</strong></div>
            <div className="ui-detail-item"><span>Stream URL</span><strong className="mono">{selectedCamera.stream_url || 'Not configured'}</strong></div>
            <div className="ui-detail-item"><span>Last Heartbeat</span><strong>{formatTimestamp(selectedCamera.last_heartbeat_at)}</strong></div>
            <div className="ui-detail-item"><span>Last Message</span><strong>{formatTimestamp(selectedCamera.last_message_at)}</strong></div>
            <div className="ui-detail-item"><span>Latest Error</span><strong>{selectedCamera.last_error || 'None'}</strong></div>
            <div className="ui-detail-item"><span>Offline Policy</span><strong>Explicit backend is_online / is_active flag</strong></div>
          </div>
        )}
      </Dialog>
    </div>
  )
}
