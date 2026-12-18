import { useEffect, useMemo, useState } from 'react'
import { FileDown, FileText, Eye, Search } from 'lucide-react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import Modal from '../Modal'
import { LoadingRow } from '../LoadingRow'
import { useBranch } from '../../context/BranchContext'
import { useCurrency } from '../../context/CurrencyContext'
import { useAlert } from '../../context/AlertContext'
import { useAuth } from '../../context/AuthContext'
import { usePermissions } from '../../context/PermissionContext'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { fmtDateTime } from '../../utils/dateFormat'
import { matchesSearch } from '../../utils/search'
import { makeMoney, downloadReportCsv, downloadReportPdf } from '../../utils/reportExport'

const METHODS = [['CASH', 'Cash'], ['MOBILE_MONEY', 'Mobile money'], ['CARD', 'Card']]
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
  const [openKey, setOpenKey] = useState(null)
  const [paying, setPaying] = useState(null) // credit sale being paid
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('CASH')
  const [saving, setSaving] = useState(false)

  async function load(silent) {
    if (!silent) setLoading(true)
    try {
      const qs = selectedBranchId ? `?branchId=${selectedBranchId}` : ''
      setSales(await api.get(`/sales/credit-book${qs}`))
    } catch (e) {
      showError(e.message || 'Could not load partially paid sales')
    } finally {
      if (!silent) setLoading(false)
    }
  }
  useEffect(() => { load() }, [selectedBranchId])
  useTabRefresh('sales-credit', () => load(true))

  const customers = useMemo(() => {
    const map = new Map()
    for (const s of sales) {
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
  }, [sales])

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
        search.trim() && `Search: ${search.trim()}`,
        `Amounts in ${currency?.code || ''}`.trim(),
        `Exported by: ${user?.fullName || user?.username || '—'}`,
      ].filter(Boolean),
      sections: [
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
        Total owed: <strong>{fmt(totalOwed)}</strong>
      </p>

      <div className="search-input-wrap" style={{ position: 'relative', maxWidth: 360, marginBottom: 12 }}>
        <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer, phone or item" style={{ paddingLeft: 32 }} aria-label="Search partially paid" />
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Customer</th><th>Branch</th><th style={{ textAlign: 'right' }}>Open sales</th>
              <th style={{ textAlign: 'right' }}>Items</th><th style={{ textAlign: 'right' }}>Deposit</th>
              <th style={{ textAlign: 'right' }}>Owed</th><th>Since</th><th>Last payment</th><th></th>
            </tr>
          </thead>
          <tbody>
            {loading && <LoadingRow cols={9} />}
            {!loading && !shown.length && (
              <tr><td colSpan={9} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No one owes anything.</td></tr>
            )}
            {!loading && shown.map((c) => (
              <tr key={c.key}>
                <td style={{ fontWeight: 600 }}>
                  {c.customer?.name ?? 'No customer'}
                  {c.customer?.phone && <div style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-muted)' }}>{c.customer.phone}</div>}
                </td>
                <td style={{ fontSize: 13 }}>{[...c.branches].join(', ') || '—'}</td>
                <td style={{ textAlign: 'right' }}>{c.sales.length}</td>
                <td style={{ textAlign: 'right' }}>{c.items}</td>
                <td style={{ textAlign: 'right' }}>{fmt(c.deposit)}</td>
                <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(c.owed)}</td>
                <td style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{fmtDateTime(c.since)}</td>
                <td style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{c.lastPaid ? fmtDateTime(c.lastPaid) : '—'}</td>
                <td>
                  <button className="icon-btn" title="View items and payments" aria-label="View items and payments" onClick={() => setOpenKey(c.key)}>
                    <Eye size={15} strokeWidth={2} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {open && !paying && (
        <Modal size="lg" title={`${open.customer?.name ?? 'No customer'}, owes ${fmt(open.owed)}`} onClose={() => setOpenKey(null)}
          footer={<button className="btn btn-primary" onClick={() => setOpenKey(null)}>Close</button>}>
          {open.sales.map((s) => (
            <div key={s.id} className="card" style={{ padding: 14, marginBottom: 12, border: '1px solid var(--border)', borderRadius: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                <strong>Sale #{s.id}</strong>
                <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  {fmtDateTime(s.openedAt)}{s.branch?.name ? ` · ${s.branch.name}` : ''}{s.user?.fullName ? ` · by ${s.user.fullName}` : ''}
                </span>
              </div>
              <table style={{ width: '100%', fontSize: 13 }}>
                <tbody>
                  {s.saleItems.map((i) => (
                    <tr key={i.id}><td>{itemName(i)} × {i.quantity}</td><td style={{ textAlign: 'right' }}>{fmt(i.subtotal)}</td></tr>
                  ))}
                  <tr><td>Total</td><td style={{ textAlign: 'right' }}>{fmt(s.grandTotal)}</td></tr>
                  <tr><td>Deposit</td><td style={{ textAlign: 'right' }}>{fmt(s.paidToDate)}</td></tr>
                  <tr><td><strong>Owed</strong></td><td style={{ textAlign: 'right' }}><strong>{fmt(s.balanceDue)}</strong></td></tr>
                </tbody>
              </table>
              {s.creditPayments?.length > 0 && (
                <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--text-muted)' }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>Payments</div>
                  {s.creditPayments.map((p) => (
                    <div key={p.id}>
                      {fmtDateTime(p.createdAt)} · {fmt(p.amount)} · {p.method.replace(/_/g, ' ').toLowerCase()}{p.user?.fullName ? ` · ${p.user.fullName}` : ''}
                    </div>
                  ))}
                </div>
              )}
              {can('sales.record_payment') && (
                <button className="btn btn-primary btn-sm" style={{ marginTop: 10 }} onClick={() => { setPaying(s); setAmount(''); setMethod('CASH') }}>
                  Record payment
                </button>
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
