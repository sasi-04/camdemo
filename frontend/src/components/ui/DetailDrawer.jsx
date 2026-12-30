import { X } from 'lucide-react'
import { Button } from './Button'

/**
 * Reusable side detail drawer for inspecting camera, bus, Jetson, or diagnostic
 * details without cluttering main operational tables or losing page context.
 */
export function DetailDrawer({ open, title, subtitle, onClose, children, footer }) {
  if (!open) return null
  return (
    <div
      className="ui-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title || 'Details'}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        display: 'flex',
        justifyContent: 'flex-end',
        background: 'rgba(15, 23, 42, 0.45)',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.()
      }}
    >
      <div
        style={{
          width: 'min(520px, 100vw)',
          height: '100%',
          background: 'var(--bg-surface, var(--surface, #fff))',
          color: 'var(--text-primary, #111827)',
          borderLeft: '1px solid var(--border-subtle, rgba(148,163,184,0.25))',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '-8px 0 32px rgba(0, 0, 0, 0.25)',
        }}
      >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-subtle, rgba(148,163,184,0.25))',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>{title}</h3>
            {subtitle && (
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                {subtitle}
              </p>
            )}
          </div>
          <Button variant="ghost" size="sm" type="button" aria-label="Close drawer" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
        <div style={{ padding: 20, overflowY: 'auto', flex: 1 }}>{children}</div>
        {footer && (
          <div
            style={{
              padding: '12px 20px',
              borderTop: '1px solid var(--border-subtle, rgba(148,163,184,0.25))',
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 8,
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  )
}
