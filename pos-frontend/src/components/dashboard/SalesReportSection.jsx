import { useMemo, useState } from 'react'
import { groupProductsBySize } from '../../utils/sizeBreakdown'
import {
  ReportEmpty,
  ReportSearch,
  ReportStats,
  ReportTabs,
  SizeGrids,
  TOTAL_ROW_STYLE,
  filterSizeGroups,
  pieces,
} from './reportUi'

/**
 * Sales report body. SKUs carry their size as a name prefix
 * ("2XL-ALUO SHIRT (White)"), so instead of one flat row per SKU this shows one
 * block per product/colour with the sizes across the top and the quantity sold
 * under each — the layout the client signs off on. The top tabs switch to the
 * flat per-size lines for anyone reconciling figures.
 */
export default function SalesReportSection({ data, fmt }) {
  const rows = Array.isArray(data) ? data : []
  const [search, setSearch] = useState('')
  const [view, setView] = useState('grids')

  const groups = useMemo(
    () =>
      groupProductsBySize(
        rows.map((p) => ({
          name: p.name,
          category: p.category,
          quantity: p.totalQuantity,
          value: p.totalRevenue,
        })),
      ),
    [rows],
  )

  const filtered = filterSizeGroups(groups, search)

  const totalQuantity = filtered.reduce((acc, g) => acc + g.totalQuantity, 0)
  const totalValue = filtered.reduce((acc, g) => acc + g.totalValue, 0)
  const sizeLines = filtered.reduce((acc, g) => acc + g.cells.length, 0)

  if (!rows.length) return <ReportEmpty>No sales in this period.</ReportEmpty>

  return (
    <>
      <ReportTabs
        value={view}
        onChange={setView}
        tabs={[
          { id: 'grids', label: 'Size grids', count: filtered.length },
          { id: 'lines', label: 'Size lines', count: sizeLines },
        ]}
      />

      <ReportStats
        items={[
          { label: 'Products sold', value: filtered.length },
          { label: 'Size lines', value: sizeLines },
          { label: 'Pieces sold', value: totalQuantity },
          { label: 'Revenue', value: fmt(totalValue), tone: 'success' },
        ]}
      />

      <ReportSearch
        value={search}
        onChange={setSearch}
        placeholder="Search product, colour, category or size…"
      />

      {filtered.length === 0 && <ReportEmpty compact>No products match this search.</ReportEmpty>}

      {view === 'grids' && (
        <SizeGrids
          groups={filtered}
          subtitle={(g) =>
            [g.category, pieces(g.totalQuantity), fmt(g.totalValue)].filter(Boolean).join(' · ')
          }
        />
      )}

      {view === 'lines' && filtered.length > 0 && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Size</th>
                <th>Category</th>
                <th style={{ textAlign: 'right' }}>Qty sold</th>
                <th style={{ textAlign: 'right' }}>Revenue</th>
              </tr>
            </thead>
            <tbody>
              {filtered.flatMap((g) =>
                g.cells.map((c) => (
                  <tr key={`${g.key}-${c.label}`}>
                    <td style={{ fontWeight: 600 }}>{g.product}</td>
                    <td>{c.label}</td>
                    <td><span className="badge badge-info">{g.category ?? '—'}</span></td>
                    <td style={{ textAlign: 'right' }}>{c.quantity}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(c.value)}</td>
                  </tr>
                )),
              )}
            </tbody>
            <tfoot>
              <tr style={TOTAL_ROW_STYLE}>
                <td colSpan={3}>Total</td>
                <td style={{ textAlign: 'right' }}>{totalQuantity}</td>
                <td style={{ textAlign: 'right' }}>{fmt(totalValue)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  )
}
