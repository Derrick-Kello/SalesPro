import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { KeyRound, Download, Check, LogOut, Coins, Wrench } from 'lucide-react'
import Modal from './Modal'
import PasswordInput from './PasswordInput'
import InstallGuide from './InstallGuide'
import CurrencyPicker from './CurrencyPicker'
import DeveloperSettings from './DeveloperSettings'
import { SaveBtn } from './LoadingRow'
import { api } from '../api/client'
import { useAuth } from '../context/AuthContext'
import { isDevMode } from '../utils/devMode'

const TABS = [
  { key: 'password', label: 'Change password', icon: KeyRound },
  { key: 'currency', label: 'Currency',        icon: Coins },
  { key: 'install',  label: 'Install app',     icon: Download },
]
const DEV_TAB = { key: 'developer', label: 'Developer', icon: Wrench }

const EMPTY = { currentPassword: '', newPassword: '', confirmPassword: '' }

/**
 * Personal settings every signed-in user can reach from the navbar avatar
 * (or the phone tab bar), whatever their role: change their own password,
 * pick the display currency, see how to install the app, and sign out. On phones the header has no
 * sign-out button, so this sheet is where it lives.
 */
export default function AccountSettings({ onClose }) {
  const [tab, setTab] = useState('password')
  const [devMode, setDevModeOn] = useState(isDevMode)
  const tabs = devMode ? [...TABS, DEV_TAB] : TABS
  const { logout } = useAuth()
  const navigate = useNavigate()

  function handleLogout() { logout(); navigate('/login') }

  const footer = (
    <button type="button" className="btn btn-ghost account-signout" onClick={handleLogout}>
      <LogOut size={15} strokeWidth={2.2} /> Sign out
    </button>
  )

  return (
    <Modal title="My settings" onClose={onClose} size="lg" footer={footer}>
      <div style={{ display: 'flex', gap: 4, borderBottom: '1.5px solid var(--border)', marginBottom: 20, overflowX: 'auto' }}>
        {tabs.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '9px 14px', fontSize: 13.5, fontWeight: 600, fontFamily: 'inherit',
              border: 'none', background: 'none', cursor: 'pointer',
              color: tab === key ? 'var(--primary)' : 'var(--text-muted)',
              borderBottom: `2px solid ${tab === key ? 'var(--primary)' : 'transparent'}`,
              marginBottom: -1.5, whiteSpace: 'nowrap', flexShrink: 0,
            }}
          >
            <Icon size={15} strokeWidth={2} /> {label}
          </button>
        ))}
      </div>

      {tab === 'password' && <ChangePassword />}
      {tab === 'currency' && <CurrencyPicker />}
      {tab === 'install' && <InstallGuide />}
      {tab === 'developer' && devMode && (
        <DeveloperSettings onExit={() => { setDevModeOn(false); setTab('password') }} />
      )}
    </Modal>
  )
}

export function ChangePassword({ initialCurrent = '', currentLabel = 'Current password', intro, submitLabel = 'Update password', onChanged }) {
  const { login } = useAuth()
  const [form, setForm] = useState({ ...EMPTY, currentPassword: initialCurrent })
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [saving, setSaving] = useState(false)

  function set(field) {
    return e => {
      setForm(f => ({ ...f, [field]: e.target.value }))
      setDone(false)
    }
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    if (form.newPassword.length < 6) {
      setError('New password must be at least 6 characters.')
      return
    }
    if (form.newPassword !== form.confirmPassword) {
      setError('The new passwords do not match.')
      return
    }
    setSaving(true)
    try {
      const data = await api.post('/auth/change-password', {
        currentPassword: form.currentPassword,
        newPassword: form.newPassword,
      })
      // The server issues a fresh token once the password is changed.
      if (data.token) login(data)
      setForm(EMPTY)
      setDone(true)
      onChanged?.(data)
    } catch (err) {
      setError(err.message || 'Could not change password.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} style={{ maxWidth: 420 }}>
      <p style={{ fontSize: 13.5, color: 'var(--text-muted)', margin: '0 0 18px', lineHeight: 1.55 }}>
        {intro ?? 'Enter your current password, then choose a new one. You will use the new password the next time you sign in.'}
      </p>

      <div className="form-group">
        <label>{currentLabel}</label>
        <PasswordInput value={form.currentPassword} onChange={set('currentPassword')} autoComplete="current-password" required />
      </div>
      <div className="form-group">
        <label>New password</label>
        <PasswordInput value={form.newPassword} onChange={set('newPassword')} autoComplete="new-password" placeholder="At least 6 characters" required />
      </div>
      <div className="form-group">
        <label>Confirm new password</label>
        <PasswordInput value={form.confirmPassword} onChange={set('confirmPassword')} autoComplete="new-password" required />
      </div>

      {error && <div className="error-message">{error}</div>}
      {done && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, padding: '10px 12px',
          borderRadius: 10, border: '1px solid var(--success)', background: 'var(--success-light)', fontSize: 13.5,
        }}>
          <Check size={16} strokeWidth={2.4} style={{ color: 'var(--success)' }} />
          Password updated.
        </div>
      )}

      <SaveBtn type="submit" loading={saving}>{submitLabel}</SaveBtn>
    </form>
  )
}
