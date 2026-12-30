import { useEffect, useMemo, useState } from 'react'
import { DashboardLayout } from '../components/layout/DashboardLayout'
import { AccessDeniedView, Dialog, DisconnectedBanner, StatusIndicator } from '../components/ui'
import {
  ADMIN_NAV_GROUPS,
  SUPER_ADMIN_ONLY_SECTIONS,
  findNavMeta,
  resolveSectionFromPath,
} from '../config/navigationConfig'
import { useManagementConsoleData } from '../hooks/useManagementConsoleData'
import {
  acknowledgeMonitoringAlert,
  getAdminCameraCompatibility,
  getSystemMonitoring,
  reprocessDlqEntry,
} from '../services/apiService'
import {
  AdminOverviewSection,
  AdminUserManagementSection,
} from './sections/AdminPanelSections'
import { BusManagementSection } from './sections/BusManagementSection'
import { RouteMasterSection } from './sections/RouteMasterSection'
import { ValidatorManagementSection } from './sections/ValidatorManagementSection'
import { JetsonManagementSection } from './sections/JetsonManagementSection'
import { FedsCameraSelectionSection } from './sections/FedsCameraSelectionSection'
import { AdminInspectorAssignmentsSection } from './sections/AdminInspectorAssignmentsSection'
import { AdminParameterUpdatesSection } from './sections/AdminParameterUpdatesSection'
import { AdminOperationalAuditLogsSection } from './sections/AdminOperationalAuditLogsSection'
import { CameraManagementSection } from './sections/CameraManagementSection'
import { ParameterLibrarySection } from './sections/ParameterLibrarySection'
import { ParameterAllocationSection } from './sections/ParameterAllocationSection'
import { CameraConfigurationSection } from './sections/CameraConfigurationSection'
import { UserCameraAllocationSection } from './sections/UserCameraAllocationSection'
import { UserParameterPermissionsSection } from './sections/UserParameterPermissionsSection'
import { LiveCameraStatusSection } from './sections/LiveCameraStatusSection'
import { PassengerValidationSection } from './sections/PassengerValidationSection'
import { MessageExplorerSection } from './sections/MessageExplorerSection'
import { QueueManagementSection } from './sections/QueueManagementSection'
import { SystemMonitoringSection } from './sections/SystemMonitoringSection'
import { AlertsSection } from './sections/AlertsSection'
import { SettingsSection } from './sections/SettingsSection'
import '../styles/parameter-management.css'

function renderWsBadge(wsStatus) {
  if (wsStatus === 'connected') return <StatusIndicator tone="success" label="WS Connected" />
  if (wsStatus === 'reconnecting' || wsStatus === 'connecting') return <StatusIndicator tone="warning" label="Reconnecting" />
  if (wsStatus === 'unsupported') return <StatusIndicator tone="info" label="Live Sync" />
  return <StatusIndicator tone="error" label="WS Disconnected" />
}

/**
 * Dedicated Admin Dashboard — Operational Console.
 * Strictly blocks Super Admin-only pages on direct URL navigation and omits
 * global parameter mutations, permanent camera deletion, Role Access Policies,
 * MQTT disconnect/reconnect, and Worker pause/resume controls.
 */
function AdminDashboard({ session, onLogout }) {
  const isAuthorizedAdmin = session?.role === 'admin'
  const [section, setSection] = useState(() => resolveSectionFromPath(window.location.pathname))
  const [permCompatMap, setPermCompatMap] = useState({})
  const data = useManagementConsoleData({
    session,
    superAdmin: false,
    enabled: isAuthorizedAdmin,
  })

  const selectedPermCameraId = data.permissionForm?.camera_id
  useEffect(() => {
    if (!isAuthorizedAdmin || !selectedPermCameraId) return undefined
    let cancelled = false
    getAdminCameraCompatibility(Number(selectedPermCameraId))
      .then((res) => {
        if (cancelled) return
        const nextMap = {}
        for (const p of res.parameters || []) {
          nextMap[String(p.parameter_id)] = p.compatibility
          nextMap[p.key] = p.compatibility
        }
        setPermCompatMap({ cameraId: String(selectedPermCameraId), map: nextMap })
      })
      .catch(() => {
        if (!cancelled) setPermCompatMap({ cameraId: String(selectedPermCameraId), map: {} })
      })
    return () => {
      cancelled = true
    }
  }, [isAuthorizedAdmin, selectedPermCameraId])
  const effectivePermCompatMap =
    selectedPermCameraId && permCompatMap?.cameraId === String(selectedPermCameraId)
      ? permCompatMap.map
      : {}

  const navItems = useMemo(
    () => ADMIN_NAV_GROUPS.flatMap((group) => group.items),
    []
  )
  const navMeta = useMemo(
    () => findNavMeta(ADMIN_NAV_GROUPS, section),
    [section]
  )

  useEffect(() => {
    const onPopState = () => setSection(resolveSectionFromPath(window.location.pathname))
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function handleNavigate(nextSection) {
    setSection(nextSection)
    const nextPath = `/${nextSection}`
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath)
    }
    data.clearNotice()
    if (
      [
        'overview',
        'users',
        'cameras',
        'live-cameras',
        'parameter-library',
        'passenger-validation',
        'message-explorer',
        'queue-monitor',
        'system-monitoring',
        'alerts',
        'reports',
      ].includes(nextSection)
    ) {
      void data.loadDashboard({ silent: true })
    } else if (nextSection === 'configuration' && data.configurationCameraId) {
      void data.selectConfigurationCamera(data.configurationCameraId, { preserveNotice: true })
    } else if (nextSection === 'parameter-allocation' && data.parameterCameraId) {
      void data.selectParameterCamera(data.parameterCameraId, { preserveNotice: true })
    }
  }

  if (!isAuthorizedAdmin) {
    return (
      <DashboardLayout
        brandTitle="FEDS Console"
        brandSubtitle="Operations Console"
        breadcrumb="Operations /"
        pageTitle="Access Restricted"
        navGroups={[]}
        navItems={[]}
        activeSection=""
        onNavigate={() => {}}
        session={session}
        roleLabel="Unauthorized"
        onLogout={onLogout}
      >
        <AccessDeniedView
          title="Administrator Access Required"
          message="This operational console is restricted to authorized Administrator accounts."
          onReturn={onLogout}
          returnLabel="Sign Out"
        />
      </DashboardLayout>
    )
  }

  const isForbiddenSection = SUPER_ADMIN_ONLY_SECTIONS.has(section)
  const isIndependentSection = [
    'overview',
    'bus-routes',
    'admin-routes',
    'admin-validators',
    'admin-jetsons',
    'admin-feds-selections',
    'parameter-updates',
    'admin-inspector-assignments',
  ].includes(section)

  return (
    <DashboardLayout
      brandTitle="FEDS Console"
      brandSubtitle="Operations Console"
      breadcrumb="Operations /"
      breadcrumbGroup={isForbiddenSection ? 'RESTRICTED' : navMeta.groupLabel}
      breadcrumbSection={isForbiddenSection ? 'Access Denied' : navMeta.sectionLabel}
      pageTitle={isForbiddenSection ? 'Access Restricted' : navItems.find(([id]) => id === section)?.[1] || 'Operations Overview'}
      navItems={navItems}
      navGroups={ADMIN_NAV_GROUPS}
      activeSection={isForbiddenSection ? '' : section}
      onNavigate={handleNavigate}
      session={session}
      roleLabel="Administrator"
      connectionBadge={renderWsBadge(data.wsStatus)}
      onLogout={onLogout}
    >
      {data.wsStatus === 'disconnected' && session?.access_token && (
        <DisconnectedBanner
          label="Real-time WebSocket disconnected."
          detail="Reconnecting automatically; REST fallback active."
        />
      )}
      {data.error && (
        <div className="admin-alert error">
          {data.error}
          <button type="button" onClick={() => data.setError('')}>×</button>
        </div>
      )}
      {data.message && (
        <div className="admin-alert success">
          {data.message}
          <button type="button" onClick={() => data.setMessage('')}>×</button>
        </div>
      )}

      {isForbiddenSection ? (
        <AccessDeniedView
          title="Super Admin Permission Required"
          message={`The section "/${section}" is restricted to Super Administrators. Direct URL access is blocked for Admin accounts.`}
          onReturn={() => handleNavigate('overview')}
        />
      ) : data.loading && !isIndependentSection ? (
        <div className="admin-loading">Loading Admin operations console...</div>
      ) : (
        <>
          {section === 'overview' && (
            <AdminOverviewSection onNavigate={handleNavigate} onRefresh={data.handleSilentRefresh} />
          )}

          {section === 'bus-routes' && (
            <BusManagementSection
              mode="admin"
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'admin-routes' && (
            <RouteMasterSection
              readOnly
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'admin-validators' && (
            <ValidatorManagementSection
              readOnly
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'admin-jetsons' && (
            <JetsonManagementSection
              readOnly
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'admin-feds-selections' && (
            <FedsCameraSelectionSection
              mode="admin"
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'admin-inspector-assignments' && (
            <AdminInspectorAssignmentsSection
              onNavigate={handleNavigate}
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'parameter-updates' && (
            <AdminParameterUpdatesSection cameras={data.cameras} />
          )}

          {section === 'users' && (
            <AdminUserManagementSection
              users={data.users}
              canCreateInspectors={Boolean(session?.can_create_inspectors)}
              onRefresh={data.handleSilentRefresh}
              onNavigate={handleNavigate}
              setMessage={data.setMessage}
              setError={data.setError}
            />
          )}

          {(section === 'cameras' || section === 'connectivity') && (
            <CameraManagementSection
              initialTab={section === 'connectivity' ? 'connectivity' : 'registered'}
              cameras={data.cameras}
              working={data.working}
              editingCameraId={data.editingCameraId}
              editCameraForm={data.editCameraForm}
              setEditCameraForm={data.setEditCameraForm}
              setEditingCameraId={data.setEditingCameraId}
              beginEditCamera={data.beginEditCamera}
              handleUpdateCamera={data.handleUpdateCamera}
              onToggleStream={data.toggleCameraStream}
              onConfirmDeactivate={(cam) => data.setConfirmDeactivateTarget({ type: 'camera', item: cam })}
              onNavigateSection={handleNavigate}
              onCameraCreated={data.handleCameraCreated}
              onCameraDeleted={data.handleCameraDeleted}
              onCameraUpdated={data.handleCameraUpdated}
              onRefresh={data.handleSilentRefresh}
              canDeleteCamera={false}
              canRevokeCamera={false}
              showFleetControls
              fleetApiMode="admin"
              setSuccess={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'users-cameras' && (
            <UserCameraAllocationSection
              superAdmin={false}
              normalUsers={data.normalUsers}
              activeCameras={data.activeCameras}
              selectedUser={data.selectedUser}
              selectedCameraIds={data.selectedCameraIds}
              assignments={data.assignments}
              working={data.working}
              onNavigateCameras={() => handleNavigate('cameras')}
              onUserChange={data.handleUserChange}
              onToggleCamera={data.toggleSelectedCamera}
              onAllocate={data.allocateSelectedCameras}
              onToggleAssignment={data.toggleAssignment}
              onRevokeAssignment={data.revokeAssignment}
            />
          )}

          {section === 'parameter-allocation' && (
            <ParameterAllocationSection
              activeCameras={data.activeCameras}
              catalog={data.catalog}
              parameterCameraId={data.parameterCameraId}
              assignedParameterIds={data.assignedParameterIds}
              working={data.working}
              onSelectCamera={data.selectParameterCamera}
              onToggleParameter={data.toggleParameterAssignment}
              onSelectAll={data.selectAllParameterAssignments}
              onClearAll={data.clearParameterAssignments}
              onSave={data.saveParameterAssignments}
            />
          )}

          {section === 'configuration' && (
            <CameraConfigurationSection
              activeCameras={data.activeCameras}
              configurationCameraId={data.configurationCameraId}
              configurationParameters={data.configurationParameters}
              configurationHistory={data.configurationHistory}
              configurationLoading={data.configurationLoading}
              savingParameterId={data.savingParameterId}
              savedConfigurationIds={data.savedConfigurationIds}
              onSelectCamera={data.selectConfigurationCamera}
              onChangeValue={data.changeConfigurationValue}
              onSaveValue={data.saveConfigurationValue}
            />
          )}

          {section === 'parameter-library' && (
            <ParameterLibrarySection
              superAdmin={false}
              definitions={data.definitions}
              parameterTypes={data.parameterTypes}
              parameterForm={data.parameterForm}
              getSelectedDataType={data.getSelectedFormDataType}
            />
          )}

          {section === 'user-permissions' && (
            <UserParameterPermissionsSection
              normalUsers={data.normalUsers}
              permissionForm={data.permissionForm}
              permissionAllocatedCameras={data.permissionAllocatedCameras}
              permissionCameraParameters={data.permissionCameraParameters}
              permissions={data.permissions}
              selectedPermissionParameterIds={data.selectedPermissionParameterIds}
              permissionAccessLevels={data.permissionAccessLevels}
              permissionLoading={data.permissionLoading}
              permissionSavedMessage={data.permissionSavedMessage}
              working={data.working}
              parameterCompatibility={effectivePermCompatMap}
              onUserChange={data.handlePermissionUserChange}
              onCameraChange={data.handlePermissionCameraChange}
              onToggleParameter={data.togglePermissionParameter}
              onSelectAll={data.selectAllPermissionParameters}
              onClearAll={data.clearPermissionParameters}
              onChangeAccessLevel={data.changePermissionAccessLevel}
              onBulkAccess={data.applyBulkPermissionAccess}
              onSave={data.savePermission}
            />
          )}

          {section === 'live-cameras' && (
            <LiveCameraStatusSection cameras={data.cameras} onRefresh={data.handleSilentRefresh} />
          )}

          {section === 'passenger-validation' && (
            <PassengerValidationSection
              validations={data.passengerValidations}
              onRefresh={data.handleSilentRefresh}
            />
          )}

          {section === 'message-explorer' && (
            <MessageExplorerSection
              validations={data.passengerValidations}
              dlqMessages={data.dlqMessages}
              onRefresh={data.handleSilentRefresh}
            />
          )}

          {section === 'queue-monitor' && (
            <QueueManagementSection
              queueStatus={data.queueStatus}
              systemMonitoring={data.systemMonitoring}
              dlqMessages={data.dlqMessages}
              passengerValidations={data.passengerValidations}
              auditEntries={data.auditEntries}
              reprocessingDlqId={data.reprocessingDlqId}
              workerControlBusy={false}
              onRefresh={data.handleSilentRefresh}
              onReprocessDlq={async (dlqId) => {
                data.setReprocessingDlqId(dlqId)
                data.clearNotice()
                try {
                  await reprocessDlqEntry(dlqId)
                  data.setMessage(`Requeued DLQ message ${dlqId} for processing.`)
                  await data.loadDashboard({ silent: true })
                } catch (err) {
                  data.setError(err.message || 'Failed to reprocess DLQ entry.')
                } finally {
                  data.setReprocessingDlqId(null)
                }
              }}
            />
          )}

          {section === 'system-monitoring' && (
            <SystemMonitoringSection
              queueStatus={data.queueStatus}
              systemMonitoring={data.systemMonitoring}
              wsStatus={data.wsStatus}
              onRefresh={async () => {
                await getSystemMonitoring().catch(() => null)
                await data.loadDashboard({ silent: true })
              }}
              onForceRefresh={async () => {
                await getSystemMonitoring({ force: true }).catch(() => null)
                await data.loadDashboard({ silent: true })
              }}
              canControlMqtt={false}
              mqttControlBusy={false}
            />
          )}

          {section === 'alerts' && (
            <AlertsSection
              superAdmin={false}
              queueStatus={data.queueStatus}
              cameras={data.cameras}
              dlqMessages={data.dlqMessages}
              alertsPayload={data.alertsPayload}
              onAcknowledgeAlert={async (alertId) => {
                data.clearNotice()
                try {
                  await acknowledgeMonitoringAlert(alertId)
                  data.setMessage(`Alert '${alertId}' acknowledged.`)
                  await data.loadDashboard({ silent: true })
                } catch (err) {
                  data.setError(err.message || 'Unable to acknowledge alert.')
                }
              }}
              onRefresh={data.handleSilentRefresh}
            />
          )}

          {section === 'reports' && <AdminOperationalAuditLogsSection />}

          {section === 'settings' && (
            <SettingsSection session={session} roleLabel="Administrator" />
          )}
        </>
      )}

      <Dialog
        open={Boolean(data.confirmDeactivateTarget)}
        title={`Set ${data.confirmDeactivateTarget?.item?.camera_name || 'camera'} to Non-Stream?`}
        description="This switches the camera to Non-Stream state until you switch it back to Stream."
        confirmLabel="Set Non-Stream"
        confirmVariant="danger"
        busy={data.working}
        onClose={() => data.setConfirmDeactivateTarget(null)}
        onConfirm={async () => {
          const target = data.confirmDeactivateTarget
          data.setConfirmDeactivateTarget(null)
          if (target?.type === 'camera') await data.toggleCameraStream(target.item)
        }}
      />
    </DashboardLayout>
  )
}

export default AdminDashboard
