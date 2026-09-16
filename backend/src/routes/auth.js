// Handles login and logout for all user roles.

const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const prisma = require("../prisma/client");
const { authenticate } = require("../middleware/auth");
const { logAudit } = require("../utils/auditLogger");

const router = express.Router();

// Login - checks credentials and returns a JWT token
router.post("/login", async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { username },
      include: {
        branches: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
      },
    });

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

    // Build list of all assigned branch IDs (from many-to-many plus primary branch)
    const branchIds = (user.branches || []).map((b) => b.id);
    if (user.branchId != null && !branchIds.includes(user.branchId)) {
      branchIds.unshift(user.branchId);
    }

    // Sign a token that expires in 8 hours - enough for a full work shift
    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,
        role: user.role,
        fullName: user.fullName,
        branchId: user.branchId ?? (branchIds[0] || null),
        branchIds,
      },
      process.env.JWT_SECRET,
      { expiresIn: "8h" }
    );

    logAudit(req, {
      action: "LOGIN_SUCCESS",
      entity: "Auth",
      details: `User ${user.fullName} logged in successfully`,
      userOverride: user,
      branchId: user.branchId ?? (branchIds[0] || null),
    });

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        branchId: user.branchId ?? (branchIds[0] || null),
        branchIds,
        branches: user.branches || [],
      },
    });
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

module.exports = router;
