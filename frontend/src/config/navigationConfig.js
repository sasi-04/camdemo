import {
  Activity,
  Bus,
  Camera,
  FileBarChart2,
  LayoutDashboard,
  ScanEye,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react'

/**
 * Independent role navigation definitions for Super Admin and Admin dashboards.
 * Keeps existing section IDs and group names stable for backward compatibility
 * while isolating platform-owner fleet master governance from operational Admin views.
 */
export const SUPER_ADMIN_ONLY_SECTIONS = new Set([
  'access-policies',
  'routes',
  'buses',
  'validators',
  'jetsons',
  'feds-selections',
  'inspector-assignments',
  'audit-logs',
  // Legacy Phase 1B alias paths remain restricted to Super Admin
  'agencies-routes',
  'devices',
])

export const ADMIN_ONLY_SECTIONS = new Set([
  'bus-routes',
  'admin-routes',
  'admin-validators',
  'admin-jetsons',
  'admin-feds-selections',
  'parameter-updates',
  'admin-inspector-assignments',
])

export const SECTION_URL_ALIASES = {
  'platform-overview': 'overview',
  'operational-overview': 'overview',
  'agencies-routes': 'routes',
  'route-master': 'routes',
  'devices': 'jetsons',
  'jetson-devices': 'jetsons',
  'validator-management': 'validators',
  'feds-selection': 'feds-selections',
  'admin-management': 'users',
  'inspector-management': 'users',
  'global-parameters': 'parameter-library',
  'system-health': 'system-monitoring',
  'platform-settings': 'settings',
  'reports-audit': 'reports',
  'live-camera-status': 'live-cameras',
  'queue-monitoring': 'queue-monitor',
  'cloudflare': 'connectivity',
  'cloudflare-connectivity': 'connectivity',
}

export const SUPER_ADMIN_NAV_GROUPS = [
  {
    id: 'platform',
    label: 'PLATFORM',
    items: [
      ['overview', 'Overview', LayoutDashboard],
    ],
  },
  {
    id: 'fleet-cameras',
    label: 'FLEET & CAMERAS',
    items: [
      ['fleet', 'Fleet Management', Bus],
      ['cameras', 'Camera Management', Camera],
      ['feds', 'FEDS Configuration', ScanEye],
    ],
  },
  {
    id: 'governance-ops',
    label: 'GOVERNANCE & OPERATIONS',
    items: [
      ['users', 'User Management', Users],
      ['access', 'Access Management', ShieldCheck],
      ['operations', 'System Operations', Activity],
      ['reports', 'Reports & Audit', FileBarChart2],
      ['settings', 'System Settings', Settings],
    ],
  },
]

/**
 * Maps every canonical and legacy Super Admin route ID to its
 * consolidated destination section + active hub tab (zero broken bookmarks).
 */
export const SUPER_ADMIN_ROUTE_MAP = {
  overview: { section: 'overview', tab: null },
  'platform-overview': { section: 'overview', tab: null },
  fleet: { section: 'fleet', tab: 'routes' },
  routes: { section: 'fleet', tab: 'routes' },
  'agencies-routes': { section: 'fleet', tab: 'routes' },
  'route-master': { section: 'fleet', tab: 'routes' },
  buses: { section: 'fleet', tab: 'buses' },
  validators: { section: 'fleet', tab: 'validators' },
  'validator-management': { section: 'fleet', tab: 'validators' },
  jetsons: { section: 'fleet', tab: 'jetsons' },
  devices: { section: 'fleet', tab: 'jetsons' },
  'jetson-devices': { section: 'fleet', tab: 'jetsons' },
  cameras: { section: 'cameras', tab: 'registered' },
  'live-cameras': { section: 'cameras', tab: 'live' },
  'live-camera-status': { section: 'cameras', tab: 'live' },
  feds: { section: 'feds', tab: 'selection' },
  'feds-selections': { section: 'feds', tab: 'selection' },
  'feds-selection': { section: 'feds', tab: 'selection' },
  'parameter-library': { section: 'feds', tab: 'library' },
  'global-parameters': { section: 'feds', tab: 'library' },
  'parameter-allocation': { section: 'feds', tab: 'allocation' },
  configuration: { section: 'feds', tab: 'values' },
  users: { section: 'users', tab: null },
  'admin-management': { section: 'users', tab: null },
  'inspector-management': { section: 'users', tab: null },
  access: { section: 'access', tab: 'hierarchy' },
  'users-cameras': { section: 'access', tab: 'hierarchy' },
  'inspector-assignments': { section: 'access', tab: 'overview' },
  'user-permissions': { section: 'access', tab: 'permissions' },
  'access-policies': { section: 'access', tab: 'policies' },
  operations: { section: 'operations', tab: 'health' },
  'system-monitoring': { section: 'operations', tab: 'health' },
  'system-health': { section: 'operations', tab: 'health' },
  'queue-monitor': { section: 'operations', tab: 'queue' },
  'queue-monitoring': { section: 'operations', tab: 'queue' },
  'passenger-validation': { section: 'operations', tab: 'validations' },
  alerts: { section: 'operations', tab: 'alerts' },
  connectivity: { section: 'operations', tab: 'diagnostics' },
  cloudflare: { section: 'operations', tab: 'diagnostics' },
  'cloudflare-connectivity': { section: 'operations', tab: 'diagnostics' },
  'message-explorer': { section: 'operations', tab: 'messages' },
  reports: { section: 'reports', tab: 'reports' },
  'reports-audit': { section: 'reports', tab: 'reports' },
  'audit-logs': { section: 'reports', tab: 'audit' },
  settings: { section: 'settings', tab: null },
  'platform-settings': { section: 'settings', tab: null },
}

export function resolveSuperAdminRoute(pathname = window.location.pathname, search = window.location.search) {
  const raw = String(pathname || '').replace(/^\/+|\/+$/g, '').toLowerCase()
  const params = new URLSearchParams(search || '')
  const explicitTab = params.get('tab')
  if (!raw) return { section: 'overview', tab: null, forbidden: false }
  if (ADMIN_ONLY_SECTIONS.has(raw)) {
    return { section: raw, tab: null, forbidden: true }
  }
  const mapped = SUPER_ADMIN_ROUTE_MAP[raw]
  if (mapped) {
    return {
      section: mapped.section,
      tab: explicitTab || mapped.tab,
      forbidden: false,
    }
  }
  return { section: 'overview', tab: null, forbidden: false }
}

export const ADMIN_NAV_GROUPS = [
  {
    id: 'operations',
    label: 'OPERATIONS',
    items: [
      ['overview', 'Overview', LayoutDashboard],
    ],
  },
  {
    id: 'fleet-cameras',
    label: 'FLEET & CAMERAS',
    items: [
      ['fleet', 'Fleet Management', Bus],
      ['cameras', 'Camera Management', Camera],
      ['feds', 'FEDS Operations', ScanEye],
    ],
  },
  {
    id: 'team-monitoring',
    label: 'TEAM & MONITORING',
    items: [
      ['users', 'Inspector Management', Users],
      ['access', 'Assignments', ShieldCheck],
      ['monitoring', 'Monitoring', Activity],
      ['reports', 'Reports', FileBarChart2],
    ],
  },
]

/**
 * Maps every canonical and legacy Admin route ID to its consolidated
 * destination section + active hub tab (zero broken bookmarks, strict RBAC).
 */
export const ADMIN_ROUTE_MAP = {
  overview: { section: 'overview', tab: null },
  'operational-overview': { section: 'overview', tab: null },
  fleet: { section: 'fleet', tab: 'buses' },
  'bus-routes': { section: 'fleet', tab: 'buses' },
  'admin-routes': { section: 'fleet', tab: 'routes' },
  'admin-validators': { section: 'fleet', tab: 'validators' },
  'admin-jetsons': { section: 'fleet', tab: 'jetsons' },
  cameras: { section: 'cameras', tab: 'registered' },
  'live-cameras': { section: 'cameras', tab: 'live' },
  'live-camera-status': { section: 'cameras', tab: 'live' },
  feds: { section: 'feds', tab: 'selection' },
  'admin-feds-selections': { section: 'feds', tab: 'selection' },
  'parameter-allocation': { section: 'feds', tab: 'allocation' },
  configuration: { section: 'feds', tab: 'values' },
  'parameter-library': { section: 'feds', tab: 'library' },
  'global-parameters': { section: 'feds', tab: 'library' },
  users: { section: 'users', tab: null },
  'inspector-management': { section: 'users', tab: null },
  access: { section: 'access', tab: 'hierarchy' },
  'users-cameras': { section: 'access', tab: 'hierarchy' },
  'admin-inspector-assignments': { section: 'access', tab: 'overview' },
  'user-permissions': { section: 'access', tab: 'permissions' },
  monitoring: { section: 'monitoring', tab: 'diagnostics' },
  connectivity: { section: 'monitoring', tab: 'diagnostics' },
  cloudflare: { section: 'monitoring', tab: 'diagnostics' },
  'cloudflare-connectivity': { section: 'monitoring', tab: 'diagnostics' },
  'system-monitoring': { section: 'monitoring', tab: 'health' },
  'system-health': { section: 'monitoring', tab: 'health' },
  'queue-monitor': { section: 'monitoring', tab: 'queue' },
  'queue-monitoring': { section: 'monitoring', tab: 'queue' },
  'passenger-validation': { section: 'monitoring', tab: 'validations' },
  alerts: { section: 'monitoring', tab: 'alerts' },
  'message-explorer': { section: 'monitoring', tab: 'messages' },
  reports: { section: 'reports', tab: 'reports' },
  'reports-audit': { section: 'reports', tab: 'reports' },
  'parameter-updates': { section: 'reports', tab: 'parameters' },
  settings: { section: 'settings', tab: null },
}

export function resolveAdminRoute(pathname = window.location.pathname, search = window.location.search) {
  const raw = String(pathname || '').replace(/^\/+|\/+$/g, '').toLowerCase()
  const params = new URLSearchParams(search || '')
  const explicitTab = params.get('tab')
  if (!raw) return { section: 'overview', tab: null, forbidden: false }
  if (SUPER_ADMIN_ONLY_SECTIONS.has(raw)) {
    return { section: raw, tab: null, forbidden: true }
  }
  const mapped = ADMIN_ROUTE_MAP[raw]
  if (mapped) {
    return {
      section: mapped.section,
      tab: explicitTab || mapped.tab,
      forbidden: false,
    }
  }
  return { section: 'overview', tab: null, forbidden: false }
}

export const VALID_SECTIONS = new Set([
  ...SUPER_ADMIN_NAV_GROUPS.flatMap((group) => group.items).map(([id]) => id),
  ...ADMIN_NAV_GROUPS.flatMap((group) => group.items).map(([id]) => id),
  ...SUPER_ADMIN_ONLY_SECTIONS,
  ...ADMIN_ONLY_SECTIONS,
])

export function getNavGroupsForRole(superAdmin) {
  return superAdmin ? SUPER_ADMIN_NAV_GROUPS : ADMIN_NAV_GROUPS
}

export function resolveSectionFromPath(pathname = window.location.pathname) {
  const raw = String(pathname || '').replace(/^\/+|\/+$/g, '').toLowerCase()
  if (!raw) return 'overview'
  const mapped = SECTION_URL_ALIASES[raw] || raw
  return VALID_SECTIONS.has(mapped) ? mapped : 'overview'
}

export function isSectionAllowedForRole(sectionId, role) {
  if (!VALID_SECTIONS.has(sectionId)) return false
  if (role === 'super_admin') {
    return !ADMIN_ONLY_SECTIONS.has(sectionId)
  }
  if (role === 'admin') {
    return !SUPER_ADMIN_ONLY_SECTIONS.has(sectionId)
  }
  return false
}

export function findNavMeta(navGroups, sectionId) {
  for (const group of navGroups) {
    for (const [id, label] of group.items) {
      if (id === sectionId) {
        return { groupLabel: group.label, sectionLabel: label }
      }
    }
  }
  return { groupLabel: null, sectionLabel: 'Overview' }
}
