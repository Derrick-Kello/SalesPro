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

/**
 * A person's commission for the month. Reaching the role's target earns
 * `rate` percent of all their sales; below it they earn nothing.
 */
function commissionFor({ sales, rule }) {
  const amount = roundMoney(num(sales));
  const target = roundMoney(num(rule?.target));
  const rate = num(rule?.rate);
  const qualified = rate > 0 && amount >= target;
  return {
    sales: amount,
    target,
    rate,
    qualified,
    earned: qualified ? roundMoney((amount * rate) / 100) : 0,
    progress: target > 0 ? roundMoney(Math.min(100, (amount / target) * 100)) : 100,
    remaining: roundMoney(Math.max(0, target - amount)),
    // What they would earn the moment they reach the target.
    atTarget: roundMoney((target * rate) / 100),
  };
}

module.exports = { monthCalendar, summarizeBranch, sumSummaries, commissionFor };
