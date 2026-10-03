// Overhead: the mother account every expense draws from, budgeted per month.
// Categories get a percentage or fixed share, budget can move between
// categories, and a short month can be topped up with a loan or in-house funds.

const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");
const { isMonthKey, roundMoney, TOL } = require("../utils/finance");
const { loadOverhead, recheckMonth } = require("../utils/notify");

const router = express.Router();
router.use(authenticate);

const MANAGERS = ["ADMIN", "BRANCH_MANAGER", "MANAGER"];
const FUNDING_KINDS = ["LOAN", "INTERNAL"];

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

function monthParam(req) {
  const m = req.params.month;
  if (!isMonthKey(m)) throw httpError(400, "Month must look like 2026-09");
  return m;
}

function positiveAmount(raw, label = "Amount") {
  const n = roundMoney(parseFloat(raw));
  if (!Number.isFinite(n) || n <= 0) throw httpError(400, `${label} must be more than zero`);
  return n;
}

/** The month's row, created on first write. */
async function ensureMonth(month, userId) {
  return prisma.overheadMonth.upsert({
    where: { month },
    update: {},
    create: { month, createdById: userId },
  });
}

async function namesFor(ids) {
  const unique = [...new Set(ids.filter((id) => id != null))];
  if (!unique.length) return {};
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, fullName: true } });
  return Object.fromEntries(users.map((u) => [u.id, u.fullName]));
}

async function monthPayload(month) {
  const { record, categories, summary } = await loadOverhead(month);
  const catName = Object.fromEntries(categories.map((c) => [c.id, c.name]));
  const who = await namesFor([
    ...(record?.transfers || []).map((t) => t.createdById),
    ...(record?.fundings || []).map((f) => f.createdById),
  ]);
  return {
    month,
    configured: Boolean(record),
    note: record?.note ?? null,
    ...summary,
    transfers: (record?.transfers || []).map((t) => ({
      ...t,
      fromCategoryName: catName[t.fromCategoryId] || "Deleted category",
      toCategoryName: catName[t.toCategoryId] || "Deleted category",
      createdByName: who[t.createdById] || null,
    })),
    fundings: (record?.fundings || []).map((f) => ({
      ...f,
      categoryName: f.categoryId ? catName[f.categoryId] || null : null,
      outstanding: f.kind === "LOAN" ? roundMoney(Math.max(0, f.amount - f.repaidAmount)) : 0,
      createdByName: who[f.createdById] || null,
    })),
  };
}

// Every loan still owed, across months, for the loans list.
router.get("/loans/outstanding", checkPermission("overhead.view"), async (req, res) => {
  try {
    const loans = await prisma.overheadFunding.findMany({
      where: { kind: "LOAN" },
      include: { month: { select: { month: true } }, category: { select: { name: true } } },
      orderBy: { date: "desc" },
    });
    const open = loans
      .map((l) => ({ ...l, outstanding: roundMoney(Math.max(0, l.amount - l.repaidAmount)) }))
      .filter((l) => l.outstanding > TOL);
    res.json({ loans: open, total: roundMoney(open.reduce((s, l) => s + l.outstanding, 0)) });
  } catch (err) {
    send(res, err, "Could not load loans");
  }
});

router.get("/:month", checkPermission("overhead.view"), async (req, res) => {
  try {
    res.json(await monthPayload(monthParam(req)));
  } catch (err) {
    send(res, err, "Could not load overhead");
  }
});

// Set the month's base overhead, and optionally start from last month's allocations.
router.put("/:month", authorize(...MANAGERS), checkPermission("overhead.manage"), async (req, res) => {
  try {
    const month = monthParam(req);
    const amount = roundMoney(parseFloat(req.body.amount));
    if (!Number.isFinite(amount) || amount < 0) throw httpError(400, "Overhead must be zero or more");
    const note = req.body.note ? String(req.body.note).trim() : null;

    const existing = await prisma.overheadMonth.findUnique({ where: { month }, include: { allocations: true } });
    const record = await prisma.overheadMonth.upsert({
      where: { month },
      update: { amount, note },
      create: { month, amount, note, createdById: req.user.id },
    });

    if (req.body.copyFromMonth && isMonthKey(req.body.copyFromMonth) && !(existing?.allocations?.length)) {
      const source = await prisma.overheadMonth.findUnique({
        where: { month: req.body.copyFromMonth },
        include: { allocations: true },
      });
      if (source?.allocations?.length) {
        await prisma.overheadAllocation.createMany({
          data: source.allocations.map((a) => ({
            monthId: record.id, categoryId: a.categoryId, mode: a.mode, value: a.value,
          })),
          skipDuplicates: true,
        });
      }
    }

    logAudit(req, {
      action: "SET_OVERHEAD",
      entity: "OverheadMonth",
      entityId: record.id,
      details: { month, amount },
    });
    recheckMonth(`${month}-01`);
    res.json(await monthPayload(month));
  } catch (err) {
    send(res, err, "Could not save overhead");
  }
});

// Replace the month's allocations. Body: { allocations: [{ categoryId, mode, value }] }.
// A category left out (or given a value of 0) has no allocation.
router.put("/:month/allocations", authorize(...MANAGERS), checkPermission("overhead.manage"), async (req, res) => {
  try {
    const month = monthParam(req);
    const list = Array.isArray(req.body.allocations) ? req.body.allocations : [];
    const clean = [];
    for (const a of list) {
      const categoryId = parseInt(a.categoryId, 10);
      const mode = a.mode === "PERCENT" ? "PERCENT" : "FIXED";
      const value = roundMoney(parseFloat(a.value));
      if (Number.isNaN(categoryId)) continue;
      if (!Number.isFinite(value) || value < 0) throw httpError(400, "Allocations must be zero or more");
      if (mode === "PERCENT" && value > 100) throw httpError(400, "A percentage cannot be more than 100");
      if (value > 0) clean.push({ categoryId, mode, value });
    }
    const percentTotal = clean.filter((a) => a.mode === "PERCENT").reduce((s, a) => s + a.value, 0);
    if (percentTotal > 100 + TOL) throw httpError(400, `Percentages add up to ${percentTotal}%, more than 100%`);

    const record = await ensureMonth(month, req.user.id);
    await prisma.$transaction([
      prisma.overheadAllocation.deleteMany({ where: { monthId: record.id } }),
      prisma.overheadAllocation.createMany({
        data: clean.map((a) => ({ ...a, monthId: record.id })),
      }),
    ]);
    logAudit(req, {
      action: "SET_OVERHEAD_ALLOCATIONS",
      entity: "OverheadMonth",
      entityId: record.id,
      details: { month, allocations: clean },
    });
    recheckMonth(`${month}-01`);
    res.json(await monthPayload(month));
  } catch (err) {
    send(res, err, "Could not save allocations");
  }
});

// Move unspent budget from one category to another.
router.post("/:month/transfers", authorize(...MANAGERS), checkPermission("overhead.manage"), async (req, res) => {
  try {
    const month = monthParam(req);
    const fromCategoryId = parseInt(req.body.fromCategoryId, 10);
    const toCategoryId = parseInt(req.body.toCategoryId, 10);
    if (Number.isNaN(fromCategoryId) || Number.isNaN(toCategoryId)) throw httpError(400, "Pick both categories");
    if (fromCategoryId === toCategoryId) throw httpError(400, "Pick two different categories");
    const amount = positiveAmount(req.body.amount);

    const { summary } = await loadOverhead(month);
    const from = summary.rows.find((r) => r.categoryId === fromCategoryId);
    if (!summary.rows.some((r) => r.categoryId === toCategoryId) || !from) throw httpError(404, "Category not found");
    if (amount > from.remaining + TOL) {
      throw httpError(400, `${from.categoryName} only has ${Math.max(0, from.remaining).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} unspent to move`);
    }

    const record = await ensureMonth(month, req.user.id);
    const transfer = await prisma.overheadTransfer.create({
      data: {
        monthId: record.id,
        fromCategoryId,
        toCategoryId,
        amount,
        note: req.body.note ? String(req.body.note).trim() : null,
        createdById: req.user.id,
      },
    });
    logAudit(req, {
      action: "OVERHEAD_TRANSFER",
      entity: "OverheadTransfer",
      entityId: transfer.id,
      details: { month, fromCategoryId, toCategoryId, amount },
    });
    recheckMonth(`${month}-01`);
    res.status(201).json(await monthPayload(month));
  } catch (err) {
    send(res, err, "Could not move the funds");
  }
});

router.delete("/transfers/:id", authorize(...MANAGERS), checkPermission("overhead.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const t = await prisma.overheadTransfer.findUnique({ where: { id }, include: { month: true } });
    if (!t) throw httpError(404, "Transfer not found");
    await prisma.overheadTransfer.delete({ where: { id } });
    logAudit(req, {
      action: "DELETE_OVERHEAD_TRANSFER",
      entity: "OverheadTransfer",
      entityId: id,
      details: `Transfer of ${t.amount} in ${t.month.month} undone`,
    });
    recheckMonth(`${t.month.month}-01`);
    res.json(await monthPayload(t.month.month));
  } catch (err) {
    send(res, err, "Could not undo the transfer");
  }
});

// Top up the month: a loan from outside, or money moved from an in-house account.
router.post("/:month/fundings", authorize(...MANAGERS), checkPermission("overhead.manage"), async (req, res) => {
  try {
    const month = monthParam(req);
    const kind = String(req.body.kind || "").toUpperCase();
    if (!FUNDING_KINDS.includes(kind)) throw httpError(400, "Choose a loan or in-house funding");
    const source = String(req.body.source || "").trim();
    if (!source) throw httpError(400, kind === "LOAN" ? "Who lent the money is required" : "Which account the money came from is required");
    const amount = positiveAmount(req.body.amount);
    let categoryId = null;
    if (req.body.categoryId) {
      categoryId = parseInt(req.body.categoryId, 10);
      if (Number.isNaN(categoryId)) categoryId = null;
    }

    const record = await ensureMonth(month, req.user.id);
    const funding = await prisma.overheadFunding.create({
      data: {
        monthId: record.id,
        kind,
        source,
        amount,
        categoryId,
        note: req.body.note ? String(req.body.note).trim() : null,
        date: req.body.date ? new Date(req.body.date) : new Date(),
        createdById: req.user.id,
      },
    });
    logAudit(req, {
      action: kind === "LOAN" ? "OVERHEAD_LOAN" : "OVERHEAD_INHOUSE_FUNDING",
      entity: "OverheadFunding",
      entityId: funding.id,
      details: { month, source, amount, categoryId },
    });
    recheckMonth(`${month}-01`);
    res.status(201).json(await monthPayload(month));
  } catch (err) {
    send(res, err, "Could not record the funding");
  }
});

// Record money paid back on a loan.
router.post("/fundings/:id/repay", authorize(...MANAGERS), checkPermission("overhead.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const f = await prisma.overheadFunding.findUnique({ where: { id }, include: { month: true } });
    if (!f) throw httpError(404, "Loan not found");
    if (f.kind !== "LOAN") throw httpError(400, "Only loans are repaid");
    const amount = positiveAmount(req.body.amount);
    const owed = roundMoney(f.amount - f.repaidAmount);
    if (amount > owed + TOL) throw httpError(400, `Only ${owed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} is still owed on this loan`);
    const repaidAmount = roundMoney(f.repaidAmount + amount);
    await prisma.overheadFunding.update({
      where: { id },
      data: { repaidAmount, repaidAt: repaidAmount >= f.amount - TOL ? new Date() : f.repaidAt },
    });
    logAudit(req, {
      action: "OVERHEAD_LOAN_REPAYMENT",
      entity: "OverheadFunding",
      entityId: id,
      details: { amount, repaidAmount, loan: f.amount, lender: f.source },
    });
    res.json(await monthPayload(f.month.month));
  } catch (err) {
    send(res, err, "Could not record the repayment");
  }
});

router.delete("/fundings/:id", authorize("ADMIN"), checkPermission("overhead.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const f = await prisma.overheadFunding.findUnique({ where: { id }, include: { month: true } });
    if (!f) throw httpError(404, "Funding not found");
    await prisma.overheadFunding.delete({ where: { id } });
    logAudit(req, {
      action: "DELETE_OVERHEAD_FUNDING",
      entity: "OverheadFunding",
      entityId: id,
      details: `${f.kind} of ${f.amount} from ${f.source} in ${f.month.month} deleted`,
    });
    recheckMonth(`${f.month.month}-01`);
    res.json(await monthPayload(f.month.month));
  } catch (err) {
    send(res, err, "Could not delete the funding");
  }
});

module.exports = router;
