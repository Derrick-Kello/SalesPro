import { RefreshCw, TriangleAlert, Wifi, WifiOff } from 'lucide-react'
import useOnlineStatus from '../hooks/useOnlineStatus'
import { useSync } from '../offline/SyncProvider'
import { useCurrency } from '../context/CurrencyContext'

/**
 * Connection + unsynced-sale indicator, as a single icon: green Wi-Fi when
 * online, grey when offline.
 *
 * Queued sales still get a count badge and open the queue when tapped: money
 * taken at the till that the server has not acknowledged is exactly the state
 * a cashier must not be able to overlook.
 */
export default function OfflineStatus({ onOpenQueue }) {
  const online = useOnlineStatus()
  const { pending, failed, value, syncing, syncNow } = useSync()
  const { fmt } = useCurrency()

  const queued = pending + failed
  const clickable = Boolean(onOpenQueue) && queued > 0
  const danger = failed > 0

  const Icon = danger ? TriangleAlert : online ? Wifi : WifiOff
  const colour = danger ? 'var(--danger)' : online ? 'var(--success)' : 'var(--text-light)'

  const status = []
  status.push(online ? 'Online: sales save straight to the server' : 'Offline: sales are saved on this device')
  if (pending) status.push(`${pending} sale(s) worth ${fmt(value)} not yet on the server`)
  if (failed) status.push(`${failed} need${failed === 1 ? 's' : ''} attention`)
  const label = status.join('. ')

  return (
    <span className="conn-status">
      <button
        type="button"
        className="nav-icon-btn conn-btn"
        onClick={clickable ? onOpenQueue : undefined}
        title={label}
        aria-label={label}
        style={{ color: colour, cursor: clickable ? 'pointer' : 'default' }}
      >
        <Icon size={18} strokeWidth={2.2} />
        {queued > 0 && (
          <span className={`nav-icon-badge${danger ? ' danger' : ''}`}>{queued > 99 ? '99+' : queued}</span>
        )}
      </button>

      {/* Phones reach Sync now from the queue sheet instead. */}
      {online && queued > 0 && (
        <button
          type="button"
          className="btn btn-ghost btn-sm conn-sync"
          onClick={syncNow}
          disabled={syncing}
          title="Push queued sales to the server now"
        >
          <RefreshCw
            size={13}
            strokeWidth={2.2}
            style={syncing ? { animation: 'spin 1s linear infinite' } : undefined}
          />
          {syncing ? 'Syncing…' : 'Sync'}
        </button>
      )}
    </span>
  )
}
