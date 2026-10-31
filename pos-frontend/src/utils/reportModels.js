/**
 * Builds the export model (see reportExport.js) for each report on the
 * Reports tab. Kept free of React so it can be unit-tested directly.
 */
import { fmtDate, fmtDateTime } from './dateFormat'
import { groupProductsBySize } from './sizeBreakdown'

const num = (n) => Number(n) || 0
const sum = (rows, pick) => rows.reduce((acc, r) => acc + num(pick(r)), 0)
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
const pieces = (n) => `${num(n)} ${num(n) === 1 ? 'pc' : 'pcs'}`
/** money() returns { text, value } in exports and a plain string on screen. */
const moneyText = (cell) => (cell && typeof cell === 'object' ? cell.text ?? '' : String(cell ?? ''))

/**
 * Stock on hand split the same way on the branches and warehouse reports.
 * `r` carries the backend's stockValueFigures fields; `money` formats a number.
 * Profit carries a colour for the on-screen cards; exports ignore it.
 */
export function stockValueItems(r, money) {
  const profit = num(r.totalEstimatedProfit)
  return [
    { label: 'Cost value (CP)', value: money(num(r.totalCostPriceValue)) },
    { label: 'Overhead', value: money(num(r.totalOverhead)) },
    { label: 'Stock value (CP + overhead)', value: money(num(r.totalStockValue)) },
    { label: 'Estimated income', value: money(num(r.totalEstimatedIncome ?? r.totalRetailValue)) },
    {
      label: 'Estimated profit',
      value: money(profit),
      color: profit >= 0 ? 'var(--success)' : 'var(--danger)',
    },
  ]
}

/** Per-row stock value cells, in the order of STOCK_VALUE_COLUMNS. */
const STOCK_VALUE_COLUMNS = ['Cost value', 'Overhead', 'Stock value', 'Est. income', 'Est. profit']
const stockValueCells = (r, money) => [
  money(num(r.totalCostPriceValue)),
  money(num(r.totalOverhead)),
  money(num(r.totalStockValue)),
  money(num(r.totalEstimatedIncome ?? r.totalRetailValue)),
  money(num(r.totalEstimatedProfit)),
]
const stockValueTotals = (rows, money) => [
  money(sum(rows, (r) => r.totalCostPriceValue)),
  money(sum(rows, (r) => r.totalOverhead)),
  money(sum(rows, (r) => r.totalStockValue)),
  money(sum(rows, (r) => r.totalEstimatedIncome ?? r.totalRetailValue)),
  money(sum(rows, (r) => r.totalEstimatedProfit)),
]

/**
 * What each report can leave out of a download. Every report offers the same
 * kind of choice the sales report does, so Reports.jsx renders one modal for
 * all of them. Ids are shared: 'both' is always valid, 'lines' is always the
 * detail table(s), 'grids'/'summary' is the report's headline shape.
 */
export const REPORT_EXPORT_LAYOUTS = {
  'sales-report': [
    { id: 'grids', label: 'Size grids only', hint: 'One block per product and colour, sizes across the top — the client format.' },
    { id: 'lines', label: 'Size line table only', hint: 'One row per size with quantity and revenue, for reconciling figures.' },
    { id: 'both', label: 'Both', hint: 'Size grids first, then the size line table.' },
  ],
  'warehouse-report': [
    { id: 'grids', label: 'Size grids only', hint: 'Warehouse stock as one block per product and colour, sizes across the top. Needs a single warehouse selected.' },
    { id: 'lines', label: 'Detail tables only', hint: 'Warehouse balances, product lines and the transfer history as flat tables.' },
    { id: 'both', label: 'Both', hint: 'Size grids first, then the detail tables.' },
  ],
  'branches-report': [
    { id: 'grids', label: 'Size grids only', hint: 'Outlet stock as one block per product and colour, sizes across the top. Needs a single branch selected.' },
    { id: 'lines', label: 'Detail tables only', hint: 'Branch profiles, product lines and the staff list as flat tables.' },
    { id: 'both', label: 'Both', hint: 'Size grids first, then the detail tables.' },
  ],
  'stock-alerts': [
    { id: 'grids', label: 'Size grids only', hint: 'Stock on hand as one block per product and colour, sizes across the top.' },
    { id: 'lines', label: 'Stock line table only', hint: 'One row per stock line with quantity, alert level and status.' },
    { id: 'both', label: 'Both', hint: 'Size grids first, then the stock line table.' },
  ],
  payments: [
    { id: 'summary', label: 'Summary only', hint: 'Week totals without the day-by-day table.' },
    { id: 'lines', label: 'Daily breakdown only', hint: 'One row per day with transactions and revenue.' },
    { id: 'both', label: 'Both', hint: 'Summary figures first, then the daily breakdown.' },
  ],
  'profit-loss': [
    { id: 'summary', label: 'Figures only', hint: 'The profit and loss lines without the per-outlet breakdown.' },
    { id: 'lines', label: 'Branch breakdown only', hint: 'Discounts and shipping per outlet.' },
    { id: 'both', label: 'Both', hint: 'Figures first, then the per-outlet breakdown.' },
  ],
  'shipping-report': [
    { id: 'summary', label: 'Summary only', hint: 'The shipping account totals without the tables.' },
    { id: 'lines', label: 'Tables only', hint: 'Shipments, shipping expenses and the per-branch breakdown.' },
    { id: 'both', label: 'Both', hint: 'Account totals first, then the tables.' },
  ],
  'expenses-report': [
    { id: 'summary', label: 'Summary only', hint: 'Totals with the category, branch and month breakdowns.' },
    { id: 'lines', label: 'Expense list only', hint: 'One row per expense with date, category, branch and amount.' },
    { id: 'both', label: 'Both', hint: 'Summary and breakdowns first, then the expense list.' },
  ],
  'user-report': [
    { id: 'summary', label: 'Summary only', hint: 'Team totals without the per-user table.' },
    { id: 'lines', label: 'User table only', hint: 'One row per user with sales count and revenue.' },
    { id: 'both', label: 'Both', hint: 'Team totals first, then the per-user table.' },
  ],
}

export function exportLayoutsFor(type) {
  return REPORT_EXPORT_LAYOUTS[type] || []
}

/**
 * The profit & loss lines, in one place so the on-screen figures table and the
 * export list exactly the same rows. `money` formats a currency amount — the
 * export passes makeMoney() (a { text, value } cell), the screen passes fmt().
 */
export function profitLossFigures(data = {}, money = (n) => n) {
  const figures = [
    { label: 'Sales (completed)', value: money(data.salesMade) },
    { label: 'Sales returns', value: money(data.salesReturns) },
    { label: 'Net revenue / Selling Price (SP)', value: money(data.sellingPrice ?? data.netRevenue) },
    { label: 'Cost Price (CP)', value: money(data.costPrice) },
    { label: 'Overhead Cost', value: money(data.costPriceExpenses) },
    { label: 'Total Cost (CP + Overhead)', value: money(data.totalCost ?? data.costOfGoodsSold) },
    { label: 'Total discounts (on sales)', value: money(data.totalDiscountApplied) },
    { label: 'Outstanding (partial invoices)', value: money(data.outstandingReceivables) },
    { label: 'Open partial invoices #', value: num(data.partiallyPaidSalesCount) },
    { label: 'Inventory purchases', value: money(data.inventoryPurchases) },
    { label: 'Purchase returns', value: money(data.purchaseReturns) },
    { label: 'Total expenses (paid from overhead, not in net profit)', value: money(data.totalExpenses) },
    {
      label: 'Overhead balance (Overhead − Expenses)',
      value: money(data.overheadBalance),
      color: num(data.overheadBalance) >= 0 ? 'var(--success)' : 'var(--danger)',
    },
    { label: 'Payments received', value: money(data.totalPaymentsReceived) },
    { label: 'Cost of goods sold (COGS)', value: money(data.costOfGoodsSold) },
    { label: 'Gross profit / Calculated profit (SP − Total Cost)', value: money(data.calculatedProfit ?? data.grossProfit) },
    {
      label: 'Net profit',
      value: money(data.netProfit),
      color: num(data.netProfit) >= 0 ? 'var(--success)' : 'var(--danger)',
    },
    { label: 'Completed sales #', value: num(data.completedTransactionCount) },
    { label: 'Refunded sales #', value: num(data.refundedTransactionCount) },
  ]
  // Shipping is its own account: listed for reference, never added into
  // revenue or profit above. The server only sends it to users allowed to see it.
  if (data.shipping) {
    figures.push(
      { label: 'Shipping charged (separate account, not in profit)', value: money(data.shipping.charged), separate: true },
      { label: 'Shipping expenses (separate account, not in profit)', value: money(data.shipping.expenses), separate: true },
      { label: 'Shipping balance (separate account, not in profit)', value: money(data.shipping.balance), separate: true },
    )
  }
  return figures
}

/**
 * Turn a loaded report payload into the shared export model
 * (see utils/reportExport.js). Used by both the CSV and the PDF download.
 *
 * `layout` picks what goes in the file (see REPORT_EXPORT_LAYOUTS): 'both'
 * keeps everything, 'lines' keeps only the detail table(s), and
 * 'grids'/'summary' keeps only the headline shape.
 */
export function buildReportModel({ type, data, title, meta, money, layout = 'both' }) {
  const model = { title, filename: type, meta, sections: [] }

  // 'grids'/'summary' = headline shape only, 'lines' = detail table(s), 'both'.
  const wantHead = layout !== 'lines'
  const wantLines = layout !== 'grids' && layout !== 'summary'
  if (layout && layout !== 'both') model.filename = `${type}-${layout}`

  if (type === 'sales-report') {
    const rows = Array.isArray(data) ? data : []
    const groups = groupProductsBySize(
      rows.map((p) => ({
        name: p.name,
        category: p.category,
        quantity: p.totalQuantity,
        value: p.totalRevenue,
        costPrice: p.costPrice,
        costPriceExpenses: p.costPriceExpenses,
        totalCost: p.totalCost,
        sellingPrice: p.sellingPrice,
        totalCostOfGoods: p.totalCostOfGoods,
        totalProfit: p.totalProfit,
      })),
    )
    const totalQty = sum(rows, (p) => p.totalQuantity)
    const totalRevenue = sum(rows, (p) => p.totalRevenue)
    const totalCostOfGoods = sum(rows, (p) => p.totalCostOfGoods)
    const totalProfit = sum(rows, (p) => p.totalProfit)

    model.orientation = 'landscape'

    model.sections.push({
      kind: 'stats',
      title: 'Summary',
      items: [
        { label: 'Products sold', value: groups.length },
        { label: 'Size lines', value: sum(groups, (g) => g.cells.length) },
        { label: 'Pieces sold', value: totalQty },
        { label: 'Total Cost (CP + Overhead)', value: money(totalCostOfGoods) },
        { label: 'Revenue (SP)', value: money(totalRevenue) },
        { label: 'Calculated Profit (P)', value: money(totalProfit) },
      ],
    })

    if (wantHead) model.sections.push(sizeMatrixSection(groups, money, 'Quantity sold by product and size'))

    if (wantLines) {
      const detail = groups.flatMap((g) =>
        g.cells.map((c) => [
          g.product,
          c.label,
          g.category ?? '—',
          money(c.costPrice),
          money(c.costPriceExpenses),
          money(c.totalCost),
          money(c.sellingPrice),
          num(c.quantity),
          money(c.totalCostOfGoods),
          money(c.value),
          money(c.totalProfit),
        ]),
      )
      model.sections.push({
        kind: 'table',
        title: 'Size lines (detail)',
        columns: ['#', 'Product', 'Size', 'Category', 'Unit CP', 'Unit Overhead', 'Unit Total Cost', 'Unit SP', 'Qty sold', 'Total Cost', 'Revenue', 'Profit (P)'],
        align: ['right', 'left', 'left', 'left', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right'],
        rows: detail.map((r, i) => [i + 1, ...r]),
        footer: detail.length ? ['', 'Total', '', '', '', '', '', '', totalQty, money(totalCostOfGoods), money(totalRevenue), money(totalProfit)] : null,
      })
    }
    return model
  }

  if (type === 'payments') {
    const days = data.dailyBreakdown || []
    const daysWithSales = days.filter((d) => num(d.revenue) > 0)
    const best = days.reduce((b, d) => (!b || num(d.revenue) > num(b.revenue) ? d : b), null)

    if (wantHead) {
      model.sections.push({
        kind: 'stats',
        title: 'Summary',
        items: [
          { label: 'Weekly revenue', value: money(data.totalRevenue) },
          { label: 'Transactions', value: num(data.totalTransactions) },
          { label: 'Trading days', value: daysWithSales.length },
          {
            label: 'Avg per trading day',
            value: money(daysWithSales.length ? num(data.totalRevenue) / daysWithSales.length : 0),
          },
          { label: 'Best day', value: best ? `${fmtDate(best.date)} — ${moneyText(money(best.revenue))}` : '—' },
        ],
      })
    }

    if (wantLines) {
      model.sections.push({
        kind: 'table',
        title: 'Daily revenue',
        columns: ['Date', 'Transactions', 'Revenue'],
        align: ['left', 'right', 'right'],
        rows: days.map((d) => [
          { text: fmtDate(d.date), value: d.date },
          num(d.transactions),
          money(d.revenue),
        ]),
        footer: days.length
          ? ['Total', sum(days, (d) => d.transactions), money(sum(days, (d) => d.revenue))]
          : null,
      })
    }
    return model
  }

  if (type === 'profit-loss') {
    if (wantHead) {
      model.sections.push({
        kind: 'stats',
        title: 'Summary',
        items: profitLossFigures(data, money).map((f) => ({ label: f.label, value: f.value })),
      })
      if (num(data.outstandingReceivables) > 0.02) {
        model.sections.push({
          kind: 'note',
          text: `Open balances on partial checkouts: ${moneyText(money(data.outstandingReceivables))} still owed across ${num(data.partiallyPaidSalesCount)} invoice(s). That cash is not reflected in Payments received until it is settled.`,
        })
      }
    }

    const rows = data.discountShippingByBranch || []
    const seeShipping = data.totalShippingCharges != null
    if (wantLines && rows.length) {
      model.sections.push({
        kind: 'table',
        title: `${seeShipping ? 'Discounts & shipping' : 'Discounts'} ${data.branchId == null ? 'by branch' : 'for branch'}`,
        columns: seeShipping ? ['Branch', 'Discounts applied', 'Shipping charged'] : ['Branch', 'Discounts applied'],
        align: seeShipping ? ['left', 'right', 'right'] : ['left', 'right'],
        rows: rows.map((r) => (seeShipping
          ? [r.branchName, money(r.totalDiscount), money(r.totalShipping)]
          : [r.branchName, money(r.totalDiscount)])),
        footer: [
          `Total (${data.branchId == null ? 'branches shown' : 'this branch'})`,
          money(data.totalDiscountApplied),
          ...(seeShipping ? [money(data.totalShippingCharges)] : []),
        ],
      })
    }
    const overheadRows = data.overheadByBranch || []
    if (wantLines && overheadRows.length) {
      model.sections.push({
        kind: 'table',
        title: `Overhead ${data.branchId == null ? 'by branch' : 'for branch'}`,
        columns: ['Branch', 'Overhead from sales', 'Expenses', 'Overhead balance'],
        align: ['left', 'right', 'right', 'right'],
        rows: overheadRows.map((r) => [r.branchName, money(r.overheadCollected), money(r.expenses), money(r.balance)]),
        footer: [
          `Total (${data.branchId == null ? 'branches shown' : 'this branch'})`,
          money(sum(overheadRows, (r) => r.overheadCollected)),
          money(sum(overheadRows, (r) => r.expenses)),
          money(sum(overheadRows, (r) => r.balance)),
        ],
      })
    }
    return model
  }

  if (type === 'shipping-report') {
    const a = data.account || {}
    if (wantHead) {
      model.sections.push({
        kind: 'stats',
        title: 'Shipping account',
        items: [
          { label: 'Shipping charged on sales', value: money(a.saleShipping) },
          { label: 'Shipping recorded by hand', value: money(a.manualShipping) },
          { label: 'Total shipping charged', value: money(a.charged) },
          { label: 'Shipping expenses', value: money(a.expenses) },
          { label: 'Shipping balance', value: money(a.balance) },
        ],
      })
      model.sections.push({
        kind: 'note',
        text: 'Shipping is an independent account. These figures are not part of revenue, expenses, gross profit or net profit.',
      })
    }
    if (wantLines) {
      const history = data.history || []
      model.sections.push({
        kind: 'table',
        title: 'Shipments',
        columns: ['Date', 'Sent by', 'Sent to', 'Destination', 'Status', 'Source', 'Price'],
        align: ['left', 'left', 'left', 'left', 'left', 'left', 'right'],
        rows: history.map((r) => [
          { text: fmtDate(r.date), value: r.date },
          oneLine(r.senderName),
          oneLine(`${r.recipientName || ''}${r.recipientPhone ? ` (${r.recipientPhone})` : ''}`),
          oneLine(r.destination || ''),
          r.counted ? oneLine(r.status) : `${oneLine(r.status)} (not counted)`,
          r.source === 'SALE' ? `POS sale #${r.saleId}` : 'Recorded',
          money(r.price),
        ]),
        footer: history.length ? ['Total counted', '', '', '', '', '', money(a.charged)] : null,
      })
      const expenses = data.expenses || []
      model.sections.push({
        kind: 'table',
        title: 'Shipping expenses',
        columns: ['Date', 'Title', 'Branch', 'Note', 'Amount'],
        align: ['left', 'left', 'left', 'left', 'right'],
        rows: expenses.map((e) => [
          { text: fmtDate(e.date), value: e.date },
          oneLine(e.title),
          oneLine(e.branch?.name || ''),
          oneLine(e.note || ''),
          money(e.amount),
        ]),
        footer: expenses.length ? ['Total', '', '', '', money(a.expenses)] : null,
      })
      const byBranch = data.byBranch || []
      if (byBranch.length) {
        model.sections.push({
          kind: 'table',
          title: 'By branch',
          columns: ['Branch', 'Shipments', 'Charged', 'Expenses', 'Balance'],
          align: ['left', 'right', 'right', 'right', 'right'],
          rows: byBranch.map((b) => [b.branchName, num(b.shipments), money(b.charged), money(b.expenses), money(b.balance)]),
          footer: ['Total', sum(byBranch, (b) => b.shipments), money(a.charged), money(a.expenses), money(a.balance)],
        })
      }
    }
    return model
  }

  if (type === 'expenses-report') {
    const t = data.summary || {}
    const share = (n) => `${num(n).toFixed(1)}%`
    if (wantHead) {
      model.sections.push({
        kind: 'stats',
        title: 'Summary',
        items: [
          { label: 'Total expenses', value: money(t.total) },
          { label: 'Expenses recorded', value: num(t.count) },
          { label: 'Average expense', value: money(t.average) },
          { label: 'Salary payouts', value: money(t.salaryTotal) },
          { label: 'Top category', value: t.topCategory ? `${t.topCategory.name} (${moneyText(money(t.topCategory.total))})` : '-' },
        ],
      })
      const byCategory = data.byCategory || []
      model.sections.push({
        kind: 'table',
        title: 'By category',
        columns: ['Category', 'Expenses', 'Amount', 'Share'],
        align: ['left', 'right', 'right', 'right'],
        rows: byCategory.map((c) => [oneLine(c.categoryName), num(c.count), money(c.total), share(c.share)]),
        footer: byCategory.length ? ['Total', num(t.count), money(t.total), '100%'] : null,
      })
      const byBranch = data.byBranch || []
      if (byBranch.length > 1) {
        model.sections.push({
          kind: 'table',
          title: 'By branch',
          columns: ['Branch', 'Expenses', 'Amount', 'Share'],
          align: ['left', 'right', 'right', 'right'],
          rows: byBranch.map((b) => [oneLine(b.branchName), num(b.count), money(b.total), share(b.share)]),
          footer: ['Total', num(t.count), money(t.total), '100%'],
        })
      }
      const byMonth = data.byMonth || []
      if (byMonth.length > 1) {
        model.sections.push({
          kind: 'table',
          title: 'By month',
          columns: ['Month', 'Expenses', 'Amount', 'Share'],
          align: ['left', 'right', 'right', 'right'],
          rows: byMonth.map((m) => [monthLabel(m.month), num(m.count), money(m.total), share(m.share)]),
          footer: ['Total', num(t.count), money(t.total), '100%'],
        })
      }
    }
    if (wantLines) model.sections.push(expenseListSection(data.expenses || [], money))
    return model
  }

  if (type === 'user-report') {
    const rows = Array.isArray(data) ? data : []
    const totalSales = sum(rows, (c) => c.totalSales)
    const totalRevenue = sum(rows, (c) => c.totalRevenue)

    if (wantHead) {
      model.sections.push({
        kind: 'stats',
        title: 'Summary',
        items: [
          { label: 'Users selling', value: rows.length },
          { label: 'Sales closed', value: totalSales },
          { label: 'Revenue', value: money(totalRevenue) },
          { label: 'Average sale', value: money(totalSales ? totalRevenue / totalSales : 0) },
          { label: 'Top user', value: rows[0]?.fullName || rows[0]?.username || '—' },
        ],
      })
    }

    if (wantLines) {
      model.sections.push({
        kind: 'table',
        title: 'Sales by user',
        columns: ['#', 'Name', 'Username', 'Sales', 'Revenue', 'Share'],
        align: ['right', 'left', 'left', 'right', 'right', 'right'],
        rows: rows.map((c, i) => [
          i + 1,
          c.fullName,
          c.username,
          num(c.totalSales),
          money(c.totalRevenue),
          totalRevenue ? `${((num(c.totalRevenue) / totalRevenue) * 100).toFixed(1)}%` : '—',
        ]),
        footer: rows.length
          ? ['', 'Total', '', totalSales, money(totalRevenue), totalRevenue ? '100%' : '—']
          : null,
      })
    }
    return model
  }

  if (type === 'stock-alerts') {
    const rows = data.inventory || []
    const groups = groupProductsBySize(
      rows.map((i) => ({
        name: i.product?.name,
        category: i.product?.category,
        quantity: i.quantity,
        value: 0,
      })),
    )

    model.sections.push({
      kind: 'stats',
      title: 'Summary',
      items: [
        { label: 'Low stock items', value: num(data.lowStockCount) },
        { label: 'Stock lines listed', value: rows.length },
        { label: 'Products', value: groups.length },
        { label: 'Pieces on hand', value: sum(rows, (i) => i.quantity) },
      ],
    })

    if (wantHead) {
      model.sections.push(
        sizeMatrixSection(groups, money, 'Pieces on hand by product and size', { withValue: false }),
      )
    }

    if (wantLines) {
      model.sections.push({
        kind: 'table',
        title: 'Stock levels',
        columns: ['#', 'Product', 'Category', 'Branch', 'Stock', 'Alert level', 'Supplier', 'Status'],
        align: ['right', 'left', 'left', 'left', 'right', 'right', 'left', 'left'],
        rows: rows.map((i, idx) => [
          idx + 1,
          i.product?.name ?? '—',
          i.product?.category ?? '—',
          i.branch?.name ?? '—',
          num(i.quantity),
          num(i.lowStockAlert),
          i.supplier || '—',
          i.isLowStock ? 'Low' : 'OK',
        ]),
        footer: rows.length
          ? ['', 'Total', '', '', sum(rows, (i) => i.quantity), '', '', `${rows.filter((i) => i.isLowStock).length} low`]
          : null,
      })
    }
    return model
  }

  if (type === 'branches-report') {
    const r = data.rollup || {}
    const t = data.trading || {}
    const sums = data.summaries || []
    const lines = data.productLines || []
    const staff = data.staff || []

    model.sections.push({
      kind: 'stats',
      title: 'Summary',
      items: [
        { label: 'Branches listed', value: num(r.branchesListed ?? sums.length) },
        { label: 'Active branches', value: num(r.activeBranches) },
        { label: 'Staff on the books', value: num(r.staffCount) },
        { label: 'Staff without a branch', value: num(r.unassignedStaff) },
        { label: 'Warehouses without a branch', value: num(r.unlinkedWarehouses) },
        { label: 'SKU lines', value: num(r.distinctSkus) },
        { label: data.stockAsOf ? `Pieces on shelves on ${fmtDate(data.stockAsOf)}` : 'Pieces on shelves now', value: num(r.totalPieces) },
        ...stockValueItems(r, money),
        { label: 'Low stock lines', value: num(r.lowStockLines) },
      ],
    })
    model.sections.push({
      kind: 'stats',
      title: 'Trading in the selected period',
      items: [
        { label: 'Sales closed', value: num(t.salesCount) },
        { label: 'Revenue', value: money(t.salesRevenue) },
        { label: 'Items sold', value: num(t.itemsSold) },
        { label: 'Average sale', value: money(t.averageSale) },
        { label: 'Discounts given', value: money(t.totalDiscount) },
        t.totalShipping != null && { label: 'Shipping charged', value: money(t.totalShipping) },
        { label: 'Expenses', value: money(t.totalExpenses) },
        { label: 'Revenue less expenses', value: money(t.netOfExpenses) },
        { label: 'Transfers in', value: num(t.transfersIn) },
        { label: 'Transfers out', value: num(t.transfersOut) },
      ].filter(Boolean),
    })

    if (wantHead) {
      const groups = groupProductsBySize(
        lines.map((p) => ({
          name: p.name,
          category: p.category,
          quantity: p.quantity,
          value: p.lineCostValue,
        })),
      )
      if (!groups.length) {
        model.sections.push({
          kind: 'note',
          text: 'Size grids need a single branch in scope — pick one in the branch filter above and download again.',
        })
      } else {
        model.sections.push(sizeMatrixSection(groups, money, 'Stock on hand by product and size'))
      }
    }

    if (wantLines) {
      model.sections.push({
        kind: 'table',
        title: 'Branch profiles and figures',
        columns: [
          '#', 'Branch', 'Location', 'Phone', 'Status', 'Opened', 'Staff', 'Warehouses',
          'SKU lines', 'Pieces', ...STOCK_VALUE_COLUMNS, 'Low lines', 'Sales', 'Revenue', 'Expenses',
        ],
        align: [
          'right', 'left', 'left', 'left', 'left', 'left', 'right', 'right',
          'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right',
        ],
        rows: sums.map((b, i) => [
          i + 1,
          b.branchName,
          b.location || '—',
          b.phone || '—',
          b.isActive ? 'Active' : 'Inactive',
          { text: fmtDate(b.createdAt), value: b.createdAt ?? '' },
          num(b.staffCount),
          num(b.warehouseCount),
          num(b.distinctSkus),
          num(b.totalPieces),
          ...stockValueCells(b, money),
          num(b.lowStockLines),
          num(b.salesCount),
          money(b.salesRevenue),
          money(b.totalExpenses),
        ]),
        footer: sums.length
          ? [
              '', 'Total', '', '', '', '',
              sum(sums, (b) => b.staffCount),
              sum(sums, (b) => b.warehouseCount),
              sum(sums, (b) => b.distinctSkus),
              sum(sums, (b) => b.totalPieces),
              ...stockValueTotals(sums, money),
              sum(sums, (b) => b.lowStockLines),
              sum(sums, (b) => b.salesCount),
              money(sum(sums, (b) => b.salesRevenue)),
              money(sum(sums, (b) => b.totalExpenses)),
            ]
          : null,
      })

      if (lines.length) {
        model.sections.push(productDetailSection(lines, money, 'Product detail (single branch)'))
      }

      model.sections.push({
        kind: 'table',
        title: 'Staff by branch',
        columns: ['#', 'Name', 'Username', 'Role', 'Branch', 'Sales', 'Revenue', 'Status'],
        align: ['right', 'left', 'left', 'left', 'left', 'right', 'right', 'left'],
        rows: staff.map((u, i) => [
          i + 1,
          u.fullName,
          u.username,
          u.role,
          u.branchName ?? '—',
          num(u.salesCount),
          money(u.salesRevenue),
          u.isActive ? 'Active' : 'Disabled',
        ]),
        footer: staff.length
          ? [
              '', 'Total', '', '', '',
              sum(staff, (u) => u.salesCount),
              money(sum(staff, (u) => u.salesRevenue)),
              '',
            ]
          : null,
      })
    }
    return model
  }

  if (type === 'warehouse-report') {
    const r = data.rollup || {}
    const te = data.transferEconomics || {}
    const sums = data.summaries || []
    const lines = data.productLines || []
    const xfers = data.transferHistory || []
    const receipts = data.receiptHistory || []
    const period = data.dateFiltered ? 'in period' : 'all time'

    model.sections.push({
      kind: 'stats',
      title: 'Summary',
      items: [
        { label: 'Warehouses listed', value: num(r.warehousesListed ?? sums.length) },
        { label: 'SKU lines (sum of rows)', value: r.distinctSkusHedged ?? '—' },
        { label: data.stockAsOf ? `Pieces on hand on ${fmtDate(data.stockAsOf)}` : 'Pieces on hand now', value: num(r.totalPieces) },
        ...stockValueItems(r, money),
        { label: 'Low stock lines', value: num(r.lowStockLines) },
        { label: `Pieces received (${period})`, value: num(r.received) },
        { label: `Value received (${period})`, value: money(r.receivedValue) },
        { label: `Pieces transferred in (${period})`, value: num(r.piecesIn) },
        { label: `Pieces sent out (${period})`, value: num(r.piecesOut) },
      ],
    })
    model.sections.push({
      kind: 'stats',
      title: 'Transfer economics (filtered period × scope)',
      items: [
        { label: 'Transfers in view', value: num(te.totalLines) },
        { label: 'Total movement value', value: money(te.totalCostRecorded) },
        { label: 'Cost arriving at warehouses', value: money(te.inboundToWarehouseCost) },
        { label: 'Cost leaving warehouses', value: money(te.outboundFromWarehouseCost) },
        { label: 'Warehouse → Warehouse', value: money(te.warehouseToWarehouseCost) },
        { label: 'Warehouse → Branch', value: money(te.warehouseToBranchCost) },
        { label: 'Branch → Warehouse', value: money(te.branchToWarehouseCost) },
      ],
    })

    if (wantHead) {
      const groups = groupProductsBySize(
        lines.map((p) => ({
          name: p.name,
          category: p.category,
          quantity: p.quantity,
          value: p.lineCostValue,
        })),
      )
      if (!groups.length) {
        model.sections.push({
          kind: 'note',
          text: 'Size grids need a single warehouse in scope — pick one in the Warehouse filter above and download again.',
        })
      } else {
        model.sections.push(sizeMatrixSection(groups, money, 'Stock on hand by product and size'))
      }
    }

    if (wantLines) {
      model.sections.push({
        kind: 'table',
        title: 'Warehouse balances',
        columns: [
          '#', 'Warehouse', 'Linked outlet', 'Opened', 'SKU lines', 'Pieces',
          ...STOCK_VALUE_COLUMNS, 'Low lines', 'Received', 'Transferred in', 'Sent out', 'Note',
        ],
        align: [
          'right', 'left', 'left', 'left', 'right', 'right',
          'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'left',
        ],
        rows: sums.map((s, i) => [
          i + 1,
          s.warehouseName,
          [s.branchName ?? '—', s.location].filter(Boolean).join(' · '),
          { text: fmtDate(s.createdAt), value: s.createdAt ?? '' },
          num(s.distinctSkus),
          num(s.totalPieces),
          ...stockValueCells(s, money),
          num(s.lowStockLines),
          num(s.received),
          num(s.piecesIn),
          num(s.piecesOut),
          oneLine(s.stockNote) || '—',
        ]),
        footer: sums.length
          ? [
              '', 'Total', '', '',
              sum(sums, (s) => s.distinctSkus),
              sum(sums, (s) => s.totalPieces),
              ...stockValueTotals(sums, money),
              sum(sums, (s) => s.lowStockLines),
              sum(sums, (s) => s.received),
              sum(sums, (s) => s.piecesIn),
              sum(sums, (s) => s.piecesOut),
              '',
            ]
          : null,
      })

      if (lines.length) {
        model.sections.push(productDetailSection(lines, money, 'Product detail (single warehouse)', { moves: true }))
      }

      model.sections.push({
        kind: 'table',
        title: `Stock received (${period})`,
        columns: ['#', 'When', 'Product', 'Warehouse', 'Qty', 'Unit cost', 'Value', 'Supplier', 'Received by', 'Note'],
        align: ['right', 'left', 'left', 'left', 'right', 'right', 'right', 'left', 'left', 'left'],
        rows: receipts.map((t, i) => [
          i + 1,
          { text: fmtDateTime(t.createdAt), value: t.createdAt ?? '' },
          t.productName,
          t.warehouseName,
          num(t.quantity),
          money(t.unitCost),
          money(t.lineValue),
          t.supplier ?? '—',
          t.receivedByName ?? '—',
          oneLine(t.note) || '—',
        ]),
        footer: receipts.length
          ? ['', 'Total', '', '', sum(receipts, (t) => t.quantity), '', money(sum(receipts, (t) => t.lineValue)), '', '', '']
          : null,
      })

      model.sections.push({
        kind: 'table',
        title: 'Transfer history',
        columns: ['#', 'When', 'Route', 'Product', 'Qty', 'Cost', 'From', 'To', 'By', 'Note'],
        align: ['right', 'left', 'left', 'left', 'right', 'right', 'left', 'left', 'left', 'left'],
        rows: xfers.map((t, i) => [
          i + 1,
          { text: fmtDateTime(t.createdAt), value: t.createdAt ?? '' },
          t.routeHint || 'Transfer',
          t.productName,
          num(t.quantity),
          money(t.totalCostRecorded),
          t.fromLabel ?? '—',
          t.toLabel ?? '—',
          t.transferredByName ?? '—',
          oneLine(t.note) || '—',
        ]),
        footer: xfers.length
          ? [
              '',
              'Total',
              '',
              '',
              sum(xfers, (t) => t.quantity),
              money(sum(xfers, (t) => t.totalCostRecorded)),
              '',
              '',
              '',
              '',
            ]
          : null,
      })
    }
    return model
  }

  return model
}

/** One row per product on hand, shared by the branches and warehouse reports. */
/** "2026-10" -> "Oct 2026". */
export function monthLabel(ym) {
  const [y, m] = String(ym || '').split('-').map(Number)
  if (!y || !m) return String(ym || '')
  return new Date(y, m - 1, 1).toLocaleString('en-GB', { month: 'short', year: 'numeric' })
}

/** One row per expense. Shared by the Expenses report and the All Expenses export. */
export function expenseListSection(expenses, money, title = 'Expenses') {
  return {
    kind: 'table',
    title,
    columns: ['Date', 'Title', 'Category', 'Branch', 'Recorded by', 'Note', 'Amount'],
    align: ['left', 'left', 'left', 'left', 'left', 'left', 'right'],
    rows: expenses.map((e) => [
      { text: fmtDate(e.date), value: String(e.date || '').slice(0, 10) },
      oneLine(e.title) + (e.salaryPayout ? ' (salary payout)' : ''),
      oneLine(e.category?.name || ''),
      oneLine(e.branch?.name || ''),
      oneLine(e.createdBy?.fullName || e.createdBy?.username || ''),
      oneLine(e.note || ''),
      money(e.amount),
    ]),
    footer: expenses.length ? ['Total', '', '', '', '', '', money(sum(expenses, (e) => e.amount))] : null,
  }
}

/**
 * Receipt history: one row per stock receipt as listed on screen, then every
 * line inside them. `statusOf(group)` gives the payment status shown in the list.
 */
export function purchaseReceiptSections(groups, money, statusOf) {
  const place = (d) => oneLine([d?.name, d?.type !== 'BRANCH' && d?.branchName].filter(Boolean).join(' · '))
  const lines = groups.flatMap((g) => g.rows.map((r) => ({ g, r })))
  return [
    {
      kind: 'table',
      title: 'Receipts',
      columns: ['Date', 'Receipt', 'Destination', 'Type', 'Items', 'Qty', 'Total value', 'Status', 'Suppliers'],
      align: ['left', 'left', 'left', 'left', 'right', 'right', 'right', 'left', 'left'],
      rows: groups.map((g) => [
        { text: fmtDateTime(g.latestAt), value: g.latestAt ?? '' },
        oneLine(g.batchId ? `Stock receipt #${g.batchId}` : g.motherName),
        place(g.destination),
        g.destination?.type === 'BRANCH' ? 'Branch' : 'Warehouse',
        g.rows.length,
        num(g.qty),
        money(g.value),
        statusOf(g),
        oneLine(g.suppliers.join(', ')),
      ]),
      footer: groups.length
        ? ['Total', '', '', '', lines.length, sum(groups, (g) => g.qty), money(sum(groups, (g) => g.value)), '', '']
        : null,
    },
    {
      kind: 'table',
      title: 'Receipt lines',
      columns: ['Date', 'Receipt', 'Destination', 'Product', 'Tag', 'Qty', 'Unit cost', 'Line value', 'Status', 'Supplier', 'Received by', 'Note'],
      align: ['left', 'left', 'left', 'left', 'left', 'right', 'right', 'right', 'left', 'left', 'left', 'left'],
      rows: lines.map(({ g, r }) => [
        { text: fmtDateTime(r.createdAt), value: r.createdAt ?? '' },
        g.batchId ? `#${g.batchId}` : '',
        place(g.destination),
        oneLine(r.product?.name || ''),
        oneLine(r.tag?.name || ''),
        num(r.quantity),
        money(r.unitCostSnapshot),
        money(r.lineValueTotal),
        String(r.paymentStatus || (r.isPaid ? 'PAID' : 'UNPAID')).toUpperCase(),
        oneLine(r.supplier || ''),
        oneLine(r.receivedBy?.fullName || ''),
        oneLine(r.note || ''),
      ]),
      footer: lines.length
        ? ['Total', '', '', '', '', sum(lines, ({ r }) => r.quantity), '', money(sum(lines, ({ r }) => r.lineValueTotal)), '', '', '', '']
        : null,
    },
  ]
}

/** `moves` adds received, transferred in and sent out columns (the warehouse report). */
function productDetailSection(lines, money, title, { moves = false } = {}) {
  return {
    kind: 'table',
    title,
    columns: [
      '#', 'Product', 'Category', 'Qty', ...(moves ? ['Received', 'Transferred in', 'Sent out'] : []),
      'Alert level', 'Unit CP', 'Unit Overhead', 'Unit Total Cost',
      'Unit SP', 'Unit Profit', 'Stock value', 'Est. income', 'Est. profit', 'Supplier', 'Status',
    ],
    align: [
      'right', 'left', 'left', 'right', ...(moves ? ['right', 'right', 'right'] : []), 'right', 'right', 'right', 'right',
      'right', 'right', 'right', 'right', 'right', 'left', 'left',
    ],
    rows: lines.map((p, i) => [
      i + 1,
      p.name,
      p.category ?? '—',
      num(p.quantity),
      ...(moves ? [num(p.received), num(p.piecesIn), num(p.piecesOut)] : []),
      num(p.lowStockAlert),
      money(p.unitCostPrice),
      money(p.unitCostPriceExpenses),
      money(p.unitTotalCost ?? (num(p.unitCostPrice) + num(p.unitCostPriceExpenses))),
      money(p.unitPrice),
      money(p.unitProfit ?? (num(p.unitPrice) - (num(p.unitCostPrice) + num(p.unitCostPriceExpenses)))),
      money(p.lineCostValue),
      money(num(p.lineEstimatedIncome)),
      money(num(p.lineEstimatedProfit)),
      p.supplier || '—',
      p.isLowStock ? 'Low' : 'OK',
    ]),
    footer: [
      '', 'Total', '',
      sum(lines, (p) => p.quantity),
      ...(moves ? [sum(lines, (p) => p.received), sum(lines, (p) => p.piecesIn), sum(lines, (p) => p.piecesOut)] : []),
      '', '', '', '', '', '',
      money(sum(lines, (p) => p.lineCostValue)),
      money(sum(lines, (p) => p.lineEstimatedIncome)),
      money(sum(lines, (p) => p.lineEstimatedProfit)),
      '',
      `${lines.filter((p) => p.isLowStock).length} low`,
    ],
  }
}

/** The size x quantity blocks shared by the sales, warehouse and stock reports. */
function sizeMatrixSection(groups, money, title, { withValue = true } = {}) {
  return {
    kind: 'matrix',
    title,
    groups: groups.map((g) => ({
      title: g.product,
      subtitle: [
        g.category,
        pieces(g.totalQuantity),
        withValue ? moneyText(money(g.totalValue)) : null,
      ]
        .filter(Boolean)
        .join(' · '),
      cells: g.cells.map((c) => ({ label: c.label, value: num(c.quantity) })),
      total: num(g.totalQuantity),
    })),
  }
}
