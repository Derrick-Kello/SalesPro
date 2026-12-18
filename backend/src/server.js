// Entry point for the POS backend server.
// Sets up Express, middleware, and all the routes.

const express = require("express");
const cors = require("cors");
require("dotenv").config();

const authRoutes = require("./routes/auth");
const productRoutes = require("./routes/products");
const inventoryRoutes = require("./routes/inventory");
const salesRoutes = require("./routes/sales");
const customerRoutes = require("./routes/customers");
const reportRoutes = require("./routes/reports");
const userRoutes = require("./routes/users");
const supplierRoutes = require("./routes/suppliers");
const expenseRoutes = require("./routes/expenses");
const branchRoutes = require("./routes/branches");
const warehouseRoutes = require("./routes/warehouses");
const transferRoutes = require("./routes/transfers");
const settingsRoutes = require("./routes/settings");
const paystackRoutes = require("./routes/paystack");
const purchaseRoutes = require("./routes/purchase");
const tagRoutes = require("./routes/tags");
const storefrontRoutes = require("./routes/storefront");
const auditLogRoutes = require("./routes/auditLogs");
const shippingRoutes = require("./routes/shipping");
const overheadRoutes = require("./routes/overhead");
const branchDashboardRoutes = require("./routes/branchDashboard");
const salaryRoutes = require("./routes/salaries");
const notificationRoutes = require("./routes/notifications");

const prisma = require("./prisma/client");

const app = express();
const PORT = process.env.PORT || 3000;

const isUnreachable = (err) =>
  err?.code === "P1001" || /Can't reach database server/i.test(err?.message || "");

// Waking a suspended Neon compute takes a few seconds; don't mistake that for
// a broken deploy.
async function withRetry(fn, attempts = 6, delayMs = 5000) {
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isUnreachable(err) || i === attempts) throw err;
      console.log(`[startup] database asleep, retrying (${i}/${attempts - 1})...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

// Refuse to boot if the schema was never applied. Without this the server
// starts "successfully" and then fails every single request with P2021,
// because the fixups below swallow their own errors.
async function assertSchemaExists() {
  // Neon suspends idle computes, so a cold start can refuse connections for a
  // few seconds. Retry those - only a genuinely missing schema is fatal.
  const [check] = await withRetry(() =>
    // ::text matters - Prisma cannot deserialize a bare `regclass` column.
    prisma.$queryRawUnsafe(
      `SELECT to_regclass('public.users')::text AS users,
              to_regclass('public._prisma_migrations')::text AS migrations`
    )
  );

  if (check.users) return;

  console.error(
    [
      "",
      "[startup] FATAL: the database has no schema.",
      `[startup] The "users" table is missing${
        check.migrations ? "" : ", and so is _prisma_migrations"
      }.`,
      "[startup] Nothing will work until the migrations are applied:",
      "[startup]",
      "[startup]     npx prisma migrate deploy",
      "[startup]",
      "[startup] On Render, set the build command to: npm install && npm run build",
      "[startup] (both DATABASE_URL and DIRECT_URL must be set on the service)",
      "",
    ].join("\n")
  );
  process.exit(1);
}

async function fixupDatabase() {
  try {
    const result = await prisma.$executeRawUnsafe(
      `UPDATE products SET "costPrice" = 0 WHERE "costPrice" IS NULL`
    );
    if (result > 0) console.log(`[startup] Fixed ${result} products with NULL costPrice → 0`);
    await prisma.$executeRawUnsafe(
      `ALTER TABLE products ALTER COLUMN "costPrice" SET NOT NULL`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `ALTER TABLE products ALTER COLUMN "costPrice" SET DEFAULT 0`
    ).catch(() => {});

    await prisma.$executeRawUnsafe(
      `ALTER TABLE products ADD COLUMN IF NOT EXISTS "costPriceExpenses" DOUBLE PRECISION NOT NULL DEFAULT 0`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `UPDATE products SET "costPriceExpenses" = 0 WHERE "costPriceExpenses" IS NULL`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `ALTER TABLE products ALTER COLUMN "costPriceExpenses" SET NOT NULL`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `ALTER TABLE products ALTER COLUMN "costPriceExpenses" SET DEFAULT 0`
    ).catch(() => {});

    await prisma.$executeRawUnsafe(
      `ALTER TABLE sales ADD COLUMN IF NOT EXISTS "shipping" DOUBLE PRECISION NOT NULL DEFAULT 0`
    ).catch(() => {});

    // Credit sales (migration 20261218120000_credit_sales). Every sale query reads
    // these columns, so a host that skipped the migration would fail all of them.
    await prisma.$executeRawUnsafe(
      `ALTER TABLE sales ADD COLUMN IF NOT EXISTS "creditOpenedAt" TIMESTAMP(3)`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `ALTER TABLE sales ADD COLUMN IF NOT EXISTS "splitFromId" INTEGER`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS sale_payments (
        "id" SERIAL PRIMARY KEY,
        "saleId" INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE ON UPDATE CASCADE,
        "amount" DOUBLE PRECISION NOT NULL,
        "method" "PaymentMethod" NOT NULL,
        "userId" INTEGER REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `).catch(() => {});
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "sale_payments_saleId_idx" ON sale_payments("saleId")`
    ).catch(() => {});

    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS settings (
        id SERIAL PRIMARY KEY,
        key TEXT UNIQUE NOT NULL,
        value TEXT NOT NULL
      )
    `).catch(() => {});

    // Convert role column from enum to text for custom role support
    await prisma.$executeRawUnsafe(
      `ALTER TABLE users ALTER COLUMN role TYPE TEXT USING role::TEXT`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `ALTER TABLE users ALTER COLUMN role SET DEFAULT 'CASHIER'`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(`DROP TYPE IF EXISTS "Role"`).catch(() => {});

    // Transfer price tracking columns
    await prisma.$executeRawUnsafe(
      `ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS "costPrice" DOUBLE PRECISION NOT NULL DEFAULT 0`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS "unitPrice" DOUBLE PRECISION NOT NULL DEFAULT 0`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS "totalValue" DOUBLE PRECISION NOT NULL DEFAULT 0`
    ).catch(() => {});

    // Parent-variant hierarchy support
    await prisma.$executeRawUnsafe(
      `ALTER TABLE products ADD COLUMN IF NOT EXISTS "parentId" INTEGER REFERENCES products(id) ON DELETE CASCADE`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `ALTER TABLE products ADD COLUMN IF NOT EXISTS "isParent" BOOLEAN NOT NULL DEFAULT false`
    ).catch(() => {});
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "products_parentId_idx" ON products("parentId")`
    ).catch(() => {});

    // Legacy data migration for products without parentId / isParent set
    try {
      const unclassified = await prisma.product.findMany({
        where: { parentId: null, isParent: false, isActive: true },
        select: {
          id: true,
          name: true,
          category: true,
          price: true,
          costPrice: true,
          costPriceExpenses: true,
          description: true,
          barcode: true,
        },
      });

      if (unclassified.length > 0) {
        const { parseVariantProductName } = require("./utils/productNames");
        const parentMap = new Map();

        // Check existing database products that already have isParent = true
        const existingParents = await prisma.product.findMany({
          where: { isParent: true, isActive: true },
          select: { id: true, name: true },
        });
        for (const ep of existingParents) {
          parentMap.set(ep.name.trim().toLowerCase(), ep);
        }

        // Pass 1: Standalone products (no variant in name) become parent products
        for (const p of unclassified) {
          const { variantLabel, base } = parseVariantProductName(p.name);
          if (!variantLabel) {
            parentMap.set(base.trim().toLowerCase(), p);
            await prisma.product.update({
              where: { id: p.id },
              data: { isParent: true },
            }).catch(() => {});
          }
        }

        // Pass 2: Products with variant in name link to parent (or create base parent)
        for (const p of unclassified) {
          const { variantLabel, base } = parseVariantProductName(p.name);
          if (variantLabel) {
            const key = base.trim().toLowerCase();
            let parent = parentMap.get(key);
            if (!parent) {
              parent = await prisma.product.findFirst({
                where: { name: { equals: base.trim(), mode: "insensitive" }, isActive: true },
              });
              if (!parent) {
                parent = await prisma.product.create({
                  data: {
                    name: base.trim(),
                    variant: "Standard",
                    category: p.category,
                    price: p.price,
                    costPrice: p.costPrice,
                    costPriceExpenses: p.costPriceExpenses,
                    description: p.description,
                    isParent: true,
                    parentId: null,
                  },
                }).catch(() => null);
              } else {
                await prisma.product.update({
                  where: { id: parent.id },
                  data: { isParent: true },
                }).catch(() => {});
              }
              if (parent) {
                parentMap.set(key, parent);
              }
            }

            if (parent && parent.id !== p.id) {
              await prisma.product.update({
                where: { id: p.id },
                data: { parentId: parent.id, isParent: false },
              }).catch(() => {});
            } else {
              await prisma.product.update({
                where: { id: p.id },
                data: { isParent: true },
              }).catch(() => {});
            }
          }
        }
      }
    } catch (e) {
      console.error("[startup] Parent/variant migration warning:", e.message);
    }

    // Audit logs table and indexes
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id SERIAL PRIMARY KEY,
        "userId" INTEGER REFERENCES users(id) ON DELETE SET NULL,
        "userName" TEXT NOT NULL,
        "userRole" TEXT NOT NULL,
        action TEXT NOT NULL,
        entity TEXT NOT NULL,
        "entityId" TEXT,
        details TEXT,
        "branchId" INTEGER REFERENCES branches(id) ON DELETE SET NULL,
        "ipAddress" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `).catch(() => {});
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "audit_logs_createdAt_idx" ON audit_logs("createdAt")`).catch(() => {});
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "audit_logs_action_idx" ON audit_logs("action")`).catch(() => {});
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "audit_logs_entity_idx" ON audit_logs("entity")`).catch(() => {});
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "audit_logs_userId_idx" ON audit_logs("userId")`).catch(() => {});
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "audit_logs_branchId_idx" ON audit_logs("branchId")`).catch(() => {});

    // Multi-branch user assignment table (_UserBranches)
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "_UserBranches" (
        "A" INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        "B" INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
      )
    `).catch(() => {});
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "_UserBranches_AB_unique" ON "_UserBranches"("A", "B")`).catch(() => {});
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "_UserBranches_B_index" ON "_UserBranches"("B")`).catch(() => {});

    // Backfill _UserBranches from existing users.branchId
    await prisma.$executeRawUnsafe(`
      INSERT INTO "_UserBranches" ("A", "B")
      SELECT "branchId", "id" FROM users
      WHERE "branchId" IS NOT NULL
      ON CONFLICT DO NOTHING
    `).catch(() => {});
  } catch (err) {
    console.error("[startup] DB fixup warning:", err.message);
  }
}

// Allow the frontend to talk to this server
app.use(cors());
app.use(express.json());

// All API routes are prefixed with /api
app.use("/api/auth", authRoutes);
app.use("/api/products", productRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/sales", salesRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/users", userRoutes);
app.use("/api/suppliers", supplierRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/branches", branchRoutes);
app.use("/api/warehouses", warehouseRoutes);
app.use("/api/transfers", transferRoutes);
app.use("/api/tags", tagRoutes);
app.use("/api/purchase", purchaseRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/payments/paystack", paystackRoutes);
app.use("/api/storefront", storefrontRoutes);
app.use("/api/audit-logs", auditLogRoutes);
app.use("/api/shipping", shippingRoutes);
app.use("/api/overhead", overheadRoutes);
app.use("/api/branch-dashboard", branchDashboardRoutes);
app.use("/api/salaries", salaryRoutes);
app.use("/api/notifications", notificationRoutes);

// Simple health check so you can confirm the server is running
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", message: "POS server is running" });
});

// Catch-all for routes that don't exist
app.use((req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// Global error handler - logs the error and sends a clean response
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: "Something went wrong on the server" });
});

assertSchemaExists()
  .then(fixupDatabase)
  .then(() => {
    app.listen(PORT, () => {
      console.log(`POS server running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("[startup] FATAL: could not reach the database:", err.message);
    process.exit(1);
  });
