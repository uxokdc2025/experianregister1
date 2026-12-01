/* ──────────────────────────────────────────────────────────────
   V3 passkeys — the REAL browser/OS prompt only (Face ID,
   Touch ID, fingerprint or device PIN). There is no simulated
   "Demo" fallback: testers were sent there when a test app's
   in-app browser reported no passkey support, which was
   confusing. No backend: nothing is sent anywhere, attestation
   and assertions are never verified (design prototype). We keep
   only the credential id, a created date and a label (the tester's phone).

   Contract: callers invoke startPasskeyCreation() / startPasskeySignIn()
   SYNCHRONOUSLY inside the click handler — no await before it —
   so Safari/iOS keep the user gesture. probePasskeySupport() is
   still used on sign-in page load for conditional (autofill)
   mediation only; it never gates creation.

   Failures map to plain-language copy in describePasskeyError()
   and are logged locally (error name, message, step, UA).
   ────────────────────────────────────────────────────────────── */

import {
  ACCOUNT_HREF,
  PASSKEY_CREATED_HREF,
  PASSKEY_NOT_CREATED_HREF,
  VERIFY_HREF,
  go,
} from './routes'
import { PERSONA, formatPhone, logEvent, readState, writeState } from './state'

/* ─── base64url ─── */
export function toB64url(buf) {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function fromB64url(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n))

/* ─── support probe (page load; used for autofill, not as a create gate) ─── */
let support = null // null = not probed yet; else { real, platform, hybrid, conditional }

export function probePasskeySupport() {
  if (typeof window === 'undefined') return Promise.resolve(null)
  const PKC = window.PublicKeyCredential
  if (!window.isSecureContext || !PKC || !navigator.credentials) {
    support = { real: false, platform: false, hybrid: false, conditional: false }
    return Promise.resolve(support)
  }
  const uvpaa = PKC.isUserVerifyingPlatformAuthenticatorAvailable
    ? PKC.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false)
    : Promise.resolve(false)
  const caps = PKC.getClientCapabilities ? PKC.getClientCapabilities().catch(() => ({})) : Promise.resolve({})
  const cond = PKC.isConditionalMediationAvailable
    ? PKC.isConditionalMediationAvailable().catch(() => false)
    : Promise.resolve(false)
  return Promise.all([uvpaa, caps, cond]).then(([platform, c, conditional]) => {
    const hybrid = Boolean(c && (c.hybridTransport || c['hybrid-transport']))
    support = { real: Boolean(platform) || hybrid, platform: Boolean(platform), hybrid, conditional: Boolean(conditional) }
    return support
  })
}

function webAuthnAvailable() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.isSecureContext &&
      window.PublicKeyCredential &&
      navigator.credentials &&
      typeof navigator.credentials.create === 'function' &&
      typeof navigator.credentials.get === 'function'
  )
}

function unavailableResult() {
  if (typeof window === 'undefined') {
    return { ok: false, mode: 'real', reason: 'NotSupportedError', message: 'No window' }
  }
  if (!window.isSecureContext) {
    return { ok: false, mode: 'real', reason: 'SecurityError', message: 'Not a secure context' }
  }
  if (!window.PublicKeyCredential) {
    return { ok: false, mode: 'real', reason: 'NotSupportedError', message: 'PublicKeyCredential is not available' }
  }
  return { ok: false, mode: 'real', reason: 'NotSupportedError', message: 'WebAuthn is not available' }
}

/* A leftover "sim-…" id from the retired Demo flow is not a real credential. */
export function isRealStoredPasskey(stored = typeof window === 'undefined' ? null : readState().passkey) {
  return Boolean(stored && stored.id && stored.mode !== 'sim' && !String(stored.id).startsWith('sim-'))
}

/* True when the failure likely means Face ID / Touch ID / a screen lock isn't set up.
   NotAllowedError is also used for cancel and timeout, so we only hint when the
   platform-authenticator probe failed or the browser message points at it. */
export function suggestsMissingScreenLock(result = {}) {
  if (result.noScreenLock === true) return true
  if (result.noScreenLock === false) return false
  const name = result.reason || result.name || ''
  const msg = String(result.message || '').toLowerCase()
  if (/screen lock|passcode|user verifying|no authenticator|not available|uvpaa|face id|touch id|fingerprint|no.*pin/.test(msg)) {
    return true
  }
  if ((name === 'NotAllowedError' || name === 'ConstraintError') && support && support.platform === false) {
    return true
  }
  return false
}

/**
 * Plain-language copy for a WebAuthn failure.
 * @param {{ reason?: string, name?: string, message?: string, noScreenLock?: boolean }} result
 * @param {{ action?: 'create' | 'signin' }} [opts]
 * @returns {{ title: string, body: string, kind: string }}
 */
export function describePasskeyError(result = {}, { action = 'create' } = {}) {
  const name = result.reason || result.name || 'Error'
  const create = action !== 'signin'
  const missingLock = suggestsMissingScreenLock(result)

  if (name === 'InvalidStateError') {
    return {
      kind: 'InvalidStateError',
      title: 'You already have a passkey on this device',
      body: 'A passkey for this account already exists on this device. You can try again, or continue without a passkey.',
    }
  }

  if (name === 'NotSupportedError') {
    return {
      kind: 'NotSupportedError',
      title: 'This browser doesn’t support passkeys',
      body: 'Open this page in Safari or Chrome to set up or use a passkey. Or continue without a passkey.',
    }
  }

  if (name === 'SecurityError') {
    return {
      kind: 'SecurityError',
      title: create ? 'We couldn’t set up your passkey' : 'We couldn’t sign you in with your passkey',
      body: 'This page isn’t allowed to use a passkey right now. Open the link in Safari or Chrome, then try again. Or continue without a passkey.',
    }
  }

  if (name === 'ConstraintError' || missingLock) {
    return {
      kind: missingLock ? 'NoScreenLock' : 'ConstraintError',
      title: create ? 'We couldn’t set up your passkey' : 'We couldn’t sign you in with your passkey',
      body: 'This device may not have Face ID, Touch ID, or a screen lock set up. Set one up, then try again. Or continue without a passkey.',
    }
  }

  if (name === 'NotAllowedError') {
    return {
      kind: 'NotAllowedError',
      title: create ? 'We couldn’t set up your passkey' : 'We couldn’t sign you in with your passkey',
      body: create
        ? 'Passkey setup was cancelled or timed out. Try again, or continue without a passkey.'
        : 'Passkey sign-in was cancelled or timed out. Try again, or continue without a passkey.',
    }
  }

  if (name === 'AbortError') {
    return {
      kind: 'AbortError',
      title: create ? 'We couldn’t set up your passkey' : 'We couldn’t sign you in with your passkey',
      body: create
        ? 'Passkey setup was cancelled. Try again, or continue without a passkey.'
        : 'Passkey sign-in was cancelled. Try again, or continue without a passkey.',
    }
  }

  return {
    kind: name || 'Error',
    title: create ? 'We couldn’t set up your passkey' : 'We couldn’t sign you in with your passkey',
    body: create
      ? 'Something went wrong while setting up your passkey. Try again, or continue without a passkey.'
      : 'Something went wrong while signing in with your passkey. Try again, or continue without a passkey.',
  }
}

export function skipPasskeyHref(step) {
  if (step === 'account') return ACCOUNT_HREF
  return `${VERIFY_HREF}?flow=signin`
}

export function skipPasskey(step) {
  writeState({ offerDeclined: true, lastPasskeyError: null })
  go(skipPasskeyHref(step))
}

function deviceUa() {
  return typeof navigator !== 'undefined' ? navigator.userAgent || '' : ''
}

function logPasskeyFailure(eventName, result, step) {
  const name = result.reason || result.name || 'Error'
  logEvent(eventName, {
    name,
    message: result.message || '',
    step: step || result.step || 'create',
    ua: deviceUa(),
  })
  writeState({
    lastPasskeyError: {
      reason: name,
      message: result.message || '',
      step: step || result.step || 'create',
      noScreenLock: suggestsMissingScreenLock(result),
    },
  })
}

function userId() {
  const s = readState()
  if (s.userId) return fromB64url(s.userId)
  const id = randomBytes(16)
  writeState({ userId: toB64url(id) })
  return id
}

/* Phone shown in the OS passkey prompt (user.name / displayName) and as
   the default stored passkey label. Uses what the tester typed, formatted
   like (941) 992-9182; falls back to the persona number if none is saved. */
function passkeyUserName() {
  return formatPhone(readState().phone) || PERSONA.phone
}

function failureFrom(err) {
  return { ok: false, mode: 'real', reason: (err && err.name) || 'Error', message: (err && err.message) || '' }
}

/**
 * Start passkey creation. CALL SYNCHRONOUSLY FROM THE CLICK HANDLER.
 * Always opens the real platform authenticator prompt (Face ID / Touch ID /
 * fingerprint). No Demo fallback. If WebAuthn is missing, resolves as a
 * failure so the caller can show the retry message.
 * @returns {Promise<{ ok: boolean, mode: 'real', id?: string, reason?: string, message?: string }>}
 */
export function startPasskeyCreation() {
  if (!webAuthnAvailable()) return Promise.resolve(unavailableResult())
  const stored = readState().passkey
  const exclude = isRealStoredPasskey(stored) ? [{ type: 'public-key', id: fromB64url(stored.id) }] : []
  let call
  try {
    call = navigator.credentials.create({
      publicKey: {
        rp: { id: window.location.hostname, name: 'Experian' },
        user: { id: userId(), name: passkeyUserName(), displayName: passkeyUserName() },
        challenge: randomBytes(32),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          residentKey: 'preferred',
          userVerification: 'required',
        },
        hints: ['client-device'],
        excludeCredentials: exclude,
        attestation: 'none',
        timeout: 120000,
      },
    })
  } catch (err) {
    call = Promise.reject(err)
  }
  return call.then(
    (cred) => (cred ? { ok: true, mode: 'real', id: toB64url(cred.rawId) } : { ok: false, mode: 'real', reason: 'NoCredential', message: '' }),
    (err) => failureFrom(err)
  )
}

/* Save + route after creation. A repeat failure on /not-created stays there (onStay). */
export function finishCreation(result, { onStay, step = 'create' } = {}) {
  if (result.ok) {
    const now = new Date().toISOString()
    // creating it needed the user's face / fingerprint / PIN, so it counts as used today;
    // smsPending makes the account page show the X1 SMS notice once
    writeState({
      passkey: { id: result.id, name: passkeyUserName(), createdAt: now, lastUsed: now, mode: result.mode },
      smsPending: now,
      lastPasskeyError: null,
    })
    logEvent('passkey_created', result.mode)
    go(PASSKEY_CREATED_HREF)
    return
  }
  logPasskeyFailure('passkey_not_created', result, step)
  if (onStay) return onStay(result)
  go(PASSKEY_NOT_CREATED_HREF)
}

/* ─── sign in with a passkey ─── */
let conditional = null // AbortController for the autofill request

export function abortConditional() {
  if (conditional) {
    conditional.abort()
    conditional = null
  }
}

/* Autofill (conditional mediation) — started on page load when supported. */
export function startConditionalSignIn() {
  if (!support || !support.conditional || !webAuthnAvailable()) return null
  abortConditional()
  conditional = new AbortController()
  return navigator.credentials
    .get({
      mediation: 'conditional',
      signal: conditional.signal,
      publicKey: { challenge: randomBytes(32), rpId: window.location.hostname, userVerification: 'required' },
    })
    .then(
      (cred) => (cred ? { ok: true, mode: 'real', id: toB64url(cred.rawId) } : null),
      () => null // aborted or dismissed: quietly ignore
    )
}

/**
 * Modal "Sign in with a passkey". CALL SYNCHRONOUSLY FROM THE CLICK HANDLER.
 * Always uses the real OS prompt. No Demo fallback.
 * @returns {Promise<{ ok: boolean, mode: string, id?: string, reason?: string, message?: string }>}
 */
export function startPasskeySignIn() {
  abortConditional()
  const stored = readState().passkey
  if (!isRealStoredPasskey(stored)) return Promise.resolve({ ok: false, mode: 'none', reason: 'NoPasskey', message: '' })
  if (!webAuthnAvailable()) return Promise.resolve(unavailableResult())
  let call
  try {
    call = navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        rpId: window.location.hostname,
        allowCredentials: [{ type: 'public-key', id: fromB64url(stored.id) }],
        userVerification: 'required',
        hints: ['client-device'],
        timeout: 120000,
      },
    })
  } catch (err) {
    call = Promise.reject(err)
  }
  return call.then(
    (cred) => (cred ? { ok: true, mode: 'real', id: toB64url(cred.rawId) } : { ok: false, mode: 'real', reason: 'NoCredential', message: '' }),
    (err) => failureFrom(err)
  )
}

/* Log a sign-in failure as a finding and return the same result. */
export function recordPasskeySignInFailure(result, step = 'signin') {
  if (!result || result.ok || result.reason === 'NoPasskey') return result
  logPasskeyFailure('passkey_sign_in_failed', result, step)
  return result
}

export function recordPasskeySignIn(result) {
  const s = readState()
  const now = new Date().toISOString()
  writeState({ lastPasskeyError: null })
  if (isRealStoredPasskey(s.passkey)) writeState({ passkey: { ...s.passkey, lastUsed: now }, signedIn: true })
  // After a restart (state wiped) the passkey still lives on the device; autofill
  // can sign in with it, so re-list it (creation date unknown in this browser).
  else writeState({ passkey: { id: result.id, name: passkeyUserName(), createdAt: null, lastUsed: now, mode: result.mode }, signedIn: true })
  logEvent('passkey_sign_in', result.mode)
}

/* Best-effort: tell the browser / password manager this credential is gone
   (Chrome + Google Password Manager can then hide or delete it). Never throws. */
export function signalRemoved(id) {
  try {
    const PKC = typeof window !== 'undefined' && window.PublicKeyCredential
    if (PKC && PKC.signalUnknownCredential && id && !String(id).startsWith('sim-')) {
      PKC.signalUnknownCredential({ rpId: window.location.hostname, credentialId: id }).catch(() => {})
    }
  } catch {
    /* ignore */
  }
}

/* End of study: ask the password manager to drop every passkey for this user. */
export function signalStudyOver() {
  try {
    const PKC = typeof window !== 'undefined' && window.PublicKeyCredential
    const uid = readState().userId
    if (PKC && PKC.signalAllAcceptedCredentials && uid) {
      PKC.signalAllAcceptedCredentials({ rpId: window.location.hostname, userId: uid, allAcceptedCredentialIds: [] }).catch(() => {})
    }
  } catch {
    /* ignore */
  }
}

/* The host name testers see in the browser prompt (for disclosure copy). */
export function siteHost() {
  return typeof window === 'undefined' ? 'this site' : window.location.hostname
}
