import { useState } from 'react'
import { MoreHorizontal, Play, Square, Video } from 'lucide-react'
import {
  deleteCamera,
  generateCameraStreamUrl,
  getCameraActiveViewers,
  updateCameraLifecycle,
} from '../../services/apiService'
import { Badge, Button, StatusIndicator } from '../ui'
import { useAllCameraStreams, useCameraStreamManager } from '../../context/CameraStreamContext'
import { STREAM_STATES } from '../../services/cameraStreamManager'
import { AuthenticatedStreamView } from './AuthenticatedStreamView'
import { VerifyPreviewModal } from './VerifyPreviewModal'

const SOURCE_LABELS = {
  integrated: 'Integrated',
  usb: 'USB',
  ip_rtsp: 'IP RTSP',
  ip_onvif: 'IP ONVIF',
}

function lifecycleTone(status) {
  const s = String(status || '').toUpperCase()
  if (s === 'ACTIVE' || s === 'ASSIGNED' || s === 'VERIFIED') return 'success'
  if (s === 'DRAFT' || s === 'CONNECTING' || s === 'ONLINE_PENDING_VERIFICATION') return 'warning'
  if (s === 'DEACTIVATED' || s === 'REVOKED' || s === 'CONNECTION_ERROR') return 'error'
  return 'neutral'
}

function maskIdentity(camera) {
  if (camera.device_identifier) {
    const raw = String(camera.device_identifier)
    return raw.length > 34 ? `${raw.slice(0, 18)}…${raw.slice(-12)}` : raw
  }
  if (camera.ip_address) {
    const parts = String(camera.ip_address).split('.')
    return parts.length === 4 ? `${parts[0]}.${parts[1]}.*.*` : 'IP configured'
  }
  return 'Pending device binding'
}

function formatHeartbeat(ts) {
  if (!ts) return 'Never'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleTimeString()
}

/**
 * Responsive Registered Camera Card Grid for Super Admin Camera Management.
 * - Primary action on card: Stream / Stop Stream
 * - Secondary actions tucked cleanly inside an expandable Actions menu
 */
export function RegisteredCameraCardGrid({
  cameras = [],
  working = false,
  editingCameraId = null,
  editCameraForm = { camera_name: '', ip_address: '', stream_url: '' },
  setEditCameraForm,
  setEditingCameraId,
  beginEditCamera,
  handleUpdateCamera,
  onToggleStream,
  onConfirmDeactivate,
  onNavigateSection,
  onCameraDeleted,
  onCameraUpdated,
  onRefresh,
  setSuccess,
  setError,
}) {
  const manager = useCameraStreamManager()
  const streamMap = useAllCameraStreams()
  const [cardBusy, setCardBusy] = useState({})
  const [verifyTarget, setVerifyTarget] = useState(null)

  async function handleStartCardStream(camera) {
    setCardBusy((p) => ({ ...p, [camera.id]: true }))
    setError('')
    try {
      const entry = await manager.startStream(camera.id, { cameraName: camera.camera_name })
      if (entry?.mode === 'cloudflare_managed') {
        setSuccess(`Cloudflare stream session started for "${camera.camera_name}".`)
      } else {
        setSuccess(`Streaming "${camera.camera_name}" over persistent authenticated relay.`)
      }
      if (onRefresh) await onRefresh()
    } catch (err) {
      setError(err?.message || `Unable to start stream for "${camera.camera_name}".`)
    } finally {
      setCardBusy((p) => ({ ...p, [camera.id]: false }))
    }
  }

  async function handleStopCardStream(camera) {
    setCardBusy((p) => ({ ...p, [camera.id]: true }))
    setError('')
    try {
      await manager.stopStream(camera.id, { stopSource: true })
      if (onRefresh) await onRefresh()
    } catch (err) {
      setError(err?.message || `Unable to stop stream for "${camera.camera_name}".`)
    } finally {
      setCardBusy((p) => ({ ...p, [camera.id]: false }))
    }
  }

  async function runAction(camera, fn, okMsg) {
    setCardBusy((p) => ({ ...p, [camera.id]: true }))
    setError('')
    try {
      const res = await fn()
      if (okMsg) setSuccess(typeof okMsg === 'function' ? okMsg(res) : okMsg)
      if (onRefresh) await onRefresh()
    } catch (err) {
      setError(err?.message || 'Camera action failed.')
    } finally {
      setCardBusy((p) => ({ ...p, [camera.id]: false }))
    }
  }

  if (cameras.length === 0) {
    return (
      <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
        No cameras registered yet. Use Add Camera above to discover or configure a camera.
      </p>
    )
  }

  return (
    <div
      data-testid="registered-camera-card-grid"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
        gap: 16,
      }}
    >
      {cameras.map((camera) => {
        const isActive = camera.is_active !== false
        const streamEntry = streamMap[Number(camera.id)] || null
        const stats = camera.stream_health || {}
        const lastHb = streamEntry?.lastHeartbeatAt || stats.last_heartbeat_at || camera.last_heartbeat_at
        // Never show Online when Heartbeat is Never!
        const isOnline = Boolean(isActive && lastHb && (streamEntry?.cameraOnline ?? stats.is_online ?? camera.is_online))
        const lifecycle = String(camera.lifecycle_status || 'ACTIVE').toUpperCase()
        const isSessionActive = Boolean(
          streamEntry && [
            STREAM_STATES.STARTING,
            STREAM_STATES.CONNECTING,
            STREAM_STATES.RECEIVING_FRAMES,
            STREAM_STATES.STREAMING,
            STREAM_STATES.RECONNECTING,
          ].includes(streamEntry.lifecycleState),
        )
        const previewing = isSessionActive || Boolean(camera.stream_started_by_admin || stats.stream_started_by_admin)
        const busy = working || Boolean(cardBusy[camera.id]) || Boolean(streamEntry?.isPending)
        const typeLabel = SOURCE_LABELS[camera.source_type] || camera.source_type || 'USB'
        const displayFps = streamEntry?.actualFps ?? stats.capture_fps
        const displayRes = streamEntry?.resolution || stats.resolution || '-'

        return (
          <article
            key={camera.id}
            data-testid={`registered-camera-card-${camera.id}`}
            style={{
              border: '1px solid var(--border-subtle)',
              borderRadius: 10,
              background: 'var(--bg-surface-elevated, var(--surface-card, transparent))',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {/* Preview Header */}
            <div style={{ position: 'relative' }}>
              {previewing ? (
                <AuthenticatedStreamView
                  cameraId={camera.id}
                  cameraName={camera.camera_name}
                  isActive={isActive}
                  isOnline={isOnline}
                />
              ) : (
                <div className="ui-video-frame" style={{ minHeight: 170 }}>
                  <div className="ui-video-fallback">
                    <Video size={22} aria-hidden="true" style={{ color: isOnline ? 'var(--status-success)' : 'var(--text-muted)' }} />
                    <div className="ui-video-fallback-title" style={{ fontSize: 13 }}>
                      {isOnline ? 'Ready for live preview' : 'Offline — click Stream after connecting'}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Card Body */}
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, flex: 1 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15 }}>{camera.camera_name}</strong>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>ID {camera.id}</span>
                  </div>
                  <small className="mono" style={{ color: 'var(--text-muted)', display: 'block', marginTop: 2 }}>
                    {typeLabel} · {maskIdentity(camera)}
                  </small>
                </div>
                <StatusIndicator
                  tone={isOnline ? 'success' : 'neutral'}
                  label={isOnline ? 'Online' : 'Offline'}
                />
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <Badge tone={isActive ? 'success' : 'neutral'}>{isActive ? 'Active' : 'Inactive'}</Badge>
                <Badge tone={lifecycleTone(lifecycle)}>{lifecycle.replace(/_/g, ' ')}</Badge>
                {streamEntry?.lifecycleState === STREAM_STATES.STREAMING && (
                  <Badge tone="success">Streaming</Badge>
                )}
                {previewing && streamEntry?.lifecycleState !== STREAM_STATES.STREAMING && (
                  <Badge tone="warning">{streamEntry?.lifecycleState || 'Starting'}</Badge>
                )}
                {camera.has_credentials && <Badge tone="neutral">Encrypted</Badge>}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                  gap: 8,
                  paddingTop: 8,
                  borderTop: '1px solid var(--border-subtle)',
                  fontSize: 12,
                }}
              >
                <div>
                  <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>FPS / Res</span>
                  <strong className="mono" style={{ fontSize: 12 }}>
                    {displayFps != null ? `${displayFps}` : '-'} / {displayRes}
                  </strong>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Viewers</span>
                  <strong className="mono">{streamEntry?.activeViewers ?? stats.active_viewers ?? camera.active_viewers ?? 0}</strong>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Heartbeat</span>
                  <strong className="mono">{formatHeartbeat(lastHb)}</strong>
                </div>
              </div>

              {/* Primary Actions + Secondary Actions Menu */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 'auto', paddingTop: 6 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {previewing ? (
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => handleStopCardStream(camera)}>
                      <Square size={12} aria-hidden="true" />
                      <span>Stop Stream</span>
                    </Button>
                  ) : (
                    <Button variant="primary" size="sm" disabled={busy} onClick={() => handleStartCardStream(camera)}>
                      <Play size={12} aria-hidden="true" />
                      <span>Stream</span>
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => setVerifyTarget(camera)}>
                    <Video size={12} aria-hidden="true" />
                    <span>Preview</span>
                  </Button>
                </div>

                <details style={{ position: 'relative' }}>
                  <summary
                    className="cc-secondary-button"
                    style={{ listStyle: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', fontSize: 12 }}
                  >
                    <MoreHorizontal size={14} aria-hidden="true" />
                    <span>Actions</span>
                  </summary>
                  <div
                    style={{
                      position: 'absolute',
                      right: 0,
                      bottom: '110%',
                      minWidth: 180,
                      padding: 6,
                      borderRadius: 8,
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-surface, #1a1c20)',
                      boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      zIndex: 20,
                    }}
                  >
                    <button
                      type="button"
                      className="cc-secondary-button"
                      disabled={busy}
                      onClick={() => setVerifyTarget(camera)}
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      className="cc-secondary-button"
                      disabled={busy}
                      onClick={() => (editingCameraId === camera.id ? setEditingCameraId(null) : beginEditCamera(camera))}
                    >
                      {editingCameraId === camera.id ? 'Close Edit' : 'Edit'}
                    </button>
                    <button
                      type="button"
                      className="cc-secondary-button"
                      disabled={busy}
                      onClick={() => runAction(
                        camera,
                        () => generateCameraStreamUrl(camera.id),
                        (res) => (res.cloudflare_configured
                          ? `Cloudflare managed URL issued for "${camera.camera_name}".`
                          : `Short-lived relay token ${res.stream_token_id} issued (CF tunnel pending ${res.cloudflare_blockers?.length || 0} blocker(s)).`),
                      )}
                    >
                      Stream URL
                    </button>
                    <button
                      type="button"
                      className="cc-secondary-button"
                      disabled={busy}
                      onClick={() => runAction(
                        camera,
                        () => getCameraActiveViewers(camera.id),
                        (v) => `Active viewers on "${camera.camera_name}": ${v.count}${v.viewers?.length ? ` — ${v.viewers.map((x) => x.username).join(', ')}` : ''}`,
                      )}
                    >
                      Viewers
                    </button>
                    {onNavigateSection && (
                      <>
                        <button type="button" className="cc-secondary-button" onClick={() => onNavigateSection('users-cameras')}>
                          Assignments
                        </button>
                        <button type="button" className="cc-secondary-button" onClick={() => onNavigateSection('parameter-allocation')}>
                          Parameters
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="cc-secondary-button"
                      disabled={busy}
                      onClick={() => (isOnline ? onConfirmDeactivate(camera) : onToggleStream(camera))}
                    >
                      {isOnline ? 'Set Non-Stream' : 'Set Stream'}
                    </button>
                    {lifecycle !== 'REVOKED' && (
                      <button
                        type="button"
                        className="cc-danger-button"
                        disabled={busy}
                        onClick={() => runAction(camera, () => updateCameraLifecycle(camera.id, 'REVOKED', 'Revoked by Super Admin'), `Revoked "${camera.camera_name}" and disconnected viewers.`)}
                      >
                        Revoke
                      </button>
                    )}
                    <button
                      type="button"
                      className="cc-danger-button"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`Permanently delete camera "${camera.camera_name}" (ID ${camera.id})?`)) return
                        setActiveStreams((p) => {
                          const next = { ...p }
                          delete next[camera.id]
                          return next
                        })
                        void runAction(
                          camera,
                          async () => {
                            const res = await deleteCamera(camera.id)
                            if (typeof onCameraDeleted === 'function') onCameraDeleted(camera.id)
                            return res
                          },
                          `Deleted "${camera.camera_name}" and cleaned up tokens/routes.`,
                        )
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </details>
              </div>

              {/* Expandable Hardware Details */}
              <details className="ui-disclosure">
                <summary>
                  <span>Hardware &amp; connection details</span>
                </summary>
                <div className="ui-disclosure-body" style={{ paddingTop: 8, fontSize: 12 }}>
                  <dl className="ui-kv-list">
                    <div className="ui-kv-row"><dt>Source Type</dt><dd>{typeLabel}</dd></div>
                    <div className="ui-kv-row"><dt>Connection</dt><dd>{camera.connection_method || 'agent_relay'}</dd></div>
                    <div className="ui-kv-row"><dt>Device ID</dt><dd className="mono ui-kv-wrap">{camera.device_identifier || '-'}</dd></div>
                    <div className="ui-kv-row"><dt>Last Error</dt><dd>{camera.last_error || stats.error || 'None'}</dd></div>
                  </dl>
                </div>
              </details>

              {editingCameraId === camera.id && (
                <div className="cc-inline-editor">
                  <form className="cc-form" onSubmit={handleUpdateCamera}>
                    <label className="cc-label">Camera Name<input className="cc-input" required minLength={2} maxLength={80} value={editCameraForm.camera_name} onChange={(e) => setEditCameraForm((p) => ({ ...p, camera_name: e.target.value }))} /></label>
                    <label className="cc-label">IP Address<input className="cc-input" value={editCameraForm.ip_address} onChange={(e) => setEditCameraForm((p) => ({ ...p, ip_address: e.target.value }))} placeholder="192.168.1.50" /></label>
                    <label className="cc-label">Stream URL (legacy HTTP only)<input className="cc-input" value={editCameraForm.stream_url} onChange={(e) => setEditCameraForm((p) => ({ ...p, stream_url: e.target.value }))} placeholder="Leave blank for secure relay" /></label>
                    <div className="cc-form-actions">
                      <button className="primary-action" disabled={working}>{working ? 'Saving...' : 'Save Camera'}</button>
                      <button type="button" className="cc-secondary-button" onClick={() => setEditingCameraId(null)}>Cancel</button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          </article>
        )
      })}
      <VerifyPreviewModal
        camera={verifyTarget}
        open={Boolean(verifyTarget)}
        onClose={() => setVerifyTarget(null)}
        onVerified={(updated) => {
          if (typeof onCameraUpdated === 'function' && updated) onCameraUpdated(updated)
          setSuccess(`Verified & activated "${updated?.camera_name || 'camera'}" after live preview confirmation.`)
          if (onRefresh) void onRefresh()
        }}
      />
    </div>
  )
}
