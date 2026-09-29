import { useState } from 'react'
import { RefreshCw } from 'lucide-react'

/** Long enough for the spin to register even when the server answers instantly. */
const MIN_SPIN_MS = 450

/**
 * Reloads a page's data in place: the current rows stay on screen while the
 * icon spins, so the user never stares at an empty table. `onRefresh` should
 * be the page's silent reload and return a promise.
 */
export default function RefreshButton({ onRefresh, label = 'Refresh' }) {
  const [busy, setBusy] = useState(false)

  async function run() {
    if (busy) return
    setBusy(true)
    try {
      await Promise.all([
        Promise.resolve(onRefresh()).catch(() => {}),
        new Promise((r) => setTimeout(r, MIN_SPIN_MS)),
      ])
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      className="refresh-btn"
      onClick={run}
      disabled={busy}
      aria-label={busy ? 'Refreshing' : label}
      title={label}
    >
      <RefreshCw size={14} strokeWidth={2.2} className={busy ? 'spin' : undefined} />
      <span className="refresh-btn-label">{busy ? 'Refreshing' : label}</span>
    </button>
  )
}
