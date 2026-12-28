import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cameraStreamManager, STREAM_STATES } from '../services/cameraStreamManager'
import { AuthenticatedStreamView } from '../components/camera/AuthenticatedStreamView'
import * as apiService from '../services/apiService'

class FakeWebSocket {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSED = 3
  static instances = []

  constructor(url) {
    this.url = url
    this.readyState = FakeWebSocket.CONNECTING
    this.binaryType = ''
    this.closed = false
    this.onopen = null
    this.onmessage = null
    this.onclose = null
    this.onerror = null
    this.send = vi.fn()
    FakeWebSocket.instances.push(this)
  }

  triggerOpen() {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }

  triggerFrame() {
    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })
    this.onmessage?.({ data: blob })
  }

  triggerStatus(data) {
    this.onmessage?.({ data: JSON.stringify({ event: 'stream.status', data }) })
  }

  close(code = 1000, reason = '') {
    this.closed = true
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code, reason })
  }
}

describe('Persistent CameraStreamManager & navigation survival', () => {
  const origWs = globalThis.WebSocket
  const origCreateObj = URL.createObjectURL
  const origRevokeObj = URL.revokeObjectURL
  let blobSeq = 0

  beforeEach(() => {
    FakeWebSocket.instances = []
    blobSeq = 0
    globalThis.WebSocket = FakeWebSocket
    URL.createObjectURL = vi.fn(() => `blob:test-frame-${++blobSeq}`)
    URL.revokeObjectURL = vi.fn()
    cameraStreamManager.destroyAll()
    cameraStreamManager.setSessionIdentity('15:super_admin')
  })

  afterEach(() => {
    cameraStreamManager.destroyAll()
    globalThis.WebSocket = origWs
    URL.createObjectURL = origCreateObj
    URL.revokeObjectURL = origRevokeObj
    vi.restoreAllMocks()
  })

  it('transitions to STREAMING only after receiving a real frame and deduplicates repeated clicks', async () => {
    const genSpy = vi.spyOn(apiService, 'generateCameraStreamUrl').mockResolvedValue({
      ws_url: 'wss://api.test/api/v1/camera/11/stream-ws?st=tok1',
      stream_token_id: 'tid-1',
      mode: 'authenticated_backend_relay',
      agent_connected: true,
      camera_health: { is_online: true },
    })
    const ctrlSpy = vi.spyOn(apiService, 'controlCameraStream').mockResolvedValue({ streaming: true })

    await Promise.all([
      cameraStreamManager.startStream(11, { cameraName: 'Integrated Webcam' }),
      cameraStreamManager.startStream(11, { cameraName: 'Integrated Webcam' }),
    ])

    expect(genSpy).toHaveBeenCalledTimes(1)
    expect(ctrlSpy).toHaveBeenCalledTimes(1)
    expect(cameraStreamManager.getEntry(11).lifecycleState).toBe(STREAM_STATES.CONNECTING)

    const ws = FakeWebSocket.instances[0]
    act(() => ws.triggerOpen())
    // Socket open alone must NOT claim STREAMING yet!
    expect(cameraStreamManager.getEntry(11).lifecycleState).toBe(STREAM_STATES.RECEIVING_FRAMES)

    act(() => ws.triggerFrame())
    expect(cameraStreamManager.getEntry(11).lifecycleState).toBe(STREAM_STATES.STREAMING)
    expect(cameraStreamManager.getEntry(11).framesReceived).toBe(1)
  })

  it('keeps active WebSocket and Blob frame alive when preview component unmounts during navigation', async () => {
    vi.spyOn(apiService, 'generateCameraStreamUrl').mockResolvedValue({
      ws_url: 'wss://api.test/api/v1/camera/11/stream-ws?st=tok1',
      mode: 'authenticated_backend_relay',
      agent_connected: true,
      camera_health: { is_online: true },
    })
    const ctrlSpy = vi.spyOn(apiService, 'controlCameraStream').mockResolvedValue({ streaming: true })

    await cameraStreamManager.startStream(11, { cameraName: 'Integrated Webcam' })
    const ws = FakeWebSocket.instances[0]
    act(() => {
      ws.triggerOpen()
      ws.triggerFrame()
    })

    const { unmount } = render(
      <AuthenticatedStreamView cameraId={11} cameraName="Integrated Webcam" isActive isOnline />,
    )
    expect(screen.getByAltText(/Integrated Webcam/i)).toHaveAttribute('src', 'blob:test-frame-1')

    // Simulate navigating away (unmount Camera Management -> Live Camera Status)
    unmount()
    expect(ws.closed).toBe(false)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    expect(ctrlSpy).toHaveBeenCalledTimes(1) // no accidental stop call!

    // Remount on new page -> immediately shows active live frame with ZERO new sockets!
    render(<AuthenticatedStreamView cameraId={11} cameraName="Integrated Webcam" isActive isOnline />)
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(screen.getByAltText(/Integrated Webcam/i)).toHaveAttribute('src', 'blob:test-frame-1')
  })

  it('stops cleanly on explicit stop, camera.deleted, permission revocation, and logout destroyAll', async () => {
    vi.spyOn(apiService, 'generateCameraStreamUrl').mockResolvedValue({
      ws_url: 'wss://api.test/api/v1/camera/11/stream-ws?st=tok1',
      mode: 'authenticated_backend_relay',
      agent_connected: true,
      camera_health: { is_online: true },
    })
    const ctrlSpy = vi.spyOn(apiService, 'controlCameraStream').mockResolvedValue({ streaming: false })

    // Explicit source stop
    await cameraStreamManager.startStream(11, { cameraName: 'Integrated Webcam' })
    const ws1 = FakeWebSocket.instances[0]
    act(() => {
      ws1.triggerOpen()
      ws1.triggerFrame()
    })
    await cameraStreamManager.stopStream(11, { stopSource: true })
    expect(ctrlSpy).toHaveBeenCalledWith(11, 'stop')
    expect(ws1.closed).toBe(true)
    expect(cameraStreamManager.getEntry(11).lifecycleState).toBe(STREAM_STATES.STOPPED)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-frame-1')

    // Permission revocation terminates user viewer
    cameraStreamManager.setSessionIdentity('26:user')
    cameraStreamManager.attachViewer(12, { cameraName: 'USB 2.0 Camera', token: 'jwt-u1' })
    const ws2 = FakeWebSocket.instances[1]
    act(() => {
      ws2.triggerOpen()
      ws2.triggerFrame()
    })
    cameraStreamManager.handleWsEvent({ event: 'camera.assignment_changed', data: { camera_id: 12, status: 'revoked' } }, 'user')
    expect(ws2.closed).toBe(true)
    expect(cameraStreamManager.getEntry(12).lifecycleState).toBe(STREAM_STATES.PERMISSION_REVOKED)

    // Camera deletion removes entry completely
    cameraStreamManager.handleWsEvent({ event: 'camera.deleted', data: { camera_id: 12 } }, 'super_admin')
    expect(cameraStreamManager.getEntry(12)).toBeNull()

    // Account switch destroys all active sessions
    cameraStreamManager.attachViewer(11, { cameraName: 'Integrated Webcam', token: 'jwt-u2' })
    const ws3 = FakeWebSocket.instances[2]
    cameraStreamManager.setSessionIdentity('')
    expect(ws3.closed).toBe(true)
    expect(cameraStreamManager.getEntry(11)).toBeNull()
  })
})
