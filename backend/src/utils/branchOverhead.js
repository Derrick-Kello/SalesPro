// Each branch pays its own way: the overhead built into what it sells is the
// fund its expenses (rent, salary, utilities, ...) come out of. A negative
// balance means the branch spent more than its sales brought in as overhead.

const prisma = require("../prisma/client");
const { roundMoney } = require("./finance");

function endOfDay(value) {
  const d = new Date(value);
  d.setHours(23, 59, 59, 999);
  return d;
}

/**
 * Overhead collected, expenses and balance per branch. Sales follow the P&L
 * rules (completed or partial checkouts by `createdAt`); expenses use their
 * `date`. `branchIds` null means every branch. Sales or expenses with no branch get a
 * "No branch" row so the totals still add up.
 */
async function branchOverheadBalances({ startDate, endDate, branchIds = null }) {
  const salePreds = [`s.status IN ('COMPLETED','PARTIALLY_PAID')`];
  const expensePreds = [];
  const saleBinds = [];
  const expenseBinds = [];
  if (startDate) {
    saleBinds.push(new Date(startDate));
    salePreds.push(`s."createdAt" >= $${saleBinds.length}`);
    expenseBinds.push(new Date(startDate));
    expensePreds.push(`e.date >= $${expenseBinds.length}`);
  }
  if (endDate) {
    saleBinds.push(endOfDay(endDate));
    salePreds.push(`s."createdAt" <= $${saleBinds.length}`);
    expenseBinds.push(endOfDay(endDate));
    expensePreds.push(`e.date <= $${expenseBinds.length}`);
  }
  if (branchIds) {
    saleBinds.push(branchIds);
    salePreds.push(`s."branchId" = ANY($${saleBinds.length}::int[])`);
    expenseBinds.push(branchIds);
    expensePreds.push(`e."branchId" = ANY($${expenseBinds.length}::int[])`);
  }

  const [collected, spent] = await Promise.all([
    prisma.$queryRawUnsafe(
      `SELECT s."branchId" AS "branchId",
              COALESCE(SUM(si.quantity * COALESCE(p."costPriceExpenses", 0)), 0)::float AS "overhead"
       FROM sale_items si
       JOIN products p ON p.id = si."productId"
       JOIN sales s ON s.id = si."saleId"
       WHERE ${salePreds.join(" AND ")}
       GROUP BY s."branchId"`,
      ...saleBinds
    ),
    prisma.$queryRawUnsafe(
      `SELECT e."branchId" AS "branchId", COALESCE(SUM(e.amount), 0)::float AS "expenses"
       FROM expenses e
       ${expensePreds.length ? `WHERE ${expensePreds.join(" AND ")}` : ""}
       GROUP BY e."branchId"`,
      ...expenseBinds
    ),
  ]);

  const byBranch = new Map();
  const bucket = (id) => {
    const key = id ?? null;
    if (!byBranch.has(key)) byBranch.set(key, { branchId: key, overheadCollected: 0, expenses: 0 });
    return byBranch.get(key);
  };
  for (const r of collected) bucket(r.branchId).overheadCollected += Number(r.overhead) || 0;
  for (const r of spent) bucket(r.branchId).expenses += Number(r.expenses) || 0;

  const ids = [...byBranch.keys()].filter((id) => id != null);
  const branches = ids.length
    ? await prisma.branch.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
    : [];
  const nameById = Object.fromEntries(branches.map((b) => [b.id, b.name.trim()]));

  const rows = [...byBranch.values()]
    .map((r) => ({
      branchId: r.branchId,
      branchName: r.branchId == null ? "No branch" : nameById[r.branchId] || "Unknown branch",
      overheadCollected: roundMoney(r.overheadCollected),
      expenses: roundMoney(r.expenses),
      balance: roundMoney(r.overheadCollected - r.expenses),
    }))
    .sort((a, b) => a.branchName.localeCompare(b.branchName));

  const overheadCollected = roundMoney(rows.reduce((s, r) => s + r.overheadCollected, 0));
  const expenses = roundMoney(rows.reduce((s, r) => s + r.expenses, 0));
  return {
    rows,
    totals: { overheadCollected, expenses, balance: roundMoney(overheadCollected - expenses) },
  };
}

module.exports = { branchOverheadBalances };
