const express = require("express");
const prisma = require("../prisma/client");
const transactionOptions = require("../prisma/transactionOptions");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");
const { resolveTransferWhere } = require("../utils/branchScope");
const { notify, recipientsFor } = require("../utils/notify");
const receipt = require("../utils/transferReceipt");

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
  toWarehouse: { select: { name: true, branchId: true } },
  transferredBy: { select: { fullName: true } },
  receivedBy: { select: { fullName: true } },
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

/**
 * Whether a new transfer to these locations waits for the receiving branch.
 * Returns the receivers too, so they can be told about it.
 */
async function resolveReceipt({ toBr, toWh, hasToBr }) {
  let branchId = hasToBr ? toBr : null;
  if (!hasToBr) {
    const wh = await prisma.warehouse.findUnique({ where: { id: toWh }, select: { branchId: true } });
    branchId = wh?.branchId ?? null;
  }
  const receivers = await receipt.receiversForBranch(prisma, branchId);
  return { pending: receivers.length > 0, receivers };
}

function placeName(t, side) {
  const wh = side === "from" ? t.fromWarehouse : t.toWarehouse;
  const br = side === "from" ? t.fromBranch : t.toBranch;
  return wh?.name ? `${wh.name} (warehouse)` : br?.name || "another location";
}

/** Tell the receivers a transfer is waiting for them. Never throws. */
function announcePending(transfers, receivers) {
  const first = transfers[0];
  if (!first || !receivers.length) return;
  const units = transfers.reduce((sum, t) => sum + t.quantity, 0);
  const what = transfers.length > 1 ? `${transfers.length} products (${units} units)` : `${units} units`;
  notify(receivers, {
    type: "TRANSFER_PENDING",
    title: `Transfer from ${placeName(first, "from")} is waiting for you`,
    body: `${what} sent by ${first.transferredBy?.fullName || "a colleague"}. Tick off what arrived to add it to ${placeName(first, "to")}.`,
    link: "transfers",
    dedupeKey: `transfer-pending:${first.batchId ? `b${first.batchId}` : `t${first.id}`}`,
  }).catch((err) => console.error("[transfer notify]", err.message));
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
    pending = false,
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

  // A pending transfer reaches the destination only when the receiver confirms it.
  if (!pending) {
    await addToDestination(tx, { toBranchId: hasToBr ? toBr : null, toWarehouseId: hasToWh ? toWh : null }, pid, qty);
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
      status: pending ? receipt.PENDING : receipt.RECEIVED,
      ...(createdAt ? { createdAt } : {}),
    },
    include: transferInclude,
  });
}

/** Put `qty` units into the destination's stock and list the product there. */
async function addToDestination(tx, { toBranchId, toWarehouseId }, productId, qty) {
  if (qty <= 0) return;
  if (toWarehouseId) {
    await tx.warehouseInventory.upsert({
      where: { warehouseId_productId: { warehouseId: toWarehouseId, productId } },
      update: { quantity: { increment: qty } },
      create: { warehouseId: toWarehouseId, productId, quantity: qty },
    });
    return;
  }
  await tx.branchInventory.upsert({
    where: { branchId_productId: { branchId: toBranchId, productId } },
    update: { quantity: { increment: qty } },
    create: { branchId: toBranchId, productId, quantity: qty },
  });
  await tx.product
    .update({
      where: { id: productId },
      data: { branches: { connect: { id: toBranchId } } },
    })
    .catch(() => {});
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
 *
 * A pending transfer has nothing at the destination yet, so only the source
 * changes. A transfer someone has confirmed is locked: its counts are what the
 * receiver signed off, so a correction means deleting it and sending again.
 */
async function changeTransferQuantity(tx, transfer, newQty) {
  const delta = newQty - transfer.quantity;
  if (delta === 0) return;
  const name = transfer.product?.name || `product #${transfer.productId}`;

  if (transfer.receivedById != null) {
    throw new ClientTransferError({
      message: `${name} was already confirmed by the receiving branch. Delete the transfer and send it again to change the quantity.`,
    });
  }

  if (transfer.status === receipt.PENDING) {
    if (delta > 0) {
      const available = await stockAt(tx, sourceOf(transfer), transfer.productId);
      if (available < delta) {
        throw new ClientTransferError({
          message: `Not enough stock at the source to raise ${name} by ${delta}. Available: ${available}.`,
        });
      }
    }
    await changeStock(tx, sourceOf(transfer), transfer.productId, -delta);
    return;
  }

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
    const { pending, receivers } = await resolveReceipt(locations);
    const transfer = await prisma.$transaction(
      async (tx) =>
        executeTransferInTransaction(tx, {
          productId: req.body.productId,
          quantity: req.body.quantity,
          ...locations,
          note: req.body.note || null,
          transferredById: req.user.id,
          createdAt,
          pending,
        }),
      transactionOptions
    );

    res.status(201).json(transfer);
    if (pending) announcePending([transfer], receivers);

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
        status: transfer.status,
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
    const { pending, receivers } = await resolveReceipt(locations);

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
              pending,
            })
          );
        }
        return created;
      },
      transactionOptions
    );

    res.status(201).json({
      created: transfers.length,
      batchId: transfers[0]?.batchId ?? null,
      status: pending ? receipt.PENDING : receipt.RECEIVED,
      transfers,
    });
    if (pending) announcePending(transfers, receivers);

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
        status: pending ? receipt.PENDING : receipt.RECEIVED,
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
 * multi-product one). Body: { lines: [{ id, quantity }], note?, transferDate?,
 * fromBranchId | fromWarehouseId, toBranchId | toWarehouseId }.
 * `note`, `transferDate` and the locations apply to every listed line; a date needs
 * "transfers.backdate". Stock follows quantity and location changes; all or nothing.
 */
/**
 * Point a recorded transfer at a different source and/or destination (branch or warehouse) and move
 * the stock to match: the units go back to the old source and come out of the new one; if they had
 * already arrived, they leave the old destination for the new one. A pending transfer has nothing at
 * its destination yet, so only the record changes there. A transfer the receiver confirmed is locked,
 * like its quantity. Returns the fields to save, or null when nothing moved.
 */
async function relocateTransfer(tx, transfer, loc) {
  const name = transfer.product?.name || `product #${transfer.productId}`;
  const pid = transfer.productId;
  const qty = transfer.quantity;
  const same = (a, b) => a.kind === b.kind && a.id === b.id;
  const oldFrom = sourceOf(transfer);
  const oldTo = destinationOf(transfer);
  const newFrom = loc.hasFromWh ? { kind: "warehouse", id: loc.fromWh } : { kind: "branch", id: loc.fromBr };
  const newTo = loc.hasToWh ? { kind: "warehouse", id: loc.toWh } : { kind: "branch", id: loc.toBr };
  if (same(oldFrom, newFrom) && same(oldTo, newTo)) return null;

  if (transfer.receivedById != null) {
    throw new ClientTransferError({
      message: `${name} was already confirmed by the receiving branch. Delete the transfer and send it again to change where it went.`,
    });
  }

  if (!same(oldFrom, newFrom)) {
    await changeStock(tx, oldFrom, pid, qty); // back to where it really came from first
    const available = await stockAt(tx, newFrom, pid);
    if (available < qty) {
      throw new ClientTransferError({
        message: `Not enough stock of ${name} at the new source. Needed: ${qty}, available: ${available}.`,
      });
    }
    await changeStock(tx, newFrom, pid, -qty);
  }

  if (!same(oldTo, newTo) && transfer.status !== receipt.PENDING) {
    const held = await stockAt(tx, oldTo, pid);
    if (held < qty) {
      throw new ClientTransferError({
        message: `${name}: the old destination now holds only ${held} of the ${qty} transferred, so the transfer can't be moved. Adjust its stock first.`,
      });
    }
    await changeStock(tx, oldTo, pid, -qty);
    await addToDestination(
      tx,
      { toBranchId: newTo.kind === "branch" ? newTo.id : null, toWarehouseId: newTo.kind === "warehouse" ? newTo.id : null },
      pid,
      qty
    );
  }

  return {
    fromBranchId: loc.hasFromBr ? loc.fromBr : null,
    fromWarehouseId: loc.hasFromWh ? loc.fromWh : null,
    toBranchId: loc.hasToBr ? loc.toBr : null,
    toWarehouseId: loc.hasToWh ? loc.toWh : null,
  };
}

router.patch("/bulk-edit", checkPermission("transfers.edit"), async (req, res) => {
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  if (!lines.length) {
    return res.status(400).json({ error: "lines must be a non-empty array" });
  }

  try {
    const createdAt = await resolveTransferDate(req);
    const LOCATION_KEYS = ["fromBranchId", "fromWarehouseId", "toBranchId", "toWarehouseId"];
    const locations = LOCATION_KEYS.some((k) => req.body[k] !== undefined) ? parseTransferLocations(req.body) : null;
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
          if (locations) {
            // after any quantity change, so the new quantity is what moves
            const moved = await relocateTransfer(tx, { ...transfer, quantity: data.quantity ?? transfer.quantity }, locations);
            if (moved) Object.assign(data, moved);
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
          out[out.length - 1].previousPlaces = { from: sourceOf(transfer), to: destinationOf(transfer) };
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
        ...(locations
          ? {
              moved: updated.map((t) => ({
                id: t.id,
                before: t.previousPlaces,
                after: { from: sourceOf(t), to: destinationOf(t) },
              })),
            }
          : {}),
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
    const [transfers, scope] = await Promise.all([
      prisma.stockTransfer.findMany({
        where: resolveTransferWhere(req),
        include: transferInclude,
        orderBy: { createdAt: "desc" },
      }),
      receipt.receiveScopeFor(prisma, req.user),
    ]);
    res.json(
      transfers.map((t) => ({
        ...t,
        receivedQty: receipt.receivedQty(t),
        missingQty: receipt.missingQty(t),
        canReceive: receipt.canReceive(scope, t),
      }))
    );
  } catch (err) {
    console.error("[GET /transfers]", err.message);
    res.status(500).json({ error: "Could not fetch transfers" });
  }
});

/**
 * Confirm what arrived on pending transfers. Body:
 * { lines: [{ id, receivedQuantity }], note? }. Each line adds the received
 * units to the destination; the rest stays on the transfer as missing. Only
 * the receiving branch's primary users, a super primary assigned to it, or an
 * admin can confirm.
 */
router.post("/receive", checkPermission("transfers.receive"), async (req, res) => {
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  if (!lines.length) {
    return res.status(400).json({ error: "lines must be a non-empty array" });
  }
  const note = req.body.note != null ? String(req.body.note).trim() || null : null;

  try {
    const scope = await receipt.receiveScopeFor(prisma, req.user);
    const receivedAt = new Date();

    const confirmed = await prisma.$transaction(
      async (tx) => {
        const out = [];
        const seen = new Set();
        for (const line of lines) {
          const id = parseInt(line?.id, 10);
          if (!Number.isFinite(id) || id <= 0) {
            throw new ClientTransferError({ message: "Each line needs a transfer id" });
          }
          if (seen.has(id)) throw new ClientTransferError({ message: `Transfer #${id} is listed twice` });
          seen.add(id);

          // eslint-disable-next-line no-await-in-loop
          const transfer = await tx.stockTransfer.findUnique({ where: { id }, include: transferInclude });
          if (!transfer) throw new ClientTransferError({ http: 404, message: `Transfer #${id} not found` });
          const name = transfer.product?.name || `Transfer #${id}`;
          if (transfer.status !== receipt.PENDING) {
            throw new ClientTransferError({ http: 409, message: `${name} has already been confirmed` });
          }
          if (!receipt.canReceive(scope, transfer)) {
            throw new ClientTransferError({
              http: 403,
              message: `${name} is going to a branch you do not confirm transfers for`,
            });
          }

          const parsed = receipt.parseReceivedQuantity(line.receivedQuantity, transfer.quantity);
          if (parsed.error) throw new ClientTransferError({ message: `${name}: received quantity ${parsed.error}` });

          // Claim the row before touching stock, so a second confirm that raced
          // this one changes nothing.
          // eslint-disable-next-line no-await-in-loop
          const { count } = await tx.stockTransfer.updateMany({
            where: { id, status: receipt.PENDING },
            data: {
              status: receipt.RECEIVED,
              receivedQuantity: parsed.value,
              receivedAt,
              receivedById: req.user.id,
              receiveNote: note,
            },
          });
          if (!count) throw new ClientTransferError({ http: 409, message: `${name} has already been confirmed` });

          // eslint-disable-next-line no-await-in-loop
          await addToDestination(tx, transfer, transfer.productId, parsed.value);
          out.push({ ...transfer, receivedQuantity: parsed.value, status: receipt.RECEIVED });
        }
        return out;
      },
      transactionOptions
    );

    const short = confirmed.filter((t) => receipt.missingQty(t) > 0);
    const missingUnits = short.reduce((sum, t) => sum + receipt.missingQty(t), 0);
    const missingValue = short.reduce((sum, t) => sum + receipt.missingQty(t) * (t.costPrice || 0), 0);

    res.json({ confirmed: confirmed.length, missingUnits, missingValue });

    const first = confirmed[0];
    logAudit(req, {
      action: "RECEIVE_TRANSFER",
      entity: "StockTransfer",
      entityId: confirmed.map((t) => t.id).join(","),
      details: {
        lines: confirmed.map((t) => ({ id: t.id, sent: t.quantity, received: t.receivedQuantity })),
        missingUnits,
        missingValue,
        ...(note ? { note } : {}),
      },
      branchId: receipt.destinationBranchId(first),
    });

    if (short.length) {
      const sentBy = [...new Set(confirmed.map((t) => t.transferredById))];
      const listed = short
        .slice(0, 3)
        .map((t) => `${t.product?.name || "item"} (${receipt.missingQty(t)} of ${t.quantity})`)
        .join(", ");
      recipientsFor("transfers.edit")
        .then((ids) =>
          notify([...new Set([...ids, ...sentBy])].filter((id) => id !== req.user.id), {
            type: "TRANSFER_SHORT",
            severity: "danger",
            title: `${missingUnits} units missing from a transfer to ${placeName(first, "to")}`,
            body: `${req.user.fullName || "The receiver"} confirmed the transfer from ${placeName(first, "from")} with items missing: ${listed}${short.length > 3 ? ` and ${short.length - 3} more` : ""}.`,
            link: "transfers",
            dedupeKey: `transfer-short:${first.batchId ? `b${first.batchId}` : `t${first.id}`}`,
          })
        )
        .catch((err) => console.error("[transfer notify]", err.message));
    }
  } catch (err) {
    if (err instanceof ClientTransferError) {
      return res.status(err.http ?? 400).json({ error: err.message });
    }
    console.error("[POST /transfers/receive]", err);
    res.status(500).json({ error: "Could not confirm the transfer" });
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

        // Remove goods that landed at destination (reverse destination increment).
        // A pending transfer never reached it; a confirmed one only got what arrived.
        const landed = receipt.receivedQty(transfer);
        if (landed > 0 && transfer.toWarehouseId) {
          const destWi = await tx.warehouseInventory.findUnique({
            where: {
              warehouseId_productId: { warehouseId: transfer.toWarehouseId, productId: pid },
            },
          });
          if (destWi) {
            const newQty = Math.max(0, destWi.quantity - landed);
            await tx.warehouseInventory.update({
              where: {
                warehouseId_productId: { warehouseId: transfer.toWarehouseId, productId: pid },
              },
              data: { quantity: newQty },
            });
          }
        }
        if (landed > 0 && transfer.toBranchId) {
          const destInv = await tx.branchInventory.findUnique({
            where: {
              branchId_productId: { branchId: transfer.toBranchId, productId: pid },
            },
          });
          if (destInv) {
            const newQty = Math.max(0, destInv.quantity - landed);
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
module.exports.relocateTransfer = relocateTransfer; // for tests
