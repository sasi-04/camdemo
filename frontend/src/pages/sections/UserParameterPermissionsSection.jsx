export function UserParameterPermissionsSection({
  normalUsers = [],
  permissionForm,
  permissionAllocatedCameras = [],
  permissionCameraParameters = [],
  permissions = [],
  selectedPermissionParameterIds = [],
  permissionAccessLevels = {},
  permissionLoading = false,
  permissionSavedMessage = '',
  working = false,
  parameterCompatibility = {},
  onUserChange,
  onCameraChange,
  onToggleParameter,
  onSelectAll,
  onClearAll,
  onChangeAccessLevel,
  onBulkAccess,
  onSave,
}) {
  return (
    <div className="cc-card">
      <h2>User Parameter Permissions</h2>
      <p>
        Choose a user first. Only cameras currently allocated to that user will appear. Then choose from
        the parameters assigned to that camera. By default, users have No access until granted View only.
      </p>

      <label className="cc-label">
        1. Select user
        <select className="cc-input cc-select" value={permissionForm.user_id} onChange={(event) => onUserChange(event.target.value)}>
          <option value="">Choose a user</option>
          {normalUsers.map((user) => (
            <option key={user.id} value={user.id}>{user.full_name || user.username} ({user.username})</option>
          ))}
        </select>
      </label>

      {permissionForm.user_id && (
        <>
          {permissionLoading && <div className="admin-loading">Loading allocated cameras and camera parameters...</div>}
          <label className="cc-label">
            2. Select one of this user’s allocated cameras
            <select className="cc-input cc-select" value={permissionForm.camera_id} onChange={(event) => onCameraChange(event.target.value)} disabled={permissionLoading}>
              <option value="">Choose an allocated camera</option>
              {permissionAllocatedCameras.map((assignment) => {
                const cameraId = assignment.camera_id ?? assignment.id
                return (
                  <option key={cameraId} value={cameraId}>
                    {assignment.camera_name || `Camera ${cameraId}`} (ID {cameraId})
                  </option>
                )
              })}
            </select>
          </label>
          {!permissionLoading && permissionAllocatedCameras.length === 0 && (
            <p className="empty-message">This user has no allocated cameras. Allocate a camera first in User &amp; Camera Allocation.</p>
          )}
        </>
      )}

      {permissionForm.camera_id && (
        <>
          <div className="cc-section-heading">
            <h3>3. Select camera parameters and set access</h3>
            <div className="cc-row-actions">
              <button type="button" className="cc-secondary-button" onClick={onSelectAll} disabled={working || permissionLoading || !permissionCameraParameters.length}>
                Select all
              </button>
              <button type="button" className="cc-secondary-button" onClick={onClearAll} disabled={working || permissionLoading || !selectedPermissionParameterIds.length}>
                Clear
              </button>
              {selectedPermissionParameterIds.length > 0 && (
                <>
                  <button type="button" className="cc-secondary-button" disabled={working || permissionLoading} onClick={() => onBulkAccess('edit')}>Set selected: Can edit</button>
                  <button type="button" className="cc-secondary-button" disabled={working || permissionLoading} onClick={() => onBulkAccess('view')}>Set selected: View only</button>
                  <button type="button" className="cc-secondary-button" disabled={working || permissionLoading} onClick={() => onBulkAccess('none')}>Set selected: No access</button>
                </>
              )}
              <span>{selectedPermissionParameterIds.length} selected · {permissionCameraParameters.length} assigned to camera</span>
            </div>
          </div>
          <p className="cc-helper-text">
            Only parameters assigned to the selected camera are listed. Default is No access. Tick parameters to set Can edit, View only, or No access; unticked parameters are cleared to No access and hidden from the user view.
          </p>
          {permissionCameraParameters.length === 0 ? (
            <p className="empty-message">No parameter definitions have been allocated to this camera yet. Use Camera Parameter Allocation first.</p>
          ) : (
            <div className="cc-permission-parameter-list">
              {permissionCameraParameters.map((parameter) => {
                const parameterId = String(parameter.parameter_id ?? parameter.id)
                const existingPermission = permissions.find((item) =>
                  String(item.user_id) === String(permissionForm.user_id) &&
                  String(item.camera_id) === String(permissionForm.camera_id) &&
                  String(item.parameter_id) === parameterId
                )
                const isSelected = selectedPermissionParameterIds.includes(parameterId)
                const fallbackLevel = existingPermission?.access_level === 'edit' ? 'edit' : (existingPermission?.access_level === 'view' ? 'view' : 'none')
                const storedAccessLevel = permissionAccessLevels[parameterId] ?? fallbackLevel
                const accessLevel = storedAccessLevel === 'edit' ? 'edit' : (storedAccessLevel === 'view' ? 'view' : 'none')
                const compat = parameterCompatibility?.[parameterId] || parameterCompatibility?.[parameter.key]
                return (
                  <div className={`cc-permission-row ${isSelected ? 'selected' : ''}`} key={parameterId}>
                    <label className="cc-permission-check">
                      <input type="checkbox" checked={isSelected} disabled={working || permissionLoading} onChange={() => onToggleParameter(parameterId)} />
                      <span>
                        <strong>{parameter.name}</strong>
                        <small>
                          {parameter.key} · {parameter.type_name || parameter.control_type || 'Parameter'}
                          {compat ? ` · ${compat}` : ''}
                        </small>
                      </span>
                    </label>
                    <div className="cc-permission-access">
                      <small>
                        Current: {existingPermission ? (existingPermission.access_level === 'edit' ? 'Can edit' : existingPermission.access_level === 'view' ? 'View only' : 'No access') : 'No access (default)'}
                      </small>
                      <div className="cc-access-options" role="group" aria-label={`Access level for ${parameter.name}`}>
                        {[
                          { value: 'edit', label: 'Can edit' },
                          { value: 'view', label: 'View only' },
                          { value: 'none', label: 'No access' },
                        ].map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            className={`cc-access-option ${accessLevel === option.value ? `active ${option.value}` : ''}`}
                            aria-pressed={accessLevel === option.value}
                            disabled={working || permissionLoading}
                            onClick={() => onChangeAccessLevel(parameterId, option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          <button className="primary-action" disabled={working || permissionLoading || permissionCameraParameters.length === 0} onClick={onSave}>
            {working
              ? 'Saving permissions...'
              : selectedPermissionParameterIds.length === 0
                ? 'Save permissions (set all to No access)'
                : `Save permissions for ${selectedPermissionParameterIds.length} selected parameter(s)`}
          </button>
          {permissionSavedMessage && (
            <div className="cc-permission-saved" role="status" aria-live="polite">
              <strong>✓ Saved</strong> {permissionSavedMessage.replace('Saved successfully! ', '')}
            </div>
          )}
        </>
      )}
    </div>
  )
}
