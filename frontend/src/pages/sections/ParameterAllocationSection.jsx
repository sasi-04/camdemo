export function ParameterAllocationSection({
  activeCameras = [],
  catalog = [],
  parameterCameraId = '',
  assignedParameterIds = [],
  working = false,
  onSelectCamera,
  onToggleParameter,
  onSelectAll,
  onClearAll,
  onSave,
}) {
  return (
    <div className="cc-card">
      <div className="cc-card-heading">
        <div>
          <h2>Camera Parameter Allocation</h2>
          <p>Choose a camera and assign the parameter definitions that should be available on that camera.</p>
        </div>
      </div>
      <label className="cc-label">Select camera</label>
      <select className="cc-input cc-select" value={parameterCameraId} onChange={(event) => onSelectCamera(event.target.value)}>
        <option value="">Choose a camera</option>
        {activeCameras.map((camera) => (
          <option key={camera.id} value={camera.id}>{camera.camera_name} (ID {camera.id})</option>
        ))}
      </select>
      {parameterCameraId && (
        <>
          <div className="cc-section-heading">
            <h3>Available parameter definitions</h3>
            <div className="cc-row-actions">
              <button type="button" className="cc-secondary-button" onClick={onSelectAll} disabled={!catalog.length}>
                Select all
              </button>
              <button type="button" className="cc-secondary-button" onClick={onClearAll} disabled={!assignedParameterIds.length}>
                Clear
              </button>
              <span>{assignedParameterIds.length} selected · {catalog.length} available</span>
            </div>
          </div>
          {catalog.length === 0 ? (
            <p className="empty-message">No active parameter definitions found. Super Admin must create them first.</p>
          ) : (
            <div className="cc-parameter-grid">
              {catalog.map((parameter) => (
                <label
                  key={parameter.id}
                  className={`cc-parameter-choice ${assignedParameterIds.includes(parameter.id) ? 'selected' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={assignedParameterIds.includes(parameter.id)}
                    onChange={() => onToggleParameter(parameter.id)}
                  />
                  <div>
                    <strong>{parameter.name}</strong>
                    <small>{parameter.key}</small>
                    <span>{parameter.type_name || parameter.control_type || 'Parameter'} · Default: {JSON.stringify(parameter.default_value)}</span>
                  </div>
                </label>
              ))}
            </div>
          )}
          <button className="primary-action" disabled={working} onClick={onSave}>
            {working ? 'Saving...' : 'Save parameter allocation'}
          </button>
        </>
      )}
    </div>
  )
}
