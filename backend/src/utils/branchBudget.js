// Branch budget math: how a branch is doing against the month's overhead and
// sales targets. No database access, so every rule can be unit tested.

const { monthKey, roundMoney } = require("./finance");

const num = (n) => Number(n) || 0;
const pct = (part, whole) => (whole > 0 ? roundMoney((part / whole) * 100) : null);

/**
 * Where `now` sits in the month. A past month is fully elapsed, a future one
 * has not started. `daysLeft` counts today, since today's sales still count.
 */
function monthCalendar(month, now = new Date()) {
  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const current = monthKey(now);
  let daysElapsed;
  if (month < current) daysElapsed = daysInMonth;
  else if (month > current) daysElapsed = 0;
  else daysElapsed = new Date(now).getUTCDate();
  const isCurrent = month === current;
  const daysLeft = isCurrent ? daysInMonth - daysElapsed + 1 : month > current ? daysInMonth : 0;
  return { daysInMonth, daysElapsed, daysLeft, isCurrent, isPast: month < current, isFuture: month > current };
}

/**
 * One branch's month against its budget.
 * `actuals`: { sales, transactions, itemsSold, overheadCollected, expenses }.
 * Profit is deliberately left out: the branch dashboard is shown to staff.
 * `budget`: { overheadTarget, salesTarget } or null when none is set.
 */
function summarizeBranch({ budget, actuals, lastMonthSales = 0, calendar }) {
  const sales = roundMoney(num(actuals.sales));
  const overheadCollected = roundMoney(num(actuals.overheadCollected));
  const expenses = roundMoney(num(actuals.expenses));
  const transactions = num(actuals.transactions);
  const salesTarget = roundMoney(num(budget?.salesTarget));
  const overheadTarget = roundMoney(num(budget?.overheadTarget));
  const { daysInMonth, daysElapsed, daysLeft, isPast } = calendar;

  const avgDailySales = daysElapsed > 0 ? roundMoney(sales / daysElapsed) : 0;
  // A finished month's projection is what it actually made.
  const projectedSales = isPast ? sales : roundMoney(avgDailySales * daysInMonth);
  const salesRemaining = roundMoney(Math.max(0, salesTarget - sales));
  const overheadRemaining = roundMoney(Math.max(0, overheadTarget - overheadCollected));
  // Share of each sale that is overhead, so the target can be turned into sales.
  const overheadRate = sales > 0 ? overheadCollected / sales : 0;

  let status = "NO_TARGET";
  if (salesTarget > 0) {
    const expectedByNow = (salesTarget * daysElapsed) / daysInMonth;
    if (sales >= salesTarget) status = "REACHED";
    else if (isPast) status = "MISSED";
    else status = sales >= expectedByNow ? "ON_TRACK" : "BEHIND";
  }

  return {
    budgetSet: Boolean(budget) && (salesTarget > 0 || overheadTarget > 0),
    salesTarget,
    overheadTarget,
    note: budget?.note ?? null,
    sales,
    transactions,
    itemsSold: num(actuals.itemsSold),
    avgSale: transactions > 0 ? roundMoney(sales / transactions) : 0,
    overheadCollected,
    expenses,
    overheadBalance: roundMoney(overheadCollected - expenses),
    salesProgress: pct(sales, salesTarget),
    overheadProgress: pct(overheadCollected, overheadTarget),
    expensesOfBudget: pct(expenses, overheadTarget),
    salesRemaining,
    overheadRemaining,
    avgDailySales,
    projectedSales,
    dailySalesNeeded: daysLeft > 0 && salesRemaining > 0 ? roundMoney(salesRemaining / daysLeft) : 0,
    overheadRate: roundMoney(overheadRate * 100),
    salesNeededForOverhead: overheadTarget > 0 && overheadRate > 0 ? roundMoney(overheadTarget / overheadRate) : null,
    lastMonthSales: roundMoney(num(lastMonthSales)),
    salesChange: pct(sales - num(lastMonthSales), num(lastMonthSales)),
    status,
  };
}

/** Totals across branches; rates and progress are worked out from the sums. */
function sumSummaries(rows, calendar) {
  const add = (k) => rows.reduce((s, r) => s + num(r[k]), 0);
  const budget = { salesTarget: add("salesTarget"), overheadTarget: add("overheadTarget") };
  return summarizeBranch({
    budget,
    actuals: {
      sales: add("sales"),
      transactions: add("transactions"),
      itemsSold: add("itemsSold"),
      overheadCollected: add("overheadCollected"),
      expenses: add("expenses"),
    },
    lastMonthSales: add("lastMonthSales"),
    calendar,
  });
}

/** The company's standard tiers, used for any role without its own. */
const DEFAULT_COMMISSION_TIERS = [
  { from: 20000, rate: 1 },
  { from: 40000, rate: 1.5 },
  { from: 60000, rate: 1.8 },
  { from: 100000, rate: 2 },
];

/**
 * Clean, ascending tiers. Throws a message fit for the user on bad input,
 * since these come straight from the rules editor.
 */
function normalizeTiers(raw) {
  if (!Array.isArray(raw)) return [];
  const tiers = raw
    .map((t) => ({ from: roundMoney(num(t.from)), rate: roundMoney(num(t.rate)) }))
    .filter((t) => t.rate > 0)
    .sort((a, b) => a.from - b.from);
  for (const t of tiers) {
    if (t.from < 0) throw new Error("Tier amounts must be zero or more");
    if (t.rate > 100) throw new Error("Commission must be between 0% and 100%");
  }
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i].from === tiers[i - 1].from) throw new Error(`Two tiers start at ${tiers[i].from}`);
  }
  return tiers;
}

/**
 * A month's own commission tiers per branch, from budget rows, as
 * { branchId: tiers }. Branches without their own are left out.
 */
function branchTiersFrom(budgets) {
  const out = {};
  for (const b of budgets) {
    const tiers = Array.isArray(b.commissionTiers) ? normalizeTiers(b.commissionTiers) : [];
    if (tiers.length) out[b.branchId] = tiers;
  }
  return out;
}

/** True for a role the admin ticked to earn on the default tiers. */
function usesDefaultTiers(rule) {
  return Boolean(rule?.tiers && !Array.isArray(rule.tiers) && rule.tiers.useDefault);
}

/**
 * A saved rule's own tiers. Rows from before tiers existed hold one target and
 * rate. A role ticked for the default tiers has none of its own, so [] here.
 */
function tiersOf(rule) {
  if (!rule) return null;
  if (usesDefaultTiers(rule)) return [];
  if (Array.isArray(rule.tiers)) return normalizeTiers(rule.tiers);
  return num(rule.rate) > 0 ? [{ from: roundMoney(num(rule.target)), rate: num(rule.rate) }] : [];
}

/**
 * A person's commission for the month. Their sales pick the highest tier they
 * have reached, and that tier's rate is paid on all of those sales. Below the
 * first tier they earn nothing.
 */
function commissionFor({ sales, tiers }) {
  const amount = roundMoney(num(sales));
  const list = tiers || [];
  let index = -1;
  list.forEach((t, i) => { if (amount >= t.from) index = i; });
  const current = index >= 0 ? list[index] : null;
  const next = list[index + 1] || null;
  // Progress runs from the start of the current band to the next threshold.
  const floor = current ? current.from : 0;
  const progress = next
    ? roundMoney(Math.min(100, Math.max(0, ((amount - floor) / (next.from - floor || 1)) * 100)))
    : 100;
  return {
    sales: amount,
    tiers: list,
    tierIndex: index,
    qualified: Boolean(current),
    rate: current ? current.rate : 0,
    earned: current ? roundMoney((amount * current.rate) / 100) : 0,
    target: list[0]?.from ?? 0,
    nextFrom: next ? next.from : null,
    nextRate: next ? next.rate : null,
    // What a tier would pay is left out: staff see an amount only once they reach it.
    remaining: next ? roundMoney(Math.max(0, next.from - amount)) : 0,
    topTier: Boolean(current) && !next,
    progress,
  };
}

/**
 * A person's commission, one entry per branch. Each branch's sales pick their
 * own tier, so sales in two branches are never added together.
 * `salesRows`: [{ branchId, sales, transactions }]. `branchIds`: branches to
 * list even with no sales yet, such as the ones the person is assigned to.
 * `branchTiers`: { branchId: tiers } for branches the admin gave their own
 * targets; every other branch uses `tiers`.
 */
function commissionByBranch({ salesRows = [], tiers, branchIds = [], branchTiers = {} }) {
  const byBranch = new Map(branchIds.map((id) => [id, { sales: 0, transactions: 0 }]));
  for (const r of salesRows) {
    const cur = byBranch.get(r.branchId) || { sales: 0, transactions: 0 };
    byBranch.set(r.branchId, { sales: cur.sales + num(r.sales), transactions: cur.transactions + num(r.transactions) });
  }
  return [...byBranch].map(([branchId, s]) => ({
    branchId,
    transactions: s.transactions,
    ownTargets: Boolean(branchTiers[branchId]),
    ...commissionFor({ sales: s.sales, tiers: branchTiers[branchId] || tiers }),
  }));
}

/**
 * A person's commission from their primary branches. Each branch's full sales
 * count, whoever made them, on that branch's own tier.
 * `branchSales`: { branchId: { sales, transactions } }.
 */
function commissionForPrimaries({ primaryIds, branchSales, tiers, branchTiers }) {
  return commissionByBranch({
    salesRows: primaryIds.map((branchId) => ({
      branchId,
      sales: branchSales[branchId]?.sales,
      transactions: branchSales[branchId]?.transactions,
    })),
    tiers,
    branchTiers,
  });
}

module.exports = {
  monthCalendar,
  summarizeBranch,
  sumSummaries,
  commissionFor,
  commissionByBranch,
  commissionForPrimaries,
  tiersOf,
  usesDefaultTiers,
  normalizeTiers,
  branchTiersFrom,
  DEFAULT_COMMISSION_TIERS,
};
