// Set a new random password for a user and print it once.
//   node scripts/reset-admin-password.js [username]
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const prisma = require("../src/prisma/client");

const username = process.argv[2] || "admin";

(async () => {
  const plain = crypto.randomBytes(9).toString("base64url");
  const user = await prisma.user.update({
    where: { username },
    data: { password: await bcrypt.hash(plain, 10) },
  });
  console.log(`${user.username} (${user.fullName}, ${user.role})`);
  console.log(`TEMPORARY PASSWORD: ${plain}`);
  console.log("Change it on first login.");
  await prisma.$disconnect();
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
