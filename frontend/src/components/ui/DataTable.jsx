import { usePreferences } from '../../context/PreferencesContext'

export function DataTable({
  columns,
  rows,
  keyField = 'id',
  emptyTitle = 'No records',
  emptyDescription = 'No matching entries are available.',
  loading = false,
}) {
  const { tableDensity } = usePreferences()
  if (loading) {
    return (
      <div className="ui-state-box" role="status" aria-live="polite">
        <h4>Loading records...</h4>
      </div>
    )
  }

  if (!rows || rows.length === 0) {
    return (
      <div className="ui-state-box">
        <h4>{emptyTitle}</h4>
        <p>{emptyDescription}</p>
      </div>
    )
  }

  return (
    <div className="ui-table-wrap">
      <table className={`ui-table ${tableDensity === 'compact' ? 'ui-table-compact' : ''}`.trim()}>
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.key} style={col.align ? { textAlign: col.align } : undefined}>
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr key={row[keyField] ?? idx}>
              {columns.map((col) => (
                <td
                  key={col.key}
                  className={col.numeric ? 'tabular-nums' : col.mono ? 'mono' : undefined}
                  style={col.align ? { textAlign: col.align } : undefined}
                >
                  {col.render ? col.render(row) : row[col.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
