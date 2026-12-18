// Money on a partial checkout pays only for whole items; the rest goes on credit.
const test = require("node:test");
const assert = require("node:assert");
const { pickCoveredUnits } = require("../src/utils/creditAllocation");

const shoe = { price: 100, quantity: 1 };
const shirt = { price: 50, quantity: 1 };

test("100 paid on a 100 shoe and 50 shirt covers the shoe, not the shirt", () => {
  assert.deepStrictEqual(pickCoveredUnits([shoe, shirt], 100), [1, 0]);
});

test("120 paid still covers only the shoe; 20 is left as a deposit", () => {
  assert.deepStrictEqual(pickCoveredUnits([shoe, shirt], 120), [1, 0]);
});

test("money that covers no item covers nothing", () => {
  assert.deepStrictEqual(pickCoveredUnits([shoe, shirt], 40), [0, 0]);
  assert.deepStrictEqual(pickCoveredUnits([{ price: 100, quantity: 2 }], 50), [0]);
});

test("picks the set that uses the most money, not the dearest item first", () => {
  assert.deepStrictEqual(
    pickCoveredUnits([{ price: 60, quantity: 1 }, { price: 50, quantity: 2 }], 100),
    [0, 2]
  );
});

test("splits a line with several units", () => {
  assert.deepStrictEqual(pickCoveredUnits([{ price: 30, quantity: 5 }], 100), [3]);
});

test("enough money covers everything", () => {
  assert.deepStrictEqual(pickCoveredUnits([shoe, shirt], 150), [1, 1]);
});

test("free items are always covered", () => {
  assert.deepStrictEqual(pickCoveredUnits([shoe, { price: 0, quantity: 2 }], 10), [0, 2]);
});

test("works in pesewas", () => {
  assert.deepStrictEqual(pickCoveredUnits([{ price: 19.99, quantity: 3 }], 39.98), [2]);
});
