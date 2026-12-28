import { PageHeader, Select, ThemeSwitcher } from '../../components/ui'
import { usePreferences } from '../../context/PreferencesContext'

export function SettingsSection({ session, roleLabel }) {
  const { tableDensity, setTableDensity, dateFormat, setDateFormat } = usePreferences()

  return (
    <div className="ui-section-stack">
      <PageHeader
        title="Settings"
        subtitle="Manage interface appearance, display density and operator profile preferences."
      />

      <div className="cc-card">
        <h2>Appearance &amp; Theme</h2>
        <p>Select your preferred color scheme. Corporate Dark is recommended for operations consoles and persists across sessions.</p>
        <ThemeSwitcher />
      </div>

      <div className="cc-card">
        <h2>Display Preferences</h2>
        <p>Customize table row density and timestamp presentation across monitoring pages.</p>
        <div className="cc-inline-fields">
          <Select
            label="Table row density"
            value={tableDensity}
            onChange={(e) => setTableDensity(e.target.value)}
          >
            <option value="standard">Standard</option>
            <option value="compact">Compact (High Density)</option>
          </Select>

          <Select
            label="Timestamp presentation"
            value={dateFormat}
            onChange={(e) => setDateFormat(e.target.value)}
          >
            <option value="local">Browser Local Time</option>
            <option value="utc">UTC (YYYY-MM-DD HH:MM:SS UTC)</option>
            <option value="iso">ISO-8601</option>
          </Select>
        </div>
      </div>

      <div className="cc-card">
        <h2>Operator Profile</h2>
        <p>Authenticated account details. Infrastructure configuration and secrets remain protected on the backend.</p>
        <div className="ui-detail-grid">
          <div className="ui-detail-item"><span>Username</span><strong>{session?.username || '-'}</strong></div>
          <div className="ui-detail-item"><span>Role</span><strong>{roleLabel}</strong></div>
          <div className="ui-detail-item"><span>User ID</span><strong className="mono">{session?.user_id || '-'}</strong></div>
        </div>
      </div>
    </div>
  )
}
