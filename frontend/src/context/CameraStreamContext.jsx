import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { cameraStreamManager } from '../services/cameraStreamManager'
import { wsService } from '../services/wsService'

const CameraStreamContext = createContext(cameraStreamManager)

export function CameraStreamProvider({ session, children }) {
  const userId = session?.user_id || ''
  const role = session?.role || ''

  useEffect(() => {
    if (!session) {
      cameraStreamManager.setSessionIdentity('')
      cameraStreamManager.destroyAll()
      return
    }
    cameraStreamManager.setSessionIdentity(`${userId}:${role}`)
  }, [session, userId, role])

  // Subscribe globally to backend WS camera lifecycle events so streams stay in sync
  // across ALL pages (even when Camera Management / Live Camera Status are unmounted).
  useEffect(() => {
    if (!session) return undefined
    const unsub = wsService.subscribe((envelope) => {
      cameraStreamManager.handleWsEvent(envelope, role)
    })
    return unsub
  }, [session, role])

  const value = useMemo(() => cameraStreamManager, [])
  return (
    <CameraStreamContext.Provider value={value}>
      {children}
    </CameraStreamContext.Provider>
  )
}

export function useCameraStreamManager() {
  return useContext(CameraStreamContext)
}

export function useCameraStream(cameraId) {
  const manager = useContext(CameraStreamContext)
  const snapshot = useSyncExternalStore(
    (cb) => manager.subscribe(cb),
    () => manager.getSnapshot(),
    () => manager.getSnapshot(),
  )
  return cameraId ? snapshot[Number(cameraId)] || null : null
}

export function useAllCameraStreams() {
  const manager = useContext(CameraStreamContext)
  return useSyncExternalStore(
    (cb) => manager.subscribe(cb),
    () => manager.getSnapshot(),
    () => manager.getSnapshot(),
  )
}
