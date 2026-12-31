import { CheckCircle2, KeyRound, Loader2, Radar, ShieldCheck } from 'lucide-react'
import { Badge, Button } from '../ui'
import { AUTH_STATUS_META, formatProfileLabel, formatShortTime } from './cameraValidation'

export function OnvifDiscoveryTab({
  jetsons = [],
  buses = [],
  registeredCameras = [],
  selectedJetsonId,
  setSelectedJetsonId,
  selectedJetson,
  onvifTimeout,
  setOnvifTimeout,
  isAgentOnline,
  onvifMeta,
  onvifBusy,
  onScanOnvif,
  onvifDevices = [],
  onvifProfileSelection,
  setOnvifProfileSelection,
  onvifAuthInputs,
  setOnvifAuthInputs,
  onvifNames,
  setOnvifNames,
  onvifBusSelection,
  setOnvifBusSelection,
  inspectBusyKey,
  onInspectDiscovered,
  onRegisterOnvifDevice,
  onApplyOnvifDevice,
  manualOnvif,
  setManualOnvif,
  onManualInspect,
  manualInspection,
  manualRegName,
  setManualRegName,
  manualSelectedProfile,
  setManualSelectedProfile,
  manualBusPk,
  setManualBusPk,
  manualRegPassword,
  setManualRegPassword,
  onRegisterManualOnvif,
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Controls bar: Jetson selector + Timeout + Scan */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          padding: 12,
          borderRadius: 8,
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="cc-label" style={{ minWidth: 220, margin: 0 }}>
            Target Jetson Device (optional)
            <select
              className="cc-input cc-select"
              value={selectedJetsonId}
              onChange={(e) => setSelectedJetsonId(e.target.value)}
              aria-label="Target Jetson Device"
            >
              <option value="">Connected onsite agent (default)</option>
              {jetsons.map((j) => (
                <option key={j.id} value={String(j.id)}>
                  {j.jetson_device_id}{j.bus_id ? ` · Bus ${j.bus_id}` : ''} ({j.connectivity_status || 'unknown'})
                </option>
              ))}
            </select>
          </label>
          <label className="cc-label" style={{ width: 120, margin: 0 }}>
            Scan Timeout
            <select
              className="cc-input cc-select"
              value={onvifTimeout}
              onChange={(e) => setOnvifTimeout(e.target.value)}
              aria-label="ONVIF Scan Timeout"
            >
              <option value="2">2 seconds</option>
              <option value="3">3 seconds</option>
              <option value="5">5 seconds</option>
            </select>
          </label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingBottom: 4 }}>
            <Badge tone={isAgentOnline ? 'success' : 'neutral'}>
              {isAgentOnline ? 'Agent Online' : 'Agent Offline'}
            </Badge>
            {selectedJetson && (
              <Badge tone={selectedJetson.connectivity_status === 'online' ? 'success' : 'warning'}>
                Jetson: {selectedJetson.connectivity_status || 'unknown'}
              </Badge>
            )}
            <Badge tone="neutral">Last scan: {formatShortTime(onvifMeta.last_discovery_at)}</Badge>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="primary" size="sm" disabled={onvifBusy} onClick={onScanOnvif}>
            {onvifBusy ? <Loader2 size={13} aria-hidden="true" /> : <Radar size={13} aria-hidden="true" />}
            <span>{onvifMeta.last_discovery_at ? 'Retry ONVIF Scan' : 'Scan ONVIF Network'}</span>
          </Button>
        </div>
      </div>

      <div style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
        <ShieldCheck size={14} style={{ color: 'var(--status-success)', flexShrink: 0 }} aria-hidden="true" />
        <span>
          ONVIF discovery runs strictly on the onsite Jetson / camera agent over the local PoE LAN (private RFC1918 IPs only).
          {onvifMeta.backend_disabled ? ' EC2 direct LAN scanning is disabled.' : ''}
          {' '}Passwords are encrypted at rest and never saved in browser storage.
        </span>
      </div>

      {/* Discovered ONVIF cameras */}
      {onvifDevices.length > 0 ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12 }}>
          {onvifDevices.map((dev) => {
            const devId = dev.device_identifier
            const normDevId = String(devId || '').trim().toLowerCase()
            const liveCam = registeredCameras.find(
              (c) => String(c.device_identifier || '').trim().toLowerCase() === normDevId,
            )
            const registeredId = liveCam?.id || dev.registered_camera_id || null
            const authMeta = AUTH_STATUS_META[dev.auth_status || 'unknown'] || AUTH_STATUS_META.unknown
            const profiles = Array.isArray(dev.media_profiles) ? dev.media_profiles : []
            const chosenProf = onvifProfileSelection[devId] || dev.selected_profile_token || ''
            const authCreds = onvifAuthInputs[devId] || { username: '', password: '' }
            const isCardBusy = inspectBusyKey === devId

            return (
              <div
                key={devId}
                data-testid={`onvif-device-card-${devId}`}
                style={{
                  padding: 14,
                  borderRadius: 8,
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: 14 }}>{dev.friendly_name}</strong>
                    <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {dev.ip_address}:{dev.onvif_port}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <Badge tone={dev.onvif_compatible === false ? 'error' : 'success'}>
                      {dev.onvif_compatible === false ? 'Incompatible' : 'ONVIF'}
                    </Badge>
                    <Badge tone={authMeta.tone}>{authMeta.label}</Badge>
                  </div>
                </div>

                <div style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                  <span>Manufacturer: <strong>{dev.manufacturer || dev.device_info?.manufacturer || '-'}</strong></span>
                  <span>Model: <strong>{dev.model || dev.device_info?.model || '-'}</strong></span>
                  <span>Firmware: <strong className="mono">{dev.firmware_version || dev.device_info?.firmware_version || '-'}</strong></span>
                  <span>RTSP: <strong>{dev.rtsp_available ? 'Available' : 'Unchecked'}</strong></span>
                </div>

                {dev.redacted_rtsp_url && (
                  <small className="mono" style={{ color: 'var(--text-muted)', wordBreak: 'break-all', fontSize: 11 }}>
                    Stream (redacted): {dev.redacted_rtsp_url}
                  </small>
                )}

                {dev.last_error && (
                  <div style={{ fontSize: 12, color: 'var(--status-error)' }}>{dev.last_error}</div>
                )}

                {profiles.length > 0 && (
                  <label className="cc-label" style={{ margin: 0 }}>
                    Media Profile
                    <select
                      className="cc-input cc-select"
                      value={chosenProf}
                      onChange={(e) => setOnvifProfileSelection((p) => ({ ...p, [devId]: e.target.value }))}
                    >
                      {profiles.map((prof) => (
                        <option key={prof.token} value={prof.token}>
                          {formatProfileLabel(prof)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    className="cc-input"
                    style={{ flex: 1, minWidth: 100 }}
                    autoComplete="off"
                    placeholder="Camera username"
                    aria-label={`Username for ${dev.ip_address}`}
                    value={authCreds.username}
                    onChange={(e) => setOnvifAuthInputs((p) => ({ ...p, [devId]: { ...authCreds, username: e.target.value } }))}
                  />
                  <input
                    className="cc-input"
                    type="password"
                    style={{ flex: 1, minWidth: 100 }}
                    autoComplete="new-password"
                    placeholder="Password"
                    aria-label={`Password for ${dev.ip_address}`}
                    value={authCreds.password}
                    onChange={(e) => setOnvifAuthInputs((p) => ({ ...p, [devId]: { ...authCreds, password: e.target.value } }))}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isCardBusy || !isAgentOnline}
                    onClick={() => onInspectDiscovered(dev)}
                  >
                    {isCardBusy ? <Loader2 size={13} aria-hidden="true" /> : <KeyRound size={13} aria-hidden="true" />}
                    <span>Inspect</span>
                  </Button>
                </div>

                {registeredId ? (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--status-success)', fontSize: 12 }}>
                      <CheckCircle2 size={14} aria-hidden="true" />
                      <span>Registered (Camera ID {registeredId})</span>
                    </span>
                    <Button variant="secondary" size="sm" onClick={() => onApplyOnvifDevice(dev)}>
                      Edit in RTSP
                    </Button>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <input
                        className="cc-input"
                        style={{ flex: 1, minWidth: 140 }}
                        placeholder="Camera display name"
                        value={onvifNames[devId] || ''}
                        onChange={(e) => setOnvifNames((p) => ({ ...p, [devId]: e.target.value }))}
                      />
                      <select
                        className="cc-input cc-select"
                        style={{ width: 140 }}
                        aria-label={`Bus for ${dev.ip_address}`}
                        value={onvifBusSelection[devId] || ''}
                        onChange={(e) => setOnvifBusSelection((p) => ({ ...p, [devId]: e.target.value }))}
                      >
                        <option value="">Unassigned bus</option>
                        {buses.map((b) => (
                          <option key={b.id} value={String(b.id)}>Bus {b.bus_id}</option>
                        ))}
                      </select>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                      <Button variant="secondary" size="sm" onClick={() => onApplyOnvifDevice(dev)}>
                        Manual RTSP
                      </Button>
                      <Button variant="primary" size="sm" disabled={isCardBusy} onClick={() => onRegisterOnvifDevice(dev)}>
                        {isCardBusy ? 'Registering...' : 'Register ONVIF Camera'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
          {onvifMeta.last_error && !isAgentOnline
            ? onvifMeta.last_error
            : 'No ONVIF PoE cameras discovered yet. Connect the onsite camera/Jetson agent and click Scan ONVIF Network, or validate a specific LAN camera IP below.'}
        </p>
      )}

      {/* Manual PoE / ONVIF IP Camera Validation */}
      <form
        onSubmit={onManualInspect}
        style={{
          padding: 14,
          borderRadius: 8,
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <strong style={{ fontSize: 13 }}>Manual PoE / ONVIF IP Validation</strong>
        <div className="cc-inline-fields">
          <label className="cc-label">
            Private LAN IP
            <input
              className="cc-input"
              required
              value={manualOnvif.ip_address}
              onChange={(e) => setManualOnvif((p) => ({ ...p, ip_address: e.target.value }))}
              placeholder="192.168.1.100"
            />
          </label>
          <label className="cc-label">
            ONVIF Port
            <input
              className="cc-input"
              type="number"
              min={1}
              max={65535}
              value={manualOnvif.onvif_port}
              onChange={(e) => setManualOnvif((p) => ({ ...p, onvif_port: e.target.value }))}
            />
          </label>
          <label className="cc-label">
            Username (optional)
            <input
              className="cc-input"
              autoComplete="off"
              value={manualOnvif.username}
              onChange={(e) => setManualOnvif((p) => ({ ...p, username: e.target.value }))}
              placeholder="admin"
            />
          </label>
          <label className="cc-label">
            Password (transient)
            <input
              className="cc-input"
              type="password"
              autoComplete="new-password"
              value={manualOnvif.password}
              onChange={(e) => setManualOnvif((p) => ({ ...p, password: e.target.value }))}
              placeholder="Cleared after submit"
            />
          </label>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button variant="secondary" size="sm" type="submit" disabled={inspectBusyKey === 'manual' || !manualOnvif.ip_address.trim()}>
            {inspectBusyKey === 'manual' ? <Loader2 size={13} aria-hidden="true" /> : <KeyRound size={13} aria-hidden="true" />}
            <span>Inspect ONVIF Camera</span>
          </Button>
          {!isAgentOnline && (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Requires an active onsite camera/Jetson agent WebSocket connection.
            </span>
          )}
        </div>

        {manualInspection && (
          <div
            style={{
              padding: 12,
              borderRadius: 8,
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Badge tone={manualInspection.ok ? 'success' : 'error'}>
                {manualInspection.ok ? 'ONVIF Verified' : 'Inspection Failed'}
              </Badge>
              <Badge tone={(AUTH_STATUS_META[manualInspection.auth_status] || AUTH_STATUS_META.unknown).tone}>
                {(AUTH_STATUS_META[manualInspection.auth_status] || AUTH_STATUS_META.unknown).label}
              </Badge>
              <span style={{ fontSize: 12 }}>
                {manualInspection.device_info?.manufacturer || '-'} {manualInspection.device_info?.model || ''}
              </span>
              {manualInspection.redacted_rtsp_url && (
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  {manualInspection.redacted_rtsp_url}
                </span>
              )}
            </div>
            {manualInspection.error && (
              <div style={{ fontSize: 12, color: 'var(--status-error)' }}>{manualInspection.error}</div>
            )}
            {manualInspection.ok && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  className="cc-input"
                  style={{ flex: 1, minWidth: 160 }}
                  placeholder="Camera name"
                  value={manualRegName}
                  onChange={(e) => setManualRegName(e.target.value)}
                />
                {Array.isArray(manualInspection.media_profiles) && manualInspection.media_profiles.length > 0 && (
                  <select
                    className="cc-input cc-select"
                    value={manualSelectedProfile}
                    onChange={(e) => setManualSelectedProfile(e.target.value)}
                  >
                    {manualInspection.media_profiles.map((prof) => (
                      <option key={prof.token} value={prof.token}>{formatProfileLabel(prof)}</option>
                    ))}
                  </select>
                )}
                <select
                  className="cc-input cc-select"
                  value={manualBusPk}
                  onChange={(e) => setManualBusPk(e.target.value)}
                >
                  <option value="">Unassigned bus</option>
                  {buses.map((b) => (
                    <option key={b.id} value={String(b.id)}>Bus {b.bus_id}</option>
                  ))}
                </select>
                {manualOnvif.username.trim() && (
                  <input
                    className="cc-input"
                    type="password"
                    autoComplete="new-password"
                    style={{ minWidth: 150 }}
                    placeholder="Re-enter password to store"
                    aria-label="Password to encrypt at rest"
                    value={manualRegPassword}
                    onChange={(e) => setManualRegPassword(e.target.value)}
                  />
                )}
                <Button
                  variant="primary"
                  size="sm"
                  type="button"
                  disabled={inspectBusyKey === 'manual-reg'}
                  onClick={onRegisterManualOnvif}
                >
                  {inspectBusyKey === 'manual-reg' ? 'Registering...' : 'Register Validated Camera'}
                </Button>
              </div>
            )}
          </div>
        )}
      </form>
    </div>
  )
}
