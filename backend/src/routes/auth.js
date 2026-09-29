// Handles login and logout for all user roles.

const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const prisma = require("../prisma/client");
const { authenticate } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");
const { normalizeUsername } = require("../utils/credentials");

const router = express.Router();

const USER_INCLUDE = {
  branches: { select: { id: true, name: true } },
  branch: { select: { id: true, name: true } },
};

// Usernames are compared trimmed and case-insensitively on BOTH sides. Older
// accounts were saved exactly as typed ("Lizzy ", "Jane"), so the stored value
// has to be trimmed too. An exact match wins if several rows collapse together.
async function findLoginUser(rawUsername) {
  const typed = String(rawUsername).trim();
  const rows = await prisma.$queryRaw`
    SELECT id FROM users WHERE lower(btrim(username)) = ${normalizeUsername(typed)}`;
  if (rows.length === 0) return null;
  const matches = await prisma.user.findMany({
    where: { id: { in: rows.map((r) => r.id) } },
    include: USER_INCLUDE,
  });
  if (matches.length === 1) return matches[0];
  return matches.find((u) => u.username.trim() === typed) || null;
}

// Signs a JWT and builds the user object the frontend stores. The token
// expires in 8 hours, enough for a full work shift.
function issueSession(user) {
  const branchIds = (user.branches || []).map((b) => b.id);
  if (user.branchId != null && !branchIds.includes(user.branchId)) {
    branchIds.unshift(user.branchId);
  }
  const branchId = user.branchId ?? (branchIds[0] || null);

  const token = jwt.sign(
    {
      id: user.id,
      username: user.username,
      role: user.role,
      fullName: user.fullName,
      branchId,
      branchIds,
      mustChangePassword: !!user.mustChangePassword,
    },
    process.env.JWT_SECRET,
    { expiresIn: "8h" }
  );

  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      branchId,
      branchIds,
      branches: user.branches || [],
      mustChangePassword: !!user.mustChangePassword,
    },
  };
}

// Login - checks credentials and returns a JWT token
router.post("/login", async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }

  try {
    const user = await findLoginUser(username);

    if (!user || !user.isActive) {
      logAudit(req, {
        action: "LOGIN_FAILED",
        entity: "Auth",
        details: `Failed login attempt for inactive or non-existent username: ${username}`,
      });
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const passwordMatch = await bcrypt.compare(password, user.password);
    if (!passwordMatch) {
      logAudit(req, {
        action: "LOGIN_FAILED",
        entity: "Auth",
        details: `Invalid password for username: ${username}`,
        userOverride: user,
      });
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const { token, user: publicUser } = issueSession(user);

    logAudit(req, {
      action: "LOGIN_SUCCESS",
      entity: "Auth",
      details: `User ${user.fullName} logged in successfully`,
      userOverride: user,
      branchId: publicUser.branchId,
    });

    res.json({ token, user: publicUser });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Login failed" });
  }
});

// Returns the currently logged-in user's info
router.get("/me", authenticate, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        branchId: true,
        mustChangePassword: true,
        branches: { select: { id: true, name: true } },
      },
    });

    if (!user) return res.status(404).json({ error: "User not found" });

    const branchIds = (user.branches || []).map((b) => b.id);
    if (user.branchId != null && !branchIds.includes(user.branchId)) {
      branchIds.unshift(user.branchId);
    }

    res.json({
      ...user,
      branchIds,
    });
  } catch (err) {
    res.status(500).json({ error: "Could not fetch user info" });
  }
});

// Lets any logged-in user change their own password. The current password is
// required so a till left signed in cannot be taken over by someone walking up.
router.post("/change-password", authenticate, async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: "Current and new password are required" });
  }
  if (String(newPassword).length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 characters" });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: "New password must be different from the current one" });
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || !user.isActive) return res.status(404).json({ error: "User not found" });

    const matches = await bcrypt.compare(currentPassword, user.password);
    if (!matches) {
      return res.status(400).json({ error: "Current password is incorrect" });
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { password: await bcrypt.hash(newPassword, 10), mustChangePassword: false },
      include: USER_INCLUDE,
    });

    logAudit(req, {
      action: "PASSWORD_CHANGED",
      entity: "User",
      entityId: user.id,
      details: `User ${user.fullName} changed their own password`,
    });

    // The old token still says mustChangePassword, so hand back a fresh one.
    res.json({ message: "Password updated", ...issueSession(updated) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not change password" });
  }
});

module.exports = router;
