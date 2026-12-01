'use client'

/* ──────────────────────────────────────────────────────────────
   D8 / M8 — passkey wasn't created (/v3/passkey/not-created)

   Deliberately neutral: a key, not the green-check shield (which
   reads as success) and not a red X. Copy depends on the WebAuthn
   error (cancel, already exists, unsupported browser, and so on).
   There is no Demo flow.

   "Try again" re-runs creation straight from this click handler,
   the same way the Verify button does, and shows the D6/M6 state
   while it is pending. "Continue without a passkey" leaves the
   passkey step (phone OTP, or back to account if that's where
   creation started). Cancelling again just returns here.
   ────────────────────────────────────────────────────────────── */

import { useState, useEffect } from 'react'
import { PageShell } from '../../_components/Chrome'
import { SettingUp } from '../../_components/SettingUp'
import { NeutralKey } from '../../_components/Art'
import { describePasskeyError, finishCreation, skipPasskey, startPasskeyCreation } from '../../lib/passkey'
import { logEvent, readState } from '../../lib/state'

function errorFromUrlOrState() {
  const saved = typeof window === 'undefined' ? {} : readState().lastPasskeyError || {}
  const params = typeof window === 'undefined' ? new URLSearchParams() : new URLSearchParams(window.location.search)
  const reason = params.get('err') || saved.reason || 'Error'
  const lockParam = params.get('lock')
  const noScreenLock =
    lockParam === '0' || lockParam === '1'
      ? lockParam === '0'
      : saved.noScreenLock === true || reason === 'NoScreenLock'
  return {
    reason: reason === 'NoScreenLock' ? 'NotAllowedError' : reason,
    message: params.get('msg') || saved.message || '',
    step: params.get('step') || saved.step || 'create',
    noScreenLock,
  }
}

export default function PasskeyNotCreatedPage() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState({ reason: 'Error', step: 'create' })

  useEffect(() => {
    const next = errorFromUrlOrState()
    setError(next)
    logEvent('passkey_not_created_screen_shown', { name: next.reason, step: next.step })
  }, [])

  const onTryAgain = () => {
    /* First statement, no await before it — re-opens the real prompt in this click. */
    const creation = startPasskeyCreation()
    setBusy(true)
    logEvent('passkey_creation_retried', error.step)
    creation.then((result) =>
      finishCreation(result, {
        step: error.step,
        onStay: (r) => {
          setError({
            reason: r.reason || 'Error',
            message: r.message || '',
            step: error.step,
            noScreenLock: undefined,
          })
          setBusy(false)
        },
      })
    )
  }

  if (busy) return <SettingUp />

  const copy = describePasskeyError(error, { action: 'create' })

  return (
    <PageShell>
      <div className="v3-ctr">
        <div className="v3-art">
          <NeutralKey />
        </div>

        <h1 className="v3-h1" style={{ marginTop: 22 }}>
          {copy.title}
        </h1>
        <p className="v3-body" style={{ marginTop: 14 }}>
          {copy.body}
        </p>

        <button type="button" className="v3-btn v3-btn-primary" style={{ marginTop: 26 }} onClick={onTryAgain}>
          Try again
        </button>

        <div style={{ marginTop: 12 }}>
          <button type="button" className="v3-linkbtn" onClick={() => skipPasskey(error.step)}>
            Continue without a passkey
          </button>
        </div>
      </div>
    </PageShell>
  )
}
