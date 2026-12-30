export function UserCameraAllocationSection({
  superAdmin = false,
  normalUsers = [],
  activeCameras = [],
  selectedUser = '',
  selectedCameraIds = [],
  assignments = [],
  assignmentAuditLogs = [],
  working = false,
  onNavigateCameras,
  onUserChange,
  onToggleCamera,
  onAllocate,
  onToggleAssignment,
  onRevokeAssignment,
  onLoadAuditLogs,
}) {
  return (
    <div className="cc-card">
      <div className="cc-card-heading">
        <div>
          <h2>Allocate cameras to users</h2>
          <p>Select a registered normal user, choose cameras, and save or manage their assignments.</p>
        </div>
        <button type="button" className="primary-action cc-create-button" onClick={onNavigateCameras}>
          + Add Camera in Camera Management
        </button>
      </div>
      <label className="cc-label">Select user</label>
      <select className="cc-input cc-select" value={selectedUser} onChange={(event) => onUserChange(event.target.value)}>
        <option value="">Choose a user</option>
        {normalUsers.map((user) => (
          <option key={user.id} value={user.id}>{user.full_name || user.username} ({user.username})</option>
        ))}
      </select>
      {selectedUser && (
        <>
          <div className="cc-section-heading">
            <h3>Available cameras</h3>
            <span>{selectedCameraIds.length} selected</span>
          </div>
          <div className="cc-grid">
            {activeCameras.map((camera) => {
              const existing = assignments.find((item) => Number(item.camera_id || item.id) === Number(camera.id))
              return (
                <label key={camera.id} className={`cc-choice ${selectedCameraIds.includes(camera.id) ? 'selected' : ''}`}>
                  <input type="checkbox" checked={selectedCameraIds.includes(camera.id)} onChange={() => onToggleCamera(camera.id)} />
                  <strong>{camera.camera_name}</strong>
                  <small>Camera ID: {camera.id}{existing ? ` · ${existing.status}` : ''}</small>
                </label>
              )
            })}
          </div>
          <button className="primary-action" disabled={working || !selectedCameraIds.length} onClick={onAllocate}>
            {working ? 'Saving...' : 'Allocate selected cameras'}
          </button>
          <div className="cc-section-heading">
            <h3>Current camera assignments</h3>
            <span>{assignments.length} assignments</span>
          </div>
          {assignments.length === 0 ? (
            <p className="empty-message">No camera assignments found.</p>
          ) : (
            <div className="cc-list">
              {assignments.map((assignment) => {
                const cameraId = assignment.camera_id || assignment.id
                const allocated = assignment.status === 'allocated'
                return (
                  <div className="cc-list-row" key={assignment.assignment_id || cameraId}>
                    <div>
                      <strong>{assignment.camera_name || `Camera ${cameraId}`}</strong>
                      <small>Camera ID: {cameraId} · {assignment.status}</small>
                    </div>
                    <div className="cc-row-actions">
                      <button className={allocated ? 'cc-danger-button' : 'cc-secondary-button'} disabled={working} onClick={() => onToggleAssignment(cameraId, assignment.status)}>
                        {allocated ? 'Block' : 'Unblock'}
                      </button>
                      <button className="cc-danger-button" disabled={working} onClick={() => onRevokeAssignment(cameraId)}>
                        Revoke
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          {superAdmin && (
            <div style={{ marginTop: 18 }}>
              <div className="cc-section-heading">
                <h3>Assignment &amp; Permission Audit Log</h3>
                <button type="button" className="cc-secondary-button" onClick={onLoadAuditLogs}>
                  Load audit log
                </button>
              </div>
              {assignmentAuditLogs.length === 0 ? (
                <p className="empty-message">Click Load audit log to inspect recent camera and permission changes.</p>
              ) : (
                <div className="cc-list">
                  {assignmentAuditLogs.map((entry) => (
                    <div className="cc-list-row" key={entry.id}>
                      <div>
                        <strong>{entry.action}</strong>
                        <small>
                          Actor: {entry.actor_username || entry.actor_user_id || '-'}
                          {entry.target_username ? ` → User: ${entry.target_username}` : ''}
                          {entry.camera_name ? ` · Camera: ${entry.camera_name}` : ''}
                          {entry.created_at ? ` · ${entry.created_at}` : ''}
                        </small>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
