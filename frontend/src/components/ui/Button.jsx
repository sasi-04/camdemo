export function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  loading = false,
  disabled = false,
  className = '',
  children,
  ...props
}) {
  const sizeClass = size === 'sm' ? 'ui-btn-sm' : ''
  return (
    <button
      type={type}
      className={`ui-btn ui-btn-${variant} ${sizeClass} ${className}`.trim()}
      disabled={disabled || loading}
      {...props}
    >
      {children}
    </button>
  )
}
