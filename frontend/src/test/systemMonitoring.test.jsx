import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SystemMonitoringSection } from '../pages/sections/SystemMonitoringSection'
import { PreferencesProvider } from '../context/PreferencesContext'

function renderWithPrefs(ui) {
  return render(<PreferencesProvider>{ui}</PreferencesProvider>)
}

const HEALTHY_PAYLOAD = {
  checked_at: '2026-12-24T12:30:00Z',
  overall: {
    status: 'HEALTHY',
    total_checks: 12,
    counts: { healthy: 12, warning: 0, critical: 0, offline: 0, unknown: 0, expired: 0 },
  },
  components: [],
  api: {
    health_status: 'HEALTHY',
    request_count: 1420,
    error_count: 0,
    error_rate_percent: 0,
    avg_response_ms: 18.4,
    uptime_seconds: 90061,
    websocket_connections: 2,
  },
  website: {
    url: 'https://zigfeds.zusan.in/',
    status: 'HEALTHY',
    http_code: 200,
    response_time_ms: 29.5,
    last_checked_at: '2026-12-24T12:30:00Z',
    error: null,
  },
  mqtt: {
    connected: true,
    subscribed: true,
    health_status: 'HEALTHY',
    subscriber_status: 'HEALTHY',
    broker_host: 'mqtt-broker',
    broker_port: 8883,
    tls_enabled: true,
    tls_verified: true,
    topic: 'bus/+/passenger/validation',
    qos: 1,
    reconnect_count: 0,
  },
  redis: {
    connected: true,
    health_status: 'HEALTHY',
    used_memory_human: '3.2M',
    maxmemory_human: '256M',
    maxmemory_policy: 'noeviction',
    aof_enabled: true,
    stream_length: 188,
    pending_count: 0,
    consumer_lag: 0,
    dlq_length: 0,
  },
  worker: {
    consumer: 'worker-1',
    alive: true,
    paused: false,
    health_status: 'HEALTHY',
    avg_processing_ms: 4.1,
    processing_failures: 0,
    metrics: { messages_received: 200, messages_processed: 200, retry_attempts: 0 },
  },
  postgresql: {
    connected: true,
    health_status: 'HEALTHY',
    response_time_ms: 1.8,
    committed_inserts: 180,
    duplicates_skipped: 20,
    pool: { size: 5, checked_out: 1, overflow: 0 },
  },
  websocket: {
    health_status: 'HEALTHY',
    active_clients: 2,
    event_channel: 'camera:events',
  },
  ssl_certificates: {
    website: {
      id: 'website',
      label: 'Public Website SSL',
      domain: 'zigfeds.zusan.in',
      endpoint: 'zigfeds.zusan.in:443',
      termination: 'Apache HTTPS Reverse Proxy (port 443)',
      status: 'HEALTHY',
      subject_cn: 'zigfeds.zusan.in',
      issuer_cn: 'YR1',
      san: ['*.zigfeds.zusan.in', 'zigfeds.zusan.in'],
      valid_from: '2026-12-24T10:24:48Z',
      expires_at: '2027-03-24T10:24:47Z',
      days_remaining: 89,
      verified: true,
      verification_status: 'verified',
      protocol: 'TLSv1.3',
      cipher: 'TLS_AES_256_GCM_SHA384',
      last_checked_at: '2026-12-24T12:30:00Z',
    },
    mqtt_broker: {
      id: 'mqtt_broker',
      label: 'MQTT Broker TLS (Internal CA)',
      domain: 'mqtt-broker',
      endpoint: 'mqtt-broker:8883',
      termination: 'Mosquitto MQTT Broker (port 8883)',
      status: 'HEALTHY',
      subject_cn: 'mqtt-broker',
      issuer_cn: 'CameraControl-Prod-CA',
      valid_from: '2026-12-22T10:52:26Z',
      expires_at: '2029-03-26T10:52:26Z',
      days_remaining: 822,
      verified: true,
      verification_status: 'verified',
      protocol: 'TLSv1.3',
      last_checked_at: '2026-12-24T12:30:00Z',
    },
  },
  host: {
    available: true,
    stale: false,
    status: 'HEALTHY',
    age_seconds: 5,
    updated_at: '2026-12-24T12:29:55Z',
    cpu: { percent: 12.5, cores: 2, load_1m: 0.15, load_5m: 0.12, load_15m: 0.1 },
    memory: { percent: 38.4, used_mb: 1460, total_mb: 3800, available_mb: 2340 },
    disk: { percent: 31.2, used_gb: 9.3, total_gb: 29.8, free_gb: 20.5 },
    network: { rx_mb: 44.1, tx_mb: 28.7 },
    uptime: { uptime_seconds: 259200, uptime_human: '3d 0h 0m', hostname: 'ip-172-31-40-242' },
  },
  containers_status: 'HEALTHY',
  containers: [
    { name: 'prod_login_api', state: 'HEALTHY', status: 'running', health: 'healthy', restarts: 0, cpu_percent: 0.8, mem_usage: '95MiB / 3.8GiB', mem_percent: 2.5, updated_at: '2026-12-24T12:29:55Z' },
    { name: 'prod_mqtt_broker', state: 'HEALTHY', status: 'running', health: 'healthy', restarts: 0, cpu_percent: 0.3, mem_usage: '14MiB / 3.8GiB', mem_percent: 0.4, updated_at: '2026-12-24T12:29:55Z' },
  ],
}

describe('SystemMonitoringSection', () => {
  it('displays overall summary, separate SSL cards, host metrics, and container table', () => {
    const onForceRefresh = vi.fn()
    renderWithPrefs(
      <SystemMonitoringSection
        systemMonitoring={HEALTHY_PAYLOAD}
        wsStatus="connected"
        onForceRefresh={onForceRefresh}
      />,
    )

    expect(screen.getByTestId('overall-health-summary')).toHaveTextContent('HEALTHY')
    expect(screen.getByTestId('ssl-card-website')).toHaveTextContent('89 days')
    expect(screen.getByTestId('ssl-card-website')).toHaveTextContent('zigfeds.zusan.in')
    expect(screen.getByTestId('ssl-card-mqtt_broker')).toHaveTextContent('CameraControl-Prod-CA')
    expect(screen.getByTestId('ssl-card-mqtt_broker')).toHaveTextContent('Internal broker TLS certificate')
    expect(screen.getByTestId('ec2-host-panel')).toHaveTextContent('12.5%')
    expect(screen.getByTestId('docker-containers-panel')).toHaveTextContent('prod_login_api')
    expect(screen.getByTestId('docker-containers-panel')).toHaveTextContent('prod_mqtt_broker')
    expect(screen.queryByTestId('monitoring-issues-panel')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /refresh now/i }))
    expect(onForceRefresh).toHaveBeenCalledTimes(1)

    const autoBtn = screen.getByRole('button', { name: /auto-refresh: 15s/i })
    fireEvent.click(autoBtn)
    expect(screen.getByRole('button', { name: /auto-refresh: off/i })).toHaveAttribute('aria-pressed', 'false')
  })

  it('honestly shows EXPIRED, CRITICAL, OFFLINE, and UNKNOWN states with error details', () => {
    const degraded = {
      checked_at: '2026-12-24T12:30:00Z',
      overall: {
        status: 'CRITICAL',
        total_checks: 4,
        counts: { healthy: 1, warning: 0, critical: 0, offline: 1, unknown: 1, expired: 1 },
      },
      components: [
        { id: 'ssl_website', name: 'Website SSL Certificate', status: 'EXPIRED', error: 'Certificate expired 2 days ago' },
        { id: 'redis', name: 'Redis Queue & Stream', status: 'OFFLINE', error: 'Connection refused' },
        { id: 'ec2_host', name: 'EC2 Host Resources', status: 'UNKNOWN', error: 'Host snapshot unavailable' },
      ],
      ssl_certificates: {
        website: { id: 'website', label: 'Public Website SSL', domain: 'zigfeds.zusan.in', status: 'EXPIRED', days_remaining: -2, error: 'Certificate expired 2 days ago' },
        mqtt_broker: { id: 'mqtt_broker', label: 'MQTT Broker TLS (Internal CA)', status: 'UNKNOWN', error: 'Timed out' },
      },
      host: { available: false, status: 'UNKNOWN', error: 'Host snapshot unavailable' },
      containers: [],
      containers_status: 'UNKNOWN',
    }

    renderWithPrefs(<SystemMonitoringSection systemMonitoring={degraded} wsStatus="disconnected" />)

    expect(screen.getByTestId('overall-health-summary')).toHaveTextContent('CRITICAL')
    expect(screen.getByTestId('monitoring-issues-panel')).toHaveTextContent('Certificate expired 2 days ago')
    expect(screen.getByTestId('monitoring-issues-panel')).toHaveTextContent('Connection refused')
    expect(screen.getByTestId('ssl-card-website')).toHaveTextContent('EXPIRED')
    expect(screen.getByTestId('ssl-card-mqtt_broker')).toHaveTextContent('UNKNOWN')
    expect(screen.getByTestId('ec2-host-panel')).toHaveTextContent('UNKNOWN')
    expect(screen.getByTestId('docker-containers-panel')).toHaveTextContent('UNKNOWN')
  })
})
