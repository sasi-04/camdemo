import { useEffect, useMemo, useState } from 'react'
import { DashboardLayout } from '../components/layout/DashboardLayout'
import { AccessDeniedView, Dialog, DisconnectedBanner, StatusIndicator } from '../components/ui'
import {
  ADMIN_ONLY_SECTIONS,
  SUPER_ADMIN_NAV_GROUPS,
  findNavMeta,
  resolveSectionFromPath,
} from '../config/navigationConfig'
import { useManagementConsoleData } from '../hooks/useManagementConsoleData'
import {
  acknowledgeMonitoringAlert,
  disconnectMqtt,
  getSystemMonitoring,
  pauseWorkerProcessing,
  reconnectMqtt,
  reprocessDlqEntry,
  resumeWorkerProcessing,
  updateMonitoringThresholds,
} from '../services/apiService'
import { SuperAdminOverviewSection } from './sections/SuperAdminOverviewSection'
import { RouteMasterSection } from './sections/RouteMasterSection'
import { BusManagementSection } from './sections/BusManagementSection'
import { ValidatorManagementSection } from './sections/ValidatorManagementSection'
import { JetsonManagementSection } from './sections/JetsonManagementSection'
import { FedsCameraSelectionSection } from './sections/FedsCameraSelectionSection'
import { AdminInspectorAssignmentsSection } from './sections/AdminInspectorAssignmentsSection'
import { SuperAdminAuditLogsSection } from './sections/SuperAdminAuditLogsSection'
import { CameraManagementSection } from './sections/CameraManagementSection'
import { ParameterLibrarySection } from './sections/ParameterLibrarySection'
import { ParameterAllocationSection } from './sections/ParameterAllocationSection'
import { CameraConfigurationSection } from './sections/CameraConfigurationSection'
import { SuperAdminUsersSection } from './sections/SuperAdminUsersSection'
import { UserCameraAllocationSection } from './sections/UserCameraAllocationSection'
import { UserParameterPermissionsSection } from './sections/UserParameterPermissionsSection'
import { RoleAccessPoliciesSection } from './sections/RoleAccessPoliciesSection'
import { LiveCameraStatusSection } from './sections/LiveCameraStatusSection'
import { PassengerValidationSection } from './sections/PassengerValidationSection'
import { MessageExplorerSection } from './sections/MessageExplorerSection'
import { QueueManagementSection } from './sections/QueueManagementSection'
import { SystemMonitoringSection } from './sections/SystemMonitoringSection'
import { AlertsSection } from './sections/AlertsSection'
import { ReportsHistorySection } from './sections/ReportsHistorySection'
import { SettingsSection } from './sections/SettingsSection'
import '../styles/parameter-management.css'

function renderWsBadge(wsStatus) {
  if (wsStatus === 'connected') return <StatusIndicator tone="success" label="WS Connected" />
  if (wsStatus === 'reconnecting' || wsStatus === 'connecting') return <StatusIndicator tone="warning" label="Reconnecting" />
  if (wsStatus === 'unsupported') return <StatusIndicator tone="info" label="Live Sync" />
  return <StatusIndicator tone="error" label="WS Disconnected" />
}

/**
 * Dedicated Super Admin Dashboard — Platform Governance Console.
 * Owns fleet master governance, Admin & Inspector provisioning,
 * global camera parameter definitions, Role Access Policies, camera deletion,
 * and platform-level MQTT/Worker controls.
 */
function SuperAdminDashboard({ session, onLogout }) {
  const isAuthorizedSuperAdmin = session?.role === 'super_admin'
  const [section, setSection] = useState(() => resolveSectionFromPath(window.location.pathname))
  const data = useManagementConsoleData({
    session,
    superAdmin: true,
    enabled: isAuthorizedSuperAdmin,
  })

  const navItems = useMemo(
    () => SUPER_ADMIN_NAV_GROUPS.flatMap((group) => group.items),
    []
  )
  const navMeta = useMemo(
    () => findNavMeta(SUPER_ADMIN_NAV_GROUPS, section),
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
    data.setConfirmDeleteParameterId(null)
    if (
      [
        'overview',
        'users',
        'cameras',
        'live-cameras',
        'parameter-library',
        'access-policies',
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

  if (!isAuthorizedSuperAdmin) {
    return (
      <DashboardLayout
        brandTitle="FEDS Console"
        brandSubtitle="Platform Governance"
        breadcrumb="Super Admin /"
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
          title="Super Admin Access Required"
          message="This console is restricted exclusively to Super Administrator accounts."
          onReturn={onLogout}
          returnLabel="Sign Out"
        />
      </DashboardLayout>
    )
  }

  const isForbiddenSection = ADMIN_ONLY_SECTIONS.has(section)
  const isIndependentSection = [
    'routes',
    'buses',
    'validators',
    'jetsons',
    'feds-selections',
    'inspector-assignments',
    'audit-logs',
  ].includes(section)

  return (
    <DashboardLayout
      brandTitle="FEDS Console"
      brandSubtitle="Platform Governance"
      breadcrumb="Super Admin /"
      breadcrumbGroup={navMeta.groupLabel}
      breadcrumbSection={navMeta.sectionLabel}
      pageTitle={navItems.find(([id]) => id === section)?.[1] || 'Platform Overview'}
      navItems={navItems}
      navGroups={SUPER_ADMIN_NAV_GROUPS}
      activeSection={section}
      onNavigate={handleNavigate}
      session={session}
      roleLabel="Super Administrator"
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
          title="Route Reserved for Admin Console"
          message="Use Fleet Master sections (Route Master, Bus Management, Validator Management, Jetson Devices) for Super Admin governance."
          onReturn={() => handleNavigate('overview')}
        />
      ) : data.loading && !isIndependentSection ? (
        <div className="admin-loading">Loading Super Admin console...</div>
      ) : (
        <>
          {section === 'overview' && (
            <SuperAdminOverviewSection
              session={session}
              superAdmin
              normalUsers={data.normalUsers}
              cameras={data.cameras}
              activeCameras={data.activeCameras}
              definitions={data.definitions}
              activeDefinitionsCount={data.activeDefinitionsCount}
              adminEditableCount={data.adminEditableCount}
              userViewGrantCount={data.userViewGrantCount}
              queueStatus={data.queueStatus}
              systemMonitoring={data.systemMonitoring}
              dlqMessages={data.dlqMessages}
              passengerValidations={data.passengerValidations}
              todayValidationSummary={data.todayValidationSummary}
              alertsPayload={data.alertsPayload}
              wsStatus={data.wsStatus}
              lastRefreshedAt={data.lastRefreshedAt}
              onRefresh={data.handleSilentRefresh}
              onNavigate={handleNavigate}
            />
          )}

          {section === 'routes' && (
            <RouteMasterSection
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}
          {section === 'buses' && (
            <BusManagementSection
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}
          {section === 'validators' && (
            <ValidatorManagementSection
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}
          {section === 'jetsons' && (
            <JetsonManagementSection
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}
          {section === 'feds-selections' && (
            <FedsCameraSelectionSection
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}
          {section === 'inspector-assignments' && (
            <AdminInspectorAssignmentsSection
              onNavigate={handleNavigate}
              setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}
          {section === 'audit-logs' && <SuperAdminAuditLogsSection />}

          {section === 'users' && (
            <SuperAdminUsersSection
              users={data.users}
              cameras={data.cameras}
              working={data.working}
              setWorking={data.setWorking}
              clearNotice={data.clearNotice}
              setMessage={data.setMessage}
              setError={data.setError}
              onRefresh={() => data.loadDashboard({ silent: true })}
              onConfirmDeactivate={(u) => data.setConfirmDeactivateTarget({ type: 'user', item: u })}
              onToggleUserActive={data.toggleUserActive}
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
              canDeleteCamera
              canRevokeCamera
              showFleetControls
              setSuccess={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'users-cameras' && (
            <UserCameraAllocationSection
              superAdmin
              normalUsers={data.normalUsers}
              activeCameras={data.activeCameras}
              selectedUser={data.selectedUser}
              selectedCameraIds={data.selectedCameraIds}
              assignments={data.assignments}
              assignmentAuditLogs={data.assignmentAuditLogs}
              working={data.working}
              onNavigateCameras={() => handleNavigate('cameras')}
              onUserChange={data.handleUserChange}
              onToggleCamera={data.toggleSelectedCamera}
              onAllocate={data.allocateSelectedCameras}
              onToggleAssignment={data.toggleAssignment}
              onRevokeAssignment={data.revokeAssignment}
              onLoadAuditLogs={data.refreshAssignmentAuditLogs}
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
              superAdmin
              definitions={data.definitions}
              parameterTypes={data.parameterTypes}
              parameterForm={data.parameterForm}
              isParameterFormOpen={data.isParameterFormOpen}
              editingParameterId={data.editingParameterId}
              confirmDeleteParameterId={data.confirmDeleteParameterId}
              working={data.working}
              onToggleCreateForm={() => {
                data.setEditingParameterId(null)
                data.setConfirmDeleteParameterId(null)
                data.resetParameterForm()
                data.setIsParameterFormOpen((open) => !open)
                data.clearNotice()
              }}
              onUpdateField={data.updateParameterForm}
              onTypeChange={data.handleParameterTypeChange}
              getSelectedDataType={data.getSelectedFormDataType}
              onSubmit={data.saveParameterDefinition}
              onBeginEdit={(param) => {
                data.beginEditParameter(param)
                handleNavigate('parameter-library')
              }}
              onCancelEdit={data.cancelEditParameter}
              onToggleActive={data.toggleDefinitionActive}
              onRequestDelete={(id) => data.setConfirmDeleteParameterId(id)}
              onCancelDelete={() => data.setConfirmDeleteParameterId(null)}
              onConfirmDelete={data.handleDeleteParameter}
            />
          )}

          {section === 'access-policies' && (
            <RoleAccessPoliciesSection
              definitions={data.definitions}
              policies={data.policies}
              selectedPolicyParameterIds={data.selectedPolicyParameterIds}
              working={data.working}
              onTogglePolicy={data.togglePolicyParameter}
              onSelectAll={data.selectAllPolicyParameters}
              onClearAll={data.clearAllPolicyParameters}
              onSubmit={data.saveSelectedPolicies}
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
              workerControlBusy={data.workerControlBusy}
              onRefresh={data.handleSilentRefresh}
              onToggleWorkerPause={async (shouldPause) => {
                data.setWorkerControlBusy(true)
                data.clearNotice()
                try {
                  if (shouldPause) {
                    await pauseWorkerProcessing()
                    data.setMessage('Background worker processing paused.')
                  } else {
                    await resumeWorkerProcessing()
                    data.setMessage('Background worker processing resumed.')
                  }
                  await data.loadDashboard({ silent: true })
                } catch (err) {
                  data.setError(err.message || 'Unable to change worker state.')
                } finally {
                  data.setWorkerControlBusy(false)
                }
              }}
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
                const fresh = await getSystemMonitoring().catch(() => null)
                if (fresh && typeof fresh === 'object') await data.loadDashboard({ silent: true })
              }}
              onForceRefresh={async () => {
                await getSystemMonitoring({ force: true }).catch(() => null)
                await data.loadDashboard({ silent: true })
              }}
              canControlMqtt
              mqttControlBusy={data.mqttControlBusy}
              onDisconnectMqtt={async () => {
                data.setMqttControlBusy(true)
                data.clearNotice()
                try {
                  await disconnectMqtt()
                  data.setMessage('MQTT client manually disconnected.')
                  await data.loadDashboard({ silent: true })
                } catch (err) {
                  data.setError(err.message || 'Unable to disconnect MQTT client.')
                } finally {
                  data.setMqttControlBusy(false)
                }
              }}
              onReconnectMqtt={async () => {
                data.setMqttControlBusy(true)
                data.clearNotice()
                try {
                  await reconnectMqtt()
                  data.setMessage('MQTT client reconnect initiated.')
                  await data.loadDashboard({ silent: true })
                } catch (err) {
                  data.setError(err.message || 'Unable to reconnect MQTT client.')
                } finally {
                  data.setMqttControlBusy(false)
                }
              }}
            />
          )}

          {section === 'alerts' && (
            <AlertsSection
              superAdmin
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
              onUpdateThresholds={async (warning, critical) => {
                data.clearNotice()
                try {
                  await updateMonitoringThresholds(warning, critical)
                  data.setMessage(`Updated thresholds (warning=${warning}, critical=${critical}).`)
                  await data.loadDashboard({ silent: true })
                } catch (err) {
                  data.setError(err.message || 'Unable to update thresholds.')
                }
              }}
              onRefresh={data.handleSilentRefresh}
            />
          )}

          {section === 'reports' && (
            <ReportsHistorySection
              validations={data.passengerValidations}
              queueStatus={data.queueStatus}
              onRefresh={data.handleSilentRefresh}
            />
          )}

          {section === 'settings' && (
            <SettingsSection session={session} roleLabel="Super Administrator" />
          )}
        </>
      )}

      <Dialog
        open={Boolean(data.confirmDeactivateTarget)}
        title={
          data.confirmDeactivateTarget?.type === 'camera'
            ? `Set ${data.confirmDeactivateTarget.item.camera_name} to Non-Stream?`
            : `Deactivate ${data.confirmDeactivateTarget?.item?.username || 'user'}?`
        }
        description={
          data.confirmDeactivateTarget?.type === 'camera'
            ? 'This switches the camera to Non-Stream state until you switch it back to Stream.'
            : 'Deactivating this user signs them out and blocks access until reactivated.'
        }
        confirmLabel={data.confirmDeactivateTarget?.type === 'camera' ? 'Set Non-Stream' : 'Confirm Deactivate'}
        confirmVariant="danger"
        busy={data.working}
        onClose={() => data.setConfirmDeactivateTarget(null)}
        onConfirm={async () => {
          const target = data.confirmDeactivateTarget
          data.setConfirmDeactivateTarget(null)
          if (!target) return
          if (target.type === 'camera') await data.toggleCameraStream(target.item)
          else await data.toggleUserActive(target.item)
        }}
      />
    </DashboardLayout>
  )
}

export default SuperAdminDashboard
