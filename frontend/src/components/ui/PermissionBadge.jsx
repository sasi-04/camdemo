import { Eye, Lock, Pencil, ShieldCheck, ShieldOff } from 'lucide-react'
import { Badge } from './Badge'

const PERMISSION_META = {
  no_access: { label: 'No Access', tone: 'neutral', icon: ShieldOff },
  none: { label: 'No Access', tone: 'neutral', icon: ShieldOff },
  view: { label: 'View Only', tone: 'info', icon: Eye },
  read_only: { label: 'Read Only', tone: 'info', icon: Eye },
  edit: { label: 'Edit', tone: 'success', icon: Pencil },
  write: { label: 'Edit', tone: 'success', icon: Pencil },
  admin: { label: 'Admin', tone: 'warning', icon: Lock },
  super_admin: { label: 'Super Admin', tone: 'error', icon: ShieldCheck },
}

/**
 * Standardized role and parameter permission indicator used across
 * Super Admin, Admin, and Inspector consoles.
 */
export function PermissionBadge({ level = 'no_access', label = null, className = '' }) {
  const key = String(level || 'no_access').trim().toLowerCase()
  const meta = PERMISSION_META[key] || PERMISSION_META.no_access
  return (
    <Badge
      tone={meta.tone}
      icon={meta.icon}
      className={`ui-permission-badge ui-permission-${key} ${className}`.trim()}
    >
      {label || meta.label}
    </Badge>
  )
}
