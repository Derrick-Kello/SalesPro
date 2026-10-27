// User management - admins and authorized branch managers can manage users.

const express = require("express");
const bcrypt = require("bcryptjs");
const prisma = require("../prisma/client");
const { authenticate, authorize, checkPermission } = require("../middleware/auth");
const { getUserBranchIds } = require("../utils/branchScope");
const { logAudit } = require("../utils/auditLogger");
const { generateTempPassword, normalizeUsername } = require("../utils/credentials");
const { loadCommissionTiers, loadPrimaryHolders, primaryIdsOf, clashesWith, describeClashes } = require("../utils/commissionRules");
const { pickPrimaries } = require("../utils/userBranches");

const router = express.Router();

/**
 * Each branch can have only one primary person whose role earns commission.
 * Returns an error message when this person would share one, else null.
 */
async function primaryClashError({ userId = null, role, isActive, primaryIds }) {
  if (!isActive || !primaryIds.length) return null;
  const { earns } = await loadCommissionTiers(prisma);
  if (!earns(role)) return null;
  const others = (await loadPrimaryHolders(prisma)).filter((h) => h.id !== userId && earns(h.role));
  const clashes = clashesWith(primaryIds, others);
  if (!clashes.length) return null;
  const branches = await prisma.branch.findMany({ where: { id: { in: clashes.map((c) => c.branchId) } }, select: { id: true, name: true } });
  const names = Object.fromEntries(branches.map((b) => [b.id, b.name.trim()]));
  return `Each branch can have only one primary person on commission. Already primary: ${describeClashes(clashes, names)}`;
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
        primaryBranches: { select: { id: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const enriched = users.map(({ primaryBranches, ...u }) => {
      // Primary branches first, the main one leading.
      const primaryBranchIds = primaryIdsOf({ branchId: u.branchId, primaryBranches });
      const bIds = (u.branches || []).map((b) => b.id).filter((id) => !primaryBranchIds.includes(id));
      return { ...u, primaryBranchIds, branchIds: [...primaryBranchIds, ...bIds] };
    });

    res.json(enriched);
  } catch (err) {
    console.error("[users.get]", err);
    res.status(500).json({ error: "Could not fetch users" });
  }
});

// Who holds each branch as primary for commission, so the user form can show
// which branches are taken before saving.
router.get("/commission-primaries", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("users.view"), async (req, res) => {
  try {
    const [{ earns, earningRoles }, holders] = await Promise.all([loadCommissionTiers(prisma), loadPrimaryHolders(prisma)]);
    res.json({
      earningRoles,
      holders: holders
        .filter((h) => earns(h.role))
        .map((h) => ({ userId: h.id, fullName: h.fullName, branchIds: h.primaryIds })),
    });
  } catch (err) {
    console.error("[users.commissionPrimaries]", err);
    res.status(500).json({ error: "Could not load primary branches" });
  }
});

// Create user - supports multi-branch assignment
router.post("/", authorize("ADMIN", "BRANCH_MANAGER", "MANAGER"), checkPermission("users.create"), async (req, res) => {
  const { fullName, role, branchId, branchIds, primaryBranchId, primaryBranchIds } = req.body;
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
    const primary = pickPrimaries({
      requested: primaryBranchIds,
      mainRequested: primaryBranchId,
      assignedIds: targetBranchIds,
      isAdmin: req.user.role === "ADMIN",
    });
    if (primary.error) return res.status(primary.status || 400).json({ error: primary.error });
    const primaryId = primary.mainId;
    const clash = await primaryClashError({ role: role || "CASHIER", isActive: true, primaryIds: primary.primaryIds });
    if (clash) return res.status(400).json({ error: clash });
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
        primaryBranches: primary.primaryIds.length ? { connect: primary.primaryIds.map((id) => ({ id })) } : undefined,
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
        primaryBranchIds: primary.primaryIds,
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
  const { fullName, role, password, isActive, branchId, branchIds, primaryBranchId, primaryBranchIds, resetPassword } = req.body;
  const id = parseInt(req.params.id, 10);

  try {
    const existing = await prisma.user.findUnique({
      where: { id },
      include: { branches: { select: { id: true } }, primaryBranches: { select: { id: true } } },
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

    let primaryIds = primaryIdsOf(existing);
    const isAdmin = req.user.role === "ADMIN";
    if (branchIds !== undefined || primaryBranchIds !== undefined || primaryBranchId !== undefined) {
      let assigned;
      if (branchIds !== undefined) {
        assigned = Array.isArray(branchIds)
          ? branchIds.map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n))
          : [];
        data.branches = { set: assigned.map((id) => ({ id })) };
      } else {
        // Change only which assigned branches are primary.
        assigned = (existing.branches || []).map((b) => b.id);
        if (existing.branchId != null && !assigned.includes(existing.branchId)) assigned.push(existing.branchId);
      }
      const primary = pickPrimaries({ requested: primaryBranchIds, mainRequested: primaryBranchId, assignedIds: assigned, existing, isAdmin });
      if (primary.error) return res.status(primary.status || 400).json({ error: primary.error });
      data.branchId = primary.mainId;
      primaryIds = primary.primaryIds;
      data.primaryBranches = { set: primaryIds.map((bid) => ({ id: bid })) };
    } else if (branchId !== undefined) {
      const b = branchId ? parseInt(branchId, 10) : null;
      data.branchId = b;
      data.branches = { set: b ? [{ id: b }] : [] };
      primaryIds = b ? [b] : [];
      data.primaryBranches = { set: primaryIds.map((bid) => ({ id: bid })) };
    }

    const clash = await primaryClashError({
      userId: id,
      role: data.role ?? existing.role,
      isActive: data.isActive ?? existing.isActive,
      primaryIds,
    });
    if (clash) return res.status(400).json({ error: clash });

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
        primaryBranchIds: primaryIds,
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
