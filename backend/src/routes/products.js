// Product management - add, update, delete, and search products.

const express = require("express");
const prisma = require("../prisma/client");
const transactionOptions = require("../prisma/transactionOptions");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { syncProductTags } = require("../utils/tagHelpers");
const { assertUniqueProductName, variantProductName, parseVariantProductName } = require("../utils/productNames");
const { logAudit } = require("../utils/auditLogger");

function sanitizeBranchIds(branchIds) {
  if (!Array.isArray(branchIds)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of branchIds) {
    const n = parseInt(raw, 10);
    if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function sanitizeBarcode(barcode) {
  if (barcode == null) return null;
  const t = String(barcode).trim();
  return t === "" ? null : t;
}

const router = express.Router();

router.use(authenticate);

const productInclude = {
  inventory: true,
  branches: { select: { id: true, name: true } },
  productTags: { include: { tag: { select: { id: true, name: true, group: true } } } },
  parent: { select: { id: true, name: true } },
  variants: {
    where: { isActive: true },
    select: {
      id: true,
      name: true,
      variant: true,
      price: true,
      costPrice: true,
      costPriceExpenses: true,
      barcode: true,
      inventory: { select: { quantity: true, lowStockAlert: true } },
    },
    orderBy: { name: "asc" },
  },
};

function mapProduct(p) {
  if (!p) return p;
  const { productTags: pts, ...rest } = p;
  return {
    ...rest,
    tags: (pts || []).map((pt) => ({
      id: pt.tag.id,
      name: pt.tag.name,
      group: pt.tag.group,
      quantity: pt.quantity,
      productTagId: pt.id,
    })),
  };
}

// Get all active products, with their current stock levels
// Pass ?branchId=X to filter products assigned to a specific branch
// Pass ?view=parents to only get parent products
router.get("/", async (req, res) => {
  try {
    const { search, category, branchId, view } = req.query;

    const conditions = [{ isActive: true }];
    if (view === "parents") {
      conditions.push({
        OR: [
          { isParent: true },
          { parentId: null },
        ],
      });
    } else if (view === "variants") {
      conditions.push({
        isParent: false,
        parentId: { not: null },
      });
    }
    if (search) {
      conditions.push({
        OR: [
          { name: { contains: search, mode: "insensitive" } },
          { variant: { contains: search, mode: "insensitive" } },
          { barcode: { contains: search, mode: "insensitive" } },
          { category: { contains: search, mode: "insensitive" } },
          {
            productTags: {
              some: { tag: { name: { contains: search, mode: "insensitive" } } },
            },
          },
        ],
      });
    }
    if (category) conditions.push({ category: { equals: category, mode: "insensitive" } });
    if (branchId) {
      const bid = parseInt(branchId, 10);
      conditions.push({
        branchInventory: {
          some: {
            branchId: bid,
            quantity: { gt: 0 },
          },
        },
      });
    }
    const where = conditions.length === 1 ? conditions[0] : { AND: conditions };

    const products = await prisma.product.findMany({
      where,
      include: {
        ...productInclude,
        ...(branchId
          ? {
              branchInventory: {
                where: { branchId: parseInt(branchId) },
              },
            }
          : {}),
      },
      orderBy: [{ name: "asc" }, { variant: "asc" }],
    });
    res.json(products.map(mapProduct));
  } catch (err) {
    console.error("[GET /products]", err.message);
    res.status(500).json({ error: "Could not fetch products" });
  }
});

router.get("/meta/categories", async (req, res) => {
  try {
    const categories = await prisma.product.findMany({
      where: { isActive: true },
      select: { category: true },
      distinct: ["category"],
      orderBy: { category: "asc" },
    });
    res.json(categories.map((c) => c.category));
  } catch (err) {
    res.status(500).json({ error: "Could not fetch categories" });
  }
});

// Look up by barcode BEFORE /:id wildcard
router.get("/barcode/:barcode", async (req, res) => {
  try {
    const product = await prisma.product.findUnique({
      where: { barcode: req.params.barcode },
      include: productInclude,
    });
    if (!product || !product.isActive) {
      return res.status(404).json({ error: "Product not found" });
    }
    res.json(mapProduct(product));
  } catch (err) {
    res.status(500).json({ error: "Barcode lookup failed" });
  }
});

// Get a single product by ID
router.get("/:id", async (req, res) => {
  try {
    const product = await prisma.product.findUnique({
      where: { id: parseInt(req.params.id) },
      include: productInclude,
    });
    if (!product) return res.status(404).json({ error: "Product not found" });
    res.json(mapProduct(product));
  } catch (err) {
    res.status(500).json({ error: "Could not fetch product" });
  }
});

// Add a new product - managers, branch managers, and admins
router.post("/", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("products.create"), async (req, res) => {
  const {
    name,
    category,
    price,
    costPrice,
    costPriceExpenses,
    barcode,
    description,
    quantity,
    lowStockAlert,
    supplier,
    branchIds,
    tags,
    parentId,
    isParent,
  } = req.body;

  const nameTrim = name != null ? String(name).trim() : "";
  const catTrim = category != null ? String(category).trim() : "";

  const hasParentId = parentId != null && String(parentId).trim() !== "";
  if (!hasParentId && (!nameTrim || !catTrim)) {
    return res.status(400).json({ error: "Name, category, selling price, and cost price are required" });
  }
  if (price === undefined || price === "" || costPrice === undefined || costPrice === "" || costPrice === null) {
    return res.status(400).json({ error: "Selling price and cost price are required" });
  }

  const priceNum = parseFloat(price);
  const costNum = parseFloat(costPrice);
  const rawCpe = req.body.overheadCost !== undefined ? req.body.overheadCost : req.body.costPriceExpenses;
  const cpeNum =
    rawCpe !== undefined && rawCpe !== "" && rawCpe !== null
      ? parseFloat(rawCpe)
      : 0;

  if (!Number.isFinite(priceNum) || priceNum < 0) {
    return res.status(400).json({ error: "Invalid selling price" });
  }
  if (!Number.isFinite(costNum) || costNum < 0) {
    return res.status(400).json({ error: "Invalid cost price" });
  }
  if (!Number.isFinite(cpeNum) || cpeNum < 0) {
    return res.status(400).json({ error: "Invalid overhead cost" });
  }

  const qtyParsed = parseInt(String(quantity ?? "0"), 10);
  const qty = Number.isFinite(qtyParsed) ? Math.max(0, qtyParsed) : 0;
  const lowParsed = parseInt(String(lowStockAlert ?? "10"), 10);
  const low = Number.isFinite(lowParsed) && lowParsed >= 0 ? lowParsed : 10;

  const barcodeClean = sanitizeBarcode(barcode);
  const bids = sanitizeBranchIds(branchIds);
  const supplierClean = supplier != null && String(supplier).trim() !== "" ? String(supplier).trim() : null;

  try {
    const product = await prisma.$transaction(async (tx) => {
      // If creating variant(s) linked to an existing parent
      if (parentId != null && String(parentId).trim() !== "") {
        const pId = parseInt(parentId, 10);
        const parentRecord = await tx.product.findUnique({
          where: { id: pId },
          include: {
            productTags: { include: { tag: true } },
            inventory: true,
          },
        });
        if (!parentRecord) {
          const err = new Error("Parent product not found");
          err.statusCode = 404;
          throw err;
        }

        const hasVariantTags = Array.isArray(tags) && tags.length > 0;
        if (hasVariantTags) {
          const existingTags = (parentRecord.productTags || []).map((pt) => ({
            name: pt.tag.name,
            group: pt.tag.group,
            quantity: pt.quantity,
          }));
          const existingTagNames = new Set(existingTags.map((t) => t.name.toLowerCase()));

          const newTagsToAdd = [];
          for (const t of tags) {
            if (!t || !t.name) continue;
            const nm = String(t.name).trim();
            if (!nm) continue;
            newTagsToAdd.push({
              name: nm,
              group: t.group ?? null,
              quantity: t.quantity != null && Number.isFinite(Number(t.quantity)) ? Number(t.quantity) : null,
            });
          }

          const createdVariants = [];
          for (const t of newTagsToAdd) {
            const label = t.name;
            const vName = variantProductName(parentRecord.name, label);
            await assertUniqueProductName(tx, vName);

            const vQty =
              t.quantity != null && Number.isFinite(Number(t.quantity))
                ? Math.max(0, Number(t.quantity))
                : qty;

            const v = await tx.product.create({
              data: {
                name: vName,
                variant: label,
                category: catTrim || parentRecord.category,
                price: priceNum,
                costPrice: costNum,
                costPriceExpenses: cpeNum,
                barcode: null,
                description: description != null ? String(description) : parentRecord.description,
                isParent: false,
                parentId: pId,
                inventory: {
                  create: {
                    quantity: vQty,
                    lowStockAlert: low,
                    supplier: supplierClean || parentRecord.inventory?.supplier,
                  },
                },
                branches: bids.length ? { connect: bids.map((id) => ({ id })) } : undefined,
                createdById: req.user.id,
              },
            });
            createdVariants.push(v);
          }

          const combinedTags = [...existingTags];
          for (const t of newTagsToAdd) {
            if (!existingTagNames.has(t.name.toLowerCase())) {
              combinedTags.push(t);
              existingTagNames.add(t.name.toLowerCase());
            }
          }
          await syncProductTags(tx, pId, combinedTags);

          return tx.product.findUnique({
            where: { id: createdVariants[0]?.id || pId },
            include: productInclude,
          });
        }

        // Single variant creation
        const vName = nameTrim || variantProductName(parentRecord.name, req.body.variant || "Standard");
        await assertUniqueProductName(tx, vName);
        const variantLabel = req.body.variant
          ? String(req.body.variant).trim()
          : (parseVariantProductName(vName).variantLabel || "Standard");

        const p = await tx.product.create({
          data: {
            name: vName,
            variant: variantLabel,
            category: catTrim || parentRecord.category,
            price: priceNum,
            costPrice: costNum,
            costPriceExpenses: cpeNum,
            barcode: barcodeClean,
            description: description != null ? String(description) : parentRecord.description,
            isParent: false,
            parentId: pId,
            inventory: {
              create: {
                quantity: qty,
                lowStockAlert: low,
                supplier: supplierClean || parentRecord.inventory?.supplier,
              },
            },
            branches: bids.length ? { connect: bids.map((id) => ({ id })) } : undefined,
            createdById: req.user.id,
          },
        });
        if (tags !== undefined) {
          await syncProductTags(tx, p.id, tags);
        }
        return tx.product.findUnique({
          where: { id: p.id },
          include: productInclude,
        });
      }

      // Check unique parent name
      await assertUniqueProductName(tx, nameTrim);

      const hasVariantTags = Array.isArray(tags) && tags.length > 0;

      // Create parent product
      const parent = await tx.product.create({
        data: {
          name: nameTrim,
          variant: "Standard",
          category: catTrim,
          price: priceNum,
          costPrice: costNum,
          costPriceExpenses: cpeNum,
          barcode: barcodeClean,
          description: description != null ? String(description) : "",
          isParent: true,
          parentId: null,
          inventory: {
            create: {
              quantity: hasVariantTags ? 0 : qty,
              lowStockAlert: low,
              supplier: supplierClean,
            },
          },
          branches: bids.length ? { connect: bids.map((id) => ({ id })) } : undefined,
          createdById: req.user.id,
        },
      });

      if (hasVariantTags) {
        await syncProductTags(tx, parent.id, tags);

        // Create variants for each tag
        for (const t of tags) {
          if (!t || !t.name) continue;
          const label = String(t.name).trim();
          const vName = variantProductName(nameTrim, label);
          await assertUniqueProductName(tx, vName);
          const vQty =
            t.quantity != null && Number.isFinite(Number(t.quantity))
              ? Math.max(0, Number(t.quantity))
              : qty;

          await tx.product.create({
            data: {
              name: vName,
              variant: label,
              category: catTrim,
              price: priceNum,
              costPrice: costNum,
              costPriceExpenses: cpeNum,
              barcode: null,
              description: description != null ? String(description) : "",
              isParent: false,
              parentId: parent.id,
              inventory: {
                create: {
                  quantity: vQty,
                  lowStockAlert: low,
                  supplier: supplierClean,
                },
              },
              branches: bids.length ? { connect: bids.map((id) => ({ id })) } : undefined,
              createdById: req.user.id,
            },
          });
        }
      }

      return tx.product.findUnique({
        where: { id: parent.id },
        include: productInclude,
      });
    }, transactionOptions);

    res.status(201).json(mapProduct(product));

    logAudit(req, {
      action: "CREATE_PRODUCT",
      entity: "Product",
      entityId: product.id,
      details: {
        name: product.name,
        category: product.category,
        price: product.price,
        isParent: product.isParent,
      },
    });
  } catch (err) {
    console.error("[POST /products]", err);
    if (err.code === "P2002") {
      const tgt = err.meta?.target;
      const isBarcode = Array.isArray(tgt)
        ? tgt.includes("barcode") || tgt.some((x) => String(x).includes("barcode"))
        : typeof tgt === "string" && tgt.includes("barcode");
      return res.status(409).json({
        error: isBarcode
          ? "A product with that barcode already exists"
          : err.message?.includes("already exists")
            ? err.message
            : "A product with that name already exists",
      });
    }
    res.status(500).json({
      error: err.message || "Could not create product",
    });
  }
});

// Update product details
router.put("/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("products.edit"), async (req, res) => {
  const { name, category, price, costPrice, costPriceExpenses, barcode, description, branchIds, tags } = req.body;
  const id = parseInt(req.params.id, 10);

  const nameTrim = name != null ? String(name).trim() : "";
  const catTrim = category != null ? String(category).trim() : "";

  if (
    !Number.isInteger(id) ||
    id <= 0 ||
    !nameTrim ||
    !catTrim ||
    price === undefined ||
    price === "" ||
    costPrice === undefined ||
    costPrice === "" ||
    costPrice === null
  ) {
    return res.status(400).json({ error: "Name, category, selling price, and cost price are required" });
  }

  const priceNum = parseFloat(price);
  const costNum = parseFloat(costPrice);
  const rawCpe = req.body.overheadCost !== undefined ? req.body.overheadCost : req.body.costPriceExpenses;
  const cpeNum =
    rawCpe !== undefined && rawCpe !== "" && rawCpe !== null
      ? parseFloat(rawCpe)
      : 0;

  if (!Number.isFinite(priceNum) || priceNum < 0) {
    return res.status(400).json({ error: "Invalid selling price" });
  }
  if (!Number.isFinite(costNum) || costNum < 0) {
    return res.status(400).json({ error: "Invalid cost price" });
  }
  if (!Number.isFinite(cpeNum) || cpeNum < 0) {
    return res.status(400).json({ error: "Invalid overhead cost" });
  }

  const barcodeClean = sanitizeBarcode(barcode);
  const bids = Array.isArray(branchIds) ? sanitizeBranchIds(branchIds) : null;

  try {
    const product = await prisma.$transaction(async (tx) => {
      const existing = await tx.product.findUnique({
        where: { id },
        include: { variants: true },
      });
      if (!existing) {
        const err = new Error("Product not found");
        err.status = 404;
        throw err;
      }

      await assertUniqueProductName(tx, nameTrim, id);

      const isParentProduct = existing.isParent || existing.parentId == null;

      if (!isParentProduct) {
        // ── Single Variant Edit: update only this variant row ──
        const variantData = {
          name: nameTrim,
          category: catTrim,
          price: priceNum,
          costPrice: costNum,
          costPriceExpenses: cpeNum,
          barcode: barcodeClean,
          description: description != null ? String(description) : "",
        };
        if (bids !== null) {
          variantData.branches = { set: bids.map((bid) => ({ id: bid })) };
        }
        await tx.product.update({ where: { id }, data: variantData });
        if (tags !== undefined) {
          await syncProductTags(tx, id, tags);
        }
        return tx.product.findUnique({
          where: { id },
          include: productInclude,
        });
      }

      // ── Parent Product Edit: update parent AND cascade to all variants ──
      const parentData = {
        name: nameTrim,
        category: catTrim,
        price: priceNum,
        costPrice: costNum,
        costPriceExpenses: cpeNum,
        barcode: barcodeClean,
        description: description != null ? String(description) : "",
        isParent: true,
      };
      if (bids !== null) {
        parentData.branches = { set: bids.map((bid) => ({ id: bid })) };
      }
      await tx.product.update({ where: { id }, data: parentData });
      if (tags !== undefined) {
        await syncProductTags(tx, id, tags);
      }

      // Fetch all active variants of this parent
      const currentVariants = await tx.product.findMany({
        where: { parentId: id, isActive: true },
      });

      const sharedVariantUpdate = {
        category: catTrim,
        price: priceNum,
        costPrice: costNum,
        costPriceExpenses: cpeNum,
        description: description != null ? String(description) : "",
        ...(bids !== null ? { branches: { set: bids.map((bid) => ({ id: bid })) } } : {}),
      };

      if (Array.isArray(tags)) {
        // Tag chips provided: synchronize variants (add new, update existing, soft-delete removed)
        const tagMap = new Map();
        for (const t of tags) {
          if (t && t.name) {
            tagMap.set(String(t.name).trim().toLowerCase(), t);
          }
        }

        for (const v of currentVariants) {
          const { variantLabel } = parseVariantProductName(v.name);
          const vKey = (variantLabel || v.variant || "").trim().toLowerCase();

          if (tagMap.has(vKey)) {
            // Variant kept: cascade shared fields + update base name
            const label = variantLabel || v.variant || tagMap.get(vKey).name;
            const updatedVName = variantProductName(nameTrim, label);
            await tx.product.update({
              where: { id: v.id },
              data: {
                ...sharedVariantUpdate,
                name: updatedVName,
              },
            });
            tagMap.delete(vKey);
          } else {
            // Variant removed in tags list: soft delete
            await tx.product.update({
              where: { id: v.id },
              data: { isActive: false },
            });
          }
        }

        // Add brand new variants for any remaining tags
        for (const [_, newTag] of tagMap) {
          const label = String(newTag.name).trim();
          const newVName = variantProductName(nameTrim, label);
          await assertUniqueProductName(tx, newVName);
          const vQty =
            newTag.quantity != null && Number.isFinite(Number(newTag.quantity))
              ? Math.max(0, Number(newTag.quantity))
              : 0;

          await tx.product.create({
            data: {
              name: newVName,
              variant: label,
              category: catTrim,
              price: priceNum,
              costPrice: costNum,
              costPriceExpenses: cpeNum,
              barcode: null,
              description: description != null ? String(description) : "",
              isParent: false,
              parentId: id,
              inventory: {
                create: {
                  quantity: vQty,
                  lowStockAlert: 10,
                },
              },
              branches: bids !== null && bids.length ? { connect: bids.map((bid) => ({ id: bid })) } : undefined,
              createdById: req.user.id,
            },
          });
        }
      } else {
        // No tags array passed: cascade shared fields & new name to all existing variants
        for (const v of currentVariants) {
          const { variantLabel } = parseVariantProductName(v.name);
          const label = variantLabel || v.variant;
          const updatedVName = label ? variantProductName(nameTrim, label) : v.name;
          await tx.product.update({
            where: { id: v.id },
            data: {
              ...sharedVariantUpdate,
              name: updatedVName,
            },
          });
        }
      }

      return tx.product.findUnique({
        where: { id },
        include: productInclude,
      });
    }, transactionOptions);

    res.json(mapProduct(product));

    logAudit(req, {
      action: "UPDATE_PRODUCT",
      entity: "Product",
      entityId: id,
      details: {
        name: product.name,
        category: product.category,
        price: product.price,
      },
    });
  } catch (err) {
    console.error("[PUT /products/:id]", err);
    if (err.code === "P2002") {
      const tgt = err.meta?.target;
      const isBarcode = Array.isArray(tgt)
        ? tgt.includes("barcode") || tgt.some((x) => String(x).includes("barcode"))
        : typeof tgt === "string" && tgt.includes("barcode");
      return res.status(409).json({
        error: isBarcode
          ? "A product with that barcode already exists"
          : err.message?.includes("already exists")
            ? err.message
            : "A product with that name already exists",
      });
    }
    res.status(500).json({
      error: err.message || "Could not update product",
    });
  }
});

// Soft delete - we mark it inactive rather than removing it from the database
router.delete("/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("products.delete"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.product.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Product not found" });

    if (existing.isParent || existing.parentId == null) {
      // Soft-delete parent AND its child variants
      await prisma.$transaction([
        prisma.product.update({ where: { id }, data: { isActive: false } }),
        prisma.product.updateMany({ where: { parentId: id }, data: { isActive: false } }),
      ]);
    } else {
      // Soft-delete only this variant
      await prisma.product.update({
        where: { id },
        data: { isActive: false },
      });
    }

    logAudit(req, {
      action: "DELETE_PRODUCT",
      entity: "Product",
      entityId: id,
      details: `Product #${id} (${existing.name}) removed`,
    });

    res.json({ message: "Product removed" });
  } catch (err) {
    res.status(500).json({ error: "Could not remove product" });
  }
});

module.exports = router;
