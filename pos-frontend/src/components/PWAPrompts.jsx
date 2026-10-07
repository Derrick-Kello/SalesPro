import { useEffect, useRef, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { RefreshCw, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'

// Give up on a silent update after this long and fall back to the Update button.
const AUTO_UPDATE_TIMEOUT_MS = 90 * 1000

/** What the server is serving now: `{ build, major }`, written by vite.config.js. */
async function fetchLiveRelease() {
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

/**
 * New-version handling for the installed app.
 *
 * Registered with `prompt` semantics on purpose: a till that reloads itself
 * while a cart is open would lose the sale. The one safe moment is right after
 * login, before anything is in the cart, so a routine release is applied there
 * behind a progress bar. A release deployed with `./deploy.sh --major` is never
 * applied silently; it waits for the Update button like before.
 *
 * Installing is handled by InstallButton in the navbar, not here — one owner
 * for the `beforeinstallprompt` event keeps the two from fighting over it.
 */
export default function PWAPrompts() {
  const { token } = useAuth()
  const regRef = useRef(null)
  const prevTokenRef = useRef(token)
  const [autoUpdate, setAutoUpdate] = useState(null) // null | { progress, stage }
  // True once this login decided to apply a routine release on its own.
  const [armed, setArmed] = useState(false)

  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(url, reg) {
      regRef.current = reg
      // Tills stay open for days; poll so a deploy is noticed without a manual reload.
      if (reg) setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000)
    },
  })

  // A fresh login (no token before, one now) is the cue to check for a release.
  useEffect(() => {
    const justLoggedIn = !prevTokenRef.current && token
    prevTokenRef.current = token
    if (!justLoggedIn || !navigator.onLine) return

    let cancelled = false
    ;(async () => {
      const live = await fetchLiveRelease()
      if (cancelled || !live?.build || live.build === __APP_BUILD__) return
      const reg = regRef.current
      if (!reg) return
      if (live.major) {
        // Download in the background; the Update button appears once it is ready.
        reg.update().catch(() => {})
        return
      }
      setArmed(true)
      setAutoUpdate({ progress: 5, stage: 'Downloading the new version…' })
      // Already downloaded earlier (maybe dismissed from the Update bar).
      if (reg.waiting) { setNeedRefresh(true); return }
      reg.update().catch(() => {
        setArmed(false)
        setAutoUpdate(null)
      })
    })()
    return () => { cancelled = true }
  }, [token])

  // Creep the bar forward while the new files download. The browser does not
  // report download progress, so it eases toward 85% and waits there.
  const downloading = armed && !needRefresh
  useEffect(() => {
    if (!downloading) return
    const tick = setInterval(() => {
      setAutoUpdate((s) => (s && s.progress < 85 ? { ...s, progress: s.progress + (85 - s.progress) * 0.08 } : s))
    }, 300)
    const giveUp = setTimeout(() => {
      setArmed(false)
      setAutoUpdate(null)
    }, AUTO_UPDATE_TIMEOUT_MS)
    return () => { clearInterval(tick); clearTimeout(giveUp) }
  }, [downloading])

  // The new version is installed (possibly before login): apply it. The page
  // reloads once it takes control.
  useEffect(() => {
    if (!needRefresh || !armed) return
    setAutoUpdate({ progress: 92, stage: 'Applying the update…' })
    updateServiceWorker(true)
    const finish = setTimeout(() => setAutoUpdate({ progress: 100, stage: 'Restarting…' }), 600)
    // Backstop in case the reload hook does not fire.
    const reload = setTimeout(() => window.location.reload(), 5000)
    return () => { clearTimeout(finish); clearTimeout(reload) }
  }, [needRefresh, armed, updateServiceWorker])

  if (autoUpdate) {
    const pct = Math.round(autoUpdate.progress)
    return (
      <div className="pwa-auto-update" role="dialog" aria-modal="true" aria-labelledby="pwa-auto-update-title">
        <div className="pwa-auto-update-card">
          <RefreshCw size={22} strokeWidth={2} className="pwa-auto-update-icon" />
          <h2 id="pwa-auto-update-title">Updating SalesPro</h2>
          <p>{autoUpdate.stage}</p>
          <div
            className="pwa-auto-update-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="pwa-auto-update-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="pwa-auto-update-meta">
            <span>You will stay signed in.</span>
            <span>{pct}%</span>
          </div>
        </div>
      </div>
    )
  }

  if (!needRefresh) return null

  return (
    <div className="pwa-update-bar" role="status">
      <RefreshCw size={18} strokeWidth={2} style={{ flexShrink: 0, color: 'var(--primary)' }} />
      <span style={{ flex: 1 }}>
        A new version is ready. Finish the current sale first — updating reloads the app.
      </span>
      <button type="button" className="btn btn-primary btn-sm" onClick={() => updateServiceWorker(true)}>
        Update
      </button>
      <button
        type="button"
        className="btn btn-outline btn-sm"
        aria-label="Dismiss"
        onClick={() => setNeedRefresh(false)}
        style={{ padding: '6px 8px' }}
      >
        <X size={16} strokeWidth={2} />
      </button>
    </div>
  )
}
