// Moving a recorded transfer to another source or destination must move the stock with it.
const test = require("node:test");
const assert = require("node:assert");
const { relocateTransfer } = require("../src/routes/transfers");

function fakeTx(stock) {
  // stock: { "branch:1": 10, "warehouse:5": 3 } for product 7
  const key = (kind, w) => `${kind}:${w.warehouseId_productId?.warehouseId ?? w.branchId_productId?.branchId}`;
  const table = (kind) => ({
    findUnique: async ({ where }) => (key(kind, where) in stock ? { quantity: stock[key(kind, where)] } : null),
    upsert: async ({ where, update, create }) => {
      const k = key(kind, where);
      stock[k] = k in stock ? stock[k] + (update.quantity.increment ?? 0) : create.quantity;
    },
  });
  return { branchInventory: table("branch"), warehouseInventory: table("warehouse"), product: { update: async () => ({}) } };
}

const transfer = (extra = {}) => ({
  productId: 7, quantity: 4, status: "RECEIVED", receivedById: null, product: { name: "Rice" },
  fromBranchId: 1, fromWarehouseId: null, toBranchId: 2, toWarehouseId: null, ...extra,
});
const loc = (fromBr, fromWh, toBr, toWh) => ({
  fromBr, fromWh, toBr, toWh, hasFromBr: fromBr != null, hasFromWh: fromWh != null, hasToBr: toBr != null, hasToWh: toWh != null,
});

test("changing the destination moves arrived stock from the old one to the new one", async () => {
  const stock = { "branch:1": 6, "branch:2": 4, "branch:3": 0 };
  const saved = await relocateTransfer(fakeTx(stock), transfer(), loc(1, null, 3, null));
  assert.deepStrictEqual(stock, { "branch:1": 6, "branch:2": 0, "branch:3": 4 });
  assert.deepStrictEqual(saved, { fromBranchId: 1, fromWarehouseId: null, toBranchId: 3, toWarehouseId: null });
});

test("changing the source returns the units to the old one and takes them from the new one, warehouses too", async () => {
  const stock = { "branch:1": 6, "branch:2": 4, "warehouse:5": 10 };
  const saved = await relocateTransfer(fakeTx(stock), transfer(), loc(null, 5, 2, null));
  assert.deepStrictEqual(stock, { "branch:1": 10, "branch:2": 4, "warehouse:5": 6 });
  assert.strictEqual(saved.fromWarehouseId, 5);
  assert.strictEqual(saved.fromBranchId, null);
});

test("a destination warehouse works and a pending transfer only changes the record there", async () => {
  const stock = { "branch:1": 6, "branch:2": 0 };
  await relocateTransfer(fakeTx(stock), transfer({ status: "PENDING" }), loc(1, null, null, 9));
  assert.deepStrictEqual(stock, { "branch:1": 6, "branch:2": 0 }); // nothing had arrived yet
  const stock2 = { "branch:1": 6, "branch:2": 4 };
  await relocateTransfer(fakeTx(stock2), transfer(), loc(1, null, null, 9));
  assert.deepStrictEqual(stock2, { "branch:1": 6, "branch:2": 0, "warehouse:9": 4 });
});

test("refuses when the new source is short, the old destination sold the stock, or the receiver confirmed", async () => {
  await assert.rejects(relocateTransfer(fakeTx({ "branch:1": 0, "branch:4": 1 }), transfer(), loc(4, null, 2, null)),
    /Not enough stock of Rice at the new source/);
  await assert.rejects(relocateTransfer(fakeTx({ "branch:1": 0, "branch:2": 1 }), transfer(), loc(1, null, 3, null)),
    /old destination now holds only 1/);
  await assert.rejects(relocateTransfer(fakeTx({}), transfer({ receivedById: 3 }), loc(1, null, 3, null)),
    /already confirmed/);
});

test("same places: nothing moves", async () => {
  const stock = { "branch:1": 6, "branch:2": 4 };
  assert.strictEqual(await relocateTransfer(fakeTx(stock), transfer(), loc(1, null, 2, null)), null);
  assert.deepStrictEqual(stock, { "branch:1": 6, "branch:2": 4 });
});
