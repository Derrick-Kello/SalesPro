const express = require("express");
const prisma = require("../prisma/client");
const transactionOptions = require("../prisma/transactionOptions");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");
const { canAccessWarehouse, isBranchAccessible, resolveWarehouseScope } = require("../utils/branchScope");

const router = express.Router();
router.use(authenticate, authorize("ADMIN", "MANAGER"));

const {
  validateReceiptTag,
  incrementTrackedTagQty,
  decrementTrackedTagQty,
} = require("../utils/tagHelpers");

const PURCHASE_STATUSES = new Set(["UNPAID", "PARTIAL", "PAID", "RETURNED"]);
function normalizePurchaseStatus(input, fallback = "UNPAID") {
  const v = String(input || fallback).trim().toUpperCase();
  return PURCHASE_STATUSES.has(v) ? v : fallback;
}

function parseId(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* ------------------------------------------------------------------ *
 * Destinations
 *
 * A receipt lands in exactly one place: a warehouse or a branch. Admins
 * reach every one; managers reach shared warehouses plus the warehouses
 * and branches they are assigned to. The DB enforces the
 * "exactly one" rule with a check constraint; these helpers enforce who
 * is allowed to touch which destination.
 * ------------------------------------------------------------------ */

function destKey(dest) {
  return dest.branchId ? `branch:${dest.branchId}` : `warehouse:${dest.warehouseId}`;
}

function destOf(row) {
  return {
    warehouseId: row.warehouseId ?? null,
    branchId: row.branchId ?? null,
  };
}

async function warehouseDestination(req, res, id) {
  const wh = await prisma.warehouse.findUnique({
    where: { id },
    include: { branch: { select: { id: true, name: true } } },
  });
  if (!wh) {
    res.status(404).json({ error: "Warehouse not found" });
    return null;
  }
  if (!wh.isActive) {
    res.status(403).json({ error: "Warehouse is inactive" });
    return null;
  }
  // Who may act at all is decided by checkPermission on the route. Here we only
  // check scope, so custom roles with purchase permissions work too.
  if (!canAccessWarehouse(req.user, wh)) {
    res.status(403).json({ error: "Not allowed for this warehouse" });
    return null;
  }
  return { warehouseId: wh.id, branchId: null, name: wh.name };
}

async function branchDestination(req, res, id) {
  if (!isBranchAccessible(req.user, id)) {
    res.status(403).json({ error: "You are not assigned to this branch" });
    return null;
  }
  const branch = await prisma.branch.findUnique({ where: { id } });
  if (!branch) {
    res.status(404).json({ error: "Branch not found" });
    return null;
  }
  if (!branch.isActive) {
    res.status(403).json({ error: "Branch is inactive" });
    return null;
  }
  return { warehouseId: null, branchId: branch.id, name: branch.name };
}

/**
 * Resolve { warehouseId | branchId } from a request payload and check access.
 * Returns null after sending the error response when the caller may not use it.
 */
async function destinationOr403(req, res, input) {
  const whId = parseId(input?.warehouseId);
  const brId = parseId(input?.branchId);

  if (whId && brId) {
    res.status(400).json({ error: "Choose either a warehouse or a branch, not both" });
    return null;
  }
  if (!whId && !brId) {
    res.status(400).json({ error: "warehouseId or branchId is required" });
    return null;
  }
  return brId ? branchDestination(req, res, brId) : warehouseDestination(req, res, whId);
}

/** Access check for a destination already stored on a receipt row. */
async function rowDestinationOr403(req, res, row) {
  return destinationOr403(req, res, destOf(row));
}

async function applyStockImpact(tx, dest, productId, quantity, supplierTrim) {
  if (dest.branchId) {
    await tx.branchInventory.upsert({
      where: { branchId_productId: { branchId: dest.branchId, productId } },
      update: {
        quantity: { increment: quantity },
        supplier: supplierTrim,
      },
      create: {
        branchId: dest.branchId,
        productId,
        quantity,
        supplier: supplierTrim,
      },
    });
    // Keep the branch catalogue in step with its stock, the same way transfers do.
    await tx.product.update({
      where: { id: productId },
      data: { branches: { connect: { id: dest.branchId } } },
    });
    return;
  }

  await tx.warehouseInventory.upsert({
    where: { warehouseId_productId: { warehouseId: dest.warehouseId, productId } },
    update: {
      quantity: { increment: quantity },
      supplier: supplierTrim,
    },
    create: {
      warehouseId: dest.warehouseId,
      productId,
      quantity,
      supplier: supplierTrim,
    },
  });
}

/** Take stock back out of a destination, refusing to drive it negative. */
async function reverseStockImpact(tx, dest, productId, quantity, failureLabel) {
  if (quantity <= 0) return;

  if (dest.branchId) {
    const bi = await tx.branchInventory.findUnique({
      where: { branchId_productId: { branchId: dest.branchId, productId } },
      select: { quantity: true },
    });
    if (!bi || bi.quantity < quantity) {
      const e = new Error(
        `${failureLabel}: insufficient branch stock to reverse (${bi?.quantity ?? 0} on hand, need ${quantity}).`
      );
      e.status = 409;
      throw e;
    }
    await tx.branchInventory.update({
      where: { branchId_productId: { branchId: dest.branchId, productId } },
      data: { quantity: { decrement: quantity } },
    });
    return;
  }

  const wi = await tx.warehouseInventory.findUnique({
    where: { warehouseId_productId: { warehouseId: dest.warehouseId, productId } },
    select: { quantity: true },
  });
  if (!wi || wi.quantity < quantity) {
    const e = new Error(
      `${failureLabel}: insufficient warehouse stock to reverse (${wi?.quantity ?? 0} on hand, need ${quantity}).`
    );
    e.status = 409;
    throw e;
  }
  await tx.warehouseInventory.update({
    where: { warehouseId_productId: { warehouseId: dest.warehouseId, productId } },
    data: { quantity: { decrement: quantity } },
  });
}

const RECEIPT_INCLUDE = {
  product: { select: { id: true, name: true, category: true, costPrice: true } },
  warehouse: { select: { id: true, name: true, location: true, branchId: true } },
  branch: { select: { id: true, name: true, location: true } },
  receivedBy: { select: { id: true, fullName: true } },
  tag: { select: { id: true, name: true, group: true } },
};

/**
 * Inventory + receipt in one transaction (supplier required — trimmed non-empty).
 */
async function executeReceive(tx, dest, productId, quantity, supplierTrim, note, userId, tagRef) {
  const product = await tx.product.findUnique({ where: { id: productId } });
  if (!product) {
    const e = new Error("Product not found");
    e.status = 404;
    throw e;
  }
  if (!product.isActive) {
    const e = new Error("Product is inactive");
    e.status = 400;
    throw e;
  }

  let receiptTagId = null;
  const rawTagId = tagRef?.tagId ?? tagRef;
  const rawTagName = tagRef?.tagName;
  if (rawTagId != null && rawTagId !== "") {
    const tid = parseInt(rawTagId, 10);
    if (Number.isFinite(tid) && tid > 0) {
      receiptTagId = await validateReceiptTag(tx, productId, tid);
    }
  } else if (rawTagName != null && String(rawTagName).trim()) {
    const name = String(rawTagName).trim();
    const tag = await tx.tag.upsert({
      where: { name },
      create: { name, createdById: userId },
      update: {},
    });
    await tx.productTag.upsert({
      where: { productId_tagId: { productId, tagId: tag.id } },
      create: { productId, tagId: tag.id, quantity: 0 },
      update: {},
    });
    receiptTagId = tag.id;
  }

  const unitCost = product.costPrice || 0;
  const lineValue = quantity * unitCost;

  await applyStockImpact(tx, dest, productId, quantity, supplierTrim);

  if (receiptTagId) {
    await incrementTrackedTagQty(tx, productId, receiptTagId, quantity);
  }

  const paymentStatus = normalizePurchaseStatus(
    tagRef?.paymentStatus,
    tagRef?.isPaid ? "PAID" : "UNPAID"
  );
  const receipt = await tx.warehouseStockReceipt.create({
    data: {
      warehouseId: dest.warehouseId,
      branchId: dest.branchId,
      productId,
      tagId: receiptTagId,
      quantity,
      unitCostSnapshot: unitCost,
      lineValueTotal: lineValue,
      isPaid: paymentStatus === "PAID",
      paymentStatus,
      paidAt: paymentStatus === "PAID" ? new Date() : null,
      supplier: supplierTrim,
      note: note && String(note).trim() ? String(note).trim() : null,
      receivedById: userId,
      batchId: tagRef?.batchId ?? null,
    },
    include: RECEIPT_INCLUDE,
  });

  if (dest.branchId) {
    const updatedBi = await tx.branchInventory.findUnique({
      where: { branchId_productId: { branchId: dest.branchId, productId } },
      include: {
        product: { select: { id: true, name: true, category: true, costPrice: true } },
        branch: { select: { id: true, name: true } },
      },
    });
    return { receipt, branchInventory: updatedBi, warehouseInventory: null };
  }

  const updatedWi = await tx.warehouseInventory.findUnique({
    where: { warehouseId_productId: { warehouseId: dest.warehouseId, productId } },
    include: {
      product: { select: { id: true, name: true, category: true, costPrice: true } },
      warehouse: { select: { id: true, name: true } },
    },
  });

  return { receipt, warehouseInventory: updatedWi, branchInventory: null };
}

function auditReceipt(req, dest, payload) {
  logAudit(req, {
    action: dest.branchId ? "RECEIVE_PURCHASE_TO_BRANCH" : "RECEIVE_PURCHASE_TO_WAREHOUSE",
    entity: "PurchaseReceipt",
    entityId: payload.entityId,
    details: { destination: destKey(dest), ...payload.details },
    branchId: dest.branchId ?? undefined,
  });
}

/**
 * Receive goods into a warehouse or straight into an accessible branch,
 * plus an immutable receipt row (Purchase flow).
 */
router.post(
  "/warehouse-receipts",
  checkPermission("purchases.receive"),
  async (req, res) => {
    const { warehouseId, branchId, productId, quantity, supplier, note, tagId, tagName, isPaid, paymentStatus } =
      req.body;

    const pid = parseId(productId);
    const qty = quantity !== undefined && quantity !== "" ? parseInt(quantity, 10) : NaN;
    const supplierTrim = supplier != null ? String(supplier).trim() : "";

    if (!pid || !Number.isFinite(qty) || qty <= 0) {
      return res.status(400).json({
        error: "productId and quantity (positive integer) are required",
      });
    }
    if (!supplierTrim) {
      return res.status(400).json({ error: "Supplier is required" });
    }

    const dest = await destinationOr403(req, res, { warehouseId, branchId });
    if (!dest) return;

    try {
      const result = await prisma.$transaction(
        (tx) =>
          executeReceive(tx, dest, pid, qty, supplierTrim, note, req.user.id, {
            tagId,
            tagName,
            isPaid: Boolean(isPaid),
            paymentStatus,
          }),
        transactionOptions
      );
      auditReceipt(req, dest, {
        entityId: result.receipt.id,
        details: { productId: pid, quantity: qty, supplier: supplierTrim },
      });
      res.status(201).json(result);
    } catch (err) {
      console.error("[POST /purchase/warehouse-receipts]", err);
      const status = err.status || (err.message === "Product not found" ? 404 : 500);
      if (status >= 500) {
        return res.status(500).json({ error: "Could not record purchase receipt" });
      }
      return res.status(status).json({ error: err.message || "Bad request" });
    }
  }
);

/**
 * Bulk receive: every line is checked first, then all of them are recorded in
 * one transaction as a single stock receipt (one batch). If any line is wrong
 * nothing is saved and `errors` says which lines to fix, so a retry never
 * leaves half a purchase behind.
 * Body: { warehouseId | branchId, lines: [{ productId?, barcode?, quantity, supplier, note? }] }
 */
router.post(
  "/warehouse-receipts/bulk",
  checkPermission("purchases.receive"),
  async (req, res) => {
    const { warehouseId, branchId, lines } = req.body;

    if (!Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({ error: "lines must be a non-empty array" });
    }

    const dest = await destinationOr403(req, res, { warehouseId, branchId });
    if (!dest) return;

    const errors = [];
    const valid = [];

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const lineNum = i + 1;
      const supplierTrim = raw?.supplier != null ? String(raw.supplier).trim() : "";
      if (!supplierTrim) {
        errors.push({ line: lineNum, error: "Supplier is required" });
        continue;
      }

      const qty = parseInt(raw?.quantity, 10);
      if (!Number.isFinite(qty) || qty <= 0) {
        errors.push({ line: lineNum, error: "quantity must be a positive integer" });
        continue;
      }

      let pid = parseId(raw?.productId) ?? parseId(raw?.product_id);
      const bc = raw?.barcode != null && raw.barcode !== "" ? String(raw.barcode).trim() : null;

      let product = null;
      if (pid) {
        product = await prisma.product.findUnique({ where: { id: pid } });
        if (!product) {
          errors.push({ line: lineNum, error: "Product not found" });
          continue;
        }
      } else {
        if (!bc) {
          errors.push({ line: lineNum, error: "Provide productId or barcode" });
          continue;
        }
        product = await prisma.product.findUnique({ where: { barcode: bc } });
        if (!product) {
          errors.push({ line: lineNum, error: `Unknown barcode "${bc}"` });
          continue;
        }
        pid = product.id;
      }
      if (!product.isActive) {
        errors.push({ line: lineNum, error: "Product is inactive" });
        continue;
      }

      valid.push({ lineNum, raw, pid, qty, supplierTrim });
    }

    if (errors.length) {
      return res.json({
        warehouseId: dest.warehouseId,
        branchId: dest.branchId,
        createdCount: 0,
        failedCount: errors.length,
        success: [],
        errors,
      });
    }

    let batchId = null;
    let success = [];
    try {
      success = await prisma.$transaction(async (tx) => {
        // A single line needs no batch; it already is one receipt.
        if (valid.length > 1) {
          const batch = await tx.stockReceiptBatch.create({ data: { receivedById: req.user.id } });
          batchId = batch.id;
        }
        const out = [];
        for (const { lineNum, raw, pid, qty, supplierTrim } of valid) {
          try {
            const result = await executeReceive(tx, dest, pid, qty, supplierTrim, raw?.note, req.user.id, {
              tagId: raw?.tagId ?? raw?.tag_id,
              tagName: raw?.tagName ?? raw?.tag_name ?? raw?.tag,
              isPaid: Boolean(raw?.isPaid),
              paymentStatus: raw?.paymentStatus,
              batchId,
            });
            out.push({ line: lineNum, receiptId: result.receipt.id, productId: pid });
          } catch (err) {
            err.line = lineNum;
            throw err;
          }
        }
        return out;
      }, transactionOptions);
    } catch (err) {
      console.error("[POST /purchase/warehouse-receipts/bulk]", err);
      const message = err.status && err.status < 500 ? err.message : "Could not record this purchase";
      return res.json({
        warehouseId: dest.warehouseId,
        branchId: dest.branchId,
        createdCount: 0,
        failedCount: 1,
        success: [],
        errors: [{ line: err.line ?? 0, error: message }],
      });
    }

    auditReceipt(req, dest, {
      entityId: success.map((s) => s.receiptId).join(","),
      details: {
        batchId,
        createdCount: success.length,
        quantity: valid.reduce((sum, l) => sum + l.qty, 0),
      },
    });

    res.json({
      warehouseId: dest.warehouseId,
      branchId: dest.branchId,
      batchId,
      createdCount: success.length,
      failedCount: 0,
      success,
      errors: [],
    });
  }
);

/** Flat shape the UI can render without caring which destination a row used. */
function withDestination(row, branchNameById) {
  const destination = row.branchId
    ? {
        type: "BRANCH",
        id: row.branchId,
        name: row.branch?.name ?? null,
        branchId: row.branchId,
        branchName: row.branch?.name ?? null,
      }
    : {
        type: "WAREHOUSE",
        id: row.warehouseId,
        name: row.warehouse?.name ?? null,
        branchId: row.warehouse?.branchId ?? null,
        branchName: row.warehouse?.branchId
          ? branchNameById[row.warehouse.branchId] ?? null
          : null,
      };

  return {
    ...row,
    warehouse: row.warehouse
      ? { ...row.warehouse, branchName: destination.branchName }
      : null,
    destination,
  };
}

/**
 * List receipt lines (newest first). Managers see their own branch's receipts
 * and the warehouses sitting on that branch.
 */
router.get("/warehouse-receipts", checkPermission("purchases.view"), async (req, res) => {
  try {
    const warehouseIdParam = parseId(req.query.warehouseId);
    const branchIdParam = parseId(req.query.branchId);
    const productIdParam = parseId(req.query.productId);
    const batchIdParam = parseId(req.query.batchId);
    const { startDate, endDate } = req.query;

    const andClauses = [];
    if (startDate || endDate) {
      const createdAt = {};
      if (startDate) createdAt.gte = new Date(startDate);
      if (endDate) {
        const e = new Date(endDate);
        e.setHours(23, 59, 59, 999);
        createdAt.lte = e;
      }
      andClauses.push({ createdAt });
    }
    if (warehouseIdParam) andClauses.push({ warehouseId: warehouseIdParam });
    if (branchIdParam) andClauses.push({ branchId: branchIdParam });
    if (productIdParam) andClauses.push({ productId: productIdParam });
    if (batchIdParam) andClauses.push({ batchId: batchIdParam });

    // Scope to what the caller may see: their branches, plus shared warehouses that belong to
    // no branch. resolveWarehouseScope owns this rule, so it stays the same here, on the
    // warehouse report, and on the per-warehouse gate above.
    const scope = resolveWarehouseScope(req);
    if (scope.branchIds) {
      const orClauses = [];
      if (scope.branchIds.length) {
        const branchMatch = scope.branchIds.length === 1 ? scope.branchIds[0] : { in: scope.branchIds };
        orClauses.push({ warehouse: { branchId: branchMatch } }, { branchId: branchMatch });
      }
      if (scope.includeShared) orClauses.push({ warehouse: { branchId: null } });
      if (orClauses.length) andClauses.push({ OR: orClauses });
    }

    const where = andClauses.length === 0 ? {} : { AND: andClauses };

    const rows = await prisma.warehouseStockReceipt.findMany({
      where,
      take: 750,
      orderBy: { createdAt: "desc" },
      include: {
        product: { select: { id: true, name: true, category: true, costPrice: true } },
        warehouse: { select: { id: true, name: true, location: true, branchId: true } },
        branch: { select: { id: true, name: true, location: true } },
        receivedBy: { select: { id: true, fullName: true } },
        tag: { select: { id: true, name: true } },
      },
    });

    const branchIds = [
      ...new Set(rows.map((r) => r.warehouse?.branchId).filter(Boolean)),
    ];
    const branches =
      branchIds.length > 0
        ? await prisma.branch.findMany({
            where: { id: { in: branchIds } },
            select: { id: true, name: true },
          })
        : [];
    const branchMap = Object.fromEntries(branches.map((b) => [b.id, b.name]));

    res.json(rows.map((r) => withDestination(r, branchMap)));
  } catch (err) {
    console.error("[GET /purchase/warehouse-receipts]", err);
    res.status(500).json({ error: "Could not load purchase history" });
  }
});

async function resolveReceiptTagId(tx, productId, { tagId, tagName }, userId) {
  if (tagId != null && tagId !== "") {
    const tid = parseInt(tagId, 10);
    if (Number.isFinite(tid) && tid > 0) {
      return validateReceiptTag(tx, productId, tid);
    }
  }
  if (tagName != null && String(tagName).trim()) {
    const name = String(tagName).trim();
    const tag = await tx.tag.upsert({
      where: { name },
      create: { name, createdById: userId },
      update: {},
    });
    await tx.productTag.upsert({
      where: { productId_tagId: { productId, tagId: tag.id } },
      create: { productId, tagId: tag.id, quantity: 0 },
      update: {},
    });
    return tag.id;
  }
  return null;
}

/**
 * Work out the destination a patch is asking for. Returns the row's own
 * destination when the patch does not mention one.
 */
function patchedDestination(row, patch) {
  const hasWarehouse = patch.warehouseId !== undefined && patch.warehouseId !== null && patch.warehouseId !== "";
  const hasBranch = patch.branchId !== undefined && patch.branchId !== null && patch.branchId !== "";
  if (hasWarehouse && hasBranch) {
    const e = new Error("Choose either a warehouse or a branch, not both");
    e.status = 400;
    throw e;
  }
  if (hasBranch) return { warehouseId: null, branchId: parseId(patch.branchId) };
  if (hasWarehouse) return { warehouseId: parseId(patch.warehouseId), branchId: null };
  return destOf(row);
}

async function updateReceiptInTransaction(tx, row, patch, userId) {
  const supplierTrim =
    patch.supplier !== undefined
      ? String(patch.supplier).trim()
      : row.supplier != null
        ? String(row.supplier).trim()
        : "";
  if (!supplierTrim) {
    const e = new Error("Supplier is required");
    e.status = 400;
    throw e;
  }

  const oldDest = destOf(row);
  const newDest = patchedDestination(row, patch);
  const newProductId = parseId(patch.productId) ?? row.productId;
  const newQty =
    patch.quantity != null && patch.quantity !== ""
      ? parseInt(patch.quantity, 10)
      : row.quantity;

  if (
    (!newDest.warehouseId && !newDest.branchId) ||
    !newProductId ||
    !Number.isFinite(newQty) ||
    newQty <= 0
  ) {
    const e = new Error("Destination, product, and positive quantity are required");
    e.status = 400;
    throw e;
  }

  const product = await tx.product.findUnique({ where: { id: newProductId } });
  if (!product) {
    const e = new Error("Product not found");
    e.status = 404;
    throw e;
  }
  if (!product.isActive) {
    const e = new Error("Product is inactive");
    e.status = 400;
    throw e;
  }

  const stockChanged =
    destKey(newDest) !== destKey(oldDest) ||
    newProductId !== row.productId ||
    newQty !== row.quantity;

  let newTagId = row.tagId;
  if (patch.tagId !== undefined || patch.tagName !== undefined) {
    newTagId = await resolveReceiptTagId(
      tx,
      newProductId,
      { tagId: patch.tagId, tagName: patch.tagName },
      userId
    );
  }

  if (stockChanged) {
    await reverseStockImpact(tx, oldDest, row.productId, row.quantity, `Cannot update receipt #${row.id}`);
    if (row.tagId) {
      await decrementTrackedTagQty(tx, row.productId, row.tagId, row.quantity);
    }
    await applyStockImpact(tx, newDest, newProductId, newQty, supplierTrim);
    if (newTagId) {
      await incrementTrackedTagQty(tx, newProductId, newTagId, newQty);
    }
  }

  const unitCost = product.costPrice || 0;
  const paymentStatus =
    patch.paymentStatus !== undefined
      ? normalizePurchaseStatus(patch.paymentStatus)
      : normalizePurchaseStatus(row.paymentStatus, row.isPaid ? "PAID" : "UNPAID");
  const isPaid = paymentStatus === "PAID";

  const data = {
    warehouseId: newDest.warehouseId,
    branchId: newDest.branchId,
    productId: newProductId,
    quantity: newQty,
    unitCostSnapshot: unitCost,
    lineValueTotal: newQty * unitCost,
    supplier: supplierTrim,
    tagId: newTagId,
    paymentStatus,
    isPaid,
    paidAt: isPaid ? row.paidAt || new Date() : null,
  };
  if (patch.note !== undefined) data.note = patch.note ? String(patch.note).trim() : null;
  else if (row.note != null) data.note = row.note;

  await tx.warehouseStockReceipt.update({
    where: { id: row.id },
    data,
  });
}

router.patch("/warehouse-receipts/bulk-edit", checkPermission("purchases.edit"), async (req, res) => {
  const linePatches = Array.isArray(req.body?.lines) ? req.body.lines : [];
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => parseInt(x, 10)).filter(Number.isFinite) : [];
  const supplier = req.body?.supplier != null ? String(req.body.supplier).trim() : undefined;
  const note = req.body?.note != null ? String(req.body.note).trim() : undefined;
  const paymentStatus =
    req.body?.paymentStatus !== undefined ? normalizePurchaseStatus(req.body.paymentStatus) : undefined;

  try {
    if (linePatches.length) {
      const work = [];
      for (const patch of linePatches) {
        const id = parseId(patch.id);
        if (!id) continue;
        const row = await prisma.warehouseStockReceipt.findUnique({ where: { id } });
        if (!row) return res.status(404).json({ error: `Receipt #${id} not found` });

        // Both ends of a move must be reachable by this user.
        const currentDest = await rowDestinationOr403(req, res, row);
        if (!currentDest) return;
        const targetDest = patchedDestination(row, patch);
        if (destKey(targetDest) !== destKey(destOf(row))) {
          const allowed = await destinationOr403(req, res, targetDest);
          if (!allowed) return;
        }
        work.push({ row, patch });
      }
      await prisma.$transaction(async (tx) => {
        for (const { row, patch } of work) {
          await updateReceiptInTransaction(tx, row, patch, req.user.id);
        }
      }, transactionOptions);
      return res.json({ updated: work.length });
    }

    if (!ids.length) return res.status(400).json({ error: "ids or lines is required" });

    const rows = await prisma.warehouseStockReceipt.findMany({
      where: { id: { in: ids } },
    });
    for (const r of rows) {
      const dest = await rowDestinationOr403(req, res, r);
      if (!dest) return;
    }

    const data = {};
    if (supplier !== undefined) {
      if (!supplier) return res.status(400).json({ error: "Supplier is required" });
      data.supplier = supplier;
    }
    if (note !== undefined) data.note = note || null;
    if (paymentStatus !== undefined) {
      data.paymentStatus = paymentStatus;
      data.isPaid = paymentStatus === "PAID";
      data.paidAt = paymentStatus === "PAID" ? new Date() : null;
    }
    if (!Object.keys(data).length) return res.status(400).json({ error: "Nothing to update" });
    await prisma.warehouseStockReceipt.updateMany({ where: { id: { in: ids } }, data });
    res.json({ updated: ids.length });
  } catch (err) {
    console.error("[PATCH /purchase/warehouse-receipts/bulk-edit]", err);
    const status = err.status || 500;
    if (status >= 500) return res.status(500).json({ error: "Could not update purchase rows" });
    return res.status(status).json({ error: err.message || "Could not update purchase rows" });
  }
});

router.post("/warehouse-receipts/bulk-payment", checkPermission("purchases.edit"), async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => parseInt(x, 10)).filter(Number.isFinite) : [];
  if (!ids.length) return res.status(400).json({ error: "ids is required" });
  const status = normalizePurchaseStatus(req.body?.paymentStatus);
  const isPaid = status === "PAID";
  try {
    const rows = await prisma.warehouseStockReceipt.findMany({
      where: { id: { in: ids } },
      select: { id: true, warehouseId: true, branchId: true },
    });
    for (const r of rows) {
      // eslint-disable-next-line no-await-in-loop
      const dest = await rowDestinationOr403(req, res, r);
      if (!dest) return;
    }
    await prisma.warehouseStockReceipt.updateMany({
      where: { id: { in: ids } },
      data: {
        paymentStatus: status,
        isPaid,
        paidAt: isPaid ? new Date() : null,
      },
    });
    res.json({ updated: ids.length, paymentStatus: status });
  } catch (err) {
    console.error("[POST /purchase/warehouse-receipts/bulk-payment]", err);
    res.status(500).json({ error: "Could not update payment status" });
  }
});

router.post("/warehouse-receipts/bulk-return", checkPermission("purchases.edit"), async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => parseInt(x, 10)).filter(Number.isFinite) : [];
  if (!ids.length) return res.status(400).json({ error: "ids is required" });
  const reason = String(req.body?.note || "Purchase return").trim();

  try {
    const rows = await prisma.warehouseStockReceipt.findMany({
      where: { id: { in: ids } },
    });
    if (!rows.length) return res.status(404).json({ error: "No receipts found" });

    for (const r of rows) {
      // eslint-disable-next-line no-await-in-loop
      const dest = await rowDestinationOr403(req, res, r);
      if (!dest) return;
    }

    await prisma.$transaction(async (tx) => {
      for (const r of rows) {
        if (r.quantity <= 0) continue;
        const dest = destOf(r);

        await reverseStockImpact(tx, dest, r.productId, r.quantity, `Cannot return receipt #${r.id}`);
        if (r.tagId) await decrementTrackedTagQty(tx, r.productId, r.tagId, r.quantity);

        await tx.warehouseStockReceipt.create({
          data: {
            warehouseId: dest.warehouseId,
            branchId: dest.branchId,
            productId: r.productId,
            tagId: r.tagId,
            quantity: -Math.abs(r.quantity),
            unitCostSnapshot: r.unitCostSnapshot,
            lineValueTotal: -Math.abs(r.lineValueTotal || r.unitCostSnapshot * r.quantity),
            supplier: r.supplier,
            note: `RETURN of #${r.id}${reason ? ` — ${reason}` : ""}`,
            receivedById: req.user.id,
            paymentStatus: "RETURNED",
            isPaid: false,
          },
        });
        await tx.warehouseStockReceipt.update({
          where: { id: r.id },
          data: { paymentStatus: "RETURNED", isPaid: false, paidAt: null },
        });
      }
    }, transactionOptions);
    res.json({ returned: ids.length });
  } catch (err) {
    console.error("[POST /purchase/warehouse-receipts/bulk-return]", err);
    const status = err.status || 500;
    if (status >= 500) return res.status(500).json({ error: "Could not return purchases" });
    return res.status(status).json({ error: err.message || "Could not return purchases" });
  }
});

async function deleteReceiptInTransaction(tx, row) {
  await reverseStockImpact(
    tx,
    destOf(row),
    row.productId,
    row.quantity,
    `Cannot delete receipt #${row.id}`
  );

  if (row.tagId) {
    await decrementTrackedTagQty(tx, row.productId, row.tagId, row.quantity);
  }

  await tx.warehouseStockReceipt.delete({ where: { id: row.id } });
}

router.post("/warehouse-receipts/bulk-delete", checkPermission("purchases.delete"), async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => parseInt(x, 10)).filter(Number.isFinite) : [];
  if (!ids.length) return res.status(400).json({ error: "ids is required" });

  try {
    const rows = await prisma.warehouseStockReceipt.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        warehouseId: true,
        branchId: true,
        productId: true,
        quantity: true,
        tagId: true,
      },
    });
    if (!rows.length) return res.status(404).json({ error: "No receipts found" });

    for (const r of rows) {
      // eslint-disable-next-line no-await-in-loop
      const dest = await rowDestinationOr403(req, res, r);
      if (!dest) return;
    }

    await prisma.$transaction(async (tx) => {
      for (const row of rows) {
        await deleteReceiptInTransaction(tx, row);
      }
    }, transactionOptions);

    res.json({ deleted: rows.length });
  } catch (err) {
    console.error("[POST /purchase/warehouse-receipts/bulk-delete]", err);
    const status = err.status || 500;
    if (status >= 500) return res.status(500).json({ error: "Could not delete receipts" });
    return res.status(status).json({ error: err.message || "Could not delete receipts" });
  }
});

/**
 * Delete one receipt line and reverse its stock impact.
 */
router.delete(
  "/warehouse-receipts/:id",
  checkPermission("purchases.delete"),
  async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: "Invalid receipt id" });
    }

    const row = await prisma.warehouseStockReceipt.findUnique({
      where: { id },
      select: {
        id: true,
        warehouseId: true,
        branchId: true,
        productId: true,
        quantity: true,
        tagId: true,
      },
    });
    if (!row) return res.status(404).json({ error: "Receipt not found" });

    const dest = await rowDestinationOr403(req, res, row);
    if (!dest) return;

    try {
      await prisma.$transaction(
        async (tx) => {
          await deleteReceiptInTransaction(tx, row);
        },
        transactionOptions
      );

      res.json({ message: "Receipt deleted and inventory reversed" });
    } catch (err) {
      console.error("[DELETE /purchase/warehouse-receipts/:id]", err);
      const status = err.status || 500;
      if (status >= 500) {
        return res.status(500).json({ error: "Could not delete receipt" });
      }
      return res.status(status).json({ error: err.message || "Could not delete receipt" });
    }
  }
);

module.exports = router;
