import { Badge, Button } from '../ui'

export function ManualIpRtspTab({
  rtspForm,
  setRtspForm,
  buses = [],
  jetsons = [],
  busy = false,
  rtspTestResult,
  rtspReviewOpen,
  setRtspReviewOpen,
  onPrepareReview,
  onTestRtsp,
  onRegisterIpCamera,
}) {
  return (
    <form className="cc-form" onSubmit={onPrepareReview}>
      <div className="ui-banner ui-banner-info" role="note" style={{ fontSize: 12 }}>
        <span>
          <strong>Guided Setup:</strong> 1. Bus → 2. Jetson → 3. Method → 4. Camera IP &amp; Details → 5. Test Connection → 6. Review &amp; Register → 7. Verify Bus &amp; Stream. Newly registered cameras start in <strong>DRAFT</strong> and are never auto-selected for FEDS processing.
        </span>
      </div>
      <div className="cc-inline-fields">
        <label className="cc-label">
          1. Bus (optional during lab setup)
          <select
            className="cc-input cc-select"
            value={rtspForm.bus_pk}
            onChange={(e) => {
              const nextBus = e.target.value
              const matchedJet = jetsons.find((j) => String(j.bus_pk) === String(nextBus))
              setRtspForm((p) => ({
                ...p,
                bus_pk: nextBus,
                jetson_id: matchedJet ? String(matchedJet.id) : p.jetson_id,
              }))
              setRtspReviewOpen(false)
            }}
          >
            <option value="">Unassigned (Lab / Depot)</option>
            {buses.map((b) => (
              <option key={b.id} value={String(b.id)}>
                Bus {b.bus_id}{b.current_route_id ? ` — Route ${b.current_route_id}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="cc-label">
          2. Assigned Jetson
          <select
            className="cc-input cc-select"
            value={rtspForm.jetson_id}
            onChange={(e) => setRtspForm((p) => ({ ...p, jetson_id: e.target.value }))}
          >
            <option value="">Any connected onsite agent</option>
            {jetsons.map((j) => (
              <option key={j.id} value={String(j.id)}>
                {j.jetson_device_id}{j.bus_id ? ` (Bus ${j.bus_id})` : ' (Unassigned)'}
              </option>
            ))}
          </select>
        </label>
        <label className="cc-label">
          3. Integration Method
          <select
            className="cc-input cc-select"
            value={rtspForm.source_type}
            onChange={(e) => {
              setRtspForm((p) => ({ ...p, source_type: e.target.value }))
              setRtspReviewOpen(false)
            }}
          >
            <option value="ip_rtsp">IP Camera (RTSP)</option>
            <option value="ip_onvif">IP Camera (ONVIF)</option>
          </select>
        </label>
      </div>
      <div className="cc-inline-fields">
        <label className="cc-label">
          Camera Name
          <input
            className="cc-input"
            required
            minLength={2}
            maxLength={80}
            value={rtspForm.camera_name}
            onChange={(e) => {
              setRtspForm((p) => ({ ...p, camera_name: e.target.value }))
              setRtspReviewOpen(false)
            }}
            placeholder="e.g. Gate North IP Cam"
          />
        </label>
        <label className="cc-label">
          IP Address / Host
          <input
            className="cc-input"
            required
            value={rtspForm.ip_address}
            onChange={(e) => {
              setRtspForm((p) => ({ ...p, ip_address: e.target.value }))
              setRtspReviewOpen(false)
            }}
            placeholder="Private LAN IP (provided by lead)"
          />
        </label>
      </div>
      <div className="cc-inline-fields">
        <label className="cc-label">
          Username (encrypted at rest)
          <input
            className="cc-input"
            autoComplete="off"
            value={rtspForm.username}
            onChange={(e) => setRtspForm((p) => ({ ...p, username: e.target.value }))}
            placeholder="Optional"
          />
        </label>
        <label className="cc-label">
          Password (encrypted at rest)
          <input
            className="cc-input"
            type="password"
            autoComplete="new-password"
            value={rtspForm.password}
            onChange={(e) => setRtspForm((p) => ({ ...p, password: e.target.value }))}
            placeholder="Optional — never shown or logged"
          />
        </label>
      </div>
      <details className="ui-disclosure">
        <summary>
          <span>Advanced Network Settings</span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            Port {rtspForm.network_port || '554'} · {rtspForm.rtsp_path || '/stream1'}
          </span>
        </summary>
        <div className="ui-disclosure-body cc-inline-fields" style={{ paddingTop: 10 }}>
          <label className="cc-label">
            RTSP Port
            <input
              className="cc-input"
              type="number"
              min={1}
              max={65535}
              value={rtspForm.network_port}
              onChange={(e) => setRtspForm((p) => ({ ...p, network_port: e.target.value }))}
            />
          </label>
          <label className="cc-label">
            Stream Path
            <input
              className="cc-input"
              value={rtspForm.rtsp_path}
              onChange={(e) => setRtspForm((p) => ({ ...p, rtsp_path: e.target.value }))}
              placeholder="/stream1"
            />
          </label>
          {rtspForm.source_type === 'ip_onvif' && (
            <label className="cc-label">
              ONVIF Port
              <input
                className="cc-input"
                type="number"
                min={1}
                max={65535}
                value={rtspForm.onvif_port}
                onChange={(e) => setRtspForm((p) => ({ ...p, onvif_port: e.target.value }))}
              />
            </label>
          )}
        </div>
      </details>
      {rtspTestResult && (
        <div style={{ fontSize: 12, color: rtspTestResult.ok ? 'var(--status-success)' : 'var(--status-error)' }}>
          {rtspTestResult.ok ? 'Connected' : 'Failed'} ({rtspTestResult.tested_via}): {rtspTestResult.resolution ? `${rtspTestResult.resolution} · ` : ''}{rtspTestResult.message || rtspTestResult.error}
        </div>
      )}
      {rtspReviewOpen && (
        <div
          data-testid="manual-camera-review"
          style={{
            padding: 12,
            borderRadius: 8,
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            fontSize: 12,
          }}
        >
          <strong>Review Camera Registration</strong>
          <div>Camera: <strong>{rtspForm.camera_name.trim()}</strong> · Method: <span className="mono">{rtspForm.source_type}</span></div>
          <div>Endpoint: <span className="mono">{rtspForm.ip_address.trim()}:{rtspForm.network_port || '554'}{rtspForm.rtsp_path || '/stream1'}</span></div>
          <div>Bus: <strong>{buses.find((b) => String(b.id) === String(rtspForm.bus_pk))?.bus_id || 'Unassigned'}</strong> · Jetson: <strong>{jetsons.find((j) => String(j.id) === String(rtspForm.jetson_id))?.jetson_device_id || 'Any connected agent'}</strong></div>
          <div>Credentials: <strong>{rtspForm.username || rtspForm.password ? 'Will be encrypted at rest (hidden)' : 'None supplied'}</strong> · Initial Status: <Badge tone="neutral">DRAFT</Badge></div>
          <div className="cc-row-actions" style={{ marginTop: 4 }}>
            <Button variant="primary" size="sm" type="button" disabled={busy} onClick={() => void onRegisterIpCamera()}>
              {busy ? 'Registering...' : 'Confirm & Register Camera'}
            </Button>
            <Button variant="secondary" size="sm" type="button" disabled={busy} onClick={() => setRtspReviewOpen(false)}>
              Edit Details
            </Button>
          </div>
        </div>
      )}
      <div className="cc-form-actions">
        <Button variant="secondary" type="button" disabled={busy || !rtspForm.ip_address.trim()} onClick={onTestRtsp}>
          Test Connection
        </Button>
        {!rtspReviewOpen && (
          <Button variant="primary" type="submit" disabled={busy}>
            Review &amp; Register Camera
          </Button>
        )}
      </div>
    </form>
  )
}
