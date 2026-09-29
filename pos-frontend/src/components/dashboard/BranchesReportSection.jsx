import { useMemo, useState } from 'react'
import { fmtDate } from '../../utils/dateFormat'
import { groupProductsBySize } from '../../utils/sizeBreakdown'
import {
  ReportEmpty,
  ReportSearch,
  ReportStats,
  ReportTabs,
  SizeGrids,
  TOTAL_ROW_STYLE,
  filterRows,
  filterSizeGroups,
  pieces,
} from './reportUi'

const num = (n) => Number(n) || 0

/**
 * Branches report body — the outlet-level counterpart to the warehouse report.
 * Same shape as the sales report: sub-tabs, headline figures, a search per view.
 * Outlets carry a profile (location, phone, staff, warehouses) as well as stock
 * and trading figures, so the first two tabs split those apart instead of one
 * unreadably wide table. Size grids need a single outlet in scope — the backend
 * only sends `productLines` then.
 */
export default function BranchesReportSection({ data, fmt, title }) {
  const r = data.rollup || {}
  const t = data.trading || {}
  const sums = data.summaries || []
  const lines = data.productLines || []
  const staff = data.staff || []

  const hasProductDetail = lines.length > 0
  const [view, setView] = useState('branches')
  const activeView = !hasProductDetail && (view === 'grids' || view === 'products') ? 'branches' : view

  const [searchBranches, setSearchBranches] = useState('')
  const [searchProducts, setSearchProducts] = useState('')
  const [searchStaff, setSearchStaff] = useState('')

  const groups = useMemo(
    () =>
      groupProductsBySize(
        lines.map((p) => ({
          name: p.name,
          category: p.category,
          quantity: p.quantity,
          value: p.lineCostValue,
        })),
      ),
    [lines],
  )

  const filteredSums = useMemo(
    () =>
      filterRows(sums, searchBranches, [
        (b) => b.branchName,
        (b) => b.location,
        (b) => b.phone,
        (b) => (b.isActive ? 'active' : 'inactive'),
      ]),
    [sums, searchBranches]
  )
  const filteredLines = useMemo(
    () => filterRows(lines, searchProducts, [(p) => p.name, (p) => p.category, (p) => p.supplier]),
    [lines, searchProducts]
  )
  const filteredGroups = useMemo(
    () => filterSizeGroups(groups, searchProducts),
    [groups, searchProducts]
  )
  const filteredStaff = useMemo(
    () =>
      filterRows(staff, searchStaff, [
        (u) => u.fullName,
        (u) => u.username,
        (u) => u.role,
        (u) => u.branchName,
      ]),
    [staff, searchStaff]
  )

  const branchTotals = filteredSums.reduce(
    (acc, b) => ({
      staff: acc.staff + num(b.staffCount),
      warehouses: acc.warehouses + num(b.warehouseCount),
      skus: acc.skus + num(b.distinctSkus),
      qty: acc.qty + num(b.totalPieces),
      stockValue: acc.stockValue + num(b.totalStockValue),
      overhead: acc.overhead + num(b.totalOverhead),
      salesCount: acc.salesCount + num(b.salesCount),
      revenue: acc.revenue + num(b.salesRevenue),
      expenses: acc.expenses + num(b.totalExpenses),
      low: acc.low + num(b.lowStockLines),
    }),
    { staff: 0, warehouses: 0, skus: 0, qty: 0, stockValue: 0, overhead: 0, salesCount: 0, revenue: 0, expenses: 0, low: 0 }
  )
  const lineTotals = filteredLines.reduce(
    (acc, p) => ({ qty: acc.qty + num(p.quantity), value: acc.value + num(p.lineCostValue) }),
    { qty: 0, value: 0 }
  )
  const staffTotals = filteredStaff.reduce(
    (acc, u) => ({ sales: acc.sales + num(u.salesCount), revenue: acc.revenue + num(u.salesRevenue) }),
    { sales: 0, revenue: 0 }
  )

  if (!sums.length) {
    return <ReportEmpty>No branches to report on.</ReportEmpty>
  }

  return (
    <>
      <h1 style={{ fontSize: 22, margin: '0 0 14px', fontWeight: 800, letterSpacing: '-0.02em' }}>
        {title || 'Branches Report'}
      </h1>

      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 800, lineHeight: 1.5 }}>
        One row per outlet: its profile, the stock standing on its shelves, and what it traded in the
        selected period. Stock value is at cost — warehouse stock is a separate ledger on the Warehouse Report.
      </p>

      {data.dateFiltered === false && (
        <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720 }}>
          All periods: sales, expenses and transfer counts cover every recorded entry. Pick dates above to narrow them.
        </p>
      )}
      {data.dateFiltered === true && (
        <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720 }}>
          Trading figures filtered from <strong>{data.startDate ?? '…'}</strong> to{' '}
          <strong>{data.endDate ?? '…'}</strong>. Stock is always the level on hand right now.
        </p>
      )}

      <ReportTabs
        value={activeView}
        onChange={setView}
        tabs={[
          { id: 'branches', label: 'Branches', count: filteredSums.length },
          hasProductDetail && { id: 'grids', label: 'Size grids', count: filteredGroups.length },
          hasProductDetail && { id: 'products', label: 'Product lines', count: filteredLines.length },
          { id: 'staff', label: 'Staff', count: filteredStaff.length },
          { id: 'trading', label: 'Trading' },
        ]}
      />

      <ReportStats
        items={[
          {
            label: 'Branches listed',
            value: r.branchesListed ?? sums.length,
            sub: `${r.activeBranches ?? 0} active`,
          },
          { label: 'Pieces on shelves', value: r.totalPieces ?? 0, sub: `${r.distinctSkus ?? 0} SKU lines` },
          { label: 'Stock value (cost)', value: fmt(r.totalStockValue ?? 0) },
          { label: 'Revenue in period', value: fmt(r.salesRevenue ?? 0), tone: 'success' },
        ]}
      />

      {activeView === 'branches' && (
        <>
          <ReportSearch
            value={searchBranches}
            onChange={setSearchBranches}
            placeholder="Search branch, location, phone or status…"
          />
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 44, textAlign: 'center' }}>#</th>
                  <th>Branch</th>
                  <th>Location</th>
                  <th>Phone</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Staff</th>
                  <th style={{ textAlign: 'right' }}>Warehouses</th>
                  <th style={{ textAlign: 'right' }}>SKU lines</th>
                  <th style={{ textAlign: 'right' }}>Pieces</th>
                  <th style={{ textAlign: 'right' }}>Stock value</th>
                  <th style={{ textAlign: 'right' }}>Overhead</th>
                  <th style={{ textAlign: 'right' }}>Low lines</th>
                  <th style={{ textAlign: 'right' }}>Sales</th>
                  <th style={{ textAlign: 'right' }}>Revenue</th>
                  <th style={{ textAlign: 'right' }}>Expenses</th>
                </tr>
              </thead>
              <tbody>
                {filteredSums.length === 0 && (
                  <tr>
                    <td colSpan={15} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                      No branches match this search.
                    </td>
                  </tr>
                )}
                {filteredSums.map((b, idx) => (
                  <tr key={b.branchId}>
                    <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                    <td style={{ fontWeight: 600 }}>
                      {b.branchName}
                      {b.createdAt && (
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>
                          since {fmtDate(b.createdAt)}
                        </div>
                      )}
                    </td>
                    <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{b.location || '—'}</td>
                    <td style={{ color: 'var(--text-muted)', fontSize: 13, whiteSpace: 'nowrap' }}>{b.phone || '—'}</td>
                    <td>
                      <span className={`badge ${b.isActive ? 'badge-success' : 'badge-warning'}`}>
                        {b.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>{num(b.staffCount)}</td>
                    <td style={{ textAlign: 'right' }}>{num(b.warehouseCount)}</td>
                    <td style={{ textAlign: 'right' }}>{num(b.distinctSkus)}</td>
                    <td style={{ textAlign: 'right' }}>{num(b.totalPieces)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(b.totalStockValue)}</td>
                    <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{fmt(b.totalOverhead ?? 0)}</td>
                    <td style={{ textAlign: 'right', color: num(b.lowStockLines) ? 'var(--warning)' : undefined }}>
                      {num(b.lowStockLines)}
                    </td>
                    <td style={{ textAlign: 'right' }}>{num(b.salesCount)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(b.salesRevenue)}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(b.totalExpenses)}</td>
                  </tr>
                ))}
              </tbody>
              {filteredSums.length > 0 && (
                <tfoot>
                  <tr style={TOTAL_ROW_STYLE}>
                    <td colSpan={5}>Total</td>
                    <td style={{ textAlign: 'right' }}>{branchTotals.staff}</td>
                    <td style={{ textAlign: 'right' }}>{branchTotals.warehouses}</td>
                    <td style={{ textAlign: 'right' }}>{branchTotals.skus}</td>
                    <td style={{ textAlign: 'right' }}>{branchTotals.qty}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(branchTotals.stockValue)}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(branchTotals.overhead)}</td>
                    <td style={{ textAlign: 'right' }}>{branchTotals.low}</td>
                    <td style={{ textAlign: 'right' }}>{branchTotals.salesCount}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(branchTotals.revenue)}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(branchTotals.expenses)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          {filteredSums.some((b) => b.stockNote) && (
            <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 10, maxWidth: 720 }}>
              {filteredSums.filter((b) => b.stockNote).map((b) => b.branchName).join(', ')} —
              no stock recorded yet. Receive stock via Purchase → Receive or a transfer.
            </p>
          )}
        </>
      )}

      {activeView === 'grids' && (
        <>
          <ReportSearch
            value={searchProducts}
            onChange={setSearchProducts}
            placeholder="Search product, colour, category or size…"
          />
          {filteredGroups.length === 0
            ? <ReportEmpty compact>No products match this search.</ReportEmpty>
            : (
              <SizeGrids
                groups={filteredGroups}
                subtitle={(g) =>
                  [g.category, pieces(g.totalQuantity), fmt(g.totalValue)].filter(Boolean).join(' · ')
                }
              />
            )}
        </>
      )}

      {activeView === 'products' && (
        <>
          <ReportSearch
            value={searchProducts}
            onChange={setSearchProducts}
            placeholder="Search product, category or supplier…"
          />
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 44, textAlign: 'center' }}>#</th>
                  <th>Product</th>
                  <th>Category</th>
                  <th style={{ textAlign: 'right' }}>Qty</th>
                  <th style={{ textAlign: 'right' }}>Alert level</th>
                  <th style={{ textAlign: 'right' }}>Unit CP</th>
                  <th style={{ textAlign: 'right' }}>Unit Overhead</th>
                  <th style={{ textAlign: 'right' }}>Unit Total Cost</th>
                  <th style={{ textAlign: 'right' }}>Unit SP</th>
                  <th style={{ textAlign: 'right' }}>Unit Profit</th>
                  <th style={{ textAlign: 'right' }}>Line value</th>
                  <th>Supplier</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredLines.length === 0 && (
                  <tr>
                    <td colSpan={13} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '24px 0' }}>
                      No products match this search.
                    </td>
                  </tr>
                )}
                {filteredLines.map((p, idx) => (
                  <tr key={p.productId}>
                    <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                    <td style={{ fontWeight: 600 }}>{p.name}</td>
                    <td><span className="badge badge-info">{p.category ?? '—'}</span></td>
                    <td style={{ textAlign: 'right' }}>{num(p.quantity)}</td>
                    <td style={{ textAlign: 'right' }}>{num(p.lowStockAlert)}</td>
                    <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{fmt(p.unitCostPrice)}</td>
                    <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{fmt(p.unitCostPriceExpenses ?? 0)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(p.unitTotalCost ?? (p.unitCostPrice + (p.unitCostPriceExpenses || 0)))}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(p.unitPrice ?? 0)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: (p.unitProfit ?? 0) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                      {fmt(p.unitProfit ?? ((p.unitPrice ?? 0) - (p.unitTotalCost ?? p.unitCostPrice)))}
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(p.lineCostValue)}</td>
                    <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{p.supplier || '—'}</td>
                    <td>
                      <span className={`badge ${p.isLowStock ? 'badge-warning' : 'badge-success'}`}>
                        {p.isLowStock ? 'Low' : 'OK'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
              {filteredLines.length > 0 && (
                <tfoot>
                  <tr style={TOTAL_ROW_STYLE}>
                    <td colSpan={3}>Total</td>
                    <td style={{ textAlign: 'right' }}>{lineTotals.qty}</td>
                    <td colSpan={6} />
                    <td style={{ textAlign: 'right' }}>{fmt(lineTotals.value)}</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </>
      )}

      {activeView === 'staff' && (
        <>
          <ReportSearch
            value={searchStaff}
            onChange={setSearchStaff}
            placeholder="Search name, username, role or branch…"
          />
          {num(r.unassignedStaff) > 0 && (
            <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 10, maxWidth: 720 }}>
              <strong>{num(r.unassignedStaff)}</strong> user
              {num(r.unassignedStaff) === 1 ? ' is' : 's are'} not attached to any branch — listed as
              “Unassigned”. Set a branch on each user under People → Users so their sales roll up to an outlet.
            </p>
          )}
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 44, textAlign: 'center' }}>#</th>
                  <th>Name</th>
                  <th>Username</th>
                  <th>Role</th>
                  <th>Branch</th>
                  <th style={{ textAlign: 'right' }}>Sales</th>
                  <th style={{ textAlign: 'right' }}>Revenue</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredStaff.length === 0 && (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                      No users are attached to this branch. Assign one under People → Users.
                    </td>
                  </tr>
                )}
                {filteredStaff.map((u, idx) => (
                  <tr key={u.userId}>
                    <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                    <td style={{ fontWeight: 600 }}>{u.fullName}</td>
                    <td style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>{u.username}</td>
                    <td><span className="badge badge-info">{u.role}</span></td>
                    <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{u.branchName}</td>
                    <td style={{ textAlign: 'right' }}>{num(u.salesCount)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(u.salesRevenue)}</td>
                    <td>
                      <span className={`badge ${u.isActive ? 'badge-success' : 'badge-warning'}`}>
                        {u.isActive ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
              {filteredStaff.length > 0 && (
                <tfoot>
                  <tr style={TOTAL_ROW_STYLE}>
                    <td colSpan={5}>Total</td>
                    <td style={{ textAlign: 'right' }}>{staffTotals.sales}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(staffTotals.revenue)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </>
      )}

      {activeView === 'trading' && (
        <>
          <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 700 }}>
            Trading in the selected period
          </h3>
          <ReportStats
            items={[
              { label: 'Sales closed', value: num(t.salesCount) },
              { label: 'Revenue', value: fmt(t.salesRevenue), tone: 'success' },
              { label: 'Items sold', value: num(t.itemsSold) },
              { label: 'Average sale', value: fmt(t.averageSale) },
              { label: 'Discounts given', value: fmt(t.totalDiscount) },
              t.totalShipping != null && { label: 'Shipping charged', value: fmt(t.totalShipping) },
              { label: 'Expenses', value: fmt(t.totalExpenses) },
              {
                label: 'Revenue less expenses',
                value: fmt(t.netOfExpenses),
                color: num(t.netOfExpenses) >= 0 ? 'var(--success)' : 'var(--danger)',
              },
              { label: 'Transfers in', value: num(t.transfersIn) },
              { label: 'Transfers out', value: num(t.transfersOut) },
            ]}
            style={{ marginBottom: 8 }}
          />
          <h3 style={{ margin: '18px 0 12px', fontSize: 15, fontWeight: 700 }}>Stock standing now</h3>
          <ReportStats
            items={[
              { label: 'SKU lines', value: num(r.distinctSkus) },
              { label: 'Pieces on shelves', value: num(r.totalPieces) },
              { label: 'Value at cost', value: fmt(r.totalStockValue) },
              { label: 'Overhead in stock', value: fmt(r.totalOverhead ?? 0) },
              { label: 'Value at retail', value: fmt(r.totalRetailValue) },
              { label: 'Low stock lines', value: num(r.lowStockLines), tone: 'warning' },
              {
                label: 'Staff on the books',
                value: num(r.staffCount),
                sub: num(r.unassignedStaff) ? `${num(r.unassignedStaff)} unassigned` : null,
              },
              num(r.unlinkedWarehouses) > 0 && {
                label: 'Warehouses without a branch',
                value: num(r.unlinkedWarehouses),
                sub: 'Shown on the Warehouse Report',
              },
            ]}
            style={{ marginBottom: 8 }}
          />
        </>
      )}
    </>
  )
}
