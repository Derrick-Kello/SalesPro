const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");

const router = express.Router();
router.use(authenticate);

router.get("/", async (req, res) => {
  try {
    const suppliers = await prisma.supplier.findMany({ where: { isActive: true }, orderBy: { name: "asc" } });
    res.json(suppliers);
  } catch {
    res.status(500).json({ error: "Could not fetch suppliers" });
  }
});

router.post("/", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("suppliers.create"), async (req, res) => {
  const { name, phone, email, address, company } = req.body;
  if (!name) return res.status(400).json({ error: "Name is required" });
  try {
    const supplier = await prisma.supplier.create({
      data: { name, phone, email, address, company, createdById: req.user.id },
    });
    logAudit(req, {
      action: "CREATE_SUPPLIER",
      entity: "Supplier",
      entityId: supplier.id,
      details: { name: supplier.name, company: supplier.company, phone: supplier.phone },
    });
    res.status(201).json(supplier);
  } catch {
    res.status(500).json({ error: "Could not create supplier" });
  }
});

router.put("/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("suppliers.edit"), async (req, res) => {
  const { name, phone, email, address, company } = req.body;
  const id = parseInt(req.params.id, 10);
  try {
    const supplier = await prisma.supplier.update({
      where: { id },
      data: { name, phone, email, address, company },
    });
    logAudit(req, {
      action: "UPDATE_SUPPLIER",
      entity: "Supplier",
      entityId: id,
      details: { name: supplier.name, company: supplier.company, phone: supplier.phone },
    });
    res.json(supplier);
  } catch {
    res.status(500).json({ error: "Could not update supplier" });
  }
});

router.delete("/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("suppliers.delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const existing = await prisma.supplier.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Supplier not found" });

    await prisma.supplier.update({ where: { id }, data: { isActive: false } });
    logAudit(req, {
      action: "DELETE_SUPPLIER",
      entity: "Supplier",
      entityId: id,
      details: `Supplier #${id} (${existing.name}) deactivated`,
    });
    res.json({ message: "Supplier removed" });
  } catch {
    res.status(500).json({ error: "Could not remove supplier" });
  }
});

module.exports = router;
