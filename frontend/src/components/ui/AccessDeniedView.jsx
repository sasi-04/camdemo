import { ShieldAlert } from 'lucide-react'
import { Button } from './Button'

export function AccessDeniedView({
  title = 'Access Restricted',
  message = 'Your current role does not have permission to view this section.',
  onReturn = null,
  returnLabel = 'Return to Overview',
}) {
  return (
    <div className="cc-card" role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <ShieldAlert size={22} strokeWidth={1.75} style={{ color: 'var(--status-error)', flexShrink: 0 }} aria-hidden="true" />
        <div>
          <h2 style={{ margin: 0 }}>{title}</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--text-muted)' }}>{message}</p>
        </div>
      </div>
      {onReturn && (
        <Button variant="primary" size="sm" onClick={onReturn}>
          {returnLabel}
        </Button>
      )}
    </div>
  )
}
