import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { wsService } from '../../services/wsService'
import {
  allocateCamerasToUser,
  assignAdminInspectorBus,
  assignAdminInspectorRoute,
  changeCameraAssignmentStatus,
  getUserResourceHierarchy,
  revokeAdminInspectorBus,
  revokeAdminInspectorRoute,
  revokeCameraFromUser,
  saveBulkAdminCameraPermissions,
  saveBulkCameraPermissions,
} from '../../services/apiService'

const ACCESS_LABELS = {
  none: 'No Access',
  view: 'View',
  edit: 'Edit',
}

export function UserCameraAllocationSection({
  superAdmin = false,
  normalUsers = [],
  selectedUser = '',
  assignmentAuditLogs = [],
  working = false,
  onNavigateCameras,
  onUserChange,
  onLoadAuditLogs,
}) {
  const [hierarchy, setHierarchy] = useState(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const [selectedRouteToAdd, setSelectedRouteToAdd] = useState('')
  const [selectedBusToAdd, setSelectedBusToAdd] = useState('')
  const [selectedBusForCameras, setSelectedBusForCameras] = useState('')
  const [checkedCameraIds, setCheckedCameraIds] = useState([])
  const [checkedLegacyCameraIds, setCheckedLegacyCameraIds] = useState([])
  const [selectedCameraForPerms, setSelectedCameraForPerms] = useState('')
  const [draftPermissions, setDraftPermissions] = useState({})
  const [draftDirty, setDraftDirty] = useState(false)
  const [confirmAction, setConfirmAction] = useState(null)

  const isWorking = working || busy

  const loadSeqRef = useRef(0)
  const draftDirtyRef = useRef(false)
  const lastDraftCamRef = useRef('')

  const loadHierarchy = useCallback(async (userId, { silent = false } = {}) => {
    const seq = ++loadSeqRef.current
    if (!userId) {
      setHierarchy(null)
      draftDirtyRef.current = false
      setDraftDirty(false)
      return
    }
    if (!silent) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await getUserResourceHierarchy(userId)
      if (seq !== loadSeqRef.current) return
      setHierarchy(data)
      if (!silent) {
        setSelectedRouteToAdd('')
        setSelectedBusToAdd('')
        setCheckedCameraIds([])
        setCheckedLegacyCameraIds([])
      }
      setSelectedBusForCameras((prev) => {
        if (prev && (data.assigned_buses || []).some((b) => String(b.bus_pk) === String(prev))) {
          return prev
        }
        return data.assigned_buses?.[0] ? String(data.assigned_buses[0].bus_pk) : ''
      })
      setSelectedCameraForPerms((prev) => {
        const match = (data.assigned_cameras || []).find(
          (c) => String(c.camera_id) === String(prev) && c.status === 'allocated',
        )
        if (match) return prev
        const firstAlloc = (data.assigned_cameras || []).find((c) => c.status === 'allocated')
        return firstAlloc ? String(firstAlloc.camera_id) : ''
      })
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      if (!silent) setError(err?.message || 'Unable to load user resource hierarchy.')
    } finally {
      if (seq === loadSeqRef.current && !silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadHierarchy(selectedUser, { silent: false })
    if (!selectedUser) return undefined
    let timer = null
    const schedule = () => {
      if (timer) return
      timer = window.setTimeout(() => {
        timer = null
        void loadHierarchy(selectedUser, { silent: true })
      }, 250)
    }
    const unsub = wsService.subscribe((env) => {
      const ev = env?.event || ''
      const targetUid = env?.data?.user_id
      if (targetUid !== undefined && Number(targetUid) !== Number(selectedUser)) {
        return
      }
      if (
        ev === 'ws.reconnected' ||
        ev === 'inspector.assignment_changed' ||
        ev === 'camera.assignment_changed' ||
        ev === 'camera.permissions_updated' ||
        ev === 'camera.bus_assigned' ||
        ev === 'camera.deleted' ||
        ev === 'route.updated' ||
        ev === 'bus.updated'
      ) {
        schedule()
      }
    })
    return () => {
      if (timer) window.clearTimeout(timer)
      unsub()
    }
  }, [selectedUser, loadHierarchy])

  const activePermCamera = useMemo(() => {
    if (!hierarchy || !selectedCameraForPerms) return null
    return (hierarchy.assigned_cameras || []).find(
      (c) => String(c.camera_id) === String(selectedCameraForPerms),
    ) || null
  }, [hierarchy, selectedCameraForPerms])

  useEffect(() => {
    const camKey = `${selectedUser}:${selectedCameraForPerms}`
    const camChanged = lastDraftCamRef.current !== camKey
    if (!activePermCamera) {
      lastDraftCamRef.current = camKey
      draftDirtyRef.current = false
      setDraftDirty(false)
      setDraftPermissions({})
      return
    }
    // Preserve unsaved permission drafts across silent WS hierarchy refreshes.
    if (!camChanged && draftDirtyRef.current) {
      return
    }
    lastDraftCamRef.current = camKey
    draftDirtyRef.current = false
    setDraftDirty(false)
    const next = {}
    for (const p of activePermCamera.parameters || []) {
      next[p.parameter_id] = p.access_level || 'none'
    }
    setDraftPermissions(next)
  }, [activePermCamera, selectedUser, selectedCameraForPerms])

  async function runMutation(fn, okMsg, { clearDraft = false } = {}) {
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const res = await fn()
      setSuccess(res?.message || okMsg)
      if (clearDraft) {
        draftDirtyRef.current = false
        setDraftDirty(false)
      }
      await loadHierarchy(selectedUser, { silent: true })
      if (typeof onLoadAuditLogs === 'function') {
        void Promise.resolve(onLoadAuditLogs()).catch(() => {})
      }
    } catch (err) {
      setError(err?.message || 'Operation failed.')
    } finally {
      setBusy(false)
      setConfirmAction(null)
    }
  }

  function toggleCameraCheck(cameraId, isLegacy = false) {
    const setter = isLegacy ? setCheckedLegacyCameraIds : setCheckedCameraIds
    setter((prev) => (prev.includes(cameraId) ? prev.filter((id) => id !== cameraId) : [...prev, cameraId]))
  }

  async function handleSavePermissions() {
    if (!activePermCamera) return
    const items = (activePermCamera.parameters || []).map((p) => ({
      parameter_id: Number(p.parameter_id),
      access_level: draftPermissions[p.parameter_id] || 'none',
    }))
    await runMutation(
      () =>
        superAdmin
          ? saveBulkCameraPermissions(Number(selectedUser), Number(activePermCamera.camera_id), items)
          : saveBulkAdminCameraPermissions(Number(selectedUser), Number(activePermCamera.camera_id), items),
      'Camera parameter permissions saved.',
      { clearDraft: true },
    )
  }

  const assignedRoutes = hierarchy?.assigned_routes || []
  const availableRoutes = hierarchy?.available_routes || []
  const assignedBuses = hierarchy?.assigned_buses || []
  const availableBuses = hierarchy?.available_buses || []
  const assignedCameras = hierarchy?.assigned_cameras || []
  const availableBusCameras = selectedBusForCameras
    ? hierarchy?.available_cameras_by_bus?.[String(selectedBusForCameras)] || []
    : []
  const legacyAvailable = hierarchy?.legacy_unmapped_available || []
  const hasLegacyCameras = legacyAvailable.length > 0 || assignedCameras.some((c) => c.is_legacy_unmapped)
  const allocatedCameras = assignedCameras.filter((c) => c.status === 'allocated')

  const selectedUserObj = hierarchy?.user || normalUsers.find((u) => String(u.id) === String(selectedUser)) || null

  return (
    <div className="cc-card">
      <div className="cc-card-heading">
        <div>
          <h2>User Resource Allocation</h2>
          <p>Enforce hierarchical access: User → Route → Bus → Camera → Camera Parameter Permissions.</p>
        </div>
        {onNavigateCameras && (
          <button type="button" className="cc-secondary-button" onClick={onNavigateCameras}>
            Manage Cameras
          </button>
        )}
      </div>

      {error && <div className="error-message" role="alert">{error}</div>}
      {success && <div className="success-message" role="status">{success}</div>}

      {/* Confirmation dialog */}
      {confirmAction && (
        <div className="cc-list-row" role="dialog" aria-label="Confirm revocation" style={{ border: '1px solid var(--brand-red, #d71920)', marginBottom: 14, padding: 12, borderRadius: 8 }}>
          <div>
            <strong>{confirmAction.title}</strong>
            <small>{confirmAction.description}</small>
          </div>
          <div className="cc-row-actions">
            <button
              type="button"
              className="cc-danger-button"
              disabled={isWorking}
              onClick={() => void runMutation(confirmAction.run, confirmAction.okMsg)}
            >
              {isWorking ? 'Revoking...' : 'Confirm Revoke'}
            </button>
            <button type="button" className="cc-secondary-button" disabled={isWorking} onClick={() => setConfirmAction(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* STEP 1: SELECT USER */}
      <div className="cc-section-heading">
        <h3>Step 1: Select User</h3>
        <span>Normal user accounts only</span>
      </div>
      <label className="cc-label" htmlFor="allocation-user-select">Select user</label>
      <select
        id="allocation-user-select"
        className="cc-input cc-select"
        value={selectedUser}
        onChange={(event) => {
          setSuccess('')
          setError('')
          setConfirmAction(null)
          onUserChange(event.target.value)
        }}
      >
        <option value="">Choose a user</option>
        {normalUsers.map((user) => (
          <option key={user.id} value={user.id}>
            {user.full_name || user.username} ({user.username}) — ID {user.id}
          </option>
        ))}
      </select>

      {selectedUser && loading && <p className="empty-message">Loading hierarchy...</p>}

      {selectedUser && !loading && selectedUserObj && hierarchy && (
        <>
          <div className="cc-list-row" style={{ marginTop: 12, marginBottom: 16 }}>
            <div>
              <strong>{selectedUserObj.username}</strong>
              <small>
                User ID: {selectedUserObj.id} · Status: {selectedUserObj.is_active ? 'Active' : 'Deactivated'}
                {' · '}Routes: {assignedRoutes.length} · Buses: {assignedBuses.length} · Cameras: {assignedCameras.length}
              </small>
            </div>
          </div>

          {/* STEP 2: ASSIGN ROUTES */}
          <div className="cc-section-heading">
            <h3>Step 2: Assign Routes</h3>
            <span>{assignedRoutes.length} assigned</span>
          </div>
          <div className="cc-row-actions" style={{ marginBottom: 10 }}>
            <select
              aria-label="Available route"
              className="cc-input cc-select"
              value={selectedRouteToAdd}
              onChange={(e) => setSelectedRouteToAdd(e.target.value)}
            >
              <option value="">Select active route to assign</option>
              {availableRoutes.map((r) => (
                <option key={r.route_pk} value={r.route_pk}>
                  {r.route_id}{r.route_name ? ` — ${r.route_name}` : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="primary-action"
              disabled={isWorking || !selectedRouteToAdd}
              onClick={() =>
                void runMutation(
                  () => assignAdminInspectorRoute(Number(selectedUser), Number(selectedRouteToAdd)),
                  'Route assigned successfully.',
                )
              }
            >
              Assign Route
            </button>
          </div>
          {assignedRoutes.length === 0 ? (
            <p className="empty-message">No routes assigned. Assign a route to unlock its buses.</p>
          ) : (
            <div className="cc-list">
              {assignedRoutes.map((r) => (
                <div className="cc-list-row" key={r.route_pk}>
                  <div>
                    <strong>{r.route_id}{r.route_name ? ` — ${r.route_name}` : ''}</strong>
                    <small>Status: {r.status}{r.assigned_at ? ` · Assigned: ${r.assigned_at}` : ''}</small>
                  </div>
                  <button
                    type="button"
                    className="cc-danger-button"
                    disabled={isWorking}
                    onClick={() =>
                      setConfirmAction({
                        title: `Revoke route ${r.route_id}?`,
                        description: 'Dependent bus, camera, and parameter permissions on this route will also be revoked atomically.',
                        okMsg: `Route ${r.route_id} revoked.`,
                        run: () => revokeAdminInspectorRoute(Number(selectedUser), Number(r.route_pk)),
                      })
                    }
                  >
                    Revoke Route
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* STEP 3: ASSIGN BUSES (ONLY FROM ASSIGNED ROUTES) */}
          <div className="cc-section-heading" style={{ marginTop: 20 }}>
            <h3>Step 3: Assign Buses</h3>
            <span>{assignedBuses.length} assigned (from assigned routes only)</span>
          </div>
          <div className="cc-row-actions" style={{ marginBottom: 10 }}>
            <select
              aria-label="Available bus"
              className="cc-input cc-select"
              value={selectedBusToAdd}
              onChange={(e) => setSelectedBusToAdd(e.target.value)}
              disabled={assignedRoutes.length === 0}
            >
              <option value="">
                {assignedRoutes.length === 0 ? 'Assign a route first' : 'Select bus on assigned route'}
              </option>
              {availableBuses.map((b) => (
                <option key={b.bus_pk} value={b.bus_pk}>
                  {b.bus_id} (Route: {b.route_id || '-'})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="primary-action"
              disabled={isWorking || !selectedBusToAdd}
              onClick={() =>
                void runMutation(
                  () => assignAdminInspectorBus(Number(selectedUser), Number(selectedBusToAdd)),
                  'Bus assigned successfully.',
                )
              }
            >
              Assign Bus
            </button>
          </div>
          {assignedBuses.length === 0 ? (
            <p className="empty-message">No buses assigned to this user.</p>
          ) : (
            <div className="cc-list">
              {assignedBuses.map((b) => (
                <div className="cc-list-row" key={b.bus_pk}>
                  <div>
                    <strong>{b.bus_id}</strong>
                    <small>
                      Route: {b.route_id || 'Unassigned'} · Status: {b.status}
                      {b.assigned_at ? ` · Assigned: ${b.assigned_at}` : ''}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="cc-danger-button"
                    disabled={isWorking}
                    onClick={() =>
                      setConfirmAction({
                        title: `Revoke bus ${b.bus_id}?`,
                        description: 'Dependent camera assignments and parameter permissions on this bus will also be revoked atomically.',
                        okMsg: `Bus ${b.bus_id} revoked.`,
                        run: () => revokeAdminInspectorBus(Number(selectedUser), Number(b.bus_pk)),
                      })
                    }
                  >
                    Revoke Bus
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* STEP 4: ASSIGN CAMERAS (WITHIN SELECTED ASSIGNED BUS) */}
          <div className="cc-section-heading" style={{ marginTop: 20 }}>
            <h3>Step 4: Assign Cameras</h3>
            <span>{assignedCameras.length} assigned</span>
          </div>
          {assignedBuses.length === 0 ? (
            <p className="empty-message">Assign a bus above to allocate bus-mapped cameras.</p>
          ) : (
            <>
              <label className="cc-label" htmlFor="allocation-bus-camera-filter">Select assigned bus</label>
              <select
                id="allocation-bus-camera-filter"
                className="cc-input cc-select"
                value={selectedBusForCameras}
                onChange={(e) => {
                  setSelectedBusForCameras(e.target.value)
                  setCheckedCameraIds([])
                }}
              >
                {assignedBuses.map((b) => (
                  <option key={b.bus_pk} value={b.bus_pk}>
                    {b.bus_id} (Route: {b.route_id || '-'})
                  </option>
                ))}
              </select>
              {availableBusCameras.length === 0 ? (
                <p className="empty-message">No additional active cameras available on this bus.</p>
              ) : (
                <>
                  <div className="cc-grid" style={{ marginTop: 10 }}>
                    {availableBusCameras.map((camera) => (
                      <label key={camera.camera_id} className={`cc-choice ${checkedCameraIds.includes(camera.camera_id) ? 'selected' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checkedCameraIds.includes(camera.camera_id)}
                          onChange={() => toggleCameraCheck(camera.camera_id)}
                        />
                        <strong>{camera.camera_name}</strong>
                        <small>
                          Camera ID: {camera.camera_id} · Bus: {camera.bus_id} · {camera.is_online ? 'Online' : 'Offline'}
                          {camera.is_feds_selected ? ' · FEDS Selected' : ''}
                        </small>
                      </label>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="primary-action"
                    disabled={isWorking || checkedCameraIds.length === 0}
                    onClick={() =>
                      void runMutation(
                        () => allocateCamerasToUser(Number(selectedUser), checkedCameraIds),
                        'Cameras allocated successfully.',
                      )
                    }
                  >
                    {isWorking ? 'Saving...' : 'Allocate Selected Bus Cameras'}
                  </button>
                </>
              )}
            </>
          )}

          {hasLegacyCameras && legacyAvailable.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div className="cc-section-heading">
                <h4>Legacy Unmapped Cameras (no bus assigned)</h4>
                <span>{legacyAvailable.length} available</span>
              </div>
              <div className="cc-grid">
                {legacyAvailable.map((camera) => (
                  <label key={camera.camera_id} className={`cc-choice ${checkedLegacyCameraIds.includes(camera.camera_id) ? 'selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checkedLegacyCameraIds.includes(camera.camera_id)}
                      onChange={() => toggleCameraCheck(camera.camera_id, true)}
                    />
                    <strong>{camera.camera_name}</strong>
                    <small>Camera ID: {camera.camera_id} · Unmapped legacy · {camera.is_online ? 'Online' : 'Offline'}</small>
                  </label>
                ))}
              </div>
              <button
                type="button"
                className="cc-secondary-button"
                disabled={isWorking || checkedLegacyCameraIds.length === 0}
                onClick={() =>
                  void runMutation(
                    () => allocateCamerasToUser(Number(selectedUser), checkedLegacyCameraIds),
                    'Legacy cameras allocated.',
                  )
                }
              >
                Allocate Selected Legacy Cameras
              </button>
            </div>
          )}

          <div className="cc-section-heading" style={{ marginTop: 14 }}>
            <h4>Current camera assignments</h4>
            <span>{assignedCameras.length} total</span>
          </div>
          {assignedCameras.length === 0 ? (
            <p className="empty-message">No cameras assigned to this user.</p>
          ) : (
            <div className="cc-list">
              {assignedCameras.map((assignment) => {
                const allocated = assignment.status === 'allocated'
                return (
                  <div className="cc-list-row" key={assignment.assignment_id || assignment.camera_id}>
                    <div>
                      <strong>
                        {assignment.bus_id ? `${assignment.bus_id} → ` : ''}{assignment.camera_name}
                      </strong>
                      <small>
                        Camera ID: {assignment.camera_id}
                        {assignment.bus_id ? ` · Bus: ${assignment.bus_id}` : ' · Legacy unmapped'}
                        {assignment.is_feds_selected ? ' · FEDS Selected' : ''}
                        {' · '}{assignment.status}
                        {' · '}{assignment.is_online ? 'Online' : 'Offline'}
                      </small>
                    </div>
                    <div className="cc-row-actions">
                      <button
                        type="button"
                        className={allocated ? 'cc-danger-button' : 'cc-secondary-button'}
                        disabled={isWorking}
                        onClick={() =>
                          void runMutation(
                            () => changeCameraAssignmentStatus(Number(selectedUser), Number(assignment.camera_id), allocated ? 'block' : 'unblock'),
                            allocated ? 'Camera blocked.' : 'Camera unblocked.',
                          )
                        }
                      >
                        {allocated ? 'Block' : 'Unblock'}
                      </button>
                      <button
                        type="button"
                        className="cc-danger-button"
                        disabled={isWorking}
                        onClick={() =>
                          setConfirmAction({
                            title: `Revoke camera ${assignment.camera_name}?`,
                            description: 'All parameter permissions granted to this user on this camera will also be cleared.',
                            okMsg: `Camera ${assignment.camera_name} revoked.`,
                            run: () => revokeCameraFromUser(Number(selectedUser), Number(assignment.camera_id)),
                          })
                        }
                      >
                        Revoke Camera
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* STEP 5: CONFIGURE CAMERA PARAMETER PERMISSIONS */}
          <div className="cc-section-heading" style={{ marginTop: 20 }}>
            <h3>Step 5: Configure Camera Parameter Permissions</h3>
            <span>Scope: User + Bus + Camera + Parameter</span>
          </div>
          {allocatedCameras.length === 0 ? (
            <p className="empty-message">Assign an active camera above to configure parameter permissions.</p>
          ) : (
            <>
              <label className="cc-label" htmlFor="allocation-perm-camera-select">Select assigned camera</label>
              <select
                id="allocation-perm-camera-select"
                className="cc-input cc-select"
                value={selectedCameraForPerms}
                onChange={(e) => setSelectedCameraForPerms(e.target.value)}
              >
                {allocatedCameras.map((c) => (
                  <option key={c.camera_id} value={c.camera_id}>
                    {c.bus_id ? `${c.bus_id} → ` : ''}{c.camera_name} (ID {c.camera_id})
                  </option>
                ))}
              </select>
              {activePermCamera && (activePermCamera.parameters || []).length === 0 ? (
                <p className="empty-message">No supported parameters are assigned to this camera yet.</p>
              ) : (
                activePermCamera && (
                  <>
                    <div className="cc-list" style={{ marginTop: 10 }}>
                      {activePermCamera.parameters.map((param) => (
                        <div className="cc-list-row" key={param.parameter_id}>
                          <div>
                            <strong>{param.name}</strong>
                            <small>{param.key} · {param.control_type}</small>
                          </div>
                          <div className="cc-row-actions">
                            {(['none', 'view', 'edit']).map((lvl) => (
                              <button
                                key={lvl}
                                type="button"
                                className={(draftPermissions[param.parameter_id] || 'none') === lvl ? 'primary-action' : 'cc-secondary-button'}
                                disabled={isWorking}
                                onClick={() => {
                                  draftDirtyRef.current = true
                                  setDraftDirty(true)
                                  setDraftPermissions((prev) => ({
                                    ...prev,
                                    [param.parameter_id]: lvl,
                                  }))
                                }}
                              >
                                {ACCESS_LABELS[lvl]}
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="cc-row-actions" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="primary-action"
                        disabled={isWorking}
                        onClick={() => void handleSavePermissions()}
                      >
                        {isWorking ? 'Saving...' : 'Save Parameter Permissions'}
                      </button>
                      {draftDirty && (
                        <button
                          type="button"
                          className="cc-secondary-button"
                          disabled={isWorking}
                          onClick={() => {
                            draftDirtyRef.current = false
                            setDraftDirty(false)
                            const reset = {}
                            for (const p of activePermCamera.parameters || []) {
                              reset[p.parameter_id] = p.access_level || 'none'
                            }
                            setDraftPermissions(reset)
                          }}
                        >
                          Discard Unsaved Changes
                        </button>
                      )}
                    </div>
                  </>
                )
              )}
            </>
          )}

          {/* VISUAL HIERARCHY SUMMARY */}
          <div className="cc-section-heading" style={{ marginTop: 22 }}>
            <h3>Active Hierarchy Summary</h3>
            <span>{selectedUserObj.username}</span>
          </div>
          <div className="cc-list">
            <div className="cc-list-row">
              <div>
                <strong>User: {selectedUserObj.username} (ID {selectedUserObj.id})</strong>
                <small>
                  Routes: {assignedRoutes.length ? assignedRoutes.map((r) => r.route_id).join(', ') : 'None'}
                  {' | '}Buses: {assignedBuses.length ? assignedBuses.map((b) => b.bus_id).join(', ') : 'None'}
                  {' | '}Cameras: {assignedCameras.length
                    ? assignedCameras.map((c) => `${c.bus_id ? `${c.bus_id} → ` : ''}${c.camera_name}`).join(', ')
                    : 'None'}
                </small>
              </div>
            </div>
            {assignedCameras.map((c) => {
              const granted = (c.parameters || []).filter((p) => p.access_level && p.access_level !== 'none')
              return (
                <div className="cc-list-row" key={`sum-${c.camera_id}`}>
                  <div>
                    <strong>{c.bus_id ? `${c.bus_id} → ` : ''}{c.camera_name}</strong>
                    <small>
                      {granted.length
                        ? granted.map((p) => `${p.name} (${ACCESS_LABELS[p.access_level] || p.access_level})`).join(' · ')
                        : 'No parameter permissions granted'}
                    </small>
                  </div>
                </div>
              )
            })}
          </div>

          {superAdmin && onLoadAuditLogs && (
            <div style={{ marginTop: 18 }}>
              <div className="cc-section-heading">
                <h3>Assignment &amp; Permission Audit Log</h3>
                <button type="button" className="cc-secondary-button" onClick={onLoadAuditLogs}>
                  Load audit log
                </button>
              </div>
              {assignmentAuditLogs.length === 0 ? (
                <p className="empty-message">Click Load audit log to inspect recent assignment and permission changes.</p>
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
