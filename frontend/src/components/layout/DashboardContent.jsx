export function DashboardContent({ children, className = '' }) {
  return (
    <section className={`admin-content ${className}`.trim()}>
      {children}
    </section>
  )
}
