import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

/**
 * Drop-in replacement for <input type="password"> with a show/hide toggle.
 * All other props pass straight through to the input.
 */
export default function PasswordInput(props) {
  const [visible, setVisible] = useState(false)
  const Icon = visible ? EyeOff : Eye

  return (
    <div className="password-input">
      <input {...props} type={visible ? 'text' : 'password'} />
      <button
        type="button"
        className="password-toggle"
        onClick={() => setVisible(v => !v)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        title={visible ? 'Hide password' : 'Show password'}
      >
        <Icon size={17} strokeWidth={2} />
      </button>
    </div>
  )
}
