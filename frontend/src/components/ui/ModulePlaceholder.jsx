import { Clock, Layers } from 'lucide-react'
import { Badge } from './Badge'
import { PageHeader } from './PageHeader'

/**
 * Honest empty-state placeholder for upcoming fleet architecture modules.
 * Never renders fabricated bus, route, agency, validator, or Jetson records.
 */
export function ModulePlaceholder({
  title,
  subtitle,
  phaseLabel = 'Scheduled for Phase 2',
  icon: Icon = Layers,
  plannedCapabilities = [],
  dependencyNote = null,
}) {
  return (
    <div className="ui-section-stack">
      <PageHeader
        title={title}
        subtitle={subtitle}
        meta={
          <Badge tone="info" icon={Clock}>
            {phaseLabel}
          </Badge>
        }
      />

      <section className="cc-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Icon size={20} strokeWidth={1.65} style={{ color: 'var(--accent-text)', flexShrink: 0 }} aria-hidden="true" />
          <div>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              Module Not Yet Enabled
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>
              No live records exist yet. Database tables and API endpoints for this module will be introduced in Phase 2 after approval.
            </p>
          </div>
        </div>

        {plannedCapabilities.length > 0 && (
          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
              Planned Scope
            </h4>
            <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.7 }}>
              {plannedCapabilities.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}

        {dependencyNote && (
          <div className="ui-banner ui-banner-info" role="status">
            <span>{dependencyNote}</span>
          </div>
        )}
      </section>
    </div>
  )
}
