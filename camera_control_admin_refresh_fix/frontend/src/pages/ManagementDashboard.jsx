import { useEffect, useMemo, useState } from 'react'
import {
  allocateCamerasToUser,
  changeCameraAssignmentStatus,
  createCameraParameter,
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
  saveCameraPermission,
  saveParameterPolicy,
  saveAdminCameraPermission,
  updateAssignedCameraParameter,
  updateCameraParameterDefinition,
  updateAdminParameterDefinition,
  setCameraParameterActive,
  setAdminParameterActive,
  getAssignedCameraParameters,
} from '../services/apiService'
import '../styles/parameter-management.css'

const NAV_SHARED = [
  ['overview', 'Overview'],
  ['users-cameras', 'User & Camera Allocation'],
  ['parameter-allocation', 'Camera Parameter Allocation'],
  ['configuration', 'Camera Configuration'],
  ['parameter-library', 'Parameter Library'],
  ['access-policies', 'Role Access Policies'],
  ['user-permissions', 'User Parameter Permissions'],
]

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

  const [editingParameterId, setEditingParameterId] = useState(null)
  const [parameterForm, setParameterForm] = useState({
    name: '', key: '', description: '', parameter_type_id: '1',
    default_value: 'true', minimum: '', maximum: '', options: '',
  })
  const [policyParameterId, setPolicyParameterId] = useState('')
  const [policyView, setPolicyView] = useState(false)
  const [policyEdit, setPolicyEdit] = useState(false)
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

  const navItems = superAdmin ? NAV_SHARED : NAV_SHARED.filter(([id]) => id !== 'access-policies')
  const normalUsers = useMemo(
    () => users.filter((user) => user.role === 'user'),
    [users]
  )
  const activeCameras = useMemo(
    () => cameras.filter((camera) => camera.is_active),
    [cameras]
  )

  function clearNotice() {
    setError('')
    setMessage('')
    setPermissionSavedMessage('')
  }

  async function loadDashboard() {
    setLoading(true)
    setError('')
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
      setUsers(nextUsers)
      setCameras(nextCameras)
      setCatalog(nextCatalog.filter((item) => item.is_active !== false))
      setDefinitions(listFrom(libraryResult, 'parameters'))
      setParameterTypes(listFrom(typesResult, 'types', ['parameter_types']))
      setPolicies(listFrom(policyResult, 'policies'))
      setPermissions(listFrom(permissionResult, 'permissions', ['camera_permissions']))
    } catch (err) {
      setError(err.message || 'Unable to load management data.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadDashboard() }, [])

  useEffect(() => {
    if (!superAdmin && section === 'access-policies') setSection('overview')
  }, [superAdmin, section])

  async function handleUserChange(userId) {
    setSelectedUser(userId)
    setAssignments([])
    setSelectedCameraIds([])
    clearNotice()
    if (!userId) return
    try {
      const result = await getUserCameraAssignments(userId)
      setAssignments(result.assignments || result.cameras || [])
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
      await handleUserChange(selectedUser)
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
      await handleUserChange(selectedUser)
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function selectParameterCamera(cameraId) {
    setParameterCameraId(cameraId)
    setAssignedParameterIds([])
    clearNotice()
    if (!cameraId) return
    try {
      const result = await getCameraParameterAssignments(cameraId)
      setAssignedParameterIds(result.parameter_ids || [])
    } catch (err) {
      setError(err.message)
    }
  }

  function toggleParameterAssignment(parameterId) {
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
      const result = await saveCameraParameterAssignments(
        parameterCameraId,
        assignedParameterIds.map((id) => Number(id))
      )

      // The configuration section keeps its previous data in component state
      // when the user navigates between sections. Refresh it after changing
      // allocations for that same camera so removed/added parameters are
      // immediately reflected instead of showing a stale parameter list.
      if (
        configurationCameraId &&
        String(configurationCameraId) === String(parameterCameraId)
      ) {
        try {
          const refreshed = await getAssignedCameraParameters(configurationCameraId)
          setConfigurationParameters(refreshed.parameters || [])
        } catch (refreshError) {
          setError(
            `The allocation was saved, but the configuration view could not refresh: ${refreshError.message}`
          )
          return
        }
      }

      setMessage(result.message || 'Parameter allocation saved and configuration refreshed.')
    } catch (err) {
      setError(err.message || 'Unable to save camera parameter allocation.')
    } finally {
      setWorking(false)
    }
  }

  async function selectConfigurationCamera(cameraId) {
    setConfigurationCameraId(cameraId)
    setConfigurationParameters([])
    clearNotice()
    if (!cameraId) return
    setConfigurationLoading(true)
    try {
      const result = await getAssignedCameraParameters(cameraId)
      setConfigurationParameters(result.parameters || [])
    } catch (err) {
      setError(err.message)
    } finally {
      setConfigurationLoading(false)
    }
  }

  function changeConfigurationValue(parameterId, value) {
    setConfigurationParameters((previous) => previous.map((item) =>
      item.parameter_id === parameterId ? { ...item, value } : item
    ))
  }

  async function saveConfigurationValue(parameter) {
    if (parameter.value === '') {
      setError('Enter a value before saving.')
      return
    }
    setSavingParameterId(parameter.parameter_id)
    clearNotice()
    try {
      const result = await updateAssignedCameraParameter(
        configurationCameraId, parameter.parameter_id, parameter.value
      )
      changeConfigurationValue(parameter.parameter_id, result.new_value)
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

  function parseDefaultValue() {
    const selectedType = parameterTypes.find(
      (item) => String(item.id) === String(parameterForm.parameter_type_id)
    )
    const dataType = selectedType?.configuration_schema?.data_type || 'string'
    if (dataType === 'boolean') return parameterForm.default_value === 'true'
    if (dataType === 'integer') return Number.parseInt(parameterForm.default_value, 10)
    if (dataType === 'number') return Number(parameterForm.default_value)
    return parameterForm.default_value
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
      const rules = {}
      if (parameterForm.minimum !== '') rules.min = Number(parameterForm.minimum)
      if (parameterForm.maximum !== '') rules.max = Number(parameterForm.maximum)
      const options = parameterForm.options.trim()
        ? parameterForm.options.split(',').map((value) => value.trim()).filter(Boolean)
        : []
      const body = {
        name: parameterForm.name.trim(),
        key: parameterForm.key.trim().toLowerCase().replace(/\s+/g, '_'),
        description: parameterForm.description.trim() || null,
        parameter_type_id: Number(parameterForm.parameter_type_id),
        default_value: parseDefaultValue(),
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
      setParameterForm({ name: '', key: '', description: '', parameter_type_id: String(parameterTypes[0]?.id || 1), default_value: '', minimum: '', maximum: '', options: '' })
      await loadDashboard()
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  function beginEditParameter(parameter) {
    setEditingParameterId(parameter.id)
    setParameterForm({
      name: parameter.name || '',
      key: parameter.key || '',
      description: parameter.description || '',
      parameter_type_id: String(parameter.parameter_type_id),
      default_value: parameter.default_value === undefined ? '' : String(parameter.default_value),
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
    setParameterForm({
      name: '', key: '', description: '',
      parameter_type_id: String(parameterTypes[0]?.id || 1),
      default_value: '', minimum: '', maximum: '', options: '',
    })
    clearNotice()
  }

  async function toggleDefinitionActive(parameter) {
    setWorking(true)
    clearNotice()
    try {
      if (superAdmin) await setCameraParameterActive(parameter.id, !parameter.is_active)
      else await setAdminParameterActive(parameter.id, !parameter.is_active)
      setMessage(`${parameter.name} ${parameter.is_active ? 'deactivated' : 'activated'}.`)
      await loadDashboard()
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function savePolicy(event) {
    event.preventDefault()
    if (!superAdmin) {
      setError('Only Super Admin can manage Admin role access policies.')
      setSection('overview')
      return
    }
    if (!policyParameterId) return setError('Select a parameter.')
    setWorking(true)
    clearNotice()
    try {
      const policyBody = {
        role: 'admin',
        can_view: policyView,
        can_edit: policyEdit,
      }
      await saveParameterPolicy(Number(policyParameterId), policyBody)
      setMessage('Admin role access policy saved.')
      const result = await getParameterPolicies()
      setPolicies(listFrom(result, 'policies'))
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function handlePermissionUserChange(userId) {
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

  async function handlePermissionCameraChange(cameraId) {
    setPermissionForm((previous) => ({ ...previous, camera_id: cameraId }))
    setPermissionCameraParameters([])
    setSelectedPermissionParameterIds([])
    setPermissionAccessLevels({})
    clearNotice()
    if (!cameraId) return

    setPermissionLoading(true)
    try {
      const result = await getCameraParameterAssignments(cameraId)
      const cameraParameters = listFrom(result, 'parameters')
      setPermissionCameraParameters(cameraParameters)

      const parameterIds = new Set(cameraParameters.map((item) => String(item.parameter_id ?? item.id)))
      const current = permissions.filter((item) =>
        String(item.user_id) === String(permissionForm.user_id) &&
        String(item.camera_id) === String(cameraId) &&
        parameterIds.has(String(item.parameter_id))
      )
      const existingLevels = {}
      current.forEach((item) => {
        // User permissions are view-only or no-access. Normalize legacy 'edit'
        // records to 'view' in the Admin/Super Admin permission editor.
        existingLevels[String(item.parameter_id)] = item.access_level === 'none' ? 'none' : 'view'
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
    setPermissionSavedMessage('')
    setSelectedPermissionParameterIds((previous) => previous.includes(id)
      ? previous.filter((value) => value !== id)
      : [...previous, id])
    setPermissionAccessLevels((previous) => ({ ...previous, [id]: previous[id] || 'view' }))
  }

  function changePermissionAccessLevel(parameterId, accessLevel) {
    const id = String(parameterId)
    setPermissionSavedMessage('')
    setPermissionAccessLevels((previous) => ({ ...previous, [id]: accessLevel }))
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
    let saved = 0
    try {
      for (const parameterId of selectedPermissionParameterIds) {
        const permissionBody = {
          user_id: Number(permissionForm.user_id),
          camera_id: Number(permissionForm.camera_id),
          parameter_id: Number(parameterId),
          // Normal users receive only View or No access.
          access_level: permissionAccessLevels[parameterId] === 'none' ? 'none' : 'view',
        }
        if (superAdmin) await saveCameraPermission(permissionBody)
        else await saveAdminCameraPermission(permissionBody)
        saved += 1
      }
      const result = superAdmin ? await getCameraPermissions() : await getAdminCameraPermissions()
      setPermissions(listFrom(result, 'permissions', ['camera_permissions']))
      const savedMessage = `Saved successfully! ${saved} parameter permission(s) updated for this user and camera.`
      setPermissionSavedMessage(savedMessage)
      setMessage(savedMessage)
    } catch (err) {
      setError(`${err.message} ${saved} of ${selectedPermissionParameterIds.length} permission(s) were saved before the error.`)
      const result = await (superAdmin ? getCameraPermissions() : getAdminCameraPermissions()).catch(() => null)
      if (result) setPermissions(listFrom(result, 'permissions', ['camera_permissions']))
    } finally {
      setWorking(false)
    }
  }

  function renderValueInput(parameter) {
    const kind = valueForInput(parameter)
    if (kind === 'boolean') {
      return (
        <label className="cc-toggle">
          <input type="checkbox" checked={Boolean(parameter.value)} onChange={(event) => changeConfigurationValue(parameter.parameter_id, event.target.checked)} />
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
        <input className="cc-input" type="number" min={min} max={max} step={parameter.data_type === 'integer' ? '1' : 'any'} value={parameter.value ?? ''} onChange={(event) => changeConfigurationValue(parameter.parameter_id, event.target.value === '' ? '' : Number(event.target.value))} />
      )
    }
    if (Array.isArray(parameter.options) && parameter.options.length) {
      return (
        <select className="cc-input" value={parameter.value ?? ''} onChange={(event) => changeConfigurationValue(parameter.parameter_id, event.target.value)}>
          {parameter.options.map((option) => <option key={String(option)} value={option}>{String(option)}</option>)}
        </select>
      )
    }
    return <input className="cc-input" type="text" value={parameter.value ?? ''} onChange={(event) => changeConfigurationValue(parameter.parameter_id, event.target.value)} />
  }

  const chosenPolicy = policies.find((item) =>
    String(item.parameter_id) === String(policyParameterId) && item.role === 'admin'
  )

  useEffect(() => {
    setPolicyView(Boolean(chosenPolicy?.can_view))
    setPolicyEdit(Boolean(chosenPolicy?.can_edit))
  }, [policyParameterId, policies])

  return (
    <div className="admin-layout cc-layout">
      <aside className="admin-sidebar">
        <div className="admin-brand"><div className="brand-icon">C</div><div><h2>Camera Control</h2><span>{superAdmin ? 'Super Admin Console' : 'Admin Portal'}</span></div></div>
        <div className="sidebar-label">MAIN MENU</div>
        <nav className="admin-navigation">
          {navItems.map(([id, label]) => (
            <button key={id} className={section === id ? 'nav-item active' : 'nav-item'} onClick={() => { setSection(id); clearNotice() }}>{label}</button>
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
                  <div className="welcome-section"><div><h2>Welcome back, {session.username}!</h2><p>{superAdmin ? 'Manage parameter definitions, camera assignments and system permissions.' : 'Manage camera assignments, existing parameter definitions and user permissions.'}</p></div><button className="refresh-button" onClick={loadDashboard}>Refresh</button></div>
                  <div className="overview-grid">
                    <article className="overview-card"><span>Normal Users</span><strong>{normalUsers.length}</strong><small>Registered user accounts</small></article>
                    <article className="overview-card"><span>Registered Cameras</span><strong>{cameras.length}</strong><small>{activeCameras.length} active cameras</small></article>
                    <article className="overview-card"><span>Parameter Definitions</span><strong>{definitions.length}</strong><small>Full parameter library</small></article>
                  </div>
                  <div className="cc-card"><h2>Management workflow</h2><div className="cc-quick-grid"><button onClick={() => setSection('users-cameras')}><strong>1. Allocate cameras</strong><span>Assign one or more cameras to a user.</span></button><button onClick={() => setSection('parameter-allocation')}><strong>2. Camera parameter allocation</strong><span>Select which parameter definitions belong to each camera.</span></button><button onClick={() => setSection('configuration')}><strong>3. Configure values</strong><span>Read and update assigned camera settings.</span></button><button onClick={() => setSection('parameter-library')}><strong>4. Manage parameter library</strong><span>View and maintain existing parameter definitions.</span></button></div></div>
                </>
              )}

              {section === 'users-cameras' && (
                <div className="cc-card">
                  <div className="cc-card-heading"><div><h2>Allocate cameras to users</h2><p>Select a normal user, choose cameras and save the assignment.</p></div></div>
                  <label className="cc-label">Select user</label>
                  <select className="cc-input cc-select" value={selectedUser} onChange={(event) => handleUserChange(event.target.value)}><option value="">Choose a user</option>{normalUsers.map((user) => <option key={user.id} value={user.id}>{user.full_name || user.username} ({user.username})</option>)}</select>
                  {selectedUser && <>
                    <div className="cc-section-heading"><h3>Available cameras</h3><span>{selectedCameraIds.length} selected</span></div>
                    <div className="cc-grid">{activeCameras.map((camera) => <label key={camera.id} className={`cc-choice ${selectedCameraIds.includes(camera.id) ? 'selected' : ''}`}><input type="checkbox" checked={selectedCameraIds.includes(camera.id)} onChange={() => toggleSelectedCamera(camera.id)} /><strong>{camera.camera_name}</strong><small>Camera ID: {camera.id}</small></label>)}</div>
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
                    <div className="cc-section-heading"><h3>Available parameter definitions</h3><span>{assignedParameterIds.length} selected · {catalog.length} available</span></div>
                    {catalog.length === 0 ? <p className="empty-message">No active parameter definitions found. Super Admin must create them first.</p> : <div className="cc-parameter-grid">{catalog.map((parameter) => <label key={parameter.id} className={`cc-parameter-choice ${assignedParameterIds.includes(parameter.id) ? 'selected' : ''}`}><input type="checkbox" checked={assignedParameterIds.includes(parameter.id)} onChange={() => toggleParameterAssignment(parameter.id)} /><div><strong>{parameter.name}</strong><small>{parameter.key}</small><span>{parameter.type_name || parameter.control_type || 'Parameter'} · Default: {JSON.stringify(parameter.default_value)}</span></div></label>)}</div>}
                    <button className="primary-action" disabled={working} onClick={saveParameterAssignments}>{working ? 'Saving...' : 'Save parameter allocation'}</button>
                  </>}
                </div>
              )}

              {section === 'configuration' && (
                <div className="cc-card">
                  <div className="cc-card-heading"><div><h2>Camera configuration</h2><p>Only parameters assigned to the selected camera are listed. Server permissions decide who can edit.</p></div></div>
                  <label className="cc-label">Select camera</label>
                  <select className="cc-input cc-select" value={configurationCameraId} onChange={(event) => selectConfigurationCamera(event.target.value)}><option value="">Choose a camera</option>{activeCameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.camera_name}</option>)}</select>
                  {configurationLoading ? <div className="admin-loading">Loading assigned parameters...</div> : configurationCameraId && <div className="cc-configuration-list">{configurationParameters.length === 0 ? <p className="empty-message">No parameters assigned to this camera, or your account has no view permission.</p> : configurationParameters.map((parameter) => <article className="cc-config-row" key={parameter.parameter_id}><div className="cc-config-title"><strong>{parameter.name}</strong><small>{parameter.description || parameter.key}</small></div><div className="cc-config-control">{renderValueInput(parameter)}</div><button className="primary-action" disabled={savingParameterId === parameter.parameter_id} onClick={() => saveConfigurationValue(parameter)}>{savingParameterId === parameter.parameter_id ? 'Saving...' : 'Save'}</button></article>)}</div>}
                </div>
              )}

              {section === 'parameter-library' && (
                <>
                  <div className="cc-card">
                    <div className="cc-card-heading">
                      <div>
                        <h2>Parameter Library</h2>
                        <p>{superAdmin ? 'Manage reusable parameter definitions and create new parameters.' : 'View and edit existing parameter definitions. Creating new parameters is reserved for Super Admin.'}</p>
                      </div>
                      {superAdmin && <button
                        type="button"
                        className="primary-action cc-create-button"
                        onClick={() => {
                          setEditingParameterId(null)
                          setParameterForm({
                            name: '', key: '', description: '',
                            parameter_type_id: String(parameterTypes[0]?.id || 1),
                            default_value: '', minimum: '', maximum: '', options: '',
                          })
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
                                <label className="cc-label">Parameter type<select className="cc-input" required value={parameterForm.parameter_type_id} onChange={(event) => updateParameterForm('parameter_type_id', event.target.value)}>{parameterTypes.filter((item) => item.is_active !== false).map((type) => <option key={type.id} value={type.id}>{type.name} ({type.control_type})</option>)}</select></label>
                                <label className="cc-label">Default value<input className="cc-input" required value={parameterForm.default_value} onChange={(event) => updateParameterForm('default_value', event.target.value)} placeholder="true, 50, 0.5 or text" /></label>
                                <div className="cc-inline-fields"><label className="cc-label">Minimum<input className="cc-input" type="number" step="any" value={parameterForm.minimum} onChange={(event) => updateParameterForm('minimum', event.target.value)} /></label><label className="cc-label">Maximum<input className="cc-input" type="number" step="any" value={parameterForm.maximum} onChange={(event) => updateParameterForm('maximum', event.target.value)} /></label></div>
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

                  {isParameterFormOpen && superAdmin && !editingParameterId && (
                    <div className="cc-card">
                      <h2>Create new parameter</h2>
                      <p>After saving, assign the parameter to one or more cameras from Camera Parameter Allocation.</p>
                      <form className="cc-form" onSubmit={createParameter}>
                        <label className="cc-label">Parameter name<input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.name} onChange={(event) => updateParameterForm('name', event.target.value)} placeholder="e.g. Camera Enabled" /></label>
                        <label className="cc-label">Unique key<input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.key} readOnly={Boolean(editingParameterId)} onChange={(event) => updateParameterForm('key', event.target.value)} placeholder="e.g. camera_enabled" /></label>
                        <label className="cc-label">Description<textarea className="cc-input" rows="2" maxLength={500} value={parameterForm.description} onChange={(event) => updateParameterForm('description', event.target.value)} /></label>
                        <label className="cc-label">Parameter type<select className="cc-input" required value={parameterForm.parameter_type_id} onChange={(event) => updateParameterForm('parameter_type_id', event.target.value)}>{parameterTypes.filter((item) => item.is_active !== false).map((type) => <option key={type.id} value={type.id}>{type.name} ({type.control_type})</option>)}</select></label>
                        <label className="cc-label">Default value<input className="cc-input" required value={parameterForm.default_value} onChange={(event) => updateParameterForm('default_value', event.target.value)} placeholder="true, 50, 0.5 or text" /></label>
                        <div className="cc-inline-fields"><label className="cc-label">Minimum<input className="cc-input" type="number" step="any" value={parameterForm.minimum} onChange={(event) => updateParameterForm('minimum', event.target.value)} /></label><label className="cc-label">Maximum<input className="cc-input" type="number" step="any" value={parameterForm.maximum} onChange={(event) => updateParameterForm('maximum', event.target.value)} /></label></div>
                        <label className="cc-label">Options (comma-separated, optional)<input className="cc-input" value={parameterForm.options} onChange={(event) => updateParameterForm('options', event.target.value)} placeholder="auto, manual" /></label>
                        <div className="cc-form-actions">
                          <button className="primary-action" disabled={working}>{working ? 'Saving...' : 'Create parameter'}</button>
                          <button type="button" className="cc-secondary-button" onClick={() => { setEditingParameterId(null); setIsParameterFormOpen(false); setParameterForm({ name: '', key: '', description: '', parameter_type_id: String(parameterTypes[0]?.id || 1), default_value: '', minimum: '', maximum: '', options: '' }) }}>Cancel</button>
                        </div>
                      </form>
                    </div>
                  )}
                </>
              )}

              {superAdmin && section === 'access-policies' && (
                <div className="cc-card">
                  <h2>Admin Role Access Policy</h2>
                  <p>Set whether the Admin role may view and edit each parameter. User access is controlled separately in User Parameter Permissions.</p>
                  <form className="cc-form cc-policy-form" onSubmit={savePolicy}>
                    <label className="cc-label">Parameter<select className="cc-input" value={policyParameterId} onChange={(event) => setPolicyParameterId(event.target.value)}><option value="">Choose parameter</option>{definitions.map((parameter) => <option key={parameter.id} value={parameter.id}>{parameter.name}</option>)}</select></label>
                    <label className="cc-check"><input type="checkbox" checked={policyView} onChange={(event) => { setPolicyView(event.target.checked); if (!event.target.checked) setPolicyEdit(false) }} /> Admin can view</label>
                    <label className="cc-check"><input type="checkbox" checked={policyEdit} onChange={(event) => { setPolicyEdit(event.target.checked); if (event.target.checked) setPolicyView(true) }} /> Admin can edit</label>
                    <button className="primary-action" disabled={working || !policyParameterId}>Save Admin policy</button>
                  </form>
                  <h3>Saved Admin policies</h3>
                  <div className="cc-list">{policies.filter((item) => item.role === 'admin').map((item, index) => <div className="cc-list-row" key={`${item.parameter_id}-${item.role}-${index}`}><div><strong>{definitions.find((p) => String(p.id) === String(item.parameter_id))?.name || `Parameter ${item.parameter_id}`}</strong><small>Admin · View: {String(item.can_view)} · Edit: {String(item.can_edit)}</small></div></div>)}</div>
                </div>
              )}

              {section === 'user-permissions' && (
                <div className="cc-card">
                  <h2>User Parameter Permissions</h2>
                  <p>Choose a user first. Only cameras currently allocated to that user will appear. Then choose from the parameters assigned to that camera.</p>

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
                        <span>{selectedPermissionParameterIds.length} selected · {permissionCameraParameters.length} assigned to camera</span>
                      </div>
                      <p className="cc-helper-text">Only parameters assigned to the selected camera are listed. Select multiple parameters and set each one to View only or No access. Normal users cannot edit camera parameters. Unselected permissions are left unchanged.</p>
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
                            const storedAccessLevel = permissionAccessLevels[parameterId] || existingPermission?.access_level || 'view'
                            const accessLevel = storedAccessLevel === 'none' ? 'none' : 'view'
                            return (
                              <div className={`cc-permission-row ${isSelected ? 'selected' : ''}`} key={parameterId}>
                                <label className="cc-permission-check">
                                  <input type="checkbox" checked={isSelected} onChange={() => togglePermissionParameter(parameterId)} />
                                  <span><strong>{parameter.name}</strong><small>{parameter.key} · {parameter.type_name || parameter.control_type || 'Parameter'}</small></span>
                                </label>
                                <div className="cc-permission-access">
                                  <small>Current: {existingPermission ? (existingPermission.access_level === 'none' ? 'No access' : 'View only') : 'Not assigned'}</small>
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
                                        disabled={!isSelected}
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
