const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { getUserBranchIds } = require("../utils/branchScope");
const { logAudit } = require("../utils/auditLogger");

const router = express.Router();
router.use(authenticate);

// GET is accessible to ADMIN, BRANCH_MANAGER, and MANAGER (needed for transfers, registers, reports)
router.get("/", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), async (req, res) => {
  try {
    const where = {};
    if (req.query.assignedOnly === "true" && req.user.role !== "ADMIN") {
      const allowed = getUserBranchIds(req.user);
      where.id = { in: allowed.length ? allowed : [-1] };
    }
    const branches = await prisma.branch.findMany({ where, orderBy: { name: "asc" } });
    res.json(branches);
  } catch {
    res.status(500).json({ error: "Could not fetch branches" });
  }
});

router.post("/", authorize("ADMIN"), checkPermission("branches.create"), async (req, res) => {
  const { name, location, phone } = req.body;
  if (!name) return res.status(400).json({ error: "Branch name is required" });
  try {
    const branch = await prisma.branch.create({ data: { name, location, phone, createdById: req.user.id } });
    logAudit(req, {
      action: "CREATE_BRANCH",
      entity: "Branch",
      entityId: branch.id,
      details: { name: branch.name, location: branch.location, phone: branch.phone },
      branchId: branch.id,
    });
    res.status(201).json(branch);
  } catch {
    res.status(500).json({ error: "Could not create branch" });
  }
});

router.put("/:id", authorize("ADMIN"), checkPermission("branches.edit"), async (req, res) => {
  const { name, location, phone, isActive } = req.body;
  const id = parseInt(req.params.id, 10);
  try {
    const branch = await prisma.branch.update({
      where: { id },
      data: { name, location, phone, isActive },
    });
    logAudit(req, {
      action: "UPDATE_BRANCH",
      entity: "Branch",
      entityId: id,
      details: { name: branch.name, location: branch.location, phone: branch.phone, isActive: branch.isActive },
      branchId: id,
    });
    res.json(branch);
  } catch {
    res.status(500).json({ error: "Could not update branch" });
  }
});

router.delete("/:id", authorize("ADMIN"), checkPermission("branches.deactivate"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const branch = await prisma.branch.update({ where: { id }, data: { isActive: false } });
    logAudit(req, {
      action: "DEACTIVATE_BRANCH",
      entity: "Branch",
      entityId: id,
      details: `Branch ${branch.name} deactivated`,
      branchId: id,
    });
    res.json({ message: "Branch deactivated" });
  } catch {
    res.status(500).json({ error: "Could not deactivate branch" });
  }
});

module.exports = router;
