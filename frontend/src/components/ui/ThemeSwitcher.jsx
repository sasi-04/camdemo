import { Monitor, Moon, Sun } from 'lucide-react'
import { useTheme } from '../../context/ThemeContext'

const OPTIONS = [
  { id: 'light', label: 'Light', Icon: Sun },
  { id: 'dark', label: 'Dark', Icon: Moon },
  { id: 'system', label: 'System', Icon: Monitor },
]

export function ThemeSwitcher({ compact = false }) {
  const { theme, setTheme } = useTheme()

  return (
    <div className="ui-theme-switcher" role="group" aria-label="Theme preference">
      {OPTIONS.map(({ id, label, Icon }) => {
        const active = theme === id
        return (
          <button
            key={id}
            type="button"
            className={`ui-theme-btn ${active ? 'active' : ''}`}
            aria-pressed={active}
            title={`${label} theme`}
            aria-label={`${label} theme`}
            onClick={() => setTheme(id)}
          >
            <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
            {!compact && <span>{label}</span>}
          </button>
        )
      })}
    </div>
  )
}
