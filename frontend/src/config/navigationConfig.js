import {
  Activity,
  Bell,
  Bus,
  Camera,
  Cloud,
  Cpu,
  Database,
  FileBarChart2,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  MessageSquareText,
  Radio,
  Route,
  ScanEye,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Sliders,
  UserCheck,
  UserCog,
  Users,
  Wifi,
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
    id: 'dashboard',
    label: 'DASHBOARD',
    items: [
      ['overview', 'Overview', LayoutDashboard],
    ],
  },
  {
    id: 'fleet-master',
    label: 'FLEET MASTER',
    items: [
      ['routes', 'Route Master', Route],
      ['buses', 'Bus Management', Bus],
      ['validators', 'Validator Management', Wifi],
      ['jetsons', 'Jetson Devices', Cpu],
    ],
  },
  {
    id: 'operations',
    label: 'OPERATIONS',
    items: [
      ['feds-selections', 'FEDS Camera Selection', ScanEye],
      ['live-cameras', 'Live Camera Status', Radio],
      ['passenger-validation', 'Passenger Validation', UserCheck],
      ['alerts', 'Alerts & Notifications', Bell],
    ],
  },
  {
    id: 'monitoring',
    label: 'DATA & MONITORING',
    items: [
      ['message-explorer', 'Message Explorer', MessageSquareText],
      ['queue-monitor', 'Queue Management', Activity],
      ['system-monitoring', 'System Health', Server],
      ['reports', 'Reports & History', FileBarChart2],
      ['audit-logs', 'Audit Logs', ScrollText],
    ],
  },
  {
    id: 'configuration',
    label: 'CONFIGURATION',
    items: [
      ['cameras', 'Camera Management', Camera],
      ['connectivity', 'Cloudflare & Connectivity', Cloud],
      ['parameter-library', 'Parameter Library', Database],
      ['parameter-allocation', 'Camera Parameter Allocation', ListChecks],
      ['configuration', 'Camera Configuration', Sliders],
    ],
  },
  {
    id: 'administration',
    label: 'ADMINISTRATION',
    items: [
      ['users', 'User Management', Users],
      ['users-cameras', 'User Resource Allocation', UserCog],
      ['user-permissions', 'User Parameter Permissions', KeyRound],
      ['access-policies', 'Role Access Policies', ShieldCheck],
      ['settings', 'Settings', Settings],
    ],
  },
]

export const ADMIN_NAV_GROUPS = [
  {
    id: 'dashboard',
    label: 'DASHBOARD',
    items: [
      ['overview', 'Overview', LayoutDashboard],
    ],
  },
  {
    id: 'fleet',
    label: 'FLEET',
    items: [
      ['bus-routes', 'Bus & Route Management', Bus],
      ['admin-routes', 'Route Directory', Route],
      ['admin-validators', 'Validator Devices', Wifi],
      ['admin-jetsons', 'Jetson Devices', Cpu],
    ],
  },
  {
    id: 'operations',
    label: 'OPERATIONS',
    items: [
      ['admin-feds-selections', 'FEDS Camera Selection', ScanEye],
      ['live-cameras', 'Live Camera Status', Radio],
      ['passenger-validation', 'Passenger Validation', UserCheck],
      ['alerts', 'Alerts & Notifications', Bell],
    ],
  },
  {
    id: 'monitoring',
    label: 'DATA & MONITORING',
    items: [
      ['message-explorer', 'Message Explorer', MessageSquareText],
      ['queue-monitor', 'Queue Management', Activity],
      ['system-monitoring', 'System Health', Server],
      ['parameter-updates', 'Parameter Update History', ScrollText],
      ['reports', 'Reports & Audit Logs', FileBarChart2],
    ],
  },
  {
    id: 'configuration',
    label: 'CONFIGURATION',
    items: [
      ['cameras', 'Camera Management', Camera],
      ['connectivity', 'Cloudflare & Connectivity', Cloud],
      ['parameter-library', 'Parameter Library', Database],
      ['parameter-allocation', 'Camera Parameter Allocation', ListChecks],
      ['configuration', 'Camera Configuration', Sliders],
    ],
  },
  {
    id: 'administration',
    label: 'ADMINISTRATION',
    items: [
      ['users', 'User Management', Users],
      ['users-cameras', 'User Resource Allocation', UserCog],
      ['user-permissions', 'User Parameter Permissions', KeyRound],
      ['settings', 'Settings', Settings],
    ],
  },
]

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
