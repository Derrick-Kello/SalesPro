// User management - admins and authorized branch managers can manage users.

const express = require("express");
const bcrypt = require("bcryptjs");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { getUserBranchIds } = require("../utils/branchScope");
const { logAudit } = require("../utils/auditLogger");
const { generateTempPassword, normalizeUsername } = require("../utils/credentials");

const router = express.Router();

/**
 * The primary branch is where the user physically works. It must be one of
 * their assigned branches. With none chosen it stays the current primary
 * while that is still assigned, so a save that does not mention it (an older
 * app, a rename) never moves it; otherwise it falls back to the first branch.
 * Returns { id } or { error }.
 */
function pickPrimaryBranch(requested, assignedIds, currentId = null) {
  if (requested == null || String(requested).trim() === "") {
    if (currentId != null && assignedIds.includes(currentId)) return { id: currentId };
    return { id: assignedIds[0] ?? null };
  }
  const id = parseInt(requested, 10);
  if (Number.isNaN(id) || !assignedIds.includes(id)) {
    return { error: "The primary branch must be one of the user's assigned branches" };
  }
  return { id };
}

/**
 * Super primary is for senior staff who confirm transfers across several
 * branches, so only an admin can grant or remove it. Returns { value } when
 * the request sets it, {} when it leaves it alone, or { error }.
 */
function pickSuperPrimary(req, current = false) {
  const raw = req.body.isSuperPrimary;
  if (raw === undefined) return {};
  const value = raw === true || raw === "true";
  if (value !== current && req.user.role !== "ADMIN") {
    return { error: "Only an administrator can make someone a super primary" };
  }
  return { value };
}

// All user management routes require authentication
router.use(authenticate);

// Get users - ADMIN sees all; BRANCH_MANAGER sees users in their supervised branches
router.get("/", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("users.view"), async (req, res) => {
  try {
    const where = {};
    if (req.user.role !== "ADMIN") {
      const allowedBranchIds = getUserBranchIds(req.user);
      if (allowedBranchIds.length === 0) {
        return res.json([]);
      }
      where.OR = [
        { branchId: { in: allowedBranchIds } },
        { branches: { some: { id: { in: allowedBranchIds } } } },
      ];
    }

    const users = await prisma.user.findMany({
      where,
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        isActive: true,
        createdAt: true,
        branchId: true,
        isSuperPrimary: true,
        branches: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const enriched = users.map((u) => {
      // Primary branch first.
      const bIds = (u.branches || []).map((b) => b.id).filter((id) => id !== u.branchId);
      if (u.branchId != null) bIds.unshift(u.branchId);
      return { ...u, branchIds: bIds };
    });

    res.json(enriched);
  } catch (err) {
    console.error("[users.get]", err);
    res.status(500).json({ error: "Could not fetch users" });
  }
});

// Create user - supports multi-branch assignment
router.post("/", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("users.create"), async (req, res) => {
  const { fullName, role, branchId, branchIds, primaryBranchId } = req.body;
  const username = normalizeUsername(req.body.username);

  if (!username || !fullName) {
    return res.status(400).json({ error: "Username and full name are required" });
  }
  if (/\s/.test(username)) {
    return res.status(400).json({ error: "Username cannot contain spaces" });
  }

  // Parse and normalize assigned branch IDs
  let targetBranchIds = [];
  if (Array.isArray(branchIds)) {
    targetBranchIds = branchIds.map((id) => parseInt(id, 10)).filter((n) => !Number.isNaN(n));
  } else if (branchId != null && String(branchId).trim() !== "") {
    const b = parseInt(branchId, 10);
    if (!Number.isNaN(b)) targetBranchIds = [b];
  }

  // Branch Manager security guards
  if (req.user.role === "BRANCH_MANAGER") {
    if (role === "ADMIN") {
      return res.status(403).json({ error: "Branch managers cannot create administrator accounts" });
    }
    const myBranches = getUserBranchIds(req.user);
    if (targetBranchIds.length === 0) {
      return res.status(400).json({ error: "You must assign the user to at least one of your supervised branches" });
    }
    const hasUnauthorizedBranch = targetBranchIds.some((id) => !myBranches.includes(id));
    if (hasUnauthorizedBranch) {
      return res.status(403).json({ error: "You can only assign users to branches you supervise" });
    }
  }

  try {
    // Case-insensitive so "Jane" cannot be created next to an existing "jane".
    const taken = await prisma.$queryRaw`
      SELECT id FROM users WHERE lower(btrim(username)) = ${username} LIMIT 1`;
    if (taken.length) return res.status(409).json({ error: "Username already exists" });

    // New users get a one-time code and must pick their own password on first login.
    const tempPassword = generateTempPassword();
    const hashed = await bcrypt.hash(tempPassword, 10);
    const primary = pickPrimaryBranch(primaryBranchId, targetBranchIds);
    if (primary.error) return res.status(400).json({ error: primary.error });
    const primaryId = primary.id;
    const superPrimary = pickSuperPrimary(req);
    if (superPrimary.error) return res.status(403).json({ error: superPrimary.error });

    const user = await prisma.user.create({
      data: {
        username,
        password: hashed,
        mustChangePassword: true,
        fullName,
        role: role || "CASHIER",
        branchId: primaryId,
        isSuperPrimary: superPrimary.value ?? false,
        branches: targetBranchIds.length > 0 ? { connect: targetBranchIds.map((id) => ({ id })) } : undefined,
      },
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        branchId: true,
        isSuperPrimary: true,
        branches: { select: { id: true, name: true } },
      },
    });

    logAudit(req, {
      action: "CREATE_USER",
      entity: "User",
      entityId: user.id,
      details: {
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        branchIds: targetBranchIds,
        primaryBranchId: primaryId,
        isSuperPrimary: user.isSuperPrimary,
      },
      branchId: primaryId,
    });

    res.status(201).json({ ...user, tempPassword });
  } catch (err) {
    if (err.code === "P2002") {
      return res.status(409).json({ error: "Username already exists" });
    }
    console.error("[users.create]", err);
    res.status(500).json({ error: "Could not create user" });
  }
});

// Update user
router.put("/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("users.edit"), async (req, res) => {
  const { fullName, role, password, isActive, branchId, branchIds, primaryBranchId, resetPassword } = req.body;
  const id = parseInt(req.params.id, 10);

  try {
    const existing = await prisma.user.findUnique({
      where: { id },
      include: { branches: { select: { id: true } } },
    });
    if (!existing) return res.status(404).json({ error: "User not found" });

    // Branch manager restrictions
    if (req.user.role === "BRANCH_MANAGER") {
      if (existing.role === "ADMIN") {
        return res.status(403).json({ error: "Branch managers cannot modify administrator accounts" });
      }
      if (role === "ADMIN") {
        return res.status(403).json({ error: "Branch managers cannot promote users to administrator" });
      }
      const myBranches = getUserBranchIds(req.user);
      const existingBranchIds = (existing.branches || []).map((b) => b.id);
      if (existing.branchId) existingBranchIds.push(existing.branchId);

      const belongsToMyBranch = existingBranchIds.some((bId) => myBranches.includes(bId));
      if (!belongsToMyBranch && req.user.id !== existing.id) {
        return res.status(403).json({ error: "You cannot modify a user outside of your supervised branches" });
      }

      if (branchIds !== undefined || branchId !== undefined) {
        const checkIds = Array.isArray(branchIds) ? branchIds.map(Number) : (branchId ? [Number(branchId)] : []);
        if (checkIds.some((bId) => !myBranches.includes(bId))) {
          return res.status(403).json({ error: "You can only assign users to branches you supervise" });
        }
      }
    }

    const data = {};
    if (fullName) data.fullName = fullName;
    if (role) data.role = role;
    if (isActive !== undefined) data.isActive = isActive;
    const superPrimary = pickSuperPrimary(req, existing.isSuperPrimary);
    if (superPrimary.error) return res.status(403).json({ error: superPrimary.error });
    if (superPrimary.value !== undefined) data.isSuperPrimary = superPrimary.value;
    // Any password an admin sets is temporary: the user picks their own on next login.
    let tempPassword;
    if (resetPassword) {
      tempPassword = generateTempPassword();
      data.password = await bcrypt.hash(tempPassword, 10);
      data.mustChangePassword = true;
    } else if (password) {
      data.password = await bcrypt.hash(password, 10);
      data.mustChangePassword = true;
    }

    if (branchIds !== undefined) {
      const cleanIds = Array.isArray(branchIds)
        ? branchIds.map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n))
        : [];
      const primary = pickPrimaryBranch(primaryBranchId, cleanIds, existing.branchId);
      if (primary.error) return res.status(400).json({ error: primary.error });
      data.branchId = primary.id;
      data.branches = {
        set: cleanIds.map((id) => ({ id })),
      };
    } else if (primaryBranchId !== undefined) {
      // Change only which assigned branch is primary.
      const assigned = (existing.branches || []).map((b) => b.id);
      if (existing.branchId != null && !assigned.includes(existing.branchId)) assigned.push(existing.branchId);
      const primary = pickPrimaryBranch(primaryBranchId, assigned);
      if (primary.error) return res.status(400).json({ error: primary.error });
      data.branchId = primary.id;
    } else if (branchId !== undefined) {
      const b = branchId ? parseInt(branchId, 10) : null;
      data.branchId = b;
      if (b) {
        data.branches = { set: [{ id: b }] };
      } else {
        data.branches = { set: [] };
      }
    }

    const user = await prisma.user.update({
      where: { id },
      data,
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        isActive: true,
        branchId: true,
        isSuperPrimary: true,
        branches: { select: { id: true, name: true } },
      },
    });

    logAudit(req, {
      action: "UPDATE_USER",
      entity: "User",
      entityId: user.id,
      details: {
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        isActive: user.isActive,
        branchId: user.branchId,
        isSuperPrimary: user.isSuperPrimary,
        passwordReset: !!data.password,
      },
      branchId: user.branchId,
    });

    res.json(tempPassword ? { ...user, tempPassword } : user);
  } catch (err) {
    console.error("[users.update]", err);
    res.status(500).json({ error: "Could not update user" });
  }
});

// Deactivate a user
router.delete("/:id", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("users.deactivate"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const existing = await prisma.user.findUnique({
      where: { id },
      include: { branches: { select: { id: true } } },
    });
    if (!existing) return res.status(404).json({ error: "User not found" });

    if (req.user.role === "BRANCH_MANAGER") {
      if (existing.role === "ADMIN") {
        return res.status(403).json({ error: "Branch managers cannot deactivate administrator accounts" });
      }
      const myBranches = getUserBranchIds(req.user);
      const existingBranchIds = (existing.branches || []).map((b) => b.id);
      if (existing.branchId) existingBranchIds.push(existing.branchId);

      const belongsToMyBranch = existingBranchIds.some((bId) => myBranches.includes(bId));
      if (!belongsToMyBranch) {
        return res.status(403).json({ error: "You cannot deactivate a user outside of your supervised branches" });
      }
    }

    await prisma.user.update({ where: { id }, data: { isActive: false } });

    logAudit(req, {
      action: "DEACTIVATE_USER",
      entity: "User",
      entityId: id,
      details: `User ${existing.fullName} (${existing.username}) deactivated`,
      branchId: existing.branchId,
    });

    res.json({ message: "User deactivated" });
  } catch (err) {
    console.error("[users.deactivate]", err);
    res.status(500).json({ error: "Could not deactivate user" });
  }
});

module.exports = router;
