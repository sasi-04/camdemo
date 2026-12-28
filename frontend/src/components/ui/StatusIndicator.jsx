export function StatusIndicator({ tone = 'neutral', label, className = '' }) {
  return (
    <span className={`ui-status-indicator ui-status-${tone} ${className}`.trim()}>
      <span className="ui-status-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}
