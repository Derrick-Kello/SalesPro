// Receipt confirmation for stock transfers.
//
// A transfer to a branch that has a receiver (an active user whose primary
// branch it is and who holds "transfers.receive") waits as PENDING: stock
// leaves the source straight away but only reaches the destination when the
// receiver ticks off what arrived. Whatever is not ticked stays on the
// transfer as missing. Branches with no receiver settle at once, as before.
// A warehouse counts as the branch it is linked to; shared warehouses have no
// receiver.
//
// A super primary is a receiver for every branch they are assigned to, not
// only their primary one, so one senior person can confirm for a cluster of
// branches and the warehouses linked to them.

const PENDING = "PENDING";
const RECEIVED = "RECEIVED";

/** The branch that confirms a transfer, or null when nobody has to. */
function destinationBranchId(transfer) {
  if (transfer.toBranchId != null) return transfer.toBranchId;
  return transfer.toWarehouse?.branchId ?? null;
}

/** Units that reached the destination. NULL on a settled row means all of them. */
function receivedQty(transfer) {
  if (transfer.status === PENDING) return 0;
  return transfer.receivedQuantity ?? transfer.quantity;
}

/** Units sent that the receiver did not tick off. */
function missingQty(transfer) {
  if (transfer.status === PENDING) return 0;
  return Math.max(0, transfer.quantity - receivedQty(transfer));
}

/** Validates a received count: a whole number from 0 up to what was sent. */
function parseReceivedQuantity(raw, sent) {
  const n = typeof raw === "number" ? raw : parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isInteger(n) || n < 0) return { error: "must be 0 or more" };
  if (n > sent) return { error: `cannot be more than the ${sent} sent` };
  return { value: n };
}

const canConfirm = (perms) => Boolean(perms["transfers.receive"] && perms["transfers.view"]);

/**
 * Active users who confirm transfers into `branchId`. Admins are left out:
 * they have every permission by default, so counting them would hold every
 * transfer to an admin's branch. Cashiers are left out because the till
 * screen cannot confirm anything. Anyone who cannot open Transfers is left
 * out too, or a transfer would wait on someone who can never see it.
 */
async function receiversForBranch(db, branchId) {
  if (branchId == null) return [];
  const { effectivePermsForUser } = require("../routes/settings");
  const users = await db.user.findMany({
    where: {
      isActive: true,
      role: { notIn: ["ADMIN", "CASHIER"] },
      OR: [{ branchId }, { isSuperPrimary: true, branches: { some: { id: branchId } } }],
    },
    select: { id: true, role: true },
  });
  const out = [];
  for (const u of users) {
    const perms = await effectivePermsForUser(u.id, u.role);
    if (canConfirm(perms)) out.push(u.id);
  }
  return out;
}

/**
 * Branches a user confirms for: their primary branch, plus every assigned
 * branch when they are a super primary.
 */
function confirmBranchIds(row) {
  if (!row) return [];
  const ids = row.branchId != null ? [row.branchId] : [];
  if (row.isSuperPrimary) {
    for (const b of row.branches || []) if (!ids.includes(b.id)) ids.push(b.id);
  }
  return ids;
}

/**
 * Who may confirm transfers for the requesting user: everything for an admin,
 * otherwise confirmBranchIds when they hold "transfers.receive". Reads the
 * branches from the database, not the login token, so a change takes effect
 * without signing out. Returns { all, branchIds }.
 */
async function receiveScopeFor(db, user) {
  if (user.role === "ADMIN") return { all: true, branchIds: [] };
  const { effectivePermsForUser } = require("../routes/settings");
  const perms = await effectivePermsForUser(user.id, user.role);
  if (!canConfirm(perms)) return { all: false, branchIds: [] };
  const row = await db.user.findUnique({
    where: { id: user.id },
    select: { branchId: true, isSuperPrimary: true, branches: { select: { id: true } } },
  });
  return { all: false, branchIds: confirmBranchIds(row) };
}

function canReceive(scope, transfer) {
  if (transfer.status !== PENDING) return false;
  if (scope.all) return true;
  const dest = destinationBranchId(transfer);
  return dest != null && scope.branchIds.includes(dest);
}

module.exports = {
  PENDING,
  RECEIVED,
  destinationBranchId,
  receivedQty,
  missingQty,
  parseReceivedQuantity,
  receiversForBranch,
  confirmBranchIds,
  receiveScopeFor,
  canReceive,
};
