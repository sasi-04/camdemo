import { Menu } from 'lucide-react'
import { StatusIndicator } from '../ui/StatusIndicator'
import { ThemeSwitcher } from '../ui/ThemeSwitcher'
import { DashboardBreadcrumb } from './DashboardBreadcrumb'

export function DashboardHeader({
  breadcrumb = 'FEDS Console /',
  breadcrumbGroup = null,
  breadcrumbSection = '',
  pageTitle = 'Overview',
  connectionBadge = null,
  headerActions = null,
  mobileOpen = false,
  onOpenMobile,
  session,
}) {
  const initial = (session?.username || 'U')[0].toUpperCase()
  const useStructuredBreadcrumb = Boolean(breadcrumbGroup || breadcrumbSection)

  return (
    <header className="admin-topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="ui-btn ui-btn-secondary ui-btn-sm ui-shell-mobile-toggle"
          onClick={onOpenMobile}
          aria-label="Open navigation menu"
          aria-expanded={mobileOpen}
        >
          <Menu size={16} />
        </button>
        <div>
          {useStructuredBreadcrumb ? (
            <DashboardBreadcrumb
              rootLabel={breadcrumb.replace(/\s*\/\s*$/, '')}
              group={breadcrumbGroup}
              section={breadcrumbSection}
            />
          ) : (
            <span className="breadcrumb">{breadcrumb}</span>
          )}
          <h1>{pageTitle}</h1>
        </div>
      </div>

      <div className="topbar-right">
        {connectionBadge || <StatusIndicator tone="info" label="Live Sync" />}
        {headerActions}
        <ThemeSwitcher compact />
        <div className="topbar-user">
          <div className="topbar-avatar" aria-hidden="true">{initial}</div>
          <span>{session?.username}</span>
        </div>
      </div>
    </header>
  )
}
