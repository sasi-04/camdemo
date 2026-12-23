import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, CameraOff, Play, ShieldAlert, Square, Video } from 'lucide-react'
import { Badge, Button, Select } from '../../components/ui'
import {
  createTestCameraSession,
  getTestCameraPipelineStatus,
  unstreamTestCameraSession,
} from '../../services/apiService'
import { wsService } from '../../services/wsService'

const RESOLUTIONS = {
  '320x240': { width: 320, height: 240 },
  '640x480': { width: 640, height: 480 },
  '1280x720': { width: 1280, height: 720 },
}

function formatDuration(totalSeconds) {
  const secs = Math.max(0, Math.floor(totalSeconds))
  const mins = Math.floor(secs / 60)
  const rem = secs % 60
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
}

function buildTestCameraWsUrl(sessionId, token) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${window.location.host}/api/v1/super-admin/test-camera/ws/${encodeURIComponent(sessionId)}?token=${encodeURIComponent(token)}`
}

export function TestCameraSection() {
  const [permissionStatus, setPermissionStatus] = useState('Waiting for Permission')
  const [streamStatus, setStreamStatus] = useState('Stream Stopped')
  const [processingStatus, setProcessingStatus] = useState('Waiting for Permission')
  const [deviceLabel, setDeviceLabel] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [targetFps, setTargetFps] = useState(1)
  const [resolution, setResolution] = useState('640x480')
  const [sessionId, setSessionId] = useState('')
  const [durationSeconds, setDurationSeconds] = useState(0)
  const [counters, setCounters] = useState({
    framesSent: 0,
    framesQueued: 0,
    framesProcessing: 0,
    framesProcessed: 0,
    framesFailed: 0,
    framesDropped: 0,
  })
  const [queueDepth, setQueueDepth] = useState(0)
  const [workerStatus, setWorkerStatus] = useState('unknown')
  const [latestResult, setLatestResult] = useState(null)
  const [finalSummary, setFinalSummary] = useState(null)
  const [busy, setBusy] = useState(false)

  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const mediaStreamRef = useRef(null)
  const wsRef = useRef(null)
  const captureTimerRef = useRef(null)
  const durationTimerRef = useRef(null)
  const sessionIdRef = useRef('')
  const streamingRef = useRef(false)
  const startedEpochRef = useRef(0)

  const stopTimers = useCallback(() => {
    if (captureTimerRef.current) {
      window.clearInterval(captureTimerRef.current)
      captureTimerRef.current = null
    }
    if (durationTimerRef.current) {
      window.clearInterval(durationTimerRef.current)
      durationTimerRef.current = null
    }
  }, [])

  const releaseCameraTracks = useCallback(() => {
    const stream = mediaStreamRef.current
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.onended = null
          track.stop()
        } catch {
          // Ignore track stop errors
        }
      }
      mediaStreamRef.current = null
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null
      } catch {
        // Ignore video reset errors
      }
    }
  }, [])

  const stopStreamAndRelease = useCallback(
    async ({ notifyBackend = true, reason = '' } = {}) => {
      const wasStreaming = streamingRef.current
      const sid = sessionIdRef.current
      streamingRef.current = false
      sessionIdRef.current = ''
      stopTimers()

      const ws = wsRef.current
      wsRef.current = null
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'unstream' }))
          }
          ws.close(1000, 'Unstream')
        } catch {
          // Ignore close errors
        }
      }

      if (notifyBackend && sid) {
        try {
          const summary = await unstreamTestCameraSession(sid)
          if (summary && typeof summary === 'object') {
            setFinalSummary(summary)
            setCounters({
              framesSent: summary.frames_sent ?? 0,
              framesProcessed: summary.frames_processed ?? 0,
              framesFailed: summary.frames_failed ?? 0,
              framesDropped: summary.frames_dropped ?? 0,
            })
          }
        } catch {
          // Best-effort shutdown
        }
      }

      releaseCameraTracks()
      setSessionId('')
      setStreamStatus('Stream Stopped')
      if (wasStreaming || sid) {
        setProcessingStatus(reason ? 'Processing Failed' : 'Stream Stopped')
      }
      if (reason) {
        setErrorMessage(reason)
      }
      setPermissionStatus('Waiting for Permission')
      setDeviceLabel('')
    },
    [releaseCameraTracks, stopTimers]
  )

  // Mandatory lifecycle cleanup: unmount, page unload, auth expiry.
  useEffect(() => {
    const handleUnload = () => {
      void stopStreamAndRelease({ notifyBackend: true })
    }
    const handleAuthExpired = () => {
      void stopStreamAndRelease({ notifyBackend: false, reason: 'Session expired. Camera stream stopped.' })
    }
    window.addEventListener('beforeunload', handleUnload)
    window.addEventListener('pagehide', handleUnload)
    window.addEventListener('auth-expired', handleAuthExpired)

    return () => {
      window.removeEventListener('beforeunload', handleUnload)
      window.removeEventListener('pagehide', handleUnload)
      window.removeEventListener('auth-expired', handleAuthExpired)
      void stopStreamAndRelease({ notifyBackend: true })
    }
  }, [stopStreamAndRelease])

  // Load live backend Redis queue / worker status on mount and subscribe to worker events via wsService.
  useEffect(() => {
    let cancelled = false
    if (typeof getTestCameraPipelineStatus === 'function') {
      void getTestCameraPipelineStatus()
        .then((st) => {
          if (cancelled || !st) return
          setQueueDepth(st.queue_depth ?? 0)
          setWorkerStatus(st.worker_status || 'unknown')
        })
        .catch(() => {})
    }

    const unsub = wsService.subscribe((envelope) => {
      if (envelope.event !== 'test_camera.event') return
      const data = envelope.data || {}
      if (sessionIdRef.current && data.session_id !== sessionIdRef.current) return
      const payload = data.payload || {}
      if (data.event_type === 'worker_processing') {
        setProcessingStatus('Processing')
        setCounters((prev) => ({ ...prev, framesProcessing: prev.framesProcessing + 1 }))
      } else if (data.event_type === 'frame_processed') {
        setProcessingStatus('Processing')
        if (payload.result) setLatestResult(payload.result)
        setQueueDepth(payload.queue_depth ?? 0)
        setCounters((prev) => ({
          ...prev,
          framesProcessing: Math.max(0, prev.framesProcessing - 1),
          framesProcessed: payload.frames_processed ?? prev.framesProcessed + 1,
          framesFailed: payload.frames_failed ?? prev.framesFailed,
          framesDropped: payload.frames_dropped ?? prev.framesDropped,
        }))
      } else if (data.event_type === 'frame_failed' || data.event_type === 'dlq' || data.event_type === 'retry') {
        setProcessingStatus('Processing Failed')
        if (payload.error) setErrorMessage(payload.error)
        if (payload.queue_depth != null) setQueueDepth(payload.queue_depth)
        setCounters((prev) => ({
          ...prev,
          framesProcessing: Math.max(0, prev.framesProcessing - 1),
          framesProcessed: payload.frames_processed ?? prev.framesProcessed,
          framesFailed: payload.frames_failed ?? prev.framesFailed,
        }))
      }
    })

    return () => {
      cancelled = true
      unsub()
    }
  }, [])

  // Attach MediaStream to preview element when permission is granted.
  useEffect(() => {
    if (videoRef.current && mediaStreamRef.current) {
      videoRef.current.srcObject = mediaStreamRef.current
    }
  }, [permissionStatus])

  async function handleRequestPermission() {
    setErrorMessage('')
    setFinalSummary(null)

    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setPermissionStatus('Camera Not Available')
      setErrorMessage(
        'HTTPS is required for laptop webcam access. This page is opened over an insecure HTTP connection, so the browser hides webcam APIs. Open the application over HTTPS (or localhost) and try again.'
      )
      return
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setPermissionStatus('Camera Not Available')
      setErrorMessage('This browser does not support the required webcam API (navigator.mediaDevices.getUserMedia).')
      return
    }

    const dim = RESOLUTIONS[resolution] || RESOLUTIONS['640x480']
    setBusy(true)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: dim.width },
          height: { ideal: dim.height },
        },
        audio: false,
      })

      releaseCameraTracks()
      mediaStreamRef.current = stream
      const videoTrack = stream.getVideoTracks()[0]
      if (videoTrack) {
        setDeviceLabel(videoTrack.label || 'Laptop Webcam')
        videoTrack.onended = () => {
          void stopStreamAndRelease({
            notifyBackend: true,
            reason: 'Camera permission was revoked or device became unavailable.',
          })
          setPermissionStatus('Camera Not Available')
        }
      }
      if (videoRef.current) {
        videoRef.current.srcObject = stream
      }
      setPermissionStatus('Permission Granted')
      setProcessingStatus('Waiting for Permission')
    } catch (err) {
      releaseCameraTracks()
      const name = err?.name || ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setPermissionStatus('Permission Denied')
        setErrorMessage(
          'Camera permission was denied. Open your browser site settings (lock/camera icon in the address bar), allow Camera access for this site, and try again.'
        )
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setPermissionStatus('Camera Not Available')
        setErrorMessage('No webcam was detected on this device.')
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setPermissionStatus('Camera Not Available')
        setErrorMessage('Your webcam is already being used by another application. Close it and try again.')
      } else {
        setPermissionStatus('Camera Not Available')
        setErrorMessage('Unable to access your webcam. Please check device and browser permissions.')
      }
    } finally {
      setBusy(false)
    }
  }

  function captureAndSendFrame() {
    const ws = wsRef.current
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!streamingRef.current || !ws || ws.readyState !== WebSocket.OPEN || !video || !canvas) {
      return
    }
    const dim = RESOLUTIONS[resolution] || RESOLUTIONS['640x480']
    const w = video.videoWidth || dim.width
    const h = video.videoHeight || dim.height
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(video, 0, 0, w, h)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72)
    try {
      ws.send(
        JSON.stringify({
          type: 'frame',
          content_type: 'image/jpeg',
          data_base64: dataUrl,
          width: w,
          height: h,
        })
      )
      setCounters((prev) => ({ ...prev, framesSent: prev.framesSent + 1 }))
    } catch {
      setProcessingStatus('Processing Failed')
      setErrorMessage('Unable to send frame over WebSocket connection.')
    }
  }

  async function handleStartStream() {
    if (streamingRef.current) return
    if (!mediaStreamRef.current) {
      setErrorMessage('Grant camera permission before starting the stream.')
      return
    }
    const token = sessionStorage.getItem('access_token')
    if (!token) {
      setErrorMessage('Authentication session expired. Please sign in again.')
      return
    }

    setErrorMessage('')
    setFinalSummary(null)
    setLatestResult(null)
    setDurationSeconds(0)
    setCounters({
      framesSent: 0,
      framesQueued: 0,
      framesProcessing: 0,
      framesProcessed: 0,
      framesFailed: 0,
      framesDropped: 0,
    })
    setBusy(true)

    try {
      const session = await createTestCameraSession({ target_fps: targetFps, resolution })
      const sid = session.session_id
      sessionIdRef.current = sid
      setSessionId(sid)

      const ws = new WebSocket(buildTestCameraWsUrl(sid, token))
      wsRef.current = ws

      ws.onopen = () => {
        if (wsRef.current !== ws) return
        streamingRef.current = true
        startedEpochRef.current = Date.now()
        setStreamStatus('Stream Started')
        setProcessingStatus('Processing')

        durationTimerRef.current = window.setInterval(() => {
          setDurationSeconds(Math.floor((Date.now() - startedEpochRef.current) / 1000))
        }, 1000)

        const intervalMs = Math.round(1000 / Math.max(1, Math.min(targetFps, 2)))
        captureAndSendFrame()
        captureTimerRef.current = window.setInterval(captureAndSendFrame, intervalMs)
      }

      ws.onmessage = (evt) => {
        if (wsRef.current !== ws) return
        try {
          const envelope = JSON.parse(evt.data)
          const data = envelope?.data || {}
          if (envelope.event === 'frame.queued') {
            setProcessingStatus('Processing')
            if (data.queue_depth != null) setQueueDepth(data.queue_depth)
            if (data.worker_status) setWorkerStatus(data.worker_status)
            if (data.summary) {
              setCounters((prev) => ({
                ...prev,
                framesSent: data.summary.frames_sent ?? prev.framesSent,
                framesQueued: data.summary.frames_queued ?? prev.framesQueued + 1,
                framesDropped: data.summary.frames_dropped ?? prev.framesDropped,
              }))
            }
          } else if (envelope.event === 'frame.result' && data.result) {
            setProcessingStatus('Processing')
            setLatestResult(data.result)
            if (data.summary) {
              setCounters({
                framesSent: data.summary.frames_sent ?? 0,
                framesProcessed: data.summary.frames_processed ?? 0,
                framesFailed: data.summary.frames_failed ?? 0,
                framesDropped: data.summary.frames_dropped ?? 0,
              })
            }
          } else if (envelope.event === 'frame.error') {
            setProcessingStatus('Processing Failed')
            setErrorMessage(data.error || 'Frame processing failed.')
            if (data.summary) {
              setCounters({
                framesSent: data.summary.frames_sent ?? 0,
                framesProcessed: data.summary.frames_processed ?? 0,
                framesFailed: data.summary.frames_failed ?? 0,
                framesDropped: data.summary.frames_dropped ?? 0,
              })
            }
          } else if (envelope.event === 'frame.dropped' && data.summary) {
            setCounters({
              framesSent: data.summary.frames_sent ?? 0,
              framesProcessed: data.summary.frames_processed ?? 0,
              framesFailed: data.summary.frames_failed ?? 0,
              framesDropped: data.summary.frames_dropped ?? 0,
            })
          } else if (envelope.event === 'stream.stopped') {
            setFinalSummary(data)
            setStreamStatus('Stream Stopped')
          }
        } catch {
          // Ignore malformed envelopes
        }
      }

      ws.onerror = () => {
        if (wsRef.current !== ws) return
        setErrorMessage('WebSocket streaming connection failed.')
        setProcessingStatus('Processing Failed')
      }

      ws.onclose = () => {
        if (wsRef.current !== ws) return
        wsRef.current = null
        if (streamingRef.current) {
          streamingRef.current = false
          stopTimers()
          setStreamStatus('Stream Stopped')
          setProcessingStatus('Processing Failed')
          setErrorMessage('Streaming connection closed. Click Start Stream after granting permission to test again.')
        }
      }
    } catch (err) {
      setStreamStatus('Stream Stopped')
      setProcessingStatus('Processing Failed')
      setErrorMessage(err?.message || 'Unable to start test camera stream.')
    } finally {
      setBusy(false)
    }
  }

  const isGranted = permissionStatus === 'Permission Granted'
  const isStreaming = streamStatus === 'Stream Started'

  const permTone = isGranted
    ? 'success'
    : permissionStatus === 'Permission Denied' || permissionStatus === 'Camera Not Available'
      ? 'error'
      : 'warning'

  return (
    <div className="ui-section-stack">
      <div className="welcome-section">
        <div>
          <h2>Test Camera</h2>
          <p>
            Isolated Super Admin laptop webcam test for in-memory frame validation and transport verification.{' '}
            <strong>No AI/CV inference model configured yet.</strong> Frames never enter passenger validation or
            permanent storage.
          </p>
        </div>
        <div className="cc-row-actions">
          <Badge tone={permTone}>{permissionStatus}</Badge>
          <Badge tone={isStreaming ? 'success' : 'neutral'}>{streamStatus}</Badge>
        </div>
      </div>

      {errorMessage && (
        <div className="cc-card" role="alert" style={{ borderColor: 'var(--color-error, #ef4444)' }}>
          <div className="cc-row-actions" style={{ gap: 8 }}>
            <ShieldAlert size={16} aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        </div>
      )}

      <div className="ui-kpi-grid">
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Stream Duration</div>
          <div className="ui-kpi-value">{formatDuration(durationSeconds)}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Frames Sent</div>
          <div className="ui-kpi-value">{counters.framesSent}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Frames Queued</div>
          <div className="ui-kpi-value">{counters.framesQueued}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Frames Processing</div>
          <div className="ui-kpi-value">{counters.framesProcessing}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Frames Processed</div>
          <div className="ui-kpi-value">{counters.framesProcessed}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Frames Failed</div>
          <div className="ui-kpi-value">{counters.framesFailed}</div>
        </div>
        <div className="ui-kpi-card">
          <div className="ui-kpi-head">Redis Queue / Worker</div>
          <div className="ui-kpi-value">{queueDepth} / {workerStatus}</div>
        </div>
      </div>

      <div className="cc-card">
        <div className="cc-card-heading">
          <div>
            <h2>Camera Permission &amp; Stream Controls</h2>
            <p>
              To test your laptop webcam, click <strong>Request Camera Permission</strong>. Your browser will ask for
              video-only permission. Granting permission displays a local preview only — frames are sent only after you
              explicitly click <strong>Start Stream</strong>.
            </p>
          </div>
        </div>

        <div className="ui-toolbar" style={{ marginBottom: 16 }}>
          <div className="ui-toolbar-filters">
            <Select
              label="Frame rate"
              value={String(targetFps)}
              disabled={isStreaming}
              onChange={(e) => setTargetFps(Number(e.target.value))}
            >
              <option value="1">1 FPS (Recommended)</option>
              <option value="2">2 FPS</option>
            </Select>
            <Select
              label="Resolution"
              value={resolution}
              disabled={isStreaming || isGranted}
              onChange={(e) => setResolution(e.target.value)}
            >
              <option value="320x240">320x240</option>
              <option value="640x480">640x480</option>
              <option value="1280x720">1280x720</option>
            </Select>
          </div>

          <div className="cc-row-actions">
            {!isGranted && !isStreaming && (
              <Button variant="primary" disabled={busy} onClick={() => void handleRequestPermission()}>
                <Camera size={14} aria-hidden="true" />
                <span>Request Camera Permission</span>
              </Button>
            )}
            {isGranted && !isStreaming && (
              <>
                <Button variant="primary" disabled={busy} onClick={() => void handleStartStream()}>
                  <Play size={14} aria-hidden="true" />
                  <span>Start Stream</span>
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void stopStreamAndRelease({ notifyBackend: false })}
                >
                  <CameraOff size={14} aria-hidden="true" />
                  <span>Release Camera</span>
                </Button>
              </>
            )}
            {isStreaming && (
              <Button
                variant="danger"
                onClick={() => void stopStreamAndRelease({ notifyBackend: true })}
              >
                <Square size={14} aria-hidden="true" />
                <span>Unstream</span>
              </Button>
            )}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 260,
            borderRadius: 10,
            overflow: 'hidden',
            background: 'var(--bg-elevated, #111827)',
            border: '1px solid var(--border-subtle, rgba(148,163,184,0.2))',
          }}
        >
          {isGranted || isStreaming ? (
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              style={{ width: '100%', maxHeight: 420, objectFit: 'contain' }}
            />
          ) : (
            <div style={{ textAlign: 'center', padding: 32, color: 'var(--text-muted, #94a3b8)' }}>
              <Video size={36} aria-hidden="true" style={{ marginBottom: 8 }} />
              <div style={{ fontWeight: 600 }}>{permissionStatus}</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>
                The camera never starts automatically. Click Request Camera Permission to preview your webcam.
              </div>
            </div>
          )}
        </div>
        <canvas ref={canvasRef} style={{ display: 'none' }} aria-hidden="true" />

        <div className="ui-detail-grid" style={{ marginTop: 12 }}>
          <div className="ui-detail-item"><span>Permission Status</span><strong>{permissionStatus}</strong></div>
          <div className="ui-detail-item"><span>Stream Status</span><strong>{streamStatus}</strong></div>
          <div className="ui-detail-item"><span>Processing Status</span><strong>{processingStatus}</strong></div>
          <div className="ui-detail-item"><span>Camera Device</span><strong>{deviceLabel || 'Not selected'}</strong></div>
          <div className="ui-detail-item"><span>Session ID</span><strong className="mono">{sessionId || '-'}</strong></div>
          <div className="ui-detail-item"><span>Frames Dropped</span><strong>{counters.framesDropped}</strong></div>
        </div>
      </div>

      {latestResult && (
        <div className="cc-card">
          <div className="cc-card-heading">
            <div>
              <h2>Latest Processing Response</h2>
              <p>
                In-memory frame validation and transport verification result (no image stored). No AI/CV inference
                model configured yet.
              </p>
            </div>
          </div>
          <div className="ui-detail-grid">
            <div className="ui-detail-item"><span>Status</span><strong>{latestResult.status}</strong></div>
            <div className="ui-detail-item"><span>Content Type</span><strong className="mono">{latestResult.content_type}</strong></div>
            <div className="ui-detail-item"><span>Frame Size</span><strong>{latestResult.byte_size} bytes</strong></div>
            <div className="ui-detail-item"><span>Dimensions</span><strong>{latestResult.width || '-'} x {latestResult.height || '-'}</strong></div>
            <div className="ui-detail-item"><span>Processing Time</span><strong>{latestResult.processing_duration_ms} ms</strong></div>
            <div className="ui-detail-item"><span>Fingerprint</span><strong className="mono">{latestResult.frame_fingerprint}</strong></div>
          </div>
        </div>
      )}

      {finalSummary && streamStatus === 'Stream Stopped' && (
        <div className="cc-card">
          <div className="cc-card-heading">
            <div>
              <h2>Final Test Summary</h2>
              <p>Summary of the completed isolated test camera session.</p>
            </div>
          </div>
          <div className="ui-detail-grid">
            <div className="ui-detail-item"><span>Session ID</span><strong className="mono">{finalSummary.session_id}</strong></div>
            <div className="ui-detail-item"><span>Stream Status</span><strong>{finalSummary.stream_status}</strong></div>
            <div className="ui-detail-item"><span>Frames Sent</span><strong>{finalSummary.frames_sent}</strong></div>
            <div className="ui-detail-item"><span>Frames Processed</span><strong>{finalSummary.frames_processed}</strong></div>
            <div className="ui-detail-item"><span>Frames Failed</span><strong>{finalSummary.frames_failed}</strong></div>
            <div className="ui-detail-item"><span>Frames Dropped</span><strong>{finalSummary.frames_dropped}</strong></div>
          </div>
        </div>
      )}
    </div>
  )
}
