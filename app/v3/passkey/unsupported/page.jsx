'use client'

/* /v3/passkey/unsupported — retired with the Demo / ?pk=real-only
   modes. Old links land on the same retry screen as a NotSupportedError. */

import { useEffect } from 'react'
import { PASSKEY_NOT_CREATED_HREF, go } from '../../lib/routes'

export default function PasskeyUnsupportedPage() {
  useEffect(() => {
    go(`${PASSKEY_NOT_CREATED_HREF}?err=NotSupportedError`)
  }, [])
  return null
}
