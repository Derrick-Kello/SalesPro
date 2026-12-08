import { useMemo } from 'react'
import { productDisplayName } from '../../utils/productDisplay'
import { destValue, receiptDestValue } from '../../utils/purchaseDestination'

const PAYMENT_OPTS = ['UNPAID', 'PARTIAL', 'PAID']

function lineFromReceipt(r) {
  return {
    id: r.id,
    destination: receiptDestValue(r),
    productId: String(r.productId ?? r.product?.id ?? ''),
    quantity: String(r.quantity ?? ''),
    supplier: r.supplier || '',
    note: r.note || '',
    paymentStatus: String(r.paymentStatus || (r.isPaid ? 'PAID' : 'UNPAID')).toUpperCase(),
    tagName: r.tag?.name || '',
  }
}

/** Full receipt editor — same fields as Purchase → Receive. */
export default function PurchaseEditForm({
  receipts = [],
  lineEdits,
  onLineChange,
  warehouses = [],
  branches = [],
  products = [],
  suppliers = [],
}) {
  const list = Array.isArray(receipts) ? receipts : []
  const edits = lineEdits || list.map(lineFromReceipt)

  const activeProducts = useMemo(
    () => products.filter((p) => p.isActive !== false),
    [products]
  )
  const warehouseOptions = useMemo(
    () => warehouses.filter((w) => w.isActive !== false),
    [warehouses]
  )
  // Callers pass only the branches this user may receive into.
  const branchOptions = useMemo(
    () => branches.filter((b) => b.isActive !== false),
    [branches]
  )

  if (!list.length) {
    return <p style={{ color: 'var(--text-muted)' }}>No receipt lines selected.</p>
  }

  const destinationOptions = (
    <>
      <optgroup label="Warehouses">
        {warehouseOptions.map((w) => (
          <option key={`wh-${w.id}`} value={destValue('WAREHOUSE', w.id)}>
            {w.name}
            {w.branch?.name ? ` · ${w.branch.name}` : ''}
          </option>
        ))}
      </optgroup>
      {branchOptions.length > 0 && (
        <optgroup label="Branches (direct)">
          {branchOptions.map((b) => (
            <option key={`br-${b.id}`} value={destValue('BRANCH', b.id)}>
              {b.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  )
  const supplierOptions = suppliers.map((s) => (
    <option key={s.id} value={s.name}>
      {s.name}
    </option>
  ))

  // Value every line shares, or '' when they differ
  const shared = (field) => {
    const vals = new Set(list.map((r, i) => (edits[i] || lineFromReceipt(r))[field]))
    return vals.size === 1 ? [...vals][0] : ''
  }
  const setAll = (field, value) => {
    if (value) list.forEach((_, i) => onLineChange(i, field, value))
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {list.length > 1 && (
        <div className="card" style={{ padding: 14, borderRadius: 10, border: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 600, marginBottom: 10, fontSize: 13 }}>
            All {list.length} lines
          </div>
          <div className="form-row">
            <div className="form-group">
              <label>Destination</label>
              <select value={shared('destination')} onChange={(e) => setAll('destination', e.target.value)}>
                <option value="">Mixed, pick one to set all</option>
                {destinationOptions}
              </select>
            </div>
            <div className="form-group">
              <label>Payment status</label>
              <select value={shared('paymentStatus')} onChange={(e) => setAll('paymentStatus', e.target.value)}>
                <option value="">Mixed, pick one to set all</option>
                {PAYMENT_OPTS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="form-row">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Supplier</label>
              {suppliers.length > 0 ? (
                <select value={shared('supplier')} onChange={(e) => setAll('supplier', e.target.value)}>
                  <option value="">Mixed, pick one to set all</option>
                  {supplierOptions}
                </select>
              ) : (
                <input
                  value={shared('supplier')}
                  placeholder="Mixed, type to set all"
                  onChange={(e) => list.forEach((_, i) => onLineChange(i, 'supplier', e.target.value))}
                />
              )}
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Note</label>
              <input
                value={shared('note')}
                placeholder="Mixed, type to set all"
                onChange={(e) => list.forEach((_, i) => onLineChange(i, 'note', e.target.value))}
              />
            </div>
          </div>
          <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
            Changes here apply to every line below. You can still change a single line after.
          </p>
        </div>
      )}
      {list.map((r, idx) => {
        const ed = edits[idx] || lineFromReceipt(r)
        return (
          <div
            key={r.id}
            className="card"
            style={{ padding: 14, borderRadius: 10, border: '1px solid var(--border)' }}
          >
            <div style={{ fontWeight: 600, marginBottom: 10, fontSize: 13 }}>
              Line #{r.id}
              {r.product?.name ? ` · ${r.product.name}` : ''}
            </div>
            <div className="form-row">
              <div className="form-group">
                <label>Destination *</label>
                <select
                  value={ed.destination}
                  onChange={(e) => onLineChange(idx, 'destination', e.target.value)}
                >
                  <option value="">Select destination</option>
                  {destinationOptions}
                </select>
              </div>
              <div className="form-group">
                <label>Product *</label>
                <select
                  value={ed.productId}
                  onChange={(e) => onLineChange(idx, 'productId', e.target.value)}
                >
                  <option value="">Select product</option>
                  {activeProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      #{p.id} · {productDisplayName(p)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label>Quantity *</label>
                <input
                  type="number"
                  min={1}
                  value={ed.quantity}
                  onChange={(e) => onLineChange(idx, 'quantity', e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Payment status</label>
                <select
                  value={ed.paymentStatus}
                  onChange={(e) => onLineChange(idx, 'paymentStatus', e.target.value)}
                >
                  {PAYMENT_OPTS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label>Supplier *</label>
                {suppliers.length > 0 ? (
                  <select
                    value={ed.supplier}
                    onChange={(e) => onLineChange(idx, 'supplier', e.target.value)}
                  >
                    <option value="">Select supplier</option>
                    {supplierOptions}
                  </select>
                ) : (
                  <input
                    value={ed.supplier}
                    onChange={(e) => onLineChange(idx, 'supplier', e.target.value)}
                  />
                )}
              </div>
              <div className="form-group">
                <label>Tag (optional)</label>
                <input
                  value={ed.tagName}
                  onChange={(e) => onLineChange(idx, 'tagName', e.target.value)}
                  placeholder="Size / colour label"
                />
              </div>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Note</label>
              <input
                value={ed.note}
                onChange={(e) => onLineChange(idx, 'note', e.target.value)}
                placeholder="Optional note"
              />
            </div>
            <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
              Unit cost is taken from the product at save time. Changing destination, product, or quantity
              moves the stock to match automatically.
            </p>
          </div>
        )
      })}
    </div>
  )
}

export { lineFromReceipt }
