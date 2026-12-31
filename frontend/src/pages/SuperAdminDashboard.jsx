import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  Bell,
  Bus,
  Cloud,
  Cpu,
  Database,
  FileBarChart2,
  KeyRound,
  ListChecks,
  MessageSquareText,
  Route,
  ScanEye,
  ScrollText,
  Server,
  ShieldCheck,
  Sliders,
  UserCheck,
  UserCog,
  Users,
  Wifi,
} from 'lucide-react'
import { DashboardLayout } from '../components/layout/DashboardLayout'
import { AccessDeniedView, Dialog, DisconnectedBanner, StatusIndicator, TabBar } from '../components/ui'
import {
  SUPER_ADMIN_NAV_GROUPS,
  findNavMeta,
  resolveSuperAdminRoute,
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
import { CloudflareTunnelPanel } from './sections/CloudflareTunnelPanel'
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

const DEFAULT_TABS = {
  fleet: 'routes',
  cameras: 'registered',
  feds: 'selection',
  access: 'hierarchy',
  operations: 'health',
  reports: 'reports',
}

/**
 * Dedicated Super Admin Dashboard — Consolidated 9-Destination Platform Governance Console.
 * Consolidates the previous 24 sidebar items into unified, tab-organized workspaces with
 * zero duplicated controls, zero lost capabilities, and full legacy URL compatibility.
 */
function SuperAdminDashboard({ session, onLogout }) {
  const isAuthorizedSuperAdmin = session?.role === 'super_admin'
  const [routeState, setRouteState] = useState(() =>
    resolveSuperAdminRoute(window.location.pathname, window.location.search),
  )
  const [tabs, setTabs] = useState(() => ({
    ...DEFAULT_TABS,
    ...(routeState.tab ? { [routeState.section]: routeState.tab } : {}),
  }))
  const data = useManagementConsoleData({
    session,
    superAdmin: true,
    enabled: isAuthorizedSuperAdmin,
  })

  const navItems = useMemo(
    () => SUPER_ADMIN_NAV_GROUPS.flatMap((group) => group.items),
    [],
  )
  const navMeta = useMemo(
    () => findNavMeta(SUPER_ADMIN_NAV_GROUPS, routeState.section),
    [routeState.section],
  )

  useEffect(() => {
    const onPopState = () => {
      const next = resolveSuperAdminRoute(window.location.pathname, window.location.search)
      setRouteState(next)
      if (next.tab) {
        setTabs((prev) => ({ ...prev, [next.section]: next.tab }))
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function handleNavigate(targetId, explicitTab = null) {
    const mapped = resolveSuperAdminRoute(`/${String(targetId || 'overview').replace(/^\/+/, '')}`, '')
    const nextSection = mapped.section
    const nextTab = explicitTab || mapped.tab || null
    setRouteState({ section: nextSection, tab: nextTab, forbidden: mapped.forbidden })
    if (nextTab) {
      setTabs((prev) => ({ ...prev, [nextSection]: nextTab }))
    }
    const nextPath = nextSection === 'overview'
      ? '/overview'
      : (nextTab ? `/${nextSection}?tab=${encodeURIComponent(nextTab)}` : `/${nextSection}`)
    if (`${window.location.pathname}${window.location.search}` !== nextPath) {
      window.history.pushState({}, '', nextPath)
    }
    data.clearNotice()
    data.setConfirmDeleteParameterId(null)

    if (
      ['overview', 'users', 'cameras', 'operations', 'reports'].includes(nextSection)
      || (nextSection === 'feds' && nextTab === 'library')
      || (nextSection === 'access' && nextTab === 'policies')
    ) {
      void data.loadDashboard({ silent: true })
    }
    if (nextSection === 'feds' && nextTab === 'values' && data.configurationCameraId) {
      void data.selectConfigurationCamera(data.configurationCameraId, { preserveNotice: true })
    } else if (nextSection === 'feds' && nextTab === 'allocation' && data.parameterCameraId) {
      void data.selectParameterCamera(data.parameterCameraId, { preserveNotice: true })
    }
  }

  function switchHubTab(hubSection, nextTab) {
    setTabs((prev) => ({ ...prev, [hubSection]: nextTab }))
    setRouteState((prev) => ({ ...prev, section: hubSection, tab: nextTab }))
    const nextPath = `/${hubSection}?tab=${encodeURIComponent(nextTab)}`
    if (`${window.location.pathname}${window.location.search}` !== nextPath) {
      window.history.pushState({}, '', nextPath)
    }
    data.clearNotice()
    if (hubSection === 'feds' && nextTab === 'values' && data.configurationCameraId) {
      void data.selectConfigurationCamera(data.configurationCameraId, { preserveNotice: true })
    } else if (hubSection === 'feds' && nextTab === 'allocation' && data.parameterCameraId) {
      void data.selectParameterCamera(data.parameterCameraId, { preserveNotice: true })
    }
  }

  const clearNoticeFn = data.clearNotice
  const setMessageFn = data.setMessage
  const setErrorFn = data.setError
  const setSuccess = useCallback((msg) => { clearNoticeFn(); setMessageFn(msg) }, [clearNoticeFn, setMessageFn])
  const setErr = useCallback((msg) => { clearNoticeFn(); setErrorFn(msg) }, [clearNoticeFn, setErrorFn])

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
          message="This console is restricted exclusively to Super Admin accounts."
          onReturn={onLogout}
          returnLabel="Logout"
        />
      </DashboardLayout>
    )
  }

  const section = routeState.section
  const activeTab = tabs[section] || DEFAULT_TABS[section] || null
  const isIndependentSection = section === 'fleet' || (section === 'reports' && activeTab === 'audit')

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

      {routeState.forbidden ? (
        <AccessDeniedView
          title="Route Reserved for Admin Console"
          message="Use Super Admin Fleet Management, FEDS Configuration, and Access Management workspaces for platform governance."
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

          {section === 'fleet' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="Fleet Management sections"
                  activeId={activeTab}
                  onChange={(id) => switchHubTab('fleet', id)}
                  items={[
                    { id: 'routes', label: 'Routes', icon: Route },
                    { id: 'buses', label: 'Buses', icon: Bus },
                    { id: 'validators', label: 'Validators', icon: Wifi },
                    { id: 'jetsons', label: 'Jetson Devices', icon: Cpu },
                  ]}
                />
              </div>
              {activeTab === 'routes' && <RouteMasterSection setMessage={setSuccess} setError={setErr} />}
              {activeTab === 'buses' && <BusManagementSection onNavigate={handleNavigate} setMessage={setSuccess} setError={setErr} />}
              {activeTab === 'validators' && <ValidatorManagementSection setMessage={setSuccess} setError={setErr} />}
              {activeTab === 'jetsons' && <JetsonManagementSection setMessage={setSuccess} setError={setErr} />}
            </div>
          )}

          {section === 'cameras' && (
            <CameraManagementSection
              unifiedSuperAdminMode
              initialTab={activeTab || 'registered'}
              liveStatusContent={
                <LiveCameraStatusSection cameras={data.cameras} onRefresh={data.handleSilentRefresh} />
              }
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
              setSuccess={setSuccess}
              setError={setErr}
            />
          )}

          {section === 'feds' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="FEDS Configuration sections"
                  activeId={activeTab}
                  onChange={(id) => switchHubTab('feds', id)}
                  items={[
                    { id: 'selection', label: 'Camera Selection', icon: ScanEye },
                    { id: 'library', label: 'Global Parameters', icon: Database },
                    { id: 'allocation', label: 'Camera Parameters', icon: ListChecks },
                    { id: 'values', label: 'Parameter Values', icon: Sliders },
                  ]}
                />
              </div>
              {activeTab === 'selection' && (
                <FedsCameraSelectionSection setMessage={setSuccess} setError={setErr} />
              )}
              {activeTab === 'library' && (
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
                    switchHubTab('feds', 'library')
                  }}
                  onCancelEdit={data.cancelEditParameter}
                  onToggleActive={data.toggleDefinitionActive}
                  onRequestDelete={(id) => data.setConfirmDeleteParameterId(id)}
                  onCancelDelete={() => data.setConfirmDeleteParameterId(null)}
                  onConfirmDelete={data.handleDeleteParameter}
                />
              )}
              {activeTab === 'allocation' && (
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
              {activeTab === 'values' && (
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
            </div>
          )}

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

          {section === 'access' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="Access Management sections"
                  activeId={activeTab}
                  onChange={(id) => switchHubTab('access', id)}
                  items={[
                    { id: 'hierarchy', label: 'Resource Hierarchy', icon: UserCog },
                    { id: 'overview', label: 'Inspector Overview', icon: Users },
                    { id: 'permissions', label: 'Parameter Permissions', icon: KeyRound },
                    { id: 'policies', label: 'Admin Role Policies', icon: ShieldCheck },
                  ]}
                />
              </div>
              {activeTab === 'hierarchy' && (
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
              {activeTab === 'overview' && (
                <AdminInspectorAssignmentsSection
                  onNavigate={handleNavigate}
                  setMessage={setSuccess}
                  setError={setErr}
                />
              )}
              {activeTab === 'permissions' && (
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
              {activeTab === 'policies' && (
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
            </div>
          )}

          {section === 'operations' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="System Operations sections"
                  activeId={activeTab}
                  onChange={(id) => switchHubTab('operations', id)}
                  items={[
                    { id: 'health', label: 'System Health & MQTT', icon: Server },
                    { id: 'queue', label: 'Queue & Worker', icon: Activity },
                    { id: 'validations', label: 'Passenger Validations', icon: UserCheck },
                    { id: 'alerts', label: 'Alerts', icon: Bell },
                    { id: 'diagnostics', label: 'Connectivity & Tunnel', icon: Cloud },
                    { id: 'messages', label: 'Message Explorer', icon: MessageSquareText },
                  ]}
                />
              </div>
              {activeTab === 'health' && (
                <SystemMonitoringSection
                  queueStatus={data.queueStatus}
                  systemMonitoring={data.systemMonitoring}
                  wsStatus={data.wsStatus}
                  onRefresh={async () => {
                    await data.loadDashboard({ silent: true })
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
              {activeTab === 'queue' && (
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
              {activeTab === 'validations' && (
                <PassengerValidationSection
                  validations={data.passengerValidations}
                  onRefresh={data.handleSilentRefresh}
                />
              )}
              {activeTab === 'alerts' && (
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
              {activeTab === 'diagnostics' && (
                <CloudflareTunnelPanel
                  cameras={data.cameras}
                  onRefresh={data.handleSilentRefresh}
                  setSuccess={setSuccess}
                  setError={setErr}
                />
              )}
              {activeTab === 'messages' && (
                <MessageExplorerSection
                  validations={data.passengerValidations}
                  dlqMessages={data.dlqMessages}
                  onRefresh={data.handleSilentRefresh}
                />
              )}
            </div>
          )}

          {section === 'reports' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="Reports and Audit sections"
                  activeId={activeTab}
                  onChange={(id) => switchHubTab('reports', id)}
                  items={[
                    { id: 'reports', label: 'Operational Reports', icon: FileBarChart2 },
                    { id: 'audit', label: 'Audit Logs', icon: ScrollText },
                  ]}
                />
              </div>
              {activeTab === 'reports' && (
                <ReportsHistorySection
                  validations={data.passengerValidations}
                  queueStatus={data.queueStatus}
                  onRefresh={data.handleSilentRefresh}
                />
              )}
              {activeTab === 'audit' && <SuperAdminAuditLogsSection />}
            </div>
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
          if (!target) return
          try {
            if (target.type === 'camera') await data.toggleCameraStream(target.item)
            else await data.toggleUserActive(target.item)
          } finally {
            data.setConfirmDeactivateTarget(null)
          }
        }}
      />
    </DashboardLayout>
  )
}

export default SuperAdminDashboard
