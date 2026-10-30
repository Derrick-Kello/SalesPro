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
import { fmtDate, fmtDateTime } from '../../utils/dateFormat'
import { groupProductsBySize } from '../../utils/sizeBreakdown'
import { stockValueItems } from '../../utils/reportModels'
import {
  ReportEmpty,
  ReportSearch,
  ReportStats,
  ReportTabs,
  STOCK_VALUE_COLUMN_COUNT,
  SizeGrids,
  StockProductTable,
  StockValueCells,
  StockValueHeaders,
  StockValueTotalCells,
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
  const [searchReceipts, setSearchReceipts] = useState('')
  const [bulkDeleting, setBulkDeleting] = useState(false)

  const r = data.rollup || {}
  const sums = data.summaries || []
  const lines = data.productLines || []
  const xfers = data.transferHistory || []
  const receipts = data.receiptHistory || []
  const te = data.transferEconomics || {}
  // What the movement figures cover, for labels.
  const period = data.dateFiltered ? 'in period' : 'all time'
  // Stock figures are for the end of a past end date, or today.
  const stockWhen = data.stockAsOf ? `on ${fmtDate(data.stockAsOf)}` : 'now'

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
        (row) => row.supplier,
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

  const filteredReceipts = useMemo(
    () =>
      filterRows(receipts, searchReceipts, [
        (row) => row.productName,
        (row) => row.warehouseName,
        (row) => row.supplier,
        (row) => row.receivedByName,
        (row) => row.note,
      ]),
    [receipts, searchReceipts]
  )
  const receiptTotals = filteredReceipts.reduce(
    (acc, t) => ({ qty: acc.qty + num(t.quantity), value: acc.value + num(t.lineValue) }),
    { qty: 0, value: 0 }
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
      low: acc.low + num(s.lowStockLines),
      received: acc.received + num(s.received),
      piecesIn: acc.piecesIn + num(s.piecesIn),
      piecesOut: acc.piecesOut + num(s.piecesOut),
    }),
    { skus: 0, qty: 0, low: 0, received: 0, piecesIn: 0, piecesOut: 0 }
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
          warehouse restock is handled under Purchase → Receive stock or Warehouses → Stock. Stock value is
          cost price plus overhead. Estimated income is the same stock at selling price, and estimated profit
          is the gap between the two.
        </p>

        {data.dateFiltered === true && (
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720 }}>
            Stock received, transferred in and sent out from <strong>{data.startDate ? fmtDate(data.startDate) : 'the start'}</strong> to{' '}
            <strong>{data.endDate ? fmtDate(data.endDate) : 'today'}</strong>.{' '}
            {data.stockAsOf
              ? <>Pieces on hand and stock value are as they stood at the end of <strong>{fmtDate(data.stockAsOf)}</strong>, valued at today&apos;s prices.</>
              : <>Pieces on hand and stock value are today&apos;s levels.</>}
          </p>
        )}
        {data.dateFiltered === false && (
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720 }}>
            Received, in and out cover all time. Pick dates above to see what moved in a period; pieces on hand and stock value are always today&apos;s levels.
          </p>
        )}
        {data.stockAsOf && num(r.unplaced) > 0 && (
          <p role="note" style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720 }}>
            {num(r.unplaced)} pieces were taken off under Warehouses → Stock without a record, so they cannot be placed on this
            date and are left out of the figures above.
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
            { id: 'receipts', label: 'Stock received', count: filteredReceipts.length },
            { id: 'transfers', label: 'Transfers', count: filteredXfers.length },
            { id: 'economics', label: 'Economics' },
          ]}
        />

        <ReportStats
          items={[
            { label: 'Warehouses listed', value: r.warehousesListed ?? sums.length ?? 0 },
            { label: 'SKU lines (Σ rows)', value: r.distinctSkusHedged ?? '—' },
            { label: `Pieces on hand ${stockWhen}`, value: r.totalPieces ?? 0 },
            {
              label: `Stock value ${stockWhen}`,
              value: fmt(r.totalStockValue ?? r.totalCostValue ?? 0),
              sub: `Est. profit ${fmt(r.totalEstimatedProfit ?? 0)}`,
              tone: 'success',
            },
            { label: `Received (${period})`, value: num(r.received), sub: fmt(r.receivedValue ?? 0) },
            { label: `Sent out (${period})`, value: num(r.piecesOut), sub: `${num(r.piecesIn)} transferred in` },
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
                    <StockValueHeaders />
                    <th style={{ textAlign: 'right' }}>Low lines</th>
                    <th style={{ textAlign: 'right' }} title={`Pieces received from suppliers, ${period}`}>Received</th>
                    <th style={{ textAlign: 'right' }} title={`Pieces that arrived by transfer, ${period}`}>Transferred in</th>
                    <th style={{ textAlign: 'right' }} title={`Pieces sent out by transfer, ${period}`}>Sent out</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSums.length === 0 && (
                    <tr>
                      <td colSpan={10 + STOCK_VALUE_COLUMN_COUNT} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                        No warehouses match this filter.
                      </td>
                    </tr>
                  )}
                  {filteredSums.map((row, idx) => (
                    <tr key={row.warehouseId}>
                      <TableNumberCell index={idx} />
                      <td style={{ fontWeight: 600 }}>
                        {row.warehouseName}
                        {row.createdAt && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>
                            since {fmtDate(row.createdAt)}
                          </div>
                        )}
                      </td>
                      <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                        {row.branchName ?? 'Shared'}{row.location ? ` · ${row.location}` : ''}
                      </td>
                      <td style={{ textAlign: 'right' }}>{num(row.distinctSkus)}</td>
                      <td style={{ textAlign: 'right' }}>{num(row.totalPieces)}</td>
                      <StockValueCells row={row} fmt={fmt} />
                      <td style={{ textAlign: 'right', color: num(row.lowStockLines) ? 'var(--warning)' : undefined }}>
                        {num(row.lowStockLines)}
                      </td>
                      <td style={{ textAlign: 'right' }}>{num(row.received)}</td>
                      <td style={{ textAlign: 'right' }}>{num(row.piecesIn)}</td>
                      <td style={{ textAlign: 'right' }}>{num(row.piecesOut)}</td>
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
                      <StockValueTotalCells rows={filteredSums} fmt={fmt} />
                      <td style={{ textAlign: 'right' }}>{balanceTotals.low}</td>
                      <td style={{ textAlign: 'right' }}>{balanceTotals.received}</td>
                      <td style={{ textAlign: 'right' }}>{balanceTotals.piecesIn}</td>
                      <td style={{ textAlign: 'right' }}>{balanceTotals.piecesOut}</td>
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
              placeholder="Search product, category or supplier…"
            />
            <StockProductTable lines={filteredLines} fmt={fmt} movementLabel={period} />
          </>
        )}

        {activeView === 'receipts' && (
          <>
            <ReportSearch
              value={searchReceipts}
              onChange={setSearchReceipts}
              placeholder="Search product, warehouse, supplier…"
            />
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 44, textAlign: 'center' }}>#</th>
                    <th>When</th>
                    <th>Product</th>
                    <th>Warehouse</th>
                    <th style={{ textAlign: 'right' }}>Qty</th>
                    <th style={{ textAlign: 'right' }}>Unit cost</th>
                    <th style={{ textAlign: 'right' }}>Value</th>
                    <th>Supplier</th>
                    <th>Received by</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReceipts.length === 0 && (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '28px 0' }}>
                        No stock was received into these warehouses {data.dateFiltered ? 'in this period' : 'yet'}.
                      </td>
                    </tr>
                  )}
                  {filteredReceipts.map((t, idx) => (
                    <tr key={t.id}>
                      <TableNumberCell index={idx} />
                      <td style={{ fontSize: 12.5, whiteSpace: 'nowrap', color: 'var(--text-muted)' }}>{fmtDt(t.createdAt)}</td>
                      <td style={{ fontWeight: 600 }}>{t.productName}</td>
                      <td>{t.warehouseName}</td>
                      <td style={{ textAlign: 'right' }}>{t.quantity}</td>
                      <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{fmt(t.unitCost ?? 0)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(t.lineValue ?? 0)}</td>
                      <td>{t.supplier ?? '—'}</td>
                      <td style={{ fontSize: 13 }}>{t.receivedByName ?? '—'}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 180 }}>{t.note ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
                {filteredReceipts.length > 0 && (
                  <tfoot>
                    <tr style={TOTAL_ROW_STYLE}>
                      <td colSpan={4}>Total</td>
                      <td style={{ textAlign: 'right' }}>{receiptTotals.qty}</td>
                      <td />
                      <td style={{ textAlign: 'right' }}>{fmt(receiptTotals.value)}</td>
                      <td colSpan={3} />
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
            <h3 style={{ margin: '18px 0 12px', fontSize: 15, fontWeight: 700 }}>Stock {stockWhen}</h3>
            <ReportStats
              items={[
                { label: 'SKU lines', value: num(r.distinctSkusHedged) },
                { label: 'Pieces on hand', value: num(r.totalPieces) },
                ...stockValueItems(r, fmt),
                { label: 'Low stock lines', value: num(r.lowStockLines), tone: 'warning' },
                { label: `Transfers in (${period})`, value: num(r.transfersIn) },
                { label: `Transfers out (${period})`, value: num(r.transfersOut) },
              ]}
              style={{ marginBottom: 8 }}
            />
          </>
        )}
      </div>
    </>
  )
}
