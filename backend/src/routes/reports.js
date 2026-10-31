const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const cache = require("../cache");
const {
  resolveBranchWhere,
  resolveBranchSqlFilter,
  resolveReportBranches,
  resolveWarehouseScope,
} = require("../utils/branchScope");
const { shippingTotals, shippingHistory, dateClause } = require("../utils/shippingLedger");
const { roundMoney } = require("../utils/finance");
const { branchOverheadBalances } = require("../utils/branchOverhead");

const router = express.Router();

/** Expense category names used to surface inventory purchase flows on P&L (create these in Expense Categories if missing). */
const INVENTORY_PURCHASES_CATEGORY = "Inventory Purchases";
const PURCHASE_RETURNS_CATEGORY = "Purchase Returns";

/**
 * Mirrors GET /sales: only constrain `Sale.createdAt` when startDate and/or endDate are present.
 * If both are omitted, no date filter → same scope as Sales History default list (all periods).
 */
function prismaSaleCreatedAtClause(startDate, endDate) {
  if (!startDate && !endDate) return {};
  const createdAt = {};
  if (startDate) createdAt.gte = new Date(startDate);
  if (endDate) {
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);
    createdAt.lte = end;
  }
  return { createdAt };
}

/** Expense rows use calendar `date` — same boundary rules as sales list. */
function prismaExpenseDateClause(startDate, endDate) {
  if (!startDate && !endDate) return {};
  const date = {};
  if (startDate) date.gte = new Date(startDate);
  if (endDate) {
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);
    date.lte = end;
  }
  return { date };
}

/** Invoiced sales = full or partial checkout (COGS/discount/shipping totals; inventory already moved). */
function profitLossRevenueSalePredicates(startDate, endDate, branchIds) {
  const predicates = [`s.status IN ('COMPLETED','PARTIALLY_PAID')`];
  const binds = [];
  let p = 1;
  if (startDate) {
    predicates.push(`s."createdAt" >= $${p}`);
    binds.push(new Date(startDate));
    p++;
  }
  if (endDate) {
    const ed = new Date(endDate);
    ed.setHours(23, 59, 59, 999);
    predicates.push(`s."createdAt" <= $${p}`);
    binds.push(ed);
    p++;
  }
  if (branchIds) {
    predicates.push(`s."branchId" = ANY($${p}::int[])`);
    binds.push(branchIds);
    p++;
  }
  return { predicates, binds };
}

/** COGS from completed sales; date filters match GET /sales semantics. */
/** `branchIds` null means every branch. */
async function queryProfitLossCogs(startDate, endDate, branchIds) {
  const { predicates, binds } = profitLossRevenueSalePredicates(startDate, endDate, branchIds);
  const sql = `
        SELECT
          COALESCE(SUM(si.quantity * (COALESCE(p."costPrice", 0) + COALESCE(p."costPriceExpenses", 0))), 0)::float AS "cogs",
          COALESCE(SUM(si.quantity * COALESCE(p."costPrice", 0)), 0)::float AS "costPrice",
          COALESCE(SUM(si.quantity * COALESCE(p."costPriceExpenses", 0)), 0)::float AS "costPriceExpenses"
        FROM sale_items si
        JOIN products p ON p.id = si."productId"
        JOIN sales s ON s.id = si."saleId"
        WHERE ${predicates.join(" AND ")}
      `;
  return prisma.$queryRawUnsafe(sql, ...binds);
}

/** Sum discount + shipping straight from `sales` (matches list UI / avoids Prisma _sum quirks on Float). */
/** `branchIds` null means every branch. */
async function queryProfitLossDiscountShippingTotals(startDate, endDate, branchIds) {
  const { predicates, binds } = profitLossRevenueSalePredicates(startDate, endDate, branchIds);
  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT COALESCE(SUM(s.discount), 0)::float AS "discount",
           COALESCE(SUM(s.shipping), 0)::float AS "shipping"
    FROM sales s
    WHERE ${predicates.join(" AND ")}
    `,
    ...binds
  );
  const row = rows[0];
  return {
    discount: Number(row?.discount ?? 0),
    shipping: Number(row?.shipping ?? 0),
  };
}

/** `branchIds` null means every branch. */
async function queryProfitLossDiscountShippingByBranch(startDate, endDate, branchIds) {
  const { predicates, binds } = profitLossRevenueSalePredicates(startDate, endDate, branchIds);
  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT s."branchId" AS "branchId",
           COALESCE(SUM(s.discount), 0)::float AS "totalDiscount",
           COALESCE(SUM(s.shipping), 0)::float AS "totalShipping"
    FROM sales s
    WHERE ${predicates.join(" AND ")}
    GROUP BY s."branchId"
    ORDER BY s."branchId" NULLS LAST
    `,
    ...binds
  );
  return rows.map((r) => ({
    branchId: r.branchId,
    totalDiscount: Number(r.totalDiscount ?? 0),
    totalShipping: Number(r.totalShipping ?? 0),
  }));
}

/** Money still owed on partial checkouts — not yet received as cash card on P&amp;L. */
/** `branchIds` null means every branch. */
async function queryProfitLossPartialOutstanding(startDate, endDate, branchIds) {
  const predicates = [`s.status = 'PARTIALLY_PAID'`];
  const binds = [];
  let p = 1;
  if (startDate) {
    predicates.push(`s."createdAt" >= $${p}`);
    binds.push(new Date(startDate));
    p++;
  }
  if (endDate) {
    const ed = new Date(endDate);
    ed.setHours(23, 59, 59, 999);
    predicates.push(`s."createdAt" <= $${p}`);
    binds.push(ed);
    p++;
  }
  if (branchIds) {
    predicates.push(`s."branchId" = ANY($${p}::int[])`);
    binds.push(branchIds);
    p++;
  }
  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT
      COUNT(*)::int AS "partialCount",
      COALESCE(SUM(GREATEST(0::float, s."grandTotal" - pm."amountPaid")), 0)::float AS "outstandingTotal"
    FROM sales s
    INNER JOIN payments pm ON pm."saleId" = s.id
    WHERE ${predicates.join(" AND ")}
    `,
    ...binds
  );
  const row = rows[0];
  return {
    partialCount: Number(row?.partialCount ?? 0),
    outstandingTotal: Number(row?.outstandingTotal ?? 0),
  };
}

/**
 * Shipping figures are admin-only unless an admin grants `shipping.view`.
 * Reports that mention shipping drop those fields for everyone else.
 */
async function canSeeShipping(req) {
  if (req.user?.role === "ADMIN") return true;
  try {
    const { effectivePermsForUser } = require("./settings");
    const perms = await effectivePermsForUser(req.user.id, req.user.role);
    return Boolean(perms["shipping.view"]);
  } catch {
    return false;
  }
}

function cached(key, fn) {
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  return fn().then(data => { cache.set(key, data); return data; });
}

/**
 * Sums for the stock-value split shared by the branches and warehouse reports.
 * `alias` is the inventory table (branch_inventory or warehouse_inventory) joined to products as p.
 */
function stockValueSql(alias) {
  return `
    COALESCE(SUM(${alias}.quantity * COALESCE(p."costPrice", 0)), 0)::double precision AS "costPriceTotal",
    COALESCE(SUM(${alias}.quantity * COALESCE(p."costPriceExpenses", 0)), 0)::double precision AS "overheadTotal",
    COALESCE(SUM(${alias}.quantity * COALESCE(p.price, 0)), 0)::double precision AS "retailTotal"`;
}

/**
 * Stock on hand split into purchase cost, overhead and the income it should bring in.
 * totalStockValue is cost price plus overhead; estimated profit is income less that.
 */
function stockValueFigures(row = {}) {
  const costPrice = Number(row.costPriceTotal ?? 0);
  const overhead = Number(row.overheadTotal ?? 0);
  const income = Number(row.retailTotal ?? 0);
  const stockValue = costPrice + overhead;
  return {
    totalCostPriceValue: costPrice,
    totalOverhead: overhead,
    totalStockValue: stockValue,
    totalEstimatedIncome: income,
    /** @deprecated use totalEstimatedIncome */
    totalRetailValue: income,
    totalEstimatedProfit: income - stockValue,
  };
}

/** Per-product line of a branch or warehouse inventory row, with the same value split. */
function inventoryProductLine(row) {
  const cp = row.product?.costPrice ?? 0;
  const cpe = row.product?.costPriceExpenses ?? 0;
  const totalCost = cp + cpe;
  const unitPrice = row.product?.price ?? 0;
  return {
    productId: row.productId,
    name: row.product?.name ?? "—",
    category: row.product?.category ?? "—",
    quantity: row.quantity,
    lowStockAlert: row.lowStockAlert,
    isLowStock: row.quantity <= row.lowStockAlert,
    supplier: row.supplier || null,
    unitCostPrice: cp,
    unitCostPriceExpenses: cpe,
    unitTotalCost: totalCost,
    unitPrice,
    unitProfit: unitPrice - totalCost,
    lineCostPriceValue: row.quantity * cp,
    lineOverheadValue: row.quantity * cpe,
    lineCostValue: row.quantity * totalCost,
    lineEstimatedIncome: row.quantity * unitPrice,
    lineEstimatedProfit: row.quantity * (unitPrice - totalCost),
  };
}

const sumBy = (rows, pick) => rows.reduce((acc, r) => acc + Number(pick(r) || 0), 0);

/** Rollup of stockValueFigures across summaries. */
function rollupStockValue(summaries) {
  return stockValueFigures({
    costPriceTotal: sumBy(summaries, (s) => s.totalCostPriceValue),
    overheadTotal: sumBy(summaries, (s) => s.totalOverhead),
    retailTotal: sumBy(summaries, (s) => s.totalEstimatedIncome),
  });
}

// ── Overview stats ────────────────────────────────────────────────────────────
router.get("/overview-stats", authenticate, checkPermission("dashboard.view"), (req, res) => {
  const branchWhere = resolveBranchWhere(req, "branchId");
  const branchFilter = resolveBranchSqlFilter(req, "branchId");
  // Keyed on the branches actually in scope, so two scopes never share an entry.
  const { branchIds: scopeIds } = resolveReportBranches(req);
  const cacheKey = scopeIds ? `overview-stats-scope-${scopeIds.join("_")}` : "overview-stats";

  return cached(cacheKey, async () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfToday   = new Date(startOfToday); endOfToday.setHours(23, 59, 59, 999);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfWeek  = new Date(now);
    startOfWeek.setDate(now.getDate() - 6);
    startOfWeek.setHours(0, 0, 0, 0);

    const salesWhere      = { createdAt: { gte: startOfMonth }, status: "COMPLETED", ...branchWhere };
    const salesTodayWhere = { createdAt: { gte: startOfToday, lte: endOfToday }, status: "COMPLETED", ...branchWhere };
    const expensesWhere   = { date: { gte: startOfMonth }, ...branchWhere };

    const [
      salesAgg,
      salesTodayAgg,
      expensesAgg,
      lowStockItems,
      weeklySales,
      weeklyExpenses,
      topProductItems,
      paymentAgg,
    ] = await Promise.all([
      prisma.sale.aggregate({
        where: salesWhere,
        _sum: { grandTotal: true },
        _count: { id: true },
      }),
      prisma.sale.aggregate({
        where: salesTodayWhere,
        _sum: { grandTotal: true },
        _count: { id: true },
      }),
      prisma.expense.aggregate({
        where: expensesWhere,
        _sum: { amount: true },
      }),
      prisma.branchInventory.findMany({
        where: { quantity: { lte: 10 }, ...branchWhere },
        select: { quantity: true, lowStockAlert: true, product: { select: { name: true } } },
        orderBy: { quantity: "asc" },
        take: 20,
      }),
      prisma.$queryRawUnsafe(`
        SELECT DATE("createdAt")::text AS date, SUM("grandTotal")::float AS sales
        FROM sales
        WHERE "createdAt" >= $1 AND status = 'COMPLETED' ${branchFilter}
        GROUP BY DATE("createdAt")
        ORDER BY date ASC
      `, startOfWeek),
      prisma.$queryRawUnsafe(`
        SELECT DATE(date)::text AS date, SUM(amount)::float AS expenses
        FROM expenses
        WHERE date >= $1 ${branchFilter}
        GROUP BY DATE(date)
        ORDER BY date ASC
      `, startOfWeek),
      prisma.$queryRawUnsafe(`
        SELECT si."productId" AS id, p.name, SUM(si.quantity)::int AS qty, SUM(si.subtotal)::float AS revenue
        FROM sale_items si
        JOIN products p ON p.id = si."productId"
        JOIN sales s ON s.id = si."saleId"
        WHERE s."createdAt" >= $1 AND s.status = 'COMPLETED' ${branchFilter}
        GROUP BY si."productId", p.name
        ORDER BY qty DESC
        LIMIT 8
      `, startOfMonth),
      prisma.$queryRawUnsafe(`
        SELECT py.method, SUM(py."amountPaid")::float AS amount
        FROM payments py
        JOIN sales s ON s.id = py."saleId"
        WHERE s."createdAt" >= $1 AND s.status = 'COMPLETED' ${branchFilter}
        GROUP BY py.method
      `, startOfMonth),
    ]);

    const weeklyMap = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      weeklyMap[d.toISOString().split("T")[0]] = { sales: 0, expenses: 0 };
    }
    weeklySales.forEach(r => { if (weeklyMap[r.date]) weeklyMap[r.date].sales = r.sales; });
    weeklyExpenses.forEach(r => { if (weeklyMap[r.date]) weeklyMap[r.date].expenses = r.expenses; });

    const actualLowStock = lowStockItems.filter(i => i.quantity <= i.lowStockAlert);

    return {
      salesToday:        salesTodayAgg._sum.grandTotal ?? 0,
      transactionsToday: salesTodayAgg._count.id,
      totalSales:        salesAgg._sum.grandTotal ?? 0,
      totalExpenses:     expensesAgg._sum.amount ?? 0,
      totalTransactions: salesAgg._count.id,
      lowStockCount:     actualLowStock.length,
      lowStockItems:     actualLowStock.slice(0, 10).map(i => ({
        name: i.product.name, qty: i.quantity, alert: i.lowStockAlert,
      })),
      weeklyChart:       Object.entries(weeklyMap).map(([date, v]) => ({ date, ...v })),
      topProducts:       topProductItems,
      paymentBreakdown:  paymentAgg,
    };
  })
  .then(data => res.json(data))
  .catch(err => { console.error(err); res.status(500).json({ error: "Could not fetch overview stats" }); });
});

// ── Profit & Loss (date range + branch; not cached) ──────────────────────────
router.get("/profit-loss", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    // Every figure covers the same branches, so a multi-branch user's totals add up.
    const { branchIds, single: branchId } = resolveReportBranches(req);
    const seeShipping = await canSeeShipping(req);

    const saleBranch = resolveBranchWhere(req, "branchId");
    const expenseBranch = resolveBranchWhere(req, "branchId");

    const saleDateClause = prismaSaleCreatedAtClause(startDate, endDate);
    const expenseDateClause = prismaExpenseDateClause(startDate, endDate);

    const saleWhereInvoiced = {
      status: { in: ["COMPLETED", "PARTIALLY_PAID"] },
      ...saleBranch,
      ...saleDateClause,
    };

    const saleWhereFullPaid = {
      status: "COMPLETED",
      ...saleBranch,
      ...saleDateClause,
    };

    const saleWhereRefunded = {
      status: "REFUNDED",
      ...saleBranch,
      ...saleDateClause,
    };

    const [purchaseCat, returnCat] = await Promise.all([
      prisma.expenseCategory.findFirst({ where: { name: INVENTORY_PURCHASES_CATEGORY } }),
      prisma.expenseCategory.findFirst({ where: { name: PURCHASE_RETURNS_CATEGORY } }),
    ]);

    const [
      salesInvoiced,
      discountShippingTotals,
      discountShippingByBranchRaw,
      salesRefunded,
      paymentsAgg,
      expensesAgg,
      purchasesAgg,
      returnsAgg,
      cogsRow,
      partialOutstanding,
      fullPaidSaleCount,
    ] = await Promise.all([
      prisma.sale.aggregate({
        where: saleWhereInvoiced,
        _sum: { grandTotal: true },
        _count: { id: true },
      }),
      queryProfitLossDiscountShippingTotals(startDate, endDate, branchIds),
      queryProfitLossDiscountShippingByBranch(startDate, endDate, branchIds),
      prisma.sale.aggregate({
        where: saleWhereRefunded,
        _sum: { grandTotal: true, shipping: true },
        _count: { id: true },
      }),
      prisma.payment.aggregate({
        where: {
          sale: {
            status: { in: ["COMPLETED", "PARTIALLY_PAID"] },
            ...saleBranch,
            ...saleDateClause,
          },
        },
        _sum: { amountPaid: true },
      }),
      prisma.expense.aggregate({
        where: {
          ...expenseBranch,
          ...expenseDateClause,
        },
        _sum: { amount: true },
      }),
      purchaseCat
        ? prisma.expense.aggregate({
            where: {
              categoryId: purchaseCat.id,
              ...expenseBranch,
              ...expenseDateClause,
            },
            _sum: { amount: true },
          })
        : Promise.resolve({ _sum: { amount: null } }),
      returnCat
        ? prisma.expense.aggregate({
            where: {
              categoryId: returnCat.id,
              ...expenseBranch,
              ...expenseDateClause,
            },
            _sum: { amount: true },
          })
        : Promise.resolve({ _sum: { amount: null } }),
      queryProfitLossCogs(startDate, endDate, branchIds),
      queryProfitLossPartialOutstanding(startDate, endDate, branchIds),
      prisma.sale.count({ where: saleWhereFullPaid }),
    ]);

    const [shipping, overhead] = await Promise.all([
      shippingTotals({ startDate, endDate, branchWhere: saleBranch }),
      branchOverheadBalances({ startDate, endDate, branchIds }),
    ]);

    // Shipping is its own account: it never counts as revenue, so it can never
    // reach gross or net profit. grandTotal includes it, so take it back out.
    const salesMade = roundMoney((salesInvoiced._sum.grandTotal ?? 0) - discountShippingTotals.shipping);
    const salesReturns = roundMoney((salesRefunded._sum.grandTotal ?? 0) - (salesRefunded._sum.shipping ?? 0));
    const netRevenue = salesMade - salesReturns;
    const totalPaymentsReceived = paymentsAgg._sum.amountPaid ?? 0;
    const totalExpenses = expensesAgg._sum.amount ?? 0;
    const inventoryPurchases = purchasesAgg._sum.amount ?? 0;
    const purchaseReturns = returnsAgg._sum.amount ?? 0;
    const costPrice = cogsRow[0]?.costPrice ?? 0;
    const costPriceExpenses = cogsRow[0]?.costPriceExpenses ?? 0;
    const totalCost = cogsRow[0]?.cogs ?? (costPrice + costPriceExpenses);
    const cogs = totalCost;
    const grossProfit = netRevenue - totalCost;
    // Overhead built into each product's total cost is what pays for expenses,
    // so recorded expenses are listed for reference but not subtracted again.
    const netProfit = grossProfit;
    const totalDiscountApplied = discountShippingTotals.discount;
    const totalShippingCharges = discountShippingTotals.shipping;

    const branchIdsWithSales = discountShippingByBranchRaw.map((r) => r.branchId).filter((id) => id != null);
    const branchRecords = branchIdsWithSales.length
      ? await prisma.branch.findMany({
          where: { id: { in: branchIdsWithSales } },
          select: { id: true, name: true },
        })
      : [];
    const branchNameById = Object.fromEntries(branchRecords.map((b) => [b.id, b.name]));

    const discountShippingByBranch = discountShippingByBranchRaw
      .map((r) => ({
        branchId: r.branchId,
        branchName: r.branchId == null ? "No branch" : (branchNameById[r.branchId] || "Unknown branch"),
        totalDiscount: r.totalDiscount,
        ...(seeShipping ? { totalShipping: r.totalShipping } : {}),
      }))
      .sort((a, b) => a.branchName.localeCompare(b.branchName));

    res.json({
      startDate: startDate || null,
      endDate: endDate || null,
      /** When false, aggregates use every completed sale (same as Sales History without date filters). */
      dateFiltered: !!(startDate || endDate),
      branchId: branchId ?? null,
      salesMade,
      salesReturns,
      netRevenue,
      sellingPrice: netRevenue,
      costPrice,
      costPriceExpenses,
      totalCost,
      inventoryPurchases,
      purchaseReturns,
      totalExpenses,
      totalPaymentsReceived,
      costOfGoodsSold: cogs,
      /** Overhead from sales is each branch's fund for its own expenses. */
      overheadBalance: roundMoney(costPriceExpenses - totalExpenses),
      overheadByBranch: overhead.rows,
      grossProfit,
      calculatedProfit: grossProfit,
      netProfit,
      totalDiscountApplied,
      /** Shipping account (separate; excluded from revenue and profit). Admin-only by default. */
      ...(seeShipping ? { totalShippingCharges, shipping, shippingExcludedFromProfit: true } : {}),
      discountShippingByBranch,
      /** Fully paid invoices (sale closed). */
      completedTransactionCount: fullPaidSaleCount,
      /** Invoiced includes partial checkouts whose balance may still be open. */
      invoicedTransactionCount: salesInvoiced._count.id,
      partiallyPaidSalesCount: partialOutstanding.partialCount,
      /** Amount still owed on partial invoices — excluded from Payments received until collected. */
      outstandingReceivables: partialOutstanding.outstandingTotal,
      refundedTransactionCount: salesRefunded._count.id,
      purchaseCategoryMissing: !purchaseCat,
      purchaseReturnCategoryMissing: !returnCat,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not generate profit and loss report" });
  }
});

// ── Shipping report (its own account; never part of profit) ──────────────────
router.get("/shipping", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), checkPermission("shipping.view"), async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const branchWhere = resolveBranchWhere(req, "branchId");
    const [account, history, expenses] = await Promise.all([
      shippingTotals({ startDate, endDate, branchWhere }),
      shippingHistory({ startDate, endDate, branchWhere }),
      prisma.shippingExpense.findMany({
        where: { ...branchWhere, ...dateClause("date", startDate, endDate) },
        include: { branch: { select: { name: true } }, createdBy: { select: { fullName: true } } },
        orderBy: { date: "desc" },
      }),
    ]);

    const byBranchMap = new Map();
    const bucket = (id, name) => {
      const key = id ?? "none";
      if (!byBranchMap.has(key)) {
        byBranchMap.set(key, { branchId: id ?? null, branchName: name || "No branch", shipments: 0, charged: 0, expenses: 0 });
      }
      return byBranchMap.get(key);
    };
    for (const h of history.filter((r) => r.counted)) {
      const b = bucket(h.branchId, h.branchName);
      b.shipments += 1;
      b.charged += h.price;
    }
    for (const e of expenses) {
      bucket(e.branchId, e.branch?.name).expenses += e.amount;
    }
    const byBranch = [...byBranchMap.values()]
      .map((b) => ({ ...b, charged: roundMoney(b.charged), expenses: roundMoney(b.expenses), balance: roundMoney(b.charged - b.expenses) }))
      .sort((a, b) => a.branchName.localeCompare(b.branchName));

    res.json({
      startDate: startDate || null,
      endDate: endDate || null,
      account,
      history,
      expenses,
      byBranch,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not generate the shipping report" });
  }
});

// ── Expenses report (date range + branch + optional category) ────────────────
// Covers the Expense table only. Shipping expenses belong to the shipping
// account and stay on the Shipping report.
router.get("/expenses", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), checkPermission("expenses.view"), async (req, res) => {
  try {
    const { startDate, endDate, categoryId } = req.query;
    const where = {
      ...resolveBranchWhere(req, "branchId"),
      ...prismaExpenseDateClause(startDate, endDate),
    };
    const catId = categoryId ? parseInt(categoryId, 10) : NaN;
    if (!Number.isNaN(catId)) where.categoryId = catId;

    const expenses = await prisma.expense.findMany({
      where,
      include: {
        category: { select: { id: true, name: true } },
        branch: { select: { name: true } },
        createdBy: { select: { fullName: true, username: true } },
        salaryPayout: { select: { id: true } },
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
    });

    const total = roundMoney(expenses.reduce((s, e) => s + e.amount, 0));

    const group = (keyOf, init) => {
      const map = new Map();
      for (const e of expenses) {
        const key = keyOf(e);
        if (!map.has(key)) map.set(key, { ...init(e), count: 0, total: 0 });
        const g = map.get(key);
        g.count += 1;
        g.total += e.amount;
      }
      return [...map.values()].map((g) => ({
        ...g,
        total: roundMoney(g.total),
        share: total ? roundMoney((g.total / total) * 100) : 0,
      }));
    };

    const byCategory = group(
      (e) => e.categoryId,
      (e) => ({ categoryId: e.categoryId, categoryName: e.category?.name || "Uncategorised" }),
    ).sort((a, b) => b.total - a.total);

    const byBranch = group(
      (e) => e.branchId ?? "none",
      (e) => ({ branchId: e.branchId ?? null, branchName: e.branch?.name || "No branch" }),
    ).sort((a, b) => b.total - a.total);

    const byMonth = group(
      (e) => e.date.toISOString().slice(0, 7),
      (e) => ({ month: e.date.toISOString().slice(0, 7) }),
    ).sort((a, b) => b.month.localeCompare(a.month));

    const salaryTotal = roundMoney(expenses.filter((e) => e.salaryPayout).reduce((s, e) => s + e.amount, 0));
    const largest = expenses.reduce((max, e) => (!max || e.amount > max.amount ? e : max), null);

    res.json({
      startDate: startDate || null,
      endDate: endDate || null,
      summary: {
        total,
        count: expenses.length,
        average: expenses.length ? roundMoney(total / expenses.length) : 0,
        salaryTotal,
        largest: largest ? { id: largest.id, title: largest.title, amount: largest.amount } : null,
        topCategory: byCategory[0] ? { name: byCategory[0].categoryName, total: byCategory[0].total } : null,
      },
      expenses,
      byCategory,
      byBranch,
      byMonth,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not generate the expenses report" });
  }
});

// ── Daily report ─────────────────────────────────────────────────────────────
router.get("/daily", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), async (req, res) => {
  try {
    const branchWhere = resolveBranchWhere(req, "branchId");
    const branchFilter = resolveBranchSqlFilter(req, "branchId", "s");
    const targetDate = req.query.date ? new Date(req.query.date) : new Date();
    const start = new Date(targetDate); start.setHours(0, 0, 0, 0);
    const end   = new Date(targetDate); end.setHours(23, 59, 59, 999);

    const [agg, topProducts] = await Promise.all([
      prisma.sale.aggregate({
        where: { createdAt: { gte: start, lte: end }, status: "COMPLETED", ...branchWhere },
        _sum: { grandTotal: true },
        _count: { id: true },
      }),
      prisma.$queryRawUnsafe(`
        SELECT p.name, SUM(si.quantity)::int AS quantity, SUM(si.subtotal)::float AS revenue
        FROM sale_items si
        JOIN products p ON p.id = si."productId"
        JOIN sales s ON s.id = si."saleId"
        WHERE s."createdAt" >= $1 AND s."createdAt" <= $2 AND s.status = 'COMPLETED' ${branchFilter}
        GROUP BY p.name ORDER BY revenue DESC LIMIT 10
      `, start, end),
    ]);

    res.json({
      date: targetDate,
      totalRevenue: agg._sum.grandTotal ?? 0,
      totalTransactions: agg._count.id,
      topProducts,
    });
  } catch (err) {
    res.status(500).json({ error: "Could not generate daily report" });
  }
});

// ── Weekly report ─────────────────────────────────────────────────────────────
router.get("/weekly", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), async (req, res) => {
  try {
    const branchWhere = resolveBranchWhere(req, "branchId");
    const branchFilter = resolveBranchSqlFilter(req, "branchId");
    const end   = new Date(); end.setHours(23, 59, 59, 999);
    const start = new Date(); start.setDate(start.getDate() - 6); start.setHours(0, 0, 0, 0);

    const [agg, dailyBreakdown] = await Promise.all([
      prisma.sale.aggregate({
        where: { createdAt: { gte: start, lte: end }, status: "COMPLETED", ...branchWhere },
        _sum: { grandTotal: true },
        _count: { id: true },
      }),
      prisma.$queryRawUnsafe(`
        SELECT DATE("createdAt")::text AS date,
               COUNT(*)::int AS transactions,
               SUM("grandTotal")::float AS revenue
        FROM sales
        WHERE "createdAt" >= $1 AND "createdAt" <= $2 AND status = 'COMPLETED' ${branchFilter}
        GROUP BY DATE("createdAt") ORDER BY date ASC
      `, start, end),
    ]);

    res.json({
      totalRevenue: agg._sum.grandTotal ?? 0,
      totalTransactions: agg._count.id,
      dailyBreakdown,
    });
  } catch (err) {
    res.status(500).json({ error: "Could not generate weekly report" });
  }
});

// ── Product performance ───────────────────────────────────────────────────────
router.get("/products", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), async (req, res) => {
  try {
    const branchFilter = resolveBranchSqlFilter(req, "branchId", "s");
    const { startDate, endDate } = req.query;
    const start = startDate ? new Date(startDate) : new Date(0);
    const end   = endDate   ? (() => { const d = new Date(endDate); d.setHours(23,59,59,999); return d; })() : new Date();

    const result = await prisma.$queryRawUnsafe(`
      SELECT si."productId" AS "productId", p.name, p.category,
             COALESCE(p."costPrice", 0)::float AS "costPrice",
             COALESCE(p."costPriceExpenses", 0)::float AS "costPriceExpenses",
             (COALESCE(p."costPrice", 0) + COALESCE(p."costPriceExpenses", 0))::float AS "totalCost",
             COALESCE(p.price, 0)::float AS "sellingPrice",
             SUM(si.quantity)::int AS "totalQuantity",
             SUM(si.subtotal)::float AS "totalRevenue",
             SUM(si.quantity * (COALESCE(p."costPrice", 0) + COALESCE(p."costPriceExpenses", 0)))::float AS "totalCostOfGoods",
             (SUM(si.subtotal) - SUM(si.quantity * (COALESCE(p."costPrice", 0) + COALESCE(p."costPriceExpenses", 0))))::float AS "totalProfit"
      FROM sale_items si
      JOIN products p ON p.id = si."productId"
      JOIN sales s ON s.id = si."saleId"
      WHERE s.status = 'COMPLETED' AND s."createdAt" >= $1 AND s."createdAt" <= $2 ${branchFilter}
      GROUP BY si."productId", p.name, p.category, p."costPrice", p."costPriceExpenses", p.price
      ORDER BY "totalRevenue" DESC
    `, start, end);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: "Could not generate product report" });
  }
});

// ── Cashier performance ───────────────────────────────────────────────────────
router.get("/cashiers", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), async (req, res) => {
  try {
    const branchFilter = resolveBranchSqlFilter(req, "branchId", "s");
    const { startDate, endDate } = req.query;
    const start = startDate ? new Date(startDate) : new Date(0);
    const end   = endDate   ? (() => { const d = new Date(endDate); d.setHours(23,59,59,999); return d; })() : new Date();

    const result = await prisma.$queryRawUnsafe(`
      SELECT s."userId" AS "userId", u."fullName" AS "fullName", u.username,
             COUNT(s.id)::int AS "totalSales",
             SUM(s."grandTotal")::float AS "totalRevenue"
      FROM sales s
      JOIN users u ON u.id = s."userId"
      WHERE s.status = 'COMPLETED' AND s."createdAt" >= $1 AND s."createdAt" <= $2 ${branchFilter}
      GROUP BY s."userId", u."fullName", u.username
      ORDER BY "totalRevenue" DESC
    `, start, end);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: "Could not generate cashier report" });
  }
});

// ── Inventory report ──────────────────────────────────────────────────────────
router.get("/inventory", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), async (req, res) => {
  try {
    const where = resolveBranchWhere(req, "branchId");

    const inventory = await prisma.branchInventory.findMany({
      where,
      select: {
        productId: true, quantity: true, lowStockAlert: true, supplier: true,
        branchId: true,
        product: { select: { name: true, category: true } },
        branch: { select: { name: true } },
      },
      orderBy: { quantity: "asc" },
    });

    const result = inventory.map(i => ({ ...i, isLowStock: i.quantity <= i.lowStockAlert }));
    res.json({ lowStockCount: result.filter(i => i.isLowStock).length, inventory: result });
  } catch (err) {
    res.status(500).json({ error: "Could not generate inventory report" });
  }
});

// ── Branches report (outlet profile + stock + trading in period) ─────────────
router.get("/branches", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), async (req, res) => {
  try {
    // `single` is set only when one branch is in scope; picking several, or a
    // multi-branch user with no filter, covers each of them.
    const { branchIds: scopeIds, single: scopeBranchId } = resolveReportBranches(req);
    const seeShipping = await canSeeShipping(req);
    const { startDate, endDate } = req.query;

    const branchWhere = scopeIds ? { id: { in: scopeIds } } : {};

    const branches = await prisma.branch.findMany({
      where: branchWhere,
      orderBy: { name: "asc" },
    });
    const branchIds = branches.map((b) => b.id);

    if (!branchIds.length) {
      return res.json({
        dateFiltered: !!(startDate || endDate),
        startDate: startDate || null,
        endDate: endDate || null,
        branchId: scopeBranchId ?? null,
        rollup: {
          branchesListed: 0, activeBranches: 0, distinctSkus: 0, totalPieces: 0,
          ...stockValueFigures(), lowStockLines: 0,
          salesCount: 0, salesRevenue: 0, itemsSold: 0, totalExpenses: 0, staffCount: 0,
          unassignedStaff: 0, unlinkedWarehouses: 0,
        },
        summaries: [], productLinesDetailBranchId: null, productLines: [], staff: [],
        trading: {
          salesCount: 0, salesRevenue: 0, itemsSold: 0, averageSale: 0,
          totalDiscount: 0, ...(seeShipping ? { totalShipping: 0 } : {}), totalExpenses: 0, netOfExpenses: 0,
          transfersIn: 0, transfersOut: 0,
        },
      });
    }

    /** Sales/expense windows follow the same rules as the rest of this file. */
    const saleDateClause = prismaSaleCreatedAtClause(startDate, endDate);
    const expenseDateClause = prismaExpenseDateClause(startDate, endDate);
    const saleWhere = { status: "COMPLETED", branchId: { in: branchIds }, ...saleDateClause };

    const [
      stockRows,
      salesRows,
      itemRows,
      expenseRows,
      users,
      warehouseCounts,
      transferFromRows,
      transferToRows,
    ] = await Promise.all([
      prisma.$queryRawUnsafe(
        `
        SELECT bi."branchId" AS "branchId",
               COUNT(*) FILTER (WHERE bi.quantity > 0)::int AS "skuCount",
               COALESCE(SUM(bi.quantity), 0)::int AS "pieces",
               ${stockValueSql("bi")},
               COUNT(*) FILTER (WHERE bi.quantity <= bi."lowStockAlert")::int AS "lowLines"
        FROM branch_inventory bi
        JOIN products p ON p.id = bi."productId"
        WHERE bi."branchId" = ANY($1::int[])
        GROUP BY bi."branchId"
        `,
        branchIds
      ),
      prisma.sale.groupBy({
        by: ["branchId"],
        where: saleWhere,
        _count: { id: true },
        _sum: { grandTotal: true, discount: true, shipping: true },
      }),
      prisma.$queryRawUnsafe(
        `
        SELECT s."branchId" AS "branchId", COALESCE(SUM(si.quantity), 0)::int AS "itemsSold"
        FROM sale_items si
        JOIN sales s ON s.id = si."saleId"
        WHERE s.status = 'COMPLETED' AND s."branchId" = ANY($1::int[])
          ${startDate ? `AND s."createdAt" >= $2` : ""}
          ${endDate ? `AND s."createdAt" <= $${startDate ? 3 : 2}` : ""}
        GROUP BY s."branchId"
        `,
        ...[
          branchIds,
          ...(startDate ? [new Date(startDate)] : []),
          ...(endDate
            ? [(() => { const d = new Date(endDate); d.setHours(23, 59, 59, 999); return d; })()]
            : []),
        ]
      ),
      prisma.expense.groupBy({
        by: ["branchId"],
        where: { branchId: { in: branchIds }, ...expenseDateClause },
        _sum: { amount: true },
      }),
      /**
       * Staff and warehouses may not be tied to a branch at all. Dropping them
       * would report "0 staff" on every outlet, so an unscoped run also picks up
       * the unassigned rows and the response labels them separately.
       */
      prisma.user.findMany({
        where:
          scopeBranchId !== undefined && scopeBranchId !== null
            ? { branchId: scopeBranchId }
            : scopeIds === null
              ? { OR: [{ branchId: { in: branchIds } }, { branchId: null }] }
              : { branchId: { in: branchIds } },
        select: { id: true, fullName: true, username: true, role: true, isActive: true, branchId: true },
        orderBy: [{ role: "asc" }, { fullName: "asc" }],
      }),
      prisma.warehouse.groupBy({
        by: ["branchId"],
        // Shared warehouses (no branch) count for everyone, as in resolveWarehouseScope
        where:
          scopeBranchId !== undefined && scopeBranchId !== null
            ? { branchId: scopeBranchId }
            : { OR: [{ branchId: { in: branchIds } }, { branchId: null }] },
        _count: { id: true },
      }),
      prisma.stockTransfer.groupBy({
        by: ["fromBranchId"],
        where: { fromBranchId: { in: branchIds }, ...saleDateClause },
        _count: { id: true },
      }),
      prisma.stockTransfer.groupBy({
        by: ["toBranchId"],
        where: { toBranchId: { in: branchIds }, ...saleDateClause },
        _count: { id: true },
      }),
    ]);

    // A past end date shows stock as it stood then; otherwise today's levels.
    const periodEnd = saleDateClause.createdAt?.lte;
    const asOf = periodEnd && periodEnd < new Date() ? periodEnd : null;
    const asOfLines = asOf ? await branchLinesAsOf(branchIds, asOf) : null;
    const stockSource = asOfLines ? await stockRowsFromLines(asOfLines, "branchId") : stockRows;

    /** Per-user sales in the same window, so the staff tab shows who is trading. */
    const userSales = await prisma.sale.groupBy({
      by: ["userId"],
      where: saleWhere,
      _count: { id: true },
      _sum: { grandTotal: true },
    });

    const byId = (rows, key) =>
      Object.fromEntries(rows.map((r) => [r[key] ?? "none", r]));
    const stockById = byId(stockSource, "branchId");
    const salesById = byId(salesRows, "branchId");
    const itemsById = byId(itemRows, "branchId");
    const expenseById = byId(expenseRows, "branchId");
    const warehouseById = byId(warehouseCounts, "branchId");
    const transferOutById = byId(transferFromRows, "fromBranchId");
    const transferInById = byId(transferToRows, "toBranchId");
    const userSalesById = byId(userSales, "userId");

    const summaries = branches.map((b) => {
      const st = stockById[b.id] || {};
      const sa = salesById[b.id] || {};
      const it = itemsById[b.id] || {};
      const ex = expenseById[b.id] || {};
      const pieces = Number(st.pieces ?? 0);
      const salesRevenue = Number(sa._sum?.grandTotal ?? 0);
      const salesCount = Number(sa._count?.id ?? 0);
      return {
        branchId: b.id,
        branchName: b.name,
        location: b.location,
        phone: b.phone,
        isActive: b.isActive,
        createdAt: b.createdAt,
        staffCount: users.filter((u) => u.branchId === b.id).length,
        warehouseCount: Number(warehouseById[b.id]?._count?.id ?? 0),
        distinctSkus: Number(st.skuCount ?? 0),
        totalPieces: pieces,
        ...stockValueFigures(st),
        lowStockLines: Number(st.lowLines ?? 0),
        salesCount,
        salesRevenue,
        itemsSold: Number(it.itemsSold ?? 0),
        averageSale: salesCount ? salesRevenue / salesCount : 0,
        totalDiscount: Number(sa._sum?.discount ?? 0),
        ...(seeShipping ? { totalShipping: Number(sa._sum?.shipping ?? 0) } : {}),
        totalExpenses: Number(ex._sum?.amount ?? 0),
        transfersIn: Number(transferInById[b.id]?._count?.id ?? 0),
        transfersOut: Number(transferOutById[b.id]?._count?.id ?? 0),
        unplaced: Number(st.unplaced ?? 0),
        stockNote: asOf && new Date(b.createdAt) > asOf
          ? "Not open yet on this date."
          : pieces === 0
            ? (asOf ? "No stock on this date." : "No stock recorded at this outlet yet — receive stock via Purchase → Receive or a transfer.")
            : null,
      };
    });

    /** Product detail (and therefore size grids) once a single outlet is in scope. */
    let productLines = [];
    let productLinesDetailBranchId = null;
    if (branches.length === 1) {
      productLinesDetailBranchId = branches[0].id;
      const productSelect = { name: true, category: true, costPrice: true, costPriceExpenses: true, price: true };
      let rows;
      if (asOfLines) {
        const mine = asOfLines.filter((l) => l.branchId === branches[0].id && l.quantity > 0);
        const products = await prisma.product.findMany({
          where: { id: { in: mine.map((l) => l.productId) } },
          select: { id: true, ...productSelect },
        });
        const productBy = Object.fromEntries(products.map((p) => [p.id, p]));
        rows = mine.map((l) => ({ ...l, product: productBy[l.productId] }));
      } else {
        rows = await prisma.branchInventory.findMany({
          where: { branchId: branches[0].id, quantity: { gt: 0 } },
          include: { product: { select: productSelect } },
        });
      }
      productLines = rows
        .map(inventoryProductLine)
        .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    }

    const branchNameById = Object.fromEntries(branches.map((b) => [b.id, b.name]));
    const staff = users.map((u) => {
      const s = userSalesById[u.id] || {};
      return {
        userId: u.id,
        fullName: u.fullName,
        username: u.username,
        role: u.role,
        isActive: u.isActive,
        branchId: u.branchId,
        branchName: u.branchId == null ? "Unassigned" : (branchNameById[u.branchId] ?? "—"),
        salesCount: Number(s._count?.id ?? 0),
        salesRevenue: Number(s._sum?.grandTotal ?? 0),
      };
    });
    const unassignedStaff = staff.filter((u) => u.branchId == null).length;
    const unlinkedWarehouses = Number(warehouseById["none"]?._count?.id ?? 0);

    const total = (pick) => summaries.reduce((acc, s) => acc + Number(pick(s) || 0), 0);
    const salesRevenue = total((s) => s.salesRevenue);
    const salesCount = total((s) => s.salesCount);
    const totalExpenses = total((s) => s.totalExpenses);

    res.json({
      dateFiltered: !!(startDate || endDate),
      startDate: startDate || null,
      endDate: endDate || null,
      branchId: scopeBranchId ?? null,
      /** Set when stock figures are for the end of a past end date rather than today. */
      stockAsOf: asOf ? endDate : null,
      rollup: {
        branchesListed: summaries.length,
        activeBranches: summaries.filter((s) => s.isActive).length,
        distinctSkus: total((s) => s.distinctSkus),
        totalPieces: total((s) => s.totalPieces),
        ...rollupStockValue(summaries),
        lowStockLines: total((s) => s.lowStockLines),
        unplaced: total((s) => s.unplaced),
        salesCount,
        salesRevenue,
        itemsSold: total((s) => s.itemsSold),
        totalExpenses,
        staffCount: staff.length,
        /** Staff and warehouses not attached to any branch (still counted above). */
        unassignedStaff,
        unlinkedWarehouses,
      },
      productLinesDetailBranchId,
      productLines,
      staff,
      trading: {
        salesCount,
        salesRevenue,
        itemsSold: total((s) => s.itemsSold),
        averageSale: salesCount ? salesRevenue / salesCount : 0,
        totalDiscount: total((s) => s.totalDiscount),
        ...(seeShipping ? { totalShipping: total((s) => s.totalShipping) } : {}),
        totalExpenses,
        netOfExpenses: salesRevenue - totalExpenses,
        transfersIn: total((s) => s.transfersIn),
        transfersOut: total((s) => s.transfersOut),
      },
      summaries,
    });
  } catch (err) {
    console.error("[GET /reports/branches]", err);
    res.status(500).json({ error: "Could not generate branches report" });
  }
});

// ── Warehouse report (warehouse_inventory + transfer economics + history) ──
/**
 * Pieces that moved through warehouses in a period: received from suppliers,
 * arrived by transfer, and sent out by transfer. Stock leaves a warehouse when
 * a transfer is made but only arrives once it is received, so a pending
 * transfer counts as out at its source and not yet in at its destination.
 * Grouped by warehouse, or by product within one warehouse when `byProduct`.
 * Returns { [key]: { received, receivedValue, receipts, piecesIn, piecesOut } }.
 */
async function warehouseMovements({ warehouseIds, startDate, endDate, byProduct = false }) {
  if (!warehouseIds.length) return {};
  const { createdAt = {} } = prismaSaleCreatedAtClause(startDate, endDate);
  const from = createdAt.gte || new Date(0);
  const to = createdAt.lte || new Date("9999-12-31");
  const key = (col) => (byProduct ? `"productId"` : col);
  const [receipts, ins, outs] = await Promise.all([
    prisma.$queryRawUnsafe(
      `SELECT ${key(`"warehouseId"`)} AS "key", COUNT(*)::int AS "receipts",
              COALESCE(SUM(quantity), 0)::int AS "received",
              COALESCE(SUM("lineValueTotal"), 0)::float AS "receivedValue"
       FROM warehouse_stock_receipts
       WHERE "warehouseId" = ANY($1::int[]) AND "createdAt" >= $2 AND "createdAt" <= $3
       GROUP BY 1`,
      warehouseIds, from, to
    ),
    prisma.$queryRawUnsafe(
      `SELECT ${key(`"toWarehouseId"`)} AS "key",
              COALESCE(SUM(CASE WHEN status = 'PENDING' THEN 0 ELSE COALESCE("receivedQuantity", quantity) END), 0)::int AS "piecesIn"
       FROM stock_transfers
       WHERE "toWarehouseId" = ANY($1::int[]) AND "createdAt" >= $2 AND "createdAt" <= $3
       GROUP BY 1`,
      warehouseIds, from, to
    ),
    prisma.$queryRawUnsafe(
      `SELECT ${key(`"fromWarehouseId"`)} AS "key", COALESCE(SUM(quantity), 0)::int AS "piecesOut"
       FROM stock_transfers
       WHERE "fromWarehouseId" = ANY($1::int[]) AND "createdAt" >= $2 AND "createdAt" <= $3
       GROUP BY 1`,
      warehouseIds, from, to
    ),
  ]);
  const out = {};
  const at = (k) => (out[k] ||= { received: 0, receivedValue: 0, receipts: 0, piecesIn: 0, piecesOut: 0 });
  for (const r of receipts) Object.assign(at(r.key), { received: r.received, receivedValue: roundMoney(r.receivedValue), receipts: r.receipts });
  for (const r of ins) at(r.key).piecesIn = r.piecesIn;
  for (const r of outs) at(r.key).piecesOut = r.piecesOut;
  return out;
}

const NO_MOVEMENT = { received: 0, receivedValue: 0, receipts: 0, piecesIn: 0, piecesOut: 0 };

/**
 * Each warehouse line as it stood at the end of `asOf`: today's quantity with
 * every delivery and transfer recorded after that moment undone. A warehouse
 * opened after `asOf` held nothing. Stock changed without a record (Warehouses
 * → Stock) cannot be undone, so a line can work out below zero; it is shown as
 * zero and the pieces are returned as `unplaced`.
 * Returns [{ warehouseId, productId, quantity, unplaced, lowStockAlert, supplier }].
 */
async function warehouseLinesAsOf(warehouseIds, asOf) {
  if (!warehouseIds.length) return [];
  const rows = await prisma.$queryRawUnsafe(
    `WITH after AS (
       SELECT wid, pid, SUM(q)::int AS q FROM (
         SELECT "warehouseId" AS wid, "productId" AS pid, quantity AS q
         FROM warehouse_stock_receipts WHERE "warehouseId" = ANY($1::int[]) AND "createdAt" > $2
         UNION ALL
         SELECT "toWarehouseId", "productId", CASE WHEN status = 'PENDING' THEN 0 ELSE COALESCE("receivedQuantity", quantity) END
         FROM stock_transfers WHERE "toWarehouseId" = ANY($1::int[]) AND "createdAt" > $2
         UNION ALL
         SELECT "fromWarehouseId", "productId", -quantity
         FROM stock_transfers WHERE "fromWarehouseId" = ANY($1::int[]) AND "createdAt" > $2
       ) m GROUP BY 1, 2
     ),
     now AS (SELECT * FROM warehouse_inventory WHERE "warehouseId" = ANY($1::int[]))
     SELECT COALESCE(n."warehouseId", a.wid) AS "warehouseId", COALESCE(n."productId", a.pid) AS "productId",
            (COALESCE(n.quantity, 0) - COALESCE(a.q, 0))::int AS "raw",
            COALESCE(n."lowStockAlert", 10) AS "lowStockAlert", n.supplier AS "supplier"
     FROM now n FULL JOIN after a ON a.wid = n."warehouseId" AND a.pid = n."productId"
     JOIN warehouses w ON w.id = COALESCE(n."warehouseId", a.wid)
     WHERE w."createdAt" <= $2`,
    warehouseIds, asOf
  );
  return rows.map((r) => ({
    warehouseId: r.warehouseId,
    productId: r.productId,
    quantity: Math.max(0, r.raw),
    unplaced: Math.max(0, -r.raw),
    lowStockAlert: r.lowStockAlert,
    supplier: r.supplier,
  }));
}

/**
 * Each branch line as it stood at the end of `asOf`: today's quantity with
 * every receipt, transfer, sale and cancellation recorded after that moment
 * undone. A transfer lands when it is received; a cancelled sale left the
 * shelf when it was rung up and came back when the audit log says it was
 * cancelled. Stock changed without a record (Inventory → Adjust) cannot be
 * undone, so as with warehouses those pieces come back as `unplaced`.
 * Returns [{ branchId, productId, quantity, unplaced, lowStockAlert, supplier }].
 */
async function branchLinesAsOf(branchIds, asOf) {
  if (!branchIds.length) return [];
  const rows = await prisma.$queryRawUnsafe(
    `WITH cancels AS (
       SELECT s.id, COALESCE(MAX(al."createdAt"), s."createdAt") AS at
       FROM sales s
       LEFT JOIN audit_logs al ON al.action = 'CANCEL_SALE' AND al."entityId" = s.id::text
       WHERE s.status = 'CANCELLED' AND s."branchId" = ANY($1::int[])
       GROUP BY s.id
     ),
     after AS (
       SELECT bid, pid, SUM(q)::int AS q FROM (
         SELECT "branchId" AS bid, "productId" AS pid, quantity AS q
         FROM warehouse_stock_receipts WHERE "branchId" = ANY($1::int[]) AND "createdAt" > $2
         UNION ALL
         SELECT "toBranchId", "productId", COALESCE("receivedQuantity", quantity)
         FROM stock_transfers
         WHERE "toBranchId" = ANY($1::int[]) AND status <> 'PENDING' AND COALESCE("receivedAt", "createdAt") > $2
         UNION ALL
         SELECT "fromBranchId", "productId", -quantity
         FROM stock_transfers WHERE "fromBranchId" = ANY($1::int[]) AND "createdAt" > $2
         UNION ALL
         SELECT s."branchId", si."productId", -si.quantity
         FROM sale_items si JOIN sales s ON s.id = si."saleId"
         WHERE s."branchId" = ANY($1::int[]) AND s.status IN ('COMPLETED', 'PARTIALLY_PAID', 'CANCELLED')
           AND s."createdAt" > $2
         UNION ALL
         SELECT s."branchId", si."productId", si.quantity
         FROM sale_items si JOIN sales s ON s.id = si."saleId" JOIN cancels c ON c.id = s.id
         WHERE c.at > $2
       ) m GROUP BY 1, 2
     ),
     now AS (SELECT * FROM branch_inventory WHERE "branchId" = ANY($1::int[]))
     SELECT COALESCE(n."branchId", a.bid) AS "branchId", COALESCE(n."productId", a.pid) AS "productId",
            (COALESCE(n.quantity, 0) - COALESCE(a.q, 0))::int AS "raw",
            COALESCE(n."lowStockAlert", 10) AS "lowStockAlert", n.supplier AS "supplier"
     FROM now n FULL JOIN after a ON a.bid = n."branchId" AND a.pid = n."productId"
     JOIN branches b ON b.id = COALESCE(n."branchId", a.bid)
     WHERE b."createdAt" <= $2`,
    branchIds, asOf
  );
  return rows.map((r) => ({
    branchId: r.branchId,
    productId: r.productId,
    quantity: Math.max(0, r.raw),
    unplaced: Math.max(0, -r.raw),
    lowStockAlert: r.lowStockAlert,
    supplier: r.supplier,
  }));
}

/** The same figures the stock SQL gives, summed per warehouse (or branch) from as-of lines. */
async function stockRowsFromLines(lines, key = "warehouseId") {
  const products = await prisma.product.findMany({
    where: { id: { in: [...new Set(lines.map((l) => l.productId))] } },
    select: { id: true, costPrice: true, costPriceExpenses: true, price: true },
  });
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  const out = {};
  for (const l of lines) {
    const p = byId[l.productId] || {};
    const r = (out[l[key]] ||= { [key]: l[key], skuCount: 0, pieces: 0, costPriceTotal: 0, overheadTotal: 0, retailTotal: 0, lowLines: 0, unplaced: 0 });
    if (l.quantity > 0) r.skuCount += 1;
    r.pieces += l.quantity;
    r.costPriceTotal += l.quantity * (p.costPrice || 0);
    r.overheadTotal += l.quantity * (p.costPriceExpenses || 0);
    r.retailTotal += l.quantity * (p.price || 0);
    if (l.quantity <= l.lowStockAlert) r.lowLines += 1;
    r.unplaced += l.unplaced;
  }
  return Object.values(out);
}

router.get("/warehouse", authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("reports.view"), async (req, res) => {
  try {
    const warehouseIdParam =
      req.query.warehouseId != null && req.query.warehouseId !== ""
        ? parseInt(req.query.warehouseId, 10)
        : null;
    const { startDate, endDate } = req.query;

    const whWhere = { isActive: true };
    if (!Number.isNaN(warehouseIdParam) && warehouseIdParam !== null && warehouseIdParam > 0) {
      whWhere.id = warehouseIdParam;
    }
    // Shared warehouses (branchId null) belong to no single outlet, so they stay visible in
    // every branch-scoped view. See resolveWarehouseScope for the rule.
    const scope = resolveWarehouseScope(req);
    Object.assign(whWhere, scope.where);

    const list = await prisma.warehouse.findMany({
      where: whWhere,
      orderBy: { name: "asc" },
      include: { branch: { select: { id: true, name: true } } },
    });

    const warehouseIds = list.map((w) => w.id);
    const transferDateClause = prismaSaleCreatedAtClause(startDate, endDate);
    const [stockRows, transferOutRows, transferInRows] = warehouseIds.length
      ? await Promise.all([
          prisma.$queryRawUnsafe(
            `
            SELECT wi."warehouseId" AS "warehouseId",
                   COUNT(*) FILTER (WHERE wi.quantity > 0)::int AS "skuCount",
                   COALESCE(SUM(wi.quantity), 0)::bigint AS "pieces",
                   ${stockValueSql("wi")},
                   COUNT(*) FILTER (WHERE wi.quantity <= wi."lowStockAlert")::int AS "lowLines"
            FROM warehouse_inventory wi
            JOIN products p ON p.id = wi."productId"
            WHERE wi."warehouseId" = ANY($1::int[])
            GROUP BY wi."warehouseId"
            `,
            warehouseIds
          ),
          prisma.stockTransfer.groupBy({
            by: ["fromWarehouseId"],
            where: { fromWarehouseId: { in: warehouseIds }, ...transferDateClause },
            _count: { id: true },
          }),
          prisma.stockTransfer.groupBy({
            by: ["toWarehouseId"],
            where: { toWarehouseId: { in: warehouseIds }, ...transferDateClause },
            _count: { id: true },
          }),
        ])
      : [[], [], []];

    // A past end date shows stock as it stood then; otherwise today's levels.
    const periodEnd = transferDateClause.createdAt?.lte;
    const asOf = periodEnd && periodEnd < new Date() ? periodEnd : null;
    const asOfLines = asOf ? await warehouseLinesAsOf(warehouseIds, asOf) : null;
    const stockSource = asOfLines ? await stockRowsFromLines(asOfLines) : stockRows;

    const movedBy = await warehouseMovements({ warehouseIds, startDate, endDate });
    const stockByWarehouse = Object.fromEntries(stockSource.map((r) => [r.warehouseId, r]));
    const outByWarehouse = Object.fromEntries(transferOutRows.map((r) => [r.fromWarehouseId, r._count.id]));
    const inByWarehouse = Object.fromEntries(transferInRows.map((r) => [r.toWarehouseId, r._count.id]));

    const summaries = list.map((w) => {
      const r = stockByWarehouse[w.id] || {};
      const pieces = Number(r.pieces ?? 0);
      const figures = stockValueFigures(r);
      return {
        warehouseId: w.id,
        warehouseName: w.name,
        location: w.location,
        branchId: w.branchId,
        branchName: w.branch?.name ?? null,
        isActive: w.isActive,
        createdAt: w.createdAt,
        distinctSkus: Number(r.skuCount ?? 0),
        totalPieces: pieces,
        ...figures,
        /** @deprecated use totalStockValue */
        totalCostValue: figures.totalStockValue,
        lowStockLines: Number(r.lowLines ?? 0),
        transfersIn: Number(inByWarehouse[w.id] ?? 0),
        transfersOut: Number(outByWarehouse[w.id] ?? 0),
        // Pieces moved in the period (all time without dates).
        ...(movedBy[w.id] || NO_MOVEMENT),
        unplaced: Number(r.unplaced ?? 0),
        stockNote: asOf && new Date(w.createdAt) > asOf
          ? "Not open yet on this date."
          : pieces === 0
            ? (asOf ? "No stock on this date." : "No quantities recorded yet — receive stock via Warehouses → Stock (or transfers from a branch).")
            : null,
      };
    });

    /** Product detail when one warehouse is selected */
    let productLines = [];
    let productLinesDetailWarehouseId = null;
    const singleWarehouse = list.length === 1
      ? list[0]
      : Number.isFinite(warehouseIdParam)
        ? list.find((x) => x.id === warehouseIdParam)
        : null;

    if (singleWarehouse) {
      productLinesDetailWarehouseId = singleWarehouse.id;
      // Products on hand, plus any that moved in the period and are now at zero.
      const movedByProduct = await warehouseMovements({ warehouseIds: [singleWarehouse.id], startDate, endDate, byProduct: true });
      const movedIds = Object.keys(movedByProduct).map(Number);
      const productSelect = { id: true, name: true, category: true, costPrice: true, costPriceExpenses: true, price: true };
      let wis;
      if (asOfLines) {
        const mine = asOfLines.filter((l) => l.warehouseId === singleWarehouse.id && (l.quantity > 0 || movedIds.includes(l.productId)));
        const products = await prisma.product.findMany({ where: { id: { in: mine.map((l) => l.productId) } }, select: productSelect });
        const productBy = Object.fromEntries(products.map((p) => [p.id, p]));
        wis = mine.map((l) => ({ ...l, product: productBy[l.productId] }));
      } else {
        wis = await prisma.warehouseInventory.findMany({
          where: { warehouseId: singleWarehouse.id, OR: [{ quantity: { gt: 0 } }, { productId: { in: movedIds } }] },
          include: { product: { select: productSelect } },
          orderBy: { productId: "asc" },
        });
      }
      productLines = wis
        .map((wi) => ({ ...inventoryProductLine(wi), ...(movedByProduct[wi.productId] || NO_MOVEMENT) }))
        .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    }

    // Deliveries into the listed warehouses in the period, newest first.
    const receiptRows = warehouseIds.length
      ? await prisma.warehouseStockReceipt.findMany({
          where: { warehouseId: { in: warehouseIds }, ...transferDateClause },
          take: 750,
          orderBy: { createdAt: "desc" },
          include: {
            product: { select: { name: true } },
            warehouse: { select: { name: true } },
            receivedBy: { select: { fullName: true } },
          },
        })
      : [];
    const receiptHistory = receiptRows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      productName: r.product?.name ?? "—",
      warehouseName: r.warehouse?.name ?? "—",
      quantity: r.quantity,
      unitCost: r.unitCostSnapshot,
      lineValue: r.lineValueTotal,
      supplier: r.supplier || null,
      receivedByName: r.receivedBy?.fullName ?? "—",
      note: r.note || null,
    }));

    const andClauses = [];
    if (startDate || endDate) {
      const dateFilter = { createdAt: {} };
      if (startDate) dateFilter.createdAt.gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        dateFilter.createdAt.lte = end;
      }
      andClauses.push(dateFilter);
    }

    // scope.branchIds === null means every branch is in scope, so no transfer filter is needed.
    if (scope.branchIds) {
      const orClauses = [];
      if (scope.branchIds.length) {
        const branchMatch = scope.branchIds.length === 1 ? scope.branchIds[0] : { in: scope.branchIds };
        orClauses.push(
          { fromBranchId: branchMatch },
          { toBranchId: branchMatch },
          { fromWarehouse: { branchId: branchMatch } },
          { toWarehouse: { branchId: branchMatch } }
        );
      }
      if (scope.includeShared) {
        orClauses.push({ fromWarehouse: { branchId: null } }, { toWarehouse: { branchId: null } });
      }
      if (orClauses.length) andClauses.push({ OR: orClauses });
    }

    if (!Number.isNaN(warehouseIdParam) && warehouseIdParam && warehouseIdParam > 0) {
      andClauses.push({
        OR: [{ fromWarehouseId: warehouseIdParam }, { toWarehouseId: warehouseIdParam }],
      });
    }

    const transferWhereBuilt = andClauses.length ? { AND: andClauses } : {};

    const transfersRaw = await prisma.stockTransfer.findMany({
      where: transferWhereBuilt,
      take: 750,
      orderBy: { createdAt: "desc" },
      include: {
        product: { select: { name: true } },
        fromBranch: { select: { name: true } },
        toBranch: { select: { name: true } },
        fromWarehouse: { select: { name: true, branchId: true } },
        toWarehouse: { select: { name: true, branchId: true } },
        transferredBy: { select: { fullName: true } },
      },
    });

    const transferEconomics = {
      totalLines: 0,
      totalCostRecorded: 0,
      outboundFromWarehouseCost: 0,
      inboundToWarehouseCost: 0,
      warehouseToWarehouseCost: 0,
      warehouseToBranchCost: 0,
      branchToWarehouseCost: 0,
    };

    for (const t of transfersRaw) {
      const cost =
        typeof t.totalValue === "number" ? t.totalValue : (t.quantity || 0) * (t.costPrice || 0);
      transferEconomics.totalLines += 1;
      transferEconomics.totalCostRecorded += cost;
      const fw = Boolean(t.fromWarehouseId);
      const tw = Boolean(t.toWarehouseId);
      const fb = Boolean(t.fromBranchId);
      const tb = Boolean(t.toBranchId);
      if (fw && !fb) transferEconomics.outboundFromWarehouseCost += cost;
      if (tw && !tb) transferEconomics.inboundToWarehouseCost += cost;
      if (fw && tw && !fb && !tb) transferEconomics.warehouseToWarehouseCost += cost;
      if (fw && tb && !fb) transferEconomics.warehouseToBranchCost += cost;
      if (fb && tw && !tb) transferEconomics.branchToWarehouseCost += cost;
    }

    const transferHistory = transfersRaw.map((t) => {
      const fromWh = t.fromWarehouse?.name ? `${t.fromWarehouse.name} (warehouse)` : null;
      const fromBr = t.fromBranch?.name ? `${t.fromBranch.name} (branch)` : null;
      const fromLabel = fromWh || fromBr || "—";
      const toWh = t.toWarehouse?.name ? `${t.toWarehouse.name} (warehouse)` : null;
      const toBr = t.toBranch?.name ? `${t.toBranch.name} (branch)` : null;
      const toLabel = toWh || toBr || "—";

      let routeHint = "Transfer";
      if (t.fromWarehouseId && t.toWarehouseId && !t.fromBranchId && !t.toBranchId) {
        routeHint = "Warehouse → Warehouse";
      } else if (t.fromWarehouseId && t.toBranchId && !t.fromBranchId) {
        routeHint = "Warehouse → Branch";
      } else if (t.fromBranchId && t.toWarehouseId && !t.toBranchId) {
        routeHint = "Branch → Warehouse";
      }

      return {
        id: t.id,
        createdAt: t.createdAt,
        productName: t.product?.name ?? "—",
        quantity: t.quantity,
        unitCostRecorded: t.costPrice,
        totalCostRecorded:
          typeof t.totalValue === "number" ? t.totalValue : t.quantity * (t.costPrice || 0),
        fromLabel,
        toLabel,
        routeHint,
        transferredByName: t.transferredBy?.fullName ?? "—",
        note: t.note || null,
      };
    });

    const sharedListed = summaries.filter((sm) => sm.branchId == null).length;
    const warehouseStock = rollupStockValue(summaries);

    res.json({
      dateFiltered: !!(startDate || endDate),
      startDate: startDate || null,
      endDate: endDate || null,
      /** Set when stock figures are for the end of a past end date rather than today. */
      stockAsOf: asOf ? endDate : null,
      summaries,
      rollup: {
        warehousesListed: summaries.length,
        distinctSkusHedged: sumBy(summaries, (sm) => sm.distinctSkus),
        totalPieces: sumBy(summaries, (sm) => sm.totalPieces),
        ...warehouseStock,
        /** @deprecated use totalStockValue */
        totalCostValue: warehouseStock.totalStockValue,
        lowStockLines: sumBy(summaries, (sm) => sm.lowStockLines),
        transfersIn: sumBy(summaries, (sm) => sm.transfersIn),
        transfersOut: sumBy(summaries, (sm) => sm.transfersOut),
        received: sumBy(summaries, (sm) => sm.received),
        receivedValue: roundMoney(sumBy(summaries, (sm) => sm.receivedValue)),
        piecesIn: sumBy(summaries, (sm) => sm.piecesIn),
        piecesOut: sumBy(summaries, (sm) => sm.piecesOut),
        unplaced: sumBy(summaries, (sm) => sm.unplaced),
        sharedWarehousesListed: sharedListed,
        // Only explain shared warehouses when a branch filter is on, which is the case where
        // extra rows look unexpected. Unfiltered views need no note.
        rollupHint:
          sharedListed && req.query.branchId
            ? `${sharedListed} ${sharedListed === 1 ? "warehouse is" : "warehouses are"} not linked to a branch, so ${sharedListed === 1 ? "it stays" : "they stay"} listed under every branch. Link ${sharedListed === 1 ? "it" : "them"} to an outlet under Warehouses → Edit to scope ${sharedListed === 1 ? "it" : "them"} to one branch.`
            : null,
      },
      productLinesDetailWarehouseId,
      /** @deprecated */
      productLinesDetailForBranchId: productLinesDetailWarehouseId,
      productLines,
      transferEconomics,
      transferHistory,
      receiptHistory,
    });
  } catch (err) {
    console.error("[GET /reports/warehouse]", err);
    res.status(500).json({ error: "Could not generate warehouse report" });
  }
});

module.exports = router;
