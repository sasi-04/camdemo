import { Check, Loader2, RefreshCw, RotateCcw, TriangleAlert } from 'lucide-react'

function formatUnit(param) {
  const hw = param?.hardware_support || {}
  const rules = param?.validation_rules || {}
  const unit = hw.unit || rules.unit || ''
  if (!unit || unit === 'none' || unit === 'native') return unit === 'native' ? 'native' : ''
  if (unit === 'log2_sec') return 'log2 s'
  return unit
}

function parseDiscreteModes(camera, widthParam, heightParam) {
  const caps = camera?.hardware_capabilities || {}
  const rawModes = Array.isArray(caps.discrete_modes) ? caps.discrete_modes : []
  const pairs = []
  const seen = new Set()
  for (const m of rawModes) {
    if (typeof m !== 'string' || !m.toLowerCase().includes('x')) continue
    const [ws, hs] = m.toLowerCase().split('x')
    const w = Number(ws)
    const h = Number(hs)
    if (Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0) {
      const key = `${w}x${h}`
      if (!seen.has(key)) {
        seen.add(key)
        pairs.push({ width: w, height: h, label: key })
      }
    }
  }
  if (pairs.length > 0) return pairs

  const wList = widthParam?.hardware_support?.discrete_values || []
  const hList = heightParam?.hardware_support?.discrete_values || []
  if (Array.isArray(wList) && Array.isArray(hList) && wList.length && wList.length === hList.length) {
    return wList.map((w, i) => ({ width: Number(w), height: Number(hList[i]), label: `${w}x${hList[i]}` }))
  }
  const cw = Number(widthParam?.value ?? 640)
  const ch = Number(heightParam?.value ?? 480)
  return [{ width: cw, height: ch, label: `${cw}x${ch}` }]
}

/**
 * Reusable hardware-first camera parameter control panel.
 *
 * - Renders debounced interactive sliders for numeric controls (brightness, contrast,
 *   saturation, sharpness, exposure, gain, frame_rate).
 * - Combines resolution_width + resolution_height into a single atomic mode selector
 *   validated against the camera's real discrete supported modes.
 * - Renders an accessible ON/OFF toggle switch for boolean controls (auto_exposure).
 * - Enforces permission visibility: NONE hidden, VIEW visible & disabled, EDIT interactive.
 * - Surfaces honest hardware status chips: Pending, Applied, Failed + Retry.
 */
export function CameraParameterControls({
  camera,
  parameters = [],
  historyRows = [],
  loading = false,
  paramStates = {},
  onSliderChange,
  onToggleChange,
  onResolutionChange,
  onResetOverride,
  onRetry,
  onRefresh,
  standalone = false,
  offlineNotice = '',
}) {
  // Defense in depth: never render parameters marked 'none' even if unexpectedly returned.
  const visibleParams = parameters.filter((p) => p && p.access_level !== 'none')
  const widthParam = visibleParams.find((p) => p.key === 'resolution_width')
  const heightParam = visibleParams.find((p) => p.key === 'resolution_height')
  const hasCombinedResolution = Boolean(widthParam && heightParam)

  const singleParams = hasCombinedResolution
    ? visibleParams.filter((p) => p.key !== 'resolution_width' && p.key !== 'resolution_height')
    : visibleParams

  const renderStatusChip = (statusObj) => {
    if (!statusObj || statusObj.status === 'idle') return null
    if (statusObj.status === 'pending') {
      return (
        <span className="up-chip pending">
          <Loader2 size={11} aria-hidden="true" /> Pending ACK
        </span>
      )
    }
    if (statusObj.status === 'applied') {
      return (
        <span className="up-chip applied">
          <Check size={11} aria-hidden="true" /> {statusObj.simulated ? 'SIMULATED ACK — DEMO ONLY' : 'Applied'}
        </span>
      )
    }
    if (statusObj.status === 'failed') {
      return (
        <span className="up-chip failed">
          <TriangleAlert size={11} aria-hidden="true" /> Failed
        </span>
      )
    }
    return null
  }

  return (
    <section
      className={`up-param-section ${standalone ? 'standalone' : ''}`}
      data-testid={camera ? `camera-params-panel-${camera.camera_id}` : 'camera-params-panel'}
    >
      <div className="cc-card-heading" style={{ marginBottom: 10 }}>
        <div>
          <h3 style={{ fontSize: 15 }}>
            {camera ? `${camera.camera_name} — Parameters` : 'Camera Parameters'}
          </h3>
          <p style={{ marginBottom: 0 }}>
            {camera
              ? camera.simulated || camera.transport_mode === 'simulation'
                ? `Camera ID ${camera.camera_id} · SIMULATION ONLY — updates return an explicit simulated acknowledgement (no physical camera connected).`
                : `Camera ID ${camera.camera_id} · Visual adjustments save privately to your personal profile and stream — shared hardware settings are Admin-controlled.`
              : 'Select an assigned camera to view and adjust its permitted parameters.'}
          </p>
        </div>
        {onRefresh && (
          <button type="button" className="up-btn" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={13} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        )}
      </div>

      {offlineNotice && (
        <div className="admin-alert error" role="status" style={{ marginBottom: 12 }}>
          {offlineNotice}
        </div>
      )}

      {!camera ? (
        <p className="empty-message">Select a camera to inspect its parameters.</p>
      ) : loading ? (
        <div className="admin-loading">Loading permitted parameters...</div>
      ) : visibleParams.length === 0 ? (
        <p className="empty-message">
          No parameters are assigned to this camera, or you do not have permission to view them.
        </p>
      ) : (
        <div className="up-param-grid">
          {singleParams.map((param) => {
            const dataType = param.data_type || param.configuration_schema?.data_type
            const hw = param.hardware_support || {}
            const unsupported = hw.reported && hw.supported === false
            const isSharedHardware = param.scope === 'shared_hardware' || param.user_overridable === false
            const isOverridden = Boolean(param.is_overridden)
            const isEdit = (param.access_level === 'edit' || param.can_edit === true) && !isSharedHardware
            const interactive = isEdit && !unsupported
            const unitLabel = formatUnit(param)
            const statusObj = paramStates[String(param.parameter_id)] || paramStates[param.key]
            const statusClass =
              statusObj?.status === 'failed'
                ? 'failed'
                : statusObj?.status === 'pending'
                  ? 'pending'
                  : ''

            if (dataType === 'boolean') {
              const isOn = param.value === true || param.value === 'true' || param.value === 1
              return (
                <article
                  key={param.parameter_id}
                  className={`up-param-card ${interactive ? '' : 'readonly'} ${statusClass}`}
                  data-testid={`param-card-${param.key}`}
                >
                  <div className="up-param-head">
                    <div className="up-param-name">
                      <strong>{param.name}</strong>
                      <small>{param.description || param.key}</small>
                    </div>
                    <div className="up-badge-row">
                      {unsupported && <span className="up-chip error">UNSUPPORTED</span>}
                      {isSharedHardware && <span className="up-chip view">Admin Controlled</span>}
                      {isOverridden && <span className="up-chip stream">Personal</span>}
                      <span className={`up-chip ${isEdit ? 'edit' : 'view'}`}>
                        {isEdit ? 'EDIT' : 'VIEW'}
                      </span>
                    </div>
                  </div>

                  <div className="up-switch-row">
                    <div>
                      <span className="up-param-value">{isOn ? 'Enabled' : 'Disabled'}</span>
                      <div className="up-param-meta" style={{ justifyContent: 'flex-start', marginTop: 2 }}>
                        Default: {param.default_value ? 'ON' : 'OFF'}
                        {hw.reported && hw.supported ? ' · HW Supported' : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isOn}
                      aria-label={param.name}
                      className={`up-switch ${isOn ? 'on' : ''}`}
                      disabled={!interactive}
                      onClick={() => onToggleChange?.(param, !isOn)}
                    >
                      <span className="up-switch-knob" />
                    </button>
                  </div>

                  <div className="up-param-footer">
                    {renderStatusChip(statusObj)}
                    {statusObj?.status === 'failed' && (
                      <>
                        <span className="up-param-error">{statusObj.error}</span>
                        {interactive && statusObj.retryValue !== undefined && (
                          <button
                            type="button"
                            className="up-retry-btn"
                            onClick={() => onRetry?.(param, statusObj.retryValue)}
                          >
                            <RotateCcw size={11} aria-hidden="true" /> Retry
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </article>
              )
            }

            const minVal = hw.min ?? param.validation_rules?.min ?? param.configuration_schema?.minimum ?? 0
            const maxVal = hw.max ?? param.validation_rules?.max ?? param.configuration_schema?.maximum ?? 100
            const stepVal = hw.step ?? param.validation_rules?.step ?? (dataType === 'number' ? 0.1 : 1)
            const defaultVal = hw.default ?? param.default_value
            const currentVal = param.value ?? defaultVal ?? minVal
            const numDisplay = currentVal === null || currentVal === undefined || currentVal === '' ? 'Not set' : String(currentVal)

            return (
              <article
                key={param.parameter_id}
                className={`up-param-card ${interactive ? '' : 'readonly'} ${statusClass}`}
                data-testid={`param-card-${param.key}`}
              >
                <div className="up-param-head">
                  <div className="up-param-name">
                    <strong>{param.name}</strong>
                    <small>{param.description || param.key}</small>
                  </div>
                  <div className="up-badge-row">
                    {param.simulated && <span className="up-chip pending">SIMULATED</span>}
                    {unsupported && <span className="up-chip error">UNSUPPORTED</span>}
                    {!unsupported && !hw.reported && !param.simulated && <span className="up-chip">UNKNOWN</span>}
                    {isSharedHardware && <span className="up-chip view">Admin Controlled</span>}
                    {isOverridden && <span className="up-chip stream">Personal</span>}
                    <span className={`up-chip ${isEdit ? 'edit' : 'view'}`}>
                      {isEdit ? 'EDIT' : 'VIEW'}
                    </span>
                  </div>
                </div>

                <div className="up-param-readout">
                  <span className="up-param-value">
                    {numDisplay}
                    {unitLabel ? <small style={{ marginLeft: 4, fontWeight: 500, color: 'var(--text-muted)' }}>{unitLabel}</small> : null}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {isSharedHardware
                      ? 'Shared hardware (read-only)'
                      : isOverridden
                        ? `Default: ${param.camera_default_value ?? '-'}`
                        : param.simulated
                          ? 'Simulated range (Demo)'
                          : (hw.reported ? (hw.supported ? 'HW Supported' : 'Unsupported') : 'Unknown compatibility')}
                  </span>
                </div>

                <input
                  type="range"
                  className="up-slider"
                  aria-label={param.name}
                  min={minVal}
                  max={maxVal}
                  step={stepVal || 1}
                  value={Number.isFinite(Number(currentVal)) ? Number(currentVal) : minVal}
                  disabled={!interactive}
                  onChange={(e) => {
                    const nextVal = dataType === 'integer' ? Math.round(Number(e.target.value)) : Number(e.target.value)
                    onSliderChange?.(param, nextVal)
                  }}
                />

                <div className="up-param-meta">
                  <span>Min: {minVal}</span>
                  <span>Default: {defaultVal ?? '-'}</span>
                  <span>Max: {maxVal}</span>
                </div>

                <div className="up-param-footer">
                  {renderStatusChip(statusObj)}
                  {isOverridden && interactive && onResetOverride && (
                    <button
                      type="button"
                      className="up-mode-btn"
                      onClick={() => onResetOverride(param)}
                    >
                      Reset to Default
                    </button>
                  )}
                  {statusObj?.status === 'failed' && (
                    <>
                      <span className="up-param-error">{statusObj.error}</span>
                      {interactive && statusObj.retryValue !== undefined && (
                        <button
                          type="button"
                          className="up-retry-btn"
                          onClick={() => onRetry?.(param, statusObj.retryValue)}
                        >
                          <RotateCcw size={11} aria-hidden="true" /> Retry
                        </button>
                      )}
                    </>
                  )}
                </div>
              </article>
            )
          })}

          {hasCombinedResolution && (() => {
            const modes = parseDiscreteModes(camera, widthParam, heightParam)
            const wUnsupported = widthParam.hardware_support?.reported && widthParam.hardware_support?.supported === false
            const hUnsupported = heightParam.hardware_support?.reported && heightParam.hardware_support?.supported === false
            const unsupported = wUnsupported || hUnsupported
            const isSharedRes =
              widthParam.scope === 'shared_hardware' ||
              heightParam.scope === 'shared_hardware' ||
              widthParam.user_overridable === false
            const canEditBoth =
              !isSharedRes &&
              (widthParam.access_level === 'edit' || widthParam.can_edit === true) &&
              (heightParam.access_level === 'edit' || heightParam.can_edit === true)
            const interactive = canEditBoth && !unsupported
            const curW = Number(widthParam.value ?? widthParam.default_value ?? 640)
            const curH = Number(heightParam.value ?? heightParam.default_value ?? 480)
            const currentLabel = `${curW}x${curH}`
            const statusObj = paramStates.resolution
            const statusClass =
              statusObj?.status === 'failed'
                ? 'failed'
                : statusObj?.status === 'pending'
                  ? 'pending'
                  : ''

            return (
              <article
                key="combined-resolution"
                className={`up-param-card ${interactive ? '' : 'readonly'} ${statusClass}`}
                data-testid="param-card-resolution"
                style={{ gridColumn: '1 / -1' }}
              >
                <div className="up-param-head">
                  <div className="up-param-name">
                    <strong>Resolution (Width × Height)</strong>
                    <small>
                      Supported hardware modes applied atomically to prevent invalid intermediate pairs.
                    </small>
                  </div>
                  <div className="up-badge-row">
                    {unsupported && <span className="up-chip error">UNSUPPORTED</span>}
                    {isSharedRes && <span className="up-chip view">Admin Controlled</span>}
                    <span className={`up-chip ${canEditBoth ? 'edit' : 'view'}`}>
                      {canEditBoth ? 'EDIT' : 'VIEW'}
                    </span>
                  </div>
                </div>

                <div className="up-param-readout" style={{ flexWrap: 'wrap' }}>
                  <span className="up-param-value">
                    {currentLabel}
                    <small style={{ marginLeft: 4, fontWeight: 500, color: 'var(--text-muted)' }}>px</small>
                  </span>
                  <select
                    aria-label="Resolution Mode"
                    className="cc-input cc-select"
                    style={{ maxWidth: 220 }}
                    value={modes.some((m) => m.label === currentLabel) ? currentLabel : modes[0]?.label || currentLabel}
                    disabled={!interactive}
                    onChange={(e) => {
                      const chosen = modes.find((m) => m.label === e.target.value)
                      if (chosen) {
                        onResolutionChange?.(chosen.width, chosen.height, widthParam, heightParam)
                      }
                    }}
                  >
                    {modes.map((m) => (
                      <option key={m.label} value={m.label}>
                        {m.label} px
                      </option>
                    ))}
                  </select>
                </div>

                <div className="up-mode-buttons">
                  {modes.map((m) => (
                    <button
                      key={m.label}
                      type="button"
                      className={`up-mode-btn ${m.label === currentLabel ? 'active' : ''}`}
                      disabled={!interactive}
                      onClick={() => onResolutionChange?.(m.width, m.height, widthParam, heightParam)}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                <div className="up-param-footer">
                  {renderStatusChip(statusObj)}
                  {statusObj?.status === 'failed' && (
                    <>
                      <span className="up-param-error">{statusObj.error}</span>
                      {interactive && statusObj.retryValue && (
                        <button
                          type="button"
                          className="up-retry-btn"
                          onClick={() => onResolutionChange?.(statusObj.retryValue.width, statusObj.retryValue.height, widthParam, heightParam)}
                        >
                          <RotateCcw size={11} aria-hidden="true" /> Retry
                        </button>
                      )}
                    </>
                  )}
                </div>
              </article>
            )
          })()}
        </div>
      )}

      {historyRows.length > 0 && (
        <div style={{ marginTop: 20 }}>
          <h3 style={{ marginBottom: 8 }}>Parameter Change History</h3>
          <div className="cc-list">
            {historyRows.map((h) => (
              <div className="cc-list-row" key={h.id}>
                <div>
                  <strong>{h.parameter_name || h.parameter_key || `Parameter ${h.parameter_id}`}</strong>
                  <small>
                    {JSON.stringify(h.old_value)} → {JSON.stringify(h.new_value)} · by {h.changed_by_username || `User ${h.changed_by}`} · {h.changed_at}
                  </small>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
