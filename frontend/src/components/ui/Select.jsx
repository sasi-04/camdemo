import { useId } from 'react'

export function Select({
  label,
  id,
  hint,
  error,
  children,
  className = '',
  ...props
}) {
  const generatedId = useId()
  const selectId = id || generatedId

  return (
    <div className={`ui-field ${className}`.trim()}>
      {label && (
        <label className="ui-field-label" htmlFor={selectId}>
          {label}
        </label>
      )}
      <select id={selectId} className="ui-select" {...props}>
        {children}
      </select>
      {hint && !error && <span className="ui-field-hint">{hint}</span>}
      {error && <span className="ui-field-error" role="alert">{error}</span>}
    </div>
  )
}
