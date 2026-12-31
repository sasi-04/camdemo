import { useEffect, useMemo, useState } from 'react'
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
  Settings,
  Sliders,
  UserCheck,
  UserCog,
  Users,
  Wifi,
} from 'lucide-react'
import { DashboardLayout } from '../components/layout/DashboardLayout'
import { AccessDeniedView, Button, Dialog, DisconnectedBanner, StatusIndicator, TabBar } from '../components/ui'
import {
  ADMIN_NAV_GROUPS,
  findNavMeta,
  resolveAdminRoute,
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
import { CloudflareTunnelPanel } from './sections/CloudflareTunnelPanel'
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
  fleet: 'buses',
  cameras: 'registered',
  feds: 'selection',
  access: 'hierarchy',
  monitoring: 'diagnostics',
  reports: 'reports',
}

/**
 * Dedicated Admin Dashboard — Consolidated 8-Destination Operations Console.
 * Strictly blocks Super Admin-only pages on direct URL navigation and omits
 * global parameter mutations, permanent camera/Inspector deletion, Role Access Policies,
 * MQTT disconnect/reconnect, and Worker pause/resume controls.
 */
function AdminDashboard({ session, onLogout }) {
  const isAuthorizedAdmin = session?.role === 'admin'
  const [routeState, setRouteState] = useState(() =>
    resolveAdminRoute(window.location.pathname, window.location.search),
  )
  const [tabs, setTabs] = useState(() => ({
    ...DEFAULT_TABS,
    ...(routeState.tab ? { [routeState.section]: routeState.tab } : {}),
  }))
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
    [],
  )
  const navMeta = useMemo(
    () => findNavMeta(ADMIN_NAV_GROUPS, routeState.section),
    [routeState.section],
  )

  useEffect(() => {
    const onPopState = () => {
      const next = resolveAdminRoute(window.location.pathname, window.location.search)
      setRouteState(next)
      if (next.tab) {
        setTabs((prev) => ({ ...prev, [next.section]: next.tab }))
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function handleNavigate(targetId, explicitTab = null) {
    const mapped = resolveAdminRoute(`/${String(targetId || 'overview').replace(/^\/+/, '')}`, '')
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

    if (
      ['overview', 'users', 'cameras', 'monitoring'].includes(nextSection)
      || (nextSection === 'reports' && (nextTab || tabs.reports) === 'reports')
      || (nextSection === 'feds' && (nextTab || tabs.feds) === 'library')
    ) {
      void data.loadDashboard({ silent: true })
    }
    if (nextSection === 'feds' && (nextTab || tabs.feds) === 'values' && data.configurationCameraId) {
      void data.selectConfigurationCamera(data.configurationCameraId, { preserveNotice: true })
    } else if (nextSection === 'feds' && (nextTab || tabs.feds) === 'allocation' && data.parameterCameraId) {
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
    } else if (hubSection === 'feds' && nextTab === 'library') {
      void data.loadDashboard({ silent: true })
    } else if (hubSection === 'reports' && nextTab === 'reports') {
      void data.loadDashboard({ silent: true })
    } else if (hubSection === 'monitoring') {
      void data.loadDashboard({ silent: true })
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

  const section = routeState.section
  const isForbiddenSection = routeState.forbidden
  const isSettingsPage = section === 'settings'
  const isIndependentSection = ['overview', 'fleet'].includes(section)
    || (section === 'feds' && tabs.feds === 'selection')
    || (section === 'access' && tabs.access === 'overview')
    || (section === 'reports' && tabs.reports !== 'reports')

  return (
    <DashboardLayout
      brandTitle="FEDS Console"
      brandSubtitle="Operations Console"
      breadcrumb="Operations /"
      breadcrumbGroup={isForbiddenSection ? 'RESTRICTED' : (isSettingsPage ? 'PREFERENCES' : navMeta.groupLabel)}
      breadcrumbSection={isForbiddenSection ? 'Access Denied' : (isSettingsPage ? 'Settings' : navMeta.sectionLabel)}
      pageTitle={
        isForbiddenSection
          ? 'Access Restricted'
          : isSettingsPage
            ? 'Settings'
            : navItems.find(([id]) => id === section)?.[1] || 'Operations Overview'
      }
      navItems={navItems}
      navGroups={ADMIN_NAV_GROUPS}
      activeSection={isForbiddenSection ? '' : section}
      onNavigate={handleNavigate}
      session={session}
      roleLabel="Administrator"
      connectionBadge={renderWsBadge(data.wsStatus)}
      headerActions={
        <Button
          variant={isSettingsPage ? 'primary' : 'ghost'}
          size="sm"
          aria-label="Settings"
          title="Settings"
          onClick={() => handleNavigate('settings')}
        >
          <Settings size={15} aria-hidden="true" />
        </Button>
      }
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

          {section === 'fleet' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="Fleet management views"
                  activeId={tabs.fleet}
                  onChange={(nextTab) => switchHubTab('fleet', nextTab)}
                  items={[
                    { id: 'buses', label: 'Buses', icon: Bus },
                    { id: 'routes', label: 'Routes', icon: Route },
                    { id: 'validators', label: 'Validators', icon: Wifi },
                    { id: 'jetsons', label: 'Jetson Devices', icon: Cpu },
                  ]}
                />
              </div>
              {tabs.fleet === 'buses' && (
                <BusManagementSection
                  mode="admin"
                  onNavigate={handleNavigate}
                  setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
                  setError={(msg) => { data.clearNotice(); data.setError(msg) }}
                />
              )}
              {tabs.fleet === 'routes' && (
                <RouteMasterSection
                  readOnly
                  setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
                  setError={(msg) => { data.clearNotice(); data.setError(msg) }}
                />
              )}
              {tabs.fleet === 'validators' && (
                <ValidatorManagementSection
                  readOnly
                  setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
                  setError={(msg) => { data.clearNotice(); data.setError(msg) }}
                />
              )}
              {tabs.fleet === 'jetsons' && (
                <JetsonManagementSection
                  readOnly
                  setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
                  setError={(msg) => { data.clearNotice(); data.setError(msg) }}
                />
              )}
            </div>
          )}

          {section === 'cameras' && (
            <CameraManagementSection
              unifiedMode
              initialTab={tabs.cameras}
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
              liveStatusContent={
                <LiveCameraStatusSection cameras={data.cameras} onRefresh={data.handleSilentRefresh} />
              }
              setSuccess={(msg) => { data.clearNotice(); data.setMessage(msg) }}
              setError={(msg) => { data.clearNotice(); data.setError(msg) }}
            />
          )}

          {section === 'feds' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="FEDS operations views"
                  activeId={tabs.feds}
                  onChange={(nextTab) => switchHubTab('feds', nextTab)}
                  items={[
                    { id: 'selection', label: 'Camera Selection', icon: ScanEye },
                    { id: 'allocation', label: 'Camera Parameters', icon: ListChecks },
                    { id: 'values', label: 'Parameter Values', icon: Sliders },
                    { id: 'library', label: 'Parameter Catalog', icon: Database },
                  ]}
                />
              </div>
              {tabs.feds === 'selection' && (
                <FedsCameraSelectionSection
                  mode="admin"
                  setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
                  setError={(msg) => { data.clearNotice(); data.setError(msg) }}
                />
              )}
              {tabs.feds === 'allocation' && (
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
              {tabs.feds === 'values' && (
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
              {tabs.feds === 'library' && (
                <ParameterLibrarySection
                  superAdmin={false}
                  definitions={data.definitions}
                  parameterTypes={data.parameterTypes}
                  parameterForm={data.parameterForm}
                  getSelectedDataType={data.getSelectedFormDataType}
                />
              )}
            </div>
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

          {section === 'access' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="Assignments views"
                  activeId={tabs.access}
                  onChange={(nextTab) => switchHubTab('access', nextTab)}
                  items={[
                    { id: 'hierarchy', label: 'Resource Hierarchy', icon: UserCog },
                    { id: 'overview', label: 'Inspector Overview', icon: Users },
                    { id: 'permissions', label: 'Parameter Permissions', icon: KeyRound },
                  ]}
                />
              </div>
              {tabs.access === 'hierarchy' && (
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
              {tabs.access === 'overview' && (
                <AdminInspectorAssignmentsSection
                  onNavigate={handleNavigate}
                  setMessage={(msg) => { data.clearNotice(); data.setMessage(msg) }}
                  setError={(msg) => { data.clearNotice(); data.setError(msg) }}
                />
              )}
              {tabs.access === 'permissions' && (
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
            </div>
          )}

          {section === 'monitoring' && (
            <div className="ui-section-stack">
              <div className="cc-card" style={{ padding: '8px 14px 0' }}>
                <TabBar
                  ariaLabel="Monitoring views"
                  activeId={tabs.monitoring}
                  onChange={(nextTab) => switchHubTab('monitoring', nextTab)}
                  items={[
                    { id: 'diagnostics', label: 'Connectivity & Tunnel', icon: Cloud },
                    { id: 'health', label: 'System Health', icon: Server },
                    { id: 'queue', label: 'Queue & DLQ', icon: Activity },
                    { id: 'validations', label: 'Passenger Validations', icon: UserCheck },
                    { id: 'alerts', label: 'Alerts', icon: Bell },
                    { id: 'messages', label: 'Message Explorer', icon: MessageSquareText },
                  ]}
                />
              </div>
              {tabs.monitoring === 'diagnostics' && (
                <CloudflareTunnelPanel
                  cameras={data.cameras}
                  onRefresh={data.handleSilentRefresh}
                  setSuccess={(msg) => { data.clearNotice(); data.setMessage(msg) }}
                  setError={(msg) => { data.clearNotice(); data.setError(msg) }}
                />
              )}
              {tabs.monitoring === 'health' && (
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
              {tabs.monitoring === 'queue' && (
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
              {tabs.monitoring === 'validations' && (
                <PassengerValidationSection
                  validations={data.passengerValidations}
                  onRefresh={data.handleSilentRefresh}
                />
              )}
              {tabs.monitoring === 'alerts' && (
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
              {tabs.monitoring === 'messages' && (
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
                  ariaLabel="Reports views"
                  activeId={tabs.reports}
                  onChange={(nextTab) => switchHubTab('reports', nextTab)}
                  items={[
                    { id: 'reports', label: 'Operational Reports', icon: FileBarChart2 },
                    { id: 'parameters', label: 'Parameter History', icon: ScrollText },
                    { id: 'audit', label: 'Audit Logs', icon: ScrollText },
                  ]}
                />
              </div>
              {tabs.reports === 'reports' && (
                <ReportsHistorySection
                  validations={data.passengerValidations}
                  queueStatus={data.queueStatus}
                  onRefresh={data.handleSilentRefresh}
                />
              )}
              {tabs.reports === 'parameters' && (
                <AdminParameterUpdatesSection cameras={data.cameras} />
              )}
              {tabs.reports === 'audit' && (
                <AdminOperationalAuditLogsSection />
              )}
            </div>
          )}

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
