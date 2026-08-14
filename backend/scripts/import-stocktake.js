// Load the handwritten stock-take (Database/reconstructed/stocktake.json) into
// warehouse_inventory and branch_inventory so the warehouse and branch reports
// have values.
//
// Deliberately does NOT touch the global `inventory` table: sales.js:329 uses it
// as a fallback that seeds a branch with the ENTIRE global quantity when the
// branch has no row, so a system-wide total there would badly overstate stock.
//
//   Dry run: node scripts/import-stocktake.js --dry-run
//   Import : node scripts/import-stocktake.js
//   Only confident rows: add --skip-low

const fs = require("fs");
const path = require("path");
const prisma = require("../src/prisma/client");

const DRY = process.argv.includes("--dry-run");
const SKIP_LOW = process.argv.includes("--skip-low");
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const key = (s) => norm(s).toUpperCase().replace(/[^A-Z0-9]/g, "");

const rows = JSON.parse(fs.readFileSync(
  path.resolve(__dirname, "../../Database/reconstructed/stocktake.json"), "utf8"));

// ---- ledger name -> system base product ---------------------------------
const BASE = {
  "DANIEL ALUO OFFICE SHIRT": "ALUO SHIRT",
  "DINNER SHIRT ARARE": "ARARE DINNER SHIRT",
  "3PCS WILLIAMS": "WILLIAMS 3PCS",
  "WILLIAMS 3PCS SUIT": "WILLIAMS 3PCS",
  "3PCS SUIT WILLIAMS": "WILLIAMS 3PCS",
  "2PCS WILLIAMS": "WILLIAMS 2PCS",
  "WILLIAMS 2PCS SUIT": "WILLIAMS 2PCS",
  "2PCS SUIT WILLIAMS": "WILLIAMS 2PCS",
  "DOUBLE BREASTED WILLIAMS": "WILLIAMS DOUBLE BREASTED",
  "WILLIAMS DOUBLE BREASTED": "WILLIAMS DOUBLE BREASTED",
  "WILLIAMS DOUBLE-BREASTED": "WILLIAMS DOUBLE BREASTED",
  "WEDDING SUITS WILLIAMS": "WILLIAMS WEDDING SUIT",
  "WILLIAMS WEDDING SUITS": "WILLIAMS WEDDING SUIT",
  "3PCS SUITS SANTENNE": "MELANO 3PCS",
  "SANTENNE 3PCS SUITS": "MELANO 3PCS",
  "3PCS SUIT MELANO SANTENNE": "MELANO 3PCS",
  "DOUBLE BREASTED SANTENNE": "MELANO DOUBLE BREASTED",
  "SANTENNE DOUBLE BREASTED": "MELANO DOUBLE BREASTED",
  "DOUBLE BREASTED MELANO SANTENNE": "MELANO DOUBLE BREASTED",
  "2PCS SUITS MELANO SANTENNE": "MELANO 2PCS",
  "2PCS SUIT SANTENNE": "MELANO 2PCS",
  "WEDDING SUITS SANTENNE": "MELANO WEDDING SUIT",
  "SANTENNE WEDDING SUITS": "MELANO WEDDING SUIT",
  "WEDDING SUITS MELANO SANTENNE": "MELANO WEDDING SUIT",
  "OFFICE TROUSERS": "TROUSER",
};
// ARARE shirts split by size: S-3XL are "SHIRT ARARE", 4XL+ are the plus-size line
const PLUS = new Set(["4XL", "5XL", "6XL"]);
function baseFor(product, size) {
  const p = norm(product).toUpperCase();
  if (p === "ARARE OFFICE SHIRT") return PLUS.has(size) ? "ARARE PLUS SIZE SHIRT" : "SHIRT ARARE";
  return BASE[p] || norm(product);
}

// ---- ledger colour -> candidate system variants, best first --------------
const COLOUR = {
  "B/B": ["Blue Black", "BlueBlack"],
  "BLUE-BLACK": ["Blue Black", "BlueBlack"],
  "SEA-BLUE": ["Sea Blue"],
  "SPECIAL COLORS": ["Special Colors"],
  "SPECIAL COLOR": ["Special Colors"],
  "SPECIAL": ["Special Colors"],
  "VIOLET": ["Violet", "Voilet"],
  "WHITE": ["White", "WHITE"],
  "OTHER (SPECIAL)": ["Other"],
  "STANDARD": ["Standard"],
};
const variantCandidates = (c) => COLOUR[norm(c).toUpperCase()] || [norm(c)];

const CAT = (base) =>
  /SHOE|LOAFER|WALLABEE|TIMBERLAND/i.test(base) ? "SHOE"
  : /TIE/i.test(base) ? "TIE"
  : /TROUSER|KHAKI|JOGGER|JEANS/i.test(base) ? "TROUSER"
  : /SUIT|BREASTED|PCS|TUXEDO|POLITICAL/i.test(base) ? "SUITS"
  : "APPAREL";

async function main() {
  const admin = await prisma.user.findUnique({ where: { username: "admin" } });
  const products = await prisma.product.findMany({ select: { id: true, name: true, variant: true, category: true } });
  const index = new Map();
  for (const p of products) index.set(`${key(p.name)}|${key(p.variant)}`, p);

  // resolve every ledger line to a product, creating what does not exist
  const created = [];
  const resolved = [];
  const work = SKIP_LOW ? rows.filter((r) => r.confidence !== "low") : rows;

  for (const r of work) {
    const base = baseFor(r.product, r.size);
    const sized = r.size && r.size !== "One size" && r.size !== "FREE SIZE";
    const name = sized ? `${r.size}-${base}` : base;
    let hit = null;
    for (const v of variantCandidates(r.colour)) {
      hit = index.get(`${key(name)}|${key(v)}`);
      if (hit) break;
    }
    resolved.push({ ...r, name, base, variant: variantCandidates(r.colour)[0], product: hit, ledger: r.product });
    if (!hit) created.push({ name, variant: variantCandidates(r.colour)[0], base });
  }

  const uniqNew = [...new Map(created.map((c) => [`${key(c.name)}|${key(c.variant)}`, c])).values()];
  console.log(DRY ? "=== DRY RUN ===" : "=== IMPORT STOCK-TAKE ===");
  console.log("stock lines           :", work.length, SKIP_LOW ? "(low-confidence skipped)" : "(all confidence levels)");
  console.log("matched existing SKUs :", resolved.filter((r) => r.product).length);
  console.log("new SKUs to create    :", uniqNew.length);
  console.log("pieces                :", work.reduce((a, r) => a + r.qty, 0));
  const byLoc = {};
  for (const r of work) byLoc[r.location] = (byLoc[r.location] || 0) + r.qty;
  console.log("by location           :", byLoc);
  const newBases = [...new Set(uniqNew.map((c) => c.base))];
  console.log("\nnew base products:", newBases.length);
  console.log(" ", newBases.join(" | "));

  if (DRY) {
    console.log("\nsample resolutions:");
    for (const r of resolved.slice(0, 8))
      console.log(`  ${r.ledger} / ${r.colour} / ${r.size}  ->  ${r.name} [${r.variant}] ${r.product ? "OK" : "NEW"}`);
    return;
  }

  // create missing products (price 0 - no price evidence exists for these)
  for (const c of uniqNew) {
    const p = await prisma.product.create({
      data: { name: c.name, variant: c.variant, category: CAT(c.base),
              price: 0, costPrice: 0, createdById: admin.id },
    });
    index.set(`${key(p.name)}|${key(p.variant)}`, p);
  }
  console.log("\nproducts created:", uniqNew.length);

  // locations
  const branches = await prisma.branch.findMany();
  const warehouses = await prisma.warehouse.findMany();
  const branchByName = new Map(branches.map((b) => [key(b.name), b]));
  const whByName = new Map(warehouses.map((w) => [key(w.name), w]));
  if (!whByName.has(key("BEMBO WAREHOUSE"))) {
    const w = await prisma.warehouse.create({
      data: { name: "BEMBO WAREHOUSE", createdById: admin.id } });
    whByName.set(key(w.name), w);
    console.log("created warehouse: BEMBO WAREHOUSE");
  }

  // write per-location stock
  let wh = 0, br = 0, miss = 0;
  for (const r of resolved) {
    const base = baseFor(r.product?.name ? r.base : r.base, r.size);
    const prod = r.product || index.get(`${key(r.name)}|${key(r.variant)}`);
    if (!prod) { miss++; continue; }
    const w = whByName.get(key(r.location));
    const b = branchByName.get(key(r.location));
    if (w) {
      await prisma.warehouseInventory.upsert({
        where: { warehouseId_productId: { warehouseId: w.id, productId: prod.id } },
        update: { quantity: r.qty },
        create: { warehouseId: w.id, productId: prod.id, quantity: r.qty, lowStockAlert: 10 },
      });
      wh++;
    } else if (b) {
      await prisma.branchInventory.upsert({
        where: { branchId_productId: { branchId: b.id, productId: prod.id } },
        update: { quantity: r.qty },
        create: { branchId: b.id, productId: prod.id, quantity: r.qty, lowStockAlert: 10 },
      });
      br++;
    } else miss++;
  }
  console.log(`warehouse_inventory rows: ${wh}\nbranch_inventory rows: ${br}\nunplaced: ${miss}`);
  console.log("\nNOTE: Wholesale Hub has no stock-take page - left at zero.");
  console.log("NOTE: global `inventory` table left untouched on purpose (see header).");
}

main()
  .then(async () => { await prisma.$disconnect(); process.exit(0); })
  .catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
