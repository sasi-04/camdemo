import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2,
  Globe,
  KeyRound,
  Loader2,
  Radar,
  RefreshCw,
  ShieldCheck,
  Usb,
  Wifi,
  WifiOff,
} from 'lucide-react'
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

function validateCameraHost(raw) {
  const v = String(raw || '').trim()
  if (!v) return 'Enter a camera IPv4 address or hostname.'
  if (/[\\/@\s?:]/.test(v)) return 'Enter only the IPv4 address or hostname (no rtsp://, credentials, port, or spaces).'
  if (/^\d+(\.\d+)+$/.test(v)) {
    const parts = v.split('.')
    if (parts.length !== 4 || parts.some((p) => Number(p) < 0 || Number(p) > 255)) {
      return 'Invalid IPv4 address (each octet must be 0–255).'
    }
    return ''
  }
  if (!/^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/.test(v)) {
    return 'Invalid hostname format.'
  }
  return ''
}

const AGENT_STATE_META = {
  connected: { label: 'Agent Connected', tone: 'success' },
  discovery_completed: { label: 'Discovery Completed', tone: 'success' },
  no_devices_found: { label: 'No Physical Devices Found', tone: 'warning' },
  discovery_running: { label: 'Device Discovery Running', tone: 'warning' },
  connecting: { label: 'Connecting', tone: 'warning' },
  disconnected: { label: 'Agent Disconnected', tone: 'neutral' },
  auth_failed: { label: 'Authentication Failed', tone: 'error' },
  error: { label: 'Camera Connection Error', tone: 'error' },
}

const AUTH_STATUS_META = {
  authenticated: { label: 'Authenticated', tone: 'success' },
  unauthenticated: { label: 'No Auth Required', tone: 'neutral' },
  auth_required: { label: 'Credentials Required', tone: 'warning' },
  auth_failed: { label: 'Auth Failed', tone: 'error' },
  unknown: { label: 'Unverified', tone: 'neutral' },
}

function formatShortTime(ts) {
  if (!ts) return 'Never'
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleTimeString()
}

function formatProfileLabel(prof) {
  const parts = [prof.name || prof.token]
  if (prof.encoding) parts.push(prof.encoding)
  if (prof.resolution) parts.push(prof.resolution)
  if (prof.fps != null) parts.push(`${prof.fps} fps`)
  return parts.join(' · ')
}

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

  // Check agent status once silently on mount so accurate state shows immediately
  useEffect(() => {
    void scanAgentDevices({ refresh: false, silent: true })
  }, [scanAgentDevices])

  // Lazy-load fleet/ONVIF context when switching to ONVIF Discovery or Manual IP / RTSP tab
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
      // Keep password strictly transient; clear from UI state right after submission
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
      // Immediately clear password from React state (never stored in browser storage)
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
      if (chosenBusPk && res.camera?.id) {
        try {
          await assignAdminCameraToBus(res.camera.id, chosenBusPk, 'Initial bus assignment during camera onboarding')
          const b = buses.find((item) => item.id === chosenBusPk)
          busNote = b ? ` and assigned to Bus ${b.bus_id}` : ' and assigned to the selected bus'
        } catch (assignErr) {
          busNote = ` (bus assignment failed: ${assignErr?.message || 'assign manually in Bus & Compatibility'})`
        }
      }
      setOk(`Registered IP camera "${rtspForm.camera_name.trim()}" in DRAFT${busNote} (credentials encrypted at rest; not auto-selected for FEDS).`)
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
        <div>
          {agentDevices.length > 0 ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12 }}>
              {agentDevices.map((dev) => {
                const normDevId = String(dev.device_identifier || '').trim().toLowerCase()
                const matchedCam = registeredCameras.find(
                  (c) => String(c.device_identifier || '').trim().toLowerCase() === normDevId,
                )
                const registeredId = matchedCam ? matchedCam.id : null
                const already = Boolean(registeredId)
                const isIntegrated = dev.source_type === 'integrated'
                return (
                  <div
                    key={dev.device_identifier}
                    style={{
                      padding: 14,
                      borderRadius: 8,
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 14 }}>{dev.friendly_name}</strong>
                      <Badge tone={isIntegrated ? 'neutral' : 'success'}>
                        {isIntegrated ? 'Integrated' : 'USB'}
                      </Badge>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {dev.vid && dev.pid ? <span className="mono">USB {dev.vid}:{dev.pid} · </span> : null}
                      <span>{dev.capabilities?.discrete_modes?.length ? `${dev.capabilities.discrete_modes.length} modes` : 'Ready'}</span>
                    </div>
                    <small className="mono" style={{ color: 'var(--text-muted)', wordBreak: 'break-all', fontSize: 11 }}>
                      {dev.device_identifier}
                    </small>
                    {already ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--status-success)', fontSize: 12, marginTop: 4 }}>
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>Registered (Camera ID {registeredId})</span>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                        <input
                          className="cc-input"
                          style={{ flex: 1, minWidth: 0 }}
                          value={agentNames[dev.device_identifier] || ''}
                          onChange={(e) => setAgentNames((p) => ({ ...p, [dev.device_identifier]: e.target.value }))}
                          placeholder="Display camera name"
                        />
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy || Boolean(registeringIds[dev.device_identifier])}
                          onClick={() => handleRegisterDiscovered(dev)}
                        >
                          {registeringIds[dev.device_identifier] ? 'Registering...' : 'Register'}
                        </Button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', padding: '12px 0' }}>
              {isAgentOnline
                ? 'No physical integrated or USB cameras detected right now. Plug in a USB webcam and click Refresh Discovery.'
                : 'No live device list available while the camera agent is disconnected. Click Refresh Discovery after starting the agent.'}
            </div>
          )}
        </div>
      )}

      {tab === 'onvif' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Controls bar: Jetson selector + Timeout + Scan */}
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              padding: 12,
              borderRadius: 8,
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <label className="cc-label" style={{ minWidth: 220, margin: 0 }}>
                Target Jetson Device (optional)
                <select
                  className="cc-input cc-select"
                  value={selectedJetsonId}
                  onChange={(e) => setSelectedJetsonId(e.target.value)}
                  aria-label="Target Jetson Device"
                >
                  <option value="">Connected onsite agent (default)</option>
                  {jetsons.map((j) => (
                    <option key={j.id} value={String(j.id)}>
                      {j.jetson_device_id}{j.bus_id ? ` · Bus ${j.bus_id}` : ''} ({j.connectivity_status || 'unknown'})
                    </option>
                  ))}
                </select>
              </label>
              <label className="cc-label" style={{ width: 120, margin: 0 }}>
                Scan Timeout
                <select
                  className="cc-input cc-select"
                  value={onvifTimeout}
                  onChange={(e) => setOnvifTimeout(e.target.value)}
                  aria-label="ONVIF Scan Timeout"
                >
                  <option value="2">2 seconds</option>
                  <option value="3">3 seconds</option>
                  <option value="5">5 seconds</option>
                </select>
              </label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingBottom: 4 }}>
                <Badge tone={isAgentOnline ? 'success' : 'neutral'}>
                  {isAgentOnline ? 'Agent Online' : 'Agent Offline'}
                </Badge>
                {selectedJetson && (
                  <Badge tone={selectedJetson.connectivity_status === 'online' ? 'success' : 'warning'}>
                    Jetson: {selectedJetson.connectivity_status || 'unknown'}
                  </Badge>
                )}
                <Badge tone="neutral">Last scan: {formatShortTime(onvifMeta.last_discovery_at)}</Badge>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="primary" size="sm" disabled={onvifBusy} onClick={scanOnvif}>
                {onvifBusy ? <Loader2 size={13} aria-hidden="true" /> : <Radar size={13} aria-hidden="true" />}
                <span>{onvifMeta.last_discovery_at ? 'Retry ONVIF Scan' : 'Scan ONVIF Network'}</span>
              </Button>
            </div>
          </div>

          <div style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={14} style={{ color: 'var(--status-success)', flexShrink: 0 }} aria-hidden="true" />
            <span>
              ONVIF discovery runs strictly on the onsite Jetson / camera agent over the local PoE LAN (private RFC1918 IPs only).
              {onvifMeta.backend_disabled ? ' EC2 direct LAN scanning is disabled.' : ''}
              {' '}Passwords are encrypted at rest and never saved in browser storage.
            </span>
          </div>

          {/* Discovered ONVIF cameras */}
          {onvifDevices.length > 0 ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12 }}>
              {onvifDevices.map((dev) => {
                const devId = dev.device_identifier
                const normDevId = String(devId || '').trim().toLowerCase()
                const liveCam = registeredCameras.find(
                  (c) => String(c.device_identifier || '').trim().toLowerCase() === normDevId,
                )
                const registeredId = liveCam?.id || dev.registered_camera_id || null
                const authMeta = AUTH_STATUS_META[dev.auth_status || 'unknown'] || AUTH_STATUS_META.unknown
                const profiles = Array.isArray(dev.media_profiles) ? dev.media_profiles : []
                const chosenProf = onvifProfileSelection[devId] || dev.selected_profile_token || ''
                const authCreds = onvifAuthInputs[devId] || { username: '', password: '' }
                const isCardBusy = inspectBusyKey === devId

                return (
                  <div
                    key={devId}
                    data-testid={`onvif-device-card-${devId}`}
                    style={{
                      padding: 14,
                      borderRadius: 8,
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ fontSize: 14 }}>{dev.friendly_name}</strong>
                        <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {dev.ip_address}:{dev.onvif_port}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <Badge tone={dev.onvif_compatible === false ? 'error' : 'success'}>
                          {dev.onvif_compatible === false ? 'Incompatible' : 'ONVIF'}
                        </Badge>
                        <Badge tone={authMeta.tone}>{authMeta.label}</Badge>
                      </div>
                    </div>

                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                      <span>Manufacturer: <strong>{dev.manufacturer || dev.device_info?.manufacturer || '-'}</strong></span>
                      <span>Model: <strong>{dev.model || dev.device_info?.model || '-'}</strong></span>
                      <span>Firmware: <strong className="mono">{dev.firmware_version || dev.device_info?.firmware_version || '-'}</strong></span>
                      <span>RTSP: <strong>{dev.rtsp_available ? 'Available' : 'Unchecked'}</strong></span>
                    </div>

                    {dev.redacted_rtsp_url && (
                      <small className="mono" style={{ color: 'var(--text-muted)', wordBreak: 'break-all', fontSize: 11 }}>
                        Stream (redacted): {dev.redacted_rtsp_url}
                      </small>
                    )}

                    {dev.last_error && (
                      <div style={{ fontSize: 12, color: 'var(--status-error)' }}>{dev.last_error}</div>
                    )}

                    {profiles.length > 0 && (
                      <label className="cc-label" style={{ margin: 0 }}>
                        Media Profile
                        <select
                          className="cc-input cc-select"
                          value={chosenProf}
                          onChange={(e) => setOnvifProfileSelection((p) => ({ ...p, [devId]: e.target.value }))}
                        >
                          {profiles.map((prof) => (
                            <option key={prof.token} value={prof.token}>
                              {formatProfileLabel(prof)}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {/* Authenticate & Inspect */}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        className="cc-input"
                        style={{ flex: 1, minWidth: 100 }}
                        autoComplete="off"
                        placeholder="Camera username"
                        aria-label={`Username for ${dev.ip_address}`}
                        value={authCreds.username}
                        onChange={(e) => setOnvifAuthInputs((p) => ({ ...p, [devId]: { ...authCreds, username: e.target.value } }))}
                      />
                      <input
                        className="cc-input"
                        type="password"
                        style={{ flex: 1, minWidth: 100 }}
                        autoComplete="new-password"
                        placeholder="Password"
                        aria-label={`Password for ${dev.ip_address}`}
                        value={authCreds.password}
                        onChange={(e) => setOnvifAuthInputs((p) => ({ ...p, [devId]: { ...authCreds, password: e.target.value } }))}
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={isCardBusy || !isAgentOnline}
                        onClick={() => handleInspectDiscoveredOnvif(dev)}
                      >
                        {isCardBusy ? <Loader2 size={13} aria-hidden="true" /> : <KeyRound size={13} aria-hidden="true" />}
                        <span>Inspect</span>
                      </Button>
                    </div>

                    {registeredId ? (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--status-success)', fontSize: 12 }}>
                          <CheckCircle2 size={14} aria-hidden="true" />
                          <span>Registered (Camera ID {registeredId})</span>
                        </span>
                        <Button variant="secondary" size="sm" onClick={() => applyOnvifDevice(dev)}>
                          Edit in RTSP
                        </Button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <input
                            className="cc-input"
                            style={{ flex: 1, minWidth: 140 }}
                            placeholder="Camera display name"
                            value={onvifNames[devId] || ''}
                            onChange={(e) => setOnvifNames((p) => ({ ...p, [devId]: e.target.value }))}
                          />
                          <select
                            className="cc-input cc-select"
                            style={{ width: 140 }}
                            aria-label={`Bus for ${dev.ip_address}`}
                            value={onvifBusSelection[devId] || ''}
                            onChange={(e) => setOnvifBusSelection((p) => ({ ...p, [devId]: e.target.value }))}
                          >
                            <option value="">Unassigned bus</option>
                            {buses.map((b) => (
                              <option key={b.id} value={String(b.id)}>Bus {b.bus_id}</option>
                            ))}
                          </select>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                          <Button variant="secondary" size="sm" onClick={() => applyOnvifDevice(dev)}>
                            Manual RTSP
                          </Button>
                          <Button variant="primary" size="sm" disabled={isCardBusy} onClick={() => handleRegisterOnvifDevice(dev)}>
                            {isCardBusy ? 'Registering...' : 'Register ONVIF Camera'}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
              {onvifMeta.last_error && !isAgentOnline
                ? onvifMeta.last_error
                : 'No ONVIF PoE cameras discovered yet. Connect the onsite camera/Jetson agent and click Scan ONVIF Network, or validate a specific LAN camera IP below.'}
            </p>
          )}

          {/* Manual PoE / ONVIF IP Camera Validation */}
          <form
            onSubmit={handleManualInspect}
            style={{
              padding: 14,
              borderRadius: 8,
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <strong style={{ fontSize: 13 }}>Manual PoE / ONVIF IP Validation</strong>
            <div className="cc-inline-fields">
              <label className="cc-label">
                Private LAN IP
                <input
                  className="cc-input"
                  required
                  value={manualOnvif.ip_address}
                  onChange={(e) => setManualOnvif((p) => ({ ...p, ip_address: e.target.value }))}
                  placeholder="192.168.1.100"
                />
              </label>
              <label className="cc-label">
                ONVIF Port
                <input
                  className="cc-input"
                  type="number"
                  min={1}
                  max={65535}
                  value={manualOnvif.onvif_port}
                  onChange={(e) => setManualOnvif((p) => ({ ...p, onvif_port: e.target.value }))}
                />
              </label>
              <label className="cc-label">
                Username (optional)
                <input
                  className="cc-input"
                  autoComplete="off"
                  value={manualOnvif.username}
                  onChange={(e) => setManualOnvif((p) => ({ ...p, username: e.target.value }))}
                  placeholder="admin"
                />
              </label>
              <label className="cc-label">
                Password (transient)
                <input
                  className="cc-input"
                  type="password"
                  autoComplete="new-password"
                  value={manualOnvif.password}
                  onChange={(e) => setManualOnvif((p) => ({ ...p, password: e.target.value }))}
                  placeholder="Cleared after submit"
                />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button variant="secondary" size="sm" type="submit" disabled={inspectBusyKey === 'manual' || !manualOnvif.ip_address.trim()}>
                {inspectBusyKey === 'manual' ? <Loader2 size={13} aria-hidden="true" /> : <KeyRound size={13} aria-hidden="true" />}
                <span>Inspect ONVIF Camera</span>
              </Button>
              {!isAgentOnline && (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Requires an active onsite camera/Jetson agent WebSocket connection.
                </span>
              )}
            </div>

            {manualInspection && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 8,
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <Badge tone={manualInspection.ok ? 'success' : 'error'}>
                    {manualInspection.ok ? 'ONVIF Verified' : 'Inspection Failed'}
                  </Badge>
                  <Badge tone={(AUTH_STATUS_META[manualInspection.auth_status] || AUTH_STATUS_META.unknown).tone}>
                    {(AUTH_STATUS_META[manualInspection.auth_status] || AUTH_STATUS_META.unknown).label}
                  </Badge>
                  <span style={{ fontSize: 12 }}>
                    {manualInspection.device_info?.manufacturer || '-'} {manualInspection.device_info?.model || ''}
                  </span>
                  {manualInspection.redacted_rtsp_url && (
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                      {manualInspection.redacted_rtsp_url}
                    </span>
                  )}
                </div>
                {manualInspection.error && (
                  <div style={{ fontSize: 12, color: 'var(--status-error)' }}>{manualInspection.error}</div>
                )}
                {manualInspection.ok && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      className="cc-input"
                      style={{ flex: 1, minWidth: 160 }}
                      placeholder="Camera name"
                      value={manualRegName}
                      onChange={(e) => setManualRegName(e.target.value)}
                    />
                    {Array.isArray(manualInspection.media_profiles) && manualInspection.media_profiles.length > 0 && (
                      <select
                        className="cc-input cc-select"
                        value={manualSelectedProfile}
                        onChange={(e) => setManualSelectedProfile(e.target.value)}
                      >
                        {manualInspection.media_profiles.map((prof) => (
                          <option key={prof.token} value={prof.token}>{formatProfileLabel(prof)}</option>
                        ))}
                      </select>
                    )}
                    <select
                      className="cc-input cc-select"
                      value={manualBusPk}
                      onChange={(e) => setManualBusPk(e.target.value)}
                    >
                      <option value="">Unassigned bus</option>
                      {buses.map((b) => (
                        <option key={b.id} value={String(b.id)}>Bus {b.bus_id}</option>
                      ))}
                    </select>
                    {manualOnvif.username.trim() && (
                      <input
                        className="cc-input"
                        type="password"
                        autoComplete="new-password"
                        style={{ minWidth: 150 }}
                        placeholder="Re-enter password to store"
                        aria-label="Password to encrypt at rest"
                        value={manualRegPassword}
                        onChange={(e) => setManualRegPassword(e.target.value)}
                      />
                    )}
                    <Button
                      variant="primary"
                      size="sm"
                      type="button"
                      disabled={inspectBusyKey === 'manual-reg'}
                      onClick={handleRegisterManualOnvif}
                    >
                      {inspectBusyKey === 'manual-reg' ? 'Registering...' : 'Register Validated Camera'}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      {tab === 'rtsp' && (
        <form className="cc-form" onSubmit={handlePrepareRtspReview}>
          <div className="ui-banner ui-banner-info" role="note" style={{ fontSize: 12 }}>
            <span>
              <strong>Guided Setup:</strong> 1. Bus → 2. Jetson → 3. Method → 4. Camera IP &amp; Details → 5. Test Connection → 6. Review &amp; Register → 7. Verify Bus &amp; Stream. Newly registered cameras start in <strong>DRAFT</strong> and are never auto-selected for FEDS processing.
            </span>
          </div>
          <div className="cc-inline-fields">
            <label className="cc-label">
              1. Bus (optional during lab setup)
              <select
                className="cc-input cc-select"
                value={rtspForm.bus_pk}
                onChange={(e) => {
                  const nextBus = e.target.value
                  const matchedJet = jetsons.find((j) => String(j.bus_pk) === String(nextBus))
                  setRtspForm((p) => ({
                    ...p,
                    bus_pk: nextBus,
                    jetson_id: matchedJet ? String(matchedJet.id) : p.jetson_id,
                  }))
                  setRtspReviewOpen(false)
                }}
              >
                <option value="">Unassigned (Lab / Depot)</option>
                {buses.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    Bus {b.bus_id}{b.current_route_id ? ` — Route ${b.current_route_id}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="cc-label">
              2. Assigned Jetson
              <select
                className="cc-input cc-select"
                value={rtspForm.jetson_id}
                onChange={(e) => setRtspForm((p) => ({ ...p, jetson_id: e.target.value }))}
              >
                <option value="">Any connected onsite agent</option>
                {jetsons.map((j) => (
                  <option key={j.id} value={String(j.id)}>
                    {j.jetson_device_id}{j.bus_id ? ` (Bus ${j.bus_id})` : ' (Unassigned)'}
                  </option>
                ))}
              </select>
            </label>
            <label className="cc-label">
              3. Integration Method
              <select
                className="cc-input cc-select"
                value={rtspForm.source_type}
                onChange={(e) => {
                  setRtspForm((p) => ({ ...p, source_type: e.target.value }))
                  setRtspReviewOpen(false)
                }}
              >
                <option value="ip_rtsp">IP Camera (RTSP)</option>
                <option value="ip_onvif">IP Camera (ONVIF)</option>
              </select>
            </label>
          </div>
          <div className="cc-inline-fields">
            <label className="cc-label">
              Camera Name
              <input
                className="cc-input"
                required
                minLength={2}
                maxLength={80}
                value={rtspForm.camera_name}
                onChange={(e) => {
                  setRtspForm((p) => ({ ...p, camera_name: e.target.value }))
                  setRtspReviewOpen(false)
                }}
                placeholder="e.g. Gate North IP Cam"
              />
            </label>
            <label className="cc-label">
              IP Address / Host
              <input
                className="cc-input"
                required
                value={rtspForm.ip_address}
                onChange={(e) => {
                  setRtspForm((p) => ({ ...p, ip_address: e.target.value }))
                  setRtspReviewOpen(false)
                }}
                placeholder="Private LAN IP (provided by lead)"
              />
            </label>
          </div>
          <div className="cc-inline-fields">
            <label className="cc-label">
              Username (encrypted at rest)
              <input
                className="cc-input"
                autoComplete="off"
                value={rtspForm.username}
                onChange={(e) => setRtspForm((p) => ({ ...p, username: e.target.value }))}
                placeholder="Optional"
              />
            </label>
            <label className="cc-label">
              Password (encrypted at rest)
              <input
                className="cc-input"
                type="password"
                autoComplete="new-password"
                value={rtspForm.password}
                onChange={(e) => setRtspForm((p) => ({ ...p, password: e.target.value }))}
                placeholder="Optional — never shown or logged"
              />
            </label>
          </div>
          <details className="ui-disclosure">
            <summary>
              <span>Advanced Network Settings</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Port {rtspForm.network_port || '554'} · {rtspForm.rtsp_path || '/stream1'}
              </span>
            </summary>
            <div className="ui-disclosure-body cc-inline-fields" style={{ paddingTop: 10 }}>
              <label className="cc-label">
                RTSP Port
                <input
                  className="cc-input"
                  type="number"
                  min={1}
                  max={65535}
                  value={rtspForm.network_port}
                  onChange={(e) => setRtspForm((p) => ({ ...p, network_port: e.target.value }))}
                />
              </label>
              <label className="cc-label">
                Stream Path
                <input
                  className="cc-input"
                  value={rtspForm.rtsp_path}
                  onChange={(e) => setRtspForm((p) => ({ ...p, rtsp_path: e.target.value }))}
                  placeholder="/stream1"
                />
              </label>
              {rtspForm.source_type === 'ip_onvif' && (
                <label className="cc-label">
                  ONVIF Port
                  <input
                    className="cc-input"
                    type="number"
                    min={1}
                    max={65535}
                    value={rtspForm.onvif_port}
                    onChange={(e) => setRtspForm((p) => ({ ...p, onvif_port: e.target.value }))}
                  />
                </label>
              )}
            </div>
          </details>
          {rtspTestResult && (
            <div style={{ fontSize: 12, color: rtspTestResult.ok ? 'var(--status-success)' : 'var(--status-error)' }}>
              {rtspTestResult.ok ? 'Connected' : 'Failed'} ({rtspTestResult.tested_via}): {rtspTestResult.resolution ? `${rtspTestResult.resolution} · ` : ''}{rtspTestResult.message || rtspTestResult.error}
            </div>
          )}
          {rtspReviewOpen && (
            <div
              data-testid="manual-camera-review"
              style={{
                padding: 12,
                borderRadius: 8,
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 12,
              }}
            >
              <strong>Review Camera Registration</strong>
              <div>Camera: <strong>{rtspForm.camera_name.trim()}</strong> · Method: <span className="mono">{rtspForm.source_type}</span></div>
              <div>Endpoint: <span className="mono">{rtspForm.ip_address.trim()}:{rtspForm.network_port || '554'}{rtspForm.rtsp_path || '/stream1'}</span></div>
              <div>Bus: <strong>{buses.find((b) => String(b.id) === String(rtspForm.bus_pk))?.bus_id || 'Unassigned'}</strong> · Jetson: <strong>{jetsons.find((j) => String(j.id) === String(rtspForm.jetson_id))?.jetson_device_id || 'Any connected agent'}</strong></div>
              <div>Credentials: <strong>{rtspForm.username || rtspForm.password ? 'Will be encrypted at rest (hidden)' : 'None supplied'}</strong> · Initial Status: <Badge tone="neutral">DRAFT</Badge></div>
              <div className="cc-row-actions" style={{ marginTop: 4 }}>
                <Button variant="primary" size="sm" type="button" disabled={busy} onClick={() => void handleRegisterIpCamera()}>
                  {busy ? 'Registering...' : 'Confirm & Register Camera'}
                </Button>
                <Button variant="secondary" size="sm" type="button" disabled={busy} onClick={() => setRtspReviewOpen(false)}>
                  Edit Details
                </Button>
              </div>
            </div>
          )}
          <div className="cc-form-actions">
            <Button variant="secondary" type="button" disabled={busy || !rtspForm.ip_address.trim()} onClick={handleTestRtsp}>
              Test Connection
            </Button>
            {!rtspReviewOpen && (
              <Button variant="primary" type="submit" disabled={busy}>
                Review &amp; Register Camera
              </Button>
            )}
          </div>
        </form>
      )}
    </div>
  )
}
