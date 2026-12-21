import { useState } from 'react'

export function Tooltip({ text, children }) {
  const [visible, setVisible] = useState(false)

  if (!text) return children

  return (
    <span
      className="ui-tooltip-wrap"
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
    >
      {children}
      {visible && (
        <span className="ui-tooltip-bubble" role="tooltip">
          {text}
        </span>
      )}
    </span>
  )
}
