// Resolves the branch filtering and scope for requests across single and multi-branch users.
// ADMIN: can view all branches or filter by ?branchId= query param
// BRANCH_MANAGER / MANAGER / CASHIER: scoped to their assigned branch or branches
// ?branchId= takes one id or several, as "1,2" or repeated, so a report can cover a few branches.

function getUserBranchIds(user) {
  if (!user) return [];
  const ids = [];
  if (Array.isArray(user.branchIds) && user.branchIds.length > 0) {
    for (const id of user.branchIds) {
      const n = parseInt(id, 10);
      if (!Number.isNaN(n) && !ids.includes(n)) ids.push(n);
    }
  }
  if (user.branchId != null) {
    const n = parseInt(user.branchId, 10);
    if (!Number.isNaN(n) && !ids.includes(n)) ids.push(n);
  }
  return ids;
}

/** Branch ids asked for in ?branchId=, in order and without repeats. Empty when none. */
function requestedBranchIds(req) {
  const raw = req?.query?.branchId;
  if (raw == null || raw === "") return [];
  const ids = [];
  for (const part of [].concat(raw).flatMap((v) => String(v).split(","))) {
    const n = parseInt(part, 10);
    if (!Number.isNaN(n) && !ids.includes(n)) ids.push(n);
  }
  return ids;
}

/**
 * The branches a request picked that the user may see: all of them for an
 * admin, only their own for anyone else. Empty when nothing usable was picked.
 */
function pickedBranchIds(req) {
  const requested = requestedBranchIds(req);
  if (req?.user?.role === "ADMIN") return requested;
  const allowed = getUserBranchIds(req?.user);
  return requested.filter((id) => allowed.includes(id));
}

const branchMatch = (ids) => (ids.length === 1 ? ids[0] : { in: ids });

function isBranchAccessible(user, branchId) {
  if (!user) return false;
  if (user.role === "ADMIN") return true;
  const bId = parseInt(branchId, 10);
  if (Number.isNaN(bId)) return false;
  const allowed = getUserBranchIds(user);
  return allowed.includes(bId);
}

// Backward-compatible single branch ID resolver
function resolveBranchId(req) {
  if (!req?.user) return undefined;
  const picked = pickedBranchIds(req);
  if (req.user.role === "ADMIN") return picked[0];
  if (picked.length) return picked[0];
  const allowed = getUserBranchIds(req.user);
  if (req.user.branchId != null) {
    return parseInt(req.user.branchId, 10);
  }
  return allowed.length > 0 ? allowed[0] : undefined;
}

// Prisma where fragment: supports single branch or { in: [...] } for multi-branch supervisors
function resolveBranchWhere(req, fieldName = "branchId") {
  if (!req?.user) return {};
  const picked = pickedBranchIds(req);
  if (picked.length) return { [fieldName]: branchMatch(picked) };
  if (req.user.role === "ADMIN") return {};

  const allowed = getUserBranchIds(req.user);
  if (allowed.length === 0) {
    return { [fieldName]: -1 }; // No branch assigned -> return nothing
  }
  return { [fieldName]: branchMatch(allowed) };
}

/**
 * Which branches a report covers, as ids. Same rule as resolveBranchWhere:
 * an admin with no filter covers everything (`branchIds: null`); anyone else
 * covers the branches they picked that are theirs, otherwise all their branches.
 * `single` is set only when exactly one branch is in scope.
 */
function resolveReportBranches(req) {
  const user = req?.user;
  if (!user) return { branchIds: [-1], single: null };
  const picked = pickedBranchIds(req);
  if (picked.length) return { branchIds: picked, single: picked.length === 1 ? picked[0] : null };
  if (user.role === "ADMIN") return { branchIds: null, single: null };

  const allowed = getUserBranchIds(user);
  if (allowed.length === 0) return { branchIds: [-1], single: null };
  return { branchIds: allowed, single: allowed.length === 1 ? allowed[0] : null };
}

/**
 * Prisma `where` for StockTransfer. A transfer belongs to a branch when the
 * branch, or a warehouse linked to it, is the source or the destination.
 * Branch choice follows resolveReportBranches: an admin with no filter sees
 * every transfer, anyone else sees the branch they picked or all of theirs.
 */
function resolveTransferWhere(req) {
  const { branchIds } = resolveReportBranches(req);
  if (branchIds === null) return {};
  const match = branchMatch(branchIds);
  return {
    OR: [
      { fromBranchId: match },
      { toBranchId: match },
      { fromWarehouse: { branchId: match } },
      { toWarehouse: { branchId: match } },
    ],
  };
}

// Raw SQL WHERE clause snippet (e.g. ` AND "branchId" = 1` or ` AND s."branchId" IN (1, 2)`)
function resolveBranchSqlFilter(req, fieldName = "branchId", tablePrefix = "") {
  const pfx = tablePrefix ? `${tablePrefix}.` : "";
  if (!req?.user) return "";
  // Ids are parsed integers, so they are safe to put in the SQL.
  const clause = (ids) => (ids.length === 1 ? ` AND ${pfx}"${fieldName}" = ${ids[0]}` : ` AND ${pfx}"${fieldName}" IN (${ids.join(", ")})`);
  const picked = pickedBranchIds(req);
  if (picked.length) return clause(picked);
  if (req.user.role === "ADMIN") return "";

  const allowed = getUserBranchIds(req.user);
  if (allowed.length === 0) {
    return ` AND ${pfx}"${fieldName}" = -1`;
  }
  return clause(allowed);
}

// ── Warehouse visibility ─────────────────────────────────────────────────────
// A warehouse with `branchId = null` is a shared (central) warehouse: no single outlet owns it,
// so anyone allowed to view warehouses can see and use it. A warehouse linked to a branch is
// visible only to that branch (and to ADMIN). These two helpers are the single source of truth
// for that rule. Route code must not compare `warehouse.branchId` to `req.user.branchId` by
// hand: doing so is what made shared warehouses disappear from every branch-scoped view and
// also ignored multi-branch supervisors, whose branches live in `user.branchIds`.

/** Builds the scope for a set of branch ids. An empty list means shared warehouses only. */
function warehouseScopeFor(branchIds) {
  if (branchIds.length === 0) {
    return { branchIds: [], includeShared: true, where: { branchId: null } };
  }
  const match = branchMatch(branchIds);
  return {
    branchIds,
    includeShared: true,
    where: { OR: [{ branchId: match }, { branchId: null }] },
  };
}

/**
 * Resolves which warehouses a request may see.
 * Returns { where, branchIds, includeShared } where `where` is a Prisma fragment for the
 * Warehouse model and `branchIds` is the branch list in scope (`null` means every branch).
 */
function resolveWarehouseScope(req) {
  const user = req?.user;
  if (!user) return { branchIds: [], includeShared: false, where: { id: -1 } };

  const picked = pickedBranchIds(req);
  if (picked.length) return warehouseScopeFor(picked);
  if (user.role === "ADMIN") return { branchIds: null, includeShared: true, where: {} };
  return warehouseScopeFor(getUserBranchIds(user));
}

/** Prisma `where` fragment for the Warehouse model, for callers that need nothing else. */
function resolveWarehouseWhere(req) {
  return resolveWarehouseScope(req).where;
}

/** Gate for one already-loaded warehouse. Mirrors resolveWarehouseScope exactly. */
function canAccessWarehouse(user, warehouse) {
  if (!user || !warehouse) return false;
  if (user.role === "ADMIN") return true;
  if (warehouse.branchId == null) return true; // shared warehouse
  return getUserBranchIds(user).includes(warehouse.branchId);
}

module.exports = {
  getUserBranchIds,
  requestedBranchIds,
  pickedBranchIds,
  isBranchAccessible,
  resolveBranchId,
  resolveBranchWhere,
  resolveBranchSqlFilter,
  resolveReportBranches,
  resolveTransferWhere,
  resolveWarehouseScope,
  resolveWarehouseWhere,
  canAccessWarehouse,
};
