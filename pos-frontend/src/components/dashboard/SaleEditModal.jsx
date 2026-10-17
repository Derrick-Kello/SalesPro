import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import { useCurrency } from '../../context/CurrencyContext'
import Modal from '../Modal'
import { SaveBtn } from '../LoadingRow'
import { Search, X } from 'lucide-react'
import { productDisplayName } from '../../utils/productDisplay'
import { matchesSearch } from '../../utils/search'

const PAYMENT_METHODS = [
  { id: 'CASH', label: 'Cash' },
  { id: 'MOBILE_MONEY', label: 'Mobile money' },
  { id: 'CARD', label: 'Card' },
]

const round = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
const countedTags = (p) => (p?.tags || []).filter((t) => t.quantity != null)
const keyOf = (productId, tagId) => `${productId}:${tagId ?? ''}`

function lineFromSaleItem(i) {
  return {
    key: keyOf(i.productId, i.tagId),
    productId: i.productId,
    tagId: i.tagId ?? '',
    quantity: String(i.quantity),
    unitPrice: String(i.unitPrice),
    name: i.product?.name || `Product #${i.productId}`,
  }
}

/**
 * Edit a recorded sale: lines (add, remove, quantity, price), discount, tax,
 * shipping, customer, payment method and the amount paid so far. The server
 * moves only the stock difference and works the status out again.
 */
export default function SaleEditModal({ sale, onClose, onSaved }) {
  const { fmt } = useCurrency()
  const isPaystack = sale.payment?.method === 'PAYSTACK'

  const [products, setProducts] = useState([])
  const [customers, setCustomers] = useState([])
  const [lines, setLines] = useState(() => (sale.saleItems || []).map(lineFromSaleItem))
  const [discount, setDiscount] = useState(String(sale.discount ?? 0))
  const [tax, setTax] = useState(String(sale.tax ?? 0))
  const [shipping, setShipping] = useState(String(sale.shipping ?? 0))
  const [customerId, setCustomerId] = useState(sale.customerId != null ? String(sale.customerId) : '')
  const [paymentMethod, setPaymentMethod] = useState(sale.payment?.method || 'CASH')
  const [amountPaid, setAmountPaid] = useState(String(sale.paidToDate ?? sale.payment?.amountPaid ?? 0))
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    api.get('/products').then((p) => setProducts(Array.isArray(p) ? p : [])).catch(() => setProducts([]))
    // Only customers of the sale's branch can be put on it.
    const customerParams = sale.branchId ? `?branchId=${sale.branchId}` : ''
    api.get(`/customers${customerParams}`).then((c) => setCustomers(Array.isArray(c) ? c : [])).catch(() => setCustomers([]))
  }, [sale.branchId])

  const productMap = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products])

  const matches = useMemo(() => {
    const q = search.trim()
    if (!q) return []
    return products
      .filter((p) => p.isActive !== false)
      .filter((p) =>
        String(p.id) === q ||
        (p.barcode && String(p.barcode).toLowerCase().includes(q.toLowerCase())) ||
        matchesSearch(q, productDisplayName(p), p.name, p.category)
      )
      .slice(0, 8)
  }, [products, search])

  const subtotal = round(lines.reduce((sum, l) => sum + (parseInt(l.quantity, 10) || 0) * (parseFloat(l.unitPrice) || 0), 0))
  const grandTotal = round(Math.max(0, subtotal - (parseFloat(discount) || 0) + (parseFloat(tax) || 0) + (parseFloat(shipping) || 0)))
  const paidNum = round(parseFloat(amountPaid) || 0)
  const balance = round(Math.max(0, grandTotal - paidNum))
  const totalChanged = Math.abs(grandTotal - round(sale.grandTotal)) > 0.009

  function addProduct(p) {
    setError('')
    const tags = countedTags(p)
    const tagId = tags.length === 1 ? tags[0].id : ''
    const key = keyOf(p.id, tagId || null)
    setLines((prev) => {
      const existing = prev.find((l) => l.key === key)
      if (existing) {
        return prev.map((l) => (l.key === key ? { ...l, quantity: String((parseInt(l.quantity, 10) || 0) + 1) } : l))
      }
      return [...prev, { key, productId: p.id, tagId, quantity: '1', unitPrice: String(p.price ?? 0), name: productDisplayName(p) }]
    })
    setSearch('')
  }

  function updateLine(key, patch) {
    setError('')
    setLines((prev) => prev.map((l) => {
      if (l.key !== key) return l
      const next = { ...l, ...patch }
      if ('tagId' in patch) next.key = keyOf(next.productId, next.tagId || null)
      return next
    }))
  }

  function removeLine(key) {
    setLines((prev) => prev.filter((l) => l.key !== key))
  }

  async function save() {
    setError('')
    if (!lines.length) { setError('A sale needs at least one item. Cancel the sale instead to undo it.'); return }
    const keys = new Set()
    for (const l of lines) {
      const p = productMap[l.productId]
      if (!(parseInt(l.quantity, 10) > 0)) { setError(`${l.name}: enter a quantity of at least 1`); return }
      if (!(parseFloat(l.unitPrice) >= 0)) { setError(`${l.name}: enter a price`); return }
      if (p && countedTags(p).length && !l.tagId) { setError(`${l.name}: pick a tag`); return }
      if (keys.has(l.key)) { setError(`${l.name} is listed twice. Combine the lines.`); return }
      keys.add(l.key)
    }
    if (paidNum > grandTotal + 0.009) { setError('Amount paid is more than the new total'); return }
    if (paidNum <= 0 && grandTotal > 0) { setError('Enter the amount paid so far'); return }
    if (isPaystack && totalChanged) { setError('This sale was paid through Paystack, so its total cannot change'); return }

    setSaving(true)
    try {
      const updated = await api.put(`/sales/${sale.id}/edit`, {
        items: lines.map((l) => ({
          productId: l.productId,
          tagId: l.tagId === '' ? null : parseInt(l.tagId, 10),
          quantity: parseInt(l.quantity, 10),
          unitPrice: parseFloat(l.unitPrice),
        })),
        discount: parseFloat(discount) || 0,
        tax: parseFloat(tax) || 0,
        shipping: parseFloat(shipping) || 0,
        customerId: customerId ? parseInt(customerId, 10) : null,
        paymentMethod,
        amountPaid: paidNum,
      })
      onSaved(updated)
    } catch (e) {
      setError(e.message || 'Could not update sale')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={`Edit sale #${sale.id}`}
      size="lg"
      onClose={() => !saving && onClose()}
      footer={
        <>
          <button className="btn btn-outline" type="button" onClick={onClose} disabled={saving}>Cancel</button>
          <SaveBtn type="button" loading={saving} onClick={save}>Save changes</SaveBtn>
        </>
      }
    >
      <p className="modal-subtitle">
        Stock at {sale.branch?.name || 'this branch'} moves by the difference only: extra pieces come off the
        shelf, removed or reduced pieces go back. The sale date and cashier stay the same.
      </p>

      <div style={{ position: 'relative', marginBottom: 12 }}>
        <Search size={15} style={{ position: 'absolute', left: 12, top: 12, color: 'var(--text-light)', pointerEvents: 'none' }} />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Add a product: search by name, ID or barcode…"
          aria-label="Search products to add"
          style={{ paddingLeft: 36, width: '100%' }}
        />
        {matches.length > 0 && (
          <div className="product-select-dropdown" role="listbox" style={{ position: 'absolute', left: 0, right: 0, top: 'calc(100% + 4px)', zIndex: 30 }}>
            <div className="product-select-options">
              {matches.map((p) => (
                <button key={p.id} type="button" className="product-select-option" onClick={() => addProduct(p)}>
                  #{p.id} · {productDisplayName(p)} <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>· {fmt(p.price ?? 0)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="table-container">
        <table className="data-table bulk-receipt-table">
          <thead>
            <tr>
              <th>Product</th>
              <th style={{ width: 90 }}>Qty</th>
              <th style={{ width: 120 }}>Unit price</th>
              <th style={{ textAlign: 'right' }}>Line total</th>
              <th style={{ width: 44 }} />
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 && (
              <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '20px 0' }}>No items. Add a product above.</td></tr>
            )}
            {lines.map((l) => {
              const p = productMap[l.productId]
              const tags = countedTags(p)
              const lineTotal = (parseInt(l.quantity, 10) || 0) * (parseFloat(l.unitPrice) || 0)
              return (
                <tr key={l.key}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{l.name}</div>
                    {tags.length > 0 && (
                      <select
                        value={l.tagId}
                        onChange={(e) => updateLine(l.key, { tagId: e.target.value })}
                        aria-label={`Tag for ${l.name}`}
                        style={{ marginTop: 6 }}
                      >
                        <option value="">Pick a tag</option>
                        {tags.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.quantity} left)</option>)}
                      </select>
                    )}
                  </td>
                  <td>
                    <input type="number" min="1" value={l.quantity} onChange={(e) => updateLine(l.key, { quantity: e.target.value })} aria-label={`Quantity for ${l.name}`} />
                  </td>
                  <td>
                    <input type="number" min="0" step="0.01" value={l.unitPrice} onChange={(e) => updateLine(l.key, { unitPrice: e.target.value })} aria-label={`Unit price for ${l.name}`} />
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>{fmt(lineTotal)}</td>
                  <td>
                    <button type="button" className="btn btn-sm btn-outline" onClick={() => removeLine(l.key)} title="Remove item" aria-label={`Remove ${l.name}`} style={{ padding: 6, display: 'inline-flex' }}>
                      <X size={14} />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="form-row" style={{ marginTop: 16 }}>
        <div className="form-group"><label>Discount</label><input type="number" min="0" step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} /></div>
        <div className="form-group"><label>Tax</label><input type="number" min="0" step="0.01" value={tax} onChange={(e) => setTax(e.target.value)} /></div>
        <div className="form-group"><label>Shipping</label><input type="number" min="0" step="0.01" value={shipping} onChange={(e) => setShipping(e.target.value)} /></div>
      </div>

      <div className="form-row">
        <div className="form-group">
          <label>Customer</label>
          <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="">Walk-in customer</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ''}</option>)}
            {customerId && !customers.some((c) => String(c.id) === customerId) && (
              <option value={customerId}>{sale.customer?.name || `Customer #${customerId}`}</option>
            )}
          </select>
        </div>
        <div className="form-group">
          <label>Payment method</label>
          {isPaystack ? (
            <input value="Paystack" disabled />
          ) : (
            <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
              {PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          )}
        </div>
      </div>

      <div className="form-group">
        <label>Amount paid so far</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input type="number" min="0" step="0.01" value={amountPaid} onChange={(e) => setAmountPaid(e.target.value)} disabled={isPaystack} style={{ flex: 1 }} />
          {!isPaystack && (
            <button type="button" className="btn btn-outline" onClick={() => setAmountPaid(String(grandTotal))}>Fully paid</button>
          )}
        </div>
      </div>

      <div className="table-container" style={{ marginBottom: 12 }}>
        <table className="data-table">
          <tbody>
            <tr><td>Subtotal</td><td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(subtotal)}</td></tr>
            <tr style={{ background: 'var(--surface2)', fontWeight: 800 }}>
              <td>New total {totalChanged && <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-muted)' }}>(was {fmt(sale.grandTotal)})</span>}</td>
              <td style={{ textAlign: 'right' }}>{fmt(grandTotal)}</td>
            </tr>
            <tr>
              <td style={{ fontWeight: 700 }}>Balance after saving</td>
              <td style={{ textAlign: 'right', fontWeight: 800, color: balance > 0.009 ? 'var(--warning)' : 'var(--success)' }}>
                {balance > 0.009 ? `${fmt(balance)} (partially paid)` : 'Paid in full'}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {error && <div className="error-message">{error}</div>}
    </Modal>
  )
}
