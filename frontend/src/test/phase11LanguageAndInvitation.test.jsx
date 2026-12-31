import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import AcceptInvitationPage from '../pages/AcceptInvitationPage'
import { buildInvitationLink, buildInvitationMessage, readFirstLoginUsername } from '../utils/invitationHelpers'
import * as authService from '../services/authService'
import { PreferencesProvider } from '../context/PreferencesContext'
import { ThemeProvider } from '../context/ThemeContext'

// [MOCKED API TESTS] — Verifies Phase 11 invitation username discovery,
// first-login automatic username prefill, empty password field,
// session cleanup, privacy guarantees, and consistent English labels.
function wrap(ui) {
  return (
    <ThemeProvider>
      <PreferencesProvider>{ui}</PreferencesProvider>
    </ThemeProvider>
  )
}

describe('Phase 11 — Language Consistency & Invitation First-Login UX [MOCKED API]', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
    sessionStorage.clear()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    sessionStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  it('builds a complete invitation message with assigned username, activation link, and zero plaintext password', () => {
    const token = 'invite-token-1234567890-abcdef'
    const link = buildInvitationLink(token)
    const msg = buildInvitationMessage({
      username: 'insp_jane',
      token,
      expiresAtLabel: 'Dec 31, 2026, 12:00 PM',
    })
    expect(msg).toContain('Subject: Invitation to FEDS Console')
    expect(msg).toContain('Username: insp_jane')
    expect(msg).toContain(link)
    expect(msg).toContain('Dec 31, 2026, 12:00 PM')
    expect(msg).not.toMatch(/^\s*password\s*:/im)
    expect(msg.toLowerCase()).not.toContain('plaintext password')
  })

  it('displays the assigned username before password setup when preview endpoint succeeds', async () => {
    window.history.replaceState({}, '', '/accept-invitation?token=valid-token-1234567890')
    vi.spyOn(authService, 'previewInvitation').mockResolvedValue({
      username: 'insp_arun',
      role_label: 'Inspector',
      expires_at: '2027-01-02T00:00:00Z',
    })

    render(wrap(<AcceptInvitationPage onGoToLogin={vi.fn()} onActivated={vi.fn()} />))
    // Raw token stripped from address bar immediately
    expect(window.location.search).toBe('')
    await waitFor(() => expect(screen.getByTestId('invite-username-box')).toBeInTheDocument())
    expect(screen.getByTestId('invite-username-box')).toHaveTextContent('insp_arun')
    expect(screen.getByTestId('invite-username-box')).toHaveTextContent(/Please note down or remember this username/i)
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
    expect(screen.getByText(/Welcome to FEDS Console/i)).toBeInTheDocument()
    expect(screen.getByText(/Password requirements: 12–128 characters/i)).toBeInTheDocument()
  })

  it('gracefully handles backend without preview endpoint (returns null) and still completes activation', async () => {
    window.history.replaceState({}, '', '/accept-invitation?token=valid-token-1234567890')
    vi.spyOn(authService, 'previewInvitation').mockResolvedValue(null)
    const acceptSpy = vi.spyOn(authService, 'acceptInvitation').mockResolvedValue({
      username: 'insp_meera',
      message: 'Password configured successfully. You may now sign in.',
    })
    const onActivated = vi.fn()

    render(wrap(<AcceptInvitationPage onGoToLogin={vi.fn()} onActivated={onActivated} />))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Activate Account' })).toBeEnabled())

    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'StrongPassword123!' } })
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'StrongPassword123!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Activate Account' }))

    await waitFor(() => expect(acceptSpy).toHaveBeenCalledWith('valid-token-1234567890', 'StrongPassword123!'))
    expect(onActivated).toHaveBeenCalledWith('insp_meera')
    expect(sessionStorage.getItem('new_password')).toBeNull()
    expect(localStorage.getItem('invitation_token')).toBeNull()
  })

  it('enforces password policy and confirmation mismatch cleanly', async () => {
    window.history.replaceState({}, '', '/accept-invitation?token=valid-token-1234567890')
    vi.spyOn(authService, 'previewInvitation').mockResolvedValue(null)
    const acceptSpy = vi.spyOn(authService, 'acceptInvitation')

    render(wrap(<AcceptInvitationPage onGoToLogin={vi.fn()} onActivated={vi.fn()} />))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Activate Account' })).toBeEnabled())

    // Too short
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'short' } })
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'short' } })
    fireEvent.click(screen.getByRole('button', { name: 'Activate Account' }))
    await waitFor(() => expect(screen.getByText(/between 12 and 128 characters/i)).toBeInTheDocument())
    expect(acceptSpy).not.toHaveBeenCalled()

    // Mismatch
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'ValidPassword123!' } })
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'DifferentPassword123!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Activate Account' }))
    await waitFor(() => expect(screen.getByText('Passwords do not match.')).toBeInTheDocument())
    expect(acceptSpy).not.toHaveBeenCalled()
  })

  it('rejects expired, invalid, revoked, and already-used tokens on preview without enabling submit', async () => {
    const cases = [
      [{ status: 410, message: 'Invitation token has expired' }, /expired/i],
      [{ status: 409, message: 'Invitation token has already been used' }, /already been used/i],
      [{ status: 409, message: 'Invitation token has been revoked' }, /revoked/i],
      [{ status: 404, message: 'Invitation token not found' }, /invalid/i],
    ]
    for (const [errPayload, expected] of cases) {
      window.history.replaceState({}, '', '/accept-invitation?token=bad-token-1234567890')
      const err = new Error(errPayload.message)
      err.status = errPayload.status
      vi.spyOn(authService, 'previewInvitation').mockRejectedValueOnce(err)
      const { unmount } = render(wrap(<AcceptInvitationPage onGoToLogin={vi.fn()} onActivated={vi.fn()} />))
      await waitFor(() => expect(screen.getByText(expected)).toBeInTheDocument())
      expect(screen.getByRole('button', { name: 'Activate Account' })).toBeDisabled()
      unmount()
    }
  })

  it('redirects to login with username prefilled, empty password, notice shown, and clears username after first login', async () => {
    window.history.replaceState({}, '', '/accept-invitation?token=valid-token-1234567890')
    vi.spyOn(authService, 'previewInvitation').mockResolvedValue({ username: 'insp_kumar', role_label: 'Inspector' })
    vi.spyOn(authService, 'acceptInvitation').mockResolvedValue({
      username: 'insp_kumar',
      message: 'Password configured successfully. You may now sign in.',
    })
    const loginSpy = vi.spyOn(authService, 'loginUser').mockResolvedValue({
      access_token: 'acc-1',
      refresh_token: 'ref-1',
      user_id: 42,
      username: 'insp_kumar',
      role: 'user',
    })
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true, status: 200, json: () => Promise.resolve({ cameras: [], assigned_routes: [], assigned_buses: [] }),
    })

    render(<App />)
    await waitFor(() => expect(screen.getByTestId('invite-username-box')).toHaveTextContent('insp_kumar'))
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'StrongPassword123!' } })
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'StrongPassword123!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Activate Account' }))

    // Redirected to Login with username auto-filled, password empty, and exact notice
    await waitFor(() => expect(window.location.pathname).toBe('/'))
    expect(screen.getByLabelText('Username')).toHaveValue('insp_kumar')
    expect(screen.getByLabelText('Password')).toHaveValue('')
    expect(screen.getByText('Your account is ready. Your username has been filled in automatically.')).toBeInTheDocument()
    expect(readFirstLoginUsername()).toBe('insp_kumar')

    // Zero password or invitation token persisted in browser storage
    expect(sessionStorage.getItem('password')).toBeNull()
    expect(sessionStorage.getItem('invitation_token')).toBeNull()

    // First login succeeds and clears prefill immediately
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'StrongPassword123!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
    await waitFor(() => expect(loginSpy).toHaveBeenCalledWith({ username: 'insp_kumar', password: 'StrongPassword123!' }))
    await waitFor(() => expect(readFirstLoginUsername()).toBe(''))
  })

  it('uses consistent invitation wording on the login page', () => {
    render(<App />)
    expect(screen.getByText(/Have an invitation\?/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Set up password' })).toBeInTheDocument()
  })
})
