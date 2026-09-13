import { useMemo, useState } from 'react'
import { usePermissions } from '../../context/PermissionContext'
import { useAlert } from '../../context/AlertContext'
import { api } from '../../api/client'
import { useTableSelection } from '../../hooks/useTableSelection'
import { bulkDeleteLoop } from '../../utils/bulkDelete'
import {
  TableBulkBar,
  TableNumberCell,
  TableSelectCell,
  TableSelectHeader,
} from '../table/TableColumns'
import { fmtDateTime } from '../../utils/dateFormat'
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
 * Warehouse report body. Same shape as the sales report: sub-tabs, headline
 * figures, a search box per view. The size grids fold the per-warehouse product
 * lines back into one block per product/colour (sizes across the top), which is
 * only possible once a single warehouse is in scope — the backend only sends
 * `productLines` then.
 */
export default function WarehouseReportSection({ data, fmt, title, onRefresh }) {
  const { can } = usePermissions()
  const { showError, showSuccess } = useAlert()
  const canDeleteTransfers = can('transfers.delete')

  const [searchBalances, setSearchBalances] = useState('')
  const [searchProducts, setSearchProducts] = useState('')
  const [searchTransfers, setSearchTransfers] = useState('')
  const [bulkDeleting, setBulkDeleting] = useState(false)

  const r = data.rollup || {}
  const sums = data.summaries || []
  const lines = data.productLines || []
  const xfers = data.transferHistory || []
  const te = data.transferEconomics || {}

  const hasProductDetail = lines.length > 0
  const [view, setView] = useState('balances')
  const activeView = !hasProductDetail && (view === 'grids' || view === 'products') ? 'balances' : view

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
      filterRows(sums, searchBalances, [
        (row) => row.warehouseName,
        (row) => row.branchName,
        (row) => row.location,
        (row) => row.stockNote,
      ]),
    [sums, searchBalances]
  )

  const filteredLines = useMemo(
    () =>
      filterRows(lines, searchProducts, [
        (row) => row.name,
        (row) => row.category,
      ]),
    [lines, searchProducts]
  )

  const filteredGroups = useMemo(
    () => filterSizeGroups(groups, searchProducts),
    [groups, searchProducts]
  )

  const filteredXfers = useMemo(
    () =>
      filterRows(xfers, searchTransfers, [
        (row) => row.productName,
        (row) => row.fromLabel,
        (row) => row.toLabel,
        (row) => row.routeHint,
        (row) => row.note,
        (row) => row.transferredByName,
      ]),
    [xfers, searchTransfers]
  )

  const {
    selectedIds,
    toggle,
    toggleAll,
    allSelected,
    clear,
  } = useTableSelection(filteredXfers, (t) => t.id)

  const fmtDt = (iso) => fmtDateTime(iso)

  const balanceTotals = filteredSums.reduce(
    (acc, s) => ({
      skus: acc.skus + num(s.distinctSkus),
      qty: acc.qty + num(s.totalPieces),
      value: acc.value + num(s.totalCostValue),
    }),
    { skus: 0, qty: 0, value: 0 }
  )
  const lineTotals = filteredLines.reduce(
    (acc, p) => ({ qty: acc.qty + num(p.quantity), value: acc.value + num(p.lineCostValue) }),
    { qty: 0, value: 0 }
  )
  const xferTotals = filteredXfers.reduce(
    (acc, t) => ({ qty: acc.qty + num(t.quantity), value: acc.value + num(t.totalCostRecorded) }),
    { qty: 0, value: 0 }
  )

  async function deleteSelectedTransfers() {
    if (!selectedIds.length) return
    if (!confirm(`Delete ${selectedIds.length} transfer(s)? Stock movements will be reversed.`)) return
    setBulkDeleting(true)
    try {
      await bulkDeleteLoop(api, '/transfers', selectedIds)
      showSuccess(`Deleted ${selectedIds.length} transfer(s).`)
      clear()
      if (onRefresh) onRefresh()
    } catch (err) {
      showError(err.message || 'Bulk delete failed')
    } finally {
      setBulkDeleting(false)
    }
  }

  return (
    <>
      <div id="warehouse-report-export-root">
        <style>{`
          @media print {
            body * { visibility: hidden !important; }
            #warehouse-report-export-root, #warehouse-report-export-root * { visibility: visible !important; }
            #warehouse-report-export-root {
              position: absolute; left: 0; top: 0; width: 100%;
              padding: 12px;
            }
          }
        `}</style>

        <h1 style={{ fontSize: 22, margin: '0 0 14px', fontWeight: 800, letterSpacing: '-0.02em' }}>
          {title || 'Warehouse Report'}
        </h1>

        <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 800, lineHeight: 1.5 }}>
          Stock here is counted per warehouse (isolated ledger). Outlet stock only changes via Transfers —
          warehouse restock is handled under Purchase → Receive to warehouse or Warehouses → Stock.
        </p>

        {data.dateFiltered === true && (
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720 }}>
            Transfer history filtered from <strong>{data.startDate ?? '…'}</strong> to{' '}
            <strong>{data.endDate ?? '…'}</strong>.
          </p>
        )}
        {data.dateFiltered === false && (
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720 }}>
            Showing all recorded transfers (latest 750). Pick dates above and Filter to narrow economics and lists.
          </p>
        )}
        {r.rollupHint && (
          <div
            role="note"
            style={{
              border: '1px solid var(--warning)',
              background: 'var(--warning-light)',
              padding: '12px 14px',
              borderRadius: 10,
              marginBottom: 18,
              fontSize: 13,
              maxWidth: 720,
              lineHeight: 1.45,
            }}
          >
            {r.rollupHint}
          </div>
        )}

        <ReportTabs
          value={activeView}
          onChange={setView}
          tabs={[
            { id: 'balances', label: 'Balances', count: filteredSums.length },
            hasProductDetail && { id: 'grids', label: 'Size grids', count: filteredGroups.length },
            hasProductDetail && { id: 'products', label: 'Product lines', count: filteredLines.length },
            { id: 'transfers', label: 'Transfers', count: filteredXfers.length },
            { id: 'economics', label: 'Economics' },
          ]}
        />

        <ReportStats
          items={[
            { label: 'Warehouses listed', value: r.warehousesListed ?? sums.length ?? 0 },
            { label: 'SKU lines (Σ rows)', value: r.distinctSkusHedged ?? '—' },
            { label: 'Pieces on hand (Σ)', value: r.totalPieces ?? 0 },
            { label: 'Warehouse stock value', value: fmt(r.totalCostValue ?? 0), tone: 'success' },
          ]}
        />

        {activeView === 'balances' && (
          <>
            <ReportSearch
              value={searchBalances}
              onChange={setSearchBalances}
              placeholder="Search warehouse, branch, note…"
            />
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 44, textAlign: 'center' }}>#</th>
                    <th>Warehouse</th>
                    <th>Linked outlet</th>
                    <th style={{ textAlign: 'right' }}>SKU lines</th>
                    <th style={{ textAlign: 'right' }}>Pieces</th>
                    <th style={{ textAlign: 'right' }}>Value (cost)</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSums.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                        No warehouses match this filter.
                      </td>
                    </tr>
                  )}
                  {filteredSums.map((row, idx) => (
                    <tr key={row.warehouseId}>
                      <TableNumberCell index={idx} />
                      <td style={{ fontWeight: 600 }}>{row.warehouseName}</td>
                      <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                        {row.branchName ?? '—'}{row.location ? ` · ${row.location}` : ''}
                      </td>
                      <td style={{ textAlign: 'right' }}>{row.distinctSkus ?? 0}</td>
                      <td style={{ textAlign: 'right' }}>{row.totalPieces ?? 0}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(row.totalCostValue ?? 0)}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 280 }}>
                        {row.stockNote ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                {filteredSums.length > 0 && (
                  <tfoot>
                    <tr style={TOTAL_ROW_STYLE}>
                      <td colSpan={3}>Total</td>
                      <td style={{ textAlign: 'right' }}>{balanceTotals.skus}</td>
                      <td style={{ textAlign: 'right' }}>{balanceTotals.qty}</td>
                      <td style={{ textAlign: 'right' }}>{fmt(balanceTotals.value)}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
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
              placeholder="Search product or category…"
            />
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 44, textAlign: 'center' }}>#</th>
                    <th>Product</th>
                    <th>Category</th>
                    <th style={{ textAlign: 'right' }}>Qty</th>
                    <th style={{ textAlign: 'right' }}>Unit CP</th>
                    <th style={{ textAlign: 'right' }}>Unit Overhead</th>
                    <th style={{ textAlign: 'right' }}>Unit Total Cost</th>
                    <th style={{ textAlign: 'right' }}>Unit SP</th>
                    <th style={{ textAlign: 'right' }}>Unit Profit</th>
                    <th style={{ textAlign: 'right' }}>Line value</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredLines.length === 0 && (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '24px 0' }}>
                        No products match search.
                      </td>
                    </tr>
                  )}
                  {filteredLines.map((p, idx) => (
                    <tr key={p.productId}>
                      <TableNumberCell index={idx} />
                      <td style={{ fontWeight: 600 }}>{p.name}</td>
                      <td><span className="badge badge-info">{p.category ?? '—'}</span></td>
                      <td style={{ textAlign: 'right' }}>{p.quantity}</td>
                      <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{fmt(p.unitCostPrice ?? 0)}</td>
                      <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{fmt(p.unitCostPriceExpenses ?? 0)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(p.unitTotalCost ?? ((p.unitCostPrice ?? 0) + (p.unitCostPriceExpenses ?? 0)))}</td>
                      <td style={{ textAlign: 'right' }}>{fmt(p.unitPrice ?? 0)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 700, color: (p.unitProfit ?? 0) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                        {fmt(p.unitProfit ?? ((p.unitPrice ?? 0) - (p.unitTotalCost ?? p.unitCostPrice ?? 0)))}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(p.lineCostValue ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
                {filteredLines.length > 0 && (
                  <tfoot>
                    <tr style={TOTAL_ROW_STYLE}>
                      <td colSpan={3}>Total</td>
                      <td style={{ textAlign: 'right' }}>{lineTotals.qty}</td>
                      <td colSpan={5} />
                      <td style={{ textAlign: 'right' }}>{fmt(lineTotals.value)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </>
        )}

        {activeView === 'transfers' && (
          <>
            <ReportSearch
              value={searchTransfers}
              onChange={setSearchTransfers}
              placeholder="Search product, route, from, to, note…"
            />
            {canDeleteTransfers && (
              <TableBulkBar
                selectedCount={selectedIds.length}
                onDelete={deleteSelectedTransfers}
                onClear={clear}
                deleting={bulkDeleting}
                entityLabel="transfer"
              />
            )}
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    {canDeleteTransfers && (
                      <TableSelectHeader
                        checked={allSelected}
                        disabled={!filteredXfers.length || bulkDeleting}
                        onChange={toggleAll}
                      />
                    )}
                    <th style={{ width: 44, textAlign: 'center' }}>#</th>
                    <th>When</th>
                    <th>Route</th>
                    <th>Product</th>
                    <th style={{ textAlign: 'right' }}>Qty</th>
                    <th style={{ textAlign: 'right' }}>Cost</th>
                    <th>From</th>
                    <th>To</th>
                    <th>By</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredXfers.length === 0 && (
                    <tr>
                      <td colSpan={canDeleteTransfers ? 11 : 10} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                        No transfers found for this filter.
                      </td>
                    </tr>
                  )}
                  {filteredXfers.map((t, idx) => (
                    <tr key={t.id}>
                      {canDeleteTransfers && (
                        <TableSelectCell
                          checked={selectedIds.includes(t.id)}
                          disabled={bulkDeleting}
                          onChange={(c) => toggle(t.id, c)}
                        />
                      )}
                      <TableNumberCell index={idx} />
                      <td style={{ fontSize: 12.5, whiteSpace: 'nowrap', color: 'var(--text-muted)' }}>{fmtDt(t.createdAt)}</td>
                      <td><span className="badge badge-info">{t.routeHint || 'Transfer'}</span></td>
                      <td style={{ fontWeight: 600 }}>{t.productName}</td>
                      <td style={{ textAlign: 'right' }}>{t.quantity}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(t.totalCostRecorded ?? 0)}</td>
                      <td>{t.fromLabel}</td>
                      <td>{t.toLabel}</td>
                      <td style={{ fontSize: 13 }}>{t.transferredByName ?? '—'}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 180 }}>{t.note ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
                {filteredXfers.length > 0 && (
                  <tfoot>
                    <tr style={TOTAL_ROW_STYLE}>
                      {canDeleteTransfers && <td />}
                      <td colSpan={4}>Total</td>
                      <td style={{ textAlign: 'right' }}>{xferTotals.qty}</td>
                      <td style={{ textAlign: 'right' }}>{fmt(xferTotals.value)}</td>
                      <td colSpan={4} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </>
        )}

        {activeView === 'economics' && (
          <>
            <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 700 }}>
              Transfer economics (recorded cost, filtered period × scope)
            </h3>
            <ReportStats
              items={[
                { label: 'Transfers in view', value: te.totalLines ?? 0 },
                { label: 'Total movement value', value: fmt(te.totalCostRecorded ?? 0) },
                { label: 'Cost arriving at warehouses', value: fmt(te.inboundToWarehouseCost ?? 0) },
                { label: 'Cost leaving warehouses', value: fmt(te.outboundFromWarehouseCost ?? 0) },
                { label: 'Warehouse → Warehouse', value: fmt(te.warehouseToWarehouseCost ?? 0) },
                { label: 'Warehouse → Branch', value: fmt(te.warehouseToBranchCost ?? 0) },
                { label: 'Branch → Warehouse', value: fmt(te.branchToWarehouseCost ?? 0) },
              ]}
              style={{ marginBottom: 8 }}
            />
          </>
        )}
      </div>
    </>
  )
}
