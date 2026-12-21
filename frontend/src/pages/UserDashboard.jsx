import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, LayoutDashboard, Radio, Settings, Sliders, WifiOff } from 'lucide-react'
import { AppShell } from '../components/layout/AppShell'
import { Badge, DisconnectedBanner } from '../components/ui'
import { SettingsSection } from './sections/SettingsSection'
import { wsService } from '../services/wsService'
import {
  getMyCameras,
  getAssignedCameraParameters,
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
  const [loading, setLoading] = useState(true)
  const [parameterLoading, setParameterLoading] = useState(false)
  const [error, setError] = useState('')
  const [wsStatus, setWsStatus] = useState(() => wsService.getStatus())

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
            const paramResult = await getAssignedCameraParameters(targetCameraId)
            if (
              cameraViewVersionRef.current === viewVersion &&
              sectionRef.current === 'configuration' &&
              Number(selectedCameraRef.current?.camera_id) === Number(targetCameraId)
            ) {
              if (paramResult.is_online === false) {
                setSelectedCamera((prev) => (prev ? { ...prev, is_online: false } : prev))
                setParameters([])
              } else {
                setParameters(paramResult.parameters || [])
              }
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
      if (envelope.event === 'ws.reconnected' || envelope.event === 'camera.status') {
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
    setSelectedCamera(camera)
    setParameters([])
    setSection('configuration')
    setError('')
    setParameterLoading(true)

    try {
      const result = await getAssignedCameraParameters(camera.camera_id)
      if (cameraViewVersionRef.current !== viewVersion) return
      if (result.is_online === false) {
        setSelectedCamera((prev) => (prev ? { ...prev, is_online: false } : prev))
        setParameters([])
      } else {
        setSelectedCamera((prev) => (prev ? { ...prev, is_online: true } : prev))
        setParameters(result.parameters || [])
      }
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
    setError('')
    setParameterLoading(true)
    try {
      const result = await getAssignedCameraParameters(selectedCamera.camera_id)
      if (cameraViewVersionRef.current !== viewVersion) return
      if (result.is_online === false) {
        setSelectedCamera((prev) => (prev ? { ...prev, is_online: false } : prev))
        setParameters([])
      } else {
        setSelectedCamera((prev) => (prev ? { ...prev, is_online: true } : prev))
        setParameters(result.parameters || [])
      }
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
      id: 'workspace',
      label: 'CAMERAS & PARAMETERS',
      items: [
        ['overview', 'Overview', LayoutDashboard],
        ['cameras', 'My Cameras', Camera],
        ['configuration', 'Camera Parameters', Sliders],
      ],
    },
    {
      id: 'account',
      label: 'PREFERENCES',
      items: [
        ['settings', 'Settings', Settings],
      ],
    },
  ]
  const userNavItems = userNavGroups.flatMap((group) => group.items)

  const pageTitle =
    section === 'overview'
      ? 'Dashboard Overview'
      : section === 'cameras'
        ? 'My Cameras'
        : section === 'settings'
          ? 'Settings'
          : 'Camera Parameters'

  const wsBadge =
    wsStatus === 'connected' ? (
      <Badge tone="success" icon={Radio}>WS Connected</Badge>
    ) : wsStatus === 'reconnecting' || wsStatus === 'connecting' ? (
      <Badge tone="warning" icon={Radio}>Reconnecting</Badge>
    ) : wsStatus === 'unsupported' ? (
      <Badge tone="info" icon={Radio}>Live Sync</Badge>
    ) : (
      <Badge tone="error" icon={WifiOff}>WS Disconnected</Badge>
    )

  return (
    <AppShell
      brandTitle="Camera Control"
      brandSubtitle="User Portal"
      breadcrumb="My Account /"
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
                  <div className="welcome-section">
                    <div>
                      <h2>Welcome back, {session.username}!</h2>
                      <p>
                        View your assigned cameras and their permitted
                        configuration parameters.
                      </p>
                    </div>

                    <button
                      className="refresh-button"
                      onClick={() => syncUserState({ silent: false })}
                    >
                      Refresh
                    </button>
                  </div>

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
                        View only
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

                          <span
                            className={
                              camera.is_online === false
                                ? 'cc-status-inactive'
                                : 'cc-status-active'
                            }
                          >
                            {camera.is_online === false ? 'Camera is offline' : 'Online'}
                          </span>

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
                  {section === 'settings' && (
                <SettingsSection session={session} roleLabel="Standard User" />
              )}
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

                        <span
                          className={
                            camera.status === 'allocated'
                              ? 'cc-status-active'
                              : 'cc-status-inactive'
                          }
                        >
                          {camera.status}
                        </span>

                        {camera.status === 'allocated' && (
                          <>
                            <span
                              className={
                                camera.is_online === false
                                  ? 'cc-status-inactive'
                                  : 'cc-status-active'
                              }
                            >
                              {camera.is_online === false ? 'Camera is offline' : 'Online'}
                            </span>

                            <button
                              className="primary-action"
                              onClick={() => openCamera(camera)}
                            >
                              View parameters
                            </button>
                            {section === 'settings' && (
                <SettingsSection session={session} roleLabel="Standard User" />
              )}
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
                        You have view-only access. Editing and saving
                        camera parameters are not available.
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

                  {!selectedCamera ? (
                    <p className="empty-message">
                      Select a camera from My Cameras.
                    </p>
                  ) : parameterLoading ? (
                    <div className="admin-loading">
                      Loading permitted parameters...
                    </div>
                  ) : selectedCamera.is_online === false ? (
                    <div className="admin-alert error" role="status">
                      Camera is offline. Parameters are unavailable while {selectedCamera.camera_name} is offline.
                    </div>
                  ) : parameters.length === 0 ? (
                    <p className="empty-message">
                      No parameters are assigned to this camera,
                      or you do not have permission to view them.
                    </p>
                  ) : (
                    <div className="cc-configuration-list">
                      {parameters.map((parameter) => (
                        <article
                          className="cc-config-row cc-readonly-row"
                          key={parameter.parameter_id}
                        >
                          <div className="cc-config-title">
                            <strong>{parameter.name}</strong>
                            <small>
                              {parameter.description || parameter.key}
                            </small>
                          </div>

                          <div className="cc-config-control">
                            {renderValue(parameter)}
                          </div>

                          <span className="cc-view-only-label">
                            View only
                          </span>
                        </article>
                      ))}
                    </div>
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
