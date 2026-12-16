import ManagementDashboard from './ManagementDashboard'

function AdminDashboard({ session, onLogout }) {
  return <ManagementDashboard session={session} onLogout={onLogout} superAdmin={false} />
}

export default AdminDashboard
