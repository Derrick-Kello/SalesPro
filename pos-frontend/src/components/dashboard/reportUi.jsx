/**
 * Shared building blocks for the Reports tab.
 *
 * Every report — sales, warehouse, payments, P&L, users, stock alerts — is laid
 * out the same way the sales report is: sub-tabs across the top, a stats grid of
 * headline figures, a search box, then the body for the active tab. The pieces
 * live here so the reports stay identical instead of drifting apart.
 */

import { matchesSearch } from '../../utils/search'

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

/**
 * How much room a stat card needs. Money grows without bound ("GH₵305945.83"
 * is four times the width of "132"), so rather than clip the figure the card
 * claims extra grid columns and the type steps down.
 *
 * Width is per card, but the type size is shared across the row: a KPI row
 * where every value is set at a different size reads as noise, and the short
 * figures end up shouting louder than the big ones. Both land as data
 * attributes — see .stats-grid / .stat-value in index.css.
 */
const SIZE_STEPS = [
  { max: 7, len: 'sm', span: null },
  { max: 11, len: 'md', span: null },
  { max: 16, len: 'lg', span: '2' },
  { max: Infinity, len: 'xl', span: '3' },
]

const stepFor = (value) => {
  const n = String(value ?? '').length
  return SIZE_STEPS.findIndex((s) => n <= s.max)
}

export function statCardSizing(value, groupValues) {
  const own = SIZE_STEPS[stepFor(value)]
  const groupStep = groupValues?.length
    ? SIZE_STEPS[Math.max(...groupValues.map(stepFor))]
    : own
  return own.span ? { 'data-len': groupStep.len, 'data-span': own.span } : { 'data-len': groupStep.len }
}

/** Headline figures. `tone` maps to the existing stat-card modifiers. */
export function ReportStats({ items, style }) {
  const shown = (items || []).filter(Boolean)
  const values = shown.map((it) => it.value)
  return (
    <div className="stats-grid" style={{ marginBottom: 20, ...style }}>
      {shown.map((it) => (
        <div
          key={it.label}
          className={`stat-card${it.tone ? ` ${it.tone}` : ''}`}
          {...statCardSizing(it.value, values)}
        >
          <div className="stat-label">{it.label}</div>
          <div className="stat-value" style={it.color ? { color: it.color } : undefined}>{it.value}</div>
          {it.sub != null && <div className="stat-sub">{it.sub}</div>}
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
      matchesSearch(q, g.product, g.category) ||
      g.cells.some((c) => c.label.toLowerCase() === q),
  )
}

/** Every typed word must appear in one of the given accessors (see utils/search). */
export function filterRows(rows, search, fields) {
  if (!String(search ?? '').trim()) return rows
  return rows.filter((row) => matchesSearch(search, fields.map((fn) => fn(row))))
}

export const TOTAL_ROW_STYLE = {
  fontWeight: 700,
  borderTop: '2px solid var(--border)',
  background: 'var(--surface2)',
}

const n0 = (n) => Number(n) || 0
const profitColor = (n) => (n0(n) >= 0 ? 'var(--success)' : 'var(--danger)')
const RIGHT = { textAlign: 'right' }

/**
 * Stock value split shared by the branches and warehouse tables: cost price,
 * overhead, their sum, what the stock should sell for, and the gap between.
 */
export const STOCK_VALUE_COLUMN_COUNT = 5

export function StockValueHeaders() {
  return (
    <>
      <th style={RIGHT} title="Quantity × cost price">Cost value</th>
      <th style={RIGHT} title="Quantity × overhead per unit">Overhead</th>
      <th style={RIGHT} title="Cost value + overhead">Stock value</th>
      <th style={RIGHT} title="Quantity × selling price">Est. income</th>
      <th style={RIGHT} title="Estimated income − stock value">Est. profit</th>
    </>
  )
}

export function StockValueCells({ row, fmt }) {
  return (
    <>
      <td style={{ ...RIGHT, color: 'var(--text-muted)' }}>{fmt(n0(row.totalCostPriceValue))}</td>
      <td style={{ ...RIGHT, color: 'var(--text-muted)' }}>{fmt(n0(row.totalOverhead))}</td>
      <td style={{ ...RIGHT, fontWeight: 600 }}>{fmt(n0(row.totalStockValue))}</td>
      <td style={RIGHT}>{fmt(n0(row.totalEstimatedIncome ?? row.totalRetailValue))}</td>
      <td style={{ ...RIGHT, fontWeight: 700, color: profitColor(row.totalEstimatedProfit) }}>
        {fmt(n0(row.totalEstimatedProfit))}
      </td>
    </>
  )
}

export function StockValueTotalCells({ rows, fmt }) {
  const total = (pick) => rows.reduce((acc, r) => acc + n0(pick(r)), 0)
  return (
    <StockValueCells
      fmt={fmt}
      row={{
        totalCostPriceValue: total((r) => r.totalCostPriceValue),
        totalOverhead: total((r) => r.totalOverhead),
        totalStockValue: total((r) => r.totalStockValue),
        totalEstimatedIncome: total((r) => r.totalEstimatedIncome ?? r.totalRetailValue),
        totalEstimatedProfit: total((r) => r.totalEstimatedProfit),
      }}
    />
  )
}

/** One row per product on hand at a single branch or warehouse. */
/**
 * `movementLabel` ("in period" or "all time") adds received, transferred in and
 * sent out columns, for lines that carry them (the warehouse report).
 */
export function StockProductTable({ lines, fmt, movementLabel = null }) {
  const moves = Boolean(movementLabel)
  const totals = lines.reduce(
    (acc, p) => ({
      qty: acc.qty + n0(p.quantity),
      value: acc.value + n0(p.lineCostValue),
      income: acc.income + n0(p.lineEstimatedIncome),
      profit: acc.profit + n0(p.lineEstimatedProfit),
      low: acc.low + (p.isLowStock ? 1 : 0),
      received: acc.received + n0(p.received),
      piecesIn: acc.piecesIn + n0(p.piecesIn),
      piecesOut: acc.piecesOut + n0(p.piecesOut),
    }),
    { qty: 0, value: 0, income: 0, profit: 0, low: 0, received: 0, piecesIn: 0, piecesOut: 0 }
  )
  return (
    <div className="table-container">
      <table className="data-table">
        <thead>
          <tr>
            <th style={{ width: 44, textAlign: 'center' }}>#</th>
            <th>Product</th>
            <th>Category</th>
            <th style={RIGHT}>Qty</th>
            {moves && <th style={RIGHT} title={`Received from suppliers, ${movementLabel}`}>Received</th>}
            {moves && <th style={RIGHT} title={`Arrived by transfer, ${movementLabel}`}>Transferred in</th>}
            {moves && <th style={RIGHT} title={`Sent out by transfer, ${movementLabel}`}>Sent out</th>}
            <th style={RIGHT}>Alert level</th>
            <th style={RIGHT}>Unit CP</th>
            <th style={RIGHT}>Unit Overhead</th>
            <th style={RIGHT}>Unit Total Cost</th>
            <th style={RIGHT}>Unit SP</th>
            <th style={RIGHT}>Unit Profit</th>
            <th style={RIGHT} title="Qty × unit total cost">Stock value</th>
            <th style={RIGHT} title="Qty × unit SP">Est. income</th>
            <th style={RIGHT} title="Qty × unit profit">Est. profit</th>
            <th>Supplier</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {lines.length === 0 && (
            <tr>
              <td colSpan={moves ? 18 : 15} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '24px 0' }}>
                No products match this search.
              </td>
            </tr>
          )}
          {lines.map((p, idx) => (
            <tr key={p.productId}>
              <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
              <td style={{ fontWeight: 600 }}>{p.name}</td>
              <td><span className="badge badge-info">{p.category ?? '—'}</span></td>
              <td style={RIGHT}>{n0(p.quantity)}</td>
              {moves && <td style={RIGHT}>{n0(p.received)}</td>}
              {moves && <td style={RIGHT}>{n0(p.piecesIn)}</td>}
              {moves && <td style={RIGHT}>{n0(p.piecesOut)}</td>}
              <td style={RIGHT}>{n0(p.lowStockAlert)}</td>
              <td style={{ ...RIGHT, color: 'var(--text-muted)' }}>{fmt(n0(p.unitCostPrice))}</td>
              <td style={{ ...RIGHT, color: 'var(--text-muted)' }}>{fmt(n0(p.unitCostPriceExpenses))}</td>
              <td style={{ ...RIGHT, fontWeight: 600 }}>
                {fmt(p.unitTotalCost ?? n0(p.unitCostPrice) + n0(p.unitCostPriceExpenses))}
              </td>
              <td style={RIGHT}>{fmt(n0(p.unitPrice))}</td>
              <td style={{ ...RIGHT, fontWeight: 700, color: profitColor(p.unitProfit) }}>{fmt(n0(p.unitProfit))}</td>
              <td style={{ ...RIGHT, fontWeight: 600 }}>{fmt(n0(p.lineCostValue))}</td>
              <td style={RIGHT}>{fmt(n0(p.lineEstimatedIncome))}</td>
              <td style={{ ...RIGHT, fontWeight: 700, color: profitColor(p.lineEstimatedProfit) }}>
                {fmt(n0(p.lineEstimatedProfit))}
              </td>
              <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{p.supplier || '—'}</td>
              <td>
                <span className={`badge ${p.isLowStock ? 'badge-warning' : 'badge-success'}`}>
                  {p.isLowStock ? 'Low' : 'OK'}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
        {lines.length > 0 && (
          <tfoot>
            <tr style={TOTAL_ROW_STYLE}>
              <td colSpan={3}>Total</td>
              <td style={RIGHT}>{totals.qty}</td>
              {moves && <td style={RIGHT}>{totals.received}</td>}
              {moves && <td style={RIGHT}>{totals.piecesIn}</td>}
              {moves && <td style={RIGHT}>{totals.piecesOut}</td>}
              <td colSpan={6} />
              <td style={RIGHT}>{fmt(totals.value)}</td>
              <td style={RIGHT}>{fmt(totals.income)}</td>
              <td style={{ ...RIGHT, color: profitColor(totals.profit) }}>{fmt(totals.profit)}</td>
              <td />
              <td>{totals.low} low</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}
