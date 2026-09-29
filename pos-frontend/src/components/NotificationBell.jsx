import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { Bell, CheckCheck } from 'lucide-react'
import { api } from '../api/client'
import { fmtDateTime } from '../utils/dateFormat'

/** Dashboard listens for this to switch tabs when an alert is opened. */
export const OPEN_TAB_EVENT = 'salespro:open-tab'

const POLL_MS = 60_000

/**
 * In-app notifications: overhead shortfalls, categories over budget and
 * paydays. Polls while the app is open; the server raises the alerts.
 */
export default function NotificationBell() {
  const navigate = useNavigate()
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState([])
  const [unread, setUnread] = useState(0)
  const wrapRef = useRef(null)

  const load = useCallback(async () => {
    if (!navigator.onLine) return
    try {
      const r = await api.get('/notifications')
      setItems(r.items || [])
      setUnread(r.unread || 0)
    } catch { /* offline or server asleep: try again next tick */ }
  }, [])

  useEffect(() => {
    load()
    const iv = setInterval(load, POLL_MS)
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(iv); window.removeEventListener('focus', onFocus) }
  }, [load])

  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  async function openItem(n) {
    setOpen(false)
    if (!n.readAt) {
      setItems((all) => all.map((i) => (i.id === n.id ? { ...i, readAt: new Date().toISOString() } : i)))
      setUnread((u) => Math.max(0, u - 1))
      api.post(`/notifications/${n.id}/read`).catch(() => {})
    }
    if (!n.link) return
    if (location.pathname.startsWith('/dashboard')) {
      window.dispatchEvent(new CustomEvent(OPEN_TAB_EVENT, { detail: n.link }))
    } else {
      navigate('/dashboard', { state: { tab: n.link } })
    }
  }

  async function readAll() {
    setItems((all) => all.map((i) => (i.readAt ? i : { ...i, readAt: new Date().toISOString() })))
    setUnread(0)
    api.post('/notifications/read-all').catch(() => {})
  }

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className="btn btn-ghost btn-sm btn-icon notif-btn"
        onClick={() => { setOpen((o) => !o); if (!open) load() }}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Bell size={17} strokeWidth={2} />
        {unread > 0 && <span className="notif-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notif-panel" role="dialog" aria-label="Notifications">
          <div className="notif-head">
            <strong>Notifications</strong>
            {unread > 0 && (
              <button type="button" className="notif-readall" onClick={readAll}>
                <CheckCheck size={14} /> Mark all read
              </button>
            )}
          </div>
          <div className="notif-list">
            {items.length === 0 && <div className="notif-empty">You're all caught up.</div>}
            {items.map((n) => (
              <button
                type="button"
                key={n.id}
                className={`notif-item ${n.severity || 'info'}${n.readAt ? '' : ' unread'}`}
                onClick={() => openItem(n)}
              >
                <span className="notif-dot" aria-hidden="true" />
                <span className="notif-text">
                  <span className="notif-title">{n.title}</span>
                  {n.body && <span className="notif-body">{n.body}</span>}
                  <span className="notif-time">{fmtDateTime(n.createdAt)}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
