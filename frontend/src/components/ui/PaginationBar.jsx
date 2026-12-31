import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from './Button'

/**
 * Accessible pagination bar for both server-paged and client-paged tables.
 */
export function PaginationBar({
  page = 1,
  pageSize = 25,
  total = 0,
  onPageChange,
  onPageSizeChange = null,
  pageSizeOptions = [10, 25, 50, 100],
  className = '',
}) {
  const safeTotal = Math.max(0, Number(total) || 0)
  const safeSize = Math.max(1, Number(pageSize) || 25)
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize))
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages)
  const start = safeTotal === 0 ? 0 : (safePage - 1) * safeSize + 1
  const end = Math.min(safeTotal, safePage * safeSize)

  return (
    <nav className={`ui-pagination ${className}`.trim()} aria-label="Table pagination">
      <div className="ui-pagination-summary">
        {safeTotal === 0 ? 'No records' : `Showing ${start}–${end} of ${safeTotal}`}
      </div>
      <div className="ui-pagination-controls">
        {onPageSizeChange && (
          <label className="ui-pagination-size">
            <span>Rows</span>
            <select
              className="ui-select ui-pagination-select"
              aria-label="Rows per page"
              value={safeSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </label>
        )}
        <Button
          variant="secondary"
          size="sm"
          type="button"
          disabled={safePage <= 1}
          onClick={() => onPageChange?.(safePage - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft size={14} aria-hidden="true" />
          <span>Prev</span>
        </Button>
        <span className="ui-pagination-indicator">
          Page <strong>{safePage}</strong> of {totalPages}
        </span>
        <Button
          variant="secondary"
          size="sm"
          type="button"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange?.(safePage + 1)}
          aria-label="Next page"
        >
          <span>Next</span>
          <ChevronRight size={14} aria-hidden="true" />
        </Button>
      </div>
    </nav>
  )
}
