import { useMemo, useState } from 'react'
import { profitLossFigures } from '../../utils/reportModels'
import {
  ReportEmpty,
  ReportSearch,
  ReportStats,
  ReportTabs,
  TOTAL_ROW_STYLE,
  filterRows,
} from './reportUi'

const num = (n) => Number(n) || 0

/**
 * Profit & loss body. The headline cards stay pinned above the tabs; the full
 * line-by-line figures moved into a searchable metric table so the screen and
 * the CSV/PDF export list exactly the same rows (both read profitLossFigures).
 */
export default function ProfitLossReportSection({ data, fmt }) {
  const rows = data.discountShippingByBranch || []
  const [view, setView] = useState('figures')
  const [searchFigures, setSearchFigures] = useState('')
  const [searchBranches, setSearchBranches] = useState('')
  const [searchOverhead, setSearchOverhead] = useState('')
  const overheadRows = data.overheadByBranch || []

  const hasBranchRows = rows.length > 0
  // Shipping figures only arrive for admins and users granted shipping access.
  const seeShipping = data.totalShippingCharges != null
  const activeView =
    (!hasBranchRows && view === 'branches') || (!overheadRows.length && view === 'overhead') ? 'figures' : view

  const figures = useMemo(() => profitLossFigures(data, fmt), [data, fmt])
  const filteredFigures = filterRows(figures, searchFigures, [(f) => f.label, (f) => f.value])
  const filteredRows = filterRows(rows, searchBranches, [(r) => r.branchName])
  const filteredOverhead = filterRows(overheadRows, searchOverhead, [(r) => r.branchName])
  const overheadTotals = filteredOverhead.reduce(
    (acc, r) => ({
      collected: acc.collected + num(r.overheadCollected),
      expenses: acc.expenses + num(r.expenses),
      balance: acc.balance + num(r.balance),
    }),
    { collected: 0, expenses: 0, balance: 0 }
  )

  const branchTotals = filteredRows.reduce(
    (acc, r) => ({
      discount: acc.discount + num(r.totalDiscount),
      shipping: acc.shipping + num(r.totalShipping),
    }),
    { discount: 0, shipping: 0 }
  )

  return (
    <>
      <div className="stat-card pl-expenses-card">
        <div className="stat-card-accent" />
        <div className="stat-label">Total expenses</div>
        <div className="pl-expenses-value">{fmt(data.totalExpenses)}</div>
        <div className="pl-expenses-note">
          Paid from branch overhead. Not part of the net profit calculation.
        </div>
      </div>

      {(data.purchaseCategoryMissing || data.purchaseReturnCategoryMissing) && (
        <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 16, maxWidth: 640 }}>
          Tip: create expense categories named <strong>Inventory Purchases</strong> and <strong>Purchase Returns</strong> under Expenses → Expense Categories to track those lines on this report.
        </p>
      )}
      {data.dateFiltered === false && (
        <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 16, maxWidth: 640 }}>
          All periods: totals include every completed sale (same scope as Sales History when no start/end date is chosen).
        </p>
      )}
      {num(data.outstandingReceivables) > 0.02 && (
        <div
          role="note"
          style={{
            border: '1px solid var(--warning)',
            background: 'var(--warning-light)',
            padding: '12px 14px',
            borderRadius: 10,
            marginBottom: 18,
            fontSize: 13.5,
            lineHeight: 1.45,
            color: 'var(--text)',
            maxWidth: 720,
          }}
        >
          <strong>Open balances on partial checkouts:</strong>{' '}
          {fmt(data.outstandingReceivables)} still owed across{' '}
          <strong>{data.partiallyPaidSalesCount ?? 0}</strong>{' '}
          invoice{((data.partiallyPaidSalesCount ?? 0) === 1 ? '' : 's')}.
          That cash is{' '}
          <em>not</em> reflected in Payments received until it is settled at the POS or recorded under{' '}
          <strong>Sales History → Edit (admin)</strong>. Net profit already matches invoice totals (COGS, discounts).
        </div>
      )}

      {data.shipping && (
        <div className="pl-shipping-note" role="note">
          <strong>Shipping is a separate account.</strong>{' '}
          Charged {fmt(data.shipping.charged)}, spent {fmt(data.shipping.expenses)}, balance {fmt(data.shipping.balance)}.
          None of it is in the sales, costs or profit figures on this page.
        </div>
      )}

      <ReportTabs
        value={activeView}
        onChange={setView}
        tabs={[
          { id: 'figures', label: 'Figures', count: filteredFigures.length },
          hasBranchRows && {
            id: 'branches',
            label: data.branchId == null ? 'By branch' : 'Branch detail',
            count: filteredRows.length,
          },
          overheadRows.length > 0 && {
            id: 'overhead',
            label: data.branchId == null ? 'Overhead by branch' : 'Branch overhead',
            count: filteredOverhead.length,
          },
        ]}
      />

      <ReportStats
        items={[
          { label: 'Selling Price / Net Revenue (SP)', value: fmt(data.sellingPrice ?? data.netRevenue) },
          { label: 'Cost Price (CP)', value: fmt(data.costPrice) },
          { label: 'Overhead Cost', value: fmt(data.costPriceExpenses) },
          { label: 'Total Cost (CP + Overhead)', value: fmt(data.totalCost ?? data.costOfGoodsSold) },
          { label: 'Calculated Profit (SP − Total Cost)', value: fmt(data.calculatedProfit ?? data.grossProfit), tone: 'success' },
          {
            label: 'Net Profit',
            value: fmt(data.netProfit),
            color: num(data.netProfit) >= 0 ? 'var(--success)' : 'var(--danger)',
          },
          {
            label: 'Overhead Balance (Overhead − Expenses)',
            value: fmt(data.overheadBalance),
            color: num(data.overheadBalance) >= 0 ? 'var(--success)' : 'var(--danger)',
          },
        ]}
      />

      {activeView === 'figures' && (
        <>
          <ReportSearch
            value={searchFigures}
            onChange={setSearchFigures}
            placeholder="Search a figure — profit, expenses, discounts…"
          />
          {filteredFigures.length === 0
            ? <ReportEmpty compact>No figures match this search.</ReportEmpty>
            : (
              <div className="table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 44, textAlign: 'center' }}>#</th>
                      <th>Figure</th>
                      <th style={{ textAlign: 'right' }}>Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredFigures.map((f, idx) => (
                      <tr key={f.label} className={f.separate ? 'pl-separate-row' : undefined}>
                        <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                        <td style={{ fontWeight: 600 }}>{f.label}</td>
                        <td style={{ textAlign: 'right', fontWeight: 700, color: f.color || undefined }}>
                          {f.value}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </>
      )}

      {activeView === 'branches' && (
        <>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14 }}>
            {data.branchId == null
              ? (data.dateFiltered === false
                ? 'Totals from all completed sales, grouped by outlet. Footer matches the figures above.'
                : 'Totals from completed sales in the selected date range, grouped by outlet. Footer matches the figures above.')
              : (data.dateFiltered === false
                ? 'Totals for the selected outlet across all periods.'
                : 'Totals for the selected outlet in the selected date range.')}
          </p>
          <ReportSearch
            value={searchBranches}
            onChange={setSearchBranches}
            placeholder="Search branch…"
          />
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 44, textAlign: 'center' }}>#</th>
                  <th>Branch</th>
                  <th style={{ textAlign: 'right' }}>Discounts applied</th>
                  {seeShipping && <th style={{ textAlign: 'right' }}>Shipping charged</th>}
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 && (
                  <tr>
                    <td colSpan={seeShipping ? 4 : 3} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                      No branches match this search.
                    </td>
                  </tr>
                )}
                {filteredRows.map((r, idx) => (
                  <tr key={r.branchId ?? 'none'}>
                    <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                    <td style={{ fontWeight: 600 }}>{r.branchName}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(r.totalDiscount)}</td>
                    {seeShipping && <td style={{ textAlign: 'right' }}>{fmt(r.totalShipping)}</td>}
                  </tr>
                ))}
              </tbody>
              {filteredRows.length > 0 && (
                <tfoot>
                  <tr style={TOTAL_ROW_STYLE}>
                    <td colSpan={2}>Total ({data.branchId == null ? 'all branches' : 'this branch'})</td>
                    <td style={{ textAlign: 'right' }}>{fmt(branchTotals.discount)}</td>
                    {seeShipping && <td style={{ textAlign: 'right' }}>{fmt(branchTotals.shipping)}</td>}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </>
      )}

      {activeView === 'overhead' && (
        <>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14 }}>
            Each branch pays its own expenses from the overhead on what it sells. A negative balance means the branch spent more than its sales brought in as overhead.
          </p>
          <ReportSearch value={searchOverhead} onChange={setSearchOverhead} placeholder="Search branch…" />
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 44, textAlign: 'center' }}>#</th>
                  <th>Branch</th>
                  <th style={{ textAlign: 'right' }}>Overhead from sales</th>
                  <th style={{ textAlign: 'right' }}>Expenses</th>
                  <th style={{ textAlign: 'right' }}>Overhead balance</th>
                </tr>
              </thead>
              <tbody>
                {filteredOverhead.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                      No branches match this search.
                    </td>
                  </tr>
                )}
                {filteredOverhead.map((r, idx) => (
                  <tr key={r.branchId ?? 'none'}>
                    <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                    <td style={{ fontWeight: 600 }}>{r.branchName}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(r.overheadCollected)}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(r.expenses)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: num(r.balance) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                      {fmt(r.balance)}
                    </td>
                  </tr>
                ))}
              </tbody>
              {filteredOverhead.length > 0 && (
                <tfoot>
                  <tr style={TOTAL_ROW_STYLE}>
                    <td colSpan={2}>Total ({data.branchId == null ? 'all branches' : 'this branch'})</td>
                    <td style={{ textAlign: 'right' }}>{fmt(overheadTotals.collected)}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(overheadTotals.expenses)}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(overheadTotals.balance)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </>
      )}
    </>
  )
}
