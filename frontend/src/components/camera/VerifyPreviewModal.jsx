import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { useCameraStream, useCameraStreamManager } from '../../context/CameraStreamContext'
import { verifyCameraFeed } from '../../services/apiService'
import { Badge, Button, Dialog } from '../ui'
import { AuthenticatedStreamView } from './AuthenticatedStreamView'

/**
 * Two-step physical camera verification modal backed by the persistent stream manager.
 *
 * - If the camera was already streaming when opened, closing the modal preserves the
 *   active shared stream instead of killing it.
 * - Step B (Confirm & Activate) enables ONLY once >= 1 real frame has been decoded.
 */
export function VerifyPreviewModal({ camera, open, onClose, onVerified }) {
  const manager = useCameraStreamManager()
  const entry = useCameraStream(camera?.id)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const wasAlreadyStreamingRef = useRef(false)
  const initialFramesRef = useRef(0)

  useEffect(() => {
    if (!open || !camera?.id) return undefined
    setError('')
    const existing = manager.getEntry(camera.id)
    wasAlreadyStreamingRef.current = Boolean(existing?.streamStartedByAdmin || manager.isStreamingOrStarting(camera.id))
    initialFramesRef.current = existing?.framesReceived || 0

    if (!wasAlreadyStreamingRef.current) {
      void manager.startStream(camera.id, { cameraName: camera.camera_name }).catch((err) => {
        setError(err?.message || 'Unable to start verification preview.')
      })
    }
    return undefined
  }, [manager, open, camera?.id, camera?.camera_name])

  const frameCount = entry?.framesReceived || 0
  const hasRealFrame = frameCount > 0 && (wasAlreadyStreamingRef.current || frameCount > initialFramesRef.current || Boolean(entry?.lastFrameUrl))
  const lifecycle = String(camera?.lifecycle_status || '').toUpperCase()
  const isVerifiedOrActive = ['ACTIVE', 'ASSIGNED'].includes(lifecycle)

  async function handleConfirmActivate() {
    if (!camera?.id) return
    setConfirming(true)
    setError('')
    try {
      const res = await verifyCameraFeed(camera.id, true)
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
      title={camera ? `Camera Preview — ${camera.camera_name} (ID ${camera.id})` : 'Camera Preview'}
      onClose={onClose}
      cancelLabel="Close"
    >
      {camera && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Badge tone={hasRealFrame ? 'success' : 'warning'}>
                {hasRealFrame ? `Live · ${frameCount} frame(s)` : 'Awaiting Real Frame'}
              </Badge>
              {entry?.isPending && <Loader2 size={14} aria-hidden="true" />}
            </div>
            <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {entry?.resolution || '-'} · {entry?.actualFps != null ? `${entry.actualFps} fps` : '-'}
            </span>
          </div>

          {(error || entry?.error) && (
            <div className="ui-error-item" role="alert">
              <span className="ui-error-item-detail">{error || entry?.error}</span>
            </div>
          )}

          <AuthenticatedStreamView
            cameraId={camera.id}
            cameraName={camera.camera_name}
            isActive={true}
            isOnline={Boolean(entry?.cameraOnline)}
            autoAttach={false}
          />

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, fontSize: 12 }}>
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Frames Received</span>
              <strong className="mono">{frameCount}</strong>
            </div>
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Heartbeat</span>
              <strong className="mono">{entry?.lastHeartbeatAt ? new Date(entry.lastHeartbeatAt).toLocaleTimeString() : 'Waiting...'}</strong>
            </div>
            <div>
              <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Agent Status</span>
              <strong>{entry?.agentConnected ? 'Connected' : 'Waiting'}</strong>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border-subtle)' }}>
            <Button variant="secondary" size="sm" onClick={onClose}>
              {isVerifiedOrActive ? 'Close' : 'Cancel'}
            </Button>
            {!isVerifiedOrActive && (
              <Button
                variant="primary"
                size="sm"
                disabled={!hasRealFrame || confirming}
                onClick={handleConfirmActivate}
              >
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>{confirming ? 'Activating...' : 'Confirm & Activate'}</span>
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  )
}
