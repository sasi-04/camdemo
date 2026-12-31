export function RoleAccessPoliciesSection({
  definitions = [],
  policies = [],
  selectedPolicyParameterIds = [],
  working = false,
  onTogglePolicy,
  onSelectAll,
  onClearAll,
  onSubmit,
}) {
  return (
    <div className="cc-card">
      <h2>Admin Role Access Policy</h2>
      <p>
        Admin can view all camera parameters at all times. Tick parameters to allow Admin to edit them,
        or untick to keep them View only, then click Save.
      </p>
      <form className="cc-form" onSubmit={onSubmit}>
        <div className="cc-section-heading">
          <h3>Select parameters Admin can edit</h3>
          <div className="cc-row-actions">
            <button
              type="button"
              className="cc-secondary-button"
              onClick={onSelectAll}
              disabled={working || !definitions.length}
            >
              Select all
            </button>
            <button
              type="button"
              className="cc-secondary-button"
              onClick={onClearAll}
              disabled={working || !selectedPolicyParameterIds.length}
            >
              Clear all
            </button>
            <span>{selectedPolicyParameterIds.length} editable · {definitions.length} total</span>
          </div>
        </div>

        <div className="cc-parameter-grid">
          {definitions.map((parameter) => {
            const paramId = Number(parameter.id)
            const existing = policies.find(
              (item) => Number(item.parameter_id) === paramId && item.role === 'admin'
            )
            const savedEditable = Boolean(existing?.can_edit)
            const isSelected = selectedPolicyParameterIds.includes(paramId)
            return (
              <label key={paramId} className={`cc-parameter-choice ${isSelected ? 'selected' : ''}`}>
                <input
                  type="checkbox"
                  checked={isSelected}
                  disabled={working}
                  onChange={() => onTogglePolicy(paramId)}
                />
                <div>
                  <strong>{parameter.name}</strong>
                  <small>{parameter.key}</small>
                  <span className={isSelected ? 'cc-status-active' : 'cc-status-inactive'}>
                    {isSelected ? 'View + Edit' : 'View only'}
                    {savedEditable !== isSelected ? ' (unsaved)' : ''}
                  </span>
                </div>
              </label>
            )
          })}
        </div>

        <div className="cc-bulk-toolbar">
          <span className="cc-helper-text" style={{ margin: 0 }}>
            Checked parameters allow Admin to edit in Camera Configuration. Unchecked parameters remain View only.
          </span>
          <button className="primary-action" disabled={working}>
            {working ? 'Saving...' : `Save Admin Role Policies (${selectedPolicyParameterIds.length} editable)`}
          </button>
        </div>
      </form>
    </div>
  )
}
