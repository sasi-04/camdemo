import { useEffect, useState } from 'react'
import {
  getMyCameras,
  getAssignedCameraParameters,
  updateAssignedCameraParameter,
} from '../services/apiService'
import '../styles/parameter-management.css'

function UserDashboard({ session, onLogout }) {
  const [section, setSection] = useState('overview')
  const [cameras, setCameras] = useState([])
  const [selectedCamera, setSelectedCamera] = useState(null)
  const [parameters, setParameters] = useState([])
  const [loading, setLoading] = useState(true)
  const [parameterLoading, setParameterLoading] = useState(false)
  const [savingId, setSavingId] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function loadCameras() {
    setLoading(true)
    setError('')
    try {
      const result = await getMyCameras()
      setCameras(result.cameras || result.assignments || [])
    } catch (err) {
      setError(err.message || 'Unable to load your cameras.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadCameras() }, [])

  const availableCameras = cameras.filter((camera) => camera.status === 'allocated')

  async function openCamera(camera) {
    setSelectedCamera(camera)
    setParameters([])
    setSection('configuration')
    setError('')
    setMessage('')
    setParameterLoading(true)
    try {
      const result = await getAssignedCameraParameters(camera.camera_id)
      setParameters(result.parameters || [])
    } catch (err) {
      setError(err.message || 'Unable to load camera parameters.')
    } finally {
      setParameterLoading(false)
    }
  }

  function changeValue(parameterId, value) {
    setParameters((previous) => previous.map((item) =>
      item.parameter_id === parameterId ? { ...item, value } : item
    ))
  }

  async function saveValue(parameter) {
    if (parameter.value === '') {
      setError('Enter a valid value before saving.')
      return
    }
    setSavingId(parameter.parameter_id)
    setError('')
    setMessage('')
    try {
      const result = await updateAssignedCameraParameter(
        selectedCamera.camera_id, parameter.parameter_id, parameter.value
      )
      changeValue(parameter.parameter_id, result.new_value)
      setMessage(`${parameter.name} saved successfully.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setSavingId(null)
    }
  }

  function renderInput(parameter) {
    const dataType = parameter.data_type || parameter.configuration_schema?.data_type
    if (dataType === 'boolean') {
      return <label className="cc-toggle"><input type="checkbox" checked={Boolean(parameter.value)} onChange={(event) => changeValue(parameter.parameter_id, event.target.checked)} /><span>{parameter.value ? 'Enabled' : 'Disabled'}</span></label>
    }
    if (dataType === 'integer' || dataType === 'number') {
      const rules = parameter.validation_rules || {}
      const schema = parameter.configuration_schema || {}
      const minimum = rules.min ?? rules.minimum ?? schema.minimum
      const maximum = rules.max ?? rules.maximum ?? schema.maximum
      return <input className="cc-input" type="number" min={minimum} max={maximum} step={dataType === 'integer' ? '1' : 'any'} value={parameter.value ?? ''} onChange={(event) => changeValue(parameter.parameter_id, event.target.value === '' ? '' : Number(event.target.value))} />
    }
    if (parameter.options?.length) {
      return <select className="cc-input" value={parameter.value ?? ''} onChange={(event) => changeValue(parameter.parameter_id, event.target.value)}>{parameter.options.map((option) => <option key={String(option)} value={option}>{String(option)}</option>)}</select>
    }
    return <input className="cc-input" type="text" value={parameter.value ?? ''} onChange={(event) => changeValue(parameter.parameter_id, event.target.value)} />
  }

  return (
    <div className="admin-layout cc-layout">
      <aside className="admin-sidebar">
        <div className="admin-brand"><div className="brand-icon">C</div><div><h2>Camera Control</h2><span>User Portal</span></div></div>
        <div className="sidebar-label">MAIN MENU</div>
        <nav className="admin-navigation">
          <button className={section === 'overview' ? 'nav-item active' : 'nav-item'} onClick={() => setSection('overview')}>Overview</button>
          <button className={section === 'cameras' ? 'nav-item active' : 'nav-item'} onClick={() => setSection('cameras')}>My Cameras</button>
          <button className={section === 'configuration' ? 'nav-item active' : 'nav-item'} onClick={() => setSection('configuration')}>Camera Configuration</button>
        </nav>
        <div className="sidebar-bottom"><div className="admin-profile"><div className="profile-avatar">{(session.username || 'U')[0].toUpperCase()}</div><div><strong>{session.username}</strong><span>Standard User</span></div></div><button className="sidebar-logout" onClick={onLogout}>Logout</button></div>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar"><div><span className="breadcrumb">My Account /</span><h1>{section === 'overview' ? 'Dashboard Overview' : section === 'cameras' ? 'My Cameras' : 'Camera Configuration'}</h1></div><div className="topbar-user"><div className="topbar-avatar">{(session.username || 'U')[0].toUpperCase()}</div><span>{session.username}</span></div></header>
        <section className="admin-content">
          {error && <div className="admin-alert error">{error}<button onClick={() => setError('')}>×</button></div>}
          {message && <div className="admin-alert success">{message}<button onClick={() => setMessage('')}>×</button></div>}
          {loading ? <div className="admin-loading">Loading your dashboard...</div> : <>
            {section === 'overview' && <>
              <div className="welcome-section"><div><h2>Welcome back, {session.username}!</h2><p>View your assigned cameras and configure the parameters you are allowed to edit.</p></div><button className="refresh-button" onClick={loadCameras}>Refresh</button></div>
              <div className="overview-grid"><article className="overview-card"><span>Total assigned cameras</span><strong>{cameras.length}</strong></article><article className="overview-card"><span>Available cameras</span><strong>{availableCameras.length}</strong></article><article className="overview-card"><span>Account status</span><strong className="status-value">Active</strong></article></div>
              <div className="cc-card"><h2>My available cameras</h2><p>Choose a camera to view its assigned configuration parameters.</p><div className="cc-grid">{availableCameras.map((camera) => <article className="cc-choice cc-camera-card" key={camera.assignment_id || camera.camera_id}><strong>{camera.camera_name}</strong><small>Camera ID: {camera.camera_id}</small><button className="primary-action" onClick={() => openCamera(camera)}>Open configuration</button></article>)}</div></div>
            </>}

            {section === 'cameras' && <div className="cc-card"><div className="cc-card-heading"><div><h2>My Cameras</h2><p>Blocked assignments cannot be configured.</p></div><button className="refresh-button" onClick={loadCameras}>Refresh</button></div><div className="cc-grid">{cameras.map((camera) => <article className="cc-choice cc-camera-card" key={camera.assignment_id || camera.camera_id}><strong>{camera.camera_name}</strong><small>Camera ID: {camera.camera_id}</small><span className={camera.status === 'allocated' ? 'cc-status-active' : 'cc-status-inactive'}>{camera.status}</span>{camera.status === 'allocated' && <button className="primary-action" onClick={() => openCamera(camera)}>Configure</button>}</article>)}</div>{cameras.length === 0 && <p className="empty-message">No cameras have been assigned to your account.</p>}</div>}

            {section === 'configuration' && <div className="cc-card"><div className="cc-card-heading"><div><h2>{selectedCamera?.camera_name || 'Camera Configuration'}</h2><p>Only parameters allocated to this camera and permitted for your account appear here.</p></div><button className="refresh-button" onClick={() => setSection('cameras')}>Back to cameras</button></div>{!selectedCamera ? <p className="empty-message">Select a camera from My Cameras.</p> : parameterLoading ? <div className="admin-loading">Loading assigned parameters...</div> : parameters.length === 0 ? <p className="empty-message">No parameters are assigned to this camera, or you do not have permission to view them.</p> : <div className="cc-configuration-list">{parameters.map((parameter) => <article className="cc-config-row" key={parameter.parameter_id}><div className="cc-config-title"><strong>{parameter.name}</strong><small>{parameter.description || parameter.key}</small></div><div className="cc-config-control">{renderInput(parameter)}</div><button className="primary-action" disabled={savingId === parameter.parameter_id} onClick={() => saveValue(parameter)}>{savingId === parameter.parameter_id ? 'Saving...' : 'Save'}</button></article>)}</div>}</div>}
          </>}
        </section>
      </main>
    </div>
  )
}

export default UserDashboard
