const express = require("express");
const prisma = require("../prisma/client");
const { authenticate, authorize } = require("../middleware/auth");

const router = express.Router();

// Strictly Sys Admin only
router.use(authenticate);
router.use(authorize("ADMIN"));

// GET /api/audit-logs - Paginated and filtered system activity logs
router.get("/", async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const skip = (page - 1) * limit;

    const { search, entity, action, userId, branchId, startDate, endDate } = req.query;

    const where = {};

    if (entity && entity.trim()) {
      where.entity = entity.trim();
    }

    if (action && action.trim()) {
      where.action = action.trim();
    }

    if (userId) {
      const uId = parseInt(userId, 10);
      if (!Number.isNaN(uId)) where.userId = uId;
    }

    if (branchId) {
      const bId = parseInt(branchId, 10);
      if (!Number.isNaN(bId)) where.branchId = bId;
    }

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        where.createdAt.lte = end;
      }
    }

    if (search && search.trim()) {
      const q = search.trim();
      where.OR = [
        { userName: { contains: q, mode: "insensitive" } },
        { action: { contains: q, mode: "insensitive" } },
        { entity: { contains: q, mode: "insensitive" } },
        { details: { contains: q, mode: "insensitive" } },
        { entityId: { contains: q, mode: "insensitive" } },
        { ipAddress: { contains: q, mode: "insensitive" } },
      ];
    }

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        include: {
          branch: { select: { id: true, name: true } },
          user: { select: { id: true, username: true, fullName: true, role: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.auditLog.count({ where }),
    ]);

    // Summary counts for dashboard metrics
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const [todayCount, totalSystemLogs] = await Promise.all([
      prisma.auditLog.count({ where: { createdAt: { gte: startOfToday } } }),
      prisma.auditLog.count(),
    ]);

    res.json({
      logs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
      stats: {
        totalSystemLogs,
        todayCount,
      },
    });
  } catch (err) {
    console.error("[auditLogs.get]", err);
    res.status(500).json({ error: "Could not fetch audit logs" });
  }
});

// GET /api/audit-logs/filters - Returns unique entities and actions for UI filters
router.get("/filters", async (req, res) => {
  try {
    const [entitiesRaw, actionsRaw, users] = await Promise.all([
      prisma.auditLog.findMany({
        select: { entity: true },
        distinct: ["entity"],
        orderBy: { entity: "asc" },
      }),
      prisma.auditLog.findMany({
        select: { action: true },
        distinct: ["action"],
        orderBy: { action: "asc" },
      }),
      prisma.user.findMany({
        select: { id: true, fullName: true, username: true, role: true },
        orderBy: { fullName: "asc" },
      }),
    ]);

    res.json({
      entities: entitiesRaw.map((r) => r.entity).filter(Boolean),
      actions: actionsRaw.map((r) => r.action).filter(Boolean),
      users,
    });
  } catch (err) {
    console.error("[auditLogs.filters]", err);
    res.status(500).json({ error: "Could not fetch filter options" });
  }
});

module.exports = router;

