import { valueForInput } from '../../hooks/useManagementConsoleData'

export function CameraConfigurationSection({
  activeCameras = [],
  configurationCameraId = '',
  configurationParameters = [],
  configurationHistory = [],
  configurationLoading = false,
  savingParameterId = null,
  savedConfigurationIds = {},
  onSelectCamera,
  onChangeValue,
  onSaveValue,
}) {
  function renderValueInput(parameter) {
    const kind = valueForInput(parameter)
    const disabled = parameter.can_edit === false

    if (Array.isArray(parameter.options) && parameter.options.length > 0) {
      return (
        <select
          className="cc-input"
          disabled={disabled}
          value={parameter.value ?? ''}
          onChange={(event) => {
            const raw = event.target.value
            const nextVal = kind === 'number' ? Number(raw) : kind === 'boolean' ? raw === 'true' : raw
            onChangeValue(parameter.parameter_id, nextVal)
          }}
        >
          {parameter.options.map((option) => (
            <option key={String(option)} value={String(option)}>{String(option)}</option>
          ))}
        </select>
      )
    }
    if (kind === 'boolean') {
      return (
        <label className="cc-toggle">
          <input
            type="checkbox"
            disabled={disabled}
            checked={Boolean(parameter.value)}
            onChange={(event) => onChangeValue(parameter.parameter_id, event.target.checked)}
          />
          <span>{parameter.value ? 'Enabled' : 'Disabled'}</span>
        </label>
      )
    }
    if (kind === 'number') {
      const rules = parameter.validation_rules || {}
      const schema = parameter.configuration_schema || {}
      const min = rules.min ?? rules.minimum ?? schema.minimum
      const max = rules.max ?? rules.maximum ?? schema.maximum
      const isInteger = (parameter.data_type || schema.data_type) === 'integer'
      const isSlider = parameter.control_type === 'slider' || parameter.control_type === 'range'
      const step = isInteger ? '1' : '0.01'
      if (isSlider) {
        const sliderMin = min ?? 0
        const sliderMax = max ?? 100
        const currentValue = parameter.value ?? sliderMin
        return (
          <div className="cc-slider-control">
            <input
              className="cc-slider"
              type="range"
              disabled={disabled}
              min={sliderMin}
              max={sliderMax}
              step={step}
              value={currentValue}
              aria-label={parameter.name}
              onChange={(event) => onChangeValue(parameter.parameter_id, event.target.value)}
            />
            <span className="cc-slider-value">{currentValue}</span>
          </div>
        )
      }
      return (
        <input
          className="cc-input"
          type="number"
          disabled={disabled}
          min={min}
          max={max}
          step={isInteger ? '1' : 'any'}
          value={parameter.value ?? ''}
          onChange={(event) => onChangeValue(parameter.parameter_id, event.target.value)}
        />
      )
    }
    return (
      <input
        className="cc-input"
        type="text"
        disabled={disabled}
        value={parameter.value ?? ''}
        onChange={(event) => onChangeValue(parameter.parameter_id, event.target.value)}
      />
    )
  }

  return (
    <div className="cc-card">
      <div className="cc-card-heading">
        <div>
          <h2>Camera configuration</h2>
          <p>Only parameters assigned to the selected camera are listed. Server permissions decide who can edit.</p>
        </div>
        {configurationCameraId && (
          <button
            type="button"
            className="refresh-button"
            disabled={configurationLoading}
            onClick={() => onSelectCamera(configurationCameraId)}
          >
            Refresh
          </button>
        )}
      </div>
      <label className="cc-label">Select camera</label>
      <select className="cc-input cc-select" value={configurationCameraId} onChange={(event) => onSelectCamera(event.target.value)}>
        <option value="">Choose a camera</option>
        {activeCameras.map((camera) => (
          <option key={camera.id} value={camera.id}>{camera.camera_name}</option>
        ))}
      </select>
      {configurationLoading ? (
        <div className="admin-loading">Loading assigned parameters...</div>
      ) : (
        configurationCameraId && (
          <div className="cc-configuration-list">
            {configurationParameters.length === 0 ? (
              <p className="empty-message">No parameters assigned to this camera.</p>
            ) : (
              configurationParameters.map((parameter) => (
                <article className="cc-config-row" key={parameter.parameter_id}>
                  <div className="cc-config-title">
                    <strong>{parameter.name}</strong>
                    <small>
                      {parameter.description || parameter.key}
                      {parameter.hardware_support?.min != null && parameter.hardware_support?.max != null
                        ? ` · HW Range: ${parameter.hardware_support.min}..${parameter.hardware_support.max}`
                        : ''}
                      {parameter.hardware_support?.reported && parameter.hardware_support?.supported === false
                        ? ' · Unsupported on this hardware'
                        : ''}
                    </small>
                  </div>
                  <div className="cc-config-control">{renderValueInput(parameter)}</div>
                  <div className="cc-row-actions">
                    {parameter.can_edit === false ? (
                      <span className="cc-view-only-label">View only</span>
                    ) : parameter.hardware_support?.reported && parameter.hardware_support?.supported === false ? (
                      <span className="cc-view-only-label">Unsupported</span>
                    ) : (
                      <button
                        className="primary-action"
                        disabled={savingParameterId === parameter.parameter_id}
                        onClick={() => onSaveValue(parameter)}
                      >
                        {savingParameterId === parameter.parameter_id ? 'Saving...' : 'Save'}
                      </button>
                    )}
                    {savedConfigurationIds[parameter.parameter_id] && (
                      <span className="cc-saved-pill">✓ Saved</span>
                    )}
                  </div>
                </article>
              ))
            )}
            {configurationHistory.length > 0 && (
              <div style={{ marginTop: 18 }}>
                <h3>Parameter Change History</h3>
                <div className="cc-list">
                  {configurationHistory.map((h) => (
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
          </div>
        )
      )}
    </div>
  )
}
