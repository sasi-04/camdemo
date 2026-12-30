import { Building2, Bus, Cpu, Route } from 'lucide-react'
import { ModulePlaceholder } from '../../components/ui'

export function AgencyRouteMasterPlaceholder() {
  return (
    <ModulePlaceholder
      title="Agency & Route Master"
      subtitle="Master directory for transit agencies, route identifiers, and operational route metadata."
      phaseLabel="Scheduled for Phase 2"
      icon={Building2}
      plannedCapabilities={[
        'Register and maintain transit agencies and agency identifiers.',
        'Create and manage predefined routes assigned across buses.',
        'Track active/inactive route lifecycle without modifying historical validation records.',
        'Link routes to fleet assignments and Inspector scope rules.',
      ]}
      dependencyNote="Phase 1B establishes the Super Admin shell only. No agency or route records have been created or migrated."
    />
  )
}

export function BusManagementPlaceholder() {
  return (
    <ModulePlaceholder
      title="Bus Management"
      subtitle="Fleet registry mapping constant Bus IDs, validator MAC addresses, Jetson devices, and active routes."
      phaseLabel="Scheduled for Phase 2"
      icon={Bus}
      plannedCapabilities={[
        'Register buses using permanent unique Bus IDs.',
        'Associate validator devices and unique MAC addresses per bus.',
        'Link each bus to its FEDS Jetson device and current Bus Route ID.',
        'Support multiple cameras per bus with a single selected FEDS processing camera.',
      ]}
      dependencyNote="Phase 1B preserves existing camera-level operations. Bus master schema and APIs await Phase 2 approval."
    />
  )
}

export function DeviceManagementPlaceholder() {
  return (
    <ModulePlaceholder
      title="Device Management"
      subtitle="Centralized registry for FEDS Jetson edge devices, validator hardware, and 4G/tunnel connectivity."
      phaseLabel="Scheduled for Phase 2"
      icon={Cpu}
      plannedCapabilities={[
        'Register unique Jetson Device IDs and validator MAC addresses.',
        'Monitor device-to-bus pairing and hardware health.',
        'Prepare secure Cloudflare Tunnel references for edge camera connectivity.',
        'Track connectivity status without interrupting existing MQTT or Redis Streams ingestion.',
      ]}
      dependencyNote="No Jetson or validator device records are simulated. Backend integration is scheduled for Phase 2."
    />
  )
}

export function AdminBusRoutePlaceholder() {
  return (
    <ModulePlaceholder
      title="Bus & Route Management"
      subtitle="Operational bus-to-route reassignment and per-bus FEDS camera selection for Admins."
      phaseLabel="Scheduled for Phase 2"
      icon={Route}
      plannedCapabilities={[
        'View all fleet buses registered by Super Admin.',
        'Reassign a bus to another approved route when operations change.',
        'Select one active FEDS processing camera per bus without losing prior task data.',
        'Coordinate Inspector bus and route access assignments.',
      ]}
      dependencyNote="Awaiting Phase 2 backend fleet tables. Existing camera management and monitoring remain active."
    />
  )
}
