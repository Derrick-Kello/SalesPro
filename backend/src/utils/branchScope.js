// Resolves the branch filtering and scope for requests across single and multi-branch users.
// ADMIN: can view all branches or filter by ?branchId= query param
// BRANCH_MANAGER / MANAGER / CASHIER: scoped to their assigned branch or branches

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
  if (req.user.role === "ADMIN") {
    return req.query?.branchId ? parseInt(req.query.branchId, 10) : undefined;
  }
  const allowed = getUserBranchIds(req.user);
  if (req.query?.branchId) {
    const requested = parseInt(req.query.branchId, 10);
    if (!Number.isNaN(requested) && allowed.includes(requested)) {
      return requested;
    }
  }
  if (req.user.branchId != null) {
    return parseInt(req.user.branchId, 10);
  }
  return allowed.length > 0 ? allowed[0] : undefined;
}

// Prisma where fragment: supports single branch or { in: [...] } for multi-branch supervisors
function resolveBranchWhere(req, fieldName = "branchId") {
  if (!req?.user) return {};
  if (req.user.role === "ADMIN") {
    if (req.query?.branchId) {
      const bId = parseInt(req.query.branchId, 10);
      return Number.isNaN(bId) ? {} : { [fieldName]: bId };
    }
    return {};
  }

  const allowed = getUserBranchIds(req.user);
  if (allowed.length === 0) {
    return { [fieldName]: -1 }; // No branch assigned -> return nothing
  }

  if (req.query?.branchId) {
    const requested = parseInt(req.query.branchId, 10);
    if (!Number.isNaN(requested) && allowed.includes(requested)) {
      return { [fieldName]: requested };
    }
  }

  if (allowed.length === 1) {
    return { [fieldName]: allowed[0] };
  }

  return { [fieldName]: { in: allowed } };
}

/**
 * Which branches a report covers, as ids. Same rule as resolveBranchWhere:
 * an admin with no filter covers everything (`branchIds: null`); anyone else
 * covers the branch they picked if it is theirs, otherwise all their branches.
 * `single` is set only when exactly one branch is in scope.
 */
function resolveReportBranches(req) {
  const user = req?.user;
  if (!user) return { branchIds: [-1], single: null };
  const requested = req.query?.branchId ? parseInt(req.query.branchId, 10) : NaN;

  if (user.role === "ADMIN") {
    if (Number.isNaN(requested)) return { branchIds: null, single: null };
    return { branchIds: [requested], single: requested };
  }

  const allowed = getUserBranchIds(user);
  if (!Number.isNaN(requested) && allowed.includes(requested)) {
    return { branchIds: [requested], single: requested };
  }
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
  const match = branchIds.length === 1 ? branchIds[0] : { in: branchIds };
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
  if (req.user.role === "ADMIN") {
    if (req.query?.branchId) {
      const bId = parseInt(req.query.branchId, 10);
      return Number.isNaN(bId) ? "" : ` AND ${pfx}"${fieldName}" = ${bId}`;
    }
    return "";
  }

  const allowed = getUserBranchIds(req.user);
  if (allowed.length === 0) {
    return ` AND ${pfx}"${fieldName}" = -1`;
  }

  if (req.query?.branchId) {
    const requested = parseInt(req.query.branchId, 10);
    if (!Number.isNaN(requested) && allowed.includes(requested)) {
      return ` AND ${pfx}"${fieldName}" = ${requested}`;
    }
  }

  if (allowed.length === 1) {
    return ` AND ${pfx}"${fieldName}" = ${allowed[0]}`;
  }

  return ` AND ${pfx}"${fieldName}" IN (${allowed.join(", ")})`;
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
  const match = branchIds.length === 1 ? branchIds[0] : { in: branchIds };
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

  const requested = req?.query?.branchId ? parseInt(req.query.branchId, 10) : NaN;

  if (user.role === "ADMIN") {
    if (Number.isNaN(requested)) {
      return { branchIds: null, includeShared: true, where: {} };
    }
    return warehouseScopeFor([requested]);
  }

  const allowed = getUserBranchIds(user);
  if (!Number.isNaN(requested) && allowed.includes(requested)) {
    return warehouseScopeFor([requested]);
  }
  return warehouseScopeFor(allowed);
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
