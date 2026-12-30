import { Badge } from './Badge'

/**
 * Reusable honest subsystem connectivity card separating label, status badge,
 * and concise diagnostic lines (never merges partial health into a green badge).
 */
export function ConnectionStatus({ icon: Icon, title, tone = 'neutral', statusLabel, details = [] }) {
  return (
    <div
      style={{
        padding: 12,
        borderRadius: 8,
        border: '1px solid var(--border-subtle, rgba(148,163,184,0.25))',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          {Icon && <Icon size={14} aria-hidden="true" />}
          <span>{title}</span>
        </strong>
        <Badge tone={tone}>{statusLabel}</Badge>
      </div>
      {details.filter(Boolean).map((line, idx) => (
        <small key={idx} style={{ fontSize: 12, color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
          {line}
        </small>
      ))}
    </div>
  )
}
