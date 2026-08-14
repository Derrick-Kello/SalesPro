// Rebuild sales + payments from the Aug 12 sales export so the in-app reports
// show the historical revenue that was lost with the database.
//
// THESE ARE RECONSTRUCTED AGGREGATES, NOT REAL TRANSACTIONS.
// One sale per SKU line (237 of them), not the ~1,200 individual customer
// sales that actually happened. Totals and per-product reports are faithful;
// receipts, baskets, customers and times of day are not recoverable.
//
// Revenue authority: the Aug 12 grid gives total revenue per base product and
// quantity per size. Where the Aug 4 detail export also gives per-size revenue
// we use those exact unit prices, and price the remaining (later) units with
// the residual, so each product's total still reconciles to the Aug 12 figure.
//
// Branch attribution is INFERRED from the transfer records, since every sales
// export says "All branches". For each SKU we know how many pieces each branch
// received from TUDU WAREHOUSE; a SKU only ever sent to one branch has its
// sales assigned there, and a SKU both received is split on that ratio. Lines
// for SKUs that were never transferred keep branchId null.
//
//   Dry run: node scripts/import-reconstructed-sales.js --dry-run
//   Import : node scripts/import-reconstructed-sales.js
//   Replace an earlier run: add --replace (deletes prior `recon-` sales first)

const fs = require("fs");
const path = require("path");
const prisma = require("../src/prisma/client");

const DRY = process.argv.includes("--dry-run");
const SCRATCH = "/private/tmp/claude-502/-Users-mac-Developer-SalesPro/81918b11-bd7f-4474-b045-20766bf42414/scratchpad";
const SOLD_AT = new Date("2026-08-12T23:59:00");

const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const round2 = (n) => Math.round(n * 100) / 100;

// ---- sources -------------------------------------------------------------
const aug12 = JSON.parse(fs.readFileSync(`${SCRATCH}/aug12-skus.json`, "utf8"));

// Aug 4 per-size evidence, read straight from the detail PDF. Deliberately NOT
// from catalogue.json: the Aug 12 merge refreshed qtySold there but left
// revenue at its Aug 4 value, so revenue/qtySold understates the unit price.
const aug4 = new Map();
for (const r of JSON.parse(fs.readFileSync(`${SCRATCH}/aug4-sizelines.json`, "utf8"))) {
  if (r.qty > 0 && r.revenue > 0) aug4.set(`${r.name}|${r.variant}`, { qty: r.qty, revenue: r.revenue });
}

// ---- price each Aug 12 line ---------------------------------------------
// group by base product so the residual can be spread across its sizes
const groups = new Map();
for (const s of aug12) {
  const g = `${s.base}|${s.variant}`;
  (groups.get(g) ?? groups.set(g, []).get(g)).push(s);
}

const lines = [];
let residualWarnings = 0;
for (const [g, items] of groups) {
  const totalQty = items.reduce((a, s) => a + s.qty, 0);
  const productRevenue = round2(items[0].basePrice * totalQty); // grid: revenue/pcs
  // known Aug 4 revenue for this product's sizes
  let knownQty = 0, knownRevenue = 0;
  for (const s of items) {
    const ev = aug4.get(`${s.name}|${s.variant}`);
    if (!ev) continue;
    const q = Math.min(ev.qty, s.qty);
    knownQty += q;
    knownRevenue += (ev.revenue / ev.qty) * q;
  }
  const extraQty = totalQty - knownQty;
  let extraUnit = 0;
  if (extraQty > 0) {
    extraUnit = (productRevenue - knownRevenue) / extraQty;
    if (extraUnit < 0) { extraUnit = 0; residualWarnings++; }
  }

  for (const s of items) {
    const ev = aug4.get(`${s.name}|${s.variant}`);
    const knownForSize = ev ? Math.min(ev.qty, s.qty) : 0;
    const knownUnit = ev ? ev.revenue / ev.qty : 0;
    const extraForSize = s.qty - knownForSize;
    if (knownForSize > 0)
      lines.push({ name: s.name, variant: s.variant, qty: knownForSize,
                   unitPrice: round2(knownUnit), basis: "aug4-exact" });
    if (extraForSize > 0)
      lines.push({ name: s.name, variant: s.variant, qty: extraForSize,
                   unitPrice: round2(extraUnit), basis: "aug12-residual" });
  }
}

// ---- branch attribution from transfer evidence --------------------------
function parseCSV(src) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '"') { if (src[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; }
    else if (c !== "\r") f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
const wcsv = parseCSV(fs.readFileSync(
  path.resolve(__dirname, "../../Database/warehouse-report-1785065530913.csv"), "utf8"));
const wth = wcsv.findIndex((r) => r[0] === "When" && r[1] === "Product");
const received = new Map(); // "name|variant" -> { FORWARD: n, WHOLESALE: n }
for (const r of wcsv.slice(wth + 1)) {
  if (!r[0] || r.length < 8) continue;
  const to = norm(r[6]).replace(/\s*\((branch|warehouse)\)$/i, "");
  const m = norm(r[1]).match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const k = `${m ? norm(m[1]) : norm(r[1])}|${m ? norm(m[2]) : "Standard"}`;
  const q = parseInt(r[2], 10) || 0;
  const e = received.get(k) || { FORWARD: 0, WHOLESALE: 0 };
  if (/FORWARD/i.test(to)) e.FORWARD += q;
  else if (/Wholesale/i.test(to)) e.WHOLESALE += q;
  received.set(k, e);
}

// split each line across branches on the received ratio
const split = [];
for (const l of lines) {
  const e = received.get(`${l.name}|${l.variant}`);
  if (!e || (!e.FORWARD && !e.WHOLESALE)) { split.push({ ...l, branch: null }); continue; }
  if (!e.WHOLESALE) { split.push({ ...l, branch: "FORWARD CLOTHING" }); continue; }
  if (!e.FORWARD) { split.push({ ...l, branch: "Wholesale Hub" }); continue; }
  const wQty = Math.round(l.qty * (e.WHOLESALE / (e.FORWARD + e.WHOLESALE)));
  if (wQty > 0) split.push({ ...l, qty: wQty, branch: "Wholesale Hub" });
  if (l.qty - wQty > 0) split.push({ ...l, qty: l.qty - wQty, branch: "FORWARD CLOTHING" });
}
lines.length = 0;
lines.push(...split);

const totalPieces = lines.reduce((a, l) => a + l.qty, 0);
const totalRevenue = round2(lines.reduce((a, l) => a + l.unitPrice * l.qty, 0));

console.log(DRY ? "=== DRY RUN ===" : "=== IMPORT RECONSTRUCTED SALES ===");
console.log("sale lines      :", lines.length);
console.log("pieces          :", totalPieces, "(Aug 12 grid: 1217)");
console.log("revenue         : GHS", totalRevenue.toFixed(2), "(Aug 12 grid: 304175.83)");
console.log("priced from Aug 4 evidence:", lines.filter((l) => l.basis === "aug4-exact").length,
  "| residual-priced:", lines.filter((l) => l.basis === "aug12-residual").length);
const byBranch = {};
for (const l of lines) {
  const k = l.branch || "(no evidence)";
  byBranch[k] = (byBranch[k] || 0) + l.qty;
}
console.log("pieces by branch:", byBranch);
if (residualWarnings) console.log("products where Aug 4 revenue exceeded the Aug 12 total:", residualWarnings);
console.log("\nNOTE: the Aug 12 PDF's grid omits 4 single-unit sales (GHS 1,770)");
console.log("      that its own summary counts. Those cannot be attributed to a SKU.");

async function main() {
  const admin = await prisma.user.findUnique({ where: { username: "admin" } });
  if (!admin) throw new Error("admin user not found - run import-recovered-data.js first");

  const products = await prisma.product.findMany({ select: { id: true, name: true, variant: true } });
  const byKey = new Map(products.map((p) => [`${p.name}|${p.variant}`, p.id]));

  const missing = lines.filter((l) => !byKey.has(`${l.name}|${l.variant}`));
  console.log("\nlines with no matching product:", missing.length);
  if (missing.length) console.log("  e.g.", missing.slice(0, 5).map((m) => `${m.name} [${m.variant}]`).join(" | "));

  if (DRY) {
    console.log("\nsample lines:");
    for (const l of lines.slice(0, 6))
      console.log(`  ${l.name} [${l.variant}] x${l.qty} @ ${l.unitPrice}  (${l.basis})`);
    return;
  }

  if (process.argv.includes("--replace")) {
    const old = await prisma.sale.findMany({
      where: { clientRef: { startsWith: "recon-" } }, select: { id: true } });
    const ids = old.map((s) => s.id);
    if (ids.length) {
      await prisma.payment.deleteMany({ where: { saleId: { in: ids } } });
      await prisma.saleItem.deleteMany({ where: { saleId: { in: ids } } });
      await prisma.sale.deleteMany({ where: { id: { in: ids } } });
    }
    console.log("replaced: deleted", ids.length, "previous reconstructed sales");
  }

  const branches = await prisma.branch.findMany({ select: { id: true, name: true } });
  const branchId = (n) => branches.find((b) => b.name === n)?.id ?? null;

  let made = 0, skipped = 0;
  for (const [i, l] of lines.entries()) {
    const productId = byKey.get(`${l.name}|${l.variant}`);
    if (!productId) { skipped++; continue; }
    const subtotal = round2(l.unitPrice * l.qty);
    // clientRef is unique - makes the whole import idempotent
    const clientRef = `recon-2026-08-12-${i}-${productId}`;
    if (await prisma.sale.findUnique({ where: { clientRef } })) { skipped++; continue; }

    await prisma.sale.create({
      data: {
        userId: admin.id,
        branchId: l.branch ? branchId(l.branch) : null,
        totalAmount: subtotal,
        grandTotal: subtotal,
        discount: 0, tax: 0, shipping: 0,
        status: "COMPLETED",
        createdAt: SOLD_AT,
        clientRef,
        saleItems: {
          create: [{ productId, quantity: l.qty, unitPrice: l.unitPrice, subtotal }],
        },
        payment: {
          create: { method: "CASH", amountPaid: subtotal, change: 0,
                    reference: "reconstructed", createdAt: SOLD_AT },
        },
      },
    });
    made++;
  }
  console.log(`\nsales created: ${made}, skipped: ${skipped}`);
}

main()
  .then(async () => { await prisma.$disconnect(); process.exit(0); })
  .catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
