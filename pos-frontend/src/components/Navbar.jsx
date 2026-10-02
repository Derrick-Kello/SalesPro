import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useBranch } from '../context/BranchContext'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { LogOut, ShoppingBag, GitBranch, Settings } from 'lucide-react'
import OfflineStatus from './OfflineStatus'
import OfflineQueueModal from './OfflineQueueModal'
import InstallButton from './InstallButton'
import NotificationBell from './NotificationBell'
import AccountSettings from './AccountSettings'
import { useMediaQuery, PHONE_QUERY } from '../hooks/useMediaQuery'

export const ROLE_LABELS = {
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
 * Where the signed-in user's account lives on a phone:
 *  - "header": the avatar in the header pill opens My settings (default)
 *  - "tabs":   the dashboard tab bar has a Settings tab, so no header avatar
 *  - "drawer": the sidebar drawer holds the account row, so the header avatar
 *              is shown for identity only and can't be pressed
 * On larger screens the avatar chip always opens My settings.
 */
export default function Navbar({ extra, accountPlacement = 'header' }) {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const branchCtx = useBranch()
  const isPhone = useMediaQuery(PHONE_QUERY)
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

  const showAvatar = !(isPhone && accountPlacement === 'tabs')
  const avatarStatic = isPhone && accountPlacement === 'drawer'
  const avatar = <div className="nav-avatar">{getInitials(user?.fullName)}</div>

  return (
    <nav className="navbar">
      <div className="nav-start">
        {extra}
        <div className="nav-brand">
          <div className="nav-brand-icon">
            <ShoppingBag size={17} color="white" strokeWidth={2.2} />
          </div>
          <span className="nav-brand-label">SalesPro</span>
        </div>
      </div>

      <div className="nav-center">
        {/* Branch selector: Admin or Multi-Branch / Branch Manager */}
        {canSelectBranch && (
          <label className="nav-branch">
            <GitBranch size={14} strokeWidth={2} aria-hidden="true" />
            <select
              value={branchCtx.selectedBranchId ?? ''}
              onChange={e => branchCtx.setSelectedBranchId(e.target.value ? parseInt(e.target.value) : null)}
              aria-label="Branch"
            >
              <option value="">{user?.role === 'ADMIN' ? 'All Branches' : 'All My Branches'}</option>
              {branches.filter(b => b.isActive).map(b => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="nav-links">
        <InstallButton />

        <div className="nav-cluster">
          <OfflineStatus onOpenQueue={() => setQueueOpen(true)} />
          {user && user.role !== 'CASHIER' && <NotificationBell />}

          {showAvatar && (avatarStatic ? (
            <span className="nav-user nav-user-static" title={user?.fullName}>{avatar}</span>
          ) : (
            <button
              type="button"
              className="nav-user nav-user-btn"
              onClick={() => setSettingsOpen(true)}
              title="My settings: password, currency, app install and sign out"
              aria-label="Open my settings"
            >
              {avatar}
              <div className="nav-user-info">
                <span className="nav-user-name">{user?.fullName}</span>
                <span className="nav-user-role">{ROLE_LABELS[user?.role] ?? user?.role}</span>
              </div>
              <Settings size={15} strokeWidth={2} color="var(--text-muted)" className="nav-user-gear" />
            </button>
          ))}
        </div>

        <OfflineQueueModal open={queueOpen} onClose={() => setQueueOpen(false)} />
        {settingsOpen && <AccountSettings onClose={() => setSettingsOpen(false)} />}

        <button onClick={handleLogout} className="btn btn-ghost btn-sm nav-signout" title="Sign out" aria-label="Sign out">
          <LogOut size={14} strokeWidth={2.2} /> <span className="nav-signout-label">Sign Out</span>
        </button>
      </div>
    </nav>
  )
}
