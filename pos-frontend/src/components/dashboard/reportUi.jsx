/**
 * Shared building blocks for the Reports tab.
 *
 * Every report — sales, warehouse, payments, P&L, users, stock alerts — is laid
 * out the same way the sales report is: sub-tabs across the top, a stats grid of
 * headline figures, a search box, then the body for the active tab. The pieces
 * live here so the reports stay identical instead of drifting apart.
 */

export const pieces = (n) => `${Number(n) || 0} ${(Number(n) || 0) === 1 ? 'pc' : 'pcs'}`

/** Sub-tab strip. A single tab is no choice at all, so nothing renders. */
export function ReportTabs({ tabs, value, onChange }) {
  const visible = (tabs || []).filter(Boolean)
  if (visible.length < 2) return null
  return (
    <div className="history-sub-tabs" style={{ flexWrap: 'wrap' }}>
      {visible.map((t) => (
        <button
          key={t.id}
          type="button"
          className={`history-sub-tab${value === t.id ? ' active' : ''}`}
          onClick={() => onChange(t.id)}
        >
          {t.label}{t.count == null ? '' : ` (${t.count})`}
        </button>
      ))}
    </div>
  )
}

/** Headline figures. `tone` maps to the existing stat-card modifiers. */
export function ReportStats({ items, style }) {
  return (
    <div className="stats-grid" style={{ marginBottom: 20, ...style }}>
      {(items || []).filter(Boolean).map((it) => (
        <div key={it.label} className={`stat-card${it.tone ? ` ${it.tone}` : ''}`}>
          <div className="stat-label">{it.label}</div>
          <div className="stat-value" style={it.color ? { color: it.color } : undefined}>{it.value}</div>
          {it.sub != null && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>{it.sub}</div>
          )}
        </div>
      ))}
    </div>
  )
}

export function ReportSearch({ value, onChange, placeholder }) {
  return (
    <div className="search-bar" style={{ marginBottom: 12 }}>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        style={{ width: '100%' }}
      />
    </div>
  )
}

export function ReportEmpty({ children, compact = false }) {
  return (
    <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: compact ? '24px 0' : '32px 0' }}>
      {children}
    </p>
  )
}

/** The size x quantity blocks the client signs off on. */
export function SizeGrids({ groups, subtitle }) {
  return (
    <div className="size-groups">
      {(groups || []).map((g) => (
        <div className="size-group" key={g.key}>
          <div className="size-group-title">{g.product}</div>
          <div className="size-group-sub">{subtitle ? subtitle(g) : null}</div>
          <div className="size-group-scroll">
            <table className="size-grid">
              <thead>
                <tr>
                  <th>Size</th>
                  {g.cells.map((c) => <th key={c.label}>{c.label}</th>)}
                  <th className="size-total">Total</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Qty</th>
                  {g.cells.map((c) => <td key={c.label}>{c.quantity}</td>)}
                  <td className="size-total">{g.totalQuantity}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  )
}

/** Match a search box against product name, category or an exact size label. */
export function filterSizeGroups(groups, search) {
  const q = String(search ?? '').trim().toLowerCase()
  if (!q) return groups
  return groups.filter(
    (g) =>
      g.product.toLowerCase().includes(q) ||
      String(g.category ?? '').toLowerCase().includes(q) ||
      g.cells.some((c) => c.label.toLowerCase() === q),
  )
}

/** Substring match over the given accessors. */
export function filterRows(rows, search, fields) {
  const q = String(search ?? '').trim().toLowerCase()
  if (!q) return rows
  return rows.filter((row) => fields.some((fn) => String(fn(row) ?? '').toLowerCase().includes(q)))
}

export const TOTAL_ROW_STYLE = {
  fontWeight: 700,
  borderTop: '2px solid var(--border)',
  background: 'var(--surface2)',
}
