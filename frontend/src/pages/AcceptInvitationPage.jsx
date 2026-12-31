import { useEffect, useRef, useState } from 'react'
import FormInput from '../components/FormInput'
import AuthMessage from '../components/AuthMessage'
import { BrandLogo, ThemeSwitcher } from '../components/ui'
import { acceptInvitation, previewInvitation } from '../services/authService'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validatePasswordPolicy } from '../config/passwordPolicy'

function readAndStripUrlToken() {
  try {
    const params = new URLSearchParams(window.location.search)
    const token = (params.get('token') || '').trim()
    if (token) {
      // Remove raw invitation token from address bar/history immediately after reading it.
      window.history.replaceState({}, '', '/accept-invitation')
    }
    return token
  } catch {
    return ''
  }
}

function mapInvitationError(error) {
  const status = error?.status
  const rawMsg = String(error?.message || '').toLowerCase()
  if (status === 410 || rawMsg.includes('expired')) {
    return 'This invitation has expired. Please ask an Admin to generate a new invitation.'
  }
  if (status === 409 && rawMsg.includes('already been used')) {
    return 'This invitation has already been used. Please sign in or request a new invitation.'
  }
  if (status === 409 && rawMsg.includes('revoked')) {
    return 'This invitation has been revoked. Please contact an Admin for a new invitation.'
  }
  if (status === 404 || status === 400 || rawMsg.includes('not found') || rawMsg.includes('invalid')) {
    return 'This invitation token is invalid. Verify the link provided by your Admin.'
  }
  if (status === 403 && rawMsg.includes('deactivated')) {
    return 'This Inspector account is deactivated. Please contact an Admin.'
  }
  return error?.message || 'Unable to complete account activation. Please try again.'
}

function AcceptInvitationPage({ onGoToLogin, onActivated }) {
  const [urlToken] = useState(readAndStripUrlToken)
  const [manualToken, setManualToken] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [previewedUsername, setPreviewedUsername] = useState('')
  const [previewLoading, setPreviewLoading] = useState(Boolean(urlToken))
  const [previewError, setPreviewError] = useState('')
  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState('error')
  const [loading, setLoading] = useState(false)
  const [activatedUsername, setActivatedUsername] = useState('')
  const [usernameCopied, setUsernameCopied] = useState(false)
  const submittingRef = useRef(false)

  async function handleCopyUsername(value) {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setUsernameCopied(true)
      setTimeout(() => setUsernameCopied(false), 2000)
    } catch {
      // Ignore clipboard failures in restricted browsers; username remains selectable.
    }
  }

  useEffect(() => {
    // Ensure token query never persists if navigated via history.
    if (window.location.search.includes('token=')) {
      window.history.replaceState({}, '', '/accept-invitation')
    }
  }, [])

  // Validate URL invitation token read-only to display the assigned username before password setup.
  useEffect(() => {
    if (!urlToken) return undefined
    let active = true
    previewInvitation(urlToken)
      .then((res) => {
        if (!active) return
        if (res?.username) {
          setPreviewedUsername(String(res.username))
        }
      })
      .catch((err) => {
        if (!active) return
        const mapped = mapInvitationError(err)
        setPreviewError(mapped)
        setMessage(mapped)
        setMessageType('error')
      })
      .finally(() => {
        if (active) setPreviewLoading(false)
      })
    return () => { active = false }
  }, [urlToken])

  const effectiveToken = (urlToken || manualToken).trim()
  const isActivated = Boolean(activatedUsername)

  async function handleSubmit(event) {
    event.preventDefault()
    if (submittingRef.current || loading || isActivated) return

    setMessage('')
    if (!effectiveToken || effectiveToken.length < 16) {
      setMessage('Please provide the valid invitation token shared by your Admin.')
      setMessageType('error')
      return
    }
    const pwError = validatePasswordPolicy(newPassword, 'Password')
    if (pwError) {
      setMessage(pwError)
      setMessageType('error')
      return
    }
    if (newPassword !== confirmPassword) {
      setMessage('Passwords do not match.')
      setMessageType('error')
      return
    }

    submittingRef.current = true
    setLoading(true)
    try {
      const result = await acceptInvitation(effectiveToken, newPassword)
      const username = String(result.username || previewedUsername || '').trim()
      setNewPassword('')
      setConfirmPassword('')
      setManualToken('')
      if (typeof onActivated === 'function' && username) {
        // Redirect immediately to Login with assigned username prefilled & password empty.
        onActivated(username)
        return
      }
      setActivatedUsername(username || 'your account')
      setMessage(result.message || 'Password configured successfully. You may now sign in.')
      setMessageType('success')
    } catch (error) {
      setMessage(mapInvitationError(error))
      setMessageType('error')
    } finally {
      submittingRef.current = false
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

      <section className="auth-card" aria-labelledby="invite-heading">
        <div className="auth-brand">
          <BrandLogo
            variant="lockup"
            size="lg"
            title="FEDS Console"
            subtitle="Fare Evasion Detection System"
          />
        </div>

        <div className="auth-header">
          <h1 id="invite-heading">{isActivated ? 'Account Ready' : 'Set Up Your Password'}</h1>
          <p>
            {isActivated
              ? 'Your Inspector account password has been configured. Sign in to access your assigned routes and cameras.'
              : 'Welcome to FEDS Console. Complete your one-time Inspector invitation to activate console access.'}
          </p>
        </div>

        {isActivated ? (
          <div>
            <div className="cc-card" style={{ marginBottom: 12, padding: '12px 14px', borderColor: 'var(--brand-primary, #d71920)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <span style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Your assigned username</span>
                  <strong className="mono" style={{ fontSize: 16, userSelect: 'all' }}>{activatedUsername}</strong>
                </div>
                <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => handleCopyUsername(activatedUsername)}>
                  {usernameCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                Please note down or remember this username — you will need it to sign in to FEDS Console.
              </span>
            </div>
            <AuthMessage message={message} type="success" />
            <button type="button" className="submit-button" onClick={onGoToLogin}>
              Go to Sign In
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate={false}>
            {previewLoading && (
              <p className="cc-helper-text" style={{ marginTop: 0 }}>Validating invitation...</p>
            )}

            {previewedUsername && (
              <div
                className="cc-card"
                style={{ marginBottom: 14, padding: '12px 14px', borderColor: 'var(--brand-primary, #d71920)' }}
                data-testid="invite-username-box"
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div>
                    <span style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Your assigned username</span>
                    <strong className="mono" style={{ fontSize: 16, userSelect: 'all' }}>{previewedUsername}</strong>
                  </div>
                  <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" onClick={() => handleCopyUsername(previewedUsername)}>
                    {usernameCopied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                  Please note down or remember this username — you will need it to sign in to FEDS Console.
                </span>
              </div>
            )}

            {!urlToken && (
              <FormInput
                label="Invitation Token"
                name="invitation_token"
                type="password"
                allowPasswordToggle
                value={manualToken}
                onChange={(e) => {
                  setManualToken(e.target.value)
                  setMessage('')
                }}
                placeholder="Paste your one-time invitation token"
                minLength={16}
                autoComplete="off"
              />
            )}

            <FormInput
              label="New Password"
              name="new_password"
              type="password"
              allowPasswordToggle
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.target.value)
                setMessage('')
              }}
              placeholder={`Enter new password (min ${PASSWORD_MIN_LENGTH} characters)`}
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_LENGTH}
              autoComplete="new-password"
            />

            <FormInput
              label="Confirm Password"
              name="confirm_password"
              type="password"
              allowPasswordToggle
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value)
                setMessage('')
              }}
              placeholder="Re-enter your new password"
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_LENGTH}
              autoComplete="new-password"
            />

            <p className="cc-helper-text" style={{ marginTop: -4, marginBottom: 10 }}>
              Password requirements: {PASSWORD_MIN_LENGTH}–{PASSWORD_MAX_LENGTH} characters.
            </p>

            <AuthMessage message={message} type={messageType} />

            <button type="submit" className="submit-button" disabled={loading || previewLoading || Boolean(previewError)}>
              {loading ? 'Activating Account...' : 'Activate Account'}
            </button>
          </form>
        )}

        <p className="auth-footer">
          Already have access?
          <button type="button" onClick={onGoToLogin}>
            Back to Sign In
          </button>
        </p>
      </section>
    </main>
  )
}

export default AcceptInvitationPage
