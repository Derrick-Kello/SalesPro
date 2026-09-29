// Salary management: the salary sheet (workers, pay and payday) and monthly
// payouts. Money is paid by hand; ticking a payout as paid records who
// confirmed it and posts the matching expense under the Salaries category.

const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");
const {
  isMonthKey,
  monthKey,
  payoutDueDate,
  payoutState,
  dayKey,
  roundMoney,
} = require("../utils/finance");
const { recheckMonth } = require("../utils/notify");

const router = express.Router();
router.use(authenticate);

const SALARIES_CATEGORY = "Salaries";
const PAY_METHODS = ["CASH", "MOBILE_MONEY", "BANK_TRANSFER", "CHEQUE", "OTHER"];

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function send(res, err, fallback) {
  if (err.status) return res.status(err.status).json({ error: err.message });
  if (err.code === "P2002") return res.status(409).json({ error: "That worker is already on the salary sheet" });
  console.error(err);
  return res.status(500).json({ error: fallback });
}

function parseSalary(raw) {
  const n = roundMoney(parseFloat(raw));
  if (!Number.isFinite(n) || n < 0) throw httpError(400, "Salary must be zero or more");
  return n;
}

function parsePayday(raw) {
  const n = parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 1 || n > 31) throw httpError(400, "Payday must be a day of the month from 1 to 31");
  return n;
}

function optionalText(v) {
  if (v === undefined) return undefined;
  const s = v == null ? "" : String(v).trim();
  return s || null;
}

function optionalBranch(v) {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? null : n;
}

const employeeInclude = {
  branch: { select: { id: true, name: true } },
  user: { select: { id: true, username: true, role: true, isActive: true } },
};

// ── Salary sheet ─────────────────────────────────────────────────────────────
router.get("/employees", checkPermission("salaries.view"), async (req, res) => {
  try {
    const employees = await prisma.salaryEmployee.findMany({
      include: employeeInclude,
      orderBy: [{ isActive: "desc" }, { fullName: "asc" }],
    });
    res.json(employees);
  } catch (err) {
    send(res, err, "Could not load the salary sheet");
  }
});

// Users who are not on the salary sheet yet.
router.get("/candidates", checkPermission("salaries.manage"), async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      where: { salaryProfile: null },
      select: {
        id: true, username: true, fullName: true, role: true, isActive: true, branchId: true,
        branch: { select: { name: true } },
      },
      orderBy: { fullName: "asc" },
    });
    res.json(users);
  } catch (err) {
    send(res, err, "Could not load staff");
  }
});

// Import users onto the salary sheet.
// Body: { workers: [{ userId, salary, payday, position? }] }
router.post("/employees/import", authorize("ADMIN"), checkPermission("salaries.manage"), async (req, res) => {
  try {
    const list = Array.isArray(req.body.workers) ? req.body.workers : [];
    if (!list.length) throw httpError(400, "Pick at least one worker to import");
    const ids = list.map((w) => parseInt(w.userId, 10)).filter((n) => !Number.isNaN(n));
    const users = await prisma.user.findMany({
      where: { id: { in: ids }, salaryProfile: null },
      select: { id: true, fullName: true, role: true, branchId: true },
    });
    const byId = Object.fromEntries(users.map((u) => [u.id, u]));

    const data = [];
    for (const w of list) {
      const u = byId[parseInt(w.userId, 10)];
      if (!u) continue;
      data.push({
        userId: u.id,
        fullName: u.fullName,
        position: optionalText(w.position) ?? u.role.replace(/_/g, " ").toLowerCase(),
        branchId: u.branchId,
        salary: parseSalary(w.salary ?? 0),
        payday: parsePayday(w.payday ?? 28),
        createdById: req.user.id,
      });
    }
    if (!data.length) throw httpError(400, "Those workers are already on the salary sheet");
    const { count } = await prisma.salaryEmployee.createMany({ data, skipDuplicates: true });
    logAudit(req, {
      action: "IMPORT_SALARY_WORKERS",
      entity: "SalaryEmployee",
      details: { count, userIds: data.map((d) => d.userId) },
    });
    res.status(201).json({ imported: count });
  } catch (err) {
    send(res, err, "Could not import workers");
  }
});

// Add a worker who has no user account.
router.post("/employees", authorize("ADMIN"), checkPermission("salaries.manage"), async (req, res) => {
  try {
    const fullName = String(req.body.fullName || "").trim();
    if (!fullName) throw httpError(400, "Name is required");
    const employee = await prisma.salaryEmployee.create({
      data: {
        fullName,
        position: optionalText(req.body.position) ?? null,
        phone: optionalText(req.body.phone) ?? null,
        branchId: optionalBranch(req.body.branchId) ?? null,
        salary: parseSalary(req.body.salary ?? 0),
        payday: parsePayday(req.body.payday ?? 28),
        note: optionalText(req.body.note) ?? null,
        createdById: req.user.id,
      },
      include: employeeInclude,
    });
    logAudit(req, {
      action: "CREATE_SALARY_WORKER",
      entity: "SalaryEmployee",
      entityId: employee.id,
      details: { fullName, salary: employee.salary, payday: employee.payday },
    });
    res.status(201).json(employee);
  } catch (err) {
    send(res, err, "Could not add the worker");
  }
});

router.put("/employees/:id", authorize("ADMIN"), checkPermission("salaries.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const data = {};
    if (req.body.fullName !== undefined) {
      data.fullName = String(req.body.fullName).trim();
      if (!data.fullName) throw httpError(400, "Name is required");
    }
    if (req.body.position !== undefined) data.position = optionalText(req.body.position);
    if (req.body.phone !== undefined) data.phone = optionalText(req.body.phone);
    if (req.body.note !== undefined) data.note = optionalText(req.body.note);
    if (req.body.branchId !== undefined) data.branchId = optionalBranch(req.body.branchId);
    if (req.body.salary !== undefined) data.salary = parseSalary(req.body.salary);
    if (req.body.payday !== undefined) data.payday = parsePayday(req.body.payday);
    if (req.body.isActive !== undefined) data.isActive = Boolean(req.body.isActive);

    const employee = await prisma.salaryEmployee.update({ where: { id }, data, include: employeeInclude });
    logAudit(req, {
      action: "UPDATE_SALARY_WORKER",
      entity: "SalaryEmployee",
      entityId: id,
      details: data,
    });
    res.json(employee);
  } catch (err) {
    if (err.code === "P2025") return res.status(404).json({ error: "Worker not found" });
    send(res, err, "Could not update the worker");
  }
});

// Remove a worker. Anyone with paid salaries is deactivated instead, so the
// payment history stays intact.
router.delete("/employees/:id", authorize("ADMIN"), checkPermission("salaries.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const employee = await prisma.salaryEmployee.findUnique({ where: { id } });
    if (!employee) throw httpError(404, "Worker not found");
    const paid = await prisma.salaryPayout.count({ where: { employeeId: id, status: "PAID" } });
    if (paid > 0) {
      await prisma.salaryEmployee.update({ where: { id }, data: { isActive: false } });
    } else {
      await prisma.salaryEmployee.delete({ where: { id } });
    }
    logAudit(req, {
      action: paid > 0 ? "DEACTIVATE_SALARY_WORKER" : "DELETE_SALARY_WORKER",
      entity: "SalaryEmployee",
      entityId: id,
      details: `${employee.fullName} ${paid > 0 ? "deactivated (has paid salaries)" : "removed from the salary sheet"}`,
    });
    res.json({ message: paid > 0 ? "Worker deactivated; paid salaries are kept" : "Worker removed" });
  } catch (err) {
    send(res, err, "Could not remove the worker");
  }
});

// ── Payouts ──────────────────────────────────────────────────────────────────
function periodFrom(req) {
  const p = req.query.period || req.params.period || req.body?.period || monthKey();
  if (!isMonthKey(p)) throw httpError(400, "Period must look like 2026-09");
  return p;
}

/**
 * The payout sheet for a month: saved payouts plus a pending line for every
 * active worker who has none yet, so nobody is missed before payouts are
 * generated.
 */
router.get("/payouts", checkPermission("salaries.view"), async (req, res) => {
  try {
    const period = periodFrom(req);
    const [payouts, employees] = await Promise.all([
      prisma.salaryPayout.findMany({
        where: { period },
        include: {
          employee: { include: employeeInclude },
          paidBy: { select: { fullName: true } },
        },
      }),
      prisma.salaryEmployee.findMany({ where: { isActive: true }, include: employeeInclude }),
    ]);
    const have = new Set(payouts.map((p) => p.employeeId));
    const today = new Date();
    const rows = [
      ...payouts.map((p) => ({ ...p, generated: true, state: payoutState(p, today) })),
      ...employees
        .filter((e) => !have.has(e.id))
        .map((e) => {
          const draft = {
            id: null,
            employeeId: e.id,
            employee: e,
            period,
            amount: roundMoney(e.salary),
            dueDate: payoutDueDate(period, e.payday),
            status: "PENDING",
            generated: false,
          };
          return { ...draft, state: payoutState(draft, today) };
        }),
    ].sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate) || a.employee.fullName.localeCompare(b.employee.fullName));

    const total = roundMoney(rows.reduce((s, r) => s + r.amount, 0));
    const paid = roundMoney(rows.filter((r) => r.status === "PAID").reduce((s, r) => s + r.amount, 0));
    res.json({ period, rows, total, paid, outstanding: roundMoney(total - paid), today: dayKey(today) });
  } catch (err) {
    send(res, err, "Could not load payouts");
  }
});

// Create pending payouts for every active worker for a month (idempotent).
router.post("/payouts/generate", authorize("ADMIN"), checkPermission("salaries.manage"), async (req, res) => {
  try {
    const period = periodFrom(req);
    const employees = await prisma.salaryEmployee.findMany({ where: { isActive: true } });
    const { count } = await prisma.salaryPayout.createMany({
      data: employees.map((e) => ({
        employeeId: e.id,
        period,
        amount: roundMoney(e.salary),
        dueDate: payoutDueDate(period, e.payday),
      })),
      skipDuplicates: true,
    });
    logAudit(req, { action: "GENERATE_PAYOUTS", entity: "SalaryPayout", details: { period, created: count } });
    res.status(201).json({ period, created: count });
  } catch (err) {
    send(res, err, "Could not generate payouts");
  }
});

async function salariesCategoryId(tx) {
  const cat = await tx.expenseCategory.upsert({
    where: { name: SALARIES_CATEGORY },
    update: {},
    create: { name: SALARIES_CATEGORY, isDefault: true },
  });
  return cat.id;
}

/**
 * Tick a salary as paid. Body: { employeeId, period } for a line that was not
 * generated yet, or the payout id in the URL; plus { method, reference, note,
 * amount?, confirmed: true, payEarly? }.
 *
 * Paying before payday needs `payEarly`, so an early payout is a decision and
 * not a slip of the finger.
 */
router.post("/payouts/pay", authorize("ADMIN"), checkPermission("salaries.manage"), async (req, res) => {
  try {
    if (req.body.confirmed !== true) throw httpError(400, "Confirm the money was paid before ticking it off");
    const method = String(req.body.method || "").toUpperCase();
    if (!PAY_METHODS.includes(method)) throw httpError(400, "Choose how the salary was paid");

    let payout;
    if (req.body.payoutId) {
      payout = await prisma.salaryPayout.findUnique({
        where: { id: parseInt(req.body.payoutId, 10) },
        include: { employee: true },
      });
      if (!payout) throw httpError(404, "Payout not found");
    } else {
      const period = periodFrom(req);
      const employeeId = parseInt(req.body.employeeId, 10);
      const employee = await prisma.salaryEmployee.findUnique({ where: { id: employeeId } });
      if (!employee) throw httpError(404, "Worker not found");
      payout = await prisma.salaryPayout.upsert({
        where: { employeeId_period: { employeeId, period } },
        update: {},
        create: {
          employeeId,
          period,
          amount: roundMoney(employee.salary),
          dueDate: payoutDueDate(period, employee.payday),
        },
        include: { employee: true },
      });
    }
    if (payout.status === "PAID") throw httpError(409, "This salary is already marked as paid");

    const state = payoutState(payout);
    if (state === "upcoming" && req.body.payEarly !== true) {
      throw httpError(400, `Payday is ${dayKey(payout.dueDate)}. Choose "Pay early" to pay before then.`);
    }

    let amount = payout.amount;
    if (req.body.amount !== undefined && req.body.amount !== "") {
      amount = roundMoney(parseFloat(req.body.amount));
      if (!Number.isFinite(amount) || amount <= 0) throw httpError(400, "Amount must be more than zero");
    }

    const paidAt = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const categoryId = await salariesCategoryId(tx);
      const expense = await tx.expense.create({
        data: {
          title: `Salary: ${payout.employee.fullName} (${payout.period})`,
          amount,
          categoryId,
          branchId: payout.employee.branchId,
          note: [method.replace(/_/g, " ").toLowerCase(), req.body.reference].filter(Boolean).join(" · ") || null,
          date: paidAt,
          createdById: req.user.id,
        },
      });
      return tx.salaryPayout.update({
        where: { id: payout.id },
        data: {
          amount,
          status: "PAID",
          paidAt,
          paidById: req.user.id,
          method,
          reference: optionalText(req.body.reference) ?? null,
          note: optionalText(req.body.note) ?? null,
          expenseId: expense.id,
        },
        include: { employee: true, paidBy: { select: { fullName: true } } },
      });
    });

    logAudit(req, {
      action: "PAY_SALARY",
      entity: "SalaryPayout",
      entityId: updated.id,
      details: { worker: updated.employee.fullName, period: updated.period, amount, method, early: state === "upcoming" },
      branchId: updated.employee.branchId,
    });
    recheckMonth(paidAt);
    res.json({ ...updated, state: "paid" });
  } catch (err) {
    send(res, err, "Could not mark the salary as paid");
  }
});

// Undo a payout ticked by mistake: removes its expense and sets it back to pending.
router.post("/payouts/:id/revert", authorize("ADMIN"), checkPermission("salaries.manage"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const payout = await prisma.salaryPayout.findUnique({ where: { id }, include: { employee: true } });
    if (!payout) throw httpError(404, "Payout not found");
    if (payout.status !== "PAID") throw httpError(400, "This salary is not marked as paid");

    await prisma.$transaction(async (tx) => {
      await tx.salaryPayout.update({
        where: { id },
        data: { status: "PENDING", paidAt: null, paidById: null, method: null, reference: null, expenseId: null },
      });
      if (payout.expenseId) await tx.expense.delete({ where: { id: payout.expenseId } }).catch(() => {});
    });
    logAudit(req, {
      action: "REVERT_SALARY_PAYMENT",
      entity: "SalaryPayout",
      entityId: id,
      details: `${payout.employee.fullName} ${payout.period} set back to pending; salary expense removed`,
    });
    recheckMonth(payout.paidAt || new Date());
    res.json({ message: "Payout set back to pending" });
  } catch (err) {
    send(res, err, "Could not undo the payment");
  }
});

module.exports = router;
