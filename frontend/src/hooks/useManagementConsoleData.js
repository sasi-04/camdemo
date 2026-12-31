import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { wsService } from '../services/wsService'
import {
  allocateCamerasToUser,
  changeCameraAssignmentStatus,
  createCameraParameter,
  deleteCameraParameter,
  getAdminCameraPermissions,
  getAdminCameras,
  getAdminParameterCatalog,
  getAdminParameterLibrary,
  getAdminParameterTypes,
  getAdminUsers,
  getAssignedCameraParameters,
  getAssignmentAuditLogs,
  getCameraConfigurationHistory,
  getCameraParameterAssignments,
  getCameraPermissions,
  getMonitoringAlerts,
  getParameterPolicies,
  getParameterTypes,
  getPassengerValidations,
  getPassengerValidationsPaged,
  getQueueAudit,
  getQueueDlq,
  getQueueStatus,
  getSuperAdminParameters,
  getSystemMonitoring,
  getUserCameraAssignments,
  refreshAccessTokenForWs,
  revokeCameraFromUser,
  saveBulkAdminCameraPermissions,
  saveBulkCameraPermissions,
  saveCameraParameterAssignments,
  setCameraActive,
  setCameraOnlineStatus,
  setCameraParameterActive,
  setManagedUserActive,
  syncAdminEditPolicies,
  updateAssignedCameraParameter,
  updateCamera,
  updateCameraParameterDefinition,
} from '../services/apiService'

const LIVE_SYNC_FALLBACK_INTERVAL_MS = 3000
const LIVE_SYNC_CONNECTED_INTERVAL_MS = 30000
const HIGH_FREQ_WS_DEBOUNCE_MS = 2000
const STRUCTURAL_WS_DEBOUNCE_MS = 300

export function defaultValueForDataType(dataType) {
  if (dataType === 'boolean') return 'true'
  if (dataType === 'integer') return '0'
  if (dataType === 'number') return '0.0'
  return ''
}

export function isValueCompatibleWithType(rawValue, dataType) {
  const raw = String(rawValue ?? '').trim()
  if (dataType === 'boolean') return raw === 'true' || raw === 'false'
  if (dataType === 'integer') return raw !== '' && Number.isInteger(Number(raw))
  if (dataType === 'number') return raw !== '' && Number.isFinite(Number(raw))
  return true
}

export function listFrom(data, key, alternateKeys = []) {
  if (Array.isArray(data)) return data
  for (const candidate of [key, ...alternateKeys]) {
    if (Array.isArray(data?.[candidate])) return data[candidate]
  }
  return []
}

export function valueForInput(parameter) {
  const type = parameter.data_type || parameter.configuration_schema?.data_type
  if (type === 'boolean') return 'boolean'
  if (type === 'integer' || type === 'number') return 'number'
  return 'text'
}

/**
 * Shared operational data loading, real-time WebSocket synchronization, and
 * camera/parameter/permission mutation handlers reused by SuperAdminDashboard
 * and AdminDashboard without duplicating business logic.
 */
export function useManagementConsoleData({ session, superAdmin = false, enabled = true }) {
  const [users, setUsers] = useState([])
  const [cameras, setCameras] = useState([])
  const [catalog, setCatalog] = useState([])
  const [parameterTypes, setParameterTypes] = useState([])
  const [definitions, setDefinitions] = useState([])
  const [policies, setPolicies] = useState([])
  const [permissions, setPermissions] = useState([])
  const [queueStatus, setQueueStatus] = useState(null)
  const [dlqMessages, setDlqMessages] = useState([])
  const [passengerValidations, setPassengerValidations] = useState([])
  const [todayValidationSummary, setTodayValidationSummary] = useState(null)
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null)
  const [auditEntries, setAuditEntries] = useState([])
  const [systemMonitoring, setSystemMonitoring] = useState(null)
  const [alertsPayload, setAlertsPayload] = useState(null)
  const [reprocessingDlqId, setReprocessingDlqId] = useState(null)
  const [workerControlBusy, setWorkerControlBusy] = useState(false)
  const [mqttControlBusy, setMqttControlBusy] = useState(false)
  const [wsStatus, setWsStatus] = useState(() => wsService.getStatus())
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const [selectedUser, setSelectedUser] = useState('')
  const [selectedCameraIds, setSelectedCameraIds] = useState([])
  const [assignments, setAssignments] = useState([])
  const [assignmentAuditLogs, setAssignmentAuditLogs] = useState([])

  const [parameterCameraId, setParameterCameraId] = useState('')
  const [assignedParameterIds, setAssignedParameterIds] = useState([])

  const [configurationCameraId, setConfigurationCameraId] = useState('')
  const [configurationParameters, setConfigurationParameters] = useState([])
  const [configurationHistory, setConfigurationHistory] = useState([])
  const [configurationLoading, setConfigurationLoading] = useState(false)
  const [savingParameterId, setSavingParameterId] = useState(null)
  const [savedConfigurationIds, setSavedConfigurationIds] = useState({})

  const [editingParameterId, setEditingParameterId] = useState(null)
  const [confirmDeleteParameterId, setConfirmDeleteParameterId] = useState(null)
  const [confirmDeactivateTarget, setConfirmDeactivateTarget] = useState(null)
  const [parameterForm, setParameterForm] = useState({
    name: '', key: '', description: '', parameter_type_id: '1',
    default_value: 'true', minimum: '', maximum: '', options: '',
  })
  const [isParameterFormOpen, setIsParameterFormOpen] = useState(false)

  const [selectedPolicyParameterIds, setSelectedPolicyParameterIds] = useState([])

  const [permissionForm, setPermissionForm] = useState({ user_id: '', camera_id: '' })
  const [permissionAllocatedCameras, setPermissionAllocatedCameras] = useState([])
  const [permissionCameraParameters, setPermissionCameraParameters] = useState([])
  const [selectedPermissionParameterIds, setSelectedPermissionParameterIds] = useState([])
  const [permissionAccessLevels, setPermissionAccessLevels] = useState({})
  const [permissionLoading, setPermissionLoading] = useState(false)
  const [permissionSavedMessage, setPermissionSavedMessage] = useState('')

  const [editingCameraId, setEditingCameraId] = useState(null)
  const [editCameraForm, setEditCameraForm] = useState({ camera_name: '', ip_address: '', stream_url: '' })

  const syncInFlightRef = useRef(false)
  const queuedSilentSyncRef = useRef(false)
  const mountedRef = useRef(true)
  const wsStatusRef = useRef(wsStatus)
  const lastVisibilitySyncRef = useRef(0)
  const loadSeqRef = useRef(0)
  const policyDirtyRef = useRef(false)
  const paramAllocDirtyRef = useRef(false)
  const permDirtyRef = useRef(false)
  const permVersionRef = useRef(0)
  const userAllocVersionRef = useRef(0)
  const policyVersionRef = useRef(0)
  const paramAllocVersionRef = useRef(0)
  const configVersionRef = useRef(0)
  const libraryVersionRef = useRef(0)
  const dirtyConfigIdsRef = useRef(new Set())
  const cameraVersionRef = useRef(0)
  const deletedCameraIdsRef = useRef(new Set())

  const selectedUserRef = useRef(selectedUser)
  const parameterCameraIdRef = useRef(parameterCameraId)
  const configurationCameraIdRef = useRef(configurationCameraId)
  const permissionFormRef = useRef(permissionForm)
  const editingParameterIdRef = useRef(editingParameterId)

  selectedUserRef.current = selectedUser
  parameterCameraIdRef.current = parameterCameraId
  configurationCameraIdRef.current = configurationCameraId
  permissionFormRef.current = permissionForm
  editingParameterIdRef.current = editingParameterId
  wsStatusRef.current = wsStatus

  const normalUsers = useMemo(() => users.filter((u) => u.role === 'user'), [users])
  const activeCameras = useMemo(() => cameras.filter((c) => c.is_active), [cameras])
  const activeDefinitionsCount = useMemo(() => definitions.filter((i) => i.is_active).length, [definitions])
  const adminEditableCount = useMemo(() => policies.filter((i) => i.role === 'admin' && i.can_edit).length, [policies])
  const userViewGrantCount = useMemo(() => permissions.filter((i) => i.access_level === 'view').length, [permissions])

  const clearNotice = useCallback(() => {
    setError('')
    setMessage('')
    setPermissionSavedMessage('')
  }, [])

  function syncPermissionSelection(cameraParameters, permissionRows, userId, cameraId) {
    const paramIdSet = new Set(cameraParameters.map((item) => String(item.parameter_id ?? item.id)))
    const current = permissionRows.filter((item) =>
      String(item.user_id) === String(userId) &&
      String(item.camera_id) === String(cameraId) &&
      paramIdSet.has(String(item.parameter_id))
    )
    const existingLevels = {}
    cameraParameters.forEach((param) => {
      const pid = String(param.parameter_id ?? param.id)
      const match = current.find((item) => String(item.parameter_id) === pid)
      existingLevels[pid] = match
        ? (match.access_level === 'edit' ? 'edit' : match.access_level === 'view' ? 'view' : 'none')
        : 'none'
    })
    setPermissionAccessLevels(existingLevels)
    setSelectedPermissionParameterIds(current.map((item) => String(item.parameter_id)))
  }

  const loadDashboard = useCallback(async ({ silent = false } = {}) => {
    if (syncInFlightRef.current) {
      if (silent) queuedSilentSyncRef.current = true
      return
    }
    syncInFlightRef.current = true
    const loadSeq = ++loadSeqRef.current
    const startPermVersion = permVersionRef.current
    const startUserAllocVersion = userAllocVersionRef.current
    const startPolicyVersion = policyVersionRef.current
    const startParamAllocVersion = paramAllocVersionRef.current
    const startConfigVersion = configVersionRef.current
    const startLibraryVersion = libraryVersionRef.current
    const startCameraVersion = cameraVersionRef.current
    if (!silent) {
      setLoading(true)
      setError('')
    }
    try {
      const startOfToday = new Date()
      startOfToday.setHours(0, 0, 0, 0)
      const paramsSharedPromise = superAdmin ? getSuperAdminParameters() : null
      const [
        userResult,
        cameraResult,
        catalogResult,
        libraryResult,
        typesResult,
        policyResult,
        permissionResult,
        queueResult,
        dlqResult,
        validationsResult,
        todaySummaryResult,
        auditResult,
        monitoringResult,
        alertsResult,
      ] = await Promise.all([
        getAdminUsers(),
        getAdminCameras(),
        paramsSharedPromise || getAdminParameterCatalog(),
        paramsSharedPromise || getAdminParameterLibrary(),
        superAdmin ? getParameterTypes() : getAdminParameterTypes(),
        superAdmin ? getParameterPolicies() : Promise.resolve({ policies: [] }),
        superAdmin ? getCameraPermissions() : getAdminCameraPermissions(),
        getQueueStatus().catch(() => null),
        getQueueDlq(20).catch(() => null),
        getPassengerValidations(25).catch(() => null),
        typeof getPassengerValidationsPaged === 'function'
          ? getPassengerValidationsPaged({ page: 1, limit: 1, date_from: startOfToday.toISOString() }).catch(() => null)
          : Promise.resolve(null),
        getQueueAudit(30).catch(() => null),
        getSystemMonitoring().catch(() => null),
        getMonitoringAlerts().catch(() => null),
      ])
      if (queueResult && typeof queueResult === 'object') setQueueStatus(queueResult)
      if (dlqResult && Array.isArray(dlqResult.messages)) setDlqMessages(dlqResult.messages)
      if (Array.isArray(validationsResult)) setPassengerValidations(validationsResult)
      if (todaySummaryResult?.summary && typeof todaySummaryResult.summary === 'object') {
        setTodayValidationSummary(todaySummaryResult.summary)
      }
      setLastRefreshedAt(new Date().toISOString())
      if (auditResult && Array.isArray(auditResult.entries)) setAuditEntries(auditResult.entries)
      if (monitoringResult && typeof monitoringResult === 'object') setSystemMonitoring(monitoringResult)
      if (alertsResult && Array.isArray(alertsResult.alerts)) setAlertsPayload(alertsResult)

      const nextUsers = listFrom(userResult, 'users')
      const nextCameras = listFrom(cameraResult, 'cameras')
      const nextCatalog = listFrom(catalogResult, 'parameters')
      const nextDefinitions = listFrom(libraryResult, 'parameters')
      const nextPolicies = listFrom(policyResult, 'policies')
      const nextPermissions = listFrom(permissionResult, 'permissions', ['camera_permissions'])

      if (loadSeqRef.current === loadSeq) {
        setUsers(nextUsers)
      }
      if (cameraVersionRef.current === startCameraVersion) {
        setCameras(nextCameras.filter((cam) => !deletedCameraIdsRef.current.has(Number(cam.id))))
      }
      if (libraryVersionRef.current === startLibraryVersion) {
        setCatalog(nextCatalog.filter((item) => item.is_active !== false))
        setDefinitions(nextDefinitions)
      }
      if (loadSeqRef.current === loadSeq) {
        setParameterTypes(listFrom(typesResult, 'types', ['parameter_types']))
      }
      if (policyVersionRef.current === startPolicyVersion) {
        setPolicies(nextPolicies)
        if (!policyDirtyRef.current) {
          setSelectedPolicyParameterIds(
            nextPolicies.filter((item) => item.role === 'admin' && item.can_edit).map((item) => Number(item.parameter_id))
          )
        }
      }
      if (permVersionRef.current === startPermVersion) {
        setPermissions(nextPermissions)
      }

      if (editingParameterIdRef.current && !nextDefinitions.some((item) => Number(item.id) === Number(editingParameterIdRef.current))) {
        setEditingParameterId(null)
      }

      if (silent) {
        const activeIds = new Set(nextCameras.filter((cam) => cam.is_active).map((cam) => String(cam.id)))

        const curUser = selectedUserRef.current
        if (curUser) {
          const userAssignRes = await getUserCameraAssignments(curUser).catch(() => null)
          if (userAssignRes && userAllocVersionRef.current === startUserAllocVersion && String(selectedUserRef.current) === String(curUser)) {
            setAssignments(userAssignRes.assignments || userAssignRes.cameras || [])
          }
        }

        const curParamCam = parameterCameraIdRef.current
        if (curParamCam && paramAllocVersionRef.current === startParamAllocVersion) {
          if (!activeIds.has(String(curParamCam))) {
            setParameterCameraId('')
            setAssignedParameterIds([])
            paramAllocDirtyRef.current = false
          } else if (!paramAllocDirtyRef.current) {
            const camParamRes = await getCameraParameterAssignments(curParamCam).catch(() => null)
            if (camParamRes && paramAllocVersionRef.current === startParamAllocVersion && String(parameterCameraIdRef.current) === String(curParamCam) && !paramAllocDirtyRef.current) {
              setAssignedParameterIds(camParamRes.parameter_ids || [])
            }
          }
        }

        const curConfigCam = configurationCameraIdRef.current
        if (curConfigCam && configVersionRef.current === startConfigVersion) {
          try {
            const cfgRes = await getAssignedCameraParameters(curConfigCam)
            if (configVersionRef.current === startConfigVersion && String(configurationCameraIdRef.current) === String(curConfigCam)) {
              const freshParams = cfgRes.parameters || []
              setConfigurationParameters((prev) => {
                const prevById = new Map(prev.map((item) => [Number(item.parameter_id), item]))
                return freshParams.map((item) => {
                  const pid = Number(item.parameter_id)
                  if (dirtyConfigIdsRef.current.has(pid) && item.can_edit !== false && prevById.has(pid)) {
                    return { ...item, value: prevById.get(pid).value }
                  }
                  return item
                })
              })
            }
          } catch (cfgErr) {
            if (configVersionRef.current === startConfigVersion && String(configurationCameraIdRef.current) === String(curConfigCam) && (cfgErr.status === 403 || cfgErr.status === 404)) {
              setConfigurationCameraId('')
              setConfigurationParameters([])
              dirtyConfigIdsRef.current.clear()
              setError(cfgErr.message || 'Selected camera is no longer available.')
            }
          }
        }

        const curPerm = permissionFormRef.current
        if (curPerm.user_id && permVersionRef.current === startPermVersion) {
          const permUserRes = await getUserCameraAssignments(curPerm.user_id).catch(() => null)
          if (permUserRes && permVersionRef.current === startPermVersion) {
            const allocRows = listFrom(permUserRes, 'assignments', ['cameras']).filter(
              (item) => String(item.status || '').toLowerCase() === 'allocated' && item.is_active !== false
            )
            setPermissionAllocatedCameras(allocRows)
            if (curPerm.camera_id) {
              const stillValid = allocRows.some((item) => String(item.camera_id ?? item.id) === String(curPerm.camera_id))
              if (!stillValid) {
                setPermissionForm({ user_id: curPerm.user_id, camera_id: '' })
                setPermissionCameraParameters([])
                setSelectedPermissionParameterIds([])
                setPermissionAccessLevels({})
                permDirtyRef.current = false
                setError('Selected camera is no longer allocated or active for this user.')
              } else {
                const camAssignRes = await getCameraParameterAssignments(curPerm.camera_id).catch(() => null)
                if (camAssignRes && permVersionRef.current === startPermVersion) {
                  const cameraParameters = listFrom(camAssignRes, 'parameters')
                  setPermissionCameraParameters(cameraParameters)
                  if (!permDirtyRef.current) {
                    syncPermissionSelection(cameraParameters, nextPermissions, curPerm.user_id, curPerm.camera_id)
                  }
                }
              }
            }
          }
        }
      }
    } catch (err) {
      if (!silent) setError(err.message || 'Unable to load management data.')
    } finally {
      syncInFlightRef.current = false
      if (!silent && mountedRef.current) setLoading(false)
      if (queuedSilentSyncRef.current) {
        queuedSilentSyncRef.current = false
        if (mountedRef.current) {
          void loadDashboard({ silent: true })
        }
      }
    }
  }, [superAdmin])

  const handleCameraCreated = useCallback((camera) => {
    if (!camera || !camera.id) return
    const cid = Number(camera.id)
    deletedCameraIdsRef.current.delete(cid)
    cameraVersionRef.current += 1
    setCameras((prev) => {
      const exists = prev.some((c) => Number(c.id) === cid)
      if (exists) return prev.map((c) => (Number(c.id) === cid ? { ...c, ...camera } : c))
      return [...prev, camera].sort((a, b) => Number(a.id) - Number(b.id))
    })
  }, [])

  const handleCameraUpdated = useCallback((camera) => {
    if (!camera || !camera.id) return
    const cid = Number(camera.id)
    if (deletedCameraIdsRef.current.has(cid)) return
    cameraVersionRef.current += 1
    setCameras((prev) => prev.map((c) => (Number(c.id) === cid ? { ...c, ...camera } : c)))
  }, [])

  const handleCameraDeleted = useCallback((cameraId) => {
    const cid = Number(cameraId)
    deletedCameraIdsRef.current.add(cid)
    cameraVersionRef.current += 1
    setCameras((prev) => prev.filter((c) => Number(c.id) !== cid))
    setSelectedCameraIds((prev) => prev.filter((id) => Number(id) !== cid))
    if (String(parameterCameraIdRef.current) === String(cid)) {
      setParameterCameraId('')
      setAssignedParameterIds([])
    }
    if (String(configurationCameraIdRef.current) === String(cid)) {
      setConfigurationCameraId('')
      setConfigurationParameters([])
      dirtyConfigIdsRef.current.clear()
    }
    if (String(permissionFormRef.current?.camera_id) === String(cid)) {
      setPermissionForm((prev) => ({ user_id: prev.user_id, camera_id: '' }))
      setPermissionCameraParameters([])
      setSelectedPermissionParameterIds([])
      setPermissionAccessLevels({})
      permDirtyRef.current = false
    }
    setEditingCameraId((prev) => (Number(prev) === cid ? null : prev))
  }, [])

  const handleSilentRefresh = useCallback(() => {
    void loadDashboard({ silent: true })
  }, [loadDashboard])

  useEffect(() => {
    if (!enabled) return undefined
    mountedRef.current = true
    void loadDashboard({ silent: false })
    const triggerSilentSync = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastVisibilitySyncRef.current < 1000) return
      lastVisibilitySyncRef.current = now
      void loadDashboard({ silent: true })
    }
    let pollTimer = null
    const scheduleNextPoll = () => {
      const interval = wsStatusRef.current === 'connected'
        ? LIVE_SYNC_CONNECTED_INTERVAL_MS
        : LIVE_SYNC_FALLBACK_INTERVAL_MS
      pollTimer = window.setTimeout(() => {
        if (!mountedRef.current) return
        if (document.visibilityState === 'visible') {
          void loadDashboard({ silent: true })
        }
        scheduleNextPoll()
      }, interval)
    }
    scheduleNextPoll()
    window.addEventListener('focus', triggerSilentSync)
    document.addEventListener('visibilitychange', triggerSilentSync)

    let wsRefreshTimer = null
    let wsRefreshDelay = STRUCTURAL_WS_DEBOUNCE_MS
    const scheduleWsRefresh = (delayMs = STRUCTURAL_WS_DEBOUNCE_MS) => {
      if (wsRefreshTimer && delayMs >= wsRefreshDelay) return
      if (wsRefreshTimer) window.clearTimeout(wsRefreshTimer)
      wsRefreshDelay = delayMs
      wsRefreshTimer = window.setTimeout(() => {
        wsRefreshTimer = null
        wsRefreshDelay = STRUCTURAL_WS_DEBOUNCE_MS
        if (mountedRef.current) void loadDashboard({ silent: true })
      }, delayMs)
    }

    const token = session?.access_token || sessionStorage.getItem('access_token')
    const unsubStatus = wsService.onStatusChange(setWsStatus)
    const unsubEvents = wsService.subscribe((envelope) => {
      if (envelope.event === 'camera.created' && envelope.data?.camera) {
        handleCameraCreated(envelope.data.camera)
      } else if (envelope.event === 'camera.updated' && envelope.data?.camera) {
        handleCameraUpdated(envelope.data.camera)
      } else if (envelope.event === 'camera.deleted' && envelope.data?.camera_id) {
        handleCameraDeleted(envelope.data.camera_id)
      } else if (
        (envelope.event === 'camera.status' ||
          envelope.event === 'camera.stream.started' ||
          envelope.event === 'camera.stream.stopped') &&
        envelope.data?.camera_id
      ) {
        const cid = Number(envelope.data.camera_id)
        if (!deletedCameraIdsRef.current.has(cid)) {
          setCameras((prev) =>
            prev.map((cam) => {
              if (Number(cam.id) !== cid) return cam
              const nextStarted =
                envelope.event === 'camera.stream.started'
                  ? true
                  : envelope.event === 'camera.stream.stopped'
                    ? false
                    : (envelope.data.stream_started_by_admin ?? cam.stream_started_by_admin)
              return {
                ...cam,
                is_online: envelope.data.is_online ?? cam.is_online,
                is_active: envelope.data.is_active ?? cam.is_active,
                lifecycle_status: envelope.data.lifecycle_status ?? cam.lifecycle_status,
                last_error: envelope.data.last_error !== undefined ? envelope.data.last_error : cam.last_error,
                stream_started_by_admin: nextStarted,
                stream_health: cam.stream_health
                  ? { ...cam.stream_health, stream_started_by_admin: nextStarted, streaming: envelope.data.streaming ?? cam.stream_health.streaming }
                  : cam.stream_health,
              }
            })
          )
        }
      } else if (envelope.event === 'worker.status' && envelope.data) {
        setQueueStatus((prev) => (prev ? { ...prev, worker: { ...prev.worker, ...envelope.data } } : prev))
      } else if (envelope.event === 'system.health' && envelope.data?.component === 'mqtt') {
        const connected = Boolean(envelope.data.connected)
        setSystemMonitoring((prev) => (
          prev
            ? {
                ...prev,
                mqtt: {
                  ...prev.mqtt,
                  connected,
                  manually_disconnected:
                    envelope.data.manually_disconnected !== undefined
                      ? Boolean(envelope.data.manually_disconnected)
                      : (connected ? false : prev.mqtt?.manually_disconnected),
                },
              }
            : prev
        ))
        scheduleWsRefresh(STRUCTURAL_WS_DEBOUNCE_MS)
      } else if (
        envelope.event === 'passenger.validation.created' ||
        envelope.event === 'device.updated' ||
        envelope.event === 'queue.updated' ||
        envelope.event === 'mqtt.message.received' ||
        envelope.event === 'message.processing' ||
        envelope.event === 'message.retrying' ||
        envelope.event === 'message.processed' ||
        envelope.event === 'message.failed' ||
        envelope.event === 'message.dlq'
      ) {
        scheduleWsRefresh(HIGH_FREQ_WS_DEBOUNCE_MS)
      } else if (
        envelope.event === 'ws.reconnected' ||
        envelope.event === 'alert.resolved' ||
        envelope.event === 'camera.assignment_changed' ||
        envelope.event === 'camera.permissions_updated' ||
        envelope.event === 'camera.bus_assigned' ||
        envelope.event === 'parameter.assignment_changed' ||
        envelope.event === 'parameter.updated' ||
        envelope.event === 'parameter.user_updated' ||
        envelope.event === 'parameter.definition_updated' ||
        envelope.event === 'policy.updated' ||
        envelope.event === 'feds.selection.updated' ||
        envelope.event === 'route.updated' ||
        envelope.event === 'bus.updated' ||
        envelope.event === 'validator.updated' ||
        envelope.event === 'jetson.updated' ||
        envelope.event === 'inspector.assignment_changed' ||
        envelope.event === 'user.updated' ||
        envelope.event === 'invitation.updated'
      ) {
        scheduleWsRefresh(STRUCTURAL_WS_DEBOUNCE_MS)
      }
    })
    const onTokenRefreshed = (ev) => {
      const nextToken = ev?.detail?.access_token
      if (nextToken) wsService.reconnectWithToken(nextToken)
    }
    const onWsAuthFailed = () => {
      void refreshAccessTokenForWs().then((nextToken) => {
        if (mountedRef.current && nextToken) {
          wsService.reconnectWithToken(nextToken)
        }
      })
    }
    window.addEventListener('auth-token-refreshed', onTokenRefreshed)
    window.addEventListener('ws-auth-failed', onWsAuthFailed)
    if (token) wsService.connect(token)

    return () => {
      mountedRef.current = false
      queuedSilentSyncRef.current = false
      if (wsRefreshTimer) window.clearTimeout(wsRefreshTimer)
      if (pollTimer) window.clearTimeout(pollTimer)
      window.removeEventListener('auth-token-refreshed', onTokenRefreshed)
      window.removeEventListener('ws-auth-failed', onWsAuthFailed)
      unsubStatus()
      unsubEvents()
      wsService.disconnect()
      window.removeEventListener('focus', triggerSilentSync)
      document.removeEventListener('visibilitychange', triggerSilentSync)
    }
  }, [enabled, loadDashboard, handleCameraCreated, handleCameraUpdated, handleCameraDeleted, session?.access_token])

  function beginEditCamera(camera) {
    setEditingCameraId(camera.id)
    setEditCameraForm({ camera_name: camera.camera_name || '', ip_address: camera.ip_address || '', stream_url: camera.stream_url || '' })
    clearNotice()
  }

  async function handleUpdateCamera(event) {
    event.preventDefault()
    if (!editingCameraId) return
    setWorking(true)
    clearNotice()
    try {
      const result = await updateCamera(editingCameraId, {
        camera_name: editCameraForm.camera_name.trim(),
        ip_address: editCameraForm.ip_address.trim() || null,
        stream_url: editCameraForm.stream_url.trim() || null,
      })
      setEditingCameraId(null)
      await loadDashboard({ silent: true })
      setMessage(result.message || 'Camera updated successfully.')
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function toggleCameraStream(camera) {
    setWorking(true)
    clearNotice()
    try {
      const currentlyStreaming = camera.is_active !== false && camera.is_online !== false
      if (currentlyStreaming) {
        await setCameraOnlineStatus(camera.id, false)
        setMessage(`${camera.camera_name} set to Non-Stream.`)
      } else {
        if (camera.is_active === false) await setCameraActive(camera.id, true)
        await setCameraOnlineStatus(camera.id, true)
        setMessage(`${camera.camera_name} set to Stream.`)
      }
      await loadDashboard({ silent: true })
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function toggleUserActive(user) {
    if (!superAdmin) return
    setWorking(true)
    clearNotice()
    try {
      const nextActive = user.is_active === false
      const result = await setManagedUserActive(user.id, nextActive)
      await loadDashboard({ silent: true })
      setMessage(result.message || `${user.username} ${nextActive ? 'activated' : 'deactivated'}.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function handleUserChange(userId, { preserveNotice = false } = {}) {
    userAllocVersionRef.current += 1
    setSelectedUser(userId)
    setAssignments([])
    setSelectedCameraIds([])
    if (!preserveNotice) clearNotice()
    if (!userId) return
    try {
      const result = await getUserCameraAssignments(userId)
      const nextAssignments = result.assignments || result.cameras || []
      setAssignments(nextAssignments)
      if (String(permissionForm.user_id) === String(userId)) {
        setPermissionAllocatedCameras(
          nextAssignments.filter((item) => String(item.status || '').toLowerCase() === 'allocated' && item.is_active !== false)
        )
      }
    } catch (err) {
      setError(err.message)
    }
  }

  function toggleSelectedCamera(cameraId) {
    setSelectedCameraIds((prev) => (prev.includes(cameraId) ? prev.filter((id) => id !== cameraId) : [...prev, cameraId]))
  }

  async function allocateSelectedCameras() {
    if (!selectedUser || selectedCameraIds.length === 0) {
      setError('Select a user and at least one camera.')
      return
    }
    userAllocVersionRef.current += 1
    setWorking(true)
    clearNotice()
    try {
      const result = await allocateCamerasToUser(selectedUser, selectedCameraIds)
      setMessage(result.message || 'Camera allocation saved.')
      setSelectedCameraIds([])
      await handleUserChange(selectedUser, { preserveNotice: true })
      await loadDashboard({ silent: true })
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function revokeAssignment(cameraId) {
    if (!selectedUser) return
    userAllocVersionRef.current += 1
    setWorking(true)
    clearNotice()
    try {
      const result = await revokeCameraFromUser(selectedUser, cameraId)
      setMessage(result.message || 'Camera assignment revoked.')
      await handleUserChange(selectedUser, { preserveNotice: true })
      await loadDashboard({ silent: true })
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function refreshAssignmentAuditLogs() {
    if (!superAdmin) return
    try {
      const res = await getAssignmentAuditLogs(50)
      setAssignmentAuditLogs(res.logs || [])
    } catch {
      // Non-blocking audit view
    }
  }

  async function toggleAssignment(cameraId, status) {
    const action = status === 'allocated' ? 'block' : 'unblock'
    userAllocVersionRef.current += 1
    setWorking(true)
    clearNotice()
    try {
      const result = await changeCameraAssignmentStatus(selectedUser, cameraId, action)
      setMessage(result.message || `Camera ${action}ed.`)
      await handleUserChange(selectedUser, { preserveNotice: true })
      await loadDashboard({ silent: true })
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function selectParameterCamera(cameraId, { preserveNotice = false } = {}) {
    paramAllocVersionRef.current += 1
    const requestVersion = paramAllocVersionRef.current
    paramAllocDirtyRef.current = false
    setParameterCameraId(cameraId)
    setAssignedParameterIds([])
    if (!preserveNotice) clearNotice()
    if (!cameraId) return
    try {
      const result = await getCameraParameterAssignments(cameraId)
      if (paramAllocVersionRef.current !== requestVersion) return
      setAssignedParameterIds(result.parameter_ids || [])
    } catch (err) {
      if (paramAllocVersionRef.current === requestVersion) setError(err.message)
    }
  }

  function toggleParameterAssignment(parameterId) {
    paramAllocVersionRef.current += 1
    paramAllocDirtyRef.current = true
    setAssignedParameterIds((prev) => (prev.includes(parameterId) ? prev.filter((id) => id !== parameterId) : [...prev, parameterId]))
  }

  function selectAllParameterAssignments() {
    paramAllocVersionRef.current += 1
    paramAllocDirtyRef.current = true
    setAssignedParameterIds(catalog.map((p) => p.id))
  }

  function clearParameterAssignments() {
    paramAllocVersionRef.current += 1
    paramAllocDirtyRef.current = true
    setAssignedParameterIds([])
  }

  async function saveParameterAssignments() {
    if (!parameterCameraId) {
      setError('Select a camera first.')
      return
    }
    paramAllocVersionRef.current += 1
    setWorking(true)
    clearNotice()
    try {
      const result = await saveCameraParameterAssignments(parameterCameraId, assignedParameterIds)
      paramAllocDirtyRef.current = false
      await selectParameterCamera(parameterCameraId, { preserveNotice: true })
      if (String(configurationCameraId) === String(parameterCameraId)) {
        await selectConfigurationCamera(configurationCameraId, { preserveNotice: true })
      }
      if (String(permissionForm.camera_id) === String(parameterCameraId) && permissionForm.user_id) {
        await handlePermissionCameraChange(permissionForm.camera_id, permissionForm.user_id, { preserveNotice: true })
      }
      await loadDashboard({ silent: true })
      setMessage(result.message || 'Parameter allocation saved successfully.')
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function selectConfigurationCamera(cameraId, { preserveNotice = false } = {}) {
    configVersionRef.current += 1
    const requestVersion = configVersionRef.current
    dirtyConfigIdsRef.current.clear()
    setConfigurationCameraId(cameraId)
    setConfigurationParameters([])
    setSavedConfigurationIds({})
    if (!preserveNotice) clearNotice()
    if (!cameraId) return
    setConfigurationLoading(true)
    try {
      const [result, hist] = await Promise.all([
        getAssignedCameraParameters(cameraId),
        getCameraConfigurationHistory(cameraId, 25).catch(() => ({ history: [] })),
      ])
      if (configVersionRef.current !== requestVersion) return
      setConfigurationParameters(result.parameters || [])
      setConfigurationHistory(hist.history || [])
    } catch (err) {
      if (configVersionRef.current !== requestVersion) return
      if (err.status === 403 || err.status === 404) {
        setConfigurationCameraId('')
        setConfigurationParameters([])
      }
      setError(err.message)
    } finally {
      if (configVersionRef.current === requestVersion) setConfigurationLoading(false)
    }
  }

  function changeConfigurationValue(parameterId, value) {
    configVersionRef.current += 1
    dirtyConfigIdsRef.current.add(Number(parameterId))
    setSavedConfigurationIds((prev) => ({ ...prev, [parameterId]: false }))
    setConfigurationParameters((prev) => prev.map((item) => (item.parameter_id === parameterId ? { ...item, value } : item)))
  }

  function coerceConfigurationValue(parameter) {
    const kind = valueForInput(parameter)
    const raw = parameter.value
    if (kind === 'boolean') return raw === true || raw === 'true' || raw === 1
    if (kind === 'number') {
      if (raw === '' || raw === null || raw === undefined) throw new Error(`Enter a valid numeric value for ${parameter.name}.`)
      const parsed = Number(raw)
      if (!Number.isFinite(parsed)) throw new Error(`${parameter.name} requires a valid number.`)
      if ((parameter.data_type || parameter.configuration_schema?.data_type) === 'integer' && !Number.isInteger(parsed)) {
        throw new Error(`${parameter.name} requires a whole integer.`)
      }
      return parsed
    }
    return raw === null || raw === undefined ? '' : String(raw)
  }

  async function saveConfigurationValue(parameter) {
    if (parameter.value === '' || parameter.value === undefined || parameter.value === null) {
      setError('Enter a value before saving.')
      return
    }
    configVersionRef.current += 1
    const saveVersion = configVersionRef.current
    setSavingParameterId(parameter.parameter_id)
    clearNotice()
    try {
      const valueToSave = coerceConfigurationValue(parameter)
      const result = await updateAssignedCameraParameter(configurationCameraId, parameter.parameter_id, valueToSave)
      configVersionRef.current += 1
      if (configVersionRef.current === saveVersion + 1) {
        dirtyConfigIdsRef.current.delete(Number(parameter.parameter_id))
        setConfigurationParameters((prev) => prev.map((item) => (item.parameter_id === parameter.parameter_id ? { ...item, value: result.new_value } : item)))
        setSavedConfigurationIds((prev) => ({ ...prev, [parameter.parameter_id]: true }))
      }
      const hwNote = result.hardware_applied
        ? ' (applied to physical camera)'
        : result.hardware_status === 'pending_agent_offline'
          ? ' (saved in DB; camera agent offline)'
          : result.hardware_error
            ? ` (saved in DB; hardware: ${result.hardware_error})`
            : ''
      setMessage(`${parameter.name} saved successfully${hwNote}.`)
      if (configurationCameraId) {
        const hist = await getCameraConfigurationHistory(configurationCameraId, 25).catch(() => null)
        if (hist) setConfigurationHistory(hist.history || [])
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setSavingParameterId(null)
    }
  }

  function updateParameterForm(name, value) {
    setParameterForm((prev) => ({ ...prev, [name]: value }))
  }

  function getSelectedFormDataType(typeId = parameterForm.parameter_type_id) {
    const selectedType = parameterTypes.find((item) => String(item.id) === String(typeId))
    return selectedType?.configuration_schema?.data_type || 'string'
  }

  function handleParameterTypeChange(nextTypeId) {
    const nextDataType = getSelectedFormDataType(nextTypeId)
    const isNumeric = nextDataType === 'integer' || nextDataType === 'number'
    setParameterForm((prev) => {
      const prevDataType = getSelectedFormDataType(prev.parameter_type_id)
      const shouldResetDefault = !editingParameterId || prevDataType !== nextDataType || !isValueCompatibleWithType(prev.default_value, nextDataType)
      return {
        ...prev,
        parameter_type_id: String(nextTypeId),
        default_value: shouldResetDefault ? defaultValueForDataType(nextDataType) : prev.default_value,
        minimum: isNumeric ? prev.minimum : '',
        maximum: isNumeric ? prev.maximum : '',
      }
    })
  }

  function parseDefaultValue(dataType) {
    const raw = String(parameterForm.default_value ?? '').trim()
    if (dataType === 'boolean') {
      if (raw.toLowerCase() === 'true') return true
      if (raw.toLowerCase() === 'false') return false
      throw new Error('Boolean default value must be true or false.')
    }
    if (dataType === 'integer') {
      const parsed = Number(raw)
      if (raw === '' || !Number.isInteger(parsed)) throw new Error('Integer default value must be a whole number.')
      return parsed
    }
    if (dataType === 'number') {
      const parsed = Number(raw)
      if (raw === '' || !Number.isFinite(parsed)) throw new Error('Decimal default value must be a valid number.')
      return parsed
    }
    return parameterForm.default_value
  }

  function parseOptions(dataType) {
    if (!parameterForm.options.trim()) return []
    const items = parameterForm.options.split(',').map((v) => v.trim()).filter(Boolean)
    if (dataType === 'integer') {
      return items.map((item) => {
        const parsed = Number(item)
        if (!Number.isInteger(parsed)) throw new Error(`Option "${item}" must be a whole integer.`)
        return parsed
      })
    }
    if (dataType === 'number') {
      return items.map((item) => {
        const parsed = Number(item)
        if (!Number.isFinite(parsed)) throw new Error(`Option "${item}" must be a valid number.`)
        return parsed
      })
    }
    if (dataType === 'boolean') {
      return items.map((item) => {
        if (item.toLowerCase() === 'true') return true
        if (item.toLowerCase() === 'false') return false
        throw new Error(`Option "${item}" must be true or false.`)
      })
    }
    return items
  }

  function resetParameterForm() {
    const activeTypes = parameterTypes.filter((item) => item.is_active !== false)
    const firstType = activeTypes[0] || parameterTypes[0]
    const firstDataType = firstType?.configuration_schema?.data_type || 'boolean'
    setParameterForm({
      name: '', key: '', description: '', parameter_type_id: String(firstType?.id || 1),
      default_value: defaultValueForDataType(firstDataType), minimum: '', maximum: '', options: '',
    })
  }

  async function saveParameterDefinition(event) {
    event.preventDefault()
    if (!superAdmin) return
    libraryVersionRef.current += 1
    setWorking(true)
    clearNotice()
    try {
      const selectedType = parameterTypes.find((item) => String(item.id) === String(parameterForm.parameter_type_id))
      if (!selectedType) throw new Error('Select a valid parameter type.')
      const dataType = selectedType.configuration_schema?.data_type || 'string'
      const rules = {}
      const isNumeric = dataType === 'integer' || dataType === 'number'
      if (isNumeric && parameterForm.minimum !== '') rules.min = Number(parameterForm.minimum)
      if (isNumeric && parameterForm.maximum !== '') rules.max = Number(parameterForm.maximum)
      const options = parseOptions(dataType)
      const body = {
        name: parameterForm.name.trim(),
        key: parameterForm.key.trim().toLowerCase().replace(/\s+/g, '_'),
        description: parameterForm.description.trim() || null,
        parameter_type_id: Number(parameterForm.parameter_type_id),
        default_value: parseDefaultValue(dataType),
        validation_rules: rules,
        options,
      }
      const updateBody = {
        name: body.name, description: body.description, parameter_type_id: body.parameter_type_id,
        default_value: body.default_value, validation_rules: body.validation_rules, options: body.options,
      }
      const result = editingParameterId
        ? await updateCameraParameterDefinition(editingParameterId, updateBody)
        : await createCameraParameter(body)
      setMessage(result.message || (editingParameterId ? 'Parameter definition updated.' : 'Parameter definition created. Assign it to cameras in Camera Parameter Allocation.'))
      setEditingParameterId(null)
      setIsParameterFormOpen(false)
      resetParameterForm()
      await loadDashboard({ silent: true })
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  function beginEditParameter(parameter) {
    setEditingParameterId(parameter.id)
    setConfirmDeleteParameterId(null)
    setParameterForm({
      name: parameter.name || '',
      key: parameter.key || '',
      description: parameter.description || '',
      parameter_type_id: String(parameter.parameter_type_id),
      default_value: parameter.default_value === undefined || parameter.default_value === null ? '' : String(parameter.default_value),
      minimum: String(parameter.validation_rules?.min ?? parameter.validation_rules?.minimum ?? ''),
      maximum: String(parameter.validation_rules?.max ?? parameter.validation_rules?.maximum ?? ''),
      options: (parameter.options || []).join(', '),
    })
    setIsParameterFormOpen(false)
    clearNotice()
  }

  function cancelEditParameter() {
    setEditingParameterId(null)
    resetParameterForm()
    clearNotice()
  }

  async function toggleDefinitionActive(parameter) {
    if (!superAdmin) return
    libraryVersionRef.current += 1
    setWorking(true)
    clearNotice()
    setConfirmDeleteParameterId(null)
    try {
      await setCameraParameterActive(parameter.id, !parameter.is_active)
      setMessage(`${parameter.name} ${parameter.is_active ? 'deactivated' : 'activated'}.`)
      await loadDashboard({ silent: true })
      if (parameterCameraId) await selectParameterCamera(parameterCameraId, { preserveNotice: true })
      if (configurationCameraId) await selectConfigurationCamera(configurationCameraId, { preserveNotice: true })
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function handleDeleteParameter(parameter) {
    if (!superAdmin) return
    libraryVersionRef.current += 1
    setWorking(true)
    clearNotice()
    try {
      const result = await deleteCameraParameter(parameter.id)
      setConfirmDeleteParameterId(null)
      if (editingParameterId === parameter.id) {
        setEditingParameterId(null)
        resetParameterForm()
      }
      setMessage(result.message || `Parameter '${parameter.name}' deleted successfully.`)
      await loadDashboard({ silent: true })
      if (parameterCameraId) await selectParameterCamera(parameterCameraId, { preserveNotice: true })
      if (configurationCameraId) await selectConfigurationCamera(configurationCameraId, { preserveNotice: true })
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  function togglePolicyParameter(parameterId) {
    const id = Number(parameterId)
    policyVersionRef.current += 1
    policyDirtyRef.current = true
    setSelectedPolicyParameterIds((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]))
  }

  function selectAllPolicyParameters() {
    policyVersionRef.current += 1
    policyDirtyRef.current = true
    setSelectedPolicyParameterIds(definitions.map((p) => Number(p.id)))
  }

  function clearAllPolicyParameters() {
    policyVersionRef.current += 1
    policyDirtyRef.current = true
    setSelectedPolicyParameterIds([])
  }

  async function saveSelectedPolicies(event) {
    event.preventDefault()
    if (!superAdmin) {
      setError('Only Super Admin can manage Admin role access policies.')
      return
    }
    policyVersionRef.current += 1
    const saveVersion = policyVersionRef.current
    setWorking(true)
    clearNotice()
    try {
      const result = await syncAdminEditPolicies(selectedPolicyParameterIds)
      const policyResult = await getParameterPolicies()
      const nextPolicies = listFrom(policyResult, 'policies')
      policyVersionRef.current += 1
      if (policyVersionRef.current === saveVersion + 1) {
        policyDirtyRef.current = false
        setPolicies(nextPolicies)
        setSelectedPolicyParameterIds(nextPolicies.filter((item) => item.role === 'admin' && item.can_edit).map((item) => Number(item.parameter_id)))
      }
      if (configurationCameraId) await selectConfigurationCamera(configurationCameraId, { preserveNotice: true })
      setMessage(result.message || `Admin role policies saved (${selectedPolicyParameterIds.length} editable).`)
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function handlePermissionUserChange(userId) {
    permVersionRef.current += 1
    const requestVersion = permVersionRef.current
    permDirtyRef.current = false
    setPermissionForm({ user_id: userId, camera_id: '' })
    setPermissionAllocatedCameras([])
    setPermissionCameraParameters([])
    setSelectedPermissionParameterIds([])
    setPermissionAccessLevels({})
    clearNotice()
    if (!userId) return
    setPermissionLoading(true)
    try {
      const result = await getUserCameraAssignments(userId)
      if (permVersionRef.current !== requestVersion) return
      const rows = listFrom(result, 'assignments', ['cameras'])
      setPermissionAllocatedCameras(rows.filter((item) => String(item.status || '').toLowerCase() === 'allocated' && item.is_active !== false))
    } catch (err) {
      if (permVersionRef.current === requestVersion) setError(err.message || 'Unable to load this user’s allocated cameras.')
    } finally {
      if (permVersionRef.current === requestVersion) setPermissionLoading(false)
    }
  }

  async function handlePermissionCameraChange(cameraId, explicitUserId = null, { preserveNotice = false } = {}) {
    const targetUserId = explicitUserId ?? permissionForm.user_id
    permVersionRef.current += 1
    const requestVersion = permVersionRef.current
    permDirtyRef.current = false
    setPermissionForm({ user_id: targetUserId, camera_id: cameraId })
    setPermissionCameraParameters([])
    setSelectedPermissionParameterIds([])
    setPermissionAccessLevels({})
    if (!preserveNotice) clearNotice()
    if (!cameraId || !targetUserId) return
    setPermissionLoading(true)
    try {
      const [assignmentsResult, latestPermissionsResult] = await Promise.all([
        getCameraParameterAssignments(cameraId),
        superAdmin ? getCameraPermissions() : getAdminCameraPermissions(),
      ])
      if (permVersionRef.current !== requestVersion) return
      const cameraParameters = listFrom(assignmentsResult, 'parameters')
      const latestPermissions = listFrom(latestPermissionsResult, 'permissions', ['camera_permissions'])
      setPermissions(latestPermissions)
      setPermissionCameraParameters(cameraParameters)
      syncPermissionSelection(cameraParameters, latestPermissions, targetUserId, cameraId)
    } catch (err) {
      if (permVersionRef.current === requestVersion) setError(err.message || 'Unable to load parameters assigned to this camera.')
    } finally {
      if (permVersionRef.current === requestVersion) setPermissionLoading(false)
    }
  }

  function togglePermissionParameter(parameterId) {
    const id = String(parameterId)
    permVersionRef.current += 1
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    const willSelect = !selectedPermissionParameterIds.includes(id)
    setSelectedPermissionParameterIds((prev) => (willSelect ? [...prev, id] : prev.filter((v) => v !== id)))
    setPermissionAccessLevels((prev) => ({ ...prev, [id]: willSelect ? (prev[id] || 'none') : 'none' }))
  }

  function selectAllPermissionParameters() {
    permVersionRef.current += 1
    permDirtyRef.current = true
    setSelectedPermissionParameterIds(permissionCameraParameters.map((item) => String(item.parameter_id ?? item.id)))
  }

  function clearPermissionParameters() {
    permVersionRef.current += 1
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    setSelectedPermissionParameterIds([])
    setPermissionAccessLevels((prev) => {
      const next = { ...prev }
      permissionCameraParameters.forEach((item) => {
        next[String(item.parameter_id ?? item.id)] = 'none'
      })
      return next
    })
  }

  function changePermissionAccessLevel(parameterId, accessLevel) {
    const id = String(parameterId)
    permVersionRef.current += 1
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    setPermissionAccessLevels((prev) => ({ ...prev, [id]: accessLevel }))
    setSelectedPermissionParameterIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
  }

  function applyBulkPermissionAccess(accessLevel) {
    if (selectedPermissionParameterIds.length === 0) return
    permVersionRef.current += 1
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    setPermissionAccessLevels((prev) => {
      const next = { ...prev }
      selectedPermissionParameterIds.forEach((id) => { next[id] = accessLevel })
      return next
    })
  }

  async function savePermission(event) {
    event.preventDefault()
    if (!permissionForm.user_id || !permissionForm.camera_id) {
      setError('Select a user and one of that user’s allocated cameras.')
      return
    }
    if (permissionCameraParameters.length === 0) {
      setError('No camera parameters are assigned to this camera yet.')
      return
    }
    permVersionRef.current += 1
    const saveVersion = permVersionRef.current
    setWorking(true)
    clearNotice()
    setPermissionSavedMessage('')
    try {
      const payloadPermissions = selectedPermissionParameterIds.map((parameterId) => ({
        parameter_id: Number(parameterId),
        access_level: permissionAccessLevels[parameterId] === 'edit' ? 'edit' : permissionAccessLevels[parameterId] === 'view' ? 'view' : 'none',
      }))
      const userIdNum = Number(permissionForm.user_id)
      const cameraIdNum = Number(permissionForm.camera_id)
      const result = superAdmin
        ? await saveBulkCameraPermissions(userIdNum, cameraIdNum, payloadPermissions)
        : await saveBulkAdminCameraPermissions(userIdNum, cameraIdNum, payloadPermissions)
      const latest = superAdmin ? await getCameraPermissions() : await getAdminCameraPermissions()
      const latestPermissions = listFrom(latest, 'permissions', ['camera_permissions'])
      permVersionRef.current += 1
      if (permVersionRef.current === saveVersion + 1) {
        permDirtyRef.current = false
        setPermissions(latestPermissions)
        syncPermissionSelection(permissionCameraParameters, latestPermissions, userIdNum, cameraIdNum)
      }
      const savedMessage = result.message || `Saved successfully! ${payloadPermissions.length} parameter permission(s) updated for this user and camera.`
      setPermissionSavedMessage(savedMessage)
      setMessage(savedMessage)
    } catch (err) {
      setError(err.message || 'Unable to save user parameter permissions.')
    } finally {
      setWorking(false)
    }
  }

  return {
    users,
    normalUsers,
    cameras,
    activeCameras,
    catalog,
    parameterTypes,
    definitions,
    activeDefinitionsCount,
    policies,
    adminEditableCount,
    permissions,
    userViewGrantCount,
    queueStatus,
    dlqMessages,
    passengerValidations,
    todayValidationSummary,
    lastRefreshedAt,
    auditEntries,
    systemMonitoring,
    alertsPayload,
    reprocessingDlqId,
    setReprocessingDlqId,
    workerControlBusy,
    setWorkerControlBusy,
    mqttControlBusy,
    setMqttControlBusy,
    wsStatus,
    loading,
    working,
    setWorking,
    message,
    setMessage,
    error,
    setError,
    clearNotice,
    loadDashboard,
    handleSilentRefresh,
    // Camera management
    editingCameraId,
    setEditingCameraId,
    editCameraForm,
    setEditCameraForm,
    beginEditCamera,
    handleUpdateCamera,
    handleCameraCreated,
    handleCameraUpdated,
    handleCameraDeleted,
    toggleCameraStream,
    confirmDeactivateTarget,
    setConfirmDeactivateTarget,
    // Users
    toggleUserActive,
    selectedUser,
    selectedCameraIds,
    assignments,
    assignmentAuditLogs,
    handleUserChange,
    toggleSelectedCamera,
    allocateSelectedCameras,
    revokeAssignment,
    refreshAssignmentAuditLogs,
    toggleAssignment,
    // Parameter allocation
    parameterCameraId,
    assignedParameterIds,
    selectParameterCamera,
    toggleParameterAssignment,
    selectAllParameterAssignments,
    clearParameterAssignments,
    saveParameterAssignments,
    // Camera configuration
    configurationCameraId,
    configurationParameters,
    configurationHistory,
    configurationLoading,
    savingParameterId,
    savedConfigurationIds,
    selectConfigurationCamera,
    changeConfigurationValue,
    saveConfigurationValue,
    // Parameter library
    editingParameterId,
    setEditingParameterId,
    confirmDeleteParameterId,
    setConfirmDeleteParameterId,
    parameterForm,
    isParameterFormOpen,
    setIsParameterFormOpen,
    updateParameterForm,
    getSelectedFormDataType,
    handleParameterTypeChange,
    resetParameterForm,
    saveParameterDefinition,
    beginEditParameter,
    cancelEditParameter,
    toggleDefinitionActive,
    handleDeleteParameter,
    // Role access policies
    selectedPolicyParameterIds,
    togglePolicyParameter,
    selectAllPolicyParameters,
    clearAllPolicyParameters,
    saveSelectedPolicies,
    // User parameter permissions
    permissionForm,
    permissionAllocatedCameras,
    permissionCameraParameters,
    selectedPermissionParameterIds,
    permissionAccessLevels,
    permissionLoading,
    permissionSavedMessage,
    handlePermissionUserChange,
    handlePermissionCameraChange,
    togglePermissionParameter,
    selectAllPermissionParameters,
    clearPermissionParameters,
    changePermissionAccessLevel,
    applyBulkPermissionAccess,
    savePermission,
  }
}
