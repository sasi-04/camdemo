import { useState } from 'react'
import {
  createAdminInspectorInvitation,
  createManagedUser,
  deleteAdminManagedUser,
  getAdminCameraScope,
  getAdminInspectorInvitations,
  setAdminCameraScope,
  updateManagedUser,
} from '../../services/apiService'
import { Badge, Button, DataTable, Dialog } from '../../components/ui'
import { buildInvitationLink, buildInvitationMessage } from '../../utils/invitationHelpers'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../config/passwordPolicy'
import { usePreferences } from '../../context/PreferencesContext'

/**
 * Super Admin User & Admin Account Management section.
 * - Create Normal User (Bus Inspector) or Admin accounts.
 * - Explicitly toggle `can_create_inspectors` per Admin account (fail-closed default: false).
 * - Preserves legacy Admin Camera Scope panel until table deprecation is approved.
 */
export function SuperAdminUsersSection({
  users = [],
  cameras = [],
  working = false,
  setWorking,
  clearNotice,
  setMessage,
  setError,
  onRefresh,
  onConfirmDeactivate,
  onToggleUserActive,
}) {
  const [newUserForm, setNewUserForm] = useState({
    username: '',
    password: '',
    full_name: '',
    phone_number: '',
    age: '25',
    role: 'user',
    can_create_inspectors: false,
  })
  const [editingUserId, setEditingUserId] = useState(null)
  const [editUserForm, setEditUserForm] = useState({
    full_name: '',
    phone_number: '',
    age: '',
    password: '',
    can_create_inspectors: false,
  })
  const [scopeAdminId, setScopeAdminId] = useState('')
  const [scopeCameraIds, setScopeCameraIds] = useState([])
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState(null)
  const [inviteModal, setInviteModal] = useState(null)
  const [inviteHistoryModal, setInviteHistoryModal] = useState(null)
  const { formatTimestamp } = usePreferences()

  async function handleGenerateInvite(user) {
    setWorking(true)
    clearNotice()
    try {
      const res = await createAdminInspectorInvitation(user.id)
      setInviteModal({
        username: res.username || user.username,
        token: res.invitation_token,
        expiresAt: res.expires_at,
        message: res.message,
      })
      setMessage(`One-time invitation token generated for '${user.username}'.`)
    } catch (err) {
      setError(err?.message || 'Unable to generate invitation token.')
    } finally {
      setWorking(false)
    }
  }

  async function openInviteHistory(user) {
    clearNotice()
    try {
      const res = await getAdminInspectorInvitations(user.id)
      setInviteHistoryModal({ username: res.username || user.username, rows: res.invitations || [] })
    } catch (err) {
      setError(err?.message || 'Unable to load invitation history.')
    }
  }

  async function handleDeleteInspector(user) {
    setWorking(true)
    clearNotice()
    try {
      const res = await deleteAdminManagedUser(user.id)
      setConfirmDeleteUserId(null)
      await onRefresh()
      setMessage(res.message || `User '${user.username}' permanently deleted.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setWorking(false)
    }
  }

  async function handleCreateUser(event) {
    event.preventDefault()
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
        can_create_inspectors:
          newUserForm.role === 'admin' ? Boolean(newUserForm.can_create_inspectors) : false,
      })
      setNewUserForm({
        username: '',
        password: '',
        full_name: '',
        phone_number: '',
        age: '25',
        role: 'user',
        can_create_inspectors: false,
      })
      await onRefresh()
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
      can_create_inspectors: Boolean(user.can_create_inspectors),
    })
    clearNotice()
  }

  async function handleUpdateUser(event, targetUser) {
    event.preventDefault()
    if (!editingUserId) return
    setWorking(true)
    clearNotice()
    try {
      const payload = {
        full_name: editUserForm.full_name.trim(),
        phone_number: editUserForm.phone_number.trim(),
        age: Number(editUserForm.age),
      }
      if (editUserForm.password) payload.password = editUserForm.password
      if (targetUser.role === 'admin') {
        payload.can_create_inspectors = Boolean(editUserForm.can_create_inspectors)
      }
      const result = await updateManagedUser(editingUserId, payload)
      setEditingUserId(null)
      await onRefresh()
      setMessage(result.message || 'User updated successfully.')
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
    if (!scopeAdminId) return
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

  return (
    <>
      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>Create User Account</h2>
            <p>Provision normal user (Bus Inspector) or administrator accounts with explicit roles and capabilities.</p>
          </div>
        </div>
        <form className="cc-form" onSubmit={handleCreateUser}>
          <div className="cc-inline-fields">
            <label className="cc-label">
              Username
              <input className="cc-input" required minLength={3} maxLength={100} value={newUserForm.username} onChange={(e) => setNewUserForm((p) => ({ ...p, username: e.target.value }))} placeholder="e.g. operator01" />
            </label>
            <label className="cc-label">
              Password
              <input className="cc-input" type="password" required minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} value={newUserForm.password} onChange={(e) => setNewUserForm((p) => ({ ...p, password: e.target.value }))} placeholder={`Min ${PASSWORD_MIN_LENGTH} characters`} />
            </label>
            <label className="cc-label">
              Full Name
              <input className="cc-input" required minLength={2} maxLength={150} value={newUserForm.full_name} onChange={(e) => setNewUserForm((p) => ({ ...p, full_name: e.target.value }))} placeholder="Full name" />
            </label>
            <label className="cc-label">
              Phone Number
              <input className="cc-input" required minLength={10} maxLength={15} value={newUserForm.phone_number} onChange={(e) => setNewUserForm((p) => ({ ...p, phone_number: e.target.value }))} placeholder="10-15 digits" />
            </label>
            <label className="cc-label">
              Age
              <input className="cc-input" type="number" required min={18} max={120} value={newUserForm.age} onChange={(e) => setNewUserForm((p) => ({ ...p, age: e.target.value }))} />
            </label>
            <label className="cc-label">
              Role
              <select
                className="cc-input"
                value={newUserForm.role}
                onChange={(e) => setNewUserForm((p) => ({
                  ...p,
                  role: e.target.value,
                  can_create_inspectors: e.target.value === 'admin' ? p.can_create_inspectors : false,
                }))}
              >
                <option value="user">Normal User</option>
                <option value="admin">Admin</option>
              </select>
            </label>
          </div>
          {newUserForm.role === 'admin' && (
            <label className="cc-check">
              <input
                type="checkbox"
                checked={Boolean(newUserForm.can_create_inspectors)}
                onChange={(e) => setNewUserForm((p) => ({ ...p, can_create_inspectors: e.target.checked }))}
              />
              Allow this Admin to create new Inspector accounts
            </label>
          )}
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
                  <small>
                    Role: {u.role} · Phone: {u.phone_number} · Age: {u.age}
                    {u.role === 'admin' ? ` · Create Inspectors: ${u.can_create_inspectors ? 'Allowed' : 'Restricted'}` : ''}
                  </small>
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
                        ? onConfirmDeactivate(u)
                        : onToggleUserActive(u))}
                    >
                      {u.is_active !== false ? 'Deactivate' : 'Activate'}
                    </button>
                  )}
                  {u.role === 'user' && (
                    <>
                      {u.is_active !== false && (
                        <button type="button" className="cc-secondary-button" disabled={working} onClick={() => void handleGenerateInvite(u)}>
                          Invite
                        </button>
                      )}
                      <button type="button" className="cc-secondary-button" disabled={working} onClick={() => void openInviteHistory(u)}>
                        Invites
                      </button>
                      {confirmDeleteUserId === u.id ? (
                        <>
                          <button type="button" className="cc-danger-button" disabled={working} onClick={() => void handleDeleteInspector(u)}>
                            Confirm Delete
                          </button>
                          <button type="button" className="cc-secondary-button" disabled={working} onClick={() => setConfirmDeleteUserId(null)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button type="button" className="cc-danger-button" disabled={working} onClick={() => setConfirmDeleteUserId(u.id)}>
                          Delete
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
              {editingUserId === u.id && (
                <div className="cc-inline-editor">
                  <form className="cc-form" onSubmit={(e) => handleUpdateUser(e, u)}>
                    <label className="cc-label">Full Name<input className="cc-input" required minLength={2} maxLength={150} value={editUserForm.full_name} onChange={(e) => setEditUserForm((p) => ({ ...p, full_name: e.target.value }))} /></label>
                    <label className="cc-label">Phone<input className="cc-input" required minLength={10} maxLength={15} value={editUserForm.phone_number} onChange={(e) => setEditUserForm((p) => ({ ...p, phone_number: e.target.value }))} /></label>
                    <label className="cc-label">Age<input className="cc-input" type="number" required min={18} max={120} value={editUserForm.age} onChange={(e) => setEditUserForm((p) => ({ ...p, age: e.target.value }))} /></label>
                    <label className="cc-label">New Password (optional)<input className="cc-input" type="password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} value={editUserForm.password} onChange={(e) => setEditUserForm((p) => ({ ...p, password: e.target.value }))} placeholder={`Leave blank to keep (min ${PASSWORD_MIN_LENGTH})`} /></label>
                    {u.role === 'admin' && (
                      <label className="cc-check">
                        <input
                          type="checkbox"
                          checked={Boolean(editUserForm.can_create_inspectors)}
                          onChange={(e) => setEditUserForm((p) => ({ ...p, can_create_inspectors: e.target.checked }))}
                        />
                        Allow this Admin to create new Inspector accounts
                      </label>
                    )}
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
            <p>Legacy configuration (Admins currently retain operational access to all cameras).</p>
          </div>
        </div>
        <label className="cc-label">
          Select Admin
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

      <Dialog
        open={Boolean(inviteModal)}
        title={inviteModal ? `One-Time Invitation — ${inviteModal.username}` : 'Invitation Token'}
        onClose={() => setInviteModal(null)}
        cancelLabel="Close"
      >
        {inviteModal && (
          <div className="cc-form">
            <div className="admin-alert" role="status">
              <strong>No email provider configured.</strong> Share the assigned username and this one-time link securely with the Inspector before expiry ({formatTimestamp(inviteModal.expiresAt)}).
            </div>
            <label className="cc-label">
              Assigned Username
              <input
                className="cc-input mono"
                readOnly
                value={inviteModal.username || ''}
              />
            </label>
            <label className="cc-label">
              Invitation Activation Link
              <input
                className="cc-input mono"
                readOnly
                value={buildInvitationLink(inviteModal.token)}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <div className="cc-form-actions">
              <Button
                variant="primary"
                size="sm"
                type="button"
                onClick={async () => {
                  const url = buildInvitationLink(inviteModal.token)
                  try {
                    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
                    await navigator.clipboard.writeText(url)
                    setMessage('Invitation link copied to clipboard.')
                  } catch {
                    setError('Unable to copy link automatically. Please select and copy it manually.')
                  }
                }}
              >
                Copy Link
              </Button>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                onClick={async () => {
                  const body = buildInvitationMessage({
                    username: inviteModal.username,
                    token: inviteModal.token,
                    expiresAtLabel: formatTimestamp(inviteModal.expiresAt),
                  })
                  try {
                    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
                    await navigator.clipboard.writeText(body)
                    setMessage('Invitation message with username copied to clipboard.')
                  } catch {
                    setError('Unable to copy message automatically. Please copy the details manually.')
                  }
                }}
              >
                Copy Invitation Message
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(inviteHistoryModal)}
        title={inviteHistoryModal ? `Invitation History — ${inviteHistoryModal.username}` : 'Invitation History'}
        onClose={() => setInviteHistoryModal(null)}
        cancelLabel="Close"
      >
        {inviteHistoryModal && (
          <DataTable
            columns={[
              { key: 'id', header: 'ID', numeric: true },
              {
                key: 'status',
                header: 'Status',
                render: (r) => (
                  <Badge tone={r.status === 'accepted' ? 'success' : r.status === 'pending' ? 'warning' : 'error'}>
                    {r.status}
                  </Badge>
                ),
              },
              { key: 'expires_at', header: 'Expires', render: (r) => formatTimestamp(r.expires_at) },
              { key: 'used_at', header: 'Used', render: (r) => (r.used_at ? formatTimestamp(r.used_at) : '-') },
            ]}
            rows={inviteHistoryModal.rows}
            emptyTitle="No invitations generated yet"
          />
        )}
      </Dialog>
    </>
  )
}
