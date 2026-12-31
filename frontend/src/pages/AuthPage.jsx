import { useState } from 'react'
import FormInput from '../components/FormInput'
import AuthMessage from '../components/AuthMessage'
import { BrandLogo, ThemeSwitcher } from '../components/ui'
import { loginUser } from '../services/authService'

function AuthPage({
  onLogin,
  onOpenInvitation,
  initialNotice = '',
  initialNoticeType = 'error',
  prefilledUsername = '',
}) {
  const [formData, setFormData] = useState({
    username: prefilledUsername || '',
    password: '',
  })
  const [prevPrefill, setPrevPrefill] = useState(prefilledUsername)
  const [message, setMessage] = useState(initialNotice)
  const [messageType, setMessageType] = useState(initialNotice ? initialNoticeType : 'success')
  const [prevNotice, setPrevNotice] = useState(initialNotice)
  const [loading, setLoading] = useState(false)

  // Synchronize external session-expiry or first-login notices without an effect
  if (initialNotice !== prevNotice) {
    setPrevNotice(initialNotice)
    if (initialNotice) {
      setMessage(initialNotice)
      setMessageType(initialNoticeType)
    }
  }
  if (prefilledUsername !== prevPrefill) {
    setPrevPrefill(prefilledUsername)
    if (prefilledUsername) {
      setFormData((previous) => ({ ...previous, username: prefilledUsername, password: '' }))
    }
  }

  function handleChange(event) {
    const { name, value } = event.target
    setFormData((previous) => ({ ...previous, [name]: value }))
    setMessage('')
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setMessage('')
    setLoading(true)

    try {
      const result = await loginUser({
        username: formData.username.trim(),
        password: formData.password,
      })

      if (!result.access_token || !result.role) {
        throw new Error('Invalid login response from server')
      }

      onLogin(result)
    } catch (error) {
      setMessage(error.message || 'Unable to sign in. Please try again.')
      setMessageType('error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-bg-layer" aria-hidden="true">
        <div className="auth-bg-glow" />
        <div className="auth-bg-grid" />
        <div className="auth-bg-network" />
        <div className="auth-bg-ring auth-bg-ring--inner" />
        <div className="auth-bg-ring auth-bg-ring--outer" />
        <div className="auth-bg-vignette" />
      </div>

      <div className="auth-topbar-controls">
        <ThemeSwitcher />
      </div>

      <section className="auth-card" aria-labelledby="auth-heading">
        <div className="auth-brand">
          <BrandLogo
            variant="lockup"
            size="lg"
            title="FEDS Console"
            subtitle="Fare Evasion Detection System"
          />
        </div>

        <div className="auth-header">
          <h1 id="auth-heading">Welcome Back</h1>
          <p>
            Sign in to the Bus Camera Management &amp; Processing Console.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate={false}>
          <FormInput
            label="Username"
            name="username"
            value={formData.username}
            onChange={handleChange}
            placeholder="Enter your username"
            autoComplete="username"
          />

          <FormInput
            label="Password"
            name="password"
            type="password"
            allowPasswordToggle
            value={formData.password}
            onChange={handleChange}
            placeholder="Enter your password"
            autoComplete="current-password"
          />

          <AuthMessage message={message} type={messageType} />

          <button type="submit" className="submit-button" disabled={loading}>
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <p className="auth-footer">
          Have an invitation?
          <button
            type="button"
            onClick={() => {
              if (onOpenInvitation) {
                onOpenInvitation()
              } else {
                window.history.pushState({}, '', '/accept-invitation')
                window.dispatchEvent(new PopStateEvent('popstate'))
              }
            }}
          >
            Set up password
          </button>
        </p>
      </section>
    </main>
  )
}

export default AuthPage
