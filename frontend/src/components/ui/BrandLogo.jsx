export function BrandLogo({ compact = false, className = '' }) {
  if (compact) {
    return (
      <img
        src="/logo-mark.png"
        alt="Fare Evasion Detection System"
        className={`brand-logo-mark ${className}`.trim()}
      />
    )
  }
  return (
    <img
      src="/logo.png"
      alt="Fare Evasion Detection System"
      className={`brand-logo-full ${className}`.trim()}
    />
  )
}
