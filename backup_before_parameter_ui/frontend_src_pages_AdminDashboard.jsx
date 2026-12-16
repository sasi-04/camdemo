
import { useEffect, useState } from 'react'

const API_BASE_URL = '/api/v1'

async function adminRequest(endpoint, options = {}) {
  const token = sessionStorage.getItem('access_token')

  if (!token) {
    throw new Error('Session expired. Please log in again.')
  }

  let response

  try {
    response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
        Authorization: `Bearer ${token}`,
      },
    })
  } catch {
    throw new Error('Unable to connect to the backend server.')
  }

  let data = {}

  try {
    data = await response.json()
  } catch {
    // Handle an empty response.
  }

  if (!response.ok) {
    throw new Error(
      typeof data.detail === 'string'
        ? data.detail
        : 'Something went wrong.'
    )
  }

  return data
}

function AdminDashboard({ session, onLogout }) {
  const [activeSection, setActiveSection] = useState('overview')
  const [users, setUsers] = useState([])
  const [cameras, setCameras] = useState([])
  const [selectedUser, setSelectedUser] = useState('')
  const [selectedCameraIds, setSelectedCameraIds] = useState([])
  const [assignments, setAssignments] = useState([])

  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState('success')

  async function loadDashboard() {
    setLoading(true)

    try {
      const [usersResult, camerasResult] = await Promise.all([
        adminRequest('/admin/users'),
        adminRequest('/admin/cameras'),
      ])

      setUsers(
        Array.isArray(usersResult)
          ? usersResult
          : usersResult.users || []
      )

      setCameras(
        Array.isArray(camerasResult)
          ? camerasResult
          : camerasResult.cameras || []
      )
    } catch (error) {
      setMessage(error.message)
      setMessageType('error')
    } finally {
      setLoading(false)
    }
  }

  async function loadAssignments(userId) {
    if (!userId) {
      setAssignments([])
      return
    }

    try {
      const result = await adminRequest(
        `/admin/users/${userId}/cameras`
      )

      setAssignments(
        result.assignments || result.cameras || []
      )
    } catch (error) {
      setAssignments([])
      setMessage(error.message)
      setMessageType('error')
    }
  }

  useEffect(() => {
    loadDashboard()
  }, [])

  async function handleUserChange(event) {
    const userId = event.target.value

    setSelectedUser(userId)
    setSelectedCameraIds([])
    setAssignments([])
    setMessage('')

    await loadAssignments(userId)
  }

  function toggleCamera(cameraId) {
    setSelectedCameraIds((previous) =>
      previous.includes(cameraId)
        ? previous.filter((id) => id !== cameraId)
        : [...previous, cameraId]
    )
  }

  async function handleAllocate() {
    if (!selectedUser) {
      setMessage('Please select a user.')
      setMessageType('error')
      return
    }

    if (selectedCameraIds.length === 0) {
      setMessage('Please select at least one camera.')
      setMessageType('error')
      return
    }

    setActionLoading(true)
    setMessage('')

    try {
      const result = await adminRequest(
        `/admin/users/${selectedUser}/cameras`,
        {
          method: 'POST',
          body: JSON.stringify({
            camera_ids: selectedCameraIds,
          }),
        }
      )

      setMessage(result.message || 'Cameras allocated successfully.')
      setMessageType('success')
      setSelectedCameraIds([])

      await loadAssignments(selectedUser)
    } catch (error) {
      setMessage(error.message)
      setMessageType('error')
    } finally {
      setActionLoading(false)
    }
  }

  async function changeAssignmentStatus(cameraId, action) {
    setActionLoading(true)
    setMessage('')

    try {
      const result = await adminRequest(
        `/admin/users/${selectedUser}/cameras/${cameraId}/${action}`,
        { method: 'PATCH' }
      )

      setMessage(result.message || `Camera ${action} successful.`)
      setMessageType('success')

      await loadAssignments(selectedUser)
    } catch (error) {
      setMessage(error.message)
      setMessageType('error')
    } finally {
      setActionLoading(false)
    }
  }

  const normalUsers = users.filter((user) => user.role !== 'admin')
  const activeCameras = cameras.filter((camera) => camera.is_active)

  return (
    <div className="admin-layout">
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <div className="brand-icon">C</div>
          <div>
            <h2>Camera Control</h2>
            <span>Management Portal</span>
          </div>
        </div>

        <div className="sidebar-label">MAIN MENU</div>

        <nav className="admin-navigation">
          <button
            className={activeSection === 'overview' ? 'nav-item active' : 'nav-item'}
            onClick={() => setActiveSection('overview')}
          >
            <span>▦</span> Overview
          </button>

          <button
            className={activeSection === 'users' ? 'nav-item active' : 'nav-item'}
            onClick={() => setActiveSection('users')}
          >
            <span>♙</span> User Management
          </button>

          <button
            className={activeSection === 'cameras' ? 'nav-item active' : 'nav-item'}
            onClick={() => setActiveSection('cameras')}
          >
            <span>▣</span> Camera Management
          </button>
        </nav>

        <div className="sidebar-bottom">
          <div className="admin-profile">
            <div className="profile-avatar">
              {(session.username || 'A').charAt(0).toUpperCase()}
            </div>
            <div>
              <strong>{session.username}</strong>
              <span>Administrator</span>
            </div>
          </div>

          <button className="sidebar-logout" onClick={onLogout}>
            ↪ Logout
          </button>
        </div>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar">
          <div>
            <span className="breadcrumb">Management /</span>
            <h1>
              {activeSection === 'overview'
                ? 'Dashboard Overview'
                : activeSection === 'users'
                  ? 'User Management'
                  : 'Camera Management'}
            </h1>
          </div>

          <div className="topbar-user">
            <div className="topbar-avatar">
              {(session.username || 'A').charAt(0).toUpperCase()}
            </div>
            <span>{session.username}</span>
          </div>
        </header>

        <section className="admin-content">
          {message && (
            <div className={`admin-alert ${messageType}`}>
              {message}
              <button onClick={() => setMessage('')}>×</button>
            </div>
          )}

          {loading ? (
            <div className="admin-loading">Loading dashboard...</div>
          ) : (
            <>
              {activeSection === 'overview' && (
                <>
                  <div className="welcome-section">
                    <div>
                      <h2>Welcome back, {session.username}!</h2>
                      <p>Here is an overview of your camera management system.</p>
                    </div>
                    <button
                      className="refresh-button"
                      onClick={loadDashboard}
                    >
                      ↻ Refresh
                    </button>
                  </div>

                  <div className="overview-grid">
                    <article className="overview-card">
                      <div className="overview-icon users-icon">♙</div>
                      <span>Registered Users</span>
                      <strong>{normalUsers.length}</strong>
                      <small>Normal user accounts</small>
                    </article>

                    <article className="overview-card">
                      <div className="overview-icon cameras-icon">▣</div>
                      <span>Total Cameras</span>
                      <strong>{cameras.length}</strong>
                      <small>Registered cameras</small>
                    </article>

                    <article className="overview-card">
                      <div className="overview-icon active-icon">✓</div>
                      <span>Active Cameras</span>
                      <strong>{activeCameras.length}</strong>
                      <small>Currently available</small>
                    </article>
                  </div>

                  <div className="admin-panel">
                    <div className="panel-heading">
                      <div>
                        <h3>Quick Actions</h3>
                        <p>Manage your users and cameras.</p>
                      </div>
                    </div>

                    <div className="quick-actions">
                      <button onClick={() => setActiveSection('users')}>
                        <span>♙</span>
                        <div>
                          <strong>Manage Users</strong>
                          <small>Select a user and manage their access.</small>
                        </div>
                        <span className="action-arrow">→</span>
                      </button>

                      <button onClick={() => setActiveSection('cameras')}>
                        <span>▣</span>
                        <div>
                          <strong>Manage Cameras</strong>
                          <small>Allocate, block and unblock cameras.</small>
                        </div>
                        <span className="action-arrow">→</span>
                      </button>
                    </div>
                  </div>
                </>
              )}

              {activeSection === 'users' && (
                <div className="admin-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Select User</h2>
                      <p>Choose an account to manage its camera access.</p>
                    </div>
                  </div>

                  <label className="field-label" htmlFor="managed-user">
                    Registered User
                  </label>

                  <select
                    id="managed-user"
                    className="admin-select"
                    value={selectedUser}
                    onChange={handleUserChange}
                  >
                    <option value="">Select a user</option>

                    {normalUsers.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.full_name} ({user.username})
                      </option>
                    ))}
                  </select>

                  {normalUsers.length === 0 && (
                    <p className="empty-message">
                      No normal user accounts are registered yet.
                    </p>
                  )}

                  {selectedUser && (
                    <div className="selected-user-info">
                      <span className="selected-user-avatar">♙</span>
                      <div>
                        <strong>
                          {normalUsers.find(
                            (user) => String(user.id) === String(selectedUser)
                          )?.full_name}
                        </strong>
                        <small>Selected account</small>
                      </div>
                    </div>
                  )}

                  <button
                    className="primary-action"
                    onClick={() => setActiveSection('cameras')}
                    disabled={!selectedUser}
                  >
                    Manage Camera Access →
                  </button>
                </div>
              )}

              {activeSection === 'cameras' && (
                <>
                  <div className="admin-panel">
                    <div className="panel-heading">
                      <div>
                        <h2>Camera Allocation</h2>
                        <p>Select a user and allocate the required cameras.</p>
                      </div>
                    </div>

                    <label className="field-label" htmlFor="camera-user">
                      Select User
                    </label>

                    <select
                      id="camera-user"
                      className="admin-select"
                      value={selectedUser}
                      onChange={handleUserChange}
                    >
                      <option value="">Choose a user</option>

                      {normalUsers.map((user) => (
                        <option key={user.id} value={user.id}>
                          {user.full_name} ({user.username})
                        </option>
                      ))}
                    </select>

                    {selectedUser && (
                      <>
                        <div className="camera-selection-heading">
                          <h3>Available Cameras</h3>
                          <span>{selectedCameraIds.length} selected</span>
                        </div>

                        <div className="camera-selection-grid">
                          {cameras.map((camera) => (
                            <label
                              key={camera.id}
                              className={`camera-choice ${selectedCameraIds.includes(camera.id) ? 'selected' : ''}`}
                            >
                              <input
                                type="checkbox"
                                checked={selectedCameraIds.includes(camera.id)}
                                disabled={!camera.is_active}
                                onChange={() => toggleCamera(camera.id)}
                              />

                              <span className="camera-choice-icon">▣</span>
                              <strong>{camera.camera_name}</strong>
                              <small>
                                {camera.is_active ? 'Available' : 'Inactive'}
                              </small>
                            </label>
                          ))}
                        </div>

                        <button
                          className="primary-action"
                          onClick={handleAllocate}
                          disabled={actionLoading || selectedCameraIds.length === 0}
                        >
                          {actionLoading ? 'Please wait...' : 'Allocate Selected Cameras'}
                        </button>
                      </>
                    )}
                  </div>

                  <div className="admin-panel assignments-panel">
                    <div className="panel-heading">
                      <div>
                        <h2>Current Assignments</h2>
                        <p>View and control the selected user's camera access.</p>
                      </div>
                    </div>

                    {!selectedUser ? (
                      <p className="empty-message">
                        Select a user above to view their camera assignments.
                      </p>
                    ) : assignments.length === 0 ? (
                      <p className="empty-message">
                        No camera assignments found for this user.
                      </p>
                    ) : (
                      <div className="assignment-list">
                        {assignments.map((assignment) => {
                          const cameraId =
                            assignment.camera_id || assignment.id

                          const allocated = assignment.status === 'allocated'

                          return (
                            <div
                              className="assignment-row"
                              key={assignment.assignment_id || assignment.id}
                            >
                              <div className="assignment-camera-icon">▣</div>

                              <div className="assignment-details">
                                <strong>
                                  {assignment.camera_name || `Camera ${cameraId}`}
                                </strong>
                                <span>{assignment.status}</span>
                              </div>

                              <button
                                className={allocated ? 'block-button' : 'unblock-button'}
                                disabled={actionLoading}
                                onClick={() =>
                                  changeAssignmentStatus(
                                    cameraId,
                                    allocated ? 'block' : 'unblock'
                                  )
                                }
                              >
                                {allocated ? 'Block' : 'Unblock'}
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  )
}

export default AdminDashboard
