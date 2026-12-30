import { ChevronLeft, ChevronRight, LogOut, X } from 'lucide-react'
import { BrandLogo } from '../ui/BrandLogo'

export function DashboardSidebar({
  brandTitle = 'FEDS Console',
  brandSubtitle = 'Operations Console',
  navGroups = null,
  navItems = [],
  activeSection,
  onNavigate,
  collapsed = false,
  mobileOpen = false,
  onToggleCollapse,
  onCloseMobile,
  session,
  roleLabel = 'Operator',
  onLogout,
}) {
  const initial = (session?.username || 'U')[0].toUpperCase()
  const groups =
    navGroups && navGroups.length > 0
      ? navGroups
      : [{ id: 'navigation', label: 'NAVIGATION', items: navItems }]

  return (
    <aside
      className={`admin-sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
      aria-label="Primary navigation"
    >
      <div className="admin-brand">
        <div className="brand-identity">
          {collapsed && !mobileOpen ? (
            <div className="brand-icon">
              <BrandLogo compact />
            </div>
          ) : (
            <div className="brand-wordmark-expanded">
              <BrandLogo
                variant="lockup"
                size="sm"
                title={brandTitle}
                subtitle={brandSubtitle}
              />
            </div>
          )}
        </div>
        <button
          type="button"
          className="ui-btn ui-btn-ghost ui-btn-sm ui-shell-collapse-btn"
          onClick={onToggleCollapse}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-ghost ui-btn-sm ui-shell-mobile-toggle"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
        >
          <X size={16} />
        </button>
      </div>

      <nav className="admin-navigation">
        {groups.map((group, idx) => (
          <div
            key={group.id || group.label}
            className="sidebar-nav-group"
            role="group"
            aria-labelledby={`nav-group-${group.id || idx}`}
          >
            {idx > 0 && <div className="sidebar-group-divider" aria-hidden="true" />}
            <div
              id={`nav-group-${group.id || idx}`}
              className="sidebar-label sidebar-group-label"
            >
              {group.label}
            </div>
            {group.items.map(([id, label, IconComp]) => {
              const active = activeSection === id
              return (
                <button
                  key={id}
                  type="button"
                  className={active ? 'nav-item active' : 'nav-item'}
                  aria-current={active ? 'page' : undefined}
                  title={collapsed ? label : undefined}
                  onClick={() => onNavigate?.(id)}
                >
                  {IconComp && <IconComp size={16} strokeWidth={1.65} aria-hidden="true" />}
                  <span className="nav-item-label">{label}</span>
                </button>
              )
            })}
          </div>
        ))}
      </nav>

      <div className="sidebar-bottom">
        <div
          className="admin-profile"
          title={collapsed ? `${session?.username || ''} (${roleLabel})`.trim() : undefined}
        >
          <div className="profile-avatar" aria-hidden="true">{initial}</div>
          <div className="admin-profile-text">
            <strong>{session?.username}</strong>
            <span>{roleLabel}</span>
          </div>
        </div>

        <button
          type="button"
          className="sidebar-logout"
          onClick={onLogout}
          aria-label="Logout"
          title={collapsed ? 'Logout' : undefined}
        >
          <LogOut size={15} strokeWidth={1.65} aria-hidden="true" />
          <span className="sidebar-logout-label">Logout</span>
        </button>
      </div>
    </aside>
  )
}
