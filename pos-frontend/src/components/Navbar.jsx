import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useBranch } from '../context/BranchContext'
import { useCurrency } from '../context/CurrencyContext'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { LogOut, ShoppingBag, GitBranch, Coins, Settings } from 'lucide-react'
import OfflineStatus from './OfflineStatus'
import OfflineQueueModal from './OfflineQueueModal'
import InstallButton from './InstallButton'
import NotificationBell from './NotificationBell'
import AccountSettings from './AccountSettings'

const ROLE_LABELS = {
  ADMIN: 'Administrator',
  BRANCH_MANAGER: 'Branch Manager',
  MANAGER: 'Manager',
  CASHIER: 'Cashier',
}

export function getInitials(fullName) {
  // Default params only apply to `undefined`, not `null` — null would crash on .split
  const s = fullName == null ? '' : String(fullName).trim()
  if (!s) return '?'
  return s.split(/\s+/).map((n) => n[0]).join('').toUpperCase().slice(0, 2) || '?'
}

/**
 * `accountInTabs` means the dashboard's phone tab bar already has a Settings
 * tab, so the avatar chip is hidden on phones to save header space.
 */
export default function Navbar({ extra, accountInTabs = false }) {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const branchCtx = useBranch()
  const { currency, setCurrency, currencies } = useCurrency()
  const [branches, setBranches] = useState([])
  const [queueOpen, setQueueOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const canSelectBranch =
    (user?.role === 'ADMIN' || user?.role === 'BRANCH_MANAGER' || (user?.branchIds && user.branchIds.length > 1)) &&
    branchCtx &&
    branches.length > 0

  useEffect(() => {
    if (user?.role === 'ADMIN') {
      api.get('/branches').then(setBranches).catch(() => {})
    } else if (user?.role === 'BRANCH_MANAGER' || (user?.branchIds && user.branchIds.length > 1)) {
      api.get('/branches?assignedOnly=true').then(setBranches).catch(() => {})
    }
  }, [user?.role, user?.branchIds])

  function handleLogout() { logout(); navigate('/login') }

  return (
    <nav className="navbar">
      <div className="nav-brand">
        <div className="nav-brand-icon">
          <ShoppingBag size={17} color="white" strokeWidth={2.2} />
        </div>
        <span className="nav-brand-label">SalesPro</span>
      </div>

      <div className="nav-links">
        {extra}

        <InstallButton />
        {user && user.role !== 'CASHIER' && <NotificationBell />}
        <OfflineStatus onOpenQueue={() => setQueueOpen(true)} />
        <OfflineQueueModal open={queueOpen} onClose={() => setQueueOpen(false)} />

        {/* Branch selector — Admin or Multi-Branch / Branch Manager */}
        {canSelectBranch && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <GitBranch size={14} color="var(--text-muted)" strokeWidth={2} />
            <select
              value={branchCtx.selectedBranchId ?? ''}
              onChange={e => branchCtx.setSelectedBranchId(e.target.value ? parseInt(e.target.value) : null)}
              style={{ fontSize: 13, padding: '5px 10px', border: '1.5px solid var(--border)', borderRadius: 8, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', cursor: 'pointer' }}
            >
              <option value="">{user?.role === 'ADMIN' ? 'All Branches' : 'All My Branches'}</option>
              {branches.filter(b => b.isActive).map(b => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Coins size={14} color="var(--text-muted)" strokeWidth={2} />
          <select
            value={currency.code}
            onChange={e => setCurrency(e.target.value)}
            style={{ fontSize: 13, padding: '5px 10px', border: '1.5px solid var(--border)', borderRadius: 8, background: 'var(--surface)', color: 'var(--text)', fontFamily: 'inherit', cursor: 'pointer' }}
          >
            {currencies.map(c => (
              <option key={c.code} value={c.code}>{c.symbol} {c.name}</option>
            ))}
          </select>
        </div>

        <button
          type="button"
          className={`nav-user nav-user-btn${accountInTabs ? ' nav-user-btn--tabbed' : ''}`}
          onClick={() => setSettingsOpen(true)}
          title="My settings: password, app install and sign out"
          aria-label="Open my settings"
        >
          <div className="nav-avatar">{getInitials(user?.fullName)}</div>
          <div className="nav-user-info">
            <span className="nav-user-name">{user?.fullName}</span>
            <span className="nav-user-role">{ROLE_LABELS[user?.role] ?? user?.role}</span>
          </div>
          <Settings size={15} strokeWidth={2} color="var(--text-muted)" className="nav-user-gear" />
        </button>
        {settingsOpen && <AccountSettings onClose={() => setSettingsOpen(false)} />}

        <button onClick={handleLogout} className="btn btn-ghost btn-sm nav-signout" title="Sign out" aria-label="Sign out">
          <LogOut size={14} strokeWidth={2.2} /> <span className="nav-signout-label">Sign Out</span>
        </button>
      </div>
    </nav>
  )
}
