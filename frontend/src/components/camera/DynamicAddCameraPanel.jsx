import { useCallback, useEffect, useState } from 'react'
import { Globe, Loader2, Radar, RefreshCw, Usb, Wifi, WifiOff } from 'lucide-react'
import {
  assignAdminCameraToBus,
  createCamera,
  discoverOnvifViaAgent,
  getAdminFleetBuses,
  getAdminFleetJetsons,
  getDiscoveredAgentDevices,
  getDiscoveredOnvifCameras,
  inspectOnvifCamera,
  registerDiscoveredCamera,
  registerOnvifCamera,
  testRtspCamera,
} from '../../services/apiService'
import { Badge, Button } from '../ui'
import { AgentUsbDiscoveryTab } from './AgentUsbDiscoveryTab'
import { OnvifDiscoveryTab } from './OnvifDiscoveryTab'
import { ManualIpRtspTab } from './ManualIpRtspTab'
import { AGENT_STATE_META, formatShortTime, validateCameraHost } from './cameraValidation'

/**
 * Super Admin / Admin Dynamic Add Camera Panel with explicit Agent Connection UX:
 *   1. Integrated / USB Discovery (via authenticated camera agent)
 *   2. ONVIF PoE IP Camera Discovery & SOAP Inspection (via onsite Jetson/camera agent ONLY)
 *   3. Manual IP / RTSP Registration (with collapsed advanced settings & encryption at rest)
 */
export function DynamicAddCameraPanel({ registeredCameras = [], onCameraCreated, initialTab = 'agent' }) {
  const [tab, setTab] = useState(initialTab) // agent | onvif | rtsp
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState({ type: '', text: '' })

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const [agentState, setAgentState] = useState('disconnected')
  const [agentMeta, setAgentMeta] = useState({
    agent_id: null,
    agent_version: null,
    last_heartbeat_at: null,
    last_discovery_at: null,
    discovered_count: 0,
    discovery_error: null,
  })
  const [agentDevices, setAgentDevices] = useState([])
  const [agentNames, setAgentNames] = useState({})
  const [registeringIds, setRegisteringIds] = useState({})

  // ONVIF PoE state (passwords strictly transient in React state; never persisted to web storage)
  const [jetsons, setJetsons] = useState([])
  const [buses, setBuses] = useState([])
  const [selectedJetsonId, setSelectedJetsonId] = useState('')
  const [onvifTimeout, setOnvifTimeout] = useState('3')
  const [onvifDevices, setOnvifDevices] = useState([])
  const [onvifMeta, setOnvifMeta] = useState({
    last_discovery_at: null,
    last_error: null,
    backend_disabled: true,
    loaded: false,
  })
  const [onvifBusy, setOnvifBusy] = useState(false)
  const [onvifAuthInputs, setOnvifAuthInputs] = useState({})
  const [onvifNames, setOnvifNames] = useState({})
  const [onvifBusSelection, setOnvifBusSelection] = useState({})
  const [onvifProfileSelection, setOnvifProfileSelection] = useState({})
  const [inspectBusyKey, setInspectBusyKey] = useState('')
  const [manualOnvif, setManualOnvif] = useState({
    ip_address: '',
    onvif_port: '80',
    username: '',
    password: '',
  })
  const [manualInspection, setManualInspection] = useState(null)
  const [manualRegName, setManualRegName] = useState('')
  const [manualRegPassword, setManualRegPassword] = useState('')
  const [manualBusPk, setManualBusPk] = useState('')
  const [manualSelectedProfile, setManualSelectedProfile] = useState('')

  const [rtspForm, setRtspForm] = useState({
    camera_name: '',
    source_type: 'ip_rtsp',
    bus_pk: '',
    jetson_id: '',
    ip_address: '',
    network_port: '554',
    rtsp_path: '/stream1',
    onvif_port: '80',
    username: '',
    password: '',
  })
  const [rtspTestResult, setRtspTestResult] = useState(null)
  const [rtspReviewOpen, setRtspReviewOpen] = useState(false)

  const setOk = (text) => setNotice({ type: 'success', text })
  const setErr = (text) => setNotice({ type: 'error', text })

  const scanAgentDevices = useCallback(async ({ refresh = false, silent = false } = {}) => {
    if (!silent) {
      setBusy(true)
      setAgentState(refresh ? 'discovery_running' : 'connecting')
      setNotice({ type: '', text: '' })
    }
    try {
      const res = await getDiscoveredAgentDevices({ refresh })
      const connected = Boolean(res.agent_connected)
      const list = Array.isArray(res.devices) ? res.devices : []
      const nextState = connected
        ? (res.agent_state || (list.length > 0 ? 'discovery_completed' : 'no_devices_found'))
        : (res.discovery_error && String(res.discovery_error).toLowerCase().includes('auth') ? 'auth_failed' : 'disconnected')

      setAgentState(nextState)
      setAgentMeta({
        agent_id: res.agent_id || null,
        agent_version: res.agent_version || null,
        last_heartbeat_at: res.last_heartbeat_at || null,
        last_discovery_at: res.last_discovery_at || null,
        discovered_count: list.length,
        discovery_error: res.discovery_error || null,
      })
      setAgentDevices(list)
      const defaults = {}
      for (const dev of list) {
        defaults[dev.device_identifier] = dev.friendly_name || dev.device_identifier
      }
      setAgentNames((prev) => ({ ...defaults, ...prev }))

      if (!silent) {
        if (!connected) {
          setErr(
            res.discovery_error
              ? `Agent Disconnected: ${res.discovery_error}`
              : 'Agent Disconnected — start the Linux SeedJetson agent (camera-streamer/jetson/start_jetson_agent.sh or feds-jetson-agent.service) on the onsite device with matching CAMERA_AGENT_TOKEN.',
          )
        } else if (list.length === 0) {
          setOk('Agent Connected, but no physical integrated or USB cameras were reported (virtual cameras are excluded).')
        } else {
          setOk(`Discovery Completed: found ${list.length} physical camera(s).`)
        }
      }
    } catch (err) {
      if (err?.status === 404) {
        setAgentState('error')
        if (!silent) {
          setErr('Camera discovery endpoint is unavailable on this backend (HTTP 404). Deploy the updated backend before running device discovery.')
        }
      } else if (err?.status === 401 || err?.status === 403) {
        setAgentState('auth_failed')
        if (!silent) setErr('Authentication Failed: Admin or Super Admin session is required for device discovery.')
      } else {
        setAgentState('error')
        if (!silent) setErr(err?.message || 'Camera Connection Error while contacting discovery service.')
      }
    } finally {
      if (!silent) setBusy(false)
    }
  }, [])

  const loadOnvifContext = useCallback(async () => {
    try {
      const [discRes, jetRes, busRes] = await Promise.allSettled([
        getDiscoveredOnvifCameras(),
        getAdminFleetJetsons({ active_only: true, limit: 100 }),
        getAdminFleetBuses({ limit: 100 }),
      ])
      if (discRes.status === 'fulfilled' && discRes.value) {
        const list = Array.isArray(discRes.value.devices) ? discRes.value.devices : []
        setOnvifDevices(list)
        setOnvifMeta({
          last_discovery_at: discRes.value.last_discovery_at || null,
          last_error: discRes.value.last_discovery_error || null,
          backend_disabled: discRes.value.backend_lan_discovery_disabled !== false,
          loaded: true,
        })
        const nameDefaults = {}
        const profDefaults = {}
        for (const dev of list) {
          nameDefaults[dev.device_identifier] = dev.friendly_name || `ONVIF ${dev.ip_address}`
          if (dev.selected_profile_token) profDefaults[dev.device_identifier] = dev.selected_profile_token
        }
        setOnvifNames((prev) => ({ ...nameDefaults, ...prev }))
        setOnvifProfileSelection((prev) => ({ ...profDefaults, ...prev }))
      } else {
        setOnvifMeta((prev) => ({ ...prev, loaded: true }))
      }
      if (jetRes.status === 'fulfilled' && Array.isArray(jetRes.value?.jetsons)) {
        setJetsons(jetRes.value.jetsons)
      }
      if (busRes.status === 'fulfilled' && Array.isArray(busRes.value?.buses)) {
        setBuses(busRes.value.buses)
      }
    } catch {
      setOnvifMeta((prev) => ({ ...prev, loaded: true }))
    }
  }, [])

  useEffect(() => {
    void scanAgentDevices({ refresh: false, silent: true })
  }, [scanAgentDevices])

  useEffect(() => {
    if ((tab === 'onvif' || tab === 'rtsp') && !onvifMeta.loaded) {
      void loadOnvifContext()
    }
  }, [tab, onvifMeta.loaded, loadOnvifContext])

  async function handleRegisterDiscovered(dev) {
    const devId = dev.device_identifier
    if (registeringIds[devId]) return
    const name = String(agentNames[devId] || dev.friendly_name || '').trim()
    if (name.length < 2) {
      setErr('Enter a camera name (at least 2 characters) before registering.')
      return
    }
    setRegisteringIds((p) => ({ ...p, [devId]: true }))
    setBusy(true)
    setNotice({ type: '', text: '' })
    try {
      const res = await registerDiscoveredCamera({
        camera_name: name,
        device_identifier: devId,
        source_type: dev.source_type === 'integrated' ? 'integrated' : 'usb',
        device_type: dev.device_type || (dev.source_type === 'integrated' ? 'integrated_usb' : 'external_usb'),
      })
      if (res.already_registered) {
        setOk(`Already registered as "${res.camera?.camera_name}" (Camera ID ${res.camera?.id}) — re-bound to live agent.`)
      } else {
        setOk(`Registered "${name}" (Camera ID ${res.camera?.id}) pending verification. Use Verify Preview to confirm real video.`)
      }
      if (typeof onCameraCreated === 'function' && res.camera) {
        await onCameraCreated(res.camera)
      }
      await scanAgentDevices({ refresh: false, silent: true })
    } catch (err) {
      setErr(err?.message || 'Failed to register discovered camera.')
    } finally {
      setRegisteringIds((p) => ({ ...p, [devId]: false }))
      setBusy(false)
    }
  }

  async function scanOnvif() {
    setOnvifBusy(true)
    setBusy(true)
    setNotice({ type: '', text: '' })
    try {
      const res = await discoverOnvifViaAgent({
        jetson_id: selectedJetsonId || null,
        timeout_seconds: Number(onvifTimeout || 3),
      })
      const list = Array.isArray(res.devices) ? res.devices : []
      setOnvifDevices(list)
      setOnvifMeta({
        last_discovery_at: res.last_discovery_at || new Date().toISOString(),
        last_error: res.agent_error || null,
        backend_disabled: res.backend_lan_discovery_disabled !== false,
        loaded: true,
      })
      const nameDefaults = {}
      const profDefaults = {}
      for (const dev of list) {
        nameDefaults[dev.device_identifier] = dev.friendly_name || `ONVIF ${dev.ip_address}`
        if (dev.selected_profile_token) profDefaults[dev.device_identifier] = dev.selected_profile_token
      }
      setOnvifNames((prev) => ({ ...nameDefaults, ...prev }))
      setOnvifProfileSelection((prev) => ({ ...profDefaults, ...prev }))

      if (!res.agent_connected) {
        setErr(res.agent_error || 'No authenticated onsite camera/Jetson agent is connected. EC2 backend does not scan private LANs directly.')
      } else if (res.agent_error && list.length === 0) {
        setErr(res.agent_error)
      } else if (list.length === 0) {
        setOk('ONVIF scan completed via onsite agent: 0 PoE cameras responded on the local camera LAN. Check PoE switch/VLAN or inspect a camera IP manually below.')
      } else {
        setOk(`ONVIF scan completed: found ${list.length} PoE camera(s) on the onsite LAN. Inspect credentials & media profiles before registering.`)
      }
    } catch (err) {
      setOnvifMeta((prev) => ({ ...prev, last_error: err?.message || 'ONVIF discovery failed' }))
      setErr(err?.message || 'ONVIF discovery failed.')
    } finally {
      setOnvifBusy(false)
      setBusy(false)
    }
  }

  async function handleInspectDiscoveredOnvif(dev) {
    const devId = dev.device_identifier
    const creds = onvifAuthInputs[devId] || {}
    setInspectBusyKey(devId)
    setNotice({ type: '', text: '' })
    try {
      const res = await inspectOnvifCamera({
        ip_address: dev.ip_address,
        onvif_port: Number(dev.onvif_port || 80),
        xaddr: dev.xaddr || undefined,
        username: creds.username ? creds.username.trim() : undefined,
        password: creds.password || undefined,
        jetson_id: selectedJetsonId ? Number(selectedJetsonId) : undefined,
      })
      setOnvifAuthInputs((prev) => ({
        ...prev,
        [devId]: { username: creds.username || '', password: '' },
      }))
      setOnvifDevices((prev) =>
        prev.map((item) =>
          item.device_identifier === devId
            ? {
                ...item,
                onvif_compatible: res.onvif_compatible,
                auth_status: res.auth_status,
                device_info: res.device_info,
                manufacturer: res.device_info?.manufacturer || item.manufacturer,
                model: res.device_info?.model || item.model,
                firmware_version: res.device_info?.firmware_version,
                serial_number: res.device_info?.serial_number,
                capabilities: res.capabilities,
                media_profiles: res.media_profiles || [],
                rtsp_available: Boolean(res.rtsp_available),
                selected_profile_token: res.selected_profile_token,
                redacted_rtsp_url: res.redacted_rtsp_url,
                last_error: res.error || null,
              }
            : item,
        ),
      )
      if (res.selected_profile_token) {
        setOnvifProfileSelection((prev) => ({ ...prev, [devId]: res.selected_profile_token }))
      }
      if (res.ok) {
        setOk(`Inspected ${dev.ip_address}: ${res.device_info?.manufacturer || 'ONVIF'} ${res.device_info?.model || ''} (${(res.media_profiles || []).length} media profile(s)).`)
      } else {
        setErr(res.error || `Inspection failed for ${dev.ip_address}.`)
      }
    } catch (err) {
      setOnvifAuthInputs((prev) => ({
        ...prev,
        [devId]: { username: creds.username || '', password: '' },
      }))
      setErr(err?.message || 'ONVIF inspection failed.')
    } finally {
      setInspectBusyKey('')
    }
  }

  async function handleRegisterOnvifDevice(dev) {
    const devId = dev.device_identifier
    const name = String(onvifNames[devId] || dev.friendly_name || '').trim()
    if (name.length < 2) {
      setErr('Enter a camera name (at least 2 characters) before registering.')
      return
    }
    const creds = onvifAuthInputs[devId] || {}
    const profiles = Array.isArray(dev.media_profiles) ? dev.media_profiles : []
    const chosenToken = onvifProfileSelection[devId] || dev.selected_profile_token || null
    const chosenProfile = profiles.find((p) => p.token === chosenToken) || profiles[0] || null
    const busPk = onvifBusSelection[devId] || null

    setInspectBusyKey(devId)
    setNotice({ type: '', text: '' })
    try {
      const res = await registerOnvifCamera({
        camera_name: name,
        device_identifier: devId,
        ip_address: dev.ip_address,
        onvif_port: Number(dev.onvif_port || 80),
        network_port: Number(chosenProfile?.rtsp_port || 554),
        rtsp_path: chosenProfile?.rtsp_path || '/stream1',
        username: creds.username ? creds.username.trim() : undefined,
        password: creds.password || undefined,
        bus_pk: busPk ? Number(busPk) : undefined,
        jetson_id: selectedJetsonId ? Number(selectedJetsonId) : undefined,
        manufacturer: dev.manufacturer || dev.device_info?.manufacturer || undefined,
        model: dev.model || dev.device_info?.model || undefined,
        firmware_version: dev.firmware_version || dev.device_info?.firmware_version || undefined,
        serial_number: dev.serial_number || dev.device_info?.serial_number || undefined,
        selected_profile_token: chosenToken || undefined,
        auth_status: dev.auth_status || undefined,
        media_profiles: profiles,
        capabilities: dev.capabilities || {},
      })
      setOnvifAuthInputs((prev) => ({
        ...prev,
        [devId]: { username: creds.username || '', password: '' },
      }))
      setOk(res.message || `Registered ONVIF camera "${name}" in DRAFT (not auto-selected for FEDS).`)
      if (typeof onCameraCreated === 'function' && res.camera) {
        await onCameraCreated(res.camera)
      }
      await loadOnvifContext()
    } catch (err) {
      setErr(err?.message || 'Unable to register ONVIF camera.')
    } finally {
      setInspectBusyKey('')
    }
  }

  async function handleManualInspect(e) {
    e.preventDefault()
    setInspectBusyKey('manual')
    setManualInspection(null)
    setNotice({ type: '', text: '' })
    const submittedPass = manualOnvif.password
    const submittedUser = manualOnvif.username.trim()
    try {
      const res = await inspectOnvifCamera({
        ip_address: manualOnvif.ip_address.trim(),
        onvif_port: Number(manualOnvif.onvif_port || 80),
        username: submittedUser || undefined,
        password: submittedPass || undefined,
        jetson_id: selectedJetsonId ? Number(selectedJetsonId) : undefined,
      })
      setManualOnvif((prev) => ({ ...prev, password: '' }))
      setManualInspection(res)
      if (res.selected_profile_token) setManualSelectedProfile(res.selected_profile_token)
      if (!manualRegName.trim()) {
        const label = [res.device_info?.manufacturer, res.device_info?.model].filter(Boolean).join(' ')
        setManualRegName(label || `PoE Cam ${res.ip_address}`)
      }
      if (res.ok) {
        setOk(`ONVIF inspection succeeded for ${res.ip_address} (${(res.media_profiles || []).length} profile(s)).`)
      } else {
        setErr(res.error || `ONVIF inspection failed for ${manualOnvif.ip_address.trim()}.`)
      }
    } catch (err) {
      setManualOnvif((prev) => ({ ...prev, password: '' }))
      setErr(err?.message || 'Manual ONVIF inspection failed.')
    } finally {
      setInspectBusyKey('')
    }
  }

  async function handleRegisterManualOnvif() {
    if (!manualInspection) return
    const name = manualRegName.trim()
    if (name.length < 2) {
      setErr('Enter a camera name (at least 2 characters) before registering.')
      return
    }
    const profiles = Array.isArray(manualInspection.media_profiles) ? manualInspection.media_profiles : []
    const chosenProfile = profiles.find((p) => p.token === manualSelectedProfile) || profiles[0] || null
    setInspectBusyKey('manual-reg')
    setNotice({ type: '', text: '' })
    try {
      const res = await registerOnvifCamera({
        camera_name: name,
        ip_address: manualInspection.ip_address,
        onvif_port: Number(manualInspection.onvif_port || 80),
        network_port: Number(chosenProfile?.rtsp_port || 554),
        rtsp_path: chosenProfile?.rtsp_path || '/stream1',
        username: manualOnvif.username.trim() || undefined,
        password: manualRegPassword || undefined,
        bus_pk: manualBusPk ? Number(manualBusPk) : undefined,
        jetson_id: selectedJetsonId ? Number(selectedJetsonId) : undefined,
        manufacturer: manualInspection.device_info?.manufacturer || undefined,
        model: manualInspection.device_info?.model || undefined,
        firmware_version: manualInspection.device_info?.firmware_version || undefined,
        serial_number: manualInspection.device_info?.serial_number || undefined,
        selected_profile_token: manualSelectedProfile || undefined,
        auth_status: manualInspection.auth_status || undefined,
        media_profiles: profiles,
        capabilities: manualInspection.capabilities || {},
      })
      setManualOnvif({ ip_address: '', onvif_port: '80', username: '', password: '' })
      setManualInspection(null)
      setManualRegName('')
      setManualRegPassword('')
      setManualBusPk('')
      setManualSelectedProfile('')
      setOk(res.message || `Registered ONVIF camera "${name}" in DRAFT (not auto-selected for FEDS).`)
      if (typeof onCameraCreated === 'function' && res.camera) {
        await onCameraCreated(res.camera)
      }
      await loadOnvifContext()
    } catch (err) {
      setErr(err?.message || 'Unable to register ONVIF camera.')
    } finally {
      setInspectBusyKey('')
    }
  }

  function applyOnvifDevice(dev) {
    setRtspForm((prev) => ({
      ...prev,
      camera_name: dev.friendly_name || `ONVIF ${dev.ip_address}`,
      source_type: 'ip_onvif',
      ip_address: dev.ip_address || '',
      onvif_port: String(dev.onvif_port || 80),
      network_port: '554',
    }))
    setTab('rtsp')
    setOk(`Selected ONVIF device ${dev.ip_address}. Enter credentials if required, test connectivity, and register.`)
  }

  async function handleTestRtsp() {
    const hostErr = validateCameraHost(rtspForm.ip_address)
    if (hostErr) {
      setErr(hostErr)
      return
    }
    setBusy(true)
    setRtspTestResult(null)
    setNotice({ type: '', text: '' })
    try {
      const res = await testRtspCamera({
        ip_address: rtspForm.ip_address.trim(),
        network_port: Number(rtspForm.network_port || 554),
        rtsp_path: rtspForm.rtsp_path.trim() || '/stream1',
        username: rtspForm.username || undefined,
        password: rtspForm.password || undefined,
      })
      setRtspTestResult(res)
      if (res.ok) setOk(res.message || `RTSP check succeeded (${res.tested_via}).`)
      else setErr(res.error || 'RTSP connectivity check failed.')
    } catch (err) {
      setErr(err?.message || 'Unable to test RTSP connectivity.')
    } finally {
      setBusy(false)
    }
  }

  function handlePrepareRtspReview(e) {
    e.preventDefault()
    const hostErr = validateCameraHost(rtspForm.ip_address)
    if (hostErr) {
      setErr(hostErr)
      return
    }
    if (rtspForm.camera_name.trim().length < 2) {
      setErr('Enter a camera name (at least 2 characters).')
      return
    }
    setNotice({ type: '', text: '' })
    setRtspReviewOpen(true)
  }

  async function handleRegisterIpCamera(e) {
    if (e?.preventDefault) e.preventDefault()
    const hostErr = validateCameraHost(rtspForm.ip_address)
    if (hostErr) {
      setErr(hostErr)
      return
    }
    setBusy(true)
    setNotice({ type: '', text: '' })
    try {
      const chosenBusPk = rtspForm.bus_pk ? Number(rtspForm.bus_pk) : null
      const res = await createCamera({
        camera_name: rtspForm.camera_name.trim(),
        source_type: rtspForm.source_type,
        connection_method: rtspForm.source_type === 'ip_onvif' ? 'onvif' : 'rtsp',
        transport_mode: 'relay',
        ip_address: rtspForm.ip_address.trim(),
        network_port: Number(rtspForm.network_port || 554),
        rtsp_path: rtspForm.rtsp_path.trim() || '/stream1',
        onvif_port: rtspForm.source_type === 'ip_onvif' ? Number(rtspForm.onvif_port || 80) : undefined,
        username: rtspForm.username || undefined,
        password: rtspForm.password || undefined,
        is_active: true,
        is_online: false,
        initial_lifecycle_status: 'DRAFT',
      })
      let busNote = ''
      let busAssignError = ''
      if (chosenBusPk && res.camera?.id) {
        try {
          await assignAdminCameraToBus(res.camera.id, chosenBusPk, 'Initial bus assignment during camera onboarding')
          const b = buses.find((item) => item.id === chosenBusPk)
          busNote = b ? ` and assigned to Bus ${b.bus_id}` : ' and assigned to the selected bus'
        } catch (assignErr) {
          busAssignError = assignErr?.message || 'Assign manually in Bus & Compatibility.'
        }
      }
      if (busAssignError) {
        setErr(`Registered IP camera "${rtspForm.camera_name.trim()}" in DRAFT, but bus assignment failed: ${busAssignError}`)
      } else {
        setOk(`Registered IP camera "${rtspForm.camera_name.trim()}" in DRAFT${busNote} (credentials encrypted at rest; not auto-selected for FEDS).`)
      }
      setRtspForm({
        camera_name: '',
        source_type: 'ip_rtsp',
        bus_pk: '',
        jetson_id: '',
        ip_address: '',
        network_port: '554',
        rtsp_path: '/stream1',
        onvif_port: '80',
        username: '',
        password: '',
      })
      setRtspTestResult(null)
      setRtspReviewOpen(false)
      if (typeof onCameraCreated === 'function') await onCameraCreated(res.camera)
    } catch (err) {
      setErr(err?.message || 'Unable to register IP camera.')
    } finally {
      setBusy(false)
    }
  }

  const stateMeta = AGENT_STATE_META[agentState] || AGENT_STATE_META.disconnected
  const isAgentOnline = agentState === 'connected' || agentState === 'discovery_completed' || agentState === 'no_devices_found'
  const selectedJetson = jetsons.find((j) => String(j.id) === String(selectedJetsonId)) || null

  return (
    <div className="cc-card" data-testid="dynamic-add-camera-panel">
      {/* Agent Status Strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          padding: '10px 14px',
          marginBottom: 16,
          borderRadius: 8,
          border: '1px solid var(--border-subtle)',
          background: 'var(--bg-surface-elevated, var(--surface-muted, rgba(255,255,255,0.03)))',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {isAgentOnline ? (
            <Wifi size={16} style={{ color: 'var(--status-success)' }} aria-hidden="true" />
          ) : (
            <WifiOff size={16} style={{ color: agentState === 'error' || agentState === 'auth_failed' ? 'var(--status-error)' : 'var(--text-muted)' }} aria-hidden="true" />
          )}
          <Badge tone={stateMeta.tone}>{stateMeta.label}</Badge>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Version: <strong className="mono">{agentMeta.agent_version || '-'}</strong>
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Last heartbeat: <strong className="mono">{formatShortTime(agentMeta.last_heartbeat_at)}</strong>
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Discovered: <strong className="mono">{agentMeta.discovered_count}</strong>
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => scanAgentDevices({ refresh: true })}>
            {busy ? <Loader2 size={13} aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
            <span>Refresh Discovery</span>
          </Button>
          {!isAgentOnline && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => scanAgentDevices({ refresh: false })}>
              <span>Retry Connection</span>
            </Button>
          )}
        </div>
      </div>

      {/* Add Camera Mode Selector */}
      <div className="cc-card-heading" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2>Add Camera</h2>
          <p>Register Integrated, USB, or PoE IP (ONVIF/RTSP) cameras. New cameras stay hidden from normal users until verified and are never auto-selected for FEDS.</p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button variant={tab === 'agent' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('agent')}>
            <Usb size={13} aria-hidden="true" />
            <span>Integrated / USB</span>
          </Button>
          <Button variant={tab === 'onvif' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('onvif')}>
            <Radar size={13} aria-hidden="true" />
            <span>ONVIF Discovery</span>
          </Button>
          <Button variant={tab === 'rtsp' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('rtsp')}>
            <Globe size={13} aria-hidden="true" />
            <span>Manual IP / RTSP</span>
          </Button>
        </div>
      </div>

      {notice.text && (
        <div className={notice.type === 'error' ? 'ui-error-item' : 'cc-banner success'} role={notice.type === 'error' ? 'alert' : 'status'} style={{ marginBottom: 12 }}>
          <span>{notice.text}</span>
        </div>
      )}

      {tab === 'agent' && (
        <AgentUsbDiscoveryTab
          agentDevices={agentDevices}
          registeredCameras={registeredCameras}
          agentNames={agentNames}
          setAgentNames={setAgentNames}
          registeringIds={registeringIds}
          busy={busy}
          isAgentOnline={isAgentOnline}
          onRegisterDiscovered={handleRegisterDiscovered}
        />
      )}

      {tab === 'onvif' && (
        <OnvifDiscoveryTab
          jetsons={jetsons}
          buses={buses}
          registeredCameras={registeredCameras}
          selectedJetsonId={selectedJetsonId}
          setSelectedJetsonId={setSelectedJetsonId}
          selectedJetson={selectedJetson}
          onvifTimeout={onvifTimeout}
          setOnvifTimeout={setOnvifTimeout}
          isAgentOnline={isAgentOnline}
          onvifMeta={onvifMeta}
          onvifBusy={onvifBusy}
          onScanOnvif={scanOnvif}
          onvifDevices={onvifDevices}
          onvifProfileSelection={onvifProfileSelection}
          setOnvifProfileSelection={setOnvifProfileSelection}
          onvifAuthInputs={onvifAuthInputs}
          setOnvifAuthInputs={setOnvifAuthInputs}
          onvifNames={onvifNames}
          setOnvifNames={setOnvifNames}
          onvifBusSelection={onvifBusSelection}
          setOnvifBusSelection={setOnvifBusSelection}
          inspectBusyKey={inspectBusyKey}
          onInspectDiscovered={handleInspectDiscoveredOnvif}
          onRegisterOnvifDevice={handleRegisterOnvifDevice}
          onApplyOnvifDevice={applyOnvifDevice}
          manualOnvif={manualOnvif}
          setManualOnvif={setManualOnvif}
          onManualInspect={handleManualInspect}
          manualInspection={manualInspection}
          manualRegName={manualRegName}
          setManualRegName={setManualRegName}
          manualSelectedProfile={manualSelectedProfile}
          setManualSelectedProfile={setManualSelectedProfile}
          manualBusPk={manualBusPk}
          setManualBusPk={setManualBusPk}
          manualRegPassword={manualRegPassword}
          setManualRegPassword={setManualRegPassword}
          onRegisterManualOnvif={handleRegisterManualOnvif}
        />
      )}

      {tab === 'rtsp' && (
        <ManualIpRtspTab
          rtspForm={rtspForm}
          setRtspForm={setRtspForm}
          buses={buses}
          jetsons={jetsons}
          busy={busy}
          rtspTestResult={rtspTestResult}
          rtspReviewOpen={rtspReviewOpen}
          setRtspReviewOpen={setRtspReviewOpen}
          onPrepareReview={handlePrepareRtspReview}
          onTestRtsp={handleTestRtsp}
          onRegisterIpCamera={handleRegisterIpCamera}
        />
      )}
    </div>
  )
}
