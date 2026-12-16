import ManagementDashboard from './ManagementDashboard'

function SuperAdminDashboard({ session, onLogout }) {
  return <ManagementDashboard session={session} onLogout={onLogout} superAdmin />
}

export default SuperAdminDashboard
