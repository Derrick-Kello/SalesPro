// Which of a user's assigned branches are primary. No database access, so the
// rules can be unit tested.

const { primaryIdsOf } = require("./commissionRules");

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
 * A person's primary branches. Commission comes from all of them; the main one
 * (`branchId`) is where transfers wait for them and the till opens. Only an
 * admin can give someone more than one, or change the set of someone who has
 * more than one. A branch can be assigned without being primary, for someone
 * working where another person on commission already holds it.
 *
 * `requested` is the body's `primaryBranchIds`; when it is missing the main
 * branch is picked the old way and the other primaries stay while assigned.
 * Returns { mainId, primaryIds } or { error, status }.
 */
function pickPrimaries({ requested, mainRequested, assignedIds, existing = null, isAdmin }) {
  const current = existing ? primaryIdsOf(existing) : [];
  if (!Array.isArray(requested)) {
    const main = pickPrimaryBranch(mainRequested, assignedIds, existing?.branchId ?? null);
    if (main.error) return main;
    const kept = current.filter((id) => assignedIds.includes(id) && id !== main.id);
    return { mainId: main.id, primaryIds: main.id == null ? kept : [main.id, ...kept] };
  }
  const ids = [...new Set(requested.map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n)))];
  if (ids.some((id) => !assignedIds.includes(id))) {
    return { error: "Primary branches must be among the user's assigned branches" };
  }
  const same = ids.length === current.length && ids.every((id) => current.includes(id));
  if (!isAdmin && !same && (ids.length > 1 || current.length > 1)) {
    return { error: "Only an administrator can give someone more than one primary branch", status: 403 };
  }
  const wanted = parseInt(mainRequested, 10);
  const mainId = ids.includes(wanted) ? wanted : ids[0] ?? null;
  return { mainId, primaryIds: mainId == null ? [] : [mainId, ...ids.filter((id) => id !== mainId)] };
}

module.exports = { pickPrimaryBranch, pickPrimaries };
