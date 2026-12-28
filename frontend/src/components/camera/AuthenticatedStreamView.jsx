import { useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw, VideoOff } from 'lucide-react'
import { buildCameraStreamWsUrl } from '../../config/apiConfig'
import { Button } from '../ui'

const RECONNECT_DELAY_MS = 3000
const PING_INTERVAL_MS = 20000
const NO_FRAME_WARN_MS = 8000

/**
 * Renders live authenticated binary JPEG frames streamed over WebSocket from the EC2 relay.
 * Shows honest diagnostic states (never substitutes Online or black screen for missing frames).
 */
export function AuthenticatedStreamView({
  cameraId,
  cameraName = 'Camera',
  isActive = true,
  isOnline = false,
  token = '',
  wsUrlOverride = '',
  onStatusUpdate = null,
  onFrameReceived = null,
}) {
  const [streamState, setStreamState] = useState('connecting') // connecting | waiting_agent | starting | no_frame | live | offline | interrupted | denied
  const [errorText, setErrorText] = useState('')
  const [retryKey, setRetryKey] = useState(0)
  const [frameSrc, setFrameSrc] = useState('')

  const prevBlobUrlRef = useRef('')
  const frameSeqRef = useRef(0)
  const onStatusRef = useRef(onStatusUpdate)
  const onFrameRef = useRef(onFrameReceived)
  onStatusRef.current = onStatusUpdate
  onFrameRef.current = onFrameReceived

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
    let noFrameTimer = null
    let pingTimer = null
    let ws = null
    let gotAnyFrame = false

    frameSeqRef.current = 0
    setStreamState('starting')
    setErrorText('Camera starting...')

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

    noFrameTimer = window.setTimeout(() => {
      if (!closedByCleanup && !gotAnyFrame) {
        setStreamState((prev) => (prev === 'waiting_agent' || prev === 'offline' || prev === 'denied' ? prev : 'no_frame'))
        setErrorText((prev) => prev || 'No frame received yet from physical camera.')
      }
    }, NO_FRAME_WARN_MS)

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
        gotAnyFrame = true
        frameSeqRef.current += 1
        if (noFrameTimer) {
          window.clearTimeout(noFrameTimer)
          noFrameTimer = null
        }
        const nextUrl = URL.createObjectURL(event.data)
        revokePrevUrl()
        prevBlobUrlRef.current = nextUrl
        setFrameSrc(nextUrl)
        setStreamState('live')
        setErrorText('')
        if (typeof onFrameRef.current === 'function') {
          onFrameRef.current({ seq: frameSeqRef.current, byteLength: event.data.size })
        }
        return
      }
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data)
          if (msg?.event === 'stream.status' && msg?.data) {
            if (typeof onStatusRef.current === 'function') {
              onStatusRef.current(msg.data)
            }
            if (!msg.data.agent_connected) {
              setStreamState('waiting_agent')
              setErrorText('Waiting for camera agent to connect.')
            } else if (!msg.data.is_online) {
              setStreamState('offline')
              setErrorText(msg.data.error || 'Camera disconnected.')
            } else if (!gotAnyFrame) {
              setStreamState(msg.data.streaming ? 'starting' : 'starting')
              setErrorText(msg.data.streaming ? 'Camera starting — awaiting first frame...' : 'Opening physical camera...')
            }
          }
        } catch {
          // Ignore malformed JSON event
        }
      }
    }

    ws.onclose = (ev) => {
      if (pingTimer) window.clearInterval(pingTimer)
      if (noFrameTimer) window.clearTimeout(noFrameTimer)
      if (closedByCleanup) return
      if (ev.code === 4403 || ev.code === 4401) {
        setStreamState('denied')
        setErrorText('Authentication failed or camera access revoked.')
        revokePrevUrl()
        setFrameSrc('')
        return
      }
      setStreamState(gotAnyFrame ? 'interrupted' : 'offline')
      setErrorText(gotAnyFrame ? 'Stream interrupted. Reconnecting...' : 'Stream disconnected. Retrying...')
      reconnectTimer = window.setTimeout(() => setRetryKey((k) => k + 1), RECONNECT_DELAY_MS)
    }

    ws.onerror = () => {
      if (!closedByCleanup && !gotAnyFrame) {
        setStreamState('interrupted')
      }
    }

    return () => {
      closedByCleanup = true
      if (pingTimer) window.clearInterval(pingTimer)
      if (noFrameTimer) window.clearTimeout(noFrameTimer)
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
  const titleByState = {
    connecting: 'Camera starting',
    starting: 'Camera starting',
    waiting_agent: 'Waiting for camera agent',
    no_frame: 'No frame received',
    interrupted: 'Stream interrupted',
    offline: 'Camera disconnected',
    denied: 'Authentication failed',
  }

  return (
    <div className="ui-video-frame" data-testid={`auth-stream-${cameraId}`}>
      {showImg && (
        <img
          src={frameSrc}
          alt={`Authenticated live feed from ${cameraName} (Camera ID ${cameraId})`}
          style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }}
        />
      )}

      {!showImg && (streamState === 'connecting' || streamState === 'starting' || streamState === 'waiting_agent') && (
        <div className="ui-video-fallback">
          <Loader2 size={22} aria-hidden="true" />
          <div className="ui-video-fallback-title">
            {titleByState[streamState] || (isOnline ? 'Camera starting' : 'Waiting for camera agent')}
          </div>
          {errorText && <div className="ui-video-fallback-sub">{errorText}</div>}
        </div>
      )}

      {!showImg && (streamState === 'no_frame' || streamState === 'interrupted' || streamState === 'offline' || streamState === 'denied') && (
        <div className="ui-video-fallback">
          <VideoOff size={24} aria-hidden="true" style={{ color: 'var(--status-error)' }} />
          <div className="ui-video-fallback-title">
            {titleByState[streamState] || 'Camera disconnected'}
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
