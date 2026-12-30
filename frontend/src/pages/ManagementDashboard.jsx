import AdminDashboard from './AdminDashboard'
import SuperAdminDashboard from './SuperAdminDashboard'

/**
 * Backward-compatible facade preserving imports of ManagementDashboard
 * while routing to the dedicated SuperAdminDashboard or AdminDashboard.
 */
function ManagementDashboard({ session, onLogout, superAdmin = false }) {
  const effectiveSuperAdmin = Boolean(superAdmin || session?.role === 'super_admin')
  if (effectiveSuperAdmin) {
    return <SuperAdminDashboard session={session} onLogout={onLogout} />
  }
  return <AdminDashboard session={session} onLogout={onLogout} />
}

export default ManagementDashboard
