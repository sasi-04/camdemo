
function AuthMessage({ message, type = 'success' }) {
  if (!message) {
    return null
  }

  return (
    <div
      className={`auth-message ${type}`}
      role={type === 'error' ? 'alert' : 'status'}
      aria-live="polite"
    >
      {message}
    </div>
  )
}

export default AuthMessage

