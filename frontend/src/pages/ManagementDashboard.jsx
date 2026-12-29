import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Bell,
  Camera,
  Database,
  FileBarChart2,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  MessageSquareText,
  Radio,
  Server,
  Settings,
  ShieldCheck,
  Sliders,
  UserCheck,
  UserCog,
  Users,
} from 'lucide-react'
import { AppShell } from '../components/layout/AppShell'
import { Dialog, DisconnectedBanner, StatusIndicator } from '../components/ui'
import { DynamicAddCameraPanel } from '../components/camera/DynamicAddCameraPanel'
import { RegisteredCameraCardGrid } from '../components/camera/RegisteredCameraCardGrid'
import { wsService } from '../services/wsService'
import { OverviewSection } from './sections/OverviewSection'
import { LiveCameraStatusSection } from './sections/LiveCameraStatusSection'
import { PassengerValidationSection } from './sections/PassengerValidationSection'
import { MessageExplorerSection } from './sections/MessageExplorerSection'
import { QueueManagementSection } from './sections/QueueManagementSection'
import { SystemMonitoringSection } from './sections/SystemMonitoringSection'
import { AlertsSection } from './sections/AlertsSection'
import { ReportsHistorySection } from './sections/ReportsHistorySection'
import { SettingsSection } from './sections/SettingsSection'
import {
  AdminAuditReportsSection,
  AdminCameraManagementSection,
  AdminOverviewSection,
  AdminUserManagementSection,
} from './sections/AdminPanelSections'
import {
  allocateCamerasToUser,
  changeCameraAssignmentStatus,
  revokeCameraFromUser,
  getAssignmentAuditLogs,
  getCameraConfigurationHistory,
  createCamera,
  createCameraParameter,
  createManagedUser,
  deleteCameraParameter,
  getAdminCameras,
  getAdminCameraScope,
  getAdminParameterCatalog,
  getAdminParameterLibrary,
  getAdminParameterTypes,
  getAdminCameraPermissions,
  getAdminUsers,
  getCameraParameterAssignments,
  getCameraPermissions,
  getParameterTypes,
  getParameterPolicies,
  getSuperAdminParameters,
  getUserCameraAssignments,
  saveCameraParameterAssignments,
  saveBulkCameraPermissions,
  saveBulkAdminCameraPermissions,
  setAdminCameraScope,
  setCameraOnlineStatus,
  setManagedUserActive,
  syncAdminEditPolicies,
  updateAssignedCameraParameter,
  updateCamera,
  updateCameraParameterDefinition,
  updateAdminParameterDefinition,
  updateManagedUser,
  setCameraActive,
  setCameraParameterActive,
  setAdminParameterActive,
  getAssignedCameraParameters,
  getQueueStatus,
  getQueueDlq,
  reprocessDlqEntry,
  pauseWorkerProcessing,
  resumeWorkerProcessing,
  disconnectMqtt,
  reconnectMqtt,
  getQueueAudit,
  getPassengerValidations,
  getPassengerValidationsPaged,
  getSystemMonitoring,
  getMonitoringAlerts,
  acknowledgeMonitoringAlert,
  updateMonitoringThresholds,
} from '../services/apiService'
import '../styles/parameter-management.css'

const LIVE_SYNC_INTERVAL_MS = 3000

const SUPER_ADMIN_ONLY_SECTIONS = new Set(['access-policies'])

const NAV_GROUPS = [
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
      ['live-cameras', 'Live Camera Status', Radio],
      ['passenger-validation', 'Passenger Validation', UserCheck],
      ['alerts', 'Alerts & Notifications', Bell],
    ],
  },
  {
    id: 'monitoring',
    label: 'DATA & MONITORING',
    items: [
      ['message-explorer', 'Message Explorer', MessageSquareText],
      ['queue-monitor', 'Queue Management', Activity],
      ['system-monitoring', 'System Health', Server],
      ['reports', 'Reports & History', FileBarChart2],
    ],
  },
  {
    id: 'configuration',
    label: 'CONFIGURATION',
    items: [
      ['cameras', 'Camera Management', Camera],
      ['parameter-library', 'Parameter Library', Database],
      ['parameter-allocation', 'Camera Parameter Allocation', ListChecks],
      ['configuration', 'Camera Configuration', Sliders],
    ],
  },
  {
    id: 'administration',
    label: 'ADMINISTRATION',
    items: [
      ['users', 'User Management', Users],
      ['users-cameras', 'User & Camera Allocation', UserCog],
      ['user-permissions', 'User Parameter Permissions', KeyRound],
      ['access-policies', 'Role Access Policies', ShieldCheck],
      ['settings', 'Settings', Settings],
    ],
  },
]

const NAV_SHARED = NAV_GROUPS.flatMap((group) => group.items)

const VALID_SECTIONS = new Set(NAV_SHARED.map(([id]) => id))

function readSectionFromUrl() {
  const seg = window.location.pathname.replace(/^\/+|\/+$/g, '')
  return VALID_SECTIONS.has(seg) ? seg : 'overview'
}

function defaultValueForDataType(dataType) {
  if (dataType === 'boolean') return 'true'
  if (dataType === 'integer') return '0'
  if (dataType === 'number') return '0.0'
  return ''
}

function isValueCompatibleWithType(rawValue, dataType) {
  const raw = String(rawValue ?? '').trim()
  if (dataType === 'boolean') return raw === 'true' || raw === 'false'
  if (dataType === 'integer') return raw !== '' && Number.isInteger(Number(raw))
  if (dataType === 'number') return raw !== '' && Number.isFinite(Number(raw))
  return true
}

function listFrom(data, key, alternateKeys = []) {
  if (Array.isArray(data)) return data
  for (const candidate of [key, ...alternateKeys]) {
    if (Array.isArray(data?.[candidate])) return data[candidate]
  }
  return []
}

function valueForInput(parameter) {
  const type = parameter.data_type || parameter.configuration_schema?.data_type
  if (type === 'boolean') return 'boolean'
  if (type === 'integer' || type === 'number') return 'number'
  return 'text'
}

function ManagementDashboard({ session, onLogout, superAdmin = false }) {
  const [section, setSection] = useState(readSectionFromUrl)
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
  const canControlMqtt = Boolean(superAdmin || session?.role === 'admin' || session?.role === 'super_admin')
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

  const [selectedPolicyParameterIds, setSelectedPolicyParameterIds] = useState([])

  const [permissionForm, setPermissionForm] = useState({
    user_id: '', camera_id: '',
  })
  const [permissionAllocatedCameras, setPermissionAllocatedCameras] = useState([])
  const [permissionCameraParameters, setPermissionCameraParameters] = useState([])
  const [selectedPermissionParameterIds, setSelectedPermissionParameterIds] = useState([])
  const [permissionAccessLevels, setPermissionAccessLevels] = useState({})
  const [permissionLoading, setPermissionLoading] = useState(false)
  const [permissionSavedMessage, setPermissionSavedMessage] = useState('')
  const [isParameterFormOpen, setIsParameterFormOpen] = useState(false)
  const [isCameraFormOpen, setIsCameraFormOpen] = useState(false)
  const [newCameraName, setNewCameraName] = useState('')
  const [newCameraIp, setNewCameraIp] = useState('')
  const [newCameraStreamUrl, setNewCameraStreamUrl] = useState('')
  const [newCameraActive, setNewCameraActive] = useState(true)
  const [editingCameraId, setEditingCameraId] = useState(null)
  const [editCameraForm, setEditCameraForm] = useState({ camera_name: '', ip_address: '', stream_url: '' })

  const [newUserForm, setNewUserForm] = useState({
    username: '', password: '', full_name: '', phone_number: '', age: '25', role: 'user',
  })
  const [editingUserId, setEditingUserId] = useState(null)
  const [editUserForm, setEditUserForm] = useState({ full_name: '', phone_number: '', age: '', password: '' })
  const [scopeAdminId, setScopeAdminId] = useState('')
  const [scopeCameraIds, setScopeCameraIds] = useState([])

  const syncInFlightRef = useRef(false)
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

  const navGroups = useMemo(
    () =>
      NAV_GROUPS.map((group) => ({
        ...group,
        items: superAdmin
          ? group.items
          : group.items.filter(([id]) => !SUPER_ADMIN_ONLY_SECTIONS.has(id)),
      })).filter((group) => group.items.length > 0),
    [superAdmin],
  )
  const navItems = useMemo(
    () => navGroups.flatMap((group) => group.items),
    [navGroups],
  )
  const normalUsers = useMemo(
    () => users.filter((user) => user.role === 'user'),
    [users]
  )
  const activeCameras = useMemo(
    () => cameras.filter((camera) => camera.is_active),
    [cameras]
  )
  const activeDefinitionsCount = useMemo(
    () => definitions.filter((item) => item.is_active).length,
    [definitions]
  )
  const adminEditableCount = useMemo(
    () => policies.filter((item) => item.role === 'admin' && item.can_edit).length,
    [policies]
  )
  const userViewGrantCount = useMemo(
    () => permissions.filter((item) => item.access_level === 'view').length,
    [permissions]
  )

  function clearNotice() {
    setError('')
    setMessage('')
    setPermissionSavedMessage('')
  }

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
      // Default access for unassigned parameters is 'none' (No access).
      existingLevels[pid] = match
        ? (match.access_level === 'edit' ? 'edit' : match.access_level === 'view' ? 'view' : 'none')
        : 'none'
    })
    setPermissionAccessLevels(existingLevels)
    setSelectedPermissionParameterIds(current.map((item) => String(item.parameter_id)))
  }

  const loadDashboard = useCallback(async ({ silent = false } = {}) => {
    if (syncInFlightRef.current && silent) return
    syncInFlightRef.current = true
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
        superAdmin ? getSuperAdminParameters() : getAdminParameterCatalog(),
        superAdmin ? getSuperAdminParameters() : getAdminParameterLibrary(),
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
      if (queueResult && typeof queueResult === 'object') {
        setQueueStatus(queueResult)
      }
      if (dlqResult && Array.isArray(dlqResult.messages)) {
        setDlqMessages(dlqResult.messages)
      }
      if (Array.isArray(validationsResult)) {
        setPassengerValidations(validationsResult)
      }
      if (todaySummaryResult?.summary && typeof todaySummaryResult.summary === 'object') {
        setTodayValidationSummary(todaySummaryResult.summary)
      }
      setLastRefreshedAt(new Date().toISOString())
      if (auditResult && Array.isArray(auditResult.entries)) {
        setAuditEntries(auditResult.entries)
      }
      if (monitoringResult && typeof monitoringResult === 'object') {
        setSystemMonitoring(monitoringResult)
      }
      if (alertsResult && Array.isArray(alertsResult.alerts)) {
        setAlertsPayload(alertsResult)
      }
      const nextUsers = listFrom(userResult, 'users')
      const nextCameras = listFrom(cameraResult, 'cameras')
      const nextCatalog = listFrom(catalogResult, 'parameters')
      const nextDefinitions = listFrom(libraryResult, 'parameters')
      const nextPolicies = listFrom(policyResult, 'policies')
      const nextPermissions = listFrom(permissionResult, 'permissions', ['camera_permissions'])

      setUsers(nextUsers)
      if (cameraVersionRef.current === startCameraVersion) {
        const filteredCams = nextCameras.filter((cam) => !deletedCameraIdsRef.current.has(Number(cam.id)))
        setCameras(filteredCams)
      }
      if (libraryVersionRef.current === startLibraryVersion) {
        setCatalog(nextCatalog.filter((item) => item.is_active !== false))
        setDefinitions(nextDefinitions)
      }
      setParameterTypes(listFrom(typesResult, 'types', ['parameter_types']))
      if (policyVersionRef.current === startPolicyVersion) {
        setPolicies(nextPolicies)
        if (!policyDirtyRef.current) {
          setSelectedPolicyParameterIds(
            nextPolicies
              .filter((item) => item.role === 'admin' && item.can_edit)
              .map((item) => Number(item.parameter_id))
          )
        }
      }
      if (permVersionRef.current === startPermVersion) {
        setPermissions(nextPermissions)
      }

      if (
        editingParameterIdRef.current &&
        !nextDefinitions.some((item) => Number(item.id) === Number(editingParameterIdRef.current))
      ) {
        setEditingParameterId(null)
      }

      if (silent) {
        const activeIds = new Set(
          nextCameras.filter((cam) => cam.is_active).map((cam) => String(cam.id))
        )

        const curUser = selectedUserRef.current
        if (curUser) {
          const userAssignRes = await getUserCameraAssignments(curUser).catch(() => null)
          if (
            userAssignRes &&
            userAllocVersionRef.current === startUserAllocVersion &&
            String(selectedUserRef.current) === String(curUser)
          ) {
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
            if (
              camParamRes &&
              paramAllocVersionRef.current === startParamAllocVersion &&
              String(parameterCameraIdRef.current) === String(curParamCam) &&
              !paramAllocDirtyRef.current
            ) {
              setAssignedParameterIds(camParamRes.parameter_ids || [])
            }
          }
        }

        const curConfigCam = configurationCameraIdRef.current
        if (curConfigCam && configVersionRef.current === startConfigVersion) {
          try {
            const cfgRes = await getAssignedCameraParameters(curConfigCam)
            if (
              configVersionRef.current === startConfigVersion &&
              String(configurationCameraIdRef.current) === String(curConfigCam)
            ) {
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
            if (
              configVersionRef.current === startConfigVersion &&
              String(configurationCameraIdRef.current) === String(curConfigCam) &&
              (cfgErr.status === 403 || cfgErr.status === 404)
            ) {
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
              const stillValid = allocRows.some(
                (item) => String(item.camera_id ?? item.id) === String(curPerm.camera_id)
              )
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
      if (!silent) {
        setError(err.message || 'Unable to load management data.')
      }
    } finally {
      syncInFlightRef.current = false
      if (!silent) setLoading(false)
    }
  }, [superAdmin])

  const handleCameraCreated = useCallback((camera) => {
    if (!camera || !camera.id) return
    const cid = Number(camera.id)
    deletedCameraIdsRef.current.delete(cid)
    cameraVersionRef.current += 1
    setCameras((prev) => {
      const exists = prev.some((c) => Number(c.id) === cid)
      if (exists) {
        return prev.map((c) => (Number(c.id) === cid ? { ...c, ...camera } : c))
      }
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
    void loadDashboard({ silent: false })

    const triggerSilentSync = () => {
      if (document.visibilityState === 'visible') {
        void loadDashboard({ silent: true })
      }
    }

    const timerId = window.setInterval(triggerSilentSync, LIVE_SYNC_INTERVAL_MS)
    window.addEventListener('focus', triggerSilentSync)
    document.addEventListener('visibilitychange', triggerSilentSync)
    const onPopState = () => setSection(readSectionFromUrl())
    window.addEventListener('popstate', onPopState)

    let wsRefreshTimer = null
    const scheduleWsRefresh = () => {
      if (wsRefreshTimer) return
      wsRefreshTimer = window.setTimeout(() => {
        wsRefreshTimer = null
        void loadDashboard({ silent: true })
      }, 250)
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
                  ? {
                      ...cam.stream_health,
                      stream_started_by_admin: nextStarted,
                      streaming: envelope.data.streaming ?? cam.stream_health.streaming,
                    }
                  : cam.stream_health,
              }
            })
          )
        }
      } else if (envelope.event === 'worker.status' && envelope.data) {
        setQueueStatus((prev) =>
          prev
            ? {
                ...prev,
                worker: { ...prev.worker, ...envelope.data },
              }
            : prev
        )
      } else if (
        envelope.event === 'ws.reconnected' ||
        envelope.event === 'passenger.validation.created' ||
        envelope.event === 'device.updated' ||
        envelope.event === 'queue.updated' ||
        envelope.event === 'message.processed' ||
        envelope.event === 'message.failed' ||
        envelope.event === 'message.dlq' ||
        envelope.event === 'alert.resolved' ||
        envelope.event === 'alert.created'
      ) {
        scheduleWsRefresh()
      }
    })
    if (token) {
      wsService.connect(token)
    }

    return () => {
      if (wsRefreshTimer) window.clearTimeout(wsRefreshTimer)
      unsubStatus()
      unsubEvents()
      wsService.disconnect()
      window.clearInterval(timerId)
      window.removeEventListener('focus', triggerSilentSync)
      document.removeEventListener('visibilitychange', triggerSilentSync)
      window.removeEventListener('popstate', onPopState)
    }
  }, [loadDashboard, handleCameraCreated, handleCameraUpdated, handleCameraDeleted, session?.access_token])

  useEffect(() => {
    if (!superAdmin && section === 'access-policies') {
      setSection('overview')
    }
  }, [superAdmin, section])

  function handleNavigate(nextSection) {
    setSection(nextSection)
    const nextPath = `/${nextSection}`
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath)
    }
    clearNotice()
    setConfirmDeleteParameterId(null)
    if (
      nextSection === 'overview' ||
      nextSection === 'users' ||
      nextSection === 'cameras' ||
      nextSection === 'live-cameras' ||
      nextSection === 'parameter-library' ||
      nextSection === 'access-policies' ||
      nextSection === 'passenger-validation' ||
      nextSection === 'message-explorer' ||
      nextSection === 'queue-monitor' ||
      nextSection === 'system-monitoring' ||
      nextSection === 'alerts' ||
      nextSection === 'reports'
    ) {
      loadDashboard({ silent: true })
    } else if (nextSection === 'configuration' && configurationCameraId) {
      selectConfigurationCamera(configurationCameraId, { preserveNotice: true })
    } else if (nextSection === 'parameter-allocation' && parameterCameraId) {
      selectParameterCamera(parameterCameraId, { preserveNotice: true })
    }
  }

  async function handleCreateCamera(event) {
    event.preventDefault()
    if (!superAdmin) return
    const trimmed = newCameraName.trim()
    if (trimmed.length < 2) {
      setError('Camera name must be at least 2 characters.')
      return
    }
    setWorking(true)
    clearNotice()
    try {
      const payload = { camera_name: trimmed, is_active: newCameraActive }
      if (newCameraIp.trim()) payload.ip_address = newCameraIp.trim()
      if (newCameraStreamUrl.trim()) payload.stream_url = newCameraStreamUrl.trim()
      const result = await createCamera(payload)
      setNewCameraName('')
      setNewCameraIp('')
      setNewCameraStreamUrl('')
      setNewCameraActive(true)
      setIsCameraFormOpen(false)
      await loadDashboard({ silent: true })
      setMessage(result.message || `Camera '${trimmed}' created successfully.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  function beginEditCamera(camera) {
    setEditingCameraId(camera.id)
    setEditCameraForm({
      camera_name: camera.camera_name || '',
      ip_address: camera.ip_address || '',
      stream_url: camera.stream_url || '',
    })
    clearNotice()
  }

  async function handleUpdateCamera(event) {
    event.preventDefault()
    if (!superAdmin || !editingCameraId) return
    setWorking(true)
    clearNotice()
    try {
      const payload = {
        camera_name: editCameraForm.camera_name.trim(),
        ip_address: editCameraForm.ip_address.trim() || null,
        stream_url: editCameraForm.stream_url.trim() || null,
      }
      const result = await updateCamera(editingCameraId, payload)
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
    if (!superAdmin) return
    setWorking(true)
    clearNotice()
    try {
      const currentlyStreaming = camera.is_active !== false && camera.is_online !== false
      if (currentlyStreaming) {
        await setCameraOnlineStatus(camera.id, false)
        setMessage(`${camera.camera_name} set to Non-Stream.`)
      } else {
        if (camera.is_active === false) {
          await setCameraActive(camera.id, true)
        }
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

  async function handleCreateUser(event) {
    event.preventDefault()
    if (!superAdmin) return
    setWorking(true)
    clearNotice()
    try {
      const result = await createManagedUser({
        username: newUserForm.username.trim(),
        password: newUserForm.password,
        full_name: newUserForm.full_name.trim(),
        phone_number: newUserForm.phone_number.trim(),
        age: Number(newUserForm.age),
        role: newUserForm.role,
      })
      setNewUserForm({ username: '', password: '', full_name: '', phone_number: '', age: '25', role: 'user' })
      await loadDashboard({ silent: true })
      setMessage(result.message || 'User created successfully.')
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  function beginEditUser(user) {
    setEditingUserId(user.id)
    setEditUserForm({
      full_name: user.full_name || '',
      phone_number: user.phone_number || '',
      age: String(user.age ?? ''),
      password: '',
    })
    clearNotice()
  }

  async function handleUpdateUser(event) {
    event.preventDefault()
    if (!superAdmin || !editingUserId) return
    setWorking(true)
    clearNotice()
    try {
      const payload = {
        full_name: editUserForm.full_name.trim(),
        phone_number: editUserForm.phone_number.trim(),
        age: Number(editUserForm.age),
      }
      if (editUserForm.password) payload.password = editUserForm.password
      const result = await updateManagedUser(editingUserId, payload)
      setEditingUserId(null)
      await loadDashboard({ silent: true })
      setMessage(result.message || 'User updated successfully.')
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

  async function handleSelectScopeAdmin(adminId) {
    setScopeAdminId(adminId)
    setScopeCameraIds([])
    clearNotice()
    if (!adminId) return
    try {
      const res = await getAdminCameraScope(adminId)
      setScopeCameraIds(res.camera_ids || [])
    } catch (err) {
      setError(err.message)
    }
  }

  async function saveAdminCameraScope() {
    if (!superAdmin || !scopeAdminId) return
    setWorking(true)
    clearNotice()
    try {
      const res = await setAdminCameraScope(scopeAdminId, scopeCameraIds)
      setMessage(res.message || 'Admin camera scope updated.')
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function toggleCameraActive(camera) {
    if (!superAdmin) return
    setWorking(true)
    clearNotice()
    try {
      const result = await setCameraActive(camera.id, !camera.is_active)
      await loadDashboard({ silent: true })
      setMessage(result.message || `${camera.camera_name} ${camera.is_active ? 'deactivated' : 'activated'}.`)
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
          nextAssignments.filter(
            (item) => String(item.status || '').toLowerCase() === 'allocated' && item.is_active !== false
          )
        )
      }
    } catch (err) {
      setError(err.message)
    }
  }

  function toggleSelectedCamera(cameraId) {
    setSelectedCameraIds((previous) => previous.includes(cameraId)
      ? previous.filter((id) => id !== cameraId)
      : [...previous, cameraId])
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
      if (paramAllocVersionRef.current === requestVersion) {
        setError(err.message)
      }
    }
  }

  function toggleParameterAssignment(parameterId) {
    paramAllocVersionRef.current += 1
    paramAllocDirtyRef.current = true
    setAssignedParameterIds((previous) => previous.includes(parameterId)
      ? previous.filter((id) => id !== parameterId)
      : [...previous, parameterId])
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
      if (configVersionRef.current === requestVersion) {
        setConfigurationLoading(false)
      }
    }
  }

  function changeConfigurationValue(parameterId, value) {
    configVersionRef.current += 1
    dirtyConfigIdsRef.current.add(Number(parameterId))
    setSavedConfigurationIds((previous) => ({ ...previous, [parameterId]: false }))
    setConfigurationParameters((previous) => previous.map((item) =>
      item.parameter_id === parameterId ? { ...item, value } : item
    ))
  }

  function coerceConfigurationValue(parameter) {
    const kind = valueForInput(parameter)
    const raw = parameter.value
    if (kind === 'boolean') {
      return raw === true || raw === 'true' || raw === 1
    }
    if (kind === 'number') {
      if (raw === '' || raw === null || raw === undefined) {
        throw new Error(`Enter a valid numeric value for ${parameter.name}.`)
      }
      const parsed = Number(raw)
      if (!Number.isFinite(parsed)) {
        throw new Error(`${parameter.name} requires a valid number.`)
      }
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
      const result = await updateAssignedCameraParameter(
        configurationCameraId, parameter.parameter_id, valueToSave
      )
      configVersionRef.current += 1
      if (configVersionRef.current === saveVersion + 1) {
        dirtyConfigIdsRef.current.delete(Number(parameter.parameter_id))
        setConfigurationParameters((previous) => previous.map((item) =>
          item.parameter_id === parameter.parameter_id ? { ...item, value: result.new_value } : item
        ))
        setSavedConfigurationIds((previous) => ({ ...previous, [parameter.parameter_id]: true }))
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
    setParameterForm((previous) => ({ ...previous, [name]: value }))
  }

  function getSelectedFormDataType(typeId = parameterForm.parameter_type_id) {
    const selectedType = parameterTypes.find((item) => String(item.id) === String(typeId))
    return selectedType?.configuration_schema?.data_type || 'string'
  }

  function handleParameterTypeChange(nextTypeId) {
    const nextDataType = getSelectedFormDataType(nextTypeId)
    const isNumeric = nextDataType === 'integer' || nextDataType === 'number'
    setParameterForm((previous) => {
      const prevDataType = getSelectedFormDataType(previous.parameter_type_id)
      const shouldResetDefault =
        !editingParameterId ||
        prevDataType !== nextDataType ||
        !isValueCompatibleWithType(previous.default_value, nextDataType)
      return {
        ...previous,
        parameter_type_id: String(nextTypeId),
        default_value: shouldResetDefault
          ? defaultValueForDataType(nextDataType)
          : previous.default_value,
        minimum: isNumeric ? previous.minimum : '',
        maximum: isNumeric ? previous.maximum : '',
      }
    })
  }

  function renderParameterDefaultInput() {
    const dataType = getSelectedFormDataType()
    if (dataType === 'boolean') {
      return (
        <select
          className="cc-input"
          value={String(parameterForm.default_value) === 'false' ? 'false' : 'true'}
          onChange={(event) => updateParameterForm('default_value', event.target.value)}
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
          onChange={(event) => updateParameterForm('default_value', event.target.value)}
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
          onChange={(event) => updateParameterForm('default_value', event.target.value)}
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
        onChange={(event) => updateParameterForm('default_value', event.target.value)}
        placeholder="Enter default text value"
      />
    )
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
      if (raw === '' || !Number.isInteger(parsed)) {
        throw new Error('Integer default value must be a whole number.')
      }
      return parsed
    }
    if (dataType === 'number') {
      const parsed = Number(raw)
      if (raw === '' || !Number.isFinite(parsed)) {
        throw new Error('Decimal default value must be a valid number.')
      }
      return parsed
    }
    return parameterForm.default_value
  }

  function parseOptions(dataType) {
    if (!parameterForm.options.trim()) return []
    const items = parameterForm.options.split(',').map((value) => value.trim()).filter(Boolean)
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
      name: '',
      key: '',
      description: '',
      parameter_type_id: String(firstType?.id || 1),
      default_value: defaultValueForDataType(firstDataType),
      minimum: '',
      maximum: '',
      options: '',
    })
  }

  async function createParameter(event) {
    event.preventDefault()
    if (!superAdmin && !editingParameterId) {
      setError('Only Super Admin can create new parameter definitions.')
      return
    }
    libraryVersionRef.current += 1
    setWorking(true)
    clearNotice()
    try {
      const selectedType = parameterTypes.find(
        (item) => String(item.id) === String(parameterForm.parameter_type_id)
      )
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
        name: body.name, description: body.description,
        parameter_type_id: body.parameter_type_id,
        default_value: body.default_value,
        validation_rules: body.validation_rules, options: body.options,
      }
      const result = editingParameterId
        ? (superAdmin
            ? await updateCameraParameterDefinition(editingParameterId, updateBody)
            : await updateAdminParameterDefinition(editingParameterId, updateBody))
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
    setSection('parameter-library')
    setIsParameterFormOpen(false)
    clearNotice()
  }

  function cancelEditParameter() {
    setEditingParameterId(null)
    resetParameterForm()
    clearNotice()
  }

  async function toggleDefinitionActive(parameter) {
    libraryVersionRef.current += 1
    setWorking(true)
    clearNotice()
    setConfirmDeleteParameterId(null)
    try {
      if (superAdmin) await setCameraParameterActive(parameter.id, !parameter.is_active)
      else await setAdminParameterActive(parameter.id, !parameter.is_active)
      setMessage(`${parameter.name} ${parameter.is_active ? 'deactivated' : 'activated'}.`)
      await loadDashboard({ silent: true })
      if (parameterCameraId) {
        await selectParameterCamera(parameterCameraId, { preserveNotice: true })
      }
      if (configurationCameraId) {
        await selectConfigurationCamera(configurationCameraId, { preserveNotice: true })
      }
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
      if (parameterCameraId) {
        await selectParameterCamera(parameterCameraId, { preserveNotice: true })
      }
      if (configurationCameraId) {
        await selectConfigurationCamera(configurationCameraId, { preserveNotice: true })
      }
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
    setSelectedPolicyParameterIds((previous) =>
      previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]
    )
  }

  async function saveSelectedPolicies(event) {
    event.preventDefault()
    if (!superAdmin) {
      setError('Only Super Admin can manage Admin role access policies.')
      setSection('overview')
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
        setSelectedPolicyParameterIds(
          nextPolicies
            .filter((item) => item.role === 'admin' && item.can_edit)
            .map((item) => Number(item.parameter_id))
        )
      }
      if (configurationCameraId) {
        await selectConfigurationCamera(configurationCameraId, { preserveNotice: true })
      }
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
      setPermissionAllocatedCameras(rows.filter((item) =>
        String(item.status || '').toLowerCase() === 'allocated' && item.is_active !== false
      ))
    } catch (err) {
      if (permVersionRef.current === requestVersion) {
        setError(err.message || 'Unable to load this user’s allocated cameras.')
      }
    } finally {
      if (permVersionRef.current === requestVersion) {
        setPermissionLoading(false)
      }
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
      if (permVersionRef.current === requestVersion) {
        setError(err.message || 'Unable to load parameters assigned to this camera.')
      }
    } finally {
      if (permVersionRef.current === requestVersion) {
        setPermissionLoading(false)
      }
    }
  }

  function togglePermissionParameter(parameterId) {
    const id = String(parameterId)
    permVersionRef.current += 1
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    const willSelect = !selectedPermissionParameterIds.includes(id)
    setSelectedPermissionParameterIds((previous) => (
      willSelect ? [...previous, id] : previous.filter((value) => value !== id)
    ))
    setPermissionAccessLevels((previous) => ({
      ...previous,
      [id]: willSelect ? (previous[id] || 'none') : 'none',
    }))
  }

  function changePermissionAccessLevel(parameterId, accessLevel) {
    const id = String(parameterId)
    permVersionRef.current += 1
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    setPermissionAccessLevels((previous) => ({ ...previous, [id]: accessLevel }))
    setSelectedPermissionParameterIds((previous) => (
      previous.includes(id) ? previous : [...previous, id]
    ))
  }

  function applyBulkPermissionAccess(accessLevel) {
    if (selectedPermissionParameterIds.length === 0) return
    permVersionRef.current += 1
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    setPermissionAccessLevels((previous) => {
      const next = { ...previous }
      selectedPermissionParameterIds.forEach((id) => {
        next[id] = accessLevel
      })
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
        access_level:
          permissionAccessLevels[parameterId] === 'edit'
            ? 'edit'
            : permissionAccessLevels[parameterId] === 'view'
              ? 'view'
              : 'none',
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

  function renderValueInput(parameter) {
    const kind = valueForInput(parameter)
    const disabled = parameter.can_edit === false

    if (Array.isArray(parameter.options) && parameter.options.length > 0) {
      return (
        <select
          className="cc-input"
          disabled={disabled}
          value={parameter.value ?? ''}
          onChange={(event) => {
            const raw = event.target.value
            const nextVal = kind === 'number' ? Number(raw) : kind === 'boolean' ? raw === 'true' : raw
            changeConfigurationValue(parameter.parameter_id, nextVal)
          }}
        >
          {parameter.options.map((option) => (
            <option key={String(option)} value={String(option)}>{String(option)}</option>
          ))}
        </select>
      )
    }
    if (kind === 'boolean') {
      return (
        <label className="cc-toggle">
          <input
            type="checkbox"
            disabled={disabled}
            checked={Boolean(parameter.value)}
            onChange={(event) => changeConfigurationValue(parameter.parameter_id, event.target.checked)}
          />
          <span>{parameter.value ? 'Enabled' : 'Disabled'}</span>
        </label>
      )
    }
    if (kind === 'number') {
      const rules = parameter.validation_rules || {}
      const schema = parameter.configuration_schema || {}
      const min = rules.min ?? rules.minimum ?? schema.minimum
      const max = rules.max ?? rules.maximum ?? schema.maximum
      const isInteger = (parameter.data_type || schema.data_type) === 'integer'
      const isSlider = parameter.control_type === 'slider' || parameter.control_type === 'range'
      const step = isInteger ? '1' : '0.01'
      if (isSlider) {
        const sliderMin = min ?? 0
        const sliderMax = max ?? 100
        const currentValue = parameter.value ?? sliderMin
        return (
          <div className="cc-slider-control">
            <input
              className="cc-slider"
              type="range"
              disabled={disabled}
              min={sliderMin}
              max={sliderMax}
              step={step}
              value={currentValue}
              aria-label={parameter.name}
              onChange={(event) => changeConfigurationValue(parameter.parameter_id, event.target.value)}
            />
            <span className="cc-slider-value">{currentValue}</span>
          </div>
        )
      }
      return (
        <input
          className="cc-input"
          type="number"
          disabled={disabled}
          min={min}
          max={max}
          step={isInteger ? '1' : 'any'}
          value={parameter.value ?? ''}
          onChange={(event) => changeConfigurationValue(parameter.parameter_id, event.target.value)}
        />
      )
    }
    return (
      <input
        className="cc-input"
        type="text"
        disabled={disabled}
        value={parameter.value ?? ''}
        onChange={(event) => changeConfigurationValue(parameter.parameter_id, event.target.value)}
      />
    )
  }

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
      breadcrumb={superAdmin ? 'Operations Console /' : 'Management /'}
      pageTitle={navItems.find(([id]) => id === section)?.[1] || 'Operations Overview'}
      navItems={navItems}
      navGroups={navGroups}
      activeSection={section}
      onNavigate={handleNavigate}
      session={session}
      roleLabel={superAdmin ? 'Super Administrator' : 'Administrator'}
      connectionBadge={wsBadge}
      onLogout={onLogout}
    >
          {wsStatus === 'disconnected' && session?.access_token && (
            <DisconnectedBanner
              label="Real-time WebSocket disconnected."
              detail="Reconnecting automatically; REST fallback active."
            />
          )}
          {error && <div className="admin-alert error">{error}<button onClick={() => setError('')}>×</button></div>}
          {message && <div className="admin-alert success">{message}<button onClick={() => setMessage('')}>×</button></div>}
          {loading ? <div className="admin-loading">Loading management console...</div> : (
            <>
              {section === 'overview' && (
                superAdmin ? (
                  <OverviewSection
                    session={session}
                    superAdmin={superAdmin}
                    normalUsers={normalUsers}
                    cameras={cameras}
                    activeCameras={activeCameras}
                    definitions={definitions}
                    activeDefinitionsCount={activeDefinitionsCount}
                    adminEditableCount={adminEditableCount}
                    userViewGrantCount={userViewGrantCount}
                    queueStatus={queueStatus}
                    systemMonitoring={systemMonitoring}
                    dlqMessages={dlqMessages}
                    passengerValidations={passengerValidations}
                    todayValidationSummary={todayValidationSummary}
                    alertsPayload={alertsPayload}
                    wsStatus={wsStatus}
                    lastRefreshedAt={lastRefreshedAt}
                    onRefresh={handleSilentRefresh}
                    onNavigate={handleNavigate}
                  />
                ) : (
                  <AdminOverviewSection
                    onNavigate={handleNavigate}
                    onRefresh={handleSilentRefresh}
                  />
                )
              )}

              {!superAdmin && section === 'cameras' && (
                <AdminCameraManagementSection
                  cameras={cameras}
                  onRefresh={handleSilentRefresh}
                  onNavigate={handleNavigate}
                  setMessage={setMessage}
                  setError={setError}
                />
              )}

              {!superAdmin && section === 'users' && (
                <AdminUserManagementSection
                  users={users}
                  onRefresh={handleSilentRefresh}
                  onNavigate={handleNavigate}
                  setMessage={setMessage}
                  setError={setError}
                />
              )}

              {superAdmin && section === 'users' && (
                <>
                  <div className="cc-card">
                    <div className="cc-card-heading">
                      <div>
                        <h2>Create User Account</h2>
                        <p>Provision normal user or administrator accounts with explicit roles.</p>
                      </div>
                    </div>
                    <form className="cc-form" onSubmit={handleCreateUser}>
                      <div className="cc-inline-fields">
                        <label className="cc-label">Username<input className="cc-input" required minLength={3} maxLength={100} value={newUserForm.username} onChange={(e) => setNewUserForm((p) => ({ ...p, username: e.target.value }))} placeholder="e.g. operator01" /></label>
                        <label className="cc-label">Password<input className="cc-input" type="password" required minLength={4} value={newUserForm.password} onChange={(e) => setNewUserForm((p) => ({ ...p, password: e.target.value }))} placeholder="Min 4 characters" /></label>
                        <label className="cc-label">Full Name<input className="cc-input" required minLength={2} maxLength={150} value={newUserForm.full_name} onChange={(e) => setNewUserForm((p) => ({ ...p, full_name: e.target.value }))} placeholder="Full name" /></label>
                        <label className="cc-label">Phone Number<input className="cc-input" required minLength={10} maxLength={15} value={newUserForm.phone_number} onChange={(e) => setNewUserForm((p) => ({ ...p, phone_number: e.target.value }))} placeholder="10-15 digits" /></label>
                        <label className="cc-label">Age<input className="cc-input" type="number" required min={18} max={120} value={newUserForm.age} onChange={(e) => setNewUserForm((p) => ({ ...p, age: e.target.value }))} /></label>
                        <label className="cc-label">Role
                          <select className="cc-input" value={newUserForm.role} onChange={(e) => setNewUserForm((p) => ({ ...p, role: e.target.value }))}>
                            <option value="user">Normal User</option>
                            <option value="admin">Admin</option>
                          </select>
                        </label>
                      </div>
                      <div className="cc-form-actions">
                        <button className="primary-action" disabled={working}>{working ? 'Creating...' : '+ Create User'}</button>
                      </div>
                    </form>
                  </div>

                  <div className="cc-card">
                    <div className="cc-card-heading">
                      <div>
                        <h2>Registered Accounts</h2>
                        <p>{users.length} total accounts</p>
                      </div>
                    </div>
                    <div className="cc-list">
                      {users.map((u) => (
                        <div className="cc-library-entry" key={u.id}>
                          <div className="cc-list-row">
                            <div>
                              <strong>{u.full_name} ({u.username})</strong>
                              <small>Role: {u.role} · Phone: {u.phone_number} · Age: {u.age}</small>
                              <span className={u.is_active !== false ? 'cc-status-active' : 'cc-status-inactive'}>
                                {u.is_active !== false ? 'Active' : 'Deactivated'}
                              </span>
                            </div>
                            <div className="cc-row-actions">
                              <button type="button" className="cc-secondary-button" disabled={working} onClick={() => editingUserId === u.id ? setEditingUserId(null) : beginEditUser(u)}>
                                {editingUserId === u.id ? 'Close' : 'Edit'}
                              </button>
                              {u.role !== 'super_admin' && (
                                <button
                                  type="button"
                                  className={u.is_active !== false ? 'cc-danger-button' : 'cc-secondary-button'}
                                  disabled={working}
                                  onClick={() => (u.is_active !== false
                                    ? setConfirmDeactivateTarget({ type: 'user', item: u })
                                    : toggleUserActive(u))}
                                >
                                  {u.is_active !== false ? 'Deactivate' : 'Activate'}
                                </button>
                              )}
                            </div>
                          </div>
                          {editingUserId === u.id && (
                            <div className="cc-inline-editor">
                              <form className="cc-form" onSubmit={handleUpdateUser}>
                                <label className="cc-label">Full Name<input className="cc-input" required minLength={2} maxLength={150} value={editUserForm.full_name} onChange={(e) => setEditUserForm((p) => ({ ...p, full_name: e.target.value }))} /></label>
                                <label className="cc-label">Phone<input className="cc-input" required minLength={10} maxLength={15} value={editUserForm.phone_number} onChange={(e) => setEditUserForm((p) => ({ ...p, phone_number: e.target.value }))} /></label>
                                <label className="cc-label">Age<input className="cc-input" type="number" required min={18} max={120} value={editUserForm.age} onChange={(e) => setEditUserForm((p) => ({ ...p, age: e.target.value }))} /></label>
                                <label className="cc-label">New Password (optional)<input className="cc-input" type="password" minLength={4} value={editUserForm.password} onChange={(e) => setEditUserForm((p) => ({ ...p, password: e.target.value }))} placeholder="Leave blank to keep current" /></label>
                                <div className="cc-form-actions">
                                  <button className="primary-action" disabled={working}>{working ? 'Saving...' : 'Save User'}</button>
                                  <button type="button" className="cc-secondary-button" onClick={() => setEditingUserId(null)}>Cancel</button>
                                </div>
                              </form>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="cc-card">
                    <div className="cc-card-heading">
                      <div>
                        <h2>Admin Camera Scope</h2>
                        <p>Optionally restrict an Admin account to specific cameras (no selection means access to all cameras).</p>
                      </div>
                    </div>
                    <label className="cc-label">Select Admin
                      <select className="cc-input cc-select" value={scopeAdminId} onChange={(e) => handleSelectScopeAdmin(e.target.value)}>
                        <option value="">Choose an admin</option>
                        {users.filter((u) => u.role === 'admin').map((a) => (
                          <option key={a.id} value={a.id}>{a.full_name} ({a.username})</option>
                        ))}
                      </select>
                    </label>
                    {scopeAdminId && (
                      <>
                        <div className="cc-grid">
                          {cameras.map((cam) => (
                            <label key={cam.id} className={`cc-choice ${scopeCameraIds.includes(cam.id) ? 'selected' : ''}`}>
                              <input type="checkbox" checked={scopeCameraIds.includes(cam.id)} onChange={() => setScopeCameraIds((prev) => prev.includes(cam.id) ? prev.filter((id) => id !== cam.id) : [...prev, cam.id])} />
                              <strong>{cam.camera_name}</strong>
                              <small>ID {cam.id}</small>
                            </label>
                          ))}
                        </div>
                        <button type="button" className="primary-action" disabled={working} onClick={saveAdminCameraScope}>
                          {working ? 'Saving...' : 'Save Admin Camera Scope'}
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}

              {superAdmin && section === 'cameras' && (
                <>
                  <DynamicAddCameraPanel
                    registeredCameras={cameras}
                    onCameraCreated={(cam) => {
                      if (cam) handleCameraCreated(cam)
                      void loadDashboard({ silent: true })
                    }}
                  />

                  <div className="cc-card">
                    <div className="cc-card-heading">
                      <div>
                        <h2>Registered Cameras</h2>
                        <p>{cameras.length} total · {cameras.filter((c) => c.is_active !== false && c.is_online === true && Boolean(c.last_heartbeat_at)).length} Online · {cameras.filter((c) => ['DRAFT', 'CONNECTING', 'ONLINE_PENDING_VERIFICATION'].includes(String(c.lifecycle_status || '').toUpperCase())).length} Pending Verification</p>
                      </div>
                      <button type="button" className="refresh-button" onClick={() => loadDashboard({ silent: true })}>
                        Refresh
                      </button>
                    </div>
                    <RegisteredCameraCardGrid
                      cameras={cameras}
                      working={working}
                      editingCameraId={editingCameraId}
                      editCameraForm={editCameraForm}
                      setEditCameraForm={setEditCameraForm}
                      setEditingCameraId={setEditingCameraId}
                      beginEditCamera={beginEditCamera}
                      handleUpdateCamera={handleUpdateCamera}
                      onToggleStream={toggleCameraStream}
                      onConfirmDeactivate={(cam) => setConfirmDeactivateTarget({ type: 'camera', item: cam })}
                      onNavigateSection={handleNavigate}
                      onCameraDeleted={(cid) => handleCameraDeleted(cid)}
                      onCameraUpdated={(cam) => handleCameraUpdated(cam)}
                      onRefresh={() => loadDashboard({ silent: true })}
                      setSuccess={(msg) => { clearNotice(); setSuccess(msg) }}
                      setError={(msg) => { clearNotice(); setError(msg) }}
                    />
                  </div>
                </>
              )}

              {section === 'users-cameras' && (
                <div className="cc-card">
                  <div className="cc-card-heading">
                    <div><h2>Allocate cameras to users</h2><p>Select a registered normal user, choose cameras, and save or manage their assignments.</p></div>
                    {superAdmin && (
                      <button
                        type="button"
                        className="primary-action cc-create-button"
                        onClick={() => { setIsCameraFormOpen((open) => !open); clearNotice() }}
                      >
                        {isCameraFormOpen ? 'Close form' : '+ Add New Camera'}
                      </button>
                    )}
                  </div>
                  {superAdmin && isCameraFormOpen && (
                    <div className="cc-inline-editor">
                      <div className="cc-inline-editor-heading">
                        <div>
                          <h3>Add new camera</h3>
                          <p>Created cameras immediately appear below for user allocation.</p>
                        </div>
                      </div>
                      <form className="cc-form" onSubmit={handleCreateCamera}>
                        <label className="cc-label">
                          Camera name
                          <input
                            className="cc-input"
                            required
                            minLength={2}
                            maxLength={50}
                            value={newCameraName}
                            onChange={(event) => setNewCameraName(event.target.value)}
                            placeholder="e.g. CAM 5"
                          />
                        </label>
                        <label className="cc-check">
                          <input
                            type="checkbox"
                            checked={newCameraActive}
                            onChange={(event) => setNewCameraActive(event.target.checked)}
                          />
                          Start in Stream state immediately
                        </label>
                        <div className="cc-form-actions">
                          <button className="primary-action" disabled={working}>
                            {working ? 'Saving...' : 'Create camera'}
                          </button>
                          <button type="button" className="cc-secondary-button" onClick={() => { setIsCameraFormOpen(false); setNewCameraName('') }}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                  <label className="cc-label">Select user</label>
                  <select className="cc-input cc-select" value={selectedUser} onChange={(event) => handleUserChange(event.target.value)}><option value="">Choose a user</option>{normalUsers.map((user) => <option key={user.id} value={user.id}>{user.full_name || user.username} ({user.username})</option>)}</select>
                  {selectedUser && <>
                    <div className="cc-section-heading"><h3>Available cameras</h3><span>{selectedCameraIds.length} selected</span></div>
                    <div className="cc-grid">{activeCameras.map((camera) => {
                      const existing = assignments.find((item) => Number(item.camera_id || item.id) === Number(camera.id))
                      return (
                        <label key={camera.id} className={`cc-choice ${selectedCameraIds.includes(camera.id) ? 'selected' : ''}`}>
                          <input type="checkbox" checked={selectedCameraIds.includes(camera.id)} onChange={() => toggleSelectedCamera(camera.id)} />
                          <strong>{camera.camera_name}</strong>
                          <small>Camera ID: {camera.id}{existing ? ` · ${existing.status}` : ''}</small>
                        </label>
                      )
                    })}</div>
                    <button className="primary-action" disabled={working || !selectedCameraIds.length} onClick={allocateSelectedCameras}>{working ? 'Saving...' : 'Allocate selected cameras'}</button>
                    <div className="cc-section-heading"><h3>Current camera assignments</h3><span>{assignments.length} assignments</span></div>
                    {assignments.length === 0 ? <p className="empty-message">No camera assignments found.</p> : <div className="cc-list">{assignments.map((assignment) => { const cameraId = assignment.camera_id || assignment.id; const allocated = assignment.status === 'allocated'; return <div className="cc-list-row" key={assignment.assignment_id || cameraId}><div><strong>{assignment.camera_name || `Camera ${cameraId}`}</strong><small>Camera ID: {cameraId} · {assignment.status}</small></div><div className="cc-row-actions"><button className={allocated ? 'cc-danger-button' : 'cc-secondary-button'} disabled={working} onClick={() => toggleAssignment(cameraId, assignment.status)}>{allocated ? 'Block' : 'Unblock'}</button><button className="cc-danger-button" disabled={working} onClick={() => revokeAssignment(cameraId)}>Revoke</button></div></div> })}</div>}
                    {superAdmin && (
                      <div style={{ marginTop: 18 }}>
                        <div className="cc-section-heading">
                          <h3>Assignment &amp; Permission Audit Log</h3>
                          <button type="button" className="cc-secondary-button" onClick={refreshAssignmentAuditLogs}>Load audit log</button>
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
                  </>}
                </div>
              )}

              {section === 'parameter-allocation' && (
                <div className="cc-card">
                  <div className="cc-card-heading"><div><h2>Camera Parameter Allocation</h2><p>Choose a camera and assign the parameter definitions that should be available on that camera.</p></div></div>
                  <label className="cc-label">Select camera</label>
                  <select className="cc-input cc-select" value={parameterCameraId} onChange={(event) => selectParameterCamera(event.target.value)}><option value="">Choose a camera</option>{activeCameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.camera_name} (ID {camera.id})</option>)}</select>
                  {parameterCameraId && <>
                    <div className="cc-section-heading">
                      <h3>Available parameter definitions</h3>
                      <div className="cc-row-actions">
                        <button type="button" className="cc-secondary-button" onClick={() => { paramAllocVersionRef.current += 1; paramAllocDirtyRef.current = true; setAssignedParameterIds(catalog.map((p) => p.id)) }} disabled={!catalog.length}>Select all</button>
                        <button type="button" className="cc-secondary-button" onClick={() => { paramAllocVersionRef.current += 1; paramAllocDirtyRef.current = true; setAssignedParameterIds([]) }} disabled={!assignedParameterIds.length}>Clear</button>
                        <span>{assignedParameterIds.length} selected · {catalog.length} available</span>
                      </div>
                    </div>
                    {catalog.length === 0 ? <p className="empty-message">No active parameter definitions found. Super Admin must create them first.</p> : <div className="cc-parameter-grid">{catalog.map((parameter) => <label key={parameter.id} className={`cc-parameter-choice ${assignedParameterIds.includes(parameter.id) ? 'selected' : ''}`}><input type="checkbox" checked={assignedParameterIds.includes(parameter.id)} onChange={() => toggleParameterAssignment(parameter.id)} /><div><strong>{parameter.name}</strong><small>{parameter.key}</small><span>{parameter.type_name || parameter.control_type || 'Parameter'} · Default: {JSON.stringify(parameter.default_value)}</span></div></label>)}</div>}
                    <button className="primary-action" disabled={working} onClick={saveParameterAssignments}>{working ? 'Saving...' : 'Save parameter allocation'}</button>
                  </>}
                </div>
              )}

              {section === 'configuration' && (
                <div className="cc-card">
                  <div className="cc-card-heading">
                    <div>
                      <h2>Camera configuration</h2>
                      <p>Only parameters assigned to the selected camera are listed. Server permissions decide who can edit.</p>
                    </div>
                    {configurationCameraId && (
                      <button
                        type="button"
                        className="refresh-button"
                        disabled={configurationLoading}
                        onClick={() => selectConfigurationCamera(configurationCameraId)}
                      >
                        Refresh
                      </button>
                    )}
                  </div>
                  <label className="cc-label">Select camera</label>
                  <select className="cc-input cc-select" value={configurationCameraId} onChange={(event) => selectConfigurationCamera(event.target.value)}><option value="">Choose a camera</option>{activeCameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.camera_name}</option>)}</select>
                  {configurationLoading ? <div className="admin-loading">Loading assigned parameters...</div> : configurationCameraId && <div className="cc-configuration-list">{configurationParameters.length === 0 ? <p className="empty-message">No parameters assigned to this camera.</p> : configurationParameters.map((parameter) => (
                    <article className="cc-config-row" key={parameter.parameter_id}>
                      <div className="cc-config-title">
                        <strong>{parameter.name}</strong>
                        <small>
                          {parameter.description || parameter.key}
                          {parameter.hardware_support?.min != null && parameter.hardware_support?.max != null
                            ? ` · HW Range: ${parameter.hardware_support.min}..${parameter.hardware_support.max}`
                            : ''}
                          {parameter.hardware_support?.reported && parameter.hardware_support?.supported === false
                            ? ' · Unsupported on this hardware'
                            : ''}
                        </small>
                      </div>
                      <div className="cc-config-control">{renderValueInput(parameter)}</div>
                      <div className="cc-row-actions">
                        {parameter.can_edit === false ? (
                          <span className="cc-view-only-label">View only</span>
                        ) : parameter.hardware_support?.reported && parameter.hardware_support?.supported === false ? (
                          <span className="cc-view-only-label">Unsupported</span>
                        ) : (
                          <button
                            className="primary-action"
                            disabled={savingParameterId === parameter.parameter_id}
                            onClick={() => saveConfigurationValue(parameter)}
                          >
                            {savingParameterId === parameter.parameter_id ? 'Saving...' : 'Save'}
                          </button>
                        )}
                        {savedConfigurationIds[parameter.parameter_id] && (
                          <span className="cc-saved-pill">✓ Saved</span>
                        )}
                      </div>
                    </article>
                  ))}
                  {configurationHistory.length > 0 && (
                    <div style={{ marginTop: 18 }}>
                      <h3>Parameter Change History</h3>
                      <div className="cc-list">
                        {configurationHistory.map((h) => (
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
                  </div>}
                </div>
              )}

              {section === 'parameter-library' && (
                <>
                  {isParameterFormOpen && superAdmin && !editingParameterId && (
                    <div className="cc-card">
                      <h2>Create new parameter</h2>
                      <p>After saving, assign the parameter to one or more cameras from Camera Parameter Allocation.</p>
                      <form className="cc-form" onSubmit={createParameter}>
                        <label className="cc-label">Parameter name<input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.name} onChange={(event) => updateParameterForm('name', event.target.value)} placeholder="e.g. Camera Enabled" /></label>
                        <label className="cc-label">Unique key<input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.key} onChange={(event) => updateParameterForm('key', event.target.value)} placeholder="e.g. camera_enabled" /></label>
                        <label className="cc-label">Description<textarea className="cc-input" rows="2" maxLength={500} value={parameterForm.description} onChange={(event) => updateParameterForm('description', event.target.value)} /></label>
                        <label className="cc-label">Parameter type<select className="cc-input" required value={parameterForm.parameter_type_id} onChange={(event) => handleParameterTypeChange(event.target.value)}>{parameterTypes.filter((item) => item.is_active !== false).map((type) => <option key={type.id} value={type.id}>{type.name} ({type.control_type})</option>)}</select></label>
                        <label className="cc-label">Default value{renderParameterDefaultInput()}</label>
                        {(getSelectedFormDataType() === 'integer' || getSelectedFormDataType() === 'number') && (
                          <div className="cc-inline-fields"><label className="cc-label">Minimum<input className="cc-input" type="number" step={getSelectedFormDataType() === 'integer' ? '1' : 'any'} value={parameterForm.minimum} onChange={(event) => updateParameterForm('minimum', event.target.value)} /></label><label className="cc-label">Maximum<input className="cc-input" type="number" step={getSelectedFormDataType() === 'integer' ? '1' : 'any'} value={parameterForm.maximum} onChange={(event) => updateParameterForm('maximum', event.target.value)} /></label></div>
                        )}
                        <label className="cc-label">Options (comma-separated, optional)<input className="cc-input" value={parameterForm.options} onChange={(event) => updateParameterForm('options', event.target.value)} placeholder="auto, manual" /></label>
                        <div className="cc-form-actions">
                          <button className="primary-action" disabled={working}>{working ? 'Saving...' : 'Create parameter'}</button>
                          <button type="button" className="cc-secondary-button" onClick={() => { setEditingParameterId(null); setIsParameterFormOpen(false); resetParameterForm() }}>Cancel</button>
                        </div>
                      </form>
                    </div>
                  )}

                  <div className="cc-card">
                    <div className="cc-card-heading">
                      <div>
                        <h2>Parameter Library</h2>
                        <p>{superAdmin ? 'Manage reusable parameter definitions and create new parameters.' : 'Read-only global camera parameter definitions (managed by Super Admin).'}</p>
                      </div>
                      {superAdmin && <button
                        type="button"
                        className="primary-action cc-create-button"
                        onClick={() => {
                          setEditingParameterId(null)
                          setConfirmDeleteParameterId(null)
                          resetParameterForm()
                          setIsParameterFormOpen((open) => !open)
                          clearNotice()
                        }}
                      >
                        {isParameterFormOpen ? 'Close form' : '+ Create New Parameter'}
                      </button>}
                    </div>
                    <p>{definitions.length} definitions currently stored.</p>
                    <div className="cc-list cc-library-list">
                      {definitions.map((parameter) => (
                        <div className="cc-library-entry" key={parameter.id}>
                          <div className="cc-list-row">
                            <div>
                              <strong>{parameter.name}</strong>
                              <small>{parameter.key} · {parameter.type_name || `Type ID ${parameter.parameter_type_id}`} · Default {JSON.stringify(parameter.default_value)}</small>
                              <span className={parameter.is_active ? 'cc-status-active' : 'cc-status-inactive'}>{parameter.is_active ? 'Active' : 'Inactive'}</span>
                            </div>
                            <div className="cc-row-actions">
                              {superAdmin ? (
                                <>
                                  <button
                                    className="cc-secondary-button"
                                    disabled={working}
                                    onClick={() => editingParameterId === parameter.id ? cancelEditParameter() : beginEditParameter(parameter)}
                                  >
                                    {editingParameterId === parameter.id ? 'Close editor' : 'Edit'}
                                  </button>
                                  <button className="cc-secondary-button" disabled={working} onClick={() => toggleDefinitionActive(parameter)}>{parameter.is_active ? 'Deactivate' : 'Activate'}</button>
                                </>
                              ) : (
                                <span className="cc-view-only-label">Read-only</span>
                              )}
                              {superAdmin && (
                                confirmDeleteParameterId === parameter.id ? (
                                  <>
                                    <button
                                      type="button"
                                      className="cc-danger-button"
                                      disabled={working}
                                      onClick={() => handleDeleteParameter(parameter)}
                                    >
                                      Confirm Delete
                                    </button>
                                    <button
                                      type="button"
                                      className="cc-secondary-button"
                                      disabled={working}
                                      onClick={() => setConfirmDeleteParameterId(null)}
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="cc-danger-button"
                                    disabled={working}
                                    onClick={() => setConfirmDeleteParameterId(parameter.id)}
                                  >
                                    Delete
                                  </button>
                                )
                              )}
                            </div>
                          </div>

                          {editingParameterId === parameter.id && (
                            <div className="cc-inline-editor">
                              <div className="cc-inline-editor-heading">
                                <div>
                                  <h3>Edit parameter definition</h3>
                                  <p>Editing: {parameter.name}</p>
                                </div>
                              </div>
                              <form className="cc-form" onSubmit={createParameter}>
                                <label className="cc-label">Parameter name<input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.name} onChange={(event) => updateParameterForm('name', event.target.value)} /></label>
                                <label className="cc-label">Unique key<input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.key} readOnly onChange={(event) => updateParameterForm('key', event.target.value)} /></label>
                                <label className="cc-label">Description<textarea className="cc-input" rows="2" maxLength={500} value={parameterForm.description} onChange={(event) => updateParameterForm('description', event.target.value)} /></label>
                                <label className="cc-label">Parameter type<select className="cc-input" required value={parameterForm.parameter_type_id} onChange={(event) => handleParameterTypeChange(event.target.value)}>{parameterTypes.filter((item) => item.is_active !== false).map((type) => <option key={type.id} value={type.id}>{type.name} ({type.control_type})</option>)}</select></label>
                                <label className="cc-label">Default value{renderParameterDefaultInput()}</label>
                                {(getSelectedFormDataType() === 'integer' || getSelectedFormDataType() === 'number') && (
                                  <div className="cc-inline-fields"><label className="cc-label">Minimum<input className="cc-input" type="number" step={getSelectedFormDataType() === 'integer' ? '1' : 'any'} value={parameterForm.minimum} onChange={(event) => updateParameterForm('minimum', event.target.value)} /></label><label className="cc-label">Maximum<input className="cc-input" type="number" step={getSelectedFormDataType() === 'integer' ? '1' : 'any'} value={parameterForm.maximum} onChange={(event) => updateParameterForm('maximum', event.target.value)} /></label></div>
                                )}
                                <label className="cc-label">Options (comma-separated, optional)<input className="cc-input" value={parameterForm.options} onChange={(event) => updateParameterForm('options', event.target.value)} placeholder="auto, manual" /></label>
                                <div className="cc-form-actions">
                                  <button className="primary-action" disabled={working}>{working ? 'Saving...' : 'Save parameter changes'}</button>
                                  <button type="button" className="cc-secondary-button" onClick={cancelEditParameter}>Cancel</button>
                                </div>
                              </form>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {superAdmin && section === 'access-policies' && (
                <div className="cc-card">
                  <h2>Admin Role Access Policy</h2>
                  <p>Admin can view all camera parameters at all times. Tick parameters to allow Admin to edit them, or untick to keep them View only, then click Save.</p>
                  <form className="cc-form" onSubmit={saveSelectedPolicies}>
                    <div className="cc-section-heading">
                      <h3>Select parameters Admin can edit</h3>
                      <div className="cc-row-actions">
                        <button type="button" className="cc-secondary-button" onClick={() => { policyVersionRef.current += 1; policyDirtyRef.current = true; setSelectedPolicyParameterIds(definitions.map((p) => Number(p.id))) }} disabled={!definitions.length}>Select all</button>
                        <button type="button" className="cc-secondary-button" onClick={() => { policyVersionRef.current += 1; policyDirtyRef.current = true; setSelectedPolicyParameterIds([]) }} disabled={!selectedPolicyParameterIds.length}>Clear all</button>
                        <span>{selectedPolicyParameterIds.length} editable · {definitions.length} total</span>
                      </div>
                    </div>

                    <div className="cc-parameter-grid">
                      {definitions.map((parameter) => {
                        const paramId = Number(parameter.id)
                        const existing = policies.find((item) => Number(item.parameter_id) === paramId && item.role === 'admin')
                        const savedEditable = Boolean(existing?.can_edit)
                        const isSelected = selectedPolicyParameterIds.includes(paramId)
                        return (
                          <label key={paramId} className={`cc-parameter-choice ${isSelected ? 'selected' : ''}`}>
                            <input type="checkbox" checked={isSelected} onChange={() => togglePolicyParameter(paramId)} />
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
              )}

              {section === 'user-permissions' && (
                <div className="cc-card">
                  <h2>User Parameter Permissions</h2>
                  <p>Choose a user first. Only cameras currently allocated to that user will appear. Then choose from the parameters assigned to that camera. By default, users have No access until granted View only.</p>

                  <label className="cc-label">1. Select user
                    <select className="cc-input cc-select" value={permissionForm.user_id} onChange={(event) => handlePermissionUserChange(event.target.value)}>
                      <option value="">Choose a user</option>
                      {normalUsers.map((user) => <option key={user.id} value={user.id}>{user.full_name || user.username} ({user.username})</option>)}
                    </select>
                  </label>

                  {permissionForm.user_id && (
                    <>
                      {permissionLoading && <div className="admin-loading">Loading allocated cameras and camera parameters...</div>}
                      <label className="cc-label">2. Select one of this user’s allocated cameras
                        <select className="cc-input cc-select" value={permissionForm.camera_id} onChange={(event) => handlePermissionCameraChange(event.target.value)} disabled={permissionLoading}>
                          <option value="">Choose an allocated camera</option>
                          {permissionAllocatedCameras.map((assignment) => {
                            const cameraId = assignment.camera_id ?? assignment.id
                            return <option key={cameraId} value={cameraId}>{assignment.camera_name || `Camera ${cameraId}`} (ID {cameraId})</option>
                          })}
                        </select>
                      </label>
                      {!permissionLoading && permissionAllocatedCameras.length === 0 && <p className="empty-message">This user has no allocated cameras. Allocate a camera first in User &amp; Camera Allocation.</p>}
                    </>
                  )}

                  {permissionForm.camera_id && (
                    <>
                      <div className="cc-section-heading">
                        <h3>3. Select camera parameters and set access</h3>
                        <div className="cc-row-actions">
                          <button type="button" className="cc-secondary-button" onClick={() => { permVersionRef.current += 1; permDirtyRef.current = true; setSelectedPermissionParameterIds(permissionCameraParameters.map((item) => String(item.parameter_id ?? item.id))) }} disabled={!permissionCameraParameters.length}>Select all</button>
                          <button
                            type="button"
                            className="cc-secondary-button"
                            onClick={() => {
                              permVersionRef.current += 1
                              permDirtyRef.current = true
                              setPermissionSavedMessage('')
                              setSelectedPermissionParameterIds([])
                              setPermissionAccessLevels((previous) => {
                                const next = { ...previous }
                                permissionCameraParameters.forEach((item) => {
                                  next[String(item.parameter_id ?? item.id)] = 'none'
                                })
                                return next
                              })
                            }}
                            disabled={!selectedPermissionParameterIds.length}
                          >
                            Clear
                          </button>
                          {selectedPermissionParameterIds.length > 0 && (
                            <>
                              <button type="button" className="cc-secondary-button" onClick={() => applyBulkPermissionAccess('edit')}>Set selected: Can edit</button>
                              <button type="button" className="cc-secondary-button" onClick={() => applyBulkPermissionAccess('view')}>Set selected: View only</button>
                              <button type="button" className="cc-secondary-button" onClick={() => applyBulkPermissionAccess('none')}>Set selected: No access</button>
                            </>
                          )}
                          <span>{selectedPermissionParameterIds.length} selected · {permissionCameraParameters.length} assigned to camera</span>
                        </div>
                      </div>
                      <p className="cc-helper-text">Only parameters assigned to the selected camera are listed. Default is No access. Tick parameters to set Can edit, View only, or No access; unticked parameters are cleared to No access and hidden from the user view.</p>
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
                            return (
                              <div className={`cc-permission-row ${isSelected ? 'selected' : ''}`} key={parameterId}>
                                <label className="cc-permission-check">
                                  <input type="checkbox" checked={isSelected} onChange={() => togglePermissionParameter(parameterId)} />
                                  <span><strong>{parameter.name}</strong><small>{parameter.key} · {parameter.type_name || parameter.control_type || 'Parameter'}</small></span>
                                </label>
                                <div className="cc-permission-access">
                                  <small>Current: {existingPermission ? (existingPermission.access_level === 'edit' ? 'Can edit' : existingPermission.access_level === 'view' ? 'View only' : 'No access') : 'No access (default)'}</small>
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
                                        onClick={() => changePermissionAccessLevel(parameterId, option.value)}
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
                      <button className="primary-action" disabled={working || permissionLoading || permissionCameraParameters.length === 0} onClick={savePermission}>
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
              )}

              {section === 'live-cameras' && (
                <LiveCameraStatusSection
                  cameras={cameras}
                  onRefresh={handleSilentRefresh}
                />
              )}

              {section === 'passenger-validation' && (
                <PassengerValidationSection
                  validations={passengerValidations}
                  onRefresh={handleSilentRefresh}
                />
              )}

              {section === 'message-explorer' && (
                <MessageExplorerSection
                  validations={passengerValidations}
                  dlqMessages={dlqMessages}
                  onRefresh={handleSilentRefresh}
                />
              )}

              {section === 'queue-monitor' && (
                <QueueManagementSection
                  queueStatus={queueStatus}
                  systemMonitoring={systemMonitoring}
                  dlqMessages={dlqMessages}
                  passengerValidations={passengerValidations}
                  auditEntries={auditEntries}
                  reprocessingDlqId={reprocessingDlqId}
                  workerControlBusy={workerControlBusy}
                  onRefresh={handleSilentRefresh}
                  onToggleWorkerPause={async (shouldPause) => {
                    setWorkerControlBusy(true)
                    clearNotice()
                    try {
                      if (shouldPause) {
                        await pauseWorkerProcessing()
                        setMessage('Background worker processing paused.')
                      } else {
                        await resumeWorkerProcessing()
                        setMessage('Background worker processing resumed.')
                      }
                      await loadDashboard({ silent: true })
                    } catch (err) {
                      setError(err.message || 'Unable to change worker state.')
                    } finally {
                      setWorkerControlBusy(false)
                    }
                  }}
                  onReprocessDlq={async (dlqId) => {
                    setReprocessingDlqId(dlqId)
                    clearNotice()
                    try {
                      await reprocessDlqEntry(dlqId)
                      setMessage(`Requeued DLQ message ${dlqId} for processing.`)
                      await loadDashboard({ silent: true })
                    } catch (err) {
                      setError(err.message || 'Failed to reprocess DLQ entry.')
                    } finally {
                      setReprocessingDlqId(null)
                    }
                  }}
                />
              )}

              {section === 'system-monitoring' && (
                <SystemMonitoringSection
                  queueStatus={queueStatus}
                  systemMonitoring={systemMonitoring}
                  wsStatus={wsStatus}
                  onRefresh={async () => {
                    const data = await getSystemMonitoring().catch(() => null)
                    if (data && typeof data === 'object') {
                      setSystemMonitoring(data)
                    }
                  }}
                  onForceRefresh={async () => {
                    const data = await getSystemMonitoring({ force: true }).catch(() => null)
                    if (data && typeof data === 'object') {
                      setSystemMonitoring(data)
                    }
                    await loadDashboard({ silent: true })
                  }}
                  canControlMqtt={canControlMqtt}
                  mqttControlBusy={mqttControlBusy}
                  onDisconnectMqtt={async () => {
                    setMqttControlBusy(true)
                    clearNotice()
                    try {
                      await disconnectMqtt()
                      setMessage('MQTT client manually disconnected.')
                      await loadDashboard({ silent: true })
                    } catch (err) {
                      setError(err.message || 'Unable to disconnect MQTT client.')
                    } finally {
                      setMqttControlBusy(false)
                    }
                  }}
                  onReconnectMqtt={async () => {
                    setMqttControlBusy(true)
                    clearNotice()
                    try {
                      await reconnectMqtt()
                      setMessage('MQTT client reconnect initiated.')
                      await loadDashboard({ silent: true })
                    } catch (err) {
                      setError(err.message || 'Unable to reconnect MQTT client.')
                    } finally {
                      setMqttControlBusy(false)
                    }
                  }}
                />
              )}

              {section === 'alerts' && (
                <AlertsSection
                  superAdmin={superAdmin}
                  queueStatus={queueStatus}
                  cameras={cameras}
                  dlqMessages={dlqMessages}
                  alertsPayload={alertsPayload}
                  onAcknowledgeAlert={async (alertId) => {
                    clearNotice()
                    try {
                      await acknowledgeMonitoringAlert(alertId)
                      setMessage(`Alert '${alertId}' acknowledged.`)
                      await loadDashboard({ silent: true })
                    } catch (err) {
                      setError(err.message || 'Unable to acknowledge alert.')
                    }
                  }}
                  onUpdateThresholds={async (warning, critical) => {
                    clearNotice()
                    try {
                      await updateMonitoringThresholds(warning, critical)
                      setMessage(`Updated thresholds (warning=${warning}, critical=${critical}).`)
                      await loadDashboard({ silent: true })
                    } catch (err) {
                      setError(err.message || 'Unable to update thresholds.')
                    }
                  }}
                  onRefresh={handleSilentRefresh}
                />
              )}

              {section === 'reports' && (
                superAdmin ? (
                  <ReportsHistorySection
                    validations={passengerValidations}
                    queueStatus={queueStatus}
                    onRefresh={handleSilentRefresh}
                  />
                ) : (
                  <AdminAuditReportsSection cameras={cameras} />
                )
              )}

              {section === 'settings' && (
                <SettingsSection
                  session={session}
                  roleLabel={superAdmin ? 'Super Administrator' : 'Administrator'}
                />
              )}
            </>
          )}

          <Dialog
            open={Boolean(confirmDeactivateTarget)}
            title={
              confirmDeactivateTarget?.type === 'camera'
                ? `Set ${confirmDeactivateTarget.item.camera_name} to Non-Stream?`
                : `Deactivate ${confirmDeactivateTarget?.item?.username || 'user'}?`
            }
            description={
              confirmDeactivateTarget?.type === 'camera'
                ? 'This switches the camera to Non-Stream state until you switch it back to Stream.'
                : 'Deactivating this user signs them out and blocks access until reactivated.'
            }
            confirmLabel={confirmDeactivateTarget?.type === 'camera' ? 'Set Non-Stream' : 'Confirm Deactivate'}
            confirmVariant="danger"
            busy={working}
            onClose={() => setConfirmDeactivateTarget(null)}
            onConfirm={async () => {
              const target = confirmDeactivateTarget
              setConfirmDeactivateTarget(null)
              if (!target) return
              if (target.type === 'camera') await toggleCameraStream(target.item)
              else await toggleUserActive(target.item)
            }}
          />
    </AppShell>
  )
}

export default ManagementDashboard
