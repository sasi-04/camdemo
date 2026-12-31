import { useRef } from 'react'

/**
 * Accessible horizontal tab bar with keyboard arrow navigation.
 * Items shape: { id, label, icon?: Component, count?: number, disabled?: boolean }
 */
export function TabBar({
  items = [],
  activeId,
  onChange,
  ariaLabel = 'Section tabs',
  variant = 'underline',
  className = '',
  endSlot = null,
}) {
  const listRef = useRef(null)

  function moveFocus(currentIdx, delta) {
    const enabled = items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => !item.disabled)
    if (enabled.length === 0) return
    const pos = enabled.findIndex(({ idx }) => idx === currentIdx)
    const nextPos = (pos + delta + enabled.length) % enabled.length
    const target = enabled[nextPos]
    const btn = listRef.current?.querySelector(`[data-tab-id="${CSS?.escape ? CSS.escape(target.item.id) : target.item.id}"]`)
    if (btn) btn.focus()
    onChange?.(target.item.id)
  }

  function handleKeyDown(event, idx) {
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      moveFocus(idx, 1)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      moveFocus(idx, -1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      const first = items.find((i) => !i.disabled)
      if (first) {
        const btn = listRef.current?.querySelector(`[data-tab-id="${CSS?.escape ? CSS.escape(first.id) : first.id}"]`)
        if (btn) btn.focus()
        onChange?.(first.id)
      }
    } else if (event.key === 'End') {
      event.preventDefault()
      const rev = [...items].reverse().find((i) => !i.disabled)
      if (rev) {
        const btn = listRef.current?.querySelector(`[data-tab-id="${CSS?.escape ? CSS.escape(rev.id) : rev.id}"]`)
        if (btn) btn.focus()
        onChange?.(rev.id)
      }
    }
  }

  return (
    <div className={`ui-tabbar ui-tabbar-${variant} ${className}`.trim()}>
      <div
        ref={listRef}
        className="ui-tabbar-list"
        role="tablist"
        aria-label={ariaLabel}
      >
        {items.map((item, idx) => {
          const selected = activeId === item.id
          const Icon = item.icon
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              data-tab-id={item.id}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              disabled={Boolean(item.disabled)}
              className={`ui-tabbar-tab ${selected ? 'is-active' : ''}`.trim()}
              onClick={() => onChange?.(item.id)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
            >
              {Icon && <Icon size={14} strokeWidth={1.75} aria-hidden="true" />}
              <span>{item.label}</span>
              {typeof item.count === 'number' && (
                <span className="ui-tabbar-count" aria-label={`${item.count} items`}>
                  {item.count}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {endSlot && <div className="ui-tabbar-end">{endSlot}</div>}
    </div>
  )
}
