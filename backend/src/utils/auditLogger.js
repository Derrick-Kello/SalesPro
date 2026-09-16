const prisma = require("../prisma/client");

/**
 * Record an audit log entry. Does not throw errors so it never interrupts business logic.
 * @param {object} req - Express request (used to pull req.user and client IP)
 * @param {object} params
 * @param {string} params.action - e.g. "CREATE_SALE", "UPDATE_PRODUCT", "USER_LOGIN"
 * @param {string} params.entity - e.g. "Sale", "Product", "User", "Inventory", "Expense"
 * @param {string|number} [params.entityId] - ID of affected entity
 * @param {string|object} [params.details] - Human-readable or object details
 * @param {number} [params.branchId] - associated branch ID if applicable
 * @param {object} [params.userOverride] - optional explicit user info (e.g. for login events)
 */
async function logAudit(req, { action, entity, entityId, details, branchId, userOverride }) {
  try {
    const user = userOverride || req?.user;
    const ipAddress =
      req?.headers?.["x-forwarded-for"] ||
      req?.headers?.["x-real-ip"] ||
      req?.socket?.remoteAddress ||
      null;

    let detailString = null;
    if (details != null) {
      detailString = typeof details === "object" ? JSON.stringify(details) : String(details);
    }

    const userName = user?.fullName
      ? `${user.fullName} (${user.username || "user"})`
      : user?.username || "System";
    const userRole = user?.role || "SYSTEM";
    const bId = branchId != null ? parseInt(branchId, 10) : (user?.branchId ? parseInt(user.branchId, 10) : null);

    const clientIp = typeof ipAddress === "string" ? ipAddress.split(",")[0].trim() : null;

    await prisma.auditLog.create({
      data: {
        userId: user?.id ? parseInt(user.id, 10) : null,
        userName,
        userRole,
        action: String(action),
        entity: String(entity),
        entityId: entityId != null ? String(entityId) : null,
        details: detailString,
        branchId: Number.isNaN(bId) ? null : bId,
        ipAddress: clientIp,
      },
    });
  } catch (err) {
    console.error("[logAudit] Warning: Failed to record audit log:", err.message);
  }
}

module.exports = { logAudit };

