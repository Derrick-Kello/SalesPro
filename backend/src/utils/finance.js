// Pure money math for overhead budgeting, salaries and the shipping account.
// No database access here, so every rule can be unit tested directly.

const TOL = 0.009;

function roundMoney(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

const num = (n) => Number(n) || 0;

/** "YYYY-MM" for a date (UTC, which is also Ghana local time). */
function monthKey(date = new Date()) {
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function isMonthKey(s) {
  return typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
}

/** First instant of the month and first instant of the next one. */
function monthRange(month) {
  const [y, m] = month.split("-").map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)) };
}

/** Payday as a date in the given month, clamped to the month's last day. */
function payoutDueDate(period, payday) {
  const [y, m] = period.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(Math.max(1, parseInt(payday, 10) || 1), lastDay);
  return new Date(Date.UTC(y, m - 1, day));
}

/** YYYY-MM-DD in UTC, for comparing calendar days. */
function dayKey(date) {
  return new Date(date).toISOString().slice(0, 10);
}

/** 'upcoming' | 'due' | 'overdue' | 'paid' for a payout as of `today`. */
function payoutState(payout, today = new Date()) {
  if (payout.status === "PAID") return "paid";
  const due = dayKey(payout.dueDate);
  const now = dayKey(today);
  if (due === now) return "due";
  return due < now ? "overdue" : "upcoming";
}

/**
 * Where each category stands against the month's overhead.
 *
 * - `amount` is the base overhead for the month.
 * - An allocation is either PERCENT of the base amount or a FIXED sum.
 * - Transfers move budget between categories; fundings (loans or in-house
 *   money) add to the month, optionally earmarked for one category.
 * - Categories without any budget draw on the unallocated pool.
 */
function computeOverhead({
  amount = 0,
  allocations = [],
  transfers = [],
  fundings = [],
  categories = [],
  spentByCategory = {},
}) {
  const base = num(amount);

  const rows = categories.map((c) => {
    const alloc = allocations.find((a) => a.categoryId === c.id);
    const allocated = alloc
      ? roundMoney(alloc.mode === "PERCENT" ? (base * num(alloc.value)) / 100 : num(alloc.value))
      : 0;
    const transfersIn = roundMoney(
      transfers.filter((t) => t.toCategoryId === c.id).reduce((s, t) => s + num(t.amount), 0)
    );
    const transfersOut = roundMoney(
      transfers.filter((t) => t.fromCategoryId === c.id).reduce((s, t) => s + num(t.amount), 0)
    );
    const funded = roundMoney(
      fundings.filter((f) => f.categoryId === c.id).reduce((s, f) => s + num(f.amount), 0)
    );
    const available = roundMoney(allocated + transfersIn - transfersOut + funded);
    const spent = roundMoney(num(spentByCategory[c.id]));
    const budgeted = Boolean(alloc) || transfersIn > 0 || funded > 0;
    return {
      categoryId: c.id,
      categoryName: c.name,
      isDefault: Boolean(c.isDefault),
      mode: alloc ? alloc.mode : null,
      value: alloc ? num(alloc.value) : null,
      allocated,
      transfersIn,
      transfersOut,
      funded,
      available,
      spent,
      remaining: roundMoney(available - spent),
      budgeted,
      overspent: budgeted && spent > available + TOL,
    };
  });

  const totalAllocated = roundMoney(rows.reduce((s, r) => s + r.allocated, 0));
  const totalFunding = roundMoney(fundings.reduce((s, f) => s + num(f.amount), 0));
  const loanFunding = roundMoney(
    fundings.filter((f) => f.kind === "LOAN").reduce((s, f) => s + num(f.amount), 0)
  );
  const inHouseFunding = roundMoney(totalFunding - loanFunding);
  const unearmarkedFunding = roundMoney(
    fundings.filter((f) => f.categoryId == null).reduce((s, f) => s + num(f.amount), 0)
  );
  const totalAvailable = roundMoney(base + totalFunding);
  const totalSpent = roundMoney(
    Object.values(spentByCategory).reduce((s, v) => s + num(v), 0)
  );
  const unbudgetedSpent = roundMoney(
    rows.filter((r) => !r.budgeted).reduce((s, r) => s + r.spent, 0)
  );
  const unallocated = roundMoney(base - totalAllocated + unearmarkedFunding);
  const outstandingLoans = roundMoney(
    fundings
      .filter((f) => f.kind === "LOAN")
      .reduce((s, f) => s + Math.max(0, num(f.amount) - num(f.repaidAmount)), 0)
  );

  return {
    amount: base,
    totalAllocated,
    totalFunding,
    loanFunding,
    inHouseFunding,
    totalAvailable,
    totalSpent,
    remaining: roundMoney(totalAvailable - totalSpent),
    shortfall: roundMoney(Math.max(0, totalSpent - totalAvailable)),
    unallocated,
    unbudgetedSpent,
    overAllocated: totalAllocated > base + TOL,
    outstandingLoans,
    rows,
  };
}

/**
 * The shipping account: what was charged for shipping against what was spent
 * on it. Kept apart from revenue, expenses and profit everywhere.
 */
function shippingAccount({ saleShipping = 0, manualShipping = 0, expenses = 0 }) {
  const charged = roundMoney(num(saleShipping) + num(manualShipping));
  const spent = roundMoney(expenses);
  return {
    saleShipping: roundMoney(saleShipping),
    manualShipping: roundMoney(manualShipping),
    charged,
    expenses: spent,
    balance: roundMoney(charged - spent),
  };
}

module.exports = {
  TOL,
  roundMoney,
  monthKey,
  isMonthKey,
  monthRange,
  payoutDueDate,
  dayKey,
  payoutState,
  computeOverhead,
  shippingAccount,
};
