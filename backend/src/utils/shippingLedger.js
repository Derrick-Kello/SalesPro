// Reads for the shipping account. Shipping charged on POS sales comes straight
// from `sales.shipping` (so cancelled and refunded sales drop out on their
// own); shipments recorded by hand come from `shipping_records`; money spent
// comes from `shipping_expenses`. None of it touches revenue or profit.

const prisma = require("../prisma/client");
const { shippingAccount, roundMoney } = require("./finance");

/** Sales whose shipping counts: the same invoiced statuses the P&L uses. */
const COUNTED_SALE_STATUSES = ["COMPLETED", "PARTIALLY_PAID"];

function dateClause(field, startDate, endDate) {
  if (!startDate && !endDate) return {};
  const range = {};
  if (startDate) range.gte = new Date(startDate);
  if (endDate) {
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999);
    range.lte = end;
  }
  return { [field]: range };
}

/**
 * Totals for the shipping account over a period.
 * `branchWhere` is a Prisma fragment from resolveBranchWhere(req, "branchId").
 */
async function shippingTotals({ startDate, endDate, branchWhere = {} }) {
  const [sales, manual, spent, saleCount, manualCount] = await Promise.all([
    prisma.sale.aggregate({
      where: {
        status: { in: COUNTED_SALE_STATUSES },
        shipping: { gt: 0 },
        ...branchWhere,
        ...dateClause("createdAt", startDate, endDate),
      },
      _sum: { shipping: true },
    }),
    prisma.shippingRecord.aggregate({
      where: {
        saleId: null,
        status: { not: "CANCELLED" },
        ...branchWhere,
        ...dateClause("date", startDate, endDate),
      },
      _sum: { price: true },
    }),
    prisma.shippingExpense.aggregate({
      where: { ...branchWhere, ...dateClause("date", startDate, endDate) },
      _sum: { amount: true },
    }),
    prisma.sale.count({
      where: {
        status: { in: COUNTED_SALE_STATUSES },
        shipping: { gt: 0 },
        ...branchWhere,
        ...dateClause("createdAt", startDate, endDate),
      },
    }),
    prisma.shippingRecord.count({
      where: {
        saleId: null,
        status: { not: "CANCELLED" },
        ...branchWhere,
        ...dateClause("date", startDate, endDate),
      },
    }),
  ]);

  return {
    ...shippingAccount({
      saleShipping: sales._sum.shipping ?? 0,
      manualShipping: manual._sum.price ?? 0,
      expenses: spent._sum.amount ?? 0,
    }),
    saleShipmentCount: saleCount,
    manualShipmentCount: manualCount,
  };
}

/** Sale statuses as shipment statuses, for sales without their own record. */
function saleShipmentStatus(saleStatus) {
  if (saleStatus === "CANCELLED" || saleStatus === "REFUNDED") return "CANCELLED";
  return "DELIVERED";
}

/**
 * One list of every shipment in a period, newest first: POS sales that charged
 * shipping plus shipments recorded by hand. A record linked to a sale replaces
 * that sale's plain row and takes its price from the sale.
 */
async function shippingHistory({ startDate, endDate, branchWhere = {} }) {
  const [sales, records] = await Promise.all([
    prisma.sale.findMany({
      where: {
        shipping: { gt: 0 },
        ...branchWhere,
        ...dateClause("createdAt", startDate, endDate),
      },
      select: {
        id: true,
        createdAt: true,
        shipping: true,
        status: true,
        branchId: true,
        branch: { select: { name: true } },
        user: { select: { fullName: true } },
        customer: { select: { name: true, phone: true } },
        shippingRecord: true,
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.shippingRecord.findMany({
      where: {
        saleId: null,
        ...branchWhere,
        ...dateClause("date", startDate, endDate),
      },
      include: {
        branch: { select: { name: true } },
        createdBy: { select: { fullName: true } },
      },
      orderBy: { date: "desc" },
    }),
  ]);

  const fromSales = sales.map((s) => {
    const r = s.shippingRecord;
    const saleCancelled = saleShipmentStatus(s.status) === "CANCELLED";
    return {
      key: `sale-${s.id}`,
      source: "SALE",
      recordId: r?.id ?? null,
      saleId: s.id,
      date: s.createdAt,
      senderName: r?.senderName || s.user?.fullName || "Cashier",
      recipientName: r?.recipientName || s.customer?.name || "Walk-in customer",
      recipientPhone: r?.recipientPhone || s.customer?.phone || null,
      destination: r?.destination || null,
      description: r?.description || null,
      price: roundMoney(s.shipping),
      status: saleCancelled ? "CANCELLED" : (r?.status || "DELIVERED"),
      saleStatus: s.status,
      counted: !saleCancelled && s.status !== "PENDING",
      branchId: s.branchId,
      branchName: s.branch?.name || null,
    };
  });

  const manual = records.map((r) => ({
    key: `record-${r.id}`,
    source: "MANUAL",
    recordId: r.id,
    saleId: null,
    date: r.date,
    senderName: r.senderName,
    recipientName: r.recipientName,
    recipientPhone: r.recipientPhone,
    destination: r.destination,
    description: r.description,
    price: roundMoney(r.price),
    status: r.status,
    saleStatus: null,
    counted: r.status !== "CANCELLED",
    branchId: r.branchId,
    branchName: r.branch?.name || null,
    recordedBy: r.createdBy?.fullName || null,
  }));

  return [...fromSales, ...manual].sort((a, b) => new Date(b.date) - new Date(a.date));
}

module.exports = {
  COUNTED_SALE_STATUSES,
  dateClause,
  shippingTotals,
  shippingHistory,
};
