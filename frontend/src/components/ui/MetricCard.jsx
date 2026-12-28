export function MetricCard({
  label,
  value,
  sublabel = null,
  tone = 'default',
  icon: Icon = null,
  className = '',
}) {
  const toneClass = tone && tone !== 'default' ? `ui-metric-card-${tone}` : ''
  return (
    <article className={`ui-metric-card ${toneClass} ${className}`.trim()}>
      <div className="ui-metric-head">
        <span>{label}</span>
        {Icon && <Icon size={14} strokeWidth={1.65} aria-hidden="true" />}
      </div>
      <strong className="ui-metric-value">{value}</strong>
      {sublabel && <small className="ui-metric-sub">{sublabel}</small>}
    </article>
  )
}
