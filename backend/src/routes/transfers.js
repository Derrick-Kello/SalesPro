const express = require("express");
const prisma = require("../prisma/client");
const transactionOptions = require("../prisma/transactionOptions");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");
const { resolveTransferWhere } = require("../utils/branchScope");

const router = express.Router();
router.use(authenticate, authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"));

class ClientTransferError extends Error {
  constructor({ http = 400, message }) {
    super(message);
    this.http = http;
  }
}

const transferInclude = {
  product: { select: { name: true, variant: true, costPrice: true, price: true } },
  fromBranch: { select: { name: true } },
  toBranch: { select: { name: true } },
  fromWarehouse: { select: { name: true } },
  toWarehouse: { select: { name: true } },
  transferredBy: { select: { fullName: true } },
};

function parseTransferLocations(body) {
  const fromBr =
    body.fromBranchId != null && body.fromBranchId !== "" ? parseInt(body.fromBranchId, 10) : null;
  const fromWh =
    body.fromWarehouseId != null && body.fromWarehouseId !== ""
      ? parseInt(body.fromWarehouseId, 10)
      : null;
  const toBr = body.toBranchId != null && body.toBranchId !== "" ? parseInt(body.toBranchId, 10) : null;
  const toWh =
    body.toWarehouseId != null && body.toWarehouseId !== "" ? parseInt(body.toWarehouseId, 10) : null;

  const hasFromBr = Number.isFinite(fromBr);
  const hasFromWh = Number.isFinite(fromWh);
  if ((hasFromBr && hasFromWh) || (!hasFromBr && !hasFromWh)) {
    throw new ClientTransferError({
      message:
        "Exactly one source location is required — choose either branch stock or warehouse stock (not both).",
    });
  }
  const hasToBr = Number.isFinite(toBr);
  const hasToWh = Number.isFinite(toWh);
  if ((hasToBr && hasToWh) || (!hasToBr && !hasToWh)) {
    throw new ClientTransferError({
      message:
        "Exactly one destination location is required — choose either branch or warehouse (not both).",
    });
  }
  if (hasFromWh && hasToWh && fromWh === toWh) {
    throw new ClientTransferError({ message: "Source and destination cannot be the same warehouse" });
  }
  if (hasFromBr && hasToBr && fromBr === toBr) {
    throw new ClientTransferError({ message: "Source and destination branches must be different" });
  }

  return { fromBr, fromWh, toBr, toWh, hasFromBr, hasFromWh, hasToBr, hasToWh };
}

const EARLIEST_TRANSFER_DATE = new Date("2000-01-01T00:00:00.000Z");
// Clock drift between the browser and the server, not a way to post-date.
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * The date to record a transfer under. No `transferDate` means now. A date
 * in the past is a backdated transfer and needs "transfers.backdate" (ADMIN
 * always has it). Stock still moves immediately: inventory holds running
 * totals, so the balances come out the same, and every report filters
 * transfers by createdAt, so the transfer shows in the period it happened.
 */
async function resolveTransferDate(req) {
  const raw = req.body?.transferDate;
  if (raw == null || String(raw).trim() === "") return undefined;

  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new ClientTransferError({ message: "Invalid transfer date" });
  }
  if (date.getTime() > Date.now() + FUTURE_TOLERANCE_MS) {
    throw new ClientTransferError({ message: "Transfer date cannot be in the future" });
  }
  if (date < EARLIEST_TRANSFER_DATE) {
    throw new ClientTransferError({ message: "Transfer date is too far in the past" });
  }

  if (req.user.role !== "ADMIN") {
    const { effectivePermsForUser } = require("./settings");
    const perms = await effectivePermsForUser(req.user.id, req.user.role);
    if (!perms["transfers.backdate"]) {
      throw new ClientTransferError({ http: 403, message: "You do not have permission to backdate transfers" });
    }
  }
  return date;
}

async function executeTransferInTransaction(
  tx,
  {
    productId,
    quantity,
    fromBr,
    fromWh,
    toBr,
    toWh,
    hasFromBr,
    hasFromWh,
    hasToBr,
    hasToWh,
    note,
    transferredById,
    createdAt,
    batchId,
  }
) {
  const pid = parseInt(productId, 10);
  const qty = parseInt(quantity, 10);
  if (!Number.isFinite(pid) || pid <= 0) {
    throw new ClientTransferError({ message: "productId is required" });
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new ClientTransferError({ message: "quantity must be a positive integer" });
  }

  const product = await tx.product.findUnique({ where: { id: pid } });
  if (!product) throw new ClientTransferError({ http: 404, message: "Product not found" });
  if (!product.isActive) {
    throw new ClientTransferError({ message: `Cannot transfer inactive product: ${product.name}` });
  }

  const transferCostPrice = product.costPrice || 0;
  const transferUnitPrice = product.price || 0;
  const transferTotalValue = transferCostPrice * qty;

  if (hasFromWh) {
    const wi = await tx.warehouseInventory.findUnique({
      where: { warehouseId_productId: { warehouseId: fromWh, productId: pid } },
    });
    const available = wi?.quantity ?? 0;
    if (!wi || wi.quantity < qty) {
      throw new ClientTransferError({
        message: `Insufficient warehouse stock for ${product.name}. Available: ${available}.`,
      });
    }
    await tx.warehouseInventory.update({
      where: { warehouseId_productId: { warehouseId: fromWh, productId: pid } },
      data: { quantity: { decrement: qty } },
    });
  } else {
    const branchId = fromBr;
    let bi = await tx.branchInventory.findUnique({
      where: { branchId_productId: { branchId, productId: pid } },
    });
    if (!bi) {
      const globalInv = await tx.inventory.findUnique({ where: { productId: pid } });
      if (!globalInv || globalInv.quantity < qty) {
        throw new ClientTransferError({
          message: `Insufficient stock for ${product.name} at the source branch.`,
        });
      }
      bi = await tx.branchInventory.create({
        data: { branchId, productId: pid, quantity: globalInv.quantity },
      });
    }
    if (bi.quantity < qty) {
      throw new ClientTransferError({
        message: `Insufficient branch stock for ${product.name}. Available: ${bi.quantity}.`,
      });
    }
    await tx.branchInventory.update({
      where: { branchId_productId: { branchId, productId: pid } },
      data: { quantity: { decrement: qty } },
    });
  }

  if (hasToWh) {
    await tx.warehouseInventory.upsert({
      where: {
        warehouseId_productId: { warehouseId: toWh, productId: pid },
      },
      update: { quantity: { increment: qty } },
      create: { warehouseId: toWh, productId: pid, quantity: qty },
    });
  } else {
    await tx.branchInventory.upsert({
      where: { branchId_productId: { branchId: toBr, productId: pid } },
      update: { quantity: { increment: qty } },
      create: { branchId: toBr, productId: pid, quantity: qty },
    });
    await tx.product
      .update({
        where: { id: pid },
        data: { branches: { connect: { id: toBr } } },
      })
      .catch(() => {});
  }

  return tx.stockTransfer.create({
    data: {
      productId: pid,
      quantity: qty,
      costPrice: transferCostPrice,
      unitPrice: transferUnitPrice,
      totalValue: transferTotalValue,
      fromBranchId: hasFromBr ? fromBr : null,
      fromWarehouseId: hasFromWh ? fromWh : null,
      toBranchId: hasToBr ? toBr : null,
      toWarehouseId: hasToWh ? toWh : null,
      transferredById,
      note,
      batchId: batchId ?? null,
      ...(createdAt ? { createdAt } : {}),
    },
    include: transferInclude,
  });
}

function sourceOf(t) {
  return t.fromWarehouseId
    ? { kind: "warehouse", id: t.fromWarehouseId }
    : { kind: "branch", id: t.fromBranchId };
}

function destinationOf(t) {
  return t.toWarehouseId
    ? { kind: "warehouse", id: t.toWarehouseId }
    : { kind: "branch", id: t.toBranchId };
}

async function stockAt(tx, loc, productId) {
  const row =
    loc.kind === "warehouse"
      ? await tx.warehouseInventory.findUnique({
          where: { warehouseId_productId: { warehouseId: loc.id, productId } },
        })
      : await tx.branchInventory.findUnique({
          where: { branchId_productId: { branchId: loc.id, productId } },
        });
  return row?.quantity ?? 0;
}

async function changeStock(tx, loc, productId, delta) {
  if (loc.kind === "warehouse") {
    await tx.warehouseInventory.upsert({
      where: { warehouseId_productId: { warehouseId: loc.id, productId } },
      update: { quantity: { increment: delta } },
      create: { warehouseId: loc.id, productId, quantity: delta },
    });
  } else {
    await tx.branchInventory.upsert({
      where: { branchId_productId: { branchId: loc.id, productId } },
      update: { quantity: { increment: delta } },
      create: { branchId: loc.id, productId, quantity: delta },
    });
  }
}

/**
 * Change how many units a recorded transfer moved. Only the difference moves:
 * a bigger quantity takes more from the source, a smaller one sends the extra
 * back from the destination. Either side must still hold the stock.
 */
async function changeTransferQuantity(tx, transfer, newQty) {
  const delta = newQty - transfer.quantity;
  if (delta === 0) return;
  const name = transfer.product?.name || `product #${transfer.productId}`;

  if (delta > 0) {
    const available = await stockAt(tx, sourceOf(transfer), transfer.productId);
    if (available < delta) {
      throw new ClientTransferError({
        message: `Not enough stock at the source to raise ${name} by ${delta}. Available: ${available}.`,
      });
    }
  } else {
    const atDest = await stockAt(tx, destinationOf(transfer), transfer.productId);
    if (atDest < -delta) {
      throw new ClientTransferError({
        message: `Cannot lower ${name} by ${-delta}: only ${atDest} left at the destination.`,
      });
    }
  }

  await changeStock(tx, sourceOf(transfer), transfer.productId, -delta);
  await changeStock(tx, destinationOf(transfer), transfer.productId, delta);
}

router.post("/", checkPermission("transfers.create"), async (req, res) => {
  try {
    const locations = parseTransferLocations(req.body);
    const createdAt = await resolveTransferDate(req);
    const transfer = await prisma.$transaction(
      async (tx) =>
        executeTransferInTransaction(tx, {
          productId: req.body.productId,
          quantity: req.body.quantity,
          ...locations,
          note: req.body.note || null,
          transferredById: req.user.id,
          createdAt,
        }),
      transactionOptions
    );

    res.status(201).json(transfer);

    logAudit(req, {
      action: "CREATE_TRANSFER",
      entity: "StockTransfer",
      entityId: transfer.id,
      details: {
        productId: transfer.productId,
        quantity: transfer.quantity,
        fromBranchId: transfer.fromBranchId,
        fromWarehouseId: transfer.fromWarehouseId,
        toBranchId: transfer.toBranchId,
        toWarehouseId: transfer.toWarehouseId,
        ...(createdAt ? { backdatedTo: createdAt.toISOString() } : {}),
      },
      branchId: transfer.toBranchId || transfer.fromBranchId || null,
    });
  } catch (err) {
    if (err instanceof ClientTransferError) {
      return res.status(err.http ?? 400).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: "Transfer failed" });
  }
});

router.post("/bulk", checkPermission("transfers.create"), async (req, res) => {
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  if (!lines.length) {
    return res.status(400).json({ error: "lines must be a non-empty array" });
  }

  try {
    const locations = parseTransferLocations(req.body);
    const note = req.body.note != null ? String(req.body.note).trim() || null : null;
    const createdAt = await resolveTransferDate(req);

    const transfers = await prisma.$transaction(
      async (tx) => {
        // Several products in one save are one transfer; a single line needs no batch.
        const batch =
          lines.length > 1
            ? await tx.stockTransferBatch.create({ data: { transferredById: req.user.id } })
            : null;
        const created = [];
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const lineNum = i + 1;
          const pid = parseInt(line?.productId, 10);
          const qty = parseInt(line?.quantity, 10);
          if (!Number.isFinite(pid) || pid <= 0) {
            throw new ClientTransferError({ message: `Line ${lineNum}: product is required` });
          }
          if (!Number.isFinite(qty) || qty <= 0) {
            throw new ClientTransferError({
              message: `Line ${lineNum}: quantity must be a positive integer`,
            });
          }
          // eslint-disable-next-line no-await-in-loop
          created.push(
            await executeTransferInTransaction(tx, {
              productId: pid,
              quantity: qty,
              ...locations,
              note,
              transferredById: req.user.id,
              createdAt,
              batchId: batch?.id,
            })
          );
        }
        return created;
      },
      transactionOptions
    );

    res.status(201).json({ created: transfers.length, batchId: transfers[0]?.batchId ?? null, transfers });

    logAudit(req, {
      action: "BULK_TRANSFER",
      entity: "StockTransfer",
      details: {
        batchId: transfers[0]?.batchId ?? null,
        count: transfers.length,
        fromBranchId: locations.fromBr,
        fromWarehouseId: locations.fromWh,
        toBranchId: locations.toBr,
        toWarehouseId: locations.toWh,
        ...(createdAt ? { backdatedTo: createdAt.toISOString() } : {}),
      },
      branchId: locations.toBr || locations.fromBr || null,
    });
  } catch (err) {
    if (err instanceof ClientTransferError) {
      return res.status(err.http ?? 400).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: "Bulk transfer failed" });
  }
});

/**
 * Edit recorded transfers in one go (a single transfer or every line of a
 * multi-product one). Body: { lines: [{ id, quantity }], note?, transferDate? }.
 * `note` and `transferDate` apply to every listed line; a date needs
 * "transfers.backdate". Stock follows the quantity change; all or nothing.
 */
router.patch("/bulk-edit", checkPermission("transfers.edit"), async (req, res) => {
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  if (!lines.length) {
    return res.status(400).json({ error: "lines must be a non-empty array" });
  }

  try {
    const createdAt = await resolveTransferDate(req);
    const hasNote = req.body.note !== undefined;
    const note = hasNote ? String(req.body.note ?? "").trim() || null : undefined;

    const updated = await prisma.$transaction(
      async (tx) => {
        const out = [];
        for (const line of lines) {
          const id = parseInt(line?.id, 10);
          if (!Number.isFinite(id) || id <= 0) {
            throw new ClientTransferError({ message: "Each line needs a transfer id" });
          }
          const transfer = await tx.stockTransfer.findUnique({
            where: { id },
            include: { product: { select: { name: true } } },
          });
          if (!transfer) throw new ClientTransferError({ http: 404, message: `Transfer #${id} not found` });

          const data = {};
          if (line.quantity !== undefined && line.quantity !== "") {
            const qty = parseInt(line.quantity, 10);
            if (!Number.isFinite(qty) || qty <= 0) {
              throw new ClientTransferError({
                message: `${transfer.product?.name || `Transfer #${id}`}: quantity must be a positive integer`,
              });
            }
            await changeTransferQuantity(tx, transfer, qty);
            data.quantity = qty;
            data.totalValue = (transfer.costPrice || 0) * qty;
          }
          if (hasNote) data.note = note;
          if (createdAt) data.createdAt = createdAt;

          // eslint-disable-next-line no-await-in-loop
          out.push(
            Object.keys(data).length
              ? await tx.stockTransfer.update({ where: { id }, data, include: transferInclude })
              : transfer
          );
          out[out.length - 1].previousQuantity = transfer.quantity;
        }
        return out;
      },
      transactionOptions
    );

    res.json({ updated: updated.length });

    logAudit(req, {
      action: "EDIT_TRANSFER",
      entity: "StockTransfer",
      entityId: updated.map((t) => t.id).join(","),
      details: {
        lines: updated.map((t) => ({ id: t.id, from: t.previousQuantity, to: t.quantity })),
        ...(hasNote ? { note } : {}),
        ...(createdAt ? { backdatedTo: createdAt.toISOString() } : {}),
      },
      branchId: updated[0]?.toBranchId || updated[0]?.fromBranchId || null,
    });
  } catch (err) {
    if (err instanceof ClientTransferError) {
      return res.status(err.http ?? 400).json({ error: err.message });
    }
    console.error("[PATCH /transfers/bulk-edit]", err);
    res.status(500).json({ error: "Could not update transfer" });
  }
});

router.get("/", checkPermission("transfers.view"), async (req, res) => {
  try {
    const transfers = await prisma.stockTransfer.findMany({
      where: resolveTransferWhere(req),
      include: transferInclude,
      orderBy: { createdAt: "desc" },
    });
    res.json(transfers);
  } catch {
    res.status(500).json({ error: "Could not fetch transfers" });
  }
});

router.delete("/:id", checkPermission("transfers.delete"), async (req, res) => {
  try {
    const transfer = await prisma.stockTransfer.findUnique({
      where: { id: parseInt(req.params.id, 10) },
    });
    if (!transfer) return res.status(404).json({ error: "Transfer not found" });

    await prisma.$transaction(
      async (tx) => {
        const pid = transfer.productId;
        const qty = transfer.quantity;

        // Put stock back where it came from (reverse source decrement)
        if (transfer.fromWarehouseId) {
          await tx.warehouseInventory.upsert({
            where: {
              warehouseId_productId: { warehouseId: transfer.fromWarehouseId, productId: pid },
            },
            update: { quantity: { increment: qty } },
            create: { warehouseId: transfer.fromWarehouseId, productId: pid, quantity: qty },
          });
        }
        if (transfer.fromBranchId) {
          await tx.branchInventory.upsert({
            where: {
              branchId_productId: { branchId: transfer.fromBranchId, productId: pid },
            },
            update: { quantity: { increment: qty } },
            create: { branchId: transfer.fromBranchId, productId: pid, quantity: qty },
          });
        }

        // Remove goods that landed at destination (reverse destination increment)
        if (transfer.toWarehouseId) {
          const destWi = await tx.warehouseInventory.findUnique({
            where: {
              warehouseId_productId: { warehouseId: transfer.toWarehouseId, productId: pid },
            },
          });
          if (destWi) {
            const newQty = Math.max(0, destWi.quantity - qty);
            await tx.warehouseInventory.update({
              where: {
                warehouseId_productId: { warehouseId: transfer.toWarehouseId, productId: pid },
              },
              data: { quantity: newQty },
            });
          }
        }
        if (transfer.toBranchId) {
          const destInv = await tx.branchInventory.findUnique({
            where: {
              branchId_productId: { branchId: transfer.toBranchId, productId: pid },
            },
          });
          if (destInv) {
            const newQty = Math.max(0, destInv.quantity - qty);
            await tx.branchInventory.update({
              where: {
                branchId_productId: { branchId: transfer.toBranchId, productId: pid },
              },
              data: { quantity: newQty },
            });
          }
        }

        await tx.stockTransfer.delete({ where: { id: transfer.id } });
      },
      transactionOptions
    );

    logAudit(req, {
      action: "DELETE_TRANSFER",
      entity: "StockTransfer",
      entityId: transfer.id,
      details: `Transfer #${transfer.id} (qty: ${transfer.quantity}) deleted and inventory reversed`,
      branchId: transfer.toBranchId || transfer.fromBranchId || null,
    });

    res.json({ message: "Transfer deleted and inventory reversed" });
  } catch (err) {
    console.error("[DELETE /transfers/:id]", err.message);
    res.status(500).json({ error: "Could not delete transfer" });
  }
});

module.exports = router;
