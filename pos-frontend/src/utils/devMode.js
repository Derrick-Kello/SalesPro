// Developer mode adds a Developer tab to My settings on this device only.
// Open the app with ?dev=1 to turn it on and ?dev=0 to turn it off.

import { setServerOverride } from '../api/client'

const DEV_KEY = 'pos.devMode'

export function isDevMode() {
  try { return localStorage.getItem(DEV_KEY) === '1' } catch { return false }
}

export function setDevMode(on) {
  try {
    if (on) localStorage.setItem(DEV_KEY, '1')
    else localStorage.removeItem(DEV_KEY)
  } catch { /* private mode */ }
  // A forced server must not outlive the tab that shows it.
  if (!on) setServerOverride(null)
}

if (typeof window !== 'undefined') {
  const flag = new URLSearchParams(window.location.search).get('dev')
  if (flag === '1') setDevMode(true)
  else if (flag === '0') setDevMode(false)
}
