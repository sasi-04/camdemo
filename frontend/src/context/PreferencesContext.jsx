import { createContext, useCallback, useContext, useMemo, useState } from 'react'

const PREF_KEY = 'cc_ui_preferences'

const DEFAULT_PREFS = {
  tableDensity: 'standard', // 'standard' | 'compact'
  dateFormat: 'local', // 'local' | 'utc' | 'iso'
}

const PreferencesContext = createContext({
  ...DEFAULT_PREFS,
  setTableDensity: () => {},
  setDateFormat: () => {},
  formatTimestamp: (v) => (v ? String(v) : '-'),
})

function loadPreferences() {
  try {
    const raw = localStorage.getItem(PREF_KEY)
    if (!raw) return DEFAULT_PREFS
    const parsed = JSON.parse(raw)
    return {
      tableDensity: parsed?.tableDensity === 'compact' ? 'compact' : 'standard',
      dateFormat: ['local', 'utc', 'iso'].includes(parsed?.dateFormat) ? parsed.dateFormat : 'local',
    }
  } catch {
    return DEFAULT_PREFS
  }
}

export function PreferencesProvider({ children }) {
  const [prefs, setPrefs] = useState(loadPreferences)

  const updatePref = useCallback((key, value) => {
    setPrefs((prev) => {
      const next = { ...prev, [key]: value }
      try {
        localStorage.setItem(PREF_KEY, JSON.stringify(next))
      } catch {
        // Ignore storage restrictions
      }
      return next
    })
  }, [])

  const setTableDensity = useCallback(
    (density) => updatePref('tableDensity', density === 'compact' ? 'compact' : 'standard'),
    [updatePref]
  )

  const setDateFormat = useCallback(
    (fmt) => updatePref('dateFormat', ['local', 'utc', 'iso'].includes(fmt) ? fmt : 'local'),
    [updatePref]
  )

  const formatTimestamp = useCallback(
    (value) => {
      if (!value) return '-'
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      if (prefs.dateFormat === 'iso') return date.toISOString()
      if (prefs.dateFormat === 'utc') {
        return `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC`
      }
      return date.toLocaleString()
    },
    [prefs.dateFormat]
  )

  const value = useMemo(
    () => ({
      tableDensity: prefs.tableDensity,
      dateFormat: prefs.dateFormat,
      setTableDensity,
      setDateFormat,
      formatTimestamp,
    }),
    [prefs.tableDensity, prefs.dateFormat, setTableDensity, setDateFormat, formatTimestamp]
  )

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
}

export function usePreferences() {
  return useContext(PreferencesContext)
}
