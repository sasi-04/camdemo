import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppShell } from '../components/layout/AppShell'
import { useAllCameraStreams } from '../context/CameraStreamContext'
import { usePreferences } from '../context/PreferencesContext'
import { DisconnectedBanner, StatusIndicator } from '../components/ui'
import { validatePasswordPolicy } from '../config/passwordPolicy'
import { wsService } from '../services/wsService'
import {
  changeInspectorPassword,
  getAssignedCameraParameters,
  getCameraConfigurationHistory,
  getInspectorHistory,
  getInspectorOverview,
  getInspectorProcessingResults,
  getMyCameras,
  resetAssignedCameraParameterOverride,
  updateAssignedCameraParameter,
  updateAssignedCameraResolution,
} from '../services/apiService'
import {
  INSPECTOR_NAV_GROUPS,
  enrichInspectorCameras,
  getInspectorPageTitle,
  resolveInspectorSection,
  sortCamerasFedsFirst,
} from './inspector/inspectorHelpers'
import { InspectorOverviewView } from './inspector/InspectorOverviewView'
import { InspectorRoutesView } from './inspector/InspectorRoutesView'
import { InspectorBusesView } from './inspector/InspectorBusesView'
import { InspectorCamerasView } from './inspector/InspectorCamerasView'
import { InspectorFedsStatusView } from './inspector/InspectorFedsStatusView'
import { InspectorReportsView } from './inspector/InspectorReportsView'
import { InspectorProfileView } from './inspector/InspectorProfileView'
import '../styles/parameter-management.css'
import '../styles/user-portal.css'

const LIVE_SYNC_INTERVAL_MS = 3000
const SLIDER_DEBOUNCE_MS = 350

function UserDashboard({ session, onLogout }) {
  const { formatTimestamp } = usePreferences()
  const streamMap = useAllCameraStreams()
  const [routeState, setRouteState] = useState(() => resolveInspectorSection(window.location.pathname))
  const [cameras, setCameras] = useState([])
  const [selectedCamera, setSelectedCamera] = useState(null)
  const [parameters, setParameters] = useState([])
  const [historyRows, setHistoryRows] = useState([])
  const [paramStates, setParamStates] = useState({})
  const [loading, setLoading] = useState(true)
  const [parameterLoading, setParameterLoading] = useState(false)
  const [error, setError] = useState('')
  const [wsStatus, setWsStatus] = useState(() => wsService.getStatus())
  const [fleetOverview, setFleetOverview] = useState(null)
  const [inspectorHistory, setInspectorHistory] = useState([])
  const [processingResults, setProcessingResults] = useState([])
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [pwBusy, setPwBusy] = useState(false)
  const [pwNotice, setPwNotice] = useState({ type: '', text: '' })
  const [drillRoutePk, setDrillRoutePk] = useState(null)
  const [drillBusPk, setDrillBusPk] = useState(null)

  const section = routeState.section
  const cameraView = routeState.cameraView

  const routeRef = useRef(routeState)
  const selectedCameraRef = useRef(selectedCamera)
  const syncInFlightRef = useRef(false)
  const cameraViewVersionRef = useRef(0)
  const confirmedValuesRef = useRef(new Map())
  const debounceTimersRef = useRef(new Map())
  const pendingParamIdsRef = useRef(new Set())
  const paramSeqRef = useRef(new Map())
  const deletedCameraIdsRef = useRef(new Set())
  const camerasRef = useRef(cameras)

  routeRef.current = routeState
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
    if (routeRef.current.section === 'cameras' && routeRef.current.cameraView === 'parameters') {
      setRouteState({ section: 'cameras', cameraView: 'grid' })
    }
    setError(
      noticeMessage ||
      `${cameraName || 'Selected camera'} is no longer available or has been blocked.`,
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
            (c) => !deletedCameraIdsRef.current.has(Number(c.camera_id)),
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
        (c) => !deletedCameraIdsRef.current.has(Number(c.camera_id)),
      )
      setCameras(nextCameras)
      const curSection = routeRef.current.section
      const [overviewRes, histRes, procRes] = await Promise.all([
        getInspectorOverview().catch(() => null),
        !silent || curSection === 'reports' || curSection === 'overview'
          ? getInspectorHistory(50).catch(() => null)
          : Promise.resolve(null),
        !silent || curSection === 'feds-status' || curSection === 'buses' || curSection === 'overview' || curSection === 'reports'
          ? getInspectorProcessingResults({ limit: 50 }).catch(() => null)
          : Promise.resolve(null),
      ])
      if (overviewRes && typeof overviewRes === 'object') {
        setFleetOverview(overviewRes)
        if (!histRes && Array.isArray(overviewRes.recent_history) && overviewRes.recent_history.length > 0) {
          setInspectorHistory((prev) => (prev.length > 0 ? prev : overviewRes.recent_history))
        }
      }
      if (histRes && Array.isArray(histRes.history)) {
        setInspectorHistory(histRes.history)
      }
      if (procRes && Array.isArray(procRes.results)) {
        setProcessingResults(procRes.results)
      }

      const activeSelected = selectedCameraRef.current
      if (activeSelected) {
        const stillAllocated = nextCameras.find(
          (cam) =>
            Number(cam.camera_id) === Number(activeSelected.camera_id) &&
            cam.status === 'allocated',
        )
        if (!stillAllocated) {
          clearRevokedCamera(
            activeSelected.camera_name,
            `${activeSelected.camera_name} was blocked or unassigned and is no longer accessible.`,
            activeSelected.camera_id,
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

        if (curSection === 'cameras') {
          if (stillAllocated.is_online === false) {
            setParameters([])
            if (silent) setError('')
            return
          }
          await loadCameraParameters(stillAllocated, { silent })
        }
      } else if (curSection === 'cameras' && routeRef.current.cameraView === 'parameters') {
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
    const onPopState = () => setRouteState(resolveInspectorSection(window.location.pathname))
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
      setRouteState({ section: 'cameras', cameraView: 'parameters' })
      if (window.location.pathname !== '/configuration') {
        window.history.pushState({}, '', '/configuration')
      }
    } else if (routeRef.current.section === 'overview') {
      setRouteState({ section: 'cameras', cameraView: 'grid' })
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
        [stateKey]: {
          status: 'applied',
          error: '',
          simulated: Boolean(res.simulated || res.hardware_status === 'simulated_ack'),
          ts: Date.now(),
        },
      }))
      if (res.simulated || res.hardware_status === 'simulated_ack') {
        setError('')
      }
      const [hist, allHist] = await Promise.all([
        getCameraConfigurationHistory(activeCam.camera_id, 25).catch(() => null),
        getInspectorHistory(50).catch(() => null),
      ])
      if (hist && Number(selectedCameraRef.current?.camera_id) === Number(activeCam.camera_id)) {
        setHistoryRows(hist.history || [])
      }
      if (allHist && Array.isArray(allHist.history)) {
        setInspectorHistory(allHist.history)
      }
    } catch (err) {
      if (paramSeqRef.current.get(stateKey) !== seq) return
      pendingParamIdsRef.current.delete(pid)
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
    setRouteState({ section: nextSection, cameraView: 'grid' })
    if (nextSection !== 'profile') {
      void syncUserState({ silent: true })
    }
  }, [syncUserState])

  async function handleInspectorPasswordChange(event) {
    event.preventDefault()
    if (pwBusy) return
    setPwNotice({ type: '', text: '' })
    const pwErr = validatePasswordPolicy(pwForm.newPassword, 'New password')
    if (pwErr) {
      setPwNotice({ type: 'error', text: pwErr })
      return
    }
    if (pwForm.newPassword !== pwForm.confirmPassword) {
      setPwNotice({ type: 'error', text: 'New password and confirm password do not match.' })
      return
    }
    setPwBusy(true)
    try {
      const res = await changeInspectorPassword(pwForm.currentPassword, pwForm.newPassword)
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' })
      setPwNotice({ type: 'success', text: res.message || 'Password updated successfully.' })
    } catch (err) {
      setPwNotice({ type: 'error', text: err?.message || 'Unable to change password.' })
    } finally {
      setPwBusy(false)
    }
  }

  const enrichedCameras = useMemo(
    () => enrichInspectorCameras(
      cameras,
      fleetOverview?.assigned_cameras,
      fleetOverview?.assigned_buses,
    ),
    [cameras, fleetOverview?.assigned_cameras, fleetOverview?.assigned_buses],
  )
  const availableCameras = useMemo(
    () => sortCamerasFedsFirst(enrichedCameras.filter((camera) => camera.status === 'allocated')),
    [enrichedCameras],
  )
  const selectedEnrichedCamera = useMemo(
    () => (selectedCamera
      ? enrichedCameras.find((c) => Number(c.camera_id) === Number(selectedCamera.camera_id)) || selectedCamera
      : null),
    [enrichedCameras, selectedCamera],
  )
  const handleOpenRoute = useCallback((routeObj) => {
    setDrillRoutePk(routeObj?.route_pk ?? null)
    handleSelectSection('routes')
  }, [handleSelectSection])
  const handleOpenBus = useCallback((busObj) => {
    setDrillBusPk(busObj?.bus_pk ?? null)
    handleSelectSection('buses')
  }, [handleSelectSection])
  const clearDrillRoute = useCallback(() => setDrillRoutePk(null), [])
  const clearDrillBus = useCallback(() => setDrillBusPk(null), [])
  const userNavItems = INSPECTOR_NAV_GROUPS.flatMap((group) => group.items)
  const pageTitle = getInspectorPageTitle(section, cameraView)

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
      brandTitle="FEDS Console"
      brandSubtitle="Inspector Portal"
      breadcrumb="Inspector Portal /"
      pageTitle={pageTitle}
      navItems={userNavItems}
      navGroups={INSPECTOR_NAV_GROUPS}
      activeSection={section}
      onNavigate={handleSelectSection}
      session={session}
      roleLabel="Inspector"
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
            <InspectorOverviewView
              fleetOverview={fleetOverview}
              cameras={enrichedCameras}
              availableCameras={availableCameras}
              processingResults={processingResults}
              inspectorHistory={inspectorHistory}
              streamMap={streamMap}
              selectedCamera={selectedEnrichedCamera}
              token={session?.access_token || ''}
              formatTimestamp={formatTimestamp}
              onNavigate={handleSelectSection}
              onRefresh={() => void syncUserState({ silent: false })}
              onSelectCamera={(cam) => selectCameraInline(cam, { openDedicated: false })}
              onViewParameters={(cam) => selectCameraInline(cam, { openDedicated: true })}
            />
          )}

          {section === 'routes' && (
            <InspectorRoutesView
              assignedRoutes={fleetOverview?.assigned_routes || []}
              assignedBuses={fleetOverview?.assigned_buses || []}
              cameras={enrichedCameras}
              selectedRoutePk={drillRoutePk}
              onClearSelectedRoute={clearDrillRoute}
              onOpenBus={handleOpenBus}
              onRefresh={() => void syncUserState({ silent: false })}
              onNavigate={handleSelectSection}
            />
          )}

          {section === 'buses' && (
            <InspectorBusesView
              assignedRoutes={fleetOverview?.assigned_routes || []}
              assignedBuses={fleetOverview?.assigned_buses || []}
              cameras={enrichedCameras}
              streamMap={streamMap}
              token={session?.access_token || ''}
              selectedBusPk={drillBusPk}
              onClearSelectedBus={clearDrillBus}
              onOpenRoute={handleOpenRoute}
              onSelectCamera={(cam) => selectCameraInline(cam, { openDedicated: false })}
              onViewCameraParameters={(cam) => selectCameraInline(cam, { openDedicated: true })}
              onRefresh={() => void syncUserState({ silent: false })}
              onNavigate={handleSelectSection}
            />
          )}

          {section === 'cameras' && (
            <InspectorCamerasView
              cameraView={cameraView}
              cameras={enrichedCameras}
              availableCameras={availableCameras}
              assignedBuses={fleetOverview?.assigned_buses || []}
              selectedCamera={selectedEnrichedCamera}
              parameters={parameters}
              historyRows={historyRows}
              parameterLoading={parameterLoading}
              paramStates={paramStates}
              streamMap={streamMap}
              token={session?.access_token || ''}
              onRefreshList={() => void syncUserState({ silent: false })}
              onRefreshSelected={refreshSelectedCamera}
              onSelectInline={(cam) => selectCameraInline(cam, { openDedicated: false })}
              onOpenParameters={(cam) => selectCameraInline(cam, { openDedicated: true })}
              onOpenBus={handleOpenBus}
              onBackToGrid={() => handleSelectSection('cameras')}
              onSliderChange={handleSliderChange}
              onToggleChange={handleToggleChange}
              onResolutionChange={handleResolutionChange}
              onResetOverride={handleResetOverride}
              onRetry={commitParameter}
            />
          )}

          {section === 'feds-status' && (
            <InspectorFedsStatusView
              assignedBuses={fleetOverview?.assigned_buses || []}
              processingResults={processingResults}
              formatTimestamp={formatTimestamp}
              onRefresh={() => void syncUserState({ silent: false })}
            />
          )}

          {section === 'reports' && (
            <InspectorReportsView
              inspectorHistory={inspectorHistory}
              processingResults={processingResults}
              formatTimestamp={formatTimestamp}
              onRefresh={() => void syncUserState({ silent: false })}
            />
          )}

          {section === 'profile' && (
            <InspectorProfileView
              session={session}
              fleetOverview={fleetOverview}
              wsStatus={wsStatus}
              pwForm={pwForm}
              setPwForm={setPwForm}
              pwBusy={pwBusy}
              pwNotice={pwNotice}
              onChangePassword={handleInspectorPasswordChange}
            />
          )}
        </>
      )}
    </AppShell>
  )
}

export default UserDashboard
