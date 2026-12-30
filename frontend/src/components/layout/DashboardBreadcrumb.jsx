export function DashboardBreadcrumb({ section = '', group = null, rootLabel = 'FEDS Console' }) {
  const parts = [rootLabel]
  if (group) parts.push(group)
  if (section) parts.push(section)
  return (
    <span className="breadcrumb" aria-label="Breadcrumb">
      {parts.join(' / ')}
    </span>
  )
}
