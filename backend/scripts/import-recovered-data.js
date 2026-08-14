// Rebuild the catalogue, locations and transfer history from the exports in
// /Database after the 2026-08 data loss.
//
// Sources:
//   Database/reconstructed/catalogue.json      (products: cost, price, category)
//   Database/warehouse-report-*.csv            (555 stock transfers)
//
// Pricing policy (chosen by the owner): products.price = the HIGHEST realized
// price observed across all sizes of a base product. SKUs that were never sold
// get price 0 and must be priced by hand.
//
// Idempotent: re-running upserts rather than duplicating.
//   Dry run: node scripts/import-recovered-data.js --dry-run
//   Import : node scripts/import-recovered-data.js

const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const prisma = require("../src/prisma/client");

const DRY = process.argv.includes("--dry-run");
const ROOT = path.resolve(__dirname, "../..");
const DB_DIR = path.join(ROOT, "Database");

const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const money = (s) => parseFloat(String(s).replace(/[^0-9.]/g, "")) || 0;

// ---------------------------------------------------------------- sources
const catalogue = JSON.parse(
  fs.readFileSync(path.join(DB_DIR, "reconstructed/catalogue.json"), "utf8")
);

function parseCSV(src) {
  const rows = [];
  let row = [], f = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; }
    else if (c !== "\r") f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

const csvFile = fs
  .readdirSync(DB_DIR)
  .find((f) => f.startsWith("warehouse-report") && f.endsWith(".csv"));
const csv = parseCSV(fs.readFileSync(path.join(DB_DIR, csvFile), "utf8"));
const thIdx = csv.findIndex((r) => r[0] === "When" && r[1] === "Product");
const transferRows = csv.slice(thIdx + 1).filter((r) => r[0] && r.length >= 8);

// "25/07/26 10:33" -> Date (DD/MM/YY HH:MM)
function parseWhen(s) {
  const m = norm(s).match(/^(\d{2})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})$/);
  if (!m) return null;
  const [, d, mo, y, h, mi] = m;
  return new Date(2000 + +y, +mo - 1, +d, +h, +mi);
}

// "34-WILLIAMS 2PCS (Black)" -> { name: "34-WILLIAMS 2PCS", variant: "Black" }
function splitSku(sku) {
  const m = norm(sku).match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  return {
    name: m ? norm(m[1]) : norm(sku),
    variant: m ? norm(m[2]) : "Standard",
  };
}
// strip a leading size token so sizes of one product group together
const baseOf = (name) =>
  norm(name).replace(/^(?:\d{1,2}|X?S|M|L|X{1,3}L|[2-6]XL)-/i, "");

// ------------------------------------------------------- pricing + category
// price = max realized price across every size of the same base product+variant
const maxPrice = new Map();
const costByBase = new Map();
const catByBase = new Map();
for (const r of catalogue) {
  const { name, variant } = splitSku(r.sku);
  const key = `${baseOf(name)}|${variant}`;
  if (r.price != null) maxPrice.set(key, Math.max(maxPrice.get(key) ?? 0, r.price));
  if (r.cost != null) (costByBase.get(key) ?? costByBase.set(key, []).get(key)).push(r.cost);
  if (r.category) catByBase.set(baseOf(name), r.category.toUpperCase());
}
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

const products = catalogue.map((r) => {
  const { name, variant } = splitSku(r.sku);
  const key = `${baseOf(name)}|${variant}`;
  const inferredCost = r.cost ?? avg(costByBase.get(key) ?? []) ?? 0;
  return {
    name,
    variant,
    category: (r.category || catByBase.get(baseOf(name)) || "UNCATEGORISED").toUpperCase(),
    price: r.price != null ? +(maxPrice.get(key) ?? r.price).toFixed(2) : 0,
    costPrice: +Number(inferredCost).toFixed(2),
    _sku: r.sku,
    _neverSold: r.price == null,
    _costInferred: r.cost == null,
  };
});

// ------------------------------------------------------------------ report
const locations = { branches: new Set(), warehouses: new Set() };
for (const r of transferRows) {
  const from = norm(r[5]), to = norm(r[6]);
  for (const loc of [from, to]) {
    const m = loc.match(/^(.*?)\s*\((branch|warehouse)\)$/i);
    if (!m) continue;
    (m[2].toLowerCase() === "branch" ? locations.branches : locations.warehouses).add(norm(m[1]));
  }
}

console.log(DRY ? "=== DRY RUN — nothing will be written ===" : "=== IMPORT ===");
console.log("products        :", products.length,
  `(priced ${products.filter((p) => p.price > 0).length}, price 0 ${products.filter((p) => !p.price).length})`);
console.log("cost inferred   :", products.filter((p) => p._costInferred).length);
console.log("uncategorised   :", products.filter((p) => p.category === "UNCATEGORISED").length);
console.log("branches        :", [...locations.branches].join(", "));
console.log("warehouses      :", [...locations.warehouses].join(", "));
console.log("transfers       :", transferRows.length);
const cats = {};
for (const p of products) cats[p.category] = (cats[p.category] || 0) + 1;
console.log("categories      :", cats);

if (DRY) {
  const unmatched = [];
  const known = new Set(products.map((p) => `${p.name}|${p.variant}`));
  for (const r of transferRows) {
    const { name, variant } = splitSku(r[1]);
    if (!known.has(`${name}|${variant}`)) unmatched.push(norm(r[1]));
  }
  console.log("\ntransfer rows with no matching product:", unmatched.length);
  if (unmatched.length) console.log("  e.g.", [...new Set(unmatched)].slice(0, 8).join(" | "));
  console.log("\nsample products:");
  for (const p of products.slice(0, 5))
    console.log(`  ${p.name} [${p.variant}] ${p.category} cost ${p.costPrice} price ${p.price}`);
  process.exit(0);
}

// ------------------------------------------------------------------ import
async function main() {
  // 1. admin user (password is random; must be changed on first login)
  const plain = crypto.randomBytes(9).toString("base64url");
  const resetPw = process.argv.includes("--reset-admin-password");
  const existing = await prisma.user.findUnique({ where: { username: "admin" } });
  const admin = await prisma.user.upsert({
    where: { username: "admin" },
    update: resetPw ? { password: await bcrypt.hash(plain, 10) } : {},
    create: {
      username: "admin",
      password: await bcrypt.hash(plain, 10),
      fullName: "System Administrator",
      role: "ADMIN",
    },
  });
  console.log(!existing || resetPw
    ? `user admin: TEMPORARY PASSWORD: ${plain}   <-- change this on first login`
    : "user admin: already existed, password untouched");

  // 2. branches + warehouses
  const branchIds = new Map();
  for (const name of locations.branches) {
    const found = await prisma.branch.findFirst({ where: { name } });
    const b = found ?? (await prisma.branch.create({ data: { name, createdById: admin.id } }));
    branchIds.set(name, b.id);
  }
  const warehouseIds = new Map();
  for (const name of locations.warehouses) {
    const found = await prisma.warehouse.findFirst({ where: { name } });
    const w = found ?? (await prisma.warehouse.create({ data: { name, createdById: admin.id } }));
    warehouseIds.set(name, w.id);
  }
  console.log(`branches: ${branchIds.size}, warehouses: ${warehouseIds.size}`);

  // 3. products + empty inventory rows (real counts come from a stock-take)
  const productIds = new Map();
  for (const p of products) {
    // No compound unique on (name, variant): the products_name_variant_key
    // index was dropped by 20260424174500_product_tags, so match by hand.
    const found = await prisma.product.findFirst({
      where: { name: p.name, variant: p.variant },
    });
    const row = found
      ? await prisma.product.update({
          where: { id: found.id },
          data: { category: p.category, price: p.price, costPrice: p.costPrice },
        })
      : await prisma.product.create({
          data: {
            name: p.name, variant: p.variant, category: p.category,
            price: p.price, costPrice: p.costPrice, createdById: admin.id,
          },
        });
    productIds.set(`${p.name}|${p.variant}`, row.id);
    await prisma.inventory.upsert({
      where: { productId: row.id },
      update: {},
      create: { productId: row.id, quantity: 0, lowStockAlert: 10 },
    });
  }
  console.log("products upserted:", productIds.size);

  // 4. transfer history. Load the existing keys in one query rather than a
  // findFirst per row, so re-runs are fast.
  const seen = new Set(
    (await prisma.stockTransfer.findMany({
      select: { productId: true, createdAt: true, quantity: true },
    })).map((t) => `${t.productId}|${t.createdAt.getTime()}|${t.quantity}`)
  );

  let made = 0, skipped = 0;
  for (const r of transferRows) {
    const [when, product, qty, , cost, from, to] = r;
    const { name, variant } = splitSku(product);
    const productId = productIds.get(`${name}|${variant}`);
    const createdAt = parseWhen(when);
    if (!productId || !createdAt) { skipped++; continue; }

    const fromName = norm(from).replace(/\s*\((branch|warehouse)\)$/i, "");
    const toName = norm(to).replace(/\s*\((branch|warehouse)\)$/i, "");
    const quantity = parseInt(qty, 10) || 0;
    const total = money(cost);

    // natural key: same product, time and quantity => already imported
    const key = `${productId}|${createdAt.getTime()}|${quantity}`;
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);

    await prisma.stockTransfer.create({
      data: {
        productId,
        quantity,
        costPrice: quantity ? +(total / quantity).toFixed(2) : 0,
        unitPrice: 0,
        totalValue: total,
        fromWarehouseId: warehouseIds.get(fromName) ?? null,
        fromBranchId: branchIds.get(fromName) ?? null,
        toWarehouseId: warehouseIds.get(toName) ?? null,
        toBranchId: branchIds.get(toName) ?? null,
        transferredById: admin.id,
        createdAt,
      },
    });
    made++;
  }
  console.log(`transfers: ${made} created, ${skipped} skipped`);

  for (const name of ["Inventory Purchases", "Purchase Returns"]) {
    const found = await prisma.expenseCategory.findFirst({ where: { name } });
    if (!found) await prisma.expenseCategory.create({ data: { name, createdById: admin.id } });
  }

  console.log("\nDone. Stock levels are all 0 — run a physical count before trading.");
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
