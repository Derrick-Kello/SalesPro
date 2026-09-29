// Shipping account: shipment history (who sent what to whom, and the price)
// and shipping-only expenses. Independent of revenue, expenses and profit.

const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { resolveBranchWhere, getUserBranchIds, isBranchAccessible } = require("../utils/branchScope");
const { logAudit } = require("../utils/auditLogger");
const { shippingTotals, shippingHistory, dateClause } = require("../utils/shippingLedger");
const { roundMoney } = require("../utils/finance");

const router = express.Router();
router.use(authenticate);

const STATUSES = ["PENDING", "IN_TRANSIT", "DELIVERED", "CANCELLED"];
const MANAGERS = ["ADMIN", "BRANCH_MANAGER", "MANAGER"];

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

/** Branch for a new row: the one asked for if the user may use it, else their own. */
function pickBranchId(req, bodyBranchId) {
  const own = req.user.branchId ?? (getUserBranchIds(req.user)[0] || null);
  if (bodyBranchId == null || bodyBranchId === "") return own;
  const b = parseInt(bodyBranchId, 10);
  if (Number.isNaN(b)) return own;
  if (!isBranchAccessible(req.user, b)) throw httpError(403, "You cannot record shipping for that branch");
  return b;
}

function parseAmount(raw, label) {
  const n = roundMoney(parseFloat(raw));
  if (!Number.isFinite(n) || n < 0) throw httpError(400, `${label} must be zero or more`);
  return n;
}

function parseDate(raw) {
  if (!raw) return undefined;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw httpError(400, "Invalid date");
  return d;
}

function assertInScope(req, row) {
  if (req.user.role === "ADMIN") return;
  if (row.branchId == null || !getUserBranchIds(req.user).includes(row.branchId)) {
    throw httpError(404, "Not found");
  }
}

// ── Account summary ──────────────────────────────────────────────────────────
router.get("/summary", checkPermission("shipping.view"), async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    res.json(await shippingTotals({ startDate, endDate, branchWhere: resolveBranchWhere(req, "branchId") }));
  } catch (err) {
    send(res, err, "Could not load the shipping account");
  }
});

// ── Shipment history ─────────────────────────────────────────────────────────
router.get("/records", checkPermission("shipping.view"), async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    res.json(await shippingHistory({ startDate, endDate, branchWhere: resolveBranchWhere(req, "branchId") }));
  } catch (err) {
    send(res, err, "Could not load shipping history");
  }
});

function recordFields(body, { forSale = false } = {}) {
  const data = {};
  if (body.senderName !== undefined) data.senderName = String(body.senderName).trim();
  if (body.recipientName !== undefined) data.recipientName = String(body.recipientName).trim();
  if (body.recipientPhone !== undefined) data.recipientPhone = body.recipientPhone ? String(body.recipientPhone).trim() : null;
  if (body.destination !== undefined) data.destination = body.destination ? String(body.destination).trim() : null;
  if (body.description !== undefined) data.description = body.description ? String(body.description).trim() : null;
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) throw httpError(400, "Unknown shipment status");
    data.status = body.status;
  }
  // A sale's shipping price and date belong to the sale.
  if (!forSale) {
    if (body.price !== undefined) data.price = parseAmount(body.price, "Price");
    if (body.date !== undefined) data.date = parseDate(body.date);
  }
  return data;
}

router.post("/records", authorize(...MANAGERS), checkPermission("shipping.manage"), async (req, res) => {
  try {
    const data = recordFields(req.body);
    if (!data.senderName) throw httpError(400, "Who sent it is required");
    if (!data.recipientName) throw httpError(400, "Who it went to is required");
    if (data.price === undefined) throw httpError(400, "Price is required");

    const record = await prisma.shippingRecord.create({
      data: {
        ...data,
        branchId: pickBranchId(req, req.body.branchId),
        createdById: req.user.id,
      },
    });
    logAudit(req, {
      action: "CREATE_SHIPMENT",
      entity: "ShippingRecord",
      entityId: record.id,
      details: { to: record.recipientName, price: record.price },
      branchId: record.branchId,
    });
    res.status(201).json(record);
  } catch (err) {
    send(res, err, "Could not record the shipment");
  }
});

// Add delivery details (who, where, status) to a POS sale that charged shipping.
router.put("/sales/:saleId", authorize(...MANAGERS), checkPermission("shipping.manage"), async (req, res) => {
  try {
    const saleId = parseInt(req.params.saleId, 10);
    const sale = await prisma.sale.findUnique({
      where: { id: saleId },
      select: {
        id: true, shipping: true, createdAt: true, branchId: true,
        user: { select: { fullName: true } },
        customer: { select: { name: true } },
      },
    });
    if (!sale || !(sale.shipping > 0)) throw httpError(404, "That sale has no shipping charge");
    assertInScope(req, sale);

    const data = recordFields(req.body, { forSale: true });
    const record = await prisma.shippingRecord.upsert({
      where: { saleId },
      update: data,
      create: {
        senderName: sale.user?.fullName || "Cashier",
        recipientName: sale.customer?.name || "Walk-in customer",
        ...data,
        saleId,
        date: sale.createdAt,
        price: sale.shipping,
        branchId: sale.branchId,
        createdById: req.user.id,
      },
    });
    logAudit(req, {
      action: "UPDATE_SALE_SHIPMENT",
      entity: "ShippingRecord",
      entityId: record.id,
      details: { saleId, to: record.recipientName, status: record.status },
      branchId: record.branchId,
    });
    res.json(record);
  } catch (err) {
    send(res, err, "Could not save the shipment details");
  }
});

router.put("/records/:id", authorize(...MANAGERS), checkPermission("shipping.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.shippingRecord.findUnique({ where: { id } });
    if (!existing) throw httpError(404, "Shipment not found");
    assertInScope(req, existing);

    const data = recordFields(req.body, { forSale: existing.saleId != null });
    if (data.senderName === "" || data.recipientName === "") throw httpError(400, "Sender and recipient are required");
    const record = await prisma.shippingRecord.update({ where: { id }, data });
    logAudit(req, {
      action: "UPDATE_SHIPMENT",
      entity: "ShippingRecord",
      entityId: id,
      details: { to: record.recipientName, price: record.price, status: record.status },
      branchId: record.branchId,
    });
    res.json(record);
  } catch (err) {
    send(res, err, "Could not update the shipment");
  }
});

router.delete("/records/:id", authorize(...MANAGERS), checkPermission("shipping.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.shippingRecord.findUnique({ where: { id } });
    if (!existing) throw httpError(404, "Shipment not found");
    assertInScope(req, existing);
    await prisma.shippingRecord.delete({ where: { id } });
    logAudit(req, {
      action: "DELETE_SHIPMENT",
      entity: "ShippingRecord",
      entityId: id,
      details: `Shipment #${id} to ${existing.recipientName} (${existing.price}) deleted`,
      branchId: existing.branchId,
    });
    res.json({ message: existing.saleId ? "Shipment details removed" : "Shipment deleted" });
  } catch (err) {
    send(res, err, "Could not delete the shipment");
  }
});

// ── Shipping expenses ────────────────────────────────────────────────────────
router.get("/expenses", checkPermission("shipping.view"), async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const rows = await prisma.shippingExpense.findMany({
      where: { ...resolveBranchWhere(req, "branchId"), ...dateClause("date", startDate, endDate) },
      include: {
        branch: { select: { name: true } },
        createdBy: { select: { fullName: true } },
        shippingRecord: { select: { id: true, recipientName: true } },
      },
      orderBy: { date: "desc" },
    });
    res.json(rows);
  } catch (err) {
    send(res, err, "Could not load shipping expenses");
  }
});

function expenseFields(body) {
  const data = {};
  if (body.title !== undefined) data.title = String(body.title).trim();
  if (body.amount !== undefined) data.amount = parseAmount(body.amount, "Amount");
  if (body.date !== undefined) data.date = parseDate(body.date);
  if (body.note !== undefined) data.note = body.note ? String(body.note).trim() : null;
  if (body.shippingRecordId !== undefined) {
    const rid = body.shippingRecordId ? parseInt(body.shippingRecordId, 10) : null;
    data.shippingRecordId = Number.isNaN(rid) ? null : rid;
  }
  return data;
}

router.post("/expenses", authorize(...MANAGERS), checkPermission("shipping.manage"), async (req, res) => {
  try {
    const data = expenseFields(req.body);
    if (!data.title) throw httpError(400, "Title is required");
    if (!(data.amount > 0)) throw httpError(400, "Amount must be more than zero");
    const expense = await prisma.shippingExpense.create({
      data: { ...data, branchId: pickBranchId(req, req.body.branchId), createdById: req.user.id },
    });
    logAudit(req, {
      action: "CREATE_SHIPPING_EXPENSE",
      entity: "ShippingExpense",
      entityId: expense.id,
      details: { title: expense.title, amount: expense.amount },
      branchId: expense.branchId,
    });
    res.status(201).json(expense);
  } catch (err) {
    send(res, err, "Could not record the shipping expense");
  }
});

router.put("/expenses/:id", authorize(...MANAGERS), checkPermission("shipping.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.shippingExpense.findUnique({ where: { id } });
    if (!existing) throw httpError(404, "Shipping expense not found");
    assertInScope(req, existing);
    const data = expenseFields(req.body);
    if (data.title === "") throw httpError(400, "Title is required");
    if (data.amount !== undefined && !(data.amount > 0)) throw httpError(400, "Amount must be more than zero");
    const expense = await prisma.shippingExpense.update({ where: { id }, data });
    logAudit(req, {
      action: "UPDATE_SHIPPING_EXPENSE",
      entity: "ShippingExpense",
      entityId: id,
      details: { title: expense.title, amount: expense.amount },
      branchId: expense.branchId,
    });
    res.json(expense);
  } catch (err) {
    send(res, err, "Could not update the shipping expense");
  }
});

router.delete("/expenses/:id", authorize(...MANAGERS), checkPermission("shipping.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.shippingExpense.findUnique({ where: { id } });
    if (!existing) throw httpError(404, "Shipping expense not found");
    assertInScope(req, existing);
    await prisma.shippingExpense.delete({ where: { id } });
    logAudit(req, {
      action: "DELETE_SHIPPING_EXPENSE",
      entity: "ShippingExpense",
      entityId: id,
      details: `Shipping expense #${id} (${existing.title}, ${existing.amount}) deleted`,
      branchId: existing.branchId,
    });
    res.json({ message: "Shipping expense deleted" });
  } catch (err) {
    send(res, err, "Could not delete the shipping expense");
  }
});

module.exports = router;
