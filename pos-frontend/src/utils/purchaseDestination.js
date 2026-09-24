// A purchase receipt lands in exactly one destination: a warehouse, or — admin
// only — a branch. Select inputs carry it as a single "wh:3" / "br:2" string so
// one dropdown can offer both, and the API takes it back as warehouseId/branchId.

export const WAREHOUSE = 'WAREHOUSE'
export const BRANCH = 'BRANCH'

/** Normalised destination for a receipt row, whatever shape the API returned. */
export function receiptDestination(row) {
  if (row?.destination?.type) return row.destination
  if (row?.branchId) {
    return {
      type: BRANCH,
      id: row.branchId,
      name: row.branch?.name ?? null,
      branchId: row.branchId,
      branchName: row.branch?.name ?? null,
    }
  }
  return {
    type: WAREHOUSE,
    id: row?.warehouseId ?? row?.warehouse?.id ?? null,
    name: row?.warehouse?.name ?? null,
    branchId: row?.warehouse?.branchId ?? null,
    branchName: row?.warehouse?.branchName ?? null,
  }
}

export function destValue(type, id) {
  if (!id) return ''
  return `${type === BRANCH ? 'br' : 'wh'}:${id}`
}

export function receiptDestValue(row) {
  const d = receiptDestination(row)
  return destValue(d.type, d.id)
}

/** "wh:3" -> { warehouseId: 3, branchId: null }. Returns null when unset. */
export function parseDestValue(value) {
  const raw = String(value || '')
  const [kind, rawId] = raw.split(':')
  const id = parseInt(rawId, 10)
  if (!Number.isFinite(id) || id <= 0) return null
  if (kind === 'br') return { warehouseId: null, branchId: id }
  if (kind === 'wh') return { warehouseId: id, branchId: null }
  return null
}

/** Payload fields for the purchase API. */
export function destPayload(value) {
  const parsed = parseDestValue(value)
  if (!parsed) return null
  return parsed.branchId ? { branchId: parsed.branchId } : { warehouseId: parsed.warehouseId }
}

export function destTypeLabel(dest) {
  return dest?.type === BRANCH ? 'Branch' : 'Warehouse'
}

/** Query string that points the details page at this destination. */
export function destQueryParam(dest) {
  if (!dest?.id) return ''
  return dest.type === BRANCH ? `branchId=${dest.id}` : `warehouseId=${dest.id}`
}
