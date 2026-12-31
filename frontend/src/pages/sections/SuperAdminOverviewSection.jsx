import { useCallback, useEffect, useRef, useState } from 'react'
import { wsService } from '../../services/wsService'
import { AlertTriangle, Bus, Camera, Cpu, RefreshCw, Route, ScanEye, ShieldCheck, Users, Wifi } from 'lucide-react'
import { Badge, Button, DataTable, EmptyState, ErrorState, LoadingState, MetricCard, SectionHeading } from '../../components/ui'
import { getSuperAdminDashboard } from '../../services/apiService'
import { usePreferences } from '../../context/PreferencesContext'
import { OverviewSection } from './OverviewSection'

/**
 * Super Admin Platform & Fleet Dashboard.
 * Combines live fleet governance KPIs (routes, buses, validators, Jetsons,
 * FEDS selections, Admins/Inspectors, attention panels, recent audit trail)
 * with the existing live camera preview & system health overview.
 */
export function SuperAdminOverviewSection(props) {
  const { onNavigate } = props
  const { formatTimestamp } = usePreferences()
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const summarySeqRef = useRef(0)

  const fetchSummary = useCallback(async ({ silent = false } = {}) => {
    const seq = ++summarySeqRef.current
    if (!silent) setLoading(true)
    try {
      const data = await getSuperAdminDashboard()
      if (seq !== summarySeqRef.current) return
      setSummary(data)
      setError('')
    } catch (err) {
      if (seq !== summarySeqRef.current) return
      if (!silent) setError(err?.message || 'Unable to load fleet dashboard metrics.')
    } finally {
      if (seq === summarySeqRef.current && !silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchSummary({ silent: false })
    let timer = null
    const schedule = () => {
      if (timer) return
      timer = window.setTimeout(() => {
        timer = null
        void fetchSummary({ silent: true })
      }, 300)
    }
    const unsub = wsService.subscribe((envelope) => {
      const ev = envelope?.event || ''
      if (
        ev === 'ws.reconnected' ||
        ev.startsWith('route.') ||
        ev.startsWith('bus.') ||
        ev.startsWith('validator.') ||
        ev.startsWith('jetson.') ||
        ev.startsWith('camera.') ||
        ev.startsWith('feds.') ||
        ev.startsWith('user.') ||
        ev.startsWith('inspector.')
      ) {
        schedule()
      }
    })
    return () => {
      if (timer) window.clearTimeout(timer)
      unsub()
    }
  }, [fetchSummary])

  const m = summary?.metrics || {}
  const fleetCards = [
    { label: 'Total Buses', value: m.total_buses ?? 0, icon: Bus, nav: 'buses' },
    { label: 'Ready / Active Buses', value: `${m.ready_buses ?? 0} / ${m.active_buses ?? 0}`, icon: ShieldCheck, tone: (m.ready_buses ?? 0) + (m.active_buses ?? 0) > 0 ? 'success' : 'default', nav: 'buses' },
    { label: 'Configuring Buses', value: m.configuring_buses ?? 0, icon: Bus, tone: (m.configuring_buses ?? 0) > 0 ? 'warning' : 'default', nav: 'buses' },
    { label: 'Routes (Active / Total)', value: `${m.active_routes ?? 0} / ${m.total_routes ?? 0}`, icon: Route, nav: 'routes' },
    { label: 'Validators (Active / Total)', value: `${m.active_validators ?? 0} / ${m.total_validators ?? 0}`, icon: Wifi, nav: 'validators' },
    { label: 'Jetson Devices (Active / Total)', value: `${m.active_jetson_devices ?? 0} / ${m.total_jetson_devices ?? 0}`, icon: Cpu, nav: 'jetsons' },
  ]
  const cameraAndAccountCards = [
    { label: 'Registered Cameras', value: m.total_cameras ?? 0, icon: Camera, nav: 'cameras' },
    { label: 'Online / Offline Cameras', value: `${m.online_cameras ?? 0} / ${m.offline_cameras ?? 0}`, icon: Camera, tone: (m.online_cameras ?? 0) > 0 ? 'success' : ((m.offline_cameras ?? 0) > 0 ? 'warning' : 'default'), nav: 'live-cameras' },
    { label: 'Verified Cameras', value: m.verified_cameras ?? 0, icon: ShieldCheck, nav: 'cameras' },
    { label: 'FEDS Selected Cameras', value: m.feds_selected_cameras ?? 0, icon: ScanEye, tone: (m.feds_selected_cameras ?? 0) > 0 ? 'success' : 'default', nav: 'feds-selections' },
    { label: 'Active Admins', value: m.total_admins ?? 0, icon: Users, nav: 'users' },
    { label: 'Total Inspectors', value: m.total_inspectors ?? 0, icon: Users, nav: 'users-cameras' },
  ]

  return (
    <div className="ui-section-stack">
      <OverviewSection
        {...props}
        onRefresh={() => {
          props.onRefresh?.()
          void fetchSummary({ silent: false })
        }}
      />

      <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <SectionHeading
          title="Fleet Governance Overview"
          subtitle="Live database statistics organized into Fleet & Devices and Cameras & Governance."
          action={
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Button variant="secondary" size="sm" onClick={() => onNavigate?.('connectivity')}>
                Connectivity &amp; Tunnel
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void fetchSummary({ silent: false })}>
                <RefreshCw size={13} aria-hidden="true" />
                <span>Refresh Fleet</span>
              </Button>
            </div>
          }
        />

        {error && <ErrorState title="Fleet metrics unavailable" description={error} />}
        {loading && !summary ? (
          <LoadingState message="Loading live fleet metrics..." />
        ) : summary ? (
          <>
            <div>
              <small style={{ display: 'block', marginBottom: 8, color: 'var(--text-muted)', fontWeight: 600, letterSpacing: '0.04em' }}>
                FLEET &amp; DEVICES
              </small>
              <div className="ui-kpi-grid">
                {fleetCards.map((card) => (
                  <button key={card.label} type="button" className="ui-kpi-link" onClick={() => onNavigate?.(card.nav)}>
                    <MetricCard label={card.label} value={card.value} icon={card.icon} tone={card.tone || 'default'} />
                  </button>
                ))}
              </div>
            </div>
            <div>
              <small style={{ display: 'block', marginBottom: 8, color: 'var(--text-muted)', fontWeight: 600, letterSpacing: '0.04em' }}>
                CAMERAS &amp; GOVERNANCE
              </small>
              <div className="ui-kpi-grid">
                {cameraAndAccountCards.map((card) => (
                  <button key={card.label} type="button" className="ui-kpi-link" onClick={() => onNavigate?.(card.nav)}>
                    <MetricCard label={card.label} value={card.value} icon={card.icon} tone={card.tone || 'default'} />
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : null}
      </section>

      {summary && (
        <div className="ui-overview-grid-bottom">
          <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <SectionHeading
              title="Buses Requiring Attention"
              subtitle="Active or configuring buses missing required route, device, camera or FEDS selection setup."
              action={<Button variant="ghost" size="sm" onClick={() => onNavigate?.('buses')}>Open Buses</Button>}
            />
            {(summary.buses_requiring_attention || []).length === 0 ? (
              <EmptyState title="No buses missing configuration" description="All registered buses meet readiness requirements." />
            ) : (
              <DataTable
                columns={[
                  { key: 'bus_id', header: 'Bus ID', mono: true },
                  { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'configuring' ? 'warning' : 'error'}>{r.status}</Badge> },
                  { key: 'missing', header: 'Missing Requirements', render: (r) => (r.missing || []).join(', ') },
                ]}
                rows={summary.buses_requiring_attention}
              />
            )}
          </section>

          <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <SectionHeading
              title="Device & Camera Connectivity Issues"
              subtitle="Active validators, Jetsons or cameras reporting offline or error states."
            />
            {(summary.device_connection_issues || []).length === 0 && (summary.camera_connectivity_issues || []).length === 0 ? (
              <EmptyState title="No connectivity faults detected" description="All active devices and cameras report normal status." />
            ) : (
              <div className="ui-status-list">
                {(summary.device_connection_issues || []).map((d) => (
                  <div className="ui-status-row" key={`${d.device_type}-${d.id}`}>
                    <div className="ui-status-row-info">
                      <strong>{d.device_type.toUpperCase()} {d.identifier}</strong>
                      <small>Bus: {d.bus_id || 'Unassigned'}</small>
                    </div>
                    <Badge tone="warning" icon={AlertTriangle}>{d.status}</Badge>
                  </div>
                ))}
                {(summary.camera_connectivity_issues || []).map((c) => (
                  <div className="ui-status-row" key={`cam-${c.id}`}>
                    <div className="ui-status-row-info">
                      <strong>{c.camera_name}</strong>
                      <small>Bus: {c.bus_id || 'Unassigned'} · {c.last_error || c.lifecycle_status}</small>
                    </div>
                    <Badge tone="error" icon={AlertTriangle}>{c.lifecycle_status}</Badge>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {summary && (
        <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionHeading
            title="Recent Platform Activity"
            subtitle="Latest immutable audit log entries across fleet, cameras, parameters and accounts."
            action={<Button variant="ghost" size="sm" onClick={() => onNavigate?.('audit-logs')}>View Audit Logs</Button>}
          />
          <DataTable
            columns={[
              { key: 'action', header: 'Action', mono: true },
              { key: 'actor_username', header: 'Actor', render: (r) => r.actor_username || '-' },
              { key: 'created_at', header: 'Timestamp', render: (r) => formatTimestamp(r.created_at) },
            ]}
            rows={summary.recent_activity || []}
            emptyTitle="No recorded platform activity yet"
          />
        </section>
      )}
    </div>
  )
}
