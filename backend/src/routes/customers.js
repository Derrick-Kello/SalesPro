// Customer management - register customers and track their purchase history.

const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");
const { getUserBranchIds, isBranchAccessible, resolveBranchWhere } = require("../utils/branchScope");
const { searchConditions, contains } = require("../utils/search");

const router = express.Router();

router.use(authenticate);

const BRANCH_SELECT = { select: { id: true, name: true } };

/**
 * The branch a new or edited customer is linked to. Users with a single
 * branch get it by default; everyone else has to pick one they can access.
 * Returns { branchId } or { error, status }.
 */
function resolveCustomerBranch(req, raw, { required }) {
  if (raw === undefined || raw === null || raw === "") {
    if (!required) return { branchId: undefined };
    const own = getUserBranchIds(req.user);
    if (req.user.role !== "ADMIN" && own.length === 1) return { branchId: own[0] };
    return { status: 400, error: "Choose the branch this customer belongs to" };
  }
  const branchId = parseInt(raw, 10);
  if (Number.isNaN(branchId)) return { status: 400, error: "Invalid branch" };
  if (!isBranchAccessible(req.user, branchId)) {
    return { status: 403, error: "You cannot add customers to that branch" };
  }
  return { branchId };
}

// Branch staff only see customers registered at one of their branches.
// Customers with no branch predate branch linking and are visible to admins only.
function canSeeCustomer(user, customer) {
  if (user.role === "ADMIN") return true;
  return customer.branchId != null && isBranchAccessible(user, customer.branchId);
}

const blankToNull = (v) => (typeof v === "string" && v.trim() === "" ? null : v);

// Get customers in the user's branches (admins: all, or one via ?branchId=)
router.get("/", async (req, res) => {
  try {
    const { search } = req.query;

    const searchAnd = searchConditions(search, (word) => [
      { name: contains(word) },
      { phone: contains(word) },
      { email: contains(word) },
      { branch: { name: contains(word) } },
    ]);

    const customers = await prisma.customer.findMany({
      where: { ...resolveBranchWhere(req), ...(searchAnd.length ? { AND: searchAnd } : {}) },
      include: { branch: BRANCH_SELECT },
      orderBy: { name: "asc" },
    });
    res.json(customers);
  } catch (err) {
    res.status(500).json({ error: "Could not fetch customers" });
  }
});

// Branches the signed-in user can link a customer to. /branches is closed to
// cashiers, so the customer forms read this instead.
router.get("/branches", async (req, res) => {
  try {
    const where = { isActive: true };
    if (req.user.role !== "ADMIN") {
      const own = getUserBranchIds(req.user);
      where.id = { in: own.length ? own : [-1] };
    }
    const branches = await prisma.branch.findMany({ where, ...BRANCH_SELECT, orderBy: { name: "asc" } });
    res.json(branches);
  } catch (err) {
    res.status(500).json({ error: "Could not fetch branches" });
  }
});

// Get a single customer with their full purchase history
router.get("/:id", async (req, res) => {
  try {
    const customer = await prisma.customer.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        branch: BRANCH_SELECT,
        sales: {
          include: { payment: true, saleItems: { include: { product: true } } },
          orderBy: { createdAt: "desc" },
          take: 20,
        },
      },
    });
    if (!customer || !canSeeCustomer(req.user, customer)) {
      return res.status(404).json({ error: "Customer not found" });
    }
    res.json(customer);
  } catch (err) {
    res.status(500).json({ error: "Could not fetch customer" });
  }
});

// Register a new customer
// Email is no longer collected by the POS, but is still accepted for callers that send it.
router.post("/", checkPermission("customers.create"), async (req, res) => {
  const { name, phone, email, address } = req.body;

  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: "Customer name is required" });
  }

  const branch = resolveCustomerBranch(req, req.body.branchId, { required: true });
  if (branch.error) return res.status(branch.status).json({ error: branch.error });

  try {
    const customer = await prisma.customer.create({
      data: {
        name: String(name).trim(),
        phone: blankToNull(phone),
        email: blankToNull(email),
        address: blankToNull(address),
        branchId: branch.branchId,
        createdById: req.user.id,
      },
      include: { branch: BRANCH_SELECT },
    });
    logAudit(req, {
      action: "CREATE_CUSTOMER",
      entity: "Customer",
      entityId: customer.id,
      details: { name: customer.name, phone: customer.phone, branch: customer.branch?.name },
      branchId: customer.branchId,
    });
    res.status(201).json(customer);
  } catch (err) {
    if (err.code === "P2002") {
      return res.status(409).json({ error: "A customer with that phone already exists" });
    }
    res.status(500).json({ error: "Could not register customer" });
  }
});

// Update customer details
router.put("/:id", checkPermission("customers.edit"), async (req, res) => {
  const { name, phone, email, address } = req.body;
  const id = parseInt(req.params.id);

  const branch = resolveCustomerBranch(req, req.body.branchId, { required: false });
  if (branch.error) return res.status(branch.status).json({ error: branch.error });

  try {
    const existing = await prisma.customer.findUnique({ where: { id }, select: { branchId: true } });
    if (!existing || !canSeeCustomer(req.user, existing)) {
      return res.status(404).json({ error: "Customer not found" });
    }

    const customer = await prisma.customer.update({
      where: { id },
      data: {
        name,
        phone: blankToNull(phone),
        email: blankToNull(email),
        address: blankToNull(address),
        branchId: branch.branchId,
      },
      include: { branch: BRANCH_SELECT },
    });
    logAudit(req, {
      action: "UPDATE_CUSTOMER",
      entity: "Customer",
      entityId: id,
      details: { name: customer.name, phone: customer.phone, branch: customer.branch?.name },
      branchId: customer.branchId,
    });
    res.json(customer);
  } catch (err) {
    if (err.code === "P2002") {
      return res.status(409).json({ error: "A customer with that phone already exists" });
    }
    res.status(500).json({ error: "Could not update customer" });
  }
});

router.delete("/:id", authorize("ADMIN"), checkPermission("customers.delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const existing = await prisma.customer.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Customer not found" });

    await prisma.customer.delete({ where: { id } });
    logAudit(req, {
      action: "DELETE_CUSTOMER",
      entity: "Customer",
      entityId: id,
      details: `Customer #${id} (${existing.name}) deleted`,
    });
    res.json({ message: "Customer deleted" });
  } catch (err) {
    res.status(500).json({ error: "Could not delete customer" });
  }
});

module.exports = router;
