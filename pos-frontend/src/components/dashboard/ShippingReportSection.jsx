import { useState } from 'react'
import { fmtDate } from '../../utils/dateFormat'
import { ReportEmpty, ReportSearch, ReportStats, ReportTabs, TOTAL_ROW_STYLE, filterRows } from './reportUi'
import { SHIPMENT_STATUSES } from './Shipping'

const statusLabel = (id) => SHIPMENT_STATUSES.find((s) => s.id === id)?.label || id

/**
 * Shipping report. Shipping is its own account, so this is the only report
 * that adds shipping up; the P&L lists it but never counts it in profit.
 */
export default function ShippingReportSection({ data, fmt }) {
  const [view, setView] = useState('history')
  const [search, setSearch] = useState('')
  const a = data.account || {}
  const history = data.history || []
  const expenses = data.expenses || []
  const byBranch = data.byBranch || []

  const shownHistory = filterRows(history, search, [(r) => r.senderName, (r) => r.recipientName, (r) => r.destination, (r) => r.branchName])
  const shownExpenses = filterRows(expenses, search, [(e) => e.title, (e) => e.note, (e) => e.branch?.name])

  return (
    <>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 16, maxWidth: 720, lineHeight: 1.5 }}>
        Shipping is an independent account. These figures are not part of revenue, expenses, gross profit or net profit.
      </p>

      <ReportStats
        items={[
          { label: 'Shipping charged on sales', value: fmt(a.saleShipping) },
          { label: 'Shipping recorded by hand', value: fmt(a.manualShipping) },
          { label: 'Total shipping charged', value: fmt(a.charged) },
          { label: 'Shipping expenses', value: fmt(a.expenses), tone: 'warning' },
          { label: 'Shipping balance', value: fmt(a.balance), color: (a.balance || 0) >= 0 ? 'var(--success)' : 'var(--danger)' },
        ]}
      />

      <ReportTabs
        value={view}
        onChange={setView}
        tabs={[
          { id: 'history', label: 'Shipments', count: history.length },
          { id: 'expenses', label: 'Expenses', count: expenses.length },
          byBranch.length > 0 && { id: 'branches', label: 'By branch', count: byBranch.length },
        ]}
      />

      {view !== 'branches' && (
        <ReportSearch value={search} onChange={setSearch} placeholder={view === 'history' ? 'Search sender, recipient, destination…' : 'Search expenses…'} />
      )}

      {view === 'history' && (shownHistory.length === 0
        ? <ReportEmpty compact>No shipments in this period.</ReportEmpty>
        : (
          <div className="table-container">
            <table className="data-table">
              <thead><tr><th>Date</th><th>Sent by</th><th>Sent to</th><th>Destination</th><th>Status</th><th>Source</th><th style={{ textAlign: 'right' }}>Price</th></tr></thead>
              <tbody>
                {shownHistory.map((r) => (
                  <tr key={r.key} style={r.counted ? undefined : { opacity: 0.55 }}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.date)}</td>
                    <td>{r.senderName}</td>
                    <td>{r.recipientName}{r.recipientPhone ? ` · ${r.recipientPhone}` : ''}</td>
                    <td>{r.destination || '—'}</td>
                    <td>{statusLabel(r.status)}</td>
                    <td>{r.source === 'SALE' ? `POS sale #${r.saleId}` : 'Recorded'}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700, textDecoration: r.counted ? 'none' : 'line-through' }}>{fmt(r.price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}

      {view === 'expenses' && (shownExpenses.length === 0
        ? <ReportEmpty compact>No shipping expenses in this period.</ReportEmpty>
        : (
          <div className="table-container">
            <table className="data-table">
              <thead><tr><th>Date</th><th>Title</th><th>Branch</th><th>Note</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
              <tbody>
                {shownExpenses.map((e) => (
                  <tr key={e.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(e.date)}</td>
                    <td style={{ fontWeight: 600 }}>{e.title}</td>
                    <td>{e.branch?.name || '—'}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{e.note || '—'}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(e.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}

      {view === 'branches' && (
        <div className="table-container">
          <table className="data-table">
            <thead><tr><th>Branch</th><th style={{ textAlign: 'right' }}>Shipments</th><th style={{ textAlign: 'right' }}>Charged</th><th style={{ textAlign: 'right' }}>Expenses</th><th style={{ textAlign: 'right' }}>Balance</th></tr></thead>
            <tbody>
              {byBranch.map((b) => (
                <tr key={b.branchId ?? 'none'}>
                  <td style={{ fontWeight: 600 }}>{b.branchName}</td>
                  <td style={{ textAlign: 'right' }}>{b.shipments}</td>
                  <td style={{ textAlign: 'right' }}>{fmt(b.charged)}</td>
                  <td style={{ textAlign: 'right' }}>{fmt(b.expenses)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(b.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={TOTAL_ROW_STYLE}>
                <td>Total</td>
                <td style={{ textAlign: 'right' }}>{byBranch.reduce((s, b) => s + b.shipments, 0)}</td>
                <td style={{ textAlign: 'right' }}>{fmt(a.charged)}</td>
                <td style={{ textAlign: 'right' }}>{fmt(a.expenses)}</td>
                <td style={{ textAlign: 'right' }}>{fmt(a.balance)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  )
}
