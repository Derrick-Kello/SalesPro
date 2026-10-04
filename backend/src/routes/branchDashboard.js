// Branch dashboard: each branch's month against the budget the admin set for
// it, an overhead target to pay its own running costs and a sales target.

const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, checkPermission } = require("../middleware/auth");
const { resolveReportBranches, isBranchAccessible } = require("../utils/branchScope");
const { logAudit } = require("../utils/auditLogger");
const { isMonthKey, monthKey, monthRange, roundMoney } = require("../utils/finance");
const { monthCalendar, summarizeBranch, sumSummaries, commissionFor } = require("../utils/branchBudget");
const { ROLE_DEFAULTS } = require("../permissions");

const router = express.Router();
router.use(authenticate);

const INVOICED = `s.status IN ('COMPLETED','PARTIALLY_PAID')`;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function send(res, err, fallback) {
  if (err.status) return res.status(err.status).json({ error: err.message });
  console.error(err);
  return res.status(500).json({ error: fallback });
}

function monthOf(raw) {
  const m = raw || monthKey();
  if (!isMonthKey(m)) throw httpError(400, "Month must look like 2026-09");
  return m;
}

function previousMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return monthKey(new Date(Date.UTC(y, m - 2, 1)));
}

/** Active branches in the user's scope (all of them for an admin with no filter). */
async function branchesInScope(req) {
  const { branchIds } = resolveReportBranches(req);
  return prisma.branch.findMany({
    where: { isActive: true, ...(branchIds ? { id: { in: branchIds } } : {}) },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

/** Sales takings (shipping excluded, same as the P&L) per branch for a month. */
async function salesByBranch(ids, month) {
  const { start, end } = monthRange(month);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT s."branchId" AS "branchId",
            COUNT(*)::int AS "transactions",
            COALESCE(SUM(s."grandTotal" - COALESCE(s.shipping, 0)), 0)::float AS "sales"
     FROM sales s
     WHERE ${INVOICED} AND s."createdAt" >= $1 AND s."createdAt" < $2 AND s."branchId" = ANY($3::int[])
     GROUP BY s."branchId"`,
    start, end, ids
  );
  return Object.fromEntries(rows.map((r) => [r.branchId, r]));
}

async function itemsByBranch(ids, month) {
  const { start, end } = monthRange(month);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT s."branchId" AS "branchId",
            COALESCE(SUM(si.quantity), 0)::int AS "itemsSold",
            COALESCE(SUM(si.quantity * COALESCE(p."costPriceExpenses", 0)), 0)::float AS "overheadCollected"
     FROM sale_items si
     JOIN sales s ON s.id = si."saleId"
     JOIN products p ON p.id = si."productId"
     WHERE ${INVOICED} AND s."createdAt" >= $1 AND s."createdAt" < $2 AND s."branchId" = ANY($3::int[])
     GROUP BY s."branchId"`,
    start, end, ids
  );
  return Object.fromEntries(rows.map((r) => [r.branchId, r]));
}

async function expensesByBranch(ids, month) {
  const { start, end } = monthRange(month);
  const rows = await prisma.expense.groupBy({
    by: ["branchId"],
    where: { branchId: { in: ids }, date: { gte: start, lt: end } },
    _sum: { amount: true },
  });
  return Object.fromEntries(rows.map((r) => [r.branchId, r._sum.amount ?? 0]));
}

/** Day by day sales for one branch, running total and the even pace to the target. */
async function dailySales(branchId, month, salesTarget, calendar) {
  const { start, end } = monthRange(month);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT TO_CHAR(s."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "day",
            COALESCE(SUM(s."grandTotal" - COALESCE(s.shipping, 0)), 0)::float AS "sales"
     FROM sales s
     WHERE ${INVOICED} AND s."createdAt" >= $1 AND s."createdAt" < $2 AND s."branchId" = $3
     GROUP BY 1`,
    start, end, branchId
  );
  const byDay = Object.fromEntries(rows.map((r) => [r.day, r.sales]));
  const out = [];
  let running = 0;
  for (let d = 1; d <= calendar.daysInMonth; d++) {
    const day = `${month}-${String(d).padStart(2, "0")}`;
    const sales = roundMoney(byDay[day] || 0);
    running += sales;
    out.push({
      day,
      sales,
      // Days still ahead have no running total, so the line stops at today.
      cumulative: d <= calendar.daysElapsed ? roundMoney(running) : null,
      targetPace: salesTarget > 0 ? roundMoney((salesTarget * d) / calendar.daysInMonth) : null,
    });
  }
  return out;
}

async function branchDetail(branchId, month, summary, calendar) {
  const { start, end } = monthRange(month);
  const [daily, expenseRows, categories, topProducts] = await Promise.all([
    dailySales(branchId, month, summary.salesTarget, calendar),
    prisma.expense.groupBy({
      by: ["categoryId"],
      where: { branchId, date: { gte: start, lt: end } },
      _sum: { amount: true },
      _count: { id: true },
    }),
    prisma.expenseCategory.findMany({ select: { id: true, name: true } }),
    prisma.$queryRawUnsafe(
      `SELECT p.id, p.name,
              SUM(si.quantity)::int AS "qty",
              COALESCE(SUM(si.subtotal), 0)::float AS "revenue"
       FROM sale_items si
       JOIN sales s ON s.id = si."saleId"
       JOIN products p ON p.id = si."productId"
       WHERE ${INVOICED} AND s."createdAt" >= $1 AND s."createdAt" < $2 AND s."branchId" = $3
       GROUP BY p.id, p.name
       ORDER BY "revenue" DESC
       LIMIT 8`,
      start, end, branchId
    ),
  ]);
  const catName = Object.fromEntries(categories.map((c) => [c.id, c.name]));
  return {
    daily,
    expensesByCategory: expenseRows
      .map((r) => ({
        categoryId: r.categoryId,
        categoryName: catName[r.categoryId] || "Unknown category",
        amount: roundMoney(r._sum.amount ?? 0),
        count: r._count.id,
      }))
      .sort((a, b) => b.amount - a.amount),
    topProducts,
  };
}

// Every branch in scope for the month; with one branch picked, its full detail.
router.get("/", checkPermission("branch_dashboard.view"), async (req, res) => {
  try {
    const month = monthOf(req.query.month);
    const calendar = monthCalendar(month);
    const branches = await branchesInScope(req);
    const ids = branches.map((b) => b.id);
    if (!ids.length) {
      return res.json({ month, calendar, branches: [], totals: sumSummaries([], calendar), detail: null });
    }

    const [sales, items, expenses, lastSales, budgets] = await Promise.all([
      salesByBranch(ids, month),
      itemsByBranch(ids, month),
      expensesByBranch(ids, month),
      salesByBranch(ids, previousMonth(month)),
      prisma.branchBudget.findMany({ where: { month, branchId: { in: ids } } }),
    ]);
    const budgetBy = Object.fromEntries(budgets.map((b) => [b.branchId, b]));

    const rows = branches.map((b) => ({
      branchId: b.id,
      branchName: b.name.trim(),
      ...summarizeBranch({
        budget: budgetBy[b.id] || null,
        actuals: {
          sales: sales[b.id]?.sales,
          transactions: sales[b.id]?.transactions,
          itemsSold: items[b.id]?.itemsSold,
          overheadCollected: items[b.id]?.overheadCollected,
          expenses: expenses[b.id],
        },
        lastMonthSales: lastSales[b.id]?.sales,
        calendar,
      }),
    }));

    const requested = req.query.branchId ? parseInt(req.query.branchId, 10) : null;
    const focus = requested != null
      ? rows.find((r) => r.branchId === requested)
      : rows.length === 1 ? rows[0] : null;

    res.json({
      month,
      calendar,
      branches: rows,
      totals: sumSummaries(rows, calendar),
      focusBranchId: focus?.branchId ?? null,
      detail: focus ? await branchDetail(focus.branchId, month, focus, calendar) : null,
    });
  } catch (err) {
    send(res, err, "Could not load the branch dashboard");
  }
});

// The month's budget for every branch the user can set one for.
router.get("/budgets", checkPermission("branch_budgets.manage"), async (req, res) => {
  try {
    const month = monthOf(req.query.month);
    const branches = await branchesInScope(req);
    const budgets = await prisma.branchBudget.findMany({
      where: { month, branchId: { in: branches.map((b) => b.id) } },
    });
    const by = Object.fromEntries(budgets.map((b) => [b.branchId, b]));
    res.json({
      month,
      budgets: branches.map((b) => ({
        branchId: b.id,
        branchName: b.name.trim(),
        overheadTarget: by[b.id]?.overheadTarget ?? 0,
        salesTarget: by[b.id]?.salesTarget ?? 0,
        note: by[b.id]?.note ?? null,
        set: Boolean(by[b.id]),
      })),
    });
  } catch (err) {
    send(res, err, "Could not load branch budgets");
  }
});

// Save the month's budgets. Body: { budgets: [{ branchId, overheadTarget, salesTarget, note }] }.
// A branch with both targets at zero and no note has its budget cleared.
router.put("/budgets/:month", checkPermission("branch_budgets.manage"), async (req, res) => {
  try {
    const month = monthOf(req.params.month);
    const list = Array.isArray(req.body.budgets) ? req.body.budgets : [];
    const clean = [];
    for (const b of list) {
      const branchId = parseInt(b.branchId, 10);
      if (Number.isNaN(branchId)) continue;
      if (!isBranchAccessible(req.user, branchId)) throw httpError(403, "You can only set budgets for your own branches");
      const overheadTarget = roundMoney(parseFloat(b.overheadTarget || 0));
      const salesTarget = roundMoney(parseFloat(b.salesTarget || 0));
      if (!Number.isFinite(overheadTarget) || overheadTarget < 0 || !Number.isFinite(salesTarget) || salesTarget < 0) {
        throw httpError(400, "Targets must be zero or more");
      }
      const note = b.note ? String(b.note).trim() || null : null;
      clean.push({ branchId, overheadTarget, salesTarget, note });
    }

    await prisma.$transaction(
      clean.map((b) =>
        b.overheadTarget === 0 && b.salesTarget === 0 && !b.note
          ? prisma.branchBudget.deleteMany({ where: { branchId: b.branchId, month } })
          : prisma.branchBudget.upsert({
              where: { branchId_month: { branchId: b.branchId, month } },
              update: { overheadTarget: b.overheadTarget, salesTarget: b.salesTarget, note: b.note },
              create: { ...b, month, createdById: req.user.id },
            })
      )
    );

    logAudit(req, {
      action: "SET_BRANCH_BUDGETS",
      entity: "BranchBudget",
      details: { month, budgets: clean },
    });
    res.json({ month, saved: clean.length });
  } catch (err) {
    send(res, err, "Could not save branch budgets");
  }
});

// ── Commission ───────────────────────────────────────────────────────────────

/** Each person's own sales for the month, across every branch. */
async function salesByUser(month, userIds = null) {
  const { start, end } = monthRange(month);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT s."userId" AS "userId", COUNT(*)::int AS "transactions",
            COALESCE(SUM(s."grandTotal" - COALESCE(s.shipping, 0)), 0)::float AS "sales"
     FROM sales s
     WHERE ${INVOICED} AND s."createdAt" >= $1 AND s."createdAt" < $2
       ${userIds ? `AND s."userId" = ANY($3::int[])` : ""}
     GROUP BY s."userId"`,
    ...(userIds ? [start, end, userIds] : [start, end])
  );
  return Object.fromEntries(rows.map((r) => [r.userId, r]));
}

/** Built-in and custom roles, as { role, label }. */
async function allRoles() {
  const { loadRolePerms } = require("./settings");
  const { customRoles } = await loadRolePerms();
  const pretty = (key) => key.toLowerCase().split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  return [
    { role: "ADMIN", label: "Admin" },
    ...Object.keys(ROLE_DEFAULTS).map((role) => ({ role, label: pretty(role) })),
    ...Object.entries(customRoles).map(([role, def]) => ({ role, label: def?.name || pretty(role) })),
  ];
}

async function canManageCommission(user) {
  if (user.role === "ADMIN") return true;
  const { effectivePermsForUser } = require("./settings");
  return Boolean((await effectivePermsForUser(user.id, user.role))["commissions.manage"]);
}

// The signed-in person's commission for the month, and everyone's for those who manage it.
router.get("/commission", checkPermission("branch_dashboard.view"), async (req, res) => {
  try {
    const month = monthOf(req.query.month);
    const rules = await prisma.commissionRule.findMany();
    const ruleBy = Object.fromEntries(rules.map((r) => [r.role, r]));

    const mine = ruleBy[req.user.role];
    const mySales = mine ? (await salesByUser(month, [req.user.id]))[req.user.id] : null;
    const me = mine ? { role: req.user.role, ...commissionFor({ sales: mySales?.sales, rule: mine }) } : null;

    let team = null;
    if (await canManageCommission(req.user)) {
      const [sales, users] = await Promise.all([
        salesByUser(month),
        prisma.user.findMany({
          where: { isActive: true, role: { in: rules.map((r) => r.role) } },
          select: { id: true, fullName: true, role: true, branch: { select: { name: true } } },
        }),
      ]);
      // People who sold this month count too, even with no rule for their role.
      const known = new Set(users.map((u) => u.id));
      const extraIds = Object.keys(sales).map(Number).filter((id) => !known.has(id));
      const extras = extraIds.length
        ? await prisma.user.findMany({
            where: { id: { in: extraIds } },
            select: { id: true, fullName: true, role: true, branch: { select: { name: true } } },
          })
        : [];
      team = [...users, ...extras]
        .map((u) => ({
          userId: u.id,
          name: u.fullName,
          role: u.role,
          branchName: u.branch?.name?.trim() || null,
          hasRule: Boolean(ruleBy[u.role]),
          transactions: sales[u.id]?.transactions ?? 0,
          ...commissionFor({ sales: sales[u.id]?.sales, rule: ruleBy[u.role] }),
        }))
        .sort((a, b) => b.sales - a.sales);
    }

    res.json({ month, me, team, totalEarned: team ? roundMoney(team.reduce((s, t) => s + t.earned, 0)) : null });
  } catch (err) {
    send(res, err, "Could not load commission");
  }
});

// Every role with its commission rule, set or not.
router.get("/commission/rules", checkPermission("commissions.manage"), async (req, res) => {
  try {
    const [roles, rules] = await Promise.all([allRoles(), prisma.commissionRule.findMany()]);
    const by = Object.fromEntries(rules.map((r) => [r.role, r]));
    res.json({
      rules: roles.map((r) => ({
        ...r,
        target: by[r.role]?.target ?? 0,
        rate: by[r.role]?.rate ?? 0,
        set: Boolean(by[r.role]),
      })),
    });
  } catch (err) {
    send(res, err, "Could not load commission rules");
  }
});

// Save rules. Body: { rules: [{ role, target, rate }] }. A rate of 0 removes the role's rule.
router.put("/commission/rules", checkPermission("commissions.manage"), async (req, res) => {
  try {
    const known = new Set((await allRoles()).map((r) => r.role));
    const list = Array.isArray(req.body.rules) ? req.body.rules : [];
    const clean = [];
    for (const r of list) {
      const role = String(r.role || "");
      if (!known.has(role)) throw httpError(400, `Unknown role ${role}`);
      const target = roundMoney(parseFloat(r.target || 0));
      const rate = roundMoney(parseFloat(r.rate || 0));
      if (!Number.isFinite(target) || target < 0) throw httpError(400, "Targets must be zero or more");
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw httpError(400, "Commission must be between 0% and 100%");
      clean.push({ role, target, rate });
    }

    await prisma.$transaction(
      clean.map((r) =>
        r.rate === 0
          ? prisma.commissionRule.deleteMany({ where: { role: r.role } })
          : prisma.commissionRule.upsert({
              where: { role: r.role },
              update: { target: r.target, rate: r.rate },
              create: { ...r, createdById: req.user.id },
            })
      )
    );
    logAudit(req, { action: "SET_COMMISSION_RULES", entity: "CommissionRule", details: { rules: clean } });
    res.json({ saved: clean.length });
  } catch (err) {
    send(res, err, "Could not save commission rules");
  }
});

module.exports = router;
