// Branch dashboard: each branch's month against the budget the admin set for
// it, an overhead target to pay its own running costs and a sales target.

const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, checkPermission } = require("../middleware/auth");
const { resolveReportBranches, isBranchAccessible } = require("../utils/branchScope");
const { logAudit } = require("../utils/auditLogger");
const { isMonthKey, monthKey, monthRange, roundMoney } = require("../utils/finance");
const {
  monthCalendar,
  summarizeBranch,
  sumSummaries,
  commissionByBranch,
  tiersOf,
  usesDefaultTiers,
  normalizeTiers,
  DEFAULT_COMMISSION_TIERS,
} = require("../utils/branchBudget");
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

/** Each person's own sales for the month, per branch, as { userId: [{ branchId, sales, transactions }] }. */
async function salesByUserBranch(month, userIds = null) {
  const { start, end } = monthRange(month);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT s."userId" AS "userId", s."branchId" AS "branchId", COUNT(*)::int AS "transactions",
            COALESCE(SUM(s."grandTotal" - COALESCE(s.shipping, 0)), 0)::float AS "sales"
     FROM sales s
     WHERE ${INVOICED} AND s."createdAt" >= $1 AND s."createdAt" < $2
       ${userIds ? `AND s."userId" = ANY($3::int[])` : ""}
     GROUP BY s."userId", s."branchId"`,
    ...(userIds ? [start, end, userIds] : [start, end])
  );
  const out = {};
  for (const r of rows) (out[r.userId] ||= []).push(r);
  return out;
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

const DEFAULT_ROLE = "DEFAULT";

/**
 * Only roles the admin ticked earn commission. A ticked role uses the default
 * tiers (saved, else built in) unless it was given its own.
 */
async function loadCommissionTiers() {
  const rules = await prisma.commissionRule.findMany();
  const byRole = Object.fromEntries(rules.filter((r) => r.role !== DEFAULT_ROLE).map((r) => [r.role, r]));
  const saved = rules.find((r) => r.role === DEFAULT_ROLE);
  const defaults = saved ? tiersOf(saved) : DEFAULT_COMMISSION_TIERS;
  const modeFor = (role) => {
    const r = byRole[role];
    if (!r) return "NONE";
    if (usesDefaultTiers(r)) return "DEFAULT";
    return tiersOf(r).length ? "OWN" : "NONE";
  };
  const tiersFor = (role) => {
    const mode = modeFor(role);
    return mode === "DEFAULT" ? defaults : mode === "OWN" ? tiersOf(byRole[role]) : [];
  };
  return { defaults, modeFor, tiersFor };
}

// The signed-in person's commission for the month, and everyone's for those who manage it.
// Commission is worked out per branch: a person selling in two branches gets
// one entry for each, every one on its own tier.
router.get("/commission", checkPermission("branch_dashboard.view"), async (req, res) => {
  try {
    const month = monthOf(req.query.month);
    const [{ tiersFor }, allBranches] = await Promise.all([
      loadCommissionTiers(),
      prisma.branch.findMany({ select: { id: true, name: true } }),
    ]);
    const branchName = Object.fromEntries(allBranches.map((b) => [b.id, b.name.trim()]));
    const named = (rows) => rows.map((r) => ({ ...r, branchName: branchName[r.branchId] ?? null }));
    const sum = (rows, key) => roundMoney(rows.reduce((s, r) => s + r[key], 0));

    const myTiers = tiersFor(req.user.role);
    let me = null;
    if (myTiers.length) {
      const [mySales, mine] = await Promise.all([
        salesByUserBranch(month, [req.user.id]),
        prisma.user.findUnique({ where: { id: req.user.id }, select: { branchId: true, branches: { select: { id: true } } } }),
      ]);
      const assigned = [...new Set([mine?.branchId, ...(mine?.branches || []).map((b) => b.id)].filter((id) => id != null))];
      const salesRows = mySales[req.user.id] || [];
      const branches = named(commissionByBranch({
        salesRows,
        tiers: myTiers,
        // Someone with no branch and no sales still sees where they stand.
        branchIds: assigned.length || salesRows.length ? assigned : [null],
      })).sort((a, b) => b.sales - a.sales);
      me = { role: req.user.role, sales: sum(branches, "sales"), earned: sum(branches, "earned"), branches };
    }

    let team = null;
    if (await canManageCommission(req.user)) {
      const sales = await salesByUserBranch(month);
      const sellerIds = Object.keys(sales).map(Number);
      const users = await prisma.user.findMany({
        where: { OR: [{ isActive: true }, { id: { in: sellerIds } }] },
        select: { id: true, fullName: true, role: true, branchId: true },
      });
      team = users
        .flatMap((u) => {
          const tiers = tiersFor(u.role);
          const salesRows = sales[u.id] || [];
          // Leave out people with no commission who sold nothing this month.
          if (!tiers.length && !salesRows.length) return [];
          const rows = commissionByBranch({ salesRows, tiers, branchIds: salesRows.length ? [] : [u.branchId] });
          const personSales = sum(rows, "sales");
          return named(rows).map((r) => ({
            userId: u.id,
            name: u.fullName,
            role: u.role,
            hasRule: tiers.length > 0,
            personSales,
            ...r,
          }));
        })
        // Biggest sellers first, with each person's branches kept together.
        .sort((a, b) => b.personSales - a.personSales || a.userId - b.userId || b.sales - a.sales)
        .map(({ personSales, ...r }) => r);
    }

    res.json({ month, me, team, totalEarned: team ? sum(team, "earned") : null });
  } catch (err) {
    send(res, err, "Could not load commission");
  }
});

// The default tiers and each role: ticked for the DEFAULT tiers, its OWN tiers, or NONE.
router.get("/commission/rules", checkPermission("commissions.manage"), async (req, res) => {
  try {
    const [roles, { defaults, modeFor, tiersFor }] = await Promise.all([allRoles(), loadCommissionTiers()]);
    res.json({
      defaultTiers: defaults,
      builtInDefault: DEFAULT_COMMISSION_TIERS,
      roles: roles.map((r) => {
        const mode = modeFor(r.role);
        return { ...r, mode, tiers: mode === "OWN" ? tiersFor(r.role) : [] };
      }),
    });
  } catch (err) {
    send(res, err, "Could not load commission rules");
  }
});

// Save the default tiers and each role's choice.
// Body: { defaultTiers: [{ from, rate }], roles: [{ role, mode: "DEFAULT" | "OWN" | "NONE", tiers }] }.
router.put("/commission/rules", checkPermission("commissions.manage"), async (req, res) => {
  try {
    const known = new Set((await allRoles()).map((r) => r.role));
    const clean = (raw) => {
      try { return normalizeTiers(raw); } catch (e) { throw httpError(400, e.message); }
    };
    const writes = [];
    const saveRow = (role, tiers) => {
      const first = tiers[0] || { from: 0, rate: 0 };
      const data = { target: first.from, rate: first.rate, tiers };
      return prisma.commissionRule.upsert({
        where: { role },
        update: data,
        create: { role, ...data, createdById: req.user.id },
      });
    };

    let defaultTiers = null;
    if (req.body.defaultTiers !== undefined) {
      defaultTiers = clean(req.body.defaultTiers);
      writes.push(saveRow(DEFAULT_ROLE, defaultTiers));
    }

    const roles = Array.isArray(req.body.roles) ? req.body.roles : [];
    const summary = [];
    for (const r of roles) {
      const role = String(r.role || "");
      if (!known.has(role)) throw httpError(400, `Unknown role ${role}`);
      const mode = ["DEFAULT", "OWN", "NONE"].includes(r.mode) ? r.mode : "NONE";
      if (mode === "NONE") {
        writes.push(prisma.commissionRule.deleteMany({ where: { role } }));
      } else if (mode === "DEFAULT") {
        writes.push(prisma.commissionRule.upsert({
          where: { role },
          update: { target: 0, rate: 0, tiers: { useDefault: true } },
          create: { role, target: 0, rate: 0, tiers: { useDefault: true }, createdById: req.user.id },
        }));
      } else {
        const tiers = clean(r.tiers);
        if (!tiers.length) throw httpError(400, `Add at least one tier for ${role}, or use the default tiers`);
        writes.push(saveRow(role, tiers));
      }
      summary.push({ role, mode });
    }

    await prisma.$transaction(writes);
    logAudit(req, { action: "SET_COMMISSION_RULES", entity: "CommissionRule", details: { defaultTiers, roles: summary } });
    res.json({ saved: writes.length });
  } catch (err) {
    send(res, err, "Could not save commission rules");
  }
});

module.exports = router;
