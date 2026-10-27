// Who earns commission, and on which branches. A person earns on their primary
// branches: every sale made there counts, whoever made it. Only one person
// whose role earns commission may hold a branch as primary, so each branch's
// commission has a single owner.
//
// Database access is passed in, so the rules can be unit tested.

const { tiersOf, usesDefaultTiers, DEFAULT_COMMISSION_TIERS } = require("./branchBudget");

const DEFAULT_ROLE = "DEFAULT";

/**
 * Tier lookups from saved rule rows. Only roles the admin ticked earn
 * commission. A ticked role uses the default tiers (saved, else built in)
 * unless it was given its own.
 */
function commissionTiersFrom(rules) {
  const byRole = Object.fromEntries(rules.filter((r) => r.role !== DEFAULT_ROLE).map((r) => [r.role, r]));
  const saved = rules.find((r) => r.role === DEFAULT_ROLE);
  const defaults = saved ? tiersOf(saved) : DEFAULT_COMMISSION_TIERS;
  const modeFor = (role) => {
    const r = byRole[role];
    if (!r) return "NONE";
    if (usesDefaultTiers(r)) return "DEFAULT";
    return tiersOf(r).length ? "OWN" : "NONE";
  };
  const tiersFor = (role) => {
    const mode = modeFor(role);
    return mode === "DEFAULT" ? defaults : mode === "OWN" ? tiersOf(byRole[role]) : [];
  };
  const earns = (role) => tiersFor(role).length > 0;
  const earningRoles = Object.keys(byRole).filter(earns);
  return { defaults, modeFor, tiersFor, earns, earningRoles };
}

async function loadCommissionTiers(db) {
  return commissionTiersFrom(await db.commissionRule.findMany());
}

/** A person's primary branches, the main one first. */
function primaryIdsOf(user) {
  const ids = [user?.branchId, ...(user?.primaryBranches || []).map((b) => b.id)];
  return [...new Set(ids.filter((id) => id != null))];
}

/** Active people and their primary branches. */
async function loadPrimaryHolders(db) {
  const users = await db.user.findMany({
    where: { isActive: true },
    select: { id: true, fullName: true, role: true, branchId: true, primaryBranches: { select: { id: true } } },
  });
  return users.map((u) => ({ id: u.id, fullName: u.fullName.trim(), role: u.role, primaryIds: primaryIdsOf(u) }));
}

/**
 * Branches in `primaryIds` that another earner already holds as primary.
 * `others`: holders who earn commission, the person themselves left out.
 */
function clashesWith(primaryIds, others) {
  const out = [];
  for (const branchId of primaryIds) {
    const holder = others.find((o) => o.primaryIds.includes(branchId));
    if (holder) out.push({ branchId, holder });
  }
  return out;
}

/** Branches held as primary by more than one earner, as [{ branchId, people }]. */
function primaryClashes(earners) {
  const byBranch = new Map();
  for (const p of earners) {
    for (const id of p.primaryIds) byBranch.set(id, [...(byBranch.get(id) || []), p]);
  }
  return [...byBranch].filter(([, people]) => people.length > 1).map(([branchId, people]) => ({ branchId, people }));
}

/** "Forward (Ayama Francis), Hillside (Lizzie Doglo and Osei Frimpong)" for error messages. */
function describeClashes(clashes, branchName) {
  return clashes.map((c) => {
    const names = c.holder ? c.holder.fullName : c.people.map((p) => p.fullName).join(" and ");
    return `${branchName[c.branchId] || "A branch"} (${names})`;
  }).join(", ");
}

module.exports = {
  DEFAULT_ROLE,
  commissionTiersFrom,
  loadCommissionTiers,
  primaryIdsOf,
  loadPrimaryHolders,
  clashesWith,
  primaryClashes,
  describeClashes,
};
