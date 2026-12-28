import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, LayoutDashboard, Settings, Sliders, Video } from 'lucide-react'
import { AppShell } from '../components/layout/AppShell'
import { AuthenticatedStreamView } from '../components/camera/AuthenticatedStreamView'
import { CameraParameterControls } from '../components/camera/CameraParameterControls'
import { useAllCameraStreams } from '../context/CameraStreamContext'
import { STREAM_STATES } from '../services/cameraStreamManager'
import { DisconnectedBanner, PageHeader, StatusIndicator } from '../components/ui'
import { SettingsSection } from './sections/SettingsSection'
import { wsService } from '../services/wsService'
import {
  getMyCameras,
  getAssignedCameraParameters,
  updateAssignedCameraParameter,
  updateAssignedCameraResolution,
  resetAssignedCameraParameterOverride,
  getCameraConfigurationHistory,
} from '../services/apiService'
import '../styles/parameter-management.css'
import '../styles/user-portal.css'

const LIVE_SYNC_INTERVAL_MS = 3000
const SLIDER_DEBOUNCE_MS = 350
const USER_SECTIONS = new Set(['overview', 'cameras', 'configuration', 'settings'])

function readUserSectionFromUrl() {
  const seg = window.location.pathname.replace(/^\/+|\/+$/g, '')
  if (seg === 'my-cameras') return 'cameras'
  if (USER_SECTIONS.has(seg)) return seg
  return 'overview'
}

function formatSourceType(sourceType) {
  const s = String(sourceType || 'usb').toLowerCase()
  if (s === 'integrated') return 'Integrated'
  if (s === 'ip_onvif') return 'IP / ONVIF'
  if (s === 'ip_rtsp') return 'IP / RTSP'
  return 'USB'
}

function formatHeartbeat(ts) {
  if (!ts) return 'Never'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return String(ts)
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function isCameraTrulyOnline(camera, liveStatus = null) {
  const hb = liveStatus?.last_heartbeat_at ?? camera?.last_heartbeat_at
  const onlineFlag = liveStatus?.is_online ?? camera?.is_online
  if (onlineFlag !== true) return false
  // Legacy non-relay cameras in tests may omit last_heartbeat_at; relay cameras require a real heartbeat.
  if (camera?.transport_mode === 'relay') {
    return Boolean(hb)
  }
  return true
}

function UserDashboard({ session, onLogout }) {
  const streamMap = useAllCameraStreams()
  const [section, setSection] = useState(readUserSectionFromUrl)
  const [cameras, setCameras] = useState([])
  const [selectedCamera, setSelectedCamera] = useState(null)
  const [parameters, setParameters] = useState([])
  const [historyRows, setHistoryRows] = useState([])
  const [paramStates, setParamStates] = useState({})
  const [loading, setLoading] = useState(true)
  const [parameterLoading, setParameterLoading] = useState(false)
  const [error, setError] = useState('')
  const [wsStatus, setWsStatus] = useState(() => wsService.getStatus())

  const sectionRef = useRef(section)
  const selectedCameraRef = useRef(selectedCamera)
  const syncInFlightRef = useRef(false)
  const cameraViewVersionRef = useRef(0)
  const confirmedValuesRef = useRef(new Map()) // paramKeyOrId -> confirmed server value
  const debounceTimersRef = useRef(new Map()) // parameterId -> timeoutId
  const pendingParamIdsRef = useRef(new Set())
  const paramSeqRef = useRef(new Map()) // key -> monotonic request seq
  const deletedCameraIdsRef = useRef(new Set())
  const camerasRef = useRef(cameras)

  sectionRef.current = section
  selectedCameraRef.current = selectedCamera
  camerasRef.current = cameras

  const clearPendingTimers = useCallback(() => {
    for (const timer of debounceTimersRef.current.values()) {
      window.clearTimeout(timer)
    }
    debounceTimersRef.current.clear()
    pendingParamIdsRef.current.clear()
  }, [])

  const setConfirmedFromList = useCallback((paramList) => {
    const nextMap = new Map()
    for (const p of paramList || []) {
      nextMap.set(String(p.parameter_id), p.value)
      nextMap.set(p.key, p.value)
    }
    confirmedValuesRef.current = nextMap
  }, [])

  const clearRevokedCamera = useCallback((cameraName, noticeMessage) => {
    cameraViewVersionRef.current += 1
    clearPendingTimers()
    setSelectedCamera(null)
    setParameters([])
    setHistoryRows([])
    setParamStates({})
    if (sectionRef.current === 'configuration') {
      setSection('cameras')
    }
    setError(
      noticeMessage ||
      `${cameraName || 'Selected camera'} is no longer available or has been blocked.`
    )
  }, [clearPendingTimers])

  const loadCameraParameters = useCallback(async (camera, { silent = false } = {}) => {
    if (!camera) return
    const targetCameraId = Number(camera.camera_id)
    const viewVersion = cameraViewVersionRef.current
    if (!silent) {
      setParameterLoading(true)
    }
    try {
      const [paramResult, hist] = await Promise.all([
        getAssignedCameraParameters(targetCameraId, { includeOffline: true }),
        silent
          ? Promise.resolve(null)
          : getCameraConfigurationHistory(targetCameraId, 25).catch(() => ({ history: [] })),
      ])
      if (
        cameraViewVersionRef.current !== viewVersion ||
        Number(selectedCameraRef.current?.camera_id) !== targetCameraId
      ) {
        return
      }
      const nextOnline = Boolean(paramResult.is_online)
      const nextCaps = paramResult.hardware_capabilities || camera.hardware_capabilities || {}
      setSelectedCamera((prev) => (
        prev && Number(prev.camera_id) === targetCameraId
          ? { ...prev, is_online: nextOnline, hardware_capabilities: nextCaps }
          : prev
      ))
      const incoming = paramResult.parameters || []
      setParameters((prev) => {
        if (!silent || pendingParamIdsRef.current.size === 0) {
          setConfirmedFromList(incoming)
          return incoming
        }
        const prevById = new Map(prev.map((p) => [Number(p.parameter_id), p]))
        const updatedMap = new Map(confirmedValuesRef.current)
        const merged = incoming.map((p) => {
          const pid = Number(p.parameter_id)
          updatedMap.set(String(pid), p.value)
          updatedMap.set(p.key, p.value)
          if (pendingParamIdsRef.current.has(pid) && prevById.has(pid)) {
            return { ...p, value: prevById.get(pid).value }
          }
          return p
        })
        confirmedValuesRef.current = updatedMap
        return merged
      })
      if (hist) setHistoryRows(hist.history || [])
      if (silent) setError('')
    } catch (paramErr) {
      if (
        cameraViewVersionRef.current !== viewVersion ||
        Number(selectedCameraRef.current?.camera_id) !== targetCameraId
      ) {
        return
      }
      if (paramErr.status === 403 || paramErr.status === 404) {
        clearRevokedCamera(camera.camera_name, paramErr.message, targetCameraId)
        const refreshed = await getMyCameras().catch(() => null)
        if (refreshed) {
          const list = (refreshed.cameras || refreshed.assignments || []).filter(
            (c) => !deletedCameraIdsRef.current.has(Number(c.camera_id))
          )
          setCameras(list)
        }
      } else if (!silent) {
        setParameters([])
        setError(paramErr.message || 'Unable to load camera parameters.')
      }
    } finally {
      if (!silent && cameraViewVersionRef.current === viewVersion) {
        setParameterLoading(false)
      }
    }
  }, [clearRevokedCamera, setConfirmedFromList])

  const syncUserState = useCallback(async ({ silent = false } = {}) => {
    if (syncInFlightRef.current) return
    syncInFlightRef.current = true
    if (!silent) {
      setLoading(true)
      setError('')
    }

    try {
      const result = await getMyCameras()
      const nextCameras = (result.cameras || result.assignments || []).filter(
        (c) => !deletedCameraIdsRef.current.has(Number(c.camera_id))
      )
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
            `${activeSelected.camera_name} was blocked or unassigned and is no longer accessible.`,
            activeSelected.camera_id
          )
          return
        }

        setSelectedCamera((prev) => (
          prev && Number(prev.camera_id) === Number(stillAllocated.camera_id)
            ? {
                ...stillAllocated,
                hardware_capabilities:
                  Object.keys(stillAllocated.hardware_capabilities || {}).length > 0
                    ? stillAllocated.hardware_capabilities
                    : prev.hardware_capabilities,
              }
            : stillAllocated
        ))

        if (sectionRef.current === 'configuration' || sectionRef.current === 'cameras') {
          if (stillAllocated.is_online === false) {
            setParameters([])
            if (silent) setError('')
            return
          }
          await loadCameraParameters(stillAllocated, { silent })
        }
      } else if (sectionRef.current === 'configuration') {
        const firstAlloc = nextCameras.find((cam) => cam.status === 'allocated')
        if (firstAlloc) {
          cameraViewVersionRef.current += 1
          setSelectedCamera(firstAlloc)
          await loadCameraParameters(firstAlloc, { silent: false })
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
  }, [clearRevokedCamera, loadCameraParameters])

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
      const ev = envelope?.event
      const data = envelope?.data || {}

      if (ev === 'camera.deleted' && data.camera_id !== undefined) {
        const delId = Number(data.camera_id)
        deletedCameraIdsRef.current.add(delId)
        setCameras((prev) => prev.filter((c) => Number(c.camera_id) !== delId))
        if (Number(selectedCameraRef.current?.camera_id) === delId) {
          clearRevokedCamera(data.camera_name || `Camera ${delId}`, 'This camera was removed by Super Admin.')
        }
        return
      }

      if (ev === 'parameter.user_updated' && data.camera_id !== undefined) {
        const camId = Number(data.camera_id)
        if (Number(selectedCameraRef.current?.camera_id) === camId && data.parameter_id !== undefined) {
          const pid = Number(data.parameter_id)
          if (!pendingParamIdsRef.current.has(pid)) {
            confirmedValuesRef.current.set(String(pid), data.new_value)
            if (data.parameter_key) confirmedValuesRef.current.set(data.parameter_key, data.new_value)
            setParameters((prev) => prev.map((p) => (
              Number(p.parameter_id) === pid
                ? { ...p, value: data.new_value, is_overridden: Boolean(data.is_overridden) }
                : p
            )))
          }
        }
        return
      }

      if (ev === 'parameter.updated' && data.camera_id !== undefined) {
        const camId = Number(data.camera_id)
        if (Number(selectedCameraRef.current?.camera_id) === camId && data.parameter_id !== undefined) {
          const pid = Number(data.parameter_id)
          if (!pendingParamIdsRef.current.has(pid)) {
            setParameters((prev) => prev.map((p) => {
              if (Number(p.parameter_id) !== pid) return p
              // Preserve existing user-specific overrides when camera defaults change!
              if (p.is_overridden) {
                return { ...p, camera_default_value: data.new_value }
              }
              confirmedValuesRef.current.set(String(pid), data.new_value)
              if (data.parameter_key) confirmedValuesRef.current.set(data.parameter_key, data.new_value)
              return { ...p, value: data.new_value, camera_default_value: data.new_value }
            }))
          }
        }
        return
      }

      if (
        (ev === 'camera.stream.started' || ev === 'camera.stream.stopped') &&
        data.camera_id !== undefined
      ) {
        const camId = Number(data.camera_id)
        const started = ev === 'camera.stream.started'
        setCameras((prev) => prev.map((c) => (
          Number(c.camera_id) === camId
            ? {
                ...c,
                stream_started_by_admin: started,
                is_online: data.is_online ?? c.is_online,
                stream_health: c.stream_health
                  ? { ...c.stream_health, stream_started_by_admin: started, streaming: started }
                  : c.stream_health,
              }
            : c
        )))
        setSelectedCamera((prev) => (
          prev && Number(prev.camera_id) === camId
            ? { ...prev, stream_started_by_admin: started, is_online: data.is_online ?? prev.is_online }
            : prev
        ))
        return
      }

      if (
        ev === 'ws.reconnected' ||
        ev === 'camera.status' ||
        ev === 'camera.created' ||
        ev === 'camera.updated' ||
        ev === 'camera.assignment_changed' ||
        ev === 'parameter.assignment_changed' ||
        ev === 'camera.permissions_updated'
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
      clearPendingTimers()
      window.clearInterval(timerId)
      window.removeEventListener('focus', triggerSilentSync)
      document.removeEventListener('visibilitychange', triggerSilentSync)
      window.removeEventListener('popstate', onPopState)
    }
  }, [syncUserState, session?.access_token, clearPendingTimers, clearRevokedCamera])

  const selectCameraInline = useCallback((camera, { openDedicated = false } = {}) => {
    cameraViewVersionRef.current += 1
    clearPendingTimers()
    setSelectedCamera(camera)
    setParameters([])
    setHistoryRows([])
    setParamStates({})
    setError('')
    if (openDedicated) {
      setSection('configuration')
      if (window.location.pathname !== '/configuration') {
        window.history.pushState({}, '', '/configuration')
      }
    } else if (sectionRef.current === 'overview') {
      setSection('cameras')
      if (window.location.pathname !== '/my-cameras') {
        window.history.pushState({}, '', '/my-cameras')
      }
    }
    void loadCameraParameters(camera, { silent: false })
  }, [clearPendingTimers, loadCameraParameters])

  const refreshSelectedCamera = useCallback(async () => {
    if (!selectedCameraRef.current) return
    cameraViewVersionRef.current += 1
    clearPendingTimers()
    setParamStates({})
    setError('')
    await loadCameraParameters(selectedCameraRef.current, { silent: false })
  }, [clearPendingTimers, loadCameraParameters])

  const commitParameter = useCallback(async (parameter, targetValue) => {
    const activeCam = selectedCameraRef.current
    if (!activeCam) return
    const pid = Number(parameter.parameter_id)
    const stateKey = String(pid)
    const seq = (paramSeqRef.current.get(stateKey) || 0) + 1
    paramSeqRef.current.set(stateKey, seq)
    pendingParamIdsRef.current.add(pid)
    setParamStates((prev) => ({
      ...prev,
      [stateKey]: { status: 'pending', error: '', retryValue: targetValue },
    }))
    try {
      const res = await updateAssignedCameraParameter(activeCam.camera_id, pid, targetValue)
      if (paramSeqRef.current.get(stateKey) !== seq) return
      const confirmed = res.confirmed_value !== undefined ? res.confirmed_value : res.new_value
      confirmedValuesRef.current.set(stateKey, confirmed)
      confirmedValuesRef.current.set(parameter.key, confirmed)
      pendingParamIdsRef.current.delete(pid)
      setParameters((prev) => prev.map((item) => (
        Number(item.parameter_id) === pid
          ? {
              ...item,
              value: confirmed,
              is_overridden: res.is_overridden !== undefined ? Boolean(res.is_overridden) : item.is_overridden,
              camera_default_value: res.camera_default_value !== undefined ? res.camera_default_value : item.camera_default_value,
            }
          : item
      )))
      setParamStates((prev) => ({
        ...prev,
        [stateKey]: { status: 'applied', error: '', ts: Date.now() },
      }))
      const hist = await getCameraConfigurationHistory(activeCam.camera_id, 25).catch(() => null)
      if (hist && Number(selectedCameraRef.current?.camera_id) === Number(activeCam.camera_id)) {
        setHistoryRows(hist.history || [])
      }
    } catch (err) {
      if (paramSeqRef.current.get(stateKey) !== seq) return
      pendingParamIdsRef.current.delete(pid)
      // Restore the last confirmed hardware value cleanly on failure
      const prevConfirmed = err?.data?.confirmed_value !== undefined
        ? err.data.confirmed_value
        : confirmedValuesRef.current.get(stateKey)
      if (prevConfirmed !== undefined) {
        setParameters((prev) => prev.map((item) => (
          Number(item.parameter_id) === pid ? { ...item, value: prevConfirmed } : item
        )))
      }
      setParamStates((prev) => ({
        ...prev,
        [stateKey]: {
          status: 'failed',
          error: err.message || 'Hardware rejected parameter change',
          retryValue: targetValue,
        },
      }))
    }
  }, [])

  const handleSliderChange = useCallback((parameter, nextValue) => {
    const pid = Number(parameter.parameter_id)
    const stateKey = String(pid)
    pendingParamIdsRef.current.add(pid)
    // Optimistically move slider thumb while debouncing hardware write
    setParameters((prev) => prev.map((item) => (
      Number(item.parameter_id) === pid ? { ...item, value: nextValue } : item
    )))
    setParamStates((prev) => ({
      ...prev,
      [stateKey]: { status: 'pending', error: '', retryValue: nextValue },
    }))
    const prevTimer = debounceTimersRef.current.get(pid)
    if (prevTimer) window.clearTimeout(prevTimer)
    const timerId = window.setTimeout(() => {
      debounceTimersRef.current.delete(pid)
      void commitParameter(parameter, nextValue)
    }, SLIDER_DEBOUNCE_MS)
    debounceTimersRef.current.set(pid, timerId)
  }, [commitParameter])

  const handleToggleChange = useCallback((parameter, nextBool) => {
    const pid = Number(parameter.parameter_id)
    setParameters((prev) => prev.map((item) => (
      Number(item.parameter_id) === pid ? { ...item, value: nextBool } : item
    )))
    void commitParameter(parameter, Boolean(nextBool))
  }, [commitParameter])

  const handleResolutionChange = useCallback(async (width, height, widthParam, heightParam) => {
    const activeCam = selectedCameraRef.current
    if (!activeCam) return
    const wId = Number(widthParam.parameter_id)
    const hId = Number(heightParam.parameter_id)
    const seq = (paramSeqRef.current.get('resolution') || 0) + 1
    paramSeqRef.current.set('resolution', seq)
    pendingParamIdsRef.current.add(wId)
    pendingParamIdsRef.current.add(hId)
    setParamStates((prev) => ({
      ...prev,
      resolution: { status: 'pending', error: '', retryValue: { width, height } },
    }))
    try {
      const res = await updateAssignedCameraResolution(activeCam.camera_id, width, height)
      if (paramSeqRef.current.get('resolution') !== seq) return
      const cw = Number(res.width)
      const ch = Number(res.height)
      confirmedValuesRef.current.set(String(wId), cw)
      confirmedValuesRef.current.set(String(hId), ch)
      confirmedValuesRef.current.set('resolution_width', cw)
      confirmedValuesRef.current.set('resolution_height', ch)
      pendingParamIdsRef.current.delete(wId)
      pendingParamIdsRef.current.delete(hId)
      setParameters((prev) => prev.map((item) => {
        if (Number(item.parameter_id) === wId) return { ...item, value: cw }
        if (Number(item.parameter_id) === hId) return { ...item, value: ch }
        return item
      }))
      setParamStates((prev) => ({
        ...prev,
        resolution: { status: 'applied', error: '', ts: Date.now() },
      }))
      const hist = await getCameraConfigurationHistory(activeCam.camera_id, 25).catch(() => null)
      if (hist && Number(selectedCameraRef.current?.camera_id) === Number(activeCam.camera_id)) {
        setHistoryRows(hist.history || [])
      }
    } catch (err) {
      if (paramSeqRef.current.get('resolution') !== seq) return
      pendingParamIdsRef.current.delete(wId)
      pendingParamIdsRef.current.delete(hId)
      setParamStates((prev) => ({
        ...prev,
        resolution: {
          status: 'failed',
          error: err.message || `Hardware rejected ${width}x${height}`,
          retryValue: { width, height },
        },
      }))
    }
  }, [])

  const handleResetOverride = useCallback(async (parameter) => {
    const activeCam = selectedCameraRef.current
    if (!activeCam) return
    const pid = Number(parameter.parameter_id)
    const stateKey = String(pid)
    setParamStates((prev) => ({
      ...prev,
      [stateKey]: { status: 'pending', error: '' },
    }))
    try {
      const res = await resetAssignedCameraParameterOverride(activeCam.camera_id, pid)
      confirmedValuesRef.current.set(stateKey, res.value)
      confirmedValuesRef.current.set(parameter.key, res.value)
      setParameters((prev) => prev.map((item) => (
        Number(item.parameter_id) === pid
          ? { ...item, value: res.value, camera_default_value: res.camera_default_value, is_overridden: false }
          : item
      )))
      setParamStates((prev) => ({
        ...prev,
        [stateKey]: { status: 'applied', error: '', ts: Date.now() },
      }))
    } catch (err) {
      setParamStates((prev) => ({
        ...prev,
        [stateKey]: { status: 'failed', error: err.message || 'Unable to reset override' },
      }))
    }
  }, [])

  const handleSelectSection = useCallback((nextSection) => {
    setError('')
    const path = nextSection === 'cameras' ? '/my-cameras' : `/${nextSection}`
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path)
    }
    setSection(nextSection)
    if (nextSection === 'configuration') {
      if (selectedCameraRef.current) {
        void loadCameraParameters(selectedCameraRef.current, { silent: false })
      } else {
        const firstAlloc = camerasRef.current.find((c) => c.status === 'allocated')
        if (firstAlloc) {
          selectCameraInline(firstAlloc, { openDedicated: true })
        } else {
          void syncUserState({ silent: true })
        }
      }
    } else if (nextSection !== 'settings') {
      void syncUserState({ silent: true })
    }
  }, [loadCameraParameters, selectCameraInline, syncUserState])

  const availableCameras = cameras.filter((camera) => camera.status === 'allocated')

  const userNavGroups = [
    {
      id: 'dashboard',
      label: 'DASHBOARD',
      items: [['overview', 'Overview', LayoutDashboard]],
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
      items: [['settings', 'Settings', Settings]],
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

  const isAdminStreaming = (camera) => {
    const entry = streamMap[Number(camera?.camera_id)]
    if (entry?.streamStartedByAdmin) return true
    return Boolean(camera?.stream_started_by_admin || camera?.stream_health?.stream_started_by_admin)
  }

  const renderCameraCard = (camera) => {
    const camId = Number(camera.camera_id)
    const isSelected = Number(selectedCamera?.camera_id) === camId
    const entry = streamMap[camId] || null
    const online = Boolean(entry?.cameraOnline ?? isCameraTrulyOnline(camera))
    const adminStreamActive = isAdminStreaming(camera)
    const isActuallyLive = entry?.lifecycleState === STREAM_STATES.STREAMING
    const fps = entry?.actualFps ?? camera.stream_health?.capture_fps
    const resText = entry?.resolution || camera.stream_health?.resolution || '-'
    const hbRaw = entry?.lastHeartbeatAt || camera.last_heartbeat_at
    const editCount = camera.permission_summary?.edit_count || 0
    const viewCount = camera.permission_summary?.view_count || 0

    return (
      <article
        className={`up-camera-card ${isSelected ? 'selected' : ''}`}
        key={camera.assignment_id || camId}
        data-testid={`user-camera-card-${camId}`}
      >
        <div className="up-camera-preview">
          {adminStreamActive ? (
            <AuthenticatedStreamView
              cameraId={camId}
              cameraName={camera.camera_name}
              isActive
              isOnline={online}
              token={session?.access_token || ''}
            />
          ) : (
            <div className="up-preview-standby">
              <Video size={24} aria-hidden="true" />
              <span>Waiting for Super Admin to start stream</span>
            </div>
          )}
        </div>

        <div className="up-camera-body">
          <div className="up-camera-top">
            <div className="up-camera-title">
              <strong>{camera.camera_name}</strong>
              <small>Camera ID: {camId} · {formatSourceType(camera.source_type)}</small>
            </div>
            <span className="up-chip">{camera.status}</span>
          </div>

          <div className="up-badge-row">
            <span className={`up-chip ${online ? 'online' : 'offline'}`}>
              {online ? 'Online' : 'Offline'}
            </span>
            <span className={`up-chip ${isActuallyLive ? 'stream' : (adminStreamActive ? 'pending' : '')}`}>
              {isActuallyLive ? 'Streaming' : (adminStreamActive ? (entry?.lifecycleState || 'Starting') : 'Non-Stream')}
            </span>
            <span className="up-chip">
              {editCount > 0 ? `${editCount} Edit · ${viewCount} View` : `${viewCount} View`}
            </span>
          </div>

          <div className="up-telemetry-grid">
            <div className="up-telemetry-item">
              <span>FPS</span>
              <strong className="mono">{fps !== null && fps !== undefined ? `${fps} fps` : '-'}</strong>
            </div>
            <div className="up-telemetry-item">
              <span>Resolution</span>
              <strong className="mono">{resText}</strong>
            </div>
            <div className="up-telemetry-item" style={{ gridColumn: '1 / -1' }}>
              <span>Last Heartbeat</span>
              <strong>{formatHeartbeat(hbRaw)}</strong>
            </div>
          </div>

          {camera.status === 'allocated' && (
            <div className="up-card-actions">
              <button
                type="button"
                className={`up-btn ${isSelected ? 'active' : ''}`}
                onClick={() => selectCameraInline(camera, { openDedicated: false })}
              >
                {isSelected ? 'Selected' : 'Select Camera'}
              </button>
              <button
                type="button"
                className="up-btn primary"
                onClick={() => selectCameraInline(camera, { openDedicated: true })}
              >
                View parameters
              </button>
            </div>
          )}
        </div>
      </article>
    )
  }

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
          <button type="button" onClick={() => setError('')}>×</button>
        </div>
      )}

      {loading ? (
        <div className="admin-loading">Loading your dashboard...</div>
      ) : (
        <>
          {section === 'overview' && (
            <>
              <PageHeader
                title="Operations Overview"
                subtitle="Monitor your assigned cameras and control permitted hardware parameters."
                actions={
                  <button type="button" className="refresh-button" onClick={() => syncUserState({ silent: false })}>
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
                <div className="cc-card-heading">
                  <div>
                    <h2>My available cameras</h2>
                    <p>Select a camera to view or tune its permitted hardware parameters.</p>
                  </div>
                  <button type="button" className="up-btn" onClick={() => handleSelectSection('cameras')}>
                    Open My Cameras
                  </button>
                </div>

                <div className="up-camera-grid">
                  {availableCameras.map(renderCameraCard)}
                </div>

                {availableCameras.length === 0 && (
                  <p className="empty-message">No cameras have been assigned to your account.</p>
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
                    Click <strong>Select Camera</strong> to inspect and tune its permitted parameters below.
                  </p>
                </div>
                <button type="button" className="refresh-button" onClick={() => syncUserState({ silent: false })}>
                  Refresh
                </button>
              </div>

              {cameras.length === 0 ? (
                <p className="empty-message">No cameras have been assigned to your account.</p>
              ) : (
                <div className="up-camera-grid">
                  {cameras.map(renderCameraCard)}
                </div>
              )}

              {selectedCamera && (
                <CameraParameterControls
                  camera={selectedCamera}
                  parameters={parameters}
                  historyRows={historyRows}
                  loading={parameterLoading}
                  paramStates={paramStates}
                  onSliderChange={handleSliderChange}
                  onToggleChange={handleToggleChange}
                  onResolutionChange={handleResolutionChange}
                  onResetOverride={handleResetOverride}
                  onRetry={commitParameter}
                  onRefresh={refreshSelectedCamera}
                  offlineNotice={
                    selectedCamera.is_online === false
                      ? 'Camera is currently in Non-Stream state. Hardware updates are paused until the camera reconnects.'
                      : ''
                  }
                />
              )}
            </div>
          )}

          {section === 'configuration' && (
            <div className="cc-card">
              <div className="up-workspace-toolbar">
                <div className="up-camera-selector">
                  <label htmlFor="user-param-camera-select">Selected Camera</label>
                  <select
                    id="user-param-camera-select"
                    className="cc-input cc-select"
                    value={selectedCamera?.camera_id ?? ''}
                    onChange={(e) => {
                      const chosen = availableCameras.find((c) => Number(c.camera_id) === Number(e.target.value))
                      if (chosen) selectCameraInline(chosen, { openDedicated: false })
                    }}
                  >
                    {availableCameras.length === 0 && <option value="">No cameras assigned</option>}
                    {availableCameras.map((c) => (
                      <option key={c.camera_id} value={c.camera_id}>
                        {c.camera_name} (ID {c.camera_id} · {formatSourceType(c.source_type)})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="cc-row-actions">
                  <button
                    type="button"
                    className="refresh-button"
                    onClick={refreshSelectedCamera}
                    disabled={parameterLoading || !selectedCamera}
                  >
                    Refresh
                  </button>
                  <button
                    type="button"
                    className="up-btn"
                    onClick={() => handleSelectSection('cameras')}
                  >
                    Back to My Cameras
                  </button>
                </div>
              </div>

              {!selectedCamera ? (
                <p className="empty-message">No cameras have been assigned to your account.</p>
              ) : (
                <div className="up-workspace-split">
                  <div>
                    <div className="up-camera-preview" style={{ borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-subtle)' }}>
                      {isAdminStreaming(selectedCamera) ? (
                        <AuthenticatedStreamView
                          cameraId={selectedCamera.camera_id}
                          cameraName={selectedCamera.camera_name}
                          isActive
                          isOnline={isCameraTrulyOnline(selectedCamera)}
                          token={session?.access_token || ''}
                        />
                      ) : (
                        <div className="up-preview-standby">
                          <Video size={26} aria-hidden="true" />
                          <span>Waiting for Super Admin to start stream</span>
                        </div>
                      )}
                    </div>

                    <div className="ui-camera-meta-bar" style={{ marginTop: 10 }}>
                      <div className="ui-camera-meta-item">
                        <span>Status</span>
                        <strong>{isCameraTrulyOnline(selectedCamera) ? 'Online' : 'Offline'}</strong>
                      </div>
                      <div className="ui-camera-meta-item">
                        <span>Stream</span>
                        <strong>{isAdminStreaming(selectedCamera) ? 'Stream Live' : 'Non-Stream'}</strong>
                      </div>
                      <div className="ui-camera-meta-item">
                        <span>Capture FPS</span>
                        <strong className="mono">{selectedCamera.stream_health?.capture_fps ?? '-'}</strong>
                      </div>
                      <div className="ui-camera-meta-item">
                        <span>Resolution</span>
                        <strong className="mono">{selectedCamera.stream_health?.resolution ?? '-'}</strong>
                      </div>
                      <div className="ui-camera-meta-item">
                        <span>Last Heartbeat</span>
                        <strong>{formatHeartbeat(selectedCamera.last_heartbeat_at)}</strong>
                      </div>
                    </div>
                  </div>

                  <CameraParameterControls
                    standalone
                    camera={selectedCamera}
                    parameters={parameters}
                    historyRows={historyRows}
                    loading={parameterLoading}
                    paramStates={paramStates}
                    onSliderChange={handleSliderChange}
                    onToggleChange={handleToggleChange}
                    onResolutionChange={handleResolutionChange}
                    onResetOverride={handleResetOverride}
                    onRetry={commitParameter}
                    offlineNotice={
                      selectedCamera.is_online === false
                        ? 'Camera is currently in Non-Stream state. Hardware updates are paused until the camera reconnects.'
                        : ''
                    }
                  />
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
