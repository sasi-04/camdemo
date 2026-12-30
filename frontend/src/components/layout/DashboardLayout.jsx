import { useEffect, useState } from 'react'
import { DashboardSidebar } from './DashboardSidebar'
import { DashboardHeader } from './DashboardHeader'
import { DashboardContent } from './DashboardContent'

export function DashboardLayout({
  brandTitle = 'FEDS Console',
  brandSubtitle = 'Operations Console',
  breadcrumb = 'FEDS Console /',
  breadcrumbGroup = null,
  breadcrumbSection = '',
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

  useEffect(() => {
    if (!mobileOpen) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setMobileOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen])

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

  return (
    <div className="admin-layout cc-layout">
      <div
        className={`ui-shell-drawer-backdrop ${mobileOpen ? 'open' : ''}`}
        onClick={() => setMobileOpen(false)}
        aria-hidden="true"
      />

      <DashboardSidebar
        brandTitle={brandTitle}
        brandSubtitle={brandSubtitle}
        navGroups={navGroups}
        navItems={navItems}
        activeSection={activeSection}
        onNavigate={selectNav}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onToggleCollapse={toggleCollapsed}
        onCloseMobile={() => setMobileOpen(false)}
        session={session}
        roleLabel={roleLabel}
        onLogout={onLogout}
      />

      <main className="admin-main">
        <DashboardHeader
          breadcrumb={breadcrumb}
          breadcrumbGroup={breadcrumbGroup}
          breadcrumbSection={breadcrumbSection}
          pageTitle={pageTitle}
          connectionBadge={connectionBadge}
          headerActions={headerActions}
          mobileOpen={mobileOpen}
          onOpenMobile={() => setMobileOpen(true)}
          session={session}
        />

        <DashboardContent>{children}</DashboardContent>
      </main>
    </div>
  )
}
