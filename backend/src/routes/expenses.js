const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { resolveBranchWhere, resolveReportBranches, getUserBranchIds } = require("../utils/branchScope");
const { branchOverheadBalances } = require("../utils/branchOverhead");
const { logAudit } = require("../utils/auditLogger");
const { recheckMonth } = require("../utils/notify");

const router = express.Router();
router.use(authenticate);

// Categories
router.get("/categories", async (req, res) => {
  try {
    const cats = await prisma.expenseCategory.findMany({ orderBy: { name: "asc" } });
    res.json(cats);
  } catch {
    res.status(500).json({ error: "Could not fetch categories" });
  }
});

router.post("/categories", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("expense_categories.manage"), async (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: "Name is required" });
  try {
    const cat = await prisma.expenseCategory.create({ data: { name, createdById: req.user.id } });
    logAudit(req, {
      action: "CREATE_EXPENSE_CATEGORY",
      entity: "ExpenseCategory",
      entityId: cat.id,
      details: { name: cat.name },
    });
    res.status(201).json(cat);
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ error: "Category already exists" });
    res.status(500).json({ error: "Could not create category" });
  }
});

router.put("/categories/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("expense_categories.manage"), async (req, res) => {
  const { name } = req.body;
  const id = parseInt(req.params.id, 10);
  if (!name) return res.status(400).json({ error: "Name is required" });
  try {
    const current = await prisma.expenseCategory.findUnique({ where: { id } });
    if (!current) return res.status(404).json({ error: "Category not found" });
    if (current.isDefault && current.name !== name) {
      return res.status(400).json({ error: `${current.name} is a default category and cannot be renamed` });
    }
    const cat = await prisma.expenseCategory.update({
      where: { id },
      data: { name },
    });
    logAudit(req, {
      action: "UPDATE_EXPENSE_CATEGORY",
      entity: "ExpenseCategory",
      entityId: id,
      details: { name: cat.name },
    });
    res.json(cat);
  } catch (err) {
    if (err.code === "P2002") return res.status(409).json({ error: "Category already exists" });
    res.status(500).json({ error: "Could not update category" });
  }
});

router.delete("/categories/:id", authorize("ADMIN"), checkPermission("expense_categories.manage"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const existing = await prisma.expenseCategory.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Category not found" });
    if (existing.isDefault) {
      return res.status(400).json({ error: `${existing.name} is a default category and cannot be deleted` });
    }
    const used = await prisma.expense.count({ where: { categoryId: id } });
    if (used > 0) {
      return res.status(400).json({ error: `${existing.name} has ${used} expense(s). Move or delete them first.` });
    }

    await prisma.expenseCategory.delete({ where: { id } });
    logAudit(req, {
      action: "DELETE_EXPENSE_CATEGORY",
      entity: "ExpenseCategory",
      entityId: id,
      details: `Expense category ${id} (${existing.name}) deleted`,
    });
    res.json({ message: "Category deleted" });
  } catch {
    res.status(500).json({ error: "Could not delete category" });
  }
});

// Each branch's overhead collected from sales against the expenses it recorded.
router.get("/branch-overhead", async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const { branchIds } = resolveReportBranches(req);
    res.json(await branchOverheadBalances({ startDate, endDate, branchIds }));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not work out branch overhead" });
  }
});

// Expenses
router.get("/", async (req, res) => {
  try {
    const { startDate, endDate, categoryId } = req.query;
    const where = {};
    if (categoryId) where.categoryId = parseInt(categoryId, 10);
    Object.assign(where, resolveBranchWhere(req, "branchId"));

    if (startDate || endDate) {
      where.date = {};
      if (startDate) where.date.gte = new Date(startDate);
      if (endDate) {
        const e = new Date(endDate);
        e.setHours(23, 59, 59, 999);
        where.date.lte = e;
      }
    }
    const expenses = await prisma.expense.findMany({
      where,
      include: {
        category: true,
        branch: { select: { name: true } },
        createdBy: { select: { fullName: true, username: true } },
        salaryPayout: { select: { id: true } },
      },
      orderBy: { date: "desc" },
    });
    res.json(expenses);
  } catch {
    res.status(500).json({ error: "Could not fetch expenses" });
  }
});

router.post("/", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("expenses.create"), async (req, res) => {
  const { title, amount, categoryId, note, date, branchId: bodyBranchId } = req.body;
  if (!title || !amount || !categoryId) return res.status(400).json({ error: "Title, amount and category are required" });

  const userBranchIds = getUserBranchIds(req.user);
  let branchId = req.user.branchId ?? (userBranchIds[0] || null);
  if (bodyBranchId != null) {
    const b = parseInt(bodyBranchId, 10);
    if (!Number.isNaN(b) && (req.user.role === "ADMIN" || userBranchIds.includes(b))) {
      branchId = b;
    }
  }

  try {
    const expense = await prisma.expense.create({
      data: {
        title,
        amount: parseFloat(amount),
        categoryId: parseInt(categoryId, 10),
        note,
        date: date ? new Date(date) : new Date(),
        branchId,
        createdById: req.user.id,
      },
      include: {
        category: true,
        branch: { select: { name: true } },
      },
    });

    logAudit(req, {
      action: "CREATE_EXPENSE",
      entity: "Expense",
      entityId: expense.id,
      details: { title, amount: expense.amount, categoryId: expense.categoryId, branchId },
      branchId,
    });
    recheckMonth(expense.date);

    res.status(201).json(expense);
  } catch {
    res.status(500).json({ error: "Could not create expense" });
  }
});

router.put("/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("expenses.edit"), async (req, res) => {
  const { title, amount, categoryId, note, date, branchId: bodyBranchId } = req.body;
  const id = parseInt(req.params.id, 10);
  try {
    const before = await prisma.expense.findUnique({ where: { id }, include: { salaryPayout: { select: { id: true } } } });
    if (!before) return res.status(404).json({ error: "Expense not found" });
    if (before.salaryPayout) {
      return res.status(400).json({ error: "This expense was posted by a salary payment. Change it under Salaries → Payouts." });
    }

    // Moving an expense to another branch: same rule as creating one there.
    let branchId;
    if (bodyBranchId != null && bodyBranchId !== "") {
      branchId = parseInt(bodyBranchId, 10);
      const allowed = req.user.role === "ADMIN" || getUserBranchIds(req.user).includes(branchId);
      if (Number.isNaN(branchId) || !allowed) {
        return res.status(403).json({ error: "You can only move expenses to a branch you are assigned to" });
      }
      const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { id: true } });
      if (!branch) return res.status(400).json({ error: "Branch not found" });
    }
    const expense = await prisma.expense.update({
      where: { id },
      data: {
        title,
        amount: amount ? parseFloat(amount) : undefined,
        categoryId: categoryId ? parseInt(categoryId, 10) : undefined,
        note,
        date: date ? new Date(date) : undefined,
        branchId,
      },
      include: {
        category: true,
        branch: { select: { name: true } },
      },
    });

    logAudit(req, {
      action: "UPDATE_EXPENSE",
      entity: "Expense",
      entityId: id,
      details: {
        title: expense.title,
        amount: expense.amount,
        categoryId: expense.categoryId,
        ...(expense.branchId !== before.branchId ? { branchFrom: before.branchId, branchTo: expense.branchId } : {}),
      },
      branchId: expense.branchId,
    });
    recheckMonth(before.date);
    recheckMonth(expense.date);

    res.json(expense);
  } catch {
    res.status(500).json({ error: "Could not update expense" });
  }
});

router.delete("/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("expenses.delete"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const existing = await prisma.expense.findUnique({ where: { id }, include: { salaryPayout: { select: { id: true } } } });
    if (!existing) return res.status(404).json({ error: "Expense not found" });
    if (existing.salaryPayout) {
      return res.status(400).json({ error: "This expense was posted by a salary payment. Undo it under Salaries → Payouts." });
    }

    await prisma.expense.delete({ where: { id } });
    recheckMonth(existing.date);

    logAudit(req, {
      action: "DELETE_EXPENSE",
      entity: "Expense",
      entityId: id,
      details: `Expense #${id} (${existing.title || ""}) deleted (amount: ${existing.amount || 0})`,
      branchId: existing.branchId,
    });

    res.json({ message: "Expense deleted" });
  } catch {
    res.status(500).json({ error: "Could not delete expense" });
  }
});

module.exports = router;
