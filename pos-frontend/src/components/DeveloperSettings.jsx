import { useState } from 'react'
import { Check } from 'lucide-react'
import { SERVERS, getServerOverride, setServerOverride, currentServer } from '../api/client'
import { setDevMode } from '../utils/devMode'

const OPTIONS = [
  { key: null,       label: 'Automatic', meta: 'Primary, then fallback if it is down' },
  { key: 'primary',  label: 'Primary only' },
  { key: 'fallback', label: 'Fallback only' },
]

function hostOf(base) {
  if (!base) return 'Not configured'
  try { return new URL(base, window.location.origin).host } catch { return base }
}

/**
 * Developer tab in My settings, shown only in developer mode. Pins this
 * device to one backend server and checks whether each one is up.
 */
export default function DeveloperSettings({ onExit }) {
  const [override, setOverride] = useState(getServerOverride)
  const [health, setHealth] = useState({})

  function choose(key) {
    setServerOverride(key)
    setOverride(key)
  }

  async function checkServers() {
    for (const key of ['primary', 'fallback']) {
      const base = SERVERS[key]
      if (!base) continue
      setHealth(h => ({ ...h, [key]: 'Checking...' }))
      const started = performance.now()
      try {
        const res = await fetch(`${base}/health`, { cache: 'no-store' })
        const ms = Math.round(performance.now() - started)
        setHealth(h => ({ ...h, [key]: res.ok ? `Up, ${ms} ms` : `Error ${res.status}` }))
      } catch {
        setHealth(h => ({ ...h, [key]: 'Unreachable' }))
      }
    }
  }

  function exit() {
    setDevMode(false)
    onExit()
  }

  return (
    <div>
      <p style={{ fontSize: 13.5, color: 'var(--text-muted)', margin: '0 0 14px', lineHeight: 1.55 }}>
        Choose which backend this device talks to. Requests are going to the{' '}
        <strong>{currentServer()}</strong> server right now.
      </p>

      <ul className="choice-list" role="radiogroup" aria-label="Backend server">
        {OPTIONS.map(({ key, label, meta }) => {
          const selected = key === override
          const disabled = key === 'fallback' && !SERVERS.fallback
          return (
            <li key={label}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                className={selected ? 'selected' : ''}
                disabled={disabled}
                onClick={() => choose(key)}
              >
                <span className="choice-label">{label}</span>
                <span className="choice-meta">{meta ?? hostOf(SERVERS[key])}</span>
                {selected && <Check size={16} strokeWidth={2.6} className="choice-check" />}
              </button>
            </li>
          )
        })}
      </ul>

      <div style={{ marginTop: 20, fontSize: 13.5 }}>
        {['primary', 'fallback'].map(key => (
          <div key={key} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0' }}>
            <span style={{ color: 'var(--text-muted)' }}>{hostOf(SERVERS[key])}</span>
            <span>{health[key] ?? ''}</span>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-ghost" onClick={checkServers}>Check servers</button>
        <button type="button" className="btn btn-ghost" onClick={exit}>Turn off developer mode</button>
      </div>
    </div>
  )
}
