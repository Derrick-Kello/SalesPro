import { Check } from 'lucide-react'
import { useCurrency } from '../context/CurrencyContext'

/**
 * Display currency for this device. Lives in My settings and the Settings
 * page rather than the header, since it is rarely changed.
 */
export default function CurrencyPicker() {
  const { currency, setCurrency, currencies } = useCurrency()
  return (
    <div>
      <p style={{ fontSize: 13.5, color: 'var(--text-muted)', margin: '0 0 14px', lineHeight: 1.55 }}>
        Prices and totals on this device are shown in this currency.
      </p>
      <ul className="choice-list" role="radiogroup" aria-label="Display currency">
        {currencies.map((c) => {
          const selected = c.code === currency.code
          return (
            <li key={c.code}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                className={selected ? 'selected' : ''}
                onClick={() => setCurrency(c.code)}
              >
                <span className="choice-symbol">{c.symbol}</span>
                <span className="choice-label">{c.name}</span>
                <span className="choice-meta">{c.code}</span>
                {selected && <Check size={16} strokeWidth={2.6} className="choice-check" />}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
