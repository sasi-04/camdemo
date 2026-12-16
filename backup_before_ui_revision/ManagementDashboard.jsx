import { useEffect, useMemo, useState } from 'react'
import {
  allocateCamerasToUser,
  asList,
  changeCameraAssignmentStatus,
  createCameraParameter,
  createParameterType,
  getAdminCameras,
  getAdminParameterCatalog,
  getAdminUsers,
  getCameraParameterAssignments,
  getCameraPermissions,
  getParameterPolicies,
  getParameterTypes,
  getSuperAdminParameters,
  getUserCameraAssignments,
  saveCameraParameterAssignments,
  saveCameraPermission,
  saveParameterPolicy,
  updateAssignedCameraParameter,
  updateCameraParameterDefinition,
  setCameraParameterActive,
  getAssignedCameraParameters,
} from '../services/apiService'
import '../styles/parameter-management.css'

const NAV_ADMIN = [
  ['overview', 'Overview'],
  ['users-cameras', 'User & Camera Allocation'],
  ['parameter-allocation', 'Parameter Allocation'],
  ['configuration', 'Camera Configuration'],
]

const NAV_SUPER = [
  ...NAV_ADMIN,
  ['parameter-library', 'Parameter Library'],
  ['parameter-types', 'Parameter Types'],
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
  const [policyRole, setPolicyRole] = useState('admin')
  const [policyView, setPolicyView] = useState(false)
  const [policyEdit, setPolicyEdit] = useState(false)
  const [permissionForm, setPermissionForm] = useState({
    user_id: '', camera_id: '', parameter_id: '', access_level: 'view',
  })
  const [typeForm, setTypeForm] = useState({
    name: '', control_type: 'number', description: '', data_type: 'integer',
  })

  const navItems = superAdmin ? NAV_SUPER : NAV_ADMIN
  const normalUsers = useMemo(
    () => users.filter((user) => user.role === 'user'),
    [users]
  )
  const activeCameras = useMemo(
    () => cameras.filter((camera) => camera.is_active),
    [cameras]
  )
  const activeDefinitions = useMemo(
    () => definitions.filter((item) => item.is_active),
    [definitions]
  )

  function clearNotice() {
    setError('')
    setMessage('')
  }

  async function loadDashboard() {
    setLoading(true)
    setError('')
    try {
      const [userResult, cameraResult, catalogResult] = await Promise.all([
        getAdminUsers(),
        getAdminCameras(),
        superAdmin ? getSuperAdminParameters() : getAdminParameterCatalog(),
      ])
      const nextUsers = listFrom(userResult, 'users')
      const nextCameras = listFrom(cameraResult, 'cameras')
      const nextCatalog = listFrom(catalogResult, 'parameters')
      setUsers(nextUsers)
      setCameras(nextCameras)
      setCatalog(nextCatalog.filter((item) => item.is_active !== false))
      if (superAdmin) setDefinitions(listFrom(catalogResult, 'parameters'))

      if (superAdmin) {
        const [typesResult, policyResult, permissionResult] = await Promise.all([
          getParameterTypes(), getParameterPolicies(), getCameraPermissions(),
        ])
        setParameterTypes(listFrom(typesResult, 'types', ['parameter_types']))
        setPolicies(listFrom(policyResult, 'policies'))
        setPermissions(listFrom(permissionResult, 'permissions', ['camera_permissions']))
      }
    } catch (err) {
      setError(err.message || 'Unable to load management data.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadDashboard() }, [])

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
      const result = await saveCameraParameterAssignments(parameterCameraId, assignedParameterIds)
      setMessage(result.message || 'Parameter allocation saved.')
    } catch (err) {
      setError(err.message)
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
      const result = editingParameterId
        ? await updateCameraParameterDefinition(editingParameterId, {
            name: body.name, description: body.description,
            parameter_type_id: body.parameter_type_id,
            default_value: body.default_value,
            validation_rules: body.validation_rules, options: body.options,
          })
        : await createCameraParameter(body)
      setMessage(result.message || (editingParameterId ? 'Parameter definition updated.' : 'Parameter definition created. Assign it to cameras in Parameter Allocation.'))
      setEditingParameterId(null)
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
    clearNotice()
  }

  async function toggleDefinitionActive(parameter) {
    setWorking(true)
    clearNotice()
    try {
      await setCameraParameterActive(parameter.id, !parameter.is_active)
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
    if (!policyParameterId) return setError('Select a parameter.')
    setWorking(true)
    clearNotice()
    try {
      await saveParameterPolicy(Number(policyParameterId), {
        role: policyRole,
        can_view: policyView,
        can_edit: policyEdit,
      })
      setMessage('Role access policy saved.')
      const result = await getParameterPolicies()
      setPolicies(listFrom(result, 'policies'))
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function savePermission(event) {
    event.preventDefault()
    setWorking(true)
    clearNotice()
    try {
      await saveCameraPermission({
        user_id: Number(permissionForm.user_id),
        camera_id: Number(permissionForm.camera_id),
        parameter_id: Number(permissionForm.parameter_id),
        access_level: permissionForm.access_level,
      })
      setMessage('User parameter permission saved.')
      const result = await getCameraPermissions()
      setPermissions(listFrom(result, 'permissions'))
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function createType(event) {
    event.preventDefault()
    setWorking(true)
    clearNotice()
    try {
      const schema = { data_type: typeForm.data_type }
      if (typeForm.data_type === 'string') schema.max_length = 255
      if (typeForm.data_type === 'integer' || typeForm.data_type === 'number') {
        schema.minimum = 0
        schema.maximum = 1000
      }
      if (typeForm.data_type === 'boolean') schema.allowed_values = [true, false]
      await createParameterType({
        name: typeForm.name.trim(),
        control_type: typeForm.control_type,
        description: typeForm.description.trim() || null,
        configuration_schema: schema,
      })
      setMessage('Parameter type created.')
      setTypeForm({ name: '', control_type: 'number', description: '', data_type: 'integer' })
      const result = await getParameterTypes()
      setParameterTypes(listFrom(result, 'types', ['parameter_types']))
    } catch (err) {
      setError(err.message)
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
    String(item.parameter_id) === String(policyParameterId) && item.role === policyRole
  )

  useEffect(() => {
    setPolicyView(Boolean(chosenPolicy?.can_view))
    setPolicyEdit(Boolean(chosenPolicy?.can_edit))
  }, [policyParameterId, policyRole, policies])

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
                  <div className="welcome-section"><div><h2>Welcome back, {session.username}!</h2><p>{superAdmin ? 'Manage parameter definitions, camera assignments and system permissions.' : 'Allocate cameras and configure assigned camera parameters.'}</p></div><button className="refresh-button" onClick={loadDashboard}>Refresh</button></div>
                  <div className="overview-grid">
                    <article className="overview-card"><span>Normal Users</span><strong>{normalUsers.length}</strong><small>Registered user accounts</small></article>
                    <article className="overview-card"><span>Registered Cameras</span><strong>{cameras.length}</strong><small>{activeCameras.length} active cameras</small></article>
                    <article className="overview-card"><span>Parameter Definitions</span><strong>{superAdmin ? definitions.length : catalog.length}</strong><small>{superAdmin ? 'Full parameter library' : 'Available for camera allocation'}</small></article>
                  </div>
                  <div className="cc-card"><h2>Management workflow</h2><div className="cc-quick-grid"><button onClick={() => setSection('users-cameras')}><strong>1. Allocate cameras</strong><span>Assign one or more cameras to a user.</span></button><button onClick={() => setSection('parameter-allocation')}><strong>2. Allocate parameters</strong><span>Select which parameters belong to each camera.</span></button><button onClick={() => setSection('configuration')}><strong>3. Configure values</strong><span>Read and update assigned camera settings.</span></button>{superAdmin && <button onClick={() => setSection('parameter-library')}><strong>4. Manage parameter library</strong><span>Create, activate and deactivate parameter definitions.</span></button>}</div></div>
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
                  <div className="cc-card-heading"><div><h2>Allocate parameters to cameras</h2><p>These assignments determine which parameter definitions are available on each camera.</p></div></div>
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

              {superAdmin && section === 'parameter-library' && (
                <div className="cc-two-column">
                  <div className="cc-card">
                    <h2>Create parameter definition</h2>
                    <p>New definitions become available in Parameter Allocation after creation.</p>
                    <form className="cc-form" onSubmit={createParameter}>
                      <label className="cc-label">Parameter name<input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.name} onChange={(event) => updateParameterForm('name', event.target.value)} placeholder="e.g. Camera Enabled" /></label>
                      <label className="cc-label">Unique key<input className="cc-input" required minLength={2} maxLength={150} value={parameterForm.key} onChange={(event) => updateParameterForm('key', event.target.value)} placeholder="e.g. camera_enabled" /></label>
                      <label className="cc-label">Description<textarea className="cc-input" rows="2" maxLength={500} value={parameterForm.description} onChange={(event) => updateParameterForm('description', event.target.value)} /></label>
                      <label className="cc-label">Parameter type<select className="cc-input" required value={parameterForm.parameter_type_id} onChange={(event) => updateParameterForm('parameter_type_id', event.target.value)}>{parameterTypes.filter((item) => item.is_active !== false).map((type) => <option key={type.id} value={type.id}>{type.name} ({type.control_type})</option>)}</select></label>
                      <label className="cc-label">Default value<input className="cc-input" required value={parameterForm.default_value} onChange={(event) => updateParameterForm('default_value', event.target.value)} placeholder="true, 50, 0.5 or text" /></label>
                      <div className="cc-inline-fields"><label className="cc-label">Minimum<input className="cc-input" type="number" step="any" value={parameterForm.minimum} onChange={(event) => updateParameterForm('minimum', event.target.value)} /></label><label className="cc-label">Maximum<input className="cc-input" type="number" step="any" value={parameterForm.maximum} onChange={(event) => updateParameterForm('maximum', event.target.value)} /></label></div>
                      <label className="cc-label">Options (comma-separated, optional)<input className="cc-input" value={parameterForm.options} onChange={(event) => updateParameterForm('options', event.target.value)} placeholder="auto, manual" /></label>
                      <div className="cc-form-actions"><button className="primary-action" disabled={working}>{working ? 'Saving...' : editingParameterId ? 'Save parameter changes' : 'Create parameter'}</button>{editingParameterId && <button type="button" className="cc-secondary-button" onClick={() => { setEditingParameterId(null); setParameterForm({ name: '', key: '', description: '', parameter_type_id: String(parameterTypes[0]?.id || 1), default_value: '', minimum: '', maximum: '', options: '' }) }}>Cancel edit</button>}</div>
                    </form>
                  </div>
                  <div className="cc-card">
                    <h2>Parameter library</h2>
                    <p>{definitions.length} definitions currently stored.</p>
                    <div className="cc-list">{definitions.map((parameter) => <div className="cc-list-row" key={parameter.id}><div><strong>{parameter.name}</strong><small>{parameter.key} · Type ID {parameter.parameter_type_id} · Default {JSON.stringify(parameter.default_value)}</small><span className={parameter.is_active ? 'cc-status-active' : 'cc-status-inactive'}>{parameter.is_active ? 'Active' : 'Inactive'}</span></div><div className="cc-row-actions"><button className="cc-secondary-button" disabled={working} onClick={() => beginEditParameter(parameter)}>Edit</button><button className="cc-secondary-button" disabled={working} onClick={() => toggleDefinitionActive(parameter)}>{parameter.is_active ? 'Deactivate' : 'Activate'}</button></div></div>)}</div>
                  </div>
                </div>
              )}

              {superAdmin && section === 'parameter-types' && (
                <div className="cc-two-column">
                  <div className="cc-card"><h2>Create parameter type</h2><form className="cc-form" onSubmit={createType}><label className="cc-label">Type name<input className="cc-input" required value={typeForm.name} onChange={(event) => setTypeForm({ ...typeForm, name: event.target.value })} /></label><label className="cc-label">Data type<select className="cc-input" value={typeForm.data_type} onChange={(event) => setTypeForm({ ...typeForm, data_type: event.target.value, control_type: event.target.value === 'boolean' ? 'toggle' : event.target.value === 'string' ? 'text' : 'number' })}><option value="boolean">Boolean</option><option value="integer">Integer</option><option value="number">Decimal / Number</option><option value="string">Text</option></select></label><label className="cc-label">Control type<input className="cc-input" value={typeForm.control_type} onChange={(event) => setTypeForm({ ...typeForm, control_type: event.target.value })} /></label><label className="cc-label">Description<textarea className="cc-input" rows="2" value={typeForm.description} onChange={(event) => setTypeForm({ ...typeForm, description: event.target.value })} /></label><button className="primary-action" disabled={working}>Create type</button></form></div>
                  <div className="cc-card"><h2>Existing parameter types</h2><div className="cc-list">{parameterTypes.map((type) => <div className="cc-list-row" key={type.id}><div><strong>{type.name}</strong><small>{type.control_type} · {type.configuration_schema?.data_type}</small></div><span className={type.is_active ? 'cc-status-active' : 'cc-status-inactive'}>{type.is_active ? 'Active' : 'Inactive'}</span></div>)}</div></div>
                </div>
              )}

              {superAdmin && section === 'access-policies' && (
                <div className="cc-card"><h2>Role access policies</h2><p>Set whether Admin or User roles may view and edit each parameter. Super Admin bypasses these role policies.</p><form className="cc-form cc-policy-form" onSubmit={savePolicy}><label className="cc-label">Parameter<select className="cc-input" value={policyParameterId} onChange={(event) => setPolicyParameterId(event.target.value)}><option value="">Choose parameter</option>{definitions.map((parameter) => <option key={parameter.id} value={parameter.id}>{parameter.name}</option>)}</select></label><label className="cc-label">Role<select className="cc-input" value={policyRole} onChange={(event) => setPolicyRole(event.target.value)}><option value="admin">Admin</option><option value="user">User</option></select></label><label className="cc-check"><input type="checkbox" checked={policyView} onChange={(event) => { setPolicyView(event.target.checked); if (!event.target.checked) setPolicyEdit(false) }} /> Can view</label><label className="cc-check"><input type="checkbox" checked={policyEdit} onChange={(event) => { setPolicyEdit(event.target.checked); if (event.target.checked) setPolicyView(true) }} /> Can edit</label><button className="primary-action" disabled={working || !policyParameterId}>Save role policy</button></form><h3>Saved policies</h3><div className="cc-list">{policies.map((item, index) => <div className="cc-list-row" key={`${item.parameter_id}-${item.role}-${index}`}><div><strong>{definitions.find((p) => p.id === item.parameter_id)?.name || `Parameter ${item.parameter_id}`}</strong><small>{item.role} · View: {String(item.can_view)} · Edit: {String(item.can_edit)}</small></div></div>)}</div></div>
              )}

              {superAdmin && section === 'user-permissions' && (
                <div className="cc-card"><h2>User parameter permissions</h2><p>Grant individual view, edit or no access for a particular user, camera and parameter.</p><form className="cc-form" onSubmit={savePermission}><label className="cc-label">User<select className="cc-input" required value={permissionForm.user_id} onChange={(event) => setPermissionForm({ ...permissionForm, user_id: event.target.value })}><option value="">Select user</option>{normalUsers.map((user) => <option key={user.id} value={user.id}>{user.full_name || user.username} ({user.username})</option>)}</select></label><label className="cc-label">Camera<select className="cc-input" required value={permissionForm.camera_id} onChange={(event) => setPermissionForm({ ...permissionForm, camera_id: event.target.value })}><option value="">Select camera</option>{activeCameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.camera_name}</option>)}</select></label><label className="cc-label">Parameter<select className="cc-input" required value={permissionForm.parameter_id} onChange={(event) => setPermissionForm({ ...permissionForm, parameter_id: event.target.value })}><option value="">Select parameter</option>{definitions.map((parameter) => <option key={parameter.id} value={parameter.id}>{parameter.name}</option>)}</select></label><label className="cc-label">Access level<select className="cc-input" value={permissionForm.access_level} onChange={(event) => setPermissionForm({ ...permissionForm, access_level: event.target.value })}><option value="edit">Edit</option><option value="view">View only</option><option value="none">No access</option></select></label><button className="primary-action" disabled={working}>Save user permission</button></form><h3>Existing permissions</h3><div className="cc-list">{permissions.map((item, index) => <div className="cc-list-row" key={`${item.user_id}-${item.camera_id}-${item.parameter_id}-${index}`}><div><strong>{normalUsers.find((user) => user.id === item.user_id)?.username || `User ${item.user_id}`}</strong><small>Camera {item.camera_id} · Parameter {item.parameter_id} · {item.access_level}</small></div></div>)}</div></div>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  )
}

export default ManagementDashboard
