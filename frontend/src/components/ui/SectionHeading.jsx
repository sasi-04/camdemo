export function SectionHeading({ title, subtitle, action = null, className = '' }) {
  return (
    <div className={`ui-section-heading ${className}`.trim()}>
      <div>
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {action && <div className="ui-section-heading-action">{action}</div>}
    </div>
  )
}
