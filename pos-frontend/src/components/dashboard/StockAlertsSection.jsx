import { useMemo, useState } from 'react'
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
 * Product quality & stock alerts body. Stock lines are per SKU, and SKUs carry
 * their size as a name prefix, so the default view folds them into the same
 * size grids the sales report uses — "how many of each size is on the shelf".
 * The lines tab keeps the flat per-SKU rows with the alert levels.
 */
export default function StockAlertsSection({ data }) {
  const rows = data.inventory || []
  const [search, setSearch] = useState('')
  const [view, setView] = useState('grids')
  const [lowOnly, setLowOnly] = useState(false)

  const scoped = lowOnly ? rows.filter((i) => i.isLowStock) : rows

  const groups = useMemo(
    () =>
      groupProductsBySize(
        scoped.map((i) => ({
          name: i.product?.name,
          category: i.product?.category,
          quantity: i.quantity,
          value: 0,
        })),
      ),
    [scoped],
  )

  const filteredGroups = filterSizeGroups(groups, search)
  const filteredRows = filterRows(scoped, search, [
    (i) => i.product?.name,
    (i) => i.product?.category,
    (i) => i.branch?.name,
    (i) => i.supplier,
  ])

  const totalPieces = filteredRows.reduce((a, i) => a + num(i.quantity), 0)
  const lowCount = filteredRows.filter((i) => i.isLowStock).length

  if (!rows.length) return <ReportEmpty>No stock lines recorded yet.</ReportEmpty>

  return (
    <>
      <ReportTabs
        value={view}
        onChange={setView}
        tabs={[
          { id: 'grids', label: 'Size grids', count: filteredGroups.length },
          { id: 'lines', label: 'Stock lines', count: filteredRows.length },
        ]}
      />

      <ReportStats
        items={[
          { label: 'Low stock items', value: data.lowStockCount ?? lowCount, tone: 'warning' },
          { label: 'Stock lines', value: filteredRows.length },
          { label: 'Products', value: filteredGroups.length },
          { label: 'Pieces on hand', value: totalPieces },
        ]}
      />

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 260px' }}>
          <ReportSearch
            value={search}
            onChange={setSearch}
            placeholder="Search product, category, branch, supplier or size…"
          />
        </div>
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
            fontSize: 13,
            fontWeight: 600,
            color: 'var(--text-muted)',
            marginBottom: 12,
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={lowOnly}
            onChange={(e) => setLowOnly(e.target.checked)}
            style={{ width: 'auto' }}
          />
          Low stock only
        </label>
      </div>

      {view === 'grids' && (
        filteredGroups.length === 0
          ? <ReportEmpty compact>No products match this search.</ReportEmpty>
          : (
            <SizeGrids
              groups={filteredGroups}
              subtitle={(g) => [g.category, pieces(g.totalQuantity)].filter(Boolean).join(' · ')}
            />
          )
      )}

      {view === 'lines' && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: 44, textAlign: 'center' }}>#</th>
                <th>Product</th>
                <th>Category</th>
                <th>Branch</th>
                <th style={{ textAlign: 'right' }}>Stock</th>
                <th style={{ textAlign: 'right' }}>Alert level</th>
                <th>Supplier</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                    No stock lines match this search.
                  </td>
                </tr>
              )}
              {filteredRows.map((i, idx) => (
                <tr key={`${i.branchId}-${i.productId}`}>
                  <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                  <td style={{ fontWeight: 600 }}>{i.product?.name ?? '—'}</td>
                  <td><span className="badge badge-info">{i.product?.category ?? '—'}</span></td>
                  <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{i.branch?.name ?? '—'}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{num(i.quantity)}</td>
                  <td style={{ textAlign: 'right' }}>{num(i.lowStockAlert)}</td>
                  <td style={{ color: 'var(--text-muted)' }}>{i.supplier || '—'}</td>
                  <td>
                    <span className={`badge ${i.isLowStock ? 'badge-warning' : 'badge-success'}`}>
                      {i.isLowStock ? 'Low' : 'OK'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
            {filteredRows.length > 0 && (
              <tfoot>
                <tr style={TOTAL_ROW_STYLE}>
                  <td colSpan={4}>Total</td>
                  <td style={{ textAlign: 'right' }}>{totalPieces}</td>
                  <td colSpan={2} />
                  <td>{lowCount} low</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </>
  )
}
