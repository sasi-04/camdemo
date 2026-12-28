import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LiveCameraStatusSection } from '../pages/sections/LiveCameraStatusSection'
import { PreferencesProvider } from '../context/PreferencesContext'

function renderWithPrefs(ui) {
  return render(<PreferencesProvider>{ui}</PreferencesProvider>)
}

describe('LiveCameraStatusSection', () => {
  it('renders live feed card with Stream status for active HTTP(S) stream camera and flips to Non-Stream on error', () => {
    const cam = {
      id: 5,
      camera_name: 'WEB CAM',
      is_active: true,
      is_online: true,
      stream_url: 'https://live-test.trycloudflare.com/stream.mjpg',
      last_heartbeat_at: '2026-12-24T13:00:00Z',
      last_message_at: '2026-12-24T13:00:00Z',
      stream_health: {
        health_status: 'HEALTHY',
        stream_url_status: 'reachable',
        resolution: '1280x720',
        capture_fps: 14.8,
        target_fps: 15,
        last_frame_at: '2026-12-24T13:00:00Z',
        last_frame_age_seconds: 0.2,
      },
    }

    renderWithPrefs(<LiveCameraStatusSection cameras={[cam]} onRefresh={vi.fn()} />)
    const card = screen.getByTestId('live-camera-card-5')
    expect(card).toHaveTextContent('WEB CAM')
    expect(card).toHaveTextContent('ID 5')
    expect(card).toHaveTextContent('Stream')
    expect(card).not.toHaveTextContent(/\bActive\b/i)
    expect(card).not.toHaveTextContent(/\bInactive\b/i)
    expect(card).not.toHaveTextContent(/\bOnline\b/i)
    expect(card).not.toHaveTextContent(/\bOffline\b/i)
    expect(card).toHaveTextContent('1280x720')
    expect(card).toHaveTextContent('14.8 fps')

    const img = screen.getByAltText(/Live video feed from WEB CAM/i)
    expect(img).toHaveAttribute('src', expect.stringContaining('https://live-test.trycloudflare.com/stream.mjpg'))

    // Simulate stream drop / tunnel failure
    fireEvent.error(img)
    expect(card).toHaveTextContent('Non-Stream')
  })

  it('triggers background onRefresh every 10s without changing the active live stream URL', () => {
    vi.useFakeTimers()
    try {
      const onRefresh = vi.fn()
      const cam = {
        id: 5,
        camera_name: 'WEB CAM',
        is_active: true,
        is_online: true,
        stream_url: 'https://live-test.trycloudflare.com/stream.mjpg',
        stream_health: {
          health_status: 'HEALTHY',
          stream_url_status: 'reachable',
          resolution: '1280x720',
          capture_fps: 14.8,
        },
      }
      renderWithPrefs(<LiveCameraStatusSection cameras={[cam]} onRefresh={onRefresh} />)
      const img = screen.getByAltText(/Live video feed from WEB CAM/i)
      fireEvent.load(img)
      const initialSrc = img.getAttribute('src')
      vi.advanceTimersByTime(10000)
      expect(onRefresh).toHaveBeenCalledTimes(1)
      expect(screen.getByAltText(/Live video feed from WEB CAM/i).getAttribute('src')).toBe(initialSrc)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows Non-Stream state when backend reports camera unreachable', () => {
    const cam = {
      id: 5,
      camera_name: 'WEB CAM',
      is_active: true,
      is_online: false,
      stream_url: 'https://dead-tunnel.trycloudflare.com/stream.mjpg',
      stream_health: {
        health_status: 'OFFLINE',
        stream_url_status: 'unreachable',
        error: 'Stream unreachable: timed out',
      },
    }

    renderWithPrefs(<LiveCameraStatusSection cameras={[cam]} onRefresh={vi.fn()} />)
    const card = screen.getByTestId('live-camera-card-5')
    expect(card).toHaveTextContent('Non-Stream')
    expect(card).toHaveTextContent('Stream unreachable: timed out')
    expect(screen.queryByAltText(/Live video feed from WEB CAM/i)).not.toBeInTheDocument()
  })
})
