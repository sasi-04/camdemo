/**
 * Unified FEDS Console brand component.
 * - compact: square shield/bus/camera emblem only (sidebar icon, collapsed rail).
 * - variant="lockup": emblem paired with crisp FEDS Console typography (login, headers).
 * - variant="full": full artwork image (only for large dedicated presentation surfaces).
 */
export function BrandLogo({
  compact = false,
  variant = null,
  title = 'FEDS Console',
  subtitle = 'Fare Evasion Detection System',
  size = 'md',
  className = '',
}) {
  const mode = variant || (compact ? 'mark' : 'lockup')

  if (mode === 'full') {
    return (
      <img
        src="/logo.png"
        alt="Fare Evasion Detection System"
        className={`brand-logo-full ${className}`.trim()}
      />
    )
  }

  if (mode === 'mark') {
    return (
      <img
        src="/logo-mark.png"
        alt="Fare Evasion Detection System"
        className={`brand-logo-mark ${className}`.trim()}
      />
    )
  }

  return (
    <div className={`brand-lockup brand-lockup-${size} ${className}`.trim()}>
      <div className="brand-lockup-emblem">
        <img
          src="/logo-mark.png"
          alt="Fare Evasion Detection System"
          className="brand-logo-mark"
        />
      </div>
      <div className="brand-lockup-text">
        <span className="brand-lockup-title">{title}</span>
        {subtitle && <span className="brand-lockup-subtitle">{subtitle}</span>}
      </div>
    </div>
  )
}
