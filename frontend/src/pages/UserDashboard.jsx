import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, LayoutDashboard, Settings, Sliders } from 'lucide-react'
import { AppShell } from '../components/layout/AppShell'
import { AuthenticatedStreamView } from '../components/camera/AuthenticatedStreamView'
import { DisconnectedBanner, PageHeader, StatusIndicator } from '../components/ui'
import { SettingsSection } from './sections/SettingsSection'
import { wsService } from '../services/wsService'
import {
  getMyCameras,
  getAssignedCameraParameters,
  updateAssignedCameraParameter,
  getCameraConfigurationHistory,
} from '../services/apiService'
import '../styles/parameter-management.css'

const LIVE_SYNC_INTERVAL_MS = 3000
const USER_SECTIONS = new Set(['overview', 'cameras', 'configuration', 'settings'])

function readUserSectionFromUrl() {
  const seg = window.location.pathname.replace(/^\/+|\/+$/g, '')
  if (seg === 'my-cameras') return 'cameras'
  if (USER_SECTIONS.has(seg)) return seg
  return 'overview'
}

function UserDashboard({ session, onLogout }) {
  const [section, setSection] = useState(readUserSectionFromUrl)
  const [cameras, setCameras] = useState([])
  const [selectedCamera, setSelectedCamera] = useState(null)
  const [parameters, setParameters] = useState([])
  const [historyRows, setHistoryRows] = useState([])
  const [savingParameterId, setSavingParameterId] = useState(null)
  const [savedNotice, setSavedNotice] = useState('')
  const [streamLiveStatus, setStreamLiveStatus] = useState(null)
  const [loading, setLoading] = useState(true)
  const [parameterLoading, setParameterLoading] = useState(false)
  const [error, setError] = useState('')
  const [wsStatus, setWsStatus] = useState(() => wsService.getStatus())
  const dirtyParamIdsRef = useRef(new Set())

  const sectionRef = useRef(section)
  const selectedCameraRef = useRef(selectedCamera)
  const syncInFlightRef = useRef(false)
  const cameraViewVersionRef = useRef(0)
  sectionRef.current = section
  selectedCameraRef.current = selectedCamera

  const clearRevokedCamera = useCallback((cameraName, noticeMessage) => {
    cameraViewVersionRef.current += 1
    setSelectedCamera(null)
    setParameters([])
    if (sectionRef.current === 'configuration') {
      setSection('cameras')
    }
    setError(
      noticeMessage ||
      `${cameraName || 'Selected camera'} is no longer available or has been blocked.`
    )
  }, [])

  const syncUserState = useCallback(async ({ silent = false } = {}) => {
    if (syncInFlightRef.current) return
    syncInFlightRef.current = true
    if (!silent) {
      setLoading(true)
      setError('')
    }

    try {
      const result = await getMyCameras()
      const nextCameras = result.cameras || result.assignments || []
      setCameras(nextCameras)

      const activeSelected = selectedCameraRef.current
      if (activeSelected) {
        const stillAllocated = nextCameras.find(
          (cam) =>
            Number(cam.camera_id) === Number(activeSelected.camera_id) &&
            cam.status === 'allocated'
        )
        if (!stillAllocated) {
          clearRevokedCamera(
            activeSelected.camera_name,
            `${activeSelected.camera_name} was blocked or unassigned and is no longer accessible.`
          )
          return
        }

        setSelectedCamera(stillAllocated)

        if (sectionRef.current === 'configuration') {
          if (stillAllocated.is_online === false) {
            setParameters([])
            if (silent) setError('')
            return
          }
          const viewVersion = cameraViewVersionRef.current
          const targetCameraId = activeSelected.camera_id
          try {
            const paramResult = await getAssignedCameraParameters(targetCameraId, { includeOffline: true })
            if (
              cameraViewVersionRef.current === viewVersion &&
              sectionRef.current === 'configuration' &&
              Number(selectedCameraRef.current?.camera_id) === Number(targetCameraId)
            ) {
              setSelectedCamera((prev) => (prev ? { ...prev, is_online: Boolean(paramResult.is_online) } : prev))
              setParameters((prev) => {
                const nextList = paramResult.parameters || []
                if (!silent || dirtyParamIdsRef.current.size === 0) return nextList
                const prevById = new Map(prev.map((p) => [p.parameter_id, p]))
                return nextList.map((p) => (
                  dirtyParamIdsRef.current.has(Number(p.parameter_id)) && prevById.has(p.parameter_id)
                    ? { ...p, value: prevById.get(p.parameter_id).value }
                    : p
                ))
              })
              if (silent) setError('')
            }
          } catch (paramErr) {
            if (
              cameraViewVersionRef.current !== viewVersion ||
              Number(selectedCameraRef.current?.camera_id) !== Number(targetCameraId)
            ) {
              return
            }
            if (paramErr.status === 403 || paramErr.status === 404) {
              clearRevokedCamera(activeSelected.camera_name, paramErr.message)
              const refreshed = await getMyCameras().catch(() => null)
              if (refreshed) {
                setCameras(refreshed.cameras || refreshed.assignments || [])
              }
            } else if (!silent) {
              setParameters([])
              setError(paramErr.message || 'Unable to load camera parameters.')
            }
          }
        }
      }
    } catch (err) {
      if (!silent) {
        setError(err.message || 'Unable to load your cameras.')
      }
    } finally {
      syncInFlightRef.current = false
      if (!silent) {
        setLoading(false)
      }
    }
  }, [clearRevokedCamera])

  useEffect(() => {
    void syncUserState({ silent: false })

    const triggerSilentSync = () => {
      if (document.visibilityState === 'visible') {
        void syncUserState({ silent: true })
      }
    }

    const timerId = window.setInterval(triggerSilentSync, LIVE_SYNC_INTERVAL_MS)
    window.addEventListener('focus', triggerSilentSync)
    document.addEventListener('visibilitychange', triggerSilentSync)
    const onPopState = () => setSection(readUserSectionFromUrl())
    window.addEventListener('popstate', onPopState)

    const token = session?.access_token || sessionStorage.getItem('access_token')
    const unsubStatus = wsService.onStatusChange(setWsStatus)
    const unsubEvents = wsService.subscribe((envelope) => {
      if (
        envelope.event === 'ws.reconnected' ||
        envelope.event === 'camera.status' ||
        envelope.event === 'camera.assignment_changed' ||
        envelope.event === 'camera.permissions_updated' ||
        envelope.event === 'parameter.updated'
      ) {
        void syncUserState({ silent: true })
      }
    })
    if (token) {
      wsService.connect(token)
    }

    return () => {
      unsubStatus()
      unsubEvents()
      wsService.disconnect()
      window.clearInterval(timerId)
      window.removeEventListener('focus', triggerSilentSync)
      document.removeEventListener('visibilitychange', triggerSilentSync)
      window.removeEventListener('popstate', onPopState)
    }
  }, [syncUserState, session?.access_token])

  const availableCameras = cameras.filter(
    (camera) => camera.status === 'allocated'
  )

  async function openCamera(camera) {
    cameraViewVersionRef.current += 1
    const viewVersion = cameraViewVersionRef.current
    dirtyParamIdsRef.current.clear()
    setSelectedCamera(camera)
    setParameters([])
    setHistoryRows([])
    setSavedNotice('')
    setStreamLiveStatus(null)
    setSection('configuration')
    setError('')
    setParameterLoading(true)

    try {
      const [result, hist] = await Promise.all([
        getAssignedCameraParameters(camera.camera_id, { includeOffline: true }),
        getCameraConfigurationHistory(camera.camera_id, 25).catch(() => ({ history: [] })),
      ])
      if (cameraViewVersionRef.current !== viewVersion) return
      setSelectedCamera((prev) => (prev ? { ...prev, is_online: Boolean(result.is_online) } : prev))
      setParameters(result.parameters || [])
      setHistoryRows(hist.history || [])
    } catch (err) {
      if (cameraViewVersionRef.current !== viewVersion) return
      setParameters([])
      if (err.status === 403 || err.status === 404) {
        clearRevokedCamera(camera.camera_name, err.message)
        void syncUserState({ silent: true })
      } else {
        setError(err.message || 'Unable to load camera parameters.')
      }
    } finally {
      if (cameraViewVersionRef.current === viewVersion) {
        setParameterLoading(false)
      }
    }
  }

  async function refreshSelectedCamera() {
    if (!selectedCamera) return
    cameraViewVersionRef.current += 1
    const viewVersion = cameraViewVersionRef.current
    dirtyParamIdsRef.current.clear()
    setError('')
    setSavedNotice('')
    setParameterLoading(true)
    try {
      const [result, hist] = await Promise.all([
        getAssignedCameraParameters(selectedCamera.camera_id, { includeOffline: true }),
        getCameraConfigurationHistory(selectedCamera.camera_id, 25).catch(() => ({ history: [] })),
      ])
      if (cameraViewVersionRef.current !== viewVersion) return
      setSelectedCamera((prev) => (prev ? { ...prev, is_online: Boolean(result.is_online) } : prev))
      setParameters(result.parameters || [])
      setHistoryRows(hist.history || [])
    } catch (err) {
      if (cameraViewVersionRef.current !== viewVersion) return
      setParameters([])
      if (err.status === 403 || err.status === 404) {
        clearRevokedCamera(selectedCamera.camera_name, err.message)
        void syncUserState({ silent: true })
      } else {
        setError(err.message || 'Unable to refresh camera parameters.')
      }
    } finally {
      if (cameraViewVersionRef.current === viewVersion) {
        setParameterLoading(false)
      }
    }
  }

  function handleUserParamChange(parameterId, value) {
    dirtyParamIdsRef.current.add(Number(parameterId))
    setSavedNotice('')
    setParameters((prev) => prev.map((item) => (
      item.parameter_id === parameterId ? { ...item, value } : item
    )))
  }

  async function saveUserParameter(parameter) {
    if (!selectedCamera) return
    const dataType = parameter.data_type || parameter.configuration_schema?.data_type
    let payloadValue = parameter.value
    if (dataType === 'boolean') {
      payloadValue = payloadValue === true || payloadValue === 'true' || payloadValue === 1
    } else if (dataType === 'integer') {
      const num = Number(payloadValue)
      if (!Number.isInteger(num)) {
        setError(`${parameter.name} requires a whole integer value.`)
        return
      }
      payloadValue = num
    } else if (dataType === 'number') {
      const num = Number(payloadValue)
      if (!Number.isFinite(num)) {
        setError(`${parameter.name} requires a valid numeric value.`)
        return
      }
      payloadValue = num
    }

    setSavingParameterId(parameter.parameter_id)
    setError('')
    setSavedNotice('')
    try {
      const res = await updateAssignedCameraParameter(selectedCamera.camera_id, parameter.parameter_id, payloadValue)
      dirtyParamIdsRef.current.delete(Number(parameter.parameter_id))
      setParameters((prev) => prev.map((item) => (
        item.parameter_id === parameter.parameter_id ? { ...item, value: res.new_value } : item
      )))
      const hwNote = res.hardware_applied
        ? ' (applied to physical camera)'
        : res.hardware_status === 'pending_agent_offline'
          ? ' (saved in DB; camera agent offline)'
          : res.hardware_error
            ? ` (saved in DB; hardware note: ${res.hardware_error})`
            : ''
      setSavedNotice(`${parameter.name} saved${hwNote}.`)
      const hist = await getCameraConfigurationHistory(selectedCamera.camera_id, 25).catch(() => null)
      if (hist) setHistoryRows(hist.history || [])
    } catch (err) {
      setError(err.message || `Unable to update ${parameter.name}.`)
    } finally {
      setSavingParameterId(null)
    }
  }

  function handleSelectSection(nextSection) {
    setError('')
    const path = nextSection === 'cameras' ? '/my-cameras' : `/${nextSection}`
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path)
    }
    if (nextSection === 'overview' || nextSection === 'cameras' || nextSection === 'settings') {
      cameraViewVersionRef.current += 1
      setSection(nextSection)
      if (nextSection !== 'settings') {
        void syncUserState({ silent: true })
      }
    } else if (nextSection === 'configuration') {
      if (selectedCamera) {
        setSection('configuration')
        void refreshSelectedCamera()
      } else {
        setSection('cameras')
        if (window.location.pathname !== '/my-cameras') {
          window.history.replaceState({}, '', '/my-cameras')
        }
        void syncUserState({ silent: true })
      }
    }
  }

  function formatValue(parameter) {
    const value = parameter.value
    const dataType =
      parameter.data_type ||
      parameter.configuration_schema?.data_type

    if (value === null || value === undefined || value === '') {
      return 'Not configured'
    }

    if (dataType === 'boolean') {
      return value === true || value === 'true' || value === 1
        ? 'Enabled'
        : 'Disabled'
    }

    return String(value)
  }

  function renderValue(parameter) {
    const dataType =
      parameter.data_type ||
      parameter.configuration_schema?.data_type

    if (dataType === 'boolean') {
      const enabled = formatValue(parameter) === 'Enabled'

      return (
        <span className={`cc-readonly-status ${enabled ? 'enabled' : 'disabled'}`}>
          {formatValue(parameter)}
        </span>
      )
    }

    return (
      <div className="cc-readonly-value">
        {formatValue(parameter)}
      </div>
    )
  }

  const userNavGroups = [
    {
      id: 'dashboard',
      label: 'DASHBOARD',
      items: [
        ['overview', 'Overview', LayoutDashboard],
      ],
    },
    {
      id: 'operations',
      label: 'OPERATIONS',
      items: [
        ['cameras', 'My Cameras', Camera],
        ['configuration', 'Camera Parameters', Sliders],
      ],
    },
    {
      id: 'administration',
      label: 'PREFERENCES',
      items: [
        ['settings', 'Settings', Settings],
      ],
    },
  ]
  const userNavItems = userNavGroups.flatMap((group) => group.items)

  const pageTitle =
    section === 'overview'
      ? 'Operations Overview'
      : section === 'cameras'
        ? 'My Cameras'
        : section === 'settings'
          ? 'Settings'
          : 'Camera Parameters'

  const wsBadge =
    wsStatus === 'connected' ? (
      <StatusIndicator tone="success" label="WS Connected" />
    ) : wsStatus === 'reconnecting' || wsStatus === 'connecting' ? (
      <StatusIndicator tone="warning" label="Reconnecting" />
    ) : wsStatus === 'unsupported' ? (
      <StatusIndicator tone="info" label="Live Sync" />
    ) : (
      <StatusIndicator tone="error" label="WS Disconnected" />
    )

  return (
    <AppShell
      brandTitle="Camera Control"
      brandSubtitle="Operations Console"
      breadcrumb="User Portal /"
      pageTitle={pageTitle}
      navItems={userNavItems}
      navGroups={userNavGroups}
      activeSection={section}
      onNavigate={handleSelectSection}
      session={session}
      roleLabel="Standard User"
      connectionBadge={wsBadge}
      onLogout={onLogout}
    >
          {wsStatus === 'disconnected' && session?.access_token && (
            <DisconnectedBanner
              label="Real-time WebSocket disconnected."
              detail="Reconnecting automatically; 3s REST sync fallback active."
            />
          )}
          {error && (
            <div className="admin-alert error">
              {error}
              <button onClick={() => setError('')}>×</button>
            </div>
          )}

          {loading ? (
            <div className="admin-loading">
              Loading your dashboard...
            </div>
          ) : (
            <>
              {section === 'overview' && (
                <>
                  <PageHeader
                    title="Operations Overview"
                    subtitle="View your assigned cameras and permitted configuration parameters."
                    actions={
                      <button
                        className="refresh-button"
                        onClick={() => syncUserState({ silent: false })}
                      >
                        Refresh
                      </button>
                    }
                  />

                  <div className="overview-grid">
                    <article className="overview-card">
                      <span>Total assigned cameras</span>
                      <strong>{cameras.length}</strong>
                    </article>

                    <article className="overview-card">
                      <span>Available cameras</span>
                      <strong>{availableCameras.length}</strong>
                    </article>

                    <article className="overview-card">
                      <span>Account access</span>
                      <strong className="status-value">
                        {availableCameras.some((c) => (c.permission_summary?.edit_count || 0) > 0)
                          ? 'View & Edit'
                          : 'View only'}
                      </strong>
                    </article>
                  </div>

                  <div className="cc-card">
                    <h2>My available cameras</h2>
                    <p>
                      Select a camera to view its permitted parameters.
                    </p>

                    <div className="cc-grid">
                      {availableCameras.map((camera) => (
                        <article
                          className="cc-choice cc-camera-card"
                          key={camera.assignment_id || camera.camera_id}
                        >
                          <strong>{camera.camera_name}</strong>
                          <small>Camera ID: {camera.camera_id}</small>

                          <StatusIndicator
                            tone={camera.is_online === false ? 'neutral' : 'success'}
                            label={camera.is_online === false ? 'Non-Stream' : 'Stream'}
                          />

                          <button
                            className="primary-action"
                            onClick={() => openCamera(camera)}
                          >
                            View parameters
                          </button>
                        </article>
                      ))}
                    </div>

                    {availableCameras.length === 0 && (
                      <p className="empty-message">
                        No cameras have been assigned to your account.
                      </p>
                    )}
                  </div>
                </>
              )}

              {section === 'cameras' && (
                <div className="cc-card">
                  <div className="cc-card-heading">
                    <div>
                      <h2>My Cameras</h2>
                      <p>
                        View your assigned cameras and their availability.
                      </p>
                    </div>

                    <button
                      className="refresh-button"
                      onClick={() => syncUserState({ silent: false })}
                    >
                      Refresh
                    </button>
                  </div>

                  <div className="cc-grid">
                    {cameras.map((camera) => (
                      <article
                        className="cc-choice cc-camera-card"
                        key={camera.assignment_id || camera.camera_id}
                      >
                        <strong>{camera.camera_name}</strong>
                        <small>Camera ID: {camera.camera_id}</small>

                        <StatusIndicator
                          tone={camera.status === 'allocated' ? 'success' : 'error'}
                          label={camera.status}
                        />

                        {camera.status === 'allocated' && (
                          <>
                            <StatusIndicator
                              tone={camera.is_online === false ? 'neutral' : 'success'}
                              label={camera.is_online === false ? 'Non-Stream' : 'Stream'}
                            />

                            <button
                              className="primary-action"
                              onClick={() => openCamera(camera)}
                            >
                              View parameters
                            </button>
                          </>
                        )}
                      </article>
                    ))}
                  </div>

                  {cameras.length === 0 && (
                    <p className="empty-message">
                      No cameras have been assigned to your account.
                    </p>
                  )}
                </div>
              )}

              {section === 'configuration' && (
                <div className="cc-card">
                  <div className="cc-card-heading">
                    <div>
                      <h2>
                        {selectedCamera?.camera_name || 'Camera Parameters'}
                      </h2>
                      <p>
                        View authorized stream health, telemetry, and parameters assigned to your account. Editable controls appear only when Super Admin grants Edit permission.
                      </p>
                    </div>

                    <div className="cc-row-actions">
                      <button
                        className="refresh-button"
                        onClick={refreshSelectedCamera}
                        disabled={parameterLoading}
                      >
                        Refresh
                      </button>
                      <button
                        className="refresh-button"
                        onClick={() => handleSelectSection('cameras')}
                      >
                        Back to cameras
                      </button>
                    </div>
                  </div>

                  {savedNotice && (
                    <div className="cc-permission-saved" role="status" aria-live="polite" style={{ marginBottom: 12 }}>
                      <strong>✓ Saved</strong> {savedNotice}
                    </div>
                  )}

                  {selectedCamera && (
                    <div style={{ marginBottom: 20 }}>
                      <AuthenticatedStreamView
                        cameraId={selectedCamera.camera_id}
                        cameraName={selectedCamera.camera_name}
                        isActive
                        isOnline={selectedCamera.is_online !== false}
                        token={session?.access_token || ''}
                        onStatusUpdate={setStreamLiveStatus}
                      />
                      <div className="ui-camera-meta-bar" style={{ marginTop: 10 }}>
                        <div className="ui-camera-meta-item">
                          <span>Stream Status</span>
                          <strong>{(streamLiveStatus?.is_online ?? selectedCamera.is_online) ? 'Stream' : 'Non-Stream'}</strong>
                        </div>
                        <div className="ui-camera-meta-item">
                          <span>Capture FPS</span>
                          <strong className="mono">{streamLiveStatus?.capture_fps ?? selectedCamera.stream_health?.capture_fps ?? '-'}</strong>
                        </div>
                        <div className="ui-camera-meta-item">
                          <span>Resolution</span>
                          <strong className="mono">{streamLiveStatus?.resolution ?? selectedCamera.stream_health?.resolution ?? '-'}</strong>
                        </div>
                        <div className="ui-camera-meta-item">
                          <span>Last Heartbeat</span>
                          <strong>{streamLiveStatus?.last_heartbeat_at || selectedCamera.last_heartbeat_at || '-'}</strong>
                        </div>
                      </div>
                    </div>
                  )}

                  {!selectedCamera ? (
                    <p className="empty-message">
                      Select a camera from My Cameras.
                    </p>
                  ) : parameterLoading ? (
                    <div className="admin-loading">
                      Loading permitted parameters...
                    </div>
                  ) : (
                    <>
                      {selectedCamera.is_online === false && (
                        <div className="admin-alert error" role="status" style={{ marginBottom: 12 }}>
                          Camera is currently in Non-Stream state. Saved parameter values remain viewable; hardware updates apply once the camera reconnects.
                        </div>
                      )}
                      {parameters.length === 0 ? (
                        <p className="empty-message">
                          No parameters are assigned to this camera,
                          or you do not have permission to view them.
                        </p>
                      ) : (
                        <div className="cc-configuration-list">
                          {parameters.map((parameter) => {
                            const dataType = parameter.data_type || parameter.configuration_schema?.data_type
                            const hw = parameter.hardware_support || {}
                            const unsupported = hw.reported && hw.supported === false
                            const canEdit = parameter.can_edit === true && !unsupported
                            const minVal = hw.min ?? parameter.validation_rules?.min
                            const maxVal = hw.max ?? parameter.validation_rules?.max
                            const stepVal = hw.step ?? parameter.validation_rules?.step ?? 1
                            return (
                              <article
                                className={`cc-config-row ${canEdit ? '' : 'cc-readonly-row'}`}
                                key={parameter.parameter_id}
                              >
                                <div className="cc-config-title">
                                  <strong>{parameter.name}</strong>
                                  <small>
                                    {parameter.description || parameter.key}
                                    {minVal != null && maxVal != null ? ` · Range: ${minVal} to ${maxVal}` : ''}
                                    {hw.discrete_values ? ` · Modes: ${hw.discrete_values.join(', ')}` : ''}
                                  </small>
                                  {unsupported && (
                                    <small style={{ color: 'var(--status-warning)' }}>Unsupported on this camera hardware</small>
                                  )}
                                </div>

                                <div className="cc-config-control">
                                  {!canEdit ? (
                                    renderValue(parameter)
                                  ) : dataType === 'boolean' ? (
                                    <select
                                      className="cc-input cc-select"
                                      value={String(parameter.value === true || parameter.value === 'true')}
                                      onChange={(e) => handleUserParamChange(parameter.parameter_id, e.target.value === 'true')}
                                    >
                                      <option value="true">Enabled</option>
                                      <option value="false">Disabled</option>
                                    </select>
                                  ) : (
                                    <input
                                      className="cc-input"
                                      type="number"
                                      min={minVal ?? undefined}
                                      max={maxVal ?? undefined}
                                      step={dataType === 'integer' ? (stepVal || 1) : 'any'}
                                      value={parameter.value ?? ''}
                                      onChange={(e) => handleUserParamChange(parameter.parameter_id, e.target.value)}
                                    />
                                  )}
                                </div>

                                {canEdit ? (
                                  <button
                                    type="button"
                                    className="primary-action"
                                    disabled={savingParameterId === parameter.parameter_id}
                                    onClick={() => saveUserParameter(parameter)}
                                  >
                                    {savingParameterId === parameter.parameter_id ? 'Saving...' : 'Save'}
                                  </button>
                                ) : (
                                  <span className="cc-view-only-label">
                                    {unsupported ? 'Unsupported' : 'View only'}
                                  </span>
                                )}
                              </article>
                            )
                          })}
                        </div>
                      )}

                      {historyRows.length > 0 && (
                        <div style={{ marginTop: 22 }}>
                          <h3>Parameter Change History</h3>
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
                    </>
                  )}
                </div>
              )}
              {section === 'settings' && (
                <SettingsSection session={session} roleLabel="Standard User" />
              )}
            </>
          )}
    </AppShell>
  )
}

export default UserDashboard
