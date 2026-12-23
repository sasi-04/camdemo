import { Select } from './Select'

export const TIME_RANGE_OPTIONS = [
  { value: '1h', label: 'Last 1 Hour' },
  { value: '24h', label: 'Last 24 Hours' },
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' },
  { value: '90d', label: 'Last 90 Days' },
  { value: 'all', label: 'Everything' },
]

export const DEFAULT_TIME_RANGE = '24h'

export function getTimeRangeCutoff(range, now = new Date()) {
  if (!range || range === 'all') return null
  const msMap = {
    '1h': 60 * 60 * 1000,
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000,
    '90d': 90 * 24 * 60 * 60 * 1000,
  }
  const delta = msMap[range]
  if (!delta) return null
  return new Date(now.getTime() - delta)
}

export function TimeRangeFilter({
  value = DEFAULT_TIME_RANGE,
  onChange,
  label = 'Time period',
}) {
  return (
    <Select
      label={label}
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
      aria-label={label}
    >
      {TIME_RANGE_OPTIONS.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </Select>
  )
}
