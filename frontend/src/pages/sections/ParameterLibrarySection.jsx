import { useEffect, useState } from 'react'
import { getParameterDeletionImpact } from '../../services/apiService'

export function ParameterLibrarySection({
  superAdmin = false,
  definitions = [],
  parameterTypes = [],
  parameterForm,
  isParameterFormOpen = false,
  editingParameterId = null,
  confirmDeleteParameterId = null,
  working = false,
  onToggleCreateForm,
  onUpdateField,
  onTypeChange,
  getSelectedDataType,
  onSubmit,
  onBeginEdit,
  onCancelEdit,
  onToggleActive,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}) {
  const dataType = getSelectedDataType()
  const [deleteImpact, setDeleteImpact] = useState(null)

  useEffect(() => {
    if (!superAdmin || !confirmDeleteParameterId) {
      return undefined
    }
    let active = true
    getParameterDeletionImpact(confirmDeleteParameterId)
      .then((res) => { if (active) setDeleteImpact(res) })
      .catch(() => { if (active) setDeleteImpact(null) })
    return () => { active = false }
  }, [superAdmin, confirmDeleteParameterId])

  function renderDefaultInput() {
    if (dataType === 'boolean') {
      return (
        <select
          className="cc-input"
          value={String(parameterForm.default_value) === 'false' ? 'false' : 'true'}
          onChange={(event) => onUpdateField('default_value', event.target.value)}
        >
          <option value="true">true (Enabled)</option>
          <option value="false">false (Disabled)</option>
        </select>
      )
    }
    if (dataType === 'integer') {
      return (
        <input
          className="cc-input"
          type="number"
          step="1"
          required
          value={parameterForm.default_value}
          onChange={(event) => onUpdateField('default_value', event.target.value)}
          placeholder="e.g. 50"
        />
      )
    }
    if (dataType === 'number') {
      return (
        <input
          className="cc-input"
          type="number"
          step="any"
          required
          value={parameterForm.default_value}
          onChange={(event) => onUpdateField('default_value', event.target.value)}
          placeholder="e.g. 0.5"
        />
      )
    }
    return (
      <input
        className="cc-input"
        type="text"
        required
        value={parameterForm.default_value}
        onChange={(event) => onUpdateField('default_value', event.target.value)}
        placeholder="Enter default text value"
      />
    )
  }

  const activeTypes = parameterTypes.filter((item) => item.is_active !== false)

  return (
    <>
      {superAdmin && isParameterFormOpen && !editingParameterId && (
        <div className="cc-card">
          <h2>Create new parameter</h2>
          <p>After saving, assign the parameter to one or more cameras from Camera Parameter Allocation.</p>
          <form className="cc-form" onSubmit={onSubmit}>
            <label className="cc-label">
              Parameter name
              <input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.name} onChange={(event) => onUpdateField('name', event.target.value)} placeholder="e.g. Camera Enabled" />
            </label>
            <label className="cc-label">
              Unique key
              <input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.key} onChange={(event) => onUpdateField('key', event.target.value)} placeholder="e.g. camera_enabled" />
            </label>
            <label className="cc-label">
              Description
              <textarea className="cc-input" rows="2" maxLength={500} value={parameterForm.description} onChange={(event) => onUpdateField('description', event.target.value)} />
            </label>
            <label className="cc-label">
              Parameter type
              <select className="cc-input" required value={parameterForm.parameter_type_id} onChange={(event) => onTypeChange(event.target.value)}>
                {activeTypes.map((type) => (
                  <option key={type.id} value={type.id}>{type.name} ({type.control_type})</option>
                ))}
              </select>
            </label>
            <label className="cc-label">
              Default value
              {renderDefaultInput()}
            </label>
            {(dataType === 'integer' || dataType === 'number') && (
              <div className="cc-inline-fields">
                <label className="cc-label">
                  Minimum
                  <input className="cc-input" type="number" step={dataType === 'integer' ? '1' : 'any'} value={parameterForm.minimum} onChange={(event) => onUpdateField('minimum', event.target.value)} />
                </label>
                <label className="cc-label">
                  Maximum
                  <input className="cc-input" type="number" step={dataType === 'integer' ? '1' : 'any'} value={parameterForm.maximum} onChange={(event) => onUpdateField('maximum', event.target.value)} />
                </label>
              </div>
            )}
            <label className="cc-label">
              Options (comma-separated, optional)
              <input className="cc-input" value={parameterForm.options} onChange={(event) => onUpdateField('options', event.target.value)} placeholder="auto, manual" />
            </label>
            <div className="cc-form-actions">
              <button className="primary-action" disabled={working}>
                {working ? 'Saving...' : 'Create parameter'}
              </button>
              <button type="button" className="cc-secondary-button" onClick={onToggleCreateForm}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>Parameter Library</h2>
            <p>
              {superAdmin
                ? 'Manage reusable global camera parameter definitions and defaults.'
                : 'Read-only view of global camera parameter definitions (managed by Super Admin).'}
            </p>
          </div>
          {superAdmin && (
            <button type="button" className="primary-action cc-create-button" onClick={onToggleCreateForm}>
              {isParameterFormOpen ? 'Close form' : '+ Create New Parameter'}
            </button>
          )}
        </div>
        <p>{definitions.length} definitions currently stored.</p>
        <div className="cc-list cc-library-list">
          {definitions.map((parameter) => (
            <div className="cc-library-entry" key={parameter.id}>
              <div className="cc-list-row">
                <div>
                  <strong>{parameter.name}</strong>
                  <small>
                    {parameter.key} · {parameter.type_name || `Type ID ${parameter.parameter_type_id}`} · Default {JSON.stringify(parameter.default_value)}
                  </small>
                  <span className={parameter.is_active ? 'cc-status-active' : 'cc-status-inactive'}>
                    {parameter.is_active ? 'Active' : 'Inactive'}
                  </span>
                </div>
                {superAdmin && (
                  <div className="cc-row-actions">
                    <button
                      className="cc-secondary-button"
                      disabled={working}
                      onClick={() => (editingParameterId === parameter.id ? onCancelEdit() : onBeginEdit(parameter))}
                    >
                      {editingParameterId === parameter.id ? 'Close editor' : 'Edit'}
                    </button>
                    <button className="cc-secondary-button" disabled={working} onClick={() => onToggleActive(parameter)}>
                      {parameter.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                    {confirmDeleteParameterId === parameter.id ? (
                      <>
                        <button type="button" className="cc-danger-button" disabled={working} onClick={() => onConfirmDelete(parameter)}>
                          Confirm Delete
                        </button>
                        <button type="button" className="cc-secondary-button" disabled={working} onClick={onCancelDelete}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button type="button" className="cc-danger-button" disabled={working} onClick={() => onRequestDelete(parameter.id)}>
                        Delete
                      </button>
                    )}
                  </div>
                )}
              </div>

              {superAdmin && confirmDeleteParameterId === parameter.id && deleteImpact?.parameter_id === parameter.id && (
                <div className="admin-alert error" role="alert" style={{ marginTop: 8 }}>
                  Deleting <strong>{parameter.name}</strong> will remove{' '}
                  {deleteImpact.camera_assignments} camera assignment(s),{' '}
                  {deleteImpact.camera_values} camera value(s),{' '}
                  {deleteImpact.user_overrides} user override(s), and{' '}
                  {deleteImpact.user_permissions} permission grant(s). Audit logs are preserved.
                </div>
              )}

              {superAdmin && editingParameterId === parameter.id && (
                <div className="cc-inline-editor">
                  <div className="cc-inline-editor-heading">
                    <div>
                      <h3>Edit parameter definition</h3>
                      <p>Editing: {parameter.name}</p>
                    </div>
                  </div>
                  <form className="cc-form" onSubmit={onSubmit}>
                    <label className="cc-label">
                      Parameter name
                      <input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.name} onChange={(event) => onUpdateField('name', event.target.value)} />
                    </label>
                    <label className="cc-label">
                      Unique key
                      <input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.key} readOnly onChange={(event) => onUpdateField('key', event.target.value)} />
                    </label>
                    <label className="cc-label">
                      Description
                      <textarea className="cc-input" rows="2" maxLength={500} value={parameterForm.description} onChange={(event) => onUpdateField('description', event.target.value)} />
                    </label>
                    <label className="cc-label">
                      Parameter type
                      <select className="cc-input" required value={parameterForm.parameter_type_id} onChange={(event) => onTypeChange(event.target.value)}>
                        {activeTypes.map((type) => (
                          <option key={type.id} value={type.id}>{type.name} ({type.control_type})</option>
                        ))}
                      </select>
                    </label>
                    <label className="cc-label">
                      Default value
                      {renderDefaultInput()}
                    </label>
                    {(dataType === 'integer' || dataType === 'number') && (
                      <div className="cc-inline-fields">
                        <label className="cc-label">
                          Minimum
                          <input className="cc-input" type="number" step={dataType === 'integer' ? '1' : 'any'} value={parameterForm.minimum} onChange={(event) => onUpdateField('minimum', event.target.value)} />
                        </label>
                        <label className="cc-label">
                          Maximum
                          <input className="cc-input" type="number" step={dataType === 'integer' ? '1' : 'any'} value={parameterForm.maximum} onChange={(event) => onUpdateField('maximum', event.target.value)} />
                        </label>
                      </div>
                    )}
                    <label className="cc-label">
                      Options (comma-separated, optional)
                      <input className="cc-input" value={parameterForm.options} onChange={(event) => onUpdateField('options', event.target.value)} placeholder="auto, manual" />
                    </label>
                    <div className="cc-form-actions">
                      <button className="primary-action" disabled={working}>
                        {working ? 'Saving...' : 'Save parameter changes'}
                      </button>
                      <button type="button" className="cc-secondary-button" onClick={onCancelEdit}>
                        Cancel
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
