export function Badge({ tone = 'neutral', icon: Icon = null, children, className = '' }) {
  const toneClass = tone === 'neutral' ? '' : `ui-badge-${tone}`
  return (
    <span className={`ui-badge ${toneClass} ${className}`.trim()}>
      {Icon && <Icon size={12} strokeWidth={2} aria-hidden="true" />}
      <span>{children}</span>
    </span>
  )
}
