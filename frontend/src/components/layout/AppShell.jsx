import { DashboardLayout } from './DashboardLayout'

/**
 * Backward-compatible shell wrapper used by UserDashboard and existing callers.
 */
export function AppShell({
  brandTitle = 'FEDS Console',
  brandSubtitle = 'Operations Console',
  ...rest
}) {
  return (
    <DashboardLayout
      brandTitle={brandTitle}
      brandSubtitle={brandSubtitle}
      {...rest}
    />
  )
}
