// Sales processing - the core of the POS system.
// Handles creating transactions, calculating totals, and saving everything.

const express = require("express");
const prisma = require("../prisma/client");
const transactionOptions = require("../prisma/transactionOptions");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { invalidate } = require("../cache");
const { resolveBranchId, resolveBranchWhere, getUserBranchIds, isBranchAccessible } = require("../utils/branchScope");
const { logAudit } = require("../utils/auditLogger");
const paystack = require("../lib/paystack");
const {
  assertTagSellable,
  decrementTrackedTagQty,
  incrementTrackedTagQty,
} = require("../utils/tagHelpers");
const { pickCoveredUnits } = require("../utils/creditAllocation");

const FULL_PAY_TOL = 0.009;
const PAYMENT_METHODS = ["CASH", "MOBILE_MONEY", "CARD"];

function roundMoney(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** POS may charge above or below catalog; product.price in DB is unchanged. */
function resolveSaleLinePricing(item, product) {
  const catalog = roundMoney(product.price || 0);
  const raw = item?.unitPrice;
  if (raw == null || raw === "") {
    return { unitPrice: catalog, catalogUnitPrice: catalog };
  }
  const requested = roundMoney(parseFloat(raw));
  if (!Number.isFinite(requested) || requested < 0) {
    const err = new Error("Invalid unit price on a line item");
    err.status = 400;
    throw err;
  }
  return { unitPrice: requested, catalogUnitPrice: catalog };
}

/**
 * Error message when `customerId` cannot go on a sale at `branchId`, else null.
 * A customer belongs to the branch they were registered at and can only be
 * attached to that branch's sales.
 */
async function customerBranchError(customerId, branchId) {
  const c = await prisma.customer.findUnique({ where: { id: customerId }, select: { branchId: true } });
  if (!c) return "Customer not found";
  if (c.branchId !== branchId) return "That customer belongs to another branch";
  return null;
}

/** Augment API JSON with paid/balance (amountPaid = cumulative toward invoice). */
/**
 * Adds paid-to-date and balance. Product cost and overhead are admin-only,
 * so they are stripped for every other viewer.
 */
function augmentSaleJson(sale, viewer) {
  if (!sale) return sale;
  const paid = sale.payment ? roundMoney(sale.payment.amountPaid) : 0;
  const gt = roundMoney(sale.grandTotal);
  const balanceDue = Math.max(0, roundMoney(gt - paid));
  const out = { ...sale, paidToDate: paid, balanceDue };
  if (viewer?.role !== "ADMIN" && Array.isArray(sale.saleItems)) {
    out.saleItems = sale.saleItems.map((item) => {
      if (!item.product) return item;
      const { costPrice, costPriceExpenses, ...product } = item.product;
      return { ...item, product };
    });
  }
  return out;
}

/** Full sale payload as returned by checkout — shared by create and idempotent replay. */
function fetchCompleteSale(id) {
  return prisma.sale.findUnique({
    where: { id },
    include: {
      saleItems: {
        include: {
          product: { select: { id: true, name: true, price: true, costPrice: true, costPriceExpenses: true, category: true, barcode: true } },
          tag: { select: { id: true, name: true, group: true } },
        },
      },
      user: { select: { fullName: true, username: true } },
      customer: true,
      branch: { select: { name: true } },
      payment: true,
    },
  });
}

/**
 * Offline sales carry a client-generated idempotency key so a replay after a
 * flaky sync cannot ring the same sale up twice. Anything that is not a
 * plausible UUID is rejected rather than silently ignored — silently dropping
 * the key would turn a retry into a duplicate sale.
 */
const CLIENT_REF_RE = /^[a-zA-Z0-9_-]{8,64}$/;

/** Offline sales may backdate to when they were actually rung up, within limits. */
const MAX_BACKDATE_MS = 14 * 24 * 60 * 60 * 1000;

function resolveOfflineCreatedAt(raw) {
  if (raw == null || String(raw).trim() === "") return null;
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) {
    const err = new Error("Invalid offlineCreatedAt");
    err.status = 400;
    throw err;
  }
  const now = Date.now();
  // Clock skew on the till should not park sales in the future.
  if (at.getTime() > now) return new Date(now);
  if (now - at.getTime() > MAX_BACKDATE_MS) {
    const err = new Error("Offline sale is too old to sync (older than 14 days)");
    err.status = 400;
    throw err;
  }
  return at;
}

const router = express.Router();
router.use(authenticate);

// Get sales - scoped by branch
router.get("/", async (req, res) => {
  try {
    const { startDate, endDate, status, mine } = req.query;
    const where = {};
    if (status) where.status = status;
    if (mine === "true") where.userId = req.user.id;
    Object.assign(where, resolveBranchWhere(req, "branchId"));

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        where.createdAt.lte = end;
      }
    }

    const sales = await prisma.sale.findMany({
      where,
      include: {
        user: { select: { fullName: true, username: true } },
        customer: { select: { name: true, phone: true } },
        branch: { select: { name: true } },
        payment: true,
        saleItems: { include: { product: { select: { id: true, name: true, price: true, costPrice: true, costPriceExpenses: true } } } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json(sales.map((sale) => augmentSaleJson(sale, req.user)));
  } catch (err) {
    console.error("[GET /sales]", err.message);
    res.status(500).json({ error: "Could not fetch sales" });
  }
});

// The partially paid book: every open credit sale with what is owed and paid so far.
router.get("/credit-book", checkPermission("sales.view"), async (req, res) => {
  try {
    const sales = await prisma.sale.findMany({
      where: { status: "PARTIALLY_PAID", ...resolveBranchWhere(req, "branchId") },
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        branch: { select: { name: true } },
        user: { select: { fullName: true } },
        payment: true,
        // Cost fields are stripped for non-admins by augmentSaleJson.
        saleItems: { include: { product: { select: { id: true, name: true, costPrice: true, costPriceExpenses: true } }, tag: { select: { name: true } } } },
        creditPayments: { include: { user: { select: { fullName: true } } }, orderBy: { createdAt: "asc" } },
      },
      orderBy: { createdAt: "asc" },
    });
    res.json(sales.map((sale) => ({ ...augmentSaleJson(sale, req.user), openedAt: sale.creditOpenedAt ?? sale.createdAt })));
  } catch (err) {
    console.error("[GET /sales/credit-book]", err.message);
    res.status(500).json({ error: "Could not load partially paid sales" });
  }
});

// Get a single sale with all its details
router.get("/:id", async (req, res) => {
  try {
    const sale = await prisma.sale.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        user: { select: { fullName: true, username: true } },
        customer: { select: { name: true, phone: true, email: true } },
        branch: { select: { name: true } },
        payment: true,
        saleItems: { include: { product: { select: { id: true, name: true, price: true, costPrice: true, costPriceExpenses: true, category: true, barcode: true } } } },
      },
    });
    if (!sale) return res.status(404).json({ error: "Sale not found" });
    res.json(augmentSaleJson(sale, req.user));
  } catch (err) {
    console.error("[GET /sales/:id]", err.message);
    res.status(500).json({ error: "Could not fetch sale" });
  }
});

/** Non-admins may only change sales from their own branches. */
function canTouchSale(user, sale) {
  return user.role === "ADMIN" || (sale.branchId != null && isBranchAccessible(user, sale.branchId));
}

/**
 * Puts `amount` toward a credit (PARTIALLY_PAID) sale. Items the money now
 * covers in full split off into a COMPLETED sale dated `at`, so they count as
 * that day's sales; what is left stays on credit with the leftover as a
 * deposit. Paid off entirely, the credit sale itself completes on `at`.
 * Returns the ids of the sale that was paid for (if any) and the credit left (if any).
 */
async function settleCredit(tx, saleId, { amount, method, userId, at = new Date() }) {
  const sale = await tx.sale.findUnique({ where: { id: saleId }, include: { saleItems: true, payment: true } });
  const openedAt = sale.creditOpenedAt ?? sale.createdAt;
  const gt = roundMoney(sale.grandTotal);
  const paid = Math.min(gt, roundMoney((sale.payment?.amountPaid || 0) + amount));
  await tx.salePayment.create({ data: { saleId, amount: roundMoney(amount), method, userId, createdAt: at } });

  if (paid >= gt - FULL_PAY_TOL) {
    await tx.payment.update({ where: { saleId }, data: { amountPaid: gt, method } });
    await tx.sale.update({ where: { id: saleId }, data: { status: "COMPLETED", createdAt: at, creditOpenedAt: openedAt } });
    return { paidSaleId: saleId, creditSaleId: null };
  }

  const total = roundMoney(sale.totalAmount);
  const factor = total > 0 ? gt / total : 1;
  const covered = total > 0
    ? pickCoveredUnits(sale.saleItems.map((i) => ({ price: i.unitPrice * factor, quantity: i.quantity })), paid)
    : sale.saleItems.map(() => 0);
  const lines = sale.saleItems
    .map((item, i) => ({ item, qty: covered[i] }))
    .filter((l) => l.qty > 0);
  if (!lines.length) {
    await tx.payment.update({ where: { saleId }, data: { amountPaid: paid } });
    return { paidSaleId: null, creditSaleId: saleId };
  }

  const coveredSub = roundMoney(lines.reduce((s, l) => s + l.item.unitPrice * l.qty, 0));
  const share = (v) => roundMoney((v || 0) * (coveredSub / total));
  let discount = share(sale.discount);
  const tax = share(sale.tax);
  const shipping = share(sale.shipping);
  let coveredGT = roundMoney(coveredSub - discount + tax + shipping);
  // Per-unit rounding can leave the split a pesewa above what was paid.
  if (coveredGT > paid) {
    discount = roundMoney(discount + coveredGT - paid);
    coveredGT = paid;
  }

  const paidSale = await tx.sale.create({
    data: {
      userId: userId ?? sale.userId,
      customerId: sale.customerId,
      branchId: sale.branchId,
      totalAmount: coveredSub,
      discount,
      tax,
      shipping,
      grandTotal: coveredGT,
      status: "COMPLETED",
      createdAt: at,
      creditOpenedAt: openedAt,
      splitFromId: saleId,
      saleItems: {
        create: lines.map(({ item, qty }) => ({
          productId: item.productId,
          tagId: item.tagId,
          quantity: qty,
          unitPrice: item.unitPrice,
          catalogUnitPrice: item.catalogUnitPrice,
          subtotal: roundMoney(item.unitPrice * qty),
        })),
      },
      payment: { create: { method, amountPaid: coveredGT, change: 0 } },
    },
    select: { id: true },
  });

  for (const { item, qty } of lines) {
    if (qty === item.quantity) await tx.saleItem.delete({ where: { id: item.id } });
    else {
      const left = item.quantity - qty;
      await tx.saleItem.update({ where: { id: item.id }, data: { quantity: left, subtotal: roundMoney(item.unitPrice * left) } });
    }
  }
  await tx.sale.update({
    where: { id: saleId },
    data: {
      totalAmount: roundMoney(total - coveredSub),
      discount: roundMoney((sale.discount || 0) - discount),
      tax: roundMoney((sale.tax || 0) - tax),
      shipping: roundMoney((sale.shipping || 0) - shipping),
      grandTotal: roundMoney(gt - coveredGT),
      creditOpenedAt: openedAt,
    },
  });
  await tx.payment.update({ where: { saleId }, data: { amountPaid: roundMoney(paid - coveredGT) } });
  return { paidSaleId: paidSale.id, creditSaleId: saleId };
}

/** Checkout or payment reply: the credit sale (else the paid one) with the paid split attached. */
async function settledSaleJson({ paidSaleId, creditSaleId }, viewer) {
  const main = await fetchCompleteSale(creditSaleId ?? paidSaleId);
  const out = augmentSaleJson(main, viewer);
  if (creditSaleId && paidSaleId) out.paidSale = augmentSaleJson(await fetchCompleteSale(paidSaleId), viewer);
  return out;
}

// Additional payment toward a partial balance (e.g. record customer payoff).
// Admins always; other roles need the "sales.record_payment" permission.
router.patch("/:id/payment", checkPermission("sales.record_payment"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const additional = parseFloat(req.body.additionalAmountPaid);
  if (Number.isNaN(id)) return res.status(400).json({ error: "Invalid sale id" });
  if (Number.isNaN(additional) || additional <= 0) {
    return res.status(400).json({ error: "additionalAmountPaid must be a positive number" });
  }

  try {
    const sale = await prisma.sale.findUnique({
      where: { id },
      include: { payment: true },
    });
    if (!sale || !sale.payment) return res.status(404).json({ error: "Sale or payment not found" });
    if (!canTouchSale(req.user, sale)) return res.status(403).json({ error: "This sale belongs to another branch" });
    if (sale.status !== "PARTIALLY_PAID") {
      return res.status(400).json({ error: "Additional payments apply only to partially paid sales with a remaining balance" });
    }

    const method = PAYMENT_METHODS.includes(req.body.paymentMethod) ? req.body.paymentMethod : sale.payment.method;
    const settled = await prisma.$transaction(
      (tx) => settleCredit(tx, id, { amount: additional, method, userId: req.user.id }),
      transactionOptions
    );
    const updated = await settledSaleJson(settled, req.user);
    const newPaid = roundMoney(sale.payment.amountPaid + additional);
    const newStatus = settled.creditSaleId ? "PARTIALLY_PAID" : "COMPLETED";
    res.json(updated);
    invalidate("overview-stats");
    logAudit(req, {
      action: "RECORD_SALE_PAYMENT",
      entity: "Sale",
      entityId: id,
      details: { additionalAmountPaid: additional, amountPaid: newPaid, status: newStatus, method, paidSaleId: settled.paidSaleId },
      branchId: sale.branchId,
    });
  } catch (err) {
    console.error("[PATCH /sales/:id/payment]", err.message);
    res.status(500).json({ error: "Could not update payment" });
  }
});

// Process a new sale
router.post("/", async (req, res) => {
  const {
    customerId,
    items,
    discount,
    tax,
    shipping,
    paymentMethod,
    amountPaid: amountPaidRaw,
    paymentReference,
    currency: saleCurrency,
    partialPayment,
    cashTendered: cashTenderedRaw,
    clientRef: clientRefRaw,
    offlineCreatedAt,
  } = req.body;

  const clientRef =
    clientRefRaw == null || String(clientRefRaw).trim() === ""
      ? null
      : String(clientRefRaw).trim();
  if (clientRef && !CLIENT_REF_RE.test(clientRef)) {
    return res.status(400).json({ error: "Invalid clientRef" });
  }

  // Idempotent replay: the till already rang this sale up offline and is
  // retrying because it never saw our response. Hand back the original.
  // Guarded — an unhandled rejection here would take the process down.
  let backdatedAt;
  try {
    if (clientRef) {
      const existing = await prisma.sale.findUnique({
        where: { clientRef },
        select: { id: true },
      });
      if (existing) {
        const sale = await fetchCompleteSale(existing.id);
        return res.status(200).json({ ...augmentSaleJson(sale, req.user), duplicate: true });
      }
    }
    backdatedAt = resolveOfflineCreatedAt(offlineCreatedAt);
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error("[POST /sales] replay lookup", err.message);
    return res.status(500).json({ error: "Sale processing failed" });
  }
  if (backdatedAt && !clientRef) {
    return res.status(400).json({ error: "offlineCreatedAt requires a clientRef" });
  }

  if (!items || items.length === 0) {
    return res.status(400).json({ error: "Cart is empty" });
  }
  if (!paymentMethod) {
    return res.status(400).json({ error: "Payment method is required" });
  }

  const userBranchIds = getUserBranchIds(req.user);
  let branchId = req.user.branchId ?? (userBranchIds[0] || null);
  if (req.body.branchId != null) {
    const b = parseInt(req.body.branchId, 10);
    if (!Number.isNaN(b) && (req.user.role === "ADMIN" || userBranchIds.includes(b))) {
      branchId = b;
    }
  }
  if (!branchId) {
    return res.status(400).json({ error: "Branch is required. Please choose an active branch before checkout." });
  }
  if (customerId) {
    const parsed = parseInt(customerId, 10);
    try {
      const customerError = Number.isNaN(parsed) ? "Customer not found" : await customerBranchError(parsed, branchId);
      if (customerError) return res.status(400).json({ error: customerError });
    } catch (err) {
      console.error("[POST /sales] customer lookup", err.message);
      return res.status(500).json({ error: "Sale processing failed" });
    }
  }

  const partial = Boolean(partialPayment);
  if (clientRef && paymentMethod === "PAYSTACK") {
    return res.status(400).json({ error: "Paystack sales cannot be queued offline — the payment must be verified live." });
  }
  if (partial && paymentMethod === "PAYSTACK") {
    return res.status(400).json({ error: "Paystack does not support partial payment at checkout. Choose full payment or another method." });
  }
  if (partial && !customerId) {
    return res.status(400).json({ error: "Choose the customer for a partial payment, so the balance goes on their account" });
  }

  try {
    const productIds = items.map((i) => i.productId);
    const products = await prisma.product.findMany({
      where: { id: { in: productIds } },
    });

    const allAssignments = await prisma.productTag.findMany({
      where: { productId: { in: productIds } },
      include: { tag: { select: { id: true, name: true, group: true } } },
    });
    const assignsByPid = {};
    for (const a of allAssignments) {
      if (!assignsByPid[a.productId]) assignsByPid[a.productId] = [];
      assignsByPid[a.productId].push(a);
    }

    const branchInventories = await prisma.branchInventory.findMany({
      where: { branchId, productId: { in: productIds } },
    });
    const globalInventories = await prisma.inventory.findMany({
      where: { productId: { in: productIds } },
    });

    for (const item of items) {
      const product = products.find((p) => p.id === item.productId);
      if (!product) {
        return res.status(404).json({ error: `Product ID ${item.productId} not found` });
      }

      const lineQty = parseInt(item.quantity, 10);
      if (!Number.isFinite(lineQty) || lineQty <= 0) {
        return res.status(400).json({ error: "Each line needs a positive integer quantity" });
      }

      const assignments = assignsByPid[item.productId] || [];
      const tagParsed =
        item.tagId != null && item.tagId !== "" ? parseInt(item.tagId, 10) : null;

      assertTagSellable(assignments, Number.isFinite(tagParsed) ? tagParsed : null, lineQty, product.name);

      let branchInv = branchInventories.find((i) => i.productId === item.productId);
      if (!branchInv) {
        const globalInv = globalInventories.find((i) => i.productId === item.productId);
        const availableQty = globalInv?.quantity ?? 0;
        if (availableQty < lineQty) {
          return res.status(400).json({ error: `Not enough stock for ${product.name}` });
        }
        branchInv = await prisma.branchInventory.upsert({
          where: { branchId_productId: { branchId, productId: item.productId } },
          update: {},
          create: { branchId, productId: item.productId, quantity: availableQty },
        });
        branchInventories.push(branchInv);
      } else if (branchInv.quantity < lineQty) {
        return res.status(400).json({ error: `Not enough stock for ${product.name}` });
      }
    }

    let totalAmount = 0;
    const saleItemsData = items.map((item) => {
      const product = products.find((p) => p.id === item.productId);
      const qty = parseInt(item.quantity, 10);
      const tagParsed =
        item.tagId != null && item.tagId !== "" ? parseInt(item.tagId, 10) : null;
      const { unitPrice, catalogUnitPrice } = resolveSaleLinePricing(item, product);
      const subtotal = roundMoney(unitPrice * qty);
      totalAmount += subtotal;
      return {
        productId: item.productId,
        tagId: Number.isFinite(tagParsed) ? tagParsed : null,
        quantity: qty,
        unitPrice,
        catalogUnitPrice,
        subtotal,
      };
    });
    totalAmount = roundMoney(totalAmount);

    const discountAmount = parseFloat(discount) || 0;
    const taxAmount = parseFloat(tax) || 0;
    const shippingAmount = parseFloat(shipping) || 0;
    const grandTotal = Math.max(0, totalAmount - discountAmount + taxAmount + shippingAmount);
    const grandTotalVal = roundMoney(grandTotal);

    /** Cumulative credited toward invoice (not physical cash tender unless equal). */
    let creditedTowardSale = grandTotalVal;
    let cashChange = 0;

    if (partial) {
      creditedTowardSale = roundMoney(parseFloat(amountPaidRaw));
      if (Number.isNaN(creditedTowardSale) || creditedTowardSale <= FULL_PAY_TOL) {
        return res.status(400).json({ error: "Enter an amount collected now that is greater than zero" });
      }
      if (creditedTowardSale > grandTotalVal + FULL_PAY_TOL) {
        return res.status(400).json({ error: "Collected amount cannot exceed the sale total" });
      }
      if (paymentMethod === "CASH") {
        const tender = parseFloat(cashTenderedRaw !== undefined && cashTenderedRaw !== null && cashTenderedRaw !== ""
          ? cashTenderedRaw
          : amountPaidRaw);
        if (Number.isNaN(tender) || tender < creditedTowardSale - FULL_PAY_TOL) {
          return res.status(400).json({ error: "Cash received must be at least the amount applied to this sale" });
        }
        cashChange = Math.max(0, roundMoney(tender - creditedTowardSale));
      }
    } else if (paymentMethod === "CASH") {
      const tender = parseFloat(amountPaidRaw);
      if (Number.isNaN(tender) || tender < grandTotalVal - FULL_PAY_TOL) {
        return res.status(400).json({ error: "Amount tendered must cover the full total" });
      }
      creditedTowardSale = grandTotalVal;
      cashChange = Math.max(0, roundMoney(tender - grandTotalVal));
    }

    const balanceRemaining = Math.max(0, roundMoney(grandTotalVal - creditedTowardSale));
    const saleStatus = balanceRemaining <= FULL_PAY_TOL ? "COMPLETED" : "PARTIALLY_PAID";

    if (paymentMethod === "PAYSTACK") {
      if (!paymentReference || !String(paymentReference).trim()) {
        return res.status(400).json({ error: "Paystack payment reference is required" });
      }
      if (!paystack.isConfigured()) {
        return res.status(503).json({ error: "Paystack is not configured on the server" });
      }
      const curr = (saleCurrency || "NGN").toUpperCase();
      try {
        await paystack.verifyPaymentMatches(paymentReference, grandTotalVal, curr);
      } catch (e) {
        return res.status(400).json({ error: e.message || "Paystack verification failed" });
      }
      const dup = await prisma.payment.findFirst({
        where: { reference: paymentReference, method: "PAYSTACK" },
      });
      if (dup) {
        return res.status(400).json({ error: "This Paystack reference was already used for a sale" });
      }
      creditedTowardSale = grandTotalVal;
      cashChange = 0;
    }

    const sale = await prisma.$transaction(async (tx) => {
      const newSale = await tx.sale.create({
        data: {
          userId: req.user.id,
          customerId: customerId ? parseInt(customerId) : null,
          branchId,
          totalAmount,
          discount: discountAmount,
          tax: taxAmount,
          shipping: shippingAmount,
          grandTotal: grandTotalVal,
          status: saleStatus,
          ...(saleStatus === "PARTIALLY_PAID" ? { creditOpenedAt: backdatedAt ?? new Date() } : {}),
          saleItems: { create: saleItemsData },
          ...(clientRef ? { clientRef } : {}),
          ...(backdatedAt ? { createdAt: backdatedAt } : {}),
        },
        select: { id: true },
      });

      await Promise.all([
        tx.payment.create({
          data: {
            saleId: newSale.id,
            method: paymentMethod,
            // A credit sale starts at 0; settleCredit below applies the money.
            amountPaid: saleStatus === "PARTIALLY_PAID" ? 0 : creditedTowardSale,
            change: cashChange,
            reference: paymentReference,
          },
        }),
        ...items.flatMap((item) => {
          const qty = parseInt(item.quantity, 10);
          const tagParsed =
            item.tagId != null && item.tagId !== "" ? parseInt(item.tagId, 10) : null;
          return [
            tx.branchInventory.update({
              where: { branchId_productId: { branchId, productId: item.productId } },
              data: { quantity: { decrement: qty } },
            }),
            decrementTrackedTagQty(
              tx,
              item.productId,
              Number.isFinite(tagParsed) ? tagParsed : null,
              qty
            ),
          ];
        }),
        ...(customerId ? [
          tx.customer.update({
            where: { id: parseInt(customerId) },
            data: { loyaltyPoints: { increment: Math.floor(grandTotalVal) } },
          })
        ] : []),
      ]);

      const settled = saleStatus === "PARTIALLY_PAID"
        ? await settleCredit(tx, newSale.id, {
            amount: creditedTowardSale,
            method: paymentMethod,
            userId: req.user.id,
            at: backdatedAt ?? undefined,
          })
        : { paidSaleId: newSale.id, creditSaleId: null };
      return { ...newSale, ...settled };
    }, transactionOptions);

    const completeSale = await settledSaleJson(sale, req.user);

    res.status(201).json(completeSale);
    invalidate("overview-stats");

    logAudit(req, {
      action: "CREATE_SALE",
      entity: "Sale",
      entityId: sale.id,
      details: {
        total: grandTotalVal,
        itemsCount: items.length,
        paymentMethod,
        customerId: completeSale.customerId,
        status: saleStatus,
        ...(saleStatus === "PARTIALLY_PAID" ? { amountPaid: creditedTowardSale, paidSaleId: sale.paidSaleId } : {}),
      },
      branchId: branchId,
    });
  } catch (err) {
    if (err.status === 400) {
      return res.status(400).json({ error: err.message });
    }
    // Two syncs raced on the same queued sale; the loser reads back the winner's row.
    if (err.code === "P2002" && clientRef) {
      const existing = await prisma.sale.findUnique({
        where: { clientRef },
        select: { id: true },
      });
      if (existing) {
        const sale = await fetchCompleteSale(existing.id);
        return res.status(200).json({ ...augmentSaleJson(sale, req.user), duplicate: true });
      }
    }
    console.error(err);
    res.status(500).json({ error: "Sale processing failed" });
  }
});

const lineKey = (productId, tagId) => `${productId}:${tagId ?? ""}`;

/**
 * Edit a recorded sale: its lines (add, remove, quantity, price), discount,
 * tax, shipping, customer, payment method and the amount paid so far.
 * Only the stock difference moves at the sale's branch, loyalty points follow
 * the new total, and the status is worked out again from what is paid.
 * The cashier, branch and date stay as they are (the date has its own action).
 */
router.put("/:id/edit", checkPermission("sales.edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ error: "Invalid sale id" });

  const { items, discount, tax, shipping, customerId, paymentMethod, amountPaid } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "A sale needs at least one item. Cancel it instead to undo it." });
  }

  try {
    const sale = await prisma.sale.findUnique({
      where: { id },
      include: { saleItems: true, payment: true },
    });
    if (!sale) return res.status(404).json({ error: "Sale not found" });
    if (!canTouchSale(req.user, sale)) return res.status(403).json({ error: "This sale belongs to another branch" });
    if (sale.status !== "COMPLETED" && sale.status !== "PARTIALLY_PAID") {
      return res.status(400).json({ error: "Only completed or partially paid sales can be edited" });
    }
    if (!sale.branchId) return res.status(400).json({ error: "This sale has no branch, so its stock cannot be adjusted" });

    const productIds = [...new Set(items.map((i) => parseInt(i.productId, 10)))];
    if (productIds.some((pid) => !Number.isFinite(pid) || pid <= 0)) {
      return res.status(400).json({ error: "Each line needs a product" });
    }
    const products = await prisma.product.findMany({ where: { id: { in: productIds } } });
    const assignments = await prisma.productTag.findMany({ where: { productId: { in: productIds } } });
    const assignsByPid = {};
    for (const a of assignments) (assignsByPid[a.productId] ||= []).push(a);

    // Same pricing and tag rules as checkout. A line kept from the original
    // sale keeps its recorded catalog price, so markup history stays true.
    const originalByKey = new Map(sale.saleItems.map((si) => [lineKey(si.productId, si.tagId), si]));
    const newLines = [];
    const seen = new Set();
    for (const item of items) {
      const productId = parseInt(item.productId, 10);
      const product = products.find((p) => p.id === productId);
      if (!product) return res.status(404).json({ error: `Product ID ${productId} not found` });
      const quantity = parseInt(item.quantity, 10);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return res.status(400).json({ error: `${product.name}: quantity must be a positive whole number` });
      }
      const tagParsed = item.tagId != null && item.tagId !== "" ? parseInt(item.tagId, 10) : null;
      const tagId = Number.isFinite(tagParsed) ? tagParsed : null;
      const key = lineKey(productId, tagId);
      if (seen.has(key)) return res.status(400).json({ error: `${product.name} is listed twice. Combine the lines.` });
      seen.add(key);

      const original = originalByKey.get(key);
      // Kept lines were valid when sold; only new tag picks are checked again.
      if (!original) assertTagSellable(assignsByPid[productId] || [], tagId, quantity, product.name);

      const { unitPrice, catalogUnitPrice } = resolveSaleLinePricing(item, product);
      newLines.push({
        productId,
        tagId,
        quantity,
        unitPrice,
        catalogUnitPrice: original?.catalogUnitPrice ?? catalogUnitPrice,
        subtotal: roundMoney(unitPrice * quantity),
        name: product.name,
      });
    }

    const totalAmount = roundMoney(newLines.reduce((sum, l) => sum + l.subtotal, 0));
    const discountAmount = discount !== undefined ? roundMoney(parseFloat(discount) || 0) : sale.discount;
    const taxAmount = tax !== undefined ? roundMoney(parseFloat(tax) || 0) : sale.tax;
    const shippingAmount = shipping !== undefined ? roundMoney(parseFloat(shipping) || 0) : sale.shipping;
    if ([discountAmount, taxAmount, shippingAmount].some((n) => n < 0)) {
      return res.status(400).json({ error: "Discount, tax and shipping cannot be negative" });
    }
    const grandTotal = roundMoney(Math.max(0, totalAmount - discountAmount + taxAmount + shippingAmount));

    const method = paymentMethod || sale.payment?.method;
    if (!method) return res.status(400).json({ error: "Payment method is required" });
    const wasPaystack = sale.payment?.method === "PAYSTACK";
    if (wasPaystack && (method !== "PAYSTACK" || Math.abs(grandTotal - roundMoney(sale.grandTotal)) > FULL_PAY_TOL)) {
      return res.status(400).json({ error: "This sale was paid through Paystack, so its total and payment method cannot change" });
    }
    if (!wasPaystack && method === "PAYSTACK") {
      return res.status(400).json({ error: "A sale cannot be switched to Paystack after checkout" });
    }

    let paid = amountPaid !== undefined && amountPaid !== ""
      ? roundMoney(parseFloat(amountPaid))
      : roundMoney(sale.payment?.amountPaid ?? 0);
    if (!Number.isFinite(paid) || paid < 0) return res.status(400).json({ error: "Amount paid cannot be negative" });
    if (paid > grandTotal + FULL_PAY_TOL) {
      return res.status(400).json({ error: `Amount paid (${paid.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) is more than the new total (${grandTotal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` });
    }
    if (paid <= FULL_PAY_TOL && grandTotal > FULL_PAY_TOL) {
      return res.status(400).json({ error: "Enter the amount paid so far. It must be more than zero." });
    }
    const status = grandTotal - paid <= FULL_PAY_TOL ? "COMPLETED" : "PARTIALLY_PAID";
    if (status === "COMPLETED") paid = grandTotal;

    const newCustomerId = customerId !== undefined
      ? (customerId === null || customerId === "" ? null : parseInt(customerId, 10))
      : sale.customerId;
    // A customer already on the sale stays even if they belong elsewhere.
    if (newCustomerId != null && newCustomerId !== sale.customerId) {
      const customerError = await customerBranchError(newCustomerId, sale.branchId);
      if (customerError) return res.status(400).json({ error: customerError });
    }

    // Stock moves by the difference per product/tag: more sold takes from the
    // branch, less sold (or a removed line) goes back on the shelf.
    const deltas = new Map();
    for (const si of sale.saleItems) {
      const k = lineKey(si.productId, si.tagId);
      deltas.set(k, { productId: si.productId, tagId: si.tagId, delta: -si.quantity });
    }
    for (const l of newLines) {
      const k = lineKey(l.productId, l.tagId);
      const d = deltas.get(k) || { productId: l.productId, tagId: l.tagId, delta: 0 };
      d.delta += l.quantity;
      deltas.set(k, d);
    }
    const needByProduct = new Map();
    for (const d of deltas.values()) {
      needByProduct.set(d.productId, (needByProduct.get(d.productId) || 0) + d.delta);
    }

    await prisma.$transaction(async (tx) => {
      for (const [productId, need] of needByProduct) {
        if (need <= 0) continue;
        const inv = await tx.branchInventory.findUnique({
          where: { branchId_productId: { branchId: sale.branchId, productId } },
        });
        if (!inv || inv.quantity < need) {
          const name = newLines.find((l) => l.productId === productId)?.name || `Product ${productId}`;
          const err = new Error(`Not enough stock for ${name}: ${need} more needed, ${inv?.quantity ?? 0} at this branch`);
          err.status = 400;
          throw err;
        }
      }
      // Tag-tracked lines that grew need the extra pieces under that tag too.
      for (const d of deltas.values()) {
        if (d.delta <= 0 || !d.tagId) continue;
        const row = await tx.productTag.findUnique({
          where: { productId_tagId: { productId: d.productId, tagId: d.tagId } },
          include: { tag: { select: { name: true } } },
        });
        if (row && row.quantity != null && row.quantity < d.delta) {
          const name = newLines.find((l) => l.productId === d.productId)?.name || `Product ${d.productId}`;
          const err = new Error(`Not enough stock for "${row.tag?.name ?? "tag"}" under ${name}: ${d.delta} more needed, ${row.quantity} left`);
          err.status = 400;
          throw err;
        }
      }
      for (const [productId, need] of needByProduct) {
        if (need === 0) continue;
        await tx.branchInventory.upsert({
          where: { branchId_productId: { branchId: sale.branchId, productId } },
          update: { quantity: { decrement: need } },
          create: { branchId: sale.branchId, productId, quantity: -need },
        });
      }
      for (const d of deltas.values()) {
        if (d.delta > 0) await decrementTrackedTagQty(tx, d.productId, d.tagId, d.delta);
        if (d.delta < 0) await incrementTrackedTagQty(tx, d.productId, d.tagId, -d.delta);
      }

      // Loyalty points were earned on the old total; move them to the new one.
      const oldPoints = Math.floor(sale.grandTotal);
      const newPoints = Math.floor(grandTotal);
      if (sale.customerId && (sale.customerId !== newCustomerId || oldPoints !== newPoints)) {
        const c = await tx.customer.findUnique({ where: { id: sale.customerId }, select: { loyaltyPoints: true } });
        if (c) {
          await tx.customer.update({
            where: { id: sale.customerId },
            data: { loyaltyPoints: Math.max(0, c.loyaltyPoints - oldPoints) },
          });
        }
      }
      if (newCustomerId && (sale.customerId !== newCustomerId || oldPoints !== newPoints)) {
        await tx.customer.update({ where: { id: newCustomerId }, data: { loyaltyPoints: { increment: newPoints } } });
      }

      await tx.saleItem.deleteMany({ where: { saleId: id } });
      await tx.sale.update({
        where: { id },
        data: {
          customerId: newCustomerId,
          totalAmount,
          discount: discountAmount,
          tax: taxAmount,
          shipping: shippingAmount,
          grandTotal,
          status,
          saleItems: {
            create: newLines.map(({ name, ...l }) => l),
          },
        },
      });
      if (sale.payment) {
        await tx.payment.update({ where: { saleId: id }, data: { method, amountPaid: paid } });
      } else {
        await tx.payment.create({ data: { saleId: id, method, amountPaid: paid, change: 0 } });
      }
    }, transactionOptions);

    const updated = await fetchCompleteSale(id);
    res.json(augmentSaleJson(updated, req.user));
    invalidate("overview-stats");

    logAudit(req, {
      action: "EDIT_SALE",
      entity: "Sale",
      entityId: id,
      details: {
        before: {
          grandTotal: sale.grandTotal,
          amountPaid: sale.payment?.amountPaid ?? 0,
          status: sale.status,
          customerId: sale.customerId,
          lines: sale.saleItems.map((si) => ({ productId: si.productId, tagId: si.tagId, quantity: si.quantity, unitPrice: si.unitPrice })),
        },
        after: {
          grandTotal,
          amountPaid: paid,
          status,
          customerId: newCustomerId,
          lines: newLines.map((l) => ({ productId: l.productId, tagId: l.tagId, quantity: l.quantity, unitPrice: l.unitPrice })),
        },
      },
      branchId: sale.branchId,
    });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error("[PUT /sales/:id/edit]", err);
    res.status(500).json({ error: "Could not update sale" });
  }
});

// Correct sale date/time on record (does not change line prices or totals).
// Admins always; other roles need the "sales.edit_date" permission.
router.patch("/:id", checkPermission("sales.edit_date"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid sale id" });
  }

  const raw = req.body?.createdAt;
  if (raw == null || String(raw).trim() === "") {
    return res.status(400).json({ error: "createdAt is required" });
  }
  const createdAt = new Date(raw);
  if (Number.isNaN(createdAt.getTime())) {
    return res.status(400).json({ error: "Invalid date" });
  }
  const now = new Date();
  if (createdAt > now) {
    return res.status(400).json({ error: "Sale date cannot be in the future" });
  }
  const min = new Date("2000-01-01T00:00:00.000Z");
  if (createdAt < min) {
    return res.status(400).json({ error: "Sale date is too far in the past" });
  }

  try {
    const existing = await prisma.sale.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Sale not found" });
    if (!canTouchSale(req.user, existing)) return res.status(403).json({ error: "This sale belongs to another branch" });

    await prisma.sale.update({ where: { id }, data: { createdAt } });

    const updated = await prisma.sale.findUnique({
      where: { id },
      include: {
        user: { select: { fullName: true, username: true } },
        customer: { select: { name: true, phone: true, email: true } },
        branch: { select: { name: true } },
        payment: true,
        saleItems: {
          include: {
            product: { select: { id: true, name: true, price: true, category: true, barcode: true } },
            tag: { select: { id: true, name: true, group: true } },
          },
        },
      },
    });
    res.json(augmentSaleJson(updated, req.user));
    invalidate("overview-stats");
    logAudit(req, {
      action: "EDIT_SALE_DATE",
      entity: "Sale",
      entityId: id,
      details: { from: existing.createdAt.toISOString(), to: createdAt.toISOString() },
      branchId: existing.branchId,
    });
  } catch (err) {
    console.error("[PATCH /sales/:id]", err.message);
    res.status(500).json({ error: "Could not update sale" });
  }
});

// Delete many sales in one request (admin only; same rules as DELETE /:id)
router.post("/bulk-delete", authorize("ADMIN"), checkPermission("sales.delete"), async (req, res) => {
  const raw = req.body.ids;
  if (!Array.isArray(raw) || raw.length === 0) {
    return res.status(400).json({ error: "Provide a non-empty ids array" });
  }
  const ids = [...new Set(raw.map((x) => parseInt(x, 10)))].filter((n) => Number.isInteger(n) && n > 0);
  if (ids.length === 0) {
    return res.status(400).json({ error: "No valid numeric sale ids" });
  }
  if (ids.length > 500) {
    return res.status(400).json({ error: "Too many ids at once (max 500)" });
  }

  try {
    const sales = await prisma.sale.findMany({
      where: { id: { in: ids } },
      include: { saleItems: true },
    });
    const found = new Set(sales.map((s) => s.id));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length > 0) {
      return res.status(404).json({
        error: `Sale(s) not found: ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? " …" : ""}`,
      });
    }

    await prisma.$transaction(async (tx) => {
      for (const sale of sales) {
        const id = sale.id;
        if ((sale.status === "COMPLETED" || sale.status === "PARTIALLY_PAID") && sale.branchId) {
          await Promise.all(
            sale.saleItems.flatMap((item) => [
              tx.branchInventory
                .update({
                  where: { branchId_productId: { branchId: sale.branchId, productId: item.productId } },
                  data: { quantity: { increment: item.quantity } },
                })
                .catch(() => {}),
              incrementTrackedTagQty(tx, item.productId, item.tagId, item.quantity),
            ])
          );
        }
        await tx.payment.deleteMany({ where: { saleId: id } });
        await tx.saleItem.deleteMany({ where: { saleId: id } });
        await tx.sale.delete({ where: { id } });
      }
    }, { ...transactionOptions, timeout: 120_000 });

    res.json({ deleted: ids.length, message: `${ids.length} sale(s) deleted` });
    invalidate("overview-stats");

    logAudit(req, {
      action: "BULK_DELETE_SALES",
      entity: "Sale",
      details: `Bulk deleted ${ids.length} sale(s): ${ids.join(", ")}`,
    });
  } catch (err) {
    console.error("[POST /sales/bulk-delete]", err.message);
    res.status(500).json({ error: "Could not delete sales" });
  }
});

// Cancel a sale - managers, branch managers, and admins can do this
router.put("/:id/cancel", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("sales.cancel"), async (req, res) => {
  const id = parseInt(req.params.id);

  try {
    const sale = await prisma.sale.findUnique({
      where: { id },
      include: { saleItems: true },
    });

    if (!sale) return res.status(404).json({ error: "Sale not found" });
    if (sale.status !== "COMPLETED" && sale.status !== "PARTIALLY_PAID") {
      return res.status(400).json({ error: "Only active sales (completed or partially paid) can be cancelled" });
    }

    await prisma.$transaction(async (tx) => {
      await tx.sale.update({ where: { id }, data: { status: "CANCELLED" } });

      if (sale.branchId) {
        await Promise.all(
          sale.saleItems.flatMap((item) => [
            tx.branchInventory.update({
              where: { branchId_productId: { branchId: sale.branchId, productId: item.productId } },
              data: { quantity: { increment: item.quantity } },
            }),
            incrementTrackedTagQty(tx, item.productId, item.tagId, item.quantity),
          ])
        );
      }
    }, transactionOptions);

    logAudit(req, {
      action: "CANCEL_SALE",
      entity: "Sale",
      entityId: id,
      details: `Sale #${id} cancelled (amount: ${sale.grandTotal})`,
      branchId: sale.branchId,
    });

    res.json({ message: "Sale cancelled and stock restored" });
  } catch (err) {
    res.status(500).json({ error: "Could not cancel sale" });
  }
});

// Hard-delete a sale - admin only
router.delete("/:id", authorize("ADMIN"), checkPermission("sales.delete"), async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const sale = await prisma.sale.findUnique({
      where: { id },
      include: { saleItems: true },
    });
    if (!sale) return res.status(404).json({ error: "Sale not found" });

    await prisma.$transaction(async (tx) => {
      if ((sale.status === "COMPLETED" || sale.status === "PARTIALLY_PAID") && sale.branchId) {
        await Promise.all(
          sale.saleItems.flatMap((item) => [
            tx.branchInventory
              .update({
                where: { branchId_productId: { branchId: sale.branchId, productId: item.productId } },
                data: { quantity: { increment: item.quantity } },
              })
              .catch(() => {}),
            incrementTrackedTagQty(tx, item.productId, item.tagId, item.quantity),
          ])
        );
      }
      await tx.payment.deleteMany({ where: { saleId: id } });
      await tx.saleItem.deleteMany({ where: { saleId: id } });
      await tx.sale.delete({ where: { id } });
    }, transactionOptions);

    logAudit(req, {
      action: "DELETE_SALE",
      entity: "Sale",
      entityId: id,
      details: `Sale #${id} hard deleted (amount: ${sale.grandTotal})`,
      branchId: sale.branchId,
    });

    res.json({ message: "Sale deleted" });
  } catch (err) {
    console.error("[DELETE /sales/:id]", err.message);
    res.status(500).json({ error: "Could not delete sale" });
  }
});

module.exports = router;
module.exports.settleCredit = settleCredit; // for tests
