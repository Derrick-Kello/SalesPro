import { useState } from 'react'
import { fmtDate } from '../../utils/dateFormat'
import { monthLabel } from '../../utils/reportModels'
import { ReportEmpty, ReportSearch, ReportStats, ReportTabs, TOTAL_ROW_STYLE, filterRows } from './reportUi'

/**
 * Expenses report. Covers recorded expenses only; shipping expenses are their
 * own account and stay on the Shipping report.
 */
export default function ExpensesReportSection({ data, fmt }) {
  const [view, setView] = useState('categories')
  const [search, setSearch] = useState('')
  const t = data.summary || {}
  const expenses = data.expenses || []
  const byCategory = data.byCategory || []
  const byBranch = data.byBranch || []
  const byMonth = data.byMonth || []

  const shownExpenses = filterRows(expenses, search, [
    (e) => e.title, (e) => e.note, (e) => e.category?.name, (e) => e.branch?.name, (e) => e.createdBy?.fullName,
  ])

  if (!expenses.length) {
    return <ReportEmpty>No expenses recorded in this period.</ReportEmpty>
  }

  return (
    <>
      <ReportStats
        items={[
          { label: 'Total expenses', value: fmt(t.total), tone: 'warning' },
          { label: 'Expenses recorded', value: t.count ?? 0 },
          { label: 'Average expense', value: fmt(t.average) },
          { label: 'Salary payouts', value: fmt(t.salaryTotal) },
          t.topCategory && { label: 'Top category', value: t.topCategory.name, sub: fmt(t.topCategory.total) },
          t.largest && { label: 'Largest expense', value: fmt(t.largest.amount), sub: t.largest.title },
        ]}
      />

      <ReportTabs
        value={view}
        onChange={setView}
        tabs={[
          { id: 'categories', label: 'By category', count: byCategory.length },
          byBranch.length > 1 && { id: 'branches', label: 'By branch', count: byBranch.length },
          byMonth.length > 1 && { id: 'months', label: 'By month', count: byMonth.length },
          { id: 'list', label: 'All expenses', count: expenses.length },
        ]}
      />

      {view === 'list' && (
        <>
          <ReportSearch value={search} onChange={setSearch} placeholder="Search title, category, branch, note…" />
          {shownExpenses.length === 0
            ? <ReportEmpty compact>No expenses match your search.</ReportEmpty>
            : (
              <div className="table-container">
                <table className="data-table">
                  <thead>
                    <tr><th>Date</th><th>Title</th><th>Category</th><th>Branch</th><th>Recorded by</th><th>Note</th><th style={{ textAlign: 'right' }}>Amount</th></tr>
                  </thead>
                  <tbody>
                    {shownExpenses.map((e) => (
                      <tr key={e.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(e.date)}</td>
                        <td style={{ fontWeight: 600 }}>
                          {e.title}
                          {e.salaryPayout && <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}> · salary payout</span>}
                        </td>
                        <td><span className="badge badge-info">{e.category?.name || '—'}</span></td>
                        <td>{e.branch?.name || '—'}</td>
                        <td>{e.createdBy?.fullName || e.createdBy?.username || '—'}</td>
                        <td style={{ color: 'var(--text-muted)' }}>{e.note || '—'}</td>
                        <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(e.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr style={TOTAL_ROW_STYLE}>
                      <td colSpan={6}>Total{search ? ' (shown)' : ''}</td>
                      <td style={{ textAlign: 'right' }}>{fmt(shownExpenses.reduce((s, e) => s + e.amount, 0))}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
        </>
      )}

      {view === 'categories' && (
        <BreakdownTable label="Category" rows={byCategory} rowKey={(c) => c.categoryId} name={(c) => c.categoryName} total={t} fmt={fmt} />
      )}
      {view === 'branches' && (
        <BreakdownTable label="Branch" rows={byBranch} rowKey={(b) => b.branchId ?? 'none'} name={(b) => b.branchName} total={t} fmt={fmt} />
      )}
      {view === 'months' && (
        <BreakdownTable label="Month" rows={byMonth} rowKey={(m) => m.month} name={(m) => monthLabel(m.month)} total={t} fmt={fmt} />
      )}
    </>
  )
}

function BreakdownTable({ label, rows, rowKey, name, total, fmt }) {
  return (
    <div className="table-container">
      <table className="data-table">
        <thead>
          <tr><th>{label}</th><th style={{ textAlign: 'right' }}>Expenses</th><th style={{ textAlign: 'right' }}>Amount</th><th style={{ textAlign: 'right' }}>Share</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)}>
              <td style={{ fontWeight: 600 }}>{name(r)}</td>
              <td style={{ textAlign: 'right' }}>{r.count}</td>
              <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(r.total)}</td>
              <td style={{ textAlign: 'right' }}>{(Number(r.share) || 0).toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr style={TOTAL_ROW_STYLE}>
            <td>Total</td>
            <td style={{ textAlign: 'right' }}>{total.count ?? 0}</td>
            <td style={{ textAlign: 'right' }}>{fmt(total.total)}</td>
            <td style={{ textAlign: 'right' }}>100%</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
