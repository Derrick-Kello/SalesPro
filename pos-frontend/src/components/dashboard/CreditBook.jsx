import { useEffect, useMemo, useState } from 'react'
import { FileDown, FileText, Eye } from 'lucide-react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import Modal from '../Modal'
import { LoadingRow } from '../LoadingRow'
import DateRangeFilter from '../DateRangeFilter'
import { ReportStats, ReportSearch } from './reportUi'
import { useBranch } from '../../context/BranchContext'
import { useCurrency } from '../../context/CurrencyContext'
import { useAlert } from '../../context/AlertContext'
import { useAuth } from '../../context/AuthContext'
import { usePermissions } from '../../context/PermissionContext'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { fmtDate, fmtDateTime } from '../../utils/dateFormat'
import { matchesSearch } from '../../utils/search'
import { makeMoney, downloadReportCsv, downloadReportPdf } from '../../utils/reportExport'

const METHODS = [['CASH', 'Cash'], ['MOBILE_MONEY', 'Mobile money'], ['CARD', 'Card']]
// Cost per unit, the same way the P&L counts it. Undefined when the viewer may not see cost.
const unitCost = (i) => (i.product?.costPrice == null ? undefined : (i.product.costPrice || 0) + (i.product.costPriceExpenses || 0))
const itemName = (i) => `${i.product?.name ?? `Product #${i.productId}`}${i.tag?.name ? ` (${i.tag.name})` : ''}`

/**
 * The partially paid book: items customers took on credit, what they paid
 * toward them and what they still owe. Items paid for in full leave this book
 * and count as sales on the day they were paid.
 */
export default function CreditBook() {
  const { selectedBranchId } = useBranch()
  const { fmt, currency } = useCurrency()
  const { showError, showSuccess } = useAlert()
  const { user } = useAuth()
  const { can } = usePermissions()
  const [sales, setSales] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [branches, setBranches] = useState([])
  const [branchId, setBranchId] = useState(selectedBranchId ? String(selectedBranchId) : '')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [openKey, setOpenKey] = useState(null)
  const [paying, setPaying] = useState(null) // credit sale being paid
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('CASH')
  const [saving, setSaving] = useState(false)

  async function load(silent) {
    if (!silent) setLoading(true)
    try {
      const qs = branchId ? `?branchId=${branchId}` : ''
      setSales(await api.get(`/sales/credit-book${qs}`))
    } catch (e) {
      showError(e.message || 'Could not load partially paid sales')
    } finally {
      if (!silent) setLoading(false)
    }
  }
  useEffect(() => { load() }, [branchId])
  useEffect(() => { setBranchId(selectedBranchId ? String(selectedBranchId) : '') }, [selectedBranchId])
  useEffect(() => {
    api.get('/branches?assignedOnly=true').then((b) => setBranches(Array.isArray(b) ? b : [])).catch(() => {})
  }, [])
  useTabRefresh('sales-credit', () => load(true))

  const customers = useMemo(() => {
    // Dates filter on the day the goods went out on credit.
    const from = startDate ? new Date(`${startDate}T00:00:00`) : null
    const to = endDate ? new Date(`${endDate}T23:59:59.999`) : null
    const map = new Map()
    for (const s of sales) {
      const at = new Date(s.openedAt)
      if ((from && at < from) || (to && at > to)) continue
      const key = s.customerId ?? 'none'
      if (!map.has(key)) {
        map.set(key, { key, customer: s.customer, sales: [], branches: new Set(), items: 0, deposit: 0, owed: 0, since: s.openedAt, lastPaid: null })
      }
      const c = map.get(key)
      c.sales.push(s)
      if (s.branch?.name) c.branches.add(s.branch.name)
      c.items += s.saleItems.reduce((n, i) => n + i.quantity, 0)
      c.deposit += s.paidToDate || 0
      c.owed += s.balanceDue || 0
      if (new Date(s.openedAt) < new Date(c.since)) c.since = s.openedAt
      const last = s.creditPayments?.at(-1)?.createdAt
      if (last && (!c.lastPaid || new Date(last) > new Date(c.lastPaid))) c.lastPaid = last
    }
    return [...map.values()].sort((a, b) => b.owed - a.owed)
  }, [sales, startDate, endDate])

  const shown = useMemo(() => {
    const q = search.trim()
    if (!q) return customers
    return customers.filter((c) => matchesSearch(q, [
      c.customer?.name, c.customer?.phone, [...c.branches].join(' '),
      c.sales.flatMap((s) => s.saleItems.map(itemName)).join(' '),
    ]))
  }, [customers, search])

  const open = customers.find((c) => c.key === openKey)
  const totalOwed = shown.reduce((n, c) => n + c.owed, 0)
  const shownSales = shown.flatMap((c) => c.sales)
  const shownItems = shownSales.flatMap((s) => s.saleItems)
  const totals = {
    value: shownSales.reduce((n, s) => n + (s.grandTotal || 0), 0),
    deposit: shown.reduce((n, c) => n + c.deposit, 0),
    items: shown.reduce((n, c) => n + c.items, 0),
    // Null when cost is hidden from this viewer.
    cost: shownItems.some((i) => unitCost(i) === undefined)
      ? null
      : shownItems.reduce((n, i) => n + i.quantity * unitCost(i), 0),
  }
  const profit = totals.cost == null ? null : totals.value - totals.cost
  const branchName = branches.find((b) => String(b.id) === branchId)?.name
  const period = startDate || endDate
    ? `${startDate ? fmtDate(startDate) : 'the start'} to ${endDate ? fmtDate(endDate) : 'today'}`
    : 'All dates'
  const stats = [
    { label: 'Owed', value: fmt(totalOwed), sub: `${shown.length} customer(s), ${shownSales.length} sale(s)`, tone: 'warning' },
    { label: 'Deposits held', value: fmt(totals.deposit), sub: 'Paid, not yet enough for a whole item' },
    { label: 'Value on credit', value: fmt(totals.value), sub: `${totals.items} item(s)` },
    totals.cost != null && { label: 'Estimated cost', value: fmt(totals.cost), sub: 'Cost price plus cost expenses' },
    profit != null && {
      label: 'Profit once settled',
      value: fmt(profit),
      sub: totals.value > 0 ? `${((profit / totals.value) * 100).toFixed(1)}% margin, estimated` : 'Estimated',
      tone: profit >= 0 ? 'success' : undefined,
    },
  ]

  async function recordPayment() {
    const n = parseFloat(amount)
    if (!(n > 0)) { showError('Enter an amount greater than zero'); return }
    if (n > (paying.balanceDue ?? 0) + 0.009) { showError(`That is more than the ${fmt(paying.balanceDue)} owed`); return }
    setSaving(true)
    try {
      const res = await api.patch(`/sales/${paying.id}/payment`, { additionalAmountPaid: n, paymentMethod: method })
      if (res.status === 'COMPLETED') showSuccess('Paid in full. The items now count in today\'s sales.')
      else if (res.paidSale) showSuccess(`${res.paidSale.saleItems.length} item(s) paid for and added to today's sales as sale #${res.paidSale.id}.`)
      else showSuccess('Payment held as a deposit. It does not cover a whole item yet.')
      setPaying(null)
      setAmount('')
      await load(true)
    } catch (e) {
      showError(e.message || 'Could not record payment')
    } finally {
      setSaving(false)
    }
  }

  function exportBook(format) {
    const money = makeMoney(currency?.code)
    const model = {
      title: 'Partially paid',
      filename: 'partially-paid',
      meta: [
        `Opened: ${period}`,
        `Branch: ${branchName ?? 'All'}`,
        search.trim() && `Search: ${search.trim()}`,
        `Amounts in ${currency?.code || ''}`.trim(),
        `Exported by: ${user?.fullName || user?.username || '—'}`,
      ].filter(Boolean),
      sections: [
        {
          kind: 'stats',
          title: 'Summary',
          items: stats.filter(Boolean).map((st) => ({ label: st.label, value: st.value })),
        },
        {
          kind: 'table',
          title: 'Customers',
          columns: ['Customer', 'Phone', 'Branch', 'Open sales', 'Items', 'Deposit', 'Owed', 'Since'],
          align: ['left', 'left', 'left', 'right', 'right', 'right', 'right', 'left'],
          rows: shown.map((c) => [
            c.customer?.name ?? 'No customer', c.customer?.phone ?? '', [...c.branches].join(', '),
            c.sales.length, c.items, money(c.deposit), money(c.owed), fmtDateTime(c.since),
          ]),
          footer: ['Total', '', '', '', '', money(shown.reduce((n, c) => n + c.deposit, 0)), money(totalOwed), ''],
        },
        {
          kind: 'table',
          title: 'Items on credit',
          columns: ['Customer', 'Sale', 'Item', 'Qty', 'Value'],
          align: ['left', 'left', 'left', 'right', 'right'],
          rows: shown.flatMap((c) => c.sales.flatMap((s) => s.saleItems.map((i) => [
            c.customer?.name ?? 'No customer', `#${s.id}`, itemName(i), i.quantity, money(i.subtotal),
          ]))),
        },
      ],
    }
    if (format === 'csv') downloadReportCsv(model)
    else downloadReportPdf(model)
  }

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>Partially paid</h2><RefreshButton onRefresh={() => load(true)} /></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {['csv', 'pdf'].map((f) => (
            <button key={f} type="button" className="btn btn-outline" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              disabled={loading || !shown.length} onClick={() => exportBook(f)}>
              {f === 'csv' ? <FileDown size={15} strokeWidth={2} /> : <FileText size={15} strokeWidth={2} />} {f.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 12px' }}>
        Items taken on credit. Once money covers an item in full, it leaves this list and counts in that day's sales.
      </p>

      <div className="date-filters" style={{ marginBottom: 16, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {branches.length > 1 && (
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)} style={{ minWidth: 160 }} aria-label="Branch">
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        <DateRangeFilter
          startDate={startDate}
          endDate={endDate}
          onStartChange={setStartDate}
          onEndChange={setEndDate}
          onChange={(st, en) => { setStartDate(st); setEndDate(en) }}
        />
      </div>

      {!loading && <ReportStats items={stats} />}

      <ReportSearch value={search} onChange={setSearch} placeholder="Search customer, phone or item" />

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th>Customer</th>
              <th>Branch</th>
              <th style={{ textAlign: 'right' }}>Open sales</th>
              <th style={{ textAlign: 'right' }}>Items</th>
              <th style={{ textAlign: 'right' }}>Deposit</th>
              <th style={{ textAlign: 'right' }}>Owed</th>
              <th>Since</th>
              <th>Last payment</th>
              <th style={{ width: 48 }}></th>
            </tr>
          </thead>
          <tbody>
            {loading && <LoadingRow cols={9} />}
            {!loading && !shown.length && (
              <tr><td colSpan={9} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 16px' }}>No one owes anything for these filters.</td></tr>
            )}
            {!loading && shown.map((c) => (
              <tr key={c.key} onClick={() => setOpenKey(c.key)} style={{ cursor: 'pointer' }}>
                <td>
                  <div style={{ fontWeight: 600 }}>{c.customer?.name ?? 'No customer'}</div>
                  {c.customer?.phone && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>{c.customer.phone}</div>}
                </td>
                <td>{[...c.branches].join(', ') || '—'}</td>
                <td style={{ textAlign: 'right' }}>{c.sales.length}</td>
                <td style={{ textAlign: 'right' }}>{c.items}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--text-muted)' }}>{fmt(c.deposit)}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <span className="badge badge-warning" style={{ fontWeight: 700 }}>{fmt(c.owed)}</span>
                </td>
                <td style={{ whiteSpace: 'nowrap', color: 'var(--text-muted)' }}>{fmtDateTime(c.since)}</td>
                <td style={{ whiteSpace: 'nowrap', color: 'var(--text-muted)' }}>{c.lastPaid ? fmtDateTime(c.lastPaid) : '—'}</td>
                <td>
                  <button className="icon-btn" title="View items and payments" aria-label={`View ${c.customer?.name ?? 'customer'}'s items and payments`}
                    onClick={(e) => { e.stopPropagation(); setOpenKey(c.key) }}>
                    <Eye size={15} strokeWidth={2} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
          {!loading && shown.length > 0 && (
            <tfoot>
              <tr style={{ background: 'var(--surface2)', fontWeight: 700 }}>
                <td colSpan={3} style={{ padding: '12px 16px' }}>Total, {shown.length} customer(s)</td>
                <td style={{ textAlign: 'right', padding: '12px 16px' }}>{totals.items}</td>
                <td style={{ textAlign: 'right', padding: '12px 16px', whiteSpace: 'nowrap' }}>{fmt(totals.deposit)}</td>
                <td style={{ textAlign: 'right', padding: '12px 16px', whiteSpace: 'nowrap' }}>{fmt(totalOwed)}</td>
                <td colSpan={3}></td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {open && !paying && (
        <Modal size="lg" title={`${open.customer?.name ?? 'No customer'}, owes ${fmt(open.owed)}`} onClose={() => setOpenKey(null)}
          footer={<button className="btn btn-primary" onClick={() => setOpenKey(null)}>Close</button>}>
          {open.customer?.phone && <p className="modal-subtitle">{open.customer.phone}</p>}
          {open.sales.map((s) => (
            <div key={s.id} style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 16, marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div>
                  <strong style={{ fontSize: 15 }}>Sale #{s.id}</strong>
                  <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>
                    {fmtDateTime(s.openedAt)}{s.branch?.name ? ` · ${s.branch.name}` : ''}{s.user?.fullName ? ` · by ${s.user.fullName}` : ''}
                  </div>
                </div>
                {can('sales.record_payment') && (
                  <button className="btn btn-primary btn-sm" onClick={() => { setPaying(s); setAmount(''); setMethod('CASH') }}>
                    Record payment
                  </button>
                )}
              </div>

              <table className="report-table">
                <thead>
                  <tr><th>Item</th><th style={{ textAlign: 'right' }}>Qty</th><th style={{ textAlign: 'right' }}>Price</th><th style={{ textAlign: 'right' }}>Total</th></tr>
                </thead>
                <tbody>
                  {s.saleItems.map((i) => (
                    <tr key={i.id}>
                      <td>{itemName(i)}</td>
                      <td style={{ textAlign: 'right' }}>{i.quantity}</td>
                      <td style={{ textAlign: 'right' }}>{fmt(i.unitPrice)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(i.subtotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10, marginTop: 14 }}>
                {[['Total', s.grandTotal], ['Deposit', s.paidToDate], ['Owed', s.balanceDue]].map(([label, v]) => (
                  <div key={label} style={{ background: 'var(--surface2)', borderRadius: 'var(--radius)', padding: '10px 12px' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.7, color: 'var(--text-muted)' }}>{label}</div>
                    <div style={{ fontSize: 16, fontWeight: 700, marginTop: 2, color: label === 'Owed' ? 'var(--warning)' : undefined }}>{fmt(v)}</div>
                  </div>
                ))}
              </div>

              {s.creditPayments?.length > 0 && (
                <table className="report-table">
                  <thead>
                    <tr><th>Paid on</th><th>Method</th><th>Taken by</th><th style={{ textAlign: 'right' }}>Amount</th></tr>
                  </thead>
                  <tbody>
                    {s.creditPayments.map((p) => (
                      <tr key={p.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(p.createdAt)}</td>
                        <td style={{ textTransform: 'capitalize' }}>{p.method.replace(/_/g, ' ').toLowerCase()}</td>
                        <td>{p.user?.fullName ?? '—'}</td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(p.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </Modal>
      )}

      {paying && (
        <Modal title={`Record payment, sale #${paying.id}`} onClose={() => !saving && setPaying(null)}
          footer={
            <>
              <button className="btn btn-outline" onClick={() => setPaying(null)} disabled={saving}>Cancel</button>
              <button className="btn btn-primary" onClick={recordPayment} disabled={saving}>{saving ? 'Saving…' : 'Record payment'}</button>
            </>
          }>
          <p className="modal-subtitle">Owed: <strong>{fmt(paying.balanceDue)}</strong> · deposit so far {fmt(paying.paidToDate)}</p>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="credit-amount">Amount paid now</label>
              <input id="credit-amount" type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
            </div>
            <div className="form-group">
              <label htmlFor="credit-method">Method</label>
              <select id="credit-method" value={method} onChange={(e) => setMethod(e.target.value)}>
                {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
            The deposit and this payment go to the items they cover in full. Those items count in today's sales; the rest stays here.
          </p>
        </Modal>
      )}
    </div>
  )
}
