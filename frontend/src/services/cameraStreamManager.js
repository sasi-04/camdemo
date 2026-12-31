/**
 * Persistent application-level camera streaming manager.
 *
 * Lives completely outside individual React page components so navigating between
 * Camera Management, Live Camera Status, Overview, My Cameras, and Camera Parameters
 * NEVER closes an active viewer WebSocket, revokes its Blob URL, or stops a stream.
 *
 * Sessions are terminated ONLY on explicit Stop, logout, auth expiry, revoked
 * permission, camera deletion/deactivation, or backend source stop.
 */

import { buildCameraStreamWsUrl } from '../config/apiConfig'
import { controlCameraStream, generateCameraStreamUrl } from './apiService'

export const STREAM_STATES = Object.freeze({
  IDLE: 'IDLE',
  STARTING: 'STARTING',
  CONNECTING: 'CONNECTING',
  RECEIVING_FRAMES: 'RECEIVING_FRAMES',
  STREAMING: 'STREAMING',
  RECONNECTING: 'RECONNECTING',
  STOPPING: 'STOPPING',
  STOPPED: 'STOPPED',
  AUTHENTICATION_FAILED: 'AUTHENTICATION_FAILED',
  CAMERA_OFFLINE: 'CAMERA_OFFLINE',
  PERMISSION_REVOKED: 'PERMISSION_REVOKED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  STREAM_ERROR: 'STREAM_ERROR',
})

const RECONNECT_DELAY_MS = 2500
const PING_INTERVAL_MS = 20000
const NO_FRAME_WARN_MS = 8000
const FRAME_STALE_MS = 10000

function createDefaultEntry(cameraId, cameraName = '') {
  return {
    cameraId: Number(cameraId),
    cameraName: cameraName || `Camera ${cameraId}`,
    sessionId: null,
    wsUrl: '',
    mode: '',
    tokenId: null,
    expiresAt: null,
    lifecycleState: STREAM_STATES.IDLE,
    agentConnected: false,
    cameraOnline: false,
    statusReceived: false,
    captureRunning: false,
    sourceStreaming: false,
    streamStartedByAdmin: false,
    viewerConnected: false,
    framesReceived: 0,
    lastFrameAt: null,
    lastFrameMono: 0,
    lastFrameUrl: '',
    actualFps: null,
    targetFps: null,
    resolution: null,
    lastHeartbeatAt: null,
    activeViewers: 0,
    error: '',
    isPending: false,
    pendingAction: null,
    ownerMode: 'viewer', // 'admin_source' | 'user_viewer' | 'viewer'
    intentionalStop: false,
    version: 0,
    updatedAt: Date.now(),
  }
}

class CameraStreamManager {
  constructor() {
    this._entries = new Map() // cameraId -> entry
    this._sockets = new Map() // cameraId -> WebSocket
    this._timers = new Map() // cameraId -> { ping, reconnect, noFrame, stale }
    this._inFlight = new Map() // cameraId -> Promise
    this._listeners = new Set()
    this._sessionIdentity = '' // `${user_id}:${role}`
    this._snapshotCache = {}
  }

  subscribe(listener) {
    this._listeners.add(listener)
    return () => {
      this._listeners.delete(listener)
    }
  }

  getSnapshot() {
    return this._snapshotCache
  }

  getEntry(cameraId) {
    return this._entries.get(Number(cameraId)) || null
  }

  isStreamingOrStarting(cameraId) {
    const e = this._entries.get(Number(cameraId))
    if (!e) return false
    return [
      STREAM_STATES.STARTING,
      STREAM_STATES.CONNECTING,
      STREAM_STATES.RECEIVING_FRAMES,
      STREAM_STATES.STREAMING,
      STREAM_STATES.RECONNECTING,
    ].includes(e.lifecycleState)
  }

  _rebuildSnapshot() {
    const next = {}
    for (const [cid, entry] of this._entries.entries()) {
      next[cid] = entry
    }
    this._snapshotCache = next
    for (const listener of this._listeners) {
      try {
        listener(this._snapshotCache)
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  _updateEntry(cameraId, patch) {
    const cid = Number(cameraId)
    const prev = this._entries.get(cid) || createDefaultEntry(cid)
    const next = {
      ...prev,
      ...patch,
      cameraId: cid,
      updatedAt: Date.now(),
    }
    this._entries.set(cid, next)
    this._rebuildSnapshot()
    return next
  }

  _clearTimers(cameraId) {
    const cid = Number(cameraId)
    const t = this._timers.get(cid)
    if (!t) return
    if (t.ping) window.clearInterval(t.ping)
    if (t.reconnect) window.clearTimeout(t.reconnect)
    if (t.noFrame) window.clearTimeout(t.noFrame)
    if (t.stale) window.clearTimeout(t.stale)
    this._timers.delete(cid)
  }

  _getTimers(cameraId) {
    const cid = Number(cameraId)
    let t = this._timers.get(cid)
    if (!t) {
      t = { ping: null, reconnect: null, noFrame: null, stale: null }
      this._timers.set(cid, t)
    }
    return t
  }

  _revokeBlobUrl(entry) {
    if (entry && entry.lastFrameUrl) {
      try {
        URL.revokeObjectURL(entry.lastFrameUrl)
      } catch {
        // Ignore revoke failures
      }
    }
  }

  _closeSocketOnly(cameraId, reason = 'Closed') {
    const cid = Number(cameraId)
    this._clearTimers(cid)
    const ws = this._sockets.get(cid)
    this._sockets.delete(cid)
    if (ws) {
      ws.onopen = null
      ws.onmessage = null
      ws.onerror = null
      ws.onclose = null
      try {
        ws.close(1000, reason)
      } catch {
        // Ignore
      }
    }
  }

  setSessionIdentity(identity) {
    const nextId = String(identity || '')
    if (this._sessionIdentity && this._sessionIdentity !== nextId) {
      // Account switched or logged out -> tear down every active viewer immediately
      this.destroyAll()
    }
    this._sessionIdentity = nextId
  }

  _openViewerSocket(cameraId, { wsUrl, token = '', isReconnect = false }) {
    const cid = Number(cameraId)
    this._closeSocketOnly(cid, 'Reconnecting viewer')

    if (typeof WebSocket === 'undefined') {
      this._updateEntry(cid, {
        lifecycleState: STREAM_STATES.STREAM_ERROR,
        viewerConnected: false,
        error: 'WebSocket is unavailable in this environment.',
      })
      return
    }

    const entry = this._entries.get(cid) || createDefaultEntry(cid)
    const authToken = token || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('access_token') : '')
    const finalUrl = wsUrl || buildCameraStreamWsUrl(cid, authToken)
    if (!finalUrl) {
      this._updateEntry(cid, {
        lifecycleState: STREAM_STATES.AUTHENTICATION_FAILED,
        viewerConnected: false,
        error: 'Authentication required to view stream.',
      })
      return
    }

    const myVersion = (entry.version || 0) + 1
    this._updateEntry(cid, {
      wsUrl: finalUrl,
      version: myVersion,
      lifecycleState: isReconnect ? STREAM_STATES.RECONNECTING : STREAM_STATES.CONNECTING,
      error: '',
    })

    let ws
    try {
      ws = new WebSocket(finalUrl)
      ws.binaryType = 'blob'
    } catch (err) {
      this._updateEntry(cid, {
        lifecycleState: STREAM_STATES.STREAM_ERROR,
        viewerConnected: false,
        error: err?.message || 'Unable to establish stream WebSocket.',
      })
      return
    }

    this._sockets.set(cid, ws)
    const timers = this._getTimers(cid)
    let receivedFrameInThisSocket = false

    const scheduleStaleCheck = () => {
      if (timers.stale) window.clearTimeout(timers.stale)
      timers.stale = window.setTimeout(() => {
        const cur = this._entries.get(cid)
        if (!cur || cur.version !== myVersion || cur.intentionalStop) return
        if (Date.now() - (cur.lastFrameMono || 0) >= FRAME_STALE_MS) {
          this._updateEntry(cid, {
            lifecycleState: cur.cameraOnline ? STREAM_STATES.RECEIVING_FRAMES : STREAM_STATES.CAMERA_OFFLINE,
            actualFps: 0,
            error: cur.cameraOnline ? 'No new frames received recently (0 fps).' : 'Camera is offline.',
          })
        }
      }, FRAME_STALE_MS)
    }

    timers.noFrame = window.setTimeout(() => {
      const cur = this._entries.get(cid)
      if (!cur || cur.version !== myVersion || cur.intentionalStop || receivedFrameInThisSocket) return
      if (cur.lifecycleState === STREAM_STATES.CONNECTING || cur.lifecycleState === STREAM_STATES.RECEIVING_FRAMES) {
        this._updateEntry(cid, {
          lifecycleState: cur.cameraOnline ? STREAM_STATES.RECEIVING_FRAMES : STREAM_STATES.CAMERA_OFFLINE,
          actualFps: 0,
          error: cur.agentConnected
            ? 'Connected, awaiting first valid frame from camera.'
            : 'Waiting for camera agent to connect.',
        })
      }
    }, NO_FRAME_WARN_MS)

    ws.onopen = () => {
      const cur = this._entries.get(cid)
      if (!cur || cur.version !== myVersion) return
      this._updateEntry(cid, {
        viewerConnected: true,
        lifecycleState: receivedFrameInThisSocket ? STREAM_STATES.STREAMING : STREAM_STATES.RECEIVING_FRAMES,
      })
      timers.ping = window.setInterval(() => {
        const activeWs = this._sockets.get(cid)
        if (activeWs && activeWs.readyState === WebSocket.OPEN) {
          activeWs.send('ping')
        }
      }, PING_INTERVAL_MS)
    }

    ws.onmessage = (event) => {
      const cur = this._entries.get(cid)
      if (!cur || cur.version !== myVersion) return

      if (event.data instanceof Blob) {
        receivedFrameInThisSocket = true
        if (timers.noFrame) {
          window.clearTimeout(timers.noFrame)
          timers.noFrame = null
        }
        const nextUrl = URL.createObjectURL(event.data)
        const prevUrl = cur.lastFrameUrl
        this._updateEntry(cid, {
          lifecycleState: STREAM_STATES.STREAMING,
          viewerConnected: true,
          captureRunning: true,
          sourceStreaming: true,
          framesReceived: (cur.framesReceived || 0) + 1,
          lastFrameAt: new Date().toISOString(),
          lastFrameMono: Date.now(),
          lastFrameUrl: nextUrl,
          error: '',
        })
        if (prevUrl && prevUrl !== nextUrl) {
          try {
            URL.revokeObjectURL(prevUrl)
          } catch {
            // Ignore
          }
        }
        scheduleStaleCheck()
        return
      }

      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data)
          if (msg?.event === 'stream.status' && msg?.data) {
            const d = msg.data
            const online = Boolean(d.camera_online ?? d.is_online)
            const patch = {
              agentConnected: Boolean(d.agent_connected),
              cameraOnline: online,
              statusReceived: true,
              captureRunning: Boolean(d.capture_running ?? d.streaming),
              sourceStreaming: Boolean(d.source_streaming ?? d.streaming),
              streamStartedByAdmin: d.stream_started_by_admin ?? cur.streamStartedByAdmin,
              actualFps: d.capture_fps !== undefined ? d.capture_fps : cur.actualFps,
              targetFps: d.target_fps !== undefined ? d.target_fps : cur.targetFps,
              resolution: d.resolution || cur.resolution,
              lastHeartbeatAt: d.last_heartbeat_at || cur.lastHeartbeatAt,
              activeViewers: d.active_viewers !== undefined ? d.active_viewers : cur.activeViewers,
            }
            if (!online && !receivedFrameInThisSocket) {
              patch.lifecycleState = STREAM_STATES.CAMERA_OFFLINE
              patch.error = d.error || (d.agent_connected ? 'Camera is disconnected.' : 'Waiting for camera agent to connect.')
            }
            this._updateEntry(cid, patch)
          }
        } catch {
          // Ignore malformed control frame
        }
      }
    }

    ws.onclose = (ev) => {
      if (this._sockets.get(cid) === ws) {
        this._sockets.delete(cid)
      }
      this._clearTimers(cid)
      const cur = this._entries.get(cid)
      if (!cur || cur.version !== myVersion) return

      if (cur.intentionalStop) {
        this._revokeBlobUrl(cur)
        this._updateEntry(cid, {
          lifecycleState: STREAM_STATES.STOPPED,
          viewerConnected: false,
          captureRunning: false,
          sourceStreaming: false,
          lastFrameUrl: '',
          actualFps: 0,
          isPending: false,
          pendingAction: null,
          error: '',
        })
        return
      }

      if (ev.code === 4401) {
        this._revokeBlobUrl(cur)
        this._updateEntry(cid, {
          lifecycleState: STREAM_STATES.SESSION_EXPIRED,
          viewerConnected: false,
          lastFrameUrl: '',
          error: 'Stream session expired or authentication failed.',
        })
        return
      }
      if (ev.code === 4403) {
        this._revokeBlobUrl(cur)
        const stoppedByAdmin = /stopped/i.test(String(ev.reason || ''))
        this._updateEntry(cid, {
          lifecycleState: stoppedByAdmin ? STREAM_STATES.STOPPED : STREAM_STATES.PERMISSION_REVOKED,
          viewerConnected: false,
          streamStartedByAdmin: stoppedByAdmin ? false : cur.streamStartedByAdmin,
          sourceStreaming: false,
          lastFrameUrl: '',
          error: stoppedByAdmin ? 'Stream stopped by Admin.' : 'Camera access revoked or stream not started.',
        })
        return
      }

      this._updateEntry(cid, {
        lifecycleState: STREAM_STATES.RECONNECTING,
        viewerConnected: false,
        error: 'Stream connection interrupted. Reconnecting...',
      })
      const nextTimers = this._getTimers(cid)
      nextTimers.reconnect = window.setTimeout(() => {
        const latest = this._entries.get(cid)
        if (!latest || latest.intentionalStop) return
        if (latest.ownerMode === 'admin_source') {
          void this.retryStream(cid, { cameraName: latest.cameraName })
        } else {
          this._openViewerSocket(cid, { wsUrl: '', isReconnect: true })
        }
      }, RECONNECT_DELAY_MS)
    }

    ws.onerror = () => {
      const cur = this._entries.get(cid)
      if (!cur || cur.version !== myVersion || cur.intentionalStop) return
      if (!receivedFrameInThisSocket) {
        this._updateEntry(cid, {
          lifecycleState: STREAM_STATES.RECONNECTING,
          viewerConnected: false,
          error: 'Unable to reach camera stream WebSocket.',
        })
      }
    }
  }

  /**
   * Start a camera source stream (Admin / Super Admin) and attach persistent viewer WS.
   * Deduplicates repeated clicks and reuses an already active socket if connected.
   */
  async startStream(cameraId, { cameraName = '', forceRestart = false } = {}) {
    const cid = Number(cameraId)
    if (!cid) return null
    if (this._inFlight.has(cid)) {
      return this._inFlight.get(cid)
    }

    const existing = this._entries.get(cid)
    if (!forceRestart && existing && existing.ownerMode === 'admin_source' && this._sockets.has(cid)) {
      const rs = this._sockets.get(cid)?.readyState
      if (rs === WebSocket.OPEN || rs === WebSocket.CONNECTING) {
        return existing
      }
    }

    const run = (async () => {
      this._updateEntry(cid, {
        cameraName: cameraName || existing?.cameraName || `Camera ${cid}`,
        lifecycleState: STREAM_STATES.STARTING,
        isPending: true,
        pendingAction: 'start',
        ownerMode: 'admin_source',
        intentionalStop: false,
        error: '',
      })
      try {
        const issued = await generateCameraStreamUrl(cid)
        await controlCameraStream(cid, 'start')
        const sessionId = issued.stream_token_id || `sess-${cid}-${Date.now()}`
        this._updateEntry(cid, {
          sessionId,
          mode: issued.mode || '',
          tokenId: issued.stream_token_id || null,
          expiresAt: issued.expires_at || null,
          agentConnected: Boolean(issued.agent_connected),
          cameraOnline: Boolean(issued.camera_health?.is_online),
          streamStartedByAdmin: true,
          isPending: false,
          pendingAction: null,
        })
        this._openViewerSocket(cid, { wsUrl: issued.ws_url || '', isReconnect: false })
        return this._entries.get(cid)
      } catch (err) {
        const status = err?.status
        const state = status === 401
          ? STREAM_STATES.AUTHENTICATION_FAILED
          : status === 403
            ? STREAM_STATES.PERMISSION_REVOKED
            : STREAM_STATES.STREAM_ERROR
        this._updateEntry(cid, {
          lifecycleState: state,
          isPending: false,
          pendingAction: null,
          error: err?.message || 'Unable to start camera stream.',
        })
        throw err
      } finally {
        this._inFlight.delete(cid)
      }
    })()

    this._inFlight.set(cid, run)
    return run
  }

  /**
   * Attach a read-only persistent viewer socket (Normal User viewing Admin-started stream,
   * or Admin joining a stream started from another tab/page).
   */
  attachViewer(cameraId, { cameraName = '', token = '', wsUrl = '' } = {}) {
    const cid = Number(cameraId)
    if (!cid) return
    const existing = this._entries.get(cid)
    if (existing && this._sockets.has(cid)) {
      const rs = this._sockets.get(cid)?.readyState
      if (rs === WebSocket.OPEN || rs === WebSocket.CONNECTING) {
        return
      }
    }
    this._updateEntry(cid, {
      cameraName: cameraName || existing?.cameraName || `Camera ${cid}`,
      ownerMode: existing?.ownerMode === 'admin_source' ? 'admin_source' : 'user_viewer',
      intentionalStop: false,
    })
    this._openViewerSocket(cid, { wsUrl, token, isReconnect: false })
  }

  /**
   * Stop either the shared source stream (Admin / Super Admin) or just this local viewer.
   */
  async stopStream(cameraId, { stopSource = false } = {}) {
    const cid = Number(cameraId)
    if (!cid) return
    const prev = this._entries.get(cid)
    this._updateEntry(cid, {
      lifecycleState: STREAM_STATES.STOPPING,
      isPending: true,
      pendingAction: 'stop',
      intentionalStop: true,
    })
    try {
      this._closeSocketOnly(cid, stopSource ? 'Admin stopped source stream' : 'Viewer stopped')
      if (stopSource) {
        await controlCameraStream(cid, 'stop')
      }
      if (prev) this._revokeBlobUrl(prev)
      this._updateEntry(cid, {
        lifecycleState: STREAM_STATES.STOPPED,
        viewerConnected: false,
        captureRunning: false,
        sourceStreaming: false,
        streamStartedByAdmin: stopSource ? false : Boolean(prev?.streamStartedByAdmin),
        lastFrameUrl: '',
        actualFps: 0,
        isPending: false,
        pendingAction: null,
        error: '',
      })
    } catch (err) {
      this._updateEntry(cid, {
        lifecycleState: STREAM_STATES.STREAM_ERROR,
        isPending: false,
        pendingAction: null,
        error: err?.message || 'Unable to stop camera stream.',
      })
      throw err
    }
  }

  async retryStream(cameraId, { cameraName = '' } = {}) {
    const cid = Number(cameraId)
    const cur = this._entries.get(cid)
    if (cur?.ownerMode === 'admin_source') {
      try {
        const issued = await generateCameraStreamUrl(cid)
        this._updateEntry(cid, {
          tokenId: issued.stream_token_id || null,
          expiresAt: issued.expires_at || null,
          mode: issued.mode || cur.mode,
          intentionalStop: false,
        })
        this._openViewerSocket(cid, { wsUrl: issued.ws_url || '', isReconnect: true })
        return
      } catch (err) {
        this._updateEntry(cid, {
          lifecycleState: err?.status === 401 ? STREAM_STATES.SESSION_EXPIRED : STREAM_STATES.STREAM_ERROR,
          error: err?.message || 'Unable to refresh stream session.',
        })
        return
      }
    }
    this.attachViewer(cid, { cameraName: cameraName || cur?.cameraName || '' })
  }

  handleWsEvent(envelope, currentRole = '') {
    const ev = envelope?.event
    const data = envelope?.data || {}
    const cid = data.camera_id !== undefined ? Number(data.camera_id) : null
    if (!ev || !cid) return

    if (ev === 'camera.deleted') {
      const prev = this._entries.get(cid)
      this._closeSocketOnly(cid, 'Camera deleted')
      if (prev) this._revokeBlobUrl(prev)
      this._entries.delete(cid)
      this._rebuildSnapshot()
      return
    }

    if (ev === 'camera.assignment_changed' && currentRole === 'user') {
      if (data.status === 'blocked' || data.status === 'revoked') {
        const prev = this._entries.get(cid)
        this._closeSocketOnly(cid, 'Access revoked')
        if (prev) this._revokeBlobUrl(prev)
        this._updateEntry(cid, {
          lifecycleState: STREAM_STATES.PERMISSION_REVOKED,
          viewerConnected: false,
          sourceStreaming: false,
          streamStartedByAdmin: false,
          lastFrameUrl: '',
          error: 'Camera access was revoked.',
          intentionalStop: true,
        })
      }
      return
    }

    if (ev === 'camera.stream.started') {
      const prev = this._entries.get(cid) || createDefaultEntry(cid, data.camera_name)
      this._updateEntry(cid, {
        cameraName: data.camera_name || prev.cameraName,
        streamStartedByAdmin: true,
        cameraOnline: data.is_online ?? prev.cameraOnline,
        statusReceived: data.is_online !== undefined ? true : prev.statusReceived,
        intentionalStop: false,
      })
      if (!this._sockets.has(cid)) {
        this.attachViewer(cid, { cameraName: data.camera_name || prev.cameraName })
      }
      return
    }

    if (ev === 'camera.stream.stopped') {
      const prev = this._entries.get(cid)
      this._closeSocketOnly(cid, 'Source stream stopped')
      if (prev) this._revokeBlobUrl(prev)
      this._updateEntry(cid, {
        lifecycleState: STREAM_STATES.STOPPED,
        viewerConnected: false,
        captureRunning: false,
        sourceStreaming: false,
        streamStartedByAdmin: false,
        lastFrameUrl: '',
        actualFps: 0,
        intentionalStop: true,
        error: '',
      })
      return
    }

    if (ev === 'camera.status') {
      const prev = this._entries.get(cid)
      if (!prev) return
      const online = data.is_online !== undefined ? Boolean(data.is_online) : prev.cameraOnline
      this._updateEntry(cid, {
        cameraOnline: online,
        statusReceived: data.is_online !== undefined ? true : prev.statusReceived,
        captureRunning: data.streaming !== undefined ? Boolean(data.streaming) : prev.captureRunning,
        streamStartedByAdmin: data.stream_started_by_admin !== undefined
          ? Boolean(data.stream_started_by_admin)
          : prev.streamStartedByAdmin,
        ...(online ? {} : { actualFps: 0 }),
      })
    }
  }

  /**
   * Close every active socket, cancel every timer, and revoke every Blob URL.
   * Called strictly on logout, account switch, or session expiration.
   */
  destroyAll() {
    for (const cid of Array.from(this._sockets.keys())) {
      this._closeSocketOnly(cid, 'Session ended')
    }
    for (const cid of Array.from(this._timers.keys())) {
      this._clearTimers(cid)
    }
    for (const entry of this._entries.values()) {
      this._revokeBlobUrl(entry)
    }
    this._entries.clear()
    this._inFlight.clear()
    this._rebuildSnapshot()
  }
}

export const cameraStreamManager = new CameraStreamManager()
