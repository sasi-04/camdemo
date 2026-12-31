import { CheckCircle2 } from 'lucide-react'
import { Badge, Button } from '../ui'

export function AgentUsbDiscoveryTab({
  agentDevices = [],
  registeredCameras = [],
  agentNames = {},
  setAgentNames,
  registeringIds = {},
  busy = false,
  isAgentOnline = false,
  onRegisterDiscovered,
}) {
  if (agentDevices.length === 0) {
    return (
      <div style={{ fontSize: 13, color: 'var(--text-secondary)', padding: '12px 0' }}>
        {isAgentOnline
          ? 'No physical integrated or USB cameras detected right now. Plug in a USB webcam and click Refresh Discovery.'
          : 'No live device list available while the camera agent is disconnected. Click Refresh Discovery after starting the agent.'}
      </div>
    )
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12 }}>
      {agentDevices.map((dev) => {
        const normDevId = String(dev.device_identifier || '').trim().toLowerCase()
        const matchedCam = registeredCameras.find(
          (c) => String(c.device_identifier || '').trim().toLowerCase() === normDevId,
        )
        const registeredId = matchedCam ? matchedCam.id : null
        const already = Boolean(registeredId)
        const isIntegrated = dev.source_type === 'integrated'
        return (
          <div
            key={dev.device_identifier}
            style={{
              padding: 14,
              borderRadius: 8,
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 14 }}>{dev.friendly_name}</strong>
              <Badge tone={isIntegrated ? 'neutral' : 'success'}>
                {isIntegrated ? 'Integrated' : 'USB'}
              </Badge>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {dev.vid && dev.pid ? <span className="mono">USB {dev.vid}:{dev.pid} · </span> : null}
              <span>{dev.capabilities?.discrete_modes?.length ? `${dev.capabilities.discrete_modes.length} modes` : 'Ready'}</span>
            </div>
            <small className="mono" style={{ color: 'var(--text-muted)', wordBreak: 'break-all', fontSize: 11 }}>
              {dev.device_identifier}
            </small>
            {already ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--status-success)', fontSize: 12, marginTop: 4 }}>
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>Registered (Camera ID {registeredId})</span>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <input
                  className="cc-input"
                  style={{ flex: 1, minWidth: 0 }}
                  value={agentNames[dev.device_identifier] || ''}
                  onChange={(e) => setAgentNames((p) => ({ ...p, [dev.device_identifier]: e.target.value }))}
                  placeholder="Display camera name"
                />
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy || Boolean(registeringIds[dev.device_identifier])}
                  onClick={() => onRegisterDiscovered(dev)}
                >
                  {registeringIds[dev.device_identifier] ? 'Registering...' : 'Register'}
                </Button>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
