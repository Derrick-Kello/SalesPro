// Partial checkout against a real database: covered items become a normal sale,
// the rest stays on credit. Needs a throwaway Postgres with migrations applied:
//   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55433/salespro_test npm test
// Never point this at production; it creates rows.
const test = require("node:test");
const assert = require("node:assert");
const { PrismaClient } = require("@prisma/client");

const url = process.env.TEST_DATABASE_URL;
const skip = !url && "set TEST_DATABASE_URL to a throwaway database";

let db, settleCredit, ids;

async function creditSale(items, { discount = 0 } = {}) {
  const total = items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  return db.sale.create({
    data: {
      userId: ids.user, customerId: ids.customer, branchId: ids.branch,
      totalAmount: total, discount, grandTotal: total - discount, status: "PARTIALLY_PAID",
      createdAt: new Date("2026-12-01T10:00:00Z"),
      saleItems: { create: items.map((i) => ({ ...i, catalogUnitPrice: i.unitPrice, subtotal: i.unitPrice * i.quantity })) },
      payment: { create: { method: "CASH", amountPaid: 0 } },
    },
  });
}

const load = (id) => db.sale.findUnique({ where: { id }, include: { saleItems: true, payment: true, creditPayments: true } });

test.before(async () => {
  if (skip) return;
  db = new PrismaClient({ datasourceUrl: url });
  ({ settleCredit } = require("../src/routes/sales"));
  const user = await db.user.create({ data: { username: `t${Date.now()}`, password: "x", fullName: "Tester" } });
  const branch = await db.branch.create({ data: { name: "Test branch" } });
  const customer = await db.customer.create({ data: { name: "Ama", branchId: branch.id } });
  const shoe = await db.product.create({ data: { name: "Shoe", category: "x", price: 100 } });
  const shirt = await db.product.create({ data: { name: "Shirt", category: "x", price: 50 } });
  ids = { user: user.id, branch: branch.id, customer: customer.id, shoe: shoe.id, shirt: shirt.id };
});

test.after(async () => db?.$disconnect());

test("100 paid on a shoe and a shirt: the shoe is sold today, the shirt stays on credit", { skip }, async () => {
  const sale = await creditSale([
    { productId: ids.shoe, quantity: 1, unitPrice: 100 },
    { productId: ids.shirt, quantity: 1, unitPrice: 50 },
  ]);
  const at = new Date("2026-12-02T09:00:00Z");
  const r = await db.$transaction((tx) => settleCredit(tx, sale.id, { amount: 100, method: "CASH", userId: ids.user, at }));

  const paid = await load(r.paidSaleId);
  assert.strictEqual(paid.status, "COMPLETED");
  assert.strictEqual(paid.grandTotal, 100);
  assert.strictEqual(paid.payment.amountPaid, 100);
  assert.deepStrictEqual(paid.saleItems.map((i) => i.productId), [ids.shoe]);
  assert.strictEqual(paid.createdAt.toISOString(), at.toISOString());
  assert.strictEqual(paid.creditOpenedAt.toISOString(), "2026-12-01T10:00:00.000Z");
  assert.strictEqual(paid.splitFromId, sale.id);

  const credit = await load(r.creditSaleId);
  assert.strictEqual(credit.status, "PARTIALLY_PAID");
  assert.strictEqual(credit.grandTotal, 50);
  assert.strictEqual(credit.payment.amountPaid, 0);
  assert.deepStrictEqual(credit.saleItems.map((i) => i.productId), [ids.shirt]);
  assert.deepStrictEqual(credit.creditPayments.map((p) => p.amount), [100]);

  // Paying the rest later completes the credit sale on that day.
  const later = new Date("2026-12-05T09:00:00Z");
  const r2 = await db.$transaction((tx) => settleCredit(tx, sale.id, { amount: 50, method: "MOBILE_MONEY", userId: ids.user, at: later }));
  assert.deepStrictEqual(r2, { paidSaleId: sale.id, creditSaleId: null });
  const done = await load(sale.id);
  assert.strictEqual(done.status, "COMPLETED");
  assert.strictEqual(done.payment.amountPaid, 50);
  assert.strictEqual(done.createdAt.toISOString(), later.toISOString());
  assert.strictEqual(done.creditOpenedAt.toISOString(), "2026-12-01T10:00:00.000Z");
});

test("money that covers no whole item is held as a deposit", { skip }, async () => {
  const sale = await creditSale([{ productId: ids.shirt, quantity: 2, unitPrice: 100 }]);
  const r = await db.$transaction((tx) => settleCredit(tx, sale.id, { amount: 50, method: "CASH", userId: ids.user }));
  assert.deepStrictEqual(r, { paidSaleId: null, creditSaleId: sale.id });
  const credit = await load(sale.id);
  assert.strictEqual(credit.payment.amountPaid, 50);
  assert.strictEqual(credit.grandTotal, 200);

  // The next 60 brings the total to 110: one shirt is paid, 10 stays as deposit.
  const r2 = await db.$transaction((tx) => settleCredit(tx, sale.id, { amount: 60, method: "CASH", userId: ids.user }));
  const paid = await load(r2.paidSaleId);
  assert.strictEqual(paid.saleItems[0].quantity, 1);
  assert.strictEqual(paid.grandTotal, 100);
  const left = await load(sale.id);
  assert.strictEqual(left.saleItems[0].quantity, 1);
  assert.strictEqual(left.grandTotal, 100);
  assert.strictEqual(left.payment.amountPaid, 10);
});

test("a discount is shared between the paid and credit parts", { skip }, async () => {
  const sale = await creditSale([
    { productId: ids.shoe, quantity: 1, unitPrice: 100 },
    { productId: ids.shirt, quantity: 1, unitPrice: 100 },
  ], { discount: 20 });
  // Each item costs 90 after the discount.
  const r = await db.$transaction((tx) => settleCredit(tx, sale.id, { amount: 90, method: "CASH", userId: ids.user }));
  const paid = await load(r.paidSaleId);
  const credit = await load(r.creditSaleId);
  assert.strictEqual(paid.grandTotal, 90);
  assert.strictEqual(paid.discount, 10);
  assert.strictEqual(credit.grandTotal, 90);
  assert.strictEqual(credit.discount, 10);
  assert.strictEqual(credit.payment.amountPaid, 0);
});
