import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowLeft, ArrowRight, Bus, ChevronRight, Lock, RefreshCw, Route, Video } from 'lucide-react'
import { AuthenticatedStreamView } from '../../components/camera/AuthenticatedStreamView'
import { CameraParameterControls } from '../../components/camera/CameraParameterControls'
import { Badge, Button, DataTable, FilterToolbar, PageHeader } from '../../components/ui'
import { InspectorCameraCard } from './InspectorCameraCard'
import {
  formatHeartbeat,
  formatSourceType,
  getBusCameras,
  getCompatibilitySummary,
  getLifecycleBadgeMeta,
  isAdminStreaming,
  isCameraTrulyOnline,
  partitionBusCameras,
} from './inspectorHelpers'

function Breadcrumb({ items }) {
  return (
    <nav className="up-hierarchy-crumb" aria-label="Fleet hierarchy breadcrumb">
      {items.map((item, idx) => {
        const isLast = idx === items.length - 1
        return (
          <span key={item.key || item.label} className="up-crumb-segment">
            {idx > 0 && <ChevronRight size={13} aria-hidden="true" />}
            {isLast || !item.onClick ? (
              <strong className={item.mono ? 'mono' : undefined}>{item.label}</strong>
            ) : (
              <button type="button" className="up-crumb-btn" onClick={item.onClick}>
                {item.label}
              </button>
            )}
          </span>
        )
      })}
    </nav>
  )
}

function AccessRestrictedBox({ title, message, backLabel, onBack, details = [] }) {
  return (
    <div className="up-access-restricted-card" role="alert">
      <Lock size={18} aria-hidden="true" />
      <div className="up-access-restricted-body">
        <strong>{title}</strong>
        <p>{message}</p>
        {details.length > 0 && (
          <ul className="up-state-list">
            {details.map((d) => (
              <li key={d.label}>
                <span>{d.label}:</span> <strong>{d.value}</strong>
              </li>
            ))}
          </ul>
        )}
        <div style={{ marginTop: 10 }}>
          <Button variant="secondary" size="sm" onClick={onBack}>
            <ArrowLeft size={13} aria-hidden="true" />
            <span>{backLabel}</span>
          </Button>
        </div>
      </div>
    </div>
  )
}

export function InspectorHierarchyView({
  view = 'routes',
  routeId = null,
  busId = null,
  cameraId = null,
  assignedRoutes = [],
  assignedBuses = [],
  cameras = [],
  processingResults = [],
  selectedCamera = null,
  parameters = [],
  historyRows = [],
  parameterLoading = false,
  paramStates = {},
  streamMap = {},
  token = '',
  formatTimestamp,
  onRefreshList,
  onRefreshSelected,
  onOpenRoutes,
  onOpenRoute,
  onOpenBus,
  onOpenCamera,
  onSliderChange,
  onToggleChange,
  onResolutionChange,
  onResetOverride,
  onRetryParam,
}) {
  const [routeSearch, setRouteSearch] = useState('')
  const [busSearch, setBusSearch] = useState('')

  const activeRoute = useMemo(
    () => (routeId != null
      ? assignedRoutes.find((r) => String(r.route_id) === String(routeId)) || null
      : null),
    [assignedRoutes, routeId],
  )

  const routeBuses = useMemo(
    () => (activeRoute
      ? assignedBuses.filter((b) => String(b.current_route_id || '') === String(activeRoute.route_id))
      : []),
    [activeRoute, assignedBuses],
  )

  const activeBus = useMemo(
    () => (activeRoute && busId != null
      ? routeBuses.find((b) => String(b.bus_id) === String(busId)) || null
      : null),
    [activeRoute, routeBuses, busId],
  )

  const busCameraGroups = useMemo(
    () => partitionBusCameras(cameras, activeBus),
    [cameras, activeBus],
  )

  const busEvents = useMemo(
    () => (activeBus
      ? processingResults.filter((ev) => String(ev.bus_id || '') === String(activeBus.bus_id))
      : []),
    [processingResults, activeBus],
  )

  const activeCamera = useMemo(() => {
    if (view === 'configuration') return selectedCamera
    if (!activeBus || cameraId == null) return null
    return busCameraGroups.allCameras.find((c) => String(c.camera_id) === String(cameraId)) || null
  }, [view, selectedCamera, activeBus, cameraId, busCameraGroups.allCameras])

  const filteredRoutes = useMemo(() => {
    const q = routeSearch.trim().toLowerCase()
    if (!q) return assignedRoutes
    return assignedRoutes.filter((r) => (
      `${r.route_id} ${r.route_name || ''} ${r.origin || ''} ${r.destination || ''}`.toLowerCase().includes(q)
    ))
  }, [assignedRoutes, routeSearch])

  const filteredBuses = useMemo(() => {
    const q = busSearch.trim().toLowerCase()
    if (!q) return routeBuses
    return routeBuses.filter((b) => (
      `${b.bus_id} ${b.jetson_device_id || ''} ${b.feds_camera_name || ''} ${b.status || ''}`.toLowerCase().includes(q)
    ))
  }, [routeBuses, busSearch])

  // ---------------------------------------------------------------------------
  // LEVEL 1: MY ROUTES (Inspector Landing Page)
  // ---------------------------------------------------------------------------
  if (view === 'routes') {
    return (
      <div className="ui-section-stack">
        <PageHeader
          title="My Routes"
          subtitle="Select an assigned route to view its buses and authorized cameras."
          actions={
            <Button variant="secondary" size="sm" onClick={onRefreshList}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          }
        />

        {assignedRoutes.length > 0 && (
          <FilterToolbar
            searchValue={routeSearch}
            onSearchChange={setRouteSearch}
            searchPlaceholder="Search route ID, name, origin, or destination..."
            summaryText={`${filteredRoutes.length} route(s)`}
            activeFilterCount={routeSearch ? 1 : 0}
            onResetFilters={() => setRouteSearch('')}
          />
        )}

        {assignedRoutes.length === 0 ? (
          <div className="cc-card">
            <div className="ui-state-box">
              <h4>No routes assigned</h4>
              <p>Contact an Admin or Super Admin to assign a route to your Inspector account.</p>
            </div>
          </div>
        ) : filteredRoutes.length === 0 ? (
          <div className="cc-card">
            <div className="ui-state-box">
              <h4>No matching routes</h4>
              <p>Try clearing your search filter.</p>
            </div>
          </div>
        ) : (
          <div className="up-route-grid">
            {filteredRoutes.map((route) => {
              const busesOnRoute = assignedBuses.filter(
                (b) => String(b.current_route_id || '') === String(route.route_id),
              )
              const fedsSelectedBuses = busesOnRoute.filter((b) => Boolean(b.feds_camera_id || b.feds_camera_name)).length
              const activeEventsBuses = busesOnRoute.filter((b) => b.feds_processing_status === 'processing_events_received').length
              const camsOnRoute = busesOnRoute.reduce((sum, b) => sum + getBusCameras(cameras, b).length, 0)
              return (
                <article
                  key={route.route_pk || route.route_id}
                  className="up-route-card"
                  data-testid={`inspector-route-card-${route.route_id}`}
                >
                  <div className="up-route-card-head">
                    <div className="up-route-icon">
                      <Route size={18} aria-hidden="true" />
                    </div>
                    <div className="up-route-title">
                      <strong className="mono">Route {route.route_id}</strong>
                      <span>{route.route_name || 'Unnamed route'}</span>
                    </div>
                    <Badge tone={route.status === 'active' ? 'success' : 'warning'}>{route.status}</Badge>
                  </div>

                  {(route.origin || route.destination) && (
                    <p className="up-route-corridor">
                      {route.origin || '-'} → {route.destination || '-'}
                    </p>
                  )}

                  <div className="up-telemetry-grid">
                    <div className="up-telemetry-item">
                      <span>Assigned Buses</span>
                      <strong className="mono">{busesOnRoute.length}</strong>
                    </div>
                    <div className="up-telemetry-item">
                      <span>Assigned Cameras</span>
                      <strong className="mono">{camsOnRoute}</strong>
                    </div>
                    <div className="up-telemetry-item">
                      <span>FEDS Readiness</span>
                      <strong>
                        {busesOnRoute.length === 0
                          ? 'No buses assigned'
                          : fedsSelectedBuses === busesOnRoute.length
                            ? (activeEventsBuses > 0 ? 'Active' : 'Camera Selected')
                            : 'Pending selection'}
                      </strong>
                    </div>
                    <div className="up-telemetry-item">
                      <span>Assignment</span>
                      <strong>Allocated</strong>
                    </div>
                  </div>

                  <div className="up-card-actions">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => onOpenRoute?.(route)}
                    >
                      <span>OPEN ROUTE</span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // LEVEL 2: ROUTE DETAILS (Assigned Buses on Selected Route)
  // ---------------------------------------------------------------------------
  if (view === 'route') {
    if (!activeRoute) {
      return (
        <div className="ui-section-stack">
          <Breadcrumb items={[{ label: 'My Routes', onClick: onOpenRoutes }, { label: `Route ${routeId || '-'}`, mono: true }]} />
          <AccessRestrictedBox
            title="Route Not Accessible"
            message={`Route '${routeId || ''}' was not found or is not assigned to your Inspector account.`}
            backLabel="Back to My Routes"
            onBack={onOpenRoutes}
          />
        </div>
      )
    }

    return (
      <div className="ui-section-stack">
        <Breadcrumb items={[{ label: 'My Routes', onClick: onOpenRoutes }, { label: `Route ${activeRoute.route_id}`, mono: true }]} />

        <PageHeader
          title={`Route ${activeRoute.route_id}${activeRoute.route_name ? ` — ${activeRoute.route_name}` : ''}`}
          subtitle="Select an assigned bus to view its FEDS Camera and other assigned cameras."
          actions={
            <div className="cc-row-actions">
              <Button variant="secondary" size="sm" onClick={onOpenRoutes}>
                <ArrowLeft size={13} aria-hidden="true" />
                <span>My Routes</span>
              </Button>
              <Button variant="secondary" size="sm" onClick={onRefreshList}>
                <RefreshCw size={13} aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            </div>
          }
        />

        <div className="cc-card">
          <div className="ui-detail-grid">
            <div className="ui-detail-item"><span>Route ID</span><strong className="mono">{activeRoute.route_id}</strong></div>
            <div className="ui-detail-item"><span>Route Name</span><strong>{activeRoute.route_name || '-'}</strong></div>
            <div className="ui-detail-item"><span>Assignment Status</span><Badge tone={activeRoute.status === 'active' ? 'success' : 'warning'}>{activeRoute.status}</Badge></div>
            <div className="ui-detail-item"><span>Corridor</span><strong>{activeRoute.origin || '-'} → {activeRoute.destination || '-'}</strong></div>
            <div className="ui-detail-item"><span>Assigned Buses</span><strong className="mono">{routeBuses.length}</strong></div>
          </div>
        </div>

        {routeBuses.length > 0 && (
          <FilterToolbar
            searchValue={busSearch}
            onSearchChange={setBusSearch}
            searchPlaceholder="Search bus ID, Jetson, or FEDS camera..."
            summaryText={`${filteredBuses.length} bus(es)`}
            activeFilterCount={busSearch ? 1 : 0}
            onResetFilters={() => setBusSearch('')}
          />
        )}

        {routeBuses.length === 0 ? (
          <div className="cc-card">
            <div className="ui-state-box">
              <h4>No buses assigned on Route {activeRoute.route_id}</h4>
              <p>Only buses explicitly assigned to your Inspector account appear inside this route.</p>
            </div>
          </div>
        ) : filteredBuses.length === 0 ? (
          <div className="cc-card">
            <div className="ui-state-box">
              <h4>No matching buses</h4>
              <p>Try clearing your search filter.</p>
            </div>
          </div>
        ) : (
          <div className="up-bus-grid">
            {filteredBuses.map((bus) => {
              const busCams = getBusCameras(cameras, bus)
              const onlineCount = busCams.filter(
                (c) => Boolean(streamMap[Number(c.camera_id)]?.cameraOnline ?? isCameraTrulyOnline(c)),
              ).length
              const hasFedsSelection = Boolean(bus.feds_camera_id != null || bus.feds_camera_name)
              const readinessLabel = bus.feds_processing_status === 'processing_events_received'
                ? `Ready (${bus.processing_events_count ?? 0} events)`
                : (hasFedsSelection ? 'Awaiting real events' : 'Pending selection')

              return (
                <article
                  key={bus.bus_pk || bus.bus_id}
                  className="up-bus-card"
                  data-testid={`inspector-bus-card-${bus.bus_id}`}
                >
                  <div className="up-route-card-head">
                    <div className="up-route-icon">
                      <Bus size={18} aria-hidden="true" />
                    </div>
                    <div className="up-route-title">
                      <strong className="mono">{bus.bus_id}</strong>
                      <span>Route {activeRoute.route_id}</span>
                    </div>
                    <Badge tone={bus.status === 'ready' || bus.status === 'active' ? 'success' : 'warning'}>{bus.status}</Badge>
                  </div>

                  <div className="up-telemetry-grid">
                    <div className="up-telemetry-item">
                      <span>Jetson Status</span>
                      <strong>{bus.jetson_device_id ? `${bus.jetson_device_id} (${bus.jetson_status || 'unknown'})` : 'Unassigned'}</strong>
                    </div>
                    <div className="up-telemetry-item">
                      <span>Cameras Assigned</span>
                      <strong className="mono">{busCams.length}</strong>
                    </div>
                    <div className="up-telemetry-item">
                      <span>FEDS Readiness</span>
                      <strong>{readinessLabel}</strong>
                    </div>
                    <div className="up-telemetry-item">
                      <span>Connectivity</span>
                      <strong>{busCams.length === 0 ? 'No active cameras' : `${onlineCount} of ${busCams.length} Online`}</strong>
                    </div>
                  </div>

                  <div className="up-bus-feds-line">
                    <span>FEDS Camera:</span>{' '}
                    <strong>{bus.feds_camera_name || 'FEDS camera has not been selected by Admin.'}</strong>
                  </div>

                  <div className="up-card-actions">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => onOpenBus?.(activeRoute, bus)}
                    >
                      <span>OPEN BUS</span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // LEVEL 3: BUS DETAILS (Primary Camera Display — FEDS First, Other Below)
  // ---------------------------------------------------------------------------
  if (view === 'bus') {
    if (!activeRoute || !activeBus) {
      return (
        <div className="ui-section-stack">
          <Breadcrumb
            items={[
              { label: 'My Routes', onClick: onOpenRoutes },
              ...(activeRoute ? [{ label: `Route ${activeRoute.route_id}`, onClick: () => onOpenRoute?.(activeRoute) }] : []),
              { label: busId || 'Bus', mono: true },
            ]}
          />
          <AccessRestrictedBox
            title="Bus Not Accessible"
            message={`Bus '${busId || ''}' was not found under Route '${routeId || ''}' or is not assigned to your Inspector account.`}
            backLabel={activeRoute ? `Back to Route ${activeRoute.route_id}` : 'Back to My Routes'}
            onBack={() => (activeRoute ? onOpenRoute?.(activeRoute) : onOpenRoutes?.())}
          />
        </div>
      )
    }

    const onlineCount = busCameraGroups.allCameras.filter(
      (c) => Boolean(streamMap[Number(c.camera_id)]?.cameraOnline ?? isCameraTrulyOnline(c)),
    ).length

    return (
      <div className="ui-section-stack">
        <Breadcrumb
          items={[
            { label: 'My Routes', onClick: onOpenRoutes },
            { label: `Route ${activeRoute.route_id}`, onClick: () => onOpenRoute?.(activeRoute) },
            { label: activeBus.bus_id, mono: true },
          ]}
        />

        <PageHeader
          title={`Bus ${activeBus.bus_id}`}
          subtitle={`Route ${activeRoute.route_id}${activeRoute.route_name ? ` — ${activeRoute.route_name}` : ''} · Assigned cameras and FEDS processing readiness`}
          actions={
            <div className="cc-row-actions">
              <Button variant="secondary" size="sm" onClick={() => onOpenRoute?.(activeRoute)}>
                <ArrowLeft size={13} aria-hidden="true" />
                <span>Route {activeRoute.route_id}</span>
              </Button>
              <Button variant="secondary" size="sm" onClick={onRefreshList}>
                <RefreshCw size={13} aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            </div>
          }
        />

        <div className="cc-card">
          <div className="ui-detail-grid">
            <div className="ui-detail-item"><span>Permanent Bus ID</span><strong className="mono">{activeBus.bus_id}</strong></div>
            <div className="ui-detail-item"><span>Operational Status</span><Badge tone={activeBus.status === 'ready' || activeBus.status === 'active' ? 'success' : 'warning'}>{activeBus.status}</Badge></div>
            <div className="ui-detail-item"><span>Validator Status</span><strong>{activeBus.validator_status || 'missing'}</strong></div>
            <div className="ui-detail-item"><span>Jetson Device</span><strong className="mono">{activeBus.jetson_device_id ? `${activeBus.jetson_device_id} (${activeBus.jetson_status || 'unknown'})` : 'Unassigned'}</strong></div>
            <div className="ui-detail-item"><span>Assigned Cameras</span><strong className="mono">{busCameraGroups.allCameras.length} ({onlineCount} Online)</strong></div>
            <div className="ui-detail-item">
              <span>FEDS Processing</span>
              <Badge tone={activeBus.feds_processing_status === 'processing_events_received' ? 'success' : 'warning'}>
                {activeBus.feds_processing_status === 'processing_events_received'
                  ? `Events Received (${activeBus.processing_events_count ?? 0})`
                  : (busCameraGroups.hasAdminSelection ? 'Awaiting Real Events' : 'Pending Selection')}
              </Badge>
            </div>
          </div>
        </div>

        {/* SECTION A: FEDS CAMERA — PRIMARY */}
        <section className="cc-card up-hierarchy-section" aria-label="FEDS CAMERA — PRIMARY">
          <div className="up-bus-group-header">
            <div>
              <h2 className="up-section-title">FEDS CAMERA — PRIMARY</h2>
              <p className="up-section-sub">Determined strictly from Admin / Super Admin FEDS camera selection.</p>
            </div>
            <Badge tone={busCameraGroups.fedsCamera ? 'error' : 'warning'}>
              {busCameraGroups.fedsCamera ? 'PRIMARY PROCESSING CAMERA' : (busCameraGroups.hasAdminSelection ? 'Restricted' : 'Not Selected')}
            </Badge>
          </div>

          {busCameraGroups.fedsCamera ? (
            <div className="up-feds-primary-wrap">
              <InspectorCameraCard
                camera={busCameraGroups.fedsCamera}
                busLabel={activeBus.bus_id}
                routeLabel={activeRoute.route_id}
                isFedsSelected
                processingStatus={activeBus.feds_processing_status}
                streamMap={streamMap}
                token={token}
                onOpenCamera={(cam) => onOpenCamera?.(activeRoute, activeBus, cam)}
              />
            </div>
          ) : busCameraGroups.hasAdminSelection ? (
            <AccessRestrictedBox
              title="FEDS Camera Not Assigned to Your Account"
              message={`Admin selected '${activeBus.feds_camera_name || `Camera ID ${activeBus.feds_camera_id}`}' for FEDS processing on ${activeBus.bus_id}, but it has not been allocated to your Inspector account.`}
              backLabel={`Back to Route ${activeRoute.route_id}`}
              onBack={() => onOpenRoute?.(activeRoute)}
              details={[
                { label: 'FEDS camera selected for processing', value: activeBus.feds_camera_name || `ID ${activeBus.feds_camera_id}` },
                { label: 'Assigned to your account', value: 'No (Access Restricted)' },
                { label: 'Lifecycle / Online visibility', value: 'Hidden until assigned and verified' },
              ]}
            />
          ) : (
            <div className="up-feds-missing-card" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>FEDS camera has not been selected by Admin.</strong>
                <p>No camera on {activeBus.bus_id} is currently designated for FEDS processing. Assigned cameras remain accessible below.</p>
              </div>
            </div>
          )}
        </section>

        {/* SECTION B: OTHER ASSIGNED CAMERAS */}
        <section className="cc-card up-hierarchy-section" aria-label="OTHER ASSIGNED CAMERAS">
          <div className="up-bus-group-header">
            <div>
              <h2 className="up-section-title">OTHER ASSIGNED CAMERAS ({busCameraGroups.otherCameras.length})</h2>
              <p className="up-section-sub">Additional cameras assigned to your account on {activeBus.bus_id}.</p>
            </div>
          </div>

          {busCameraGroups.otherCameras.length === 0 ? (
            <div className="ui-state-box">
              <h4>No other assigned cameras</h4>
              <p>
                {busCameraGroups.allCameras.length === 0
                  ? 'No verified and active cameras are currently assigned to your account on this bus. Cameras awaiting verification remain hidden until activated by an Administrator.'
                  : 'All cameras assigned to your account on this bus are displayed above.'}
              </p>
            </div>
          ) : (
            <div className="up-camera-grid">
              {busCameraGroups.otherCameras.map((cam) => (
                <InspectorCameraCard
                  key={cam.assignment_id || cam.camera_id}
                  camera={cam}
                  busLabel={activeBus.bus_id}
                  routeLabel={activeRoute.route_id}
                  isFedsSelected={false}
                  streamMap={streamMap}
                  token={token}
                  onOpenCamera={(c) => onOpenCamera?.(activeRoute, activeBus, c)}
                />
              ))}
            </div>
          )}
        </section>

        {/* Integrated Processing Events (Bus-Scoped) */}
        <section className="cc-card up-hierarchy-section" aria-label="Bus Processing Events">
          <div className="up-bus-group-header">
            <h2 className="up-section-title">Processing Events ({busEvents.length})</h2>
          </div>
          <DataTable
            columns={[
              { key: 'received_at', header: 'Timestamp', render: (ev) => formatTimestamp(ev.received_at) },
              { key: 'passenger_name', header: 'Passenger', render: (ev) => ev.passenger_name || ev.username || '-' },
              { key: 'status_code', header: 'Code', mono: true },
              {
                key: 'is_valid',
                header: 'Result',
                render: (ev) => <Badge tone={ev.is_valid ? 'success' : 'error'}>{ev.is_valid ? 'Valid' : 'Invalid'}</Badge>,
              },
              { key: 'validation_reason', header: 'Reason', render: (ev) => ev.validation_reason || '-' },
            ]}
            rows={busEvents}
            emptyTitle="No real processing events received yet"
            emptyDescription="Actual FEDS / MQTT validation events received from this bus appear here."
          />
        </section>
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // LEVEL 4: CAMERA DETAILS (12-Item Metadata + Authorized Parameters Only)
  // ---------------------------------------------------------------------------
  if (!activeCamera || (view === 'camera' && (!activeRoute || !activeBus))) {
    return (
      <div className="ui-section-stack">
        <Breadcrumb
          items={[
            { label: 'My Routes', onClick: onOpenRoutes },
            ...(activeRoute ? [{ label: `Route ${activeRoute.route_id}`, onClick: () => onOpenRoute?.(activeRoute) }] : []),
            ...(activeBus ? [{ label: activeBus.bus_id, onClick: () => onOpenBus?.(activeRoute, activeBus), mono: true }] : []),
            { label: cameraId ? `Camera ${cameraId}` : 'Camera Details' },
          ]}
        />
        <AccessRestrictedBox
          title="Camera Not Accessible"
          message={
            cameraId
              ? `Camera ID ${cameraId} is not assigned to your account on this bus, or it has not yet been verified and activated (e.g., ONLINE_PENDING_VERIFICATION).`
              : 'Select an assigned camera inside a route and bus to view its details.'
          }
          backLabel={activeBus ? `Back to ${activeBus.bus_id}` : 'Back to My Routes'}
          onBack={() => (activeBus && activeRoute ? onOpenBus?.(activeRoute, activeBus) : onOpenRoutes?.())}
        />
      </div>
    )
  }

  const cam = selectedCamera && Number(selectedCamera.camera_id) === Number(activeCamera.camera_id)
    ? { ...activeCamera, ...selectedCamera, is_feds_selected: activeCamera.is_feds_selected, route_id: activeCamera.route_id, bus_id: activeCamera.bus_id }
    : activeCamera
  const camOnline = Boolean(streamMap[Number(cam.camera_id)]?.cameraOnline ?? isCameraTrulyOnline(cam))
  const camStreaming = isAdminStreaming(cam, streamMap)
  const lifecycleMeta = getLifecycleBadgeMeta(cam.lifecycle_status)
  const editCount = cam.permission_summary?.edit_count || 0
  const viewCount = cam.permission_summary?.view_count || 0

  return (
    <div className="ui-section-stack">
      <Breadcrumb
        items={[
          { label: 'My Routes', onClick: onOpenRoutes },
          ...(activeRoute ? [{ label: `Route ${activeRoute.route_id}`, onClick: () => onOpenRoute?.(activeRoute) }] : []),
          ...(activeBus ? [{ label: activeBus.bus_id, onClick: () => onOpenBus?.(activeRoute, activeBus), mono: true }] : []),
          { label: cam.camera_name },
        ]}
      />

      <PageHeader
        title={cam.camera_name}
        subtitle={`Camera ID ${cam.camera_id}${activeBus ? ` · ${activeBus.bus_id}` : ''}${activeRoute ? ` · Route ${activeRoute.route_id}` : ''}`}
        actions={
          <div className="cc-row-actions">
            {activeBus && activeRoute && (
              <Button variant="secondary" size="sm" onClick={() => onOpenBus?.(activeRoute, activeBus)}>
                <ArrowLeft size={13} aria-hidden="true" />
                <span>{activeBus.bus_id}</span>
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={onRefreshSelected} disabled={parameterLoading}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      <div className="cc-card">
        <div className="up-workspace-split">
          <div>
            <div className="up-camera-preview" style={{ borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-subtle)' }}>
              {cam.is_feds_selected && (
                <div className="up-feds-banner-label">
                  <strong>FEDS CAMERA</strong>
                  <span>PRIMARY PROCESSING CAMERA</span>
                </div>
              )}
              {camStreaming ? (
                <AuthenticatedStreamView
                  cameraId={cam.camera_id}
                  cameraName={cam.camera_name}
                  isActive
                  isOnline={camOnline}
                  token={token}
                />
              ) : (
                <div className="up-preview-standby">
                  <Video size={26} aria-hidden="true" />
                  <span>
                    {cam.simulated || cam.transport_mode === 'simulation'
                      ? 'Simulated demo camera — no physical video stream'
                      : 'Stream on standby'}
                  </span>
                </div>
              )}
            </div>

            <div className="up-camera-detail-grid" style={{ marginTop: 12 }}>
              <div className="ui-camera-meta-item"><span>Camera Name</span><strong>{cam.camera_name}</strong></div>
              <div className="ui-camera-meta-item"><span>Camera ID</span><strong className="mono">{cam.camera_id}</strong></div>
              <div className="ui-camera-meta-item"><span>Associated Route</span><strong className="mono">{activeRoute ? `${activeRoute.route_id}${activeRoute.route_name ? ` — ${activeRoute.route_name}` : ''}` : (cam.route_id || '-')}</strong></div>
              <div className="ui-camera-meta-item"><span>Associated Bus</span><strong className="mono">{activeBus?.bus_id || cam.bus_id || '-'}</strong></div>
              <div className="ui-camera-meta-item"><span>Camera Type</span><strong>{formatSourceType(cam.source_type)}</strong></div>
              <div className="ui-camera-meta-item"><span>Lifecycle State</span><Badge tone={lifecycleMeta.tone}>{lifecycleMeta.label}</Badge></div>
              <div className="ui-camera-meta-item"><span>Connection Status</span><strong>{camOnline ? 'Online' : 'Offline'}</strong></div>
              <div className="ui-camera-meta-item"><span>Live Stream Status</span><strong>{camStreaming ? 'Streaming' : 'Standby'}</strong></div>
              <div className="ui-camera-meta-item">
                <span>FEDS Selection</span>
                <strong>
                  {cam.is_feds_selected
                    ? 'FEDS CAMERA — PRIMARY'
                    : (activeBus && !busCameraGroups.hasAdminSelection ? 'FEDS camera has not been selected by Admin.' : 'Standard Assigned Camera')}
                </strong>
              </div>
              <div className="ui-camera-meta-item"><span>Hardware Compatibility</span><strong>{getCompatibilitySummary(cam)}</strong></div>
              <div className="ui-camera-meta-item"><span>Parameter Permissions</span><strong>{editCount > 0 ? `${editCount} Edit · ${viewCount} View` : `${viewCount} View`}</strong></div>
              <div className="ui-camera-meta-item"><span>Telemetry</span><strong className="mono">{cam.stream_health?.capture_fps ?? '-'} fps · {cam.stream_health?.resolution ?? '-'} · {formatHeartbeat(cam.last_heartbeat_at)}</strong></div>
            </div>
          </div>

          <CameraParameterControls
            standalone
            camera={cam}
            parameters={parameters}
            historyRows={historyRows}
            loading={parameterLoading}
            paramStates={paramStates}
            onSliderChange={onSliderChange}
            onToggleChange={onToggleChange}
            onResolutionChange={onResolutionChange}
            onResetOverride={onResetOverride}
            onRetry={onRetryParam}
            offlineNotice={
              camOnline === false
                ? 'Camera is currently offline. Hardware updates are paused until the camera reconnects.'
                : ''
            }
          />
        </div>
      </div>
    </div>
  )
}
