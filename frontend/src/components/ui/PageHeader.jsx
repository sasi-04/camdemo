export function PageHeader({ title, subtitle, meta = null, actions = null, className = '' }) {
  return (
    <div className={`ui-page-header ${className}`.trim()}>
      <div className="ui-page-header-copy">
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
        {meta && <div className="ui-page-header-meta">{meta}</div>}
      </div>
      {actions && <div className="ui-page-header-actions">{actions}</div>}
    </div>
  )
}
