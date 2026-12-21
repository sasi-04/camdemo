import { useEffect } from 'react'
import { X } from 'lucide-react'
import { Button } from './Button'

export function Dialog({
  open,
  title,
  description,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmVariant = 'primary',
  onConfirm,
  onClose,
  busy = false,
}) {
  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busy) {
        onClose?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, busy, onClose])

  if (!open) return null

  return (
    <div
      className="ui-dialog-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose?.()
        }
      }}
    >
      <div className="ui-dialog" role="dialog" aria-modal="true" aria-labelledby="ui-dialog-title">
        <div className="ui-dialog-header">
          <h3 id="ui-dialog-title">{title}</h3>
          <Button variant="ghost" size="sm" aria-label="Close dialog" disabled={busy} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
        <div className="ui-dialog-body">
          {description && <p>{description}</p>}
          {children}
        </div>
        <div className="ui-dialog-footer">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {cancelLabel}
          </Button>
          {onConfirm && (
            <Button variant={confirmVariant} loading={busy} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
