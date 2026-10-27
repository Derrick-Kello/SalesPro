// Pieces shared by the branch dashboard and the commission details page.
import { useCurrency } from '../../context/CurrencyContext'

export const num = (n) => Number(n) || 0

export const thisMonth = () => new Date().toISOString().slice(0, 7)
export function shiftMonth(m, delta) {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1 + delta, 1)).toISOString().slice(0, 7)
}
export function monthLabel(m, month = 'long') {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString(undefined, { month, year: 'numeric', timeZone: 'UTC' })
}

/** A thin bar filled to `value` percent. Past 100 it stays full. */
export function ProgressBar({ value, color = 'var(--primary)' }) {
  const width = Math.max(0, Math.min(100, num(value)))
  return (
    <div style={{ height: 8, borderRadius: 999, background: 'var(--border)', overflow: 'hidden' }}>
      <div style={{ width: `${width}%`, height: '100%', background: color, borderRadius: 999 }} />
    </div>
  )
}

export const progressColor = (p) => (p == null ? 'var(--border2)' : p >= 100 ? 'var(--success)' : p >= 50 ? 'var(--primary)' : 'var(--warning)')

/** Whole currency units for secondary figures, so tiles stay short on phones. */
export function useShortMoney() {
  const { currency } = useCurrency()
  return (n) => `${currency.symbol}${Math.round(num(n)).toLocaleString('en-US')}`
}

/** One person's commission page. */
export const commissionDetailsPath = (userId, month) => `/dashboard/commission/${userId}?month=${month}`

/** "20,000 – 39,999.99 · 1%" lines, so the admin sees each band's range. */
export function tierRanges(tiers) {
  const n = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })
  return tiers.map((t, i) => {
    const next = tiers[i + 1]
    return { ...t, range: next ? `${n(t.from)} – ${n(next.from - 0.01)}` : `${n(t.from)} and above` }
  })
}

export const roleLabel = (role) => role.replace(/_/g, ' ').toLowerCase()

/** The way to the next tier in one line. */
export function nextTierText(c, short) {
  if (!c.tiers?.length) return 'No commission for this role'
  if (c.topTier) return `Top tier: ${c.rate}% on every sale`
  return `${short(c.remaining)} more to reach ${c.nextRate}% at ${short(c.nextFrom)}`
}

/**
 * One primary branch's commission for a person: what it earned, its tier and
 * the way to the next one. Every sale in the branch counts, whoever made it.
 * `detailed` adds the branch's sales target and who made its sales.
 */
function BranchCommissionBlock({ b, fmt, short, detailed, showMain }) {
  const color = b.topTier ? 'var(--success)' : progressColor(b.tiers?.length ? b.progress : null)
  return (
    <div className="card bd-tile cm-block">
      <div className="bd-tile-head">
        <span className="bd-tile-label" title={b.branchName || 'No branch'}>
          {b.branchName || 'No branch'}
          {showMain && b.isMain && <span className="cm-tag">Main</span>}
        </span>
        <span className="bd-tile-aside">{b.qualified ? `${b.rate}% tier` : b.tiers?.length ? `Starts at ${short(b.target)}` : ''}</span>
      </div>
      <div className="bd-tile-value" style={b.qualified ? { color: 'var(--success)' } : undefined}>{fmt(b.earned)}</div>
      <div className="bd-tile-sub">
        Branch sold {short(b.sales)} · {b.transactions} {b.transactions === 1 ? 'sale' : 'sales'}
        {!detailed && b.ownSales > 0 && <> · own {short(b.ownSales)}</>}
      </div>
      <ProgressBar value={b.tiers?.length ? b.progress : 0} color={color} />
      <div className="bd-tile-hint">{nextTierText(b, short)}</div>
      {detailed && (
        <div className="cm-block-foot">
          <div>
            <span>Branch sales target</span>
            <strong>
              {b.branchSalesTarget > 0 ? `${short(b.branchSalesTarget)} · ${num(b.targetProgress).toFixed(0)}% there` : 'Not set'}
            </strong>
          </div>
          <div>
            <span>Sold by them</span>
            <strong>{short(b.ownSales)}{b.ownShare != null && ` · ${num(b.ownShare).toFixed(0)}%`}</strong>
          </div>
          <div>
            <span>Sold by others</span>
            <strong>{short(b.othersSales)}</strong>
          </div>
        </div>
      )}
    </div>
  )
}

/** A person's primary branches side by side, each on its own tier. */
export function BranchCommissionBlocks({ branches, fmt, short, detailed = false }) {
  return (
    <div className="cm-blocks">
      {branches.map((b) => (
        <BranchCommissionBlock key={b.branchId ?? 'none'} b={b} fmt={fmt} short={short} detailed={detailed} showMain={branches.length > 1} />
      ))}
    </div>
  )
}
