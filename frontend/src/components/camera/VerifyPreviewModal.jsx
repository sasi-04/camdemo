import { useEffect, useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import {
  controlCameraStream,
  generateCameraStreamUrl,
  verifyCameraFeed,
} from '../../services/apiService'
import { Badge, Button, Dialog } from '../ui'
import { AuthenticatedStreamView } from './AuthenticatedStreamView'

/**
 * Two-step physical camera verification modal:
 *   Step A — Verify Preview: starts real capture on agent, streams real JPEG frames over WSS.
 *   Step B — Confirm and Activate: enabled ONLY once >= 1 real live frame has been decoded.
 */
export function VerifyPreviewModal({ camera, open, onClose, onVerified }) {
  const [wsUrl, setWsUrl] = useState('')
  const [starting, setStarting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const [frameCount, setFrameCount] = useState(0)
  const [lastByteLen, setLastByteLen] = useState(0)
  const [liveStats, setLiveStats] = useState(null)

  useEffect(() => {
    if (!open || !camera?.id) return undefined
    let cancelled = false

    setWsUrl('')
    setError('')
    setFrameCount(0)
    setLastByteLen(0)
    setLiveStats(null)
    setStarting(true)

    ;(async () => {
      try {
        const issued = await generateCameraStreamUrl(camera.id)
        if (cancelled) return
        setWsUrl(issued.ws_url || '')
        await controlCameraStream(camera.id, 'start')
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || 'Unable to start verification preview.')
        }
      } finally {
        if (!cancelled) setStarting(false)
      }
    })()

    return () => {
      cancelled = true
      void controlCameraStream(camera.id, 'stop').catch(() => {})
    }
  }, [open, camera?.id])

  async function handleConfirmActivate() {
    if (!camera?.id) return
    setConfirming(true)
    setError('')
    try {
      const res = await verifyCameraFeed(camera.id, true)
      await controlCameraStream(camera.id, 'stop').catch(() => {})
      if (typeof onVerified === 'function') onVerified(res.camera)
      if (typeof onClose === 'function') onClose()
    } catch (err) {
      setError(err?.message || 'Unable to confirm and activate camera.')
    } finally {
      setConfirming(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={camera ? `Verify Camera Preview — ${camera.camera_name} (ID ${camera.id})` : 'Verify Camera Preview'}
      onClose={onClose}
      cancelLabel="Close"
    >
      {camera && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Badge tone={frameCount > 0 ? 'success' : 'warning'}>
                {frameCount > 0 ? `Step A Passed · ${frameCount} real frame(s)` : 'Step A — Awaiting Real Frame'}
              </Badge>
              {starting && <Loader2 size={14} aria-hidden="true" />}
            </div>
            <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {liveStats?.resolution || '-'} · {liveStats?.capture_fps != null ? `${liveStats.capture_fps} fps` : '-'}
            </span>
          </div>

          {error && (
            <div className="ui-error-item" role="alert">
              <span className="ui-error-item-detail">{error}</span>
            </div>
          )}

          {wsUrl ? (
            <AuthenticatedStreamView
              cameraId={camera.id}
              cameraName={camera.camera_name}
              isActive={true}
              isOnline={Boolean(liveStats?.is_online)}
              wsUrlOverride={wsUrl}
              onStatusUpdate={setLiveStats}
              onFrameReceived={({ seq, byteLength }) => {
                setFrameCount(seq)
                setLastByteLen(byteLength)
              }}
            />
          ) : (
            <div className="ui-video-frame" style={{ minHeight: 220 }}>
              <div className="ui-video-fallback">
                <Loader2 size={22} aria-hidden="true" />
                <div className="ui-video-fallback-title">Initializing private verification stream...</div>
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, fontSize: 12 }}>
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Frames Received</span>
              <strong className="mono">{frameCount} ({lastByteLen ? `${Math.round(lastByteLen / 1024)} KB` : '-'})</strong>
            </div>
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Heartbeat</span>
              <strong className="mono">{liveStats?.last_heartbeat_at ? new Date(liveStats.last_heartbeat_at).toLocaleTimeString() : 'Waiting...'}</strong>
            </div>
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Agent Status</span>
              <strong>{liveStats?.agent_connected ? 'Connected' : 'Waiting'}</strong>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border-subtle)' }}>
            <Button variant="secondary" size="sm" onClick={onClose}>
              {['ACTIVE', 'ASSIGNED'].includes(String(camera.lifecycle_status || '').toUpperCase()) ? 'Close' : 'Cancel'}
            </Button>
            {!['ACTIVE', 'ASSIGNED'].includes(String(camera.lifecycle_status || '').toUpperCase()) && (
              <Button
                variant="primary"
                size="sm"
                disabled={frameCount < 1 || confirming}
                onClick={handleConfirmActivate}
              >
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>{confirming ? 'Activating...' : 'Step B: Confirm & Activate'}</span>
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  )
}
