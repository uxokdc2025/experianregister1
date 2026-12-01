'use client'

/* /v3/passkey/exists — create() threw InvalidStateError. The mapped
   copy now lives on /v3/passkey/not-created with Try again and
   Continue without a passkey. */

import { useEffect } from 'react'
import { PASSKEY_NOT_CREATED_HREF, go } from '../../lib/routes'

export default function PasskeyExistsPage() {
  useEffect(() => {
    go(`${PASSKEY_NOT_CREATED_HREF}?err=InvalidStateError`)
  }, [])
  return null
}
