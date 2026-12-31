import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Bus, Camera, Cpu, LayoutDashboard, Route } from 'lucide-react'
import { DashboardSidebar } from '../components/layout/DashboardSidebar'
import {
  FilterToolbar,
  PaginationBar,
  PermissionBadge,
  TabBar,
} from '../components/ui'

describe('Phase 1 Shared Design System Foundation', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('TabBar handles selection, counts, disabled tabs, and arrow/Home/End keyboard navigation', () => {
    const onChange = vi.fn()
    const items = [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard },
      { id: 'cameras', label: 'Cameras', icon: Camera, count: 4 },
      { id: 'locked', label: 'Locked', disabled: true },
      { id: 'jetsons', label: 'Jetsons', icon: Cpu },
    ]
    render(<TabBar items={items} activeId="overview" onChange={onChange} variant="pills" />)

    const camTab = screen.getByRole('tab', { name: /Cameras/i })
    expect(screen.getByText('4')).toBeInTheDocument()
    fireEvent.click(camTab)
    expect(onChange).toHaveBeenCalledWith('cameras')

    // ArrowRight skips disabled tab and moves from overview -> cameras
    fireEvent.keyDown(screen.getByRole('tab', { name: /Overview/i }), { key: 'ArrowRight' })
    expect(onChange).toHaveBeenLastCalledWith('cameras')

    fireEvent.keyDown(screen.getByRole('tab', { name: /Overview/i }), { key: 'End' })
    expect(onChange).toHaveBeenLastCalledWith('jetsons')

    fireEvent.keyDown(screen.getByRole('tab', { name: /Jetsons/i }), { key: 'Home' })
    expect(onChange).toHaveBeenLastCalledWith('overview')

    expect(screen.getByRole('tab', { name: /Locked/i })).toBeDisabled()
  })

  it('FilterToolbar handles search input, active filter count, reset, and summary text', () => {
    const onSearch = vi.fn()
    const onReset = vi.fn()
    render(
      <FilterToolbar
        searchValue="BUS-01"
        onSearchChange={onSearch}
        searchLabel="Search buses"
        searchPlaceholder="Bus ID..."
        activeFilterCount={2}
        onResetFilters={onReset}
        summaryText="3 matching"
      />,
    )

    fireEvent.change(screen.getByLabelText('Search buses'), { target: { value: 'BUS-02' } })
    expect(onSearch).toHaveBeenCalledWith('BUS-02')
    expect(screen.getByText('3 matching')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Clear \(2\)/i }))
    expect(onReset).toHaveBeenCalledTimes(1)
  })

  it('PaginationBar enforces boundaries, calculates range, and handles rows-per-page changes', () => {
    const onPageChange = vi.fn()
    const onPageSizeChange = vi.fn()
    const { rerender } = render(
      <PaginationBar
        page={1}
        pageSize={25}
        total={60}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />,
    )

    expect(screen.getByText(/Showing 1–25 of 60/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Previous page/i })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /Next page/i }))
    expect(onPageChange).toHaveBeenCalledWith(2)

    fireEvent.change(screen.getByLabelText('Rows per page'), { target: { value: '50' } })
    expect(onPageSizeChange).toHaveBeenCalledWith(50)

    rerender(
      <PaginationBar page={3} pageSize={25} total={60} onPageChange={onPageChange} />,
    )
    expect(screen.getByText(/Showing 51–60 of 60/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Next page/i })).toBeDisabled()

    rerender(<PaginationBar page={1} pageSize={25} total={0} onPageChange={onPageChange} />)
    expect(screen.getByText('No records')).toBeInTheDocument()
  })

  it('PermissionBadge renders standardized semantic labels', () => {
    render(
      <div>
        <PermissionBadge level="no_access" />
        <PermissionBadge level="view" />
        <PermissionBadge level="edit" />
        <PermissionBadge level="admin" />
        <PermissionBadge level="super_admin" />
      </div>,
    )
    expect(screen.getByText('No Access')).toBeInTheDocument()
    expect(screen.getByText('View Only')).toBeInTheDocument()
    expect(screen.getByText('Edit')).toBeInTheDocument()
    expect(screen.getByText('Admin')).toBeInTheDocument()
    expect(screen.getByText('Super Admin')).toBeInTheDocument()
  })

  it('DashboardSidebar collapses inactive groups, persists state, and auto-expands the active group', () => {
    const groups = [
      { id: 'overview-grp', label: 'DASHBOARD', items: [['overview', 'Overview', LayoutDashboard]] },
      {
        id: 'fleet-grp',
        label: 'FLEET',
        items: [
          ['routes', 'Routes', Route],
          ['buses', 'Buses', Bus],
        ],
      },
    ]

    const { rerender } = render(
      <DashboardSidebar
        navGroups={groups}
        activeSection="overview"
        onNavigate={vi.fn()}
        session={{ username: 'superadmin' }}
        roleLabel="Super Admin"
        onLogout={vi.fn()}
      />,
    )

    const toggle = screen.getByRole('button', { name: /FLEET/i })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(JSON.parse(window.localStorage.getItem('feds.sidebar.collapsedGroups'))).toContain('fleet-grp')

    // Navigating into a collapsed group MUST automatically expose its links.
    rerender(
      <DashboardSidebar
        navGroups={groups}
        activeSection="buses"
        onNavigate={vi.fn()}
        session={{ username: 'superadmin' }}
        roleLabel="Super Admin"
        onLogout={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: /FLEET/i })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Buses' })).toBeVisible()
  })
})
