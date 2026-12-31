import { StatusIndicator } from '../../components/ui'
import { SettingsSection } from '../sections/SettingsSection'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../config/passwordPolicy'

export function InspectorProfileView({
  session,
  fleetOverview,
  wsStatus,
  pwForm,
  setPwForm,
  pwBusy,
  pwNotice,
  onChangePassword,
}) {
  const routesCount = fleetOverview?.metrics?.assigned_routes ?? (fleetOverview?.assigned_routes?.length || 0)
  const busesCount = fleetOverview?.metrics?.assigned_buses ?? (fleetOverview?.assigned_buses?.length || 0)
  const camerasCount = fleetOverview?.metrics?.assigned_cameras ?? (fleetOverview?.assigned_cameras?.length || 0)

  return (
    <div className="ui-section-stack">
      <SettingsSection session={session} roleLabel="Inspector" />

      <div className="cc-card">
        <h2>Assigned Scope &amp; Session</h2>
        <div className="ui-detail-grid" style={{ marginTop: 10 }}>
          <div className="ui-detail-item">
            <span>Display Name</span>
            <strong>{fleetOverview?.account?.full_name || session?.username || '-'}</strong>
          </div>
          <div className="ui-detail-item">
            <span>Role</span>
            <strong>Inspector (<code>user</code>)</strong>
          </div>
          <div className="ui-detail-item">
            <span>Assigned Scope</span>
            <strong>{routesCount} route(s) · {busesCount} bus(es) · {camerasCount} camera(s)</strong>
          </div>
          <div className="ui-detail-item">
            <span>Live Session Sync</span>
            <StatusIndicator
              tone={wsStatus === 'connected' ? 'success' : (wsStatus === 'reconnecting' || wsStatus === 'connecting' ? 'warning' : 'neutral')}
              label={wsStatus === 'connected' ? 'Connected' : (wsStatus === 'reconnecting' || wsStatus === 'connecting' ? 'Reconnecting' : 'REST Sync Active')}
            />
          </div>
        </div>
      </div>

      <div className="cc-card">
        <h2>Account Details &amp; Security</h2>
        <p>Update your account password using the platform security policy.</p>
        <form className="cc-form" onSubmit={onChangePassword}>
          <div className="cc-inline-fields">
            <label className="cc-label">
              Current Password
              <input
                className="cc-input"
                type="password"
                required
                autoComplete="current-password"
                value={pwForm.currentPassword}
                onChange={(e) => setPwForm((p) => ({ ...p, currentPassword: e.target.value }))}
              />
            </label>
            <label className="cc-label">
              New Password (min {PASSWORD_MIN_LENGTH})
              <input
                className="cc-input"
                type="password"
                required
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                value={pwForm.newPassword}
                onChange={(e) => setPwForm((p) => ({ ...p, newPassword: e.target.value }))}
              />
            </label>
            <label className="cc-label">
              Confirm New Password
              <input
                className="cc-input"
                type="password"
                required
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                value={pwForm.confirmPassword}
                onChange={(e) => setPwForm((p) => ({ ...p, confirmPassword: e.target.value }))}
              />
            </label>
          </div>
          {pwNotice.text && (
            <div className={`admin-alert ${pwNotice.type === 'success' ? 'success' : 'error'}`} role="status">
              {pwNotice.text}
            </div>
          )}
          <div className="cc-form-actions">
            <button type="submit" className="primary-action" disabled={pwBusy}>
              {pwBusy ? 'Updating Password...' : 'Change Password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
