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
 * `actuals`: { sales, transactions, itemsSold, costPrice, overheadCollected, expenses }.
 * `budget`: { overheadTarget, salesTarget } or null when none is set.
 */
function summarizeBranch({ budget, actuals, lastMonthSales = 0, calendar }) {
  const sales = roundMoney(num(actuals.sales));
  const costPrice = roundMoney(num(actuals.costPrice));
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
    costPrice,
    overheadCollected,
    expenses,
    overheadBalance: roundMoney(overheadCollected - expenses),
    netProfit: roundMoney(sales - costPrice - overheadCollected),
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
      costPrice: add("costPrice"),
      overheadCollected: add("overheadCollected"),
      expenses: add("expenses"),
    },
    lastMonthSales: add("lastMonthSales"),
    calendar,
  });
}

module.exports = { monthCalendar, summarizeBranch, sumSummaries };
