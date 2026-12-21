import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

const THEME_STORAGE_KEY = 'cc_theme'
const VALID_THEMES = new Set(['light', 'dark', 'system'])

const ThemeContext = createContext({
  theme: 'light',
  resolvedTheme: 'light',
  setTheme: () => {},
})

function readStoredTheme() {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY)
    if (raw && VALID_THEMES.has(raw)) return raw
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return 'system'
}

function getSystemPreference() {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(readStoredTheme)
  const [systemPref, setSystemPref] = useState(getSystemPreference)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const mql = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (event) => setSystemPref(event.matches ? 'dark' : 'light')
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    mql.addListener(onChange)
    return () => mql.removeListener(onChange)
  }, [])

  const resolvedTheme = theme === 'system' ? systemPref : theme

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme)
    document.documentElement.style.colorScheme = resolvedTheme
  }, [resolvedTheme])

  const setTheme = useCallback((nextTheme) => {
    const normalized = VALID_THEMES.has(nextTheme) ? nextTheme : 'system'
    setThemeState(normalized)
    try {
      localStorage.setItem(THEME_STORAGE_KEY, normalized)
    } catch {
      // Ignore storage errors
    }
  }, [])

  const value = useMemo(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme]
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  return useContext(ThemeContext)
}
