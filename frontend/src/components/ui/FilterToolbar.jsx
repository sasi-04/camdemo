import { Search, X } from 'lucide-react'
import { Button } from './Button'

/**
 * Standardized enterprise table toolbar: search input, filter slot,
 * active filter reset action, and right-aligned result summary.
 */
export function FilterToolbar({
  searchValue = '',
  onSearchChange = null,
  searchPlaceholder = 'Search...',
  searchLabel = 'Search',
  filters = null,
  activeFilterCount = 0,
  onResetFilters = null,
  summaryText = '',
  actions = null,
  className = '',
}) {
  const showReset = Boolean(onResetFilters) && (activeFilterCount > 0 || Boolean(String(searchValue || '').trim()))

  return (
    <div className={`ui-filter-toolbar ${className}`.trim()} role="search">
      <div className="ui-filter-toolbar-controls">
        {onSearchChange && (
          <label className="ui-filter-search">
            <span className="sr-only">{searchLabel}</span>
            <Search size={14} className="ui-filter-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="ui-input ui-filter-search-input"
              aria-label={searchLabel}
              placeholder={searchPlaceholder}
              value={searchValue}
              onChange={(e) => onSearchChange(e.target.value)}
            />
          </label>
        )}
        {filters}
        {showReset && (
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={onResetFilters}
            className="ui-filter-reset"
          >
            <X size={13} aria-hidden="true" />
            <span>Clear{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
          </Button>
        )}
      </div>
      <div className="ui-filter-toolbar-meta">
        {summaryText && <span className="ui-filter-summary">{summaryText}</span>}
        {actions}
      </div>
    </div>
  )
}
