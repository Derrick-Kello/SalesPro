const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { resolveBranchId, resolveBranchWhere, isBranchAccessible } = require("../utils/branchScope");
const { logAudit } = require("../utils/auditLogger");

const router = express.Router();
router.use(authenticate);

router.get("/", async (req, res) => {
  try {
    const where = resolveBranchWhere(req, "branchId");

    const inventory = await prisma.branchInventory.findMany({
      where,
      include: { product: true, branch: { select: { name: true } } },
      orderBy: [{ product: { name: "asc" } }, { product: { variant: "asc" } }],
    });

    const result = inventory.map((i) => ({ ...i, isLowStock: i.quantity <= i.lowStockAlert }));
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not fetch inventory" });
  }
});

router.get("/low-stock", async (req, res) => {
  try {
    const where = resolveBranchWhere(req, "branchId");
    const all = await prisma.branchInventory.findMany({ where, include: { product: true } });
    res.json(all.filter((i) => i.quantity <= i.lowStockAlert));
  } catch {
    res.status(500).json({ error: "Could not fetch low stock items" });
  }
});

router.put("/:productId/adjust", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("inventory.adjust"), async (req, res) => {
  const { quantity, supplier, branchId: bodyBranchId } = req.body;
  const productId = parseInt(req.params.productId, 10);
  let branchId = bodyBranchId ? parseInt(bodyBranchId, 10) : resolveBranchId(req);

  if (quantity === undefined) return res.status(400).json({ error: "Quantity is required" });
  if (!branchId || !isBranchAccessible(req.user, branchId)) {
    return res.status(400).json({ error: "Valid accessible branch is required" });
  }

  try {
    const updated = await prisma.branchInventory.update({
      where: { branchId_productId: { branchId, productId } },
      data: { quantity: parseInt(quantity, 10), supplier: supplier || undefined },
      include: { product: true },
    });

    logAudit(req, {
      action: "STOCK_ADJUST",
      entity: "Inventory",
      entityId: productId,
      details: `Stock for ${updated.product?.name || productId} adjusted to ${quantity}`,
      branchId,
    });

    res.json(updated);
  } catch {
    res.status(500).json({ error: "Could not adjust stock" });
  }
});

router.put("/:productId/restock", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("inventory.adjust"), async (req, res) => {
  const { addQuantity, supplier, branchId: bodyBranchId } = req.body;
  const productId = parseInt(req.params.productId, 10);
  let branchId = bodyBranchId ? parseInt(bodyBranchId, 10) : resolveBranchId(req);

  if (!addQuantity || addQuantity <= 0) return res.status(400).json({ error: "Add quantity must be positive" });
  if (!branchId || !isBranchAccessible(req.user, branchId)) {
    return res.status(400).json({ error: "Valid accessible branch is required" });
  }

  try {
    const updated = await prisma.branchInventory.update({
      where: { branchId_productId: { branchId, productId } },
      data: { quantity: { increment: parseInt(addQuantity, 10) }, supplier: supplier || undefined },
      include: { product: true },
    });

    logAudit(req, {
      action: "RESTOCK",
      entity: "Inventory",
      entityId: productId,
      details: `Restocked ${addQuantity} units of ${updated.product?.name || productId}`,
      branchId,
    });

    res.json(updated);
  } catch {
    res.status(500).json({ error: "Could not restock item" });
  }
});

router.put("/:productId/alert", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("inventory.adjust"), async (req, res) => {
  const { lowStockAlert, branchId: bodyBranchId } = req.body;
  const productId = parseInt(req.params.productId, 10);
  let branchId = bodyBranchId ? parseInt(bodyBranchId, 10) : resolveBranchId(req);

  if (lowStockAlert === undefined) return res.status(400).json({ error: "Low stock alert value is required" });
  if (!branchId || !isBranchAccessible(req.user, branchId)) {
    return res.status(400).json({ error: "Valid accessible branch is required" });
  }

  try {
    const updated = await prisma.branchInventory.update({
      where: { branchId_productId: { branchId, productId } },
      data: { lowStockAlert: parseInt(lowStockAlert, 10) },
      include: { product: true },
    });
    res.json(updated);
  } catch {
    res.status(500).json({ error: "Could not update low stock alert" });
  }
});

module.exports = router;
