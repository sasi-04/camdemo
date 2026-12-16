
import { useEffect, useState } from 'react'

import {
  getMyCameras,
  getCameraParameters,
  updateCameraParameter,
} from '../services/apiService'

function UserDashboard({ session, onLogout }) {
  const [activeSection, setActiveSection] = useState('overview')

  const [cameras, setCameras] = useState([])
  const [selectedCamera, setSelectedCamera] = useState(null)
  const [parameters, setParameters] = useState([])

  const [loading, setLoading] = useState(true)
  const [parameterLoading, setParameterLoading] = useState(false)
  const [savingId, setSavingId] = useState(null)

  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  // Load assigned cameras
  async function loadCameras() {
    setLoading(true)
    setError('')

    try {
      const result = await getMyCameras()

      setCameras(result.cameras || result.assignments || [])
    } catch (err) {
      setError(err.message || 'Unable to load cameras.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadCameras()
  }, [])

  const activeCameras = cameras.filter(
    (camera) => camera.status === 'allocated'
  )

  // Load selected camera configuration
  async function openConfiguration(camera) {
    setSelectedCamera(camera)
    setActiveSection('configuration')

    setParameters([])
    setError('')
    setMessage('')
    setParameterLoading(true)

    try {
      const result = await getCameraParameters(camera.camera_id)

      setParameters(result.parameters || [])
    } catch (err) {
      setError(err.message || 'Unable to load camera parameters.')
    } finally {
      setParameterLoading(false)
    }
  }

  // Update local input value
  function changeParameter(parameterId, value) {
    setParameters((previous) =>
      previous.map((parameter) =>
        parameter.parameter_id === parameterId
          ? { ...parameter, value }
          : parameter
      )
    )
  }

  // Save a parameter to backend
  async function saveParameter(parameter) {
    if (parameter.value === '') {
      setError('Please enter a valid value.')
      return
    }

    setSavingId(parameter.parameter_id)
    setError('')
    setMessage('')

    try {
      const result = await updateCameraParameter(
        selectedCamera.camera_id,
        parameter.parameter_id,
        parameter.value
      )

      if (Object.prototype.hasOwnProperty.call(result, 'new_value')) {
        changeParameter(parameter.parameter_id, result.new_value)
      }

      setMessage(`${parameter.name} updated successfully.`)
    } catch (err) {
      setError(err.message || 'Unable to save parameter.')
    } finally {
      setSavingId(null)
    }
  }

  // Render input based on the current JSON value type
  function renderParameterInput(parameter) {
    if (typeof parameter.value === 'boolean') {
      return (
        <label className="parameter-toggle">
          <input
            type="checkbox"
            checked={parameter.value}
            onChange={(event) =>
              changeParameter(
                parameter.parameter_id,
                event.target.checked
              )
            }
          />

          <span>
            {parameter.value ? 'Enabled' : 'Disabled'}
          </span>
        </label>
      )
    }

    if (typeof parameter.value === 'number') {
      return (
        <input
          className="admin-select"
          type="number"
          value={parameter.value}
          onChange={(event) =>
            changeParameter(
              parameter.parameter_id,
              event.target.value === ''
                ? ''
                : Number(event.target.value)
            )
          }
        />
      )
    }

    if (typeof parameter.value === 'string') {
      return (
        <input
          className="admin-select"
          type="text"
          value={parameter.value}
          onChange={(event) =>
            changeParameter(
              parameter.parameter_id,
              event.target.value
            )
          }
        />
      )
    }

    return (
      <pre>
        {JSON.stringify(parameter.value, null, 2)}
      </pre>
    )
  }

  return (
    <div className="admin-layout">

      {/* Sidebar */}
      <aside className="admin-sidebar">

        <div className="admin-brand">
          <div className="brand-icon">C</div>

          <div>
            <h2>Camera Control</h2>
            <span>User Portal</span>
          </div>
        </div>

        <div className="sidebar-label">MAIN MENU</div>

        <nav className="admin-navigation">

          <button
            className={
              activeSection === 'overview'
                ? 'nav-item active'
                : 'nav-item'
            }
            onClick={() => setActiveSection('overview')}
          >
            Overview
          </button>

          <button
            className={
              activeSection === 'cameras'
                ? 'nav-item active'
                : 'nav-item'
            }
            onClick={() => setActiveSection('cameras')}
          >
            My Cameras
          </button>

          <button
            className={
              activeSection === 'configuration'
                ? 'nav-item active'
                : 'nav-item'
            }
            onClick={() => setActiveSection('configuration')}
          >
            Camera Configuration
          </button>

        </nav>

        <div className="sidebar-bottom">

          <div className="admin-profile">
            <div className="profile-avatar">
              {(session.username || 'U').charAt(0).toUpperCase()}
            </div>

            <div>
              <strong>{session.username}</strong>
              <span>Standard User</span>
            </div>
          </div>

          <button
            className="sidebar-logout"
            onClick={onLogout}
          >
            Logout
          </button>

        </div>
      </aside>

      {/* Main content */}
      <main className="admin-main">

        <header className="admin-topbar">

          <div>
            <span className="breadcrumb">My Account /</span>

            <h1>
              {activeSection === 'overview'
                ? 'Dashboard Overview'
                : activeSection === 'cameras'
                  ? 'My Cameras'
                  : 'Camera Configuration'}
            </h1>
          </div>

          <div className="topbar-user">

            <div className="topbar-avatar">
              {(session.username || 'U').charAt(0).toUpperCase()}
            </div>

            <span>{session.username}</span>

          </div>

        </header>

        <section className="admin-content">

          {/* Error message */}
          {error && (
            <div className="admin-alert error">
              {error}

              <button onClick={() => setError('')}>
                ×
              </button>
            </div>
          )}

          {/* Success message */}
          {message && (
            <div className="admin-alert success">
              {message}

              <button onClick={() => setMessage('')}>
                ×
              </button>
            </div>
          )}

          {loading ? (
            <div className="admin-loading">
              Loading your dashboard...
            </div>
          ) : (
            <>

              {/* Dashboard overview */}
              {activeSection === 'overview' && (
                <>

                  <div className="welcome-section">

                    <div>
                      <h2>
                        Welcome back, {session.username}!
                      </h2>

                      <p>
                        Manage your assigned cameras and configurations.
                      </p>
                    </div>

                    <button
                      className="refresh-button"
                      onClick={loadCameras}
                    >
                      Refresh
                    </button>

                  </div>

                  <div className="overview-grid">

                    <article className="overview-card">
                      <span>Total Assigned Cameras</span>
                      <strong>{cameras.length}</strong>
                    </article>

                    <article className="overview-card">
                      <span>Active Assignments</span>
                      <strong>{activeCameras.length}</strong>
                    </article>

                    <article className="overview-card">
                      <span>Account Status</span>
                      <strong className="status-value">
                        Active
                      </strong>
                    </article>

                  </div>

                  <div className="admin-panel">

                    <div className="panel-heading">
                      <div>
                        <h3>My Cameras</h3>
                        <p>Select a camera to configure its parameters.</p>
                      </div>
                    </div>

                    {activeCameras.length === 0 ? (
                      <p className="empty-message">
                        No active cameras are currently assigned.
                      </p>
                    ) : (
                      <div className="camera-selection-grid">

                        {activeCameras.map((camera) => (
                          <article
                            className="camera-choice"
                            key={camera.assignment_id || camera.camera_id}
                          >
                            <strong>{camera.camera_name}</strong>

                            <small>Available</small>

                            <button
                              className="primary-action"
                              onClick={() =>
                                openConfiguration(camera)
                              }
                            >
                              Configure
                            </button>
                          </article>
                        ))}

                      </div>
                    )}

                  </div>

                </>
              )}

              {/* Camera list */}
              {activeSection === 'cameras' && (
                <div className="admin-panel">

                  <div className="panel-heading">

                    <div>
                      <h2>My Cameras</h2>
                      <p>Choose an available camera to configure.</p>
                    </div>

                    <button
                      className="refresh-button"
                      onClick={loadCameras}
                    >
                      Refresh
                    </button>

                  </div>

                  {cameras.length === 0 ? (
                    <p className="empty-message">
                      No cameras assigned.
                    </p>
                  ) : (
                    <div className="camera-selection-grid">

                      {cameras.map((camera) => (
                        <article
                          className="camera-choice user-camera-card"
                          key={camera.assignment_id || camera.camera_id}
                        >

                          <strong>{camera.camera_name}</strong>

                          <small>
                            Camera ID: {camera.camera_id}
                          </small>

                          <span className="camera-status-label">
                            {camera.status}
                          </span>

                          {camera.status === 'allocated' ? (
                            <button
                              className="primary-action"
                              onClick={() =>
                                openConfiguration(camera)
                              }
                            >
                              Configure Camera
                            </button>
                          ) : (
                            <p>
                              Camera access is currently blocked.
                            </p>
                          )}

                        </article>
                      ))}

                    </div>
                  )}

                </div>
              )}

              {/* Camera configuration */}
              {activeSection === 'configuration' && (
                <div className="admin-panel">

                  <div className="panel-heading">

                    <div>
                      <h2>
                        {selectedCamera
                          ? selectedCamera.camera_name
                          : 'Select a Camera'}
                      </h2>

                      <p>
                        View and update authorized camera parameters.
                      </p>
                    </div>

                    <button
                      className="refresh-button"
                      onClick={() => setActiveSection('cameras')}
                    >
                      Back to Cameras
                    </button>

                  </div>

                  {!selectedCamera ? (
                    <p className="empty-message">
                      Select a camera from My Cameras first.
                    </p>
                  ) : parameterLoading ? (
                    <div className="admin-loading">
                      Loading camera parameters...
                    </div>
                  ) : parameters.length === 0 ? (
                    <p className="empty-message">
                      No parameters are available for this camera,
                      or your account does not have permission to view them.
                    </p>
                  ) : (
                    <div className="parameter-list">

                      {parameters.map((parameter) => (
                        <article
                          key={parameter.parameter_id}
                          className="admin-panel"
                        >

                          <div className="panel-heading">

                            <div>
                              <h3>{parameter.name}</h3>

                              <small>{parameter.key}</small>
                            </div>

                          </div>

                          <div className="parameter-input">
                            {renderParameterInput(parameter)}
                          </div>

                          <button
                            className="primary-action"
                            disabled={
                              savingId === parameter.parameter_id
                            }
                            onClick={() => saveParameter(parameter)}
                          >
                            {savingId === parameter.parameter_id
                              ? 'Saving...'
                              : 'Save Configuration'}
                          </button>

                          {parameter.updated_at && (
                            <small>
                              Last updated: {parameter.updated_at}
                            </small>
                          )}

                        </article>
                      ))}

                    </div>
                  )}

                  <p className="permission-note">
                    Your server-side permissions determine whether
                    each parameter can be updated.
                  </p>

                </div>
              )}

            </>
          )}

        </section>
      </main>

    </div>
  )
}

export default UserDashboard
