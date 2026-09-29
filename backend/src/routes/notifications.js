// In-app notifications for the signed-in user.

const express = require("express");
const prisma = require("../prisma/client");
const { authenticate } = require("../middleware/auth");
const { runFinanceChecks } = require("../utils/notify");

const router = express.Router();
router.use(authenticate);

router.get("/", async (req, res) => {
  try {
    // Paydays turn due with the calendar, not with any write, so polling is
    // what notices them. Throttled inside runFinanceChecks.
    if (req.user.role !== "CASHIER") await runFinanceChecks();

    const [items, unread] = await Promise.all([
      prisma.notification.findMany({
        where: { userId: req.user.id },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
      prisma.notification.count({ where: { userId: req.user.id, readAt: null } }),
    ]);
    res.json({ items, unread });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load notifications" });
  }
});

router.post("/read-all", async (req, res) => {
  try {
    await prisma.notification.updateMany({
      where: { userId: req.user.id, readAt: null },
      data: { readAt: new Date() },
    });
    res.json({ message: "All read" });
  } catch {
    res.status(500).json({ error: "Could not update notifications" });
  }
});

router.post("/:id/read", async (req, res) => {
  try {
    await prisma.notification.updateMany({
      where: { id: parseInt(req.params.id, 10), userId: req.user.id, readAt: null },
      data: { readAt: new Date() },
    });
    res.json({ message: "Read" });
  } catch {
    res.status(500).json({ error: "Could not update the notification" });
  }
});

module.exports = router;
