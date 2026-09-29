// In-app notifications and the finance checks that raise them.
//
// Alerts go to every active admin plus anyone whose permissions include the
// matching key. `dedupeKey` makes each alert fire once per user, so the checks
// can run as often as we like.

const prisma = require("../prisma/client");
const {
  computeOverhead,
  monthKey,
  monthRange,
  payoutDueDate,
  dayKey,
  roundMoney,
} = require("./finance");

/** Active users who should hear about `permissionKey`. */
async function recipientsFor(permissionKey) {
  const { effectivePermsForUser } = require("../routes/settings");
  const users = await prisma.user.findMany({
    where: { isActive: true, role: { not: "CASHIER" } },
    select: { id: true, role: true },
  });
  const ids = [];
  for (const u of users) {
    if (u.role === "ADMIN") { ids.push(u.id); continue; }
    try {
      const perms = await effectivePermsForUser(u.id, u.role);
      if (perms[permissionKey]) ids.push(u.id);
    } catch {
      // A broken permission row should not stop admins being told.
    }
  }
  return ids;
}

/** Create one notification per user; repeats of the same dedupeKey are skipped. */
async function notify(userIds, { type, title, body, link, severity = "info", dedupeKey }) {
  if (!userIds.length) return 0;
  const { count } = await prisma.notification.createMany({
    data: userIds.map((userId) => ({ userId, type, title, body, link, severity, dedupeKey })),
    skipDuplicates: true,
  });
  return count;
}

function money(n) {
  return Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Everything the overhead page and the alerts need for one month. */
async function loadOverhead(month) {
  const { start, end } = monthRange(month);
  const [record, categories, spent] = await Promise.all([
    prisma.overheadMonth.findUnique({
      where: { month },
      include: {
        allocations: true,
        transfers: { orderBy: { date: "desc" } },
        fundings: { orderBy: { date: "desc" } },
      },
    }),
    prisma.expenseCategory.findMany({ orderBy: { name: "asc" } }),
    prisma.expense.groupBy({
      by: ["categoryId"],
      where: { date: { gte: start, lt: end } },
      _sum: { amount: true },
    }),
  ]);
  const spentByCategory = Object.fromEntries(spent.map((r) => [r.categoryId, r._sum.amount ?? 0]));
  const summary = computeOverhead({
    amount: record?.amount ?? 0,
    allocations: record?.allocations ?? [],
    transfers: record?.transfers ?? [],
    fundings: record?.fundings ?? [],
    categories,
    spentByCategory,
  });
  return { record, categories, summary };
}

/** Raise overhead alerts for a month. Only months with an overhead set are checked. */
async function checkOverhead(month) {
  const { record, summary } = await loadOverhead(month);
  if (!record) return;
  const users = await recipientsFor("overhead.view");
  if (!users.length) return;

  // Keys carry the funding level, not the amount spent: each new expense in a
  // short month does not re-alert, but a top-up that still falls short does.
  if (summary.shortfall > 0) {
    await notify(users, {
      type: "OVERHEAD_SHORT",
      severity: "danger",
      title: `Overhead short for ${month}`,
      body: `Expenses of ${money(summary.totalSpent)} exceed the overhead of ${money(summary.totalAvailable)} by ${money(summary.shortfall)}. Take a loan or move in-house funds to cover it.`,
      link: "expenses-overhead",
      dedupeKey: `overhead-short:${month}:${summary.totalAvailable}`,
    });
  }
  if (summary.overAllocated) {
    await notify(users, {
      type: "OVERHEAD_OVERALLOCATED",
      severity: "warning",
      title: `Overhead over-allocated for ${month}`,
      body: `Category allocations add up to ${money(summary.totalAllocated)}, more than the overhead of ${money(summary.amount)}.`,
      link: "expenses-overhead",
      dedupeKey: `overhead-overalloc:${month}:${summary.amount}:${summary.totalAllocated}`,
    });
  }
  for (const r of summary.rows.filter((row) => row.overspent)) {
    await notify(users, {
      type: "CATEGORY_OVERSPENT",
      severity: "warning",
      title: `${r.categoryName} is over budget`,
      body: `${r.categoryName} has spent ${money(r.spent)} of ${money(r.available)} for ${month}, ${money(r.spent - r.available)} over. Move funds from another category or add funding.`,
      link: "expenses-overhead",
      dedupeKey: `category-over:${month}:${r.categoryId}:${r.available}`,
    });
  }
}

/** Remind people about salaries due today or overdue this month and not yet paid. */
async function checkPaydays(today = new Date()) {
  const period = monthKey(today);
  const [employees, paid] = await Promise.all([
    prisma.salaryEmployee.findMany({ where: { isActive: true, salary: { gt: 0 } } }),
    prisma.salaryPayout.findMany({ where: { period, status: "PAID" }, select: { employeeId: true } }),
  ]);
  const paidIds = new Set(paid.map((p) => p.employeeId));
  const due = employees.filter(
    (e) => !paidIds.has(e.id) && dayKey(payoutDueDate(period, e.payday)) <= dayKey(today)
  );
  if (!due.length) return;
  const users = await recipientsFor("salaries.manage");
  for (const e of due) {
    const dueDay = dayKey(payoutDueDate(period, e.payday));
    const isToday = dueDay === dayKey(today);
    await notify(users, {
      type: "PAYDAY",
      severity: isToday ? "info" : "warning",
      title: isToday ? `Payday: ${e.fullName}` : `Salary overdue: ${e.fullName}`,
      body: `${money(roundMoney(e.salary))} ${isToday ? "is due today" : `was due on ${dueDay}`}. Pay it, then tick it as paid under Salaries.`,
      link: "salaries-payouts",
      dedupeKey: `payday:${e.id}:${period}:${isToday ? "due" : "overdue"}`,
    });
  }
}

let lastRun = 0;

/**
 * Run every finance check, at most once a minute unless forced. Callers never
 * wait on failures: a broken check must not break the request that ran it.
 */
async function runFinanceChecks({ force = false, months = [] } = {}) {
  const now = Date.now();
  if (!force && now - lastRun < 60_000) return;
  lastRun = now;
  const toCheck = new Set([monthKey(), ...months]);
  try {
    for (const m of toCheck) await checkOverhead(m);
    await checkPaydays();
  } catch (err) {
    console.error("[finance checks]", err.message);
  }
}

/** Fire-and-forget re-check after money moves in a given month. */
function recheckMonth(date) {
  runFinanceChecks({ force: true, months: [monthKey(date || new Date())] }).catch(() => {});
}

module.exports = {
  recipientsFor,
  notify,
  loadOverhead,
  checkOverhead,
  checkPaydays,
  runFinanceChecks,
  recheckMonth,
};
