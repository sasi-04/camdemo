import { useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw, VideoOff } from 'lucide-react'
import { buildCameraStreamWsUrl } from '../../config/apiConfig'
import { Button } from '../ui'

const RECONNECT_DELAY_MS = 3000
const PING_INTERVAL_MS = 20000

/**
 * Renders live authenticated binary JPEG frames streamed over WebSocket from the EC2 relay
 * (`/api/v1/camera/{cameraId}/stream-ws`). Never uses public unauthenticated stream URLs.
 */
export function AuthenticatedStreamView({
  cameraId,
  cameraName = 'Camera',
  isActive = true,
  isOnline = false,
  token = '',
  wsUrlOverride = '',
  onStatusUpdate = null,
}) {
  const [streamState, setStreamState] = useState('connecting') // connecting | live | standby | offline | denied
  const [errorText, setErrorText] = useState('')
  const [retryKey, setRetryKey] = useState(0)
  const [frameSrc, setFrameSrc] = useState('')

  const prevBlobUrlRef = useRef('')
  const onStatusRef = useRef(onStatusUpdate)
  onStatusRef.current = onStatusUpdate

  useEffect(() => {
    const authToken = token || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('access_token') : '')
    const canConnect = Boolean(wsUrlOverride) || Boolean(authToken)
    if (!cameraId || !isActive || !canConnect || typeof WebSocket === 'undefined') {
      setStreamState('offline')
      setErrorText(!isActive ? 'Camera is inactive.' : 'Authentication required to view stream.')
      return undefined
    }

    let closedByCleanup = false
    let reconnectTimer = null
    let pingTimer = null
    let ws = null

    setStreamState('connecting')
    setErrorText('')

    const revokePrevUrl = () => {
      if (prevBlobUrlRef.current) {
        try {
          URL.revokeObjectURL(prevBlobUrlRef.current)
        } catch {
          // Ignore revoke error
        }
        prevBlobUrlRef.current = ''
      }
    }

    try {
      const wsUrl = wsUrlOverride || buildCameraStreamWsUrl(cameraId, authToken)
      ws = new WebSocket(wsUrl)
      ws.binaryType = 'blob'
    } catch (err) {
      setStreamState('offline')
      setErrorText(err?.message || 'Unable to establish stream WebSocket.')
      return undefined
    }

    ws.onopen = () => {
      if (closedByCleanup) return
      pingTimer = window.setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send('ping')
        }
      }, PING_INTERVAL_MS)
    }

    ws.onmessage = (event) => {
      if (closedByCleanup) return
      if (event.data instanceof Blob) {
        const nextUrl = URL.createObjectURL(event.data)
        revokePrevUrl()
        prevBlobUrlRef.current = nextUrl
        setFrameSrc(nextUrl)
        setStreamState('live')
        setErrorText('')
        return
      }
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data)
          if (msg?.event === 'stream.status' && msg?.data) {
            if (typeof onStatusRef.current === 'function') {
              onStatusRef.current(msg.data)
            }
            if (!msg.data.is_online) {
              setStreamState('offline')
              setErrorText(msg.data.error || 'Camera is currently offline.')
            } else if (!msg.data.streaming) {
              setStreamState((prev) => (prev === 'live' ? 'live' : 'standby'))
            }
          }
        } catch {
          // Ignore malformed JSON event
        }
      }
    }

    ws.onclose = (ev) => {
      if (pingTimer) window.clearInterval(pingTimer)
      if (closedByCleanup) return
      if (ev.code === 4403 || ev.code === 4401) {
        setStreamState('denied')
        setErrorText('Access revoked or unauthorized for this camera stream.')
        revokePrevUrl()
        setFrameSrc('')
        return
      }
      setStreamState('offline')
      setErrorText((prev) => prev || 'Stream disconnected. Retrying...')
      reconnectTimer = window.setTimeout(() => setRetryKey((k) => k + 1), RECONNECT_DELAY_MS)
    }

    ws.onerror = () => {
      if (!closedByCleanup) {
        setStreamState('offline')
      }
    }

    return () => {
      closedByCleanup = true
      if (pingTimer) window.clearInterval(pingTimer)
      if (reconnectTimer) window.clearTimeout(reconnectTimer)
      if (ws) {
        try {
          ws.close(1000, 'Viewer closed')
        } catch {
          // Ignore
        }
      }
      revokePrevUrl()
    }
  }, [cameraId, isActive, token, wsUrlOverride, retryKey])

  const showImg = streamState === 'live' && Boolean(frameSrc)

  return (
    <div className="ui-video-frame" data-testid={`auth-stream-${cameraId}`}>
      {showImg && (
        <img
          src={frameSrc}
          alt={`Authenticated live feed from ${cameraName} (Camera ID ${cameraId})`}
          style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }}
        />
      )}

      {!showImg && (streamState === 'connecting' || streamState === 'standby') && (
        <div className="ui-video-fallback">
          <Loader2 size={22} aria-hidden="true" />
          <div className="ui-video-fallback-title">
            {isOnline || streamState === 'standby' ? 'Starting authenticated stream...' : 'Connecting to relay...'}
          </div>
          {errorText && <div className="ui-video-fallback-sub">{errorText}</div>}
        </div>
      )}

      {!showImg && (streamState === 'offline' || streamState === 'denied') && (
        <div className="ui-video-fallback">
          <VideoOff size={24} aria-hidden="true" style={{ color: 'var(--status-error)' }} />
          <div className="ui-video-fallback-title">
            {streamState === 'denied' ? 'Access Denied' : 'Non-Stream'}
          </div>
          <div className="ui-video-fallback-sub">
            {errorText || 'Camera stream is currently unavailable.'}
          </div>
          {streamState !== 'denied' && (
            <Button
              variant="secondary"
              size="sm"
              style={{ marginTop: 6 }}
              onClick={() => setRetryKey((k) => k + 1)}
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>Retry Stream</span>
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
