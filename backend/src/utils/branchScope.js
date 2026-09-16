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

module.exports = {
  getUserBranchIds,
  isBranchAccessible,
  resolveBranchId,
  resolveBranchWhere,
  resolveBranchSqlFilter,
};
