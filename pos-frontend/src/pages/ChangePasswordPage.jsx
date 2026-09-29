import { useLocation, useNavigate } from 'react-router-dom'
import { ShoppingBag, KeyRound } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { ChangePassword } from '../components/AccountSettings'

/**
 * First sign-in with a temporary code lands here. The rest of the app stays
 * locked (client and server side) until the user picks their own password.
 */
export default function ChangePasswordPage() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const tempPassword = location.state?.tempPassword || ''

  function done(data) {
    navigate(data.user?.role === 'CASHIER' ? '/cashier' : '/dashboard', { replace: true })
  }

  function signOut() {
    logout()
    navigate('/login', { replace: true })
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div style={{
        width: '100%', maxWidth: 460, background: 'var(--surface)', border: '1px solid var(--border)',
        borderRadius: 16, padding: 28, boxShadow: 'var(--shadow-lg)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
          <div className="nav-brand-icon"><ShoppingBag size={17} color="white" strokeWidth={2.2} /></div>
          <span className="nav-brand-label">SalesPro</span>
        </div>

        <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 20, margin: '0 0 6px' }}>
          <KeyRound size={20} strokeWidth={2} /> Set your password
        </h2>
        <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--text-muted)' }}>
          Welcome, {user?.fullName}.
        </p>

        <ChangePassword
          initialCurrent={tempPassword}
          currentLabel="Temporary password"
          intro="You signed in with a temporary password. Choose your own password to continue. You will use it every time you sign in from now on."
          submitLabel="Save and continue"
          onChanged={done}
        />

        <button type="button" className="btn btn-ghost btn-sm" onClick={signOut} style={{ marginTop: 16 }}>
          Sign out
        </button>
      </div>
    </div>
  )
}
