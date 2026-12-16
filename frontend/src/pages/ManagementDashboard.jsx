import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  allocateCamerasToUser,
  changeCameraAssignmentStatus,
  createCamera,
  createCameraParameter,
  deleteCameraParameter,
  getAdminCameras,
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
  syncAdminEditPolicies,
  updateAssignedCameraParameter,
  updateCameraParameterDefinition,
  updateAdminParameterDefinition,
  setCameraActive,
  setCameraParameterActive,
  setAdminParameterActive,
  getAssignedCameraParameters,
} from '../services/apiService'
import '../styles/parameter-management.css'

const LIVE_SYNC_INTERVAL_MS = 3000

const NAV_SHARED = [
  ['overview', 'Overview'],
  ['cameras', 'Camera Management'],
  ['users-cameras', 'User & Camera Allocation'],
  ['parameter-allocation', 'Camera Parameter Allocation'],
  ['configuration', 'Camera Configuration'],
  ['parameter-library', 'Parameter Library'],
  ['access-policies', 'Role Access Policies'],
  ['user-permissions', 'User Parameter Permissions'],
]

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
  const [section, setSection] = useState('overview')
  const [users, setUsers] = useState([])
  const [cameras, setCameras] = useState([])
  const [catalog, setCatalog] = useState([])
  const [parameterTypes, setParameterTypes] = useState([])
  const [definitions, setDefinitions] = useState([])
  const [policies, setPolicies] = useState([])
  const [permissions, setPermissions] = useState([])
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const [selectedUser, setSelectedUser] = useState('')
  const [selectedCameraIds, setSelectedCameraIds] = useState([])
  const [assignments, setAssignments] = useState([])

  const [parameterCameraId, setParameterCameraId] = useState('')
  const [assignedParameterIds, setAssignedParameterIds] = useState([])

  const [configurationCameraId, setConfigurationCameraId] = useState('')
  const [configurationParameters, setConfigurationParameters] = useState([])
  const [configurationLoading, setConfigurationLoading] = useState(false)
  const [savingParameterId, setSavingParameterId] = useState(null)
  const [savedConfigurationIds, setSavedConfigurationIds] = useState({})

  const [editingParameterId, setEditingParameterId] = useState(null)
  const [confirmDeleteParameterId, setConfirmDeleteParameterId] = useState(null)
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
  const [newCameraActive, setNewCameraActive] = useState(true)

  const syncInFlightRef = useRef(false)
  const policyDirtyRef = useRef(false)
  const paramAllocDirtyRef = useRef(false)
  const permDirtyRef = useRef(false)
  const dirtyConfigIdsRef = useRef(new Set())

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

  const navItems = superAdmin
    ? NAV_SHARED
    : NAV_SHARED.filter(([id]) => id !== 'access-policies' && id !== 'cameras')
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

  const loadDashboard = useCallback(async ({ silent = false } = {}) => {
    if (syncInFlightRef.current && silent) return
    syncInFlightRef.current = true
    if (!silent) {
      setLoading(true)
      setError('')
    }
    try {
      const [userResult, cameraResult, catalogResult, libraryResult, typesResult, policyResult, permissionResult] = await Promise.all([
        getAdminUsers(),
        getAdminCameras(),
        superAdmin ? getSuperAdminParameters() : getAdminParameterCatalog(),
        superAdmin ? getSuperAdminParameters() : getAdminParameterLibrary(),
        superAdmin ? getParameterTypes() : getAdminParameterTypes(),
        superAdmin ? getParameterPolicies() : Promise.resolve({ policies: [] }),
        superAdmin ? getCameraPermissions() : getAdminCameraPermissions(),
      ])
      const nextUsers = listFrom(userResult, 'users')
      const nextCameras = listFrom(cameraResult, 'cameras')
      const nextCatalog = listFrom(catalogResult, 'parameters')
      const nextDefinitions = listFrom(libraryResult, 'parameters')
      const nextPolicies = listFrom(policyResult, 'policies')
      const nextPermissions = listFrom(permissionResult, 'permissions', ['camera_permissions'])

      setUsers(nextUsers)
      setCameras(nextCameras)
      setCatalog(nextCatalog.filter((item) => item.is_active !== false))
      setDefinitions(nextDefinitions)
      setParameterTypes(listFrom(typesResult, 'types', ['parameter_types']))
      setPolicies(nextPolicies)
      setPermissions(nextPermissions)

      if (!policyDirtyRef.current) {
        setSelectedPolicyParameterIds(
          nextPolicies
            .filter((item) => item.role === 'admin' && item.can_edit)
            .map((item) => Number(item.parameter_id))
        )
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
          if (userAssignRes) {
            setAssignments(userAssignRes.assignments || userAssignRes.cameras || [])
          }
        }

        const curParamCam = parameterCameraIdRef.current
        if (curParamCam) {
          if (!activeIds.has(String(curParamCam))) {
            setParameterCameraId('')
            setAssignedParameterIds([])
            paramAllocDirtyRef.current = false
          } else if (!paramAllocDirtyRef.current) {
            const camParamRes = await getCameraParameterAssignments(curParamCam).catch(() => null)
            if (camParamRes) {
              setAssignedParameterIds(camParamRes.parameter_ids || [])
            }
          }
        }

        const curConfigCam = configurationCameraIdRef.current
        if (curConfigCam) {
          try {
            const cfgRes = await getAssignedCameraParameters(curConfigCam)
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
          } catch (cfgErr) {
            if (cfgErr.status === 403 || cfgErr.status === 404) {
              setConfigurationCameraId('')
              setConfigurationParameters([])
              dirtyConfigIdsRef.current.clear()
              setError(cfgErr.message || 'Selected camera is no longer available.')
            }
          }
        }

        const curPerm = permissionFormRef.current
        if (curPerm.user_id) {
          const permUserRes = await getUserCameraAssignments(curPerm.user_id).catch(() => null)
          if (permUserRes) {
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
                if (camAssignRes) {
                  const cameraParameters = listFrom(camAssignRes, 'parameters')
                  setPermissionCameraParameters(cameraParameters)
                  if (!permDirtyRef.current) {
                    const paramIdSet = new Set(cameraParameters.map((item) => String(item.parameter_id ?? item.id)))
                    const current = nextPermissions.filter((item) =>
                      String(item.user_id) === String(curPerm.user_id) &&
                      String(item.camera_id) === String(curPerm.camera_id) &&
                      paramIdSet.has(String(item.parameter_id))
                    )
                    const existingLevels = {}
                    cameraParameters.forEach((param) => {
                      const pid = String(param.parameter_id ?? param.id)
                      const match = current.find((item) => String(item.parameter_id) === pid)
                      existingLevels[pid] = match ? (match.access_level === 'none' ? 'none' : 'view') : 'none'
                    })
                    setPermissionAccessLevels(existingLevels)
                    setSelectedPermissionParameterIds(current.map((item) => String(item.parameter_id)))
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

    return () => {
      window.clearInterval(timerId)
      window.removeEventListener('focus', triggerSilentSync)
      document.removeEventListener('visibilitychange', triggerSilentSync)
    }
  }, [loadDashboard])

  useEffect(() => {
    if (!superAdmin && (section === 'access-policies' || section === 'cameras')) setSection('overview')
  }, [superAdmin, section])

  function handleNavigate(nextSection) {
    setSection(nextSection)
    clearNotice()
    setConfirmDeleteParameterId(null)
    if (nextSection === 'overview' || nextSection === 'cameras' || nextSection === 'parameter-library' || nextSection === 'access-policies') {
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
      const result = await createCamera({ camera_name: trimmed, is_active: newCameraActive })
      setNewCameraName('')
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

  async function toggleAssignment(cameraId, status) {
    const action = status === 'allocated' ? 'block' : 'unblock'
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
    paramAllocDirtyRef.current = false
    setParameterCameraId(cameraId)
    setAssignedParameterIds([])
    if (!preserveNotice) clearNotice()
    if (!cameraId) return
    try {
      const result = await getCameraParameterAssignments(cameraId)
      setAssignedParameterIds(result.parameter_ids || [])
    } catch (err) {
      setError(err.message)
    }
  }

  function toggleParameterAssignment(parameterId) {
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
    dirtyConfigIdsRef.current.clear()
    setConfigurationCameraId(cameraId)
    setConfigurationParameters([])
    setSavedConfigurationIds({})
    if (!preserveNotice) clearNotice()
    if (!cameraId) return
    setConfigurationLoading(true)
    try {
      const result = await getAssignedCameraParameters(cameraId)
      setConfigurationParameters(result.parameters || [])
    } catch (err) {
      if (err.status === 403 || err.status === 404) {
        setConfigurationCameraId('')
        setConfigurationParameters([])
      }
      setError(err.message)
    } finally {
      setConfigurationLoading(false)
    }
  }

  function changeConfigurationValue(parameterId, value) {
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
    setSavingParameterId(parameter.parameter_id)
    clearNotice()
    try {
      const valueToSave = coerceConfigurationValue(parameter)
      const result = await updateAssignedCameraParameter(
        configurationCameraId, parameter.parameter_id, valueToSave
      )
      dirtyConfigIdsRef.current.delete(Number(parameter.parameter_id))
      setConfigurationParameters((previous) => previous.map((item) =>
        item.parameter_id === parameter.parameter_id ? { ...item, value: result.new_value } : item
      ))
      setSavedConfigurationIds((previous) => ({ ...previous, [parameter.parameter_id]: true }))
      setMessage(`${parameter.name} saved successfully.`)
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
    setWorking(true)
    clearNotice()
    try {
      const result = await syncAdminEditPolicies(selectedPolicyParameterIds)
      policyDirtyRef.current = false
      const policyResult = await getParameterPolicies()
      const nextPolicies = listFrom(policyResult, 'policies')
      setPolicies(nextPolicies)
      setSelectedPolicyParameterIds(
        nextPolicies
          .filter((item) => item.role === 'admin' && item.can_edit)
          .map((item) => Number(item.parameter_id))
      )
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
      const rows = listFrom(result, 'assignments', ['cameras'])
      setPermissionAllocatedCameras(rows.filter((item) =>
        String(item.status || '').toLowerCase() === 'allocated' && item.is_active !== false
      ))
    } catch (err) {
      setError(err.message || 'Unable to load this user’s allocated cameras.')
    } finally {
      setPermissionLoading(false)
    }
  }

  async function handlePermissionCameraChange(cameraId, explicitUserId = null, { preserveNotice = false } = {}) {
    const targetUserId = explicitUserId ?? permissionForm.user_id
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
      const cameraParameters = listFrom(assignmentsResult, 'parameters')
      const latestPermissions = listFrom(latestPermissionsResult, 'permissions', ['camera_permissions'])
      setPermissions(latestPermissions)
      setPermissionCameraParameters(cameraParameters)

      const parameterIds = new Set(cameraParameters.map((item) => String(item.parameter_id ?? item.id)))
      const current = latestPermissions.filter((item) =>
        String(item.user_id) === String(targetUserId) &&
        String(item.camera_id) === String(cameraId) &&
        parameterIds.has(String(item.parameter_id))
      )
      const existingLevels = {}
      cameraParameters.forEach((param) => {
        const pid = String(param.parameter_id ?? param.id)
        const match = current.find((item) => String(item.parameter_id) === pid)
        // Default access for unassigned parameters is 'none' (No access).
        existingLevels[pid] = match ? (match.access_level === 'none' ? 'none' : 'view') : 'none'
      })
      setPermissionAccessLevels(existingLevels)
      setSelectedPermissionParameterIds(current.map((item) => String(item.parameter_id)))
    } catch (err) {
      setError(err.message || 'Unable to load parameters assigned to this camera.')
    } finally {
      setPermissionLoading(false)
    }
  }

  function togglePermissionParameter(parameterId) {
    const id = String(parameterId)
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    setSelectedPermissionParameterIds((previous) => previous.includes(id)
      ? previous.filter((value) => value !== id)
      : [...previous, id])
    setPermissionAccessLevels((previous) => ({ ...previous, [id]: previous[id] || 'none' }))
  }

  function changePermissionAccessLevel(parameterId, accessLevel) {
    const id = String(parameterId)
    permDirtyRef.current = true
    setPermissionSavedMessage('')
    setPermissionAccessLevels((previous) => ({ ...previous, [id]: accessLevel }))
    setSelectedPermissionParameterIds((previous) => (
      previous.includes(id) ? previous : [...previous, id]
    ))
  }

  function applyBulkPermissionAccess(accessLevel) {
    if (selectedPermissionParameterIds.length === 0) return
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
    if (selectedPermissionParameterIds.length === 0) {
      setError('Select at least one camera parameter to configure.')
      return
    }

    setWorking(true)
    clearNotice()
    setPermissionSavedMessage('')
    try {
      const payloadPermissions = selectedPermissionParameterIds.map((parameterId) => ({
        parameter_id: Number(parameterId),
        access_level: permissionAccessLevels[parameterId] === 'view' ? 'view' : 'none',
      }))
      const userIdNum = Number(permissionForm.user_id)
      const cameraIdNum = Number(permissionForm.camera_id)
      const result = superAdmin
        ? await saveBulkCameraPermissions(userIdNum, cameraIdNum, payloadPermissions)
        : await saveBulkAdminCameraPermissions(userIdNum, cameraIdNum, payloadPermissions)

      permDirtyRef.current = false
      const latest = superAdmin ? await getCameraPermissions() : await getAdminCameraPermissions()
      setPermissions(listFrom(latest, 'permissions', ['camera_permissions']))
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
      return (
        <input
          className="cc-input"
          type="number"
          disabled={disabled}
          min={min}
          max={max}
          step={parameter.data_type === 'integer' ? '1' : 'any'}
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

  return (
    <div className="admin-layout cc-layout">
      <aside className="admin-sidebar">
        <div className="admin-brand"><div className="brand-icon">C</div><div><h2>Camera Control</h2><span>{superAdmin ? 'Super Admin Console' : 'Admin Portal'}</span></div></div>
        <div className="sidebar-label">MAIN MENU</div>
        <nav className="admin-navigation">
          {navItems.map(([id, label]) => (
            <button key={id} className={section === id ? 'nav-item active' : 'nav-item'} onClick={() => handleNavigate(id)}>{label}</button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="admin-profile"><div className="profile-avatar">{(session.username || 'A')[0].toUpperCase()}</div><div><strong>{session.username}</strong><span>{superAdmin ? 'Super Administrator' : 'Administrator'}</span></div></div>
          <button className="sidebar-logout" onClick={onLogout}>Logout</button>
        </div>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar"><div><span className="breadcrumb">{superAdmin ? 'Super Administration /' : 'Management /'}</span><h1>{navItems.find(([id]) => id === section)?.[1] || 'Dashboard'}</h1></div><div className="topbar-user"><div className="topbar-avatar">{(session.username || 'A')[0].toUpperCase()}</div><span>{session.username}</span></div></header>
        <section className="admin-content">
          {error && <div className="admin-alert error">{error}<button onClick={() => setError('')}>×</button></div>}
          {message && <div className="admin-alert success">{message}<button onClick={() => setMessage('')}>×</button></div>}
          {loading ? <div className="admin-loading">Loading management console...</div> : (
            <>
              {section === 'overview' && (
                <>
                  <div className="welcome-section"><div><h2>Welcome back, {session.username}!</h2><p>{superAdmin ? 'Manage parameter definitions, camera assignments, Admin edit policies, and user permissions.' : 'Manage camera assignments, parameter configuration, and user permissions.'}</p></div><button className="refresh-button" onClick={() => loadDashboard()}>Refresh</button></div>
                  <div className="overview-grid">
                    <article className="overview-card"><span>Normal Users</span><strong>{normalUsers.length}</strong><small>Registered user accounts</small></article>
                    <article className="overview-card"><span>Registered Cameras</span><strong>{cameras.length}</strong><small>{activeCameras.length} active cameras</small></article>
                    <article className="overview-card"><span>Parameter Definitions</span><strong>{definitions.length}</strong><small>{activeDefinitionsCount} active in library</small></article>
                    {superAdmin && <article className="overview-card"><span>Admin Editable Policies</span><strong>{adminEditableCount}</strong><small>Admin can always view all parameters</small></article>}
                    <article className="overview-card"><span>User View Grants</span><strong>{userViewGrantCount}</strong><small>Active user camera-parameter views</small></article>
                  </div>
                  <div className="cc-card">
                    <h2>Management workflow</h2>
                    <div className="cc-quick-grid">
                      {superAdmin && <button onClick={() => handleNavigate('cameras')}><strong>0. Camera management</strong><span>Add new cameras or activate/deactivate existing ones.</span></button>}
                      <button onClick={() => handleNavigate('users-cameras')}><strong>1. Allocate cameras</strong><span>Assign, block, or unblock cameras for registered users.</span></button>
                      <button onClick={() => handleNavigate('parameter-allocation')}><strong>2. Camera parameter allocation</strong><span>Assign multiple parameters to each camera.</span></button>
                      <button onClick={() => handleNavigate('configuration')}><strong>3. Configure values</strong><span>Read and update assigned camera parameter values.</span></button>
                      <button onClick={() => handleNavigate('parameter-library')}><strong>4. Manage parameter library</strong><span>Create, edit, activate/deactivate, or delete definitions.</span></button>
                      {superAdmin && <button onClick={() => handleNavigate('access-policies')}><strong>5. Role access policies</strong><span>Grant or revoke Admin edit access across parameters.</span></button>}
                      <button onClick={() => handleNavigate('user-permissions')}><strong>{superAdmin ? '6.' : '5.'} User parameter permissions</strong><span>Set View only or No access per user and camera.</span></button>
                    </div>
                  </div>
                </>
              )}

              {superAdmin && section === 'cameras' && (
                <>
                  <div className="cc-card">
                    <div className="cc-card-heading">
                      <div>
                        <h2>Add New Camera</h2>
                        <p>Create a new camera so it can be allocated to users and configured with parameters.</p>
                      </div>
                    </div>
                    <form className="cc-form" onSubmit={handleCreateCamera}>
                      <label className="cc-label">
                        Camera name
                        <input
                          className="cc-input cc-select"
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
                        Active immediately (available for allocation and configuration)
                      </label>
                      <div className="cc-form-actions">
                        <button className="primary-action" disabled={working}>
                          {working ? 'Creating...' : '+ Add Camera'}
                        </button>
                      </div>
                    </form>
                  </div>

                  <div className="cc-card">
                    <div className="cc-card-heading">
                      <div>
                        <h2>Registered Cameras</h2>
                        <p>{cameras.length} total · {activeCameras.length} active</p>
                      </div>
                      <button type="button" className="refresh-button" onClick={() => loadDashboard({ silent: true })}>
                        Refresh
                      </button>
                    </div>
                    <div className="cc-list">
                      {cameras.map((camera) => (
                        <div className="cc-list-row" key={camera.id}>
                          <div>
                            <strong>{camera.camera_name}</strong>
                            <small>Camera ID: {camera.id}</small>
                            <span className={camera.is_active ? 'cc-status-active' : 'cc-status-inactive'}>
                              {camera.is_active ? 'Active' : 'Inactive'}
                            </span>
                          </div>
                          <button
                            type="button"
                            className={camera.is_active ? 'cc-danger-button' : 'cc-secondary-button'}
                            disabled={working}
                            onClick={() => toggleCameraActive(camera)}
                          >
                            {camera.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      ))}
                    </div>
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
                          Active immediately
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
                    {assignments.length === 0 ? <p className="empty-message">No camera assignments found.</p> : <div className="cc-list">{assignments.map((assignment) => { const cameraId = assignment.camera_id || assignment.id; const allocated = assignment.status === 'allocated'; return <div className="cc-list-row" key={assignment.assignment_id || cameraId}><div><strong>{assignment.camera_name || `Camera ${cameraId}`}</strong><small>Camera ID: {cameraId} · {assignment.status}</small></div><button className={allocated ? 'cc-danger-button' : 'cc-secondary-button'} disabled={working} onClick={() => toggleAssignment(cameraId, assignment.status)}>{allocated ? 'Block' : 'Unblock'}</button></div> })}</div>}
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
                        <button type="button" className="cc-secondary-button" onClick={() => { paramAllocDirtyRef.current = true; setAssignedParameterIds(catalog.map((p) => p.id)) }} disabled={!catalog.length}>Select all</button>
                        <button type="button" className="cc-secondary-button" onClick={() => { paramAllocDirtyRef.current = true; setAssignedParameterIds([]) }} disabled={!assignedParameterIds.length}>Clear</button>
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
                        <small>{parameter.description || parameter.key}</small>
                      </div>
                      <div className="cc-config-control">{renderValueInput(parameter)}</div>
                      <div className="cc-row-actions">
                        {parameter.can_edit === false ? (
                          <span className="cc-view-only-label">View only</span>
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
                  ))}</div>}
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
                        <p>{superAdmin ? 'Manage reusable parameter definitions and create new parameters.' : 'View and edit existing parameter definitions. Creating or deleting parameters is reserved for Super Admin.'}</p>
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
                              <button
                                className="cc-secondary-button"
                                disabled={working}
                                onClick={() => editingParameterId === parameter.id ? cancelEditParameter() : beginEditParameter(parameter)}
                              >
                                {editingParameterId === parameter.id ? 'Close editor' : 'Edit'}
                              </button>
                              <button className="cc-secondary-button" disabled={working} onClick={() => toggleDefinitionActive(parameter)}>{parameter.is_active ? 'Deactivate' : 'Activate'}</button>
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
                        <button type="button" className="cc-secondary-button" onClick={() => { policyDirtyRef.current = true; setSelectedPolicyParameterIds(definitions.map((p) => Number(p.id))) }} disabled={!definitions.length}>Select all</button>
                        <button type="button" className="cc-secondary-button" onClick={() => { policyDirtyRef.current = true; setSelectedPolicyParameterIds([]) }} disabled={!selectedPolicyParameterIds.length}>Clear all</button>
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
                          <button type="button" className="cc-secondary-button" onClick={() => { permDirtyRef.current = true; setSelectedPermissionParameterIds(permissionCameraParameters.map((item) => String(item.parameter_id ?? item.id))) }} disabled={!permissionCameraParameters.length}>Select all</button>
                          <button type="button" className="cc-secondary-button" onClick={() => { permDirtyRef.current = true; setSelectedPermissionParameterIds([]) }} disabled={!selectedPermissionParameterIds.length}>Clear</button>
                          {selectedPermissionParameterIds.length > 0 && (
                            <>
                              <button type="button" className="cc-secondary-button" onClick={() => applyBulkPermissionAccess('view')}>Set selected: View only</button>
                              <button type="button" className="cc-secondary-button" onClick={() => applyBulkPermissionAccess('none')}>Set selected: No access</button>
                            </>
                          )}
                          <span>{selectedPermissionParameterIds.length} selected · {permissionCameraParameters.length} assigned to camera</span>
                        </div>
                      </div>
                      <p className="cc-helper-text">Only parameters assigned to the selected camera are listed. Default is No access. Grant View only for parameters the user may view (users never get Edit access).</p>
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
                            const storedAccessLevel = permissionAccessLevels[parameterId] ?? (existingPermission?.access_level === 'view' || existingPermission?.access_level === 'edit' ? 'view' : 'none')
                            const accessLevel = storedAccessLevel === 'view' ? 'view' : 'none'
                            return (
                              <div className={`cc-permission-row ${isSelected ? 'selected' : ''}`} key={parameterId}>
                                <label className="cc-permission-check">
                                  <input type="checkbox" checked={isSelected} onChange={() => togglePermissionParameter(parameterId)} />
                                  <span><strong>{parameter.name}</strong><small>{parameter.key} · {parameter.type_name || parameter.control_type || 'Parameter'}</small></span>
                                </label>
                                <div className="cc-permission-access">
                                  <small>Current: {existingPermission ? (existingPermission.access_level === 'none' ? 'No access' : 'View only') : 'No access (default)'}</small>
                                  <div className="cc-access-options" role="group" aria-label={`Access level for ${parameter.name}`}>
                                    {[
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
                      <button className="primary-action" disabled={working || permissionLoading || selectedPermissionParameterIds.length === 0} onClick={savePermission}>
                        {working ? 'Saving permissions...' : `Save permissions for ${selectedPermissionParameterIds.length} selected parameter(s)`}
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
            </>
          )}
        </section>
      </main>
    </div>
  )
}

export default ManagementDashboard
