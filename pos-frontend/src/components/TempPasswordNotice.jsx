import { useState } from 'react'
import { Copy, Check } from 'lucide-react'
import Modal from './Modal'

/**
 * Shows the one-time login code the server generated for a new or reset user.
 * The code is never shown again, so the admin has to pass it on from here.
 */
export default function TempPasswordNotice({ user, onClose }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(user.tempPassword)
      setCopied(true)
    } catch {
      // Clipboard can be blocked; the code is on screen to copy by hand.
    }
  }

  return (
    <Modal
      title="Login details"
      onClose={onClose}
      footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}
    >
      <p style={{ margin: '0 0 16px', fontSize: 13.5, color: 'var(--text-muted)', lineHeight: 1.55 }}>
        Give these to <strong style={{ color: 'var(--text)' }}>{user.fullName}</strong>. When they sign
        in with this code they will be asked to choose their own password. This code will not be
        shown again.
      </p>

      <div style={{ display: 'grid', gap: 10, marginBottom: 6 }}>
        <Row label="Username" value={user.username} />
        <Row
          label="Temporary password"
          value={user.tempPassword}
          action={
            <button type="button" className="btn btn-outline btn-sm" onClick={copy}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {copied ? <Check size={14} strokeWidth={2.4} /> : <Copy size={14} strokeWidth={2} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          }
        />
      </div>
    </Modal>
  )
}

function Row({ label, value, action }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
      padding: '10px 14px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface2)',
    }}>
      <div>
        <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-muted)' }}>{label}</div>
        <div style={{ fontFamily: 'monospace', fontSize: 18, fontWeight: 700, letterSpacing: '0.08em' }}>{value}</div>
      </div>
      {action}
    </div>
  )
}
