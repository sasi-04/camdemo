const FIRST_LOGIN_USERNAME_KEY = 'feds_first_login_username'

export function buildInvitationLink(token) {
  const origin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : ''
  return `${origin}/accept-invitation?token=${encodeURIComponent(String(token || ''))}`
}

/**
 * Build a ready-to-share invitation handoff message containing the actual assigned
 * username and secure one-time activation link. Never includes plaintext passwords.
 */
export function buildInvitationMessage({ username, token, expiresAtLabel = '' }) {
  const link = buildInvitationLink(token)
  const lines = [
    'Subject: Invitation to FEDS Console',
    '',
    'Hello,',
    '',
    'You have been invited to access the FEDS Camera Management and Processing Console.',
    '',
    'Your login details:',
    `Username: ${username || ''}`,
    '',
    'To activate your account, open the secure one-time invitation link below and create your password:',
    link,
    ...(expiresAtLabel ? ['', `This invitation expires on: ${expiresAtLabel}`] : []),
    '',
    'After completing password setup, you can sign in using the username provided above.',
    '',
    'Regards,',
    'FEDS Console Administration',
  ]
  return lines.join('\n')
}

export function saveFirstLoginUsername(username) {
  const cleaned = String(username || '').trim()
  if (!cleaned) return
  try {
    sessionStorage.setItem(FIRST_LOGIN_USERNAME_KEY, cleaned)
  } catch {
    // Ignore storage access errors in restricted browsers.
  }
}

export function readFirstLoginUsername() {
  try {
    return (sessionStorage.getItem(FIRST_LOGIN_USERNAME_KEY) || '').trim()
  } catch {
    return ''
  }
}

export function clearFirstLoginUsername() {
  try {
    sessionStorage.removeItem(FIRST_LOGIN_USERNAME_KEY)
  } catch {
    // Ignore storage access errors in restricted browsers.
  }
}
