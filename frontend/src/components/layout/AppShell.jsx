import { useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  LogOut,
  Menu,
  Radio,
  X,
} from 'lucide-react'
import { ThemeSwitcher } from '../ui/ThemeSwitcher'
import { Badge } from '../ui/Badge'

export function AppShell({
  brandTitle = 'Camera Control',
  brandSubtitle = 'Operations Console',
  breadcrumb = 'Workspace /',
  pageTitle = 'Overview',
  navItems = [],
  navGroups = null,
  activeSection,
  onNavigate,
  session,
  roleLabel = 'Operator',
  onLogout,
  connectionBadge = null,
  headerActions = null,
  children,
}) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('cc_sidebar_collapsed') === 'true'
    } catch {
      return false
    }
  })
  const [mobileOpen, setMobileOpen] = useState(false)

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem('cc_sidebar_collapsed', String(next))
      } catch {
        // Ignore storage errors
      }
      return next
    })
  }

  function selectNav(id) {
    setMobileOpen(false)
    onNavigate?.(id)
  }

  const initial = (session?.username || 'U')[0].toUpperCase()

  return (
    <div className="admin-layout cc-layout">
      <div
        className={`ui-shell-drawer-backdrop ${mobileOpen ? 'open' : ''}`}
        onClick={() => setMobileOpen(false)}
        aria-hidden="true"
      />

      <aside
        className={`admin-sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="Primary navigation"
      >
        <div className="admin-brand">
          <div className="brand-identity">
            <div className="brand-icon" aria-hidden="true">
              <img src="/logo-mark.png" alt="" className="brand-logo-img" />
            </div>
            <div className="admin-brand-text">
              <h2>{brandTitle}</h2>
              <span>{brandSubtitle}</span>
            </div>
          </div>
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm ui-shell-collapse-btn"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm ui-shell-mobile-toggle"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation menu"
          >
            <X size={16} />
          </button>
        </div>

        <nav className="admin-navigation">
          {(navGroups && navGroups.length > 0
            ? navGroups
            : [{ id: 'navigation', label: 'NAVIGATION', items: navItems }]
          ).map((group, idx) => (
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
                    onClick={() => selectNav(id)}
                  >
                    {IconComp && <IconComp size={16} strokeWidth={1.75} aria-hidden="true" />}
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
            <LogOut size={15} strokeWidth={1.75} aria-hidden="true" />
            <span className="sidebar-logout-label">Logout</span>
          </button>
        </div>
      </aside>

      <main className="admin-main">
        <header className="admin-topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="ui-btn ui-btn-secondary ui-btn-sm ui-shell-mobile-toggle"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={16} />
            </button>
            <div>
              <span className="breadcrumb">{breadcrumb}</span>
              <h1>{pageTitle}</h1>
            </div>
          </div>

          <div className="topbar-right">
            {connectionBadge || (
              <Badge tone="info" icon={Radio}>
                Live Sync
              </Badge>
            )}
            {headerActions}
            <ThemeSwitcher compact />
            <div className="topbar-user">
              <div className="topbar-avatar" aria-hidden="true">{initial}</div>
              <span>{session?.username}</span>
            </div>
          </div>
        </header>

        <section className="admin-content">{children}</section>
      </main>
    </div>
  )
}
