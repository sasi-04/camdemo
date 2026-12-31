import { buildWsUrl } from '../config/apiConfig'

const HEARTBEAT_MS = 25000
const MAX_BACKOFF_MS = 30000
const DEDUPE_LIMIT = 200

class WebSocketClientService {
  constructor() {
    this.socket = null
    this.status = 'disconnected' // 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'unsupported'
    this.token = ''
    this.shouldReconnect = false
    this.reconnectAttempts = 0
    this.reconnectTimer = null
    this.heartbeatTimer = null
    this.eventListeners = new Set()
    this.statusListeners = new Set()
    this.seenIds = []
    this.seenSet = new Set()
  }

  getStatus() {
    return this.status
  }

  _setStatus(next) {
    if (this.status === next) return
    this.status = next
    this.statusListeners.forEach((cb) => {
      try {
        cb(next)
      } catch {
        // Ignore listener errors
      }
    })
  }

  onStatusChange(listener) {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  subscribe(listener) {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  _recordSeen(eventId) {
    if (!eventId) return false
    if (this.seenSet.has(eventId)) return true
    this.seenSet.add(eventId)
    this.seenIds.push(eventId)
    if (this.seenIds.length > DEDUPE_LIMIT) {
      const oldest = this.seenIds.shift()
      if (oldest) this.seenSet.delete(oldest)
    }
    return false
  }

  _buildUrl(token) {
    return buildWsUrl('/api/v1/ws', token)
  }

  _clearTimers() {
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.heartbeatTimer) {
      window.clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  connect(token) {
    if (!token) return
    if (typeof WebSocket === 'undefined') {
      this._setStatus('unsupported')
      return
    }

    this.token = token
    this.shouldReconnect = true
    this._clearTimers()

    if (this.socket) {
      try {
        this.socket.close(1000, 'Reconnecting')
      } catch {
        // Ignore close errors
      }
      this.socket = null
    }

    this._setStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting')

    let ws
    try {
      ws = new WebSocket(this._buildUrl(token))
    } catch {
      this._scheduleReconnect()
      return
    }

    this.socket = ws

    ws.onopen = () => {
      if (this.socket !== ws) return
      const wasReconnect = this.reconnectAttempts > 0 || Boolean(this._forceReconnectEvent)
      this._forceReconnectEvent = false
      this.reconnectAttempts = 0
      this._setStatus('connected')

      this.heartbeatTimer = window.setInterval(() => {
        if (this.socket === ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'ping' }))
          } catch {
            // Ignore send failure
          }
        }
      }, HEARTBEAT_MS)

      if (wasReconnect) {
        this._dispatchEvent({ event: 'ws.reconnected', data: {} })
      }
    }

    ws.onmessage = (msg) => {
      if (this.socket !== ws) return
      try {
        const parsed = JSON.parse(msg.data)
        if (!parsed || typeof parsed !== 'object') return
        if (parsed.event === 'pong') return
        if (parsed.event_id && this._recordSeen(parsed.event_id)) return
        this._dispatchEvent(parsed)
      } catch {
        // Safely ignore malformed messages
      }
    }

    ws.onerror = () => {
      // onclose handles reconnect cleanly
    }

    ws.onclose = (event) => {
      if (this.socket !== ws) return
      this.socket = null
      this._clearTimers()
      // 4401 / 4403 indicate auth/deactivated failures — do not spin reconnect
      if (!this.shouldReconnect || event.code === 4401 || event.code === 4403) {
        this._setStatus('disconnected')
        if (this.shouldReconnect && event.code === 4401) {
          window.dispatchEvent(new CustomEvent('ws-auth-failed', { detail: { code: event.code } }))
        }
        return
      }
      this._scheduleReconnect()
    }
  }

  reconnectWithToken(nextToken) {
    if (!nextToken || !this.shouldReconnect) return
    if (
      this.token === nextToken &&
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return
    }
    this._forceReconnectEvent = true
    this.reconnectAttempts = 0
    this.connect(nextToken)
  }

  _scheduleReconnect() {
    if (!this.shouldReconnect || !this.token) {
      this._setStatus('disconnected')
      return
    }
    this.reconnectAttempts += 1
    const delay = Math.min(1000 * (2 ** (this.reconnectAttempts - 1)), MAX_BACKOFF_MS)
    this._setStatus('reconnecting')
    this.reconnectTimer = window.setTimeout(() => {
      const latestToken = sessionStorage.getItem('access_token') || this.token
      if (this.shouldReconnect && latestToken) {
        this.connect(latestToken)
      } else {
        this._setStatus('disconnected')
      }
    }, delay)
  }

  _dispatchEvent(envelope) {
    this.eventListeners.forEach((cb) => {
      try {
        cb(envelope)
      } catch {
        // Isolate subscriber errors
      }
    })
  }

  disconnect() {
    this.shouldReconnect = false
    this.token = ''
    this.reconnectAttempts = 0
    this._clearTimers()
    if (this.socket) {
      const ws = this.socket
      this.socket = null
      try {
        ws.close(1000, 'Client disconnect')
      } catch {
        // Ignore close errors
      }
    }
    this._setStatus('disconnected')
  }
}

export const wsService = new WebSocketClientService()
