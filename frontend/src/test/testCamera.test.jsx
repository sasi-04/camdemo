import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TestCameraSection } from '../pages/sections/TestCameraSection'
import * as apiService from '../services/apiService'

vi.mock('../services/apiService', () => ({
  createTestCameraSession: vi.fn(),
  getTestCameraPipelineStatus: vi.fn().mockResolvedValue({
    queue_depth: 0,
    pending_count: 0,
    dlq_length: 0,
    worker_status: 'running',
  }),
  unstreamTestCameraSession: vi.fn(),
}))

function createMockStream() {
  const track = {
    label: 'Integrated Test Webcam',
    stop: vi.fn(),
    onended: null,
  }
  return {
    stream: {
      getTracks: () => [track],
      getVideoTracks: () => [track],
    },
    track,
  }
}

describe('TestCameraSection permission and lifecycle controls', () => {
  let getUserMediaMock

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.setItem('access_token', 'test-token')
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    })
    getUserMediaMock = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    })
    apiService.createTestCameraSession.mockResolvedValue({
      session_id: 'sess-123',
      stream_status: 'Stream Started',
    })
    apiService.unstreamTestCameraSession.mockResolvedValue({
      session_id: 'sess-123',
      stream_status: 'Stream Stopped',
      frames_sent: 0,
      frames_processed: 0,
      frames_failed: 0,
      frames_dropped: 0,
    })
  })

  afterEach(() => {
    sessionStorage.clear()
  })

  it('never requests camera permission automatically on mount and does not use forbidden words', () => {
    const { container } = render(<TestCameraSection />)
    expect(getUserMediaMock).not.toHaveBeenCalled()
    expect(screen.getAllByText('Waiting for Permission').length).toBeGreaterThan(0)
    expect(container.textContent.toLowerCase()).not.toContain('active')
    expect(container.textContent.toLowerCase()).not.toContain('deactive')
  })

  it('requests video-only permission only after user click and does not auto-stream', async () => {
    const { stream, track } = createMockStream()
    getUserMediaMock.mockResolvedValue(stream)

    const { unmount } = render(<TestCameraSection />)
    fireEvent.click(screen.getByRole('button', { name: /request camera permission/i }))

    await waitFor(() => expect(getUserMediaMock).toHaveBeenCalledTimes(1))
    expect(getUserMediaMock).toHaveBeenCalledWith(
      expect.objectContaining({ audio: false, video: expect.any(Object) })
    )
    await waitFor(() => expect(screen.getAllByText('Permission Granted').length).toBeGreaterThan(0))
    expect(apiService.createTestCameraSession).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /start stream/i })).toBeInTheDocument()

    // Unmounting (navigating away) must release camera tracks
    unmount()
    expect(track.stop).toHaveBeenCalled()
  })

  it('handles permission denial with clear instructions', async () => {
    const err = new Error('Denied')
    err.name = 'NotAllowedError'
    getUserMediaMock.mockRejectedValue(err)

    render(<TestCameraSection />)
    fireEvent.click(screen.getByRole('button', { name: /request camera permission/i }))

    await waitFor(() => expect(screen.getAllByText('Permission Denied').length).toBeGreaterThan(0))
    expect(screen.getByText(/browser site settings/i)).toBeInTheDocument()
  })

  it('explains that HTTPS is required on insecure HTTP contexts', async () => {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: false,
    })
    render(<TestCameraSection />)
    fireEvent.click(screen.getByRole('button', { name: /request camera permission/i }))

    await waitFor(() => expect(screen.getByText(/HTTPS is required for laptop webcam access/i)).toBeInTheDocument())
    expect(getUserMediaMock).not.toHaveBeenCalled()
  })

  it('distinguishes missing webcam and camera-in-use errors', async () => {
    const notFound = new Error('No camera')
    notFound.name = 'NotFoundError'
    getUserMediaMock.mockRejectedValueOnce(notFound)

    const { unmount } = render(<TestCameraSection />)
    fireEvent.click(screen.getByRole('button', { name: /request camera permission/i }))
    await waitFor(() => expect(screen.getByText(/No webcam was detected/i)).toBeInTheDocument())
    unmount()

    const inUse = new Error('Busy')
    inUse.name = 'NotReadableError'
    getUserMediaMock.mockRejectedValueOnce(inUse)

    render(<TestCameraSection />)
    fireEvent.click(screen.getByRole('button', { name: /request camera permission/i }))
    await waitFor(() => expect(screen.getByText(/already being used by another application/i)).toBeInTheDocument())
  })
})
