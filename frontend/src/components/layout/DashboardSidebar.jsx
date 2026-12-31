import { useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, LogOut, X } from 'lucide-react'
import { BrandLogo } from '../ui/BrandLogo'

const COLLAPSED_GROUPS_KEY = 'feds.sidebar.collapsedGroups'

function readStoredCollapsedGroups(defaultCollapsedIds = []) {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_GROUPS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return new Set(parsed.map(String))
    }
  } catch {
    // Ignore storage access errors in restricted browsers.
  }
  return new Set(defaultCollapsedIds.map(String))
}

function writeStoredCollapsedGroups(set) {
  try {
    window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(Array.from(set)))
  } catch {
    // Ignore storage access errors in restricted browsers.
  }
}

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
  collapsibleGroups = true,
  defaultCollapsedGroupIds = [],
}) {
  const [collapsedGroups, setCollapsedGroups] = useState(() =>
    readStoredCollapsedGroups(defaultCollapsedGroupIds),
  )
  const initial = (session?.username || 'U')[0].toUpperCase()
  const groups =
    navGroups && navGroups.length > 0
      ? navGroups
      : [{ id: 'navigation', label: 'NAVIGATION', items: navItems }]

  function toggleGroup(groupId) {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      writeStoredCollapsedGroups(next)
      return next
    })
  }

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
        {groups.map((group, idx) => {
          const groupId = String(group.id || group.label || idx)
          const listId = `nav-group-items-${groupId}`
          const labelId = `nav-group-${groupId}`
          const hasActiveChild = group.items.some(([id]) => id === activeSection)
          // Never hide the active route's group, and show icons normally in icon-rail mode.
          const isGroupCollapsed =
            collapsibleGroups &&
            !collapsed &&
            !hasActiveChild &&
            collapsedGroups.has(groupId) &&
            group.items.length > 1

          return (
            <div
              key={groupId}
              className={`sidebar-nav-group ${isGroupCollapsed ? 'is-collapsed' : ''}`.trim()}
              role="group"
              aria-labelledby={labelId}
            >
              {idx > 0 && <div className="sidebar-group-divider" aria-hidden="true" />}
              {collapsibleGroups && group.items.length > 1 ? (
                <button
                  type="button"
                  id={labelId}
                  className="sidebar-label sidebar-group-label sidebar-group-toggle"
                  aria-expanded={!isGroupCollapsed}
                  aria-controls={listId}
                  disabled={hasActiveChild}
                  onClick={() => toggleGroup(groupId)}
                >
                  <span>{group.label}</span>
                  <ChevronDown
                    size={12}
                    strokeWidth={2}
                    className={`sidebar-group-chevron ${isGroupCollapsed ? 'is-rotated' : ''}`.trim()}
                    aria-hidden="true"
                  />
                </button>
              ) : (
                <div id={labelId} className="sidebar-label sidebar-group-label">
                  {group.label}
                </div>
              )}
              <div id={listId} className="sidebar-group-items" hidden={isGroupCollapsed}>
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
            </div>
          )
        })}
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
