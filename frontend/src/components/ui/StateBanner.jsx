import { AlertTriangle, CheckCircle2, Info, Loader2, WifiOff, X } from 'lucide-react'

export function LoadingState({ message = 'Loading data...' }) {
  return (
    <div className="ui-state-box" role="status" aria-live="polite">
      <Loader2 size={20} strokeWidth={1.75} aria-hidden="true" />
      <p>{message}</p>
    </div>
  )
}

export function EmptyState({ title = 'No data available', description = '', action = null }) {
  return (
    <div className="ui-state-box">
      <h4>{title}</h4>
      {description && <p>{description}</p>}
      {action}
    </div>
  )
}

export function ErrorState({ title = 'Unable to load data', description = '', action = null }) {
  return (
    <div className="ui-state-box" role="alert">
      <AlertTriangle size={20} strokeWidth={1.75} aria-hidden="true" />
      <h4>{title}</h4>
      {description && <p>{description}</p>}
      {action}
    </div>
  )
}

export function DisconnectedBanner({ label = 'Connection unavailable', detail = '' }) {
  return (
    <div className="ui-banner ui-banner-warning" role="status" aria-live="polite">
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <WifiOff size={15} strokeWidth={1.75} aria-hidden="true" />
        <strong>{label}</strong>
        {detail && <span>{detail}</span>}
      </span>
    </div>
  )
}

const TONE_ICONS = {
  error: AlertTriangle,
  warning: AlertTriangle,
  success: CheckCircle2,
  info: Info,
}

export function ToastNotice({ tone = 'info', message, onDismiss }) {
  if (!message) return null
  const Icon = TONE_ICONS[tone] || Info
  return (
    <div className={`ui-banner ui-banner-${tone}`} role={tone === 'error' ? 'alert' : 'status'} aria-live="polite">
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
        <span>{message}</span>
      </span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', display: 'inline-flex' }}
        >
          <X size={15} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
